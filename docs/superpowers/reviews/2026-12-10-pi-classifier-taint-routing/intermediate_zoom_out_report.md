# Stage 8 — Intermediate Zoom Out Review (audit pass)

Target: `docs/superpowers/specs/2026-12-10-pi-classifier-taint-routing-design.md` (1..470,
unchanged since Stage 5 — same line numbers, same `Status: draft`).
Reviewer: `egm-zoom-out` (persona `agents/zoom_out.md`, standard `zoom-out-standard.md`).
Audited: Stage 5 `zoom_out_report.md`, Stage 6 `comprehension_report.md`, Stage 7
`critic_report.md`. Verification: repo read-only, pi docs, pi-ai `dist/`.

Since the document has not been revised, the re-run reproduces most of Stage 5. What is new is
which post-Stage-5 claims survive verification, which are overstated, and what all three passes
missed.

---

## 0. Context sufficiency — pass, with two specific holes

§1 names the gap, §2/§2a bound it, §8 is unusually honest, and the predecessor is named as
required reading. Two things are genuinely missing and both are acceptance-relevant:

- **G1/G2 are referenced, never defined.** §2 opens at G3 and G6 is defined as "G1 becomes
  enforced". §9 bullet 4 leans on G1 again. The goal set cannot be evaluated from this document.
- **`piZdrRemoteModels` is described as if it were a policy option; it is not one.** Verified:
  `default.nix:78` is a top-level `let` literal in the module, not a `pi.*` option, and there is
  no `mkOption` anywhere in that file — `pi.*` keys are plain reads off `userOptions.pi` with `or`
  defaults (`default.nix:53,66`). The only host-level escape is `pi.extraEnabledModels`
  (`default.nix:121-123`). This matters for §12 item 1's cost: "render `piZdrRemoteModels`
  somewhere the router can read" starts from a source literal, not a declared host option.

---

## 1. Re-run of the zoom-out test

### Blockers

**Z-B1 — The taint is not shareable in the shape decision 4 prescribes, and the design's own §3
says the opposite.**
§4.4, §6.4 export table, §10 assertion 9. Verified twice over. `sops-routing-guard.ts:214-227`
states the constraint in terms: pi loads that file more than once (`moduleCache: false`), which is
why `providerIsLocal` is a pure function "of its arguments and the filesystem, **never of this
module's state**". `taintSession()` imported by `secret-routing.ts` writes an instance nothing
reads. Separately, and more damaging: `taintFromTranscript` (`:588-613`) replays
**`item.type === "toolCall"` only**, and `compaction-summarizer.ts:495-505` takes its *only* taint
input from that function. A content-borne taint is by definition the case where no tool-call shape
matched (§1's own examples). So on `reload`/`resume`/`fork` the session returns clean with the
secret still in its context, and compaction will summarise it with a remote model. Assertion 9
names no mechanism and cannot pass.
The cheaper shape already exists in the harness: `pi.appendEntry` + a second clause in the single
derivation function. One concept, no new file, no Nix-owned state, and the summarizer inherits the
fix for free. This also deletes decision 4, `sessionIsTainted` and `taintSession`.

**Z-B2 — Five of the seven new options have no path into the extension.**
§6.1 option table, §6.5 wiring, §11. The extension is a copied `.ts` (`default.nix:742-753`) that
can read `models.json` and nothing else the module generates; `pi.getSettings()` exists
(`extensions.md:2151`) but returns pi's own typed settings, and there is no `mkOption` in this
module to give a wrong-typed value a build error (`default.nix:406` already records the hazard: a
typo in a constrained value "is silently permissive, not loudly wrong"). So `pi.classifier.enable`
"off means the extension registers nothing" is an assertion the code cannot honour, and
`confidence`/`maxBytes`/`timeoutMs`/`defaultRemote` are decorative.
The fix is deletion, not transport: (a) `pi.classifier.enable` is *already observable* as the
presence of `providers.typesafe` in the same `models.json` the new file will read for
`providerIsLocal`; (b) the three numbers are constants nobody has validated and belong in the
source, matching predecessor decision 9; (c) `pi.routeModel.enable` needs no runtime read — Nix
already decides selectability by putting `route/auto` in `enabledModels`, so registering the
virtual model unconditionally is harmless. That collapses the three-way off-switch matrix into one
derived condition.

**Z-B3 — The classifier is a new egress for the material the design exists to withhold, and §9 has
no bullet for it.**
§1, §3 `adjudication`, §6.2, §7, §9. Up to `maxBytes` = 16 KiB of a prefilter hit is POSTed to
`https://jev.titan.arrieta.eu/v1/systemone`, including on local sessions. No decision row, no §9
bullet, no statement of retention, and P6 admits the path may be the public internet. A design
whose G4 is "no crossing, enforced before egress" adds a crossing it does not account for.
The alternative all three reports left under-priced: pi already supports **local** decision models
on the same `typesafe-system-one` API over a local llama.cpp router (`docs/llama-cpp.md`
"Classification"; `models.md:174`), and llama.cpp ignores `apiKey` unless started with `--api-key`.
A local classifier deletes the WAN egress, the `!command` key machinery, the `authHeader` question,
P6 and most of P2 — a *config* choice instead of a design liability.

**Z-B4 — `model_select` is mis-described, and patching it as written inverts the gate in the one
state the router exists for.**
§6.4. Verified: `ctx.model?.provider` appears at exactly three sites (`:629` `updateStatus`,
`:645`/`:648` `session_start`, `:670` `tool_call`). `model_select` reads `event.model` (`:698`) —
the **target** — and reverts to `event.previousModel ?? taintedFromModel` (`:704`). Both halves of
the sentence are wrong, and applied literally the change means a tainted operator selecting
`route/auto` — the only safe destination — is refused and reverted, because provider `route` is
absent from `models.json` and therefore "remote".
The guard currently has one predicate ("is the thing in context local"). The fix needs a second,
narrower rule for the *target* question: the guard's `model_select` check stays about the target
and admits a virtual model that is provably local-while-tainted; `dispatchedProvider` is used only
where the question is what is in context. Without it, G5 is unreachable through `/model`, which is
the only path an unrouted operator has.

### Majors

**Z-M1 — G6 is false as written.** Decision 7 routes from `enabledModels`, which §9 bullet 5
documents as holding two non-ZDR remotes. Assertion 6 tests the weaker property. Either G6 is
restated as "the router reaches only what `enabledModels` lists", or the router reads the declared
set. Stage 5 M1, Stage 6 and Stage 7 agree; it survives unmoved.

**Z-M2 — `maxBytes` turns the motivating case into a pass.** The prefilter scans everything,
adjudication sees the first 16 KiB, and the action table's "not secret" outcome passes the *whole*
blob. A build log with the echo at byte 60 000 is adjudicated on a prefix that does not contain the
hit and forwarded in full. Stage 5 filed this as a nit ("truncation is a logging decision"); that
is wrong — it is a hole in G4's headline case. Stage 6 and Stage 7 have it right.

**Z-M3 — `route()`'s contract is under-specified against the harness.** `virtual-models.md`
`:65,71-72,84,86,90`: the return is `{ model, thinkingLevel }`; `previous` is the **latest
successful** response; `retry` should prefer `failed`; `route()` throwing or returning a model
without credentials *ends the request with an error response*. The pseudocode returns `previous`
for both reasons, returns no thinking level, and has no `previous === undefined` case. Also:
virtual-model `state` is written **only** by `route()`'s return, so `/route-pin` needs a staging
channel (module state survives `/tree` navigation, contradicting §6.3's claim) — another reason the
ledger, not a second state slot, should carry it.

**Z-M4 — Phase 1 ships the highest-false-positive change with no escape hatch.** §5a puts
withholding in phase 1; §9 bullet 3 offers `/route-pin local` as "the escape hatch" and that is
phase 2. On an unrouted remote session (which §9 bullet 4 says still gets withholding) the human
remedy is `/model <local>`, and nothing says the operator is told. Either phase 1 is log-only, or
the pin ships with the detector.

**Z-M5 — Adjudication cost is per hit, not per result, and the declared deadline is unachievable by
default.** Verified in pi-ai: classifier requests go through `postJsonRequest`, which sends bearer
auth and retries `maxRetries: 2` with **a fresh timeout per attempt** (`api/json-request.js:38-80`).
So `timeoutMs = 1500` means up to three attempts plus backoff inside a handler that blocks the agent
loop, and §6.2's "one `classify()` per prefilter hit" multiplies it by the hit count. `ClassifierOptions`
does carry `timeoutMs`/`maxRetries` (`pi-ai/dist/types.d.ts:48-105,227`), so the fix is one line the
design must state — plus one adjudication per result, which is also what §12 item 4's cited
precedent (`jev-router.ts`) actually does.

**Z-M6 — The detector's absence is silent, and this repo has already paid for that failure class.**
`default.nix:736-738`: "pi does not fail a switch over that — it reports a failed extension and
loads the rest — so the symptom is a silently missing taint gate, the worst failure this pair can
have", and `:719-725` records `compaction-openrouter.ts` overriding the taint-aware summarizer "in
whichever order the two load". The design adds a third file that imports the guard, whose own §10
says a broken named import is *not* a load error, and §6.5 says `piExtensionNames` order is
irrelevant. Absence of the detector is invisible to the operator and unasserted in §10. Structural
fix: the file must announce itself (one status key or one `session_start` notify) so that a
non-loading detector looks different from a working one, and the harness must assert the
announcement. Nothing in the three prior reports names it.

**Z-M7 — The gated set is narrower than the goal text.** G3/G4 say "a tool result" and "content".
Decision 10 gates `read`/`bash`/`grep`. Verified bypass on this host family: `codemode` scripts
resolve `bash` to `{ output, … }` with up to 1 MiB (`codemode.md:43`) and can return arbitrary text
as the `codemode` result, which is not in the gated set; MCP (`mcp.md:260-263`), web fetch
(`pi-web-access`), and subagent results are the same shape. Either the gate widens to every
text-bearing result or G3/G4 are scoped to the three tools in the goal text.

**Z-M8 — The option surface is larger than the decision content.** Seven options, three
off-switches, three unvalidated constants as public API on day one, and `defaultRemote`
re-implements "first allowlisted remote" which the candidate order already decides. The honest
surface is: one derived switch, `baseUrl` and the key (which have a real consumer: pi), and
constants in the code.

**Z-M9 — Reuse left on the table.**
- `ctx.scopedModels` (`extensions.md:1220`) is the resolved, minimatch-applied, `--models`-aware
  view of `enabledModels`, and `virtual-models.md:1-4` confirms virtual models appear in scoped
  models — so `route/auto` needs no second reader. Trap worth one line: empty scoped list means
  "everything usable", but the router is only reachable when `route/auto` was scoped, so the empty
  case is unreachable-by-construction for a routed session.
- The candidate-resolution loop ("first with resolvable credentials, else local, else error") is
  `compaction-summarizer.ts:317-360` verbatim, including the measured lesson that
  `getApiKeyAndHeaders` resolves without validating. It should be one shared function.
- Candidate lists should come from `ctx.modelRegistry.getAll()` filtered to chat models — the
  registry already knows a model is a classifier, which is exactly what `localOnly` and the
  summarizer's local list need.

### Deltas from Stage 5 (recorded disagreements)

- **Stage 5 M3 (adding `typesafe` corrupts the other consumer of the provider list) — overstated.**
  The guard's gate is unaffected: no chat model is dispatched to `typesafe`, so "declared = local"
  still holds for reads. The real damage is narrower: `localHint()` (`:250-253`) would tell the
  operator to "read it under typesafe", and `localSummarizers` (`compaction-summarizer.ts:241-268`)
  would put `typesafe/jev-latest` into the compaction candidate loop, where `compact()` fails and
  burns a bounded attempt. Fix by type-filtering candidate lists from the registry — not by
  redefining "local" at the guard's reader.
- **Stage 5 M5 (drop `pin`/`/route-pin` as speculative) — wrong.** The pin is the repair for two
  *permanent* blockages the design itself creates: (i) a false-positive withhold on a remote
  provider where the placeholder forbids retry (Z-M4), and (ii) the guard's `tool_call` refusal of
  every secret-path read while the router has dispatched remote (`:670-689`). Without a "stay local
  from now on" command, G5's promise is contradicted in the inbound direction. `/route-status` *is*
  speculative: the footer already carries selected, dispatched and taint-with-reason. Keep the pin,
  drop the status command, carry the pin in the same ledger as the taint.
- **Stage 5 M1, M2, M4, M6, M7, M8, M9 — hold.**

---

## 2. Audit of Stage 6 (comprehension)

| # | Stage 6 finding | Verdict | Why |
|---|---|---|---|
| C1 | "names only what changes" but cites decision numbers with no path/link | **Holds** (Major) | `decision 6`, `decision 5 of 2026-12-02`, `§2a`, `§12 open item 6` are unqualified and, because both documents share §7/§9/§12 and two decision tables, several resolve to the wrong local target. One-line grammar rule fixes it. |
| C2 | `taint` defined only by reference | **Holds**, subsumed | Worse than stated: the "unchanged" mechanism does not cover the new taint at all (Z-B1). |
| C3 | G1/G2 undefined; G6 defined in terms of G1 | **Holds** (Major) | See §0. Acceptance-relevant, and G6 is false anyway (Z-M1). |
| C4 | `ZDR` unexpanded, `piZdrRemoteModels` undefined | **Holds**, sharpen | It is a module-level literal (`default.nix:78`), not a `pi.*` option — §12 item 1's fix is "decide whether the literal or the live list is policy". |
| C5 | §5 diagram's "declared allowlist" vs decision 7 vs G6 vs §9.5 | **Holds** (Major) | Same content as Z-M1. |
| C6 | "fail-open" and "fail-closed" used for opposite postures | **Overstated** (Nit) | Both are correct on different axes (default destination vs unknown-dispatch). Reads badly; does not mislead an implementer. |
| C7 | Decision 5's safety argument covers only `tool_call`, while `model_select`/`session_start` can fire before any assistant message | **Wrong as stated** | On `resume`/`reload`/`fork` the transcript does hold assistant messages, so `dispatchedProvider` resolves. On a fresh session `model_select` can fire before any assistant message, but the session cannot be tainted yet. The real `model_select` defect is target-vs-context (Z-B4). |
| C8 | Decision 12 vs G5: does a mid-turn taint route local immediately? | **Holds** (Major) | Unreconciled: the honest answer is "the withhold protects the current turn; the model moves at the next user request". |
| C9 | Placeholder and §9.3 name `/route-pin`/`route/auto` for sessions that may not have the router | **Holds** (Major) | The placeholder also addresses the *model* and offers a remedy only a human can perform. |
| C10 | Two escape hatches (`/secret-guard-clear` vs `/route-pin local`), unclear which applies | **Holds** (Major) | The doors have opposite risk: the pin holds a session local; the clear re-opens remote dispatch. |
| C11 | A hit beyond `maxBytes` is adjudicated on a prefix that excludes it | **Holds — blocker, not Major** | Same as Z-M2. |
| C12 | Which probability `confidence` compares, how `text` binds, what `state` holds | **Overstated** | The API is documented and the backticked-key convention is shown in `jev-router.ts`. Two lines fix it — and one of them matters more: `maxRetries: 0` (Z-M5). |
| C13 | "Logged" has no destination, format, or retrieval | **Holds** (Major) | Host-native reuse: `pi.appendEntry` + `registerEntryRenderer` gives a durable, branch-scoped, TUI-visible record with no new file. |
| C14 | P2 has no sanctioned fallback if it fails | **Holds**, cheaper than stated | Local llama.cpp decision models reach the same API. Also the `authHeader` "open question" is answerable from code today (`classifier-shared.js:11-17` → `json-request.js:48` sends `authorization: Bearer`), so that paragraph and part of P2 should be deleted. |
| C15 | jev accuracy attributed to "the release notes" with no source | **Holds** (Major, evidence) | Consequential numbers behind decisions 2/3/8/9, uncheckable. |
| C16 | `pi.enable` never defined | **Overstated** (Nit) | It exists (`default.nix:55-66`). One clause fixes it. |

---

## 3. Audit of Stage 7 (three critics)

| # | Stage 7 finding | Verdict | Why |
|---|---|---|---|
| B1 | Detector taint does not survive reload/resume/fork | **Holds — Blocker** | Verified independently (Z-B1). Addition: the existing replay uses `getEntries()`, not `getBranch()`, and `extensions.md:2193` says to rebuild from the branch. Extending it inherits over-taint from abandoned `/tree` branches — the cheap direction, but it must be a stated decision. |
| B2 | Nix options have no delivery path | **Holds — substantive** | Extensions are copied files; the only generated artifacts are `settings.json` and `models.json`; the module has no `options` at all. The critic's proposed fix (a generated artifact in the store dir) is the expensive one and re-introduces the second artifact the predecessor deleted. Deletion instead (Z-B2). |
| B3 | `model_select` mis-described; patch breaks `route/auto` | **Holds — Blocker** | Verified exactly (Z-B4). The three-category predicate is the right shape. |
| B4 | Adjudication is an unlisted egress | **Holds — Blocker for acceptance** | The 2026-12-10 decision covered fail-open posture, not this. Mitigation cheaper than either critic implies (Z-B3). |
| M (maxBytes) | Truncation silently defeats G4 | **Holds — Blocker-grade** | Z-M2. |
| M (compaction) | Compaction is the largest egress, not in §11, not wired | **Holds — rationale corrected** | Verified: `compaction-summarizer.ts:361` calls `compact()` with a physical model directly, so compaction never passes through `route()` when this extension is installed. The summarizer re-derives the **shape-table** taint only (`:495-505`). The critic's "for a clean session on `route/auto` the router would have kept it local" is wrong under decision 8's fail-open default (clean ⇒ remote either way). The correct claim: a detector-only taint is invisible to the summarizer (leak), and a pinned-local clean session still summarises remotely (inconsistency). |
| M (enable matrix) | "router only" reachable by two option values | **Holds** | Resolved by the same deletion as Z-B2. |
| M ("a miss is auditable") | Logging only hits cannot attribute a miss | **Holds** (Major) | Logically airtight. Stage 5 missed this. |
| M (adjudication cost) | Per-hit, uncapped, blocking | **Holds — worse than stated** | `maxRetries: 2` with a fresh timeout per attempt, so `timeoutMs: 1500` is up to three POSTs plus backoff per hit. |
| M (deadlock with no local model) | Tainted + no local credentials ends the session | **Partially overstated** | `/secret-guard-clear` behind `ctx.ui.confirm` (`:758+`) is the exit. What is still wrong is §7's "throw" row, which contradicts decision 8's posture. Fix the row, not the architecture. |
| M (G6 vs §9.5) | Document contradicts itself about G6 | **Holds** | Z-M1. |
| M (`ctx.scopedModels`) | Wrong mechanism; `--models` ignored; empty means everything | **Holds — reuse** | Z-M9, including that the empty case is unreachable for a routed session. |
| M (tool_result chain ordering) | "asserted in the harness" cannot be asserted; load order not in the design's favour | **Holds — repo has precedent** | `extensions.md:414,420` plus `default.nix:719-725`, where this repo already lost the ordering fight. §6.5's "order is irrelevant" is true for the router's getters and false for the detector's transformation. |
| M (gated set excludes other content paths) | subagent/web/codemode/MCP unadjudicated | **Holds** | Z-M7, with `codemode.md:43` as the sharpest on-host instance. |
| M (79% does not transfer; §12.2 cannot measure recall) | **Holds** (Major, acceptance) | Not architecture, but it is what the operator is asked to accept a leak-cost against. |
| M (false-positive exposure under-estimated) | **Holds, now concrete** | This repo's own `modules/home-manager/pi/AGENTS.md:88` contains `echo "password=$(gh auth token)"`, `shell.nix:426` the same, and `default.nix:305-334` contains `publicApiKey`/`apiKey =`. With a case-insensitive `api[_-]?key`, reading the file that *defines the classifier's own key* is a prefilter hit. The routine work of this repo is the FP population. |
| Nits | `classifier/jev-latest` not a model id; wrong citation; `taintedFromModel` unset; pruner mechanism; `return previous`; P3/P4 premises; `structuredContent` dropped | **Hold** | Built-in model is provider `typesafe`, id `jev-latest`. The `structuredContent` drop is worth keeping: a silent side effect of replacing `content` that the design should own deliberately. |
| Structural Blocker (§9 silent on the new data path) | **Holds** | Same as Z-B3. |
| Structural Major (dangling `§9 bullet 8`) | **Holds** (Nit-to-Major) | Resolves to this document's own six-bullet §9; the qualifier rule fixes it and Stage 6's C1 too. |
| Style Blockers (unqualified cross-refs; four names for one policy set) | **Hold**, second is substantive | "Declared list" vs "live list" is the G6 contradiction wearing a vocabulary problem; fixing the term does not fix Z-M1. |

---

## 4. Findings all three reports missed

**X1 — The guard's inbound gate is what makes G5 unachievable, and nobody names it.** On a routed
session the router dispatches remote by default (decision 8). In that state `tool_call` refuses
every secret-path read (`sops-routing-guard.ts:670-689`) and the refusal tells the operator to
"read it under `<local provider>` instead" — a provider they cannot select without leaving
`route/auto`. Adding the router therefore *increases* the number of `/model` round-trips the design
exists to eliminate: for reads, the operator must leave the virtual model. G5 is only true
outbound. A "stay local" command is load-bearing, and `localHint()` needs a route-aware variant.

**X2 — The detector's absence is indistinguishable from a clean session.** `default.nix:719-725,
736-738`: a broken sibling import yields "a silently missing taint gate, the worst failure this
pair can have". Nothing in §7 or §10 covers "`secret-routing.ts` did not load". One status key or
one `session_start` announce plus one harness assertion closes it.

**X3 — The classifier's transport retries behind the design's back.** `json-request.js:38-80`:
`maxRetries: 2` by default, fresh `timeoutMs` per attempt. The design must pass `maxRetries: 0` and
say so; otherwise one hit can occupy the loop for ~4.5 s plus backoff.

**X4 — `pi.classifier.enable` already has a carrier, and using it removes three options.** The
`typesafe` block is emitted only when the flag is on, so `providers.typesafe` in `models.json` *is*
the flag, in the file the extension must already read. That retires `pi.classifier.enable` and
`pi.routeModel.enable` as runtime inputs and, with the constants in the source, reduces the option
surface from seven to two plus the key.

**X5 — A local classifier is a configuration, not a research project.** `llama-cpp.md`
#Classification: decision models answer natively through llama.cpp's `/v1/systemone` with the
`typesafe-system-one` API, and llama.cpp ignores `apiKey` unless started with `--api-key`. On a
host family that already runs a self-hosted inference server, this converts Z-B3 into a `baseUrl`
choice — and deletes the key machinery, P6 and half of P2.

**X6 — `route/auto` could be registered under an existing provider id, and that would be a leak.**
`virtual-models.md:4` permits listing a virtual model under any provider, "including one with
physical models". Registering it under a local provider id (already in `models.json`) would make
`isLocalProvider(ctx.model.provider)` return **true** while the router dispatched a remote. Record
this as rejected, or someone will call it a simplification.

**X7 — The harness has no seam for the classifier, so eight of §10's ten assertions cannot be
written as stated.** `scripts/pi-secret-guard-tests.mjs:27-57` drives handlers by importing the
extension's default export. `classify()` arrives through `ctx.modelRegistry`, which the fake `ctx`
would supply — feasible, but only if the design names the seam ("the classifier is reached in
exactly one function, so a test can replace it") and states that no assertion may touch the
network.

---

## 5. The minimal set before operator acceptance

1. **One derivation, not two truths.** Delete decision 4 and the two state exports; record a
   detector taint with `pi.appendEntry` and extend `taintFromTranscript` with (a) the ledger and
   (b) the withheld-placeholder marker. *(Z-B1, Z-M3, compaction gap)*
2. **Decide the adjudicator's egress.** Either a local decision model over `typesafe-system-one`,
   or hit-window payloads plus a §9 bullet stating what leaves, where, retained how long. *(Z-B3)*
3. **Fix the guard patch's description, and give the target question its own answer.** Three
   `ctx.model.*` sites, not four; `model_select` keeps `event.model` and must admit a
   provably-local-while-tainted virtual model. *(Z-B4)*
4. **Shrink the option surface to what has a consumer.** Derived enable from `models.json`,
   constants in the code, candidates from `ctx.scopedModels` + `ctx.modelRegistry.getAll()` filtered
   to chat. *(Z-B2, Z-M8, Z-M9)*
5. **Out-of-band truncation and per-hit cost.** A verdict on a prefix is never a verdict on the
   whole (a hit beyond the cap taints); one adjudication per result; `maxRetries: 0`. *(Z-M2, Z-M5)*
6. **Either phase 1 is log-only, or the pin ships with it.** *(Z-M4)*
7. **Say the mechanical things once:** the qualifier rule for inherited `§N`/`decision N`, G1/G2,
   `ZDR`, `piZdrRemoteModels`'s real home, `/route-pin`'s staging channel, the no-load
   announcement, and a log destination (`appendEntry`). *(C1, C4, C13, X2)*

---

## Verdict

**Not ready for operator acceptance.** The gate point (`tool_result`), the monotonic classifier rule
(decision 3), and `dispatchedProvider` (decision 5) are the right architecture and survive
verification; the document is otherwise unimplementable in its two load-bearing mechanisms (the
taint cannot be shared or re-derived as specified, and five of seven options have no runtime
carrier), it adds an unaudited egress for candidate secret bytes, and its phase-1 delivery ships
the highest-false-positive change with the escape hatch deferred to phase 2. Items 1–3 of §5 are
the gate; 4–7 are a single revision pass.
