**Lens:** comprehension (fresh-engineer implementability). **Read:** the full target, `2026-12-10-pi-classifier-taint-routing-design.md`, lines 1-1620, in four passes. **Verified against code:** `sops-routing-guard.ts` (exports, `taintFromTranscript`, `dispatchedProvider`, `sessionTaint` + memo, `updateStatus`, `session_start` heal, `tool_call`, `model_select`), `secret-routing.ts` (constants, `Verdict`, `scanText`, memo), `default.nix` (lines 99-125, 338-341, 354-387, 748-753, 785-796, 1025-1056), `pi-secret-guard-tests.sh` (lines 16-18), `pi-secret-guard-tests.mjs` (harness seams 139-309, 1284-1301), `compaction-summarizer.ts` (ordering 108-124, 214-254, 431-444), and the extensions directory listing.

---

**1. Blocker | §6.4 (~line 890) — `model_select`'s predicate is an undefined function citing a decision that does not exist**

The document says: "`model_select` asks `taintForShape()` — the shape match plus the same ordering test, not the plain fold (decision 19)."

Three defects in one sentence. (a) There is no decision 19: the decision table in §4 ends at row 18 ("Adjudication count"). (b) `taintForShape` appears nowhere else in the document — not in §3, not in §6.4's own export table (which lists exactly `dispatchedProvider`, `taintFromTranscript`, `sessionTaint`, `refreshStatus`), not in §11. (c) It contradicts two other passages that specify a different predicate for the same handler: §3 says `sessionTaint` is "Run by the guard's three live readers and by `route()`", and decision 4 says "`tool_call`, `updateStatus` and `model_select` re-derive from the branch". The shipped code agrees with §3/decision 4, not with §6.4: `sops-routing-guard.ts:948` is `const state = sessionTaint(ctx);` inside `model_select`.

It is also unsafe as written. A shape-match-only predicate cannot see a detector-recorded taint, because a detector taint is a `secret-routing.taint` entry with no `toolCall` shape behind it — so assertion 19's first half ("a taint recorded by **either writer** — the detector, or the guard's own shape-table gate — … refuses the next model switch to remote") cannot pass against the predicate §6.4 names.

**Fix:** replace the sentence with: "`tool_call`, `updateStatus` and `model_select` all ask `sessionTaint(ctx)`; there is no third predicate. `model_select` does not replay request shapes — a detector taint has no shape match, and assertion 19 requires `model_select` to see it." Delete "(decision 19)".

---

**2. Blocker | §3 taint bullet, §7 last row, §10 assertion 23 — the heal rule, its assertion, and its cross-references disagree three ways**

§3 requires the heal to fire on an **old clear**: "The condition is about **ordering**, not presence: a branch whose only routing entry is an old `clear` must still heal, or a single clear permanently disables healing." §6.4 repeats it. But assertion 23 says: "a branch that already carries a clear gains none" — unqualified. Under §3's rule a clear that *predates* the shape match must heal; assertion 23 as written asserts the opposite for exactly that case, so the test and the design cannot both be satisfied. (Assertion 9 gets it right: "heal a branch whose last routing entry predates the shape match".)

The shipped code implements neither: `sops-routing-guard.ts:866` is `if (!hasRoutingEntry(ctx))` — the presence test §12 B5 says was rejected. So §5a's "phase 1 has landed" plus §6.4's "`session_start` also performs the one-time heal" describe a rule the landed code does not implement.

Two cross-references in §7 are also wrong: the heal row ("resumed pre-change transcript, cleared once, then resumed again … Assertion 21") cites assertion 21, which is the `MAX_PER_TURN` budget assertion; and the phase-1 `route/auto` footer row cites "assertion 23", which is the heal assertion. No assertion tests the footer-reports-REMOTE behaviour §7 claims is pinned.

**Fix:** assertion 23 → "…a branch whose **only** routing entry is a `clear` that predates the shape match gains exactly one taint entry, and a branch whose `clear` postdates the shape match gains none." Point §7's heal row at assertion 23, and add an assertion for the phase-1 footer state. Add to §5a: "the heal landed as a presence test; the ordering test of §3 is still to be written."

---

**3. Blocker | §6.3 (~line 840) — the router's shared filter and auth probe are specified in a file that does not exist**

The document says: "The **filter and the auth probe** are one shared function beside `localChatModels()` in `local-models.ts` … the guard must not import the router, and the router already imports `local-models.ts`."

`modules/home-manager/pi/extensions/` contains exactly three files: `compaction-summarizer.ts`, `secret-routing.ts`, `sops-routing-guard.ts`. There is no `local-models.ts` and no `localChatModels()` anywhere; `secret-routing.ts:59` imports only `{ dispatchedProvider, localProviderInfo, providerIsLocal, sessionTaint } from "./sops-routing-guard.ts"`, so "the router already imports `local-models.ts`" is false. §11's Files-touched table has no row for `local-models.ts`, so under the document's own inventory discipline the file would never be created — and the router's candidate filter, its credential probe, and its cache invalidation (all specified only in that paragraph) would have no home. Note the same paragraph also forbids the alternative location, so an implementer is left with neither.

**Fix:** either add a §11 row (`extensions/local-models.ts` | new: `localChatModels()`, `probeCredentials()`, shared by `route()` and `compaction-summarizer.ts`; add to `piExtensionNames`? no — it is imported, not registered) and change "already imports" to "will import", or relocate the shared function into `secret-routing.ts` and say so, correcting the "guard must not import the router" argument accordingly.

---

**4. Major | §5 architecture diagram vs §6.4 — how many call sites move to `dispatchedProvider`**

Diagram: "`tool_call / updateStatus / session_start -> dispatchedProvider(ctx)`". §6.4: "**One** call site moves from `ctx.model?.provider` to `dispatchedProvider(ctx)`: `tool_call` … `updateStatus` and `session_start`'s resumed-session warning keep `ctx.model`, because they answer the opposite question." Both cannot be true. The code agrees with §6.4 (`updateStatus` uses `ctx.model?.provider` at guard:827; `session_start` at guard:890; only `tool_call` at guard:910 uses `dispatchedProvider`), and §9 bullet 15 also agrees ("whenever the **selected** model is remote").

**Fix:** diagram line → `tool_call -> dispatchedProvider(ctx);  updateStatus / session_start warning -> ctx.model (the SELECTED provider)`.

---

**5. Major | §5a, §6.4, §11 — three "landed" claims the shipped code contradicts**

§5a: "phase 1 has landed … the guard already carries the two-armed derivation, `dispatchedProvider`, the pin entry and the pin footer". Two of those are true (pin entry `PIN_ENTRY` at guard:214, pin footer at guard:814/829, `refreshStatus` exported at guard:844). Three specified behaviours are not in the tree:

- **`dispatchedProvider` does not implement its stated rule.** §3, decision 5, §6.4 and §11 all define it as "the later of the last `model_change` entry and the last assistant message". The shipped body (guard:686-703) walks the branch backwards and returns the first entry whose `message.role === "assistant"`; there is no `model_change` handling at all. §12 B1 admits "the shipped code has the weaker one", which directly contradicts §5a's "already carries". Assertions 8, 25 and 26 cannot pass against it.
- **The heal is a presence test** (finding 2).
- **The verdict memo key is the payload hash.** decision 18 and §9 bullet 21 require `hash(windows ‖ classifier id ‖ prompt text ‖ CONFIDENCE)`. `secret-routing.ts:289-290` is "Verdict memo: payload hash -> isSecret", and the comment at :92-96 justifies it by the very determinism claim decision 18 retracted ("the same request returned the same probability … on four calls"). Assertion 31 cannot pass.

**Fix:** in §5a, add a short "landed but not to spec" list naming those three, and in §11 mark each as a phase-1 follow-up rather than a completed change. An implementer who trusts §5a will not touch `dispatchedProvider`'s body at all.

---

**6. Major | §11 harness row vs §5a vs the shipped harness — the inventory is wrong in four particulars**

§5a says "the harness seams listed in §11 all exist". §11 says "**None of the router seams exists today**: there is no `registerVirtualModel` capture, no fake `ctx.scopedModels`, and no `modelRegistry.classify` stub in the shipped file — those are proposals, not inventory", and adds two gaps "this design depends on and does not close": "the fake `pi` has no `notify` capture, so no assertion can prove 'one notify per session'", and "the fake `modelRegistry.find` returns a truthy stub for any name, so assertion 17 … cannot fail as written". Against `pi-secret-guard-tests.mjs`: `registerVirtualModel` is captured at :248-250 and exposed at :285; `classify` is stubbed at :199-201 with its options recorded; `findOfType` at :195-197; `appendEntry` at :239; `getBranch`/`getLeafId` at :184-188; `registerCommand` at :232; `input` at :309; **`notify` is captured** at :205 (`notify: (message, level) => notes.push({ level, message })`); and `modelRegistry.find` at :1289-1292 is a catalog lookup returning `undefined` on miss (with an explicit `findMiss` flag), not a truthy stub. Only the `ctx.scopedModels` claim survives. §11's `.sh` row is also stale: it says the script "exports two extension paths (`GUARD`, `COMPACTION`) … so a third sibling must be added", but `pi-secret-guard-tests.sh:18` already exports `SECRET_ROUTING`.

This is not cosmetic: §11 is the section an implementer uses to decide what to build, and it currently instructs them to re-create four existing seams and to skip writing a real assertion 17.

**Fix:** rewrite the harness row as inventory: list the seams that exist (with line numbers), keep only `ctx.scopedModels` as missing, delete both "gaps this design does not close" (both are closed), and change the `.sh` row to "already exports three paths".

---

**7. Major | §2b vs §6.2 — two of the five phase-1 acceptance criteria have no field to measure them from**

§2b measures "Added latency: p95 of adjudicated results ≤ 1.0 s" from "`ms` on adjudicated scans", but §6.2 defines the scan entry as "`tool`, `bytes`, `ms` (**prefilter only**), `hit|none`, `hits`, `veto`" and the adjudication entry as carrying only "probability, verdict and window count". The shipped `Verdict` type (`secret-routing.ts:154-163`) has `outcome, verdict, windows, probability, hits, budget, cached, why` — no duration. Likewise the timeout-rate criterion is measured from "`outcome: \"unavailable\"` **with a timeout cause**", and no field distinguishes a timeout from an auth error, an unresolvable model, or a wrong-shaped answer — all four collapse to `unavailable`.

**Fix:** in §6.2, add to the adjudication entry: `ms` (wall time of the `classify()` call), and `cause: "timeout" | "error" | "unresolvable" | "shape"` on every `unavailable`. Then §2b's two rows are measurable; today they are stated as numbers that cannot be produced.

---

**8. Major | §2 G6 — the warning that makes G6 honest is cited to the wrong assertion and has no implementation location**

G6 says the guard "compares the providers named by the session's resolved scope against `piZdrRemoteModels` and, when the scope names a remote that list does not, notifies once … and it is asserted (§10 assertion 26)". Assertion 26 is "a `model_select` on a clean session followed by a gated read does not admit the read on the strength of a stale assistant message" — unrelated. No assertion in §10 tests a scope-vs-ZDR warning, and neither §6.4 (which enumerates the guard patch surface) nor §11 (which enumerates the guard's changes) mentions it, so the one thing §2 calls "what makes G6 honest rather than merely worded" is unspecified and unverified.

**Fix:** add a §6.4 paragraph (fires at `session_start`, once per session, names the offending `provider/id`), a §11 change-list entry, and a new assertion (33) that a scope containing a non-ZDR remote produces exactly one notify and does not change routing.

---

**9. Major | §3 vs §6.4 vs §11 — the memo key is stated with two different arities, under a claim that it is stated once**

§3: "**This is the one canonical statement of the key**; §6.4 and §11 cite it rather than restating it" — and gives `{leaf, index, lastId}` (three components). §6.4 gives "Memoised **incrementally** on `(leafId, lastFoldedEntryId)`", and §11 repeats the two-tuple. Both restate it, and with a different shape. The code uses the three-component form (`taintMemo.leaf`, `.index`, `.lastId`, guard:735-745), so the two-tuple is the wrong one — and an implementer who follows §6.4 drops the index, which is what makes the fold incremental.

**Fix:** make §6.4 and §11 read "memoised incrementally on the key defined in §3" and delete their inline tuples.

---

**10. Major | §6.4 export row — a cache hazard that §3 makes impossible**

§6.4: "The watermark must cover **message** entries as well as routing entries, or a new `toolCall` shape match is invisible to the cache and the answer goes stale-clean." §3 says the opposite twice: `sessionTaint` "folds recorded entries only — it does not replay request shapes", and "Because the live fold reads only the three routing customTypes, a new `toolCall` cannot change the answer". A `toolCall` shape match is irrelevant to `sessionTaint` by construction (assertion 22 depends on that). The shipped memo already handles suffix validity correctly and generally — it re-folds from `memo.index` and validates with `entries[memo.index - 1].id === memo.lastId` (guard:735-745) — so no special message-entry rule is needed. As written, §6.4 would push an implementer toward including message entries in the fold, i.e. toward the shape replay §3 forbids.

**Fix:** replace with "the watermark is the index plus the id of the last branch entry folded, whatever its type; that is what makes a suffix resume safe. `sessionTaint` still folds only the three routing customTypes."

---

**11. Major | §6.3 — the thinking level returned on a fresh selection is not the physical model's, and the scope's own level is dropped**

The prose promises: "`thinkingLevels: …` is a union across candidates … the per-model mapping is what keeps that honest, because **the level returned in a route is the physical model's, not the union's**." The pseudocode then says: "every return carries the **physical** thinking level: … and `request.thinkingLevel` only for a fresh selection." On a fresh selection `request.thinkingLevel` is the level the operator asked the *virtual* model for, which may be a union-only level the chosen physical candidate does not support — the exact case the prose says the mapping exists to prevent. No mapping step is specified. Separately, candidates are "mapped to `.model`" from `ctx.scopedModels`'s `{ model, thinkingLevel? }`, silently discarding the operator's per-model scope level, with no statement that this is intended.

**Fix:** add to the pseudocode a `physicalLevel(chosen, requested)` step (clamp to the chosen model's advertised `thinkingLevels`, falling back to its default) used on all three returns, and one sentence stating whether a `scopedModels[].thinkingLevel` overrides it or is ignored, and why.

---

**12. Major | §6.3 — the `registerVirtualModel` block is not code, and the wiring between it and `route()` is never given**

The block is `pi.registerVirtualModel({ provider: "route", id: "auto", name: "Auto (route)",` followed by a prose sentence inserted mid-object-literal, then `thinkingLevels: …` and `contextWindow: …`, with no closing brace, no `route` field, and no signature tying `route(request, ctx)` to the registration. The document's own rule for the other pseudocode block (§6.2, "Options are a THIRD argument … putting these in the request object leaves them unread") is exactly the hazard here: the one field name that determines whether the router is called at all is the one the block never states. `request.previous`, `request.failed` and `reason` are likewise used in the `route()` pseudocode with no stated source object.

**Fix:** replace with a complete, closed call — the definition object plus the route callback under its real field name, and one line naming the type of the `request` argument and where `previous`/`failed`/`reason` come from (cite `virtual-models.md`).

---

**13. Major | §6.2 "The wire tag is `noul`" + §10 P1/P2 — the answer shape the guard tests is only evidenced by a mock**

The guard's usability check is `result.answers?.secret?.type !== "bool"`. The only evidence that the real endpoint's answer parses to that shape is P2, which ran against `baseUrl: http://127.0.0.1:8799/v1` — a local server the operator wrote — and produced `{ type: "bool", probability: 0.93 }`. P1, the only call against the real endpoint, was raw `curl` and shows `{"type":"noul","noul":0.9076}`. The document quotes the transport's outbound mapping ("public `bool` values mapped to wire-level `noul`") but never shows the inbound mapping. If the inbound answer arrives tagged `noul`, every verdict returns `unavailable`, the gate silently never fires, and §7's fail-open row makes that invisible. Note also that `default.nix:363` claims "Probe P2 confirmed that against the live endpoint", which contradicts §10's own description of P2 as a loopback run.

**Fix:** add to P1 (or a P1b) one `classify()` call against the real endpoint asserting `answers.secret.type === "bool"` and a numeric `probability`; correct `default.nix:363`'s comment to "against a loopback stub"; and state in §6.2 that the guard's `type` test is the inbound (post-mapping) tag.

---

**14. Major | §3 / §6.4 — the ordering test has no referent when the conservative taint is not a shape match**

The heal condition is "the last `secret-routing.taint` or `secret-routing.clear` entry on the branch is older than **the shape match**". But `taintFromTranscript` returns a trigger from two sources, and one of them is a recorded entry (guard:662-664: `if (raw?.type === "custom" && raw.customType === TAINT_ENTRY) return raw.data?.reason`). On a branch whose conservative taint came from a recorded entry there is no shape match, so "older than the shape match" is undefined — and the two readings (treat as heal / treat as no-op) produce different code, one of which appends a duplicate taint on every resume, which assertion 23's "a second resume adds none" would then fail.

**Fix:** add one clause: "the heal applies only when the conservative arm's trigger came from a shape replay; when it came from a recorded routing entry there is nothing to heal."

---

**15. Nit | §6.4 — wrong line citation for the export contract**

"The extension contract (`sops-routing-guard.ts:214-232`)". Lines 212-214 are the `TAINT_ENTRY`/`CLEAR_ENTRY`/`PIN_ENTRY` constants and 229 is the memo comment; the two `EXPORT CONTRACT` comments are at ~244 and ~256. Fix: cite 240-260.

**16. Nit | §6.5 — wrong line citation for the undeclared-extension report**

"`default.nix:995-1013`". The retired-extension delete is at ~1025-1027 and the undeclared report (`echo "piAgentConfig: undeclared pi extension …"`) is at 1055, inside the walk at 1046-1056. Fix: cite 1025-1056.

**17. Nit | §6.2 and §9 bullet 22 — the concurrency comparison reads as typical case but is worst case**

"`MAX_CONCURRENT` (4) … it makes the burst slower (~4.5 s instead of ~1.5 s at 12 calls)". §6.2's own arithmetic puts the *measured* 12-call burst at ~1.2-1.8 s with the cap; 4.5 s is the every-call-burns-its-deadline case, and 1.5 s is the uncapped deadline case. As written the two figures read as a measured typical comparison. Fix: "worst case with the cap 4.5 s vs 1.5 s without it; measured typical 1.2-1.8 s."

---

COUNTS: 3 Blocker, 11 Major, 3 Nit.