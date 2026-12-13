# Goldfish Annotated Review Report

**Target:** `docs/superpowers/specs/2026-12-10-pi-classifier-taint-routing-design.md` (full file, lines 1-1366)
**Round:** 4 · **Reviewers:** design critic, zoom out, comprehension, structural, style — all five completed
**Detail:** `round4/consolidated_review_report.md` carries the full evidence, the reviewer-by-reviewer dedupe, and the verification of B1 and B2 against the shipped code.

Categories: `PROPOSE FIX` (critique valid, edit defined) · `CONTEST` (critique wrong, checkable evidence given) · `ESCALATE` (critique valid, evidence only the operator holds) · `DECLINE` (recorded, not fixed).

Counts: 5 Blockers · 30 Majors · ~40 Nits. Proposed fixes: 34. Contested severities: 2. Declined: the nit set, with 6 promoted.

---

## Blockers

### [1] `critic` — Severity: Blocker
* **Affected Scope:** §4 decision 5 (line 289), §6.4 (≈735-760) — `sops-routing-guard.ts:686-702`, `:910-912`
* **Discrepancy Description:** `dispatchedProvider` is stale across an operator `/model` switch and `tool_call` consults only `dispatchedProvider`. Clean session → `/model remote` (allowed, untainted) → gated read → gate reads the *previous* turn's provider, sees local, allows the read and records the taint → the next request carries the secret to the remote model. Decision 5 proves a dispatched model is *non-empty*, never *current*.
* **Rationale:** Verified directly. `:910-912` never consults `ctx.model`; `:686-702` walks only for the last assistant message; `:823-824` states the later-of rule for *other* surfaces and does not apply it here; `model_select` at `:945` reverts only when already tainted, and no later `model_select` fires. This is a live bypass in shipped code, not a spec-only gap.
* **AI Suggestion:** PROPOSE FIX (document) — plus a separate code commit
* **Justification:** The design must state which provider the gate trusts at `tool_call`. The later-of rule already exists in the file and in §6.4's own reasoning for `session_start`, so this is consistency, not new mechanism.
* **Proposed Edit:**
  * Location: decision 5, line 289, final sentence
  * Change: replace "a tool call cannot exist before the first assistant message, so the `tool_call` gate always has a dispatched model to read" with: "a tool call cannot exist before the first assistant message, so the gate always has *something* to read — which is non-emptiness, not currency. An operator `/model` switch on a clean session leaves the last assistant message naming the previous provider, so `tool_call` resolves the dispatched provider as **the later of the last `model_change` entry and the last assistant message**, the same rule §6.4 uses for `session_start`. Reading the stale value would admit a gated read on a session already pointed at a remote model."
  * Location: §6.4, the `dispatchedProvider` paragraph
  * Change: state the later-of rule once and name `tool_call` among its consumers.
  * Location: §10 assertions
  * Change: add assertion 25 — "local dispatch → `/model remote` while clean → gated read ⇒ the read is refused."
  * Out of scope here: the `sops-routing-guard.ts` change itself is its own commit with its own test.

### [2] `critic` — Severity: Blocker
* **Affected Scope:** §6.3 `route()` fallback (680-690), §7 rows 887-888, §9 bullet 10, G5 (95-98), G6 (99-105)
* **Discrepancy Description:** When the session's scope contains no local chat provider, the tainted branch's `chosen` is empty, "none resolves" fires, and the router returns the previously dispatched model — which is remote. G5 and G6 are both false in that configuration; `default.nix:117-129` makes it reachable for any host declaring no local provider.
* **Rationale:** Verified. §7 covers "candidate has no credentials" and "no candidate **and** no previous"; the leaky middle is in neither row, and §9 bullet 10 covers only the narrower case where the previous dispatch is among `chosen`.
* **AI Suggestion:** PROPOSE FIX
* **Justification:** A goal stated as "never exceeds the scope" is worth nothing if the fallback exceeds it. The Nix precondition is cheaper than a runtime branch and is provable at eval time.
* **Proposed Edit:**
  * Location: §6.1, the `enabledModels` filter (466-475)
  * Change: add — "`route/auto` is emitted into `enabledModels` only when the derived provider set contains at least one local chat provider. A host with no local provider gets no virtual model, so the tainted branch can never be entered with an empty `chosen`."
  * Location: §6.3, line 682-684
  * Change: after the `chosen = locals` branch add — "If `chosen` is empty while tainted, this is a misconfiguration, not a fallback: refuse the dispatch and notify. Returning the previous model here would dispatch remote while tainted, which is the state G6 exists to make unreachable."
  * Location: §7, after row 887
  * Change: add row "tainted, session scope has no local chat provider | cannot happen under §6.1's emission precondition; if it does, refuse the dispatch and notify — never re-dispatch a previous remote".
  * Location: §10 assertion 5
  * Change: re-scope so it fails on the empty-locals configuration.

### [3] `comprehension`, `zoom_out`, `critic` — Severity: Blocker
* **Affected Scope:** §6.1 (412-414, 440-465), §7 line 878
* **Discrepancy Description:** The enable predicate is stated three ways. §6.1:458 says the detector registers when `providers.typesafe` is present **and** `pi.classifier.apiKey` is a non-empty string — unimplementable, since the extension cannot see a Nix option at load. §7:878 says "there is no half-configured state", while §6.1:446 promises a §7 row for exactly that state and none exists. The shipped detector registers on presence alone.
* **Rationale:** Verified verbatim at both cited lines. `default.nix:380-386` additionally records that a host overriding only `baseUrl` through `extraProviders` silently drops the emitted key.
* **AI Suggestion:** PROPOSE FIX
* **Justification:** The three statements cannot be reconciled by choosing a reading; two of them are false about the code.
* **Proposed Edit:**
  * Location: §6.1 lines 458-459
  * Change: "the detector registers when `providers.typesafe` is present in `models.json` — presence only, because that is the only thing observable at extension load. The key is not part of the predicate and cannot be."
  * Location: §7 line 878
  * Change: replace the "no half-configured state" row with: "`providers.typesafe` present with no resolvable key | the detector registers, every hit takes the fail-open `unavailable` path with one notify per session, and the announce cannot distinguish this from an opted-out host. Reachable via `pi.extraProviders.typesafe`, and via `extraProviders.typesafe` overriding only `baseUrl` — the merge is shallow and drops the emitted key."

### [4] `comprehension`, `style`, `structural`, `zoom_out`, `critic` — Severity: Blocker
* **Affected Scope:** §9 bullet 10, lines 1032-1039
* **Discrepancy Description:** "…rather than surfacing an error. **was already dispatched.** **Accepted**: …" — an orphan fragment mid-bullet, and the bolded condition that got tangled with it is the security-relevant claim.
* **Rationale:** Verified verbatim. Three reviewers could not reconstruct the sentence; comprehension rated it a Blocker precisely because the accepted limit cannot be verified as written.
* **AI Suggestion:** PROPOSE FIX
* **Justification:** In an accepted-limits list, precision is the entire function of the section.
* **Proposed Edit:**
  * Location: §9 bullet 10, lines 1032-1035
  * Change: "**A tainted session whose previously dispatched model is also in `chosen` keeps that dispatch, with withholding,** rather than erroring: the fallback re-dispatches the model that was already dispatched. **Accepted**: …" and delete the fragment `was already dispatched.`

### [5] `style`, `zoom_out` — Severity: Blocker
* **Affected Scope:** §3 lines 221-226 vs §6.4 line 828, §11 line 1258
* **Discrepancy Description:** Two mutually exclusive specifications of the `sessionTaint` memo watermark. §3: "the watermark tracks those and nothing else: a new `toolCall` cannot change the answer". §6.4: "The watermark must cover **message** entries as well as routing entries, or a new `toolCall` shape match is invisible to the cache and the answer goes stale-clean." The document's key name `(leafId, lastFoldedEntryId)` matches neither, nor the code (`{leaf, index, lastId}` at `:232`).
* **Rationale:** The failure mode is a stale-clean answer that un-gates the guard, so this is not a naming nit. §3 is the reading consistent with the section's own decision (line 196) and assertion 22; §6.4's sentence is a leftover from the revision where the hot fold replayed shapes.
* **AI Suggestion:** PROPOSE FIX
* **Justification:** One canonical statement, aligned to the tested code.
* **Proposed Edit:**
  * Location: §6.4 line 828
  * Change: delete the "must cover message entries as well" sentence.
  * Location: §3 line 223-226
  * Change: state the key once, in the code's form — memo on `{leaf, index, lastId}` — and note that because the live fold reads only the three routing customTypes, a new `toolCall` cannot change the answer.
  * Location: §11 line 1258
  * Change: align the key name to the same form.

---

## Majors

### The document versus the tree

**[6] `comprehension`, `structural`, `zoom_out` — Major.** §6.4's "today" baseline names `sessionTaintedWithSecrets`, which has 0 occurrences in the guard; §5a assigns `dispatchedProvider` to phase 2 while both shipped files use it; §11 says the `.sh` "must be added" when `.sh:16-18` exports three paths; §11 promises "the withheld-result behaviour" in `AGENTS.md`, which has 0 occurrences of "withheld". Nothing marks landed versus pending.
*AI Suggestion:* PROPOSE FIX. *Edit:* add a `Status` column to §11 (`landed` / `phase 2` / `deferred`); re-tense §6.4 and §6.5 to the past with the branch named; state in §5a which phase-1 steps are already in the tree, and re-cut phase 2 as §6.3 + the routable `model_select` branch + `route/auto` emission.

**[7] `zoom_out` — Major.** The document transcribes its own implementation (full TS body, router pseudocode to `?? request.thinkingLevel`, export signatures) and has drifted in six places — findings 12, 13, 9, 5, 10 and the missing `answer?.type === "bool"` guard.
*AI Suggestion:* PROPOSE FIX. *Edit:* keep interfaces, data flow, invariants and the failure matrix; delete the transcribed bodies and cite `secret-routing.ts` line ranges. Where a transcription exists because it is load-bearing (the `stopReason` guard, budget-before-slice order), keep the invariant as prose. This is the structural fix behind finding 6.

**[8] `comprehension`, `zoom_out` — Major.** §6.3 says the filter and auth probe are "one shared function … called by the router **and by `compaction-summarizer.ts`**"; §11 says that file is "not modified, and that is load-bearing". The summarizer's ordering helpers are module-private.
*AI Suggestion:* PROPOSE FIX. *Edit:* drop the sharing claim; state the router's interface (candidates from `ctx.scopedModels` ∩ registry chat models, minus the router's own provider) and cite the summarizer as the *precedent* for the credential-probe pattern, not as a caller.

**[9] `comprehension`, `zoom_out`, `critic` — Major.** The ledger append — decision 4's single carrier of a security-relevant fact — has no §7 row and no actions row. The shipped code has a three-way rule (`secret-routing.ts:560-575`, `:586-640`) that exists only in code.
*AI Suggestion:* PROPOSE FIX. *Edit:* add §7 rows "taint append fails, local dispatch | withhold — the ledger could not record what we know" and "taint append fails, remote dispatch | withhold"; add the matching actions rows; state in decision 4 that a failed append is treated as a taint, not as a no-op.

**[10] `comprehension`, `zoom_out` — Major.** §6.2's scan-entry schema omits `veto` and `hits`, both written by the code and both required by §9 bullet 18's accepted trade.
*AI Suggestion:* PROPOSE FIX. *Edit:* complete the field list — `tool`, `bytes`, `ms`, `hit|none`, `hits`, `veto` — and note the log is the measurement phase 2 is gated on, so its schema belongs in the spec in full.

**[11] `comprehension` — Major.** The hit/window budget is stated in two units: decision 16 says 8 **windows** after merging; the code and assertion 12 test 8 **hits** before merging. Opposite outcomes for nine hits merging to three windows.
*AI Suggestion:* PROPOSE FIX. *Edit:* pick "hits" everywhere (the code's unit), reword decision 16 and §8, and note merged windows are then necessarily ≤ the cap.

**[12] `zoom_out` — Major.** §6.2's worked `classify()` call — the one place the document claims to be executable — puts `timeoutMs`/`maxRetries`/`signal` inside the request object; the shipped call passes them as a third `options` argument (`:436`) and the harness stub is `classify: async (m, context, options)`. The doc also omits the `answer?.type === "bool"` guard.
*AI Suggestion:* PROPOSE FIX. *Edit:* move the three options to a third argument and add the type guard, matching `secret-routing.ts:416-440`. Highest-value line-level correction in the document: a copy-implementer gets silently-ignored timeouts and retries.

**[13] `zoom_out` — Major.** §6.2 says the per-turn counter resets "when a user message is sent"; the code resets on `input` **and** `agent_start` (`:487-493`), because pi skips `input` for extension-command runs. §11's harness list omits `agent_start`.
*AI Suggestion:* PROPOSE FIX. *Edit:* name both reset points and the extension-command case; add `agent_start` to §11's harness list.

**[14] `critic`, `style` — Major.** The memo key is a content hash only — no classifier id/version, instruction text, or `CONFIDENCE` — so a swap behind the `jev-latest` alias leaves every earlier verdict cached. Supporting evidence is four identical responses to one input.
*AI Suggestion:* PROPOSE FIX. *Edit:* decision 18 — key = `hash(windows ‖ classifier id ‖ instruction+criteria text ‖ CONFIDENCE)`; replace the four-call spot check with a determinism probe over ≥50 varied inputs including one across a model swap.

**[15] `structural`, `zoom_out`, `critic`, `style` — Major.** P3, P5 and P7 have no recorded results, yet §9 bullet 7 states in the indicative that the endpoint "logs no request bodies (probe P7)" — the sole mitigation for the design's only new egress.
*AI Suggestion:* PROPOSE FIX, with operator action. *Edit:* mark P3/P5/P7 `not yet run; blocks <claim>` in the results block, and rewrite §9 bullet 7 conditionally ("P7 must confirm before phase 1 is trusted on a host off the LAN"). Running the three probes is operator work and cannot be done from the document.

**[16] `critic`, `style` — Major.** P4 is declared closed and left open in the same paragraph, and the plan's gate is "P4 before S6".
*AI Suggestion:* PROPOSE FIX. *Edit:* split into P4a (merge semantics — closed by the source read) and P4b (live replacement in a real process — open, blocking S6); delete "there is no remaining question".

**[17] `comprehension`, `structural`, `zoom_out` — Major.** Three line citations into repo files no longer resolve (`default.nix:331`→338, `default.nix:995-1013`→~1044-1057, `sops-routing-guard.ts:214-232`→~256-270).
*AI Suggestion:* PROPOSE FIX. *Edit:* replace line numbers with symbol anchors (`pi.publicApiKey` block, `_pi_extension_names` loop, the `EXPORT CONTRACT` comment) in files this change is actively editing.

**[18] `comprehension`, `structural`, `zoom_out`, `style` — Major.** Header "Updated: 2026-12-11 / reviewed twice" contradicts §10's 2026-12-12 evidence and §12's completed round-3 pass.
*AI Suggestion:* PROPOSE FIX. *Edit:* bump `Updated`, restate `Status` with the round count and the report directories (`round2/`, `round3/`, `round4/`).

**[19] `structural`, `style` — Major.** §12 tells the reader to read "Fixed" as "fixed in the round-3 revision" "where the disposition says so" — no disposition says so; rounds 2 and 3 have no disposition tables, so round-3 closure is unverifiable in-document.
*AI Suggestion:* PROPOSE FIX. *Edit:* either add round-2 and round-3 disposition tables in the same three-column shape plus a `Round` column on round 1's, or retitle §12 to say only round 1 is tabulated and drop the line-4 promise. Note zoom_out separately recommends moving all disposition tables to this review directory and leaving one status line in §12; that is the better long-term shape and is offered as the alternative.

**[20] `zoom_out`, `style` — Major.** G6's entire enforcement content is a `session_start` warning specified nowhere else — no component section, no assertion, no plan step — while §9 bullet 5 and §12 item 1 still say "nothing warns".
*AI Suggestion:* PROPOSE FIX. *Edit:* specify it — the guard owns it (it already reads `models.json` at `session_start`), it compares the resolved scope's providers against `piZdrRemoteModels`, it fires once, and it gets an assertion; then fix §9 bullet 5 and §12 item 1. Or delete the clause from G6 and let bullet 5 stand. Cheapest item in the document; needs no router.

**[21] `comprehension`, `style` — Major.** §6.4's argument for the two-arm derivation rests on labels C2, C3, C5 defined nowhere in the document or the plan.
*AI Suggestion:* PROPOSE FIX. *Edit:* spell the three constraints out inline and drop the labels.

**[22] `critic` — Major.** G3 and G4 are stated with a quantifier the mechanism cannot deliver ("actually contains", "prevented") while the document calls the prefilter "the recall bottleneck" and makes the gate a no-op when jev is down.
*AI Suggestion:* PROPOSE FIX. *Edit:* restate both as "content the prefilter flags and the classifier confirms". A goal nobody can falsify is worse than a narrower honest one.

**[23] `critic` — Major.** The published 79.6% is measured on hand-written natural-language questions; the shipped call sends up to eight ±512 B byte windows under an instruction-plus-`criteria` prompt. Prompt-form transfer is not disclaimed — and the `false` criterion is a negation, on a model whose negative-phrasing weakness the document itself cites.
*AI Suggestion:* PROPOSE FIX. *Edit:* add the prompt-form caveat beside the figure, rephrase the `false` criterion positively, and make "does the published figure hold under the shipped prompt shape" an explicit row of the §12 item 2 sample.

**[24] `critic` — Major.** The classifier's input is attacker-controlled tool output and its output has policy effect. The document cites DynaBench 74.0% on agent-instruction questions and never connects them. A hostile repo that drives the verdict to "not secret" defeats G3/G4 for its own content; §2a explicitly disclaims prompt-injection detection, and the phase-2 sample as specified cannot detect this.
*AI Suggestion:* PROPOSE FIX. *Edit:* add a §9 bullet naming the adjudicator as an injection surface, and require adversarial rows — instruction-shaped files crafted to suppress the verdict — in the §12 item 2 labelled sample.

**[25] `critic` — Major.** The heal condition ("conservative arm tainted and the branch carries neither a taint nor a clear") permanently disables healing after any single clear, so a pre-change transcript the operator once cleared keeps an unhealed shape match with no taint entry and therefore ungated live readers on every later resume.
*AI Suggestion:* PROPOSE FIX. *Edit:* heal when the last routing entry of either kind predates the shape match being healed, or heal on "no `taint` entry" and let a later clear override in fold order. Add to assertion 23 the case "clear, then a resume whose branch still carries an unhealed shape match".

**[26] `critic` — Major.** §9 bullet 18's mitigation cannot measure its own risk: a vetoed result returns before hit evaluation, so the log records `veto` and discards whether co-resident hits existed. It reads "no evidence of a problem" at any true rate.
*AI Suggestion:* PROPOSE FIX. *Edit:* on a vetoed result, still compute and log the suppressed hit list (signal names and count; no adjudication, no taint). One field, and the accepted risk becomes measurable in phase 1.

**[27] `critic`, `style` — Major.** The 12.7% figure that justifies the classifier is measured on tracked files, but the prefilter runs on tool results; `bash` and `grep` output has a different false-positive base rate and a materially higher true-positive rate. The premise "committed therefore non-secret" is a judgment, not a consequence.
*AI Suggestion:* PROPOSE FIX. *Edit:* keep the number, narrow the claim to "one file read in eight", state the false-positive premise as the operator's disclosure judgment, and require a per-tool hit and false-positive breakdown from phase 1's scan log as an input to §12 item 2. `CONFIDENCE` set on an aggregate rate is tuned to the wrong population.

**[28] `critic` — Major.** The cost caps are silently correctness caps: on a remote dispatch every budget-exceeded taint is automatically a withholding, so `MAX_WINDOWS`/`MAX_PER_TURN` convert load into false positives. Presented only as latency control.
*AI Suggestion:* PROPOSE FIX. *Edit:* decouple — a budget-exceeded result taints (safe, monotonic) but does not withhold unless some window in it was adjudicated `secret`; that keeps decision 17 and removes the load-driven false positive. If withholding on budget is kept, add a §9 bullet with the expected withholding rate at the observed per-turn result distribution.

**[29] `critic`, `style` — Major.** §9 bullet 13's trigger is the wrong statistic: "keep 1500 while the logged p95 stays under ~0.75 s" can read green while the tail crosses 1.5 s routinely.
*AI Suggestion:* PROPOSE FIX. *Edit:* trigger on `timeouts / gated results with a hit` over a rolling window with a stated threshold (e.g. >1%), report p50/p95/p99 of adjudication duration, and run P6 from the position laptops actually use.

**[30] `critic`, `zoom_out` — Major.** The Alternatives Rule is not met for the two strongest alternatives: "two pi profiles" is called "still the strongest option in principle" and never evaluated as a competitor; in-process adjudication is absent from §8 and explicitly unmeasured. Both would delete the §9 bullet 7 egress and the whole WAN-latency class. §8 also omits the simplest middle option: detector plus a guard-initiated switch on fresh taint, using the `pi.setModel` path the guard already has.
*AI Suggestion:* PROPOSE FIX. *Edit:* move in-process adjudication from §12 item 5 into §8 with its concrete trade-off (runtime artifact size per host, version drift against titan, laptop CPU latency) and a measurement plan; give two-profiles a real cost statement or restate it as a deferred fallback with a trigger; add the "detector + guard-initiated switch" row, which delivers G5's substance with machinery that exists.

**[31] `critic` — Major.** There are no success metrics. Every constant is provisional, the labelled sample is deferred, and phase 2's gate is "the operator has read the logged scans".
*AI Suggestion:* PROPOSE FIX. *Edit:* add a short §2b with measurable phase-1 acceptance criteria (withholding false-positive rate, timeout rate, added turn latency, veto rate) and an explicit phase-2 go/no-go, each tied to a field the scan log already writes. zoom_out's companion point: state what in the scan log would *cancel* phase 2, not merely defer it.

**[32] `zoom_out` — Major.** The `context_with_system` re-scan defends against a second `tool_result` handler that §9 bullet 17 admits has no instance — while the repo installs `npm:pi-secret-guard@1.2.15` (`default.nix:222`), a third-party secret-handling extension the document never mentions anywhere.
*AI Suggestion:* PROPOSE FIX, with operator decision attached. *Edit:* name the package in §9 bullet 9 and check whether it replaces `tool_result` content; if it does not, delete the re-scan mechanism and keep the ordering hazard as an accepted limit; if it does, the re-scan is justified and the bullet's premise is finally evidenced. Verified that the package is installed; whether it touches `tool_result` requires inspecting the package, which is operator work.

**[33] `zoom_out` — Major.** `MAX_CONCURRENT = 4` is a hand-rolled semaphore against an endpoint that has not complained, and by the document's own arithmetic makes the worst case slower (~4.5 s instead of ~1.5 s).
*AI Suggestion:* PROPOSE FIX. *Edit:* drop it until the scan log shows the endpoint objecting, or state its real justification (endpoint courtesy, not client latency) so the next reader does not tune it the wrong way.

**[34] `critic` — Major.** The classifier's determinism is inferred from four identical responses to one input, and INT8 OpenVINO across thread counts is exactly where per-input variation would appear.
*AI Suggestion:* PROPOSE FIX. *Edit:* calibrate the claim to "bit-identical across four calls on this engine" and state the memo-key soundness argument separately (see finding 14).

**[35] `comprehension`, `structural`, `style` — Major.** §7 has two subsumed row pairs, and one cell contradicts itself inside one row ("nothing else can tell" then "warned once at `session_start`").
*AI Suggestion:* PROPOSE FIX. *Edit:* merge "`models.json` unreadable at load" with "`models.json` unreadable"; merge the two no-candidate rows; resolve the self-contradicting clause.

**[36] `comprehension`, `structural`, `zoom_out`, `style` — Major.** One round-trip measurement is stated four times with three framings, and §6.2 justifies the same constant as "~3.6x headroom" from a different denominator than §9/§10's "2.5-2.7x" without saying they measure different hosts.
*AI Suggestion:* PROPOSE FIX. *Edit:* keep the measurement once, in §10 P6, with its host class; have §1, §6.2 and §9 bullet 13 cite it.

**[37] `style` — Major.** "The one loosening direction" is claimed twice, for two different things (line 188 and line 979); "load-bearing" is used as a superlative twice (120, 1260).
*AI Suggestion:* PROPOSE FIX. *Edit:* drop the superlatives and name each constraint plainly.

**[38] `style` — Major.** One referent, six names: "router allowlist", "the session's resolved scope", `ctx.scopedModels`, "the scope", "the policy", "candidate set". Round-1 B6 recorded this as fixed.
*AI Suggestion:* PROPOSE FIX. *Edit:* one term for the authority, one for the derived candidate list, applied throughout.

**[39] `style` — Major.** Stale paragraphs describing state the design removes: §6.4:813 `taintedFromModel` (deleted per §11), §6.5:867 "the router calls the guard's getters" (decision 4 rejects getters under jiti), §5a:380 "one derivation over two" vs §6.4:831 "Two arms, not one derivation".
*AI Suggestion:* PROPOSE FIX. *Edit:* rewrite 813 in terms of `data.from`; 867 as "the router calls the derivation"; pick one phrasing for the arms decision and use it in both places.

**[40] `comprehension`, `structural`, `style` — Major.** §10's "no assertion may touch the network; the suite already enforces" has no object and names no mechanism, and whether CI placement is in scope is left undecided.
*AI Suggestion:* PROPOSE FIX. *Edit:* name the mechanism (the harness stubs `modelRegistry.classify`) and state whether CI placement is in or out of scope.

**[41] `style` — Major.** §6.3:745-747 has no parseable subject-complement relation.
*AI Suggestion:* PROPOSE FIX. *Edit:* "In phase 1 both surfaces are correct only because no virtual model is registered; the router's own step must land this change in the same commit."

**[42] `zoom_out`, `style` — Major.** §6.2 shows the phase-2 placeholder containing `/route-pin local`, which §5a says phase 1 ships without — and the guard's `tool_call` advice already carries a `route` branch (`:934`) teaching a command that does not exist yet.
*AI Suggestion:* PROPOSE FIX. *Edit:* show the phase-1 string with the phase-2 sentence marked as such; note in §11 that the guard's `route` branch landed early and is unreachable until the router lands.

**[43] `zoom_out` — Major.** §6.1's options table has `type`/`default` columns for a freeform attrset with no declared options; the "default" column is a small lie, and `default.nix:369-370` says the default lives at the use site for exactly that reason.
*AI Suggestion:* PROPOSE FIX. *Edit:* rename the columns to "attribute | form | value if unset", or add one line saying these are freeform attributes.

**[44] `structural` — Major.** §10 probe results cover P1, P2, P4, P6 only, while P3, P5 and P7 are load-bearing elsewhere.
*AI Suggestion:* PROPOSE FIX — same edit as finding 15; recorded separately because structural scoped it as the probe table rather than as the accepted-risk claim.

**[45] `structural` — Major.** §11 line 1258 is a single ~700-character table cell with nine semicolon-separated changes; the table stops being scannable.
*AI Suggestion:* PROPOSE FIX. *Edit:* move that row's content to a bulleted sub-list under the table.

**[46] `structural` — Major.** §12's opening promises "§12 records what each round changed" while tabulating only round 1.
*AI Suggestion:* PROPOSE FIX — same edit as finding 19.

**[47] `style` — Major.** §8:919 "still the fallback if this proves phase 1's measured friction proves unacceptable" — two finite verbs, no object.
*AI Suggestion:* PROPOSE FIX (severity contested — see below). *Edit:* "still the fallback if phase 1's measured friction proves unacceptable."

**[48] `style` — Major.** §10:1128 orphan fragment and the undecided CI question; §6.2:593 `covers the cap.` orphan.
*AI Suggestion:* PROPOSE FIX (severity contested — see below). *Edit:* restore both sentences; `covers the cap.` is deleted or folded into the preceding sentence.

---

## Nits — DECLINE as a set

Recorded in `round4/consolidated_review_report.md`, grouped as fragments-and-lists, undefined references, prose, and small design gaps. Not fixed this round: the blocker and major set is larger than one revision can carry, which is the same judgement round 3 made about structural and style.

Six are promoted because they are one-line corrections to normative text:

* `12a.` is not a CommonMark list marker — it terminates the assertion list and restarts numbering at 13 (`struct-4-9`, `style-4-38`). PROPOSE FIX: renumber to 25.
* Assertion 12a's justification cites round history instead of decision 17 (`struct-4-10`). PROPOSE FIX: cite decision 17.
* "the suite already enforces" has no object (`compr-4-13`, `struct-4-15`). Folded into finding 40.
* The withheld-result placeholder is a fixed, model-facing string a hostile file can reproduce verbatim; a per-session nonce makes it non-forgeable (`critic-4-20`). PROPOSE FIX: add the nonce.
* `thinkingLevels` is the union of the **local** candidates' levels while the clean path dispatches remotes (`critic-4-22`). PROPOSE FIX: state the mismatch handling.
* The credential-resolve probe is cached per session with no invalidation policy (`critic-4-21`). PROPOSE FIX: state the policy — cache for the session, retry on dispatch failure.

---

## Contested severities

* `style-4-2` rated the `covers the cap.` fragment a Blocker. **Contested:** three other reviewers rated the same fragment Nit or Major; it is an edit remnant in a non-normative paragraph. Recorded as Major.
* `style-4-4` rated §8:919's unparseable conditional a Blocker. **Contested:** a broken sentence in an alternatives row, with no downstream claim depending on it. Recorded as Major.

`compr-4-2` / `style-4-3` (B4) is kept at Blocker despite three reviewers rating it Major or Nit, because the mangled clause is the condition of an accepted security risk and cannot be verified as written.

---

## Resolution gate

`goldfish_review_report.md` is written to the review directory. Choose how to proceed:

* **Comment directly on the file** — review it in chat or in the editor and mark items to approve, reject or contest.
* **Auto accept** — reply `auto accept` to batch-apply every `PROPOSE FIX` (contested, escalated and declined items bypassed).
* **Continue to next phase** — reply `continue` or `no changes` to proceed without applying fixes.
* **Interactive breakdown** — reply `interactive breakdown` for an item-by-item walkthrough with the reasoning behind each edit before deciding.
* **Anything else** — a custom instruction, a question, or an out-of-band request.

Two items are not document edits and need you regardless of which option you pick: **B1's code change** in `sops-routing-guard.ts` (the stale-provider bypass is live on the branch), and **running P3/P5/P7** — P7 is the sole mitigation for the design's only new egress and it has never been run.
