# Classifier-Driven Taint Detection and Model Routing for pi

**Date:** 2026-12-10
**Status:** draft, reviewed 2026-12-11 — reports in `docs/superpowers/reviews/2026-12-10-pi-classifier-taint-routing/`

Supersedes nothing. Extends `2026-12-02-pi-secret-provider-routing-design.md`; that
document's decisions 1-10, its §7 failure table, and its §9 limits stay in force.
Read it first; this document names only what changes.

Bare `§N`, `§N.M` and `decision N` refer to this document. Anything inherited from
`2026-12-02-pi-secret-provider-routing-design.md` is prefixed `2026-12-02`.

## 1. Problem

The 2026-12-02 gate decides from **the shape of a request** — the path in a `read`,
the tokens in a `bash` command, the root of a `grep`. It never looks at what came
back. Three consequences, all already on the record in that document:

- 2026-12-02 §9 bullet 3 — an evasive caller is not stopped. `terraform output`,
  `journalctl -u x | grep password`, a build log that echoes an environment variable:
  none of them match a path or a command table, so none of them taint.
  `kubectl get secret -o yaml` is in the table and is still not caught, because the
  table matches the request and not the reply. Under a remote provider, all four put
  the content straight into a third-party context.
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

A decision model closes all three. `https://jev.titan.arrieta.eu` runs
**jevos-v5** — a 17-layer OpenVINO INT8 classifier serving the TypeSafe System One
API (`POST /v1/systemone`: a `state` plus typed `bool`/`choice`/`score` questions,
returning probabilities, no generated text). It is self-hosted, costs nothing per
call, and answers in 28-130 ms on **titan's CPU** — it shares no accelerator with any
chat model, so adjudication can neither starve halogen nor be starved by it. pi
supports the API natively: `typesafe` is a
built-in provider whose `jev-latest` model uses `api: "typesafe-system-one"`,
reachable from extensions through `ctx.modelRegistry.classify()`.

## 2. Goals

G1 and G2 are 2026-12-02's goals and stay in force. G1 — no secret crosses to a
remote provider — is a scope there, not a boundary; G6 narrows that gap for routed
sessions only. G2 is unchanged and restated nowhere here.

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
- **G6 — the scope becomes enforced for routed sessions.** On the virtual model the
  router reaches only models in the router allowlist. The live list is the policy
  (operator, 2026-12-11), so a mid-session `Ctrl+S` append or a host's
  `pi.extraEnabledModels` is not an exception to the goal — it is a policy change, made
  by the operator, in a place that is visible. G6 closes 2026-12-02 §12 item 1 in the
  only sense available without a second authority: the router cannot reach what the list
  does not name.

**Constraints inherited from 2026-12-02.** Both hosts that run pi get this from one
declaration, it survives a Nix switch, and nothing that makes it work lives in
`~/.pi/agent` as state Nix did not generate.

## 2a. Non-goals

- **The classifier is not a security boundary.** It is a yes/no detector bolted onto a
  heuristic gate that is itself, per 2026-12-02 §2a, not a boundary against a hostile
  model. It adds recall. It removes none of the 2026-12-02 §9 limits.
- **The classifier never loosens policy.** See decision 3. This is the load-bearing
  constraint of the whole design.
- **Complexity-based model selection is not here.** The router built here answers
  "which model is *allowed*"; "which model is *worth it*" is a later change that
  reuses the same router and the same ledger. Nothing here blocks it.
- **No prompt-injection detection on fetched web content.** Different question,
  different failure mode, separate change.
- **No secret is managed here.** Unchanged from 2026-12-02 §2a.

## 3. Terms

**selected model.** What the operator chose. `ctx.model`. Under a virtual model this
is the virtual model, whose provider is the router's own provider id and appears in
no `models.json`.

**dispatched model.** The physical model that actually answered. `session-format.md`:
the latest `model_select` entry is the selected model, "which may be a virtual
model; assistant messages then name the physical model that answered". Recoverable
from the last assistant message on the branch.

**taint.** A fact derived from the session transcript, not held in module memory: a
shape-table match on a `toolCall`, a `secret-routing.taint` entry appended by the
detector, or a withheld-result placeholder in a `toolResult`. Derived in one function,
`taintFromTranscript`, by the guard and by every reader. Because it is derived rather
than held, it survives `reload`, `resume` and `fork`, and no extension needs to see
another extension's module state.

**jev and halogen, one trust domain.** Both are operator-owned services on the
operator's own network, reached the same way from every host. Adjudicating on jev is
not a crossing in the sense a provider is: the transcript already goes to a model the
operator owns, on the same terms. What is new is narrower and is recorded as such in
§9 bullet 7: a *local* session, which today sends nothing anywhere, sends its hit
windows to jev for judgement.

**router allowlist, and it is the policy.** The live `settings.enabledModels` set read
at `route()`. The live list is the policy (operator, 2026-12-11): what it names may be
routed to, what it does not may not, and there is no second authority to compare it
against. `piZdrRemoteModels` seeds it and every Nix switch re-asserts it, so the
declared set and the live set differ only when the operator appends a model mid-session
with `Ctrl+S`, or a host declares `pi.extraEnabledModels` — and both of those are then
also policy, deliberately.

**ZDR.** Zero data retention: an endpoint whose provider terms the operator has read
and treats as not retaining request bodies. `piZdrRemoteModels` is the declared list —
currently four `opencode-go` models in `default.nix` — and it is a module literal, not
a host option; `enabledModels` is derived from it.

**jevos-v5 accuracy, as published.** yes/no 79.6% on 999 hand-written questions,
88.8% on held-out rules, choice 73.5%, **score 48.3%**, agent-instruction questions
74.0% (DynaBench). Source: jevos-v5 release notes, read 2026-12-10. 79.6% is the
publisher's yes/no figure on their own 999-question set. Nothing in this document
assumes it transfers to truncated, code-heavy tool output; the labelled sample in §10
is what would replace it. Two design facts follow: use `bool`, and phrase questions
positively — the release notes call out negatively-phrased questions as a known weak
spot. `score` is not used anywhere in this design.

**prefilter.** A deterministic, in-process, sub-millisecond scan of a tool result that
decides whether the classifier is consulted at all. It is the recall bottleneck of G3
and it is the only part that runs on every tool result. It produces **hits** or
**vetoes**: a veto is content that is secret-shaped and known safe to disclose.

**adjudication.** One `classify()` call per tool result, over that result's hit
windows, answering one `bool`.

## 4. Design decisions

| # | Decision | Choice | Why not the alternative |
|---|---|---|---|
| 1 | Where content is judged | **`tool_result`, before the next request is built** | The deferred 2026-12-02 §9 bullet 8 gate was `before_provider_request`, rejected because a continuation sends only what is new. `tool_result` is where content enters, it fires once per piece of content, and a handler may replace it. Judging at egress would re-judge the same transcript on every request of a turn. |
| 2 | What happens on a remote provider when adjudication says secret | **withhold the content** — replace the tool result with a placeholder | Tainting after the fact lets the true positive leak and only stops the next turn, which makes the detector a reporting feature. Withholding is the only thing that makes fail-open (decision 8) survivable inside G4's scope. |
| 3 | Classifier's authority | **monotonic: it may add a taint, never clear one** | A false taint costs friction; a false clear is a leak. `/secret-guard-clear` was deliberately put behind a `ctx.ui.confirm` (issue #204 F3) so that the party judging a false positive is a human. A 79% classifier must not hold the only key to the dangerous direction. Two hatches, and they are not interchangeable: `/route-pin local` relaxes nothing and is the safe one; `/secret-guard-clear` is the one that loosens, which is why it is behind a human confirm and why the model is never offered it. |
| 4 | Where the taint lives | **derived, not shared** — the transcript is the ledger | `pi.appendEntry` records a detector taint; `taintFromTranscript` reads it. No state export, no setter. The alternative was exporting setters and getters from the guard, and it cannot work: pi loads each extension through its own jiti with `moduleCache: false`, which is why the guard's own export contract requires every export to be a pure function of its arguments and the filesystem (2026-12-02 precedent: `providerIsLocal`, `taintFromTranscript`). Duplicating the flag would create two truths; importing it creates three. |
| 5 | How the guard sees through the virtual model | **`dispatchedProvider(ctx)` — last assistant message on the branch; else unknown** | The guard asks `providerIsLocal(ctx.model?.provider)` in three places. A virtual model's provider is the router's id, absent from `models.json`, so `providerIsLocal` returns false and **every secret read under the virtual model would be blocked as remote** — the router would be dead on arrival. Falling back to "unknown" on the first request is safe: a tool call cannot exist before the first assistant message, so the `tool_call` gate always has a dispatched model to read. This works only because the virtual model's provider is one the guard cannot mistake for local; see §8. |
| 6 | Guard vs router authority | **guard stays authoritative and must work without the router** | A virtual model is opt-in per session. If the router were the boundary, selecting a plain model would drop the policy, which is weaker than today. The router is a convenience layer; the guard is the gate. |
| 7 | Router candidate set when clean | **the router allowlist, intersected with chat models; the live list is the policy** | `enabledModels` is the one list pi resolves, and §9 bullet 5 records how it can gain a remote. A declared list that disagreed with the live one would be a second authority, and the operator's decision of 2026-12-11 is that there is one. A second generated artifact was deleted once already in review. |
| 8 | Default posture | **fail-open: remote unless tainted** | Operator's call, 2026-12-10. Fail-closed would pin most sessions to the local model and would front-run the deferred complexity phase. Consequence recorded in §9 bullet 1. |
| 9 | What the classifier is asked | **one `bool`, positively phrased, over hit windows** | `score` is 48.3% — unusable. `choice` is 73.5% and adds labels nothing here consumes. Negatives are a documented weak spot. Windows, not the blob, because the payload is candidate secret material (§9 bullet 7). |
| 10 | When the classifier runs | **only on prefilter hits, only on `read`/`bash`/`grep` results** | A WAN round trip per tool call is not affordable, and 2026-12-02 decision 8 already fixed the gated set. `kubectl`, `terraform` and `journalctl` all arrive through `bash`, so the scope does not need to widen today. Other content paths are recorded in §9 bullet 9. |
| 11 | Classifier unreachable | **behave exactly as 2026-12-02 specifies, with one notify per session** | Classifier failure must not make the gate weaker than it is today. One notify per session, not per call. |
| 12 | Router on `continuation`/`retry` | **continuation → `previous`; retry → `request.failed ?? previous`; neither → normal selection** | `virtual-models.md`: switching between turns loses the prompt cache. `previous` is the latest *successful* response, so on a retry it may not be the model that failed; `failed` is. A taint discovered mid-turn therefore protects the current turn by withholding and reaches the router at the next user request. The model does not move mid-turn: a switch would discard the prompt cache on the turn that just got expensive. |
| 13 | jev wiring | **override the built-in `typesafe` provider's `baseUrl` in `piModels`** | `models-configuration.md:16` — "A built-in provider ID changes that provider", and `baseUrl` "Also applies to the provider's built-in models", so the catalog entry and the `typesafe-system-one` implementation survive. Declaring a new provider with `type: "classifier"` requires supplying a `classifiers` implementation, and `typesafe-system-one` is not exported for reuse. Probe P2 confirms before implementation. If it fails: declare the provider with an explicit classifier implementation, or run the classifier in-process (§12 item 5). |
| 14 | The classifier must not join `enabledModels` | **keep it in `piModels.providers` and exclude it from the `enabledModels` derivation by name** | `enabledModels` is derived from `builtins.attrNames piModels.providers` (`default.nix:117`); a classifier provider yields a `provider/*` pattern matching no chat model, and an unmatched pattern is a startup warning. A second attribute set would be a second list, and the predecessor deleted a generated artifact rather than keep two. The name in the filter is hardcoded, so a provider rename must be copied into the derivation — accepted, and commented there. |
| 15 | Provider categories | **three, not two: local physical, remote physical, routable** | "Routable" is a virtual model whose router provably selects local while tainted. `model_select` asks about the *target*, not about what is in context, so it needs this third answer: without it, a tainted operator selecting `route/auto` — the only safe destination — is refused and reverted. The harness fails if `route/auto` is registered without that guarantee. |
| 16 | What leaves the machine | **hit windows, not the head of the blob** | ±512 B around each hit, overlaps merged, budget 8 windows per result. The adjudication payload is candidate secret material, so it is the smallest thing that can answer the question. |
| 17 | A verdict on a prefix | **is never a verdict on the whole** | A hit outside the adjudicated window taints without adjudication. The alternative — adjudicate what fits and pass the rest — turns §1's build-log example into a pass by construction. |
| 18 | Adjudication count | **once per result, `maxRetries: 0`, memoised by content hash** | The question is "does this result carry a secret", which is one question per result, not one per matched token. The transport retries twice by default with a fresh timeout per attempt, so the deadline would not be the deadline. A cached "secret" verdict is monotonic-safe and a cached "not secret" verdict cannot go stale for identical bytes. |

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
   guard (unchanged policy, new predicates)
        tool_call / updateStatus / session_start -> dispatchedProvider(ctx)
        model_select -> the *target*, admitting local, routable, and nothing else

   taint is derived, never held:
        transcript -> taintFromTranscript -> guard, router, summarizer
                   = toolCall shapes + secret-routing.taint entries
                     + withheld placeholders
```

One declaration, two readers:

```
piModels.providers --render--> ~/.pi/agent/models.json --read at session_start--> guard
        |                   (also carries providers.typesafe, the      ^
        |                    enable signal for the detector)            |
        |                                                              |
        +-- pi.classifier.baseUrl/apiKey ------+                       |
        |                                      |                       |
settings.enabledModels --resolved at startup--> ctx.scopedModels --read at route()
        ^
        +-- derived from piZdrRemoteModels + declared local providers
```

## 5a. Phasing

Two shippable halves, in this order, because the second changes what the first is
worth:

1. **Detector** — §6.2 plus the derivation change it needs. Strictly additive to the
   existing boundary; nothing about operator muscle memory changes.
2. **Router** — §6.3 plus `dispatchedProvider` (§6.4). This is the half that makes a
   detector miss consequential, so it ships only after the operator has run the
   detector on a live host and read its logged scans.

Both are in one spec because they share the derivation, the Nix surface, and the
harness. Phase 1 withholds, and its hatch is `/model` plus the existing confirm-gated
clear; phase 2 adds the pin so the operator does not have to leave `route/auto` to use
it. Phase 1's derivation change reaches compaction without touching it, which is the
argument for one derivation over two. The two halves register under one Nix condition,
so a host cannot ship the router without the detector.

## 6. Components

### 6.1 `modules/home-manager/pi/default.nix` — jev wiring

```nix
# `typesafe` is a built-in provider whose only model is `jev-latest`,
# api typesafe-system-one. Overriding baseUrl alone keeps pi's own catalog entry
# and its own API implementation -- see models-configuration.md:16 and probe P2.
typesafe =
  { inherit (piCfg.classifier) baseUrl; }   # https://jev.titan.arrieta.eu/v1
  # The second field is the key, taken from the same option set: a "!command" pi
  # resolves at request time. It is a command, never a literal, so no secret
  # enters the repository or the store -- see the paragraph below.
  // { inherit (piCfg.classifier) apiKey; };
```

The built-in `typesafe` provider's own implementation already sends the key as a
bearer token, and `authHeader` defaults to false (`models-configuration.md:22`), so
`authHeader` is not set.

The key follows the rule already written for `pi.publicApiKey`: never in this repo,
never in Nix, because the repo is public and the store is world-readable and keeps
every copy forever. Each host supplies a `!command`. On NixOS hosts that is a
sops-nix secret read through a helper; on the macBook it is a keychain lookup, same as
the halogen public key.

New options under `pi.`:

| option | type | default | purpose |
|---|---|---|---|
| `pi.classifier.baseUrl` | str | `https://jev.titan.arrieta.eu/v1` | the jevos endpoint |
| `pi.classifier.apiKey` | str | `""` | pi `!command` form; empty means the request is sent without a key, and the endpoint answers 401, which is the classifier-unreachable path |

**There is no enable switch and no second carrier.** Adjudication is on when
`providers.typesafe` is present in `models.json` — the file the guard already reads,
and the same file the detector reads for `providerIsLocal`. Nothing else decides it,
so there is no flag to lose.

Registration is gated by what Nix emits, not by a runtime flag: the detector registers
when `providers.typesafe` is present; the router registers when `route/auto` is in
`enabledModels`. Both are emitted together, so **router-only is unreachable by
configuration** — the combination §8 rejects cannot be built.

The `typesafe` provider block is emitted **only when the classifier is enabled for the
host**. Declaring it with an empty key would put a credential-less classifier in the
catalog, which fails differently from the intended "adjudication disabled": the router
could select a classifier with no credentials.

`route/auto` must be added to `enabledModels` or it is not selectable. The classifier
must not be added to it, and that requires a filter in the derivation, not care:

```nix
# The name is hardcoded on purpose: one list, filtered, not a second list.
# A provider rename must be copied here -- see decision 14.
map (name: "${name}/*") (builtins.filter (n: n != "typesafe") (builtins.attrNames piModels.providers))
```

so the classifier provider never yields a `typesafe/*` pattern matching no chat
model — the unmatched-pattern startup warning `default.nix:117`'s own comment
describes.

### 6.2 `modules/home-manager/pi/extensions/secret-routing.ts` — detector

`pi.on("tool_result", ...)`. Chained transformation: returning `{ content }` replaces
the result, and the replacement is what the next request carries.

**Prefilter.** Deterministic, in-process, a scan that does not copy the result. Wide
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
const result = await ctx.modelRegistry.classify(model, {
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
});
// taints when result.answers.secret.probability >= CONFIDENCE
```

`CONFIDENCE` is the probability of `true`. It is a constant in this file, not a Nix
option, because it is unvalidated until §10's sample exists; §12 item 2 is where the
number is set. The same is true of the window size and the hit budget.

**Count and cost.** One adjudication per result, not per hit. Verdicts are memoised
per session by content hash; a cached "secret" verdict is monotonic-safe, and a cached
"not secret" verdict cannot go stale for identical bytes.

**Actions.**

| dispatched provider | verdict | action |
|---|---|---|
| local | secret | taint the session; content passes; notify, naming the trigger |
| remote or unknown | secret | taint the session **and** replace the content with the placeholder |
| any | not secret | pass; log the call and the probability |
| any | error, timeout, classifier model unresolvable | pass; one notify per session; log |

**Placeholder.** It must end the attempt rather than invite a retry, because a
withheld result the agent treats as a transient failure becomes a loop:

```
[secret-routing] result withheld: <reason>. The content was not sent to a remote
model. Do not retry it on this model. To read it, switch to a local model with
/model -- or, in a routed session, /route-pin local. The operator can also clear a
false positive with /secret-guard-clear.
```

The remedy is addressed to the operator, because a model cannot change its own model.
It is repeated in the notify, which is where the human reads it.

**Every scan is logged.** Every gated result appends one entry — `tool`, `bytes`,
`ms`, `hit|none` (with the signal when hit) — and every adjudication appends its
probability, verdict and window count. Both go through `pi.appendEntry` with a
registered renderer, so the record is durable, branch-scoped, visible in the TUI, and
never enters the model's context. A prefilter miss is visible as a scan with no hit,
which is exactly the attribution §9 bullet 1 needs.

**Three prohibitions.** Never clear a taint (decision 3). Never adjudicate a tool
outside the gated set. Never block the tool itself — the command has already run by
the time `tool_result` fires, and blocking there would refuse after the content is
already in context.

### 6.3 `modules/home-manager/pi/extensions/secret-routing.ts` — router

`pi.registerVirtualModel({ provider: "route", id: "auto", name: "Auto (route)",
thinkingLevels: <the union of the local candidates' levels>, contextWindow: <the
smallest local candidate's window>, maxTokens: <the smallest local candidate's> })`.

The advertised window is the smallest candidate's, because compaction checks the limit
of the model a request is routed to and the router may route to any of them.

```
route(request, ctx):
  reason == "continuation" -> { model: request.previous.model,
                                thinkingLevel: request.thinkingLevel }
  reason == "retry"        -> { model: (request.failed ?? request.previous).model,
                                thinkingLevel: request.thinkingLevel }
  neither/other reason     -> fall through

  tainted = taintFromTranscript(ctx) !== undefined
  pinned  = last "secret-routing.pin" entry on this branch

  if pinned == "local"                    -> first local candidate
  else if tainted                          -> first local candidate
  else if pinned == "remote"               -> declared default remote
  else                                     -> declared default remote

  within the chosen set, take the first candidate whose credentials resolve; if none
  resolve, take the first local candidate regardless and notify; if there is no local
  provider at all, stay on the previously dispatched model, keep withholding, and say
  so once in the status line -- an error response here would stop the session,
  including the message where the operator would clear the taint.

  every return carries thinkingLevel: request.thinkingLevel
```

Candidates come from `ctx.scopedModels` (resolved at session start, `--models`
included) intersected with `ctx.modelRegistry.getAll()` filtered to `chat` models,
minus the router's own provider. If `ctx.scopedModels` is empty — unreachable for a
routed session, since `route/auto` must itself be scoped — notify once and go local
rather than treating it as unscoped.

The candidate-resolution loop (filter to a set, find in the catalogue, resolve
credentials, tally failures) is one shared function beside `localProviderInfo()`,
called by the router and by `compaction-summarizer.ts`. Credential presence is not
credential validity — the summarizer already measured that.

The pin is an entry, not router state: `/route-pin local|remote` appends
`{ pin }` to the branch, and `route()` reads the last one. Router `state` is written
only by `route()`'s return value, so a command handler cannot set it, and a
module-level pin would survive a `/tree` navigation into a branch where it was never
set — the opposite of branch behaviour.

Commands: `/route-pin local|remote` only. There is no `/route-status`: the footer
already reports the selected model, the dispatched model, the taint and its trigger.

`reason: "direct"` — a compaction summary or an extension `streamSimple` — goes local
when tainted, matching what `compaction-summarizer.ts` re-derives for itself.

### 6.4 `modules/home-manager/pi/extensions/sops-routing-guard.ts` — the patch

**Three** call sites move from `ctx.model?.provider` to `dispatchedProvider(ctx)`:
`updateStatus`, `session_start`'s resumed-session warning, and `tool_call`.
`model_select` is not one of them: it asks about the *target*, not about what is in
context, and keeps `event.model`.

`model_select` admits a local target, a remote target that is not tainted, and a
**routable** target — a virtual model whose router provably selects local while
tainted (decision 15). `taintedFromModel` is only set when the tainted read happened
on a physical model; a taint taken under a virtual model leaves it unset, and the
revert falls back the way it already does when `previousModel` is absent.

New exports, continuing the existing export-contract comment pattern:

| export | purpose |
|---|---|
| `dispatchedProvider(ctx)` | `{ provider, id }` from the last assistant message on the branch, or undefined when there is none |
| `taintFromTranscript(ctx)` | extended: shape-table replay, plus `secret-routing.taint` entries, plus withheld placeholders |

`dispatchedProvider` returns `undefined` when no assistant message exists yet. Every
caller treats `undefined` as remote, which is decision 5 of 2026-12-02 unchanged.

The predicate names are not interchangeable: `providerIsLocal` is the export the
summarizer imports, `isLocalProvider` is the module-internal call the live gate uses.
The extension contract (`sops-routing-guard.ts:214-232`) is why: an export must be a
pure function of its arguments and the filesystem, never of module state.

`localHint()` gains a route-aware variant: when the selected model is a virtual model,
the refusal names `/route-pin local` rather than a provider id the operator cannot
select without leaving the router.

`model_select` keeps its revert. It fires on operator switches, not on router
dispatch, so the two mechanisms do not interact; probe P5 checks that.

### 6.5 Wiring and hygiene

- `piExtensionNames` gains `"secret-routing.ts"`; the pruner reports anything undeclared
  and drops its `home.file` link, so an omission here is a silent removal on the next
  Nix switch.
- The new file imports from `./sops-routing-guard.ts`, so it must come from
  `piExtensionStoreDir` rather than being installed per file from
  `./extensions/${n}` — the sibling-import constraint already documented in
  `default.nix`.
- The extension announces itself once per session (one `session_start` notify naming
  the detector as loaded, or one status key), so a non-loading detector differs from a
  clean session.
- `piExtensionNames` order is irrelevant for the router, which calls the guard's
  getters at request time, and **not** irrelevant for the detector's `tool_result`
  transformation, which is ordered against every other transformer.

## 7. Failure handling

| situation | behaviour |
|---|---|
| classifier unreachable, timeout, non-2xx, `stopReason: "error"` | content passes, no taint added, one notify per session, logged. Identical to 2026-12-02 behaviour |
| `pi.classifier.apiKey` empty | the request is sent without a key, the endpoint answers 401, and that is the unreachable path |
| classifier request would retry | no retries are configured (`maxRetries: 0`), so the deadline is one request |
| classifier reachable but not ours | treated as the unreachable path; one notify; nothing extra withheld on that ground |
| `models.json` unreadable | unchanged from 2026-12-02 §7: provider set empty, everything remote, every secret read blocked |
| dispatched model unresolvable | treated as remote (fail closed for content, which is decision 5 of 2026-12-02) |
| hit outside the window budget | taint, notify once per result, logged; no adjudication |
| a hit whose window cannot be built | taint; logged as "window unavailable" |
| router candidate has no credentials | next candidate; if none resolves, first local candidate and notify |
| no candidate and no local provider | stay on the previously dispatched model, withholding stays on, one status line; exits are `/secret-guard-clear` (confirm) and `/new`. No error response |
| `pi.enable = false` on a host | nothing new written; unchanged from 2026-12-02 §7 |
| Nix switch changes the provider set mid-session | guard reads at `session_start`; router reads at `route()` — a running pi therefore updates its router mid-session but not its guard. Recorded rather than fixed: making them agree means re-reading per request for no measured gain |
| a second extension also replaces `tool_result` content | handlers run in extension load order and the last full `content` wins; the detector re-scans for the withheld marker before the request is built, so a late handler that restores the text is re-withheld. Structured content from the original result is dropped deliberately |
| detector did not load | the announce is absent and no scan entries appear; §10 asserts both |

## 8. Alternatives considered

**Fail-closed routing.** Local unless affirmatively proven clean. Rejected by the
operator on 2026-12-10: it pins most sessions to the local model and front-runs the
deferred complexity phase. Its one real advantage — that detector misses are covered
by the default route — is replaced here by withholding (decision 2).

**Detector only, no router.** Strictly additive, no change to the guard's core
predicate, no virtual-model provider problem. Rejected because it leaves G5 and G6
unaddressed, and because the revert path stays the only taint response.

**Router only.** Cheapest, and it closes G6. Rejected as unsafe on its own: today a
missed taint matters only if the operator chooses to switch, whereas a router makes
that same miss mean the agent hands the secret to a remote model unprompted.
Automation turns an existing gap into a live one, so the detector ships with it. The
Nix surface cannot build this combination (see decision 14 and §6.1).

**Judge content at `before_provider_request`.** The gate deferred in 2026-12-02 §9
bullet 8. Still wrong for the reason given there, and `tool_result` is strictly
better: once per piece of content instead of once per request.

**Two pi profiles, one holding the age key and only local providers.** Still the
strongest option in principle (2026-12-02 §8) and still the fallback if this proves
annoying. It subsumes this design rather than competing with it.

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
it removes the signal, and a 79.6% detector asked about a blank loses the only thing
that made it better than the prefilter.

## 9. What this does not stop

Marked **accepted**, **mitigated**, or **deferred**, as in 2026-12-02.

1. **Fail-open plus a detector whose transfer to this corpus is unmeasured means
   content-borne secrets still reach a remote.** The prefilter is the recall
   bottleneck; anything it misses is never adjudicated. **Accepted** — the operator's
   explicit choice on 2026-12-10, traded against being pinned to the local model.
   Mitigations: prefilter deliberately wide, every scan logged with its signal, every
   adjudication logged with its probability. A prefilter miss is visible as a scan
   with no hit, which is why every scan is logged; a result the gate never saw is
   attributable to the gate, not to the detector. The 79.6% figure is the publisher's
   yes/no result on their own question set and is not assumed to transfer (§3).
2. **The classifier is not a boundary and can be wrong in the loosening direction.**
   **Mitigated** by decision 3: it can only add taint. The one place it could loosen
   is a withheld result that the operator then clears — which requires a human at a
   `ctx.ui.confirm`.
3. **A false positive on a remote provider blinds the agent mid-task.** A Nix hash, a
   PEM certificate, or a base64 blob can read as a secret; the prefilter signals
   `password=`, `token=` and `api[_-]?key` fire on this repository's own files.
   **Mitigated** by the closed veto set, by naming ciphertext and hashes as `false` in
   the question, and by a placeholder that forbids retry and names both ways out.
   **Accepted** as the cost of decision 2. Two hatches, and they are not
   interchangeable: `/route-pin local` keeps the session tainted and moves it to a
   local model, so the content may be read and nothing new leaves the host;
   `/secret-guard-clear`, behind a confirm, removes the taint and lets the router
   dispatch remote again with that content in context — only a human may take it, and
   it is the one loosening direction in the design. The phase-1 hatch is `/model` plus
   that clear; phase 2 adds the pin.
4. **Unrouted sessions are unchanged.** The router is opt-in. A session on a plain
   model gets G3 and G4 (the detector is not opt-in) but not G5, and G1 stays a scope
   there exactly as it is today (2026-12-02 §2). **Accepted**, and the reason decision
   6 keeps the guard authoritative.
5. **The router allowlist can change mid-session, and the change is the policy.** Nix
   re-asserts it from the declared ZDR list on every switch (`default.nix:113-126`,
   whose comment records that the declared value wins the merge), so the set the router
   reads is local providers plus the declared ZDR list. It gains a remote only by (a) a
   mid-session `Ctrl+S` append, observed on 2026-12-10 with `opencode-go/glm-5.3-flash`
   and `opencode-go/deepseek-v4.1-flash`, neither in `piZdrRemoteModels`, or (b) a
   host's `pi.extraEnabledModels`, a deliberate single-model addition in that host's
   `userOptions.nix`. **Accepted** — the live list is the policy (operator, 2026-12-11).
   What this does not do: catch a mistake. A model appended by accident with `Ctrl+S` is
   policy until the operator notices, and nothing warns.
6. **Everything in 2026-12-02 §9 still applies.** The gate still matches text on the
   request side; an evasive caller, an expansion, or a below-top-level grep is still
   not caught at request time, and the detector only sees what a tool returns.
   **Accepted**, unchanged.
7. **The adjudicator is an egress path.** Candidate secret bytes leave the host to be
   judged: the hit windows of a gated result go to jev, on the operator's own network
   and the same trust domain as halogen. It is not a crossing in the sense a provider
   is. What is new is narrow: a *local* session, which today sends nothing anywhere,
   now sends its hit windows to jev. **Accepted**: the endpoint is operator-owned,
   holds no chat context, logs no request bodies (probe P7), and the payload is hit
   windows, not the blob. Residual: whoever operates the classifier sees candidate
   material; in-process adjudication removes it entirely (§12 item 5).
8. **A routed session still needs one operator action to read a secret.** The guard
   refuses a secret read while the router has dispatched remote, and its hint names
   local providers the operator cannot select without leaving the virtual model.
   **Accepted**: `/route-pin local` is that action, it keeps the router selected, and
   it is phase 2. Making the pin automatic on a refused read is rejected — a tool call
   would then choose the session's routing.
9. **Other content paths are not gated.** `codemode`, MCP tool results, web fetches
   (`pi-web-access`) and subagent transcripts can carry arbitrary text into the context
   without adjudication. **Deferred**: widening the gate is its own change, because it
   multiplies adjudication volume on the two laptop hosts and would make phase 1's
   threshold measurement uninterpretable. The scan log is the measurement that decides
   it.
10. **A tainted session with no reachable local model keeps running with withholding**
    rather than failing. **Accepted**: the status line says so, and the operator has
    two exits — `/secret-guard-clear` (confirm) and `/new`.

## 10. Verification

Extend `scripts/pi-secret-guard-tests.mjs`, which already demonstrates that a broken
named import is not reported as a load error — so a load smoke test is required, and
2026-12-02 §12 item 4 asks for one in CI. The classifier is reached through one
function so a test can replace it, and no assertion may touch the network; the suite
already protects that property structurally. The command block is the one in
2026-12-02 §10.

Probes, the operator runs before the implementation is trusted:

| # | probe |
|---|---|
| P1 | does the endpoint accept `model: "jev-latest"` when `/health` reports `jevos-v5`? |
| P2 | does overriding the built-in `typesafe` provider's `baseUrl` in `models.json` keep model `jev-latest` and its `typesafe-system-one` transport? |
| P3 | under `route/auto`, is `ctx.model` the virtual model, and does the last assistant message name the physical one? |
| P4 | does a `tool_result` replacement reliably keep the original content out of the next request, including where the original still lives in the session store? |
| P5 | does `model_select` stay silent across router dispatch? |
| P6 | classify round-trip from each network position (LAN, mesh, public internet) |
| P7 | does the endpoint log no request bodies? |

Assertions:

1. classifier down → identical behaviour to 2026-12-02, one notify
2. prefilter hit + secret verdict + local provider → taint set, content intact
3. prefilter hit + secret verdict + remote provider → taint set, content replaced,
   placeholder present, and the original text absent from the next request
4. the detector never clears a taint, including after a restart of the classifier
5. `route/auto` on a tainted session never dispatches a remote provider
6. `route/auto` on a clean session never dispatches a provider outside the router
   allowlist, and never dispatches the router's own provider
7. `continuation` returns `previous` and the dispatched model does not change; the
   thinking level survives
8. `dispatchedProvider` resolves through the virtual model and returns `undefined`
   before the first assistant message
9. resume, reload and fork re-derive taint, including detector-caused taints, from the
   ledger entries and the withheld placeholder
10. a host with no `providers.typesafe` in `models.json` registers nothing and changes
    nothing
11. tainted + select `route/auto` → allowed, and dispatch is local
12. a hit at byte 100 000 of a 200 KiB result produces a taint and no adjudication, and
    the content is withheld on a remote provider
13. a scan of a result with no hit writes exactly one entry
14. with the full package set loaded, the detector announces itself once, and a
    deliberately broken sibling import produces no announcement
15. a second `tool_result` handler that re-emits the original content does not restore
    the secret to the outgoing request; the detector's load position is pinned
16. a detector-only taint cancels or goes local at compaction, against the summariser's
    own candidate list
17. `route/auto`'s provider id is absent from `models.json`'s provider set

## 11. Files touched

| file | change |
|---|---|
| `modules/home-manager/pi/default.nix` | `pi.classifier.baseUrl` and `pi.classifier.apiKey`; `typesafe` provider override; `route/auto` in `enabledModels` under the same condition; the `enabledModels` filter; `piExtensionNames` |
| `modules/home-manager/pi/extensions/secret-routing.ts` | new — detector and router |
| `modules/home-manager/pi/extensions/sops-routing-guard.ts` | `dispatchedProvider`; extended `taintFromTranscript` (ledger entries + withheld placeholder); three call sites; `model_select`'s routable target; route-aware `localHint()` |
| `modules/home-manager/pi/extensions/compaction-summarizer.ts` | not modified in code: it inherits the extended `taintFromTranscript`. Its `providerIsLocal(ctx.model?.provider)` site is left alone because it asks what is in context, not what the router would select |
| `modules/home-manager/pi/AGENTS.md` | the monotonic rule, the two hatches, and the withheld-result behaviour |
| `scripts/pi-secret-guard-tests.mjs` / `.sh` | §10 assertions |
| `home/hosts/*/userOptions.nix` | opt-in per host, and the key `!command` |
| `docs/superpowers/specs/2026-12-10-pi-classifier-taint-routing-design.md` | this document |

## 12. Review outcome and open follow-ups

Reviewed 2026-12-11 by five Goldfish passes — initial zoom out, comprehension,
design/structural/style critics, and an intermediate zoom out that audited the first
four. Reports: `docs/superpowers/reviews/2026-12-10-pi-classifier-taint-routing/`.
Dispositions:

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
| M23 | Adjudication question not executable | Fixed: worked call, one qualifier, `confidence` defined |
| M24 | `route/auto` under a local provider id is a leak | Fixed: rejected in §8, assertion 17 |
| M25 | No harness seam for the classifier | Fixed: §10 names the single function and the no-network rule |

Open questions:

1. **Which list is the policy — decided 2026-12-11: the live list.** `enabledModels` as
   it stands at `route()` is the policy. The router does not compare it against
   `piZdrRemoteModels`, and a non-ZDR remote in it is not an error. Consequence recorded
   in §9 bullet 5: an accidental `Ctrl+S` append is policy until the operator removes
   it, and nothing warns. This closes 2026-12-02 §12 item 1 in the only sense available
   without a second authority.
2. **Threshold, window size and hit budget.** `CONFIDENCE` is a guess. Phase 1's scan
   log sets the false-positive rate and the tolerable threshold. Recall needs a labelled
   sample — real tool results from this repo's history, half containing live-shaped
   secrets — and that sample is a precondition for phase 2, not for phase 1.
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
