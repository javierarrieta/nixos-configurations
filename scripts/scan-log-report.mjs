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
 * `--gate` makes it a gate: exit 1 when a computable criterion is over threshold or there are
 * too few sessions to say. Without it the exit status is about the script, not the phase.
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
	 * Share of secret-shaped signals a veto threw away rather than adjudicated -- NOT how often
	 * a veto fired. A veto on a sops file containing nothing else suppressed no evidence and
	 * cost nothing; counting it against the gate punishes the vetoes that are working.
	 */
	vetoSuppression: 0.02,
	minSessions: 20,
	minSample: 20,
};

/** Walk a directory tree for session JSONL. Symlinks are not followed. */
export function findSessionFiles(targets) {
	const out = [];
	const walk = (p) => {
		let st;
		try {
			st = fs.statSync(p);
		} catch {
			return;
		}
		if (st.isDirectory()) {
			for (const name of fs.readdirSync(p)) walk(path.join(p, name));
		} else if (st.isFile() && p.endsWith(".jsonl")) {
			out.push(p);
		}
	};
	for (const t of targets) walk(t);
	return out.sort();
}

/** Parse one JSONL file into the detector's custom entries. Malformed lines are counted, not fatal. */
export function readSession(file) {
	const entries = [];
	let malformed = 0;
	let text;
	try {
		text = fs.readFileSync(file, "utf8");
	} catch {
		return { file, entries, malformed: 1 };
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
	let malformed = 0;

	for (const session of sessions) {
		malformed += session.malformed ?? 0;
		let counted = false;
		for (const entry of session.entries) {
			if (entry.kind === SCAN) {
				scans.push({ ...entry.data, session: session.file });
				counted = true;
			} else {
				adjudications.push({ ...entry.data, session: session.file, id: entry.id });
				counted = true;
			}
		}
		if (counted) sessionsWithData.add(session.file);
	}

	// 1. False-positive rate over SECRET VERDICTS. The detector's claim is "this carries a
	//    secret"; that is what a human labels. It used to be a rate over withheld results, and
	//    that denominator is unreachable on a local model: `willWithhold = secret && !local`, so
	//    a host whose dispatched provider is self-hosted records zero withheld however many
	//    false positives it produces -- measured 2026-12-13 on a laptop running halogen, two
	//    false `secret` verdicts and a `withheld` count of zero, which the criterion reported as
	//    "unmeasured" forever. `withheld` stays reported: it is the subset that actually changed
	//    the transcript.
	const secretVerdicts = adjudications.filter((a) => a.verdict === "secret");
	const withheld = adjudications.filter((a) => a.withheld === true);
	const labelled = secretVerdicts.filter((a) => labels[a.id] === "fp" || labels[a.id] === "tp");
	const falsePositives = labelled.filter((a) => labels[a.id] === "fp").length;

	// 2. Timeout rate, over hit-bearing results. An adjudication with no `hits` field was a
	//    single-window call whose hits the scan already counted, so fall back to the scan.
	const hitBearing = adjudications.filter((a) => (a.hits ?? 1) >= 1 && a.cached !== true);
	const timeouts = adjudications.filter((a) => a.cause === "timeout");

	// 3. Added latency: the classify call plus the queue wait. A cached verdict made no call,
	//    so it is not a latency observation.
	const latencies = adjudications
		.filter((a) => typeof a.adjudicateMs === "number")
		.map((a) => a.adjudicateMs + (a.queueMs ?? 0))
		.sort((x, y) => x - y);

	// 4. What the veto discarded. The rate that matters is not how often a veto fired -- one on a
	//    sops file with nothing else in it suppressed zero evidence -- but how much of the
	//    prefilter's work it threw away. The denominator is every signal the prefilter saw: the
	//    hits on results that went on to adjudicate, plus the hits a veto suppressed. A vetoed
	//    scan records `hits: 0` and its discarded count in `suppressed`, so the two terms do not
	//    overlap.
	const vetoed = scans.filter((s) => s.veto !== null && s.veto !== undefined);
	const suppressedHits = vetoed.reduce((sum, s) => sum + (s.suppressed ?? 0), 0);
	const seenHits = scans.reduce((sum, s) => sum + (s.hits ?? 0), 0);
	const suppressedSignals = new Map();
	for (const scan of vetoed) {
		for (const signal of scan.suppressedSignals ?? []) {
			suppressedSignals.set(signal, (suppressedSignals.get(signal) ?? 0) + 1);
		}
	}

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
	const vetoSuppression = rate(suppressedHits, seenHits + suppressedHits);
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
		},
		scans: scans.length,
		adjudications: adjudications.length,
		criteria: {
			falsePositiveRate: {
				value: falsePositiveRate,
				threshold: thresholds.falsePositiveRate,
				secretVerdicts: secretVerdicts.length,
				withheld: withheld.length,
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
				value: timeoutRate,
				threshold: thresholds.timeoutRate,
				timeouts: timeouts.length,
				over: hitBearing.length,
				status: timeoutRate === undefined ? "no data" : timeoutRate <= thresholds.timeoutRate ? "pass" : "fail",
			},
			latencyP95Ms: {
				value: p95,
				threshold: thresholds.latencyP95Ms,
				samples: latencies.length,
				p50: percentile(latencies, 0.5),
				status: p95 === undefined ? "no data" : p95 <= thresholds.latencyP95Ms ? "pass" : "fail",
			},
			vetoSuppression: {
				value: vetoSuppression,
				threshold: thresholds.vetoSuppression,
				suppressedHits,
				signals: seenHits + suppressedHits,
				suppressedSignals: Object.fromEntries([...suppressedSignals].sort()),
				// Context only. A high veto rate with nothing suppressed is a working veto.
				vetoed: vetoed.length,
				vetoRate,
				status: vetoSuppression === undefined ? "no data" : vetoSuppression <= thresholds.vetoSuppression ? "pass" : "fail",
			},
			perToolHitRate: {
				tools: [...perTool.values()]
					.sort((a, b) => a.tool.localeCompare(b.tool))
					.map((row) => ({ ...row, rate: rate(row.withHit, row.scans) })),
			},
		},
	};
}

/** The secret verdicts to review, newest first, as lines a human can label. */
export function secretSample(adjudications, limit) {
	const secret = adjudications.filter((a) => a.verdict === "secret");
	return secret.slice(-limit).reverse();
}

function pct(value) {
	return value === undefined ? "n/a" : `${(value * 100).toFixed(2)}%`;
}

function parseArgs(argv) {
	const options = { targets: [], labels: undefined, sample: THRESHOLDS.minSample, gate: false, json: false, help: false };
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "--json") options.json = true;
		else if (arg === "--gate") options.gate = true;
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
  --labels <file>   JSON map of adjudicate entry id -> "fp" | "tp" (the human verdict
                    on a secret verdict). Without it the false-positive rate is
                    reported as unmeasured, never as zero.
  --sample <n>      secret verdicts to print for labelling (default ${THRESHOLDS.minSample})
  --gate            exit 1 if a computable criterion is over threshold, or there are
                    fewer than ${THRESHOLDS.minSessions} sessions with detector data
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
	const adjudications = sessions.flatMap((s) => s.entries.filter((e) => e.kind === ADJUDICATE).map((e) => ({ ...e.data, id: e.id })));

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
		console.log("");
		console.log(`1. false positives in secret    ${pct(c.falsePositiveRate.value)}  (<= ${pct(c.falsePositiveRate.threshold)})  ${c.falsePositiveRate.status}`);
		console.log(
			`     ${c.falsePositiveRate.secretVerdicts} secret verdicts (${c.falsePositiveRate.withheld} withheld), ${c.falsePositiveRate.labelled} labelled of ${c.falsePositiveRate.sampleEnough ? "enough" : `${THRESHOLDS.minSample} needed`}`,
		);
		console.log(`2. timeout rate                 ${pct(c.timeoutRate.value)}  (<= ${pct(c.timeoutRate.threshold)})  ${c.timeoutRate.status}`);
		console.log(`     ${c.timeoutRate.timeouts} timeouts over ${c.timeoutRate.over} hit-bearing adjudications`);
		console.log(
			`3. added latency p95            ${c.latencyP95Ms.value ?? "n/a"} ms  (<= ${c.latencyP95Ms.threshold} ms)  ${c.latencyP95Ms.status}`,
		);
		console.log(`     p50 ${c.latencyP95Ms.p50 ?? "n/a"} ms over ${c.latencyP95Ms.samples} adjudications (classify + queue wait)`);
		console.log(`4. veto suppression           ${pct(c.vetoSuppression.value)}  (<= ${pct(c.vetoSuppression.threshold)})  ${c.vetoSuppression.status}`);
		console.log(
			`     ${c.vetoSuppression.suppressedHits} of ${c.vetoSuppression.signals} signals discarded by ${c.vetoSuppression.vetoed} vetoes (veto rate ${pct(c.vetoSuppression.vetoRate)}): ${JSON.stringify(c.vetoSuppression.suppressedSignals)}`,
		);
		console.log("5. per-tool hit rate            reported, not gated");
		for (const row of c.perToolHitRate.tools) {
			console.log(`     ${row.tool.padEnd(12)} ${pct(row.rate)} of ${row.scans} results (${row.hits} hits)`);
		}
		if (!summary.sessions.enough) {
			console.log(`\nnot enough data: ${summary.sessions.withDetectorData} sessions with detector data, ${THRESHOLDS.minSessions} required.`);
		}
		if (c.falsePositiveRate.status === "unmeasured" && secretSample(adjudications, options.sample).length > 0) {
			console.log("\nsecret verdicts to label (write {\"<id>\": \"fp\"|\"tp\"} and pass --labels):");
			for (const entry of secretSample(adjudications, options.sample)) {
				console.log(`  ${entry.id}  ${entry.tool}  provider=${entry.provider ?? "unknown"}  p=${entry.probability ?? "?"}`);
			}
		}
	}

	if (options.gate) {
		const c = summary.criteria;
		const failing = [c.falsePositiveRate, c.timeoutRate, c.latencyP95Ms, c.vetoSuppression].filter(
			(row) => row.status === "fail" || row.status === "insufficient sample" || row.status === "unmeasured",
		);
		if (!summary.sessions.enough || failing.length > 0) return 1;
	}
	return 0;
}

if (import.meta.url === `file://${process.argv[1]}`) {
	process.exit(main());
}
