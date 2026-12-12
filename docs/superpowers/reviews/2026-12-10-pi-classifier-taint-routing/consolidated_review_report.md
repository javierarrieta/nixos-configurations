# Consolidated Review Report

Target: `docs/superpowers/specs/2026-12-10-pi-classifier-taint-routing-design.md`
Worktree: `/home/coder/wt-nixos-classifier-routing` (branch `docs/pi-classifier-taint-routing`, doc untracked).
Review run: 2026-12-11. Contained-language mode: preset 1 (consolidated, uninterrupted full flow).
Artifact directory: `docs/superpowers/reviews/2026-12-10-pi-classifier-taint-routing/`.

## 1. What ran

| Stage | Reviewer(s) | Range | Report |
|---|---|---|---|
| 5 Initial Zoom Out | `egm-zoom-out` (standard `zoom-out-standard`), `egm-inventive-catalyst` (Reviewer B) | full file, empty GoldfishContext | `zoom_out_report.md` |
| 6 Comprehension | `egm-comprehension`, document alone, no standard | full file | `comprehension_report.md` |
| 7 Critic | `egm-design` + `egm-structural` (`feature-spec-standard`), `egm-style` (no standard) | full file | `critic_report.md` |
| 8 Intermediate Zoom Out | `egm-zoom-out`, auditing Stages 5-7 | full file | `intermediate_zoom_out_report.md` |
| 9 Implementation Readiness | **not run** | — | — |

**Why Stage 9 did not run.** Step 3 found no semantic boundary: the document has no
`## Detailed Implementation Plan` and no synonym. The deepest headers are `## 6. Components` with
`### 6.1`–`### 6.5`, and implementation material (`## 11. Files touched`, the code blocks) is inline
in the feature body. `FeatureRange = 1..End`, `DetailedRange = N/A`, so Stage 9 had no range to
read. It is a finding in itself: this document presents implementation-ready code without the
separated detailed plan the house format gives such material. Stage 8 therefore carries the extra
job of auditing the Stage 6 and 7 additions.

## 2. Verdict

**Not ready for operator acceptance.**

Three independent reviewers reached that verdict without seeing each other's work (Zoom Out,
Design Critic, Intermediate Zoom Out). The architecture that survives is specific: `tool_result` is
the correct gate point, decision 3's monotonic rule (the classifier may add a taint, never clear
one) is the right safety posture, and decision 5's `dispatchedProvider` fixes a real
dead-on-arrival bug that would block every secret read under the virtual model.

Two load-bearing mechanisms are unimplementable as written. The taint cannot be shared or
re-derived in the shape decision 4 prescribes, and five of the seven new Nix options have no path
into the extension that must read them. One new egress (candidate secret bytes POSTed to the
classifier) is unaccounted for in a design whose fourth goal is "no crossing, enforced before
egress". Everything else is a revision pass.

## 3. Blockers

### B1 — The taint cannot be shared the way decision 4 says, and cannot be re-derived the way §3 says

Decision 4 has the guard keep the taint and the new extension import `sessionIsTainted` /
`taintSession`. That cannot work: pi loads each extension file with a fresh module instance
(`dist/core/extensions/loader.js:508`, jiti with `moduleCache: false`), which is exactly why the
guard's own export contract (`sops-routing-guard.ts:214-245`) says every export "must be a pure
function of its arguments and the filesystem, **never of this module's state**". `secret-routing.ts`
importing the guard gets a third instance; `taintSession()` writes one nothing reads.

Independently, the existing derivation cannot see the new taint at all:
`taintFromTranscript` (`:588-613`) replays `item.type === "toolCall"` only, against the shape
tables. A content-borne secret is by construction the case where no shape matched. So
`reload`/`resume`/`fork` return a detector-tainted session **clean with the secret still in
context**, and `compaction-summarizer.ts:495-505` — which takes its only taint input from that same
function — will summarise that conversation with a remote model. §10 assertion 9 claims this works
and names no mechanism.

**Fix.** Delete decision 4 and both state exports. Make the transcript the ledger: record a
detector taint with `pi.appendEntry`, and extend the single derivation with (a) the ledger entries
and (b) the withheld-placeholder marker. One derivation, three readers (guard, router, summarizer),
no new file, no Nix-owned state. The pin from M11 rides the same mechanism.

### B2 — Five of seven Nix options have no delivery path to the extension

`secret-routing.ts` is a static `.ts` copied into `piExtensionStoreDir` (`default.nix:742-753`). It
can read `models.json`, which carries `baseUrl`/`apiKey`, and nothing else the module generates.
The module has no `mkOption` at all — `pi.*` keys are plain reads off `userOptions.pi` with `or`
defaults (`default.nix:53,66`), which the module's own note (`:406`) records as a hazard: a typo in
a constrained value "is silently permissive, not loudly wrong". So `pi.classifier.enable` "off
means the extension registers nothing" is an assertion the code cannot honour, and
`confidence`, `maxBytes`, `timeoutMs` and `defaultRemote` are decorative. §11 lists no generated
artifact.

**Fix.** Delete rather than transport. `pi.classifier.enable` is already observable as
`providers.typesafe` in the `models.json` the extension must read anyway; the three numeric
constants belong in the source (they are unvalidated — `0.8` is called "a guess"); `route/auto`
selectability is already decided by Nix putting it in `enabledModels`, so registering the virtual
model unconditionally is harmless. That reduces seven options to two plus the key, and collapses
the three-way off-switch matrix to one derived condition.

### B3 — The design adds an egress for the very bytes it exists to withhold, and §9 has no bullet for it

Every prefilter hit POSTs up to `maxBytes` (16 KiB) of tool-result content to
`https://jev.titan.arrieta.eu/v1/systemone`, including on local sessions. There is no decision row,
no §9 bullet, no statement of retention, and P6 concedes the endpoint may be reached over the
public internet. §1 says "self-hosted" without establishing whose trust domain that is, and the
guard's own trust boundary ("declared in `models.json` = local") makes the classifier provider
*local* by definition while the endpoint is a different machine. The Feature Specification Standard
requires security implications and their mitigation to be stated; this is the one security
implication of the change that is absent from a section written to bound it.

**Fix.** Choose one: (a) adjudicate on a **local** llama.cpp decision model — pi already supports
the same `typesafe-system-one` API there (`docs/llama-cpp.md` #Classification, `models.md:174`), and
llama.cpp ignores `apiKey` unless started with `--api-key`, which deletes the WAN path, the
`!command` key machinery, the `authHeader` question, P6 and most of P2; or (b) keep the remote
endpoint, send hit windows instead of the head of the blob, and add a §9 bullet naming what leaves,
to whom, retained how long, plus a probe that the endpoint logs no bodies.

### B4 — Patching `model_select` as §6.4 describes refuses the only safe destination

§6.4 says four call sites read `ctx.model?.provider`. Verified: there are three (`updateStatus`
`:629`, `session_start` `:645`/`:648`, `tool_call` `:670`). `model_select` reads `event.model`
(`:698`) — the **target** — and reverts to `event.previousModel ?? taintedFromModel` (`:704`).
Patching it with `dispatchedProvider(ctx)` answers the wrong question: `route/auto`'s provider is
`route`, absent from `models.json`, therefore "remote", therefore a tainted operator switching to
the virtual model is refused and reverted to the remote they just left. `taintedFromModel` captures
`{ provider: "route", id: "auto" }` on the same path, so the revert target is a virtual model the
guard also calls remote.

**Fix.** Three categories, not two: local physical, remote physical, and *routable* — a virtual
model whose router provably selects local while tainted, asserted at registration rather than
assumed. `model_select` keeps `event.model` and admits *routable*; `dispatchedProvider` is used only
where the question is what is in context. Add the assertion "tainted + select `route/auto` →
allowed, dispatch is local". Also settle the `providerIsLocal` / `isLocalProvider` naming that
appears in adjacent decision rows.

### B5 — `maxBytes` truncation converts the motivating true positive into a pass

The prefilter scans the whole result; adjudication sees the first 16 KiB; the "not secret" outcome
passes the **whole** blob. A 200 KiB build log with `AWS_SECRET_ACCESS_KEY=` at byte 60 000 is
adjudicated on a prefix that does not contain the hit, answered "no", and forwarded in full. That is
§1's own motivating example ("a build log that echoes an environment variable") failing by
construction. Stage 5 filed this as a logging nit; Stages 6, 7 and 8 each call it a hole in G4.

**Fix.** A verdict on a prefix is never a verdict on the whole. Adjudicate the window containing the
hit; if the hit budget is exceeded, taint (the monotonic, cheap direction). Add the assertion.

### B6 — `route/auto` is inside its own clean candidate set, and "allowlist" has four names and two meanings

§6.1 requires `route/auto` in `enabledModels`; §6.3 builds clean candidates from `enabledModels`.
Provider `route` is non-local, so the virtual model is a candidate for itself, and
`docs/virtual-models.md` says a router returning a virtual model ends the request with an error.
Separately, one set is called "declared list", "declared remote allowlist", "the allowlist",
`enabledModels` and "the live list", with G6 claiming the declared one is enforced and §9 bullet 5
stating the live one is, "not the declared one". G6 therefore asserts something §9 says is false,
and §10 assertion 6 tests the weaker property.

**Fix.** Exclude the router's own provider and every non-`chat` provider from the candidate set, in
the decision table. Define one term in §3 (`router allowlist`: the live `enabledModels` set read at
`route()`; `piZdrRemoteModels` only seeds it — and it is a module-level literal at
`default.nix:78`, not a `pi.*` option). Then either restate G6 as "the router reaches only what the
router allowlist lists" or make drift an error.

### B7 — Inherited cross-references resolve to the wrong document

The predecessor and this document share §7/§9/§12 and both have decision tables (1-10 vs 1-14).
Unqualified `§N` and `decision N` are therefore ambiguous, and one is already wrong: line 26's
`(decision 6)` means 2026-12-02 decision 6, but resolves locally to "Guard vs router authority".
Line 22's `§12 open item 6` names an item this document's §12 does not have. §4 decision 1 cites a
"§9 bullet 8" in a §9 that has six bullets. Called a Blocker by two reviewers and a Major by one;
it is cheap to fix and blocks nothing mechanically, but it is the defect a fresh implementer hits
first, and several other findings in this report exist only because the reader could not tell which
document a rule came from.

**Fix.** One grammar rule under the header: bare `§N`, `§N.M` and `decision N` mean this document;
anything inherited is prefixed `2026-12-02`. Apply it to every inherited reference.

## 4. Majors

| # | Finding | Fix |
|---|---|---|
| M1 | **Compaction is neither wired nor listed.** `compaction-summarizer.ts:391` reads `ctx.model?.provider`, so under `route/auto` it sees `route`, decides "remote", and never hands compaction back to pi. It re-derives the **shape-table** taint only (`:495-505`), so a detector-only taint is invisible and the conversation is summarised remotely. Not in §11. | Falls out of B1 once the derivation is single; add the file to §11 and the assertion "a detector-only taint cancels or goes local at compaction". |
| M2 | **Phase 1 ships withholding without its escape hatch.** §9 bullet 3 mitigates false-positive blinding with `/route-pin local`; the pin is phase 2. On an unrouted remote session (§9 bullet 4 says it gets withholding too) the only recourse is `/model`, and nothing says the operator is told. | Either phase 1 is log-only (prefilter + adjudicate + log), or the pin ships with the detector. |
| M3 | **Adjudication cost is per hit and the deadline is unachievable.** `json-request.js:38-80` defaults to `maxRetries: 2` with a fresh `timeoutMs` per attempt, so `timeoutMs: 1500` is up to three POSTs plus backoff per hit, inside a handler that blocks the agent loop. §6.2 says one call per hit, not per result; the `jev-router.ts` precedent §12 item 4 cites classifies once per turn. A 16 KiB log with 40 `password=` lines is 40 × up to 3 POSTs. | One adjudication per result over a bounded window; `maxRetries: 0` stated explicitly; hits/turn cap; memoize by content hash; state jev's host and concurrency. |
| M4 | **"A miss is auditable" is logically false.** Logging hits and adjudications cannot attribute a miss: no line is produced identically by prefilter-miss, classifier-no, and no-secret. No log destination, format or retrieval is given, yet §12 item 2 depends on "a week of logged adjudications". | Log every *scanned* gated result (hit/no-hit, bytes, tool, wall time), or delete the claim and mark misses unattributable. Use `pi.appendEntry` + `registerEntryRenderer` for a durable, branch-scoped record. |
| M5 | **The detector's absence is silent.** A broken named import is not a load error (§10 says so), and `default.nix:719-725,736-738` records this repo already losing that fight: "a silently missing taint gate, the worst failure this pair can have". No §7 row, no §10 assertion. | The detector announces itself (one status key or one `session_start` notify) so absence differs from clean; the harness asserts the announcement. |
| M6 | **The gated set is narrower than G3/G4.** The goals say "a tool result" and "content"; decision 10 gates `read`/`bash`/`grep`. Verified bypass on these hosts: `codemode` can return up to 1 MiB of arbitrary text (`codemode.md:43`), plus MCP results (`mcp.md:260-263`), `pi-web-access`, and subagent results. | Widen to every text-bearing tool result (the prefilter makes that affordable), or scope G3/G4 to the three tools in the goal text and record the gap in §9. |
| M7 | **The 79.6% figure does not transfer, and the stated measurement cannot produce what §12 needs.** It is the publisher's yes/no result on 999 hand-written questions, not this question over truncated code-heavy text. A week of logs measures the positive rate; recall needs labels. | Define a labelled evaluation set from this repo's own tool output before phase 2, keep the detector log-only until it exists, and cite the release notes with a URL/path and date. |
| M8 | **The false-positive population is this repo's own text.** `api[_-]?key`, `password=`, `token=`, `ENC[` fire on `default.nix:305-334` (the file that defines the classifier's own key), `modules/home-manager/pi/AGENTS.md:88`, `shell.nix:426`. `ENC[` is sops ciphertext — safe to disclose and the most frequent secret-shaped read in the repo. On a remote session each one withholds a result the agent is told not to retry. | Split the prefilter into hits and a closed veto set (`ENC[`, SRI/Nix hashes, certificates without PRIVATE KEY), name ciphertext as `false` in the question, and measure the FP rate on this repo before phase 1. |
| M9 | **Option surface exceeds decision content.** Seven options, three off-switches (`classifier.enable`, empty `apiKey`, `routeModel.enable`), three unvalidated constants as public API on day one, `defaultRemote` duplicating the candidate order. `route/auto` in `enabledModels` is unconditional while the `typesafe` block is conditional. "Router only" — rejected in §8 as unsafe — is reachable by two option values. | One enable per shippable half, derived (B2); constants in code; gate the `enabledModels` entry and the provider block on the same condition. |
| M10 | **Reuse left on the table.** `ctx.scopedModels` (`extensions.md:1220`) is the resolved, minimatch-applied, `--models`-aware view of `enabledModels`; the router hand-reads `settings.json` and re-implements the matching. The candidate-resolution loop is `compaction-summarizer.ts:317-360` verbatim. | Candidates from `ctx.scopedModels` + `ctx.modelRegistry.getAll()` filtered to chat models; extract the candidate loop once. Note that empty scoped models means "everything usable", though for a routed session the empty case is unreachable because `route/auto` must itself be scoped. |
| M11 | **`/route-pin` has no staging channel.** Virtual-model state is written only by `route()`'s return; a command handler cannot set it. A module-level pin survives `/tree` navigation, contradicting §6.3's claimed branch behaviour. | Carry the pin in the same appendEntry ledger as the taint; it then survives forks correctly and needs no second concept. Drop `/route-status` (speculative; the footer already carries the fields) but keep the pin — see §7. |
| M12 | **`route()`'s contract is under-specified.** The return is `{ model, thinkingLevel }`; §6.3 returns `{ model }` only, so every dispatch silently clamps the operator's thinking level. `retry` should prefer `request.failed` over `previous`; `previous === undefined` has no case; a throw becomes an error response, which §6.3 does not own. | State the exact return shape, declare `name`/`thinkingLevels`/`contextWindow`/`maxTokens` on the virtual model, and say which limit is advertised when the candidate set spans models of different sizes. |
| M13 | **G5 is only true outbound.** The guard's `tool_call` refuses secret-path reads while the router has dispatched remote (`:670-689`) and its `localHint()` tells the operator to switch to a local provider — which under `route/auto` means leaving the virtual model. Adding the router therefore *increases* the `/model` round-trips the design exists to eliminate, for reads. Found at Stage 8 only. | Keep a "stay local" command (the pin), and make `localHint()` route-aware: name `route/auto` plus the pin rather than a raw provider. |
| M14 | **The `tool_result` chain is not in the design's favour, and the claim that it is asserted is false.** Handlers run in extension load order and a returned `content` replaces (`extensions.md:1046-1050`). Hosts also run `pi-web-access`, `pi-subagents`, `pi-review`, `superpowers`, `pi-copy-code` — and `default.nix:719-725` records this repo already losing that ordering fight. No §10 assertion covers it. | State the ordering rule and this repo's load position; add the missing assertion; add a second line of defence (re-scan for post-withhold reappearance) or assert load order. |
| M15 | **The deadlock row contradicts the posture.** §6.3 "if none, local; if still none, throw" and §7 row 5 produce an error response on every request, against decision 8's fail-open posture. | Degrade to "remain remote with withholding plus a loud status line" and keep one operator path out (`/secret-guard-clear` behind confirm already exists). |
| M16 | **Goal set is incomplete.** G1/G2 are referenced and never defined; `taint` is defined only by reference to a mechanism that does not cover the new taint; `ZDR` is unexpanded; `piZdrRemoteModels` is never defined though G6 and §12 item 1 turn on it. | Add a line stating G1/G2 stay in force and what G1 is; define ZDR; define the policy set once (B6). |
| M17 | **Two normative sections prescribe different mechanisms for one thing.** Decision 14 says "declare it outside the derivation"; §6.1 keeps `typesafe` inside and filters the literal name out of `attrNames`. | Pick one, identically in both places. |
| M18 | **§12 has no home for this review.** The sibling's §12 is "Review outcome and open follow-ups" with a dispositions table; this document's is "Open questions" only, and no pointer to review evidence exists in `Status:`. | Retitle to the house shape, add the dispositions table citing these reports, and put the review path in `Status:`. |
| M19 | **Mid-turn taint is unreconciled with decision 12.** Taint is set by a `tool_result`; `continuation`/`retry` return `previous` for prompt-cache reasons. Nothing says whether the model moves within the turn. | State it: the withhold protects the current turn; the router moves at the next user request. |
| M20 | **Two escape hatches with opposite risk are presented as interchangeable.** `/route-pin local` holds a session local; `/secret-guard-clear` re-opens remote dispatch and is the one loosening direction §2a forbids the classifier — a human may take it, but it is not the same door. | Say which applies where, and that only a human may take the second. |
| M21 | **Decision 13 cites the wrong document and P2 probes a model that does not exist.** The built-in model is provider `typesafe`, id `jev-latest`; the mechanism is `models.json` (`models-configuration.md:16`), not `custom-provider.md`. The `authHeader` "open question" is answered in code today (`classifier-shared.js:11-17` → `json-request.js:48`). | Fix the id and citation, delete the settled sub-question, reword P2 as a confirmation and give P2 a fallback (local decision model). |
| M22 | **§1's example is false as written.** `kubectl get secret -o yaml` is literally in 2026-12-02 §6.1's command table, so "none of them match a path or a command table" is contradicted by the cited source. | Restate as "the table misses some spellings and all content", keeping `terraform output`, `journalctl … | grep password` and the build-log case. |
| M23 | **The adjudication question is not executable as written.** "live" in the question, "usable" in the criteria; `text`/`state`/`criteria` binding unstated. | Bind it explicitly — `state` holds the text, backticked key per `jev-router.ts`, `confidence` compares against the `bool` probability. |
| M24 | **`route/auto` under an existing local provider id is a silent leak** (`virtual-models.md:4` permits it): `isLocalProvider` would return true while the router dispatched remote. | Record it as rejected in §8, with the reason. |
| M25 | **§10 cannot be written as stated without naming the seam.** Eight of ten assertions need a replaceable classifier; the suite drives handlers through the default export and stubs pi imports by copying files. | Name the single function the classifier is reached through, and state that no assertion may touch the network. |

## 5. Nits

Grouped; each is a one-line edit. Full locations and replacement text are in `critic_report.md`
(Reviewer 3) and `intermediate_zoom_out_report.md` §2-3.

- **Structure/house format.** Blank line before "Supersedes nothing."; bold `**Date:**`/`**Status:**`;
  restore the §3 heading "Terms this document depends on" and add a References line; full paths in
  the 6.1-6.4 headings; retitle `5a`; cite 2026-12-02 §7 on every restated §7 row; add the
  reproducible command block and expected count to §10; add the spec itself to §11; capitalize
  table headers; add a §9 bullet for the umbrella risk currently unmarked.
- **Register.** Six idioms carrying engineering claims ("theatre", "honest", "dead on arrival",
  "deletes on sight", "wearing a different hat", "load-bearing"); "switch" alone used for both a Nix
  switch and a model switch, which 2026-12-02 §3 explicitly forbids; three unmeasured performance
  figures (28-130 ms, sub-millisecond, no allocation of the whole blob); four agentless passives in
  §5a and §10; "both hosts" before the hosts are named; "the escape hatch is one keystroke" when it
  is a typed command.
- **Precision.** §9 uses a fourth marker value (`**Open**`) after declaring a three-value
  vocabulary; §6.3's if-chain is not a chain (`else` binds to the third test, `tainted` tested
  twice); "no model" names three different conditions; `piSettings` and `piCfg` are undefined;
  "byte-identical behaviour" for behaviour; `[secret-guard]` prefix on a message emitted by
  `secret-routing.ts`; §7 row "withhold fires on a local provider" describes an unreachable state.

## 6. Traceability matrix

Raw finding identifiers: `ZO` = Stage 5 Zoom Out, `IC` = Stage 5 Inventive Catalyst, `CR` = Stage 6
Comprehension, `DC` = Stage 7 Design Critic, `SL` = Stage 7 Structural, `ST` = Stage 7 Style,
`IZ` = Stage 8 (Z-B / Z-M / X).

| Consolidated item | Sources |
|---|---|
| B1 taint not shareable / not re-derivable | ZO B1; IC row 1 and row 2; DC B1; IZ Z-B1; IZ audit of DC B1 |
| B2 options have no transport | DC B2; IZ Z-B2; IZ X4; IZ audit of DC B2 |
| B3 adjudication egress unlisted | ZO B2; IC egress row + contradiction C2; DC B4; SL Blocker; IZ Z-B3; IZ X5 |
| B4 `model_select` target predicate | IC row 4; DC B3; IZ Z-B4; ST Major (`providerIsLocal`) |
| B5 `maxBytes` truncation defeats G4 | CR C11; DC M1; IZ Z-M2 (correcting ZO N7) |
| B6 router in its own candidate set / policy set ambiguity | ZO B3, M1, M7; IC blocking row 3 + C4; CR Major (§5 vs decision 7); DC M8, M10; SL Major (§2 G6); ST Blocker 2; IZ Z-M1, Z-M9, audit of C4 |
| B7 inherited cross-reference grammar | CR Blocker 1; SL Major (`§9 bullet 8`); ST Blocker 1; IZ C1, audit of SL |
| M1 compaction | IC blocking row 3; DC M2; IZ audit (rationale corrected) |
| M2 phase 1 without escape hatch | ZO M2; IZ Z-M4; IZ C9 |
| M3 adjudication cost / retries | DC M7; IZ Z-M5; IZ X3; SL §7 row gap |
| M4 miss not auditable / no log destination | DC M6; ST Major; IZ C13 |
| M5 silent detector absence | IZ Z-M6; IZ X2 |
| M6 gated set narrower than goals | DC M11; IZ Z-M7 |
| M7 79.6% does not transfer | DC M12; IZ C15; ST Major (unverifiable source) |
| M8 false-positive population / `ENC[` | IC `ENC[` row; DC M13; IZ Z-M14; IZ C9 |
| M9 option surface / off-switches | ZO M6; SL Major (option matrix); DC M4; IZ Z-M8 |
| M10 reuse (`scopedModels`, candidate loop, registry) | ZO M7, M8; IC nit; IZ Z-M9 |
| M11 `/route-pin` staging | IC nit; IZ Z-M3; IZ disagreement with ZO M5 |
| M12 `route()` contract | IC nit; DC nit; IZ Z-M3 |
| M13 G5 outbound-only / inbound gate | IZ X1 only |
| M14 `tool_result` chain ordering | DC M10; ST Major (assertion does not exist); IZ Z-M6 |
| M15 deadlock row vs posture | DC M9; IZ audit (partially overstated) |
| M16 goal set incomplete | CR Blockers 2-3, Major (ZDR); IZ §0 |
| M17 decision 14 vs §6.1 | SL Major; CR nit |
| M18 §12 has no review home | SL Major |
| M19 mid-turn taint vs decision 12 | CR C8 |
| M20 two escape hatches, opposite risk | CR C10; IZ C10 |
| M21 model id / wrong citation / P2 fallback | ZO N3; IC nit; DC nit; IZ C14 |
| M22 §1 `/kubectl` example false | ST Major (15-18) |
| M23 adjudication question binding | CR C12; IZ audit (overstated) |
| M24 `route/auto` under a local provider id | IZ X6 |
| M25 harness seam for the classifier | IZ X7 |
| Nits | SL Nits; ST Major/Nit register rows; ZO N1-N4; DC Nits; IZ §2 C16, C6 |

## 7. Where reviewers disagreed, and how this report resolved it

Disagreement is information; these are the six places it changed a finding.

1. **Is the `maxBytes` truncation a nit or a blocker?** Stage 5 filed it as a logging nit. Stages 6,
   7 and 8 independently made it a hole in G4's motivating case. **Resolved: Blocker (B5)** — the
   hole is in the goal's own example.
2. **Is `typesafe` in `providers` corrupting the guard's local predicate?** Stage 5 said yes
   (Major). Stage 8 verified the gate is unaffected (no chat model dispatches to it) and narrowed
   the damage to `localHint()` and the summarizer's candidate loop. **Resolved: M10's type-filtering
   fix**, not a redefinition of "local".
3. **Should `/route-pin` exist?** Stage 5 called it speculative surface. Stage 8 showed it repairs
   two permanent blockages the design itself creates, and that without it G5 is contradicted for
   reads (M13). **Resolved: keep the pin, drop `/route-status`** (M11).
4. **Is the deadlock a design flaw?** Stage 7 called it a deadlock ending the session. Stage 8 found
   the exit already exists (`/secret-guard-clear` behind `ctx.ui.confirm`) and that only the §7 row
   contradicts decision 8. **Resolved: M15, fix the row.**
5. **Does the compaction finding hold as stated?** Stage 7's rationale ("for a clean session on
   `route/auto` the router would have kept it local") is wrong under decision 8's fail-open default.
   The narrower claim holds: a detector-only taint is invisible to the summarizer, and a
   pinned-local clean session still summarises remotely. **Resolved: M1 as corrected.**
6. **Is `model_select` a comprehension finding or a design defect?** Stage 6's version (fires before
   any assistant message) was withdrawn by Stage 8. The design defect is target-versus-context.
   **Resolved: B4, Stage 6's version dropped.**

## 8. What the reviewers said to keep

Recorded so a revision does not trade these away:

- `tool_result` as the gate point — verified correct (`extensions.md:1042`) and better than the
  deferred `before_provider_request` for the stated reason.
- Decision 3, monotonic taint — the classifier may add, never clear. The load-bearing constraint.
- Decision 5, `dispatchedProvider` — fixes a real dead-on-arrival bug, verified against
  `session-format.md:99`. Its *call-site list* is wrong (B4); its idea is right.
- Decision 12, return `previous` on continuation — matches the documented cache rule. The `retry`
  half is wrong (M12).
- Decision 13's substance — overriding the built-in provider in `models.json` keeps the catalog
  entry and the API implementation (`models-configuration.md:16`). Only the model id and citation
  are wrong.
- §2a and §8 — honest, specific, and the two-profile option is named and kept as a live fallback.
- The skeleton — section set reproduces the sibling 1:1 through §11, marking vocabulary preserved,
  twelve H2 with no skipped level, six balanced fence pairs, all tables well-formed.

## 9. Gate before acceptance

1. B1 — one derivation, not two truths (delete decision 4; `pi.appendEntry` + extended
   `taintFromTranscript`).
2. B2 — delete the options that have no consumer (derived enable, constants in code).
3. B3 — decide the adjudicator's egress (local decision model, or hit windows + a §9 bullet).
4. B4 — correct the guard patch and give the target question its own predicate.
5. B5-B7 — truncation taints, exclude the router from its own candidates, qualify inherited
   references.

Items 1-4 are the gate Stage 8 names. Everything in §4 is one revision pass after that; §5 can ride
along with it.

## 10. Deviations from the skill's prescribed execution

Disclosed rather than silently absorbed:

1. **Stages ran serially, not in parallel.** This session's subagent configuration allows one
   concurrent async run. Stage 5's two reviewers, and Stage 7's three, therefore ran one at a time.
   Content is unaffected; wall-clock is longer.
2. **`egm-inventive-catalyst` is not a registered pi agent here.** Only nine EGM personas are
   registered and `inventive_catalyst` is not among them. It ran through the `worker` agent (declared
   `context: fresh`, which preserves Goldfish isolation) with the persona file as its instruction,
   read-only by instruction. This is a deviation from the named-agent dispatch, not from isolation.
3. **Stage 9 not run.** No semantic boundary exists in the document (`DetailedRange = N/A`); see §1.
4. **Stage 8 carried an audit.** Because no revision happened between stages, Stage 8's re-run
   reproduces Stage 5, so its new value is the ignore/holds/overstated verdicts on the post-Stage-5
   findings, recorded in §7 above and in `intermediate_zoom_out_report.md` §2-3.
5. **No `GoldfishContext` was supplied**, as confirmed at intake, so every reviewer read the
   document plus whatever repo files it chose to verify against. Stage 6 read the document alone by
   design.

## 11. Correction after review (2026-12-11)

One factual premise in this report is wrong and is corrected here rather than edited out of
the reviewer text, so the record shows what was believed and what replaced it.

**The classifier runs on titan's CPU, not on llm01.** jev is a 17-layer INT8 OpenVINO model
answering in tens of milliseconds on a CPU. Nothing in this design runs inference on llm01,
so nothing contends with halogen's GTT pool, its four KV slots or its ngram table. Stage 8's
X5 ("a local classifier is a configuration, not a research project") and its cost estimate
in M3 ("whether it shares a host with halogen's four KV slots") were written on the
assumption that local adjudication meant a llama.cpp decision model on llm01. That
assumption is false, and the cheap "local" option is not llama.cpp beside halogen.

**What the deferral actually is.** The zero-egress version of this design is running jevos-v5
*in-process beside pi* — an OpenVINO runtime (or an ONNX export) and a pinned model artifact
on every host, including the macBook — not a second inference server on llm01. That is what
design §12 item 5 now records, and its unmeasured cost is laptop CPU latency, not GPU memory.

**What does not change.** B3/B3a stand: hit windows still leave the host, to a machine the
operator owns on the operator's own network, which is the same trust domain as halogen. The
residual narrows to one case — a *local* session that previously sent nothing anywhere now
sends its hit windows to titan for judgement — and that is what §9 bullet 7 says.
