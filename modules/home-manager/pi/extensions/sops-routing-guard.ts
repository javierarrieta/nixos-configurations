/**
 * Provider-aware secret routing: keep decrypted secrets out of remote model context.
 *
 * Managed by home-manager -- linked read-only into ~/.pi/agent/extensions/ by
 * modules/home-manager/pi/default.nix (`piExtensionNames`). Edit the repo copy;
 * the linked file cannot be edited.
 *
 * Design doc: docs/superpowers/specs/2026-12-02-pi-secret-provider-routing-design.md
 *
 * WHY
 *
 * pi sends the whole conversation to whichever model is selected. A session that
 * read a SOPS secret, an SSH key or `printenv` while driving a local model keeps
 * that text in its context, and switching to a remote model with /model ships all
 * of it to that provider on the next request. Nothing in pi tracks this:
 * `docs/security.md` warns about extensions and project trust, not about the
 * model switch itself, and `model_select` is documented as a notification.
 *
 * So the gate is the model's provider:
 *
 *   local provider    full access; a secret read marks the session tainted
 *   remote provider   secret paths and secret-reading commands are blocked
 *   tainted -> remote the switch is reverted and the operator told to start /new
 *
 * WHAT COUNTS AS LOCAL
 *
 * `localProviders` is read from `<agentDir>/extensions/sops-routing-guard/config.json`,
 * which the flake generates from the providers it declares in models.json -- the
 * self-hosted endpoints (halogen on llm01, omlx on the laptop). Nothing is
 * hardcoded here except a fallback for when that file is missing, so a new
 * self-hosted provider becomes local by being declared, not by an edit here.
 * A provider that is neither listed nor known is treated as remote: the gate
 * fails closed, including when `ctx.model` is undefined.
 *
 * LIMITS, STATED RATHER THAN LEFT IMPLIED
 *
 * - `read` and `bash` only. `grep`/`find`/`ls` can still name a secret path under
 *   a remote model; they cannot put its contents in the context, which is what
 *   leaks.
 * - `write` and `edit` are not gated. This guards the inbound direction (what a
 *   model is shown). The outbound direction (a secret reaching git) is
 *   pi-secret-guard's job, and it is declared alongside this file.
 * - `session_start` clears the taint, so a resumed session does not remember a
 *   secret read before it was saved. Start a new session after secret work
 *   rather than resuming out of it.
 * - A secret reached through expansion (`echo $TOKEN`, `$(...)`) is invisible
 *   here: the guard sees the command text, not what the shell expands it to.
 *   `printenv` and `export -p` are blocked because they are the expansion that
 *   an agent reaches for most often.
 */
import { isToolCallEventType } from "@earendil-works/pi-coding-agent";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const STATUS_KEY = "secret-guard";

/** Used only when the generated config is absent, so the guard still fails closed. */
const FALLBACK_LOCAL_PROVIDERS = ["llm01-halogen", "llm01-halogen-public", "local-omlx"];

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

function readLocalProviders(): string[] {
	try {
		const raw = readFileSync(join(agentDir(), "extensions", "sops-routing-guard", "config.json"), "utf8");
		const parsed = JSON.parse(raw) as { localProviders?: unknown };
		if (Array.isArray(parsed.localProviders)) {
			const list = parsed.localProviders.filter((name): name is string => typeof name === "string" && name.length > 0);
			if (list.length > 0) return list;
		}
	} catch {
		// Missing or unreadable config falls through to the fallback on purpose:
		// a guard that disables itself because one file is absent is worse than a
		// guard that keeps a stale, conservative list.
	}
	return FALLBACK_LOCAL_PROVIDERS;
}

/**
 * Paths whose *contents* are secret material. The left boundary is a
 * non-alphanumeric class rather than `^|/` so a bash token like
 * `--env-file=.env` matches without pre-splitting the argument.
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
 * would recognise. Each is matched against the raw command text.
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
let sessionTaintedWithSecrets = false;
let revertingModel = false;

function ensureConfig(): void {
	localProviders ??= new Set(readLocalProviders());
}

function isLocalProvider(provider: string | undefined): boolean {
	return provider !== undefined && (localProviders ?? new Set(readLocalProviders())).has(provider);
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
	// Split on shell syntax, then test each word as a path. `$HOME/.ssh/id_ed25519`
	// arrives as `HOME`, `.ssh`, `id_ed25519` -- the expansion is gone, but the
	// path components still name the secret, which is enough to block it.
	for (const token of command.split(/[\s;|&()<>`"'$\t\n]+/)) {
		if (!token) continue;
		const reason = secretPathReason(token, cwd);
		if (reason) return reason;
	}
	return undefined;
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
	pi.on("session_start", async (_event, ctx) => {
		localProviders = new Set(readLocalProviders());
		// A new session has a new context, so the taint does not carry over. This is
		// also why a *resumed* session starts clean -- see the limits in the header.
		sessionTaintedWithSecrets = false;
		updateStatus(ctx);
	});

	pi.on("tool_call", async (event, ctx) => {
		ensureConfig();

		let reason: string | undefined;
		if (isToolCallEventType("read", event)) {
			reason = secretPathReason(String(event.input.path ?? ""), ctx.cwd);
		} else if (isToolCallEventType("bash", event)) {
			reason = secretCommandReason(String(event.input.command ?? ""), ctx.cwd);
		} else {
			return undefined;
		}
		if (!reason) return undefined;

		const provider = ctx.model?.provider;
		if (isLocalProvider(provider)) {
			if (!sessionTaintedWithSecrets) {
				sessionTaintedWithSecrets = true;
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
				`Read it under a local model (llm01-halogen) instead, or ask the operator to provide the value.`,
		};
	});

	pi.on("model_select", async (event, ctx) => {
		ensureConfig();
		const next = event.model;
		if (!sessionTaintedWithSecrets || revertingModel || isLocalProvider(next?.provider)) {
			updateStatus(ctx);
			return undefined;
		}

		const previous = event.previousModel;
		ctx.ui.notify(
			`secret-guard: this session read secrets while a local model was selected, so its context holds secret material. ` +
				`Refusing to hand that to ${next?.provider}/${next?.id}.` +
				(previous ? ` Reverting to ${previous.provider}/${previous.id}.` : "") +
				` Start /new for a clean session before using a remote model.`,
			"error",
		);
		if (previous) {
			revertingModel = true;
			try {
				// The revert emits model_select again; the guard above makes that
				// nested call fall through instead of recursing.
				await pi.setModel(previous);
			} catch {
				// Nothing to do but tell the operator, which the notify above did.
			} finally {
				revertingModel = false;
			}
		}
		updateStatus(ctx);
		return undefined;
	});
}
