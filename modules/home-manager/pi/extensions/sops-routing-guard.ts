/**
 * Provider-aware secret routing: keep decrypted secrets out of remote model context.
 *
 * Managed by home-manager -- linked read-only into ~/.pi/agent/extensions/ by
 * modules/home-manager/pi/extensions/../default.nix (`piExtensionNames`). Edit the
 * repo copy; the linked file cannot be edited.
 *
 * Design doc: docs/superpowers/specs/2026-12-02-pi-secret-provider-routing-design.md
 *
 * WHY
 *
 * pi sends the whole conversation to whichever model is selected. A session that
 * read a SOPS secret, an SSH key or `printenv` while driving a local model keeps
 * that text in its context, and switching to a remote model with /model ships all
 * of it to that provider on the next request. Nothing in pi tracks this:
 * `model_select` is documented as a notification, and pi's own `docs/security.md`
 * says plainly that watching the transcript does not create a security boundary.
 *
 * So the gate is the model's provider:
 *
 *   local provider    full access; a secret read marks the session tainted
 *   remote provider   secret paths and secret-reading commands are blocked
 *   tainted -> remote the switch is reverted and the operator told why and how out
 *
 * Every taint names its trigger -- the rule and the offending path or command --
 * in the status line, the notify and the refusal, because an accusation with no
 * attribution is indistinguishable from a real leak.
 *
 * WHERE THE TAINT LIVES
 *
 * In the transcript, as `secret-routing.taint` / `secret-routing.clear` entries
 * written with `pi.appendEntry`, not in a module flag. pi loads this file once per
 * importer (`moduleCache: false`), so an exported setter would write a copy nobody
 * reads -- and a flag cannot be re-derived on resume. The derivation has two arms,
 * because two callers need opposite properties:
 *
 *   taintFromTranscript   all entries, shape replay + recorded taints, IGNORES
 *                         clears. `session_start` and compaction.
 *   sessionTaint          current branch, recorded taints and clears only, no shape
 *                         replay. The live gate, the status line, model_select.
 *
 * The split is load-bearing. If compaction honoured a clear, an operator's false-
 * positive clear would un-gate the summarizer with the secret still in the
 * transcript. If the live fold replayed request shapes, a *blocked* remote read
 * would taint a session that never saw content -- a tool call is in the transcript
 * before `tool_call` refuses it, and no tool result follows.
 *
 * The operator clears the live taint with `/secret-guard-clear` behind a confirm.
 * That now writes an entry, so the readers keep it across the rest of the session;
 * compaction stays gated (the conservative arm ignores it), and a resume warns
 * again because the transcript still holds the material.
 *
 * A transcript recorded before the entries existed is healed once at
 * `session_start`: conservative taint + no routing entry of either kind => append
 * one taint entry, so the live gate does not silently stop gating on upgrade. A
 * branch that already carries a clear is never healed back.
 *
 * WHAT COUNTS AS LOCAL
 *
 * `localProviders` is `Object.keys(providers)` of `<agentDir>/models.json` -- the
 * same file home-manager already generates from the providers this flake declares,
 * read at the path pi itself reads it from. There is no second list anywhere: a new
 * self-hosted provider becomes local by being declared, and nothing in this file
 * names a host.
 *
 * If that file is missing or unreadable the set is EMPTY, which makes every
 * provider remote and blocks every secret read, with one visible notify. A guard
 * that cannot see its configuration trusts nothing.
 *
 * The predicate is really "declared in this flake", not "self-hosted": anything
 * added to `piModels.providers` (or to the models.json hook) becomes local, and a
 * hosted endpoint declared there would be trusted with secret reads. That is the
 * intended trust boundary, not an oversight -- but it is why the list is derived
 * and printed rather than curated here.
 *
 * LIMITS, STATED RATHER THAN LEFT IMPLIED
 *
 * - `read`, `bash` and `grep`. grep is a ripgrep wrapper that returns matching line
 *   *content*, so it is gated on its search root: the root -- symlink-resolved, as pi
 *   hands it to ripgrep -- matching the path table, or the searched directory's top
 *   level holding a secret-named file. The second rule is what catches
 *   `grep -r password .` in a tree that happens to contain secrets.dec.yaml, which
 *   never names the file. The sweep is the grep tool's; a recursive search run
 *   through `bash` is not swept. Costs and holes, all accepted: a secret below the top level
 *   still gets through; a top-level secret-named file blocks EVERY grep rooted there
 *   under a remote provider even when `glob` or .gitignore would have excluded that
 *   file; a root that cannot be listed is refused, failing closed. Path resolution
 *   mirrors pi's own (unicode spaces, one leading `@`, `~`, `file://`, then a lexical
 *   resolve), so a change to pi's normalizePath must be mirrored in expandPath. On
 *   transcript replay a recorded grep root that can no longer be resolved taints,
 *   failing closed where the live gate lets grep fail on its own. The read gate
 *   matches path text and does not resolve symlinks; that gap predates the grep rule
 *   and is not closed here. `find` and `ls` are name-only and are genuinely not a
 *   content path.
 * - `write` and `edit` are not gated. This guards the inbound direction (what a
 *   model is shown). The outbound direction (a secret reaching git) is
 *   pi-secret-guard's job, and it is declared alongside this file.
 * - A secret reached through expansion (`echo $TOKEN`, `$(...)`) is invisible
 *   here: the guard sees command text, not what the shell expands it to.
 *   `printenv` and `export -p` are blocked because they are a common way to dump
 *   the environment; the class is not covered.
 * - The gate matches text. `python -c 'open(...)'`, `base64 -d`, `openssl enc -d`
 *   and any secret store not enumerated here slip through. This is a heuristic
 *   against an unguarded default, not an adversary-resistant control.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const STATUS_KEY = "secret-guard";

/**
 * Same rule as pi's own `getAgentDir()`: `PI_CODING_AGENT_DIR` (set by
 * `--agent-dir`) wins, otherwise `~/.pi/agent`. Read per call and never cached at
 * module load -- pi applies `--agent-dir` after modules have loaded, and a value
 * cached at load silently mixes two profiles. Inlined rather than imported so the
 * extension depends on nothing but the loader's own module mapping.
 */
function agentDir(): string {
	return process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
}

/**
 * The provider set, read from the models.json home-manager already installs.
 * Returns an empty set when the file is absent or unreadable: every provider is
 * then remote, which blocks secret reads instead of trusting a remembered list.
 * The second element reports whether the read succeeded, so the failure is visible
 * rather than silent.
 */
function readLocalProviders(): { providers: string[]; readable: boolean } {
	try {
		const raw = readFileSync(join(agentDir(), "models.json"), "utf8");
		const parsed = JSON.parse(raw) as { providers?: unknown };
		const providers = (parsed.providers ?? {}) as Record<string, unknown>;
		const list = Object.keys(providers).filter((name) => typeof name === "string" && name.length > 0);
		return { providers: list, readable: true };
	} catch {
		return { providers: [], readable: false };
	}
}

/**
 * Paths whose *contents* are secret material. Most patterns carry a left boundary
 * of `(^|[^A-Za-z0-9])` rather than `^|/` so a bash token like `--env-file=.env`
 * matches without pre-splitting the argument; the exceptions are the extension
 * suffixes (`*.pem`, `*.key`, ...), `age-key` and `sops-nix/secrets`, which match
 * anywhere in the string. Matching is component-based, not home-anchored: a
 * project-local `.ssh/` directory is matched too.
 */
const SECRET_PATH_PATTERNS: Array<{ re: RegExp; why: string }> = [
	{ re: /(^|[^A-Za-z0-9])\.ssh([/.]|$)/, why: "SSH directory" },
	{ re: /(^|[^A-Za-z0-9])\.gnupg([/.]|$)/, why: "GnuPG keyring" },
	{ re: /(^|[^A-Za-z0-9])\.aws\/credentials/, why: "AWS credentials" },
	{ re: /(^|[^A-Za-z0-9])\.config\/sops([/.]|$)/, why: "sops age key" },
	{ re: /(^|[^A-Za-z0-9])\.config\/gcloud([/.]|$)/, why: "cloud SDK credentials" },
	{ re: /(^|[^A-Za-z0-9])\.azure([/.]|$)/, why: "Azure credentials" },
	{ re: /(^|[^A-Za-z0-9])\.docker\/config\.json/, why: "registry credentials" },
	{ re: /(^|[^A-Za-z0-9])\.(netrc|npmrc|pypirc|git-credentials)$/, why: "credential file" },
	{ re: /(^|[^A-Za-z0-9])\.pi\/agent\/auth\.json$/, why: "pi provider credentials" },
	{ re: /\/run\/secrets([/.]|$)/, why: "sops-nix secret mount" },
	{ re: /\/run\/agenix([/.]|$)/, why: "agenix secret mount" },
	{ re: /sops-nix\/secrets([/.]|$)/, why: "sops-nix secret store" },
	{ re: /(^|[^A-Za-z0-9])\.env([.#]|$)/, why: "dotenv file" },
	{ re: /(^|[^A-Za-z0-9])\.envrc$/, why: "direnv environment file" },
	{ re: /\.(pem|key|p12|pfx|jks|keystore)$/i, why: "key material" },
	{ re: /(^|[^A-Za-z0-9])id_(rsa|ed25519|ecdsa|dsa)$/, why: "SSH private key" },
	{ re: /age-key/i, why: "age key" },
	{ re: /(^|[^A-Za-z0-9])keys\.txt$/, why: "age key file" },
	{ re: /(^|[^A-Za-z0-9])secrets\.dec\.ya?ml$/, why: "decrypted secrets file" },
];

/**
 * Commands that put secrets into a tool result without naming a path this guard
 * would recognise. Each is matched against the command text with quoted *data*
 * blanked out -- see `stripQuotedData`. The `sops` rule matches any flag containing
 * a `d`, not specifically a decrypt flag, so `sops -e f --output-dir out` is
 * blocked as a false positive; that direction is the cheap one.
 */
const SECRET_COMMAND_PATTERNS: Array<{ re: RegExp; why: string }> = [
	{ re: /\bsops\b[^|;&\n]*\s-{1,2}[a-z]*d[a-z]*\b/i, why: "sops decryption" },
	{ re: /\bage\b[^|;&\n]*\s(-d\b|--decrypt\b)/i, why: "age decryption" },
	{ re: /\bgpg2?\b[^|;&\n]*\s(-d\b|--decrypt(-file)?\b)/i, why: "gpg decryption" },
	{ re: /\bprintenv\b/i, why: "environment dump" },
	{ re: /(^|[;&|(`\s])env(?=$|[;&|)`'"\s])/i, why: "environment dump" },
	{ re: /\bexport\s+(-p|--print)\b/i, why: "exported-variable dump" },
	{ re: /\bsecurity\s+(find-generic-password|dump-keychain)\b/i, why: "macOS keychain read" },
	{ re: /\bgh\s+auth\s+token\b/i, why: "credential fetch" },
	// The `coder external-auth access-token` probe AGENTS.md prescribes matches here,
	// and deliberately: the command genuinely prints a token on success, and the guard
	// reads command text -- it cannot see that `OUT=$(...)` captures it. Decision
	// 2026-12-06 (issue #204 F2): keep the taint, make it attributable, and let the
	// operator clear it with /secret-guard-clear. Do NOT allowlist the invocation
	// shape -- the design doc §9 bullet 5 records why, and a test pins this rule.
	{ re: /\bexternal-auth\s+access-token\b/i, why: "credential fetch" },
	{ re: /\bkubectl\s+get\s+secret(s)?\b/i, why: "cluster secret read" },
	{ re: /\bvault\s+(read|kv\s+get)\b/i, why: "vault read" },
];

let localProviders: Set<string> | undefined;
let configReadable = true;
let revertingModel = false;

/**
 * The ledger's three types. `pi.appendEntry` writes `{ type: "custom", customType,
 * data }`, so every reader here keys on `customType` -- a fold that switched on
 * `entry.type` would find "custom" and nothing else.
 *
 * `.pin` is written by the router (phase 2) and only read here, for the footer.
 */
const TAINT_ENTRY = "secret-routing.taint";
const ADJUDICATE_ENTRY = "secret-routing.adjudicate";
const CLEAR_ENTRY = "secret-routing.clear";
const PIN_ENTRY = "secret-routing.pin";
/** The router's provider id. Hardcoded, and asserted absent from models.json (design doc §8). */
const ROUTER_PROVIDER = "route";

type ModelRef = { provider: string; id: string };
type TaintState = { tainted: boolean; trigger?: string; from?: ModelRef };
type EntryLike = {
	id?: string;
	type?: string;
	customType?: string;
	data?: {
		reason?: string;
		from?: ModelRef;
		pin?: string;
		contentHash?: string;
		contentHashes?: string[];
		withheld?: boolean;
		verdict?: string;
		cause?: string;
	};
	message?: { role?: string; provider?: string; model?: string; content?: unknown };
	// `model_change` carries the selected model, under a different field name from the
	// assistant message's (`modelId` vs `model`) -- see `dispatchedProvider`.
	provider?: string;
	modelId?: string;
};

/**
 * The memo behind `sessionTaint`. `leaf` plus the count already folded makes a new
 * entry cost one comparison, and a `/tree` move re-walk the branch; `lastId` keeps
 * the count honest when a fork rewrites the branch in place.
 */
let taintMemo: { leaf: string | null; index: number; lastId: string | undefined; state: TaintState } | undefined;

function ensureConfig(ctx?: ExtensionContext): void {
	if (localProviders === undefined) {
		const read = readLocalProviders();
		localProviders = new Set(read.providers);
		configReadable = read.readable;
	}
	if (!configReadable && ctx) {
		configReadable = true; // warn once, not on every tool call
		ctx.ui.notify(
			"secret-guard: could not read providers from models.json, so every provider is treated as remote. " +
				"Secret reads are blocked until it is readable again.",
			"error",
		);
	}
}

function isLocalProvider(provider: string | undefined): boolean {
	return provider !== undefined && (localProviders ?? new Set(readLocalProviders().providers)).has(provider);
}

/**
 * EXPORT CONTRACT (2/2, with `taintFromTranscript` below): the same predicate the
 * live gate uses, for the compaction summarizer.
 *
 * Unlike `isLocalProvider`, this always re-reads models.json instead of using the
 * module-level cache. That cache is per module *instance*, and pi loads this file
 * twice -- once as the guard extension, once as the summarizer's import, each
 * through its own jiti instance (`moduleCache: false` in
 * core/extensions/loader.js). The copy the summarizer holds never sees a
 * `session_start`, so its cache would freeze at whatever models.json said when
 * the first compaction ran and go stale across a home-manager switch. One file
 * read per compaction is not a cost worth that bug.
 *
 * Anything else exported here inherits the same rule: it must be a pure function
 * of its arguments and the filesystem, never of this module's state.
 */
export function providerIsLocal(provider: string | undefined): boolean {
	if (provider === undefined) return false;
	return new Set(readLocalProviders().providers).has(provider);
}

/**
 * The local provider set, for a caller that has to filter a whole catalogue in one
 * pass instead of asking `providerIsLocal` per model. Same rule as above: it re-reads
 * models.json, so calling it once and building a set is both cheaper and fresher than
 * calling `providerIsLocal` per model.
 *
 * `readable` is part of the contract and must not be flattened away by a caller: an
 * unreadable models.json yields an empty `providers` too, and the two states need
 * different explanations. "This host declares no local provider" sends the operator to
 * fix models.json when the real problem is that it could not be read -- and the guard's
 * own warn-once cannot help, because the summarizer holds a separate module instance
 * that never sees a `session_start`.
 */
export function localProviderInfo(): { providers: string[]; readable: boolean } {
	return readLocalProviders();
}

/**
 * What to suggest when a read is blocked.
 *
 * Filtered to **chat** providers: `models.json` now also carries `typesafe` (the
 * classifier, design doc decision 14), and telling the operator to "read it under
 * typesafe" names something with no chat model to read under. The filter reads the
 * registry rather than guessing from the name, and falls back to the declared list
 * unfiltered only if the registry cannot answer -- naming a provider that turns out
 * to be remote is worse than naming none.
 */
function localHint(ctx?: ExtensionContext): string {
	const declared = localProviders ? [...localProviders] : [];
	const chat = new Set<string>();
	try {
		for (const model of ctx?.modelRegistry?.getAll?.() ?? []) {
			if ((model as { type?: string }).type !== "classifier") chat.add(model.provider);
		}
	} catch {
		// An unreadable registry leaves the list unfiltered below.
	}
	const names = chat.size > 0 ? declared.filter((name) => chat.has(name)) : declared;
	if (names.length > 0) return names.join(" or ");
	return "a local model";
}

/**
 * Resolve a candidate the way pi resolves a tool's path input before the tool runs.
 * pi's `normalizePath` (`dist/utils/paths.js`) maps unicode space variants to plain
 * spaces, strips one leading `@` (the CLI's `@file` convention), expands `~`, and
 * converts `file://` URLs; `resolvePath` then ALWAYS lexically `path.resolve`s the
 * result, collapsing `..` and `.` without touching the filesystem. The guard has to
 * test the same root the tool will open, or the spelling is a bypass: to a guard that
 * skipped the lexical resolve, `<dir>/nope/../` is a nonexistent root it allows
 * through while ripgrep searches `<dir>`. This mirror is the coupling most likely to
 * drift on a pi upgrade -- a change to pi's `normalizePath`/`resolvePath` must be
 * copied here.
 */
const UNICODE_SPACES = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g;

function expandPath(candidate: string, cwd: string): string {
	let normalized = candidate.replace(UNICODE_SPACES, " ").replace(/^@/, "");
	if (normalized === "~") return resolve(homedir());
	if (normalized.startsWith("~/")) return resolve(homedir(), normalized.slice(2));
	if (/^file:\/\//.test(normalized)) {
		try {
			normalized = fileURLToPath(normalized);
		} catch {
			// A malformed file:// URL makes pi's own resolution throw and the tool
			// fails on its own; keep the raw text so the table still sees its substrings.
		}
	}
	// pi's resolvePath resolves absolute candidates too; resolve() ignores cwd once
	// it sees an absolute segment, so one call covers both branches.
	return resolve(cwd, normalized);
}

function secretPathReason(candidate: string, cwd: string): string | undefined {
	if (!candidate) return undefined;
	const expanded = expandPath(candidate, cwd);
	for (const { re, why } of SECRET_PATH_PATTERNS) {
		if (re.test(expanded)) return `${why} (${candidate})`;
	}
	return undefined;
}

/**
 * Quoted text is often a name for data, not a command being run, so the
 * command-phrase table runs against a version of the command with quoted data
 * blanked out.
 * Without this, an ordinary compound one-liner taints a session for *mentioning* a
 * pattern phrase: `echo "--- DATABASE_URL env ---"` matched the environment-dump
 * rule, and a scanner script whose own table held `("vault read")` matched the
 * vault rule. Measured on a real session: 5 tainting calls, 0 secrets disclosed.
 * A false taint is the expensive direction -- it survives resume and fork, and the
 * only way out is `/new`.
 *
 * The scanner fails *closed*: quoted text is blanked only when something proves it
 * is data or proves it is a program, and is otherwise kept exactly as written. An
 * earlier revision blanked everything the program-introducer list did not recognise,
 * which silently unblocked `ssh host 'printenv'`, `bash -lc 'printenv'`,
 * `docker exec web 'printenv'` and every other runner outside the list -- the
 * fail-open direction this comment now rules out. Four cases:
 *
 * - A backtick body, or a quoted argument to a flag that introduces a program
 *   (`bash -c`, `python3 -c`, `nix-shell --run`), is a *program*, not data. Its
 *   bare words are kept, so `bash -c 'printenv'` still taints, and only the
 *   literals nested inside it are blanked -- which is what lets
 *   `python3 -c 'TABLE = [("vault read")]'` pass while `bash -c 'printenv'` does
 *   not. `nix-shell -p <pkg> --run '<command>'` is this repo's own documented
 *   invocation shape, so a quoted arg there really is a command.
 * - A double-quoted literal containing `$` or a backtick can expand, so it is left
 *   as written rather than blanked.
 * - A quoted argument to a command that prints or searches its arguments (`echo`,
 *   `printf`, `grep`, `rg`) or to a message flag (`git commit -m`) is data and
 *   becomes a space.
 * - Anything else quoted -- any other runner's quoted argument -- is kept as
 *   written, so `ssh host 'printenv'`, `bash -lc 'printenv'`, `docker exec web
 *   'printenv'`, `nix develop -c 'printenv'` and `awk 'BEGIN{system("printenv")}'`
 *   all still taint, exactly as they did before blanking existed. Unknown is never
 *   assumed to be data.
 *
 * Residuals. The main new false-negative class versus scanning raw text is a secret
 * phrase nested as a literal *inside* a recognized program body:
 * `python3 -c 'subprocess.run("sops -d f", shell=True)'` and
 * `node -e 'execSync("printenv")'` are blanked and no longer taint. That is the
 * expensive direction, accepted deliberately: it is the same text-matching class
 * the design doc already gives up on evasive callers, and it is rarer in honest use
 * than the quoted-label case this exists to clear. One known miss beside that
 * class: `introducesData` splits the raw prefix on shell break characters without
 * tracking which ones sat inside an earlier quoted literal, so a runner can borrow
 * a data introducer through it -- `ssh host "ps aux | grep" 'printenv'` blanks the
 * second literal and does not taint (contrived shape, the segment heuristic's one
 * known miss; deferred). A phrase in an *unquoted* data
 * position still matches (`grep -rn printenv docs/`); that over-taints, which is
 * the safe side.
 */
const PROGRAM_ARG_FLAGS = new Set(["-c", "-e", "-ec", "--eval", "--run", "--expression"]);
const INTERPRETER_NAME = /\b(?:[\w.-]*sh|python[23]?|pypy|node(?:js)?|deno|bun|perl|ruby|php|lua|awk|gawk|mawk|sed)\b/;
/** Flags whose quoted argument is a message or label, never a program to run. */
const DATA_ARG_FLAGS = new Set(["-m", "--message"]);
/** Commands that print or search their arguments, so a quoted argument is data. */
const DATA_ARG_COMMANDS = new Set(["echo", "printf", "print", "grep", "egrep", "fgrep", "rg", "ag"]);
/** Shell syntax that starts a new command word, for finding the current segment's. */
const COMMAND_BREAK = /[;|&\n()`]/;

/** Does the text before a quote end in a flag whose argument is a program to run? */
function introducesProgram(before: string): boolean {
	const last = before.match(/(\S+)\s*$/);
	if (!last) return false;
	const flag = last[1];
	if (!PROGRAM_ARG_FLAGS.has(flag)) return false;
	// `-c` and `-e` are also "here is a pattern" flags (`grep -e 'x'`), so they only
	// count next to something that runs a program. `--run` and `--expression` are
	// unambiguous on their own.
	return flag.startsWith("--") || INTERPRETER_NAME.test(before);
}

/** Is the text before a quote one that makes its argument data to print or search? */
function introducesData(before: string): boolean {
	const last = before.match(/(\S+)\s*$/);
	if (last && DATA_ARG_FLAGS.has(last[1])) return true;
	// The current segment's command word decides too: in
	// `printf "%s\n" "printenv is dangerous"` the token before the second literal
	// is the first literal, not `printf`. Only the segment after the last shell
	// separator counts, so `echo x; ssh host 'printenv'` cannot borrow `echo`.
	const segment = before.split(COMMAND_BREAK).pop() ?? "";
	const word = segment.match(/^\s*([\w./-]+)/);
	return word !== null && DATA_ARG_COMMANDS.has(word[1].replace(/^.*\//, ""));
}

function stripQuotedData(command: string, inProgramBody = false): string {
	let out = "";
	let i = 0;
	while (i < command.length) {
		const quote = command[i];
		if (quote !== "'" && quote !== '"' && quote !== "`") {
			out += quote;
			i += 1;
			continue;
		}
		let end = i + 1;
		while (end < command.length) {
			const c = command[end];
			if (c === "\\" && quote === '"') {
				end += 2;
				continue;
			}
			// POSIX single quotes *can* span a newline; what this scanner does is end
			// the scan at the first newline, so the rest of a multi-line body is then
			// scanned as top-level text. The error direction is tainting, which is the
			// safe one.
			if (c === "\n" && quote === "'") break;
			if (c === quote) break;
			end += 1;
		}
		if (end >= command.length) {
			// Unterminated quote (an apostrophe in prose does this): keep the rest as
			// written. Blanking to end-of-command would erase real commands after it.
			out += command.slice(i);
			break;
		}
		const body = command.slice(i + 1, end);
		if (quote === "`" || introducesProgram(command.slice(0, i))) {
			out += " " + stripQuotedData(body, true) + " ";
		} else if (quote === '"' && /[$`]/.test(body)) {
			out += command.slice(i, end + 1); // expands, so it stays under its own text
		} else if (inProgramBody || introducesData(command.slice(0, i))) {
			// Inside a program body a literal that is not itself a nested program is
			// string data; at top level a data introducer makes its quoted argument data.
			out += " ";
		} else {
			// Fail-closed default: an unknown runner's quoted argument is scanned as
			// written, exactly as it was before blanking existed.
			out += command.slice(i, end + 1);
		}
		i = end + 1;
	}
	return out;
}

function secretCommandReason(command: string, cwd: string): string | undefined {
	if (!command) return undefined;
	// Phrase arm: quoted data is blanked first, so a phrase that is only *named* does
	// not read as a command being run.
	const phrases = stripQuotedData(command);
	for (const { re, why } of SECRET_COMMAND_PATTERNS) {
		if (re.test(phrases)) return why;
	}
	// Path arm runs on the RAW command: a quoted path is still the file being opened,
	// so `cat "~/.ssh/id_ed25519"` and `cat ".env"` have to keep tainting. Blanking
	// quotes here would blind the gate's primary arm.
	// Split on shell syntax, then test each token as a path. The split class does
	// NOT break on `/`, so `$HOME/.ssh/id_ed25519` arrives as the single token
	// `HOME/.ssh/id_ed25519` (the `$` is a separator, the slashes are not). The
	// expansion is gone, but the token still contains `.ssh/` and ends in
	// `id_ed25519`, so the anchored patterns hit without any component splitting.
	for (const token of command.split(/[\s;|&()<>`"'$\t\n]+/)) {
		if (!token) continue;
		const reason = secretPathReason(token, cwd);
		if (reason) return reason;
	}
	return undefined;
}

/**
 * Why a grep would put secret material in context, or undefined if it would not.
 *
 * grep returns the text of every matching line, so naming no secret is not the same as
 * reading none: `grep -r password .` hands over whatever secrets.dec.yaml contains
 * without ever naming it. So the check is about what the search can sweep up, not only
 * the path it was handed:
 *
 *   - the search root, or its symlink target, matches the path table -> refuse
 *   - the root is a directory whose top level holds a secret-named file -> refuse
 *   - the root is a directory that cannot be listed -> refuse, failing closed
 *   - anything else -> allow (a root that does not exist is left for grep to fail on;
 *     in replay mode an unresolvable root taints instead, see secretReasonForToolCall)
 *
 * The sweep rule is one readdir of the search root, not a tree walk, so a plaintext
 * secret below the top level still slips through. Each entry is tested by its full path
 * under the searched root, not as a bare name: several table entries name a file inside
 * a directory (`.aws/credentials`, `.pi/agent/auth.json`) and can only match the full
 * path of the entry actually found. The root is symlink-resolved because pi hands it to
 * ripgrep unchanged and ripgrep reads the target; matching only the link name would let
 * `ln -s ~/.ssh notes` plus `grep x notes` through. Naming the matched file in the
 * reason is deliberate: it is a filename the operator can act on, not content.
 */
function secretGrepReason(rawPath: string | undefined, cwd: string, replay = false): string | undefined {
	const root = expandPath(rawPath ?? ".", cwd);

	const direct = secretPathReason(root, cwd);
	if (direct) return `grep searches ${direct}`;

	let real: string;
	let isDir: boolean;
	try {
		real = realpathSync(root);
		isDir = statSync(real).isDirectory();
	} catch {
		// Live: a root that does not exist makes grep fail on its own; nothing to sweep.
		// Replay: fail closed -- the recorded search may have swept a tree that is gone
		// now (deleted directory, broken symlink), and the transcript still holds
		// whatever it read.
		return replay ? `a recorded grep searched ${root}, which can no longer be resolved` : undefined;
	}
	if (real !== root) {
		const viaTarget = secretPathReason(real, cwd);
		if (viaTarget) return `grep searches ${viaTarget}`;
	}
	if (!isDir) return undefined;

	let names: string[];
	try {
		names = readdirSync(real);
	} catch {
		return `grep searches ${real}, which could not be listed`;
	}
	for (const name of names) {
		const entry = join(real, name);
		if (secretPathReason(entry, cwd)) return `grep searches ${real}, whose top level holds ${entry}`;
	}
	return undefined;
}

/**
 * The gated tool set in exactly one place. The live `tool_call` handler and the
 * transcript replay below must gate the same tools through the same rules; two
 * dispatchers drifting apart is how a tool taints a live session while a reload,
 * resume or fork silently forgets it ever happened.
 *
 * `replay` marks the transcript-replay caller. The grep arm reads the filesystem, so
 * live and replay cannot be identical: replay fails CLOSED where the live gate allows
 * -- a recorded grep root that can no longer be resolved taints, because the search
 * may have read something before the tree went away. The residual accepted limitation
 * is filesystem state that still resolves but has changed: a recorded directory grep
 * re-taints only while the secret-named file is still in that root, and a recorded
 * RELATIVE root re-resolves against the CURRENT cwd at replay time, which after a
 * resume is not necessarily the directory that was searched. The direct-path arm is
 * stable against filesystem state.
 */
function secretReasonForToolCall(
	name: string | undefined,
	args: Record<string, unknown>,
	cwd: string,
	replay = false,
): string | undefined {
	if (name === "read") return secretPathReason(String(args.path ?? ""), cwd);
	if (name === "bash") return secretCommandReason(String(args.command ?? ""), cwd);
	if (name === "grep")
		// `path` is optional and defaults to the current directory, so an omitted path is
		// not a safe default: it means "search wherever pi was started from".
		return secretGrepReason(typeof args.path === "string" ? args.path : undefined, cwd, replay);
	return undefined;
}

/**
 * Re-derive taint from the transcript after a reload, resume, fork, or after an
 * earlier compaction summarized the read away.
 *
 * `session_start` fires for all three with the previous conversation intact, and
 * pi does not replay tool calls into extension state, so a module-level flag would
 * come back false while the context still holds the secret. Replaying the recorded
 * tool-call inputs through the same matcher is the difference between a disclosed
 * limitation and a leak path.
 *
 * Walks `getEntries()` -- the raw transcript -- NOT `buildContextEntries()`, the
 * retained projection: compaction removes the summarized tool calls from the
 * projection, but the raw entries stay stored, so the raw walk does not go blind
 * when a read is compacted away. That matters because the summary itself may
 * carry the secret onward: a replay that could no longer see the read would let
 * the next /model switch ship that summary to a remote provider. The cost --
 * taint now survives compaction -- lands only on sessions that actually read
 * secrets, which were already pinned to local models before the compaction; a
 * clean session compacts clean. Entries from abandoned /tree branches are
 * included: conservative, and the right direction for a guard.
 *
 * Only tool-call inputs are replayed, not message prose: a session that merely
 * *discusses* `secrets.dec.yaml` must not come back tainted. An unreadable or
 * misshapen transcript fails CLOSED (tainted), the same rule as an unresolvable
 * recorded grep root: "cannot derive" is exactly the state a secret hides in.
 *
 * Returns the reason for the FIRST flagged tool call, or undefined when the
 * transcript is clean -- so the caller can attribute the taint instead of just
 * knowing about it. `string | undefined` keeps the truthiness contract the
 * summarizer relies on (`if (taintFromTranscript(ctx))`); the fail-closed
 * branches return a fixed reason, not `true`, so "cannot derive" is also
 * attributable.
 *
 * EXPORT CONTRACT (1/2, with `providerIsLocal`): compaction-summarizer.ts imports
 * this by relative path from the same extensions directory, so a compaction never
 * ships a tainted session's content to a remote summarizer. Renaming or moving
 * this function breaks that import; pi's loader then reports the summarizer as
 * failed to load, and scripts/pi-secret-guard-tests.sh fails on the load check.
 * The import also depends on both files being installed from one store directory
 * -- see `piExtensionStoreDir` in default.nix.
 */
export function taintFromTranscript(ctx: ExtensionContext): string | undefined {
	return taintReplay(ctx)?.reason;
}

/**
 * What the conservative replay keyed on, and where.
 *
 * `taintFromTranscript` is the export the summarizer uses; this is the same single walk
 * with the two extra fields the one-time heal needs, kept in one place so the heal and the
 * replay cannot drift into different readings of the same transcript -- the failure mode
 * this design keeps being reviewed for.
 *
 * `source` is `"entry"` when a recorded `secret-routing.taint` decided it, `"shape"` when
 * a replayed tool call did, and `"unknown"` for the two fail-closed states, where there is
 * nothing to attribute and no position to compare against.
 */
type TaintReplay = { reason: string; source: "entry" | "shape" | "unknown"; index: number };

function taintReplay(ctx: ExtensionContext): TaintReplay | undefined {
	type ContentItem = { type?: string; name?: string; arguments?: Record<string, unknown> };
	let entries: unknown;
	try {
		entries = ctx.sessionManager.getEntries();
	} catch {
		return { reason: "the session transcript could not be read", source: "unknown", index: -1 };
	}
	if (!Array.isArray(entries)) return { reason: "the session transcript has an unexpected shape", source: "unknown", index: -1 };
	const all = entries as EntryLike[];
	for (let index = 0; index < all.length; index++) {
		const raw = all[index];
		// A recorded taint: the detector's verdict, or a heal. This arm IGNORES
		// `secret-routing.clear` on purpose -- compaction must stay gated after a
		// clear, because the transcript still holds the material (design doc §3).
		if (raw?.type === "custom" && raw.customType === TAINT_ENTRY) {
			return { reason: raw.data?.reason ?? "a recorded secret-routing taint", source: "entry", index };
		}
		const content = raw?.message?.content;
		if (!Array.isArray(content)) continue;
		for (const item of content as ContentItem[]) {
			if (item?.type !== "toolCall" || !item.arguments) continue;
			const args = item.arguments as Record<string, unknown>;
			const reason = secretReasonForToolCall(item.name, args, ctx.cwd, true);
			if (reason) return { reason, source: "shape", index };
		}
	}
	return undefined;
}

/**
 * The physical model that answered last, read off the branch.
 *
 * Under a virtual model the *selected* provider is the router's id, absent from
 * models.json, so every predicate that asked `ctx.model?.provider` would call a
 * routed session remote and block its secret reads -- the router would be dead on
 * arrival (design doc §4 decision 5). `undefined` before the first assistant message
 * is safe: no tool call can exist yet, and every caller treats it as remote.
 *
 * It is the **later** of the last `model_change` and the last assistant message, not the
 * assistant message alone (decision 5, round 4's B1). A `/model` switch appends a
 * `model_change` and sends nothing, so an operator who switches to a remote provider and
 * then has a gated read judged on the assistant message alone is still called local: the
 * read passes, taints after the content is in context, and ships on the next request.
 * That is the exact bypass this helper exists to close, and `tool_call` is where it bites
 * -- which is why the rule applies here and not only at `session_start`.
 *
 * A `model_change` naming the router's own provider selects no physical model -- the
 * router decides per request and nothing has answered since -- so it resolves to unknown,
 * which every caller treats as remote. Falling back to the older assistant message there
 * would call the session local while the router may dispatch remote.
 */
export function dispatchedProvider(ctx: ExtensionContext): ModelRef | undefined {
	let branch: unknown;
	try {
		branch = ctx.sessionManager.getBranch();
	} catch {
		return undefined;
	}
	if (!Array.isArray(branch)) return undefined;
	const entries = branch as EntryLike[];
	let assistant = -1;
	let switched = -1;
	for (let i = entries.length - 1; i >= 0 && (assistant < 0 || switched < 0); i--) {
		const entry = entries[i];
		const message = entry?.message;
		if (assistant < 0 && message?.role === "assistant" && typeof message.provider === "string" && typeof message.model === "string") {
			assistant = i;
		} else if (switched < 0 && entry?.type === "model_change" && typeof entry.provider === "string" && typeof entry.modelId === "string") {
			switched = i;
		}
	}
	// Whichever of the two came last decides; a switch with no answer after it wins.
	if (switched > assistant) {
		const entry = entries[switched];
		const provider = entry?.provider;
		const modelId = entry?.modelId;
		if (provider === ROUTER_PROVIDER || typeof provider !== "string" || typeof modelId !== "string") return undefined;
		return { provider, id: modelId };
	}
	if (assistant < 0) return undefined;
	const last = entries[assistant]?.message;
	if (typeof last?.provider !== "string" || typeof last?.model !== "string") return undefined;
	return { provider: last.provider, id: last.model };
}

/**
 * The live fold: recorded taints and clears on the **current branch**, in order, and
 * nothing else.
 *
 * No shape replay here, deliberately. The assistant's `toolCall` is already in the
 * transcript when `tool_call` refuses it, and a refused call leaves no `tool_result`,
 * so a replay could not tell an attempt from a read -- it would taint a session that
 * never saw content and pin it local. Both gates append an entry at the moment they
 * actually taint, which is what makes this complete.
 *
 * Fails closed on the two states the shipped replay already fails closed on: an
 * unreadable transcript and an unexpected shape both return tainted. "Cannot derive"
 * is exactly the state a secret hides in.
 */
export function sessionTaint(ctx: ExtensionContext): TaintState {
	let branch: unknown;
	try {
		branch = ctx.sessionManager.getBranch();
	} catch {
		return { tainted: true, trigger: "the session transcript could not be read" };
	}
	if (!Array.isArray(branch)) {
		return { tainted: true, trigger: "the session transcript has an unexpected shape" };
	}
	const entries = branch as EntryLike[];
	let leaf: string | null = null;
	try {
		leaf = ctx.sessionManager.getLeafId() ?? null;
	} catch {
		leaf = null;
	}
	let index = 0;
	let state: TaintState = { tainted: false };
	if (
		taintMemo &&
		taintMemo.leaf === leaf &&
		taintMemo.index <= entries.length &&
		(taintMemo.index === 0 || entries[taintMemo.index - 1]?.id === taintMemo.lastId)
	) {
		index = taintMemo.index;
		state = taintMemo.state;
	}
	for (; index < entries.length; index++) {
		const entry = entries[index];
		if (entry?.type !== "custom") continue;
		if (entry.customType === TAINT_ENTRY) {
			state = {
				tainted: true,
				trigger: entry.data?.reason ?? "a recorded secret-routing taint",
				from: entry.data?.from,
			};
		} else if (entry.customType === CLEAR_ENTRY) {
			// A clear resets everything before it on this branch, including the
			// revert target: the operator judged the trigger a false positive.
			state = { tainted: false };
		}
	}
	taintMemo = { leaf, index, lastId: entries[index - 1]?.id, state };
	return state;
}

/**
 * Fingerprints of content approved by an operator clear on the current branch.
 * The clear command copies them from taint and adjudication entries; no content
 * bytes are stored in the ledger. An unreadable branch yields no approvals, so
 * the detector keeps its fail-closed behavior.
 */
export function clearedContentHashes(ctx: ExtensionContext): ReadonlySet<string> {
	let branch: unknown;
	try {
		branch = ctx.sessionManager.getBranch();
	} catch {
		return new Set();
	}
	if (!Array.isArray(branch)) return new Set();
	const hashes = new Set<string>();
	for (const entry of branch as EntryLike[]) {
		if (entry?.type !== "custom" || entry.customType !== CLEAR_ENTRY) continue;
		const approved = entry.data?.contentHashes;
		if (!Array.isArray(approved)) continue;
		for (const hash of approved) {
			if (typeof hash === "string") hashes.add(hash);
		}
	}
	return hashes;
}

/**
 * Collect the content fingerprints covered by the next clear. Later results can
 * be withheld without adding another taint entry, so include their adjudication
 * entries as well as the first taint.
 */
function contentHashesForClear(ctx: ExtensionContext): string[] {
	let branch: unknown;
	try {
		branch = ctx.sessionManager.getBranch();
	} catch {
		return [];
	}
	if (!Array.isArray(branch)) return [];
	const hashes = new Set<string>();
	for (const entry of branch as EntryLike[]) {
		if (entry?.type !== "custom") continue;
		const data = entry.data;
		if (entry.customType === TAINT_ENTRY) {
			if (typeof data?.contentHash === "string") hashes.add(data.contentHash);
			continue;
		}
		if (entry.customType !== ADJUDICATE_ENTRY || !data || typeof data.contentHash !== "string") continue;
		const secretDecision =
			data.withheld === true ||
			data.verdict === "secret" ||
			data.verdict === "budget exceeded" ||
			data.verdict === "turn budget exceeded" ||
			data.cause === "throw";
		if (secretDecision) hashes.add(data.contentHash);
	}
	return [...hashes];
}

/** The last pin on the branch. Only this file writes the footer; the router asks for a refresh. */
function currentPin(ctx: ExtensionContext): string | undefined {
	let branch: unknown;
	try {
		branch = ctx.sessionManager.getBranch();
	} catch {
		return undefined;
	}
	if (!Array.isArray(branch)) return undefined;
	for (let i = branch.length - 1; i >= 0; i--) {
		const entry = branch[i] as EntryLike;
		if (entry?.type === "custom" && entry.customType === PIN_ENTRY) {
			return entry.data?.pin === "local" ? "local" : undefined;
		}
	}
	return undefined;
}

/**
 * Does the one-time heal apply? It is an **ordering**, not a presence test (design doc §3,
 * §6.4), and it is bounded by what the replay keyed on.
 *
 * Presence is wrong, not merely weaker: a pre-change transcript that was cleared once
 * carries a `clear` entry forever, so "no routing entry of either kind" is false for
 * exactly the resumed sessions the heal exists for -- those sessions would gate on
 * nothing. Under the ordering rule a clear *after* the shape match wins and the cleared
 * session stays cleared, while a clear *before* it does not stop the heal.
 *
 * Two bounds the presence test could not express:
 *
 * - the heal fires only when the replay's trigger was a **shape replay**. When a recorded
 *   entry decided it there is nothing to heal, and appending another would duplicate the
 *   taint on every resume.
 * - the comparison is against the **current branch**, not every entry. A clear on an
 *   abandoned branch is not the operator's decision about this branch, and letting it
 *   suppress the heal would leave the live readers off on a branch that was never cleared.
 *
 * Positions come from the array the replay walked, so the two sides are comparable;
 * `getBranch()` is a subsequence of `getEntries()`. A routing entry that cannot be located
 * there stops the heal: guessing that it predates the shape match is how a clear gets
 * silently undone.
 */
function healApplies(ctx: ExtensionContext, replay: TaintReplay | undefined): boolean {
	if (replay === undefined || replay.source !== "shape") return false;
	let branch: unknown;
	let entries: unknown;
	try {
		branch = ctx.sessionManager.getBranch();
		entries = ctx.sessionManager.getEntries();
	} catch {
		return false;
	}
	if (!Array.isArray(branch) || !Array.isArray(entries)) return false;
	const onBranch = new Set<string>();
	for (const entry of branch as EntryLike[]) {
		if (entry?.type === "custom" && (entry.customType === TAINT_ENTRY || entry.customType === CLEAR_ENTRY)) {
			if (typeof entry.id !== "string") return false;
			onBranch.add(entry.id);
		}
	}
	if (onBranch.size === 0) return true;
	let located = 0;
	let last = -1;
	(entries as EntryLike[]).forEach((entry, index) => {
		if (typeof entry?.id === "string" && onBranch.has(entry.id)) {
			located++;
			if (index > last) last = index;
		}
	});
	if (located < onBranch.size) return false;
	return last < replay.index;
}

/**
 * The taint trigger, shortened for the status line: the reason's parenthetical
 * detail (a full path, a grep sweep's file list) is dropped and the remainder
 * clipped, so the footer stays readable. The full reason lives in the notify and
 * the refusal, which is where the operator actually reads it.
 */
function shortTaintReason(trigger: string | undefined): string {
	if (!trigger) return "";
	const head = trigger.split(" (")[0];
	const clipped = head.length > 56 ? `${head.slice(0, 53)}...` : head;
	return `: ${clipped}`;
}

function updateStatus(ctx: ExtensionContext): void {
	const state = sessionTaint(ctx);
	const pinned = currentPin(ctx) === "local";
	if (!state.tainted) {
		ctx.ui.setStatus(STATUS_KEY, pinned ? "routing pinned local" : undefined);
		return;
	}
	// The footer answers "where does the NEXT request go", so it reads the SELECTED model.
	// `dispatchedProvider` answers the other question -- what actually ran -- and the live
	// `tool_call` gate and the detector use it for exactly that reason (design decision 5);
	// the taint entry's `from` is the same fact, kept as a revert target. Restoring a session
	// does not fire `model_select` (pi docs, Model Events) and the restored model is the last
	// `model_change` or assistant message, whichever is later, so after `/model remote` then
	// a resume the selected provider is remote while the last assistant message is still
	// local: keying the footer on the transcript would drop the marker exactly then.
	const selected = ctx.model?.provider;
	const parts = [`secrets in context${shortTaintReason(state.trigger)}`];
	// Three states, not two. "Unknown" is a different claim from "remote": the gate treats
	// both as unsafe (decision 5), but the footer must not assert a provider it could not
	// read.
	if (!selected) parts.push("model unknown");
	else if (!isLocalProvider(selected)) parts.push("REMOTE model");
	if (pinned) parts.push("pinned local");
	ctx.ui.setStatus(STATUS_KEY, parts.join(" + "));
}

/**
 * Re-render the footer from the current branch. Exported so `/route-pin` can make the
 * pin visible on the command rather than on the next guard event. It reads only `ctx`
 * and the transcript, never module state, which is what keeps it inside the export
 * contract above.
 */
export function refreshStatus(ctx: ExtensionContext): void {
	updateStatus(ctx);
}

export default function (pi: ExtensionAPI) {
	pi.on("session_start", async (event, ctx) => {
		localProviders = undefined;
		taintMemo = undefined;
		ensureConfig(ctx);
		const reason = (event as { reason?: string }).reason;
		if (reason === "reload" || reason === "resume" || reason === "fork") {
			// Same conversation, fresh module state: derive, do not assume clean. This is
			// the conservative arm, so it also sees what the hot path deliberately cannot:
			// the filesystem grep arm and a taint recorded on a branch that is no longer
			// current.
			const replay = taintReplay(ctx);
			const derived = replay?.reason;
			if (derived !== undefined) {
				// One-time heal. A transcript recorded before the ledger existed carries no
				// routing entry, so `sessionTaint` would call it clean and stop gating -- the
				// silent regression this change exists to prevent. A branch whose last routing
				// entry postdates the shape match is left alone: healing after a clear would
				// undo the operator's decision on every resume. See `healApplies`.
				if (healApplies(ctx, replay)) {
					try {
						pi.appendEntry(TAINT_ENTRY, { reason: derived });
					} catch {
						// A persist failure must not also silence the warning and the footer below.
						// With no entry `sessionTaint` calls this session clean on the live path,
						// which is the silent un-gating the heal exists to prevent, so say so loudly.
						ctx.ui.notify(
							`secret-guard: this session (${reason}) read secrets earlier and the taint could not be recorded ` +
								`(${derived}). Treat this session as holding secret material: do not send another message on a ` +
								"remote model, and start /new before using one.",
							"error",
						);
					}
				}
				// The warning answers "where does the next request go", so it reads the SELECTED
				// model. The last assistant message (`dispatched`) is the wrong question here:
				// restoring does not fire `model_select`, and a `model_change` after the last
				// assistant message wins the restore, so after `/model remote` then a resume the
				// selected provider is remote while the last assistant message is still local.
				// Keying on the transcript would skip this warning in exactly that case.
				const selected = ctx.model?.provider;
				if (!isLocalProvider(selected)) {
					ctx.ui.notify(
						`secret-guard: this session (${reason}) read secrets earlier and its context still holds them ` +
							`(${derived}), but ${selected ?? "the current provider"} is remote. Do not send another ` +
							`message on this model; switch to a local model, start /new, or have the operator confirm the ` +
							`trigger was a false positive with /secret-guard-clear.`,
						"error",
					);
				}
			}
		}
		updateStatus(ctx);
	});

	pi.on("tool_call", async (event, ctx) => {
		ensureConfig(ctx);

		// The gated set lives in secretReasonForToolCall, shared with the transcript
		// replay so the live gate and the replay can never gate different tools.
		const reason = secretReasonForToolCall(event.toolName, event.input as Record<string, unknown>, ctx.cwd);
		if (!reason) return undefined;

		const dispatched = dispatchedProvider(ctx);
		const provider = dispatched?.provider;
		if (isLocalProvider(provider)) {
			if (!sessionTaint(ctx).tainted) {
				// The ledger is the truth: append, do not set a flag. `from` is what
				// `model_select` reverts to when the event carries no previous model, and
				// it has to be the *dispatched* model -- under a virtual model `ctx.model`
				// is the router.
				pi.appendEntry(TAINT_ENTRY, { reason, from: dispatched });
				ctx.ui.notify(
					`secret-guard: ${provider} is local, so ${reason} was allowed. This session now holds secret material: ` +
						`switching to a remote model will be refused until you start /new, or the operator judges this ` +
						`trigger a false positive and clears it with /secret-guard-clear.`,
					"warning",
				);
			}
			updateStatus(ctx);
			return undefined;
		}

		// The advice depends on what the operator can actually do from here. Under the
		// router, a provider id is not selectable without leaving the virtual model, so
		// the pin is the move (design doc §9 bullet 8).
		const advice =
			ctx.model?.provider === ROUTER_PROVIDER
				? "Run `/route-pin local`, then re-read it"
				: `Read it under ${localHint(ctx)} instead`;
		return {
			block: true,
			reason:
				`secret-guard: ${provider ?? "unknown provider"} is remote and ${reason} would put secret material in its context. ` +
				`${advice}, or ask the operator to provide the value.`,
		};
	});

	pi.on("model_select", async (event, ctx) => {
		ensureConfig(ctx);
		const next = event.model;
		const state = sessionTaint(ctx);
		if (!state.tainted || revertingModel || isLocalProvider(next?.provider)) {
			updateStatus(ctx);
			return undefined;
		}

		// `previousModel` is documented as undefined on the first selection, and a
		// resumed or forked session has no previous model in this process either. The
		// taint entry records the model that was dispatched when it was written, which
		// is the same fact the old module variable held -- and unlike the variable, it
		// survives a resume.
		const target = event.previousModel ?? state.from;
		ctx.ui.notify(
			`secret-guard: this session read secrets while a local model was selected, so its context holds secret material ` +
				`(trigger: ${state.trigger ?? "the recorded reason is unknown"}). ` +
				`Refusing to hand that to ${next?.provider}/${next?.id}.` +
				(target ? ` Reverting to ${target.provider}/${target.id}.` : " No revert target is known -- switch back manually.") +
				` Start /new for a clean session before using a remote model, or have the operator clear the taint with ` +
					`/secret-guard-clear if the trigger was a false positive.`,
			"error",
		);
		if (target) {
			revertingModel = true;
			let reverted = false;
			try {
				// The revert emits model_select again; the guard above makes that
				// nested call fall through instead of recursing.
				// pi reports a failed revert by RETURNING false -- it does not throw,
				// so the boolean is the only way to learn the switch did not happen.
				reverted = (await pi.setModel(target)) !== false;
			} catch {
				reverted = false;
			} finally {
				revertingModel = false;
			}
			if (!reverted) {
				ctx.ui.notify(
					`secret-guard: the revert to ${target.provider}/${target.id} did not happen (no auth for that provider). ` +
						`The secret material is still in this context: do not send another message on ` +
						`${next?.provider}/${next?.id}. Switch back by hand, or start /new.`,
					"error",
				);
			}
		}
		updateStatus(ctx);
		return undefined;
	});

	/**
	 * The operator-only taint clear (issue #204 F3, design doc §12.2). pi slash
	 * commands are typed by a human in the TUI -- there is no tool a model can call
	 * to invoke one -- and the clear sits behind ctx.ui.confirm, so the party that
	 * judges "that was a false positive" is the operator, never the model.
	 *
	 * It writes a `secret-routing.clear` entry rather than clearing a flag. That is a
	 * deliberate change from the first version, which was live-only: the router in
	 * phase 2 derives on every request, so a clear that lived in memory would be undone
	 * by the next request rather than by the next restart. It also carries content
	 * fingerprints so the detector can release those reads without disabling detection
	 * for other content. What it does NOT do is reach compaction: the summarizer uses
	 * the conservative arm, which ignores clears, so a cleared session's transcript is
	 * still gated when it is compacted. And a resume warns again, because the transcript
	 * still holds the material.
	 */
	pi.registerCommand("secret-guard-clear", {
		description:
			"Clear this session's secret-guard taint and release recorded reads after confirming a false positive (operator only; compaction stays gated)",
			handler: async (_args: string, ctx: ExtensionContext) => {
				const state = sessionTaint(ctx);
				if (!state.tainted) {
					ctx.ui.notify("secret-guard: this session is not tainted.", "info");
					return;
				}
				if (ctx.hasUI === false) {
					// No way to put a confirm in front of a non-interactive run; failing
					// closed keeps the taint, which is the safe direction.
					ctx.ui.notify(
						`secret-guard: cannot clear the taint (${state.trigger ?? "reason unknown"}) without a UI to confirm in. ` +
							`Start /new for a clean session.`,
						"error",
					);
					return;
				}
				const ok = await ctx.ui.confirm(
					"Clear secret taint?",
					`secret-guard tainted this session because: ${state.trigger ?? "the recorded reason is unknown"}.\n` +
						"Clearing unblocks remote model routing and releases the recorded withheld reads.\n" +
						"Other content remains guarded. Compaction re-reads the transcript and\n" +
						"stays gated, and a resume warns again. Confirm only if the triggering call did not\n" +
						"actually read a secret (for example the AGENTS.md `coder external-auth access-token`\n" +
						"probe, which the guard taints deliberately -- see the design doc §9 bullet 5).",
				);
				if (!ok) {
					ctx.ui.notify(`secret-guard: taint kept (${state.trigger ?? "reason unknown"}).`, "info");
					return;
				}
				const was = state.trigger;
				// The ledger is the truth: append the reset and the content approvals;
				// the next fold and the detector both see them.
				const contentHashes = contentHashesForClear(ctx);
				pi.appendEntry(CLEAR_ENTRY, contentHashes.length > 0 ? { contentHashes } : {});
				updateStatus(ctx);
				const releaseNote =
					contentHashes.length > 0
						? " Recorded detector reads are released; other content remains guarded."
						: " No content fingerprints were recorded, so no detector read was released; use a local model or /new to read it.";
				ctx.ui.notify(
					`secret-guard: taint cleared by operator command. It was: ${was ?? "reason unknown"}.${releaseNote} The clear is ` +
						`recorded on this branch, so the guard keeps it; compaction still reads the transcript and ` +
						`stays gated, and a resume warns again.`,
					"warning",
				);
			},
		});
}
