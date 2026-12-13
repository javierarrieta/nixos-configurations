# Round 5 — Consolidated Review Report

**Target:** `docs/superpowers/specs/2026-12-10-pi-classifier-taint-routing-design.md` (full file, lines 1-1620)
**Round:** 5 of a 5-round cap · **Reviewers:** design critic, zoom out, comprehension, structural, style — all five completed within budget
**Prior rounds:** not read by any reviewer (goldfish). The only prior-round context available to them was the document's own §12.

## Verdict

**Not clean. The cap is reached.** 7 Blockers, ~24 Majors, ~20 Nits after dedupe.

The shape of round 5 is different from every earlier round, and that shape is the finding.
Round 4's findings were about the document. Round 5's are, overwhelmingly, **about round 4's
resolution of them**:

- **Class A — fixed in prose, not in code, and now claimed as landed.** Round 4's B1
  (`dispatchedProvider`), B5 (the heal), decision 18 (the memo key) and the suppressed-hit
  logging were rewritten in the document, and §5a then said phase 1 "already carries" them.
  The shipped code implements none of the four. The document now cites assertions that
  cannot pass against the tree — which is the same defect round 4 filed as B4 ("the
  document describes the plan, not the tree"), re-introduced by the fix for it.
- **Class B — round 4's edits introduced new dangling references.** `taintForShape()` and
  "decision 19" name a function and a decision that do not exist. `local-models.ts` and
  `localChatModels()` name a file that does not exist. Adding assertions 25-32 silently
  collided with three existing citations of 21/23/24/26. One edit was lost mid-batch and
  left the orphan fragment `was already dispatched.` in §9 bullet 10.
- **Class C — genuinely new.** The §2b acceptance gate cannot be computed from the log the
  document specifies (all five reviewers, independently). G6's honesty warning has no
  implementation location and no assertion. The inbound classifier answer tag is
  unverified in a way that could make the detector silently never fire. "Local" on the two
  MacBooks is a public WAN route, which falsifies two safety claims. There is no rollback
  story and no kill path.

Convergence: 0 consecutive clean rounds; the loop cannot reach the two-clean-rounds
condition inside the cap.

## Independent verification performed for this consolidation

Every claim below marked *verified* was checked directly, not inherited from a reviewer.

| Claim | Result |
|---|---|
| `pi-secret-guard-tests.sh` exports three extension paths | **verified** — `:16-18` `GUARD`, `COMPACTION`, `SECRET_ROUTING`. §5a is right; §11's "exports two … a third must be added" is stale. **zoom_out finding 9 is wrong on this particular**; critic, comprehension and structural are right |
| `dispatchedProvider` implements the later-of rule | **false** — `sops-routing-guard.ts:686-703` walks the branch for the last assistant message only. `grep model_change` matches two comments (`:824`, `:883`) and no code |
| The one-time heal is an ordering test | **false** — `:866` is `if (!hasRoutingEntry(ctx))`, and `:784` is a presence test over taint-or-clear |
| The verdict memo key carries the classifier and prompt | **false** — `secret-routing.ts:289` "Verdict memo: payload hash -> isSecret" |
| Harness seams are missing (§11) | **false** — `registerVirtualModel` `:248`, `classify` `:199`, `findOfType` `:195`, `notify` `:205` and `:1301` all exist. Only the fake `ctx.scopedModels` is genuinely absent |
| `local-models.ts` / `localChatModels()` exist | **false** — the extensions directory holds exactly three files; the name appears nowhere in the tree |
| Decision 19 exists | **false** — the §4 table ends at row 18 |
| G6 cites assertion 26 for the scope-vs-ZDR warning | **verified, and wrong** — assertion 26 is the `model_select`/stale-assistant rule added in round 4. Nothing asserts the G6 warning |
| `was already dispatched.` orphan | **verified** — line 1186, from a round-4 edit batch that aborted |

## Blockers

### R5-B1 — the document's central round-4 fix is not in the code it says it is in
*design 1, comprehension 5, zoom_out 4 (partial)*

Decision 5, §3, §6.4, §5a and §11 all state that `dispatchedProvider` is the later of the
last `model_change` and the last assistant message, and that "assertion 25 pins it". The
shipped helper reads the assistant message only. The failure decision 5 exists to prevent
is live: clean session → `/model remote` → gated read resolves to the previous **local**
provider, the read is allowed, the content goes out on the next request. Assertions 8, 25
and 26 cannot pass against the tree.

§12 concedes "the shipped code has the weaker one" while §5a says it "already carries" it.
Those two sentences are in the same document.

**Fix, two parts, and they are not interchangeable:** (a) land the `model_change` term in
`sops-routing-guard.ts:686`; (b) until it lands, §5a must say so and assertions 8/25/26
must be marked red-and-pending rather than cited as proof.

### R5-B2 — the heal is still the presence test round 4 rejected, and assertion 23 enforces the rejected rule
*all five reviewers — the strongest convergence of any round*

§3, §6.4, §7 and §12-B5 specify an ordering test. `sops-routing-guard.ts:866` is
`if (!hasRoutingEntry(ctx))`. Assertion 23 says "a branch that already carries a clear
gains none" unconditionally — so the assertion suite would **pass the un-fixed code** and
fail the fix. A pre-change transcript cleared once stays ungated on every resume, which is
the G2 leak B5 was raised to close.

Compounding (comprehension 14): "older than the shape match" has no referent when the
conservative arm's trigger came from a recorded entry rather than a shape replay
(`guard:662-664`), and the two readings differ by whether every resume appends a duplicate
taint.

**Fix:** rewrite assertion 23 to the ordering semantics with both clear cases; add the
"only when the trigger came from a shape replay" clause; change §11's row to the ordering
wording; mark B5 in §12 as *specified, not implemented*.

### R5-B3 — three of the five §2b acceptance criteria cannot be computed from the log the document specifies
*all five reviewers*

§2b opens by claiming the gate is "stated as numbers the scan log already writes". It is
not:

- **latency** is measured from "`ms` on adjudicated scans", but §6.2 defines `ms` as
  *prefilter only* and the adjudication entry carries no duration
  (`secret-routing.ts:511-513` times `scanText` only). The gate would read green
  vacuously while the WAN round trip plus queue wait is recorded nowhere.
- **timeout rate** is measured from "`outcome: "unavailable"` with a timeout cause"; there
  is no `outcome` field on the logged entry and no cause field, so a timeout, a 5xx, an
  unresolvable model and a wrong-shaped answer collapse into one value. The throw path
  writes no entry at all.
- **false-positive rate** is "withheld results followed by a `/secret-guard-clear`".
  Nothing logs that a result was withheld; one clear covers every prior withhold; and the
  design's *recommended* response to a false positive is the pin, which writes no clear.
  An operator who does the recommended thing produces a zero in this metric.

Phase 2's build-or-cancel decision is gated on the same log, so the defect propagates.

**Fix:** add to the adjudication entry `ms` (adjudication wall time), `queueMs`,
`withheld: true`, the dispatched provider, and `cause: "timeout" | "error" | "no-model" |
"shape"`; then restate §2b's "Measured from" cells against those fields. Define the FP
criterion as a labelled sample of withheld results, not as a clear-follows-withhold ratio,
and state the predicted FP share from the document's own 12.7% figure so the threshold is
checkable before phase 1 runs.

### R5-B4 — `taintForShape()` and "decision 19" do not exist
*comprehension 1, structural 5, style 4*

§6.4: "`model_select` asks `taintForShape()` — the shape match plus the same ordering
test, not the plain fold (decision 19)." The decision table ends at 18; the function is
named in that one sentence, is not in §3, is not in the export table, and is not in §11.
It also contradicts §3 and decision 4, and the shipped `model_select` (`guard:948`), which
all use `sessionTaint`. As written it is unsafe: a shape-only predicate cannot see a
detector-recorded taint, so assertion 19's "either writer" half cannot pass.

**Fix:** delete the sentence's invention. `tool_call`, `updateStatus` and `model_select`
all ask `sessionTaint(ctx)`; there is no third predicate.

### R5-B5 — the router's shared filter and credential probe are specified in a file that does not exist
*comprehension 3, structural 10*

§6.3 puts them "beside `localChatModels()` in `local-models.ts`" and says "the router
already imports `local-models.ts`". There is no such file and no such function anywhere in
the tree, and §11 has no row for it — so under the document's own inventory discipline the
file would never be created, while the same paragraph forbids the alternative location.

**Fix:** declare `extensions/local-models.ts` as new in §11 with its two helpers and its
two importers, and change "already imports" to "will import" — or put the shared function
in `secret-routing.ts` and correct the import argument accordingly.

### R5-B6 — G6's honesty warning is cited to the wrong assertion, has no implementation location, and is contradicted twice
*zoom_out 3, structural 2, comprehension 8, style 2*

G6 says the guard notifies once when the scope names a non-ZDR remote, and that "it is
asserted (§10 assertion 26)". Assertion 26 is the round-4 `model_select` rule — the
citation collided with the block of assertions 25-32 added last round. Nothing asserts the
G6 warning; §6.4 and §11 never mention it; §9 bullet 5 says "nothing warns"; §12 item 1
says a non-ZDR remote "is not an error". The clause "what makes G6 honest rather than
merely worded" rests on a warning that is unspecified, unasserted and denied elsewhere.

**Fix:** add the warning to §6.4 (fires at `session_start`, once, names the provider) and
§11; add assertion 33 for it; amend §9 bullet 5 and §12 item 1 to distinguish "nothing
warns about the append itself" from "the scope-vs-ZDR notify exists".

### R5-B7 — the inbound classifier answer tag is unverified, and if it is `noul` the detector silently never fires
*comprehension 13, elevated to Blocker here*

The verdict guard tests `result.answers?.secret?.type !== "bool"`. The only evidence that
the real endpoint yields that shape is P2 — which ran against a loopback stub the operator
wrote, not the endpoint. P1, the only real call, was raw `curl` and shows
`{"type":"noul","noul":0.9076}`. The document quotes the transport's *outbound* mapping
(`bool` → `noul`) and never shows the inbound one. If the inbound answer arrives tagged
`noul`, every verdict returns `unavailable`, the gate never fires, and §7's fail-open row
makes that invisible. Separately, `default.nix:363`'s comment claims P2 confirmed this
"against the live endpoint", which contradicts §10's own description of P2 as a loopback
run.

**Fix:** add P1b — one `classify()` call against the real endpoint asserting
`answers.secret.type === "bool"` and a numeric probability — before any phase-1 threshold
is reasoned from; correct the `default.nix` comment to "against a loopback stub"; state in
§6.2 that the `type` test is the inbound, post-mapping tag.

## Majors (deduped)

1. **§11's harness row is false in four particulars** and contradicts §5a —
   `registerVirtualModel`, `classify`, `findOfType` and the `notify` capture all exist; the
   only real gap is the fake `ctx.scopedModels`. The row also claims assertion 17 cannot
   fail because `modelRegistry.find` is blanket-truthy; structural marked that
   under-evidenced and I could not confirm it either — verify before repeating it.
   *critic 4, comprehension 6, structural 7+8, style 8*
2. **§11's `.sh` row describes work already done** (three paths exist). *structural 9,
   style 7, comprehension 6.*
3. **§5 diagram vs §6.4: how many call sites move to `dispatchedProvider`.** Diagram says
   three, §6.4 says one, the code says one. *comprehension 4, style 5.*
4. **"the three live readers" names four different triples** across §3, §5, decision 4,
   §6.4 and §11. *style 5.*
5. **The memo key is stated with two arities under a claim that it is stated once.** §3
   declares `{leaf, index, lastId}` canonical; §6.4 and §11 restate it as a two-tuple,
   dropping the field that makes the fold incremental. The code uses three. *critic 7,
   comprehension 9, structural 11, style 6.*
6. **§6.4's memo rationale contradicts §3 twice** — it warns a new `toolCall` shape match
   would be invisible to the cache, which §3 forbids by construction (assertion 22 depends
   on that). *critic 7, comprehension 10.*
7. **§9 bullet 10 is self-contradictory and carries the orphan `was already dispatched.`**
   Its surviving text describes the pre-B2 uniform fallback that §6.3 now forbids.
   *critic 5, structural 18, style 14.*
8. **Three assertion citations point at unrelated assertions** — §7 heal row → 21 (is 23);
   §7 phase-1 footer row → 23 (is the heal; nothing covers the footer); §6.4 writer change
   → 24 (is 19). *critic 8, structural 3+4, style 3.*
9. **The memo key carries the alias, not the served model.** `findOfType(...)` returns
   `jev-latest`, which is unchanged by a swap behind the alias; the field that changes is
   `result.model` (P1 showed the endpoint echoing `jevos-v5`). Assertion 31 would pass
   while the real failure mode survives. *zoom_out 7 — the sharpest new finding of the
   round.*
10. **"Local" on the MacBooks is a public WAN route.** `llm01-halogen-public` is declared
    on both, so `/route-pin local` and the tainted branch send secret-bearing context over
    the public internet. §9 bullet 3's "nothing new leaves the host" and bullet 7's "a local
    session sends nothing anywhere" are false for two of five pi hosts. *zoom_out 5.*
11. **The Nix no-local-provider gate is vacuous.** Every provider in `piModels.providers`
    is local by the guard's own definition and `llm01-halogen` is declared unconditionally,
    so no host can produce the state assertion 29 guards. The reachable risk is finding 10.
    *zoom_out 6.*
12. **No kill path and no runtime breaker.** The only off is a Nix change plus a comin
    build-and-switch per host; the constants live inside a store path. One shared
    classifier behind one alias means a titan-side swap changes every verdict on every
    opted-in host at once. §9 bullet 20's stated requirement (footer and notify naming each
    other) has no assertion, and a degraded-but-alive endpoint costs 1.5 s per result and
    passes silently for the session. *zoom_out 8, critic 10.*
13. **No rollback story.** A comin health-gate rollback reverts the extension code;
    decision 4 made the ledger the truth and deleted the flag, so a session whose only
    carrier is a `secret-routing.taint` entry reads clean under the rolled-back guard. The
    heal is one-directional. *zoom_out 11.*
14. **Suppressed-hit logging is specified, asserted (32), and not implemented** —
    `secret-routing.ts:191` returns `hits: []` on a veto, so §9 bullet 18's trade cannot be
    measured from the log that shipped. *zoom_out 10.*
15. **§6.3's `registerVirtualModel` block is not parseable** — prose was spliced into the
    object literal, the call is never closed, and the field that names the route callback is
    never stated. `request.previous` / `failed` / `reason` have no stated source.
    *comprehension 12, style 11.*
16. **The thinking-level mapping does not exist.** The prose promises the returned level is
    the physical model's; the pseudocode returns `request.thinkingLevel` — a union-only
    level — on a fresh selection, and discards `scopedModels[].thinkingLevel` silently.
    *comprehension 11.*
17. **§2b's cancel branch cites `/route-pin local` as the surviving manual path** — but
    cancelling phase 2 cancels that command. Its second citation (§9 bullet 8 for
    latent-to-live) is also the wrong source. *structural 12.*
18. **§6.4's "new exports" paragraph is wrong three ways** — `refreshStatus` is named as
    both precedent and new; the sentence denies an export-contract comment that exists at
    `guard:254-270`; three of the four table rows are already shipped. *style 9, critic 9
    (the contract is also violated by `sessionTaint`'s module memo).*
19. **§9 bullet 20's requirement makes decision 11 and §7's "Identical to 2026-12-02
    behaviour" false.** *style 12.*
20. **§1 vs §8: the 12.7% is stated as a contingent judgment in one place and "by
    construction" in the other.** *style 13.*
21. **§6.1's `route/auto` emission uses `lib.optionalAttrs` on a list** — it must be
    `lib.optionals cond [ "route/auto" ]`. *zoom_out 13.*
22. **Phase 1 can print advice for a command that does not exist.** §6.2 calls the
    `route`-provider hint branch "unreachable today"; §7 treats `route/auto`-in-phase-1 as a
    real state, and `pi.extraEnabledModels` or a `Ctrl+S` save can produce it. *critic 11.*
23. **§12 says "five passes each" and enumerates six**, and omits `round3/` from the report
    locations. *style 18.*
24. **`compaction-summarizer`'s "sorts last on `contextWindow`; harmless" is unmeasured** —
    if `jev-latest` does not sort last, a clean-session compaction digests the transcript to
    the classifier endpoint, contradicting §9 bullet 7's "holds no chat context".
    *zoom_out 15.*

## Nits

Line citations drifted again in §6.4 (`sops-routing-guard.ts:214-232` is the ledger
constants and the memo, not the contract at `:254-270`) and §6.5 (`default.nix:995-1013` →
`~1045-1056`; `:784-795` → `:785` + `:829-831`) — *critic 12, comprehension 15+16,
structural 14+15, style 15+16*. Also: §8 cites decision 14 for router-only unreachability
(§6.1 is the argument); `12a` breaks range syntax; §10's "the suite already enforces." has
no object; §6.2's concurrency comparison reads as typical when it is worst case; §1's
"costs nothing per call" and the accelerator non-interference claim overreach; P6's
"2.5-2.7x the slower median" is n=2 dressed as a measurement; §6.2's action-table row 4
conflates an unresolvable model with an error result.

## What the reviewers checked and found sound

Structural's negative list is worth keeping: assertion numbers are otherwise unique and
1-32 all exist; most in-document assertion citations resolve; §9 bullets 1-26 exist and
their cross-references land; the §5 diagram matches §6.2's action table and §6.3's branch
rules apart from finding 3; §6.2's constants block matches `secret-routing.ts:83-89`
including the `agent_start` reset; `default.nix:99-101`, the `pi.publicApiKey`
`optionalAttrs` idiom, the `typesafe` filter, the absence of `route/auto` from the Nix, and
the `.sh` ZDR subset check all check out.

## Gate for what comes next

The cap is reached and the loop cannot reach two clean rounds. The blockers sort into three
kinds, and only one of them is a document edit:

- **Code work:** R5-B1, R5-B2, memo key (decision 18), suppressed-hit logging (32), the
  §11/§5a inventory reconciliation.
- **Evidence work:** R5-B7 (P1b), P3, P5, P7, P8 — all need a live host.
- **Document work:** R5-B3, R5-B4, R5-B5, R5-B6, and the Major set.

A sixth round of the same five reviewers would re-find the same classes, because the
remaining blockers are not prose defects: they are two unshipped code changes, one unrun
probe, and an acceptance gate whose fields nobody has decided to log.
