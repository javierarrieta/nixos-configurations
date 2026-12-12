# Round 2 — Stage 8 Intermediate Zoom Out (audit pass)

Target: `docs/superpowers/specs/2026-12-10-pi-classifier-taint-routing-design.md` (full file, 760 lines).
Audited: round-2 `zoom_out_report.md`, `comprehension_report.md`, `critic_report.md`; round-1
`consolidated_review_report.md`, `goldfish_review_report.md`.
Verified against: `default.nix`, `sops-routing-guard.ts`, `compaction-summarizer.ts`, pi docs, and pi
dist (`provider-composer.js`, `models.js`, `model-operations.js`, `json-request.js`,
`provider-retry.js`, `agent-session.js`, `model-runtime.js`, `extensions/loader.js`,
`core/resolve-config-value.js`, `pi-ai/dist/types.d.ts`).

---

## 1. Re-run of the zoom-out test

**Context sufficiency: pass.** The one real gap is that **G2 is asserted and never stated**, so one of
four goals is unreachable from this document.

**Root problem focus: pass for G3/G4, fail for G5/G6.** G5 removes a keystroke; G6 tightens a list the
document concedes is operator-appendable. §8's rejection of "detector only" argues "it leaves G5 and
G6 unaddressed" — the goals justifying the work that exists to satisfy them. That does not make the
router wrong, but it means the router needs an argument other than "a goal says so", and the document
never has one.

| # | Severity | Scope | Finding |
|---|---|---|---|
| Z1 | **Blocker** | §3 `taint`, §5 diagram, §6.4, §11 | **The taint has two carriers that disagree, and the enforcement point is the stale one.** The guard's live state is module-level, set in exactly three places (`:177-191`; `tool_call :670-693`, `session_start :633-659`, clear `:790-793`). `taintFromTranscript` is called only on `reload\|resume\|fork` (`:639`) and by the summarizer (`compaction-summarizer.ts:488`). §6.4 specifies no change that makes `tool_call`, `updateStatus` or `model_select` re-derive. A detector taint is therefore invisible to the guard for the rest of the session: a local session whose `bash` result carried `terraform output` is tainted by the detector, content passes, and then **`/model` to a remote is allowed with the secret in context**, footer silent. |
| Z2 | **Blocker** | §9 bullet 3, decision 3, §6.3, §12 M20 | **The clear hatch cannot clear what the router reads.** `/secret-guard-clear` sets the flag and deliberately does not persist (`:786-793`); `route()` derives on every request, so the ledger entry brings the taint back on the next request. §9 bullet 3's "lets the router dispatch remote again" is false for the component it describes. The guard already documents this exact behaviour for its other consumer ("the remote compaction path is NOT restored", `:770-777`); the design inherits the mechanism and drops the caveat. |
| Z3 | **Blocker** | §3, decision 7, §5 diagram, §6.3, §7, §9 bullet 5 | **The policy set is defined twice, and the document's own diagram picks the definition §3 denies.** §3/decision 7: "the live `settings.enabledModels` read at `route()`". Line 218: `settings.enabledModels --resolved at startup--> ctx.scopedModels --read at route()`. §6.3: candidates from `ctx.scopedModels`. `extensions.md:1220` settles it: session-start snapshot. §7's mid-session row is false (`agent-session.js:2955`, `_scopedModels` is a live getter mutated only by `/scoped-models` and `_addPersistedDefaultToNonEmptyScope` `:2167-2179`), and §9 bullet 5 omits `/scoped-models`. |
| Z4 | **Major** (YAGNI/altitude) | §2 G5/G6, §5a, §8, §12 | Phase 2 is specified at implementation altitude while its justification is deferred to data that does not exist. Twelve of eighteen decisions, a third provider category, `dispatchedProvider`, the pin, three degradation paths and 8 of 17 assertions belong to a half that will be rewritten when those numbers land. A component whose own spec defers its proof should be sketched at architecture altitude and specified after the measurement. |
| Z5 | **Major** | §6.3 | **Three selection rules, one a no-op, one undefined.** `pinned == "remote"` and the default branch both yield "declared default remote", so half the command surface is inert. "Declared default remote" is defined nowhere, and the obvious reading is wrong: `enabledModels` is derived local-first (`default.nix:113-121`), so "first candidate" resolves to `llm01-halogen`, a **local** model, inverting decision 8. The tainted path's "first local candidate" has no ordering, while `localSummarizers` already encodes a measured one (`:241-253`) written because a name sort once put the public WAN route first. |
| Z6 | **Major** (reuse) | §6.1, §11 | **The enable rule exists only in prose, and the repo already contains the idiom.** The only Nix shown emits `typesafe` unconditionally; the claim three paragraphs later is "if and only if that key is non-empty". `default.nix:335` already does this for the analogous option: `lib.optionalAttrs (piCfg.publicApiKey or "" != "") { llm01-halogen-public = … }`. On 5 of 7 hosts the classifier enters `models.json`, the detector registers, `route/auto` is selectable, and every adjudication fails auth — G4 disabled while looking enabled. |
| Z7 | **Major** | decision 18, §6.2, §7 | **No deadline, and §7 depends on one.** `json-request.js:41` creates a timeout signal only if `options.timeoutMs` is set; `provider-retry.js` imposes none; `maxRetries: 0` bounds attempts, not the wait. A blackholed endpoint hangs a handler pi awaits, for the whole turn, with `ctx.signal` unwired so Esc cannot cancel. |
| Z8 | **Major** | §5 diagram vs decision 15 / §6.4 | **`model_select`'s admit set is stated twice with opposite content**, and "routable" has no runtime form. The diagram admits "local, routable, and nothing else"; decision 15 and §6.4 admit an untainted remote, and the code (`:698-703`) allows it, so the diagram is wrong. "Provably selects local while tainted" is only ever a harness assertion; the runtime predicate must be chosen and pinned. |
| Z9 | **Major** | §6.2, §7 rows 1 and 4 | **The documented error path is a crash, and a crash is fail-open.** `classify()` never rejects: it returns a result carrying `answers: {}` and `stopReason: "error"` (`models.js:522-535`, `model-operations.js:42-52`). The document's only code is `result.answers.secret.probability >= CONFIDENCE`, which throws `TypeError` on exactly the state §7 says must "pass with one notify". pi logs extension errors and continues, so the real behaviour is: content sent, no taint, no notify, no log. |
| Z10 | **Major** | §7 last row, §6.5 | **The second line of defence does not exist, and the load-order claim is false.** "Re-scans for the withheld marker before the request is built" names no hook; `context`/`context_with_system` are the only hooks that can re-inspect assembled messages. And `piExtensionNames` order pins nothing: discovery is `fs.readdirSync`, unsorted (`loader.js:663-691`). Assertion 15's "load position is pinned" is untestable. |
| Z11 | **Major** (architecture) | §6.1, decision 13, §11, §9 | **`typesafe` joins the set that *defines* "local", silently.** `readLocalProviders()` is `Object.keys(providers)` of `models.json` (`:112-124`), which the guard's header calls the intended trust boundary. `https://jev.titan.arrieta.eu/v1` is exactly that. Observable today: `localHint()` (`:250-254`) answers "Read it under llm01-halogen or typesafe instead" — a provider with no chat model. Verified the alternatives: a new provider id cannot reuse `typesafe-system-one` (`provider-composer.js:457-467`, then `classify()` → "does not support classification"), so decision 13 is right and this cost is **unavoidable** — which is exactly why it needs a §9 bullet and a §11 row, not silence. |
| Z12 | **Nit** | §8, §1, §3, §12 | §8 never dismisses `pi-secret-guard@1.2.15` (a third content-pattern table in one module tree). §1's `kubectl` sentence is false (R6). `CONFIDENCE` has no provisional value. §12 keeps 32 rows of review minutes inside a design. |

**What holds and must not be traded:** `tool_result` as the gate point; decision 3's monotonic rule;
decision 13's override (verified: `provider-composer.js:169` `config.baseUrl ?? model.baseUrl`, and
`config.apiKey` alone satisfies the guard at `:158-167`, so the catalog entry and
`typesafe-system-one` both survive); decision 5's `dispatchedProvider` (P3 answerable via
`session-format.md:99`); the pin as a branch record; candidates from `ctx.scopedModels`.

---

## 2. Audit of the round-2 findings

### Comprehension

| Finding | Verdict | Why |
|---|---|---|
| Blocker 1 — `model_select` admit set | **Holds** | Verified; code agrees with §6.4, the diagram is wrong. |
| Blocker 2 — policy set three ways | **Holds** | Same as Z3, and the diagram is one of the three. |
| §1 `kubectl get secret -o yaml` | **Holds, and stronger than stated** | It is not merely contradictory but **false**: the command is in `SECRET_COMMAND_PATTERNS` (`:168`), so it is blocked on remote and taints on local. It *is* caught. |
| "Prevented" vs "already run"; P4 leaves the original's location unstated | **Holds** | G4's strongest word doing unpaid work. Assertion 9 re-derives the taint only; nothing asserts the outgoing request of a taint-resumed session carries no original text. |
| `CONFIDENCE` has no value | **Holds** | One stated provisional value costs nothing and makes "the log sets it" falsifiable. |
| Glossary / undefined pi vocabulary / unpathed docs | **Overstated for this audience** | The operator owns the repo and pi's docs. The exception is **G2**: a goal asserted and unstated is a document defect. |
| Three treatments of "unknown" | **Overstated** | §7 and §6.2 are consistent; the third case is decision 11's deliberate pass. One sentence removes the puzzle. |
| "closes all three" | **Overstated as a blocker** | The intended reading is right; one scoping clause fixes it, as Structural said. |

### Critic — design

| Finding | Verdict | Why |
|---|---|---|
| Blocker 1 — unconditional `typesafe` | **Holds; highest-consequence item** | Verified twice; `default.nix:335` shows the correct idiom. Silent on 5 of 7 hosts. |
| Blocker 2 — no deadline | **Holds** | `json-request.js:41`, `provider-retry.js`. |
| Blocker 3 — clean destination undefined, two branches identical | **Holds** | Same as Z5, with the material detail that local-first derivation inverts decision 8. |
| Emitting `typesafe` widens the trust boundary | **Holds as recorded, wrong as fixed** | "Exclude `typesafe` from the predicate" is the expensive fix — `readLocalProviders` reads names only. Cheaper: record the widening in §9 and make `localHint()` name chat providers. |
| Extension exceptions fail-open | **Holds, stronger than stated** | The design's own snippet is the trigger (Z9); a §7 row alone is aspirational. |
| "Routable" has no runtime definition | **Holds** | Genuine fork: hardcoded `route` (safe, brittle) vs any virtual model (fail-open). |
| Re-scan names no hook | **Holds** | `context` is the right hook; decision 1's distinction is re-inspection ≠ re-adjudication. |
| `enabledModels` live vs `scopedModels` | **Holds — and this reviewer is right where the round-2 zoom-out was wrong** | `_scopedModels` *is* mutated live by `Ctrl+S` and `/scoped-models`; a Nix switch is not reflected. So §7's row is false and `/scoped-models` is missing, but the round-2 zoom-out's corollary ("a `Ctrl+S` append is not routable at all — stronger than §9 bullet 5") is **wrong** and must not be carried into round 3. |
| §9 bullet 7's "own network" false on two hosts | **Holds** | The default is a public hostname structurally identical to `llm01-halogen-public`; the fix is the per-host override pattern `pi.publicApiKey` already uses. |
| `!`/`!!` user bash missing | **Holds** | `user_bash` fires neither hook and its output enters context unless `!!`. |
| Phase boundary assigns a phase-2 dependency to phase 1 | **Holds** | Phase 1's predicate is `ctx.model?.provider`, correct only because phase 1 has no router. |
| Load order not controllable | **Holds** | `readdirSync`, unsorted. |
| Shared candidate function, different orders | **Holds, more than a nit** | Share filter and auth probe; each caller supplies ordering. |
| `taintedFromModel` under the router | **Holds as clarity** | Safe outcome, self-contradictory sentence, §11 lists no change. |
| Ledger growth, citation, probes, harness seam | **Hold** | One-line edits each; the `!command` probe matters more than stated — see D2. |

### Zoom out (round 2, own stage)

Its three blockers hold and were reproduced independently. Two findings judged differently:

- **Finding 3's supporting detail is wrong** — `Ctrl+S` does reach `ctx.scopedModels` live. The finding
  stands; its corollary must not be carried forward.
- **Finding 10 (classifier unsupported in phase 1) is overstated.** Dropping the classifier from phase 1
  is not smaller in risk: the veto set covers only `ENC[`, hashes and certificates, so withholding would
  fire on every `password=`, `token=` and `api[_-]?key` in ordinary code and docs — the population
  round-1 M8 documented. The classifier is the precision stage that makes withhold-on-hit survivable,
  and it produces the probabilities §12 item 2 needs. The valid half (threshold is a guess with no
  stated value; recall unmeasurable until the sample exists) is covered by the `CONFIDENCE` finding.
  **Do not delete the classifier from phase 1.**

---

## 3. Did round 1's fixes close what they claimed?

### Closed for real

B3 (mechanism), B4 (mechanism), B5, B6 (exclusion half), M4, M5, M6 (in part), M7, M8, M11, M12, M13,
M15, M16 (in part), M17, M18, M19, M24, M25.

### Closed only on paper

| # | Claim | Why it did not close |
|---|---|---|
| **B1** | "decision 4 rewritten; transcript is the ledger" | The recording mechanism is real and implementable. The **reading** side is not: `tool_call`, `updateStatus` and `model_select` still read module state and §6.4 changes none of them (Z1). The fix replaced two truths with a live flag plus a derivation, and specified only the derivation. |
| **B2** | "options reduced; enable derived from `providers.typesafe`" | The reduction is real. The expression that conditions it is not written, and the only Nix shown is unconditional (Z6). The fix also introduced an unrecorded consequence: `typesafe` enters the "local" set (Z11). |
| **B6** (definition half) | "`router allowlist` defined" | Defined and wrong: §3/decision 7 say live `enabledModels`, §6.3 uses `ctx.scopedModels` (Z3). |
| **B7** | "header grammar rule, references qualified" | 23 prefixed references resolve; line 27's compound reference is half-fixed and resolves to *this* document's item 6 (R4). |
| **M2** | "§9 bullet 3 names the phase-1 hatch" | Correct for phase 1, wrong for phase 2, where the clear cannot reach the router (Z2). The fix wrote a sentence about a hatch that stops working in the phase it is offered in. |
| **M3** | "decision 18, one per result, `maxRetries: 0`" | Cost and retries closed. The **wait** — half of "inside a handler that blocks the loop" — is unbounded (Z7). |
| **M9** | "router-only unreachable by configuration" | Stated three times in prose, implemented nowhere in the only Nix shown (Z6). The fix deleted `defaultRemote` and left `declared default remote` dangling in `route()` (R5). |
| **M10** | "candidates from scoped models and the registry; loop shared" | Reuse right; clean-path destination and local ordering never specified (Z5); the shared function's ordering semantics never reconciled with its two callers. |
| **M14** | "ordering stated, re-scan defence, assertion 15" | The ordering claim is false, the re-scan names no hook, assertion 15 tests a position that does not exist (Z10). |
| **M22** | "request-versus-reply distinction" | The replacement is false in the other direction (R6). |
| **M23** | "worked call, one qualifier, `confidence` defined" | Executable on the success path, crashes on the documented failure path (Z9). |

### Fixes that regressed something

| # | Regression |
|---|---|
| R1 | **B1's fix** breaks the guard's live enforcement and makes **M20's fix** false — two consequences of one fix, both in sections marked "Fixed". |
| R2 | **B4's fix** introduced the `model_select` contradiction: the diagram was edited to "local, routable, and nothing else" while decision 15 and §6.4 admit an untainted remote. |
| R3 | **B6's fix** left the policy set doubly defined and added a third statement in the diagram that agrees with §6.3 and disagrees with §3. |
| R4 | **B7's fix** left line 27's compound reference broken. |
| R5 | **M9's fix** deleted the option that defined `declared default remote` and left the term in the pseudocode. |
| R6 | **M22's fix** replaced one false statement with another: `kubectl get secret -o yaml` is in `SECRET_COMMAND_PATTERNS` and *is* caught. |
| R7 | **M14's fix** asserts a defence with no implementation site and a load-order property pi does not provide. |
| R8 | **B2's fix** silently widens the guard's trust boundary by putting a hosted endpoint into the file whose key set *is* the definition of "local". |
| R9 | **M6's fix** scoped the goals but left `user_bash` out of §9 bullet 9. |
| R10 | **M3's fix** removed retries without adding a deadline, and left §7 asserting one. |

---

## 4. What every round missed

| # | Severity | Item |
|---|---|---|
| **D1** | **Blocker-adjacent** | `classify()` never rejects; the failure is a *result* with `answers: {}` and `stopReason: "error"` (`models.js:522-535`). **The document's own worked call is the crash**: `result.answers.secret.probability` throws on exactly the state §7 says must pass with a notify, and pi logs and continues — so the observable behaviour is "content sent, no notify, no log, no taint". Needs a `stopReason !== "stop"` branch in the snippet and a top-level `catch → withhold on remote`. |
| **D2** | **Major — new** | **`!command` apiKey results are cached for the entire process, failures included** (`core/resolve-config-value.js:120-190`, caches unconditionally, including `undefined`). One transient sops read or locked keychain at first use disables adjudication for the whole session, with one notify total and no recovery short of restarting pi. This turns round-2 zoom-out Finding 11 from a nuisance into a silent self-inflicted off-switch, and is the strongest argument for closing §12 item 3 (persistent indicator) rather than leaving it open. It also means "a `!command` pi resolves at request time" is imprecise: pi resolves it once per process. |
| **D3** | **Major — new** | **"No credential-less classifier in the catalog" is not achievable.** `typesafe/jev-latest` is a pi *built-in* classifier model present on every host (`models.md:156-180`); `models.json` controls endpoint and credential, not the catalog entry. An empty key removes the *override* and signals intent; `classify()` then returns an auth error result. Restate it that way — which is precisely why the detector must be gated on the file, not on the classifier working. |
| **D4** | **Major — new** | **Assertion 5 is false as written.** "`route/auto` on a tainted session never dispatches a remote provider" is contradicted by decision 12: `continuation → previous`, so a taint discovered mid-turn leaves the rest of that turn on whatever the router already picked. Withholding protects the turn (decision 2), but the assertion cannot pass. Qualify to `reason: "user"` and add a continuation assertion ("the placeholder is in the outgoing request, and no original text is"). |
| **D5** | **Minor — new** | `route()`'s no-local-candidate path returns "the previously dispatched model". For a tainted session with no local provider **and no previous** (a resumed branch whose assistant messages predate a fork; a retry where `failed` is absent), the design has no return value, and returning nothing ends the request with an error response — the outcome §6.3 rules out. One row and one fallback closes it. |
| **D6** | **Minor — new** | §11 omits the guard's `readLocalProviders` — the only place a hosted endpoint becomes "local". Record the widening in §9 and filter `localHint()`, or add the predicate change to §11. |
| **D7** | **Nit — carried** | §8 should dismiss `pi-secret-guard@1.2.15` in one line. And the §6.1 option table should stop implying `mkOption` types: `pi.*` keys are plain reads with `or` defaults (`default.nix:53,66`), which is why the `lib.optionalAttrs` expression matters more than the prose. |

---

## 5. Verdict

The architecture is sound and unusually well-grounded — decision 3's monotonic rule, decision 5's
`dispatchedProvider`, decision 13's `baseUrl` override, the pin as a branch record and `tool_result` as
the gate point all survive verification against pi's source, and none should be traded away. But the
round-2 revision did not close round 1's two most load-bearing blockers: the taint still has two
carriers that disagree at the enforcement point (Z1), and the escape hatch named in §9 cannot reach the
component it is offered for (Z2). Round 2 added a third consistency blocker (Z3), plus two
silent-failure mechanisms the document's own code demonstrates (Z6 unconditional emit, Z9 crash on the
documented error path). Three of seven round-1 blocker dispositions are closed on paper, and seven
fixes regressed the section they touched.

**Not ready for operator acceptance. Needs a third revision**, scoped to: one taint carrier with the
guard's live readers actually changed; one policy-set source (`ctx.scopedModels`) propagated through
§3, §5, decision 7, §6.3, §7 and §9 bullet 5; the enable conditional written as `lib.optionalAttrs`; a
stated `timeoutMs` + `ctx.signal`; the `stopReason` branch in the classify call; one canonical
`model_select` admit set and a named runtime form of "routable"; the clean-path destination and the
local ordering rule; the `context`-hook re-inspection named; `user_bash` in §9 bullet 9; the
`typesafe`/local trust-boundary widening recorded; and assertions 5 and 9 corrected. Everything else in
round 2 is a single editing pass and can ride along.
