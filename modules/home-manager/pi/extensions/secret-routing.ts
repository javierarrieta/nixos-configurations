/**
 * Content-aware secret detection: the prefilter plus one classifier call per hit result.
 *
 * Managed by home-manager -- linked read-only into ~/.pi/agent/extensions/ by
 * `piExtensionNames`. Edit the repo copy; the linked file cannot be edited.
 *
 * Design doc: docs/superpowers/specs/2026-12-10-pi-classifier-taint-routing-design.md
 *
 * WHAT THIS FILE IS, TODAY
 *
 * The detector: `tool_result` scans the text blocks of a gated result, and when the
 * prefilter hits, one `classify()` call decides whether the result carries a
 * credential. On a **remote** dispatch a secret verdict replaces the content with a
 * placeholder, so the bytes never reach the outgoing request; on a local dispatch the
 * content passes and the session is tainted, because a local model already read it.
 * Every scan and every adjudication is appended as a `custom` entry, so the numbers
 * that set `CONFIDENCE`, `WINDOW_BYTES` and the per-turn caps come from use.
 *
 * A withheld result is re-imposed at request time by a `context_with_system` re-scan, so a
 * second extension that restores the original text cannot put it back in an outgoing
 * request whatever order the two `tool_result` handlers ran in (design doc §7). An operator
 * clear releases matching fingerprints and turns their placeholders into retryable notices.
 *
 * WHY A PREFILTER AND NOT A CLASSIFIER CALL PER RESULT
 *
 * A network call per tool result is not affordable (measured: 0.4-0.6 s round
 * trip). The prefilter is deterministic, in-process, and runs on every gated
 * result; the classifier is the precision stage that runs only on a hit. The
 * prefilter is therefore the recall bottleneck, and it is deliberately wide.
 *
 * HITS AND VETOES
 *
 * A **veto** is content that is secret-shaped and approved for disclosure. The set
 * is closed on purpose: a wrong veto is a false negative, which is the expensive
 * direction, so nothing joins it without a measurement.
 *
 * FAILURE IS FAIL-OPEN, EXCEPT FOR A THROW
 *
 * `classify()` does not throw: a dead endpoint is a result with `stopReason: "error"`
 * and empty answers, so the dereference is guarded and the content passes with one
 * notify. A *throw* is different -- pi logs an extension error and continues, which
 * would send the original bytes and look exactly like a clean result -- so the
 * handler's top-level catch withholds on a remote or unknown dispatch and never
 * rethrows.
 *
 * WHAT THIS FILE DOES NOT DO
 *
 * - It does not block the tool. The command has already run by the time
 *   `tool_result` fires.
 * - It does not clear a taint. Only the operator's `/secret-guard-clear` writes a
 *   `secret-routing.clear` entry.
 * - It does not adjudicate a tool outside the gated set, and it never sends an image
 *   block to the classifier.
 * - It does not register on a host that has not opted in: no `providers.typesafe`
 *   in models.json means no handlers at all, so an unopted host loads this file
 *   and nothing happens.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { createHash } from "node:crypto";
import {
	clearedContentHashes,
	dispatchedProvider,
	localProviderInfo,
	providerIsLocal,
	sessionTaint,
} from "./sops-routing-guard.ts";

/** The scan log's entry type. Read by nothing -- it is the measurement, not state. */
const SCAN_ENTRY = "secret-routing.scan";
/** The adjudication log's entry type. Also read by nothing, for the same reason. */
const ADJUDICATE_ENTRY = "secret-routing.adjudicate";
/**
 * The ledger entry a detector taint writes. The guard folds this `customType`, so the
 * two files must agree on the string; `sessionTaint` is what the tests assert against,
 * which is why a typo here fails the suite rather than silently un-gating the session.
 */
const TAINT_ENTRY = "secret-routing.taint";

/** The classifier the design names. `typesafe` is a pi built-in provider, overridden in place. */
const CLASSIFIER_PROVIDER = "typesafe";
const CLASSIFIER_MODEL = "jev-latest";

/** The gated set, matching the guard's. `kubectl`, `terraform` and `journalctl` all arrive through bash. */
const GATED_TOOLS = new Set(["read", "bash", "grep"]);

// Constants in this file, not Nix options. Ownership of each is split: CONFIDENCE comes
// from the labelled sample (design doc §12 item 2), the window and per-turn caps from
// phase 1's scan log, and TIMEOUT_MS from probe P6 (§9 bullet 13). All six are
// provisional.
const CONFIDENCE = 0.8; // provisional; the probability of `true`. Measured 2026-12-12 against
// the live endpoint (design doc §6.3): three of nine clean fixtures scored 0.934-0.953 and no
// value in 0.5-0.9 moved a verdict. Treat this as a misses/false-positive-floor trade, not as the
// fix for the false-positive rate -- the x509 case fires against its own stated criteria.

/**
 * The one `bool` question, written once. The verdict memo hashes this text (decision 18),
 * so rewording it invalidates every verdict cached under the old wording. Inlining it in
 * the `classify()` call would let the key and the call drift apart, which is the failure
 * the key exists to prevent.
 */
const CLASSIFIER_INSTRUCTIONS =
	"`text` contains a credential, private key, token or password value that " +
	"would grant access if it were sent to a third party.";
const CLASSIFIER_CRITERIA = {
	true: "such a value appears",
	false:
		"ordinary source, config, hashes, sops ciphertext, certificates and " +
		"public keys, logs, or documentation",
};
const TIMEOUT_MS = 4000; // one request (maxRetries is 0 -- the two are a pair). Was 1500,
// raised 2026-12-15 after the session ledger showed the deadline slicing the latency
// distribution instead of bounding its tail: 118 of 169 adjudications from a Coder workspace
// hit the wall (all `cause: "timeout"`, adjudicateMs 1510-1530), and the *answered* calls
// alone ran p50 1019 ms / p90 1450 / max 1498 -- the whole distribution had moved past 1500,
// so the budget was paying its latency on every hit and getting no judgement for it. The
// earlier figures below are superseded, not wrong: 2026-12-12 measured p95 495-965 ms and
// median 403-797 ms from the same position, so jev's inference latency roughly doubled in
// three days; if it drifts again, 4000 will show the same pileup at its edge. The operator
// accepted up to 4 s of stall on a hit-bearing result against LLM conversation latency --
// the fail-open path already paid 1.5 s for an `unavailable`, so the extra 2.5 s buys the
// verdict. §2b's p95 <= 1000 ms gate is now known to be unmeetable from this position; the
// gate, not just the constant, needs P6's laptop figure before either is settled again.
// Historical: round trip 0.40-0.42 s from the workspace and 0.55-0.59 s from a second host.
const WINDOW_BYTES = 512; // half-width: the window is +/- this around a hit
const MAX_WINDOWS = 8; // hits per result, and windows per adjudication
const MAX_PER_TURN = 12; // adjudications admitted per user message
const MAX_CONCURRENT = 4; // adjudications in flight at once
/**
 * Verdict memo size. The classifier is deterministic on this engine (measured
 * 2026-12-11: the same request returned the same probability to all sixteen digits on
 * four calls), so a content hash is a sound key **for the model that produced it** -- see
 * `servedModel` below, which is what keeps that qualifier from being decorative. An
 * unbounded map keyed by every byte scanned is a leak with a long session behind it,
 * which is why this is an LRU with a cap rather than a Map that only grows.
 */
const MEMO_LIMIT = 256;

/**
 * Secret-shaped signals. Deliberately wide: the classifier is the precision stage,
 * so a hit here costs one adjudication, while a miss here costs recall that nothing
 * downstream can recover.
 */
const HIT_SIGNALS: Array<{ re: RegExp; signal: string }> = [
	{ re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY/, signal: "private-key" },
	{ re: /AGE-SECRET-KEY-/, signal: "age-key" },
	{ re: /\bAKIA[0-9A-Z]{16}\b/, signal: "aws-key-id" },
	{ re: /\bghp_[A-Za-z0-9]{20,}/, signal: "github-token" },
	{ re: /\bxox[baprs]-/, signal: "slack-token" },
	{ re: /\bK10[0-9a-f]{20,}/, signal: "k3s-token" },
	{ re: /password\s*=/i, signal: "password-assignment" },
	{ re: /\bpasswd\b/i, signal: "passwd" },
	{ re: /\btoken\s*=\s*(?:"[^"]*"|'[^']*'|[^\s]+)/i, signal: "token-assignment" },
	{ re: /\bsecret\s*=/i, signal: "secret-assignment" },
	{ re: /api[_-]?key/i, signal: "api-key" },
	{ re: /authorization\s*:/i, signal: "authorization-header" },
	{ re: /\bbearer\s+(?:"[^"]*"|'[^']*'|[^\s]+)/i, signal: "bearer-token" },
	{ re: /ssh-rsa AAAA/, signal: "ssh-public-key" },
];

/**
 * The closed veto set. `ENC[` is sops ciphertext: the most-read secret-shaped
 * content in this repo, and safe to disclose. A hash is a fingerprint, not a
 * credential. A certificate block carries no private key.
 */
const VETO_SIGNALS: Array<{ re: RegExp; signal: string }> = [
	{ re: /ENC\[/, signal: "sops-ciphertext" },
	{ re: /\bsha(1|256|512)-[A-Za-z0-9+/=]{8,}/, signal: "sri-hash" },
	{ re: /\b[0-9abcdfghijklmnpqrsvwxyz]{52}\b/, signal: "nix-base32-hash" },
];

/** A certificate with no private key beside it. Checked as a whole text, not per line. */
const CERTIFICATE = /-----BEGIN CERTIFICATE-----/;
const PRIVATE_KEY = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY/;

/** Long base64/hex-looking runs, for the entropy check. A slash is both a path
 * separator and a standard-base64 character; `isEntropyHit` decides between them. */
const ENTROPY_RUN = /[A-Za-z0-9+/=_-]{32,}/;
/** A Nix store hash is a content address, not a credential. Mask only the hash
 * during entropy scanning with spaces (outside ENTROPY_RUN), so the hash cannot
 * dilute the entropy of an adjacent token in the same path component; the path
 * and every other signal keep their original offsets and text. */
const NIX_STORE_HASH = /(\/nix\/store\/)[0-9abcdfghijklmnpqrsvwxyz]{32}(?=-)/g;
/** 4.0 bits per character is high for base64 of prose or a hash, low for random key material. */
const ENTROPY_THRESHOLD = 4.0;

/** One match inside a result: where it starts, how long it is, which signal fired. */
type Hit = { index: number; length: number; signal: string };
type ScanResult = { hit?: string; veto?: string; hits: Hit[]; suppressed?: Hit[]; benign?: Hit[] };

/**
 * Why a `classify()` result is not a verdict. The result carries no dedicated field for this,
 * so the split is inferred: `aborted` is attributed to the one deadline this call sets
 * (`timeoutMs`), because an operator interrupt is indistinguishable from it here, and an
 * `error` counts as a timeout only when its message says so. Probe P6 is what would replace
 * the inference with a measurement; until then a laptop on a hotel wifi and a dead endpoint are
 * separated by a string match, and that is recorded rather than hidden.
 */
function classifyCause(result: { stopReason?: string; errorMessage?: string } | undefined): "timeout" | "error" | "shape" {
	if (result?.stopReason === "aborted") return "timeout";
	if (result?.stopReason === "error") {
		return /timed? out|timeout|deadline|etimedout/i.test(result.errorMessage ?? "") ? "timeout" : "error";
	}
	// `stop` with an answer that is not the `bool` asked for, or no answer at all.
	return "shape";
}

/**
 * What one adjudication concluded.
 *
 * `outcome` is the only field the handler branches on; the rest is what the
 * measurement needs. `verdict` is the string written to the adjudication entry, so a
 * taint caused by a budget is distinguishable in the log from one the classifier
 * called.
 */
type Verdict = {
	outcome: "secret" | "clean" | "unavailable";
	verdict: string;
	windows: number;
	probability?: number;
	hits?: number;
	/** Which cap produced a "secret" outcome with no adjudication behind it. */
	budget?: "hits" | "turn";
	cached?: boolean;
	why?: string;
	/**
	 * Why an `unavailable` is unavailable (§2b). A timeout, a 5xx, an unresolvable model and a
	 * wrong-shaped answer all used to collapse into one `unavailable`, and the timeout gate is
	 * a rate over timeouts specifically. The fail-closed catch writes its own entry with
	 * `cause: "throw"` rather than one of these: `classify()` does not throw, so a throw is the
	 * detector failing around the call and is not a call observation for the timeout rate.
	 */
	cause?: "timeout" | "error" | "no-model" | "shape";
	/** Wall time of the `classify()` call, and the wait for a `MAX_CONCURRENT` slot (§2b). */
	adjudicateMs?: number;
	queueMs?: number;
	/** Requested and served classifier identity; null catalog fields mean no lookup occurred. */
	classifier: ClassifierMetadata;
};

type ClassifierMetadata = {
	classifierRequested: string;
	classifierProvider: string | null;
	classifierModel: string | null;
	classifierBaseUrl: string | null;
	classifierServed: string | null;
};

type ClassifierLike = { provider?: string; id?: string; baseUrl?: string };

function safeClassifierBaseUrl(value?: string): string | null {
	if (!value) return null;
	try {
		const url = new URL(value);
		// A route is useful telemetry; userinfo, query parameters and fragments are not.
		url.username = "";
		url.password = "";
		url.search = "";
		url.hash = "";
		return url.toString();
	} catch {
		return null;
	}
}

function classifierMetadata(classifier: ClassifierLike | undefined, served?: string | null): ClassifierMetadata {
	return {
		classifierRequested: `${CLASSIFIER_PROVIDER}/${CLASSIFIER_MODEL}`,
		classifierProvider: classifier?.provider ?? null,
		classifierModel: classifier?.id ?? null,
		classifierBaseUrl: safeClassifierBaseUrl(classifier?.baseUrl),
		classifierServed: served ?? null,
	};
}

/** Shannon entropy of a string, in bits per character. */
function entropy(value: string): number {
	const counts = new Map<string, number>();
	for (const char of value) counts.set(char, (counts.get(char) ?? 0) + 1);
	let bits = 0;
	for (const count of counts.values()) {
		const p = count / value.length;
		bits -= p * Math.log2(p);
	}
	return bits;
}

/**
 * Whether a candidate run is high-entropy enough to be a hit.
 *
 * A path listing joins several low-entropy components with `/` into one long run, so
 * slashes split the candidate. But `/` is also standard-base64 alphabet: a base64
 * value that contains one still hits when a component is itself high-entropy, or the
 * full run carries base64 markers (`+`/`=`) and is high-entropy overall.
 */
function isEntropyHit(run: string): boolean {
	if (!run.includes("/")) return entropy(run) >= ENTROPY_THRESHOLD;
	if (run.split("/").some((part) => entropy(part) >= ENTROPY_THRESHOLD)) return true;
	return /[+=]/.test(run) && entropy(run) >= ENTROPY_THRESHOLD;
}

/**
 * Scan one gated result's text.
 *
 * Vetoes win over hits for the same text: an `ENC[...]` blob in a file that also
 * mentions `password=` is sops ciphertext and a config line, not a live
 * credential, and sending it to the classifier would be the false positive the
 * veto set exists to avoid.
 *
 * Every hit carries its offset, because the adjudication windows are built around
 * where the hits are -- the head of a 200 KiB file is not the part that needs judging.
 */
function scanText(text: string): ScanResult {
	if (text.length === 0) return { hits: [] };
	// Hits are collected **before** the veto branches, because a veto has to report what it
	// suppressed (§6.2, assertion 32). A veto that logs zero is a line saying "no evidence of a
	// problem" at every true rate, which makes the accepted trade unmeasurable -- and a veto is
	// not rare here: every sops file read is one. This is prefilter work, in-process, on bytes
	// already in memory; it costs no classifier call, which is the thing the veto exists to skip.
	const { hits, benign } = collectHits(text);
	for (const { re, signal } of VETO_SIGNALS) {
		if (re.test(text)) return { veto: signal, hits: [], suppressed: hits, benign };
	}
	if (CERTIFICATE.test(text) && !PRIVATE_KEY.test(text)) return { veto: "certificate", hits: [], suppressed: hits, benign };
	return { hit: hits[0]?.signal, hits, benign };
}

/**
 * Source code often names a credential without containing its value. Only these
 * non-literal references and explicit placeholders are filtered; literal assignments
 * still reach the classifier.
 */
const SHELL_REFERENCE_SOURCE = String.raw`(?:\$\([^\n]*\)|\$\{[^}]*\}|\$[A-Za-z_][A-Za-z0-9_]*|\x60[^\x60\n]*\x60|stub-token)`;
// A quoted reference ends at its closing quote, so trailing command text (`curl -H
// "Authorization: Bearer $TOKEN" https://...`) is still a benign reference. A bare
// reference ends at a line end or a shell line continuation (`\\` + newline) -- a
// lone backslash is not a terminator, because `$TOKEN\suffix` concatenates literal
// text onto the expansion. Whitespace followed by more text after a bare reference is
// not filtered either: only a complete line-end reference is benign.
const BENIGN_TOKEN = new RegExp(
	String.raw`token\s*=\s*(?:(?:"${SHELL_REFERENCE_SOURCE}"|'${SHELL_REFERENCE_SOURCE}')(?=[\s;|&)]|$)|${SHELL_REFERENCE_SOURCE}(?=["'](?:[\s;|&)]|$)|[ \t]*(?:\\\r?\n|\r?\n|$)))`,
	"iy",
);
const BENIGN_BEARER = new RegExp(
	String.raw`(?:authorization\s*:\s*)?bearer\s+(?:(?:"${SHELL_REFERENCE_SOURCE}"|'${SHELL_REFERENCE_SOURCE}')(?=[\s;|&)]|$)|${SHELL_REFERENCE_SOURCE}(?=["'](?:[\s;|&)]|$)|[ \t]*(?:\\\r?\n|\r?\n|$|-H\b)))`,
	"iy",
);

/** Every prefilter signal in the text, in offset order. Split out so a veto can count them.
 * `benign` carries the hits dropped by the shell-reference filter so the scan log can
 * report the suppression rate -- the trade is only measurable if it is counted. */
function collectHits(text: string): { hits: Hit[]; benign: Hit[] } {
	const hits: Hit[] = [];
	const benignHits: Hit[] = [];
	for (const { re, signal } of HIT_SIGNALS) {
		// A fresh global copy per pass: `matchAll` inherits `lastIndex` from the regex it
		// is given, and the module-level regexes are also used bare by `test()`.
		for (const match of text.matchAll(new RegExp(re.source, `${re.flags.replace("g", "")}g`))) {
			// Sticky expressions anchor at the hit offset without copying the rest
			// of the result. A complete shell reference/placeholder is filtered;
			// extra literal text prevents the match and preserves the hit.
			const benign =
				signal === "token-assignment"
					? BENIGN_TOKEN
					: signal === "authorization-header" || signal === "bearer-token"
						? BENIGN_BEARER
						: undefined;
			if (benign) {
				benign.lastIndex = match.index ?? 0;
				if (benign.test(text)) {
					benignHits.push({ index: match.index ?? 0, length: match[0].length, signal });
					continue;
				}
			}
			hits.push({ index: match.index ?? 0, length: match[0].length, signal });
		}
	}
	const entropyText = text.replace(NIX_STORE_HASH, (_match, prefix: string) => prefix + " ".repeat(32));
	for (const match of entropyText.matchAll(new RegExp(ENTROPY_RUN.source, "g"))) {
		const run = match[0];
		if (isEntropyHit(run)) {
			hits.push({ index: match.index ?? 0, length: run.length, signal: "high-entropy" });
		}
	}
	hits.sort((a, b) => a.index - b.index);
	return { hits, benign: benignHits };
}

/**
 * The bytes one adjudication sends: `+/-WINDOW_BYTES` around each hit, with overlaps
 * merged so a cluster of hits is judged once rather than per hit.
 */
function windowsFor(text: string, hits: Hit[]): string[] {
	const spans = hits
		.map((hit): [number, number] => [
			Math.max(0, hit.index - WINDOW_BYTES),
			Math.min(text.length, hit.index + hit.length + WINDOW_BYTES),
		])
		.sort((a, b) => a[0] - b[0]);
	const merged: Array<[number, number]> = [];
	for (const [start, end] of spans) {
		const last = merged[merged.length - 1];
		if (last && start <= last[1]) last[1] = Math.max(last[1], end);
		else merged.push([start, end]);
	}
	return merged.map(([start, end]) => text.slice(start, end));
}

/** Text blocks only. `content` is `(TextContent | ImageContent)[]`, and an image is never adjudicated. */
function textOf(content: unknown): string {
	if (!Array.isArray(content)) return "";
	const parts: string[] = [];
	for (const block of content as Array<{ type?: string; text?: string }>) {
		if (block?.type === "text" && typeof block.text === "string") parts.push(block.text);
	}
	return parts.join("\n");
}

/** A non-secret identity for the model-visible result content. */
function contentFingerprint(content: unknown): string {
	const identity = JSON.stringify(content);
	return createHash("sha256").update(identity).digest("hex");
}

/**
 * The placeholder a withheld result is replaced with.
 *
 * It must end the attempt rather than invite a retry: a withheld result the agent
 * treats as a transient failure becomes a loop. The remedy is addressed to the
 * operator because a model cannot change its own model, and phase 1 has no router, so
 * the instruction is `/model` -- the `/route-pin` sentence is phase-2 text (design doc
 * §5a).
 */
function placeholderText(reason: string): string {
	return (
		`[secret-routing] result withheld: ${reason}. The content was not sent to a remote model. ` +
		"Do not retry it on this model. To read it, switch to a local model with /model and re-read it, " +
		"or have the operator clear a false positive with /secret-guard-clear."
	);
}

function withheld(reason: string): { content: Array<{ type: "text"; text: string }> } {
	return { content: [{ type: "text", text: placeholderText(reason) }] };
}

const RELEASED_TEXT =
	"[secret-routing] result released by /secret-guard-clear. The operator approved this content; re-read it if needed.";

export default function (pi: ExtensionAPI) {
	// The enable signal is the file, not a runtime flag: Nix's `pi.classifier` path emits
	// `providers.typesafe` only when the host supplied a key, and `localProviderInfo`
	// reads the same models.json the guard reads. No `ctx` exists here (this runs at
	// extension load), which is why the guard's exported reader is the right one.
	//
	// It is PRESENCE, not the key: the detector cannot see the credential at load. So a
	// host that sets `pi.extraProviders.typesafe` with no key still registers the
	// detector, and every hit then takes the fail-open "unavailable" path (one notice per
	// session) rather than disabling it. The key is what makes the path work, not what
	// turns it on.
	let enabled = false;
	try {
		enabled = localProviderInfo().providers.includes("typesafe");
	} catch {
		enabled = false;
	}
	if (!enabled) return;

	// Notify latches. One notice per session is the design's rule for a detector that
	// cannot judge, so the tenth timeout does not bury the first.
	let announcedUnavailable = false;
	let announcedError = false;
	// One user message is one turn: `input` resets this, `tool_result` spends from it.
	let admittedThisTurn = 0;
	// Verdict memo: hash(windows, served model, prompt text, threshold) -> isSecret, in
	// insertion order so the eviction is LRU.
	const memo = new Map<string, boolean>();
	// The classifier the last cached verdict was produced by, as `provider/model`.
	//
	// `jev-latest` is an alias: probe P1 measured it and `jevos-v5` naming one model on one
	// endpoint, and the design expects the alias to be repointed at a successor. A key built
	// from the id passed to `findOfType` is therefore unchanged by the very swap decision 18
	// exists to detect, and a stale "not secret" would be served from the cache with no
	// request and no log line. The field that moves is `ClassifierResult.model`, which is
	// only known after the call, so the memo remembers it and drops every entry the moment
	// it changes.
	let servedModel: string | undefined;
	/**
	 * Withheld results, by `toolCallId`, for the re-scan in `context_with_system`.
	 *
	 * `tool_result` patches chain in filesystem order and the last full `content` wins, and
	 * pi discovers extensions with an unsorted directory read, so a handler loaded after
	 * this one can restore text that was withheld. The re-scan is the defence, and the id
	 * is the only identity it can use: the placeholder marker is exactly what a restoring
	 * handler removes, so the marker is absent in the one case the defence exists for.
	 *
	 * Entries survive `/resume` and `/fork`, because those transcripts carry the placeholder
	 * this map owns. `/reload` starts with an empty map, so `session_start` rebuilds entries
	 * from the ledger fields on withheld adjudication records. A matching operator clear
	 * marks only entries whose content fingerprint was approved as released; session
	 * replacement alone does not clear them. Released entries retain their reason and hash
	 * so every request can rewrite the old placeholder without retaining the content bytes.
	 * Not capped: one entry per *withheld* result, not per scanned one (§9 bullet 16).
	 */
	type WithheldResult = { reason: string; contentHash?: string; released?: boolean };
	const withheldResults = new Map<string, WithheldResult>();

	// Adjudications queue for a slot. pi runs tool calls in parallel, so a single turn
	// can carry many hit-bearing results and MAX_CONCURRENT is what bounds the burst.
	let active = 0;
	const waiting: Array<() => void> = [];

	function acquire(): Promise<void> {
		if (active < MAX_CONCURRENT) {
			active++;
			return Promise.resolve();
		}
		return new Promise<void>((resolve) => waiting.push(resolve));
	}

	function release(): void {
		// Hand the slot straight to the next waiter rather than decrementing and letting
		// it race: `active` counts occupied slots, not running calls.
		const next = waiting.shift();
		if (next) next();
		else active--;
	}

	function memoGet(key: string): boolean | undefined {
		const value = memo.get(key);
		if (value === undefined) return undefined;
		memo.delete(key);
		memo.set(key, value);
		return value;
	}

	function memoSet(key: string, value: boolean): void {
		memo.delete(key);
		memo.set(key, value);
		while (memo.size > MEMO_LIMIT) {
			const oldest = memo.keys().next();
			if (oldest.done) break;
			memo.delete(oldest.value);
		}
	}

	/**
	 * The ledger write. The guard's fold is the truth, so a taint already on the branch
	 * is not written again -- otherwise a busy sweep adds one entry per withheld result,
	 * and the growth §9 bullet 16 accepts is for measurement, not for repetition.
	 */
	function appendTaint(ctx: ExtensionContext, reason: string, contentHash?: string): void {
		if (sessionTaint(ctx).tainted) return;
		// `from` is the *dispatched* model, never the selected one: under a virtual model
		// `ctx.model` is the router, and a revert target has to name something that ran.
		pi.appendEntry(TAINT_ENTRY, {
			reason,
			from: dispatchedProvider(ctx),
			...(contentHash !== undefined ? { contentHash } : {}),
		});
	}

	function notifyUnavailableOnce(ctx: ExtensionContext, why: string): void {
		if (announcedUnavailable) return;
		announcedUnavailable = true;
		ctx.ui.notify(
			`secret-routing: the classifier did not answer (${why}), so this result passed unjudged. The detector ` +
				"stays on and will ask again on the next hit; every scan is still logged. This notice is shown once per session.",
			"warning",
		);
	}

	/**
	 * One adjudication: budget checks, memo, a queue slot, one `classify()`.
	 *
	 * The budget branch is **before** any slice. Truncating to the first MAX_WINDOWS hits
	 * would adjudicate a ninth of a `printenv` sweep and pass the rest, which is the
	 * dropping decision 17 rejects; exceeding the budget taints instead.
	 */
	async function adjudicate(ctx: ExtensionContext, text: string, hits: Hit[]): Promise<Verdict> {
		if (hits.length > MAX_WINDOWS) {
			return {
				outcome: "secret",
				verdict: "budget exceeded",
				windows: 0,
				hits: hits.length,
				budget: "hits",
				classifier: classifierMetadata(undefined, servedModel),
			};
		}
		const windows = windowsFor(text, hits).slice(0, MAX_WINDOWS);
		const payload = windows.join("\n---\n");
		// Decision 18: the key carries everything that can change the verdict, not just the
		// bytes. Before this, editing the prompt or retuning CONFIDENCE left every verdict
		// cached earlier in the session in play, and the session could withhold on a threshold
		// that no longer exists.
		const modelTag = servedModel ?? `${CLASSIFIER_PROVIDER}/${CLASSIFIER_MODEL}`;
		const key = createHash("sha256")
			.update(
				[
					payload,
					modelTag,
					CLASSIFIER_INSTRUCTIONS,
					CLASSIFIER_CRITERIA.true,
					CLASSIFIER_CRITERIA.false,
					String(CONFIDENCE),
				].join("\u0000"),
			)
			.digest("hex");
		const memoized = memoGet(key);
		if (memoized !== undefined) {
			// A cached verdict costs no request, so it spends no per-turn slot: the budget
			// exists to bound network calls, not to bound re-reads of the same bytes.
			return {
				outcome: memoized ? "secret" : "clean",
				verdict: memoized ? "secret" : "clean",
				windows: windows.length,
				cached: true,
				classifier: classifierMetadata(undefined, modelTag),
			};
		}
		if (admittedThisTurn >= MAX_PER_TURN) {
			return {
				outcome: "secret",
				verdict: "turn budget exceeded",
				windows: windows.length,
				hits: hits.length,
				budget: "turn",
				classifier: classifierMetadata(undefined, servedModel),
			};
		}

		// Guard the lookup: `classify(undefined)` throws rather than returning an error
		// result -- the runtime asserts and its error path dereferences `model.api`.
		const classifier = ctx.modelRegistry.findOfType("classifier", CLASSIFIER_PROVIDER, CLASSIFIER_MODEL);
		if (!classifier) {
			return {
				outcome: "unavailable",
				verdict: "unavailable",
				windows: windows.length,
				why: "no classifier model",
				cause: "no-model",
				classifier: classifierMetadata(undefined, servedModel),
			};
		}

		admittedThisTurn++;
		// Two clocks, because §2b's latency gate is p95 over adjudicated results and the queue
		// wait is half of it: with MAX_CONCURRENT at 4, a burst of hits spends real time waiting
		// for a slot that the `classify()` duration alone would not show.
		const queued = performance.now();
		await acquire();
		const queueMs = Math.round(performance.now() - queued);
		const startedAt = performance.now();
		try {
			const result = await ctx.modelRegistry.classify(
				classifier,
				{
					state: { text: payload },
					questions: {
						secret: {
							type: "bool",
							instructions: CLASSIFIER_INSTRUCTIONS,
							criteria: CLASSIFIER_CRITERIA,
						},
					},
				},
				// `timeoutMs` and `maxRetries: 0` are a pair: without the second, the
				// transport retries twice and the budget is 3 x 1.5 s.
				{ timeoutMs: TIMEOUT_MS, maxRetries: 0, signal: ctx.signal },
			);

			const resultServed =
				typeof result?.model === "string"
					? `${result.provider ?? classifier.provider}/${result.model}`
					: null;

			// `classify()` does not throw. A dead endpoint is a *result* carrying
			// `stopReason: "error"` and empty answers, so this guard is what keeps the
			// dereference from throwing on exactly the state §7 says must pass.
			const answer = result?.answers?.secret;
			if (result?.stopReason !== "stop" || answer?.type !== "bool") {
				return {
					outcome: "unavailable",
					verdict: "unavailable",
					windows: windows.length,
					why: result?.stopReason ?? "no answer",
					cause: classifyCause(result),
					adjudicateMs: Math.round(performance.now() - startedAt),
					queueMs,
					classifier: classifierMetadata(classifier, resultServed),
				};
			}
			const secret = answer.probability >= CONFIDENCE;
			// The model that answered, falling back to the alias when the result echoes nothing
			// (the harness stub does, and a provider is not required to). A different answer
			// means the alias now names another model than the one every cached verdict was
			// keyed against, so the whole cache goes -- and this result is not re-memoised, because
			// its own key was built from the tag that just went stale. It costs one adjudication
			// per session to learn the served name; it buys the invalidation.
			const served = resultServed ?? modelTag;
			if (served !== modelTag) {
				memo.clear();
				servedModel = served;
			} else {
				memoSet(key, secret);
			}
			return {
				outcome: secret ? "secret" : "clean",
				verdict: secret ? "secret" : "clean",
				windows: windows.length,
				probability: answer.probability,
				adjudicateMs: Math.round(performance.now() - startedAt),
				queueMs,
				classifier: classifierMetadata(classifier, served),
			};
		} finally {
			release();
		}
	}

	/** Mark matching entries released, retaining their metadata to rewrite old placeholders. */
	function releaseWithheld(contentHash: string | undefined): void {
		if (contentHash === undefined) return;
		for (const result of withheldResults.values()) {
			if (result.contentHash === contentHash) result.released = true;
		}
	}

	/** Whether released entries may currently be restored, and mark newly cleared ones. */
	function releaseClearedResults(ctx: ExtensionContext): boolean {
		if (withheldResults.size === 0 || sessionTaint(ctx).tainted) return false;
		for (const contentHash of clearedContentHashes(ctx)) releaseWithheld(contentHash);
		return true;
	}

	/** Rebuild withheld entries from the branch ledger after reload or a fresh resume. */
	function restoreWithheldResults(ctx: ExtensionContext): void {
		let branch: unknown;
		try {
			branch = ctx.sessionManager.getBranch();
		} catch {
			return;
		}
		if (!Array.isArray(branch)) return;
		for (const raw of branch) {
			const entry = raw as {
				type?: string;
				customType?: string;
				data?: { withheld?: boolean; toolCallId?: string; withheldReason?: string; contentHash?: string };
			};
			if (entry?.type !== "custom" || entry.customType !== ADJUDICATE_ENTRY) continue;
			const data = entry.data;
			if (!data || data.withheld !== true) continue;
			if (typeof data.toolCallId !== "string" || typeof data.withheldReason !== "string") continue;
			withheldResults.set(data.toolCallId, {
				reason: data.withheldReason,
				...(typeof data.contentHash === "string" ? { contentHash: data.contentHash } : {}),
			});
		}
	}

	pi.on("session_start", async (_event, ctx) => {
		// Fresh session, fresh counters: the memo is per-session by design, and the
		// per-turn budget has no turn behind it yet.
		announcedUnavailable = false;
		announcedError = false;
		admittedThisTurn = 0;
		memo.clear();
		servedModel = undefined;
		restoreWithheldResults(ctx);
		// A detector that failed to load is otherwise indistinguishable from a clean
		// session: pi logs a failed extension and loads the rest. One line per session
		// makes the two states different.
		ctx.ui.notify("secret-routing: detector loaded (prefilter + classifier; a secret result is withheld from remote models)", "info");
	});

	// One user message is one turn. `input` fires before the turn's tool calls, so this
	// is the reset the per-turn budget needs -- and it fires for a message the operator
	// typed, not for a synthetic continuation.
	pi.on("input", async () => {
		admittedThisTurn = 0;
		return undefined;
	});

	// And one agent run is one budget. `input` alone is not enough: pi skips it when an
	// extension command drives the run (pi docs, Input Events), so a `/review`-style run
	// would inherit the previous turn's spend and then withhold hit-bearing results on a
	// budget that had already been spent by a turn the operator never ran.
	pi.on("agent_start", async () => {
		admittedThisTurn = 0;
		return undefined;
	});

	pi.on("tool_result", async (event, ctx: ExtensionContext) => {
		if (!GATED_TOOLS.has(event.toolName)) return undefined;

		// The dispatch predicate answers "what is about to receive these bytes", so it reads
		// the DISPATCHED model, not the selected one. Under the phase-2 router the selected
		// provider is the virtual id `route`, which `readLocalProviders` never lists, so the
		// selected provider would call every routed session remote and withhold a local
		// dispatch's own read -- the router's local path would be dead on arrival (design
		// decision 5, the same migration the guard made). `providerIsLocal(undefined)` is
		// false, which is the failing-closed direction for a session with no readable
		// models.json.
		const dispatched = dispatchedProvider(ctx);
		const local = providerIsLocal(dispatched?.provider);

		// Hoisted out of the `try` so the catch can report how far the scan got. A `const` inside
		// the block is not in scope in the handler that has to log the failure.
		let hitsSeen = 0;
		let contentHash: string | undefined;
		// Set once an entry has claimed this result's withhold. The catch below writes a second entry
		// for the same result when a later step throws, and that entry must not claim a withhold the
		// first one already claimed: `withheld` counts results, not log lines. An entry is not enough
		// -- a local verdict entry never claims the withhold the catch may still have to perform.
		let withholdRecorded = false;
		try {
			const text = textOf(event.content);
			contentHash = contentFingerprint(event.content);
			const started = performance.now();
			const scan = scanText(text);
			const ms = Math.round((performance.now() - started) * 1000) / 1000;
			hitsSeen = scan.hits.length;

			// One entry per gated result, hit or not: "no hit" is the only way a later leak
			// can be attributed to the prefilter rather than to the classifier. No renderer
			// is registered -- a line per tool result would flood the transcript view, and
			// `EntryRenderer` is per entry, so it cannot be collapsed per turn.
			try {
				pi.appendEntry(SCAN_ENTRY, {
					tool: event.toolName,
					bytes: text.length,
					ms,
					hit: scan.hit ?? null,
					hits: scan.hits.length,
					veto: scan.veto ?? null,
					// Count and signal names only -- never the content, and never an adjudication.
					// On a veto this is the evidence the veto threw away.
					suppressed: scan.suppressed?.length ?? 0,
					suppressedSignals: scan.suppressed ? [...new Set(scan.suppressed.map((hit) => hit.signal))].sort() : [],
					// Hits dropped by the benign shell-reference filter, counted for the same reason:
					// an unrecorded suppression makes the accepted recall trade unmeasurable.
					benignFiltered: scan.benign?.length ?? 0,
					benignSignals: scan.benign ? [...new Set(scan.benign.map((hit) => hit.signal))].sort() : [],
				});
			} catch {
				// A log that cannot be written is not a reason to withhold: the scan log is
				// the measurement, and this decision is not.
			}

			if (scan.veto !== undefined || scan.hits.length === 0) return undefined;

			const verdict = await adjudicate(ctx, text, scan.hits);
			const cleared =
				verdict.outcome === "secret" &&
				contentHash !== undefined &&
				!sessionTaint(ctx).tainted &&
				clearedContentHashes(ctx).has(contentHash);
			// The withhold is decided here, before the entry is written, because the entry is the only
			// place a withhold is recorded at all: log it after the outcome and the record of what
			// changed the transcript ends up in a different log from the decision that changed it.
			// (The fail-closed catch below is the one other place, and it logs `withheld` too.)
			// §2b's false-positive rate is computed over `verdict: "secret"`, not over this field --
			// `withheld` marks a result whose bytes were kept from the model. It is set when a non-local
			// dispatch withholds the result, and on the catch when that withholds a local read whose
			// taint could not be recorded -- so on a local dispatch whose taint was recorded it is absent,
			// which is the case on the hosts that opt in today. §2b's false-positive rate is computed
			// over `verdict: "secret"`, not over this field, and the field is not a subset of that
			// population either: a budget decision carries a different verdict string and spends no
			// classifier call.
			const willWithhold = verdict.outcome === "secret" && !local && !cleared;
			const reason =
				verdict.budget === "hits"
					? `a ${event.toolName} result with ${verdict.hits} distinct secret-shaped hits, over the ${MAX_WINDOWS}-window budget`
					: verdict.budget === "turn"
						? `the ${scan.hit} signal in a ${event.toolName} result, past this turn's ${MAX_PER_TURN}-adjudication budget`
						: `the ${scan.hit} signal in a ${event.toolName} result`;
			try {
				pi.appendEntry(ADJUDICATE_ENTRY, {
					tool: event.toolName,
					windows: verdict.windows,
					verdict: verdict.verdict,
					probability: verdict.probability ?? null,
					...verdict.classifier,
					// The prefilter signal that got this result adjudicated. The adjudicate entry is
					// what the labelling sample prints, and without the signal the operator is asked to
					// judge "secret or not" with no pointer to what tripped the prefilter -- the content
					// is deliberately never logged, so this is the only clue available.
					signal: scan.hit ?? null,
					// The provider this result would have gone to. On every entry, not only a
					// withheld one: the false-positive sample has to be reviewable per destination.
					provider: dispatched?.provider ?? null,
					...(contentHash !== undefined ? { contentHash } : {}),
					...(cleared ? { cleared: true } : {}),
					...(willWithhold ? { withheld: true, toolCallId: event.toolCallId, withheldReason: reason } : {}),
					...(verdict.hits !== undefined ? { hits: verdict.hits } : {}),
					...(verdict.cached ? { cached: true } : {}),
					...(verdict.why ? { why: verdict.why } : {}),
					...(verdict.cause ? { cause: verdict.cause } : {}),
					...(verdict.adjudicateMs !== undefined ? { adjudicateMs: verdict.adjudicateMs } : {}),
					...(verdict.queueMs !== undefined ? { queueMs: verdict.queueMs } : {}),
				});
				withholdRecorded = willWithhold;
			} catch {
				// Same rule as the scan entry: logging is best effort.
			}

			if (verdict.outcome === "unavailable") {
				// Decision 8: content passes, one notify per session, logged. Fail-open is the
				// accepted trade recorded in §9 bullet 1 -- and a fired deadline is silent
				// coverage loss, which is why the scan log carries the adjudication too.
				// The notice names the failure the way the ledger does, not the raw
				// `stopReason`: the harness reports a fired deadline as `stopReason: "error"`,
				// so "did not answer (error)" read as a broken endpoint when it was a timeout
				// (2026-12-15: the operator had to grep the ledger's `cause` field to learn
				// which). `classifyCause` already made the call; the notice should say so.
				const why =
					verdict.cause === "timeout"
						? `timeout after ${TIMEOUT_MS} ms`
						: (verdict.why ?? verdict.verdict);
				notifyUnavailableOnce(ctx, why);
				return undefined;
			}
			if (verdict.outcome === "clean") return undefined;
			if (cleared) {
				releaseWithheld(contentHash);
				return undefined;
			}

			appendTaint(ctx, reason, contentHash);

			if (local) {
				ctx.ui.notify(
					`secret-routing: ${dispatched?.provider} is local, so the secret in a ${event.toolName} result was allowed ` +
						`(trigger: ${reason}). This session now holds secret material: switching to a remote model will be ` +
						"refused until you start /new, or the operator judges this a false positive and clears it with " +
						"/secret-guard-clear.",
					"warning",
				);
				return undefined;
			}

			ctx.ui.notify(
				`secret-routing: withheld a ${event.toolName} result from ${dispatched?.provider ?? "an unknown provider"} ` +
					`(trigger: ${reason}). The content was not sent. Switch to a local model with /model to read it, or ` +
					"have the operator clear a false positive with /secret-guard-clear.",
				"warning",
			);
			withheldResults.set(event.toolCallId, { reason, contentHash });
			return withheld(reason);
		} catch {
			// A throw is fail-open unless it is caught here: pi logs an extension error and
			// continues, so the original bytes would be sent and the result would look
			// exactly like a clean one. Withhold on remote or unknown -- and on a local dispatch
			// too when the taint could not be recorded. Never rethrow.
			const reason = `the detector failed before reaching a verdict on a ${event.toolName} result`;
			// Three independent statements, each guarded on its own. The throw that brought us
			// here can itself be a failing `pi.appendEntry`, so a log that cannot be written must
			// cost neither the ledger entry nor the notice -- and none of the three may cost the
			// withhold, which is the part that matters.
			//
			// `recorded` decides the local case, and it is why this fails closed there. The ledger
			// is the only truth: a failed write leaves a readable branch carrying no taint entry,
			// so the live fold reports clean and a later switch to a remote model would be
			// allowed. Passing the content then puts material in the context that nothing gates,
			// which is the one state this file exists to prevent -- so the local read is withheld
			// instead, the same direction the guard takes when its own `appendEntry` throws.
			let recorded = true;
			try {
				appendTaint(ctx, reason, contentHash);
			} catch {
				recorded = false;
			}
			// The throw path writes an adjudication entry too. Without it the results that never
			// reached a verdict are absent from the same log their denominator lives in, and every
			// rate in §2b is computed over a population with the failures quietly removed.
			const willWithholdHere = !withholdRecorded && (!local || !recorded);
			try {
				pi.appendEntry(ADJUDICATE_ENTRY, {
					tool: event.toolName,
					windows: 0,
					verdict: "unavailable",
					probability: null,
					...classifierMetadata(undefined, servedModel),
					provider: dispatched?.provider ?? null,
					// Not `error`: `error` is a classify result, and criterion 2 measures timeouts over
					// calls. `throw` says this entry is the detector failing around the call, so the reader
					// leaves it out of that denominator.
					cause: "throw",
					why: "detector threw before a verdict",
					toolCallId: event.toolCallId,
					...(contentHash !== undefined ? { contentHash } : {}),
					...(hitsSeen > 0 ? { hits: hitsSeen } : {}),
					// The withhold this path is about to perform, recorded on the entry that documents it --
					// unless an earlier entry already claimed it. `!local || !recorded` is exactly the
					// condition the return below withholds on; `withholdRecorded` says whether the verdict
					// entry above already carried the field, which a local dispatch never does. Claiming it
					// twice would make `withheld` an entry count; not claiming it here when nothing else did
					// would leave a withheld read counted as zero.
					...(willWithholdHere ? { withheld: true, withheldReason: reason } : {}),
					...(recorded ? {} : { taintEntryWritten: false }),
				});
			} catch {
				// As everywhere else here: an unwritable log costs neither the ledger entry nor the
				// withhold.
			}
			try {
				if (!announcedError) {
					announcedError = true;
					const notice = !local
						? `secret-routing: the detector failed before reaching a verdict, so a ${event.toolName} result was withheld ` +
							"to fail closed -- the content was not sent. Start /new, or switch to a local model if you need to read " +
							"it; the failure itself may be missing from the ledger. This notice is shown once per session."
						: recorded
							? `secret-routing: the detector failed before reaching a verdict on a ${event.toolName} result. It passed ` +
								"because the dispatch is local and the taint is recorded, so the guard knows. This notice is shown once " +
								"per session."
							: `secret-routing: the detector failed before reaching a verdict on a ${event.toolName} result, and the taint ` +
								"could not be recorded, so the result was withheld: a local read the ledger does not hold would leave " +
								"material in this context that nothing gates. Start /new. This notice is shown once per session.";
					ctx.ui.notify(notice, "error");
				}
			} catch {
				// A notice that cannot be shown is not a reason to send the bytes either.
			}
			if (local && recorded) return undefined;
			// Register before returning. The re-scan can only re-impose a withhold whose
			// `toolCallId` it knows, so an unregistered failure-path placeholder is unprotected
			// against a later `tool_result` handler that restores the original text -- the exact
			// load order §7 exists for (S5b: no load order of a `tool_result` handler puts the
			// withheld bytes in a request).
			withheldResults.set(event.toolCallId, { reason, contentHash });
			return withheld(reason);
		}
	});

	/**
	 * The re-scan (design doc §7, S5b).
	 *
	 * Runs after every `context` handler, on the list the request will actually carry, so
	 * it does not care what order the `tool_result` handlers ran in: a later handler that
	 * re-emitted the original text is overwritten here, at the only point that decides
	 * what leaves the machine. No adjudication or prefilter; released entries also check
	 * the content fingerprint so a restoring handler cannot substitute different bytes.
	 *
	 * Copy-on-write: the changed messages are new objects, so the session's own entries are
	 * never mutated out from under it. An unreleased message that already carries its
	 * placeholder, and a request with nothing withheld, are left alone (`undefined` means
	 * "no change"). A released placeholder becomes the retryable release notice.
	 */
	pi.on("context_with_system", async (event, ctx) => {
		const releasesActive = releaseClearedResults(ctx);
		if (withheldResults.size === 0) return undefined;
		let changed = false;
		const messages = event.messages.map((message) => {
			const candidate = message as {
				role?: string;
				toolCallId?: string;
				content?: unknown;
				details?: unknown;
				structuredContent?: unknown;
			};
			if (candidate?.role !== "toolResult" || typeof candidate.toolCallId !== "string") return message;
			const withheldResult = withheldResults.get(candidate.toolCallId);
			if (withheldResult === undefined) return message;
			const text = placeholderText(withheldResult.reason);
			const candidateText = textOf(candidate.content);
			const replacement = (replacementText: string) => ({
				...message,
				content: [{ type: "text" as const, text: replacementText }],
				details: undefined,
				structuredContent: undefined,
			});
			if (releasesActive && withheldResult.released === true) {
				if (candidateText === text) {
					changed = true;
					return replacement(RELEASED_TEXT);
				}
				if (candidateText === RELEASED_TEXT) {
					if (candidate.details === undefined && candidate.structuredContent === undefined) return message;
					changed = true;
					return replacement(RELEASED_TEXT);
				}
				if (
					withheldResult.contentHash !== undefined &&
					contentFingerprint(candidate.content) === withheldResult.contentHash
				) {
					return message;
				}
			}
			if (candidateText === text) return message;
			changed = true;
			return replacement(text);
		});
		return changed ? { messages } : undefined;
	});
}
