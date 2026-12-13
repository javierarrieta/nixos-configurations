**Lens:** style / precision of language where precision carries the security meaning.

**Read:** the full target, `2026-12-10-pi-classifier-taint-routing-design.md` lines 1-1620.

**Verified against code:** `sops-routing-guard.ts` (exports at 271, 289, 649, 686, 718, 844; entry constants 212-214; memo 232; export-contract comment 254-270; heal at 859-878; `tool_call` dispatched read at 910-918; `updateStatus` at 948; selected-model read at ~887), `scripts/pi-secret-guard-tests.sh` (extension paths at 16-18; ZDR check at 70-92), `scripts/pi-secret-guard-tests.mjs` (`classify` stub 154-201, `findOfType` 195, `notify` capture 205 and 1301, `registerVirtualModel` capture 248), `default.nix` (unmatched-pattern comment 98-105, classifier filter comment 117-122, `piExtensionStoreDir` 785 and its use at 831, undeclared-extension report at 1055).

---

1. **Blocker** | §3 "taint" bullet (heal paragraph, ~line 270), §6.4 (~line 935), §7 (~line 1040), §11 line 1485, §10 assertion 23 (~line 1420)
Quote (§3): "**A transcript recorded before this change is healed once, at `session_start`**: if the conservative arm finds a taint and **no routing entry of either kind postdates the shape match** … The condition is about **ordering**, not presence". Quote (§11): "one-time heal at `session_start` when a branch carries **no routing entry**". Quote (assertion 23): "a resumed transcript … whose branch carries a shape match and **no routing entry**, gains exactly one `secret-routing.taint` entry; … and a branch that already carries a clear gains none".
Three passages now state two mutually exclusive rules, and §11 plus assertion 23 still carry the pre-round-4 presence test that §12 B5 says was rejected. Assertion 23 as written asserts "a branch that already carries a clear gains none" unconditionally, which is exactly the case §3 says must still heal when the clear predates the shape match — so the stated verification cannot pass against the stated behaviour. The shipped code implements the presence rule: `sops-routing-guard.ts:866` `if (!hasRoutingEntry(ctx)) {`, with the comment at 863-865 "A branch that carries a taint OR a clear is left alone: healing after a clear would undo the operator's decision on every resume." §5a says the heal landed with phase 1, so the document simultaneously claims the ordering rule is specified and that the landed code satisfies it.
Fix: rewrite assertion 23 to the ordering rule — "a resumed transcript whose branch carries a shape match and no routing entry gains exactly one taint entry; a second resume adds none; a branch whose last routing entry is a `clear` that **predates** the shape match gains exactly one taint entry; a branch whose `clear` postdates the shape match gains none" — and change §11 to "one-time heal at `session_start` when the last routing entry on the branch predates the shape match". Then state plainly in §5a whether the shipped `hasRoutingEntry` test satisfies that or is a phase-2 change; today it does not.

2. **Major** | §2 G6, line 118
Quote: "That reuses an invariant this repo already asserts (`scripts/pi-secret-guard-tests.sh` checks the summarizer's remote candidates against the same list), and it is asserted (§10 assertion 26)."
The first half is true (`pi-secret-guard-tests.sh:70-92` does check `SUMMARIZERS` candidates against `piZdrRemoteModels`). The second half is false: assertion 26 reads "a `model_select` on a clean session followed by a gated read does not admit the read on the strength of a stale assistant message" — it is about the dispatched-provider gate, not the scope-vs-`piZdrRemoteModels` warning. No assertion in §10 (1-32, 12a) covers the G6 warning at all. G6's honesty clause ("what makes G6 honest rather than merely worded") therefore rests on a verification that does not exist.
Fix: add a §10 assertion — "33. a `session_start` whose resolved scope names a remote provider absent from `piZdrRemoteModels` notifies exactly once, and does not notify when every remote in scope is on the list" — and cite 33 here.

3. **Major** | §6.4 line 922; §7 line 1025 and ~line 1040
Three prose citations point at unrelated assertions. (a) §6.4: "It landed with phase 1; assertion 24 is what proves it" — assertion 24 is `/route-pin local` on a clean session; the assertion that proves the guard-writer/G2 claim is 19 ("a taint recorded by **either writer** … refuses the next model switch to remote"). (b) §7 `route/auto`-in-phase-1 row: "assertion 23 pins it so phase 2 cannot land the footer change without noticing" — assertion 23 is the heal; no assertion covers the phase-1 footer reporting `route/auto` as REMOTE. (c) §7 heal row: "Assertion 21" — assertion 21 is the per-turn budget; the heal is 23.
Fix: (a) → "assertion 19"; (b) either add an assertion for the phase-1 footer or drop the clause; (c) → "Assertion 23".

4. **Major** | §6.4 line 901
Quote: "`model_select` asks `taintForShape()` — the shape match plus the same ordering test, not the plain fold **(decision 19)**."
The decisions table in §4 ends at 18. There is no decision 19 anywhere in the document, so the normative rule behind `model_select`'s predicate has no home. This is a new dangling reference in a round-4-rewritten section.
Fix: either add decision 19 to the §4 table ("| 19 | What `model_select` folds | the shape match plus the heal ordering test, not the plain branch fold | … |") or restate the rule inline and delete the citation.

5. **Major** | §5 diagram line 398 vs §6.4 lines ~893-901, decision 4 line 352, §3 (~line 250), §11 line 1485
The diagram says: "`tool_call / updateStatus / session_start -> dispatchedProvider(ctx)`". §6.4 says the opposite and is the correct one: "**One** call site moves from `ctx.model?.provider` to `dispatchedProvider(ctx)`: `tool_call` … `updateStatus` and `session_start`'s resumed-session warning keep `ctx.model`". The shipped code agrees with §6.4 (`sops-routing-guard.ts:910` uses `dispatchedProvider`; the resumed warning at ~887 uses `ctx.model?.provider`). Separately, "the three live readers" names three different triples in three places: §3/§5 = {tool_call, updateStatus, session_start}; decision 4 = {tool_call, updateStatus, model_select}; §6.4 = {tool_call, updateStatus} on `sessionTaint` plus `model_select` on `taintForShape()`; §11 = "three live readers changed to `sessionTaint`", which contradicts §6.4's `model_select` row.
Fix: change the diagram line to `tool_call -> dispatchedProvider(ctx) / updateStatus, session_start -> ctx.model (selected)`. Then pick one triple, name it once in §3 ("the three live readers are `tool_call`, `updateStatus`, `model_select`"), and make §11 read "two live readers changed to `sessionTaint`, `model_select` to `taintForShape()`".

6. **Major** | §3 (~line 300) vs §6.4 line 968 and §11 line 1485
§3: "memoised **incrementally** on `{leaf, index, lastId}` … **This is the one canonical statement of the key**; §6.4 and §11 cite it rather than restating it." Both §6.4 and §11 restate it, differently: "memoised incrementally on `(leafId, lastFoldedEntryId)`" — the `index` field is dropped. The shipped memo is `{ leaf, index, lastId, state }` (`sops-routing-guard.ts:232`), i.e. §3's three-field form. A two-field key is a stale-clean memo, which is the leak §6.4's own next sentence warns about ("The watermark must cover **message** entries as well as routing entries, or a new `toolCall` shape match is invisible to the cache and the answer goes stale-clean").
Fix: in both §6.4 and §11 replace `(leafId, lastFoldedEntryId)` with "the §3 key `{leaf, index, lastId}`".

7. **Major** | §11 line 1490 vs §5a line 434
§11: "**not "unchanged"**: it exports two extension paths (`GUARD`, `COMPACTION`) and passes exactly those, so a third sibling must be added to both files and to the `.mjs` copy step." §5a line 434: "the `.sh` exports three extension paths". The file exports three (`pi-secret-guard-tests.sh:16-18`: `GUARD`, `COMPACTION`, `SECRET_ROUTING`). §11 is the row §12 B4 says was rewritten "to match the tree", and it does not.
Fix: §11 → "**already extended**: it exports three extension paths (`GUARD`, `COMPACTION`, `SECRET_ROUTING`, `pi-secret-guard-tests.sh:16-18`) and passes all three; §10's load smoke test asserts the detector registered."

8. **Major** | §11 line 1491 (harness seams row)
Quote: "**None of the router seams exists today**: there is no `registerVirtualModel` capture, no fake `ctx.scopedModels`, and no `modelRegistry.classify` stub in the shipped file — those are proposals, not inventory." and "**Two harness gaps this design depends on and does not close:** the fake `pi` has no `notify` capture, so no assertion can prove 'one notify per session'".
Three of those four claims are false against the shipped file: `registerVirtualModel: (definition) => {…}` exists at `pi-secret-guard-tests.mjs:248`; a `classify` stub exists at 199-201 (with `classifyResult` injectable at 154 and `findOfType` argument capture at 195-196); and a `notify` capture exists at 205 (`notify: (message, level) => notes.push({ level, message })`) and again at 1301. Only the missing fake `ctx.scopedModels` is true. As written, an implementer would build seams that already exist and would treat every "one notify per session" assertion as untestable when the harness already records notifies.
Fix: rewrite the row to inventory what exists (`classify` stub, `findOfType` capture, `registerVirtualModel` capture, `notify` capture) and list the genuine gaps only — fake `ctx.scopedModels`, and whatever `modelRegistry.find` stub behaviour makes assertion 17 unfailable.

9. **Major** | §6.4 lines 959-970 ("New exports")
Quote: "New exports, continuing the pattern of the two existing ones (`localProviderInfo`, `refreshStatus`) — there is no "export-contract comment" convention in the file beyond those two lines".
All three claims are false against the shipped file. `refreshStatus` is both named as pre-existing and listed in the table as new; it is already exported at `sops-routing-guard.ts:844`. The file has an explicit export-contract comment block at 254-270 ("EXPORT CONTRACT (2/2, with `taintFromTranscript` below) … Anything else exported here inherits the same rule"), which the sentence denies. And three of the four table rows are already shipped exports, not new ones: `taintFromTranscript` (649), `dispatchedProvider` (686), `sessionTaint` (718).
Fix: "The guard exports six functions today (`providerIsLocal`, `localProviderInfo`, `taintFromTranscript`, `dispatchedProvider`, `sessionTaint`, `refreshStatus`), all under the export-contract comment at `sops-routing-guard.ts:254-270`: an export must be a pure function of its arguments and the filesystem, never of module state. Phase 1 has landed four of them; the table below marks which rows are pending." Then mark the rows.

10. **Major** | §2b lines 152-153 vs §6.2 line 747
§2b: "Added latency | p95 of adjudicated results ≤ 1.0 s | `ms` on adjudicated scans" and "Timeout rate | ≤ 1% of hit-bearing results end in a timeout | `outcome: \"unavailable\"` with a timeout cause, over results with ≥ 1 hit". §6.2 defines the fields: the scan entry carries "`tool`, `bytes`, `ms` (**prefilter only**), `hit|none`, `hits`, `veto`", and the adjudication entry carries "its probability, verdict and window count". So `ms` is explicitly prefilter-only (no adjudication time), and no logged field carries a timeout cause. Two of §2b's five phase-1 gates, and the §9 bullet 13 review trigger that depends on the timeout rate, are not computable from the log the document specifies.
Fix: in §6.2 add `ms` (total adjudication wall time), `stopReason` and `timeout: boolean` to the adjudication entry, and change §2b's "Measured from" cells to name those fields.

11. **Major** | §6.3 lines 767-772
The normative registration block is broken: it opens as code (`pi.registerVirtualModel({ provider: "route", id: "auto", name: "Auto (route)",`) and the next line is prose beginning with a backtick-quoted fragment — "`thinkingLevels: <the union of the local candidates' levels>` is a union across candidates, so the virtual model advertises levels a given routed target may not support; …" — so the call is never closed and the argument list is unreadable. This is the only place the router's registration is specified, and the sentence that was spliced into it is the one that decides whether the virtual model advertises the union or the routed target's levels.
Fix: restore a complete block —
```
pi.registerVirtualModel({
  provider: "route", id: "auto", name: "Auto (route)",
  thinkingLevels: <union of the local candidates' levels>,
  contextWindow: <smallest local candidate's>,
  maxTokens: <smallest local candidate's>,
})
```
— and move the union-caveat sentence below the block as prose.

12. **Major** | §9 bullet 20 (~line 1288) vs decision 11 and §7 line 1018
Bullet 20: "**Accepted** for phase 1 with one requirement: the classifier-unavailable notify and the status line must name each other, so the footer says 'remote, and the detector is not judging' rather than 'remote'." Decision 11: "**behave exactly as 2026-12-02 specifies, with one notify per session**". §7 first row: "content passes, no taint added, one notify per session, logged. **Identical to 2026-12-02 behaviour**". A changed footer is not identical to 2026-12-02 behaviour, and decision 11 is the passage an implementer reads for the unreachable path.
Fix: amend decision 11 and the §7 row to "…identical to 2026-12-02 **except that the status line and the notify name each other (bullet 20)**", and drop "Identical to 2026-12-02 behaviour" from the §7 row.

13. **Major** | §1 line 56 vs §8 line 1092
§1: "on that population the operator's judgment is that every hit is a false positive, because committed content here is disclosure-approved. **That is a judgment, not a consequence of being committed.**" §8: "Those files are committed, so every one of those hits is a false positive **by construction**". The same claim is stated as a contingent judgment in one place and as a logical consequence in the other, and §8 then re-adds the caveat two sentences later ("the 12.7% is a judgment about committed files"). This is the load-bearing justification for the classifier, so the drift is not cosmetic.
Fix: in §8 replace "Those files are committed, so every one of those hits is a false positive by construction" with "Every hit on those files is a false positive on the operator's disclosure-approved judgment (§1), not because they are committed".

14. **Nit** | §9 bullet 10, line 1186
Orphan fragment left by a rewrite: "…rather than failing **when the previous dispatch is itself among `chosen`**: the fallback re-dispatches that model, with withholding intact, rather than surfacing an error. **was already dispatched.** **Accepted**: …". The stranded sentence has no subject, and the bullet carries two "**Accepted**" markers.
Fix: delete "was already dispatched." and the first "**Accepted**:" is the bullet's only disposition marker; keep the second sentence as "Accepted: the status line says so, and the operator has two exits…".

15. **Nit** | §6.4 line ~963
Quote: "The extension contract (`sops-routing-guard.ts:214-232`) is why: an export must be a pure function of its arguments and the filesystem". Lines 212-216 are the ledger entry-type constants and `ROUTER_PROVIDER`; 227-232 is the memo declaration. The contract comment is at 254-270.
Fix: change the citation to `sops-routing-guard.ts:254-270`.

16. **Nit** | §6.5 lines ~975 and ~980
Two stale line citations: "The activation **reports** an undeclared extension name on stderr and does **not** delete it (`default.nix:995-1013`)" — the report is emitted at `default.nix:1055` (retired-name deletion at 1024-1028); and "every `piExtensionNames` entry is sourced from `piExtensionStoreDir` (`default.nix:784-795`)" — 785 is the store-dir definition, the sourcing is `source = "${piExtensionStoreDir}/${n}"` at 831.
Fix: cite 1040-1057 and 827-832 respectively, or drop the line numbers and cite the attribute names.

17. **Nit** | §10 opening (~line 1341)
Quote: "The classifier is reached through one function so a test can replace it, and no assertion may touch the network; **the suite already enforces.**" The clause has no object — enforces the no-network rule, or enforces the single replacement point? Both readings are load-bearing for a different claim.
Fix: "…and no assertion may touch the network; the suite already enforces the no-network rule."

18. **Nit** | §12 line 1498-1501
"Reviewed three times on 2026-12-11 and a fourth time on 2026-12-12, **five passes each** — initial zoom out, comprehension, design/structural/style critics, and an intermediate zoom out that audited the first four." That enumerates six passes (1 + 1 + 3 + 1). The same paragraph then lists round 1, 2 and 4 report locations and omits round 3, which the header does list.
Fix: "six passes each" (or name exactly five), and add `round3/` to the locations sentence.

19. **Nit** | §1 line 69
Quote: "It shares no accelerator with any chat model, so adjudication can neither starve halogen nor be starved by it." The non-interference claim is scoped to the accelerator in the premise but reads as a general one; §9 bullet 7 records that on two hosts the adjudication path "crosses the internet in TLS", i.e. a shared network path is exactly the documented route. "costs nothing per call" is also an unevidenced economic claim.
Fix: "It runs on a different host and shares no accelerator with any chat model, so adjudication cannot starve halogen's inference capacity; the network path is shared, and §9 bullet 7 records that." Replace "costs nothing per call" with "runs on operator-owned hardware".

20. **Nit** | §10 P6 (~line 1400)
Quote: "That puts `TIMEOUT_MS = 1500` at **2.5-2.7x the slower median**". The "slower median" is the median of two samples (0.55 s, 0.59 s) from one host; a range quoted to two decimals from n=2 reads as a measurement with more support than it has, and §9 bullet 13 already says the ratio is not the trigger.
Fix: "at roughly 2.6x the slower of the two samples (n=2 per path)".

21. **Nit** | §6.2 Actions table, row 4
Quote: "any | error, timeout, classifier model unresolvable (`stopReason !== \"stop\"`) | pass". "Classifier model unresolvable" is a different path from an error result: the unresolvable case is the `findOfType` guard returning `{ outcome: "unavailable" }` before any call exists, so it has no `stopReason` at all. The parenthetical invites an implementer to handle the lookup miss through the result check.
Fix: split into two rows — "error or timeout (`stopReason !== \"stop\"`)" and "classifier model not found by `findOfType` (no call made)".