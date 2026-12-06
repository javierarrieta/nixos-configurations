/**
 * Compaction model: summarize with a chosen remote model instead of the conversation model.
 *
 * Managed by home-manager: this file is linked read-only into
 * ~/.pi/agent/extensions/ by modules/home-manager/dev-tools.nix (piExtensionNames).
 * Edit the repo copy; the linked file cannot be edited.
 *
 * Pi has no "compaction model" setting -- compaction always uses the selected model
 * (docs/compaction.md only exposes reserveTokens/keepRecentTokens). This extension
 * answers `session_before_compact` before Pi's default summarizer, so the summary call
 * goes to a cheap remote model and never occupies the local halogen inference slot on llm01.
 *
 * Pi's own summarization prompt, structured summary format, file tracking and cut point
 * are reused: `compact()` is Pi's real compaction function, only the model, auth and
 * headers change. Works with any selected conversation model, so settings.json stays as
 * home-manager declares it (defaultProvider llm01-halogen).
 *
 * Model order -- opencode-go first, OpenRouter as fallback. The candidates are drawn
 * only from `piZdrRemoteModels` (modules/home-manager/pi/default.nix): opencode-go
 * serves both zero-data-retention and retaining endpoints, and the four listed there
 * are the ones the operator treats as ZDR. A candidate is used only if it is in the
 * catalog and has working auth (`modelRegistry.find` + `getApiKeyAndHeaders`), so a
 * machine without opencode-go login falls through to OpenRouter by itself.
 *
 * That order is a COPY of `piZdrRemoteModels`, not a derivation of it: a .ts in
 * the repo cannot read a `let` binding in a Nix module at runtime. scripts/
 * pi-secret-guard-tests.sh fails if an opencode-go id appears here without also
 * being in that list, so dropping a model from the retention decision cannot
 * leave it summarizing sessions from a stale copy of it.
 *
 * The OpenRouter half is kept as the fallback under the same rule it was chosen by:
 * the operator's OpenRouter guardrail only admits providers that do not store prompts,
 * and it filters the catalog itself. Measured 2026-11-13 with this machine's key:
 * GET openrouter.ai/api/v1/models returned exactly three entries --
 *   deepseek/deepseek-v4.1-flash-1017  1M ctx / 943k out  $0.038/M in, $0.50/M out
 *   deepseek/deepseek-v4.1-flash       1M ctx / 943k out  $0.051/M in, $0.567/M out
 *   z-ai/glm-5.3-flash                 1M ctx             $0.0399/M in
 * The previous entries (thinkingmachines/inkling:free, poolside/laguna-s-2.1:free)
 * are filtered by the guardrail, so every compaction fell through to the conversation
 * model. deepseek-v4.1-flash-1017 answers and accepts reasoning:{effort:"none"} (the
 * reply came back with "reasoning": null), so summaries do not pay reasoning cost.
 *
 * OpenRouter :free tiers answer 403 "only available on agentic harnesses" without
 * OpenRouter app attribution headers, so they are added explicitly below: Pi adds
 * them itself only in the agent stream function (core/provider-attribution.js) and
 * only while install telemetry is enabled; compact() is called here without a
 * streamFn, so it goes through completeSimple() and those headers would be missing.
 * Kept for that reason even though the current paid entries do not need them.
 *
 * TAINT RULE: a session whose transcript shows secret reads is never summarized by
 * a remote model. The handler re-derives the taint with the guard's own
 * `taintFromTranscript` (relative import -- see the export contract there).
 *
 *   selected model local   return undefined: Pi summarizes with it, locally.
 *   selected model remote  CANCEL. Pi's default summarizer uses the selected
 *                          model, so falling through here would be this
 *                          extension making the remote call it exists to
 *                          refuse. The guard cannot help: it refuses *switches*
 *                          out of a tainted session and, on a resume that came
 *                          back tainted with a remote model already selected,
 *                          it only notifies -- its own status line in that
 *                          state reads "secrets in context: <trigger> + REMOTE
 *                          model".
 *                          Cancelling costs a compaction (an overflow-triggered
 *                          one fails and says so); the alternative is shipping
 *                          the summary to a provider the operator has decided
 *                          must not see this session's content. The notify
 *                          names the fix.
 *
 * ZDR is not the guard's bar -- "secrets never reach a remote provider" is -- so
 * the ZDR summarizers above only ever see untainted sessions. Compaction fires
 * neither tool_call nor model_select, so this check is the only gate this call
 * has.
 *
 * The taint check reads the RAW transcript (getEntries), not the retained
 * projection, so a secret read that an earlier compaction summarized away is
 * still seen: the raw entries stay stored, and the summary may carry the secret
 * onward. The guard's resume replay walks the same raw entries, so the
 * switch-back-to-remote path is covered by the same property -- compaction
 * blinds neither of them any more.
 *
 * Branch summaries (/tree) are not routed here; they use the selected model,
 * which the guard's model_select gate already covers.
 */
import { compact } from "@earendil-works/pi-coding-agent";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
// Sibling import, and it only resolves because home-manager installs both files
// from ONE store directory (piExtensionStoreDir in default.nix): pi realpaths an
// extension path before loading it, so with one store path per file this line
// resolves inside the summarizer's own private store dir and fails, and pi then
// loads no summarizer at all. The layout is asserted by the loader test in
// scripts/pi-secret-guard-tests.mjs.
import { providerIsLocal, taintFromTranscript } from "./sops-routing-guard.ts";

/**
 * Tried in order; the first one in the catalog with working auth wins.
 *
 * The opencode-go half must stay a subset of `piZdrRemoteModels`; the test
 * wrapper enforces it by text, because nothing at runtime can.
 */
const SUMMARIZERS = [
	// opencode-go, ZDR endpoints only (piZdrRemoteModels). glm-5.3 first: same
	// class as the deepseek/glm flash models the OpenRouter half was chosen on.
	{ provider: "opencode-go", id: "glm-5.3" },
	{ provider: "opencode-go", id: "kimi-k3" },
	// OpenRouter fallback -- guardrail-filtered, no-store providers only.
	{ provider: "openrouter", id: "deepseek/deepseek-v4.1-flash-1017" },
	{ provider: "openrouter", id: "deepseek/deepseek-v4.1-flash" },
];

/** Summaries do not need reasoning, and Pi omits the reasoning param for "off". */
const THINKING = "off" as const;

function attributionHeaders(model: { provider: string; baseUrl: string }): Record<string, string> | undefined {
	const isOpenRouter = model.provider === "openrouter" || model.baseUrl.includes("openrouter.ai");
	return isOpenRouter
		? {
				"HTTP-Referer": "https://pi.dev",
				"X-OpenRouter-Title": "pi",
				"X-OpenRouter-Categories": "cli-agent",
			}
		: undefined;
}

export default function (pi: ExtensionAPI) {
	pi.on("session_before_compact", async (event, ctx) => {
		const { preparation, customInstructions, signal } = event;
		if (signal.aborted) return undefined;

		// Secrets in context: no remote model may summarize them, and Pi's own
		// summarizer uses the selected model -- so when that model is remote the
		// only safe answer is to not compact. See TAINT RULE in the header.
		const taint = taintFromTranscript(ctx);
		if (taint) {
			if (providerIsLocal(ctx.model?.provider)) {
				ctx.ui.notify(`compaction: secrets in context (${taint}), summarizing with the selected local model`, "info");
				return undefined;
			}
			ctx.ui.notify(
				`compaction: this session read secrets (${taint}) and ${ctx.model?.provider ?? "the selected provider"} is remote, ` +
					`so nothing is summarized. A summary would carry that material to a remote provider. Switch to a ` +
					`local model and /compact again, or start /new.`,
				"error",
			);
			return { cancel: true };
		}

		for (const candidate of SUMMARIZERS) {
			const found = ctx.modelRegistry.find(candidate.provider, candidate.id);
			if (!found) continue;

			const auth = await ctx.modelRegistry.getApiKeyAndHeaders(found);
			if (!auth.ok) {
				ctx.ui.notify(`compaction: ${candidate.provider}/${candidate.id} unavailable (${auth.error})`, "warning");
				continue;
			}

			const model = auth.baseUrl ? { ...found, baseUrl: auth.baseUrl } : found;
			const headers = { ...(auth.headers ?? {}), ...(attributionHeaders(model) ?? {}) };

			ctx.ui.notify(
				`compaction: summarizing ${preparation.tokensBefore.toLocaleString()} tokens with ${model.provider}/${model.id}`,
				"info",
			);

			try {
				// Pi's real compaction: same prompt, same summary format, same file tracking.
				const result = await compact(
					preparation,
					model,
					auth.apiKey,
					headers,
					customInstructions,
					signal,
					THINKING,
					undefined,
					auth.env,
				);
				return { compaction: result };
			} catch (error) {
				if (signal.aborted) return undefined;
				const message = error instanceof Error ? error.message : String(error);
				ctx.ui.notify(`compaction: ${model.provider}/${model.id} failed (${message}), falling back`, "warning");
			}
		}

		// Nothing usable: let Pi summarize with the selected model.
		return undefined;
	});
}
