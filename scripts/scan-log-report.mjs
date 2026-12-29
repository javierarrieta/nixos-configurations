#!/usr/bin/env node
/**
 * The reader for §2b's phase-1 gate.
 *
 * Design doc: docs/superpowers/specs/2026-12-10-pi-classifier-taint-routing-design.md
 *
 * §2b states the gate as five numbers, and a rate nobody computes is not a gate. The numbers
 * come from the `secret-routing.scan` and `secret-routing.adjudicate` entries the detector
 * appends to every session, so this script reads session JSONL and does nothing else: no
 * network, no writes, no configuration. Point it at a session directory (default
 * `~/.pi/agent/sessions`) or at individual `.jsonl` files.
 *
 * It reports the five criteria and says which are computable. The first one is not computable
 * from the log alone -- a false positive is a human judgement about a secret verdict -- so
 * this prints the sample to review and takes the verdicts back through `--labels`.
 *
 * `--gate` makes it a gate, and it fails closed: exit 1 when a criterion is over threshold, when
 * a criterion is `unmeasured`, `insufficient sample` or `no data` -- a criterion nobody measured
 * is not a criterion that passed -- or when there are too few sessions to say. Without `--gate`
 * the exit status is about the script, not the phase.
 */

import fs from "node:fs";
import path from "node:path";

const SCAN = "secret-routing.scan";
const ADJUDICATE = "secret-routing.adjudicate";

/** §2b's thresholds, in one place so the number and the verdict cannot disagree. */
export const THRESHOLDS = {
	falsePositiveRate: 0.05,
	timeoutRate: 0.01,
	latencyP95Ms: 1000,
	/**
	 * Credential-shaped signals a veto is allowed to discard. Zero, and that is the point: this
	 * replaced a rate 2026-12-13 because a rate over prefilter matches scales with unrelated
	 * traffic, not with risk. Measured the same day, one read of this repo's own `secrets.yaml`
	 * records 117 suppressed matches -- sops ciphertext is a dense pile of high-entropy runs --
	 * so any ratio over match counts is dominated by content the veto was **right** to drop, and
	 * a veto that discarded a real private key would dilute into a pass. Kind, not count, is the
	 * question: discarding `high-entropy` inside ciphertext is the veto doing its job; discarding
	 * `private-key` is the leak the veto set risks (§9 bullet 18).
	 */
	discardedCredentialSignals: 0,
	minSessions: 20,
	minSample: 20,
};

/**
 * The signals that mean "a live credential is in this text". Must name writer signals: a test
 * asserts every name here exists in the detector's `HIT_SIGNALS`, and that every name there is
 * either in this set or in the test's exclusion list, so a rename or a new signal on either side
 * fails loudly rather than silently emptying the gate.
 *
 * The six names are the gate's whole scope, and what is left out is a decision, not an oversight:
 * `password-assignment`, `passwd`, `token-assignment`, `secret-assignment` and `api-key` are
 * assignment- and prose-shaped (they fire on `token = ENC[...]` and on documentation about keys);
 * `authorization-header` and `bearer-token` match prose as readily as a key; `ssh-public-key`
 * carries no secret; and the `high-entropy` pseudo-signal fires on every sops ciphertext run. A
 * veto that discards only those reports **pass**, which is the blind spot §2b row 4 states.
 */
export const CREDENTIAL_SIGNALS = new Set([
	"private-key",
	"age-key",
	"aws-key-id",
	"github-token",
	"slack-token",
	"k3s-token",
]);

/**
 * Verdict strings the writer emits for a decision made without asking the classifier: a result
 * over `MAX_WINDOWS` hits or over the per-turn budget is withheld on the hit count alone. These
 * carry `hits`, so they look hit-bearing, but they return before `classify()` and can never time
 * out; one set, used by both populations that have to leave them out.
 */
const CLASSIFIER_FREE_VERDICTS = new Set(["budget exceeded", "turn budget exceeded"]);

/**
 * Walk a directory tree for session JSONL.
 *
 * A target is resolved before the walk, so a symlinked sessions directory -- or a symlinked
 * `.jsonl` argument -- is read rather than silently reported as an empty tree, which is a false
 * "no data" verdict on the exact path the docs prescribe. Inside the tree a link is **skipped**:
 * a link can put one session under two paths, or make the walk loop. Paths are de-duplicated after
 * resolution, because files are the session count `--gate` compares against twenty.
 */
export function findSessionFiles(targets) {
	const out = new Set();
	const walk = (p) => {
		let st;
		try {
			st = fs.lstatSync(p);
		} catch {
			return;
		}
		if (st.isSymbolicLink()) return;
		if (st.isDirectory()) {
			let names;
			try {
				names = fs.readdirSync(p);
			} catch {
				return;
			}
			for (const name of names) walk(path.join(p, name));
		} else if (st.isFile() && p.endsWith(".jsonl")) {
			out.add(p);
		}
	};
	for (const target of targets) {
		let resolved;
		try {
			resolved = fs.realpathSync(target);
		} catch {
			continue;
		}
		walk(resolved);
	}
	return [...out].sort();
}

/**
 * Parse one JSONL file into the detector's custom entries. Malformed lines are counted, not fatal.
 *
 * A file that cannot be read is reported as `unreadable`, not as a malformed line: the gate fails
 * on both, but the operator must not be sent looking for a bad line in a file that has none.
 */
export function readSession(file) {
	const entries = [];
	let malformed = 0;
	let text;
	try {
		text = fs.readFileSync(file, "utf8");
	} catch {
		return { file, entries, malformed: 0, unreadable: true };
	}
	for (const line of text.split("\n")) {
		if (!line.trim()) continue;
		let parsed;
		try {
			parsed = JSON.parse(line);
		} catch {
			malformed++;
			continue;
		}
		if (parsed?.type === "custom" && (parsed.customType === SCAN || parsed.customType === ADJUDICATE)) {
			entries.push({ kind: parsed.customType, id: parsed.id, timestamp: parsed.timestamp, data: parsed.data ?? {} });
		}
	}
	return { file, entries, malformed };
}

function percentile(sorted, q) {
	if (sorted.length === 0) return undefined;
	const index = Math.max(0, Math.ceil(q * sorted.length) - 1);
	return sorted[index];
}

function rate(numerator, denominator) {
	return denominator === 0 ? undefined : numerator / denominator;
}

/**
 * Compute §2b's five criteria over parsed sessions.
 *
 * `labels` maps an adjudicate entry id to `"fp"` or `"tp"` -- the human verdict on a secret
 * verdict. Without it criterion 1 is reported as unmeasured rather than as zero: an unreviewed
 * sample is not a passing rate, and reading it as one would be the most expensive mistake this
 * script could make.
 */
export function summarise(sessions, labels = {}, thresholds = THRESHOLDS) {
	const scans = [];
	const adjudications = [];
	const sessionsWithData = new Set();
	const malformedFiles = [];
	const unreadableFiles = [];
	let malformed = 0;

	for (const session of sessions) {
		const badLines = session.malformed ?? 0;
		malformed += badLines;
		if (badLines > 0) malformedFiles.push({ file: session.file, lines: badLines });
		if (session.unreadable === true) unreadableFiles.push(session.file);
		let counted = false;
		for (const entry of session.entries) {
			if (entry.kind === SCAN) {
				scans.push({ ...entry.data, session: session.file });
				counted = true;
			} else {
				adjudications.push({ ...entry.data, session: session.file, id: entry.id, timestamp: entry.timestamp });
				counted = true;
			}
		}
		if (counted) sessionsWithData.add(session.file);
	}

	/**
	 * A label is keyed by the adjudicate entry id. Ids are unique within a session, not across
	 * sessions (pi mints them as `randomUUID().slice(0,8)` against one session's index), so the
	 * qualified form `<session>#<id>` is the exact key. A bare id still works -- it is what the
	 * sample prints and what every labels file written before 2026-12-13 holds -- and is the
	 * fallback, not the first choice.
	 */
	const labelFor = (entry) => {
		const qualified = labels[`${entry.session}#${entry.id}`];
		return qualified === undefined ? labels[entry.id] : qualified;
	};

	// 1. False-positive rate over SECRET VERDICTS. The detector's claim is "this carries a
	//    secret"; that is what a human labels. It used to be a rate over withheld results, and
	//    that denominator is unreachable on a local model: `willWithhold = secret && !local`, so
	//    a host whose dispatched provider is self-hosted records zero withheld however many
	//    false positives it produces -- measured 2026-12-13 on a laptop running halogen, two
	//    false `secret` verdicts and a `withheld` count of zero, which the criterion reported as
	//    "unmeasured" forever.
	//
	//    Cached verdicts are excluded, as they already are from criteria 2 and 3. The memo answers
	//    a re-read of the same bytes with the same verdict and no request, and the handler logs it
	//    anyway, so one file read four times is four `secret` entries and **one** judgement. Left
	//    in, the >= 20-label sample was satisfiable by repeats of a single text: measured, 20
	//    labels over 20 cached copies of one false positive produced `sampleEnough: true` and a
	//    verdict computed from n=1.
	//
	//    `withheld` is reported but is NOT a subset of this population, and neither population is
	//    the other's subset. A budget decision carries `outcome: "secret"` and a verdict string
	//    of "budget exceeded" or "turn budget exceeded", so it is excluded here by string -- it is
	//    a classifier-free decision and no false-positive judgement could explain it. `withheld`
	//    marks a result whose bytes were kept from the model: it is set when a non-local dispatch
	//    withholds the result, and on the fail-closed catch that withholds a local read whose taint
	//    could not be recorded, so on a local dispatch a budget decision (which withholds nothing by
	//    design) sets no `withheld` at all. Deriving the budget count from `withheld` therefore
	//    reported zero on every local dispatch -- the case on the hosts that opt in today -- and left
	//    the decision visible nowhere. The population is the verdict string, independent of the
	//    dispatch, and `budgetWithholds` keeps it visible beside criterion 1.
	const secretVerdicts = adjudications.filter((a) => a.verdict === "secret" && a.cached !== true);
	const cachedSecrets = adjudications.filter((a) => a.verdict === "secret" && a.cached === true);
	const withheld = adjudications.filter((a) => a.withheld === true);
	// An operator-cleared budget re-read passed instead of being withheld; keep the
	// original verdict for audit, but do not count it as another withhold.
	const budgetWithholds = adjudications.filter((a) => CLASSIFIER_FREE_VERDICTS.has(a.verdict) && a.cleared !== true);
	const labelled = secretVerdicts.filter((a) => labelFor(a) === "fp" || labelFor(a) === "tp");
	const falsePositives = labelled.filter((a) => labelFor(a) === "fp").length;

	// 2. Timeout rate, over hit-bearing results the classifier was actually asked about. A budget
	//    verdict carries `hits: n` but returns before `classify()`, and a `no-model` entry never
	//    resolved a model, so neither can time out: including them reported `0.00% pass` over 20
	//    adjudications with no call behind them, and let one timeout beside 99 budget verdicts read
	//    as 1% under the 1% bar while the only call made had timed out (measured 2026-12-13). The
	//    fail-closed catch entry (`cause: "throw"`) is not a call observation either -- `classify()`
	//    does not throw, so a throw is the detector failing around the call -- and counting it made
	//    a throw before the call look like a call, and a throw after one count the same call twice.
	//    An adjudication with no `hits` field was a single-window call whose hits the scan already
	//    counted, so fall back to 1.
	const hitBearing = adjudications.filter(
		(a) =>
			(a.hits ?? 1) >= 1 &&
			a.cached !== true &&
			!CLASSIFIER_FREE_VERDICTS.has(a.verdict) &&
			a.cause !== "no-model" &&
			a.cause !== "throw",
	);
	const timeouts = adjudications.filter((a) => a.cause === "timeout");

	// 3. Added latency: the classify call plus the queue wait. A cached verdict made no call,
	//    so it is not a latency observation.
	const latencies = adjudications
		.filter((a) => typeof a.adjudicateMs === "number")
		.map((a) => a.adjudicateMs + (a.queueMs ?? 0))
		.sort((x, y) => x - y);

	// 4. What the veto discarded, by KIND. A vetoed scan writes `hits: 0` and puts everything it
	//    threw away in `suppressed` / `suppressedSignals`, so nothing here double-counts. The count
	//    that gates is the credential-shaped names among them; the match multiplicity is reported
	//    as context only, because it is dominated by high-entropy runs inside sops ciphertext --
	//    content the veto exists to drop.
	//
	//    A vetoed scan carrying neither field predates the writer change that added them
	//    (2026-12-12). Such a veto cannot be attributed, so it makes the criterion `no data`
	//    rather than quietly scoring zero suppression.
	const vetoed = scans.filter((s) => s.veto !== null && s.veto !== undefined);
	const discardedSignals = new Map();
	let discardedResults = 0;
	let discardedMatches = 0;
	let vetoesUnattributed = 0;
	for (const scan of vetoed) {
		const names = Array.isArray(scan.suppressedSignals) ? scan.suppressedSignals : [];
		const matches = scan.suppressed ?? 0;
		if (names.length === 0 && matches === 0) {
			if (scan.suppressed === undefined && !Array.isArray(scan.suppressedSignals)) vetoesUnattributed++;
			continue;
		}
		discardedResults++;
		discardedMatches += matches;
		for (const signal of names) {
			discardedSignals.set(signal, (discardedSignals.get(signal) ?? 0) + 1);
		}
	}
	const discardedCredentials = [...discardedSignals].filter(([signal]) => CREDENTIAL_SIGNALS.has(signal));
	const discardedCredentialCount = discardedCredentials.reduce((sum, [, n]) => sum + n, 0);
	// Results that gave the prefilter anything to work with, vetoed or not. Per result, not per
	// match: one sops file is one decision the veto made, not 117.
	const signalBearingResults = scans.filter(
		(s) => (s.hits ?? 0) > 0 || (s.veto != null && ((s.suppressed ?? 0) > 0 || (s.suppressedSignals?.length ?? 0) > 0)),
	).length;

	// 5. Per-tool hit rate. Reported, not gated: it is the number to look at before touching
	//    CONFIDENCE, and a threshold on it would be a second, unrelated judgement.
	const perTool = new Map();
	for (const scan of scans) {
		const row = perTool.get(scan.tool) ?? { tool: scan.tool, scans: 0, withHit: 0, hits: 0 };
		row.scans++;
		if ((scan.hits ?? 0) > 0) row.withHit++;
		row.hits += scan.hits ?? 0;
		perTool.set(scan.tool, row);
	}

	const vetoRate = rate(vetoed.length, scans.length);
	const vetoSuppression = rate(discardedResults, signalBearingResults);
	const timeoutRate = rate(timeouts.length, hitBearing.length);
	const falsePositiveRate = rate(falsePositives, labelled.length);
	const p95 = percentile(latencies, 0.95);

	return {
		sessions: {
			files: sessions.length,
			withDetectorData: sessionsWithData.size,
			required: thresholds.minSessions,
			enough: sessionsWithData.size >= thresholds.minSessions,
			malformedLines: malformed,
			malformedFiles,
			unreadableFiles,
		},
		scans: scans.length,
		adjudications: adjudications.length,
		criteria: {
			falsePositiveRate: {
				name: "false-positive rate among secret verdicts",
				value: falsePositiveRate,
				threshold: thresholds.falsePositiveRate,
				secretVerdicts: secretVerdicts.length,
				cachedSecrets: cachedSecrets.length,
				withheld: withheld.length,
				budgetWithholds: budgetWithholds.length,
				providers: [...new Set(secretVerdicts.map((a) => a.provider).filter(Boolean))].sort(),
				labelled: labelled.length,
				sampleEnough: labelled.length >= thresholds.minSample,
				status:
					labelled.length === 0
						? "unmeasured"
						: labelled.length < thresholds.minSample
							? "insufficient sample"
							: falsePositiveRate <= thresholds.falsePositiveRate
								? "pass"
								: "fail",
			},
			timeoutRate: {
				name: "timeout rate",
				value: timeoutRate,
				threshold: thresholds.timeoutRate,
				timeouts: timeouts.length,
				over: hitBearing.length,
				status: timeoutRate === undefined ? "no data" : timeoutRate <= thresholds.timeoutRate ? "pass" : "fail",
			},
			latencyP95Ms: {
				name: "added latency p95",
				value: p95,
				threshold: thresholds.latencyP95Ms,
				samples: latencies.length,
				p50: percentile(latencies, 0.5),
				status: p95 === undefined ? "no data" : p95 <= thresholds.latencyP95Ms ? "pass" : "fail",
			},
			vetoSuppression: {
				name: "credential signals discarded by a veto",
				// Kind first: one discarded credential is the leak, whatever the ratio says.
				discardedCredentials: Object.fromEntries(discardedCredentials.sort()),
				discardedCredentialCount,
				threshold: thresholds.discardedCredentialSignals,
				signalBearingResults,
				discardedResults,
				rate: vetoSuppression,
				// Context, and labelled as such: match multiplicity, dominated by ciphertext entropy.
				discardedMatches,
				discardedSignalNames: Object.fromEntries([...discardedSignals].sort()),
				vetoesUnattributed,
				vetoed: vetoed.length,
				vetoRate,
				status:
					// No signal-bearing result is nothing measured, and criteria 2 and 3 answer an empty
					// denominator with "no data" too. A gate row that printed `pass` over 0 of 0 would be
					// the same defect class this criterion exists to catch.
					scans.length === 0 || signalBearingResults === 0
						? "no data"
						: vetoesUnattributed > 0
							? "no data"
							: discardedCredentialCount > thresholds.discardedCredentialSignals
								? "fail"
								: "pass",
			},
			perToolHitRate: {
				tools: [...perTool.values()]
					.sort((a, b) => a.tool.localeCompare(b.tool))
					.map((row) => ({ ...row, rate: rate(row.withHit, row.scans) })),
			},
		},
	};
}

/**
 * The secret verdicts to review, newest first, as lines a human can label.
 *
 * Cached verdicts are excluded for the same reason they are excluded from the rate: a re-read of
 * the same bytes is not another observation, and letting them in meant 20 sample slots could be
 * filled by 20 copies of one file.
 */
export function secretSample(adjudications, limit) {
	const secret = adjudications.filter((a) => a.verdict === "secret" && a.cached !== true);
	return secret
		.slice()
		.sort((a, b) => String(b.timestamp ?? "").localeCompare(String(a.timestamp ?? "")))
		.slice(0, limit);
}

function pct(value) {
	return value === undefined ? "n/a" : `${(value * 100).toFixed(2)}%`;
}

/** Paths for a gate reason, capped so one broken tree cannot bury the other reasons. */
function pathSummary(paths) {
	const shown = paths.slice(0, 5).join(", ");
	const more = paths.length - 5;
	return more > 0 ? `${shown} and ${more} more` : shown;
}

function parseArgs(argv) {
	const options = {
		targets: [],
		labels: undefined,
		sample: THRESHOLDS.minSample,
		gate: false,
		allowMalformed: false,
		json: false,
		help: false,
	};
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "--json") options.json = true;
		else if (arg === "--gate") options.gate = true;
		else if (arg === "--allow-malformed") options.allowMalformed = true;
		else if (arg === "--help" || arg === "-h") options.help = true;
		else if (arg === "--labels") options.labels = argv[++i];
		else if (arg === "--sample") options.sample = Number(argv[++i]);
		else if (arg.startsWith("-")) throw new Error(`unknown option ${arg}`);
		else options.targets.push(arg);
	}
	return options;
}

const USAGE = `usage: scan-log-report.mjs [options] [path...]

Reads pi session JSONL and computes the phase-1 gate in §2b of the routing design.
Paths default to $HOME/.pi/agent/sessions.

  --json            emit the summary as JSON instead of a table
  --labels <file>   JSON map -> "fp" | "tp", the human verdict on a secret verdict. Keys are
                    "<session path>#<entry id>" for exactness, or a bare entry id when ids do
                    not collide across the sessions read. Without it the false-positive rate is
                    reported as unmeasured, never as zero.
  --sample <n>      secret verdicts to print for labelling (default ${THRESHOLDS.minSample})
  --gate            exit 1 unless every criterion passed. That includes failing on an
                    unmeasured, under-sampled or no-data criterion -- a rate nobody
                    measured is not a rate that passed -- on fewer than
                    ${THRESHOLDS.minSessions} sessions with detector data, on a malformed
                    session line (a line that could not be parsed may be the entry a
                    criterion needed to see), and on a session file that could not be read.
  --allow-malformed  with --gate, forgive malformed session lines: name them on stderr and
                    evaluate the criteria anyway. Repair or delete the line when you can.
                    A session file that could not be read is NOT forgiven -- an I/O failure
                    is not a corrupted log.
  -h, --help        this text
`;

export function main(argv = process.argv.slice(2)) {
	let options;
	try {
		options = parseArgs(argv);
	} catch (error) {
		console.error(String(error.message ?? error));
		console.error(USAGE);
		return 2;
	}
	if (options.help) {
		console.log(USAGE);
		return 0;
	}

	const targets = options.targets.length > 0 ? options.targets : [path.join(process.env.HOME ?? "", ".pi", "agent", "sessions")];
	const files = findSessionFiles(targets);
	const sessions = files.map(readSession);
	const adjudications = sessions.flatMap((s) =>
		s.entries
			.filter((e) => e.kind === ADJUDICATE)
			.map((e) => ({ ...e.data, id: e.id, session: s.file, timestamp: e.timestamp })),
	);

	let labels = {};
	if (options.labels) {
		try {
			labels = JSON.parse(fs.readFileSync(options.labels, "utf8"));
		} catch (error) {
			console.error(`could not read labels file ${options.labels}: ${error.message ?? error}`);
			return 2;
		}
	}

	const summary = summarise(sessions, labels);

	if (options.json) {
		console.log(JSON.stringify(summary, null, 2));
	} else {
		const c = summary.criteria;
		console.log(`sessions: ${summary.sessions.withDetectorData} with detector data of ${summary.sessions.files} files read`);
		console.log(`entries:  ${summary.scans} scans, ${summary.adjudications} adjudications`);
		if (summary.sessions.malformedLines) console.log(`          (${summary.sessions.malformedLines} malformed lines skipped)`);
		if (summary.sessions.unreadableFiles.length) {
			console.log(`          (${summary.sessions.unreadableFiles.length} session files could not be read)`);
		}
		console.log("");
		console.log(`1. FP rate among secret verdicts  ${pct(c.falsePositiveRate.value)}  (<= ${pct(c.falsePositiveRate.threshold)})  ${c.falsePositiveRate.status}`);
		console.log(
			`     ${c.falsePositiveRate.secretVerdicts} secret verdicts (${c.falsePositiveRate.cachedSecrets} cached re-reads excluded), ${c.falsePositiveRate.withheld} withheld, budget verdicts ${c.falsePositiveRate.budgetWithholds} (classifier-free, outside the rate), ${c.falsePositiveRate.labelled} labelled of ${c.falsePositiveRate.sampleEnough ? "enough" : `${THRESHOLDS.minSample} needed`}`,
		);
		console.log(`2. timeout rate                 ${pct(c.timeoutRate.value)}  (<= ${pct(c.timeoutRate.threshold)})  ${c.timeoutRate.status}`);
		console.log(`     ${c.timeoutRate.timeouts} timeouts over ${c.timeoutRate.over} hit-bearing adjudications`);
		console.log(
			`3. added latency p95            ${c.latencyP95Ms.value ?? "n/a"} ms  (<= ${c.latencyP95Ms.threshold} ms)  ${c.latencyP95Ms.status}`,
		);
		console.log(`     p50 ${c.latencyP95Ms.p50 ?? "n/a"} ms over ${c.latencyP95Ms.samples} adjudications (classify + queue wait)`);
		console.log(
			`4. credential signals vetoed    ${c.vetoSuppression.discardedCredentialCount}  (<= ${c.vetoSuppression.threshold})  ${c.vetoSuppression.status}`,
		);
		console.log(
			`     ${c.vetoSuppression.discardedResults} of ${c.vetoSuppression.signalBearingResults} signal-bearing results had signals discarded by ${c.vetoSuppression.vetoed} vetoes (veto rate ${pct(c.vetoSuppression.vetoRate)}); discarded: ${JSON.stringify(c.vetoSuppression.discardedSignalNames)}; credential-class: ${JSON.stringify(c.vetoSuppression.discardedCredentials)}`,
		);
		if (c.vetoSuppression.discardedMatches > 0 || c.vetoSuppression.vetoesUnattributed > 0) {
			console.log(
				`     context: ${c.vetoSuppression.discardedMatches} discarded matches (mostly high-entropy runs inside ciphertext, not evidence lost)${c.vetoSuppression.vetoesUnattributed > 0 ? `; ${c.vetoSuppression.vetoesUnattributed} vetoes predate the suppressed field and cannot be attributed` : ""}`,
			);
		}
		console.log("5. per-tool hit rate            reported, not gated");
		for (const row of c.perToolHitRate.tools) {
			console.log(`     ${row.tool.padEnd(12)} ${pct(row.rate)} of ${row.scans} results (${row.hits} hits)`);
		}
		if (!summary.sessions.enough) {
			console.log(`\nnot enough data: ${summary.sessions.withDetectorData} sessions with detector data, ${THRESHOLDS.minSessions} required.`);
		}
		const sample = secretSample(adjudications, options.sample);
		if ((c.falsePositiveRate.status === "unmeasured" || c.falsePositiveRate.status === "insufficient sample") && sample.length > 0) {
			console.log('\nsecret verdicts to label (write {"<session>#<id>": "fp"|"tp"} and pass --labels):');
			for (const entry of sample) {
				console.log(
					`  ${entry.session ?? "?"}#${entry.id}  ${entry.tool ?? "?"}  ${entry.signal ?? "no signal"}  provider=${entry.provider ?? "unknown"}  p=${entry.probability ?? "?"}  ${entry.timestamp ?? ""}`,
				);
			}
			if (c.falsePositiveRate.cachedSecrets > 0) {
				console.log(`  (${c.falsePositiveRate.cachedSecrets} cached re-reads of already-judged bytes are not listed: they are not new observations)`);
			}
		}
	}

	if (options.gate) {
		const c = summary.criteria;
		// Fail closed. "no data" and "unmeasured" are in here on purpose: the phase-1 gate exists
		// to say whether the detector is safe to build on, and a criterion that was never computed
		// says nothing, which is not a pass.
		const failing = [c.falsePositiveRate, c.timeoutRate, c.latencyP95Ms, c.vetoSuppression].filter(
			(row) => row.status === "fail" || row.status === "insufficient sample" || row.status === "unmeasured" || row.status === "no data",
		);
		const { malformedLines: malformed, malformedFiles, unreadableFiles } = summary.sessions;
		// A truncated line may be the veto entry criterion 4 needed to see, so a read set that lost
		// one is not a population the gate can pass over -- unless the operator forgives it, in which
		// case the files are still named so the line can be repaired or deleted.
		const forgivenMalformed = options.allowMalformed && malformed > 0;
		if (forgivenMalformed) {
			console.error(
				`gate: forgiven ${malformed} malformed session ${malformed === 1 ? "line" : "lines"} in ${pathSummary(malformedFiles.map((row) => row.file))}`,
			);
		}
		const malformedBlocks = malformed > 0 && !options.allowMalformed;
		if (unreadableFiles.length > 0 || malformedBlocks || !summary.sessions.enough || failing.length > 0) {
			const reasons = [];
			// An unreadable file is an I/O failure, not a corrupted log: no flag forgives it.
			if (unreadableFiles.length > 0) {
				reasons.push(
					`${unreadableFiles.length} session ${unreadableFiles.length === 1 ? "file" : "files"} could not be read: ${pathSummary(unreadableFiles)}`,
				);
			}
			if (malformedBlocks) {
				reasons.push(
					`${malformed} malformed session ${malformed === 1 ? "line" : "lines"} in ${pathSummary(malformedFiles.map((row) => row.file))}`,
				);
			}
			if (!summary.sessions.enough) reasons.push(`${summary.sessions.withDetectorData} of ${THRESHOLDS.minSessions} sessions with detector data`);
			for (const row of failing) reasons.push(`${row.name ?? "criterion"} = ${row.status}`);
			console.error(`gate: FAIL - ${reasons.join("; ")}`);
			return 1;
		}
		// stderr, like the FAIL line above: `--json` promises stdout is the summary document and
		// nothing else, and this line used to break JSON.parse on exactly the run that passed.
		console.error("gate: PASS - every criterion measured and within threshold");
	}
	return 0;
}

if (import.meta.url === `file://${process.argv[1]}`) {
	process.exit(main());
}
