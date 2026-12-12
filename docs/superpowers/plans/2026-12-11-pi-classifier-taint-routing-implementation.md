# Implementation Plan — Classifier-Driven Taint Detection and Routing

Design: `docs/superpowers/specs/2026-12-10-pi-classifier-taint-routing-design.md`
Review record: `docs/superpowers/reviews/2026-12-10-pi-classifier-taint-routing/` (five passes)
Date: 2026-12-11 · Branch: `docs/pi-classifier-taint-routing` · PR: #212

Read the design first. This plan does not restate it; it orders it, names each step's
verification, and records what must be true before the next step starts.

## How this lands without a deploy

The **code** is inert: the detector registers only when `providers.typesafe` is in
`models.json`, which Nix emits only when `pi.classifier.apiKey` is a non-empty string, and
`route/auto` reaches `enabledModels` under the same condition. With no key, `models.json` is
byte-identical to today's.

Two things that are not nothing, and should be said rather than glossed:

1. **Merging still deploys.** `main` is the canary branch (`k8s-node05`, `llm01`, `titan`
   auto-deploy), so a `default.nix` change rebuilds pi and relinks the extension store on
   those three hosts, and the comin health gate runs. Behaviour is unchanged; the deploy is
   not invisible, and a broken eval there is a rollback.
2. **The host opt-in is a separate commit.** S3 adds the option; switching a host on is its
   own commit, on one host, after that host's probe results are in. A step that makes a host
   behave differently *before* it supplies a key is a defect in the step.

## Ordering constraints

| Constraint | Why this order |
|---|---|
| P2 before S3 | Decision 13 hinges on the `baseUrl` override reaching the **built-in** model. If it does not, adjudication silently talks to `api.typesafe.ai` instead of jev — the failure is a third-party egress, not an error. Do not write the Nix until P2 passes. |
| S1 before S3 | Enabling the key while the guard still keeps its taint in a module flag gives a detector whose withhold decisions the guard cannot see: the G2 hole the design spends §6.4 on. |
| S2 before S4 | The new seams (`getBranch`, `getLeafId`, `classify`, `findOfType`) are what the detector and the router are written against. Adding them first also means S1 lands with tests that fail if the reader change is reverted. |
| P4 before S6 | `tool_result` replacement is the whole of G4. If the original still reaches the next request, the detector is a reporting feature and phase 1 must not ship withholding. |
| P6 before S5 | `TIMEOUT_MS` is a guess until a laptop-to-public-endpoint round trip is measured. S5 writes the constant; P6 is what it is written from. |
| Phase 1 live before S9 | The router converts a detector miss from latent to live (§2 G5). It ships only after the operator has run phase 1 and read its scan log. |

## Phase 1 — detector and derivation

### S1. The derivation gets two arms (guard)

**Files:** `modules/home-manager/pi/extensions/sops-routing-guard.ts`,
`modules/home-manager/pi/AGENTS.md`

1. `taintFromTranscript(ctx)` — **unchanged in shape**: keep `getEntries()`, the full shape
   replay (`replay: true`, filesystem `grep` arm included) and its two fail-closed returns.
   **Add one thing**: fold recorded `secret-routing.taint` entries, so a detector taint
   reaches compaction. **Do not** honour `secret-routing.clear`.
2. New `sessionTaint(ctx): { tainted: boolean; trigger?: string; from?: { provider, id } }`:
   - `ctx.sessionManager.getBranch()`, root→leaf (`getLeafId()` is `string | null`, so a
     `null` leaf is a valid memo key);
   - fold `customType === "secret-routing.taint"` (taint; carries `reason` and `from`) and
     `"secret-routing.clear"` (reset everything before it) in order;
   - **no shape replay.** A blocked read leaves the assistant's `toolCall` in the transcript
     and produces no `tool_result`, so a replay cannot tell an attempt from a completed
     read, and tainting on an attempt would pin the session local with nothing in context.
     Both gates write an entry when they actually taint, which is what makes this complete.
     Consequence: `secretReasonForToolCall` keeps its `replay: boolean` — no third mode, no
     fork of the gated table;
   - fail closed on an unreadable / unexpected transcript, reason as the trigger;
   - memoise **incrementally** on `(leafId, lastFoldedEntryId)`; because the fold reads only
     the three routing customTypes, the watermark tracks those and a scan entry costs one
     skip, not a re-walk. Re-walk the branch only when the leaf changes.
3. Delete `sessionTaintedWithSecrets`, `taintReason`, `taintedFromModel` — seven sites across
   `updateStatus`, `shortTaintReason`, `session_start`, `tool_call`, `model_select` and the
   clear command. Every taint read becomes `sessionTaint(ctx)`.
4. The guard becomes a writer: where `tool_call` sets the flag today, append
   `pi.appendEntry("secret-routing.taint", { reason, from: { provider, id } })` with the
   **dispatched** model. `pi.appendEntry` is on the extension API the factory already
   receives, and this is the repo's first use of it.
5. `session_start`: compute the conservative `derived` into a **local** and use it for the
   resume warning. The `reload | resume | fork` branch keeps its shape; only the assignments
   go.
6. **The one-time heal**, in the same handler: if `derived` is non-undefined **and** the
   branch carries neither a `secret-routing.taint` nor a `secret-routing.clear` entry,
   append one taint entry with `reason: derived` and no `from`. This is what keeps G2 on a
   transcript recorded before this change without a shape replay in the hot path. The
   condition is "no routing entry of either kind", not "not currently tainted", so a cleared
   session is never healed back.
7. `updateStatus` renders the taint **and the pin** (`sessionTaint` plus the pin entry), and
   the guard **exports `refreshStatus(ctx)`** for the router's commands to call. The guard is
   the only writer of `STATUS_KEY`; the router must not call `setStatus` or the two
   extensions race. Keep `shortTaintReason`'s clipping — it now clips
   `sessionTaint(ctx).trigger`, or the footer prints a whole path list.
8. `/secret-guard-clear`: append `secret-routing.clear` behind the existing confirm, and
   **update the three strings that become false** — the module header comment ("the clear
   does not persist, so resume re-derives"), the confirm body ("compaction re-reads the
   transcript … the clear cannot survive a restart") and the post-clear notify. After this
   change the clear persists for the live readers and is still invisible to compaction; say
   exactly that. The early-return check `if (!sessionTaintedWithSecrets)` becomes
   `if (!sessionTaint(ctx).tainted)`.
9. `localHint()` gains a `ctx` argument: it filters to chat providers via
   `ctx.modelRegistry.getAll()` (so it never offers `typesafe`, which has no chat model) and
   names `/route-pin local` when the selection is a virtual model. It is called from
   `tool_call`, which already has `ctx`.
10. `modules/home-manager/pi/AGENTS.md`: the monotonic rule, the two hatches (one loosens,
    one does not), and what a withheld result means for the agent.

**Verification:** assertions 4, 9, 19, 20, 22, 23. On a live host with a hand-written entry: a
tainted branch refuses `/model remote`; a clear permits it; `resume` after a clear warns once
while the readers stay cleared; a blocked remote read leaves the session untainted.

**Done when:** the flag, `taintReason` and `taintedFromModel` no longer exist in the file;
`assertion 19` passes for a taint recorded by the guard's own gate; and the clear's
operator-facing text no longer makes a claim the code contradicts.

### S2a. Harness seams for the guard (done first)

Split from the original S2 because the rest of it cannot land before the detector exists: a
third loader and a `SECRET_ROUTING_PATH` would point at a file that S4 has not created yet, and
the existence guard would fail the suite for a reason that is not a defect. S2b is listed under
S4, where the file it loads arrives.

**Files:** `scripts/pi-secret-guard-tests.mjs`

1. The harness has **two** fake contexts, and both need the new members:
   - `harness(agentDir, initialModel)`'s `ctx` (its `sessionManager` currently exposes
     `getEntries` and friends) for the guard and the detector;
   - the summarizer section's local `mkCtx(entries, opts)` for the compaction assertions.
   Each gains `sessionManager.getBranch` and `sessionManager.getLeafId`, plus
   `modelRegistry.classify` and `modelRegistry.findOfType`.
2. The fake `pi` needs what the new code calls: `appendEntry` (recorded, so assertions 13, 14
   and 23 can inspect the log and the ledger), `registerEntryRenderer` (no-op — the design
   registers none), `registerVirtualModel` (captured for assertions 5-8, 11, 17-18),
   `registerCommand` (captured for the pin assertions), and `on("input")`.
3. Reuse the existing fixture `agentDirWith(providers)` plus `PI_CODING_AGENT_DIR` (set inside
   `harness()`), which already writes a `models.json` of the given provider names and writes
   **no file** when passed `null` — that is the missing-configuration case. Use two variants:
   one without `typesafe` for assertions 10 and 14 (no registration, no announce), one with it
   for everything else. The detector reads that file at **load**, so without the fixture its
   registration would depend on the developer's real `~/.pi/agent/models.json` — a test that
   passes on one machine and fails on another.
4. The existing `.sh` checks that grep `$COMPACTION` (the `piZdrRemoteModels` subset and the
   `OPENROUTER_ADMITTED` guardrail) must keep passing untouched — they are the measurement
   behind §9 bullet 5 and G6, not decoration.

**Verification:** the suite runs green with the seams unused (they change no behaviour), a
deliberately broken sibling import still fails the smoke test, and the ZDR/OpenRouter checks
still find their candidates.

**Done when:** `./scripts/pi-secret-guard-tests.sh` passes with the new members present and
nothing reading them yet — a seam that changes a result has been wired wrong.

**Done when:** S1's behaviour is covered by tests that fail if the reader change is reverted.

### S3. Nix wiring (blocked on P2)

**Files:** `modules/home-manager/pi/default.nix`, `home/hosts/*/userOptions.nix`

1. `piModels.providers` gains a `// lib.optionalAttrs` block, placed **before**
   `// piExtraProviders` (the real merge, `default.nix:347`), containing the `typesafe`
   override from §6.1. A host's `pi.extraProviders.typesafe` therefore overrides ours, which
   is why the detector's enable predicate also requires a configured key.
2. `enabledModels` filters `typesafe` out of the `attrNames` map, and **phase 1 adds no
   `route/*` element at all** — nothing would match it. Phase 2 adds
   `++ lib.optional <same condition> [ "route/*" ]`; it is a list element, not an
   `optionalAttrs` block.
3. `piExtensionNames` gains `"secret-routing.ts"`. Nothing else: the existing one-store-path
   rule already covers the sibling import.
4. Host opt-in — **a separate commit**: `pi.classifier.apiKey` as a `!command`, on one host,
   plus `pi.classifier.baseUrl` on any host whose LAN or mesh route to jev differs from the
   public default (§9 bullet 7's mitigation, and the difference between an in-network payload
   and a WAN one).

**Verification:** P2 (override reaches the built-in model), P1 (model id accepted), P7
(endpoint logs no bodies). For the no-key case, `models.json` is generated by
`jsonFormat.generate` and linked by the activation script, so it is not a config attribute —
read the generated file instead:

```sh
nix build .#nixosConfigurations.k8s-node05.config.home-manager.users.javier.home.activationPackage -o /tmp/hm
MODELS=$(grep -o '/nix/store/[a-z0-9]*-pi-models.json' /tmp/hm/activate | head -1)
jq -r '.providers | keys_unsorted | join(",")' "$MODELS"     # no "typesafe"
```

On a key-supplying host the same command lists `typesafe` — and the phase-2 check is that
`piSettings.enabledModels` does **not** gain a `typesafe/*` pattern, which is visible in the
sibling `pi-settings.json` from the same activation.

**Done when:** a host without a key produces a byte-identical `models.json` to today's.

### S4. Detector skeleton

**Files:** `modules/home-manager/pi/extensions/secret-routing.ts` (new)

`tool_result` handler with the prefilter (hits and the closed veto set) over **text blocks
only** — `content` is `(TextContent | ImageContent)[]`, and an image is neither hit nor
veto: never stringified, never adjudicated — every scan logged via `pi.appendEntry` with
**no renderer**: a renderer would put one line per tool result in the transcript view, and a
per-entry renderer cannot aggregate to one line per turn. The record is the session file
(§9 bullet 16). Nothing is withheld in this step. It also
announces itself once per session, so a detector that failed to load looks different from a
clean session. Register only when the host is opted in, and read that from the guard's
existing `localProviderInfo()` — `agentDir()` is `PI_CODING_AGENT_DIR` or `~/.pi/agent`, so
it needs no `ctx` and no second `models.json` parser.

Two things this step is, said plainly: it is a **measurement build**, not a shippable state
(it scans and logs, and withholds nothing), and it is **not** decision 11 — decision 11
notifies once because a classifier failed, and here none was called. It exists so that
`MAX_WINDOWS`, `MAX_PER_TURN` and the phase-1 threshold come from real data. If that
intermediate is unacceptable, S4 and S5 merge and phase 1 ships with adjudication on; the
cost is that the numbers which set those constants then come from the build that acts on
them.

**Verification:** assertion 13 (one entry per scanned result), 14 (announce), 10 (no key →
no registration). The phase-1 scan log starts producing data.

**Done when:** a week of real use produces a scan log the operator can read, and the
false-positive rate in it is a number rather than an adjective.

### S2b. Harness seams for the detector (lands with S4)

**Files:** `scripts/pi-secret-guard-tests.mjs`, `scripts/pi-secret-guard-tests.sh`

1. A third loader alongside the guard and summarizer ones, for `secret-routing.ts`, copying it
   next to the guard so the relative import resolves the way the store layout installs it.
2. The `.sh` gains `SECRET_ROUTING="$REPO/modules/home-manager/pi/extensions/secret-routing.ts"`
   with the same `[ ! -f ]` existence guard the other two have, passes `SECRET_ROUTING_PATH`
   alongside `GUARD_PATH` / `COMPACTION_PATH` / `PI_MODULE`, and the `.mjs` copy step copies
   three files.
3. The load smoke test asserts the detector registered (assertion 14).
4. Two `models.json` variants from the `agentDirWith(providers)` fixture: one without
   `typesafe` for assertions 10 and 14 (no registration, no announce), one with it for
   everything else. The detector reads that file at **load**, so without the fixture its
   registration would depend on the developer's real `~/.pi/agent/models.json`.

**Done when:** the suite runs with the detector loaded, and the keyless variant registers
nothing rather than approximating it.

### S5. Adjudication

**Files:** `modules/home-manager/pi/extensions/secret-routing.ts`

Per design §6.2: window build (`±WINDOW_BYTES`, overlaps merged), **budget branch before any
slice** (`hits.length > MAX_WINDOWS` → taint without adjudication), `findOfType` guard before
`classify`, one call with `timeoutMs`, `maxRetries: 0`, `signal: ctx.signal`, the `stopReason`
guard, and a top-level `catch` that **fails closed** — withhold on remote/unknown, never
rethrow. Memo on content hash, in a **bounded** LRU — an unbounded map keyed by every byte
scanned is a leak with a long session behind it.

The replacement returns **`{ content }`** and nothing else: the runner merges patches field by
field, so `isError` and `usage` keep their values and need not be returned, and
`structuredContent` is deleted because replacing `content` without it drops it by design. The
exception is `details`, which is **not** dropped by omission — overwrite it with `{}` if a tool
whose details can carry payload ever arrives (today `read` and `bash` put only truncation/exit
metadata there).

The ledger entry this writes **carries `{ reason, from }`**, with `from` from
`dispatchedProvider(ctx)`. That is not decoration: a detector taint is the common case, and
without `from` a `model_select` after one has no revert target at all.

The log records are the measurement instrument, so their fields are part of this step, not
tidiness: one scan entry per gated result (`tool`, `bytes`, `ms` of the prefilter,
`hit|none` and the signal that fired) and one adjudication entry per call (`probability`,
`verdict`, `windows`). The budget-exceeded path writes `verdict: "budget exceeded"` with the
hit count, or the taints it causes are unattributable in the very log that is meant to
explain them. Both go through `pi.appendEntry` and register **no** renderer, so they never
enter the model's context and never appear in the transcript view (design §6.2, §9 bullet 16:
`EntryRenderer` is per entry, so it cannot aggregate to one line per turn, and a line per tool
result is noise).

The per-turn budget lands here too: `MAX_CONCURRENT` (4) adjudications at once,
`MAX_PER_TURN` (12) per turn, and the counter resets on `pi.on("input")` — one user message,
one turn. Past the cap, taint without adjudication.

**Verification:** assertions 1, 2, 3, 12, 12a, 21. P6 sets `TIMEOUT_MS` and is **half done**:
0.40-0.42 s per adjudication from the llm01-side workspace (2026-12-11), laptop over the public
route still unmeasured, so the 1500 ms constant keeps ~3.6x headroom on one host class only.

Assertion 11 is deliberately **not** here. Asserting it needs a selectable `route/auto`, and
phase 1 registers no router at all (§5a), so it can only be asserted from S8 — where it is
already listed. What S5 does cover of it is the half that exists today: a detector taint is
visible to the guard's reader, so a local target is still allowed and the footer says why.

**Done when:** a withheld result is absent from the next request (assertion 3).

### S5b. The `context_with_system` re-scan

**Files:** `modules/home-manager/pi/extensions/secret-routing.ts`

`tool_result` patches chain in filesystem order and the last full `content` wins, while pi
discovers extensions with an unsorted directory read — so nothing pins the position of a
handler that restores what was withheld, and "loaded later" is a real ordering, not a
hypothetical. The defence therefore belongs at **request time**: `context_with_system` fires
after every `context` handler and hands back the list the request will actually carry, so
substituting a placeholder there is independent of handler order. It is a property of the
request, not of the chain that built it.

The identity is the **`toolCallId`**, not the placeholder marker. A scan for the marker is the
obvious-looking implementation and it cannot work: the marker is exactly what a restoring
handler removes, so the case the defence exists for is the one where the scan finds nothing.
The handler keeps `toolCallId → reason` for the results it withheld, and re-imposes the
replacement on every `role: "toolResult"` message whose id is in that map. That is one map
lookup per message and **no** second adjudication and no prefilter re-run.

Two properties of that map are load-bearing:

- it is **not** cleared at `session_start`: `/resume` and `/fork` replace the session but not
  the extension instance, and their transcripts carry the placeholder this map owns, so a clear
  there would blind the re-scan exactly where it is needed. A `/reload` re-runs the factory and
  therefore starts with an empty map whatever the code does; the transcript keeps the
  placeholder, so what is left exposed is a handler restoring text it never withheld. Recorded,
  not fixed: an id map cannot outlive the instance that wrote it;
- it is **not** capped: one entry per *withheld* result, not per scanned one, and the transcript
  already holds the same fact (§9 bullet 16). A cap would trade a security property for bytes
  the session file has already spent.

A message that already carries the placeholder is left alone, and a request whose list holds no
withheld result is returned untouched (`undefined`), so the common path allocates nothing and
the hook cannot rewrite a clean request.

**Verification:** assertion 15, as a property test rather than a position test — restore the
original text on the message, then ask for the request. Plus: a request with nothing withheld
is returned unchanged, re-imposing on an already-withheld message is a no-op, and the ids
survive `resume`/`fork`.

**Done when:** no load order of a restoring `tool_result` handler puts the withheld bytes
in an outgoing request. The defence covers `tool_result` handler order only: a
`context_with_system` handler registered after this one, or a `before_provider_request`
one, can still replace the payload, and neither is this step's contract.

### S6. Phase-1 gate

**Not code.** Ship withholding only after P4 answers "does the original still reach the
request". If it does, G4 is false and the plan stops here for a redesign.

**P4 is answered (2026-12-12), and the answer is no.** Read out of the pinned package rather
than a live run, at four sites: `runner.js:916-971` (the merge — `content` replaced,
`structuredContent` deleted when the patch replaces content without it, the other three fields
assigned only when defined), `agent-session.js:436` and `:446-450` (the hook's content becomes
the content and the hook's fields are returned), `agent-loop.js:600-624` (`??` fold, then
`tool_execution_end` carries the finalized result, so a second extension cannot recover the
original there), and `agent-session.js:843` (the persisted message is built from the finalized
result). The narrower question this plan used to leave open — whether the **session store** ever
holds the original — is answered by the same read: it does not.

**Verification:** assertions 3 and 15 with the full package set loaded. Not the harness: the
suite loads the three extensions through pi's own loader in the store layout, drives the
registered `tool_result` hook, and checks the patch came from an adjudication rather than from
the catch-all failure path, then plays a second handler restoring the original and asks for the
request. Both fail if `pi.appendEntry` is not wired, so neither can pass on the failure path.

**Done when:** both hold under the loaded set. What is left is a live-host confirmation that
the extension is in that path at all — a `read` of a secret-shaped file on a host with a
classifier key, one withheld result, and the next request without the bytes. That is a run, not
a step, and it is why P4 stays listed in §10 of the design alongside this answer.

## Phase 2 — router

### S7. Registration and candidate resolution

**Files:** `secret-routing.ts`, `default.nix`

Register `route/auto` at **extension load**, gated on the key's presence — the factory
receives only `pi` at load, with no `ctx` and no registry, and the presence check is
`localProviderInfo().providers.includes("typesafe")` (env-based `agentDir()`, the export the
summarizer already uses). Declare `name`, `thinkingLevels` (the union of the local
candidates'), `contextWindow` and `maxTokens` (the smallest local candidate's). Add `route/*`
to `enabledModels` under the same condition.

Three facts this depends on, verified in the harness rather than assumed:

- pending virtual-model registrations are applied in `createAgentSessionServices`, **before**
  the model scope is resolved, so `route/*` matches on the very first run — not only after a
  restart;
- registering a virtual model under a provider that has no physical models marks that
  provider configured (`source: "virtual"`), which is what puts `route/auto` in the picker and
  in `ctx.scopedModels`;
- declaring the virtual model does **not** put `route` in `models.json`, so the guard keeps
  reading it as remote. That is required, not incidental: if it were local, every secret read
  under the router would be allowed (§8).

Candidates: `ctx.scopedModels.map(entry => entry.model)` — the array holds
`{ model, thinkingLevel? }`, not models — ∩ `ctx.modelRegistry.getAll()` filtered to `chat`,
minus the router's own provider.

**Verification:** assertions 6, 10, 17; probe P3. A `No models match pattern` warning for
`route/*` means the registration did not happen, and that warning is the symptom to watch.

**Done when:** `route/auto` is selectable on an opted-in host and absent on one without a key.

### S8. `route()`

**Files:** `secret-routing.ts`

`continuation` returns `previous`; `retry` returns `failed ?? previous`; both carry
`thinkingLevel: <that response>.thinkingLevel ?? request.thinkingLevel` — the field is
optional on `previous`/`failed` but **required** on the return, so the fallback is not
defensive. `failed` is absent when the router itself failed, so both branches fall through to
selection when their source is missing.

Selection: the two ordered lists, the first candidate with resolved credentials, then the
previously dispatched model, then pi's error response — the one branch with no legal return,
because `resolveModel` dereferences `route.model`.

The pin is an entry read by both `route()` and the guard's `updateStatus`; `/route-pin local`
and `/route-pin off` (which writes `{ pin: "none" }`, so it can override an earlier pin rather
than being absent), each ending with a call to the guard's exported `refreshStatus(ctx)` so the
footer changes on the command and not on the next event; no `/route-status`, no `setStatus`
from this file.

**Verification:** assertions 5, 7, 8, 11, 16, 18, 24; probes P3, P5.

**Done when:** a tainted routed session never dispatches remote for a `reason: "user"` request,
and a continuation leaves the model *and* the thinking level untouched. The pin takes effect
on the next request, so the operator's refused read is re-issued **after** one request has
gone out locally — record that in the done-when rather than discovering it in use.

### S9. Router gate

Only after phase 1 has run on a live host. Review that host's scan log for false positives
before enabling `route/auto` anywhere.

## Verification and CI

Every step is checked by the same two things, and neither is optional:

- **locally:** `./scripts/pi-secret-guard-tests.sh` — the behavioural suite the design's §10
  assertions extend;
- **in CI:** `.github/workflows/verify.yml` job `pi-guard` runs that same script on every
  push and pull request, resolving pi and bun from the flake's own pins. The job computes no
  paths of its own, so S2's `.sh` change is the whole wiring; update the step's name ("guard
  + compaction summarizer") when the detector joins it, or the label lies about what ran.

A red `pi-guard` blocks the implementation PR, not this one. This branch is documentation:
its gate is `verify.yml`'s `lint` and `smoke` jobs, which is also why the review artifacts
could land here without touching a host.

## Rollback

Each step is a commit and reverts independently, with one ordering rule: **S1 and the host
opt-in in S3 revert together**. Reverting S1 alone leaves a session with no flag to read;
reverting the opt-in alone restores the old guard with a detector still registered. Neither
happens on a host that never supplied the key, which is why the opt-in is a separate commit
and the last one taken.

## Implementation notes that are easy to get wrong

- `pi.appendEntry(customType, data)` writes `{ type: "custom", customType, data }`. A fold
  keyed on `entry.type` finds `"custom"` and misses everything.
- `pi.appendEntry` is on the `pi` object the factory receives; it has not been used in this
  repo before.
- `ctx.scopedModels` holds `{ model, thinkingLevel? }`, not models.
- pi has no branch id; `getLeafId()` is the leaf and returns `null` on an empty session.
- The memo watermark tracks the three routing customTypes only. A new `toolCall` cannot
  change the fold's answer, because the fold does not replay shapes — and it must not, or a
  blocked read taints a session that never saw content.
- `classify(undefined)` **throws**: `findOfType` returns `undefined` on a miss, and the
  runtime's error path dereferences `model.api`. Guard the lookup.
- `timeoutMs` and `maxRetries: 0` are a pair. Dropping one makes the budget 3 × 1.5 s.
- `ModelRoute.thinkingLevel` is required; `previous.thinkingLevel` and `failed.thinkingLevel`
  are optional. `??` is load-bearing.
- The summariser keeps `taintFromTranscript`. Point it at `sessionTaint` and you have rebuilt
  the compaction leak.
- One `STATUS_KEY`, one writer: the guard renders the pin.
- Do not add a literal `apiKey = …` line to the Nix snippet: this repo's secret scanner
  hard-blocks it. Merge the attribute in.
- Do not return `structuredContent` from the replacement. It is dropped deliberately: a
  withheld result carries the placeholder text and nothing else.

## What this plan does not cover

The four open items in the design's §12 (threshold, in-process adjudication, widening the
gated set) and the accepted limits in §9 bullets 7, 13, 14, 15 and 16. Each is a follow-up with its
own measurement, not a step that can be guessed at here.
