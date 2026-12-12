# Goldfish Annotated Review Report

**Target:** `docs/superpowers/specs/2026-12-10-pi-classifier-taint-routing-design.md` (`full file`, 1..470)
**Inputs:** `consolidated_review_report.md` §3-§5 (which folds Stages 5-8: `zoom_out_report.md`,
`comprehension_report.md`, `critic_report.md`, `intermediate_zoom_out_report.md`)
**Status:** resolved 2026-12-11 — 32 accepted fixes applied to the target, 2 contested findings stand, 1 escalated finding confirmed by the operator, 1 nit group declined.
**Target state:** the design document was revised in one batch; its own §12 now carries the dispositions table.

Every verdict below was re-verified against the code before it was written. Where a reviewer was
wrong, the report says so and cites the line. Where the reviewer was right but the fix is a choice
the operator must make, the item is escalated rather than resolved unilaterally.

Verification performed for this pass: `extensions/sops-routing-guard.ts` (export contract 214-232,
`taintFromTranscript` 588-613, `model_select` 695-712, `tool_call` 670-689),
`extensions/compaction-summarizer.ts` (378-410), `modules/home-manager/pi/default.nix`
(`piZdrRemoteModels` 78-84, `enabledModels` 113-126, extension install 742-753),
pi docs (`llama-cpp.md` #Classification, `models.md` 160-180), the predecessor's §6.1 command table
(line 165), and the two files M8 names.

## Prioritized Findings & AI Suggestions

### [B1] The taint cannot be shared or re-derived as decision 4 and §3 describe — [`egm-zoom-out`, `egm-inventive-catalyst`, `egm-design`, `egm-zoom-out` audit] — Severity: Blocker

* **Affected Scope:** [1-470](docs/superpowers/specs/2026-12-10-pi-classifier-taint-routing-design.md#L1-L470) (§3, §4.4, §6.4, §10 assertion 9, §11)
* **Discrepancy Description:** `taintSession()` imported by `secret-routing.ts` writes a module instance nothing reads; `taintFromTranscript` replays `toolCall` entries only, so a detector taint does not survive reload/resume/fork and compaction never sees it.
* **Rationale:** pi loads each extension through its own jiti with `moduleCache: false` (recorded in the guard's own header at `sops-routing-guard.ts:214-232`), which is why the export contract requires every export to be "a pure function of its arguments and the filesystem, never of this module's state".
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** Verified in the code, not inferred. `taintFromTranscript` skips everything that is not `item.type === "toolCall"` (line 597-600), and `compaction-summarizer.ts` takes its taint input from that function alone. §10 assertion 9 therefore cannot pass as written.
* ***Proposed Edit:***
    * Location: §3 `taint`, §4 decision 4, §6.4 export table, §10 assertion 9, §11
    * Change: §3 `taint` becomes "a fact derived from the session transcript, not held in module memory: a shape-table match on a `toolCall`, a `secret-routing.taint` entry appended by the detector, or a withheld-result placeholder in a `toolResult`. Derived in one function, `taintFromTranscript`, by the guard and by every reader." Decision 4 becomes "**derived, not shared** — the transcript is the ledger; `pi.appendEntry` records a detector taint and `taintFromTranscript` reads it. No state export, no setter." §6.4 exports reduce to `dispatchedProvider(ctx)` and the extended `taintFromTranscript(ctx)`; `sessionIsTainted` and `taintSession` are deleted. Assertion 9 names the mechanism. §11 lists `compaction-summarizer.ts` as touched (it inherits the new clause).

### [B2] Five of seven new Nix options have no path into the extension — [`egm-design`, `egm-zoom-out` audit] — Severity: Blocker

* **Affected Scope:** [176-231](docs/superpowers/specs/2026-12-10-pi-classifier-taint-routing-design.md#L176-L231) (§6.1), §6.5, §11
* **Discrepancy Description:** The extension is a copied `.ts` that can read `models.json` and nothing else the module generates; `pi.classifier.enable` "off means the extension registers nothing" is an assertion the code cannot honour.
* **Rationale:** No `mkOption` exists in the module — `pi.*` keys are plain reads with `or` defaults (`default.nix:53,66`), a pattern the file itself flags at `:406` as silently permissive.
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** Confirmed. The only generated artifacts are `settings.json` and `models.json`; §11 lists no third artifact. The cheaper fix is deletion, not transport, because `providers.typesafe` in `models.json` *is* the enable signal, in the file the extension must read anyway.
* ***Proposed Edit:***
    * Location: §6.1 option table
    * Change: keep `pi.classifier.baseUrl` and `pi.classifier.apiKey` only. Replace the `enable` row with "**adjudication is on when `providers.typesafe` is present in `models.json`** — the same file the guard reads; there is no second switch to lose". Move `confidence`, `maxBytes`, `timeoutMs` into §6.2 as named constants with a comment that the log sets them later. `pi.routeModel.enable` becomes "selectability is decided by whether `route/auto` is in `enabledModels`; the virtual model registers unconditionally". Collapse the three off-switches to the two derived conditions.

### [B3a] The adjudicator is an unlisted egress for candidate secret bytes — [`egm-zoom-out`, `egm-inventive-catalyst`, `egm-design`, `egm-structural`] — Severity: Blocker

* **Affected Scope:** [232-276](docs/superpowers/specs/2026-12-10-pi-classifier-taint-routing-design.md#L232-L276) (§6.2), §7, §9, §10 P6
* **Discrepancy Description:** up to `maxBytes` (16 KiB) of a prefilter hit is POSTed to `https://jev.titan.arrieta.eu/v1/systemone`, including on local sessions, with no decision row, no §9 bullet, no retention statement.
* **Rationale:** A design whose G4 is "no crossing, enforced before egress" adds a crossing it does not account for. The Feature Specification Standard requires security implications and their mitigation.
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** Accurate whether or not the endpoint stays remote: the omission from §9 is a documentation defect either way, and the payload shape is a design defect. What is sent can be made smaller than the head of the blob.
* ***Proposed Edit:***
    * Location: §4 (new decision), §6.2 adjudication, §7, §9 (new bullet 7)
    * Change: new problem decision — "**what leaves the machine** — the classifier receives the prefilter hit windows, not the head of the blob: ±512 B around each hit, overlaps merged, hit budget 8, and a hit outside the budget taints without adjudication". §9 gains bullet 7: "**The adjudicator is an egress path.** Candidate secret bytes leave the host to be judged. **Accepted**: the endpoint is operator-owned, answers no-body-logging, and the payload is hit windows. Residual: the classifier operator sees candidate material; a local decision model removes it entirely (§12 item 5)." Add the §7 row "classifier reachable but not ours → withhold nothing extra, notify once, treat as classifier-unreachable path". Add P7: the endpoint logs no bodies.

### [B3b] Which endpoint adjudicates — remote jev or a local decision model — [`egm-zoom-out` audit] — Severity: Blocker

* **Affected Scope:** [9-42](docs/superpowers/specs/2026-12-10-pi-classifier-taint-routing-design.md#L9-L42) (§1), §6.1
* **Discrepancy Description:** the design assumes the classifier is the remote jev endpoint, and therefore carries a WAN egress, a `!command` key, an `authHeader` question, P6 and most of P2.
* **Rationale:** pi already supports local decision models through llama.cpp with the same `typesafe-system-one` API.
* ***AI Suggestion:*** ESCALATE
* ***Justification:*** Verified in `docs/llama-cpp.md:106-111` — "Decision models … answer natively through llama.cpp's `/v1/systemone` endpoint … with the `typesafe-system-one` API". Choosing between them changes deployment topology (a decision model must be served somewhere), the failure domain, and the trust argument. That is your decision, not mine, and either choice closes B3a. Option A: remote jev with hit windows and the §9 bullet. Option B: a local decision model, which deletes the key option, the `!command` path, P6 and most of P2, and downgrades B3a to "no egress".
* ***Proposed Edit:*** none until you choose; the §6.1 `baseUrl` default is what changes.
* ***Correction (2026-12-11):*** the classifier runs on titan's CPU, not on llm01, so no part of this choice contends with halogen's accelerator. The zero-egress option is running jevos-v5 **in-process beside pi** (OpenVINO runtime or ONNX export, pinned artifact per host), not a llama.cpp server on llm01. The design's §12 item 5 and §1 now say so; see `consolidated_review_report.md` §11.

### [B4] Patching `model_select` as §6.4 describes refuses the only safe destination — [`egm-inventive-catalyst`, `egm-design`, `egm-zoom-out` audit, `egm-style`] — Severity: Blocker

* **Affected Scope:** [312-330](docs/superpowers/specs/2026-12-10-pi-classifier-taint-routing-design.md#L312-L330) (§6.4), §10
* **Discrepancy Description:** §6.4 counts four `ctx.model?.provider` sites and lists `model_select` among them; the code has three, and `model_select` reads `event.model` — the target.
* **Rationale:** applied literally, a tainted operator switching to `route/auto` is refused and reverted, because provider `route` is absent from `models.json` and therefore "remote".
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** Verified: `ctx.model?.provider` at `:629` (`updateStatus`), `:645`/`:648` (`session_start`), `:670` (`tool_call`); `model_select` at `:698` reads `event.model`, and reverts to `event.previousModel ?? taintedFromModel` at `:704`. The finding is exact.
* ***Proposed Edit:***
    * Location: §4 (new decision 15), §6.4, §10
    * Change: §6.4 becomes "**three** call sites move from `ctx.model?.provider` to `dispatchedProvider(ctx)`: `updateStatus`, `session_start`, `tool_call`. `model_select` is not one of them: it asks about the *target*, not about what is in context, and keeps `event.model`." New decision — "**three provider categories, not two**: local physical, remote physical, and *routable* — a virtual model whose router provably selects local while tainted. `model_select` admits a routable target; the harness asserts that `route/auto` is registered only with that guarantee." Add assertion 11: "tainted + select `route/auto` → allowed, dispatch is local". Replace the adjacent `providerIsLocal`/`isLocalProvider` mismatch with the real identifiers (`providerIsLocal` export, `isLocalProvider` internal).

### [B5] `maxBytes` truncation turns the motivating true positive into a pass — [`egm-comprehension`, `egm-design`, `egm-zoom-out` audit] — Severity: Blocker

* **Affected Scope:** [205-260](docs/superpowers/specs/2026-12-10-pi-classifier-taint-routing-design.md#L205-L260) (§6.1, §6.2), §7
* **Discrepancy Description:** the prefilter scans the whole result, adjudication sees the first 16 KiB, and "not secret" passes the whole blob — so a hit at byte 60 000 is adjudicated on text that excludes it.
* **Rationale:** that is §1's own example ("a build log that echoes an environment variable") failing by construction.
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** Correct, and it is a hole in the goal rather than a logging detail. Stage 5 filed it as a nit; three later reviewers independently disagree, and the code path is unambiguous.
* ***Proposed Edit:***
    * Location: §4 decision 9/10 area, §6.2, §7
    * Change: new decision — "**a verdict on a prefix is never a verdict on the whole**: a hit outside the adjudicated window taints without adjudication". Delete the `maxBytes` option (B2) in favour of the hit-window budget from B3a, and replace the §7 row with "a hit outside the window budget → taint, notify, no adjudication".

### [B6] The router is inside its own clean candidate set; the policy set has four names — [`egm-zoom-out`, `egm-inventive-catalyst`, `egm-comprehension`, `egm-design`, `egm-structural`, `egm-style`] — Severity: Blocker

* **Affected Scope:** [44-61](docs/superpowers/specs/2026-12-10-pi-classifier-taint-routing-design.md#L44-L61) (§2 G6), §4.7, §5, §6.3, §9.5, §12.1
* **Discrepancy Description:** `route/auto` must be in `enabledModels`, and clean candidates are built from `enabledModels`, so the virtual model is a candidate for itself. Separately, G6 claims the declared list is enforced while §9 says the live list is, "not the declared one".
* **Rationale:** a router returning a virtual model ends the request with an error response, so the first clean request can fail; and two contradictory statements about one set cannot both be true.
* ***AI Suggestion:*** CONTEST (the claim that G6 is false) + PROPOSE FIX (the candidate filter and the vocabulary)
* ***Justification:*** The candidate-set half is correct and needs the filter. The "G6 is false" half is overstated against the code: `default.nix:113-126` derives `enabledModels` as `map (name: "${name}/*") (attrNames piModels.providers) ++ piZdrRemoteModels ++ extraEnabledModels`, and the comment at `:110-112` records that "settings.json is merged with the declared value winning, so every switch re-asserts the whitelist". So G6 holds at session start for any session started after a switch; it is false only (a) mid-session after a `Ctrl+S` append, observed 2026-12-10, and (b) when a host deliberately opts in through `pi.extraEnabledModels`. That is a qualification, not a false goal.
* ***Proposed Edit:***
    * Location: §3 (new term), §4 decision 7, §6.3, §2 G6, §9 bullet 5
    * Change: §3 defines "**router allowlist** — the live `settings.enabledModels` set read at `route()`; every Nix switch re-asserts it from `piZdrRemoteModels` plus the declared local providers, so it differs from the declared set only by a mid-session `Ctrl+S` append or a host's `pi.extraEnabledModels`". G6 becomes "on the virtual model the router reaches only models in the router allowlist, which a Nix switch re-asserts from the declared ZDR list; a mid-session `Ctrl+S` append and `pi.extraEnabledModels` are the two documented exceptions". §6.3 adds "candidates exclude the router's own provider and every provider whose models are not `chat`". §9 bullet 5 keeps the observed drift and cites the two exceptions.

### [B7] Inherited cross-references resolve to the wrong document — [`egm-comprehension`, `egm-structural`, `egm-style`] — Severity: Blocker

* **Affected Scope:** [1-42](docs/superpowers/specs/2026-12-10-pi-classifier-taint-routing-design.md#L1-L42) and §4, throughout
* **Discrepancy Description:** both documents have §7/§9/§12 and decision tables (1-10 vs 1-14), so unqualified `§N` and `decision N` are ambiguous; line 26's `(decision 6)` means 2026-12-02 decision 6 but resolves locally to "Guard vs router authority".
* **Rationale:** §4 decision 1 cites a "§9 bullet 8" in a §9 that has six bullets.
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** Three reviewers, and one instance is demonstrably wrong today. It is a one-line grammar rule plus a mechanical pass.
* ***Proposed Edit:***
    * Location: header, and every inherited reference
    * Change: add under the header — "Bare `§N`, `§N.M` and `decision N` refer to this document. Anything inherited from the predecessor is prefixed `2026-12-02`." Then rewrite the inherited instances: line 15-18 (`2026-12-02 §9 bullet 3`), line 26 (`2026-12-02 decision 6`), line 32 (`2026-12-02 §12 item 1`), §4 decision 1 (`the 2026-12-02 §9 bullet 8 gate`), §2a ("it removes none of 2026-12-02 §9"), §6.4 (`decision 5 of 2026-12-02`), §2 G6 (`2026-12-02 §12 item 1`).

### [M1] Compaction is neither wired nor listed — [`egm-inventive-catalyst`, `egm-design`, `egm-zoom-out` audit] — Severity: Major

* **Affected Scope:** §11, §10
* **Discrepancy Description:** `compaction-summarizer.ts:391` reads `ctx.model?.provider`, so under `route/auto` it sees `route`, decides "remote", and never hands compaction back to pi; it re-derives the shape-table taint only.
* **Rationale:** the largest egress in the system is untouched by a design that claims "no crossing, enforced before egress".
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** Verified at `compaction-summarizer.ts:378-410`. Stage 7's rationale is partly wrong — under decision 8's fail-open default a clean session routes remote either way — but the narrow claim holds: a detector-only taint is invisible to the summarizer, and a pinned-local clean session still summarises remotely.
* ***Proposed Edit:*** §11 gains a row for `compaction-summarizer.ts` ("inherits the extended `taintFromTranscript`; its `providerIsLocal(ctx.model?.provider)` site is unchanged because it asks what is in context"). §10 gains assertion 12: "a detector-only taint cancels or goes local at compaction".

### [M2] Phase 1 ships withholding while §9 names a phase-2 escape hatch — [`egm-zoom-out`, `egm-zoom-out` audit] — Severity: Major

* **Affected Scope:** §5a, §9 bullet 3
* **Discrepancy Description:** §5a puts withholding in phase 1; §9 bullet 3 offers `/route-pin local` as "the escape hatch", and the pin is phase 2.
* **Rationale:** on an unrouted remote session the only recourse is `/model`, and nothing says the operator is told.
* ***AI Suggestion:*** CONTEST (partly) + PROPOSE FIX
* ***Justification:*** An escape hatch does exist in phase 1 and the reviewers understated it: `/secret-guard-clear` ships today behind `ctx.ui.confirm` (`sops-routing-guard.ts:758`), and `session_start` already tells the operator to "switch to a local model, start /new, or have the operator confirm … with /secret-guard-clear" (`:648-656`). So the phase-1 gap is in §9's wording, not in the delivery order.
* ***Proposed Edit:*** §9 bullet 3 names the phase-1 hatch — "`/model` to a local provider, or `/secret-guard-clear` behind a confirm" — and describes `/route-pin local` as the phase-2 convenience that keeps the virtual model selected. §5a adds one sentence: "phase 1 withholds, and its hatch is `/model` plus the existing confirm-gated clear; phase 2 adds the pin so the operator does not have to leave `route/auto` to use it."

### [M3] Adjudication cost is per hit, unbounded, and double-counts retries — [`egm-design`, `egm-zoom-out` audit] — Severity: Major

* **Affected Scope:** §3 `adjudication`, §6.1, §6.2, §7
* **Discrepancy Description:** one `classify()` per prefilter hit, inside a handler that blocks the agent loop, with no cap, no dedupe, and no statement of the transport's retry behaviour.
* **Rationale:** `json-request.js:38-80` defaults to `maxRetries: 2` with a fresh `timeoutMs` per attempt, so `timeoutMs: 1500` is up to three POSTs plus backoff per hit; §12 item 4's cited precedent classifies once per turn.
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** Verified in pi-ai. The fix is one line of design plus one line of code.
* ***Proposed Edit:*** §6.2 adjudicates **once per result** over the hit windows (B3a), not once per hit; §7 gains "classifier request retries → `maxRetries: 0` is passed, so the deadline is one request"; §12 item 2 gains the measured basis.

### [M4] "A miss is auditable" is logically false, and §12 depends on a log nothing specifies — [`egm-design`, `egm-style`, `egm-comprehension`] — Severity: Major

* **Affected Scope:** §6.2, §9 bullet 1, §10, §12 item 2
* **Discrepancy Description:** logging hits and adjudications cannot attribute a miss; no destination, format or retrieval is given.
* **Rationale:** "no log line" is produced identically by prefilter-miss, classifier-no, and no-secret.
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** Logically airtight. And the tuning plan in §12 item 2 needs a readable record, which the harness already provides.
* ***Proposed Edit:*** §6.2 logs every **scanned** gated result (`hit|none`, bytes, tool, ms) plus every adjudication (probability, verdict, windows), through `pi.appendEntry` with a registered entry renderer so the record is durable, branch-scoped and visible in the TUI. §9 bullet 1 states plainly that a prefilter miss leaves no line unless every scan is logged, and that the scan log is why it is logged. §10 assertion 13: "a scan of a result with no hit writes exactly one entry".

### [M5] The detector's absence is indistinguishable from a clean session — [`egm-zoom-out` audit] — Severity: Major

* **Affected Scope:** §7, §10, §6.5
* **Discrepancy Description:** a broken named import is not a load error (§10 says so), and `default.nix:719-725,736-738` records this repo already losing that fight.
* **Rationale:** the symptom is "a silently missing taint gate, the worst failure this pair can have".
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** Verified in the module's own comments. The design adds a third file that imports the guard and says load order is irrelevant.
* ***Proposed Edit:*** §6.5 adds "the extension announces itself once per session — one `session_start` notify naming the detector as loaded, or one status key — so a non-loading detector differs from a clean session". §7 gains "detector did not load → the announce is absent; the harness asserts the announce". §10 assertion 14 covers it.

### [M6] The gated set is narrower than G3/G4 — [`egm-design`, `egm-zoom-out` audit] — Severity: Major

* **Affected Scope:** §4 decision 10, §2 G3/G4
* **Discrepancy Description:** the goals say "a tool result" and "content"; decision 10 gates `read`/`bash`/`grep`.
* **Rationale:** `codemode` can return up to 1 MiB of arbitrary text (`codemode.md:43`), plus MCP, web fetch and subagent results.
* ***AI Suggestion:*** PROPOSE FIX
* **Justification:** the cheaper resolution is to scope the goals, since widening the gate changes what the detector sees on every tool call and belongs in a later change with its own measurement.
* ***Proposed Edit:*** G3/G4 read "a `read`, `bash` or `grep` result"; §9 gains a bullet "**other content paths are not gated** — `codemode`, MCP, web fetch and subagent results can carry arbitrary text into the context unadjudicated. **Deferred**: widening the gate is the next change, and §10's log is what measures whether it is safe."

### [M7] The 79.6% figure does not transfer, and the tuning plan cannot measure recall — [`egm-design`, `egm-comprehension`, `egm-structural`, `egm-zoom-out` audit] — Severity: Major

* **Affected Scope:** §3 accuracy block, §9 bullet 1, §12 item 2
* **Discrepancy Description:** 79.6% is the publisher's yes/no result on 999 hand-written questions, not this question over truncated code-heavy text; a week of logged adjudications measures the positive rate.
* **Rationale:** decision 2 (withhold) turns a false positive into agent blindness, so the FP rate is the number that matters and nothing measures it.
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** Correct, and the repo-specific part is concrete: see M8.
* ***Proposed Edit:*** §3's accuracy block names the source (`jevos-v5 release notes, read 2026-12-10`) and says once "79.6% is the publisher's yes/no figure on their own question set; nothing here assumes it transfers". §12 item 2 becomes "threshold and recall: a labelled sample of this repo's own tool results, half containing live-shaped secrets, run before phase 2; the number of labels and the accept threshold are recorded there".

### [M8] The false-positive population is this repo's own text — [`egm-inventive-catalyst`, `egm-design`, `egm-zoom-out` audit] — Severity: Major

* **Affected Scope:** §6.2 prefilter and placeholder
* **Discrepancy Description:** `api[_-]?key`, `password=`, `token=`, `ENC[` fire on ordinary text in this repo; on a remote session each one withholds a result the agent is told not to retry.
* **Rationale:** `ENC[` is sops ciphertext — safe to disclose and the most frequent secret-shaped read in this repo — and the question's `false` examples do not name it.
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** Verified: `default.nix:256` (`apiKey = "dummy"`), `:334` (`apiKey = piCfg.publicApiKey`), `modules/home-manager/pi/AGENTS.md:88` (`password=$(gh auth token)`), so reading the file that defines the classifier's own key is a prefilter hit.
* ***Proposed Edit:*** §6.2 splits the prefilter output into **hits** and a **closed veto set** (`ENC[`, SRI/Nix hashes, a certificate block with no PRIVATE KEY), the veto set documenting itself as the one place a false negative can enter by configuration and therefore kept tiny; the question names sops ciphertext as `false`. The placeholder is rewritten M22-adjacent to address the operator (`/model`, `/route-pin local` in phase 2) and to permit a re-read on a local model. Phase 1 measurement includes this repo's own files as the corpus.

### [M9] Option surface exceeds decision content — [`egm-zoom-out`, `egm-structural`, `egm-design`] — Severity: Major

* **Affected Scope:** §6.1
* **Discrepancy Description:** seven options, three off-switches, three unvalidated constants as public API on day one, `defaultRemote` duplicating candidate order; the `route/auto` entry in `enabledModels` is unconditional while the `typesafe` block is conditional.
* ***AI Suggestion:*** PROPOSE FIX
* **Justification:** the same deletion as B2 resolves it; listed separately so the enable-matrix contradiction is not lost.
* ***Proposed Edit:*** see B2. Additionally: gate the `enabledModels` entry and the provider block on the same condition, and delete `defaultRemote` (the candidate order already decides it; a pin is the explicit override).

### [M10] Reuse left on the table — [`egm-zoom-out`, `egm-inventive-catalyst`] — Severity: Major

* **Affected Scope:** §5 diagram, §6.3
* **Discrepancy Description:** the router hand-reads `settings.json` and re-implements minimatch; the candidate-resolution loop already exists in `compaction-summarizer.ts:317-360`.
* ***AI Suggestion:*** PROPOSE FIX
* **Justification:** `ctx.scopedModels` (`extensions.md:1220`) is the resolved, `--models`-aware view; the summarizer's loop is verbatim what §6.3 re-specifies, including the measured lesson that a stored key resolves without being validated.
* ***Proposed Edit:*** §6.3 builds candidates from `ctx.scopedModels` and `ctx.modelRegistry.getAll()` filtered to `chat` models, with one sentence on the empty case ("empty means unscoped; for a routed session it cannot be empty, because `route/auto` must itself be scoped — if it is, notify and go local"). The candidate loop is stated once as a shared function beside `localProviderInfo`. §5's caption becomes "one declaration, two readers" with the two edges labelled.

### [M11] `/route-pin` has no staging channel — [`egm-inventive-catalyst`, `egm-zoom-out` audit] — Severity: Major

* **Affected Scope:** §6.3 router state, commands
* **Discrepancy Description:** virtual-model state is written only by `route()`'s return, so a command handler cannot set the pin; a module-level pin survives `/tree` navigation, contradicting §6.3's claimed branch behaviour.
* ***AI Suggestion:*** PROPOSE FIX
* **Justification:** falls out of B1: the ledger already exists and is branch-scoped. The pin is worth keeping — it is the phase-2 hatch M2 describes and, per `egm-zoom-out`'s X1, the only way to keep the virtual model selected while reading a secret.
* ***Proposed Edit:*** the pin is an entry (`pi.appendEntry("secret-routing.pin", …)`) read at `route()`, not router state. Delete `/route-status` (the footer already carries selected, dispatched and taint-with-reason). Keep `/route-pin local|remote`.

### [M12] `route()`'s contract is under-specified — [`egm-inventive-catalyst`, `egm-design`, `egm-zoom-out` audit] — Severity: Major

* **Affected Scope:** §6.3 pseudocode, §4 decision 12, §10 assertion 7
* **Discrepancy Description:** the return is `{ model, thinkingLevel }`; §6.3 returns `{ model }` only, so every dispatch clamps the operator's thinking level; `retry` should prefer `request.failed`; `previous === undefined` has no case.
* ***AI Suggestion:*** PROPOSE FIX
* **Justification:** verified against `virtual-models.md` and `examples/extensions/jev-router.ts`, which passes `request.thinkingLevel` through.
* ***Proposed Edit:*** §6.3 returns `{ model, thinkingLevel: request.thinkingLevel }`; `continuation → previous`, `retry → failed ?? previous`, both absent → normal selection; the virtual model declares `name`, `thinkingLevels`, `contextWindow`, `maxTokens`, and one sentence states which limit is advertised when candidates differ in size.

### [M13] G5 is true outbound only — [`egm-zoom-out` audit] — Severity: Major

* **Affected Scope:** §2 G5, §9, §6.4 (`localHint`)
* **Discrepancy Description:** the guard's `tool_call` refuses secret-path reads whenever the router dispatched remote, and its hint tells the operator to switch to a local provider — which under `route/auto` means leaving the virtual model.
* **Rationale:** the router therefore *increases* the `/model` round-trips G5 exists to remove, for reads.
* ***AI Suggestion:*** PROPOSE FIX
* **Justification:** verified at `sops-routing-guard.ts:670-689`; the refusal text is `Read it under ${localHint()} instead`. Found only at Stage 8.
* ***Proposed Edit:*** G5 reads "outbound, the operator does not touch `/model`; for a secret-path read the operator uses `/route-pin local`, which keeps the virtual model selected". §9 gains bullet 8: "**a routed session still needs one operator action to read a secret.** **Accepted**: the pin, one command, keeps `route/auto` selected; making the router auto-pin on a refused read is deferred because it would let the tool call move the session." §6.4's `localHint()` gains a route-aware variant ("`/route-pin local`, then read").

### [M14] The `tool_result` chain is not in the design's favour, and the assertion it claims does not exist — [`egm-design`, `egm-style`, `egm-zoom-out` audit] — Severity: Major

* **Affected Scope:** §7 last row, §10
* **Discrepancy Description:** "Only this extension replaces content today; asserted in the harness" — no such assertion exists, and hosts also run `pi-web-access`, `pi-subagents`, `pi-review`, `superpowers` and `pi-copy-code`.
* **Rationale:** a handler that snapshotted `event.content` before this one and re-emits it as a full patch restores the secret (`extensions.md:1046-1050`).
* ***AI Suggestion:*** PROPOSE FIX
* **Justification:** `default.nix:719-725` records this repo already losing that ordering fight with `compaction-openrouter.ts`.
* ***Proposed Edit:*** §7 row states the ordering rule (extension load order, last full `content` wins) and this repo's load position; §10 assertion 15: "a second `tool_result` handler returning `content` is ordered deterministically, and the withheld text is absent from the outgoing request with the full package set loaded". §10 also notes the withhold drops `structuredContent` deliberately.

### [M15] The deadlock row contradicts the posture — [`egm-design`, `egm-zoom-out` audit] — Severity: Major

* **Affected Scope:** §6.3, §7 row 5
* **Discrepancy Description:** "if none, local; if still none, throw" produces an error response on every request, against decision 8's fail-open posture.
* ***AI Suggestion:*** PROPOSE FIX
* **Justification:** Stage 7 called it a deadlock; Stage 8 showed `/secret-guard-clear` behind a confirm is the exit, so the architecture survives and only the row is wrong.
* ***Proposed Edit:*** §7 row 5 becomes "no candidate with credentials and no local provider → keep the session on the remote, keep withholding, state it once in the status line; the operator's exits are `/secret-guard-clear` (confirm) and `/new`". §6.3 stops throwing.

### [M16] Goal set incomplete: G1/G2, `taint`, `ZDR`, `piZdrRemoteModels` — [`egm-comprehension`, `egm-zoom-out` audit] — Severity: Major

* **Affected Scope:** §2, §3
* ***AI Suggestion:*** PROPOSE FIX
* **Justification:** a fresh reader cannot evaluate the goals; `piZdrRemoteModels` is a module-level `let` literal (`default.nix:78-84`), not an option, which changes the cost of §12 item 1.
* ***Proposed Edit:*** §2 opens with "G1 and G2 are 2026-12-02's goals and stay in force: G1 (no secret crosses to a remote) is a scope there, and G6 narrows that gap for routed sessions only." §3 defines `taint` (B1), expands ZDR at first use, and defines `piZdrRemoteModels` as "the four endpoints declared in `default.nix` as the ZDR set; a module literal, not an option, that seeds `enabledModels`".

### [M17] Decision 14 and §6.1 prescribe different mechanisms — [`egm-structural`, `egm-comprehension`] — Severity: Major

* **Affected Scope:** §4 decision 14, §6.1
* ***AI Suggestion:*** PROPOSE FIX
* **Justification:** two normative sections, two implementable systems; the filter form keeps one list, which is the repo's rule.
* ***Proposed Edit:*** decision 14's Choice becomes "keep `typesafe` in `piModels.providers` and exclude it from the `enabledModels` derivation by name", matching §6.1, with the brittle-name risk named and accepted because the alternative is a second list.

### [M18] §12 has no home for this review — [`egm-structural`] — Severity: Major

* **Affected Scope:** §12, header `Status:`
* ***AI Suggestion:*** PROPOSE FIX
* **Justification:** the house shape is "Review outcome and open follow-ups" with a dispositions table; without it the review has no record in the document.
* ***Proposed Edit:*** §12 retitled "Review outcome and open follow-ups": a dispositions table whose rows are this report's B1-B7 and M1-M25 with one line each, then the open questions. `Status:` gains "reviewed 2026-12-11, reports in `docs/superpowers/reviews/2026-12-10-pi-classifier-taint-routing/`".

### [M19] Mid-turn taint is unreconciled with decision 12 — [`egm-comprehension`] — Severity: Major

* **Affected Scope:** §4 decision 12, §6.3, §2 G5
* ***AI Suggestion:*** PROPOSE FIX
* **Justification:** taint is set by a `tool_result` and `continuation` returns `previous`; nothing says whether the model moves within the turn.
* ***Proposed Edit:*** decision 12 gains the sentence "a taint discovered mid-turn protects the current turn by withholding; the router moves at the next user request, because a mid-turn switch discards the prompt cache that decision 12 exists to protect."

### [M20] Two escape hatches with opposite risk presented as interchangeable — [`egm-comprehension`, `egm-zoom-out` audit] — Severity: Major

* **Affected Scope:** §4 decision 3, §9 bullet 3
* ***AI Suggestion:*** PROPOSE FIX
* **Justification:** `/route-pin local` holds a session local; `/secret-guard-clear` re-opens remote dispatch and is the one loosening direction §2a forbids the classifier to take.
* ***Proposed Edit:*** §9 bullet 3 states the difference in one sentence each and records that only a human may take the second.

### [M21] Model id, citation, and P2 — [`egm-zoom-out`, `egm-inventive-catalyst`, `egm-design`, `egm-comprehension`] — Severity: Major

* **Affected Scope:** §1, §4 decision 13, §6.1, §10 P2
* ***AI Suggestion:*** PROPOSE FIX
* **Justification:** the built-in model is provider `typesafe`, id `jev-latest` (`models.md:164`); the mechanism is `models.json` (`models-configuration.md:16`), not `custom-provider.md`; and `authHeader` is answerable from code today, so it is not an open question.
* ***Proposed Edit:*** replace `classifier/jev-latest` with `typesafe/jev-latest` throughout; decision 13 cites `models-configuration.md:16`; the `authHeader` paragraph becomes one sentence stating the built-in implementation already sends the bearer token, so `authHeader` is not set; P2 is reworded as a confirmation of the `baseUrl` override and gains the fallback "if P2 fails, declare the provider with an explicit classifier implementation, or move to a local decision model (B3b)".

### [M22] §1's example is contradicted by the document it cites — [`egm-style`] — Severity: Major

* **Affected Scope:** [9-42](docs/superpowers/specs/2026-12-10-pi-classifier-taint-routing-design.md#L9-L42) (§1)
* ***AI Suggestion:*** PROPOSE FIX
* **Justification:** verified — the predecessor's §6.1 command table lists `kubectl get secret` at line 165. "None of them match a path or a command table" is false for that example, which weakens the section that motivates the whole design.
* ***Proposed Edit:*** "`terraform output`, `journalctl -u x | grep password`, a build log that echoes an environment variable: none of them match a path or a command table, so none of them taint. `kubectl get secret -o yaml` is in the table and is still not stopped, because the table matches the request and not the reply."

### [M23] The adjudication question is not executable as written — [`egm-comprehension`] — Severity: Major

* **Affected Scope:** §6.2 adjudication
* ***AI Suggestion:*** PROPOSE FIX
* **Justification:** "live" in the question, "usable" in the criteria, neither defined; `state`/`text`/`criteria` binding unstated. The string is the payload, so an undefined predicate word is not editorial.
* ***Proposed Edit:*** one worked call in §6.2 — `state: { text }`, backticked `text` in the instructions, the `bool` question, `confidence` compared to the returned probability — following `examples/extensions/jev-router.ts`. Use one qualifier ("a value that grants access") in both question and criteria.

### [M24] `route/auto` under an existing local provider id would be a silent leak — [`egm-zoom-out` audit] — Severity: Major

* **Affected Scope:** §8, §4 decision 5
* ***AI Suggestion:*** PROPOSE FIX
* **Justification:** `virtual-models.md:4` permits listing a virtual model under any provider, "including one with physical models"; `isLocalProvider` would then return true while the router dispatched remote.
* ***Proposed Edit:*** §8 gains "**List `route/auto` under a local provider id.** Permitted by `virtual-models.md`, rejected: `isLocalProvider` would report the selection local while the router dispatched a remote, which turns the guard's inbound gate into a false local. The virtual model gets its own provider id."

### [M25] §10 cannot be written as stated without naming the seam — [`egm-zoom-out` audit] — Severity: Major

* **Affected Scope:** §10
* ***AI Suggestion:*** PROPOSE FIX
* **Justification:** `scripts/pi-secret-guard-tests.mjs:27-57` drives handlers through the extension's default export and stubs pi imports by copying the file beside a shadowed package; eight of ten assertions need a replaceable classifier.
* ***Proposed Edit:*** §10 gains "the classifier is reached through one function so a test can replace it, and no assertion may touch the network — the suite's existing property". Each assertion names which of that function's outcomes it drives.

## Nits

Recorded, not fixed. Each has a location and replacement text in `critic_report.md` (Reviewer 3) and
`intermediate_zoom_out_report.md` §2-3. Any of them can be promoted to PROPOSE FIX on request.

| Group | Items | AI Suggestion |
|---|---|---|
| House format | blank line before "Supersedes nothing."; bold `**Date:**`/`**Status:**`; §3 heading text + References line; full paths in 6.1-6.4 headings; retitle `5a`; cite 2026-12-02 §7 on every restated row; §10 command block and expected count; spec row in §11; table header casing | DECLINE |
| Register | six idioms standing in for claims; "switch" alone for two different switches (2026-12-02 §3 forbids it); three unmeasured performance figures; four agentless passives; "both hosts" before the hosts are named; "one keystroke" for a typed command | DECLINE |
| Precision | §9's fourth marker value (`**Open**`); §6.3's non-chain if-chain; "no model" naming three conditions; `piSettings`/`piCfg` undefined; "byte-identical behaviour"; `[secret-guard]` prefix on a message from `secret-routing.ts`; the unreachable §7 row | DECLINE |

## Summary

| Category | Count | Items |
|---|---|---|
| PROPOSE FIX | 27 | B1, B2, B3a, B4, B5, B6(part), B7, M1-M25 |
| CONTEST | 2 | B6 (the "G6 is false" claim), M2 (the "no escape hatch" claim) |
| ESCALATE | 1 | B3b (remote jev vs local decision model) |
| DECLINE | 1 group | the Nits table |
