**Lens:** architecture and decision soundness (do the mechanisms achieve G1–G6; fail-direction at each gate; phase-1/phase-2 coherence; classifier-as-precision-layer premise).

**Read:** the full target, `2026-12-10-pi-classifier-taint-routing-design.md` lines 1–1620.

**Verified against code:** `sops-routing-guard.ts` (lines 205–305, 680–800, plus targeted greps), `secret-routing.ts` (imports, enable signal, verdict/handler sites), `default.nix` (enabledModels derivation 117–126, typesafe block 354–387, `piExtensionNames` 748–754), `scripts/pi-secret-guard-tests.sh` (16–18, 159), `scripts/pi-secret-guard-tests.mjs` (133–300, 1282–1301, 2279–2290).

---

**1. Blocker | §3 "dispatched model", §5a, §6.4, §10 assertions 8/25/26, §11 (guard row) — the central round-4 B1 fix is not in the code the document says it is in.**

The document states the rule three times as settled and landed: decision 5 ("`tool_call` therefore resolves the dispatched provider as **the later of the last `model_change` entry and the last assistant message** — the rule §6.4 already uses for `session_start` — and assertion 25 pins it"); §6.4 ("`dispatchedProvider(ctx)` … from **the later of the last `model_change` entry and the last assistant message** on the branch"); §5a ("phase 1 has landed … the guard already carries the two-armed derivation, `dispatchedProvider` …").

The shipped `dispatchedProvider` (`sops-routing-guard.ts:686-702`) walks `getBranch()` backwards and returns **the last assistant message with string `provider` and `model`. There is no `model_change` term anywhere in the file** — `grep model_change` matches only two comments (`:824`, `:883`), never code. So the shipped helper is exactly the "bare assistant message" rule that §12 B1 says was replaced, and §12's own sentence concedes it ("the shipped code has the weaker one") while §5a and §11 simultaneously claim it landed.

Consequence, not just wording: the failure decision 5 exists to prevent is live. Clean session → operator `/model remote` → gated read: no new assistant message exists since the switch, `dispatchedProvider` returns the previous **local** provider, `tool_call` treats the session as local, the read is allowed, and the content goes out on the next request. Assertions 8, 25 and 26 are written against the correct rule and **cannot pass against the tree**.

Fix: either land the `model_change` term (read both, compare by entry index/timestamp, return the later) before §5a's "landed" claim stands, or mark it explicitly pending. Concretely, in §5a item 1 replace "the guard already carries … `dispatchedProvider`" with "`dispatchedProvider` exists but implements only the assistant-message half; the `model_change` term is an open phase-1 item, and assertions 8/25/26 are red until it lands", and add that item to §11's guard row.

**2. Blocker | §3 heal condition, §6.4, §7 row "resumed pre-change transcript…", §12 B5 — the one-time heal is still the presence test that round 4 rejected.**

§3: "The condition is about **ordering**, not presence … Assertion 23 covers both cases." §6.4 repeats it and explains why presence fails. §12 B5 records it as fixed.

The shipped code is the rejected version: `hasRoutingEntry(ctx)` (`sops-routing-guard.ts:793-812`) is `branch.some(entry => customType === TAINT || CLEAR)`, and `session_start` heals only `if (!hasRoutingEntry(ctx))` (`:866-868`). A pre-change transcript that was cleared once carries a `clear` forever, so the heal never fires for it — the precise state §6.4 says the ordering rule was written for.

Compounding: assertion 23 as written tests "no routing entry" and "a branch that already carries a clear gains none" — it never tests the ordering case (clear **older** than the shape match must still heal). So §3's "Assertion 23 covers both cases" is false, and the fix is unasserted as well as unimplemented.

Fix: implement the ordering test (last routing entry of either kind, by index, vs. the shape-match index) and extend assertion 23 with the third case: "a branch whose only routing entry is a `clear` **older** than the shape match gains exactly one taint entry".

**3. Blocker | §2b vs §6.2 scan/adjudicate schema — three of the five phase-1 acceptance criteria cannot be computed from the log the design specifies.**

§2b measures "Added latency: p95 of adjudicated results ≤ 1.0 s" **from `ms` on adjudicated scans**. But §6.2 defines the scan entry as "`tool`, `bytes`, `ms` (prefilter only), `hit|none` … `hits` … `veto`", and the adjudication entry as carrying only "its probability, verdict and window count". So `ms` is explicitly prefilter time; nothing in either entry records adjudication wall time, and nothing records a **timeout cause** — yet §2b's second row requires "`outcome: "unavailable"` with a timeout cause", and `outcome` is the pseudocode's return field (`secret-routing.ts:155`), not a logged field. The timeout-rate criterion, the latency criterion and the veto-rate criterion each reference a field the specified schema does not have. Phase 2's build-or-cancel gate is gated on this same log.

Fix: add to the adjudicate entry `ms` (adjudication wall time), `cause: "timeout" | "error" | "no-model" | "unreachable"`, and `probability`; then restate §2b's rows against those field names. As written the phase gate is unfalsifiable, which is the property §2b opens by claiming to remove ("the phase gate is stated as numbers").

**4. Major | §11 harness row vs §5a — the harness inventory is false against the shipped file, and contradicts §5a in the same document.**

§11: "**None of the router seams exists today**: there is no `registerVirtualModel` capture, no fake `ctx.scopedModels`, and no `modelRegistry.classify` stub in the shipped file", and "**Two harness gaps this design depends on and does not close:** the fake `pi` has no `notify` capture, so no assertion can prove 'one notify per session'". §5a says the opposite: "the harness seams listed in §11 all exist."

The shipped `.mjs` has `registerVirtualModel` capture (`:248`), a `classify(model, context, options)` stub (`:199-201`), a recording `findOfType` (`:195-196`), `getBranch`/`getLeafId` (`:184-188`, `:1284-1285`), and a **notify capture** at `:205` and `:1301` (`ui: { notify: (message, level) => notes.push({ level, message }) }`). The `.sh` exports **three** paths (`:16-18`) and passes all three (`:159`), while §11 says it "exports two extension paths (`GUARD`, `COMPACTION`) … so a third sibling must be added". §5a is right; §11 is stale text from before the landing and is now the passage an implementer will follow. Only the `ctx.scopedModels` claim survives.

Fix: rewrite the §11 harness row to the true remaining gaps — fake `ctx.scopedModels` (absent), and the `modelRegistry.find` truthy-for-any-name stub that makes assertion 17 unable to fail — and delete the notify-capture and two-path claims.

**5. Major | §9 bullet 10 (~line 1120) — round-4's B2 rewrite left this bullet self-contradictory and in conflict with §6.3.**

As shipped it reads: "A tainted session with a dispatched model keeps running with withholding rather than failing **when the previous dispatch is itself among `chosen`**: the fallback re-dispatches that model, with withholding intact, rather than surfacing an error. **was already dispatched.** **Accepted**: …". The orphan fragment is a botched splice, and the surviving text still describes the **pre-B2 uniform fallback** ("the fallback re-dispatches that model"), which §6.3 now forbids: on the tainted or pinned branch "there is no legal fallback to a previous model … that branch **refuses**". Two passages cannot both be true, and bullet 10 is the one a reader consults for "what does a tainted session do".

Fix: replace the bullet with: "A tainted session whose **local** candidate set resolves keeps running: `route()` picks a local candidate and withholding stays intact for anything already withheld. It does **not** re-dispatch a previous remote — §6.3's tainted branch refuses. The clean branch may return the previous model. Accepted."

**6. Major | §2b first row + §1/§8 arithmetic — the headline false-positive criterion does not measure false positives, and the document's own numbers imply a rate ~20× its threshold.**

The criterion is "≤ 5% of withheld results are followed by an operator `/secret-guard-clear` in the same session". That is a measure of operator *behaviour*, not of false-positive rate. §9 bullet 3 states that in phase 1 the hatch is "`/model` plus that clear" — so the dominant response to a false positive (switch model by hand) is invisible to the criterion, and the same action is separately defined as **phase 2's build trigger** ("the operator then switched model by hand inside the same session"). One behaviour is simultaneously the uncounted phase-1 FP signal and the counted phase-2 justification.

Worse, the design's own numbers predict the outcome: §1/§8 say the prefilter fires on 12.7% of tracked files and that "every one of those hits is a false positive by construction". A classifier at the published 79.6% on a population that is ~100% negative withholds ≈ 0.127 × 0.204 ≈ 2.6% of reads, of which the overwhelming majority are false positives — i.e. the FP **share** of withheld results is near 100%, not ≤5%, unless `CONFIDENCE = 0.8` buys far more specificity than 79.6% implies (unmeasured; §3 and §9 bullet 25 both disclaim transfer).

Fix: define the criterion as a rate over withheld results judged by sampling — "a labelled weekly sample of ≥ 20 withheld results is reviewed; FP share ≤ 5%" — and add a second criterion counting `/model` switches within N turns of a withhold. State the predicted FP share from the 12.7% figure so the threshold is checkable before phase 1 runs.

**7. Major | §3 (canonical memo statement) vs §6.4 export table — two incompatible memo keys, and a rationale that contradicts §3.**

§3 declares "This is the one canonical statement of the key": `{leaf, index, lastId}`. §6.4's `sessionTaint` row states the key as "Memoised **incrementally** on `(leafId, lastFoldedEntryId)`" — dropping `index` — and justifies it with "The watermark must cover **message** entries as well as routing entries, or a new `toolCall` shape match is invisible to the cache and the answer goes stale-clean." That rationale contradicts §3's "Because the live fold reads only the three routing customTypes, a new `toolCall` cannot change the answer", and contradicts §3's own "it does not replay request shapes". The shipped code resolves it the way §3 says, not the way §6.4 says: `taintMemo = { leaf, index, lastId }` with `index` counting **all** branch entries (`sops-routing-guard.ts:232`, `:735-765`).

Fix: make §6.4 cite §3's key verbatim and delete the toolCall-staleness sentence, replacing it with the actual reason `index` is over all entries (so a suffix fold cannot skip an unscanned entry).

**8. Major | §7 (two rows) and §6.4 — assertion citations point at the wrong assertions, including one that points at nothing.**

- §7 "resumed pre-change transcript, cleared once, then resumed again … **Assertion 21**". Assertion 21 is the per-turn budget assertion; the heal is 23.
- §7 "`route/auto` selected during phase 1 … **assertion 23** pins it so phase 2 cannot land the footer change without noticing". Assertion 23 is the heal. **No assertion in §10 covers "phase 1 reports a `route/auto` selection as REMOTE"** — the claim is unpinned, and §6.3's "Phase 2 must not let the footer guess" requirement has no test either.
- §6.4 "It landed with phase 1; **assertion 24** is what proves it" for the guard-as-writer / G2 property. Assertion 24 is `/route-pin` on a clean session; the property is assertion 19.

Fix: correct the three citations, and add a real assertion for the phase-1 footer behaviour under `route/auto` (and its phase-2 replacement), since §6.3 calls that "the first thing the router's own step has to land".

**9. Major | §6.4 export contract vs the exported `sessionTaint` — the contract the design leans on is violated by its own new export.**

§6.4 restates the file's contract: "an export must be a pure function of its arguments and the filesystem, never of module state", and decision 4 uses that contract to reject shared module state outright. But `sessionTaint` is exported and reads **and writes** module-level `taintMemo` (`sops-routing-guard.ts:232`, `:735-765`), and §6.4 lists it as an export with an incremental memo. Because pi loads each extension through its own jiti with `moduleCache: false` — decision 4's own premise — `secret-routing.ts:59` importing `sessionTaint` creates a **second guard module copy with its own memo**, so there are two independent caches of "one fact", which is precisely the multiplicity decision 4 was written to avoid. Correctness survives only because the key is content-derived; the document never says which instance's memo is authoritative, and the stated contract is simply false as written.

Fix: restate the contract as "the **result** must be a pure function of arguments and the filesystem; a memo is permitted only if its key is derived entirely from those inputs and a wrong hit cannot change the answer" — and state explicitly that the detector's import holds a separate memo copy, so the ledger, not the memo, is the shared truth.

**10. Major | §9 bullet 20 + §7 — a stated phase-1 requirement has no verification, and sustained degradation has no escalation path.**

§9 bullet 20 ends with "Accepted for phase 1 **with one requirement**: the classifier-unavailable notify and the status line must name each other, so the footer says 'remote, and the detector is not judging' rather than 'remote'." No assertion in §10 tests it, and §11's (false) claim that the harness cannot capture `notify` would have made it untestable anyway — the capture exists (`pi-secret-guard-tests.mjs:205`, `:1301`). Related: with `TIMEOUT_MS = 1500`, `MAX_CONCURRENT = 4` and `maxRetries: 0`, a degraded-but-alive endpoint makes every gated result wait 1.5 s and **pass**, with one notify per session; §9 bullet 13 accepts a ≤1% timeout rate but nothing detects or escalates a sustained outage, so coverage loss is silent for the whole session.

Fix: add an assertion (notify text and footer both name the other condition), and add a session-level circuit breaker to §6.2 — e.g. after N consecutive `unavailable` verdicts, stop adjudicating for the session, notify once with the count, and mark the footer degraded — rather than paying the deadline per result.

**11. Major | §5a vs §6.2/§6.4 vs §7 — phase 1 can print advice for a command that does not exist.**

§6.2 says the placeholder's `/route-pin` clause is phase-2 text "because no pin command exists until the router does", and notes the shipped guard's `tool_call` advice "already carries a `route`-provider branch pointing at the same command — it is **unreachable today**, since no virtual model is registered". §7 contradicts that by treating "`route/auto` selected during phase 1 (no router registered)" as a real, asserted state — and it is reachable: `pi.extraEnabledModels` or a `Ctrl+S` save can put `route/auto` in a scope (§9 bullet 5) even though Nix does not emit it. In that state the guard's refusal names `/route-pin local`, which no extension registers, so the operator is sent to a nonexistent command — the same class of dead-end §6.3 spends a paragraph preventing for the footer.

Fix: gate the route-aware `localHint()` branch on the router having registered (a presence check the detector already does for `typesafe`), or make phase 1's route branch name `/model` and `/secret-guard-clear`; and correct §6.2's "unreachable today" to "reachable via `pi.extraEnabledModels` / `Ctrl+S`".

**12. Nit | §6.4, §6.5 — line citations have drifted from the files they cite.**

§6.4 cites "the extension contract (`sops-routing-guard.ts:214-232`)"; the export-contract comment is at `:254-270` (`EXPORT CONTRACT (2/2)` at `:256`) — `:214-232` is the ledger `customType` constants and the memo declaration. §6.5 cites `default.nix:995-1013` for the undeclared-extension report and `default.nix:784-795` for the one-store-path rule; the retired/undeclared loop is at `:1026-1031` and the one-store-path comment at `:770`. Fix: re-cite, or cite by symbol name (`piRetiredExtensionNames`, `piExtensionStoreDir`) so the references stop rotting.

---

COUNTS: 3 Blocker, 8 Major, 1 Nit.