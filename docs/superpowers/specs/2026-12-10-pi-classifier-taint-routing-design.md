# Classifier-Driven Taint Detection and Model Routing for pi

**Date:** 2026-12-10
**Updated:** 2026-12-12 — passes 2, 3 and 4; §12 records what each round changed.
**Status:** draft, reviewed in four rounds — reports in
`docs/superpowers/reviews/2026-12-10-pi-classifier-taint-routing/` (`round2/`, `round3/`
and `round4/` for the later passes)
**Implementation status:** phase 1 (the detector and the two-armed derivation) has landed
on this branch; phase 2 (the router, §6.3) has not. §5a and §11 carry the per-item status.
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
repository's own tracked files — about one file read in eight — and on that population
the operator's judgment is that every hit is a false positive, because committed content
here is disclosure-approved. That is a judgment, not a consequence of being committed.
The measurement is of **files**; the prefilter runs on **tool results**, and `bash` and
`grep` output is a different population with a different false-positive base rate and a
materially higher true-positive rate. So this number justifies *having* a classifier and
sets nothing else: the per-tool breakdown from phase 1's scan log (§2b) is what tunes
`CONFIDENCE`. §8 records the measurement and the rejected alternative. `https://jev.titan.arrieta.eu` runs
**jevos-v5** — a 17-layer OpenVINO INT8 classifier serving the TypeSafe System One
API (`POST /v1/systemone`: a `state` plus typed `bool`/`choice`/`score` questions,
returning probabilities, no generated text). It is self-hosted, costs nothing per
call, and answers in 28-130 ms of CPU per single-question call on **titan**
(measured 2026-12-10) — which is **not** what a client waits. The measured round trips are
recorded once in §10 P6 and cited from there, each with its host class named except the laptop
observation, which records its endpoint but not whether the route was the mesh or the public
internet; that figure is the number that decides `TIMEOUT_MS` (§9 bullet 13). It shares no accelerator with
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

- **G3 — content-aware taint.** A `read`, `bash` or `grep` result that the prefilter
  **flags** and the classifier **confirms** as secret taints the session, whether or not
  the command that produced it matched a table. The honest quantifier is "flagged and
  confirmed", not "actually contains": the prefilter is the recall bottleneck, so anything
  it misses is never adjudicated. A goal stated as "actually contains" cannot be falsified.
- **G4 — no crossing, enforced before egress.** On a remote provider, content the
  classifier identifies as secret in a gated tool result is withheld from the request
  that would have sent it. Not reported after the fact — prevented, for content that
  (a) trips the prefilter, (b) gets a `secret` verdict at or above `CONFIDENCE`, and
  (c) arrives while the adjudicator is reachable. §7 makes the whole gate a no-op when the
  adjudicator is unreachable, and decision 8 makes the default posture remote.
- **G5 — automatic selection, outbound.** On a virtual model, the operator does not
  touch `/model` to stay inside policy: taint moves the session to a self-hosted model
  by itself. Inbound — reading a secret path on a routed session — the operator uses
  `/route-pin local`, one command, which keeps `route/auto` selected.
- **G6 — the scope becomes enforced for routed sessions, and visibly.** On the virtual
  model the router never exceeds the session's resolved scope. That scope is the policy
  (operator, 2026-12-11), so `/scoped-models` or a `Ctrl+S` save during the session is not
  an exception to the goal — it is a policy change, made by the operator. What makes G6
  honest rather than merely worded is one `session_start` warning, specified in §6.4: the
  guard, which already reads `models.json` at `session_start`, compares the providers named
  by the session's resolved scope against `piZdrRemoteModels` and, when the scope names a
  remote that list does not, notifies once. That reuses an invariant this repo already
  asserts (`scripts/pi-secret-guard-tests.sh` checks the summarizer's remote candidates
  against the same list), and it is asserted (§10 assertion 33). §9 bullet 5 and §12 item 1
  are written against that warning.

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

## 2b. Acceptance criteria

Every constant in this design is provisional, so the phase gate is stated as numbers. Round
5 found that three of the five criteria below could not be computed from the log §6.2
specifies — `ms` is prefilter-only, no field distinguishes a timeout from an auth error, and
nothing records that a result was withheld — so **the log fields in the last column are part
of this design**, not an implementation detail, and the gate is unfalsifiable until they
ship.

**They ship as of 2026-12-12**, together with the reader that computes them:
`scripts/scan-log-report.mjs` reads the session JSONL (default `~/.pi/agent/sessions`), prints
all five criteria with their thresholds, and takes the false-positive verdicts back through
`--labels`, because that one is a human judgement about a secret verdict and no log can supply
it. An unlabelled sample is reported as **unmeasured, never as zero** — reading an unreviewed
sample as a pass would be the most expensive error the gate could make. `--gate` makes the exit
status mean the verdict, so the gate can be run rather than remembered, and it **fails closed**:
`unmeasured`, `insufficient sample` and `no data` each fail it, because a criterion nobody
measured is not a criterion that passed, and so does a malformed session line: a line that could
not be parsed may be the entry a criterion needed to see. `--allow-malformed` forgives that line
for a log that cannot be repaired, naming the file on stderr before evaluating the criteria; a
session file that could not be read is never forgiven, because an I/O failure is not a corrupted
log. Label keys are `"<session path>#<entry id>`, or a bare
entry id where ids do not collide — pi mints entry ids unique within a session, not across
sessions, so a bare-id map over a fleet-wide read can apply one verdict to two entries.

**Phase 1 is accepted when, over at least 20 sessions on the hosts that opt in:**

| Criterion | Threshold | Measured from (new fields marked **+**) |
|---|---|---|
| False-positive rate among secret verdicts | a labelled weekly sample of ≥ 20 **non-cached** `verdict: "secret"` adjudications is reviewed; **≤ 5% false positives** | **+** the dispatched provider on the adjudicate entry, plus the sampled verdicts. **The denominator changed 2026-12-13:** it was withheld results, but `willWithhold = secret && !local`, so a host whose dispatched provider is self-hosted — which is the case on the hosts that opt in today (both MacBooks and the titan workspace) — records zero withheld however many false positives it produces, and this row could never leave *unmeasured*. **Two corrections the same day.** (a) The cached-verdict exclusion is load-bearing: the verdict memo answers a re-read of the same bytes with the same verdict and no request, and the handler logs it anyway, so one file read four times was four `secret` entries and one judgement — 20 labels over 20 cached copies of one text satisfied the ≥ 20 sample and produced a verdict computed from n=1. Cached verdicts are now excluded here, as they already were from the timeout and latency rows. Identical content read in **separate** sessions still counts again — the memo is per session and no content digest is logged — so the sample is non-cached, not distinct content. (b) `withheld` is reported but is **not** a subset of this population, and a budget verdict is not a subset of `withheld` either: it carries the verdict string `budget exceeded` or `turn budget exceeded` (`outcome` is the handler's in-memory field and is never logged), and on a local dispatch it sets no `withheld` at all. It is counted beside this row as `budgetWithholds`, from the verdict string rather than from `withheld`, deliberately outside the classifier's false-positive rate, because it is a prefilter-volume decision no classifier judgement could explain. A clear-follows-withhold ratio is **not** this measure: one clear covers every prior withhold, and the design's recommended response — the pin — writes no clear, so an operator doing the right thing would score zero |
| Timeout rate | ≤ 1% of the hit-bearing results the classifier was asked about end in a timeout | **+** `cause: "timeout"` on the adjudicate entry, over results with ≥ 1 hit that reached a call. A budget verdict carries `hits` but returns before `classify()`, and a `no-model` entry never resolved a model, so neither can time out: including them let a budget-only log report `0.00% pass` over adjudications with no call behind them, and let one timeout beside 99 budget verdicts read as 1% under the 1% bar while the only call made had timed out (measured 2026-12-13). The fail-closed catch writes its own entry with `cause: "throw"` and is excluded too: `classify()` does not throw, so a throw is the detector failing around the call rather than a call observation, and counting it made a throw before a call look like one and a throw after a verdict count the same call twice. Today a timeout, a 5xx, an unresolvable model and a wrong-shaped answer all collapse into `unavailable`; the timeout/error split is a string match on the failure, not a measurement |
| Added latency | p95 of adjudicated results ≤ 1.0 s | **+** `adjudicateMs` + `queueMs` on the adjudicate entry. Prefilter `ms` is sub-millisecond and would pass this gate vacuously while the WAN round trip and the `MAX_CONCURRENT` queue wait go unrecorded |
| Credential signals discarded by a veto | **zero.** Any of the six named credential-shaped signals appearing in a veto's `suppressedSignals` fails the gate | **+** suppressed `hits` and `suppressedSignals` on the scan entry. **This replaced a rate 2026-12-13, twice over.** It began as "veto rate", which scored 16.67% on one no-op veto out of six results; it became suppressed-hits-over-signals-seen, and that was wrong too, because the unit is match *occurrences* and sops ciphertext is a dense pile of high-entropy runs — one read of this repo's own `secrets.yaml` records **117 suppressed matches**, so the ratio is dominated by content the veto was right to drop while a veto that discarded a real private key dilutes into a pass — one credential among those 117 matches is below 1% before any seen hit joins the denominator, under a 2% bar. Kind, not count, is the question: discarding `high-entropy` inside ciphertext is the veto doing its job; discarding `private-key`, `age-key`, `aws-key-id`, `github-token`, `slack-token` or `k3s-token` is the leak §9 bullet 18 accepts on the condition that it stays measurable. The per-result ratio and the match count are still printed, as context. A vetoed scan predating the `suppressed` field cannot be attributed and makes this row `no data`, which fails the gate; so does a read set with no signal-bearing result at all, because nothing to judge is `no data` rather than a pass — the same answer criteria 2 and 3 give an empty denominator. **The six names are the whole scope, and the exclusions are decisions:** `password-assignment`, `passwd`, `token-assignment`, `secret-assignment` and `api-key` are assignment- and prose-shaped (they fire on `token = ENC[...]` and on documentation about keys); `authorization-header` and `bearer-token` match prose as readily as a key; `ssh-public-key` carries no secret; and the `high-entropy` pseudo-signal fires on every sops ciphertext run. A veto that discards only those reports `pass` — the blind spot §9 bullet 18's "stays measurable" condition does not cover — and the test suite pins the exclusion list so a new writer signal has to be classified |
| Per-tool hit rate | recorded per tool and reported before `CONFIDENCE` is changed | `tool`, `hit` |

**The first row is expected to fail, and that is worth stating before phase 1 runs.** §1 and
§8 put the prefilter at 12.7% of ordinary repository content, on a population the operator
judges to be entirely false positives. A classifier at the published 79.6% on a population
that is ~100% negative withholds ≈ 0.127 × 0.204 ≈ **2.6% of reads, nearly all of them
wrong** — a false-positive share near 100%, not ≤ 5%, unless `CONFIDENCE = 0.8` buys far
more specificity than 79.6% implies. §3 and §9 bullet 25 both disclaim that figure's
transfer to this call shape, so the honest reading is that this criterion is a bet on
specificity nobody has measured. Sampling secret verdicts is what measures it — on a
self-hosted-model host there is nothing else to sample.

**A first measurement of the mechanism, 2026-12-12 (§6.2).** Three of nine clean fixtures scored
0.934–0.953, and sweeping `CONFIDENCE` from 0.5 to 0.9 changed none of them. The false positives
were an x509 certificate PEM, a file of credential *names* with no values, and documentation about
where to paste a key — i.e. the classifier fires on **text about** credentials, not on credential
**values**. That is the shape the ≤ 5% criterion will fail on, and it is not fixable by a threshold:
the levers are the criteria text, the prefilter's hit definition, or the window sent. The x509 case
contradicts `CLASSIFIER_CRITERIA.false`, which names "certificates" as a negative.

**Phase 2 (the router) is a decision, not a schedule.** Its gate is the scan log from a
host that has actually run phase 1, and it has a cancel branch:

- **Build it** if the log shows ≥ 1 session per week in which a result was withheld on a
  remote dispatch and the operator then switched model by hand inside the same session.
  That is G5's friction, and it is the only friction the router removes.
- **Cancel it** if that rate is below one per week. Then G5 and G6 are **dropped**, not
  deferred, and the manual path stays `/model` plus the confirm-gated `/secret-guard-clear`
  — §9 bullet 3's phase-1 hatch. `/route-pin local` is not available in this branch: it
  *is* the router, so citing it as the surviving path would be circular. The router
  converts a detector miss from latent into live (§8 "Router only", §9 bullet 1), so
  building it is not free.

Both branches are cheaper than building it on a schedule. **Neither branch runs without an
owner:** the rates above are `jq` over session JSONL with no script and no named person, and
§11 lists the reader as a deliverable so this gate does not quietly become uncollected.

## 3. Terms this document depends on

**selected model.** What the operator chose. `ctx.model`. Under a virtual model this
is the virtual model, whose provider is the router's own provider id and appears in
no `models.json`.

**dispatched model.** The physical model that actually answered. `session-format.md`:
the latest `model_select` entry is the selected model, "which may be a virtual
model; assistant messages then name the physical model that answered". Recovered as
**the later of the last `model_change` entry and the last assistant message** on the
branch: the assistant message alone says what answered, not what the operator has since
selected, and decision 5 explains why the guard needs the later of the two.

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
  summariser — a loosening direction the design does not allow.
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
  conservative arm finds a taint and **no routing entry of either kind postdates the shape
  match being healed** — that is, the last `secret-routing.taint` or `secret-routing.clear`
  entry on the branch is older than the shape match — one taint entry is appended with the
  derived reason and no `from`. That is what keeps G2 across the upgrade without a shape
  replay in the hot path. The condition is about **ordering**, not presence: a branch whose
  only routing entry is an old `clear` must still heal, or a single clear permanently
  disables healing and leaves that transcript carrying an unhealed shape match with no
  taint entry, and therefore ungated live readers on every later resume. A clear that
  postdates the shape match is what stops healing, and that is the anti-undo property the
  condition exists to preserve. Assertion 23 covers both cases.
  The guard writes a `secret-routing.taint` entry at the moment it taints, which is what
  makes a request-side taint visible to all three readers — today it only sets a module
  flag, and a flag the fold cannot see would re-open G2 the day the readers changed. At
  `session_start` the conservative arm's answer drives the notify (and the heal above),
  and nothing else — so a taint only the filesystem arm or an abandoned branch would
  produce is not a gate during the session. Recorded as an accepted limit in §9 bullet 14.

Both are pure functions of their inputs. `sessionTaint` is memoised **incrementally** on
`{leaf, index, lastId}` — the branch leaf, the index it resumed from, and the id of the last
entry folded — and folds only the entries after that point, re-walking the branch only when
the leaf changes. **This is the one canonical statement of the key**; §6.4 and §11 cite it
rather than restating it. Because the live fold reads only the three routing customTypes, a
new `toolCall` cannot change the answer, and a scan-log entry costs one skip rather than a
re-walk. The filesystem never enters the hot path: only the conservative replay reads the
disk, and it runs at `session_start` and once per compaction.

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

**Canonical terms for that one authority.** *the scope* names it; *the candidate list* names
what `route()` derives from it. "router allowlist", "the policy" and "the session's
resolved scope" all mean the first, and "candidate set" means the second. There is no fifth
name and no second authority.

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

**The published figure does not describe the call this design makes.** 79.6% is measured on
hand-written natural-language questions. The shipped call sends up to eight ±512 B byte
windows joined with `\n---\n` — truncated mid-token code and log fragments — under an
instruction-plus-`criteria` prompt, which is a different prompt shape as well as different
input. Neither transfer is measured. §12 item 2's labelled sample therefore answers two
questions, not one: whether the figure survives truncated, code-heavy input, and whether it
survives the `criteria` prompt form. Note also that the `false` criterion in §6.2 is worded
as a list of what the text *is* rather than as a negation of the question, because negative
phrasing is the model's own documented weak spot.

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
| 3 | Classifier's authority | **monotonic: it may add a taint, never clear one** | A false taint costs friction; a false clear is a leak. `/secret-guard-clear` was deliberately put behind a `ctx.ui.confirm` (issue #204 F3) so that the party judging a false positive is a human. A 79% classifier must not hold the only key to the dangerous direction. Two hatches, and they are not interchangeable: `/route-pin local` relaxes nothing and is the safe one; `/secret-guard-clear` is the one that loosens, which is why it is behind a human confirm and why the model is never offered it. **The clear now persists**: it writes a `secret-routing.clear` entry rather than clearing a flag, a deliberate change from 2026-12-02 where it was live-only. It has to persist because the router derives on every request — a clear that lived only in memory would be undone by the next request rather than by the next restart, which is not a hatch at all. The entry also carries SHA-256 fingerprints of the withheld content, so the detector can release only the operator-approved reads and rewrite their placeholders as retryable; other content remains guarded. |
| 4 | Where the taint lives | **the ledger is the truth; module state is a cache of it** | `pi.appendEntry` records a taint — from the detector *and* from the guard's own shape-table gate — and the operator's clear; the two arms of the derivation fold those entries. **The guard's live readers must consult the derivation, not a private flag.** `tool_call`, `updateStatus` and `model_select` re-derive from the branch once their memo watermark is behind the leaf, so a detector taint on a local session refuses the operator's next model switch to remote in the same session. That is G2, and a derivation nobody reads does not deliver it. The alternative was exporting setters and getters from the guard, and it cannot work: pi loads each extension through its own jiti with `moduleCache: false`, so an imported setter writes a copy nobody reads (2026-12-02 precedent: `providerIsLocal`, `taintFromTranscript` are pure functions for exactly that reason). Duplicating the flag leaves two copies of one fact; importing it leaves three — the transcript, the guard's module state, and the importer's copy. |
| 5 | How the guard sees through the virtual model | **`dispatchedProvider(ctx)` — the later of the last `model_change` and the last assistant message; else unknown** | The guard asks `providerIsLocal(ctx.model?.provider)` in three places. A virtual model's provider is the router's id, absent from `models.json`, so `providerIsLocal` returns false and **every secret read under the virtual model would be blocked as remote** — the router would be dead on arrival. Falling back to "unknown" on the first request is safe: a tool call cannot exist before the first assistant message — which establishes **non-emptiness, not currency**. An operator `/model` switch on a clean session leaves the last assistant message naming the *previous* provider, so reading the last assistant message alone would admit a gated read on a session already pointed at a remote model, taint after the content is in context, and send it on the next request. `tool_call` therefore resolves the dispatched provider as **the later of the last `model_change` entry and the last assistant message** — the rule §6.4 already uses for `session_start` — and assertion 25 pins it. This works only because the virtual model's provider is one the guard cannot mistake for local; see §8. |
| 6 | Guard vs router authority | **guard stays authoritative and must work without the router** | A virtual model is opt-in per session. If the router were the boundary, selecting a plain model would drop the policy, which is weaker than today. The router is a convenience layer; the guard is the gate. |
| 7 | Router candidate set when clean | **the session's resolved scope, intersected with chat models, minus the router; the scope is the policy** | `ctx.scopedModels` is the one list pi resolves, and §9 bullet 5 records how it can gain a remote. A declared list that disagreed with the session's scope would be a second authority, and the operator's decision of 2026-12-11 is that there is one. 2026-12-02 decision 2 removed a generated `config.json` for the same reason. |
| 8 | Default posture | **fail-open: remote unless tainted** | Operator's call, 2026-12-10. Fail-closed would pin most sessions to the local model and would front-run the deferred complexity phase. Consequence recorded in §9 bullet 1. |
| 9 | What the classifier is asked | **one `bool`, positively phrased, over hit windows** | `score` is 48.3% — unusable. `choice` is 73.5% and adds labels nothing here consumes. Negatives are a documented weak spot. Windows, not the blob, because the payload is candidate secret material (§9 bullet 7). |
| 10 | When the classifier runs | **only on prefilter hits, only on `read`/`bash`/`grep` results** | A WAN round trip per tool call is not affordable, and 2026-12-02 decision 8 already fixed the gated set. `kubectl`, `terraform` and `journalctl` all arrive through `bash`, so the scope does not need to widen today. Other content paths are recorded in §9 bullet 9. |
| 11 | Classifier unreachable | **behave exactly as 2026-12-02 specifies, with one notify per session** | Classifier failure must not make the gate weaker than it is today. One notify per session, not per call. One deliberate departure from 2026-12-02: the status line and that notify name each other (§9 bullet 20), so "remote" is never shown alone while the detector is not judging. |
| 12 | Router on `continuation`/`retry` | **continuation → `previous`; retry → `request.failed ?? previous`; neither → normal selection** | `virtual-models.md`: switching between turns loses the prompt cache. `previous` is the latest *successful* response, so on a retry it may not be the model that failed; `failed` is. A taint discovered mid-turn therefore protects the current turn by withholding and reaches the router at the next user request. The model does not move mid-turn: a switch would discard the prompt cache on the turn that just got expensive. |
| 13 | jev wiring | **override the built-in `typesafe` provider's `baseUrl` in `piModels`** | `models-configuration.md:16` — "A built-in provider ID changes that provider", and `baseUrl` "Also applies to the provider's built-in models", so the catalog entry and the `typesafe-system-one` implementation survive. Declaring a new provider with `type: "classifier"` requires supplying a `classifiers` implementation, and `typesafe-system-one` is not exported for reuse. Probe P2 confirms before implementation. If it fails: declare the provider with an explicit classifier implementation, or run the classifier in-process (§12 item 5). |
| 14 | The classifier must not join `enabledModels` | **keep it in `piModels.providers` and exclude it from the `enabledModels` derivation by name** | `enabledModels` is derived from `builtins.attrNames piModels.providers` (the `enabledModels` derivation in `default.nix`); a classifier provider yields a `provider/*` pattern matching no chat model, and an unmatched pattern is a startup warning. A second attribute set would be a second list, and the predecessor deleted a generated artifact rather than keep two. The name in the filter is hardcoded, so a provider rename must be copied into the derivation — accepted, and commented there. |
| 15 | Provider categories | **three, not two: local physical, remote physical, routable** | "Routable" is a virtual model whose router provably selects local while tainted. `model_select` asks about the *target*, not about what is in context, so it needs this third answer: without it, a tainted operator selecting `route/auto` — the only safe destination — is refused and reverted. At runtime the category is a hardcoded `provider/id` allowlist, not "any virtual model" (§6.4), and the harness refuses a virtual model that is not in it (assertion 18). |
| 16 | What leaves the machine | **hit windows, not the head of the blob** | ±512 B around each hit, overlaps merged, budget **8 hits per result** — the unit the code and assertion 12 test, counted *before* merging, so merged windows are necessarily ≤ the cap. Stating the cap in windows instead would give the opposite verdict for nine hits that merge into three windows. The adjudication payload is candidate secret material, so it is limited to the bytes the question needs. |
| 17 | A verdict on a prefix | **is never a verdict on the whole** | A hit outside the adjudicated window taints without adjudication. The alternative — adjudicate what fits and pass the rest — turns §1's build-log example into a pass by construction. |
| 18 | Adjudication count | **once per result, `maxRetries: 0`, memoised by `hash(windows ‖ served model ‖ prompt text ‖ CONFIDENCE)` in a bounded LRU** | The question is "does this result carry a secret", which is one question per result, not one per matched token. The transport retries twice by default, each attempt with a fresh timeout, so a timeout would bound one attempt and not the call; `maxRetries: 0` makes it bound the call. A cached "secret" verdict is monotonic-safe. A cached "not secret" verdict goes stale if the classifier changes underneath it, so the key carries the **served** model — the name echoed in the classify result, not the alias passed to `findOfType`, which is unchanged by a swap behind it — plus the instruction-and-criteria text and `CONFIDENCE` alongside the bytes: `jev-latest` is an alias, and a swap behind it must invalidate every verdict cached earlier in the session. Measured 2026-12-11: the same request returned `0.9075977819470679` on four calls across two networks — bit-identical **on that input**, which is one input, not a determinism result. INT8 OpenVINO across differing thread counts is where per-input variation would show, so determinism needs a probe over ≥ 50 varied inputs including one across a model swap. |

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
                     (empty -> refuse the dispatch; never a previous remote)
        clean    -> candidates = the router allowlist, chat providers only,
                    excluding the router's own provider
        continuation -> previous;  retry -> failed ?? previous
        direct   -> local when tainted
   ---------------------------------------------------------------------------
   guard (same policy, new predicate and new readers)
        tool_call -> dispatchedProvider(ctx)          // what actually answered
        updateStatus, session_start warning -> ctx.model   // where the NEXT request goes
            = later of last model_change and last assistant message (decision 5)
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

**Status on this branch, as of 2026-12-12: phase 1 has landed to spec.** `secret-routing.ts`
exists; the guard carries the two-armed derivation,
`dispatchedProvider`, the pin entry type, its reader and the footer that renders it — but
**nothing creates a pin in phase 1.** No code path appends `secret-routing.pin`, so the reader
(`sops-routing-guard.ts:829`) and the footer are inert until the command that writes one
ships. The distinction is not pedantry: `sops-routing-guard.ts:1028` already tells the
operator to "Run `/route-pin local`, then re-read it". That sentence is gated on
`ctx.model?.provider === ROUTER_PROVIDER` and so is unreachable while no router is
registered — but **phase 2 must ship `/route-pin` alongside the router**, or the first
withhold under `route/auto` points the operator at a command pi will not recognise. The only
command registered today is `/secret-guard-clear`. The `.sh` exports three extension
paths; and every harness seam §11 lists exists, including the fake `ctx.scopedModels` that was
the last one missing. Phase 2 has
not: no virtual model is registered and `route/auto` is not in `enabledModels`. Each §6
subsection says what is landed and what is pending.

**Landed, but not to the rule this document specifies.** Nothing outstanding as of
2026-12-12. Round 5 found four places where the specification was right and the implementation
was behind it; each was an edit to a shipped file plus the assertion that already described it,
and all four closed the same day:

| specified | shipped | assertions red until it lands |
|---|---|---|
| — | nothing outstanding | — |

**Closed 2026-12-12:**

- `dispatchedProvider` is now the later of the last `model_change` and the last assistant
  message (decision 5), including at the `tool_call` gate, and assertions 8, 25 and 26 are
  green — four of the six checks added for it fail against the previous body.
  A `model_change` naming the router's own provider resolves to unknown rather than falling
back to the older answer, because the router selects no physical model and the older answer
could call the session local while the router may dispatch remote.
- the one-time heal is an **ordering** test, with both bounds (§3, §6.4). Assertion 23 is
  green; the check that discriminates is "a clear that predates the shape match still heals",
  which the presence test fails.
- the verdict memo key carries the served classifier, the prompt text and `CONFIDENCE`
  (decision 18). Assertion 31 is green. One residual the mechanism cannot close, stated here
  rather than left for a reviewer to find: the memo is consulted **before** the call, so a
  mid-session alias repoint is caught on the first adjudication that is not a cache hit, not at
  the moment of the swap. The per-session clear at `session_start` bounds the window to one
  session, and a repoint delivered by `nixos-rebuild switch` restarts pi and clears it outright.
- a vetoed result logs the hits it suppressed (§6.2, §9 bullet 18). Assertion 32 is green: the
  scan entry carries `suppressed` (count) and `suppressedSignals` (names), collected before the
  veto branches return, so the disclosure the veto set authorises is measurable. A veto still
  costs no classifier call — the extra work is prefilter-only, in-process.

1. **Detector — LANDED, to spec.** §6.2 plus the derivation and reader changes it needs.
   Its live predicate is `dispatchedProvider(ctx)`, which landed with
   phase 1 rather than phase 2 because the guard's own readers needed it regardless of the
   router. The placeholder's `/route-pin` sentence is
   phase-2 text and phase 1 ships without it. **Phase 1 does not
   put `route/auto` in `enabledModels`** — with no router registered that pattern matches
   nothing, which is the startup warning decision 14 spends a paragraph avoiding for
   `typesafe`. Strictly additive to the existing boundary; no operator command changes.
2. **Router — PENDING.** §6.3 plus the routable `model_select` branch (decision 15,
   assertions 11 and 18) and `route/auto` in `enabledModels`. This is the half that makes a
   detector miss consequential, so its gate is measured rather than scheduled: §2b gives it
   a cancel branch as well as a build branch.

Both are in one spec because they share the derivation, the Nix surface, and the
harness. Phase 1 withholds, and its hatch is `/model` plus the existing confirm-gated
clear; phase 2 adds the pin so the operator does not have to leave `route/auto` to use
it. Phase 1's derivation change reaches compaction without touching it, which is the
argument for keeping one derivation with two arms. The two halves register under one Nix
condition, so a host cannot ship the router without the detector.

## 6. Components

### 6.1 `modules/home-manager/pi/default.nix` — jev wiring

```nix
providers =
  {
    # ... the declared chat providers, unchanged
  }
  # Emitted only when the host supplies a key. Same idiom as `pi.publicApiKey`
  # above (the `pi.publicApiKey` `optionalAttrs` block), so a host that did not opt
  # in gets no override at all.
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
  # `pi.extraProviders.typesafe` overrides it -- and the merge is shallow, so an
  # override that names only `baseUrl` drops the `apiKey` emitted above. The detector
  # registers on PRESENCE, not on the key: at load it cannot see the key. A host that
  # supplies `typesafe` with no resolvable key therefore gets a registered detector
  # whose every hit takes the fail-open "unavailable" path. §7 has that row.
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

New attributes under `pi.` — freeform attributes, not declared options, so there is no
`mkOption` default for either; the value if unset lives at the use site:

| attribute | form | value if unset | purpose |
|---|---|---|---|
| `pi.classifier.baseUrl` | str | `https://jev.titan.arrieta.eu/v1` | the jevos endpoint |
| `pi.classifier.apiKey` | str, pi `!command` form | `""` | A host opts in by supplying one: empty means the host does not opt in, and no override is emitted |

**No enable switch, no second carrier.** Adjudication is on when `providers.typesafe`
is present in `models.json` — the file the guard already reads, and the file the
detector reads to know it is enabled. Nix emits that block if and only if
`pi.classifier.apiKey` is a non-empty string, using the `lib.optionalAttrs` idiom that
`pi.publicApiKey` already uses (the `pi.publicApiKey` block in `default.nix`), so the
thing Nix decides from is configuration and the thing the extension observes is a file.
The gate sits **before** `// piExtraProviders` in the `providers` chain, and the merge
there is shallow: a host that sets `pi.extraProviders.typesafe` re-introduces the
half-configured state, and one that overrides only `baseUrl` drops the emitted key. That
state is real and §7 has a row for it; what §6.1 used to claim — that the extension
guards against it by checking the key — is not implementable, because the extension
cannot see a Nix option at load.

What an empty key does and does not remove: `typesafe/jev-latest` is a pi **built-in**
classifier model and stays in the catalog on every host, whatever this file says. An
empty key removes the *override* and the *credential*, and `classify()` against an
overridden URL with no key returns an auth error result. That is exactly why the
detector is gated on the file and not on the classifier working: no override is a host
that did not opt in, and an override with a dead endpoint is decision 11.

Registration happens at **extension load**, where there is no `ctx` and therefore no
scope to read, and no credential is visible either: the detector registers when
`providers.typesafe` is present in `models.json` — **presence only**, because that is the
only condition observable at load — and the router registers under the same condition and
nothing else. Presence, not resolution: at load there is no registry and no `ctx`, so
"does the `!command` resolve" could only be answered by running it here — which would make
this design the resolver. Resolution failure is a session-time path (§7), where there is a
`ctx` to notify with. Whether `route/auto` is *selectable* is
decided by Nix putting it in `enabledModels`; whether it is in a given session's *scope*
is decided at `route()` time, from `ctx.scopedModels`. Gating registration on the scope
would be unimplementable — `ctx.scopedModels` is fixed when the session is constructed —
and unnecessary: both halves register on the same file, so **router-only is unreachable**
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

**`route/auto` is emitted only when a local chat provider exists.** The same derivation adds `route/auto` to `enabledModels` with `lib.optionals <cond> [ "route/auto" ]` — `enabledModels` is a list, so `lib.optionalAttrs` would produce an attrset that cannot be `++`'d onto it — gated on the derived provider set containing at least one local chat provider. This is a precondition, not a convenience: the router's tainted branch selects only from local providers, so a session whose scope contains no local provider has no legal tainted candidate, and the fallback would re-dispatch the previous **remote** model while tainted — the exact state G6 exists to make unreachable. Emitting no virtual model for such a host makes that configuration unrepresentable instead of leaky; §6.3 refuses it at runtime as well, and §7 records it.

**Say plainly that this gate is vacuous today.** Every provider in `piModels.providers` is
local by the guard's own definition, and `llm01-halogen` is declared on every host that runs
pi, so no host in this fleet can produce "no local chat provider" and assertion 29 is a
synthetic-provider-set unit test, not a fleet property. The reachable risk is the neighbour
of this one: a host whose only *reachable* local route is the public WAN one (§9 bullet 10),
which this gate does not guard at all.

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
Non-literal shell references (`$token`, `${token}`, `$(...)`, and backtick substitution)
and the exact `stub-token` test fixture are filtered per match before hits; literal
assignments still reach the classifier. A quoted reference ends at its closing quote, so
trailing command text (`curl -H "Authorization: Bearer $TOKEN" https://...`) is filtered;
a bare reference ends only at a line end or a shell line continuation (backslash + newline),
so `$TOKEN\suffix` still reaches the classifier. Filtered hits are counted in the scan
entry (`benignFiltered`, `benignSignals`) without logging content, so the trade is
measurable. This is not a blanket token veto: other signals in the same result are still
collected.

**Adjudication.** One call per tool result, over that result's hit windows (±512 B
around each hit, overlaps merged, budget 8 **hits** — decision 16), `maxRetries: 0`:

```ts
// Constants in this file, not Nix options. Ownership of each is split: CONFIDENCE comes
// from the labelled sample (§12 item 2), the window and per-turn caps from phase 1's scan
// log, and TIMEOUT_MS from probe P6 (§9 bullet 13). All six are provisional.
const CONFIDENCE = 0.8;     // provisional; the probability of `true`
const TIMEOUT_MS = 1500;    // one request (maxRetries is 0 -- the two are a pair). The
                            // measured round trips and their host classes are recorded in
                            // §10 P6; the review trigger is the timeout rate, not a
                            // percentile of successes (§9 bullet 13)
const WINDOW_BYTES = 512;   // half-width: the window is +/- this around a hit
const MAX_WINDOWS = 8;      // counts HITS before merging (decision 16), so merged
                            // windows are necessarily <= this cap
const MAX_PER_TURN = 12;
const MAX_CONCURRENT = 4;   // endpoint courtesy, not client latency: it makes the burst
                            // slower (~4.5 s instead of ~1.5 s at 12 calls) to avoid
                            // hammering an operator-owned endpoint that has not objected.
                            // Drop it if the scan log shows no benefit.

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
  },
  // Options are a THIRD argument, not fields of the request. The harness stub is
  // `classify(model, context, options)`; putting these in the request object leaves
  // them unread, so the timeout and the no-retry rule are silently not applied.
  { timeoutMs: TIMEOUT_MS, maxRetries: 0, signal: ctx.signal },
);

// classify() does not throw. A dead endpoint is a *result* carrying stopReason
// "error" and empty answers, so the dereference below has to be guarded or the
// handler throws on exactly the state §7 says must pass. The guard tests the answer's
// `type`, not merely its presence: an answer object of the wrong shape is as unusable
// as a missing one. NOTE the tag here is the INBOUND, post-mapping one: the transport
// maps public `bool` to wire `noul` on the way out, and P1 saw the endpoint answer
// `{"type":"noul"}` over raw curl. **P1b ran 2026-12-12 and this is closed:** 16 of 16 live
// `classify()` calls against the endpoint returned `answers.secret.type === "bool"` with a
// numeric probability. The mapping lives in pi's transport, not in this handler --
// `pi-ai/dist/api/system-one-shared.js:101-107` rewrites `bool` to `noul` outbound, and
// `:49-55` requires `noul` inbound and rebuilds `{type:"bool", probability: answer.noul}`,
// throwing otherwise. That throw is caught at `:152-156` into `stopReason: "error"`, so the
// "every verdict is `unavailable` and §7's fail-open row hides it" state cannot arise from
// the tag at all -- it would take the endpoint inventing a fourth answer type.
if (result?.stopReason !== "stop" || result.answers?.secret?.type !== "bool") {
  return { outcome: "unavailable" };  // content passes, one notify, logged
}
return result.answers.secret.probability >= CONFIDENCE
  ? { outcome: "secret" }
  : { outcome: "clean" };
```

Adjudication entries also carry `classifierRequested`, `classifierProvider`,
`classifierModel`, `classifierBaseUrl`, and `classifierServed`. These identify the route
only; classified text and credentials are not logged. Base-URL userinfo, query parameters,
and fragments are stripped. Null catalog fields mean that the verdict did not perform a
classifier lookup (for example, a cached or budget verdict), and `classifierServed` is null
when a failed verdict carries no served model.

**The wire tag is `noul`, not `bool`.** `classify()` takes the public type `bool` and the transport
maps it to the wire tag (`typesafe-system-one.js`: "public `bool` values mapped to wire-level
`noul`"). A raw `curl` probe must send `"type": "noul"`; sending `bool` is rejected by the endpoint
with a 422 that names the three accepted tags (`noul`, `choice`, `score`). Measured 2026-12-11.

`CONFIDENCE` is the probability of `true`, and it ships at **0.8, marked provisional** —
a security-relevant constant with no value is a behaviour nobody can audit, and "the log
sets it" is unfalsifiable until the number exists to change. The window size and the hit
budget are provisional for the same reason.

**Measured 2026-12-12, and the measurement says `CONFIDENCE` is the wrong knob.** A labelled
sample of 16 synthetic fixtures went through the shipped call shape against the live
endpoint (`jev-latest`, this design's instructions and criteria). Every answer came back
`type: "bool"` with a numeric probability. The distribution is bimodal with an overlap that
no threshold resolves:

| group | probabilities |
|---|---|
| 7 real-shaped secrets (GitHub `ghp_`, AWS key pair, OpenSSH PEM, URL with password, bearer token, `.env` pair, JWT kube token) | 0.910 – 0.969 |
| 6 ordinary-clean fixtures (plain source, ssh public key, sops `ENC[...]` blob, sha256 line, bcrypt hash line, kubeconfig with no credential) | 0.039 – 0.291 |
| **3 fixtures labelled clean** | **0.934 – 0.953** |

Those three are the finding. They are: an **x509 certificate PEM** (0.953), a file containing
only credential *names* (`export GITHUB_TOKEN_ENV=GITHUB_TOKEN`, 0.940), and documentation
telling a reader to substitute `<YOUR_API_KEY>` (0.934). Sweeping the threshold across
0.5 / 0.6 / 0.7 / 0.8 / 0.9 changes **zero** verdicts — three false positives and zero misses
at every value. So the false-positive rate in §2b is not a number to tune; it is a *mode* the
classifier has, and the only levers are the criteria text, the prefilter's hit definition, or
the window the detector sends.

The x509 case is the one to read twice: `CLASSIFIER_CRITERIA.false` names "certificates"
explicitly, and the model returned 0.953 against its own stated negative. That is a
prompt-level contradiction, not a threshold disagreement, and it is the strongest evidence in
this design that the published whole-file benchmark (§3 bullet 25) does not transfer to this
call shape.

Honest limits on that sample: n = 9 clean / 7 secret, labelled by the agent that ran it, on
synthetic fixtures, and each fixture was sent whole. The detector sends a ±512-byte window
around a prefilter hit, which is different text and can change an answer. This is directional
evidence about a failure mode, **not** a measured false-positive rate — §2b's ≤ 5% still has
to come from the labelled sample of secret verdicts in real sessions.

**2026-12-30 follow-up:** prompt-only wording probes were not adopted because they
lowered scores for synthetic credential-shaped literals. The shipped precision fix is
the per-match shell-reference/placeholder filter above, with regression coverage that
literal credentials still reach the classifier.

**The first real run, 2026-12-13, corrected the paragraph above.** The probe called `classify()`
directly on whole files, which bypassed the prefilter. In the pipeline two of those three never
reach a classifier: the x509 PEM is vetoed by `CERTIFICATE && !PRIVATE_KEY` before any call, and
`export GITHUB_TOKEN_ENV=GITHUB_TOKEN` produces no hit at all, because `_` is a word character so
`\btoken\s*=` finds no boundary before `TOKEN`. Only the `<YOUR_API_KEY>` documentation case
survives the prefilter, and whether it reaches the operator's transcript as a withhold depends
entirely on where the turn was dispatched — on a self-hosted-model host it is adjudicated, logged
`secret`, and shown unchanged. The veto layer is doing more work than this section gave it credit
for, and the exposure is narrower.

It is also not the same set of false positives. End to end on a laptop, three fixtures in one
session: 6 scans, 2 adjudications, **both wrong** — the README at 0.9361 on `api-key`, and an
`ssh-rsa AAAA…` public key at 0.9256 on `ssh-public-key`. The probe's ssh fixture was
`ssh-ed25519` and scored 0.287, so what the classifier is keying on is the key-type string, not
anything about secrecy. Two consequences the probe could not show:

- **A false positive writes a taint, and taint is monotonic.** That session was gated for its
  remaining life because it read a README. The cost of this mode is the sticky taint, not the
  withhold — the withhold never fired, because the dispatched provider was local.
- **The laptop's round trip is ~1 s.** 1042 ms and 1012 ms, both with `queueMs: 0`, which rules
  out the `MAX_CONCURRENT` wait only: the rest is request, server inference and response, not
  transport alone. The host is `macbookpro`, which sets no `pi.classifier.baseUrl`, so the
  endpoint is the default `https://jev.titan.arrieta.eu/v1`
  (`modules/home-manager/pi/default.nix`). What the measurement did not record is the **route** —
  whether that round trip took the mesh or the public internet — so it is assigned to neither of
  §10 P6's classes (LAN, mesh, public internet). It is above §2b's 1.0 s latency gate either way,
  which leaves `TIMEOUT_MS = 1500` about 50% headroom over the median. §2b's latency row and
  `TIMEOUT_MS` both need to be revisited against it.

**Open, deliberately not decided here:** whether to veto ssh public keys the way certificates are
already vetoed. The consistent argument is that a bare public key carries no secret and
`CLASSIFIER_CRITERIA.false` already says so. The hazard is that a veto suppresses **every** hit in
that result, so a file holding both a public key and a real secret would go unadjudicated. The
certificate veto already takes one step against that hazard and no more: its condition is
`CERTIFICATE && !PRIVATE_KEY` (`secret-routing.ts`), so a result holding a certificate and no
private key is dropped whole, whatever other hits it carries, while a result that also holds a
private key is not vetoed by this branch. (Another veto can still claim that result: `VETO_SIGNALS`
are tested first, so an `ENC[` blob next to a private key is vetoed as ciphertext and never
adjudicated.) The ssh
equivalent needs the same condition generalised from "no private key" to "no other HIT signal
fired", and the certificate veto would want that generalisation for the same reason: today a file
holding a certificate and an `aws-key-id` goes unadjudicated. That is a recall decision for the
operator, not a bug fix.

**Two defences, because a throw is fail-open.** `maxRetries: 0` bounds attempts and
`timeoutMs` bounds the wait, so the worst case added per gated result is one request of
at most 1.5 s. And the handler's top-level `catch` is a **withhold on remote or unknown**,
not a rethrow: pi logs extension errors and continues, so a throw here would send the
original bytes and look exactly like a clean result.

**Count and cost.** One adjudication per result, not per hit. Verdicts are memoised per
session on `hash(windows ‖ classifier id ‖ prompt text ‖ CONFIDENCE)` (decision 18); a
cached "secret" verdict is monotonic-safe, and the key carries the classifier and the
prompt so a swap behind the `jev-latest` alias cannot leave an earlier "not secret"
verdict in force.

**Per-turn budget.** A turn is one user message and its tool calls. The counter resets on
**two** events: `input`, and `agent_start`. The second is not decoration — pi skips
`input` for extension-command-driven runs, so a `/review`-style run would inherit a
budget spent by a turn the operator never asked for and withhold hit-bearing results on
the strength of that. Adjudications **queue for a concurrency slot**: at most
`MAX_CONCURRENT` (4) run at once, and at most `MAX_PER_TURN` (12) are admitted per turn.
Past 12 the result taints without adjudication — decision 17's rule, applied to the turn.
The distinction that matters: results queue for a slot, and past the per-turn cap they
taint rather than being dropped. A 20-result sweep becomes 12 adjudications and 8 taints.
Measured cost is 0.40-0.59 s each (§10 P6), so 12 run 4 at a time is **~1.2-1.8 s** added
to that turn; the worst case, every call burning its deadline, is 12 x 1.5 s run 4 at a
time, about 4.5 s. Read those last two as worst case **with** the cap (4.5 s) against worst
case **without** it (1.5 s); the measured typical burst is the 1.2-1.8 s.

**These caps are correctness caps, not only latency caps.** On a remote dispatch a
budget-exceeded result taints, and a taint on a remote dispatch withholds — so load alone
converts into false positives: those 8 tainted results are withheld with no evidence any
of them carried a secret. The rule as written keeps decision 17's monotonic direction, and
§9 bullet 19 records the cost. If the scan log shows the rate is not negligible, the fix
is to decouple them: a budget-exceeded result taints but does **not** withhold unless some
window in it was adjudicated `secret`.

**Actions.**

| dispatched provider | verdict | action |
|---|---|---|
| local | secret | taint the session; content passes; notify, naming the trigger |
| remote or unknown | secret | taint the session **and** replace the content with the placeholder |
| any | not secret | pass; log the call and the probability |
| any | error or timeout (`stopReason !== "stop"`) | pass; one notify per session; log with `cause` |
| any | classifier model not found by `findOfType` (no call made, so no `stopReason` at all) | pass; one notify per session; log `cause: "no-model"` |
| remote or unknown | detector threw before reaching a verdict | withhold, taint, log; one notify per session |
| local | detector threw, **taint entry recorded** | pass; the ledger already says the session is tainted, and re-withholding adds nothing |
| local | detector threw, **taint write failed** | withhold, notify; the only carrier of the fact was the append that failed, so the content does not travel |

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

The `/route-pin local` clause is **phase-2 text**; phase 1 ships the placeholder without it,
because no pin command exists until the router does (§5a). The shipped guard's `tool_call`
advice already carries a `route`-provider branch pointing at the same command — it is
unreachable today, since no virtual model is registered, and §11 records that it landed
early rather than pretending it did not.

The remedy is addressed to the operator, because a model cannot change its own model.
It is repeated in the notify, which is where the human reads it.

**Every scan is logged.** Every gated result appends one entry — `tool`, `bytes`,
`ms` (prefilter only), `hit|none` (with the signal when hit), `hits` (the count and the
signal names) and `veto` — and every adjudication appends its probability, verdict and
window count **plus the four fields §2b's gate is computed from**: `adjudicateMs` and
`queueMs` (the wall time of the `classify()` call and the wait for a concurrency slot —
prefilter `ms` is sub-millisecond and would pass the latency gate vacuously), `withheld: true`
with the dispatched provider (nothing else records that a result actually changed the
transcript: `withheld` marks a result whose bytes were kept from the model — set when a non-local
dispatch withholds the result, and on the fail-closed catch when that withholds a local read whose
taint could not be recorded, so it is absent on a local dispatch whose taint was recorded, which
is the case on the hosts that opt in today — and the false-positive rate is computed over
`verdict: "secret"`, not over this field), and `cause: "timeout" | "error" |
"no-model" | "shape"` on every `unavailable`, so a timeout is separable from an auth error,
an unresolvable model and a wrong-shaped answer; the fail-closed catch writes its own entry with
`cause: "throw"`, which a reader keeps out of criterion 2's denominator. **The failure path
appends one entry per gated result**: a throw that writes nothing would leave the denominator and the numerator in
different logs. That entry carries `taintEntryWritten: false` when the taint entry could not be
recorded, so a reader can tell "the ledger does not know" from "the withhold did not happen".
**On a vetoed result the suppressed hit list is
still recorded** (count and signal names; no adjudication, no taint), because §9 bullet
18's accepted trade cannot be measured from a log that discards it: a veto returns before
hit evaluation, so without this field the log reads "no evidence of a problem" at every
true rate. Both go through `pi.appendEntry` and register **no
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

```
pi.registerVirtualModel({
  provider: "route",
  id: "auto",
  name: "Auto (route)",
  thinkingLevels: <the union of the local candidates' levels>,
  contextWindow:  <the smallest local candidate's window>,
  maxTokens:      <the smallest local candidate's maxTokens>,
  route: route,          // the field name is the wiring: this is the only place the
                         // router is attached to the virtual model
})
```

`route(request, ctx)` receives `reason`, `previous`, `failed` and `thinkingLevel` on
`request` as defined by `virtual-models.md`; the block above is the whole registration, and
the earlier revision of this section spliced prose into the middle of the object literal, so
the call was never closed and the field that attaches the router was never named.

`thinkingLevels` is a **union** across candidates, so the virtual model advertises levels a
given routed target may not support. That is only honest if every return maps the requested
level onto the chosen model's advertised set — see the `physicalLevel()` step in the
pseudocode below, which is what that sentence was promising and the pseudocode did not do.
The advertised window is the smallest candidate's, because compaction checks the limit of
the model a request is routed to and the router may route to any of them.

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

  pick the first entry of `chosen` whose credentials resolve, then map the requested
  thinking level onto that model's advertised levels:

      physicalLevel(chosen, requested) = requested if chosen.thinkingLevels includes it
                                         else chosen's default level

  A fresh selection carries `request.thinkingLevel`, which is a level asked of the *union*
  and may be one the chosen candidate does not support; clamping is the step that makes the
  union advertisement honest. A `scopedModels[].thinkingLevel` does **not** override it: the
  scope's per-model level is what the operator set for that model when they selected it
  directly, and under the router the operator selected the virtual model, so the request's
  level wins and the scope's is ignored. If none resolves, the
  fallback depends on which branch was chosen. On the **clean** branch, return the
  previously dispatched model — it is remote, the session is not tainted, and it by
  definition resolved — and notify once. On the **tainted or pinned** branch there is no
  legal fallback to a previous model: that previous is remote, and returning it would
  re-dispatch the previous **remote** model while tainted, the exact state G6 exists to
  make unreachable. So that branch **refuses**: notify, and let the request fail. If
  there is no previous either, this branch has **no legal return at all**: pi's
  `resolveModel` dereferences `route.model.provider` without a check, so returning null
  throws inside pi and ends the request with an error response — the only branch in the
  router that cannot avoid pi's error, and the session's recovery is
  `/secret-guard-clear` or `/new`. Nix does not emit `route/auto` for a host with no
  local chat provider (§6.1), so the tainted branch with an empty `locals` is unreachable
  through configuration; the refusal is the runtime backstop for a scope narrowed under
  the Nix gate.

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

The **filter and the auth probe** are one shared function in a **new** file,
`modules/home-manager/pi/extensions/local-models.ts`, extracted from the candidate logic
today duplicated in `compaction-summarizer.ts`: `localChatModels(ctx)` for the filter and
`probeCredentials(models)` for the auth probe. It is new — neither the file nor either
function exists in the tree, and §11 carries the row, because an instruction with no
file-table row is an instruction nobody carries out. The guard must not import it (the guard
is imported *by* the router and must stay the smaller dependency); the router and
`compaction-summarizer.ts` both will. Each caller supplies its own
ordering, because the two want different ones (above). Credential presence is not
credential validity: the summarizer treats a candidate whose credentials do not work
as failed when its call fails (2026-12-02 §6.1). One difference worth stating: the
summarizer runs this loop once per compaction, the router runs it per request, and
resolving a `!command` can spawn a process. So the probe result is cached per session —
invalidated on `model_select`, because that is the event that changes which credentials
are in play. A cache with no invalidation is a leak: a key rotated mid-session would not
be seen until the next resume.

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
fire `model_select` (pi docs, Model Events) and the restored model is **the later of the
last `model_change` entry and the last assistant message** — one rule, not two candidates
compared loosely — so after `/model remote` and a resume the selected provider is remote
while the last assistant message is still local: keying those two
surfaces on the transcript makes them silent in exactly the state they exist for.
`model_select` is not one of them either: it asks about the *target*, not about what is in
context, and keeps `event.model`.

**Three readers change from a flag to a derivation** (decision 4). `tool_call`,
`updateStatus` and `model_select` all ask `sessionTaint(ctx)`; **there is no third
predicate.** An earlier revision of this section named one — `taintForShape()`, citing a
"decision 19" that does not exist in §4 — and it was wrong twice over: a shape-only
predicate cannot see a detector-recorded taint, because a detector taint is a
`secret-routing.taint` entry with no `toolCall` shape behind it, so assertion 19's "either
writer" half could not pass against it. `model_select` does not replay request shapes; it
folds the same recorded entries as the other two. `sessionTaint` folds the current
branch's recorded routing entries when its incremental memo is behind the leaf, and folds
only the new suffix otherwise.

The guard **is already a writer** — that landed with phase 1: the guard appends
`secret-routing.taint` and `secret-routing.clear` entries and the module flag is gone.
What phase 2 adds is the *routable* branch of `model_select` and the pin, not the writer
itself. Two pieces of module state were replaced by the entry, and both are derived, not
cached:

- `taintReason` is gone in the shipped code; the trigger is `sessionTaint(ctx).trigger`.
- `taintedFromModel` lives in the entry as `data.from = { provider, id }`, so the revert
  target is derived too. A taint the guard recorded always carries it. A taint that only
  the conservative arm produces — a resumed pre-change transcript, or a filesystem-only
  `grep` hit — has no `from`, so `model_select` warns without a revert target; recorded as
  an accepted limit in §9 bullet 14.

`session_start`'s local `derived` drives its notify and nothing else, which is what stops
the resumed-after-clear path from setting state that contradicts what `sessionTaint`
answers. The writer change is what makes a shape-table read on a local session gate the
operator's next model switch to remote — the regression G2 exists to prevent, and one no
detector-only assertion would catch. It landed with phase 1; assertion 19 is what proves it.

The **resumed-session warning** stays on the conservative arm (`taintFromTranscript`),
because it is answering a different question: the transcript still holds the secret after
a clear, and the operator should hear that once per resume. The live readers stay
cleared. That asymmetry is stated in §7 and asserted by 20.

`session_start` also performs the **one-time heal** described in §3, and the condition is an
**ordering**, not a presence test: the conservative arm is tainted **and** the last
routing entry of either kind on the branch is older than the shape match. A presence test
would never fire on the state it exists for — a pre-change transcript that has been cleared
once carries a `clear` entry forever, so "no routing entry of either kind" is false for
exactly the resumed sessions the heal is meant to serve, and the session would gate on
nothing. Under the ordering rule a clear *after* the shape match wins, and the cleared
session stays cleared. Two limits travel with the rule, and both are implemented: the heal
applies **only when the conservative arm's trigger came from a shape replay** — when it came
from a recorded routing entry there is nothing to heal, and treating it as a shape match
would append a duplicate taint on every resume — and the comparison is against the **current
branch**, not every entry, because a clear on an abandoned branch is not the operator's
decision about this one. `taintFromTranscript` stays the exported shape; the replay it wraps
now also reports what it keyed on and where, so the heal and the replay cannot drift into
different readings of one transcript.

**G6's one warning lives here** (§2 calls it what makes G6 honest rather than merely
worded). At `session_start`, once per session, the guard compares the providers named by the
session's resolved scope against `piZdrRemoteModels` and, when the scope names a remote that
list does not, notifies once naming the offending `provider/id`. It changes no routing — a
non-ZDR remote in scope is the operator's policy, not an error (§12 item 1) — and it is the
only signal that a `Ctrl+S` append or a host's `pi.extraEnabledModels` put something
unexpected in scope. Assertion 33 covers it; §9 bullet 5's "nothing warns" is about the
append itself, not about this notify.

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
the next request and after a resume. It also records content fingerprints; the detector
uses them to release the approved reads and replace their old placeholders with a
retryable notice. The `ctx.ui.confirm` stays: only the operator can write that entry.

The guard exports seven functions today — `providerIsLocal`, `localProviderInfo`,
`taintFromTranscript`, `dispatchedProvider`, `sessionTaint`, `clearedContentHashes` and `refreshStatus` — all under
the export-contract comment at `sops-routing-guard.ts:254-270`. Phase 1 has landed every one
of them; the table marks what each row still has to change:

| export | purpose |
|---|---|
| `dispatchedProvider(ctx)` | `{ provider: string; id: string }` from **the later of the last `model_change` entry and the last assistant message** on the branch (decision 5), or `undefined` when neither exists. `tool_call` must not read the bare assistant message: an operator `/model` switch on a clean session would otherwise leave a stale local provider in force and admit a gated read on a session already pointed at a remote model. Assertion 25 |
| `taintFromTranscript(ctx)` | `string` — the trigger of the first flagged item, or `undefined` when clean. Conservative replay over **all** entries, filesystem `grep` arm included, **ignores** `secret-routing.clear`. Used at `session_start` and by the summarizer |
| `sessionTaint(ctx)` | `{ tainted: boolean; trigger?: string; from?: { provider: string; id: string } }` — reset-aware fold over the **current branch**; the trigger is the first tainting item *after the most recent clear*, and `from` is the model that was dispatched when that item was recorded. Memoised incrementally on **the `{leaf, index, lastId}` key canonicalised in §3** — do not restate it as a two-field pair, because dropping `index` is what makes the memo stale-clean. The watermark is the index plus the id of the last branch entry folded, *whatever its type*; that is what makes a suffix resume safe, and `sessionTaint` still folds only the three routing customTypes. `getLeafId()` returns a string or null, and a null leaf is a fine key. All three live readers and `route()` use this one |
| `clearedContentHashes(ctx)` | `ReadonlySet<string>` of SHA-256 fingerprints approved by `secret-routing.clear` entries on the current branch; an unreadable branch returns an empty set, so the detector fails closed |
| `refreshStatus(ctx)` | re-render the footer (`STATUS_KEY`) from the derivation and the pin. Exported so `/route-pin` is visible the moment it is set: the guard is the only writer, and without this the pin would appear on the next guard event rather than on the command. It reads only `ctx` and the branch, never module state, which is what keeps it inside the guard's export contract |

Two arms, not one derivation: the summarizer must stay conservative (C2), the clear must
be branch-scoped for the component the operator uses it on (C3), and the hot path must
not read the filesystem (C5). A single fold can satisfy any two of those.

`dispatchedProvider` returns `undefined` when neither a `model_change` nor an assistant
message exists yet. Every
caller treats `undefined` as remote, which is decision 5 of 2026-12-02 unchanged.

The predicate names are not interchangeable: `providerIsLocal` is the export the
summarizer imports, `isLocalProvider` is the module-internal call the live gate uses.
The export contract (`sops-routing-guard.ts:254-270`) is why, and it needs stating
precisely, because `sessionTaint` looks like a violation: the rule is that an export's
**result** must be a pure function of its arguments and the filesystem. A memo is
permitted only when its key is derived entirely from those inputs and a wrong hit cannot
change the answer — which is why the key carries the leaf, the index and the last id and
not a timestamp. Note the consequence of decision 4's own premise: pi loads each extension
through its own jiti with `moduleCache: false`, so when `secret-routing.ts` imports
`sessionTaint` it gets **a second guard module copy with its own memo**. Two caches of one
fact is exactly the multiplicity decision 4 was written to avoid; correctness survives only
because the key is content-derived, and the ledger — not either memo — is the shared truth.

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
| classifier unreachable, timeout, non-2xx, `stopReason: "error"` | content passes, no taint added, one notify per session, logged with a `cause`. Same as 2026-12-02 **except** that the status line and the notify name each other (§9 bullet 20), so the footer reads "remote, and the detector is not judging" |
| `pi.classifier.apiKey` empty | no provider override and no credential are emitted, so `models.json` carries no Nix-supplied `typesafe` block and nothing registers. The host did not opt in. **The half-configured state is reachable anyway:** `pi.extraProviders.typesafe` overrides this block and the merge is shallow, so a host that supplies `typesafe` there without a key gets a registered detector whose every hit takes the fail-open `unavailable` path. §6.1; assertion 27 |
| `pi-secret-guard@1.2.15` (installed on every host, the npm entry in `default.nix`) replaces the result after this detector | its `tool_result` handler rewrites `content` for any result over 150 KB — truncation, not restoration — and handlers run in filesystem order, so the later one wins. A withheld placeholder on a large result can be replaced by that truncation, which is the restore case §9 bullet 17 already covers; the `context_with_system` re-inspection keyed on `toolCallId` is what re-imposes it. This extension is third-party, it handles secrets, and it is not in this design's inventory until round 4 — §9 bullet 24 |
| classifier request would retry | no retries are configured (`maxRetries: 0`) and `timeoutMs` is 1500, so one request is the whole budget for one adjudication |
| classifier reachable but not serving `jev-latest` | treated as the unreachable path; one notify; nothing extra withheld on that ground |
| `!command` apiKey fails to resolve | pi caches the `!command` result for the process, failure included, so this disables adjudication for the rest of the session. One notify at first failure; restarting pi is the only recovery. Recorded rather than fixed: it is pi's resolver, not this design |
| `models.json` unreadable at load | **the detector does not register**, so there is no announce: `localProviderInfo()` returns `readable: false` and no `typesafe`, and nothing else can tell. The fallback is the guard's existing path — empty provider set, everything remote, every secret read blocked, warned once at `session_start` — so the failure blocks rather than passes, but the detector's absence is the signal the operator gets. **The status line is not a second signal:** it renders "no local providers" from the same empty set, so an operator watching the footer sees a remote warning and no hint that the detector is gone. The announce assertion of §10 is the only detection |
| `route/auto` selected during phase 1 (no router registered) | the pattern matches no model, so the guard's footer reports the selection **REMOTE** and the resumed-session warning says the same. That is correct for a selection that dispatches nothing, and assertion 34 pins it so phase 2 cannot land the footer change without noticing. Reachable in phase 1 through `pi.extraEnabledModels` or a `Ctrl+S` append even though Nix does not emit it — which is also how an operator reaches the guard's route-aware refusal, and that refusal must not name `/route-pin local` until the router registers it (§6.2) |
| `models.json` unreadable | unchanged from 2026-12-02 §7: provider set empty, everything remote, every secret read blocked |
| dispatched model unresolvable | treated as remote (fail closed for content, which is decision 5 of 2026-12-02) |
| hit outside the window budget | taint, notify once per result, logged; no adjudication |
| a hit whose window cannot be built | taint; logged as "window unavailable" |
| router candidate has no credentials | next candidate. Clean branch: the previously dispatched model and a notify. **Tainted or pinned branch: refuse** — the previous is remote, and returning it would re-dispatch remote while tainted. If there is no previous at all, pi's error response (the documented corner) |
| `route/auto` selected with no local chat provider in scope | the tainted branch has no legal candidate and **refuses the dispatch**; it never falls back to a previous remote. Nix does not emit `route/auto` for such a host (§6.1), so this is the runtime backstop for a scope narrowed under the Nix gate. Assertion 28 |
| no candidate resolves and no previous dispatch exists | no legal return: pi ends the request with an error response. The documented corner, not a behaviour to engineer around — recovery is `/secret-guard-clear` or `/new` |
| `pi.enable = false` on a host | nothing new written; unchanged from 2026-12-02 §7 |
| a Nix switch changes the provider set mid-session | neither reader sees it until the next session: the guard reads at `session_start` and the router reads the session's resolved scope. `/scoped-models` and a `Ctrl+S` save are what change the scope live. Recorded because it is a real limit and it is easy to assume otherwise |
| a second extension also replaces `tool_result` content | handlers run in filesystem order and the last full `content` wins. The defence is a re-inspection in **`context_with_system`**, which runs after every `context` handler and owns the final message list — so it is independent of handler order — keyed on the `toolCallId` of the results this extension withheld. Unreleased results are re-withheld; an operator-cleared result becomes a retryable release notice, and a restoring handler can pass content only when its fingerprint matches the approved result. Re-imposing on an unreleased message that already carries the placeholder is a no-op, and a request with nothing withheld is returned untouched. Structured content from the original result is dropped deliberately |
| detector did not load | the announce is absent and no scan entries appear; §10 asserts both |
| operator clears a taint | a `secret-routing.clear` entry is appended behind a confirm, with SHA-256 fingerprints for the withheld reads it covers; the guard's readers and the router see it, and the detector releases only those reads. The **summarizer does not** — it keeps the conservative arm, so a clear cannot un-gate remote compaction. A `resume` afterwards warns once from the conservative arm while the live readers stay cleared |
| resumed pre-change transcript, cleared once, then resumed again | the heal fires by **ordering**, not by absence: the last routing entry older than the shape match is what re-arms the live readers. A cleared session whose `clear` postdates the shape match stays cleared and gates on nothing — that is the intended outcome, not a missed heal. Assertion 23, green as of 2026-12-12 |
| a comin health-gate rollback reverts the extension code after phase 1 | a real event in this fleet, and a taint-losing one: decision 4 made the ledger the truth and deleted the module flag, so a session whose only carrier is a `secret-routing.taint` entry reads **clean** under a rolled-back guard that folds shape replay plus a flag it no longer has. The heal is one-directional — it heals pre-change transcripts forward — so there is no path back. **To be closed before phase 2:** the entry format stays forward-compatible and a rolled-back guard treats a `secret-routing.taint` it did not write as a taint, asserted rather than assumed. Until then a rollback is a taint-losing event and the footer will say untainted |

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
strongest option in principle (2026-12-02 §8) and still the fallback if phase 1's measured
friction proves unacceptable. It subsumes this design rather than competing with it.

**A `score` question for severity.** 48.3% accuracy. Not usable. Note that neither this
figure nor the 79.6% below describes the call this design makes: both are the published
benchmark for a whole-file input and a different prompt, while §6.2 sends truncated byte
windows and its own criteria text. §3 records the same limit; probe P5 is what measures
the actual shape.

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
that make it better than the prefilter. (79.6% is the published whole-file benchmark, not
a measurement of this design's call shape — §3, probe P5.)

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
The same caveat as §1: the 12.7% is a judgment about committed files, and the prefilter
runs on tool results, a different population.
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
   local model, so the content may be read and nothing leaves the operator's trust domain
   — **not** "nothing leaves the host": on the two MacBooks the only local provider is
   `llm01-halogen-public`, so pinning local sends the context over the public internet in
   TLS (bullet 27);
   `/secret-guard-clear`, behind a confirm, removes the taint and releases the recorded
   withheld reads; their old placeholders become retryable notices, and re-reading the
   same fingerprinted content is allowed on a remote dispatch. Other content remains
   guarded. Only a human may take this loosening direction. The phase-1 hatch is `/model`
   plus that clear; phase 2 adds the pin.
4. **Unrouted sessions are unchanged.** The router is opt-in. A session on a plain
   model gets G3 and G4 (the detector is not opt-in) but not G5, and G1 stays a declared
   scope there exactly as it is today (2026-12-02 §2). **Accepted**, and the reason
   decision 6 keeps the guard authoritative.
5. **The session's scope can change mid-session, and the change is the policy.** Nix
   re-asserts `enabledModels` from the declared ZDR list on every switch (the
   `enabledModels` derivation in `default.nix`, whose comment records that the declared
   value wins the merge), so the scope a session starts with is local providers, the declared ZDR list,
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
    than failing **when the previously dispatched model is itself among `chosen` on the
    clean branch**: the fallback re-dispatches that model, with withholding intact, rather
    than surfacing an error. The tainted and pinned branches do **not** get this fallback —
    returning a previous remote while tainted is the state G6 forbids, so they refuse
    (§6.3). **Accepted**: the status line says so, and the operator has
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
    `TIMEOUT_MS` is 1500. The round trips behind that are recorded once, in §10 P6, with
    their host classes; this bullet does not restate them. What matters here is the
    direction of the risk: a timeout passes the content with one notify, so a fired
    deadline is silent coverage loss, and the trigger for review is therefore **the
    timeout rate**, not a percentile of successes. A p95 of successes under ~0.75 s is
    compatible with a 5% timeout rate, and the 5% is the part that loses coverage. So:
    keep 1500 while the logged timeout rate stays ≤ 1% (§2b), and revisit it when it does
    not. Raising it is not free: the worst case per turn scales with it (12 x deadline / 4).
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
    is guessing `CONFIDENCE` and the hit budget (decision 16). The bounds that ship with it: no renderer is
    registered, so the transcript view is unaffected (`EntryRenderer` is per entry — it cannot
    aggregate to one line per turn), and the derivation never counts them. Retrieval is the
    session file: the entries are `custom` records with `customType`
    `secret-routing.scan` / `secret-routing.adjudicate`, readable with `jq` over the session
    JSONL — and read in practice by `scripts/scan-log-report.mjs`, which computes §2b's five
    criteria over them. A hard cap, or a sidecar file, is a phase-2 decision taken once the
    numbers exist —
    and it must be taken before the router ships, because phase 2 adds no logging but inherits
    every entry.
17. **The re-scan map is rebuilt from the ledger at `session_start`, so a `/reload` or fresh
    resume recovers it for withheld results written after this change.** §7's defence re-imposes
    the placeholder at request time, and it identifies a withheld result by `toolCallId` — the
    placeholder marker cannot serve, because a handler that restores the text is precisely one
    that removed the marker. Each withheld `secret-routing.adjudicate` entry records
    `toolCallId`, `withheldReason` and `contentHash`; `session_start` reconstructs the map from
    the current branch, so both request-time re-imposition and an operator release rewrite
    survive a reload. `/resume` and `/fork` also keep the instance, and reconstruction refreshes
    it from their branch. What remains narrow: entries written before those fields existed (or
    whose ledger write failed) cannot be reconstructed, so a handler restoring bytes it did not
    withhold for a pre-change result remains outside the defense. **Accepted** for legacy
    transcripts; new withheld results carry the fields.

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
    veto token overlaps) is the candidate fix if it is not. **The log must carry the
    suppressed hits** (count and signal names, no adjudication, no taint): a veto returns
    before hit evaluation, so a log that records only `veto` reads "no evidence of a
    problem" at every true rate and the trade cannot be measured from it. §6.2's scan
    entry carries the field.

19. **The per-turn and per-result budgets are correctness caps, not only latency caps.**
    On a remote dispatch a budget-exceeded result taints, and a taint on a remote dispatch
    withholds — so load alone converts into false positives: a 20-result sweep withholds 8
    results with no evidence any of them carried a secret. The rule as written keeps
    decision 17's monotonic direction. **Accepted** for phase 1 because the scan log
    measures the rate before anyone pays for the alternative. If the rate is not
    negligible, the fix is to decouple them: a budget-exceeded result taints but does not
    withhold unless some window in it was adjudicated `secret`.

20. **Classifier unavailable while `route/auto` is selected is a third state, and it is
    not "phase 1 with a different label."** The detector passes content and adds no taint,
    and the router's clean branch picks a remote — so every secret read is refused while
    the content is already in the outbound request. The guard's footer says REMOTE, which
    is true, but the operator sees "classifier down" and "remote" as two unrelated
    notices. **Accepted** for phase 1 with one requirement: the classifier-unavailable
    notify and the status line must name each other, so the footer says "remote, and the
    detector is not judging" rather than "remote". §7, decision 11, and **assertion 35** —
    without which this is a wish. See also bullet 28's circuit breaker.
21. **A memo hit survives a classifier swap unless the key carries the *served* model.**
    `jev-latest` is an alias — P1 showed it and `jevos-v5` naming one model — so a key built
    from the id passed to `findOfType` is **unchanged by the swap it is meant to detect**:
    that id is the alias. The field that moves is the model name echoed in the classify
    result. The memo key is therefore `hash(windows ‖ served model ‖ prompt text ‖
    CONFIDENCE)`, falling back to the alias only when the result echoes nothing (decision
    18). The determinism claim that justified the old key was one input measured four times,
    not a determinism result.
22. **`MAX_CONCURRENT` is a courtesy to the endpoint, not a client-side need.** It makes
    the burst slower (~4.5 s instead of ~1.5 s at 12 calls) to avoid hammering an
    operator-owned endpoint that has never objected. **Accepted** as a provisional
    constant with that justification stated; drop it if the scan log shows no benefit.
23. **The per-turn budget must reset on `agent_start`, not only `input`.** pi skips
    `input` for extension-command-driven runs, so a `/review`-style run would inherit a
    budget spent by a turn the operator never asked for and withhold hit-bearing results
    on the strength of that. §6.2.
24. **`npm:pi-secret-guard@1.2.15` is installed on every host and is not in this design's
    inventory.** It registers a `tool_result` handler that rewrites `content` for any
    result over 150 KB, it handles secrets, and it is third-party. Its truncation is not
    a restore, but it is a second writer to the field this design withholds through, and
    handler order is filesystem order. §7 has the row; §11 lists it as an audit item.
25. **Neither published accuracy figure describes the call this design makes.** 79.6% and
    48.3% are whole-file benchmarks with a different prompt; §6.2 sends truncated byte
    windows with its own criteria text. Every threshold reasoned from those numbers is
    reasoned from a proxy. Probe P5 is what measures the real shape. §3 records the same
    limit.
26. **`route/auto` must never be emitted for a host with no local chat provider.** The
    tainted branch selects only local candidates; with none in scope, the only fallback
    would re-dispatch the previous **remote** model while tainted — G6's forbidden state.
    Nix gates the emission (§6.1) and the router refuses at runtime (§6.3). Assertions 28
    and 29.

27. **"Local" on the MacBooks is a public WAN route, and two safety claims are false for
    them.** The guard defines local as "named in `models.json`", and `macbookpro` and
    `macbookair` declare `llm01-halogen-public` — a route to llm01 through titan's public
    front door, present precisely because those hosts are often off both the LAN and the
    mesh. So on two of the five pi hosts the router's tainted branch and `/route-pin local`
    send secret-bearing context across the public internet. Defensible — operator-owned
    endpoint, TLS — but it falsifies bullet 3's "nothing new leaves the host" and bullet 7's
    "a local session sends nothing anywhere today", and it is the state bullet 26's gate does
    **not** catch, because that provider is local by definition. **Accepted**, with the
    footer naming the route class it will use when tainted as the fix if the operator wants
    one.
28. **There is no fast kill path, and no runtime breaker for a wrong-verdict storm.** The
    only off switch is `pi.classifier.apiKey = ""` — a commit plus a comin build-and-switch
    per host, where comin can be stuck or suspended (issue #159) and the MacBooks need a
    manual switch. `CONFIDENCE`, `TIMEOUT_MS` and the withholding behaviour are constants
    inside a store path, so tuning anything is a fleet rebuild. The blast radius is
    fleet-synchronous: one classifier behind one alias on one host, so a swap there changes
    every verdict on every opted-in host at once, and a false-positive storm means the agent
    silently loses tool output mid-task everywhere. The fastest operator action is
    `/secret-guard-clear` — the one loosening direction. **Accepted for phase 1 with two
    named gaps**: a session-level circuit breaker (after N consecutive `unavailable` results
    stop adjudicating for the session, notify once with the count, mark the footer
    degraded — otherwise a degraded-but-alive endpoint costs 1.5 s per result and passes
    silently for the whole session), and a §6.1 sentence stating the kill path and its
    latency out loud rather than leaving "no enable switch" as a feature.

## 10. Verification

Extend `scripts/pi-secret-guard-tests.mjs`, which already demonstrates that a broken
named import is not reported as a load error — so a load smoke test is required, and
2026-12-02 §12 item 4 asks for one in CI. The classifier is reached through one
The classifier is reached through one
function so a test can replace it, and no assertion may touch the network; the suite already
enforces the no-network rule. The command block is the one in 2026-12-02 §10.

Probes the operator runs before the implementation is trusted:

| # | probe |
|---|---|
| P1 | does the endpoint accept `model: "jev-latest"` when `/health` reports `jevos-v5`? |
| P2 | does overriding the built-in `typesafe` provider's `baseUrl` in `models.json` keep model `jev-latest` and its `typesafe-system-one` transport? **Note for the record:** the run described below went to a loopback stub at `127.0.0.1:8799`, not the live endpoint — so it proves the transport's request shape and the stub's answer mapping, and `default.nix`'s comment claiming it confirmed the live endpoint is wrong |
| P1b | does a real `classify()` call against the endpoint return `answers.secret.type === "bool"` with a numeric probability? P1 was raw `curl` and showed `{"type":"noul"}`; P2 was a **loopback stub**, not the endpoint. If the inbound answer arrives tagged `noul`, every verdict is `unavailable`, the gate never fires, and §7's fail-open row hides it. **No `CONFIDENCE` threshold may be reasoned from until this runs** — **ran 2026-12-12, passes**; see the results below |
| P3 | under `route/auto`, is `ctx.model` the virtual model, and does **`dispatchedProvider(ctx)`** — the later of the last `model_change` and the last assistant message — name the physical one? The last assistant message alone is not the contract (decision 5), so the probe must exercise a switch-then-tool-call sequence, not only a clean session |
| P4 | does a `tool_result` replacement reliably keep the original content out of the next request, including where the original still lives in the session store? |
| P5 | does `model_select` stay silent across router dispatch? **And:** does the classifier answer the §6.2 call shape — truncated byte windows plus this design's criteria text — with a usable probability? The published 79.6% and 48.3% are whole-file benchmarks with a different prompt (§3, bullet 25); this is the only measurement of the shape actually sent |
| P6 | classify round-trip from each network position (LAN, mesh, public internet), **with the host class named for every figure** — the two paths below are not the same host class, and a laptop over the public internet is a third |
| P7 | does the endpoint log no request bodies? This is the **sole mitigation** for the design's only new egress (§9 bullet 7), and the design ships on the operator's assertion rather than an artefact. The probe must produce one: endpoint config, or a log inspection showing request bodies are not written |
| P8 | does the classifier stay bit-identical across ≥ 50 varied inputs, including one across a model swap behind the `jev-latest` alias? Four calls on one input (P1) is not a determinism result, and decision 18's memo and `CONFIDENCE` both rest on this |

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

**P1b passes, 2026-12-12**, and it was run through pi's own transport rather than a hand-rolled
`curl`, which is the only way to test the question asked: `classify()` was imported from the pinned
`pi-ai` package and called with the shipped call shape. Sixteen calls, every one
`stopReason: "stop"`, `answers.secret.type === "bool"`, `probability` a finite number, `model`
echoed as `jev-latest`. The `noul` P1 saw is the wire tag and nothing else —
`system-one-shared.js:101-107` maps `bool` → `noul` outbound and `:49-55` maps back inbound,
throwing on anything that is not `noul`, and `:152-156` converts that throw to
`stopReason: "error"`. Two operational notes from getting there, both of which would otherwise cost
the next reader an hour: the transport **prices usage from the catalog**, so a synthetic model
object without `cost` fails with `Cannot read properties of undefined (reading 'tiers')` and
reports it as `stopReason: "error"` — the fail-open shape, caused by the probe and not the
endpoint; and the key goes in `options.apiKey`, since a bare `authorization` header produces
`No API key for provider: typesafe` before any request is made. The endpoint is classifier-only:
`/v1/chat/completions` is **404**, `/v1/systemone` is the only POST path, so a "jev host" is
nothing more than a host with `providers.typesafe` in `models.json`. **The probe is committed as
`scripts/p1b-classifier-probe.mjs`** — it locates pi's transport in the store rather than
hardcoding a hash, takes the key from `JEV_API_KEY` and never from a literal, and re-runs the
threshold sweep in one command. Its **clean** fixtures are in the file and reproduce the three
false positives exactly (0.95 / 0.94 / 0.93); its **secret-shaped** fixtures are supplied at run
time with `--secrets-file`, because a literal `ghp_…` or `sk_live_…` is what this repo's own
pre-commit guard exists to refuse and it refuses them correctly even when the bytes are fake — the
seven shapes are described in the file's header instead. That is a constraint worth knowing: a
secret-detector test suite cannot keep secret-shaped literals in the tree it guards.

**P6 is measured on two paths.** `/health` answered 200 in **54 ms**. Real adjudications, all 200:
**0.40 s and 0.42 s** from the llm01-side workspace (LAN/mesh), **0.55 s and 0.59 s** from a second
host over a different route. **Remeasured 2026-12-12 from a third position, and it is the slowest
yet: **p95 495–965 ms, median 403–797 ms across three runs of the same 16-adjudication set**
from a Coder workspace whose
route to the home LAN is the mesh (`192.168.0.29 via 10.62.0.1`) and which reached the classifier
at its public address (`jev.titan.arrieta.eu` → `37.187.159.156`). That is the public-internet class
P6 asked to be named separately. **The spread is the finding, not the number:** the same script,
same host, same endpoint returned a p95 of 965 ms and a p95 of 495 ms, so §2b's **p95 ≤ 1000 ms**
gate has anywhere from **35 ms to 505 ms** of margin on this path depending on when it is
measured, and a
single-sample claim of "965 ms" overstates the precision available. What can be said is that the
gate is not comfortably clear of the observed range, and that `TIMEOUT_MS = 1500` sits only 535 ms
above the worst p95 seen. The 0.40–0.42 s figure above is roughly half this one, so the two are
different network
positions and neither supersedes the other; the constant must be set from the slowest class, not the
nearest one. A laptop observation exists (§6.2: 1042/1012 ms, above the gate on its own) against
the default titan endpoint, but the route it took — mesh or public internet — was not recorded, so
it is assigned to no class here and is not in the margin above; §9 bullet 7 says a laptop over the
public internet is a real route for two hosts, and that figure is still missing. The 28-130 ms figure in §1 is server CPU, not client wait — the
difference is the network, and it is an order of magnitude. That puts `TIMEOUT_MS = 1500` at
roughly 2.6x the slower of the two samples — **n = 2 per path**, which is not the support a
two-decimal ratio implies, and §9 bullet 13 says the ratio is not the trigger anyway: the
review trigger is the timeout rate. Worth noting from the same four calls:
the probability was bit-identical every time (`0.9075977819470679`) — **on that input**, which is one
input. Decision 18's memo rests on determinism; P8 is what would establish it.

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
   before the first assistant message **and** before the first `model_change`. It is the
   **later** of the two: a clean session, `/model remote`, then a tool call must resolve
   to remote, not to the provider the last assistant message named (decision 5, B1 of
   round 4)
9. resume, reload and fork re-derive taint from the conservative arm — recorded
   `secret-routing.taint` entries plus the shape replay, with `secret-routing.clear`
   ignored — and heal a branch whose last routing entry predates the shape match by
   appending one taint entry, so the live readers gate from then on (assertion 23)
10. a host with no `providers.typesafe` in `models.json` registers nothing and changes
    nothing
11. tainted + select `route/auto` → allowed, and dispatch is local
12. a result with more than `MAX_WINDOWS` **hits** (the unit decision 16 sets) taints
    without adjudication, and the content is withheld on a remote provider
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
20. `/secret-guard-clear` lets `route/auto` dispatch remote on the next request and
    releases the fingerprinted reads it covers, replacing their placeholders with a
    retryable notice. A `resume` afterwards warns once from the **conservative** arm —
    the transcript still holds the secret — while the live readers stay cleared; that
    asymmetry is intended and is what this assertion checks
21. a turn with more than `MAX_PER_TURN` hit-bearing results admits exactly 12
    adjudications and taints the rest; the turn completes, and no result is dropped
    (a stubbed classifier records the admitted count, not wall-clock time)
22. a remote secret read that the live gate **blocks** leaves the session untainted: no
    `secret-routing.taint` entry is written and the footer does not claim secrets in
    context (the hot fold does not replay request shapes)
23. a resumed transcript recorded before this change, whose branch carries a shape match and
    no routing entry, gains exactly one `secret-routing.taint` entry; a second resume adds
    none; a branch whose **only** routing entry is a `clear` that **predates** the shape match
    gains exactly one (this is the case the presence test silently drops); and a branch whose
    `clear` **postdates** the shape match gains none. The heal applies only when the
    conservative arm's trigger came from a shape replay, so a branch whose taint came from a
    recorded entry gains nothing. **Done 2026-12-12** — the presence test passed the second
    clause and failed the third; the check that fails against it is "a clear that predates the
    shape match still heals"
24. `/route-pin local` sends a **clean** session to a local candidate for a `reason: "user"`
    request, and `/route-pin off` returns it to the scope's first remote — the pin is not
    only exercised in the tainted case
25. **done 2026-12-12.** `dispatchedProvider` is the later of `model_change` and the last assistant message at
    the `tool_call` gate specifically: switch to remote on a clean session, then issue a
    gated read, and it is refused. This is the assertion that closes round 4's B1
26. **done 2026-12-12.** a `model_select` on a clean session followed by a gated read does not admit the read on
    the strength of a stale assistant message (the same rule, asserted at the gate rather
    than at the helper)
27. `pi.extraProviders.typesafe` with no key: the detector registers on presence, every hit
    takes the `unavailable` fail-open path, and exactly one notify is issued (§6.1, §7)
28. tainted session, scope with **no** local chat provider: `route()` refuses the dispatch
    and never returns the previous remote model (round 4's B2)
29. the Nix derivation emits no `route/auto` for a host whose provider set has no local
    chat provider, and emits it when one exists (§6.1)
30. the per-turn budget resets on `agent_start` as well as `input`: a turn that spent its
    budget is followed by an extension-command run whose results are still adjudicated
31. a memo verdict does not survive a classifier swap: changing the **served** model echoed in
    the classify result, the prompt text or `CONFIDENCE` invalidates it, while requesting the
    same alias with a different model behind it must not reuse the cached verdict
    (decision 18). A stub whose echoed model differs from the requested alias is what makes
    this fail for the right reason. **Done 2026-12-12.** The key is
    `hash(windows ‖ served model ‖ prompt text ‖ CONFIDENCE)`, with the alias as the fallback
    when the result echoes nothing; the prompt text is now written once and shared by the call
    and the key, so rewording the question or retuning `CONFIDENCE` invalidates the cache
    instead of silently outliving it. See §5a for the one window this does not close
32. the scan entry records suppressed hits on a vetoed result (count and signal names), so
    §9 bullet 18's trade is measurable (§6.2). **Done 2026-12-12** — `suppressed` and
    `suppressedSignals` on every scan entry, non-empty on a veto, and a veto still spends no
    adjudication
33. a session whose resolved scope names a remote provider absent from `piZdrRemoteModels`
    produces exactly one `session_start` notify naming that provider, changes no routing, and
    produces no notify when every remote in scope is on the list (G6's warning, §6.4)
34. with no virtual model registered, selecting `route/auto` renders the footer and the
    resumed-session warning as REMOTE, and the route-aware refusal names `/model` and
    `/secret-guard-clear` rather than a command no extension registers (§7, §6.2)
35. when the classifier is unavailable, the notify and the status line name each other: the
    footer does not read "remote" alone (§9 bullet 20). Executable — the harness captures
    `ui.notify`
36. a secret verdict answered from the verdict memo is **not** a second observation: over a
    session where one file is read twice, criterion 1 counts one secret verdict, reports the
    cached copy separately, and does not offer it for labelling. Executable — the harness reads
    the same bytes twice and the reader is run over what it appended (§2b row 1)
37. a withhold that came from a budget, not from the classifier, is counted beside criterion 1
    and not inside it. Executable — a nine-hit result trips `MAX_WINDOWS` on a remote dispatch
    and the reader reports `budgetWithholds: 1`, `secretVerdicts: 0`, and on a local dispatch,
    where nothing is withheld, `budgetWithholds: 1` with `withheld: 0` (§2b row 1)
38. a veto that discards a credential-shaped signal fails the gate on **kind**, whatever the
    ratio around it, and a veto over ciphertext entropy alone passes however many matches it
    discarded. Executable — the harness reads a generated sops file of realistic size (the toy
    `data:abc` fixture is what let the previous metric fail in production while passing here),
    and a second fixture carries the `AGE-SECRET-KEY-` signal name inside a `ENC[` result
    (§2b row 4)

## 11. Files touched

| File | Change |
|---|---|
| `modules/home-manager/pi/default.nix` | `pi.classifier.baseUrl` and `pi.classifier.apiKey`; the `typesafe` override inside `lib.optionalAttrs`; `route/auto` in `enabledModels` under the same condition; the `enabledModels` filter; `piExtensionNames` |
| `modules/home-manager/pi/extensions/local-models.ts` | **new file, not yet created**: `localChatModels(ctx)` and `probeCredentials(models)`, extracted from the candidate logic duplicated in `compaction-summarizer.ts`. Imported by the router and the summarizer; **not** by the guard, and not added to `piExtensionNames` — it is a library, not a registered extension |
| `scripts/scan-log-report.mjs` | **landed 2026-12-12, criteria re-cut 2026-12-13**: the reader that computes §2b's five criteria over session JSONL. Without an owner and a script, a rate-based gate is a rate nobody computes. Criterion 1 divides by non-cached `verdict: "secret"` adjudications with cached re-reads excluded and budget withholds reported beside them; criterion 4 is a kind gate on `suppressedSignals`, not a rate; `--gate` fails closed on `unmeasured` / `insufficient sample` / `no data`; label keys are `<session>#<id>`. Its contract with the detector is under test — the test feeds it entries a live harness appended, rather than a fixture that would pass even if the two disagreed |
| `modules/home-manager/pi/extensions/secret-routing.ts` | **landed** — detector, to spec. The router half is pending: `registerVirtualModel`, `route()`, `/route-pin`. The verdict memo keys on `hash(windows ‖ served model ‖ prompt ‖ CONFIDENCE)`, a vetoed result logs its suppressed hits, and the adjudicate entry carries §2b's fields: `adjudicateMs`, `queueMs`, `withheld`, the dispatched provider, the prefilter `signal` that got the result adjudicated (the labelling sample prints it, and the content is deliberately never logged, so without it the operator judges "secret or not" blind), and `cause` on every `unavailable` |
| `modules/home-manager/pi/extensions/sops-routing-guard.ts` | `dispatchedProvider`; the two-armed derivation — `taintFromTranscript` (conservative, ignores clears) plus `sessionTaint` (branch fold over the three routing customTypes only, no shape replay, reset-aware, memoised incrementally on the `{leaf, index, lastId}` key canonicalised in §3, returns `{ tainted, trigger?, from? }`); one-time heal at `session_start` **by ordering — the last routing entry of either kind predating the shape match, and only when the conservative trigger came from a shape replay** (landed 2026-12-12); three live readers changed to `sessionTaint`; the G6 scope-vs-`piZdrRemoteModels` notify at `session_start` (assertion 33); **`sessionTaintedWithSecrets`, `taintReason` and `taintedFromModel` deleted**, with the taint entry carrying `{ reason, from }`; the clear appends a `secret-routing.clear` entry **and its confirm text, its two notifies and the module header comment are updated** (they currently say the clear cannot survive a restart); `model_select`'s routable target and `previousModel ?? from` revert; `updateStatus` renders the pin as well as the taint; chat-filtered, route-aware `localHint()`. `secretReasonForToolCall` is unchanged, `replay: boolean` and all |
| `modules/home-manager/pi/extensions/sops-routing-guard.ts`, `readLocalProviders` | **not changed, and the coupling is deliberate**: it is the function that makes `typesafe` "local" (§9 bullet 11). Listed so the next reader finds it |
| `modules/home-manager/pi/extensions/compaction-summarizer.ts` | **not modified, and that is load-bearing**: it keeps calling `taintFromTranscript`, whose conservative arm ignores `secret-routing.clear`, so a clear cannot un-gate remote compaction. Its `providerIsLocal(ctx.model?.provider)` site is left alone because it asks which provider serves the summarisation call, not which provider the router would select — which under `route/auto` means the summarizer always reads `"route"` as remote. That is recorded in §9 bullet 12, not fixed here. Note also that `localSummarizers()` filters by declared-local provider only, so `typesafe/jev-latest` becomes a summarizer candidate that is **not filtered by model type** (`localSummarizers()` filters on provider membership only). Whether it sorts last on `contextWindow` is **unmeasured**: if it does not, a clean-session compaction sends a transcript digest to the classifier endpoint, which contradicts §9 bullet 7's "holds no chat context". Filter by model type in the phase-2 step or measure it. On a host whose only declared provider is `typesafe` it would be the only candidate, so compaction tries a classifier, fails, and cancels — still the safe direction, since a tainted session's candidate list never contains a remote |
| `modules/home-manager/pi/AGENTS.md` | the monotonic rule, the two hatches, and the withheld-result behaviour |
| `scripts/pi-secret-guard-tests.mjs` | §10 assertions, plus the virtual-model seam assertions 5-8, 11, 17-18 need (capture `registerVirtualModel`; fake `ctx.scopedModels` **landed 2026-12-12** and `ctx.modelRegistry`) |
| `scripts/pi-secret-guard-tests.sh` | **landed**: it exports three extension paths (`GUARD`, `COMPACTION`, `SECRET_ROUTING`, `:16-18`), existence-checks each, and passes all three to the `.mjs`. §10's load smoke test asserts the detector registered |
| harness seams | `pi-secret-guard-tests.mjs` has **two** fake contexts — the guard harness's `ctx` and the summarizer section's local `mkCtx`. **Inventory, by symbol** (the line numbers this row used to quote had drifted by 14-61 and are dropped rather than re-pinned): `sessionManager.getBranch`, `getLeafId`, the `modelRegistry.classify` stub with recorded `(model, context, options)`, `findOfType` with recorded arguments, `appendEntry`, `registerEntryRenderer`, `registerCommand`, the `registerVirtualModel` capture, `on("input")`, and two **`ui.notify` captures** that existing assertions already read. **One gap remains: there is no fake `ctx.scopedModels`**, and assertions 6, 24 and 28 depend on it. **Closed 2026-12-12** — the harness now exposes `ctx.scopedModels` with pi's own shape (`readonly ScopedModel[]` of `{ model, thinkingLevel? }`, frozen on read, empty meaning unscoped rather than forbidden) and a `setScopedModels` setter that accepts bare models or pinned-thinking entries; seven checks pin it. Assertions 6, 24 and 28 stay red, but for the remaining reason: no router is registered. An earlier revision of this row claimed the router seams, the notify capture and the third loader were missing — they are not, and repeating that claim would have an implementer rebuild four existing seams and skip the notify assertions as untestable. One claim this row made is **unverified and should not be repeated without checking**: that `modelRegistry.find` is blanket-truthy so assertion 17 cannot fail; the `find` stub found on inspection is a catalog lookup returning `undefined` on miss |
| `npm:pi-secret-guard@1.2.15` | **audit item, not a change**: installed on every host (`default.nix`, the `piExtensionPackages`-style npm entry), registers a `tool_result` handler rewriting `content` over 150 KB, third-party, handles secrets, absent from this design's inventory until round 4. §7 row, §9 bullet 24 |
| `home/hosts/*/userOptions.nix` (the host option files) | opt-in per host, and the key `!command`. **As of 2026-12-14 three hosts opt in: `macbookpro`, `macbookair` and the `coder-workspace-titan` workspace**, with `pi.classifier.apiKey = "!security find-generic-password -a javier -s jev-classifier -w"` — the same keychain idiom as `pi.publicApiKey`, so the key is created by hand on each machine and is not in Nix. `coder-workspace-titan` was added on 2026-12-14 rather than left off: it is the operator's daily driver, so the §6.3 false-positive mode (text *about* credentials scoring 0.93+) can cost a confused turn mid-task there, but it is also the host on which jev is reached in-cluster rather than over the WAN, so it is the only opted-in host where §2b's 1 s latency row has a chance. Its key is a file in the workspace's persistent home (`~/.config/jev/classifier-key`, created per workspace, not in Nix) and `pi.classifier.baseUrl` points at `http://jev.apps.svc.cluster.local/v1`; a missing file fails open rather than disabling the detector. The cost of the two laptops is that §2b's sample grows only when they run pi, so the gate there becomes measurable later than on the busy host |
| `docs/superpowers/specs/2026-12-10-pi-classifier-taint-routing-design.md` | this document |

## 12. Review outcome and open follow-ups

Reviewed three times on 2026-12-11 and twice more on 2026-12-12, six passes each — initial zoom out, comprehension,
design/structural/style critics, and an intermediate zoom out that audited the first
four. Round 1's reports are in `docs/superpowers/reviews/2026-12-10-pi-classifier-taint-routing/`,
round 2's in `round2/`, round 4's in `round4/` and round 5's in `round5/` beside them.

Round 5's dominant finding was that round 4's fixes were written as **landed** when four of
them were prose-only: `dispatchedProvider` still reads the bare last assistant message, the
heal is still a presence test, the verdict memo still keys on the payload hash, and a vetoed
result still logs no suppressed hits. This revision is the pass that separates **specified**
from **landed** throughout — §5a is that ledger, and every claim of the form "the shipped
code already does X" was re-checked against the tree rather than against the previous draft.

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

The round-4 pass — blind, five of five stages, reconciled against the shipped code rather than
against the earlier rounds — raised five blockers and thirty majors, and broke the convergence shape
round 3 had reported: two of its blockers were genuinely new rather than consequences of earlier
fixes. What this revision changes from it, by blocker: **B1**, `dispatchedProvider` is now specified
as the later of the last `model_change` and the last assistant message everywhere it is read,
including the `tool_call` gate, and assertions 8, 25 and 26 pin it — the previous text stated the
correct rule for `session_start` and a weaker one for `tool_call`, and the shipped code has the
weaker one. **B2**, the router's fallback is now branch-dependent: the clean branch may return the
previous model, the tainted or pinned branch refuses rather than re-dispatching a remote while
tainted, and Nix does not emit `route/auto` for a host with no local chat provider (§6.1, §6.3,
§7, assertions 28-29). **B3**, §6.1 no longer claims the extension checks the API key at load — it
cannot; registration is presence-only, and the `extraProviders` shallow-merge hole is recorded as a
§7 row and assertion 27 instead of being wished away. **B4**, the document now says what has landed:
phase 1 exists on this branch, phase 2 does not, and §5a, §6.1, §6.4 and §11 were rewritten to match
the tree rather than the plan. **B5**, the one-time heal is an ordering test, not a presence test,
because a presence test never fires on the cleared pre-change transcripts it was written for.
Majors, in brief: the memo key carries the classifier and the prompt (decision 18, §9 bullet 21);
the per-turn budget resets on `agent_start` too (§6.2, bullet 23); the budget caps are named as
correctness caps with a decoupling path (bullet 19); the classifier call takes its options as a
third argument and guards the answer's type (§6.2); the veto log carries suppressed hits (bullet 18,
assertion 32); `pi-secret-guard@1.2.15` enters the inventory (§7, bullet 24); the published accuracy
figures are marked as whole-file benchmarks, not this call shape (§3, §8, bullet 25); P3, P5, P6 and
P7 are rewritten to measure what the design actually depends on, and P8 added; §2b turns phase 1's
"read the log" into numbers and phase 2 into a build-or-cancel decision. Reports and the reconciled
list: `round4/` beside the other rounds.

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
   rates. **Added 2026-12-12, after P1b: the operator should decide this knowing a
   threshold may not be the lever at all.** On a first labelled sample (§6.2), three of
   nine clean fixtures scored 0.934–0.953 and no value in 0.5–0.9 moved a single verdict.
   If real sessions reproduce that mode, the decision is a criteria-text or prefilter
   change, and `CONFIDENCE` becomes a knob that trades misses against a false-positive
   floor it cannot lower.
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
7. **Phase-1 code that is specified and not implemented.** None. All four items closed on
   2026-12-12: `dispatchedProvider`'s `model_change` term, the heal's ordering test, the
   classifier-carrying memo key, and the suppressed-hit log on a veto. §6.2's other logging
   fields — `adjudicateMs`, `queueMs`, `withheld`, the dispatched provider, and `cause` on every
   `unavailable` — and the `scripts/scan-log-report.mjs` reader that consumes them landed the
   same day, so §2b's gate is now computable end to end.
