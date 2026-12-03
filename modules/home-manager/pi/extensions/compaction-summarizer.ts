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
 * `taintFromTranscript` (relative import -- see the export contract there) and
 * falls through to Pi's default, which summarizes with the selected model; the
 * guard keeps that model local while the session is tainted. ZDR is not the
 * guard's bar -- "secrets never reach a remote provider" is -- so the ZDR
 * summarizers above only ever see untainted sessions. Compaction fires neither
 * tool_call nor model_select, so this check is the only gate this call has.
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
import { taintFromTranscript } from "./sops-routing-guard.ts";

/** Tried in order; the first one in the catalog with working auth wins. */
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

		// Secrets in context: no remote model may summarize them. Returning
		// undefined lets Pi summarize with the selected model, which the guard
		// keeps local while the session is tainted.
		if (taintFromTranscript(ctx)) {
			ctx.ui.notify("compaction: secrets in context, summarizing with the selected model", "info");
			return undefined;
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
