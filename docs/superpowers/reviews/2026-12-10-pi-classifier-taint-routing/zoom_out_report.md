# Stage 5 — Initial Zoom Out Review

Target: `docs/superpowers/specs/2026-12-10-pi-classifier-taint-routing-design.md`
Range: full file (1..470). GoldfishContext: none supplied.
Reviewers: `egm-zoom-out` (persona `agents/zoom_out.md`, standard `zoom-out-standard.md`);
`egm-inventive-catalyst` (persona `agents/inventive_catalyst.md`, Mode: REVIEW).

---

## Reviewer A — Zoom Out (Skeptical Architect)

**Verdict: does not pass.** Context (§0) is sufficient and §8 is unusually honest, but
three blockers are structural, and the document's centre of gravity has drifted from
"make the gate content-aware" to "build a routing subsystem with a remote classifier
in the loop" without the measurement that would justify either half.

### 0. Context sufficiency — pass

§1 states the gap (shape-based gate, notification-only `model_select`, open item 1),
§2/§2a bound it, §3 defines `selected`/`dispatched`/`taint`/`prefilter`/`adjudication`,
and the predecessor is named as required reading. A fresh reader can say what is being
built and why. Two goal statements are load-bearing and wrong (§4 M1, M2 below), but
that is accuracy, not insufficiency.

---

## Blockers

### B1 — Decision 4 is unimplementable: the exported taint setters cannot reach the guard's state

**Severity:** Blocker
**Scope:** §4 decision 4 (l.110–112), §6.4 export table (l.318–330), §10 assertion 9 (l.443)

Decision 4 says "the guard keeps it; the new extension imports setters and getters",
citing `providerIsLocal` and `taintFromTranscript` as precedent. Those two exports exist
*precisely because* module state cannot be shared, and the guard says so in its own
header: `dist/core/extensions/loader.js:508` creates jiti per extension load with
`moduleCache: false`, so each extension file gets its own module instances.
`sops-routing-guard.ts:229–245` documents the consequence and states the invariant in
terms:

> "Anything else exported here inherits the same rule: it must be a pure function of
> its arguments and the filesystem, never of this module's state."

`secret-routing.ts` importing `./sops-routing-guard.ts` therefore gets a *third*
instance (alongside the guard's own load and the summarizer's). `taintSession(reason)`
called from the detector mutates that instance; the guard extension's
`tool_call`/`model_select`/`updateStatus` read their own. `sessionIsTainted()` in the
router reads a flag the guard never sets, and the guard's gate never sees the detector's
taint. Assertion 9 ("resume, reload and fork still re-derive taint, now including
detector-caused taints") has no mechanism at all: a `let` in a non-guard instance is not
re-derivable from anything.

**Simpler shape, already recommended by the predecessor's own review:** make taint a
*derived* fact, not a shared one. The detector appends
`pi.appendEntry("secret-routing.taint", { reason, signal, p })` (`docs/extensions.md:1683`
— "Store state that survives restarts", branch-scoped, survives compaction and forks).
`taintFromTranscript` grows a second clause that reads those entries, and every consumer
— guard, router, summarizer — keeps calling a pure function, exactly as today. That
deletes decision 4, the two state exports, and the whole "two truths" worry that decision
4 raises in its own rationale. Precedent in the review record:
`docs/superpowers/evidence/2026-12-02-pi-secret-provider-routing-review.md` S2 —
"Accept as the right shape".

### B2 — The design introduces a new egress path for the very secrets it withholds, and never names it

**Severity:** Blocker
**Scope:** §1 (l.30–35 "self-hosted, costs nothing per call"), §3 `prefilter`/`adjudication`,
§6.2 adjudication (l.246–258), §7, §9 (no bullet)

The adjudication question is asked *about the tool result* ("`text` contains a live
credential…"), sent to `https://jev.titan.arrieta.eu/v1/systemone`, up to `maxBytes` =
16 KiB of the blob. So on every prefilter hit the design POSTs a candidate live credential
to a WAN endpoint — including on **local** sessions, where the action table (l.260) taints
and lets the content flow. There is no decision, no §9 bullet, no ZDR assessment of that
endpoint, and P6 admits it may be reached over "public internet". A design whose G4 is "no
crossing, enforced before egress" adds an outbound crossing it does not account for. This
is the one inversion a zoom-out pass must catch, and it is the strongest argument that the
classifier stage is not obviously worth its cost (M4).

**Minimum:** a decision row plus a §9 bullet stating what is sent, to whom, under what
retention assumption, and why sending a candidate secret to a classifier is safer than not
adjudicating it. **Better:** adjudicate locally (llama.cpp decision models are already
supported — `docs/llama-cpp.md:108–110` lists classifier models with the same
`typesafe-system-one` API), or ship the detector in log-only mode until B2 has an answer.

### B3 — The clean-path candidate rule can dispatch the router to itself

**Severity:** Blocker
**Scope:** §6.1 (l.220), §6.3 (l.286–296), decision 14

§6.1: "`route/auto` must be added to `enabledModels` or it is not selectable." §6.3: clean
candidates are `localOnly + (enabledModels minus local providers)`. `route` is a non-local
provider, so `route/auto` is *in its own candidate set*. `docs/virtual-models.md`: "If
`route()` … returns a virtual model … the request ends with an error response." With
`pi.routeModel.defaultRemote = ""` (the default) and "first allowlisted remote with
credentials" as the fallback, the first entry of the clean list is often the virtual model
itself. The same rule also admits any classifier provider that lands in `enabledModels`.

Decision 14 already paid for this reasoning on the `enabledModels` side; the candidate
filter needs the mirror image, and it belongs in the *decision table*, not left for the
implementer to notice: "the candidate set excludes the router's own provider and any
provider whose models are not `chat`."

---

## Majors

### M1 — G6 asserts enforcement the design's own §9 says is not delivered

**Severity:** Major · **Scope:** §2 G6 (l.54–57), decision 7, §9 bullet 5 (l.404–409),
§12 item 1, §10 assertion 6

G6: "on the virtual model a non-ZDR remote cannot be reached." Decision 7 routes from
`enabledModels`, which §9 bullet 5 documents as holding `opencode-go/glm-5.3-flash` and
`deepseek-v4.1-flash` — not in `piZdrRemoteModels`. So on a routed session a non-ZDR
remote *can* be reached, and assertion 6 tests the weaker property ("outside the
allowlist") rather than the goal. The predecessor handled exactly this collision by
demoting G1 to a scope (`2026-12-02 §2`, decision 4). Either G6 is restated as "the router
only reaches what `enabledModels` lists", or the router reads `piZdrRemoteModels` (rendered
where a `.ts` can see it) and drift becomes an error. Leaving both statements in the
document means the implementer builds one and the reviewer checks the other.

### M2 — Phase 1 ships withholding without the escape hatch §9 names for it

**Severity:** Major · **Scope:** §5a (l.162–175), §9 bullet 3 (l.398–403)

§9 bullet 3 mitigates the false-positive-blinding cost with "the escape hatch is
`/route-pin local`, which is one keystroke". `/route-pin` is phase 2. Phase 1 withholds on
remote providers with nothing but manual `/model` and `/secret-guard-clear` — and
`/secret-guard-clear` is documented in the guard as deliberately non-persistent and
requiring the operator to judge a false positive (§9 bullet 2 leans on it too). Either
phase 1 is log-only (no taint, no withhold — which is also what M4 needs), or `/route-pin`
moves into phase 1 and the phase split is redrawn along "classify vs. route" rather than
"tell vs. act".

### M3 — Adding `typesafe` to `piModels.providers` corrupts the *other* consumer of that list

**Severity:** Major · **Scope:** §6.1 (l.186–231), decision 14

"One list, one reader" is the repo's stated invariant, and `models.json`'s provider set
*is* the guard's definition of local (`sops-routing-guard.ts:229`,
`compaction-summarizer.ts:105–108`: "the set is every declared provider, unchanged").
Decision 14 patches only the `enabledModels` derivation. Nothing patches the reader.
Consequences: `localHint()` (`sops-routing-guard.ts:250–253`) can tell the operator to
"read it under typesafe instead" — a provider with no chat model; the router's `localOnly`
"safe" list, built on the same predicate, gains a WAN classifier endpoint; the
summarizer's candidate filter gains a provider whose models are not summarizers.

The fix is one predicate and it should be at the root component, not at each consumer: the
guard's reader returns *dispatchable chat providers*, filtering by model type, with a
comment saying a `models.json` provider is no longer synonymous with a chat endpoint. That
is cheaper than the current shape (filter the derivation here, hope nothing else reads it
there).

### M4 — The classifier stage has no measurement of what it adds, and the document knows it

**Severity:** Major · **Scope:** §1, §3 (`prefilter` = "the recall bottleneck"), §9 bullet 1,
§10, §12 item 2

The document names jev's accuracy four times and never measures the *pair*: prefilter-only
recall vs. prefilter+adjudication on this repo's real tool output, or the false-positive
rate that decision 2 turns into agent blindness. §12 item 2 will tune a threshold for a
stage whose marginal value is unproven, and §9 bullet 1 concedes the prefilter is the
bottleneck — so the classifier's entire contribution is "reordering precision inside the
set the prefilter already flagged". With B2 unresolved, the cost side of that trade is not
even fully enumerated.

Minimal, honest restructure: phase 1 = prefilter + adjudicate + **log only** (no taint, no
withhold), run a week, and let the same log answer "does it add recall", "what is the FP
rate", and "what threshold". That also removes the need to defend `0.8` ("a guess") now,
and makes M2 disappear.

### M5 — `/route-pin`, its session state, and its status command are speculative surface

**Severity:** Major · **Scope:** §6.3 router `state` (l.300–310), §9 bullet 3, §12 item 3

The pin exists to leave a session on the local half while the taint is stuck. Under
decision 3 taint is monotonic, so `pin: "local"` cannot be undone and `pin: "remote"` is
refused while tainted; the operator's real recourse is the command that already exists —
`/secret-guard-clear` behind `ctx.ui.confirm` (`sops-routing-guard.ts:758`) — plus `/model`.
Two commands, a persisted state slot, and an extra status key for a path the existing
confirm-gated clear already covers. Repo precedent is explicit about this class:
`pi.extraEnabledModels` and `pi.secretGuardLocalProviders` were struck in the predecessor's
review M13 as "machinery for a single-operator repo". Ship `route/auto` without
`pin`/`/route-status`, keep the state slot empty, and add pinning the day someone needs to
hold a session local *and* keep the virtual model selected — which is a different feature
than the one §9 bullet 3 names.

### M6 — Seven options, three off-switches, and a self-contradicting description

**Severity:** Major · **Scope:** §6.1 option table (l.200–214), §9 bullet 4 (l.400–403)

Off switches: `pi.classifier.enable = false`, `pi.classifier.apiKey = ""` ("disables
adjudication without disabling the router"), `pi.routeModel.enable = false` — three ways to
express one host capability, plus `pi.enable` above them. Constants nobody has validated
(`confidence = 0.8` "a guess", `maxBytes = 16384`, `timeoutMs = 1500`) are Nix options, i.e.
permanent public API, on day one. And the table says `pi.classifier.enable` off "means the
extension registers nothing", which cannot be true while the router lives in the same file
and `pi.routeModel.enable` is the router's own flag.

The repo has a settled precedent here (predecessor decision 9, "Configuration file: none"):
declaration lives in Nix only where Nix has a consumer. Keep `enable`, `baseUrl`, and the
key; move confidence/bytes/timeout into the extension as named constants with a comment
saying the log will set them. Consolidate the off switches to one boolean per shippable
half.

### M7 — `enabledModels` resolution is already implemented by pi

**Severity:** Major (reuse) · **Scope:** decision 7, §5 dataflow (l.145–160), §6.3

The document proposes the router "read" `enabledModels` and resolve it, and §9 bullet 5
builds a drift story on the reading. pi already resolves that setting against the catalogue
and hands the result to extensions: `ctx.scopedModels` (`docs/extensions.md:1220` — "resolved
at session start from the `--models` CLI flag and the `enabledModels` setting … minimatch on
`provider/modelId`"), and `pi.getSettings()` (`docs/extensions.md:2151`) for the raw
effective value. Using them deletes a settings-file reader, its path resolution (which would
otherwise be a second copy of the guard's `agentDir` rule), and the pattern-matching
semantics. Caveat worth one line in the doc: `ctx.scopedModels` is empty when no scoping is
configured, so "empty ⇒ everything is allowed" must be an explicit fail-closed branch, not
an accident.

### M8 — The router's two hardest pieces already exist in `compaction-summarizer.ts`

**Severity:** Major (reuse) · **Scope:** §6.3 candidate resolution, `direct` handling

"Pick first candidate with resolvable credentials; if none, local; if none, throw" is
implemented at `compaction-summarizer.ts:241–329`: `getAll()` filtered by the declared
provider set, `find` against the catalogue, `getApiKeyAndHeaders` per candidate, and a
failure tally instead of a silent fallback — including the measured lesson that
`getApiKeyAndHeaders` does not validate the key. And "tainted ⇒ local for `direct`" is that
file's entire TAINT RULE, which the design concedes ("matching what
`compaction-summarizer.ts` already re-derives for itself") without saying which of the two
arbitrates when both act on the same compaction. One of them must be stated as
authoritative, or the summarizer's local loop becomes the router's caller — otherwise there
are three components deciding "where may this go" (guard, router, summarizer) and the
drift is exactly what the repo's one-list rule exists to prevent. Extracting the
candidate-resolution loop into the guard (beside `localProviderInfo`) and having both
consume it is the smaller total surface.

### M9 — §6.2's signal list violates the documentation convention the predecessor set

**Severity:** Major (altitude) · **Scope:** §6.2 prefilter (l.237–256)

The predecessor states the rule and the reason (`2026-12-02 §6.1`): "Two regex tables drive
the gate; they are normative in the source and **not reproduced here**, because a second
copy of a pattern list is a drift generator rather than documentation." §6.2 then
reproduces thirteen literal signals plus "a Shannon-entropy window". Two consequences: a
second copy that will disagree with the code the first time someone widens a pattern, and
an altitude drop from "what the prefilter is for" (recall stage, wide on purpose, every hit
logged with its signal) to the token level. State the classes and the invariant — wide,
deterministic, logged per signal, sub-millisecond — and leave the literals in the file.

---

## Nits

- **N1 — Wrong mechanism, §6.5 (l.334–336).** "The pruner deletes anything not listed, so an
  omission here is a silent removal." The activation only *reports* undeclared extensions
  (`default.nix:995–1013`, `echo … undeclared pi extension`); what actually removes the file
  is `home.file` no longer declaring the link (`default.nix:782–794`). Same correction is
  owed to the predecessor's §3 term `pruner`. The operational conclusion ("add it to
  `piExtensionNames`") is right; the reason is not.
- **N2 — `pi.classifier.apiKey` duplicates an existing credential path.** `typesafe` is a
  built-in provider authenticated by `TYPESAFE_API_KEY` (`docs/models.md:164`), and this repo
  already has a `!command` precedent for exactly one such key (`pi.publicApiKey`,
  `default.nix:314–334`). Say why the existing path is insufficient before adding a second
  bespoke key option — or reuse the established one and delete the option.
- **N3 — Citation drift.** §6.5 cites `default.nix:727` for the sibling-import constraint
  (the note is at 742–752 and 786–788); §6.1 cites `default.nix:305` for the "never in Nix"
  rule (314–315). The `default.nix:117` citation is correct.
- **N4 — `route()` must return a thinking level.** §6.3 returns `{ model }` only;
  `docs/virtual-models.md` defines the return as `{ model, thinkingLevel }` and pi clamps it
  to the returned model, and `examples/extensions/jev-router.ts:42` passes
  `request.thinkingLevel` through unconditionally. One line in the decision table, or every
  dispatch silently resets the operator's thinking level.
- **N5 — The placeholder is verbatim prose (l.264–276).** Same rationale as M9: copy in the
  source, not a second copy in the spec. Keep the *properties* (ends the attempt, forbids
  retry, names the way out) in the document.
- **N6 — §9 bullet 4 vs §6.1.** "The detector is not opt-in" versus `pi.classifier.enable`
  defaulting to `false`. True per *session*, false per *host*; say which.
- **N7 — Failure-table weeds.** `maxBytes` truncation semantics (adjudicate the prefix,
  withhold the whole blob) and the `{ pin?: "local" | "remote" }` shape are
  implementation-level rows in tables that should carry policy. The truncation case in
  particular is a *logging* decision, not a failure mode: state it as "a verdict on a prefix
  is never treated as a verdict on the whole".

---

## What to keep

Decision 3 (monotonic classifier) is the correct load-bearing constraint and is well
argued. Decision 5 (`dispatchedProvider`, "cannot happen before the first assistant
message") is verified against `session-format.md:99` and `docs/virtual-models.md`. Decision
13 is verified against `custom-provider.md:30–34`. Decision 12 (return `previous` on
continuation) matches the documented cache rule. §2a and §8 are honest and specific,
including the two-profile option — the strongest alternative is named and kept as a live
fallback, which is rarer than it should be. Non-goal "complexity-based selection reuses the
same router and state slot" keeps the design extensible without implementing the future.

---

## Recommended restructure

1. Make taint derivation-based (`pi.appendEntry` + an extended `taintFromTranscript`);
   delete decision 4 and the two state exports. **B1**
2. Decide the classifier's egress explicitly, or put the classifier behind a local model.
   **B2**
3. Filter the candidate set (exclude the router's own provider, non-`chat` providers) in the
   decision table, and migrate the local-provider predicate to "dispatchable chat providers"
   at the guard's reader. **B3, M3**
4. Restate G6 as a scope, or route from `piZdrRemoteModels`. **M1**
5. Phase 1 = prefilter + adjudicate + log-only until the log sets the threshold and answers
   "does this add recall". **M2, M4**
6. Drop `pin`/`/route-status`; use `ctx.scopedModels` and the summarizer's candidate loop.
   **M5, M7, M8**
7. One `enable` per shippable half; constants live in the code. **M6**

---

## Reviewer B — Inventive Catalyst (TRIZ, Mode: REVIEW)

Contradiction existence verified: **a false compromise is present**, and it is the one the
document states it is avoiding ("Duplicating the flag would create two truths", §4 decision 4).

| SEVERITY | Location | Problem | DISPOSITION |
|---|---|---|---|
| **Major — blocking** | §4 decision 4, §6.4 exports | The mechanism cannot deliver "one truth". `dist/core/extensions/loader.js:508-512` creates a jiti with `moduleCache: false` per load, so the guard file is re-evaluated for every import site; the guard's own `providerIsLocal` comment (`sops-routing-guard.ts:214-227`) records the consequence — pi "loads this file twice". `taintSession()` imported by `secret-routing.ts` therefore sets a private copy of `sessionTaintedWithSecrets`; the guard's `tool_call` (l.670), `model_select` (l.698), `session_start` (l.645) and `updateStatus` (l.629) read instance #1 and never see it. The router's `sessionIsTainted()` reads instance #3. Net effect: G5 dispatches remote on a session the guard would call tainted, and the guard blocks nothing the detector found. The `providerIsLocal`/`taintFromTranscript` exports are all *pure functions of arguments and the filesystem* precisely because of this; decision 4 breaks that stated contract. | **PROPOSE FIX** — delete the setter/getter pair; make the **session transcript** the ledger: `pi.appendEntry("secret-guard-taint", { reason, trigger })` on every taint, and derive at `session_start`/`route()` from `getEntries()`. No new file, no Nix-owned state, works across instances, and simultaneously fixes the front-run row below. Secondary liabilities: one session-file write per taint; branch-scope must be chosen explicitly (`getEntries` over-taints from abandoned `/tree` branches — the fail-closed direction, but it must be a stated decision, not an accident); one entry scan per `route()`; `/secret-guard-clear` stays live-only, so resume re-taints (unchanged contract, must be restated). |
| **Major — blocking** | §3 "taint… re-derived from the transcript on reload/resume/fork"; §10 assertion 9; §11 file table | Detector taints are not derivable by the existing derivation. `taintFromTranscript` (`sops-routing-guard.ts:588`) replays **tool-call inputs only** against the shape tables; a content-borne secret is by construction the class that matched no shape (§1, §9 bullet 1). So on `reload`/`resume`/`fork` a detector-tainted session comes back clean. On the *local* branch the real content passed through, so the secret is sitting in the transcript while the router, seeing "clean", dispatches a remote. §10 assertion 9 claims this works and names no mechanism. | **PROPOSE FIX** — extend the single derivation, do not add a second one: `taintFromTranscript` also scans (a) the ledger entries above, (b) `toolResult` content for the withheld placeholder (an exact string, cheap, self-marking). Then resume, fork, the gate and the summarizer all inherit it for free. Secondary liability: the replay now reads message content as well as `toolCall` args — the "prose that merely names a secret file must not taint" rule (predecessor §9, harness case) must be preserved by matching only placeholder-shaped results, not by running the prefilter on transcript content. |
| **Major — blocking** | §11 (omits `extensions/compaction-summarizer.ts`), §10 | Compaction is the largest egress in the system and the design does not touch it. `compaction-summarizer.ts:488` takes its only gate from `taintFromTranscript`, and for a "clean" session it tries `SUMMARIZERS` — OpenRouter then `opencode-go` (`:186`, `:421-431`) — *first*. A session tainted only by the detector is judged clean there, so the conversation holding the secret is summarized by a remote model. G4 is breached at compaction on every detector-only taint while §2 claims "no crossing, enforced before egress". | **PROPOSE FIX** — falls out of the row above once the derivation is single; add it to §11 and to §10 as an assertion ("a detector-only taint cancels or goes local at compaction"). Secondary liability: none new — the summarizer already has the cancel path and the 180 s per-candidate bound. |
| **Major** | §6.4 "Four call sites move from `ctx.model?.provider` to `dispatchedProvider(ctx)`: … `model_select` …" | Two defects in one line. (i) It is factually wrong about the code: `model_select` reads `event.model`/`next?.provider` (l.698), never `ctx.model?.provider` — the four-site count is three. (ii) Applied, the change inverts the gate. `model_select` asks "may the *target* receive this context"; under a virtual model the target is `route/auto`, whose provider is `route`, absent from `models.json`, so `isLocalProvider("route")` is `false`. A tainted operator switch to `route/auto` — the only safe destination, and the one that resolves G5 — would be **reverted to the remote physical model they just left**. Same defect in the taint-time capture at l.675: `taintedFromModel` becomes `{ provider: "route", id: "auto" }`, so the revert target is a virtual model the guard also calls remote, which re-enters `model_select` and either ping-pongs or refuses. This also breaks predecessor decision 6's revert-target contract. | **PROPOSE FIX** — three categories, not two: *local physical*, *remote physical*, *routable* (a virtual model whose router provably selects local-when-tainted — a fact that lives in the same file and must be asserted at registration, not assumed). `model_select` keeps `event.model` and admits *routable*; `dispatchedProvider` is used only where the question is about what is *in context* (`tool_call`, `updateStatus`, the `session_start` warning). `taintedFromModel` stores the selection, revert validates that the target is local-or-routable. Secondary liabilities: the guard grows a second concept (it currently has one predicate), and "routable" is an assertion about another extension — the harness must fail if `route/auto` is registered without the tainted-local guarantee. |
| **Major** | §4 decision 9 back-channels into §6.2, §7, §9; not in §9 | The adjudicator is a new egress path and is never named as one. Tool-result content the prefilter flagged as *possibly secret* is POSTed to `https://jev.titan.arrieta.eu` before any decision about whether it may leave the machine. The guard's own trust boundary is "declared in `models.json` = local", so `typesafe` is *local* by that definition while jev is a public OVH host, not this machine — the same physical exposure the design accepts for halogen, but here it happens on the *suspicious* content and no requirement says jev must not persist request bodies. §2a says "the classifier is not a security boundary"; it does not say "the classifier is an outbound channel for candidate secrets". | **PROPOSE FIX** — (a) add it to §9 as **accepted**, named; (b) shrink the payload — send the prefilter **hit windows**, not the head-truncated blob (this is also the fix for the `maxBytes` row); (c) a P-probe that jev logs no bodies. Secondary liabilities of (b): a 79 % bool classifier sees a fragment instead of surrounding structure, so windows must be generous (±512 B, overlaps merged) and the fallback on "no window fits budget" is taint, not pass. |
| **Major** | §6.3 `/route-pin`, §7 | `pi.routeModel.enable = true` with `pi.classifier.apiKey = ""` yields "adjudication disabled, router still works" (§7). That is exactly the **"router only"** configuration §8 rejects as unsafe — "automation turns an existing gap into a live one" — reachable by two option values a host can set independently. A stated safety argument that the surface can violate is a compromise accepted in the wrong direction. | **PROPOSE FIX** — invert the dependency: `route/auto` is registered only when adjudication is live; if `routeModel.enable` is set without a classifier, register nothing and notify once (the `enabledModels` entry stays, matching one model in the picker that is absent — the `unmatched pattern` warning the file already warns about is the alternative and is worse). Secondary liability: a future cost-only router cannot be enabled without a jev key; that is §8's own preference, so it should be encoded, not left to operators. |
| **Major** | §6.2 placeholder text, §9 bullet 3 | The withhold is treated as a permanent loss when the design's own mechanism makes it a deferral. After withholding, the session is tainted, so the router and `/route-pin local` both move it to a local model — where re-running the command is correct and safe — yet the placeholder says "Do not retry this command and do not re-run it with a different spelling", and §9 bullet 3 offers `/route-pin local` as "the escape hatch" while nothing says how the content is recovered. On a false positive the operator pays the whole tool call. | **PROPOSE FIX** — the honest minimum is one line: "do not retry **on this model**; once the session is on a local model, re-run it." If P4 shows the original is still in the session store, the stronger form is cheap: hold the result keyed by `toolCallId` and re-inject on the first request dispatched locally (bounded to the session, dropped on switch to any remote). Secondary liabilities of the stronger form: a second code path that must be strictly post-local-dispatch or it re-opens the leak, and it makes the withhold attributable to the wrong turn in the transcript (the tool call shows a placeholder, the content arrives later) — P4 must pin where the original lives before either is chosen. |
| **Major** | §6.2 prefilter signal list | `ENC[` is in the hit list. Sops ciphertext is the one secret-shaped class in this repo that is *safe to disclose* and the most frequent secret-shaped read here (`secrets.yaml`, every `.sops.yaml` round-trip, every diff of a decrypted file). Two costs, and the second is severe: a WAN adjudication per read, or the classifier calls a large `ENC[AES256_GCM,…]` blob a secret and the agent is **blinded from its own encrypted file** under a remote provider. The question's `false` examples name certificates, hashes and docs — not ciphertext. | **PROPOSE FIX** — segment the prefilter output into **hits** and **vetoes**: `ENC[`, Nix/SRI hashes, and a certificate arm (PEM CERTIFICATE block with no PRIVATE KEY), plus the classifier question naming sops ciphertext as `false`. Secondary liabilities: a second table (the guard's own comment says a second pattern list is a drift generator — mitigate by keeping the veto set closed, tiny, and ciphertext-only); a wrong veto is a false-negative generator, which is the expensive direction, so nothing else may join that list without a measurement. |
| **Nit** | §6.2 `maxBytes`, §7 truncation row | Head truncation makes the recall bottleneck worse in the one case it was meant to bound: a hit after byte 16384 is adjudicated on a prefix that excludes it, and a "no" passes the whole (unadjudicated) tail. The design logs the truncation but does not say what it does with it. | **PROPOSE FIX** — fold into the hit-window row: adjudicate windows around hits; if the hit budget is exceeded, **taint** (monotonic, the cheap direction) instead of passing. Secondary liability: none beyond the window logic already required. |
| **Nit** | §4 decision 12 | On `retry` the field to return is `request.failed` (docs/virtual-models.md), not `previous`; `previous` is the latest **successful** response, which after a retry may be a different model than the one that failed. The pseudocode also has no outcome for `previous === undefined` (router threw last turn, or first request). | **PROPOSE FIX** — `continuation → request.previous`; `retry → request.failed ?? request.previous`; both absent → fall through to normal selection. Secondary liability: retrying on `failed` re-sends to a provider that just failed, which is why the docs allow switching — the `errorMessage`-aware switch is deferred complexity, correctly (§2a). |
| **Nit** | §6.3 `pi.registerVirtualModel({ provider: "route", id: "auto" })` | Under-specified against the harness: no `name`; no `thinkingLevels` (defaults to `["off"]`, so the operator silently loses level selection on the virtual model and `request.thinkingLevel` is dropped, which `jev-router.ts` passes through); no `contextWindow`/`maxTokens` (shown as unknown before the first response, and consulted for compaction); and `route()` must return a `thinkingLevel`. | **PROPOSE FIX** — declare all four, pass `request.thinkingLevel` through and let pi clamp it, exactly as `examples/extensions/jev-router.ts` does. Secondary liability: a declared `contextWindow` on the virtual model is a lie for the smaller local candidate — the doc should say which limit the router advertises, since compaction checks the limit of the model each request is *routed to*. |
| **Nit** | §5 diagram, §4 decision 7 | The router hand-reads `settings.json`. pi already exposes the resolved list: `ctx.scopedModels` ("resolved at session start from `--models` and the `enabledModels` setting, matched with minimatch … empty when no scoping is configured, meaning every available model is usable" — docs/extensions.md:1220). Hand-reading duplicates pi's matching semantics and, worse, sees mid-session `Ctrl+S` appends, which is precisely the drift §9 bullet 5 complains about. | **PROPOSE FIX** — candidates from `ctx.scopedModels`; drift becomes bounded to the session that saved the model, and there is still one declaration. **Watch the trap this creates**: empty scoped list means *everything is usable* in pi's semantics, so the router must treat empty as a loud failure (notify + local only), never as "all remotes allowed", or a fail-open-default design gets a second, silent fail-open. |
| **Nit** | §6.3 candidate selection | "pick first candidate with resolvable credentials" re-implements what `ctx.modelRegistry.getAvailable()` answers, and "resolvable" is weaker than it sounds — the predecessor already measured (§9, 2026-12-06) that a stored key resolves without being validated. | **PROPOSE FIX** — build candidates from `getAvailable()` and state explicitly that the check is *credential presence*, not liveness; the fall-through to local on the first failed call is what covers a dead key. Secondary liability: `getAvailable()` is a snapshot at `route()` time, one call per request. |
| **Nit** | §6.3 "Router `state` … which is what makes `/route-pin` behave correctly across a `/tree` navigation" | Router state is written **only** by `route()`'s return value; a command handler cannot set it. So `/route-pin` needs a staging channel, and a module-level one survives `/tree` navigation — contradicting the claimed property. A `/route-pin` issued before any request is also not yet in any state. | **PROPOSE FIX** — record the pin with `pi.appendEntry` and read it at `route()` (same mechanism as the taint ledger, so one concept serves both), or state that the pin is process-staged and not branch-scoped. Secondary liability: one more entry type to keep out of LLM context (it already is — custom entries do not participate). |
| **Nit** | §6.1, decision 13, probe P2 | The built-in classifier model is provider `typesafe`, id **`jev-latest`** (docs/models.md:164; `model-registry.d.ts` documents `findOfType("classifier", "typesafe", "jev-latest")`). `classifier/jev-latest` conflates the model *type* with the id, and P2 as written probes a model that does not exist. Decision 13 also cites `custom-provider.md` (the extension API) while the design uses `models.json`; the file form is documented at models-configuration.md:11/16 ("A built-in provider ID changes that provider"; `baseUrl` "Also applies to the provider's built-in models"), so the decision's **substance holds** — only the citation and the id are wrong. | **PROPOSE FIX** — fix the id and the citation; re-word P2 as "does overriding the built-in `typesafe` provider's `baseUrl` in `models.json` keep model `jev-latest` and its `typesafe-system-one` transport". Secondary liability: none (documentation only). |
| **Nit** | §7 last row | "Only this extension replaces content today" is asserted, not measured, and the withhold's integrity depends on load order against third-party `tool_result` handlers already installed (`pi-web-access`, `pi-copy-code`, `pi-secret-guard`). A handler that captured `event.content` before this one and returns it as a full patch restores the secret; docs/extensions.md:1046-1050 says partial patches are allowed but a returned `content` **replaces**. | **PROPOSE FIX** — assert on the payload, not on handler count: P4 should assert the secret's absence from the outgoing request (and, per the resume row, from the transcript) with the full package set loaded. Secondary liability: a slower, package-dependent harness fixture. |

### Genuine bounds I do not contest

Fail-open default (decision 8, operator's call, consequence recorded), the 79 % detector,
taint-per-process (predecessor §9 bullet 6), "the classifier is not a security boundary",
and the deferral of complexity tiering. These are invariants or accepted operator
preferences, not compromises the design could engineer away — attacking them would be
manufacturing transforms.

### TRIZ contradictions and principle-based resolutions

**C1 — Freshness of the verdict vs shareability of the truth.** Judging content where it
appears (in the detector's process, in memory) maximizes freshness and minimizes write cost,
and destroys the one thing the design's own decision 4 demands: one truth. The document pays
this cost silently because it mis-models the loader as a singleton; with `moduleCache: false`
there are N truths by construction, and the intermediates (`taintFromTranscript`, the
summarizer) all read the *other* truth.
*Principle 8 (Intermediary) with 2 (Extraction):* take the taint out of module memory and put
it in the session transcript — an existing, per-branch, durable record that every reader
already has a handle to. The derivation function becomes the single policy surface (shape
replay + ledger + placeholder), which is the same "one list" argument the predecessor used
to delete a generated artifact. *IFR:* taint is a property of the conversation, not of a
module instance; any component, in any process instance, including after a fork, answers "is
this session tainted, and why" from the same place.
*Secondary liabilities:* a write per taint; branch-scope semantics must be chosen (over-taint
from abandoned branches is the cheap direction and should be stated); a clear that does not
persist, so resume re-taints — already today's contract, but it now needs saying twice.

**C2 — Containment vs detection: to prevent an egress you must perform one.** The design's
purpose is to keep secret material off third-party contexts, and its central new mechanism
transmits *candidate* secret material to another machine before deciding. The contradiction
is real and the document has not noticed it, because jev is "self-hosted" and therefore falls
inside the already-trusted local set.
*Principle 3 (Preliminary Action) with 1 (Segmentation):* reduce the material that leaves —
adjudicate **hit windows**, not the head of the blob; and, if a stronger form is wanted later,
run the first stage on the machine that already holds the plaintext (a local halogen-backed
classifier) so the WAN classifier only ever sees pre-shortened fragments. *IFR:* the detector's
outbound payload is a few hundred bytes of context around a matched token, never the
born-secret blob.
*Secondary liabilities:* fragment-level judgement costs accuracy on a 48-79 %-class detector;
window arithmetic is new code with its own off-by-one failure mode (missed secret split across
a boundary), so overlapping windows and a "hit outside budget ⇒ taint" rule are mandatory,
not optional.

**C3 — Recall (wide prefilter) vs latency and cost (one network adjudication per hit).** The
prefilter is deliberately wide because it is the recall bottleneck; the classifier is per-hit
and network-bound. Widening recall directly buys latency on every tool result, and this repo's
transcripts are dense in the wide signals (base64, hashes, `token=`, `ENC[`).
*Principle 1 (Segmentation) with 3 (Preliminary Action) and 6 (Dynamics):* (i) split the
prefilter into hits and vetoes so ciphertext and hashes never reach the network; (ii) memoize
verdicts keyed by **content hash** — a repeat read of the same file is the common case in agent
work and currently pays twice, and a hash key makes the cache correct by construction (a
"secret" verdict is monotonic-safe, a "not secret" verdict cannot go stale); (iii) batch the
hits of one turn into one adjudication where the shape allows. *IFR:* the classifier is
consulted once per distinct piece of content per session, not once per tool call.
*Secondary liabilities:* a bounded LRU whose eviction policy is invisible to the operator;
batching loses per-item attribution unless the answer is per-item, which pushes back toward N
calls; the veto table is the one place a false negative can be introduced by configuration
rather than by heuristics, so it must stay closed.

**C4 — Enforcement (G6) vs a single declared list (no second artifact).** The document
resolves it by making the router read `enabledModels` at runtime, which yields a list pi
mutates — so the goal's "a non-ZDR remote cannot be reached" is false exactly where it
matters, and §9 bullet 5 admits it while §2 claims §12 item 1 closed.
*Principle 8 (Intermediary):* pi is already the intermediary that resolves the declared list —
`ctx.scopedModels` is the resolved, minimatch-applied, session-start view of `enabledModels`,
so the router does not have to read or re-implement the resolution. *IFR:* the router consumes
the same resolved list the picker does, at the granularity the session was started with, and
drift is bounded to the session that caused it.
*Secondary liabilities:* an empty `scopedModels` means "unscoped, everything usable" in pi's
semantics — inside a design whose default is fail-open, that is a silent widening, so the
router must map empty to local-only plus a notify; and enforcement is still not a boundary,
which §2's G6 wording must stop implying.

**The single transform that resolves the most.** C1's intermediary (the transcript as ledger)
collapses four of the blocking findings at once — cross-instance visibility, resume/fork
re-derivation, the summarizer's blind spot, and the `/route-pin` staging problem — and it does
so without adding a generated artifact, a state file, or a second derivation. It is the same
move the predecessor made twice (read `models.json` instead of a generated config; derive
`enabledModels` instead of copying it): one declaration, one reader, no second truth.
