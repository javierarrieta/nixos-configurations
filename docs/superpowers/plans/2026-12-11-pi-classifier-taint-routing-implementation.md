# Implementation Plan — Classifier-Driven Taint Detection and Routing

Design: `docs/superpowers/specs/2026-12-10-pi-classifier-taint-routing-design.md`
Review record: `docs/superpowers/reviews/2026-12-10-pi-classifier-taint-routing/` (five passes)
Date: 2026-12-11 · Branch: `docs/pi-classifier-taint-routing` · PR: #212

Read the design first. This plan does not restate it; it orders it, names each step's
verification, and records what must be true before the next step starts.

## How this lands without a deploy

Every step is opt-in and inert: the detector registers only when `providers.typesafe` is in
`models.json`, which Nix emits only when `pi.classifier.apiKey` is non-empty. **No host in
this fleet sets that key at the end of phase 1**, so merging phase 1 changes no behaviour
anywhere — including the canary ring that auto-deploys `main` to `k8s-node05`, `llm01` and
`titan`. Phase 2 is the same: `route/auto` reaches `enabledModels` only when the same
condition holds.

That property is a requirement, not a happy accident. Any step that would make a host
behave differently *before* it supplies a key is a defect in the step.

## Ordering constraints

| Constraint | Why this order |
|---|---|
| P2 before S3 | Decision 13 hinges on the `baseUrl` override reaching the **built-in** model. If it does not, adjudication silently talks to `api.typesafe.ai` instead of jev — the failure is a third-party egress, not an error. Do not write the Nix until P2 passes. |
| S1 before S2 | The derivation's two arms and the guard's writer must land together: readers switched to `sessionTaint` while the guard still sets a flag is the G2 regression the design spends §6.4 on. |
| S2 before S5 | Withholding reads the derivation through `dispatchedProvider`; a detector that withholds against a stale taint is worse than none. |
| P4 before S6 | `tool_result` replacement is the whole of G4. If the original still reaches the next request, the detector is a reporting feature and phase 1 must not ship withholding. |
| P6 before S7 | `TIMEOUT_MS` is a guess until a laptop-to-public-endpoint round trip is measured; the constant is provisional and the measurement moves it. |
| Phase 1 live before S9 | The router converts a detector miss from latent to live (§2 G5). It ships only after the operator has run phase 1 and read its scan log. |

## Phase 1 — detector and derivation

### S1. The derivation gets two arms (guard)

**Files:** `modules/home-manager/pi/extensions/sops-routing-guard.ts`

1. `taintFromTranscript(ctx)` — keep `getEntries()`, the full shape replay including the
   filesystem `grep` arm, and its two fail-closed returns. **Add**: fold recorded
   `secret-routing.taint` entries. **Do not** honour `secret-routing.clear`.
2. New `sessionTaint(ctx): { tainted: boolean; trigger?: string }`:
   - `ctx.sessionManager.getBranch()`, root→leaf;
   - fold `customType === "secret-routing.taint"` (taint) and `"secret-routing.clear"`
     (reset everything before it) in order;
   - fold shape matches on the branch, **lexical `secretPathReason` branch only** — no
     `realpathSync`/`statSync`/`readdirSync`;
   - fail closed on unreadable / unexpected transcript, reason as the trigger;
   - memoise on `(ctx.sessionManager.getLeafId(), count of the three routing customTypes)`.
3. Delete `sessionTaintedWithSecrets`, `taintReason`, `taintedFromModel`. Every read of them
   becomes `sessionTaint(ctx)`.
4. The guard becomes a writer: where `tool_call` sets the flag today, `pi.appendEntry(
   "secret-routing.taint", { reason, from: { provider, id } })`.
5. `session_start`: compute the conservative `derived` into a **local**, use it for the
   resume warning, write nothing.
6. `updateStatus` / `model_select` / the warning read `sessionTaint`; the trigger comes from
   `{ trigger }`, the revert target from the entry's `data.from`.
7. `/secret-guard-clear` appends `secret-routing.clear` behind its existing confirm.
8. `localHint()`: filter to chat providers, and name `/route-pin local` when the selection is
   a virtual model.

**Verification:** unit-level — assertions 4, 9, 19, 20. Then on a live host with a
hand-written entry: a tainted branch refuses `/model remote`; a clear permits it; `resume`
after a clear warns once while the readers stay cleared.

**Done when:** the flag, `taintReason` and `taintedFromModel` no longer exist in the file, and
`assertion 19` passes for a taint recorded by the guard's own gate.

### S2. Harness seams

**Files:** `scripts/pi-secret-guard-tests.mjs`, `scripts/pi-secret-guard-tests.sh`

1. `mkCtx` gains `sessionManager.getBranch`, `sessionManager.getLeafId`,
   `modelRegistry.classify`, `modelRegistry.findOfType`.
2. The `.sh` exports a third extension path (`SECRET_ROUTING`) and passes it; the `.mjs` copy
   step copies three files.
3. Load smoke test asserts the detector registered (assertion 14).

**Verification:** the suite runs, and a deliberately broken sibling import fails the smoke
test instead of passing silently.

**Done when:** S1's behaviour is covered by tests that fail if the reader change is reverted.

### S3. Nix wiring (blocked on P2)

**Files:** `modules/home-manager/pi/default.nix`, `home/hosts/*/userOptions.nix`

1. `providers` gains
   `// lib.optionalAttrs ((piCfg.classifier.apiKey or "") != "" && builtins.isString (piCfg.classifier.apiKey or "")) { typesafe = { baseUrl = piCfg.classifier.baseUrl or "https://jev.titan.arrieta.eu/v1"; } // { inherit (piCfg.classifier) apiKey; }; }`
   — placed **before** `// piExtraProviders`, with a comment that a host override of
   `typesafe` is an unsupported half-configuration.
2. `enabledModels` derivation filters `typesafe` by name. **Phase 1 adds no `route/*`
   pattern** — nothing would match it.
3. `piExtensionNames` gains `"secret-routing.ts"`. Nothing else: the existing one-store-path
   rule already covers the sibling import.
4. Host opt-in: `pi.classifier.apiKey` as a `!command`; nothing else.

**Verification:** P2 (override reaches the built-in model), P1 (model id accepted),
P7 (endpoint logs no bodies). `nix eval` for a host with no key must show no `typesafe`
provider.

**Done when:** a host without a key produces a byte-identical `models.json` to today's.

### S4. Detector skeleton

**Files:** `modules/home-manager/pi/extensions/secret-routing.ts` (new)

`tool_result` handler with the prefilter (hits and the closed veto set), logging every scan,
and **no adjudication yet** — classifier unreachable is the shipped path. Register only when
`providers.typesafe` is present in `models.json`.

**Verification:** assertion 13 (one entry per scanned result), 14 (announce), 10 (no key → no
registration). Phase-1 scan log starts producing data.

**Done when:** a week of real use produces a scan log the operator can read, and the
false-positive rate in it is a number rather than an adjective.

### S5. Adjudication

**Files:** same file

Per design §6.2: window build (`±WINDOW_BYTES`, merged), **budget branch before any slice**
(`hits.length > MAX_WINDOWS` → taint without adjudication), `findOfType` guard, one
`classify()` with `timeoutMs`, `maxRetries: 0`, `signal: ctx.signal`, `stopReason` guard,
provenance in the top-level `catch` (withhold on remote/unknown), memo on content hash.

**Verification:** assertions 1, 2, 3, 11, 12, 12a, 21. Probe P2 already covers the transport;
P6 sets `TIMEOUT_MS` — until then the constant is provisional and §9 bullet 13 says so.

**Done when:** a withheld result is absent from the next request (assertion 3), including
when an extension loaded later re-emits the text — the `context_with_system` re-scan.

### S6. Phase-1 gate

**Not code.** Ship withholding only after P4 answers "does the original still reach the
request". If it does, the design's G4 is false and the plan stops here for a redesign.

**Verification:** P4; assertions 3 and 15 with the full package set loaded.

## Phase 2 — router

### S7. Registration and candidate resolution

**Files:** `secret-routing.ts`, `default.nix`

Register `route/auto` at **extension load**, gated on the key's presence (there is no `ctx`
at load). Add `route/auto` to `enabledModels` in the same `optionalAttrs` condition. Candidates:
`ctx.scopedModels.map(c => c.model)` ∩ `ctx.modelRegistry.getAll()` filtered to `chat`, minus
the router's provider.

**Verification:** assertions 6, 10, 17; probe P3.

**Done when:** `route/auto` is selectable on an opted-in host and refuses on one without a key.

### S8. `route()`

**Files:** `secret-routing.ts`

`continuation`/`retry` return `previous` / `failed ?? previous` **including their thinking
level**; otherwise select from the two ordered lists; the no-credential fallback is the
previous dispatch, then pi's error response as the documented corner. Pin entry, `/route-pin
local|off`, footer gains the pin.

**Verification:** assertions 5, 7, 8, 11, 16, 18; probes P3, P5.

**Done when:** a tainted routed session never dispatches remote for a `reason: "user"`
request, and a continuation leaves the model and the thinking level untouched.

### S9. Router gate

Only after phase 1 has run on a live host. Review that host's scan log for false positives
before enabling `route/auto` anywhere.

## Implementation notes that are easy to get wrong

- `pi.appendEntry` writes `{ type: "custom", customType, data }`. A fold keyed on `entry.type`
  finds `"custom"` and misses everything. Key on `customType`.
- `ctx.scopedModels` holds `{ model, thinkingLevel? }`, not models.
- pi has no branch id; use `getLeafId()`.
- `classify(undefined)` **throws**: guard `findOfType` first.
- `timeoutMs` and `maxRetries: 0` are a pair. Dropping one makes the budget 3 × 1.5 s.
- The summariser keeps `taintFromTranscript`. Do not point it at `sessionTaint` — that is the
  compaction leak.
- Do not add a literal `apiKey = …` line to the Nix snippet: this repo's secret scanner
  hard-blocks it. Merge the attribute in.

## What this plan does not cover

The four open items in the design's §12 (threshold, in-process adjudication, widening the
gated set) and the two accepted limits in §9 bullets 7, 13 and 14. Each is a follow-up with
its own measurement, not a step that can be guessed at here.
