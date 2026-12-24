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
 * Model order -- OpenRouter deepseek-v4.1-flash-1017 first, opencode-go behind it,
 * this host's local models last. The two remote halves are retention-filtered by
 * different mechanisms: the OpenRouter half is admitted by the operator's account
 * guardrail, which filters the catalog itself (measured below), and the opencode-go
 * half is drawn only from `piZdrRemoteModels` (modules/home-manager/pi/default.nix),
 * because opencode-go serves both zero-data-retention and retaining endpoints and the
 * four listed there are the ones the operator treats as ZDR. A candidate is used only
 * if it is in the catalog and has working auth (`modelRegistry.find` +
 * `getApiKeyAndHeaders`), so a machine without an OpenRouter key falls through to
 * opencode-go by itself, and one without opencode-go login falls through to a local
 * model.
 *
 * The opencode-go half is a COPY of `piZdrRemoteModels`, not a derivation of it: a
 * .ts in the repo cannot read a `let` binding in a Nix module at runtime. scripts/
 * pi-secret-guard-tests.sh fails if an opencode-go id appears here without also
 * being in that list, so dropping a model from the retention decision cannot
 * leave it summarizing sessions from a stale copy of it. The same wrapper pins the
 * OpenRouter half to the entries the guardrail was measured to admit, because that
 * half is the default route now and nothing else in the repo constrains it.
 *
 * The OpenRouter half leads under the same rule it was chosen by: the operator's
 * OpenRouter guardrail only admits providers that do not store prompts, and it
 * filters the catalog itself. Measured 2026-11-13, and again 2026-12-08, with this
 * machine's key: GET openrouter.ai/api/v1/models returned exactly three entries --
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
 *   selected model remote  Summarize with this host's local models, in order. Pi's
 *                          default summarizer uses the selected model, so falling
 *                          through here would be this extension making the remote
 *                          call it exists to refuse; the answer is to name local
 *                          models and call them itself, which is the same thing the
 *                          old version told the operator to do by hand ("switch to a
 *                          local model and /compact"). The guard cannot do it for the
 *                          session: it refuses *switches* out of a tainted session
 *                          and, on a resume that came back tainted with a remote
 *                          model already selected, it only notifies -- its own status
 *                          line in that state reads "secrets in context:
 *                          <trigger> + REMOTE model".
 *
 *   nothing local answered CANCEL, not fall through. This is the rule that makes the
 *                          rest of the taint branch safe, and it is the one the first
 *                          version of this local-summarizer change got wrong: a
 *                          candidate that is missing from the catalog, has no
 *                          resolvable auth, throws, or hands back an empty summary
 *                          consumes that attempt, and if the handler then returns
 *                          undefined Pi summarizes the tainted transcript with the
 *                          remote model that was selected. Cancelling costs a
 *                          compaction (an overflow-triggered one fails and says so);
 *                          the alternative is shipping the summary to a provider the
 *                          operator has decided must not see this session's content.
 *                          The same cancel answers an unexpected throw: pi's
 *                          ExtensionRunner swallows a handler exception and returns
 *                          no result (core/extensions/runner.js), so a throw is NOT a
 *                          refusal -- it is "summarize with the selected model".
 *
 * LAST RESORT, for a clean session: the remote candidates can all be dead at once.
 * opencode-go enforces a weekly cap, and an expired OpenRouter key is not caught
 * by `getApiKeyAndHeaders` -- it resolves a stored key without validating it, so
 * the key's death is only discovered when the call is made. (The order above has
 * since been reversed, so today the OpenRouter 401 is the failure seen first and the
 * weekly cap second; what the measurement established is that neither is caught by
 * `getApiKeyAndHeaders`.) Measured 2026-12-06
 * with both conditions true: 429 GoUsageLimitError from opencode-go, then 401
 * "User not found" from OpenRouter, and the compaction died, because returning
 * undefined is not neutral -- Pi then summarizes with the selected model, which is
 * the opencode-go model that just failed. So this host's local models go on the end
 * of the candidate list, and the last notify names every failure instead of the last
 * one saying "falling back" to nothing.
 *
 * WHICH MODELS COUNT AS LOCAL, and in what order. `localProviderInfo()` (same export
 * contract as `providerIsLocal`) says which providers this host declares, and the
 * guard's documented trust boundary is that declaration, not this file's opinion about
 * the endpoint -- so the set is every declared provider, unchanged. What this file
 * does decide is the *order*, because the order decides which route a tainted summary
 * traverses when several are declared:
 *
 *   1. largest declared contextWindow first. The preparation was sized for the model
 *      that was selected -- a 1M-context remote model in the outage above -- and a
 *      local model that cannot hold it cannot summarize it. Trying the biggest first
 *      is what makes the local attempt likely to succeed rather than likely to fail.
 *   2. then by how far the endpoint stays inside this host's own network: loopback,
 *      then RFC1918, then `.local`, then anything else. This is a preference, not a
 *      boundary, and it exists because a plain name sort put `llm01-halogen-public`
 *      (a public hostname) ahead of `llm01-halogen` (LAN) and `local-omlx`
 *      (127.0.0.1) -- measured: "llm01-halogen/x".localeCompare("llm01-halogen-public/x")
 *      is 1, so the alphabetical rule picked the one route that leaves the machine.
 *   3. then by `provider/id`, compared with `<`/`>` rather than localeCompare, so two
 *      hosts declaring the same providers really do pick the same one; localeCompare
 *      is ICU/locale-driven and cannot promise that.
 *
 * Every local model is offered, not just one: the loop already supports a list, and a
 * single candidate would make the whole safety rule depend on one endpoint being up.
 *
 * Each attempt is bounded by CANDIDATE_TIMEOUT_MS, because pi sets no compaction
 * timeout and the declared LAN endpoints have no failover by design (see default.nix:
 * an off-network laptop asking for 192.168.0.29 hangs rather than erroring), and
 * because `runner.js` awaits this handler -- an unbounded attempt here blocks the
 * agent turn. On the chunked path the bound applies per chunk, not per candidate:
 * its job is to kill a connect hang, and one bound across the whole candidate would
 * instead kill a legitimate multi-chunk run on a slow local prefill.
 *
 * CHUNKED LOCAL SUMMARIZATION. A tainted session selected on a 1M-context remote
 * model can leave a summarization input larger than any local candidate's window.
 * Measured 2026-12-15: a 957k-token context serialized to 318,313 tokens -- halogen's
 * native window was 262,144 then (now declared 393,216) -- so the only local
 * summarizer 400'd before reading a
 * message, the taint rule cancelled (correctly), and the session was stuck: /compact
 * could never succeed while the context kept growing. So when the serialized input
 * does not fit a candidate's window, that candidate is called once per chunk. Each
 * chunk goes through pi's own `compact()` with a synthesized preparation, and each
 * chunk's summary is fed back as the next chunk's `previousSummary` -- the same
 * iterative-update path pi uses across repeated compactions, so the merge is pi's
 * prompt and pi's summary format, not an invention here. Intermediate chunks carry
 * empty fileOps so the merged summary gets exactly one file list (the last chunk's);
 * the returned result is the last chunk's, with usage summed across all of them --
 * summed the way pi's own combineUsage sums, because the combined value is persisted
 * into the compaction entry and pi dereferences `usage.cost.total` unconditionally.
 * The fit estimate uses pi's own `serializeConversation(convertToLlm(...))` -- the
 * same serialization `compact()` sends, tool-result truncation included -- because
 * `preparation.tokensBefore` is the raw context size and can be 3x the serialized
 * one; sizing chunks from it would chunk preparations that already fit. Three sizing
 * rules keep the estimate from becoming the 400 the chunking exists to avoid: the
 * safety margin scales with the window (a quarter of it, floored at 8k) because
 * chars/4 underestimates code and CJK in proportion to their share of the chunk; a
 * chunk summary bigger than the summary reserve re-packs the remaining messages
 * before the next call, because the UPDATE prompt embeds it whole; and a window too
 * small to leave a positive budget after the reserves is never chunked at all --
 * one doomed call per message would multiply the per-call timeout bound for nothing.
 * A chunk killed by this extension's own timeout is rejected even when it returned
 * text: chaining a silent partial would persist a compaction that lost a chunk.
 * Folding the split-turn prefix into the chunk stream means a split-turn compaction
 * loses pi's "Turn Context (split turn)" section marker (the content is kept).
 * The same chunking applies when the selected model is local but cannot hold the
 * input: handing that case back to Pi would be handing back the same 400, so the
 * extension chunks across the selected model first, then the host's other local
 * models -- once chunking makes any local candidate viable for the oversized input,
 * refusing to try them would be a refusal with no rationale left.
 *
 * ZDR is not the guard's bar -- "secrets never reach a remote provider" is -- so
 * the remote summarizers above only ever see untainted sessions. Compaction fires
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
import { compact, convertToLlm, serializeConversation } from "@earendil-works/pi-coding-agent";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
// Sibling import, and it only resolves because home-manager installs both files
// from ONE store directory (piExtensionStoreDir in default.nix): pi realpaths an
// extension path before loading it, so with one store path per file this line
// resolves inside the summarizer's own private store dir and fails, and pi then
// loads no summarizer at all. The layout is asserted by the loader test in
// scripts/pi-secret-guard-tests.mjs.
import { localProviderInfo, providerIsLocal, taintFromTranscript } from "./sops-routing-guard.ts";

/** How the loop addresses a summarizer, whether it came from the list above or from this host. */
type Candidate = { provider: string; id: string };

type Preparation = Parameters<typeof compact>[0];
type SummarizeMessage = Preparation["messagesToSummarize"][number];
type UsageLike = NonNullable<Awaited<ReturnType<typeof compact>>["usage"]>;

/** What this handler may hand back: a summary of its own, a refusal, or no decision. */
type Outcome = { compaction: Awaited<ReturnType<typeof compact>> } | { cancel: true } | undefined;

/**
 * Tried in order; the first one in the catalog with working auth wins.
 *
 * The opencode-go half must stay a subset of `piZdrRemoteModels`, and the openrouter
 * half a subset of the entries the guardrail was measured to admit. The test wrapper
 * enforces both by text, because nothing at runtime can.
 */
const SUMMARIZERS = [
	// OpenRouter first -- guardrail-filtered, no-store providers only. -1017 leads:
	// of the three entries the guardrail admits it is the cheapest on input ($0.038/M
	// against $0.051/M for the undated entry) and it answers with "reasoning": null,
	// so a summary does not pay for thinking it does not need.
	{ provider: "openrouter", id: "deepseek/deepseek-v4.1-flash-1017" },
	{ provider: "openrouter", id: "deepseek/deepseek-v4.1-flash" },
	// opencode-go behind it, ZDR endpoints only (piZdrRemoteModels). glm-5.3 leads
	// that pair: same class as the deepseek/glm flash models the OpenRouter half was
	// chosen on.
	{ provider: "opencode-go", id: "glm-5.3" },
	{ provider: "opencode-go", id: "kimi-k3" },
];

/** Summaries do not need reasoning, and Pi omits the reasoning param for "off". */
const THINKING = "off" as const;

/**
 * Wall-clock bound on ONE summarizer attempt, so that one dead endpoint cannot cost
 * the whole compaction. Generous on purpose: a real summary of a large context on a
 * local model is slow, and killing one of those would be its own failure. What it
 * bounds is the connect hang -- pi has no compaction timeout, undici has no connect
 * timeout, and the LAN/mesh endpoints this host declares have no failover.
 */
const CANDIDATE_TIMEOUT_MS = 180_000;

/**
 * What a chunked summarization call subtracts from the candidate's context window
 * before it packs messages, so a chunk cannot arrive as a 400:
 *  - output: the summary this chunk generates (pi sends no max_tokens; the model's
 *    own output limit governs, and a structured summary stays well under this).
 *  - prompt: the summarization prompt, the <conversation>/<previous-summary> tags,
 *    and any operator custom instructions.
 *  - summary: the previous chunk's summary, which the UPDATE prompt embeds whole.
 *    When the summary actually produced is bigger than this reserve, compactChunked
 *    re-packs the remaining messages for the reduced budget -- the reserve is the
 *    expectation, not a bound on the model.
 *  - safety: chars/4 overestimates English and underestimates CJK and code, and it
 *    underestimates in proportion to how much of the chunk those make up -- so the
 *    margin scales with the window (a quarter of it) rather than being a fixed 8k,
 *    which on a 229k budget is ~3.5% and far too thin to stop the underestimate
 *    from becoming the 400 the chunking exists to avoid.
 */
const CHUNK_OUTPUT_RESERVE_TOKENS = 16_384;
const CHUNK_PROMPT_OVERHEAD_TOKENS = 4_096;
const CHUNK_SUMMARY_RESERVE_TOKENS = 4_096;
const CHUNK_SAFETY_TOKENS = 8_192;
const CHUNK_SAFETY_WINDOW_DIVISOR = 4;

/** Per-entry and per-message caps for the final notify, so the tail is not what gets cut. */
const FAILURE_DETAIL_CHARS = 110;
const FAILURE_MAX = 4;
/**
 * How far a declared endpoint stays inside the network this host owns. Used only to
 * ORDER the declared set (see the header); an unparseable endpoint ranks last rather
 * than being assumed local.
 */
function endpointRank(model: { baseUrl?: string }): number {
	let host: string;
	try {
		host = new URL(model.baseUrl ?? "")
			.hostname.toLowerCase()
			.replace(/^\[|\]$/g, "");
	} catch {
		return 3;
	}
	if (host === "localhost" || host === "::1" || host.startsWith("127.")) return 0;
	if (/^10\./.test(host) || /^192\.168\./.test(host) || /^172\.(1[6-9]|2[0-9]|3[01])\./.test(host)) return 1;
	if (host.endsWith(".local")) return 2;
	return 3;
}

/** Locale-independent compare on `provider/id`; localeCompare cannot promise cross-host order. */
function compareKeys(a: Candidate, b: Candidate): number {
	const ka = `${a.provider}/${a.id}`;
	const kb = `${b.provider}/${b.id}`;
	return ka < kb ? -1 : ka > kb ? 1 : 0;
}

/**
 * Every model this host can summarize with on its own, best candidate first, so a
 * tainted session is not at the mercy of one endpoint being up. Nothing is hardcoded:
 * the provider set comes from the same file the guard reads, so a host gains or loses
 * a local summarizer by declaring it.
 *
 * `getAll()` and not `getAvailable()`: the available set is a snapshot the session
 * runtime refreshes, and a compaction must not depend on whether that refresh has
 * run. The loop resolves auth per candidate regardless, so a local provider that is
 * declared but unreachable fails here like any other candidate rather than being
 * silently assumed good.
 */
function localSummarizers(ctx: ExtensionContext, info: { providers: string[]; readable: boolean }): Candidate[] {
	if (!info.readable || info.providers.length === 0) return [];
	const local = new Set(info.providers);
	const out: Candidate[] = [];
	const seen = new Set<string>();
	for (const model of ctx.modelRegistry
		.getAll()
		.filter((candidate) => local.has(candidate.provider))
		.sort(
			(a, b) =>
				(b.contextWindow ?? 0) - (a.contextWindow ?? 0) ||
				endpointRank(a) - endpointRank(b) ||
				compareKeys(a, b),
		)) {
		const candidate = { provider: model.provider, id: model.id };
		const key = `${candidate.provider}/${candidate.id}`;
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(candidate);
	}
	return out;
}

/**
 * Truncate each failure rather than the joined message, and when there are too many to
 * name, collapse the middle: the last entry is this host's local model, and that is the
 * one the operator needs -- the remote failures are the expected case. Slicing the tail
 * off the joined string is what used to drop the local failure and its whole diagnosis.
 */
function formatFailures(failures: string[]): string {
	const cut = (failure: string) =>
		failure.length > FAILURE_DETAIL_CHARS ? `${failure.slice(0, FAILURE_DETAIL_CHARS - 1)}…` : failure;
	if (failures.length <= FAILURE_MAX) return failures.map(cut).join(" | ");
	const head = failures.slice(0, FAILURE_MAX - 1).map(cut);
	return [...head, `+${failures.length - head.length - 1} more`, cut(failures[failures.length - 1])].join(" | ");
}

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

/** A notify must never be able to veto a cancel. */
function safeNotify(ctx: ExtensionContext, message: string, level: "info" | "warning" | "error"): void {
	try {
		ctx.ui.notify(message, level);
	} catch {
		/* the decision stands without it */
	}
}

function selectedName(ctx: ExtensionContext): string {
	return ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : "the selected model";
}

/**
 * How big the summarization prompt actually is, measured the way pi measures it:
 * the serialized conversation `compact()` will send (convertToLlm +
 * serializeConversation, tool-result truncation included) at the same chars/4
 * heuristic pi's own estimateTokens uses. Returns 0 for a preparation with no
 * messages or an unserializable one -- an unestimable preparation takes the
 * single-call path, which is the behaviour that predates the chunking.
 */
function serializedInputTokens(preparation: Preparation): number {
	const messages = [...(preparation.messagesToSummarize ?? []), ...(preparation.turnPrefixMessages ?? [])];
	if (messages.length === 0) return 0;
	try {
		return Math.ceil(serializeConversation(convertToLlm(messages)).length / 4);
	} catch {
		return 0;
	}
}

/**
 * Serialized tokens a candidate can be handed in one call. No declared window means
 * no opinion (Infinity: never chunk what you cannot size). A window too small to
 * leave a positive budget after the reserves returns <= 0, and callers must treat
 * that as *not chunkable* -- packing against a <= 0 budget emits one doomed call
 * per message and multiplies the per-call timeout bound for nothing.
 */
function chunkFitBudgetTokens(model: { contextWindow?: number }): number {
	const window = model.contextWindow ?? 0;
	if (window <= 0) return Number.POSITIVE_INFINITY;
	const fixed = CHUNK_OUTPUT_RESERVE_TOKENS + CHUNK_PROMPT_OVERHEAD_TOKENS + CHUNK_SUMMARY_RESERVE_TOKENS;
	const safety = Math.max(CHUNK_SAFETY_TOKENS, Math.floor(window / CHUNK_SAFETY_WINDOW_DIVISOR));
	return window - fixed - safety;
}

/**
 * Mirror of pi's createFileOps() (core/compaction/utils.ts), which the package root
 * does not export. Intermediate chunks get this so compact() appends no file list to
 * them; only the last chunk carries the real fileOps, so the merged summary gets
 * exactly one list. The shape is pinned by the test suite -- a drifted Set name here
 * would silently drop the file tracking from every chunked compaction.
 */
function emptyFileOps(): Preparation["fileOps"] {
	return { read: new Set<string>(), written: new Set<string>(), edited: new Set<string>() };
}

/**
 * Sum usage across chunk calls, mirroring pi's own combineUsage
 * (core/usage-totals.js, which the package root does not export): every numeric
 * field sums, the optional provider splits are kept when either side reports them,
 * and the cost object -- REQUIRED on a Usage -- sums field by field. Dropping it
 * is not cosmetic: the combined value is persisted into the compaction entry, and
 * pi's addUsageToTotals dereferences usage.cost.total unconditionally on every
 * footer render, so a usage without cost crash-loops the session for the rest of
 * its life. The cost fields are read defensively because the value is only ever as
 * well-shaped as what the provider layer handed back.
 */
function combineUsage(a: UsageLike | undefined, b: UsageLike | undefined): UsageLike | undefined {
	if (!a) return b;
	if (!b) return a;
	const sum = (x: number | undefined, y: number | undefined) => (x ?? 0) + (y ?? 0);
	return {
		input: sum(a.input, b.input),
		output: sum(a.output, b.output),
		cacheRead: sum(a.cacheRead, b.cacheRead),
		cacheWrite: sum(a.cacheWrite, b.cacheWrite),
		...(a.cacheWrite1h !== undefined || b.cacheWrite1h !== undefined
			? { cacheWrite1h: sum(a.cacheWrite1h, b.cacheWrite1h) }
			: {}),
		...(a.reasoning !== undefined || b.reasoning !== undefined
			? { reasoning: sum(a.reasoning, b.reasoning) }
			: {}),
		...(a.imageOutput !== undefined || b.imageOutput !== undefined
			? { imageOutput: sum(a.imageOutput, b.imageOutput) }
			: {}),
		totalTokens: sum(a.totalTokens, b.totalTokens),
		cost: {
			input: sum(a.cost?.input, b.cost?.input),
			output: sum(a.cost?.output, b.cost?.output),
			cacheRead: sum(a.cost?.cacheRead, b.cost?.cacheRead),
			cacheWrite: sum(a.cost?.cacheWrite, b.cost?.cacheWrite),
			total: sum(a.cost?.total, b.cost?.total),
			totalFromProvider: a.cost?.totalFromProvider === true && b.cost?.totalFromProvider === true,
		},
	};
}

/**
 * Greedy oldest-first packing of a message list into per-call chunks. Chronological
 * order is kept (pi's own split-turn prefix, when present, is chronologically after
 * the history, so appending it is the right order), because each chunk's summary
 * becomes the next chunk's previous-summary. A single message bigger than the budget
 * becomes a chunk of one -- it cannot be split further, and whether the candidate
 * accepts it is the candidate's problem.
 */
function packMessages(messages: SummarizeMessage[], budgetTokens: number): SummarizeMessage[][] {
	const chunks: SummarizeMessage[][] = [];
	let current: SummarizeMessage[] = [];
	let used = 0;
	for (const message of messages) {
		let size = 0;
		try {
			size = Math.ceil(serializeConversation(convertToLlm([message])).length / 4);
		} catch {
			size = 0;
		}
		if (current.length > 0 && used + size > budgetTokens) {
			chunks.push(current);
			current = [];
			used = 0;
		}
		current.push(message);
		used += size;
	}
	if (current.length > 0) chunks.push(current);
	return chunks;
}

function planChunks(preparation: Preparation, budgetTokens: number): SummarizeMessage[][] {
	return packMessages(
		[...(preparation.messagesToSummarize ?? []), ...(preparation.turnPrefixMessages ?? [])],
		budgetTokens,
	);
}

/** The one call site for pi's compact(), so a signature change is caught once. */
function callCompact(
	preparation: Preparation,
	model: Parameters<typeof compact>[1],
	apiKey: string | undefined,
	headers: Record<string, string> | undefined,
	env: Record<string, string> | undefined,
	customInstructions: string | undefined,
	signal: AbortSignal,
): Promise<Awaited<ReturnType<typeof compact>>> {
	// Pi's real compaction: same prompt, same summary format, same file tracking.
	return compact(preparation, model, apiKey, headers, customInstructions, signal, THINKING, undefined, env);
}

/**
 * Summarize a preparation too large for the candidate in one call, by calling pi's
 * compact() once per chunk and chaining the results: each chunk's summary is the
 * next chunk's previousSummary, so pi's UPDATE prompt does the merging, and the
 * last chunk's result -- merged summary, file list, firstKeptEntryId, tokensBefore --
 * is the compaction. Chunks are packed lazily: a chunk summary bigger than the
 * summary reserve re-packs the remaining messages for the reduced budget before the
 * next call, because the UPDATE prompt embeds the summary whole and the static plan
 * reserved only CHUNK_SUMMARY_RESERVE_TOKENS for it. A chunk that returns no summary
 * throws: it is a candidate failure like any other, and tryCandidate's catch moves
 * to the next candidate. So does a chunk killed by this extension's own per-chunk
 * timeout even when it returned text -- chaining a silent partial would persist a
 * compaction that lost a chunk's content while telling the operator it succeeded.
 */
async function compactChunked(
	preparation: Preparation,
	model: Parameters<typeof compact>[1],
	apiKey: string | undefined,
	headers: Record<string, string> | undefined,
	env: Record<string, string> | undefined,
	customInstructions: string | undefined,
	fitBudget: number,
	signal: AbortSignal,
): Promise<Awaited<ReturnType<typeof compact>>> {
	let remaining = planChunks(preparation, fitBudget);
	let previousSummary = preparation.previousSummary;
	let combined: UsageLike | undefined;
	let last: Awaited<ReturnType<typeof compact>> | undefined;
	let done = 0;
	while (remaining.length > 0) {
		if (signal.aborted) throw new Error("compaction aborted between chunks");
		const summaryTokens = previousSummary ? Math.ceil(previousSummary.length / 4) : 0;
		if (summaryTokens > CHUNK_SUMMARY_RESERVE_TOKENS) {
			const effective = fitBudget + CHUNK_SUMMARY_RESERVE_TOKENS - summaryTokens;
			remaining = packMessages(remaining.flat(), Math.max(effective, 0));
		}
		const chunk = remaining[0];
		// Bounded per chunk, and the caller's own abort still wins: pi awaits this
		// handler, so an attempt that never returns blocks the turn. The bound restarts
		// for every chunk -- its job is to kill a connect hang, and one bound across the
		// whole candidate would instead kill a legitimate multi-chunk run on a slow
		// local prefill.
		const attempt = AbortSignal.any([signal, AbortSignal.timeout(CANDIDATE_TIMEOUT_MS)]);
		last = await callCompact(
			{
				...preparation,
				messagesToSummarize: chunk,
				// The split-turn prefix was folded into the chunk stream by planChunks.
				turnPrefixMessages: [],
				isSplitTurn: false,
				previousSummary,
				fileOps: remaining.length === 1 ? preparation.fileOps : emptyFileOps(),
			},
			model,
			apiKey,
			headers,
			env,
			customInstructions,
			attempt,
		);
		if (attempt.aborted && !signal.aborted) {
			throw new Error(`chunk ${done + 1}/${remaining.length} timed out after ${CANDIDATE_TIMEOUT_MS / 1000}s`);
		}
		if (!last || typeof last.summary !== "string" || last.summary.trim() === "") {
			throw new Error(`chunk ${done + 1}/${remaining.length} returned no summary (timed out or aborted)`);
		}
		previousSummary = last.summary;
		combined = combineUsage(combined, last.usage);
		remaining = remaining.slice(1);
		done++;
	}
	return { ...last!, usage: combined };
}

/**
 * One attempt at one candidate. Returns a compaction, or undefined after recording
 * why this candidate did not answer.
 */
async function tryCandidate(
	candidate: Candidate,
	ctx: ExtensionContext,
	preparation: Parameters<typeof compact>[0],
	customInstructions: string | undefined,
	signal: AbortSignal,
	failures: string[],
	estTokens: number,
	tainted: boolean,
): Promise<Outcome> {
	const found = ctx.modelRegistry.find(candidate.provider, candidate.id);
	if (!found) {
		// Not in the catalogue at all -- a retired model id, or a provider this pi
		// build does not know. Quiet here, but it belongs in the tally the final
		// notify reports, or "nothing answered" is missing its reason.
		failures.push(`${candidate.provider}/${candidate.id}: not in the model catalog`);
		return undefined;
	}

	const auth = await ctx.modelRegistry.getApiKeyAndHeaders(found);
	if (!auth.ok) {
		failures.push(`${candidate.provider}/${candidate.id}: ${auth.error}`);
		ctx.ui.notify(`compaction: ${candidate.provider}/${candidate.id} unavailable (${auth.error})`, "warning");
		return undefined;
	}

	const model = auth.baseUrl ? { ...found, baseUrl: auth.baseUrl } : found;
	const headers = { ...(auth.headers ?? {}), ...(attributionHeaders(model) ?? {}) };

	ctx.ui.notify(
		`compaction: trying ${model.provider}/${model.id} for ${preparation.tokensBefore.toLocaleString()} tokens`,
		"info",
	);

	// Does the serialized input fit one call? If not, the candidate is called once per
	// chunk instead of being handed a prompt the server will 400 unread. estTokens is
	// measured once per compaction by summarize() -- it depends only on the
	// preparation, and re-serializing a 300k-token transcript per candidate would burn
	// the UI event loop for an identical number. A window whose budget is <= 0 after
	// the reserves is not chunkable: it gets the single call it got pre-chunking.
	const fitBudget = chunkFitBudgetTokens(model);
	const chunks = fitBudget > 0 && estTokens > fitBudget ? planChunks(preparation, fitBudget) : [];
	const chunked = chunks.length > 1;
	if (chunked) {
		ctx.ui.notify(
			`compaction: ${model.provider}/${model.id} cannot hold ~${estTokens.toLocaleString()} serialized tokens ` +
				`(fit budget ${Math.floor(fitBudget).toLocaleString()}); summarizing in at least ${chunks.length} chunks, ` +
				`each bounded to ${CANDIDATE_TIMEOUT_MS / 1000}s`,
			"info",
		);
	}
	// On a tainted session a candidate failure ends in a cancel, not a fallback --
	// the failure notify must not promise a fallback that the taint rule forbids.
	const disposition = tainted ? "; this compaction will be cancelled" : ", falling back";

	// Bounded per call, and the caller's own abort still wins: pi awaits this
	// handler, so an attempt that never returns blocks the turn. On the chunked path
	// the bound restarts for every chunk (see compactChunked).
	try {
		const result = chunked
			? await compactChunked(preparation, model, auth.apiKey, headers, auth.env, customInstructions, fitBudget, signal)
			: await callCompact(
					preparation,
					model,
					auth.apiKey,
					headers,
					auth.env,
					customInstructions,
					AbortSignal.any([signal, AbortSignal.timeout(CANDIDATE_TIMEOUT_MS)]),
				);
		// A summarization that comes back aborted does NOT throw -- pi only turns
		// stopReason "error" and "length" into exceptions (core/compaction/
		// compaction.js getSummarizationFailure). The empty-summary check below rejects
		// that case; a NON-EMPTY partial summary from an aborted summarization still
		// passes it and can be persisted over the turns it did not finish, which
		// matches pi's own default behaviour.
		if (!result || typeof result.summary !== "string" || result.summary.trim() === "") {
			failures.push(`${model.provider}/${model.id}: returned no summary (timed out or aborted)`);
			ctx.ui.notify(`compaction: ${model.provider}/${model.id} returned no summary${disposition}`, "warning");
			return undefined;
		}
		return { compaction: result };
	} catch (error) {
		if (signal.aborted) return undefined;
		const message = error instanceof Error ? error.message : String(error);
		failures.push(`${model.provider}/${model.id}: ${message}`);
		ctx.ui.notify(`compaction: ${model.provider}/${model.id} failed (${message})${disposition}`, "warning");
		return undefined;
	}
}

async function summarize(
	preparation: Parameters<typeof compact>[0],
	customInstructions: string | undefined,
	signal: AbortSignal,
	ctx: ExtensionContext,
	tainted: boolean,
	taintReason?: string,
): Promise<Outcome> {
	const info = localProviderInfo();
	const local = localSummarizers(ctx, info);
	// Measured once: it depends only on the preparation, and every candidate below
	// (and the local-fit decision here) needs the same number.
	const estTokens = serializedInputTokens(preparation);

	// Secrets in context: no remote model may summarize them. If the selected model is
	// already local and can hold the preparation, Pi's own summarizer is the right
	// tool and this handler stays out of the way. Otherwise name this host's local
	// models and use them. See the TAINT RULE in the header.
	if (tainted) {
		if (providerIsLocal(ctx.model?.provider)) {
			const budget = ctx.model ? chunkFitBudgetTokens(ctx.model) : Number.POSITIVE_INFINITY;
			// The selected local model can hold the preparation (or declares no window
			// to argue from): Pi's own summarizer is the right tool and this handler
			// stays out of the way.
			if (estTokens <= budget) {
				safeNotify(ctx, `compaction: secrets in context (${taintReason}), summarizing with the selected local model`, "info");
				return undefined;
			}
			if (budget <= 0) {
				// Too small to chunk into anything useful -- Pi's default keeps its
				// pre-chunking chance rather than facing a per-message storm.
				safeNotify(ctx, `compaction: secrets in context (${taintReason}), summarizing with the selected local model`, "info");
				return undefined;
			}
			// It cannot hold the input. Handing this back to Pi would be handing back
			// the same 400 the remote candidates got -- the session is stuck at the
			// threshold with no way forward -- so the candidate loop below leads with
			// the selection (chunked) and falls through to the host's other local
			// models, instead of returning a guaranteed failure.
			safeNotify(
				ctx,
				`compaction: secrets in context (${taintReason}); the input does not fit the selected local model, ` +
					`chunking it across ${selectedName(ctx)} and this host's other local models`,
				"info",
			);
		} else if (local.length === 0) {
			const why = info.readable
				? "this host declares no local provider to summarize with"
				: "models.json could not be read, so no provider on this host can be told from a remote one";
			safeNotify(
				ctx,
				`compaction: this session read secrets (${taintReason}), ${selectedName(ctx)} is remote, and ${why}. ` +
					`Nothing is summarized: a summary would carry that material to a remote provider.`,
				"error",
			);
			return { cancel: true };
		}
	}

	// Tainted: this host's local models and nothing else -- the case with no local
	// model already cancelled above. Clean: the cheap remote candidates, with the
	// local ones behind them so an outage cannot strand the session, and without the
	// selected model, which Pi would only try a second time. The selected model is
	// deliberately NOT prepended: when it is local the handler has already handed the
	// job back to Pi, and a clean session must not try it here and then watch Pi try
	// it again -- on llm01's four KV slots that is a wasted slot.
	const selected = ctx.model;
	// True exactly when the tainted-local branch above decided to chunk across the
	// selection: the selection then leads the candidate list, and the host's other
	// local models follow -- once chunking makes any local candidate viable for the
	// oversized input, refusing to try them would be a refusal with no rationale.
	const chunkAcrossSelection =
		tainted && providerIsLocal(selected?.provider) && !!selected && estTokens > chunkFitBudgetTokens(selected);
	if (tainted && !chunkAcrossSelection) {
		// Attribute the intervention, not just the fact of it: the operator needs to see
		// that the selected model was bypassed and what made that necessary.
		safeNotify(
			ctx,
			`compaction: secrets in context (${taintReason}) and ${selectedName(ctx)} is remote; summarizing with ` +
				`this host's local models`,
			"info",
		);
	}
	// A models.json provider can collide with a SUMMARIZERS entry (same provider and
	// id), so the combined clean list is deduped; the seen-set keeps the first
	// occurrence, which is the higher-priority remote one.
	const candidates: Candidate[] = [];
	if (!tainted) {
		const seen = new Set<string>();
		for (const candidate of [
			...SUMMARIZERS,
			...local.filter((candidate) => candidate.provider !== selected?.provider || candidate.id !== selected.id),
		]) {
			const key = `${candidate.provider}/${candidate.id}`;
			if (seen.has(key)) continue;
			seen.add(key);
			candidates.push(candidate);
		}
	} else if (chunkAcrossSelection && selected) {
		candidates.push({ provider: selected.provider, id: selected.id });
		for (const candidate of local) {
			if (candidate.provider !== selected.provider || candidate.id !== selected.id) candidates.push(candidate);
		}
	} else {
		candidates.push(...local);
	}
	const failures: string[] = [];

	for (const candidate of candidates) {
		// An aborted outer signal must not keep resolving auth/compact for the
		// remaining candidates.
		if (signal.aborted) break;
		const outcome = await tryCandidate(candidate, ctx, preparation, customInstructions, signal, failures, estTokens, tainted);
		if (outcome !== undefined) return outcome;
	}

	// Nothing answered. Pi summarizes with the selected model, and for a clean
	// session that is a real option -- name what failed rather than letting the last
	// "falling back" be the last thing the operator sees before a dead compaction.
	// For a tainted session it is not an option at all: the selected model is remote,
	// so the only safe answer left is to refuse. See the TAINT RULE in the header.
	const why = formatFailures(failures);
	if (tainted) {
		if (providerIsLocal(selected?.provider)) {
			// The oversized-local case: the selection led the candidate list, so this
			// tail means the chunked attempt (and any other local) did not answer.
			// Cancelling beats falling through to Pi's default, which would only meet
			// the same 400 the chunking was sized to avoid.
			safeNotify(
				ctx,
				`compaction: the input does not fit ${selectedName(ctx)} and the chunked summarizer did not answer ` +
					`[${why}], so nothing is summarized.`,
				"error",
			);
		} else {
			safeNotify(
				ctx,
				`compaction: no local summarizer answered [${why}], so nothing is summarized. This session read ` +
					`secrets (${taintReason}) and ${selectedName(ctx)} is remote; a summary would carry that material ` +
					`off the machine.`,
				"error",
			);
		}
		return { cancel: true };
	}
	if (failures.length > 0) {
		ctx.ui.notify(`compaction: no summarizer answered [${why}]. Pi will summarize with ${selectedName(ctx)}.`, "warning");
	}
	return undefined;
}

export default function (pi: ExtensionAPI) {
	pi.on("session_before_compact", async (event, ctx) => {
		const { preparation, customInstructions, signal } = event;
		if (signal.aborted) return undefined;

		// Fail closed on the taint itself: `taintFromTranscript` already treats an
		// unreadable transcript as tainted, and a throw from it is the same state. It
		// returns the reason for the first flagged call, so every notify below can name
		// what tainted the session rather than only that it was.
		let taint: string | undefined;
		try {
			taint = taintFromTranscript(ctx);
		} catch {
			taint = "the session transcript could not be read";
		}
		const tainted = taint !== undefined;

		try {
			return await summarize(preparation, customInstructions, signal, ctx, tainted, taint);
		} catch (error) {
			// pi swallows a handler exception and then summarizes with the selected
			// model (core/extensions/runner.js), so a throw is not a refusal. On a
			// tainted session that is the leak the TAINT RULE exists to prevent, so
			// decide it here instead of letting the exception decide it.
			const message = error instanceof Error ? error.message : String(error);
			if (!tainted) {
				safeNotify(ctx, `compaction: summarizer errored (${message}); Pi will summarize with ${selectedName(ctx)}.`, "warning");
				return undefined;
			}
			safeNotify(
				ctx,
				`compaction: the summarizer errored (${message}) and this session read secrets (${taint}), so ` +
					`nothing is summarized: ${selectedName(ctx)} is remote.`,
				"error",
			);
			return { cancel: true };
		}
	});
}
