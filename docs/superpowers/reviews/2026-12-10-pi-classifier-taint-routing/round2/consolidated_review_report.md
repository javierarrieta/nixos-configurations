# Round 2 — Consolidated Review Report

Target: `docs/superpowers/specs/2026-12-10-pi-classifier-taint-routing-design.md` (760 lines,
the round-1 revision; plus one uncommitted enable-predicate fix applied during this round).
Round-2 reports: `round2/zoom_out_report.md`, `round2/comprehension_report.md`,
`round2/critic_report.md`, `round2/intermediate_zoom_out_report.md`.
Round-1 record: `../consolidated_review_report.md`, `../goldfish_review_report.md`.

## Verdict

**Not ready for operator acceptance. A third revision is required.**

Round 1 raised 7 blockers and 25 majors; the resolution pass accepted 32 fixes. This round checks
whether they landed. They largely did at the level of prose and mechanism, but **three of the seven
blockers are closed on paper**, and **seven fixes regressed the section they touched** — two of those
regressions are the blockers this round raises again, which is the strongest signal in either round:
the fix reproduced the defect in a new form.

The architecture is not in question. Verified against pi's source and this repo, these all hold:
`tool_result` as the gate point, decision 3's monotonic rule, decision 5's `dispatchedProvider`,
decision 13's `baseUrl` override (`provider-composer.js:169` — `config.baseUrl ?? model.baseUrl`, with
the catalog entry and `typesafe-system-one` both surviving), the pin as a branch record, and
candidates from `ctx.scopedModels`.

## Blockers

| # | Finding | Evidence | Sources |
|---|---|---|---|
| **B1** | **The taint has two carriers that disagree at the enforcement point.** Deriving it does not make the guard's live readers see it: `tool_call`, `updateStatus` and `model_select` read module state, set in three places, while `taintFromTranscript` runs only on `reload\|resume\|fork` and in the summarizer. A detector taint is invisible to the guard, so `/model` to remote is allowed with the secret in context and the footer stays silent. | `sops-routing-guard.ts:177-191, 633-659, 670-693, 790-793`; `compaction-summarizer.ts:488`; §6.4 specifies no reader change | round-2 zoom-out Z1, audit R1, critic (implicit) |
| **B2** | **The clear hatch cannot clear what the router reads.** `route()` derives on every request; the clear clears module state only, so the ledger entry restores the taint on the next request. §9 bullet 3's "lets the router dispatch remote again" is false for the component it describes, and "two hatches" collapses to one. | `sops-routing-guard.ts:786-793, 770-777` (the guard already documents this for compaction) | round-2 zoom-out Z2, audit R1 |
| **B3** | **The policy set is defined twice, and the diagram picks the definition §3 denies.** §3/decision 7 say live `enabledModels` read at `route()`; §5 and §6.3 say `ctx.scopedModels`, resolved at session start. The §7 mid-session row is false and §9 bullet 5 omits `/scoped-models`. | `extensions.md:1220`; `agent-session.js:2955, 2167-2179` | zoom-out Z3, comprehension Blocker 2, critic (live-vs-snapshot), audit R3 |
| **B4** | **The `typesafe` block is emitted unconditionally, destroying its own enable rule.** On the 5 hosts with no key, the classifier enters `models.json`, the detector registers off its presence, and every adjudication fails auth — G4 disabled while looking enabled. | §6.1 snippet has no guard; `default.nix:335` shows the correct `lib.optionalAttrs` idiom | design critic Blocker 1, zoom-out Z6, audit R8 |
| **B5** | **There is no deadline on the classifier call.** `maxRetries: 0` bounds attempts, not the wait; a blackholed endpoint hangs the `tool_result` handler for the whole turn, with `ctx.signal` unwired so Esc cannot cancel it. Every "content passes, one notify" row depends on a timeout that is never set. | `json-request.js:41`; `provider-retry.js`; `extensions.md` on `ctx.signal` | design critic Blocker 2, zoom-out Z7, audit R10 |
| **B6** | **The documented error path is a crash, and a crash is fail-open.** `classify()` returns a result with `answers: {}` and `stopReason: "error"`; the document's only code dereferences `.secret.probability` and throws. pi logs extension errors and continues, so the observable behaviour is: content sent, no taint, no notify, no log. | `models.js:522-535`; `model-operations.js:42-52`; `extensions.md` "Extension errors are logged, agent continues" | audit D1, critic (fail-open class) |
| **B7** | **The clean path's destination is undefined and two branches are identical.** `pinned == "remote"` and the default both yield "declared default remote", which is defined nowhere — and the obvious reading resolves to `llm01-halogen`, a **local** model, inverting decision 8. The tainted path's "first local candidate" has no ordering, while `localSummarizers` already encodes a measured one because a name sort once put the public WAN route first. | `default.nix:113-121`; `compaction-summarizer.ts:241-253` | design critic Blocker 3, zoom-out Z5, comprehension Major |
| **B8** | **`model_select`'s admit set is stated twice with opposite content**, and "routable" has no runtime form. The diagram says "local, routable, and nothing else"; decision 15 and §6.4 admit an untainted remote, and the code allows it. "Provably selects local while tainted" is only a harness assertion. | §5 line 201 vs decision 15 / §6.4 line 452; `sops-routing-guard.ts:698-703` | comprehension Blocker 1, zoom-out Z8, audit R2 |

## Majors

| # | Finding | Sources |
|---|---|---|
| M1 | **Emitting `typesafe` puts a hosted endpoint inside the set that defines "local"** (`readLocalProviders` = keys of `models.json`, which the predecessor's decision 2 makes the trust boundary). Unavoidable — a new provider id cannot reuse `typesafe-system-one` — so it needs a §9 bullet and a §11 row, not silence. `localHint()` currently names a provider with no chat model. | critic, zoom-out Z11, audit D6, style Blocker 2 |
| M2 | **Scope words are undefined and one changed meaning.** §3 defines neither "local", "remote", "routed session" nor "branch"; "local" cannot still mean what the predecessor meant because this design adds `typesafe` to that file. | style Blocker 2 |
| M3 | **`user_bash` (`!`/`!!`) is absent from §9 bullet 9** — it fires neither `tool_call` nor `tool_result`, and its output enters context. §1's own examples are one keystroke away. | critic, zoom-out Z9-adjacent |
| M4 | **The re-scan defence names no hook, and the load-order claim is false.** `context`/`context_with_system` are the only hooks that can re-inspect assembled messages; `piExtensionNames` order pins nothing (`loader.js:663-691`, `readdirSync` unsorted). Assertion 15 is untestable as written. | critic, zoom-out Z10, audit R7 |
| M5 | **`!command` apiKey results are cached for the process, failures included** (`resolve-config-value.js:120-190`). One transient sops/keychain failure disables adjudication for the session with one notify and no recovery but a restart. "Resolved at request time" is imprecise. | audit D2 |
| M6 | **"No credential-less classifier in the catalog" is unachievable** — `typesafe/jev-latest` is a built-in on every host; `models.json` sets endpoint and credential, not the catalog entry. The sentence that makes the enable story sound airtight is wrong. | audit D3 |
| M7 | **Assertion 5 is false as written.** `continuation → previous` means a mid-turn taint leaves the rest of the turn on whatever the router picked, which may be remote. Qualify to `reason: "user"`; add the continuation assertion. | audit D4 |
| M8 | **§9 bullet 7's "on the operator's own network" is false for the default configuration and two hosts** — the default `baseUrl` is a public hostname, structurally identical to `llm01-halogen-public`. The fix is the per-host override pattern already in `default.nix`. | critic |
| M9 | **The phase boundary assigns a phase-2 dependency to a phase-1 component.** §6.2 keys every action on "dispatched provider"; §5a puts `dispatchedProvider` in phase 2. Phase 1's predicate is `ctx.model?.provider`, correct only because phase 1 has no router, and the placeholder names a phase-2 command. | critic, zoom-out |
| M10 | **The shared candidate loop has different ordering needs in its two callers.** Share the filter and auth probe; each caller supplies ordering. `localSummarizers`' contextWindow-first order is right for compaction and arbitrary for routing. | critic (nit), zoom-out Z5 |
| M11 | **`CONFIDENCE` has no value.** A security-relevant constant with no provisional number makes phase-1 behaviour unauditable and "the log sets it" unfalsifiable. | comprehension, zoom-out Z12 |
| M12 | **§1's `kubectl get secret -o yaml` sentence is false, not merely contradictory** — the command is in `SECRET_COMMAND_PATTERNS` (`:168`), so it is blocked on remote and taints on local. It *is* caught. | comprehension, zoom-out, audit R6 |
| M13 | **The "prevented" claim versus where the original text lives.** The result is already in the transcript when `tool_result` fires, and P4 concedes the original may survive in the session store. Nothing says what `resume` does; assertion 9 re-derives the taint only. | comprehension |
| M14 | **`route()` has no return value for tainted + no local + no previous**, and returning nothing or throwing ends the request with an error response — the outcome §6.3 rules out. | audit D5 |
| M15 | **G1/G2 incomplete and `G2` unstated.** One of four goals is unreachable from the document. | comprehension, style, zoom-out §1 |
| M16 | **§1's "A decision model closes all three" is unresolvable and overstates coverage** (three bullets plus two further problems; the third is narrowed by decision 1 and §9 bullet 9). | style Blocker 1, structural S5, zoom-out (overstated as blocker) |
| M17 | **`ZDR` is redefined narrower than the predecessor's**, dropping the compulsion clause and changing the unit — while `piZdrRemoteModels`, G1 and G6 rest on it. | style |
| M18 | **"detector" and "classifier" are conflated exactly where 79.6% is asserted.** | style |
| M19 | **Structural: line 27's compound cross-reference is half-prefixed** and resolves to this document's item 6 instead of the predecessor's — a live regression of round-1 B7. | structural S1, audit R4 |
| M20 | **Structural: `§10's sample` does not exist in §10** (two references). | structural S2 |
| M21 | **Structural: the "one declaration, two readers" figure has dangling connectors** and carries the enable chain §6.1 argues from. | structural S3 |
| M22 | **Structural: `ledger` is load-bearing, used seven times, absent from §3.** | structural S4 |
| M23 | **§11 omits `readLocalProviders`**, the one place a hosted endpoint becomes "local". | audit D6, zoom-out Z11 |
| M24 | **Prose duplication in ten places**, six of them indistinguishable from a second rule; four claims stated more strongly than their evidence (`ZDR`, "most-read", "sub-millisecond", "known safe to disclose"). | style Majors 3, 8-11, 14, 19-26 |
| M25 | **§12 is a 32-row changelog inside the design**, now larger than in round 1. | zoom-out Z12, structural nit |

## Nits

Recorded in full in `round2/critic_report.md` (Reviewer 3, items 27-46) and
`round2/intermediate_zoom_out_report.md` §4 (D7). All are one-line edits; none is promoted.

## What this round changed about the method

Round 1's resolution applied 32 fixes to one document in one batch and then asked reviewers to check
the result. That is the pattern that produced three paper closures and seven regressions: the fixes
were correct in isolation and untested against the section they edited. The proposal for round 3 is
therefore narrower than round 2 was: **eight blockers, each with a stated verification** (a code line or
an assertion that fails before the fix), applied in the order B1 → B2 → B3 → B4 → B6 → B5 → B8 → B7, and
re-read after each cluster rather than after all eight.

## Gate for round 3

1. **B1** — one carrier, and the guard's live readers changed: `model_select` and `updateStatus`
   re-derive (a transcript walk per switch is negligible), or the detector's entry is folded into the
   guard's state through a mechanism the document names. State the cost.
2. **B2** — decide whether the clear writes a newer record the derivation honours (and then "the clear
   does not persist" changes), or whether the clear stops unblocking the router and `/new` is the only
   exit. Do not leave both claims standing.
3. **B3** — one source (`ctx.scopedModels`), propagated through §3, §5, decision 7, §6.3, §7 and §9
   bullet 5; add `/scoped-models` to the mutation list; correct the §7 row.
4. **B4** — write the `lib.optionalAttrs` expression, citing `default.nix:335` as the precedent.
5. **B5** — a stated `timeoutMs` with its reasoning, `signal: ctx.signal`, worst-case latency per gated
   result, and the hang assertion.
6. **B6** — branch on `stopReason` in the snippet and make the top-level `catch` a withhold.
7. **B7** — name the clean destination and the local ordering; make `/route-pin remote` meaningful or
   drop the argument.
8. **B8** — one canonical `model_select` admit set, and a named runtime form of "routable" (hardcoded
   `provider/id`), with the assertion that a second virtual model is refused.

Then the majors as one editing pass: M1, M2, M3, M4, M5, M6, M7 in the same revision; M8-M25 with it if
they are cheap.
