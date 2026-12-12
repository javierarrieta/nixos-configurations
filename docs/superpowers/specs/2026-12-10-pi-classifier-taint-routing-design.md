# Classifier-Driven Taint Detection and Model Routing for pi

**Date:** 2026-12-10
**Updated:** 2026-12-11 — passes 2 and 3; §12 records what each round changed.
**Status:** draft, reviewed twice — reports in
`docs/superpowers/reviews/2026-12-10-pi-classifier-taint-routing/` (`round2/` for the
second pass)
**Plan:** `docs/superpowers/plans/2026-12-11-pi-classifier-taint-routing-implementation.md`
— step order, per-step verification, and the gate before phase 2.

**Supersedes:** nothing. **Extends** `2026-12-02-pi-secret-provider-routing-design.md`;
that document's decisions 1-10, its §7 failure table, and its §9 limits stay in force.
Read it first; this document names only what changes.

Reference grammar: bare `§N`, `§N.M`, `decision N` and `assertion N` refer to this
document, as does `P<n>` to the probe table in §10; `§Na` is an ordinary section number.
Anything inherited from `2026-12-02-pi-secret-provider-routing-design.md` is prefixed
`2026-12-02`.

## 1. Problem

The 2026-12-02 gate decides from **the shape of a request** — the path in a `read`,
the tokens in a `bash` command, the root of a `grep`. It never looks at what came
back. Three consequences, all already on the record in that document:

- 2026-12-02 §9 bullet 3 — an evasive caller is not stopped. `terraform output`,
  `journalctl -u x | grep password`, a build log that echoes an environment variable:
  none of them match a path or a command table, so none of them taint. Under a remote
  provider, their output goes straight into a third-party context. (`kubectl get secret`
  is in the table, so the request side does catch that spelling — what it cannot catch is
  the reply, which is the gap G3 closes.)
- 2026-12-02 §9 bullet 4 — expansion is invisible. `echo $TOKEN` never shows its
  value to a guard that reads command text.
- 2026-12-02 §9 bullet 8 / §12 open item 6 — payload-level egress is not inspected.
  Deferred there for a good reason: `before_provider_request` may carry only the new
  part of a continuation, so the outbound payload is not reliably the transcript.

Separately, the gate **reacts**. `model_select` is notification-only (2026-12-02
decision 6), so the only refusal available is to revert a switch the operator already
made, via `pi.setModel()`, which can fail. "Which model am I on" remains a manual
decision the operator makes with `/model` and `Ctrl+P`, and the guard's job is to undo
it when it was wrong.

And 2026-12-02 §12 open item 1 is still outstanding: `piZdrRemoteModels` is a scope
that looks like a policy. Nothing enforces it.

A classifier in the path and a router in front of the model close these five problems,
with one limit that must be stated where the claim is made: content is judged as it
enters the context, not in the outbound payload, so the third problem above is narrowed
rather than closed (§9 bullet 9).

Why a classifier and not just the pattern scan: the scan alone fires on 12.7% of this
repository's own tracked files, and because they are committed files every one of those
hits is a false positive. Withholding on the scan alone would blind the agent on about
one file read in eight. The classifier exists to clear that population; §8 records the
measurement and the rejected alternative. `https://jev.titan.arrieta.eu` runs
**jevos-v5** — a 17-layer OpenVINO INT8 classifier serving the TypeSafe System One
API (`POST /v1/systemone`: a `state` plus typed `bool`/`choice`/`score` questions,
returning probabilities, no generated text). It is self-hosted, costs nothing per
call, and answers in 28-130 ms of CPU per single-question call on **titan**
(measured 2026-12-10) — which is **not** what a client waits. Measured round trips on
2026-12-11: **0.40 s and 0.42 s** from the llm01-side workspace, and **0.55 s and 0.59 s**
from a second host over a different route; four calls, all 200. The gap to 28-130 ms is the
network, and it is the number that decides `TIMEOUT_MS` (§9 bullet 13). It shares no accelerator with
any chat model, so adjudication can neither starve halogen nor be starved by it. pi
supports the API natively: `typesafe` is a
built-in provider whose `jev-latest` model uses `api: "typesafe-system-one"`,
reachable from extensions through `ctx.modelRegistry.classify()`.

## 2. Goals

G1 and G2 are 2026-12-02's goals and stay in force, restated here because both are
premises this design depends on.

**G1 — declared scope.** The remote models pi offers are limited to the endpoints the
operator treats as zero-data-retention. A declared scope, not an enforced boundary;
2026-12-02 §4 decision 4 states what enforces it (nothing). G6 narrows that gap for
routed sessions only.

**G2 — no crossing.** A secret read under a self-hosted provider cannot reach a remote
provider's context in the same session: the switch is refused and reverted, and the
operator is told what to do. G3 and G4 extend G2 from the request to the reply. §6.4 is
what keeps G2 true when the taint originates in a detector rather than in a request,
and that is the reason the guard's live readers are changed rather than only the
derivation.

**New goals.**

- **G3 — content-aware taint.** A `read`, `bash` or `grep` result that actually
  contains secret material taints the session, whether or not the command that
  produced it matched a table.
- **G4 — no crossing, enforced before egress.** On a remote provider, content the
  classifier identifies as secret in a gated tool result is withheld from the request
  that would have sent it. Not reported after the fact — prevented.
- **G5 — automatic selection, outbound.** On a virtual model, the operator does not
  touch `/model` to stay inside policy: taint moves the session to a self-hosted model
  by itself. Inbound — reading a secret path on a routed session — the operator uses
  `/route-pin local`, one command, which keeps `route/auto` selected.
- **G6 — the scope becomes enforced for routed sessions, and visibly.** On the virtual
  model the router never exceeds the session's resolved scope. That scope is the policy
  (operator, 2026-12-11), so `/scoped-models` or a `Ctrl+S` save during the session is not
  an exception to the goal — it is a policy change, made by the operator. What makes G6
  honest rather than merely worded is one `session_start` warning: if the resolved scope
  names a remote that `piZdrRemoteModels` does not, say so once. That reuses an invariant
  this repo already asserts (`scripts/pi-secret-guard-tests.sh` checks the summarizer's
  remote candidates against the same list), and it is what lets §9 bullet 5 say "nothing
  warns" no longer.

**Constraints inherited from 2026-12-02.** Both hosts that run pi get this from one
declaration, it survives a Nix switch, and nothing that makes it work lives in
`~/.pi/agent` as state Nix did not generate.

## 2a. Non-goals

- **The classifier is not a security boundary.** It is a yes/no detector bolted onto a
  heuristic gate that is itself, per 2026-12-02 §2a, not a boundary against a hostile
  model. It adds recall. It removes none of the **request-side** limits: 2026-12-02 §9
  bullets 3, 4 and 8 are addressed on the reply side, for gated tools, and stand as
  written for every other path (§9 bullets 6 and 9).
- **The classifier never loosens policy.** See decision 3. This is the load-bearing
  constraint of the whole design.
- **Complexity-based model selection is not here.** The router built here answers
  "which model is *allowed*"; "which model is *worth it*" is a later change that
  reuses the same router and the same ledger. Nothing here blocks it.
- **No prompt-injection detection on fetched web content.** Different question,
  different failure mode, separate change.
- **No secret is managed here.** Unchanged from 2026-12-02 §2a.

## 3. Terms this document depends on

**selected model.** What the operator chose. `ctx.model`. Under a virtual model this
is the virtual model, whose provider is the router's own provider id and appears in
no `models.json`.

**dispatched model.** The physical model that actually answered. `session-format.md`:
the latest `model_select` entry is the selected model, "which may be a virtual
model; assistant messages then name the physical model that answered". Recoverable
from the last assistant message on the branch.

**local provider, remote provider.** As in 2026-12-02 decision 1: a provider named in
`models.json` is local, every provider not named there is remote. This document adds
one provider to that file — `typesafe`, the classifier — and it is neither a local
nor a remote chat endpoint: it serves no chat model, so it is excluded by name
wherever a chat model is chosen (decision 14). §9 bullet 11 records what its presence
in that file does to the guard's trust boundary.

**routed session.** A session whose selected model is `route/auto`. G4, G5 and G6
bind only there; G3 binds on every session.

**branch.** pi's transcript branch as `session-format.md` names it. "The last entry on
the branch" means the branch the current session is on.

**ledger.** The entries a routing decision reads, plus the transcript they live in — not
a side file. Two families, and the split matters:

- **recorded routing entries**, appended with `pi.appendEntry`:
  `{ type: "custom", customType: "secret-routing.taint", data: { reason, from } }`,
  `{ type: "custom", customType: "secret-routing.clear", data: {} }`,
  `{ type: "custom", customType: "secret-routing.pin", data: { pin: "local" | "none" } }`.
  `off` writes `"none"` rather than removing anything: the fold takes the last pin entry,
  and an entry that says "no pin" is the only way a later one can override an earlier one.
  `pi.appendEntry` wraps them: a fold that switches on `entry.type` finds `"custom"` and
  nothing else, so the writers and the fold agree on `customType`. Those three
  `customType` values are the only entries the derivation and the pin read; pi writes its
  own `custom` entries on the branch (virtual-model state), and the fold skips them.
- **transcript entries**: messages, including a shape-table match on a `toolCall`.

The scan log (`secret-routing.scan`) and the adjudication record
(`secret-routing.adjudicate`) are appended for measurement only and are **never read**
by the derivation or the router. That separation is what keeps the cache key small and
the fold linear, and it is why "log every scan" does not cost a transcript walk per
tool result.

A withheld-result placeholder is not a ledger entry: it is the model-facing replacement
text, and the taint it implies is recorded by the `secret-routing.taint` entry written
beside it.

**taint.** Derived in **two arms**, because the two callers need opposite properties and
a single fold cannot give both:

- **`taintFromTranscript(ctx)` — conservative replay.** Walks **all** entries
  (`getEntries()`, abandoned `/tree` branches included), folds the recorded
  `secret-routing.taint` entries, replays the shape table including the
  filesystem-dependent `grep` arm, and **ignores `secret-routing.clear`**. Run at
  `session_start` and by the summarizer. This is the shipped behaviour plus the one
  thing the detector needs it to see, and it is deliberately conservative: a reset that
  reached compaction would ship a cleared-but-still-secret transcript to a remote
  summariser — the one loosening direction the design does not allow.
- **`sessionTaint(ctx)` — reset-aware fold.** Walks **the current branch only**
  (`getBranch()`), folds the recorded `secret-routing.taint` and `secret-routing.clear`
  entries in order (a clear resets everything before it *on that branch*, including the
  recorded `from`), and returns `{ tainted, trigger? }`. Run by the guard's three live
  readers and by `route()`.
  **It folds recorded entries only — it does not replay request shapes.** The replay is
  what would make a *blocked* read taint: the assistant's `toolCall` is already in the
  transcript when `tool_call` blocks it, and a blocked call produces no `tool_result`, so
  the replay cannot tell an attempted read from a completed one. Taint means secret
  material is in context; an attempt the gate refused put none there, and tainting on it
  would pin a session local and make the footer say "secrets in context" about a call that
  never ran. Both gates write an entry at the moment they actually taint, which is what
  makes the entry-only fold complete.
  **It fails closed on the two states the shipped fold already fails closed on**: an
  unreadable transcript and an unexpected shape both return tainted, with the reason as
  the trigger. "Cannot derive" is exactly the state a secret hides in, and an arm that
  folded those to clean would turn a corrupt transcript into a gate that silently opens.
  No filesystem read is involved, so `secretReasonForToolCall` keeps its `replay: boolean`
  and needs no third mode.
  **A transcript recorded before this change is healed once, at `session_start`**: if the
  conservative arm finds a taint and the branch carries **neither** a `secret-routing.taint`
  nor a `secret-routing.clear` entry, one taint entry is appended with the derived reason
  and no `from`. That is what keeps G2 across the upgrade without a shape replay in the hot
  path, and the "neither kind of entry" condition is what stops a later resume from undoing
  a clear by healing again.
  The guard writes a `secret-routing.taint` entry at the moment it taints, which is what
  makes a request-side taint visible to all three readers — today it only sets a module
  flag, and a flag the fold cannot see would re-open G2 the day the readers changed. At
  `session_start` the conservative arm's answer drives the notify (and the heal above),
  and nothing else — so a taint only the filesystem arm or an abandoned branch would
  produce is not a gate during the session. Recorded as an accepted limit in §9 bullet 14.

Both are pure functions of their inputs. `sessionTaint` is memoised **incrementally**: it
keeps `(leafId, lastFoldedEntryId, tainted, trigger, from)` and folds only the entries after
`lastFoldedEntryId`, re-walking the branch only when the leaf changes. Because the fold now
reads only the three routing customTypes, the watermark tracks those and nothing else: a new
`toolCall` cannot change the answer, and a scan-log entry costs one skip rather than a
re-walk. The filesystem never enters the hot path: only the conservative replay reads the
disk, and it runs twice a session.

**detector.** The `tool_result` handler: the prefilter plus one adjudication. Distinct
from **the classifier**, the `bool` model it calls. Accuracy figures belong to the
classifier; recall of the composite is unmeasured (§9 bullet 1).

**jev.** The classifier endpoint, `https://jev.titan.arrieta.eu/v1`, operator-owned and
in the same trust domain as halogen: the transcript already goes to a model the operator
owns, on the same terms, so adjudicating there is not a crossing in the sense a provider
is. The **transport** is a separate question — the default hostname is public, and §9
bullet 7 records what that does and does not change. What is new is narrow: a *local*
session, which today sends nothing anywhere, sends its hit windows to jev for judgement.

**router allowlist.** The session's resolved scope —
`ctx.scopedModels`, which pi resolves at **session start** from `--models` and
`enabledModels` (`extensions.md:1220`). It is the policy (operator, 2026-12-11): what it
names may be routed to, what it does not may not, and there is no second authority to
compare it against. `piZdrRemoteModels` seeds `enabledModels` and every Nix switch
re-asserts it, so a Nix change reaches the router at the **next session**, not
mid-session. Two things change the scope live: `/scoped-models`, and a `Ctrl+S` default
save, which appends the saved model to a non-empty scope (`agent-session.js:2167-2179`).
Both are then also policy, deliberately.

**ZDR.** Zero data retention, as 2026-12-02 §3 defines it: the provider keeps no copy
of the prompt and cannot be compelled to produce one. This document adds one
operational test on top — the operator has read the terms and treats the endpoint as
not retaining request bodies — and does not widen or narrow the term.
`piZdrRemoteModels` is the declared list, currently four `opencode-go` models in
`default.nix`; it is a module literal, not a host option, and `enabledModels` is
derived from it.

**jevos-v5 accuracy, as published.** yes/no 79.6% on 999 hand-written questions,
88.8% on rules held out of that set, choice 73.5%, **score 48.3%**, agent-instruction
questions 74.0% on DynaBench (a benchmark of agent-directed instructions). Source:
jevos-v5 release notes, read 2026-12-10. 79.6% is the publisher's yes/no figure on their
own question set. Nothing in this document assumes it transfers to truncated,
code-heavy tool output; the labelled sample in §12 item 2 is what would replace it. Two design facts follow: use `bool`, and phrase questions
positively — the release notes call out negatively-phrased questions as a known weak
spot. `score` is not used anywhere in this design.

**prefilter.** A deterministic, in-process scan of a tool result that decides whether
the classifier is consulted at all. It is the recall bottleneck of G3 and it is the only
part that runs on every tool result. It produces **hits** or **vetoes**: a veto is
content that is secret-shaped and approved for disclosure, and §6.2 fixes the set and
the rule for adding to it.

**adjudication.** One `classify()` call per tool result, over that result's hit
windows, answering one `bool`.

References: pi's own documentation, as shipped with the pi package this flake pins —
`extensions.md`, `virtual-models.md`, `models.md`, `models-configuration.md`,
`session-format.md`, `llama-cpp.md`. They live under the pi package in the Nix store,
not in this repo.

## 4. Design decisions

| # | Decision | Choice | Why not the alternative |
|---|---|---|---|
| 1 | Where content is judged | **`tool_result`, before the next request is built** | The deferred 2026-12-02 §9 bullet 8 gate was `before_provider_request`, rejected because a continuation sends only what is new. `tool_result` is where content enters, it fires once per piece of content, and a handler may replace it. Judging at egress would re-judge the same transcript on every request of a turn. |
| 2 | What happens on a remote provider when adjudication says secret | **withhold the content** — replace the tool result with a placeholder | Tainting after the fact lets the true positive leak and only stops the next turn, which makes the detector a reporting feature. Withholding is the only thing that makes fail-open (decision 8) survivable inside G4's scope. |
| 3 | Classifier's authority | **monotonic: it may add a taint, never clear one** | A false taint costs friction; a false clear is a leak. `/secret-guard-clear` was deliberately put behind a `ctx.ui.confirm` (issue #204 F3) so that the party judging a false positive is a human. A 79% classifier must not hold the only key to the dangerous direction. Two hatches, and they are not interchangeable: `/route-pin local` relaxes nothing and is the safe one; `/secret-guard-clear` is the one that loosens, which is why it is behind a human confirm and why the model is never offered it. **The clear now persists**: it writes a `secret-routing.clear` entry rather than clearing a flag, a deliberate change from 2026-12-02 where it was live-only. It has to persist because the router derives on every request — a clear that lived only in memory would be undone by the next request rather than by the next restart, which is not a hatch at all. |
| 4 | Where the taint lives | **the ledger is the truth; module state is a cache of it** | `pi.appendEntry` records a taint — from the detector *and* from the guard's own shape-table gate — and the operator's clear; the two arms of the derivation fold those entries. **The guard's live readers must consult the derivation, not a private flag.** `tool_call`, `updateStatus` and `model_select` re-derive from the branch once their memo watermark is behind the leaf, so a detector taint on a local session refuses the operator's next model switch to remote in the same session. That is G2, and a derivation nobody reads does not deliver it. The alternative was exporting setters and getters from the guard, and it cannot work: pi loads each extension through its own jiti with `moduleCache: false`, so an imported setter writes a copy nobody reads (2026-12-02 precedent: `providerIsLocal`, `taintFromTranscript` are pure functions for exactly that reason). Duplicating the flag leaves two copies of one fact; importing it leaves three — the transcript, the guard's module state, and the importer's copy. |
| 5 | How the guard sees through the virtual model | **`dispatchedProvider(ctx)` — last assistant message on the branch; else unknown** | The guard asks `providerIsLocal(ctx.model?.provider)` in three places. A virtual model's provider is the router's id, absent from `models.json`, so `providerIsLocal` returns false and **every secret read under the virtual model would be blocked as remote** — the router would be dead on arrival. Falling back to "unknown" on the first request is safe: a tool call cannot exist before the first assistant message, so the `tool_call` gate always has a dispatched model to read. This works only because the virtual model's provider is one the guard cannot mistake for local; see §8. |
| 6 | Guard vs router authority | **guard stays authoritative and must work without the router** | A virtual model is opt-in per session. If the router were the boundary, selecting a plain model would drop the policy, which is weaker than today. The router is a convenience layer; the guard is the gate. |
| 7 | Router candidate set when clean | **the session's resolved scope, intersected with chat models, minus the router; the scope is the policy** | `ctx.scopedModels` is the one list pi resolves, and §9 bullet 5 records how it can gain a remote. A declared list that disagreed with the session's scope would be a second authority, and the operator's decision of 2026-12-11 is that there is one. 2026-12-02 decision 2 removed a generated `config.json` for the same reason. |
| 8 | Default posture | **fail-open: remote unless tainted** | Operator's call, 2026-12-10. Fail-closed would pin most sessions to the local model and would front-run the deferred complexity phase. Consequence recorded in §9 bullet 1. |
| 9 | What the classifier is asked | **one `bool`, positively phrased, over hit windows** | `score` is 48.3% — unusable. `choice` is 73.5% and adds labels nothing here consumes. Negatives are a documented weak spot. Windows, not the blob, because the payload is candidate secret material (§9 bullet 7). |
| 10 | When the classifier runs | **only on prefilter hits, only on `read`/`bash`/`grep` results** | A WAN round trip per tool call is not affordable, and 2026-12-02 decision 8 already fixed the gated set. `kubectl`, `terraform` and `journalctl` all arrive through `bash`, so the scope does not need to widen today. Other content paths are recorded in §9 bullet 9. |
| 11 | Classifier unreachable | **behave exactly as 2026-12-02 specifies, with one notify per session** | Classifier failure must not make the gate weaker than it is today. One notify per session, not per call. |
| 12 | Router on `continuation`/`retry` | **continuation → `previous`; retry → `request.failed ?? previous`; neither → normal selection** | `virtual-models.md`: switching between turns loses the prompt cache. `previous` is the latest *successful* response, so on a retry it may not be the model that failed; `failed` is. A taint discovered mid-turn therefore protects the current turn by withholding and reaches the router at the next user request. The model does not move mid-turn: a switch would discard the prompt cache on the turn that just got expensive. |
| 13 | jev wiring | **override the built-in `typesafe` provider's `baseUrl` in `piModels`** | `models-configuration.md:16` — "A built-in provider ID changes that provider", and `baseUrl` "Also applies to the provider's built-in models", so the catalog entry and the `typesafe-system-one` implementation survive. Declaring a new provider with `type: "classifier"` requires supplying a `classifiers` implementation, and `typesafe-system-one` is not exported for reuse. Probe P2 confirms before implementation. If it fails: declare the provider with an explicit classifier implementation, or run the classifier in-process (§12 item 5). |
| 14 | The classifier must not join `enabledModels` | **keep it in `piModels.providers` and exclude it from the `enabledModels` derivation by name** | `enabledModels` is derived from `builtins.attrNames piModels.providers` (`default.nix:117`); a classifier provider yields a `provider/*` pattern matching no chat model, and an unmatched pattern is a startup warning. A second attribute set would be a second list, and the predecessor deleted a generated artifact rather than keep two. The name in the filter is hardcoded, so a provider rename must be copied into the derivation — accepted, and commented there. |
| 15 | Provider categories | **three, not two: local physical, remote physical, routable** | "Routable" is a virtual model whose router provably selects local while tainted. `model_select` asks about the *target*, not about what is in context, so it needs this third answer: without it, a tainted operator selecting `route/auto` — the only safe destination — is refused and reverted. At runtime the category is a hardcoded `provider/id` allowlist, not "any virtual model" (§6.4), and the harness refuses a virtual model that is not in it (assertion 18). |
| 16 | What leaves the machine | **hit windows, not the head of the blob** | ±512 B around each hit, overlaps merged, budget 8 windows per result. The adjudication payload is candidate secret material, so it is limited to the bytes the question needs. |
| 17 | A verdict on a prefix | **is never a verdict on the whole** | A hit outside the adjudicated window taints without adjudication. The alternative — adjudicate what fits and pass the rest — turns §1's build-log example into a pass by construction. |
| 18 | Adjudication count | **once per result, `maxRetries: 0`, memoised by content hash in a bounded LRU** | The question is "does this result carry a secret", which is one question per result, not one per matched token. The transport retries twice by default, each attempt with a fresh timeout, so a timeout would bound one attempt and not the call; `maxRetries: 0` makes it bound the call. A cached "secret" verdict is monotonic-safe and a cached "not secret" verdict cannot go stale for identical bytes — measured 2026-12-11: the same request returned `0.9075977819470679` on four calls across two networks, so the classifier is deterministic on this engine and the hash key is sound. |

## 5. Architecture

```
                 tool_result(read | bash | grep)
                              |
                    prefilter: hit, veto, or neither?
                 veto -> pass           neither -> pass
                 (safe-shaped)          (ordinary work untouched)
                              | hit
                    adjudicate once per result over the hit
                    windows (8 max); budget exceeded -> taint
                    error/timeout -> pass through, notify once
              "no"                            | "yes"
                |                             |
         pass through           dispatched provider local?
         (log the call)              yes |            no (remote/unknown)
                                        |                  |
                               taint the session   WITHHOLD:
                               (appends a ledger   taint + replace content
                                entry, names the    with a placeholder
                                trigger)
   ---------------------------------------------------------------------------
   route(request, ctx)   on provider `route`, model `auto`
        tainted  -> candidates = local chat providers only
        clean    -> candidates = the router allowlist, chat providers only,
                    excluding the router's own provider
        continuation -> previous;  retry -> failed ?? previous
        direct   -> local when tainted
   ---------------------------------------------------------------------------
   guard (same policy, new predicate and new readers)
        tool_call / updateStatus / session_start -> dispatchedProvider(ctx)
        model_select -> the *target*: local, or remote while clean, or routable

   the ledger is the truth; module state is a cache of it
        transcript -> two arms
           taintFromTranscript: all entries, shape replay + recorded taints,
                                IGNORES clears      -> session_start, summarizer
           sessionTaint:        current branch, recorded taints + clears only
                                                    -> guard's live readers, router
```

One declaration, two readers:

```
pi.classifier.apiKey (non-empty)  --optionalAttrs-->  piModels.providers.typesafe
                                                              |
piModels.providers  --render-->  ~/.pi/agent/models.json  ----+----> guard reads it at
                                                                     session_start, and
                                                                     the detector reads it
                                                                     to know it is enabled

piZdrRemoteModels + declared local providers
        |
        v  (every Nix switch re-asserts)
settings.enabledModels  --resolved at session start-->  ctx.scopedModels  --> router's
                         (and live: /scoped-models, Ctrl+S)                      candidates
```

## 5a. Phasing

Two shippable halves, in this order, because the second changes what the first is
worth:

1. **Detector** — §6.2 plus the derivation and reader changes it needs. Its predicate
   is `ctx.model?.provider`, which is correct **only** because phase 1 has no router;
   the placeholder's `/route-pin` sentence is phase-2 text and phase 1 ships without
   it. **Phase 1 does not put `route/auto` in `enabledModels`** — with no router
   registered that pattern matches nothing, which is the startup warning decision 14
   spends a paragraph avoiding for `typesafe`. Strictly additive to the existing
   boundary; no operator command changes.
2. **Router** — §6.3 plus `dispatchedProvider` (§6.4), which is what replaces that
   predicate with the dispatched one. This is the half that makes a detector miss
   consequential, so it ships only after the operator has run the detector on a live
   host and read its logged scans.

Both are in one spec because they share the derivation, the Nix surface, and the
harness. Phase 1 withholds, and its hatch is `/model` plus the existing confirm-gated
clear; phase 2 adds the pin so the operator does not have to leave `route/auto` to use
it. Phase 1's derivation change reaches compaction without touching it, which is the
argument for one derivation over two. The two halves register under one Nix condition,
so a host cannot ship the router without the detector.

## 6. Components

### 6.1 `modules/home-manager/pi/default.nix` — jev wiring

```nix
providers =
  {
    # ... the declared chat providers, unchanged
  }
  # Emitted only when the host supplies a key. Same idiom as `pi.publicApiKey`
  # above (default.nix:331), so a host that did not opt in gets no override at all.
  // lib.optionalAttrs ((piCfg.classifier.apiKey or "") != ""
  //                   && builtins.isString (piCfg.classifier.apiKey or "")) {
    # `typesafe` is a built-in provider whose only model is `jev-latest`, api
    # typesafe-system-one. Overriding baseUrl keeps pi's own catalog entry and its
    # own API implementation -- models-configuration.md:16, probe P2.
    typesafe =
      {
        # The default lives here, not in a Nix option: `pi` is a freeform attrset.
        baseUrl = piCfg.classifier.baseUrl or "https://jev.titan.arrieta.eu/v1";
      }
      # The key is merged in rather than assigned inline: a literal assignment of a
      # credential-shaped option is what this repo's secret scanner blocks on. It is a
      # "!command" pi resolves once per process, never a literal value.
      // { inherit (piCfg.classifier) apiKey; };
  }
  # ... and `// piExtraProviders` follows this block in the real file, so a host's
  # `pi.extraProviders.typesafe` overrides it. That is why the detector's enable
  # predicate also requires a configured key: presence alone is not opt-in.
  ;
```

The built-in `typesafe` provider's own implementation already sends the key as a
bearer token, and `authHeader` defaults to false (`models-configuration.md:22`), so
`authHeader` is not set.

The key follows the rule already written for `pi.publicApiKey`: never in this repo,
never in Nix, because the repo is public and the store is world-readable and keeps
every copy forever. Each host supplies a `!command`. On NixOS hosts that is a
sops-nix secret read through a helper; on the macBook it is a keychain lookup, same as
the halogen public key. Note that pi resolves a `!command` **once per process and
caches the result, failure included** (`resolve-config-value.js:120-190`), so a
keychain that is locked at first use disables adjudication for the rest of that
process — §7 has the row.

New options under `pi.`:

| option | type | default | purpose |
|---|---|---|---|
| `pi.classifier.baseUrl` | str | `https://jev.titan.arrieta.eu/v1` | the jevos endpoint |
| `pi.classifier.apiKey` | str | `""` | pi `!command` form. A host opts in by supplying one: empty means the host does not opt in, and nothing is emitted |

**No enable switch, no second carrier.** Adjudication is on when `providers.typesafe`
is present in `models.json` — the file the guard already reads, and the file the
detector reads to know it is enabled. Nix emits that block if and only if
`pi.classifier.apiKey` is a non-empty string, using the `lib.optionalAttrs` idiom that
`pi.publicApiKey` already uses (`default.nix:331`), so the thing Nix decides from is
configuration and the thing the extension observes is a file. The gate sits **before**
`// piExtraProviders` in the `providers` chain: a host that sets
`pi.extraProviders.typesafe` therefore re-introduces the half-configured state on
purpose, which is why §7 has a row for it, and why the detector's enable predicate is
"`typesafe` is present **and** a key is configured" rather than "present".

What an empty key does and does not remove: `typesafe/jev-latest` is a pi **built-in**
classifier model and stays in the catalog on every host, whatever this file says. An
empty key removes the *override* and the *credential*, and `classify()` against an
overridden URL with no key returns an auth error result. That is exactly why the
detector is gated on the file and not on the classifier working: no override is a host
that did not opt in, and an override with a dead endpoint is decision 11.

Registration happens at **extension load**, where there is no `ctx` and therefore no
scope to read, so the only condition available there is the key: the detector registers
when `providers.typesafe` is present **and** `pi.classifier.apiKey` is a non-empty
string, and the router registers under the same condition and nothing else. Presence,
not resolution: at load there is no registry and no `ctx`, so "does the `!command`
resolve" could only be answered by running it here — which would make this design the
resolver. Resolution failure is a session-time path (§7), where there is a `ctx` to
notify with. Whether `route/auto` is *selectable* is
decided by Nix putting it in `enabledModels`; whether it is in a given session's *scope*
is decided at `route()` time, from `ctx.scopedModels`. Gating registration on the scope
would be unimplementable — `ctx.scopedModels` is fixed when the session is constructed —
and unnecessary: the key is a condition of both halves, so **router-only is unreachable**
and §8's combination cannot be built.

`route/auto` must be added to `enabledModels` or it is not selectable. The classifier
must not be added to it, and that requires a filter in the derivation, not care:

```nix
# The name is hardcoded on purpose: one list, filtered, not a second list.
# A provider rename must be copied here -- see decision 14.
map (name: "${name}/*") (builtins.filter (n: n != "typesafe") (builtins.attrNames piModels.providers))
```

so the classifier provider never yields a `typesafe/*` pattern matching no chat
model — the unmatched-pattern startup warning `default.nix:99-101`'s own comment
describes.

### 6.2 `modules/home-manager/pi/extensions/secret-routing.ts` — detector

`pi.on("tool_result", ...)`. Chained transformation: returning `{ content }` replaces
the result, and the replacement is what the next request carries.

**Prefilter.** Deterministic, in-process, a scan that does not copy the result. It reads
**text blocks only**: `content` is `(TextContent | ImageContent)[]`, and an image is neither
hit nor veto — never stringified, never sent to the classifier. Wide
on purpose — it is the recall bottleneck and the classifier is the precision stage.
Signals produce **hits** or **vetoes**. Vetoes are a closed set — `ENC[` (sops
ciphertext, which is the most-read secret-shaped content in this repo and is safe to
disclose), SRI/Nix base32 hashes, and a PEM `CERTIFICATE` block with no
`PRIVATE KEY` — and nothing joins that set without a measurement, because a wrong
veto is a false negative. Everything else that looks secret-shaped is a hit: private
key headers, `AGE-SECRET-KEY-`, `AKIA`, `ghp_`, `xox`, `K10` (k3s join tokens),
`password=`, `passwd`, `token=`, `secret=`, `api[_-]?key`, `Authorization:`, `Bearer `,
`ssh-rsa AAAA`, and a Shannon-entropy window over base64/hex-looking runs.

**Adjudication.** One call per tool result, over that result's hit windows (±512 B
around each hit, overlaps merged, 8 windows maximum), `maxRetries: 0`:

```ts
// Constants in this file, not Nix options. Ownership of each is split: CONFIDENCE comes
// from the labelled sample (§12 item 2), the window and per-turn caps from phase 1's scan
// log, and TIMEOUT_MS from probe P6 (§9 bullet 13). All six are provisional.
const CONFIDENCE = 0.8;     // provisional; the probability of `true`
const TIMEOUT_MS = 1500;    // one request (maxRetries is 0 -- the two are a pair). Measured
                            // round trip 0.40-0.42 s from the workspace, so ~3.6x headroom;
                            // P6's laptop figure decides whether this stays
const WINDOW_BYTES = 512;   // half-width: the window is +/- this around a hit
const MAX_WINDOWS = 8;
const MAX_PER_TURN = 12;
const MAX_CONCURRENT = 4;

// The budget is a count of windows, and exceeding it taints without asking. Dropping
// the surplus hits and passing the result is the alternative decision 17 rejects.
if (hits.length > MAX_WINDOWS) return { outcome: "secret", why: "hit budget exceeded" };

// classify(undefined) throws rather than returning an error result: the assert inside
// the runtime throws and the catch dereferences model.api. Guard the lookup first.
const classifier = ctx.modelRegistry.findOfType("classifier", "typesafe", "jev-latest");
if (!classifier) return { outcome: "unavailable" };   // content passes, one notify

const result = await ctx.modelRegistry.classify(
  classifier,
  {
    state: { text: windows.join("\n---\n") },
    questions: {
      secret: {
        type: "bool",
        instructions:
          "`text` contains a credential, private key, token or password value that " +
          "would grant access if it were sent to a third party.",
        criteria: {
          true: "such a value appears",
          false:
            "ordinary source, config, hashes, sops ciphertext, certificates and " +
            "public keys, logs, or documentation",
        },
      },
    },
    timeoutMs: TIMEOUT_MS,
    maxRetries: 0,
    signal: ctx.signal,
  },
);

// classify() does not throw. A dead endpoint is a *result* carrying stopReason
// "error" and empty answers, so the dereference below has to be guarded or the
// handler throws on exactly the state §7 says must pass.
if (result.stopReason !== "stop" || result.answers?.secret === undefined) {
  return { outcome: "unavailable" };  // content passes, one notify, logged
}
return result.answers.secret.probability >= CONFIDENCE
  ? { outcome: "secret" }
  : { outcome: "clean" };
```

**The wire tag is `noul`, not `bool`.** `classify()` takes the public type `bool` and the transport
maps it to the wire tag (`typesafe-system-one.js`: "public `bool` values mapped to wire-level
`noul`"). A raw `curl` probe must send `"type": "noul"`; sending `bool` is rejected by the endpoint
with a 422 that names the three accepted tags (`noul`, `choice`, `score`). Measured 2026-12-11.

`CONFIDENCE` is the probability of `true`, and it ships at **0.8, marked provisional** —
a security-relevant constant with no value is a behaviour nobody can audit, and "the log
sets it" is unfalsifiable until the number exists to change. The window size and the hit
budget are provisional for the same reason.

**Two defences, because a throw is fail-open.** `maxRetries: 0` bounds attempts and
`timeoutMs` bounds the wait, so the worst case added per gated result is one request of
at most 1.5 s. And the handler's top-level `catch` is a **withhold on remote or unknown**,
not a rethrow: pi logs extension errors and continues, so a throw here would send the
original bytes and look exactly like a clean result.

**Count and cost.** One adjudication per result, not per hit. Verdicts are memoised
per session by content hash; a cached "secret" verdict is monotonic-safe, and a cached
"not secret" verdict cannot go stale for identical bytes.

**Per-turn budget.** A turn is one user message and its tool calls, so the counter resets
when a user message is sent. `tool_result` fires per result and pi runs tool calls in
parallel, so one turn can carry many hit-bearing results. Adjudications **queue for a
concurrency slot**: at most `MAX_CONCURRENT` (4) run at once, and at most `MAX_PER_TURN`
(12) are admitted per turn. Past 12 the result taints without adjudication — decision
17's rule, applied to the turn. The distinction that matters: results queue for a slot,
and past the per-turn cap they taint rather than being dropped. A 20-result sweep becomes
12 adjudications and 8 taints. Measured cost is 0.4-0.6 s each, so 12 run 4 at a time is
**~1.2-1.8 s** added to that turn; the worst case, every call burning its deadline, is
12 x 1.5 s run 4 at a time, about 4.5 s. `MAX_CONCURRENT` is provisional like its
neighbours: the scan log sets it, because the shipped constant is a guess about pi's
tool-call parallelism, not a measured value.
covers the cap.

**Actions.**

| dispatched provider | verdict | action |
|---|---|---|
| local | secret | taint the session; content passes; notify, naming the trigger |
| remote or unknown | secret | taint the session **and** replace the content with the placeholder |
| any | not secret | pass; log the call and the probability |
| any | error, timeout, classifier model unresolvable (`stopReason !== "stop"`) | pass; one notify per session; log |
| remote or unknown | detector threw before reaching a verdict | withhold, taint, log; one notify per session |

**How the replacement is shaped.** The handler returns `{ content }` and nothing else, because
the runner **merges patches field by field** (`extensions.md` "omitted fields keep their current
values"; `runner.js` assigns only when a field is `!== undefined`). Verified consequences:

- `isError` and `usage` keep their original values — returning them is unnecessary, and an
  earlier revision of this document wrongly claimed omitting `usage` erased the tool's token
  accounting;
- `structuredContent` **is** deleted, because replacing `content` without it drops it by design
  (the runner deletes it explicitly);
- `details` **survives**. Omitting it keeps the original, so a tool whose details ever carry
  result payload would leak it past the withhold; today `read` sets `{truncation}` or
  `{imageUnsupportedByModel}` and `bash` sets exit metadata, so the handler overwrites
  `details` with `{}` only when a future tool changes that — the harness offers no way to clear
  one by omission.

**Placeholder.** It must end the attempt rather than invite a retry, because a
withheld result the agent treats as a transient failure becomes a loop:

```
[secret-routing] result withheld: <reason>. The content was not sent to a remote
model. Do not retry it on this model — pin local first, and re-issue it once a
request has gone out locally. To read it, switch to a local model with /model, or in a
routed session use /route-pin local. The operator can also clear a false positive with
/secret-guard-clear.
```

The remedy is addressed to the operator, because a model cannot change its own model.
It is repeated in the notify, which is where the human reads it.

**Every scan is logged.** Every gated result appends one entry — `tool`, `bytes`,
`ms` (prefilter only), `hit|none` (with the signal when hit) — and every adjudication
appends its
probability, verdict and window count. Both go through `pi.appendEntry` and register **no
renderer**, so they never enter the model's context and never appear in the transcript view —
a renderer here would add one line per tool result, which is noise, and a per-entry renderer
cannot aggregate to one line per turn. The record is the session file itself. A prefilter
miss is visible as a scan with no hit, which is exactly the attribution §9 bullet 1 needs.

**Three prohibitions.** The detector never clears a taint — only the operator's confirm
can, and it writes a `secret-routing.clear` entry (decision 3). Never adjudicate a tool
outside the gated set. Never block the tool itself — the command has already run by the
time `tool_result` fires, and blocking there would refuse after the content is already
in context.

### 6.3 `modules/home-manager/pi/extensions/secret-routing.ts` — router

`pi.registerVirtualModel({ provider: "route", id: "auto", name: "Auto (route)",
thinkingLevels: <the union of the local candidates' levels>, contextWindow: <the
smallest local candidate's window>, maxTokens: <the smallest local candidate's> })`.

The advertised window is the smallest candidate's, because compaction checks the limit
of the model a request is routed to and the router may route to any of them.

```
route(request, ctx):
  reason == "continuation" and request.previous
        -> return { model: request.previous.model,
                   thinkingLevel: request.previous.thinkingLevel }
  reason == "retry" and (request.failed ?? request.previous)
        -> return { model: (request.failed ?? request.previous).model,
                   thinkingLevel: (request.failed ?? request.previous).thinkingLevel }
  otherwise -> fall through to the selection block below. This is an internal jump, not a
        return: there is no "normal selection" to return to from a retry that has no
        failed and no previous, so those cases continue here.

  taint   = sessionTaint(ctx)            // reset-aware fold, current branch
  pinned  = last entry on this branch with customType "secret-routing.pin"

  locals  = candidates filtered to local chat providers, ordered as
            compaction-summarizer.ts orders them -- largest contextWindow first,
            then loopback, RFC1918, .local, other; then key order
  remotes = candidates filtered to non-local chat providers, in scope order

  if pinned == "local" or taint.tainted -> chosen = locals
  else if remotes is not empty          -> chosen = remotes
  else                                   -> chosen = locals

  pick the first entry of `chosen` whose credentials resolve. If none resolves, return
  the previously dispatched model, which by definition resolved, and notify once. If
  there is no previous either, this branch has **no legal return at all**: pi's
  `resolveModel` dereferences `route.model.provider` without a check, so returning null
  throws inside pi and ends the request with an error response. That is the documented
  corner — the only branch in the router that cannot avoid pi's error — and the session's
  recovery is `/secret-guard-clear` or `/new`.

  every return carries the **physical** thinking level: `previous.thinkingLevel ??
  request.thinkingLevel` on continuation, `(request.failed ?? request.previous).thinkingLevel ??
  request.thinkingLevel` on retry, and `request.thinkingLevel` only for a fresh selection.
  The `?? request.thinkingLevel` is not defensive: `ModelRoute.thinkingLevel` is required
  while `previous.thinkingLevel` and `failed.thinkingLevel` are optional, so omitting it
  would return undefined where pi expects a level.
```

Candidates come from `ctx.scopedModels` (resolved at session start, `--models`
included; the array holds `{ model, thinkingLevel? }`, so it is mapped to `.model`)
intersected with `ctx.modelRegistry.getAll()` filtered to `chat` models,
minus the router's own provider. **Empty scope means every available chat model is
usable** (`extensions.md:1220`) — it is not an empty candidate set and it is not
"unreachable for a routed session". A routed session on an unscoped host therefore
behaves exactly as decision 8 says: clean goes remote, tainted goes local.

The two orderings are deliberate and different. The clean path takes the first remote
in the session's scope, so the operator's own scope order decides, which is the only
thing that can decide it. The tainted path reuses the ordering
`compaction-summarizer.ts` already applies to its local candidates, because that order
was written for a measured reason: a plain name sort once put the public WAN route ahead
of the LAN one. A tainted session must not be the place that happens again.

The **filter and the auth probe** are one shared function beside `localProviderInfo()`,
called by the router and by `compaction-summarizer.ts`; each caller supplies its own
ordering, because the two want different ones (above). Credential presence is not
credential validity: the summarizer treats a candidate whose credentials do not work
as failed when its call fails (2026-12-02 §6.1). One difference worth stating: the
summarizer runs this loop once per compaction, the router runs it per request, and
resolving a `!command` can spawn a process — so the probe result is cached per session.

The pin is an entry, not router state: `/route-pin local` and `/route-pin off` append
`{ pin }` to the branch, and `route()` reads the last one. There is no `remote`
argument: under decision 8's fail-open default, "pinned remote" and "clean" select the
same thing, so the argument would be a no-op. Router `state` is written only by
`route()`'s return value, so a command handler cannot set it, and a module-level pin
would survive a `/tree` navigation into a branch where it was never set, which is not
branch-scoped behaviour.

Commands: `/route-pin local` and `/route-pin off`. Both end by calling the guard's exported
`refreshStatus(ctx)`, so the pin is in the footer the moment it is set — not on the next tool
call. There is no `/route-status`: the
footer already reports the selected model, the taint and its
trigger, and it gains the pin. **The guard writes that footer, not the router**: there is
one `STATUS_KEY` and two extensions writing it would race, so `updateStatus` reads the pin
entry alongside the taint, and the router asks for a refresh rather than writing. A forgotten
pin would otherwise hold a routed session local with no indicator, which is the kind of
state the footer exists to make visible.

**Phase 2 must not let the footer guess.** Under the router `ctx.model.provider` is `route`,
which is not a key in `models.json`, so `isLocalProvider` answers remote and both the footer
and the resumed-session warning would print "REMOTE model" — and `route is remote` on a
resume — for a session the router is dispatching locally. A false warning on a state that
cannot leak is how an operator learns to ignore the one that can. So the router has to make
its last decision (or the pin, which is already an entry) readable, and the guard has to read
that instead of `ctx.model` when the selected provider is `route`. Neither surface is right in
phase 1 only because no virtual model is registered yet; this is the first thing the router's
own step has to land alongside it.

`reason: "direct"` — a compaction summary or an extension `streamSimple` — goes local
when tainted, matching what `compaction-summarizer.ts` re-derives for itself.

### 6.4 `modules/home-manager/pi/extensions/sops-routing-guard.ts` — the patch

**One** call site moves from `ctx.model?.provider` to `dispatchedProvider(ctx)`:
`tool_call`, which asks what actually ran and so has to read the transcript.
`updateStatus` and `session_start`'s resumed-session warning keep `ctx.model`, because they
answer the opposite question — where the **next** request goes. Restoring a session does not
fire `model_select` (pi docs, Model Events) and the restored model is the last `model_change`
**or** assistant message, whichever is later, so after `/model remote` and a resume the
selected provider is remote while the last assistant message is still local: keying those two
surfaces on the transcript makes them silent in exactly the state they exist for.
`model_select` is not one of them either: it asks about the *target*, not about what is in
context, and keeps `event.model`.

**Three readers change from a flag to the derivation** (decision 4). `tool_call`,
`updateStatus` and `model_select` each ask `sessionTaint(ctx)` instead of reading the
module flag directly. `sessionTaint` folds the current branch's recorded routing entries
when its incremental memo is behind the leaf, and folds only the new suffix otherwise.

The guard therefore has to **become a writer**: at the moment it taints today it sets
`sessionTaintedWithSecrets = true` and appends nothing, which a fold cannot see. It
appends a `secret-routing.taint` entry instead, and **the flag is deleted**. Two pieces of
module state replace it, and both are derived, not cached:

- `taintReason` is deleted; the trigger is `sessionTaint(ctx).trigger`.
- `taintedFromModel` moves into the entry as `data.from = { provider, id }`, so the revert
  target is derived too. A taint the guard recorded always carries it. A taint that only
  the conservative arm produces — a resumed pre-change transcript, or a filesystem-only
  `grep` hit — has no `from`, so `model_select` warns without a revert target; recorded as
  an accepted limit in §9 bullet 14.

`sessionStart`'s local `derived` drives its notify and nothing else, which is what stops
the resumed-after-clear path from setting state that contradicts what `sessionTaint`
answers. Without the writer change, a shape-table read on a local session would leave the
operator's next model switch to remote allowed — the exact regression G2 exists to
prevent, and one that no detector-only assertion would catch.

The **resumed-session warning** stays on the conservative arm (`taintFromTranscript`),
because it is answering a different question: the transcript still holds the secret after
a clear, and the operator should hear that once per resume. The live readers stay
cleared. That asymmetry is stated in §7 and asserted by 20.

`session_start` also performs the **one-time heal** described in §3: conservative arm
tainted **and** the branch carries no `secret-routing.taint` and no `secret-routing.clear`
→ append one taint entry with the derived reason and no `from`. Transcripts recorded before
this change therefore gate their live readers without a shape replay in the hot path, and a
cleared session is never healed back — the condition is "no routing entry of either kind",
not "not currently tainted".

**One canonical statement of the target predicate.** `model_select` admits exactly:

- a **local** target, or
- a **remote** target while the session is not tainted, or
- a **routable** target while it is.

`routable` is decided at runtime by a hardcoded allowlist of `provider/id` pairs
asserted to select local while tainted — today `route/auto` and nothing else. It is not
"any virtual model": a third-party or future virtual model would then be admitted while
dispatching remote, which is the failure §8 rejects for the local-provider-id
alternative. Assertion 11 covers the pair; assertion 18 covers the refusal of a second
virtual model.

`taintedFromModel` is set from the **dispatched** model, not from `ctx.model`: under the
router `ctx.model` is the virtual model, and recording a selector as the revert target
would name something that is not a model.

`/secret-guard-clear` writes a `secret-routing.clear` entry rather than clearing a flag
(decision 3), so the guard's readers, the router and the summarizer all see the clear on
the next request and after a resume. The `ctx.ui.confirm` stays: only the operator can
write that entry.

New exports, continuing the existing export-contract comment pattern:

| export | purpose |
|---|---|
| `dispatchedProvider(ctx)` | `{ provider: string; id: string }` from the last assistant message on the branch, or `undefined` when there is none |
| `taintFromTranscript(ctx)` | `string` — the trigger of the first flagged item, or `undefined` when clean. Conservative replay over **all** entries, filesystem `grep` arm included, **ignores** `secret-routing.clear`. Used at `session_start` and by the summarizer |
| `sessionTaint(ctx)` | `{ tainted: boolean; trigger?: string; from?: { provider: string; id: string } }` — reset-aware fold over the **current branch**; the trigger is the first tainting item *after the most recent clear*, and `from` is the model that was dispatched when that item was recorded. Memoised **incrementally** on `(leafId, lastFoldedEntryId)`: entries after the watermark are folded, the branch is re-walked only when the leaf changes. The watermark must cover **message** entries as well as routing entries, or a new `toolCall` shape match is invisible to the cache and the answer goes stale-clean. `getLeafId()` returns a string or null, and a null leaf is a fine key. The three live readers and `route()` use this one |
| `refreshStatus(ctx)` | re-render the footer (`STATUS_KEY`) from the derivation and the pin. Exported so `/route-pin` is visible the moment it is set: the guard is the only writer, and without this the pin would appear on the next guard event rather than on the command. It reads only `ctx` and the branch, never module state, which is what keeps it inside the guard's export contract |

Two arms, not one derivation: the summarizer must stay conservative (C2), the clear must
be branch-scoped for the component the operator uses it on (C3), and the hot path must
not read the filesystem (C5). A single fold can satisfy any two of those.

`dispatchedProvider` returns `undefined` when no assistant message exists yet. Every
caller treats `undefined` as remote, which is decision 5 of 2026-12-02 unchanged.

The predicate names are not interchangeable: `providerIsLocal` is the export the
summarizer imports, `isLocalProvider` is the module-internal call the live gate uses.
The extension contract (`sops-routing-guard.ts:214-232`) is why: an export must be a
pure function of its arguments and the filesystem, never of module state.

`localHint()` gains a route-aware variant: when the selected model is a virtual model,
the refusal names `/route-pin local` rather than a provider id the operator cannot
select without leaving the router. It takes `ctx` to do both: its candidate list is filtered to chat
providers via `ctx.modelRegistry.getAll()`, so it never offers `typesafe` — a classifier provider has no chat model to read under.

`model_select` keeps its revert. It fires on operator switches, not on router
dispatch, so the two mechanisms do not interact; probe P5 checks that.

### 6.5 `default.nix` and the store — wiring and hygiene

- `piExtensionNames` gains `"secret-routing.ts"`. The activation **reports** an
  undeclared extension name on stderr and does **not** delete it (`default.nix:995-1013`);
  only `piRetiredExtensionNames` are removed. So an omission here drops the
  home-manager symlink — the detector stops loading — and prints the undeclared line; a
  stale hand-written regular file of the same name would keep loading, which is why
  §10's announce assertion exists.
- The new file imports from `./sops-routing-guard.ts`, and the existing one-store-path
  rule already covers it: every `piExtensionNames` entry is sourced from
  `piExtensionStoreDir` (`default.nix:784-795`), so adding the name to that list is the
  whole change; installing each file separately from `./extensions/${n}` would break the
  relative import.
- The extension announces itself once per session (one `session_start` notify naming
  the detector as loaded, or one status key), so a non-loading detector differs from a
  clean session.
- `piExtensionNames` order does not affect the router, which calls the guard's getters
  at request time. It also does not control the detector's `tool_result` order: pi
  discovers extensions with an unsorted directory read (`loader.js:663-691`), so handler
  order is filesystem order and nothing in this repo pins it. The defence is the
  re-scan in §7, not the list.

## 7. Failure handling

| situation | behaviour |
|---|---|
| classifier unreachable, timeout, non-2xx, `stopReason: "error"` | content passes, no taint added, one notify per session, logged. Identical to 2026-12-02 behaviour |
| `pi.classifier.apiKey` empty | nothing registers: no provider block, no detector, no `route/auto`. The host did not opt in, and there is no half-configured state |
| classifier request would retry | no retries are configured (`maxRetries: 0`) and `timeoutMs` is 1500, so one request is the whole budget for one adjudication |
| classifier reachable but not serving `jev-latest` | treated as the unreachable path; one notify; nothing extra withheld on that ground |
| `!command` apiKey fails to resolve | pi caches the `!command` result for the process, failure included, so this disables adjudication for the rest of the session. One notify at first failure; restarting pi is the only recovery. Recorded rather than fixed: it is pi's resolver, not this design |
| `models.json` unreadable at load | **the detector does not register**, so there is no announce: `localProviderInfo()` returns `readable: false` and no `typesafe`, and nothing else can tell. The fallback is the guard's existing path — empty provider set, everything remote, every secret read blocked, warned once at `session_start` — so the failure blocks rather than passes, but the detector's absence is the signal the operator gets |
| `models.json` unreadable | unchanged from 2026-12-02 §7: provider set empty, everything remote, every secret read blocked |
| dispatched model unresolvable | treated as remote (fail closed for content, which is decision 5 of 2026-12-02) |
| hit outside the window budget | taint, notify once per result, logged; no adjudication |
| a hit whose window cannot be built | taint; logged as "window unavailable" |
| router candidate has no credentials | next candidate; if none resolves, the previously dispatched model and a notify; if there is no previous, pi's error response (the documented corner) |
| no candidate resolves and no previous dispatch exists | no legal return: pi ends the request with an error response. The documented corner, not a behaviour to engineer around — recovery is `/secret-guard-clear` or `/new` |
| `pi.enable = false` on a host | nothing new written; unchanged from 2026-12-02 §7 |
| a Nix switch changes the provider set mid-session | neither reader sees it until the next session: the guard reads at `session_start` and the router reads the session's resolved scope. `/scoped-models` and a `Ctrl+S` save are what change the scope live. Recorded because it is a real limit and it is easy to assume otherwise |
| a second extension also replaces `tool_result` content | handlers run in filesystem order and the last full `content` wins. The defence is a re-inspection in **`context_with_system`**, which runs after every `context` handler and owns the final message list — so it is independent of handler order — keyed on the `toolCallId` of the results this extension withheld: one map lookup per message, not a second adjudication, and **not** a scan for the placeholder marker, which is exactly what a restoring handler removes. Re-imposing on a message that already carries the placeholder is a no-op, and a request with nothing withheld is returned untouched. A later handler that restores the text is therefore re-withheld (§9 bullet 17 records what the id map does not survive). Structured content from the original result is dropped deliberately |
| detector did not load | the announce is absent and no scan entries appear; §10 asserts both |
| operator clears a taint | a `secret-routing.clear` entry is appended behind a confirm; the guard's readers and the router see it. The **summarizer does not** — it keeps the conservative arm, so a clear cannot un-gate remote compaction. A `resume` afterwards warns once from the conservative arm while the live readers stay cleared |

## 8. Alternatives considered

**Fail-closed routing.** Local unless affirmatively proven clean. Rejected by the
operator on 2026-12-10: it pins most sessions to the local model and settles model
choice before the deferred complexity tiering (§12 item 4) is measured. Its one real advantage — that detector misses are covered
by the default route — is replaced here by withholding (decision 2).

**Detector only, no router.** Strictly additive, no change to the guard's core
predicate, no virtual-model provider problem. Rejected because it leaves G5 and G6
unaddressed, and because the revert path stays the only taint response.

**Router only.** The smallest of the three — no classifier, no payload egress — and it
closes G6. Rejected as unsafe on its own: today a
missed taint matters only if the operator chooses to switch, whereas a router makes
that same miss mean the agent hands the secret to a remote model unprompted.
Automation turns an existing gap into a live one, so the detector ships with it. The
Nix surface cannot build this combination (see decision 14 and §6.1).

**Judge content at `before_provider_request`.** The gate deferred in 2026-12-02 §9
bullet 8. Still wrong for the reason given there, and `tool_result` is strictly
better: once per piece of content instead of once per request.

**Two pi profiles, one holding the age key and only local providers.** Still the
strongest option in principle (2026-12-02 §8) and still the fallback if this proves
phase 1's measured friction proves unacceptable. It subsumes this design rather than
competing with it.

**A `score` question for severity.** 48.3% accuracy. Not usable.

**List `route/auto` under a local provider id.** Permitted by `virtual-models.md:4`,
"including one with physical models", and it would delete the whole
`dispatchedProvider` problem. Rejected: `isLocalProvider` is the guard's inbound gate,
so it would report the selection local while the router dispatched remote — every
secret read allowed, the result sent out. That is the failure mode where a gate reads
as coverage while covering nothing. The virtual model gets its own provider id, and
the harness asserts that id is not in the local set.

**Redact the matched token before adjudicating.** Makes the payload non-secret by
construction. Rejected: the `bool` is asked about the value that matched, so removing
it removes the signal, and a classifier at 79.6% asked about a blank loses the semantics
that make it better than the prefilter.

**Prefilter-only — no classifier.** On a remote provider a prefilter hit withholds, with
the same placeholder and the same two hatches; the classifier, jev, the hit-window
payloads, the credential, the public-endpoint egress and `CONFIDENCE` all disappear.
Rejected on measurement, not on principle: the prefilter's own signals were run over this
worktree's tracked files (263 files, `ENC[` vetoed) and **12.7% trip at least one hit**,
0.8% exceed the 8-window budget. Those files are committed, so every one of those hits is
a false positive by construction — prefilter-only would withhold roughly **one file read
in eight, nearly all of them wrongly**, on every remote session. The classifier's job is
to clear a hit population that is close to 100% false positives on ordinary repository
content. That number is the row's justification, and it belongs in §1 as well as here.
It does not settle `CONFIDENCE`; §10's labelled sample does, and that is a threshold
question rather than a justification one.

## 9. What this does not stop

Marked **accepted**, **mitigated**, or **deferred**, as in 2026-12-02.

1. **Fail-open plus a detector whose transfer to this corpus is unmeasured means
   content-borne secrets still reach a remote.** The prefilter is the recall
   bottleneck; anything it misses is never adjudicated. **Accepted** — the operator's
   explicit choice on 2026-12-10, traded against being pinned to the local model.
   Mitigations: prefilter deliberately wide, every scan logged with its signal, every
   adjudication logged with its probability. A prefilter miss is visible as a scan
   with no hit, which is why every scan is logged; a result that never reached the
   detector is attributable to the gated set, not to the classifier. The 79.6% figure is
   the publisher's yes/no result on their own question set and is not assumed to transfer
   (§3).
2. **The classifier is not a boundary and can be wrong in the loosening direction.**
   **Mitigated** by decision 3: it can only add taint. The one place it could loosen
   is a withheld result that the operator then clears — which requires a human at a
   `ctx.ui.confirm`.
3. **A false positive on a remote provider blinds the agent mid-task.** A Nix hash, a
   PEM certificate, or a base64 blob can read as a secret; the prefilter signals
   `password=`, `token=` and `api[_-]?key` fire on this repository's own files.
   **Mitigated** by the closed veto set, by naming ciphertext and hashes as `false` in
   the question, and by a placeholder that forbids retry and names both ways out.
   Residual, **accepted**: a false positive on a remote provider still costs the operator
   the pin or the clear (decision 2). Two hatches, and they are not
   interchangeable: `/route-pin local` keeps the session tainted and moves it to a
   local model, so the content may be read and nothing new leaves the host;
   `/secret-guard-clear`, behind a confirm, removes the taint and lets the router
   dispatch remote again with that content in context — only a human may take it, and
   it is the one loosening direction in the design. The phase-1 hatch is `/model` plus
   that clear; phase 2 adds the pin.
4. **Unrouted sessions are unchanged.** The router is opt-in. A session on a plain
   model gets G3 and G4 (the detector is not opt-in) but not G5, and G1 stays a declared
   scope there exactly as it is today (2026-12-02 §2). **Accepted**, and the reason
   decision 6 keeps the guard authoritative.
5. **The session's scope can change mid-session, and the change is the policy.** Nix
   re-asserts `enabledModels` from the declared ZDR list on every switch
   (`default.nix:113-126`, whose comment records that the declared value wins the
   merge), so the scope a session starts with is local providers, the declared ZDR list,
   `route/auto` itself, and anything `pi.extraEnabledModels` added. Inside a session it
   changes only through `/scoped-models`, or a `Ctrl+S` default save — observed on
   2026-12-10 appending `opencode-go/glm-5.3-flash` and `opencode-go/deepseek-v4.1-flash`,
   neither in `piZdrRemoteModels`. A Nix switch is not visible until the next session.
   **Accepted** — the scope is the policy (operator, 2026-12-11). What this does not do:
   catch a mistake. A model appended by accident is policy until the operator notices,
   and nothing warns.
6. **Everything in 2026-12-02 §9 still applies.** The gate still matches text on the
   request side; an evasive caller, an expansion, or a below-top-level grep is still
   not caught at request time, and the detector only sees what a tool returns.
   **Accepted**, unchanged.
7. **The adjudicator is an egress path, and on some hosts it leaves over the public
   internet.** Candidate secret bytes leave the host to be judged: the hit windows of a
   gated result go to jev. jev is operator-owned and the same trust domain as halogen, so
   it is not a crossing in the sense a provider is — but the default endpoint is a
   **public hostname** (`https://jev.titan.arrieta.eu/v1`), structurally the same route as
   `llm01-halogen-public`, and probe P6 contemplates adjudicating from the public internet.
   On a host on the LAN or the mesh the payload stays inside; on the laptops it crosses
   the internet in TLS. What is new is narrow: a *local* session, which today sends
   nothing anywhere, now sends its hit windows to jev. **Accepted**: the endpoint is
   operator-owned, holds no chat context, logs no request bodies (probe P7), and the
   payload is hit windows, not the blob. Mitigation the Nix surface already supports: a
   per-host `pi.classifier.baseUrl` override pointing at the LAN or mesh address where one
   exists, with the public route as the documented exception. Residual: whoever operates
   the classifier sees candidate material; in-process adjudication removes it entirely
   (§12 item 5).
8. **A routed session still needs one operator action to read a secret, and it takes
   effect on the next request.** The guard refuses a secret read while the router has
   dispatched remote, and its hint names local providers the operator cannot select
   without leaving the virtual model. **Accepted**: `/route-pin local` is that action, it
   keeps the router selected, and it is phase 2. The pin changes what the *next* request
   dispatches; the guard judges the **dispatched** model, so the refused call succeeds only
   after one more request has gone out locally — pin, then re-issue. That is why the
   placeholder says "do not retry on this model" rather than "retry now". Making the pin
   automatic on a refused read is rejected — a tool call would then choose the session's
   routing.
9. **Other content paths are not gated.** `codemode`, MCP tool results, web fetches
   (`pi-web-access`), subagent transcripts, and **`!`/`!!` user bash** can carry arbitrary
   text into the context without adjudication — user bash fires neither `tool_call` nor
   `tool_result`, so `!journalctl -u x | grep password` is one keystroke from §1's own
   examples. **Deferred**: widening the gate is its own change, because it multiplies
   adjudication volume on the two laptop hosts and would make phase 1's threshold
   measurement uninterpretable. The scan log is the measurement that decides it.
10. **A tainted session with a dispatched model keeps running with withholding** rather
    than failing **when the previous dispatch is itself among `chosen`**: the fallback
    re-dispatches that model, with withholding intact, rather than surfacing an error.
    was already dispatched. **Accepted**: the status line says so, and the operator has
    two exits — `/secret-guard-clear` (confirm) and `/new`. The genuinely unreachable
    corner — no candidate and no previous dispatch — is pi's error response, recorded in
    §7.
11. **Declaring `typesafe` widens the guard's trust boundary, and that is unavoidable.**
    The guard defines "local" as "a provider named in `models.json`" (2026-12-02
    decision 2), and this design puts a hosted classifier endpoint in that file. Today the
    only symptom is `localHint()` naming a provider with no chat model, which §6.4 fixes
    by filtering to chat providers. The latent symptom is the one to record: any chat
    model later declared under `typesafe` would be trusted with secret reads.
    **Accepted**, because the alternative — a new provider id — cannot reuse
    `typesafe-system-one` and would need a classifier implementation pi does not export
    (decision 13). §11 lists `readLocalProviders` so the next reader finds the coupling.
12. **Compaction egress is not governed by the scope.** `compaction-summarizer.ts` picks
    from its own `SUMMARIZERS` list (`openrouter`, `opencode-go`) on a clean session, and
    under `route/auto` it reads the selected provider `"route"` as remote, so a routed
    session's clean compaction goes to that list rather than to the router's choice, and
    a tainted one stays transcript-gated by the conservative arm (§3). **Accepted**:
    unchanged from 2026-12-02, where it is governed by `SUMMARIZERS` and the OpenRouter
    guardrail measurement, not by `enabledModels`. Not folded into G6, which is about the
    router.
13. **A classifier timeout is fail-open, and the deadline has thin headroom.**
    `TIMEOUT_MS` is 1500. P6 measured **0.40-0.42 s** from the llm01-side workspace and
    **0.55-0.59 s** from a second host over a different route (2026-12-11, four calls, all
    200) — so the deadline sits at **2.5-2.7x the slower median**, not the 10-50x the
    original CPU figure implied. A timeout passes the content with one notify, so a fired
    deadline is silent coverage loss. **Accepted** for phase 1 with a stated trigger: keep
    1500 while the logged p95 stays under ~0.75 s, and move it if it does not — the scan log
    already records the duration, so this is a reading, not a new probe. Raising it is not
    free: the worst case per turn scales with it (12 x deadline / 4).
14. **Two taint sources no longer gate during a session.** The hot path folds recorded
    entries only; the filesystem half of `grep` and abandoned `/tree` branches are seen only
    by the conservative arm, whose `session_start` answer drives a notify and the one-time
    heal and nothing else. So a `grep` whose root no longer resolves, or a taint recorded on
    a branch the operator left, warns but does not block a model switch. **Accepted**: the
    alternative is a transcript walk with `statSync` per request on the hot path, which is
    the failure §3's second arm exists to prevent. Such a taint also carries no `data.from`,
    so `model_select` warns without a revert target.
15. **A cleared taint warns again on every resume, and that is deliberate but noisy.** The
    conservative arm ignores `secret-routing.clear`, so `session_start` still sees the
    transcript's taint and warns — on each `reload`, `resume` and `fork`, for as long as the
    session lives, whenever the **selected** model is remote (the next request goes to the
    selected model, not the one that last answered, so a session restored onto a local model
    stays quiet). **Accepted**: the warning is the only
    signal that the transcript still holds the material compaction will re-read, and
    suppressing it would make the asymmetry invisible. If it becomes noise, the fix is a
    remembered per-branch "warned" marker, not a quieter conservative arm.
16. **The measurement log grows with the session, inside the same transcript as the ledger.**
    One scan entry per gated result and one adjudication entry per call: a 1,000-tool-call
    session adds roughly 1,500 custom entries, which the session file carries, which
    `getBranch()` returns, and which every branch re-walk touches (the fold skips each in one
    comparison). **Accepted** for phase 1 — the log *is* the measurement, and the alternative
    is guessing `CONFIDENCE` and `MAX_WINDOWS`. The bounds that ship with it: no renderer is
    registered, so the transcript view is unaffected (`EntryRenderer` is per entry — it cannot
    aggregate to one line per turn), and the derivation never counts them. Retrieval is the
    session file: the entries are `custom` records with `customType`
    `secret-routing.scan` / `secret-routing.adjudicate`, readable with `jq` over the session
    JSONL. A hard cap, or a sidecar file, is a phase-2 decision taken once the numbers exist —
    and it must be taken before the router ships, because phase 2 adds no logging but inherits
    every entry.
17. **The re-scan's memory of what it withheld is module state, so a `/reload` starts without
    it.** §7's defence re-imposes the placeholder at request time, and it identifies a withheld
    result by `toolCallId` — the placeholder marker cannot serve, because a handler that
    restores the text is precisely one that removed the marker. That map lives in the extension
    instance, so `/reload` re-runs the factory and it begins empty. What this does **not** cost:
    the placeholder is already in the transcript, so every ordinary request stays gated, and
    `/resume` and `/fork` keep the instance (the map is deliberately not cleared at
    `session_start`, or the defence would go blind on the transcripts it exists for). What is
    left is narrow: a handler that restores bytes it did not withhold — against the transcript,
    or from its own out-of-band copy — for a result withheld before the reload. **Accepted** for
    phase 1: nobody ships such a handler today, and the alternative is a ledger entry per
    withheld result plus a fold on the request path, which trades a hot-path cost and byte
    growth for a case with no implementation. Revisit it if a second extension that touches
    `tool_result` content arrives.

18. **A veto suppresses the taint as well as the adjudication, for the whole result.** The
    veto set is tested before any hit (`scanText`), and a vetoed result returns before
    `appendTaint` — so on a **local** dispatch a result carrying an `ENC[...]` blob and a live
    credential together passes unjudged *and* leaves the session untainted, which means
    `model_select` has no reason to refuse the next switch to a remote model. That is wider
    than the per-line trade the set was chosen for. **Accepted** for phase 1, because the fix
    is not free in the other direction: tainting on a veto would taint every locally-read
    `ENC[...]` file — `modules/home-manager/pi/AGENTS.md` alone carries an `ENC[` and an
    `ssh-rsa` header — and those false positives would cost remote switching on ordinary
    documentation. The scan log records `veto` per gated result, so the sample decides whether
    the set is narrow enough to keep the trade; a **per-hit** veto (suppress only the hits a
    veto token overlaps) is the candidate fix if it is not.

## 10. Verification

Extend `scripts/pi-secret-guard-tests.mjs`, which already demonstrates that a broken
named import is not reported as a load error — so a load smoke test is required, and
2026-12-02 §12 item 4 asks for one in CI. The classifier is reached through one
function so a test can replace it, and no assertion may touch the network; the suite
already enforces. The command block is the one in 2026-12-02 §10.

Probes the operator runs before the implementation is trusted:

| # | probe |
|---|---|
| P1 | does the endpoint accept `model: "jev-latest"` when `/health` reports `jevos-v5`? |
| P2 | does overriding the built-in `typesafe` provider's `baseUrl` in `models.json` keep model `jev-latest` and its `typesafe-system-one` transport? |
| P3 | under `route/auto`, is `ctx.model` the virtual model, and does the last assistant message name the physical one? |
| P4 | does a `tool_result` replacement reliably keep the original content out of the next request, including where the original still lives in the session store? |
| P5 | does `model_select` stay silent across router dispatch? |
| P6 | classify round-trip from each network position (LAN, mesh, public internet) |
| P7 | does the endpoint log no request bodies? |

**Probe results, 2026-12-11.** **P2 passes**, run against the shipped transport rather than by
inspection: a model with `baseUrl: http://127.0.0.1:8799/v1` produced `POST /v1/systemone` with
`Authorization: Bearer <key>`, payload keys `model,state,questions`, model id `jev-latest`, and a
`bool` answer parsed as `{ type: "bool", probability: 0.93 }` with `stopReason: "stop"`. That also
settles the `authHeader` question the other way round from how it was left: the transport sends the
bearer itself, so `authHeader` stays unset.

**P1 passes.** `POST /v1/systemone` with `model: "jev-latest"` returns **200** and
`{"model":"jevos-v5","answers":{"secret":{"type":"noul","noul":0.9076,"...":...}},
"usage":{"input_tokens":32,"output_tokens":0}}`. Two facts from that body: the request id
`jev-latest` is accepted, and the endpoint **echoes the served model as `jevos-v5`** — so the name
`/health` reports is the model behind the alias, not a different id. The same request with
`model: "jevos-v5"` returned the same probability to all sixteen digits (0.9075977819470679), so the
two ids name one model rather than two. Auth matters: without a key
the same request returns **401**, and the wire tag is `noul` (§6.2).

**P6 is measured on two paths.** `/health` answered 200 in **54 ms**. Real adjudications, all 200:
**0.40 s and 0.42 s** from the llm01-side workspace, **0.55 s and 0.59 s** from a second host over a
different route. The 28-130 ms figure in §1 is server CPU, not client wait — the difference is the
network, and it is an order of magnitude. That puts `TIMEOUT_MS = 1500` at 2.5-2.7x the slower
median, which is the number §9 bullet 13 now reasons from. Worth noting from the same four calls: the
probability was bit-identical every time (`0.9075977819470679`), so the classifier is deterministic
and decision 18's content-hash memo rests on a measurement rather than an assumption.

**P4 is answered from the source, and there is no remaining question.** Read 2026-12-12 against the
pinned package, four sites:

- `pi-coding-agent/dist/core/extensions/runner.js:916-971` — `emitToolResult` applies each
  handler to a copy of the event and assigns `content` only when the patch supplies it; a patch
  that replaces `content` without `structuredContent` **deletes** `structuredContent`
  (:923-926); `details`, `isError` and `usage` are assigned only when defined (:927-935), so
  omitting them keeps the original. The returned event carries all five fields.
- `pi-coding-agent/dist/core/agent-session.js:420-451` — `_afterToolCall` passes the raw result
  to the hook, then takes `hookResult.content` **as the content** (`:436`) and returns the hook's
  `details`, `isError` and `usage` (`:446-450`).
- `pi-agent-core/dist/agent-loop.js:600-624` — the loop folds the hook's return into the tool
  result with `??` fallbacks and drops `structuredContent` when the content changed (`:608-621`),
  and `:627-648` emits `tool_execution_end` with that **finalized** result, so a second extension
  cannot recover the original from that event either.
- `pi-coding-agent/dist/core/agent-session.js:843` — the message persisted by `appendMessage` is
  the message built from the finalized result.

So the original reaches neither the outgoing request nor the **session store**, and no second
question survives that read. What the source cannot prove is that the extension is *in* that path
in a real process: that is what S6's loaded-set assertions check, and what P4 on a live host would
confirm.

Assertions:

1. classifier down → identical behaviour to 2026-12-02, one notify
2. prefilter hit + secret verdict + local provider → taint set, content intact
3. prefilter hit + secret verdict + remote provider → taint set, content replaced,
   placeholder present, and the original text absent from the next request;
   `structuredContent` gone, `isError` and `usage` unchanged (the runner merges omissions), and
   `details` either untouched or emptied, never carrying the withheld bytes
4. the detector never clears a taint, including after a restart of the classifier
5. `route/auto` on a tainted session never dispatches a remote provider for a
   `reason: "user"` request. For a continuation, decision 12 keeps the turn's model:
   assert instead that the outgoing request carries the withheld placeholder and no
   original text
6. `route/auto` on a clean session never dispatches a provider outside the router
   allowlist, and never dispatches the router's own provider
7. `continuation` returns `previous` and the dispatched model does not change; the
   thinking level survives
8. `dispatchedProvider` resolves through the virtual model and returns `undefined`
   before the first assistant message
9. resume, reload and fork re-derive taint from the conservative arm — recorded
   `secret-routing.taint` entries plus the shape replay, with `secret-routing.clear`
   ignored — and heal a branch that carries no routing entry by appending one taint entry,
   so the live readers gate from then on (assertion 23)
10. a host with no `providers.typesafe` in `models.json` registers nothing and changes
    nothing
11. tainted + select `route/auto` → allowed, and dispatch is local
12. a result with more than `MAX_WINDOWS` distinct hits taints without adjudication, and
    the content is withheld on a remote provider
12a. a single hit deep in a 200 KiB result is adjudicated normally (one window, one
    call) and, on a secret verdict, withheld — the case round 1's truncation rule got
    wrong
13. a scan of a result with no hit writes exactly one entry
14. with the full package set loaded, the detector announces itself once, and a
    deliberately broken sibling import produces no announcement
15. a second `tool_result` handler that re-emits the original content does not restore
    the secret to the outgoing request — a property test, not a position test: handler
    order is filesystem order and cannot be pinned
16. a detector-only taint cancels or goes local at compaction, against the summariser's
    own candidate list
17. `route/auto`'s provider id is absent from `models.json`'s provider set
18. a second virtual model, not in the routable allowlist, is refused by `model_select`
    on a tainted session
19. a taint recorded by **either writer** — the detector, or the guard's own shape-table
    gate — on a local session refuses the next model switch to remote in the same
    session, and the footer says so (G2)
20. `/secret-guard-clear` lets `route/auto` dispatch remote on the next request. A
    `resume` afterwards warns once from the **conservative** arm — the transcript still
    holds the secret — while the live readers stay cleared; that asymmetry is intended
    and is what this assertion checks
21. a turn with more than `MAX_PER_TURN` hit-bearing results admits exactly 12
    adjudications and taints the rest; the turn completes, and no result is dropped
    (a stubbed classifier records the admitted count, not wall-clock time)
22. a remote secret read that the live gate **blocks** leaves the session untainted: no
    `secret-routing.taint` entry is written and the footer does not claim secrets in
    context (the hot fold does not replay request shapes)
23. a resumed transcript recorded before this change, whose branch carries a shape match and
    no routing entry, gains exactly one `secret-routing.taint` entry; a second resume adds
    none, and a branch that already carries a clear gains none
24. `/route-pin local` sends a **clean** session to a local candidate for a `reason: "user"`
    request, and `/route-pin off` returns it to the scope's first remote — the pin is not
    only exercised in the tainted case

## 11. Files touched

| File | Change |
|---|---|
| `modules/home-manager/pi/default.nix` | `pi.classifier.baseUrl` and `pi.classifier.apiKey`; the `typesafe` override inside `lib.optionalAttrs`; `route/auto` in `enabledModels` under the same condition; the `enabledModels` filter; `piExtensionNames` |
| `modules/home-manager/pi/extensions/secret-routing.ts` | new — detector and router |
| `modules/home-manager/pi/extensions/sops-routing-guard.ts` | `dispatchedProvider`; the two-armed derivation — `taintFromTranscript` (conservative, ignores clears) plus `sessionTaint` (branch fold over the three routing customTypes only, no shape replay, reset-aware, memoised incrementally on `(leafId, lastFoldedEntryId)`, returns `{ tainted, trigger?, from? }`); one-time heal at `session_start` when a branch carries no routing entry; three live readers changed to `sessionTaint`; **`sessionTaintedWithSecrets`, `taintReason` and `taintedFromModel` deleted**, with the taint entry carrying `{ reason, from }`; the clear appends a `secret-routing.clear` entry **and its confirm text, its two notifies and the module header comment are updated** (they currently say the clear cannot survive a restart); `model_select`'s routable target and `previousModel ?? from` revert; `updateStatus` renders the pin as well as the taint; chat-filtered, route-aware `localHint()`. `secretReasonForToolCall` is unchanged, `replay: boolean` and all |
| `modules/home-manager/pi/extensions/sops-routing-guard.ts`, `readLocalProviders` | **not changed, and the coupling is deliberate**: it is the function that makes `typesafe` "local" (§9 bullet 11). Listed so the next reader finds it |
| `modules/home-manager/pi/extensions/compaction-summarizer.ts` | **not modified, and that is load-bearing**: it keeps calling `taintFromTranscript`, whose conservative arm ignores `secret-routing.clear`, so a clear cannot un-gate remote compaction. Its `providerIsLocal(ctx.model?.provider)` site is left alone because it asks which provider serves the summarisation call, not which provider the router would select — which under `route/auto` means the summarizer always reads `"route"` as remote. That is recorded in §9 bullet 12, not fixed here. Note also that `localSummarizers()` filters by declared-local provider only, so `typesafe/jev-latest` becomes a summarizer candidate that sorts last on `contextWindow`; harmless, and recorded rather than filtered. On a host whose only declared provider is `typesafe` it would be the only candidate, so compaction tries a classifier, fails, and cancels — still the safe direction, since a tainted session's candidate list never contains a remote |
| `modules/home-manager/pi/AGENTS.md` | the monotonic rule, the two hatches, and the withheld-result behaviour |
| `scripts/pi-secret-guard-tests.mjs` | §10 assertions, plus the virtual-model seam assertions 5-8, 11, 17-18 need (capture `registerVirtualModel`; fake `ctx.scopedModels` and `ctx.modelRegistry`) |
| `scripts/pi-secret-guard-tests.sh` | **not "unchanged"**: it exports two extension paths (`GUARD`, `COMPACTION`) and passes exactly those, so a third sibling must be added to both files and to the `.mjs` copy step. §10's load smoke test is extended to assert the detector registered |
| harness seams | `pi-secret-guard-tests.mjs` has **two** fake contexts — the guard harness's `ctx` and the summarizer section's local `mkCtx` — and both fake `getEntries`/`buildContextEntries`/`find`/`getAll` only. This change adds `sessionManager.getBranch` (the fold is branch-scoped), `sessionManager.getLeafId` (the memo key), `modelRegistry.classify` (the single replacement point for the classifier) and `modelRegistry.findOfType`. The fake `pi` also needs `appendEntry` (recorded, so the ledger and the scan log are assertable), `registerEntryRenderer` (no-op: the design registers none), `registerVirtualModel`, `registerCommand` and `on("input")`, plus a third loader for `secret-routing.ts` |
| `home/hosts/*/userOptions.nix` (the host option files) | opt-in per host, and the key `!command` |
| `docs/superpowers/specs/2026-12-10-pi-classifier-taint-routing-design.md` | this document |

## 12. Review outcome and open follow-ups

Reviewed twice on 2026-12-11, five passes each — initial zoom out, comprehension,
design/structural/style critics, and an intermediate zoom out that audited the first
four. Round 1's reports are in `docs/superpowers/reviews/2026-12-10-pi-classifier-taint-routing/`,
round 2's in `round2/` beside them.

The round-2 pass found that three of the round-1 blockers below were closed on paper and
that seven fixes regressed the section they touched, which is why the rows that say
"Fixed" should be read as "fixed in the round-3 revision" where the disposition says so.
Round 2's blockers, its audit of these rows and what each fix actually changed are in
`round2/intermediate_zoom_out_report.md` §3.

The round-3 pass — blind, three of five stages, reconciled by an audit — raised five blockers and
eleven majors. All five blockers were consequences of earlier fixes rather than surviving defects,
which is the shape of convergence: round 1's structural problems (no runtime carrier for the options,
a taint that could not be shared or re-derived, a patch that refused the only safe destination) are
gone. What this revision changes from it: the derivation now has **two arms** (the summarizer keeps a
conservative fold that ignores clears, so a clear cannot un-gate remote compaction; the live readers
and the router use a branch-scoped fold); `route()` no longer returns a model that ends the session;
the window budget taints on overflow instead of slicing; an empty scope means every chat model is
usable rather than a local pin; and continuation/retry return the **physical** thinking level. Reports
and the reconciler's deduplicated list: `round3/` beside this directory's other rounds.

The classifier's justification is no longer an open question: §8 records the measurement that settled
it, and §1 carries the number. What is still open is the threshold, which is §12 item 2.

Round-1 dispositions:

| # | Finding | Disposition |
|---|---|---|
| B1 | The taint cannot be shared or re-derived as specified | Fixed: decision 4 rewritten; transcript is the ledger |
| B2 | Five of seven options have no runtime carrier | Fixed: options reduced to `baseUrl` + `apiKey`; enable derived from `providers.typesafe` |
| B3 | Adjudication is an unlisted egress for candidate bytes | Fixed in part: §9 bullet 7 names it; payload is hit windows; P7 added. Endpoint choice is §12 item 5 |
| B4 | Patching `model_select` refuses the only safe destination | Fixed: three call sites, decision 15, routable target, assertion 11 |
| B5 | `maxBytes` truncation turns a true positive into a pass | Fixed: decision 17, windows, assertion 12 |
| B6 | The router is in its own candidate set; five names for one policy set | Fixed: candidate exclusion, `router allowlist` defined, G6 qualified. The claim that G6 was false was contested — Nix re-asserts the list each switch |
| B7 | Inherited cross-references resolve to the wrong document | Fixed: header grammar rule, references qualified |
| M1 | Compaction neither wired nor listed | Fixed: §11 row, assertion 16 |
| M2 | Phase 1 without the hatch §9 names | Contested in part: `/secret-guard-clear` exists today. Fixed: §9 bullet 3 names the phase-1 hatch |
| M3 | Adjudication cost per hit, retries unbounded | Fixed: decision 18, one per result, `maxRetries: 0`, memoised |
| M4 | "A miss is auditable" is false; no log specified | Fixed: every scan logged via `appendEntry`, assertion 13 |
| M5 | Detector absence is silent | Fixed: self-announce, assertion 14 |
| M6 | Gated set narrower than G3/G4 | Fixed in part: goals scoped to the gate; widening deferred (§9 bullet 9) |
| M7 | 79.6% does not transfer; tuning cannot measure recall | Fixed: source cited, transfer disclaimed, labelled sample required before phase 2 |
| M8 | False-positive population is this repo's text; `ENC[` in hits | Fixed: closed veto set, ciphertext named `false`, operator-addressed placeholder |
| M9 | Option surface, contradictory enable matrix | Fixed: router-only unreachable by configuration |
| M10 | Reuse: `ctx.scopedModels`, registry, candidate loop | Fixed: candidates from scoped models and the registry; loop shared |
| M11 | `/route-pin` has no staging channel | Fixed: pin is an entry; `/route-status` dropped |
| M12 | `route()` contract under-specified | Fixed: return shape, `failed`, declared fields, advertised window |
| M13 | G5 is true outbound only | Fixed: G5 restated, §9 bullet 8, route-aware `localHint()` |
| M14 | `tool_result` chain ordering; assertion did not exist | Fixed: ordering stated, re-scan defence, assertion 15 |
| M15 | No-local-model row contradicts the posture | Fixed: degrade with withholding, no error response |
| M16 | Goal set not self-contained | Fixed: G1/G2 stated, `ZDR` and `piZdrRemoteModels` defined |
| M17 | Decision 14 and §6.1 prescribe different mechanisms | Fixed: filter form, stated in both |
| M18 | §12 had no home for the review | Fixed: this section |
| M19 | Mid-turn taint unreconciled with decision 12 | Fixed: decision 12 states it |
| M20 | Two escape hatches with opposite risk | Fixed: §9 bullet 3 and decision 3 |
| M21 | Model id, citation, P2 | Fixed: `typesafe/jev-latest`, `models-configuration.md`, `authHeader` settled |
| M22 | §1's `kubectl` example contradicted its source | Fixed: request-versus-reply distinction |
| M23 | Adjudication question not executable | Fixed: worked call, one qualifier, `CONFIDENCE` stated at 0.8; round 3 added `timeoutMs`, `ctx.signal`, `maxRetries: 0` and the `stopReason` branch |
| M24 | `route/auto` under a local provider id is a leak | Fixed: rejected in §8, assertion 17 |
| M25 | No harness seam for the classifier | Fixed: §10 names the single function and the no-network rule |

Open questions:

1. ~~Which list is the policy?~~ **Done 2026-12-11: the session's scope.**
   `ctx.scopedModels` as resolved at session start, and whatever `/scoped-models` or a
   `Ctrl+S` save changes it to during the session. The router does not compare it against
   `piZdrRemoteModels`, and a non-ZDR remote in it is not an error. Consequence recorded
   in §9 bullet 5: an accidental `Ctrl+S` append is policy until the operator removes it,
   and nothing warns. This closes 2026-12-02 §12 item 1 in the only sense available
   without a second authority.
2. **Threshold, window size, hit budget and per-turn budget.** `CONFIDENCE` ships at a
   provisional 0.8 (§6.2), and the other constants are provisional with it. The
   *justification* question is answered — the prefilter fires on 12.7% of this repo's
   tracked files and every one of those is a false positive (§8), which is why the
   classifier exists. What remains is the threshold: phase 2's labelled sample — real
   tool results, half containing live-shaped secrets — sets `CONFIDENCE`, and phase 1's
   scan log sets the window and per-turn budgets from measured hit and false-positive
   rates.
3. **Does the withheld-result placeholder need its own status-line entry?** The guard
   already owns `STATUS_KEY`; a second key is easy but the footer is not empty.
4. **Complexity tiering.** Deferred by design. The ledger and candidate set are the
   extension point; the phase pattern in pi's own `jev-router.ts` example is the
   precedent for a later phase that keeps one classify per turn.
5. **In-process adjudication.** jevos-v5 is a 17-layer INT8 OpenVINO model that answers
   in tens of milliseconds on a CPU, so the zero-egress version of this design is not a
   bigger machine — it is running the classifier beside pi rather than calling titan.
   Deferred: it puts an OpenVINO runtime (or an ONNX export of the same model) and a
   pinned model artifact on every host that runs pi, the macBook included, and it
   creates a second classifier version to keep in step with titan's. Not measured: the
   per-adjudication latency on a laptop CPU, and whether the model plus its runtime is
   a size the macBook should carry. It is the change to build if §9 bullet 7's residual
   ever has to be zero. It does not compete with halogen: nothing in this design runs
   inference on llm01.
6. **Widening the gated set.** `codemode`, MCP, web fetch and subagent results carry
   arbitrary text today (§9 bullet 9). Blocked on phase 1's numbers, because widening
   before the threshold is measured makes the measurement uninterpretable.
