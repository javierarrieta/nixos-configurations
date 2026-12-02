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
 *   tainted -> remote the switch is reverted and the operator told to start /new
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
 *   *content*, so it is gated on its search root: the root matching the path table,
 *   or the searched directory's top level holding a secret-named file. The second
 *   rule is what catches `grep -r password .` in a tree that happens to contain
 *   secrets.dec.yaml, which never names the file. A secret below the top level of the
 *   searched directory still gets through; `find` and `ls` are name-only and are
 *   genuinely not a content path.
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
import { isToolCallEventType } from "@earendil-works/pi-coding-agent";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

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
 * would recognise. Each is matched against the raw command text. The `sops` rule
 * matches any flag containing a `d`, not specifically a decrypt flag, so
 * `sops -e f --output-dir out` is blocked as a false positive; that direction is
 * the cheap one.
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
	{ re: /\bexternal-auth\s+access-token\b/i, why: "credential fetch" },
	{ re: /\bkubectl\s+get\s+secret(s)?\b/i, why: "cluster secret read" },
	{ re: /\bvault\s+(read|kv\s+get)\b/i, why: "vault read" },
];

let localProviders: Set<string> | undefined;
let configReadable = true;
let sessionTaintedWithSecrets = false;
/** The local model in use when the session was tainted -- the revert target when
 *  `model_select` has no `previousModel` (documented as undefined on first
 *  selection, and absent after a resume or fork). */
let taintedFromModel: { provider: string; id: string } | undefined;
let revertingModel = false;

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

/** What to suggest when a read is blocked: a provider that is actually local here. */
function localHint(): string {
	const names = localProviders ? [...localProviders] : [];
	return names.length > 0 ? names.join(" or ") : "a local model";
}

function expandPath(candidate: string, cwd: string): string {
	if (candidate === "~") return homedir();
	if (candidate.startsWith("~/")) return join(homedir(), candidate.slice(2));
	return candidate.startsWith("/") ? candidate : join(cwd, candidate);
}

function secretPathReason(candidate: string, cwd: string): string | undefined {
	if (!candidate) return undefined;
	const expanded = expandPath(candidate, cwd);
	for (const { re, why } of SECRET_PATH_PATTERNS) {
		if (re.test(expanded)) return `${why} (${candidate})`;
	}
	return undefined;
}

function secretCommandReason(command: string, cwd: string): string | undefined {
	if (!command) return undefined;
	for (const { re, why } of SECRET_COMMAND_PATTERNS) {
		if (re.test(command)) return why;
	}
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
 *   - the search root itself matches the path table -> refuse
 *   - the root is a directory whose top level holds a secret-named file -> refuse
 *   - anything else -> allow
 *
 * The second rule is one readdir of the search root, not a tree walk, so a plaintext
 * secret below the top level still slips through. Naming the matched file in the reason
 * is deliberate: it is a filename the operator can act on, not content.
 */
function secretGrepReason(rawPath: string | undefined, cwd: string): string | undefined {
	const root = expandPath(rawPath ?? ".", cwd);

	const direct = secretPathReason(root, cwd);
	if (direct) return `grep searches ${direct}`;

	let isDir: boolean;
	try {
		isDir = statSync(root).isDirectory();
	} catch {
		// A root that does not exist makes grep fail on its own; there is nothing to sweep.
		return undefined;
	}
	if (!isDir) return undefined;

	let names: string[];
	try {
		names = readdirSync(root);
	} catch {
		return `grep searches ${root}, which could not be listed`;
	}
	for (const name of names) {
		if (secretPathReason(name, cwd)) return `grep searches ${root}, whose top level holds ${name}`;
	}
	return undefined;
}

/**
 * Re-derive taint from the transcript after a reload, resume or fork.
 *
 * `session_start` fires for all three with the previous conversation intact, and
 * pi does not replay tool calls into extension state, so a module-level flag would
 * come back false while the context still holds the secret. Replaying the recorded
 * tool-call inputs through the same matcher is the difference between a disclosed
 * limitation and a leak path.
 *
 * Only tool-call inputs are replayed, not message prose: a session that merely
 * *discusses* `secrets.dec.yaml` must not come back tainted. If pi's entry shape
 * ever stops matching this walk, the result is "not derived", which is today's
 * behaviour rather than a crash.
 */
function taintFromTranscript(ctx: ExtensionContext): boolean {
	type ContentItem = { type?: string; name?: string; arguments?: Record<string, unknown> };
	type Entry = { message?: { role?: string; content?: unknown } };
	let entries: unknown;
	try {
		entries = ctx.sessionManager.buildContextEntries();
	} catch {
		return false;
	}
	if (!Array.isArray(entries)) return false;
	for (const entry of entries as Entry[]) {
		const content = entry?.message?.content;
		if (!Array.isArray(content)) continue;
		for (const item of content as ContentItem[]) {
			if (item?.type !== "toolCall" || !item.arguments) continue;
			const args = item.arguments as Record<string, unknown>;
			const reason =
				item.name === "bash"
					? secretCommandReason(String(args.command ?? ""), ctx.cwd)
					: item.name === "read"
						? secretPathReason(String(args.path ?? ""), ctx.cwd)
						: undefined;
			if (reason) return true;
		}
	}
	return false;
}

function updateStatus(ctx: ExtensionContext): void {
	if (!sessionTaintedWithSecrets) {
		ctx.ui.setStatus(STATUS_KEY, undefined);
		return;
	}
	const remote = !isLocalProvider(ctx.model?.provider);
	ctx.ui.setStatus(STATUS_KEY, remote ? "secrets in context + REMOTE model" : "secrets in context");
}

export default function (pi: ExtensionAPI) {
	pi.on("session_start", async (event, ctx) => {
		localProviders = undefined;
		ensureConfig(ctx);
		const reason = (event as { reason?: string }).reason;
		if (reason === "reload" || reason === "resume" || reason === "fork") {
			// Same conversation, fresh module state: derive, do not assume clean.
			sessionTaintedWithSecrets = taintFromTranscript(ctx);
			taintedFromModel = undefined;
			if (sessionTaintedWithSecrets && !isLocalProvider(ctx.model?.provider)) {
				ctx.ui.notify(
					`secret-guard: this ${reason}ed session read secrets earlier and its context still holds them, ` +
						`but ${ctx.model?.provider ?? "the current provider"} is remote. Do not send another message ` +
						`on this model; switch to a local model or start /new.`,
					"error",
				);
			}
		} else {
			sessionTaintedWithSecrets = false;
			taintedFromModel = undefined;
		}
		updateStatus(ctx);
	});

	pi.on("tool_call", async (event, ctx) => {
		ensureConfig(ctx);

		let reason: string | undefined;
		if (isToolCallEventType("read", event)) {
			reason = secretPathReason(String(event.input.path ?? ""), ctx.cwd);
		} else if (isToolCallEventType("bash", event)) {
			reason = secretCommandReason(String(event.input.command ?? ""), ctx.cwd);
		} else if (isToolCallEventType("grep", event)) {
			// `path` is optional and defaults to the current directory, so an omitted path is
			// not a safe default: it means "search wherever pi was started from".
			reason = secretGrepReason(
				typeof event.input.path === "string" ? event.input.path : undefined,
				ctx.cwd,
			);
		} else {
			return undefined;
		}
		if (!reason) return undefined;

		const provider = ctx.model?.provider;
		if (isLocalProvider(provider)) {
			if (!sessionTaintedWithSecrets) {
				sessionTaintedWithSecrets = true;
				taintedFromModel = ctx.model ? { provider: ctx.model.provider, id: ctx.model.id } : undefined;
				ctx.ui.notify(
					`secret-guard: ${provider} is local, so ${reason} was allowed. This session now holds secret material: switching to a remote model will be refused until you start /new.`,
					"warning",
				);
			}
			updateStatus(ctx);
			return undefined;
		}

		return {
			block: true,
			reason:
				`secret-guard: ${provider ?? "unknown provider"} is remote and ${reason} would put secret material in its context. ` +
				`Read it under ${localHint()} instead, or ask the operator to provide the value.`,
		};
	});

	pi.on("model_select", async (event, ctx) => {
		ensureConfig(ctx);
		const next = event.model;
		if (!sessionTaintedWithSecrets || revertingModel || isLocalProvider(next?.provider)) {
			updateStatus(ctx);
			return undefined;
		}

		// `previousModel` is documented as undefined on the first selection, and a
		// resumed or forked session has no previous model in this process either.
		// Falling back to the model that was running when the taint happened keeps
		// the revert working in exactly the case the event cannot describe.
		const target = event.previousModel ?? taintedFromModel;
		ctx.ui.notify(
			`secret-guard: this session read secrets while a local model was selected, so its context holds secret material. ` +
				`Refusing to hand that to ${next?.provider}/${next?.id}.` +
				(target ? ` Reverting to ${target.provider}/${target.id}.` : " No revert target is known -- switch back manually.") +
				` Start /new for a clean session before using a remote model.`,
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
}
