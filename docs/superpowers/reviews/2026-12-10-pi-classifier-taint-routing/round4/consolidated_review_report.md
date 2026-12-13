# Round 4 — Consolidated Review Report

Target: `docs/superpowers/specs/2026-12-10-pi-classifier-taint-routing-design.md`, full file, lines 1-1366 (104 KB).
Resolved unconditionally before the pass, as in every round: the file had grown from 965 lines (round 3) to 1366.

## Reviewer status

| Reviewer | Persona | Standard | Status | Report |
|---|---|---|---|---|
| design critic | `egm-design` | `feature-spec-standard` | completed (fresh retry) | `critic_report.md` |
| zoom out | `egm-zoom-out` | `zoom-out-standard` | completed (resumed) | `zoom_out_report.md` |
| comprehension | `egm-comprehension` | `feature-spec-standard` | completed | `comprehension_report.md` |
| structural | `egm-structural` | `feature-spec-standard` | completed | `structural_report.md` |
| style | `egm-style` | `heilmeier-standard` | completed (fresh retry) | `style_report.md` |

**No reviewer recorded as not run.** All five returned a report, so this round's coverage is complete —
unlike round 3, which ran three of five stages.

Execution note, recorded because it affects how much weight to give the two retried lanes: the first
dispatch timed out at 60 minutes with three of five lanes still reading. `zoom_out` was recovered by
resume with its findings intact. `critic` and `style` were re-run fresh under an explicit tool-call
budget, and both state their own coverage limits — `critic` did not audit `secret-routing.ts`, the
harness, or the summarizer; `style` did not read the plan document. Findings that depend on those
files are marked as such below where they matter.

## Verdict

**Not clean. Five blockers, two of them new, and one of those two is a live gate bypass in shipped code.**

Round 3's five blockers were all consequences of earlier fixes — the signature of convergence. Round 4
does not converge; it finds a hole that round 3's own fix opened. The two new blockers are different in
kind from everything in rounds 1-3:

- **B1 is a security regression that has already landed.** Decision 5's `dispatchedProvider` was
  introduced to stop the virtual model from being seen as remote. It succeeds at that and, in doing so,
  makes the content gate read a stale provider. The design justified it with "a tool call cannot exist
  before the first assistant message" — which proves *non-empty*, never *current*.
- **B2 is a reachable configuration in which two stated goals are false**, and the pseudocode in §6.3
  implements it.

The other three blockers (B3, B4, B5) are contradictions the document carries against itself and
against the tree, each independently found by two or three reviewers.

Below that sits a large middle: 30 unique majors, of which the load-bearing cluster is the document
describing as future work what the branch has already shipped (M1), and the document transcribing its
own implementation closely enough to drift from it (M15). Those two are not separate nits; the drift
list in M15 is the evidence for M1's cost.

## Blockers

| id | Finding | Raised by | Provenance |
|---|---|---|---|
| B1 | `dispatchedProvider` is stale across an operator `/model` switch, and `tool_call` consults only `dispatchedProvider`. A clean session switches to remote (allowed), then a gated read is admitted because the last assistant message still names the local provider. The taint is recorded after the content is already in context, and the next request carries it. | `critic-4-1` | **new, created by decision 5** |
| B2 | The router's tainted branch falls back to the previously dispatched model when the session's scope contains no local chat provider — i.e. it dispatches remote while tainted. G5 and G6 are both false in that configuration, and `default.nix:117-129` makes it reachable for any host declaring no local provider. | `critic-4-2` | **new** |
| B3 | The detector's enable predicate is stated three ways; one of them is unimplementable, and the §7 row that §6.1 promises does not exist. | `compr-4-1`, `zoom-4-1`, `critic-4-14` | survives from round 3, unfixed |
| B4 | §9 bullet 10 is unparseable, and the mangled clause is the security-relevant condition. | `compr-4-2`, `struct-4-4`, `zoom-4-13`, `style-4-3`, `critic-4-18` | survives, unfixed |
| B5 | The `sessionTaint` memo key is specified two mutually exclusive ways (§3 vs §6.4), and the key name in the document matches neither, nor the code. | `style-4-1`, `zoom-4-3` | **new** |

### B1 — verification

Checked directly, not taken from the reviewer:

- `sops-routing-guard.ts:910-912` — `const dispatched = dispatchedProvider(ctx); const provider =
  dispatched?.provider; if (isLocalProvider(provider)) { ... allow ... }`. No `ctx.model` consulted.
- `sops-routing-guard.ts:686-702` — walks `getBranch()` backwards for the last assistant message with
  `provider` and `model`. No `model_change` entry is considered.
- `sops-routing-guard.ts:823-824` — the code's own comment, for a different surface: "the restored
  model is the last `model_change` or assistant message, **whichever is later**, so after `/model
  remote` then ...". The later-of rule exists in the file and is not applied at `:910`.
- `pi.on("model_select")` at `:945` reverts a switch **only when already tainted**. In this sequence
  the session is clean at switch time, so nothing reverts, and no later `model_select` fires.

The asymmetry is the proof: §6.4 identifies this staleness for `updateStatus` and `session_start`,
rejects transcript-keying there, and keeps transcript-keying on the one surface that gates content.

Fix direction (see the resolution report): `tool_call` takes the later of the last `model_change` and
the last assistant message — the rule §6.4 already states — or keeps `ctx.model?.provider` for
`tool_call` and resolves the virtual model separately. Either way, a new assertion: local dispatch →
`/model remote` → gated read ⇒ the read is refused.

### B2 — verification

- §6.3 lines 680-690: `if pinned == "local" or taint.tainted -> chosen = locals`, then "pick the first
  entry of `chosen` whose credentials resolve. If none resolves, return the previously dispatched
  model". With `locals` empty while tainted, that returns the previous **remote**.
- §7 rows 887-888 cover "router candidate has no credentials" and "no candidate resolves and no
  previous dispatch exists". The leaky middle — no local candidate, previous remote exists — is in
  neither row.
- §9 bullet 10 covers only the narrower case where the previous dispatch *is* among `chosen`.
- `default.nix:117-129`: `enabledModels` is the provider names minus `typesafe`, `++ piZdrRemoteModels
  ++ extraEnabledModels`. A host whose declared providers are all remote gets a scope of remotes only.

Fix direction: make "a routed session's scope contains at least one local chat provider" a Nix-enforced
precondition (do not emit `route/*` when no local provider is declared) and add the §7 row; or make the
tainted branch's terminal fallback a hard refusal rather than a re-dispatch of a previous remote.
Assertion 5 as written is scoped so that it passes on this configuration.

## Majors

Grouped by what they have in common. `id` is the first raiser; duplicates are listed after.

### The document's relationship to the tree

| id | Finding | Duplicates |
|---|---|---|
| M1 | The document is entirely prospective and never says phase 1 has landed. Several statements are now false about the tree: §6.4's "today" baseline names `sessionTaintedWithSecrets`, which has **0 occurrences** in the guard; §5a assigns `dispatchedProvider` to phase 2 while both shipped files already use it; §11 says the `.sh` "must be added" when `.sh:16-18` already exports three paths; §11's harness seams all exist; §11 promises "the withheld-result behaviour" in `AGENTS.md`, which has **0 occurrences** of "withheld". No status column anywhere. | `compr-4-3`, `struct-4-7`, `zoom-4-8` |
| M15 | The document transcribes its own implementation (full TS body, router pseudocode to `?? request.thinkingLevel`, export signatures), and the transcription has already drifted in six places: M6, M7, M3, B5, M4, and the missing `answer?.type === "bool"` guard. | `zoom-4-12` |
| M2 | §6.3 says the filter and auth probe are "one shared function ... called by the router **and by `compaction-summarizer.ts`**"; §11 says that file is "not modified, and that is load-bearing". Both cannot hold. The summarizer's ordering helpers are module-private and unexported. | `compr-4-4`, `zoom-4-4` |
| M10 | Three line citations into repo files no longer resolve: `default.nix:331` (actual 338), `default.nix:995-1013` (actual ~1044-1057), `sops-routing-guard.ts:214-232` (actual ~256-270). | `compr-4-11`, `struct-4-8`, `zoom-4-21` |
| M39 | §11 line 1258 is a single ~700-character table cell with nine semicolon-separated changes. | `style-4-39` |

### Contract gaps — the code decided something the spec never said

| id | Finding | Duplicates |
|---|---|---|
| M3 | The ledger append — decision 4's single carrier of a security-relevant fact — has no failure row in §7 and no row in the actions table. The shipped code has a three-way rule (`secret-routing.ts:560-575`, `:586-640`): local + recorded → pass; local + write failed → withhold; remote → withhold. That decision exists only in code. | `compr-4-5`, `zoom-4-6`, `critic-4-13` |
| M6 | §6.2's worked `classify()` call — the one place the document claims to be executable — puts `timeoutMs`/`maxRetries`/`signal` inside the request object. The shipped call passes them as a **third** `options` argument (`secret-routing.ts:436`) and the harness stub is `classify: async (m, context, options)` (`.mjs:199`). The doc also omits the `answer?.type === "bool"` guard. | `zoom-4-5` |
| M7 | §6.2 says the per-turn counter resets "when a user message is sent"; the code resets on `input` **and** `agent_start` (`secret-routing.ts:487-493`), because pi skips `input` for extension-command runs. §11's harness list omits `agent_start`. | `zoom-4-7` |
| M4 | §6.2's scan-entry schema omits `veto` and `hits`, both written by the code and both required by §9 bullet 18's accepted trade. | `compr-4-7`, `zoom-4-16` |
| M5 | The hit/window budget is stated in two units — decision 16 says 8 **windows** after merging, the code and assertion 12 test 8 **hits** before merging. Opposite outcomes for nine hits merging to three windows. §8's 0.8% measurement does not say which it counted. | `compr-4-9` |
| M19 | The memo key is a content hash only. It does not include classifier id/version, instruction text, or `CONFIDENCE`, so a swap behind the `jev-latest` alias leaves every earlier verdict cached. Supporting evidence is four identical responses to one input. | `critic-4-6`, `style-4-12` |

### Falsifiability — claims the design cannot check

| id | Finding | Duplicates |
|---|---|---|
| M8 | P3, P5 and P7 have no recorded results, yet §9 bullet 7 states in the indicative that the endpoint "logs no request bodies (probe P7)" — the sole mitigation for the design's only new egress. An accepted risk resting on an unrun probe is an unassessed risk. | `struct-4-6`, `zoom-4-11`, `critic-4-15`, `style-4-10` |
| M9 | P4 is declared closed and left open in the same paragraph ("there is no remaining question" vs "what the source cannot prove is that the extension is *in* that path in a real process"). The plan's own gate is "P4 before S6". | `critic-4-11`, `style-4-11` |
| M16 | G3 and G4 are stated with a quantifier the mechanism cannot deliver ("actually contains", "prevented"), while the document elsewhere calls the prefilter "the recall bottleneck" and makes the whole gate a no-op when jev is down. | `critic-4-3` |
| M20 | §9 bullet 18's mitigation cannot measure its own risk: a vetoed result returns before hit evaluation, so the log records `veto` and discards whether co-resident hits existed. It will read "no evidence of a problem" at any true rate. | `critic-4-7` |
| M21 | The 12.7% figure that justifies the classifier is measured on tracked **files**, but the prefilter runs on **tool results** — `bash` and `grep` output has a different false-positive base rate and a materially higher true-positive rate. The conclusion is then carried into §1 as the design's justification. | `critic-4-8`, `style-4-13` |
| M26 | There are no success metrics. Every constant is provisional, the labelled sample is deferred, and phase 2's gate is "the operator has read the logged scans". A spec whose every threshold is provisional cannot fail. | `critic-4-17` |
| M23 | §9 bullet 13's trigger is the wrong statistic: "keep 1500 while the logged p95 stays under ~0.75 s" can read green while timeouts fire routinely. The failure mode is measured by timeout rate, not by a percentile of successes. | `critic-4-10`, `style-4-31` |
| M13 | G6's entire enforcement content is a `session_start` warning specified nowhere else — no component section, no assertion, no plan step — while §9 bullet 5 and §12 item 1 still say "nothing warns". | `zoom-4-2`, `style-4-5` |

### Design-level challenges to the mechanism itself

| id | Finding | Duplicates |
|---|---|---|
| M18 | **New.** The classifier's input is attacker-controlled tool output and its output has policy effect (taint, withhold, routing). The document cites DynaBench 74.0% on agent-instruction questions and never connects the two. A hostile repo that drives the verdict to "not secret" defeats G3/G4 for its own content, and §2a explicitly disclaims prompt-injection detection. The phase-2 sample as specified cannot detect this. | `critic-4-5` |
| M24 | **New.** The heal condition ("conservative arm tainted and the branch carries neither a taint nor a clear entry") permanently disables healing after any single clear. A pre-change transcript the operator once cleared will, on every later resume, carry an unhealed shape match with no taint entry and therefore ungated live readers. | `critic-4-12` |
| M22 | The cost caps are silently correctness caps: on a remote dispatch every budget-exceeded taint is automatically a withholding, so `MAX_WINDOWS`/`MAX_PER_TURN` convert load into false positives. Presented only as latency control. | `critic-4-9` |
| M25 | The Alternatives Rule is not met for the two strongest alternatives: "two pi profiles" is called "still the strongest option in principle" and never evaluated as a competitor; in-process adjudication is not in §8 at all and is explicitly unmeasured. Both would delete the §9 bullet 7 egress and the whole WAN-latency class. §8 also omits the obvious simplest middle option: detector plus a guard-initiated switch on fresh taint, using the `pi.setModel` path the guard already has. | `critic-4-16`, `zoom-4-9` |
| M27 | The `context_with_system` re-scan defends against a second `tool_result` handler that §9 bullet 17 admits has no instance — while the repo installs `npm:pi-secret-guard@1.2.15` (`default.nix:222`), a third-party secret-handling extension the document never mentions. Checking that one package turns the assumption into a measurement. | `zoom-4-10` |
| M32 | `MAX_CONCURRENT = 4` is a hand-rolled semaphore against an endpoint that has not complained, and by the document's own arithmetic it makes the worst case slower (~4.5 s instead of ~1.5 s). | `zoom-4-18` |
| M17 | The published 79.6% is measured on hand-written natural-language questions; the shipped call sends up to eight ±512 B byte windows under an instruction-plus-`criteria` prompt. The prompt-form transfer is not disclaimed — and the `false` criterion is a negation, on a model whose negative-phrasing weakness the document itself cites. | `critic-4-4` |

### Bookkeeping and self-contradiction

| id | Finding | Duplicates |
|---|---|---|
| M11 | Header says "Updated: 2026-12-11 / reviewed twice" against §10 evidence dated 2026-12-12 and §12's completed round-3 pass. | `compr-4-10`, `struct-4-3`, `zoom-4-19`, `style-4-7` |
| M12 | §12 instructs the reader to read "Fixed" rows as "fixed in the round-3 revision" "where the disposition says so" — no disposition says so. Round 2 and round 3 have no disposition tables; round 1's 25 rows are tabulated in full. Closure of round 3 is unverifiable in-document. | `struct-4-1`, `struct-4-2`, `style-4-7` |
| M14 | §6.4's argument for the two-arm derivation rests on labels C2, C3, C5 that are defined nowhere in the document or the plan. | `compr-4-6`, `style-4-6` |
| M34 | One round-trip measurement is stated four times with three framings, and §6.2 justifies the same constant as "~3.6x headroom" from a different denominator than §9/§10's "2.5-2.7x", without saying they measure different hosts. | `compr-4-8`, `style-4-8` |
| M28 | §7 has two subsumed row pairs, and one cell contradicts itself ("nothing else can tell" then "warned once at `session_start`"). | `struct-4-11`, `style-4-18` |
| M33 | Stale paragraphs describing state the design removes: §6.4:813 `taintedFromModel` (deleted per §11), §6.5:867 "the router calls the guard's getters" (decision 4 rejects getters), §5a:380 "one derivation over two" vs §6.4:831 "Two arms, not one derivation". | `style-4-19`, `style-4-20`, `style-4-21` |
| M36 | One referent, six names: "router allowlist", "the session's resolved scope", `ctx.scopedModels`, "the scope", "the policy", "candidate set". Round-1 B6 claimed this fixed. | `style-4-17` |
| M35 | "The one loosening direction" is claimed twice, for two different things; "load-bearing" likewise used as a superlative twice. | `style-4-16` |
| M38 | §10's "the suite already enforces" has no object and no named mechanism, and whether CI placement is in scope is left undecided. | `compr-4-13`, `struct-4-15`, `style-4-22` |
| M30 | §6.2 shows the phase-2 placeholder containing `/route-pin local`, which §5a says phase 1 ships without — and the guard's `tool_call` advice already carries a `route` branch (`:934`) teaching a command that does not exist yet. | `zoom-4-15`, `style-4-40` |
| M31 | §6.1's options table has `type`/`default` columns for a freeform attrset with no declared options; the "default" column is a small lie. | `zoom-4-17` |
| M37 | §6.3:745-747 has no parseable subject-complement relation. | `style-4-23` |

## Nits

Grouped; each is one line, with the raising reviewer.

*Fragments and lists:* `covers the cap.` orphan at §6.2:593 (`compr-4-12`, `struct-4-5`, `zoom-4-14`,
`style-4-2`); §10:1128 "the suite already enforces" has no object (`compr-4-13`, `struct-4-15`); `12a.`
is not a CommonMark list marker and terminates the list (`struct-4-9`, `style-4-38`); assertion 12a's
justification cites round history instead of decision 17 (`struct-4-10`); blank line splits §9 item 18
(`struct-4-17`).

*Undefined or forward references:* `titan`, `llm01`, `halogen`, `llm01-halogen-public`, "the macBook",
"the mesh" carry load-bearing premises and are never defined (`compr-4-17`); `G3`/`G4`/`taint`/`live
readers`/`heal` used before definition (`style-4-24`); bare plan step id `S6` is outside the document's
own reference grammar (`compr-4-14`); `§Na` grammar line is itself cryptic (`compr-4-18`); pi package
citations and "issue #204 F3" have no path, URL or pin (`compr-4-15`).

*Prose:* self-evaluating sentences ("what makes G6 honest rather than merely worded", "the load-bearing
constraint of the whole design", "the shape of convergence") (`style-4-26`); bold overuse across 11+
sites (`style-4-25`); "keeps every copy forever" when the store is GC-able (`style-4-27`); "by
definition resolved" when credentials may have failed since (`style-4-29`); duplicated rationale
verbatim in decision 3 / §9 bullet 3 and §6.2 / §9 bullet 1 (`style-4-9`); revision-history prose left
in the body at §8:946, §6.2:609-611, §6.3:700-701 (`style-4-14`); "one loosening direction" twice
(`style-4-16`); 79% vs 79.6% rounding (`style-4-33`); "tens of milliseconds" vs the measured 28-130 ms
(`style-4-34`); uncalibrated "runs twice a session" when compaction can fire more than once
(`style-4-15`); "every ordinary request stays gated" over-claims (`style-4-41`); "a model cannot change
its own model" is imprecise (`style-4-42`); cryptic "not care:" (`style-4-28`); "asserted by 20"
(`style-4-30`); §9 heading names only limits though the section carries mitigations (`struct-4-13`);
§6.1 vs §6.5 describe one file with asymmetric titles (`struct-4-12`); unlabelled code fences
(`struct-4-18`); §3 lists `models.md` and `llama-cpp.md` as references, cited nowhere (`struct-4-14`);
§6.2's 0.6 s upper bound has no cited measurement (`struct-4-16`); §1's motivating example is reachable
by operator `!`/`!!` bash, which the gate does not cover — the caveat lives nine sections later
(`zoom-4-20`).

*Small design gaps:* the withheld-result placeholder is a fixed, model-facing string a hostile file can
reproduce verbatim; a per-session nonce makes it non-forgeable (`critic-4-20`); the credential-resolve
probe is cached per session with no invalidation policy (`critic-4-21`); `thinkingLevels` is the union
of the **local** candidates' levels while the clean path dispatches remotes (`critic-4-22`); §6.4 does
not mark which of its changes are phase 1 vs phase 2 (`critic-4-23`); §9 bullet 15's resume warning is
permanent for the session file, not per-resume, because the conservative arm walks abandoned branches
and ignores clears (`critic-4-24`).

## Severity calibration

Per the resolve rule, severities are not silently downgraded. Two are contested:

- `style-4-2` rated the `covers the cap.` fragment a Blocker. Contested: three other reviewers rated the
  same fragment Nit or Major, and it is an edit remnant in a non-normative paragraph. Recorded as Major
  (`struct-4-5`).
- `style-4-4` rated §8:919's unparseable conditional a Blocker. Contested: it is a broken sentence in an
  alternatives row with no downstream claim. Recorded as Major.

Where reviewers disagreed in the other direction, the higher severity is kept: B4 is a Blocker
(`compr-4-2`, `style-4-3`) despite three reviewers rating it Major or Nit, because the mangled clause is
the condition of an accepted security risk.

## Convergence

Round 3: five blockers, all consequences of earlier fixes. Round 4: five blockers, **two of them new**,
one of which is a live gate bypass. The counter for "two consecutive clean rounds" is not close.

The shape has also changed. Round 3's blockers were all *internal* — the document disagreeing with
itself. Round 4's two new ones are the document disagreeing with **runtime behaviour it has already
shipped**, which is a harder class: B1 and B2 cannot be closed by choosing a reading of the prose, they
need a decision and, for B1, a code change.

Churn check: B1 sits at the scope of an applied fix (decision 5), and reverting that fix would resolve
it — but decision 5 exists to close the virtual-model problem, so reverting is not available and the
fix is additive (the later-of rule). Not recorded as churn. B3 and B4 are repeats of round-3 scope
whose fixes never landed.

## Gate for round 5

1. **B1 first.** It is the only finding in this round that is a live bypass in shipped code. Decide the
   rule (later-of, or `ctx.model` for `tool_call` plus separate virtual resolution), write it into
   decision 5 and §6.4, and add the assertion. The code change is a separate commit from the document.
2. **B2.** Choose Nix precondition or hard refusal, add the §7 row, and re-scope assertion 5 so it fails
   on the empty-locals configuration.
3. **B5, then M6.** Both are "the spec says one thing, the code another" on the two most load-bearing
   mechanisms: the memo key and the adjudication call. Fix the spec to the code, since the code is
   tested.
4. **B3 and B4.** One paragraph each.
5. **M1 + M15 together.** Add a landed/pending status column and delete the transcribed bodies in
   favour of citing `secret-routing.ts` line ranges. Fixing M1 without M15 guarantees the next revision
   drifts again.
6. **M8 and M9.** Run P3, P5 and P7, or downgrade every dependent claim to "assumed, unverified". P7 is
   the sole mitigation for the design's only new egress and it is unrun.
7. **M18 and M24.** Two new design questions that need answers before phase 2, not before round 5:
   adversarial rows in the labelled sample, and a heal condition that survives a prior clear.
8. **M25 and M26.** §8 gains in-process adjudication with a real trade-off and a measurement plan, and
   the document gains measurable phase-1 acceptance criteria. Until then the design cannot fail, which
   is not the same as succeeding.
