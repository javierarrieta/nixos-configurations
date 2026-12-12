/**
 * Content-aware secret detection: the prefilter half of the classifier design.
 *
 * Managed by home-manager -- linked read-only into ~/.pi/agent/extensions/ by
 * `piExtensionNames`. Edit the repo copy; the linked file cannot be edited.
 *
 * Design doc: docs/superpowers/specs/2026-12-10-pi-classifier-taint-routing-design.md
 *
 * WHAT THIS FILE IS, TODAY
 *
 * The prefilter, and the scan log that measures it. It withholds nothing and
 * classifies nothing: `tool_result` scans the text blocks of a gated result,
 * appends one `secret-routing.scan` entry, and returns undefined so the result is
 * untouched. That is deliberate -- the log is what sets the window budget, the
 * per-turn cap and the classifier threshold, and those numbers should not come
 * from the same build that acts on them.
 *
 * The adjudication and the withhold land in the next step, behind this handler.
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
 * WHAT THIS FILE DOES NOT DO
 *
 * - It does not block the tool. The command has already run by the time
 *   `tool_result` fires.
 * - It does not clear a taint. Only the operator's `/secret-guard-clear` writes a
 *   `secret-routing.clear` entry.
 * - It does not register on a host that has not opted in: no `providers.typesafe`
 *   in models.json means no handlers at all, so an unopted host loads this file
 *   and nothing happens.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { localProviderInfo } from "./sops-routing-guard.ts";

/** The scan log's entry type. Read by nothing -- it is the measurement, not state. */
const SCAN_ENTRY = "secret-routing.scan";

/** The gated set, matching the guard's. `kubectl`, `terraform` and `journalctl` all arrive through bash. */
const GATED_TOOLS = new Set(["read", "bash", "grep"]);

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
	{ re: /\btoken\s*=/i, signal: "token-assignment" },
	{ re: /\bsecret\s*=/i, signal: "secret-assignment" },
	{ re: /api[_-]?key/i, signal: "api-key" },
	{ re: /authorization\s*:/i, signal: "authorization-header" },
	{ re: /\bbearer\s+\S/i, signal: "bearer-token" },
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

/** Long base64/hex-looking runs, for the entropy check. */
const ENTROPY_RUN = /[A-Za-z0-9+/=_-]{32,}/g;
/** 4.0 bits per character is high for base64 of prose or a hash, low for random key material. */
const ENTROPY_THRESHOLD = 4.0;

type ScanResult = { hit?: string; veto?: string };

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
 * Scan one gated result's text.
 *
 * Vetoes win over hits for the same text: an `ENC[...]` blob in a file that also
 * mentions `password=` is sops ciphertext and a config line, not a live
 * credential, and sending it to the classifier would be the false positive the
 * veto set exists to avoid.
 */
function scanText(text: string): ScanResult {
	if (text.length === 0) return {};
	for (const { re, signal } of VETO_SIGNALS) {
		if (re.test(text)) return { veto: signal };
	}
	if (CERTIFICATE.test(text) && !PRIVATE_KEY.test(text)) return { veto: "certificate" };
	for (const { re, signal } of HIT_SIGNALS) {
		if (re.test(text)) return { hit: signal };
	}
	for (const run of text.match(ENTROPY_RUN) ?? []) {
		if (entropy(run) >= ENTROPY_THRESHOLD) return { hit: "high-entropy" };
	}
	return {};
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

export default function (pi: ExtensionAPI) {
	// The enable signal is the file, not a runtime flag: Nix emits
	// `providers.typesafe` only when the host supplied a key, and `localProviderInfo`
	// reads the same models.json the guard reads. No `ctx` exists here (this runs at
	// extension load), which is why the guard's exported reader is the right one.
	let enabled = false;
	try {
		enabled = localProviderInfo().providers.includes("typesafe");
	} catch {
		enabled = false;
	}
	if (!enabled) return;

	pi.on("session_start", async (_event, ctx) => {
		// A detector that failed to load is otherwise indistinguishable from a clean
		// session: pi logs a failed extension and loads the rest. One line per session
		// makes the two states different.
		ctx.ui.notify(
			"secret-routing: detector loaded (prefilter and scan log only; nothing is withheld yet)",
			"info",
		);
	});

	pi.on("tool_result", async (event, _ctx: ExtensionContext) => {
		if (!GATED_TOOLS.has(event.toolName)) return undefined;

		const text = textOf(event.content);
		const started = performance.now();
		const result = scanText(text);
		const ms = Math.round((performance.now() - started) * 1000) / 1000;

		// One entry per scanned result, hit or not: "no hit" is the only way a later
		// leak can be attributed to the prefilter rather than to the classifier. No
		// renderer is registered -- a line per tool result would flood the transcript
		// view, and `EntryRenderer` is per entry, so it cannot be collapsed per turn.
		pi.appendEntry(SCAN_ENTRY, {
			tool: event.toolName,
			bytes: text.length,
			ms,
			hit: result.hit ?? null,
			veto: result.veto ?? null,
		});

		return undefined;
	});
}
