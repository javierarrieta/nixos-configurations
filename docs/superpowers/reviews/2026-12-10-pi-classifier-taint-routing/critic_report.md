# Stage 7 — Critic Review

Target: `docs/superpowers/specs/2026-12-10-pi-classifier-taint-routing-design.md`
Range: 1..470 (whole file; no semantic split). GoldfishContext: none supplied.
Reviewers: `egm-design` (`feature-spec-standard`), `egm-structural` (`feature-spec-standard`),
`egm-style` (no standard). Single pass, direct dispatch.

---

## Reviewer 1 — Design Critic

Verified against: `modules/home-manager/pi/default.nix`, `extensions/sops-routing-guard.ts`,
`extensions/compaction-summarizer.ts`, `scripts/pi-secret-guard-tests.mjs`, pi docs/examples
(`virtual-models.md`, `extensions.md`, `custom-provider.md`, `models-configuration.md`,
`models.md`, `examples/extensions/jev-router.ts`), pi-ai (`dist/types.d.ts`,
`dist/providers/data/typesafe.json`), and the 2026-12-02 predecessor.

### Standard compliance (feature-spec standard)

Problem statement, goals/non-goals, architecture, five named alternatives with concrete
rationales, and a risk section all exist — the alternatives rule is satisfied as written. What
fails is internal consistency and completeness of the load-bearing mechanisms (B1–B4, M1–M2).
The risk section omits the single largest egress the change introduces (§9 has no entry for the
classifier call), and omits the largest existing egress the change claims to fix (compaction).

### Findings

**BLOCKER | §3 "taint… re-derived from the transcript on reload/resume/fork"; §6.4 export table;
§10 assertion 9; §11 | Detector-caused taint does not survive reload/resume/fork, so assertion 9
is unimplementable and the resume path regresses to fail-open.**
`taintFromTranscript` (`sops-routing-guard.ts:588-613`) iterates the transcript and skips
everything that is not `item.type === "toolCall"` — it replays *request-side* matching only. A
detector taint arises precisely where `secretReasonForToolCall` returns `undefined` (§1's
`kubectl get secret -o yaml`, `terraform output`, a build log echoing a token). On
`reload`/`resume`/`fork` those sessions come back **untainted with the secret still in the
transcript**, and the guard will then happily permit a switch to a remote provider. §11 lists
only `dispatchedProvider`/`sessionIsTainted`/`taintSession`, none of which changes the replay, so
the stated assertion cannot pass.
Fix: make the replay detector-aware — either scan `toolResult` content in `taintFromTranscript`
(the transcript keeps results; the withheld case leaves a marker, the local case leaves the
secret) or persist a taint record with `pi.appendEntry()` and replay it on `session_start`
(`extensions.md:1683-1695`). Add the file to §11 and make assertion 9 name the mechanism.

**BLOCKER | §6.1 option table (`confidence`, `maxBytes`, `timeoutMs`, `enable`,
`routeModel.enable`, `defaultRemote`); §6.5 wiring; §11 | The Nix options have no delivery path to
the extension.**
`secret-routing.ts` is a static TS file copied into `piExtensionStoreDir` (`default.nix:742-753`);
it can see `models.json` (which carries `baseUrl`/`apiKey`) and nothing else. The predecessor's
decision 9 is "Configuration file: **none**", and §11 lists no generated artifact, no env var, no
settings key — yet §6.1 asserts "`pi.classifier.enable` … off means the extension registers
nothing", which requires the extension to *know* the value. As written, five of the seven options
are decorative.
Fix: name the transport explicitly (a key in `piSettings` that the extension reads, or a generated
JSON copied into the store dir alongside the extensions, or `import.meta.env`-style env set by the
activation), handle the "unreadable config" case in §7, and add both the artifact and its install
path to §11.

**BLOCKER | §6.4 "Four call sites move from `ctx.model?.provider`… `model_select"`;
`sops-routing-guard.ts:695-703` | The patch is mis-described and omits the predicate that breaks
`route/auto`.**
`model_select` never reads `ctx.model?.provider`; it reads `event.model.provider` (line 698) — the
**target**. So (i) the "four call sites" count is really three `ctx.model?.provider` sites
(`updateStatus` 629, `session_start` 645, `tool_call` 670) plus one *target* check, and (ii)
patching it with `dispatchedProvider(ctx)` would answer the wrong question. Consequence as
designed: `model_select` fires on `/model`, `Ctrl+P` and `pi.setModel()` (`extensions.md:935`), so
a **tainted operator selecting `route/auto` gets a refusal and a revert**, because provider
`route` is absent from `models.json` and therefore "remote". That is the exact state in which the
operator needs the router, and B3's guard also blocks the post-withhold escape.
Fix: define virtual-model policy semantics for the *target* predicate (a router provider is
policy-transparent: allowed iff the router cannot dispatch remote, i.e. always allowed when
tainted, since §6.3 pins tainted routing to local candidates), state the code change, and add a
§10 assertion for "tainted + select `route/auto` → allowed, dispatch is local".

**BLOCKER | §4 decision 9, §6.2 adjudication, §7, §9 | Adjudication is a new egress path for
exactly the material the design protects, and §9 never says so.**
Every prefilter hit is POSTed (up to `maxBytes` = 16 KiB) to
`https://jev.titan.arrieta.eu/v1/systemone`, *including on local sessions* where the action
table's only outcome is a taint. The guard's own trust boundary is "declared in `models.json` =
local" (`sops-routing-guard.ts:44-52`), so `typesafe` is "local" by that definition while jev is a
WAN endpoint reachable over the public internet (P6). Nothing states whether that host logs
requests, retains them, or is reachable off-LAN; nothing in §9 records the exposure; the operator's
decision on 2026-12-10 covered fail-open, not this.
Fix: add a §9 bullet ("the adjudicator is an egress path: candidate secret bytes leave the machine
to be judged") with a mitigation — log-free/retaining-free endpoint, TLS verification pinned, or
adjudicate on a llama.cpp decision model which pi already supports with the same
`typesafe-system-one` API (`docs/llama-cpp.md:108-110`), or ship the detector log-only until this
is settled — and add the corresponding row to §7.

**MAJOR | §6.1 `maxBytes`, §7 row 6 | Truncation silently defeats G4 on large outputs.**
The prefilter scans the whole result but the classifier only ever sees the first 16 KiB. A 200 KiB
build log with `AWS_SECRET_ACCESS_KEY=` at byte 60 000 produces a prefilter hit, an adjudication
over text that does not contain it, a "no", and then the **full original content** proceeds to the
remote model. This is the §1 motivating case ("a build log that echoes an environment variable")
failing by construction.
Fix: when a prefilter hit lies beyond `maxBytes`, withhold (fail-closed) rather than pass, or
adjudicate the window containing the hit; do not ship "truncated ⇒ pass" as the default. Add the
assertion.

**MAJOR | §3/§6.3 `reason: "direct"`, §11 (omits `compaction-summarizer.ts`) | Compaction is the
largest egress and the design neither fixes nor lists it.**
`compaction-summarizer.ts:391` is a **fifth** `providerIsLocal(ctx.model?.provider)` call site;
under `route/auto` it sees provider `route`, decides "remote", and therefore never returns
`undefined` to hand compaction back to Pi — so the router's `direct` branch never decides the
summarizer for a virtual session, and the file picks from its own `SUMMARIZERS`/local lists
instead. For a *clean* session on `route/auto` that means a remote summarizer over a conversation
the router would have kept local. §6.3's "matching what `compaction-summarizer.ts` already
re-derives for itself" is only true when the selected model is physical.
Fix: either patch that site to `dispatchedProvider` (and add the file to §11), or state explicitly
why compaction keeps its own provider logic and what `direct` routing then means.

**MAJOR | §6.1 last paragraphs vs §5a/§7 | The enable matrix is contradictory and re-opens the
configuration §8 rejects.**
"`pi.classifier.enable` … off means the extension registers nothing" (one file registers both
halves) contradicts "`apiKey` empty … disables adjudication without disabling the router". Two
independent booleans produce "router only", which §8 rejects as unsafe ("automation turns an
existing gap into a live one") — reachable by two option values. Separately, `route/auto` in
`enabledModels` is stated unconditionally, but the `typesafe` block is conditional; a host with
`routeModel.enable = false` gets a `route/auto` entry matching nothing (the startup warning
decision 14 exists to avoid) or a selectable dead model.
Fix: publish a gating matrix, make `route/auto` in `enabledModels` conditional on
`pi.routeModel.enable`, and either hard-depend the router on a non-empty `apiKey` or state why
"router only" is acceptable here when §8 says it is not.

**MAJOR | §9 bullet 1 | The "a miss is auditable" claim is logically false.**
Logging every prefilter hit and every adjudication cannot attribute a miss: "no log line" is
produced identically by (a) the prefilter never saw it, (b) the classifier said no, and (c) there
was no secret.
Fix: log every *scanned* gated result (hit/no-hit, byte count, gated tool, wall time), so a
later-known leak can be traced to a stage; otherwise delete the claim and record "misses are
unattributable" as accepted.

**MAJOR | §3 "adjudication… one `classify()` per prefilter hit"; §6.1 `timeoutMs`; §12 item 4 |
Adjudication cost is unbounded and contradicts the doc's own precedent.**
Per-*hit* (not per-result) classification inside a `tool_result` handler that blocks the agent
loop: a 16 KiB bash log with 40 `password=` lines is 40 sequential WAN round trips at 28–130 ms
(0.6–5.2 s) plus up to 40 × 1500 ms deadline. No cap, no dedupe, no per-turn budget, no statement
of jev's concurrency or whether it shares a host with halogen's four KV slots (`default.nix` treats
that slot count as the scarce resource). §12 item 4 meanwhile cites `jev-router.ts`, which
classifies **once per turn**.
Fix: one aggregate `bool` per result over a bounded window (the design already says "one bool about
one prefilter hit" — make it one bool about one result), cap hits/turn, cache verdicts by content
hash, and state jev's host and concurrency limit.

**MAJOR | §6.3 "if none, local; if still none, throw"; §7 row 5; §6.4 | Taint with no reachable
local model deadlocks the session.**
Tainted + no local credentials → `throw` → error response on every request; and the operator
cannot escape with `/model <remote>` because `model_select` reverts remote targets, nor with
`route/auto` because of the B3 predicate. On a MacBook away from LAN and mesh (§6.1 exists exactly
for that), a single false positive ends the session.
Fix: define the degradation — remain on the remote with withholding + a loud status line, since
decision 2 already makes withholding the local protection — and keep at least one operator path
out that is not `/new`.

**MAJOR | §2 G6 vs §9 bullet 5 vs §12 item 1 | The document contradicts itself about whether G6 is
achieved.**
G6 says "on the virtual model a non-ZDR remote cannot be reached. This closes §12 open item 1 for
routed sessions"; §9 bullet 5 says the router enforces the *live* `enabledModels`, which `Ctrl+S`
appends to (observed), and §12 item 1 re-opens it.
Fix: either filter remote candidates in `route()` against the declared `piZdrRemoteModels` (which
requires the transport from B2 anyway, plus a rendered list) or weaken G6 to "the router enforces
`enabledModels`; the declared ZDR list remains unenforced until §12 item 1 is answered".

**MAJOR | §5 diagram "settings.enabledModels — read at route()"; §6.3 candidate set | Wrong
mechanism for the scope, and `--models` is ignored.**
`enabledModels` is a list of *patterns* (minimatch on `provider/modelId` or bare id, with
fuzzy/case-insensitive globs and `:<thinking>` suffixes, `cli.md:73-74`); the resolved, supported
accessor is `ctx.scopedModels` (`extensions.md:1220`), which also folds in `--models` and is
**empty when no scoping is configured** — i.e. "everything allowed". Reading `settings.json`
directly at `route()` silently diverges from what the session actually scoped, and would need its
own glob engine.
Fix: build candidates from `ctx.scopedModels` plus the registry, define empty-scope semantics as
"fall back to the declared list, never to all models", and stop describing the file as the reader.

**MAJOR | §7 last row "a second extension also returns a replacement… asserted in the harness" |
The claim cannot be asserted by the installed harness and the chain order is not in the design's
favour.**
`scripts/pi-secret-guard-tests.mjs` loads only this repo's two files; the hosts also install
`pi-web-access`, `pi-subagents`, `pi-review`, `superpowers` and `pi-copy-code`
(`default.nix:150-195`), each free to register `tool_result`. Docs: handlers run in **extension
load order**, partial patches merge, but a returned `content` **replaces**
(`extensions.md:1046-1050`) — a handler that snapshotted `event.content` before this one and
re-emits it as a full patch restores the secret.
Fix: state the ordering rule and this repo's load position, and add a second line of defence
(re-scan in the `context` hook for prefilter hits that reappear after the withhold, or assert at
load that the extension registers after the known transformers).

**MAJOR | §4 decision 10; §2 G3/G4 | The gated set excludes the other content paths that exist on
these hosts.**
"Only `read`/`bash`/`grep`" is justified by "kubectl/terraform/journalctl arrive through bash",
which is true and beside the point: `subagent`/task results (the predecessor records that a child
runs its own pi, §9 bullet 6 there), web fetch/search from `pi-web-access`, `codemode`, and MCP
tool results all put arbitrary text into the remote context unadjudicated, while G3/G4 are phrased
over "a tool result" and "content".
Fix: either widen the gate to every text-bearing tool result (the prefilter makes that affordable
and the classifier only runs on hits) or scope G3/G4 to the three tools in the goal text and add a
§9 bullet.

**MAJOR | §3 "79%" / §9 bullet 1 / §12 item 2 | The accuracy number does not transfer, and the
stated measurement cannot produce the number the design needs.**
79.6% is the publisher's yes/no result on 999 hand-written questions, not this question over this
content distribution (truncated, code-heavy, Nix/secret-adjacent text). §9 bullet 1 spends the
number as if it were deployment recall. §12 item 2's plan — "a week of logged adjudications should
set the threshold" — can only measure the positive rate; recall needs labels.
Fix: define a labelled evaluation set before the router phase (a sample of real tool results from
this repo's own history, half containing live-shaped secrets), state the accept threshold on that
set, and keep the detector log-only until it exists.

**MAJOR | §6.2 prefilter signal list; §6.2 placeholder; §9 bullet 3 | False-positive exposure on
this codebase is under-estimated, and the placeholder's escape is impossible for its addressee.**
The signals `password=`, `token=`, `secret=`, `api[_-]?key`, `Authorization:`, `Bearer ` fire
constantly on ordinary Nix/TS/config text — including `default.nix` itself (lines 187, 305-334) and
any test fixture. On a remote provider a false positive **withholds** (decision 2), the placeholder
forbids retry, and it instructs the model to "switch to a local model", which a model cannot do.
§9 bullet 3 names only hashes, certificates and base64.
Fix: run the prefilter + classifier over this repo's own files during Phase 1 and record the
empirical false-positive rate; reword the placeholder to address the operator (`/route-pin local`,
`/secret-guard-clear`) and permit a re-read once the session is on a local model.

**NIT | §1 line 40, §6.1 line 181, P2 | `classifier/jev-latest` is not a model id.**
The built-in model is provider `typesafe`, id **`jev-latest`**, `api: "typesafe-system-one"`
(`pi-ai/dist/providers/data/typesafe.json`; `docs/models.md:164`; `jev-router.ts:78` uses
`findOfType("classifier", "typesafe", "jev-latest")`). P2 as worded probes a model that does not
exist.

**NIT | §4 decision 13; probe P2 | The citation is the wrong document, and the "open question" is
answered in docs.**
Decision 13 cites `custom-provider.md` (the *extension* registration form) while the mechanism is
`models.json`; the relevant statement is `models-configuration.md:16` ("`baseUrl` … Also applies to
the provider's built-in models"). That, plus `authHeader` defaulting to `false`
(`models-configuration.md:22`) and the built-in provider's own API implementation already sending
bearer, reduces P2 to a confirmation rather than a design fork. Also state that
`ClassifierOptions` inherits `signal?: AbortSignal` from `ProviderRequestOptions`
(`pi-ai/dist/types.d.ts:48-49`), which is how `timeoutMs` and Esc (`ctx.signal`) compose —
`jev-router.ts` already passes `request.signal`.

**NIT | §6.4 `taintSession(reason)`; `sops-routing-guard.ts:675, 701-706` | The export contract
omits `taintedFromModel`, which is the revert target.**
After a detector taint on a *remote* provider, the guard's `model_select` message ("this session
read secrets while a local model was selected") is false and `taintedFromModel` is unset or remote.
Say what `taintSession` does to it.

**NIT | §6.5 "the pruner deletes anything not listed" | Inaccurate.**
Undeclared extensions are **reported** (`default.nix:995-1015`); only `piRetiredExtensionNames` are
deleted. Removal on omission comes from the `home.file` entry disappearing. The conclusion (an
omission is silent removal) still holds; the mechanism is wrong.

**NIT | §4 decision 12; §6.3 pseudocode; §10 assertion 7 | `return previous` is not the API.**
`route()` returns `{ model, thinkingLevel }`; `request.previous` happens to carry both fields
(which is why the pseudocode "works"), but `thinkingLevel` may be undefined and, for `retry`,
`virtual-models.md` recommends `failed` when present ("keeps prompt caches and thinking signatures
valid"). State the exact return shape.

**NIT | §10 P3, P4 | Both premises are already documented; keep them as assertions instead of
unknowns.**
`virtual-models.md` states the selection/dispatch split (selected in `model_change`, physical in
each assistant message) and that restoring a session does **not** fire `model_select`
(`extensions.md:935`); `extensions.md:1042` states `tool_result` fires before the final tool result
message events and that replacing `content` without `structuredContent` drops the structured
content (relevant: the withhold must not retain `structuredContent`, and the design should say that
it drops it deliberately).

### Verdict

**Not ready for approval.** The design's shape is right — `tool_result` is the correct gate point
(verified at `extensions.md:1042`), decision 3's monotonic rule is the right safety posture, and
decision 5's `dispatchedProvider` fixes a real dead-on-arrival bug. But four blockers must be
resolved before implementation: detector taint does not survive resume (B1), the Nix options have
no runtime transport (B2), the guard's target predicate blocks `route/auto` in the tainted state
the router exists for (B3), and the adjudicator introduces an unlisted egress path for candidate
secret bytes (B4). The two largest remaining architecture gaps are `maxBytes` truncation defeating
G4 on exactly the log outputs §1 motivates (M1) and compaction — the biggest egress — being neither
listed in §11 nor wired to the new predicate (M2).

---

## Reviewer 2 — Structural Layout Validator

### Findings

```
Blocker | §9 "What this does not stop" (383-414), §6.2 adjudication (232-260),
          §10 probe P6 (430)
        | The document's new data path is not named as a risk. Every prefilter
          hit sends up to `maxBytes` (16 384 B) of tool-result content to
          `https://jev.titan.arrieta.eu` (§6.1 option table, line 211: "cap on
          what is sent"), and P6 asserts reachability "from each host class
          (LAN, mesh, public internet)". §9 enumerates six risks and none is
          this one: prefilter miss, classifier wrongness, false positive, unrouted
          sessions, `enabledModels` drift, and a blanket "2026-12-02 §9 still
          applies". So the section that exists to bound the design is silent on
          the fact that the screening mechanism itself egresses the content it
          screens — G4's "enforced before egress" is satisfied by an egress the
          risk section does not account for. §1 asserts "It is self-hosted" but
          never establishes whose trust domain that endpoint sits in, and §7 has
          no row for "classifier endpoint is reachable but is not ours".
          The Feature Specification Standard's "Risks & Limits" clause requires
          security implications and their mitigation to be stated; this is the
          one security implication of the change that is absent.
        | Add one §9 bullet: what leaves the host (first `maxBytes` of a hit, the
          question text, the API key), which trust domain the endpoint lives in
          (operator-owned, self-hosted, no retention), the mitigation that makes
          that acceptable, and the residual if it is not. Cross-reference it from
          §7 and from decision 8.

Major   | §4 table row 1 (line 107); also §2a line 67
        | Dangling cross-reference. "The deferred §9 bullet 8 gate was
          `before_provider_request`" — this document's own §9 has six bullets,
          so bullet 8 resolves to nothing. The intended target is
          2026-12-02 §9 bullet 8 (confirmed: "Payload-level egress is not
          inspected… Deferred"). §1 line 22 gets this right ("§9 bullet 8 /
          §12 open item 6") because it sits inside a paragraph scoped to "that
          document"; §4 does not, and §4 is the normative core an implementer
          reads standalone. Line 67 ("It removes none of §9") is borderline for
          the same reason.
        | Qualify every inherited reference with `2026-12-02`: "the 2026-12-02
          §9 bullet 8 gate". Apply the same rule to line 67.

Major   | §6.1 options table (~205-213), §7 (342-356), §10 assertion 10 (445-446)
        | Option-matrix contradiction. `pi.classifier.enable` is documented as
          "opt-in per host; off means the extension registers nothing", but the
          router lives in the same file (`extensions/secret-routing.ts`, §6.2 and
          §6.3) and has its own independent switch, `pi.routeModel.enable`. A
          host therefore cannot run the router with adjudication off, which
          contradicts the existence of the second flag; and unlike every other
          toggle in the design, `pi.routeModel.enable = false` has no §7 row and
          no §10 assertion (assertion 10 covers only the classifier flag, and
          silently takes the router with it).
        | Either split registration per section (detector registers on
          `pi.classifier.enable`, router on `pi.routeModel.enable`), or state the
          precedence explicitly ("`pi.classifier.enable` gates the whole file;
          `pi.routeModel.enable` narrows it") and add the missing §7 row plus a
          §10 assertion.

Major   | §4 decision 14 (line 120) vs §6.1 code block (224-230)
        | Two different mechanisms are prescribed for one thing. Decision 14's
          Choice column reads "**declare it outside the derivation**"; §6.1
          instead keeps `typesafe` inside `piModels.providers` and filters the
          hardcoded literal name out of `attrNames` inside the derivation
          (`n != "typesafe"`). An implementer working from §4 alone builds
          something §6.1 does not describe, and the hardcoded provider name is
          the brittle-identifier pattern this same document rejects elsewhere
          (decision 7, sibling decision 1).
        | Pick one and state it identically in both places. If the filter stays,
          decision 14's choice becomes "keep it in `piModels.providers` and
          exclude it from the `enabledModels` derivation by name".

Major   | §8 (357-381), §4 decision 8 (line 114), §9 bullet 1 (385-393)
        | Standard "Alternatives Rule" attribution clause is unmet. Rejection is
          attributed to a maintainer three times with no linked record
          ("Rejected by the operator on 2026-12-10", "Operator's call,
          2026-12-10", "the operator's explicit choice on 2026-12-10"). The
          substantive half of the rule is satisfied — concrete technical
          trade-offs are given each time — so this is a citation gap, not a
          reasoning gap; but the standard is explicit that a maintainer
          attribution must carry an issue, discussion, or PR link.
        | Link the decision record (the review artifacts already exist at
          `docs/superpowers/reviews/2026-12-10-pi-classifier-taint-routing/`), or
          restate the rejection as a constraint without the attribution.

Major   | §12 (458-470)
        | House mismatch plus a missing half. The sibling's §12 is "Review
          outcome and open follow-ups" and carries a dispositions table ("The
          review's blockers against the first version, and what happened to
          each") plus ordered follow-ups; this document's §12 is "Open questions"
          only, so the review this pass produces has no reserved home in the
          document, and no pointer to the review evidence exists anywhere (the
          sibling's `Status:` line cites `../evidence/…-review.md`).
        | When the review lands, retitle §12 to the house template and add the
          dispositions table citing this review's reports. Until then, note in
          `Status:` where the review artifacts live.

Nit     | lines 3-8 (front matter)
        | `Status:` and `Supersedes nothing.` have no blank line between them, so
          the deferral contract — "that document's decisions 1-10, its §7 failure
          table, and its §9 limits stay in force" — renders as a lazy
          continuation of the status paragraph. The plain (unbolded)
          `Date:`/`Status:` form has house precedent, but the two most recent
          specs bold-label both fields.
        | Blank line before "Supersedes nothing.", and consider bold-labelling
          `**Date:**` / `**Status:**` to match 2026-12-02 and 2026-08-28.

Nit     | §3 heading (line 77)
        | Renamed from the house heading "Terms this document depends on", and
          the sibling's closing "References:" line (pi version, `docs/extensions.md`,
          `docs/security.md`, `docs/models.md`) is dropped while `session-format.md`,
          `virtual-models.md` and `custom-provider.md` are cited bare with no
          `docs/` prefix.
        | Restore the heading text and add a References line.

Nit     | §6.1/6.2/6.3/6.4 headings (178, 232, 278, 312)
        | Path depth is inconsistent across the four component headings: 6.1 names
          `modules/home-manager/pi/default.nix`, while 6.2-6.4 name
          `extensions/…` relative paths — even though §11 uses full paths for the
          same files.
        | Use `modules/home-manager/pi/extensions/<file>` in all four.

Nit     | §5a (162-175)
        | The "a"-suffix is used in this house for a qualifier of the same topic
          (`2a. Non-goals` qualifying Goals); phasing is a delivery concern, not
          a qualifier of Architecture, so `5a` sits between two sections it does
          not belong to.
        | Keep the number — renumbering would break the 15+ cross-references — but
          retitle to `5a. Delivery phasing`, or fold it into §6.5.

Nit     | §7 rows "models.json unreadable" (350) and "dispatched model
          unresolvable" (352)
        | Inherited behaviour is restated here without the citation the same table
          uses on line 353 ("unchanged from 2026-12-02 §7"). Inconsistent citation
          discipline inside a single table, in a document whose opening promise is
          "names only what changes".
        | Cite 2026-12-02 §7 on every restated row, or drop the rows into one
          "everything in 2026-12-02 §7 not listed here is unchanged" line.

Nit     | §10 (416-446)
        | Verification loses the house's reproducible form: the sibling §10 opens
          with a runnable command block (`scripts/pi-secret-guard-tests.sh`,
          `nix flake check --no-build`, the activation build), states the expected
          check count, and closes with a per-host measurement table; this §10 has
          probes and assertions but no commands and no expected increment.
        | Add the command block (by reference to §10 of 2026-12-02 is enough) and
          state the expected suite count after the §10 assertions land.

Nit     | §11 (447-456)
        | The spec file does not list itself, unlike the sibling's §11, which ends
          with a row for the document.
        | Add a row for `docs/superpowers/specs/2026-12-10-pi-classifier-taint-routing-design.md`.

Nit     | Table header casing: §7 `| situation | behaviour |` (344), §11 `| file | change |` (449)
        | Lowercase headers where the sibling uses `| Situation | Behaviour |` and
          `| File | Change |`.
        | Capitalize to match the house.

Nit     | §2 G6 (line 56)
        | "closes §12 open item 1 for routed sessions" is unqualified in a
          document that itself has a §12 item 1 saying the same question is still
          open (§9 bullet 5, line 411: "**Open** — §12 item 1"). Both readings
          currently agree, but the sentence reads as self-contradictory.
        | Qualify as "2026-12-02 §12 item 1" and let §9 bullet 5 own the local
          reference.
```

### Section-by-section conformance

| Section | Standard requirement | House match (2026-12-02 sibling) | Verdict |
|---|---|---|---|
| Front matter (1-8) | — | `**Date:**`/`**Status:**` bold labels, blank line, review-evidence citation | Deviation: plain labels, no blank line before the deferral sentence, no evidence pointer (Nits) |
| §1 Problem (9-42) | Problem Statement | §1 Problem | Conformant; inherited §-refs correctly scoped by "that document" |
| §2 Goals (44-61) | Goals & Non-Goals | §2 Goals + Constraints paragraph | Conformant; one ambiguous §-ref (Nit) |
| §2a Non-goals (63-75) | Goals & Non-Goals | §2a Non-goals | Conformant, identical naming convention |
| §3 Terms (77-101) | — (house) | §3 "Terms this document depends on" + References | Deviation: heading renamed, References block dropped (Nit). Terms themselves are well-formed; new terms (selected/dispatched model, prefilter, adjudication) are defined before first normative use |
| §4 Design decisions (103-120) | Proposed Architecture (decisions) | §4, 10 rows, same 4-column shape | Structurally conformant (header/separator/4 columns on all 14 rows). Defects: dangling `§9 bullet 8` (Major), decision 14 vs §6.1 mechanism mismatch (Major) |
| §5 Architecture (122-160) | Proposed Architecture | §5 ASCII flow + "one list, one reader" diagram | Conformant; both fenced blocks balanced |
| §5a Phasing (162-175) | — | no counterpart | New H2 under the house "a"-suffix convention; topic mismatch flagged as Nit |
| §6 Components (176-340) | Proposed Architecture | §6 with H3 per file | Hierarchy clean: six H3s, no H4, no skipped level. Path-depth asymmetry (Nit) |
| §6.1 options table (~205-213) | Risks (config surface) | no counterpart | 4-column table well-formed; `routeModel.enable` asymmetry (Major) |
| §6.2 detector (232-276) | Proposed Architecture | — | 3-column actions table well-formed; placeholder fence balanced; four-quadrant action matrix is exhaustive over {local, remote/unknown} × {secret, not-secret, error} |
| §6.3 router (278-310) | Proposed Architecture | — | Conformant; cost/benefit of each branch stated |
| §6.4 guard patch (312-330) | Proposed Architecture | — | Conformant; export table has 2 columns on all rows |
| §6.5 Wiring (332-340) | — | §6.1 sibling-import constraint, `piExtensionNames` | Conformant with the sibling's load-bearing layout rules; correctly cites `default.nix:727` |
| §7 Failure handling (342-356) | Risks & Mitigations | §7 table | Table well-formed, 11 rows; citation discipline inconsistent (Nit); no row for the classifier-endpoint trust question (Blocker) or `routeModel.enable=false` (Major) |
| §8 Alternatives considered (357-381) | Alternatives Considered (mandatory) | §8, six alternatives | Substantively satisfies the Alternatives Rule (six options, each with a concrete trade-off, including the design's own deferred predecessors); attribution clause unmet (Major) |
| §9 What this does not stop (383-414) | Risks & Limits (mandatory) | §9, 9 bullets with accepted/mitigated/deferred marks | Conformant in form and marking convention; one security implication missing entirely (Blocker) |
| §10 Verification (416-446) | — (house) | §10 commands + measurements | Probes table well-formed (2 columns, 6 rows), assertions numbered 1-10; loses the command block, expected count and per-host table (Nit) |
| §11 Files touched (447-456) | — (house) | §11 2-column table | Well-formed; omits itself (Nit); header casing (Nit) |
| §12 Open questions (458-470) | — (house) | §12 "Review outcome and open follow-ups" | Deviation: missing the review-outcome half (Major) |

### Mechanical checks (all pass)

- Heading hierarchy: one H1, twelve H2 (11 numbered + 2a + 5a), six H3, zero H4+. No
  level is skipped anywhere, and all H3s are inside §6.
- Fenced blocks: 12 fence markers at lines 124/150, 154/160, 180/189, 225/227,
  267/272, 282/296 — six balanced pairs, no unclosed fence.
- Tables: all five (§4, §6.1 options, §6.2 actions, §7, §10 probes, §11) have a
  header row, a separator row, and a column count consistent with their body rows.
  No cell contains an unescaped pipe.
- Lists: `-` for unnumbered, `1.`-`6.` in §9, `1.`-`2.` in §5a — no mixed markers
  within a list.
- Deferral accuracy: the front-matter claim "decisions 1-10, its §7 failure table,
  and its §9 limits stay in force" is verifiable — sibling §4 has exactly 10
  decisions, §7 is a failure table, and every inherited reference that is
  qualified (`2026-12-02 decision 2/5/8`, `§2a`, `§8`, `§9 bullet 3/4/8`, `§12 item
  1/6`) resolves to the sibling content it names. Only the unqualified instances
  fail (findings 2 and the §2 G6 Nit).

### Verdict

**Does not pass as written.** The skeleton is the strongest part of this document: it reproduces
the sibling's section set 1:1 through §11, keeps the sibling's marking vocabulary (**accepted** /
**mitigated** / **deferred**, "What this does not stop"), and the heading hierarchy and all markup
are mechanically clean. Three structural obligations are unmet: §9 does not name the design's own
new egress path (Blocker), §12 has no home for the review this pass produces (Major), and the
inherited-§ reference discipline that the sibling relies on breaks at the decisions table (Major).
The two internal-contradiction findings (option matrix, decision 14 vs §6.1) mean a fresh
implementer can build two different systems from two normative sections of the same document,
which is precisely the failure the Core Principle's "fresh AI session" test targets.

---

## Reviewer 3 — Style / Technical Copy Editor

### Blockers

| SEVERITY | Location | Quoted text | Problem | Replacement |
|---|---|---|---|---|
| Blocker | throughout; concretely 15, 22, 26, 32 | `§9 bullet 3 — an evasive caller is not stopped.` … `model_select is notification-only (decision 6)` … `§12 open item 6` | The predecessor and this document share section numbers (§7, §9, §12) and a decision-table numbering (1-10 vs 1-14). Unqualified `§N` and `decision N` therefore resolve to two different targets. Line 26's `(decision 6)` means 2026-12-02 decision 6 (notify+revert) but resolves locally to "Guard vs router authority". Line 22's `§12 open item 6` points at a list that has four items here. A naive reader cannot disambiguate without re-reading both files side by side. | Qualify every inherited reference: `2026-12-02 §9.3`, `2026-12-02 §12.6`, `2026-12-02 decision 6`. Add one line under the header: "Bare `§N`, `§N.M` and `decision N` always mean this document; anything inherited is prefixed `2026-12-02`." |
| Blocker | 54, 143, 214, 289, 349n, 411, 442 | `A router only ever selects from a declared list` / `clean -> candidates = local + declared remote allowlist` / `The router therefore enforces the *live* list, not the declared one.` | One set carries four names — "declared list", "declared remote allowlist", "the allowlist", `enabledModels`, "the live list" — and two of them assert opposite facts about the same set (G6 says declared is enforced; §9 bullet 5 says live is enforced, not declared). §12 item 1 then makes the ambiguity the open question, so the reader is told a contradiction and told to resolve it later. | Pick one term and define it once in §3: `**router allowlist.** The live `settings.enabledModels` set, read at `route()`; it is not `piZdrRemoteModels`, which only seeds it.` Then use `router allowlist` everywhere, and rewrite G6 as "the operator cannot route to a non-ZDR remote from `route/auto`", which is true of both lists. |

### Major

| SEVERITY | Location | Quoted text | Problem | Replacement |
|---|---|---|---|---|
| Major | 15-18 | `kubectl get secret -o yaml, terraform output, journalctl -u x \| grep password …: none of them match a path or a command table` | The cited source contradicts the example: 2026-12-02 §6.1 lists `kubectl get secret` in the command table. An accurate claim (the table misses some spellings and all content) is stated as a false blanket one, which hands the next reviewer a reason to distrust the section. | `§9 bullet 3 — an evasive caller is not stopped. terraform output, journalctl -u x \| grep password, a build log that echoes an environment variable: none of them match a path or a command table, so none of them taint, and under a remote provider their output goes straight into a third-party context.` |
| Major | 35 | `A decision model closes all three.` | Five problems were enumerated in the preceding three paragraphs (three bullets, the reactive gate, the unenforced scope) and "decision model" is an undefined name for the classifier. "all three" also reads against the bullets, which a classifier does not close. | `A classifier in the path closes the three content problems, and a router closes the last two.` |
| Major | 46-47 | `A tool result that actually contains secret material taints the session` | Goal states certainty ("actually contains") that §2a immediately denies ("a ~79% detector"). Also `actually` is filler. The goal is not verifiable as written. | `A tool result whose content the classifier rates secret at or above `pi.classifier.confidence` taints the session, whether or not the command that produced it matched a table.` |
| Major | 48-50, 51-53 | `content the classifier identifies as secret is withheld from the request` / `Taint moves the session to a self-hosted model by itself.` | Both goals omit the actor. G4 tells the reader content disappears but not what removes it; G5 attributes agency to the taint, which is not a component. | G4: `the detector withholds it from the request that would have sent it.` G5: `Without operator action, the router moves a tainted session to a local provider.` |
| Major | 46-59 | `**G3 — content-aware taint.**` (goals begin at G3, `G6 — G1 becomes enforced`) | G1 and G2 are nowhere defined in this document, and G6's headline asserts a change to a goal whose own document calls it a scope that nothing enforces. A fresh reader has no referent for G1 and no way to see why "becomes enforced" is not self-contradiction. | Add under the §2 heading: `G1 and G2 are 2026-12-02's goals and stay in force; G1 is a scope there, and G6 narrows that gap for routed sessions only.` |
| Major | 59 | `Both hosts that run pi get this from one declaration` | "Both" presumes a host count the document never states, and the two hosts are only named 140 lines later (`NixOS hosts`, `the macBook`). | `Every host that runs pi (the NixOS hosts and the macBook) gets the classifier wiring from one declaration,` |
| Major | 38-39, 97, 237 | `answers in 28-130 ms on CPU` / `A deterministic, in-process, sub-millisecond scan` / `no allocation of the whole blob` | Three latency/allocation claims with no measurement basis, date, or conditions; probe P6 exists precisely because host latency is unmeasured. `no allocation of the whole blob` is also stronger than the mechanism can guarantee. | `28-130 ms on the measuring host (see P6 for the per-host figures)` / `a deterministic, in-process scan that does not copy the result` / delete `sub-millisecond` or mark it `measured on the jev host, 2026-12-10`. |
| Major | 65, 109, 387 | `a ~79% detector` / `A 79% classifier` / `a 79% detector` | One number in three forms, for a classifier whose per-task figures are 79.6 / 73.5 / 48.3. The bare figure reads as an overall accuracy the document does not claim anywhere else. | `the yes/no detector (79.6% on jevos-v5's own 999-question set)` at first use, then `the yes/no detector` thereafter. |
| Major | 68-69, 110, 111, 274-276, 295, 463 | `the load-bearing constraint of the whole design` / `the drift this repo deletes on sight` / `the router would be dead on arrival` / `blocking there would be theatre` / `which is honest` / `wearing a different hat` | Six idioms carrying engineering claims. Each is a subjective judgement or an unstated comparison, and two ("honest", "theatre") grade code paths rather than describe them. | `every other decision depends on it` / `which is the kind of duplication that has already caused drift in this repo` / `the router could never dispatch` / `blocking there would refuse after the content is already in context` / `pi surfaces a throw as an error response rather than falling back silently` / `this is 2026-12-02 §12 item 1 restated`. |
| Major | 108 | `survivable inside G3's own scope` | Withholding is G4's mechanism, not G3's; the sentence cites the wrong goal, which matters here because the decision table is the part implementers quote. | `Withholding is the only thing that makes fail-open (decision 8) survivable inside G4's scope.` |
| Major | 117 | `**behave exactly as 2026-12-02, once**` … `Degradation must never be weaker than the state of the art before this change.` | "once" is the whole point of the decision and is ambiguous (once ever? once per session?) while the same row's rationale says "per session". "state of the art" is marketing register for "the behaviour that ships today". | Choice: `behave exactly as 2026-12-02 specifies, with one notify per session`. Rationale: `Classifier failure must not make the gate weaker than it is today. One notify per session, not per call.` |
| Major | 169-171 | `so it lands after the detector has been running and its logged adjudications have been read` | Agentless passive twice over: nothing says who runs it, who reads the log, or what reading it gates. A phasing rule with no actor cannot be followed. | `so it ships only after the operator has run the detector on a live host and read its logged adjudications.` |
| Major | 152 | `One list, one reader, extended:` | The claim is false against the diagram directly below it, which shows two readers of two files (guard reads `models.json` at `session_start`; router reads `enabledModels` at `route()`). It also inherits 2026-12-02's "one source and one reader", so the phrase now asserts something the predecessor did not. | `One declaration, two readers:` and, in the same block, label the two edges `guard, at session_start` and `router, at route()`. |
| Major | 245-251 | `` `text` contains a live credential, key, token, or password value … `` / `` `criteria.true` = a usable secret appears `` | The classifier's actual input changes qualifier mid-argument: "live" in the question, "usable" in the criteria, neither defined. Since this string is the payload, an undefined predicate word is a defect a reader cannot fix. Also `sent to them` — "a third party" is singular. | `text contains a credential, private key, token, or password value that grants access and would be disclosed if text were sent to a third party.` and `criteria.true` = such a value appears; `criteria.false` = ordinary source, config, hashes, certificates, logs, or documentation. |
| Major | 262 | `any \| error, timeout, no model \| pass; one notify per session; log` | "no model" names no condition: no dispatched model, no classifier model, or no model in the catalog? All three are reachable and one of them is the fail-closed path, not the fail-open one. | `classifier model unresolvable` |
| Major | 268-271 | `This looks like secret material and the model in context is remote, so the content was not sent.` / `(route/auto moves there on its own)` | Two defects in agent-facing text. The branch that produces this text is "remote **or unknown**", so on the unknown path the message asserts something unverified. And the remedy it offers assumes the router, which §5a ships a phase later, so a phase-1 reader is told to do something that does not exist. | `This looks like secret material and the model that would receive it is remote or cannot be shown to be local, so the content was not sent. … To read it, switch to a local model with /model (or /route-pin local if this session runs route/auto), or ask the operator to supply the value.` |
| Major | 287, 186 | `localOnly = local providers, ordered with piSettings.defaultProvider first` / `baseUrl = piCfg.classifier.baseUrl` | Two identifiers appear nowhere else in the document or the predecessor: `piSettings` and `piCfg`. An implementer must guess whether these are pi APIs, Nix `let` names, or typos. | Name the source explicitly in prose: `ordered with the host's default provider first (settings.json, `defaultProvider`)`; for Nix, `piCfg` → the `pi` option set, as `config.pi` or whatever `default.nix` already binds, stated once. |
| Major | 289-295 | `if pinned == "remote" && !tainted -> declared default remote` / `if tainted -> first local candidate` / `else -> declared default remote` / `pick first candidate with resolvable credentials; if none, local; if still none, throw` | The if-chain is not a chain: `else` binds to the third test only, `tainted` is tested twice, and "pinned remote" and the final `else` produce the same result. The last line then says "if none, local", contradicting its own "resolvable credentials" precondition (a local candidate can also lack credentials). | Rewrite as mutually exclusive cases: `if pinned == "local" -> first local candidate`; `else if tainted -> first local candidate`; `else if pinned == "remote" -> declared default remote`; `else -> declared default remote`; then `within the chosen set, take the first candidate whose credentials resolve; if none resolve, take the first local candidate regardless and notify; if there is no local provider, throw — pi surfaces a throw as an error response.` |
| Major | 302-303 | `which is what makes `/route-pin` behave correctly across a `/tree` navigation` | "behave correctly" is an unspecified success criterion and "which is what makes" is a causal claim with no mechanism. | `so a pin set before a `/tree` navigation still applies after it.` |
| Major | 335, 27 | `an omission here is a silent removal on the next switch` / `the only refusal available is to revert a switch the operator already made` | Both use "switch" alone for different things (Nix switch, model switch). 2026-12-02 §3 states the rule explicitly: "**The document never uses 'switch' alone.**" The new document is the pair's first violation and the ambiguity is real in both sentences. | `on the next Nix switch` / `revert a model switch the operator already made`. |
| Major | 352 | `withhold fires on a local provider \| cannot happen; the local branch passes content through` | A failure-handling row for a state the actions table already makes unreachable. It gives an operator a row to reason about that carries no decision. | `DROP` — the actions table (line 257) already states "local \| secret \| content passes". |
| Major | 355 | `Only this extension replaces content today; asserted in the harness` | Points at evidence that does not exist: §10's ten assertions contain no assertion about a second replacing extension. Either the assertion is missing or the claim is unreviewed. | Add assertion 11: `a second tool_result handler returning { content } wins, and the harness pins which handler is last`; or change to `not asserted; §10 assertion 11 should cover it`. |
| Major | 385, 387-415 | `Marked **accepted**, **mitigated**, or **deferred**, as in 2026-12-02.` then `**Open** — §12 item 1` (411), `**Mitigated** … **Accepted**` (400-402), no marker at all (412) | The section declares a three-value vocabulary and then uses a fourth, doubles one marker on one limit, and leaves its umbrella bullet unmarked. A reader scanning for unaccepted risk cannot trust the labels. | Either extend the vocabulary to four and define each (`accepted`, `mitigated`, `deferred`, `open — tracked in §12`), or change bullet 5 to `**Deferred** to §12 item 1`; split bullet 3 into "mitigated (what reduces it)" and "accepted (what remains)"; mark bullet 6 `**Accepted**, unchanged from 2026-12-02`. |
| Major | 401 | `the escape hatch is `/route-pin local`, which is one keystroke and does not require a restart` | `/route-pin local` is a typed command, not a keystroke. The claim understates the action's cost in the one place a reader is deciding whether a false positive is tolerable. | `the escape hatch is `/route-pin local`, one command and no restart.` |
| Major | 407-411 | `a live `settings.json` whitelisting` … `The router therefore enforces the *live* list, not the declared one.` | "whitelisting" is the only use of that term in the pair; everywhere else it is `enabledModels`, "allowlist", "declared". Term drift on the exact set that Blocker 2 is about. Also see Blocker 2: this sentence is the contradiction, not a footnote to it. | `listing` + collapse into the single `router allowlist` term. |
| Major | 242-243, 390-392 | `Every hit is logged with the signal that fired, so a miss is auditable as "the prefilter never saw it" rather than "the classifier said no".` | The mechanism does not support the claim: if only hits are logged, a prefilter miss writes no line, so a miss is precisely the case the log cannot show. The §9 bullet repeats the same unsupported inference ("so a miss is attributable to a stage rather than mysterious"). | `Every hit is logged with the signal that fired and every adjudication with its probability, so a result that was adjudicated is distinguishable from one the prefilter never matched; a prefilter miss leaves no log line, which is why the signal table stays wide.` |
| Major | 418-419 | `Extend `scripts/pi-secret-guard-tests.mjs`, which already carries the lesson that a broken named import is *not* reported as a load error.` | "carries the lesson" is metaphorical and states a fact where a rationale is needed; the consequence (a load smoke test is required, and 2026-12-02 §12 item 4 asks for one in CI) is dropped. | `Extend `scripts/pi-secret-guard-tests.mjs`, which already demonstrates that a broken named import is not reported as a load error — so a load smoke test is required, and 2026-12-02 §12 item 4 asks for one in CI.` |
| Major | 421 | `Probes, run before the implementation is trusted:` | Agentless passive: who runs them, on which host, and what "trusted" gates are all missing, in the section that is supposed to be executable. | `Probes the operator runs before the implementation is trusted:` |
| Major | 430 | `classify round-trip from each host class (LAN, mesh, public internet)` | "host class" is used once and defined nowhere; LAN/mesh/public internet are network positions, not host classes, so the label contradicts its own examples. | `classify round-trip from each network position (LAN, mesh, public internet)` |
| Major | 434 | `byte-identical behaviour to 2026-12-02, one notify` | Behaviour is not bytes; the phrase overstates an assertion that is otherwise the strongest in the list. | `identical behaviour to 2026-12-02, one notify` |
| Major | 110-111 | `Precedent exists: `providerIsLocal` and `taintFromTranscript` are already exported` vs `The guard asks `isLocalProvider(ctx.model?.provider)` in four places` | Two names for one function in adjacent rows. One of them is wrong, and a copy editor cannot tell which; the implementer will pick the one they read first. | Verify against `sops-routing-guard.ts` and use that identifier in both rows (`isLocalProvider` in decision 5 and decision 4), or state that `providerIsLocal` is the export and `isLocalProvider` the call. |
| Major | 91-95 | `**jevos-v5 accuracy, as published.**` … `the release notes call out negatively-phrased questions as a known weak spot` | The numbers and the "release notes" are unverifiable from here: no source path, URL, or date, in a document that cites `default.nix:117`, `default.nix:305`, `default.nix:727` and pi's docs by name. Decision 9 rests on these figures. | Add the source inline: `(jevos-v5 release notes, <url or path>, read 2026-12-10)`, and keep `as published` as the hedge it already is. |

### Nit

| SEVERITY | Location | Quoted text | Problem | Replacement |
|---|---|---|---|---|
| Nit | 32 | `And §12 open item 1 is still open:` | Sentence-initial "And", plus "open item … still open". | `§12 open item 1 is still outstanding:` |
| Nit | 107 | `tool_result` is where content enters, it fires once per piece of content, and a handler may replace it. | Comma splice in the table cell that carries the decision's whole justification. | `… content enters there; it fires once per piece of content; and a handler may replace it.` |
| Nit | 114 | `Operator's call, 2026-12-10.` / `would pin most sessions` / `front-run` | No actor and no record of who; "most sessions" is unmeasured speculation and matches "pinned to the local model" in §9 bullet 1 with different strength; "front-run" is finance jargon. | `Chosen by the operator, 2026-12-10 (recorded in §9 bullet 1).` / `would leave sessions pinned to the local model` / `would pre-empt the deferred complexity phase.` |
| Nit | 118 | `A router that flips per continuation costs more than it saves.` | Unmeasured comparative presented as a finding; "flips" colloquial. | `Switching on every continuation would discard the prompt cache each time.` |
| Nit | 168 | `nothing about operator muscle memory changes` | Idiom, and vague about what is actually unchanged. | `the operator's existing workflow is unchanged.` |
| Nit | 169-174 | `Both are in one spec because they share … and because shipping the router alone was rejected (§8).` with the same reason already given at 169-170 | The reason for the split/ordering is stated twice within five lines. | Keep 169-171, cut the duplicate clause from 173-174. |
| Nit | 216-218 | `emitted **only when `pi.classifier.enable`**.` … `which is a different failure from the intended "adjudication disabled"` | Clipped conditional (a bool used as an adverb); and "a different failure" is never named, so the reader cannot tell which failure the author is avoiding. | `emitted only when `pi.classifier.enable` is true` … `which fails differently from the intended "adjudication disabled": the router could select a classifier with no credentials.` |
| Nit | 220-221 | `The classifier must not be, and this needs a code change rather than care:` | Elliptical ("must not be [added to `enabledModels`]") and "rather than care" is an odd contrast — care is not the alternative mechanism, a filter is. | `The classifier must not be added to it, and that requires a filter in the derivation, not care: ` |
| Nit | 230 | `the unmatched-pattern startup warning the file's own comment warns about` | Cognate object ("warning … warns"), and "the file" has no antecedent within 8 lines (it is `default.nix`). | `the unmatched-pattern startup warning `default.nix:117`'s own comment describes.` |
| Nit | 233, 278, 312 vs 450-455 | `### 6.2 `extensions/secret-routing.ts`` vs `modules/home-manager/pi/extensions/secret-routing.ts` | Component headings use a shortened path while 6.1 and §11 use the full one; a reader greps twice. | Use the full path in all three headings, or state once that `extensions/` abbreviates `modules/home-manager/pi/extensions/`. |
| Nit | 268 | `[secret-guard] result withheld:` | The prefix names `sops-routing-guard.ts`, but this message is emitted by `secret-routing.ts`, whose own commands are `/route-*`. A reader debugging a withheld result will look in the wrong file. | `[secret-routing] result withheld:` (or state the prefix convention explicitly). |
| Nit | 274-276 | `**Never.** Never clear a taint (decision 3). Never adjudicate …` | The bold lead-in duplicates the word that begins every following sentence. | `**Three prohibitions.**` then the three sentences, or delete the lead-in. |
| Nit | 306 | `(selected, dispatched, tainted and why, pin, classifier reachability)` | §3 defines "selected model" and "dispatched model"; bare adjectives used as nouns break the term. | `(selected model, dispatched model, taint and its trigger, pin, classifier reachability)` |
| Nit | 329-330 | `so the two mechanisms do not fight; probe P5 asserts that` | Colloquial ("do not fight"), and §10 keeps probes and assertions as separate lists, so "probe … asserts" blurs the document's own vocabulary. | `so the two mechanisms do not interact; probe P5 checks that.` |
| Nit | 337 | `not from `./extensions/${n}` per file` | Ambiguous install form: the reader cannot tell whether the alternative is per-file installation or a per-file store path. | `rather than installing each file separately from `./extensions/${n}``. |
| Nit | 351 | `prefilter hit larger than `maxBytes`` | A hit is not larger than a byte cap; the content is. | `tool result containing a prefilter hit and larger than `maxBytes`` |
| Nit | 397-402 | `A false positive … blinds the agent mid-task.` … `names the way out` | "blinds" is figurative for a state the same bullet then describes precisely; "names the way out" is vague about which command. | `A false positive on a remote provider withholds a tool result the agent needs mid-task.` … `and by a placeholder that forbids retry and names `/model` and `/route-pin local`. |
| Nit | 403-406 | `A session on a plain model gets G3 and G4 …` | Third name for the same object: "unrouted session" (heading, G6), "plain model", "session on a plain model". | `An unrouted session — one whose selected model is not `route/auto` —` |
| Nit | 463 | `Either the operator re-saves the intended set and accepts drift as the feature` / `wearing a different hat` | "accepts drift as the feature" is ambiguous about what is a feature; second idiom already listed under Major. | `Either the operator re-saves the intended set and treats the live list as the policy, or …` |
| Nit | 466-467 | `a second key is easy but the footer is not empty` | Vague quantification: "not empty" does not tell the reader how crowded, so the open question cannot be answered. | `a second key is easy, but the footer already carries <n> entries.` |
| Nit | 470 | `the precedent for keeping one classify per turn` | Ambiguous scope: this design adjudicates once per prefilter hit, possibly many per turn, so the clause reads as a claim about this document. | `the precedent for a later phase that keeps one classify per turn.` |

### Verdict

Not ready, on prose grounds, for two reasons that are cheap to fix and expensive to leave:

1. **The cross-reference grammar does not survive the extension.** Two documents now share
   §7/§9/§12 and two decision tables. Every unqualified `§N` and `decision N` is a coin flip, and
   at least one (`decision 6`, line 26) resolves to the wrong target today. This is the defect a
   fresh implementer hits first.
2. **The policy set has four names and two contradictory statements** ("declared list" enforced vs
   "the live list, not the declared one"). This is the document's central mechanism, so the
   ambiguity is not cosmetic.

Beyond those, the register is solid: decision tables force explicit alternatives, limits are
labelled rather than hidden, and the numbers are hedged where the evidence is thin. The recurring
weaknesses are mechanical and fixable in one pass — six idioms standing in for claims, three
unmeasured performance figures, four agentless passives in the sections that must be executable
(§5a, §10), a marker vocabulary in §9 that grows a fourth value and abandons its own scheme, and
two undefined identifiers (`piSettings`, `piCfg`) plus one duplicated function name
(`providerIsLocal` / `isLocalProvider`) that will cost an implementer a compile cycle.

With Blockers 1-2 and the Major rows on lines 15-18, 46-53, 109, 216-218, 245-251, 262-295, 335,
352-355, 385-411 and 421-434 applied, the prose is ready. Nothing below Major blocks review.
