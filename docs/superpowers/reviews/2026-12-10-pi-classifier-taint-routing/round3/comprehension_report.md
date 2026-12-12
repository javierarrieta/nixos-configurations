# Pass 3 — Stage 6 Comprehension Test (Naive Reader)

Target: `docs/superpowers/specs/2026-12-10-pi-classifier-taint-routing-design.md` (965 lines).
Document only — no repo, no predecessor, no docs, no prior reports. No standard applied.
Reviewer: `egm-comprehension`.

---

## Paraphrase (feature)

Sessions on this agent harness (`pi`) can talk to self-hosted models or to remote, vendor-hosted
ones. Today a `sops-routing-guard` extension decides whether a switch to a remote provider is
allowed by looking at the *shape of the request* — the path in a `read`, the tokens in a `bash`
command, the root of a `grep` — and it never looks at what the tool returned. Left open: an evasive
command (`terraform output`, a build log printing an env var) never matches a table and never taints;
expansion (`echo $TOKEN`) is invisible to a guard reading command text; outbound payloads are not
inspected. The guard is also purely reactive: it can only undo a model switch the operator already
made.

The proposal adds two things. A **detector**: after a `read`, `bash` or `grep` returns, a cheap
in-process prefilter scans the returned bytes for secret-shaped strings; on a hit, one call goes to a
self-hosted classifier (`jev`, `jevos-v5`, via pi's built-in `typesafe` provider) asking one
positively-phrased yes/no question about small windows around the hit. If the answer is "secret" and
the session is served by a remote provider, the tool result is **withheld** — replaced with a
placeholder so the bytes never enter the request that would have sent them — and the session is
marked tainted. If the provider is local, content stays and the session is tainted anyway. A
**router**: a virtual model `route/auto` picks the physical model per request — local when tainted or
pinned local, otherwise the first remote in the session's resolved scope — so the operator no longer
holds policy in their head.

Taint is derived from the transcript rather than from a flag: the branch's entries are folded in order
(a shape-table match or `secret-routing.taint` taints, `secret-routing.clear` resets what came
before), so it survives reload, resume and fork and no extension needs another's memory. The guard's
live readers are rewired onto that derivation and onto the *dispatched* (not selected) model, so a
virtual model does not look remote. Two phases — detector, then router — behind one Nix condition: a
host opts in by supplying a classifier key; without one nothing registers.

## Paraphrase (implementation detail)

**Wiring.** `pi.classifier.baseUrl` / `pi.classifier.apiKey` are new home-manager options; the key is
a `!command`, never a literal. When it is non-empty, `lib.optionalAttrs` emits a `typesafe` provider
override into the rendered `models.json`, overriding `baseUrl` on the *built-in* provider so pi's
catalog entry and `typesafe-system-one` transport survive; `authHeader` is unset because the built-in
implementation already sends a bearer token. `route/auto` is added to `enabledModels`, and the
derivation filters the string `"typesafe"` out by hand. The detector registers when
`providers.typesafe` is in `models.json`; the router when `route/auto` is in the session's scope; both
under the one key condition, making "router without detector" unbuildable. `secret-routing.ts` is a
new extension in `piExtensionNames`, installed from the store directory because it imports the guard.

**Detector.** A `tool_result` handler. The prefilter produces **hits** or **vetoes** (secret-shaped
but approved for disclosure — closed set: `ENC[`, SRI/Nix hashes, a PEM certificate with no private
key). Signals: private key headers, `AGE-SECRET-KEY-`, `AKIA`, `ghp_`, `xox`, `K10`, `password=`,
`passwd`, `token=`, `secret=`, `api[_-]?key`, `Authorization:`, `Bearer `, `ssh-rsa AAAA`, plus an
entropy window. One `classify()` per result over ±512 B windows around hits, overlaps merged, 8
windows max, `timeoutMs: 1500`, `maxRetries: 0`, `signal: ctx.signal`, one `bool` named `secret`,
thresholded at provisional `CONFIDENCE = 0.8`. `classify()` does not throw; a dead endpoint is a
result with `stopReason: "error"` and empty answers, so the dereference is guarded; the top-level
`catch` withholds on remote/unknown rather than rethrowing. Actions: local+secret → taint, passes,
notify; remote/unknown+secret → taint *and* replace; any+not-secret → pass and log;
any+error → pass, one notify; remote/unknown+threw → withhold, taint, notify. Every scan and
adjudication is appended with a renderer. Three prohibitions: never clear a taint, never adjudicate
outside the gated set, never block the tool.

**Router.** `registerVirtualModel` advertising the smallest local candidate's window and `maxTokens`
and the union of thinking levels. `route()`: `continuation → previous`; `retry → failed ?? previous`;
else tainted-or-pinned-local → local candidates in `compaction-summarizer.ts` order (largest window,
then loopback/RFC1918/`.local`/other, then key order); else first remote in scope order; else local;
first candidate whose credentials resolve, else its first entry plus notify; empty → previously
dispatched model, else selected model unchanged, keep withholding, never throw. Candidates are
`ctx.scopedModels` ∩ registry `chat`, minus the router. The pin is an entry on the branch;
`/route-pin local` / `/route-pin off`; no `/route-status`. `reason: "direct"` goes local when tainted.

**Guard patch.** Three call sites (`updateStatus`, `session_start` resume warning, `tool_call`) move to
`dispatchedProvider(ctx)`; `model_select` keeps asking about the target, with three admitted classes —
local, remote-while-clean, routable-while-tainted, "routable" a hardcoded `provider/id` allowlist
containing only `route/auto`. Three readers move from the module flag to `sessionTainted(ctx)`. New
exports: `dispatchedProvider`, the extended `taintFromTranscript`, `sessionTainted`. `taintedFromModel`
is set from the dispatched model. `/secret-guard-clear` writes a `secret-routing.clear` entry instead
of clearing a flag. `localHint()` gains a route-aware variant, filtered to chat providers.

**Phasing and verification.** Phase 1 = detector only (predicate `ctx.model?.provider`); phase 2 =
router, after a live run. §10 extends the test script with 20 assertions and seven probes (P1-P7).

## Findings

| SEVERITY | Location | What is undefined or unstated | What a naive reader would assume instead |
|---|---|---|---|
| Blocker | §4 decisions 16/17, §6.2 budget, §7 "hit outside the window budget", §10 assertion 12 | **The adjudication budget is stated two incompatible ways.** Decision 16 and §6.2 say *8 windows per result*, built around each hit — so one distant hit still gets its own window and is adjudicated. Decision 17, the §5 diagram and the §7 row instead describe hits "outside the adjudicated window" that "taint without adjudication", which is a *byte-bounded* region. Assertion 12 ("a hit at byte 100 000 of a 200 KiB result produces a taint and no adjudication") is reachable only under the byte reading; the algorithm as written uses one of eight windows and *does* adjudicate. No truncation is specified anywhere. | That a result is truncated at some maximum size and the truncation is the budget — precisely the mechanism round-1 B5 says this design removed. Or that 8 windows means "8 hit windows total", which still does not make assertion 12 reachable. |
| Blocker | Header, §2, §4, §7, §10, §12 | **The inherited spec is load-bearing and unavailable.** Named with no directory, no link, no restatement; decisions 1-10 of it (only 1, 5, 6 and 8 partly restated), its §7 failure table ("unchanged from 2026-12-02 §7"), its §9 bullets that §2a and bullet 6 rely on, and its §10 command block are all delegated to. | That "identical to 2026-12-02 behaviour" is obvious; the reader invents the classifier-down behaviour that decision 11 and assertion 1 say must not change, and cannot run the suite at all. |
| Blocker | §3 `ledger`, decision 4, §6.2 "Every scan is logged", §6.3 pin | **No ledger entry schema.** `secret-routing.taint` "naming its trigger" — which field, what type? `secret-routing.clear`? `secret-routing.pin` — is `{ pin }` the whole payload? The scan entry and adjudication entry have no type names. Unstated whether `secret-routing.taint` already exists in the guard or is introduced here. | Every field name is invented, and four components (detector writes, guard fold, router, summarizer) are written against different guesses. |
| Blocker | §3 `taint`, §6.4 exports, §6.2 notify, footer | **Return types unstated.** `sessionTainted(ctx)` is "the cached derivation" — boolean? `taintFromTranscript(ctx)` is "the ledger fold", but the notify and footer need "the taint **and its trigger**". Also unstated what a cache *hit* returns for the trigger when the count is unchanged. | `sessionTainted` returns a boolean; the author then discovers it cannot implement the notify or the footer and changes a signature three components depend on. |
| Blocker | §1 vs §2 G2 vs §6.4, decision 15, assertion 18 | **The `model_select` refusal mechanism is self-contradictory.** §1: notification-only, "the only refusal available is to revert a switch … via `pi.setModel()`". G2: "the switch is refused and reverted" — two mechanisms as one. §6.4: `model_select` "admits exactly" three classes, and §6.4/§8/assertion 18 say a non-allowlisted virtual model "is refused". | That `model_select` can veto the switch, contradicting §1 and decision 6 — or that "refused" means "switched then reverted", in which case assertion 18 must assert the revert, which the document never says. |
| Major | §9 bullet 8, G5, §6.3 pin | **The operator workflow for reading a secret in a routed session has no sequence.** The guard's `tool_call` gate uses `dispatchedProvider(ctx)` — the *previous* dispatch — while the pin only changes `route()`'s next choice. Unstated whether the operator pins then re-issues, or pins and the current turn retries, or pins and must wait for the next user turn. The pin does not by itself change what the guard sees. | That `/route-pin local` makes the currently refused read succeed immediately, and that the guard reads the pin. |
| Major | §6.2 "Never block the tool itself" vs §6.4 `tool_call` | **Apparent contradiction stated only through hook names.** The guard blocks a secret read at `tool_call`; the detector must not block at `tool_result`. §6.2's prohibitions read as global. | That blocking is abandoned entirely, or that the guard's `tool_call` gate is being removed. |
| Major | §3 `vetoes` vs §5 diagram three-way | **The composition rule when one result holds both a veto region and a hit region** is never stated. §3 defines a veto as *content*; §5 presents hit / veto / neither as exclusive per result; §7 has no row for the mixed case. | Veto wins for the whole result — a false negative the design's own "recall bottleneck" argument forbids — or that the diagram is wrong. |
| Major | Decision 16 "±512 B" vs §6.2 `WINDOW_BYTES = 512` | **The window extent is ambiguous**: 512 B total, or 512 B each side (up to 1024 plus the match)? The constant is named as the window and appears to be the half-width. | 512 B total, halving the context the question needs. |
| Major | §3 "cache … keyed by entry count", decision 4 | **The invariant that makes the count a valid staleness key is never stated**, and is not obviously true: `/tree`, a fork or a resume can land on a branch whose entry count is unchanged while its taint is not. | `entries.length` uniquely identifies the input, so a branch move with equal count returns the previous branch's answer silently. |
| Major | §7 "second extension also replaces content", §3 placeholder, probe P4 | **Where the original bytes end up is unresolved.** Is the stored transcript entry the original with only the model-facing view replaced, or is the stored entry replaced too? G4 claims prevention; nothing says whether `resume`, `fork` or `/tree` can re-expose the bytes. | Withholding is durable and the transcript no longer holds the secret, so no re-scan is needed on restore. |
| Major | §1, §2, §9 bullets 7 and 9, §12 item 5 | **Host and infra names are never defined**: titan, halogen, `llm01`/`llm01-halogen-public`, "the mesh", the macBook, "both hosts that run pi", "the two laptop hosts". The host count is inconsistent ("both" reads as two; with titan, the macBook and two laptops it is at least four). | Two hosts total, or four; and that titan runs a chat model. |
| Major | all `file:line` citations | Twelve citations by filename and line, no repository path, no URL, most without a quoted sentence. The References paragraph says pi's docs live in the Nix store, so none is retrievable from this document; nothing states the pinned pi version. | The cited claims are checkable; in practice they are unverifiable, and they drift when the pin moves. Assertion-critical facts rest on them. |
| Major | whole document, pi API surface | **pi is never introduced**, and every API name (`ctx`, `pi.on`, `appendEntry`, `registerVirtualModel`, `classify`/`findOfType`/`getAll`, `scopedModels`, `signal`, `setModel`, `thinkingLevel(s)`, `contextWindow`, `maxTokens`, `stopReason`, `answers[].probability`) appears without a definition or resolvable reference. The one worked `classify()` call is the entire specification of request and response shape. | That the one example generalises; that `registerVirtualModel` accepts exactly those five fields; that `findOfType` cannot return `undefined`, while §7's "classifier model unresolvable" row implies it can. |
| Major | Decision 15, §6.4, §8, assertion 18 | **"Asserted" does three jobs**: a hardcoded runtime allowlist, a property the test harness checks, and something "the harness refuses" as if at runtime. Nothing says whether any runtime code verifies routability. | A runtime check exists inside the guard or router that validates virtual models per request. |
| Nit | "the harness" | Undefined; used for the test suite and, in decision 15, as if a runtime component. | A runtime component called the harness. |
| Nit | §6.3 `/route-pin off` | On a tainted session it has no observable effect, and nothing tells the operator the taint, not the pin, is holding the session local. | `/route-pin off` returns the session to remote. |
| Nit | §6.2 / §7 "structured content … dropped deliberately" | "Structured content" is undefined for pi; its silent loss has no user-facing message. | Only text is affected. |
| Nit | Decision 12 / §6.3 `route()` | Neither the request nor the return shape is stated: is `model` an object or a `"provider/id"` string? Is a partial return accepted? | A string id, or that partial returns are fine. |
| Nit | §10 last paragraph vs §11 `.sh` row | §10 says a load smoke test "is required"; §11 lists the file as "the load smoke test, unchanged". Unstated whether it exists or must be added. | Nothing to do there. |
| Nit | §6.1 `!command` caching, §7 row, §6.3 "cached per session" | "Process" and "session" are used interchangeably; nothing says whether a session restart inside one process re-resolves. | A new session re-resolves. |
| Nit | §3 "excluded by name therever a chat model is chosen"; assertion 9 "from the the ledger fold" | Broken words in two load-bearing sentences. | Guesses at the intended word in the sentence that establishes the classifier is excluded from chat selection. |

## (a) Could you implement it?

**No.** The shape of most components is implementable from this text — the detector's control flow, the
placeholder, the fold semantics, the pin, the phasing — but three things stop completion:

1. **The inherited spec** is load-bearing and unavailable (named with no path, no restatement).
   Decision 11 and assertion 1 are unimplementable as written, and so is the test suite, whose command
   block is borrowed from a document the reader cannot read.
2. **The ledger and export data contract.** No entry schema and no return types for
   `taintFromTranscript`, `sessionTainted`, `dispatchedProvider`. Four components must agree, and none
   of the three signatures can be written without guessing — in particular whether the derivation
   carries the trigger the notify and footer must name.
3. **The adjudication budget is internally inconsistent** (blocker 1). Choosing wrong either re-opens
   the truncation hole or makes an assertion unrunnable.

A close fourth: the `model_select` refusal mechanism is stated both ways, so the guard patch's central
change cannot be written.

## (b) Rules stated twice in different words

1. **Withhold-on-secret** — decision 2, the §5 diagram, the §6.2 actions table and §6.2's "returning
   `{ content }` replaces the result" use *result* / *content* / *the tool result* interchangeably,
   while §7 says structured content is dropped. The reader cannot tell whether replacement is of the
   view or of the record.
2. **Window budget** — three statements say a *count* (8), two say a *region* (outside the adjudicated
   window). See blocker 1.
3. **Monotonicity** — decision 3, §2a, §6.2's prohibitions, and assertion 4, which adds a scope the
   rule never states ("including after a restart of the classifier").
4. **Ledger vs cache** — decision 4, §3 and the §5 diagram state the same thing three times.
5. **Policy = scope** — G6, §3, decision 7, §9 bullet 5, §12 item 1: five statements of one rule; the
   reader cannot tell whether §9 bullet 5's "catch a mistake" is a limit of the rule or a fourth rule.
6. **Clean candidate set** — decision 7, §6.3 and the §5 diagram, where the diagram calls the
   post-chat-filter set "the router allowlist" while §3 defines that term as the raw resolved scope.
   **Two different sets share one term.**
7. **Classifier-down behaviour** — decision 11, the diagram, the actions table, §7. Only some say the
   call is logged.
8. **Mid-turn model stability** — decision 12, the pseudocode, assertions 5 and 7.
9. **The pin** — §6.3 twice, G5, §9 bullet 8; the second sentence reads as a separate rule about
   `route()`'s state channel rather than the reason for the first.
10. **Phase-1 hatch** — §5a and §9 bullet 3 repeat the same sentence, while bullet 3 also states the
    two-hatch rule already given in decision 3, without marking which is phase 1 and which is phase 2.
