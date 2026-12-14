# Phase-1 code gaps — implementation plan

Spec: `docs/superpowers/specs/2026-12-10-pi-classifier-taint-routing-design.md`.
§5a of that spec is the ledger; this plan is the work that closes it.

Origin: the round-5 Goldfish review (2026-12-12) found that four of round 4's fixes were
written into the design as **landed** when they were prose-only. The design now says
"specified, not implemented" in each place. This plan is the implementation half.

Nothing here is phase-2 (router) work. Phase 2 is gated on §2b's measured criteria and is
not scheduled by this document.

## Ground rules

- Work in a fresh worktree off `origin/main`, not in the primary checkout.
- Tests: `scripts/pi-secret-guard-tests.mjs`, run through `scripts/pi-secret-guard-tests.sh`.
  No assertion may touch the network; `modelRegistry.classify` is the stub point.
- Each task is one commit, with the assertion it turns green named in the message.
- Do not push without explicit operator confirmation (repo AGENTS.md).

## Task 1 — `dispatchedProvider` must consider `model_change` — **DONE 2026-12-12**

**Blocker R5-B1.** `modules/home-manager/pi/extensions/sops-routing-guard.ts:686-703`.

Today the helper walks the branch and returns the provider of the **last assistant
message**. The spec (decision 5) says the dispatched model is the **later** of the last
`model_change` entry and the last assistant message. `model_change` appears at `:824` and
`:883` in comments and in no code.

Why it matters: an operator who switches to a remote model on a clean session and then
issues a gated read is judged against the stale assistant message, so the read is admitted
as if still local. That is the bypass the helper exists to close.

Fix: done.

- Walks the branch once, recording the index of the last `assistant` message with a
  `provider`/`model` pair and the last `model_change` with a `provider`/`modelId` pair, and
  returns whichever is later. `EntryLike` gained `provider`/`modelId`.
- A `model_change` naming `ROUTER_PROVIDER` resolves to `undefined` (unknown, treated as
  remote) rather than falling back to the older answer.
- No memo to invalidate: `dispatchedProvider` has none. `sessionTaint`'s memo keys on the
  branch leaf and is unaffected.

Tests: six checks added under `assertions 8, 25, 26` in `scripts/pi-secret-guard-tests.mjs`;
all pass, and **four of the six fail against the previous body** (verified by stashing the
fix and re-running: 292 passed, 0 failed with the fix).

## Task 2 — the one-time heal is an ordering test — **DONE 2026-12-12**

**Blocker R5-B2.** `sops-routing-guard.ts:866`, with `hasRoutingEntry` at `:784`.

Today: `if (!hasRoutingEntry(ctx))` — a presence test. Spec §3 and §6.4 require: the
conservative arm is tainted **and** the last routing entry of either kind on the branch is
**older than** the shape match.

Why the presence test is wrong, not merely weaker: a pre-change transcript that has been
cleared once carries a `clear` entry forever, so "no routing entry of either kind" is false
for exactly the resumed sessions the heal exists for. Those sessions gate on nothing.

Two further limits, both implemented:

- the heal applies **only** when the conservative arm's trigger came from a shape replay.
  When it came from a recorded routing entry there is nothing to heal, and treating it as a
  shape match appends a duplicate taint on every resume.
- a `clear` that postdates the shape match must leave the session cleared.

Fix: `taintFromTranscript` keeps its exported signature and wraps a `taintReplay` that also
reports **what it keyed on** (`entry` / `shape` / `unknown`) and **where**; `healApplies`
consumes it.

- `source !== "shape"` → no heal.
- the last routing entry of either kind **on the current branch** is located in the array the
  replay walked, and must sit before the shape match. A clear on an abandoned branch does not
  count — it is not the operator's decision about this branch.
- unreadable branch or entries, a routing entry with no id, or one that cannot be located in
  `getEntries()` → no heal. Guessing that it predates the shape match is how a clear gets
  silently undone.
- `hasRoutingEntry` is deleted rather than left beside the new test: two authorities for one
  condition is how this file acquired the bug.
- The export contract holds — `compaction-summarizer.ts` still imports `taintFromTranscript`
  with the same `string | undefined` signature.

Tests: five checks added beside the existing heal block. All pass; **the discriminating one
fails against the presence test** — "a clear that predates the shape match still heals"
(verified by stashing the fix: 295 passed, 2 failed). Suite total with the fix: 297 passed,
0 failed. Assertion 23's other clauses — pre-change heals once, second resume heals nothing
— were already covered and still pass.

## Task 3 — the verdict memo key must carry the classifier, prompt and threshold — **DONE 2026-12-12**

**Blocker R5-B3 (memo half).** `modules/home-manager/pi/extensions/secret-routing.ts:289`.

Today the memo keys on the payload hash alone. Spec decision 18 requires
`hash(windows ‖ served model ‖ prompt text ‖ CONFIDENCE)`.

"Served model" is the model name echoed in the classify **result**, not the alias passed to
`findOfType` — `jev-latest` is an alias, so a swap behind it leaves an alias-based key
unchanged, which is the swap the key exists to detect. Fall back to the alias only when the
result echoes nothing.

Test (assertion 31): a stub whose echoed model differs from the requested alias must not
reuse a cached verdict.

Fix: the key is `hash(windows ‖ modelTag ‖ instructions ‖ criteria ‖ CONFIDENCE)`, where
`modelTag` is the last **served** model the memo was keyed against, falling back to the alias
before the first result arrives. `ClassifierResult.model` is only known after the call, so a
change invalidates by dropping every entry rather than by re-keying, and the result that
learned the new name is not memoised under the stale tag. The question text moved out of the
`classify()` call into constants shared with the key, so rewording it or retuning `CONFIDENCE`
invalidates the cache instead of silently outliving it.

**Residual, documented in §5a rather than hidden:** the memo is consulted before the call, so a
mid-session alias repoint is caught on the first non-cached adjudication, not at the swap.

Four checks added. **Two fail against the payload-only key** (stashed: 299 passed, 2 failed);
with the fix the suite is 301 passed, 0 failed.

## Task 4 — a vetoed result must still log its suppressed hits — **DONE 2026-12-12**

**Blocker R5-B3 (log half).** `secret-routing.ts:191` returns `hits: []` on a veto, so the
scan entry records zero.

Spec §6.2 and §9 bullet 18: a veto returns before hit evaluation, so without the suppressed
list the log reads "no evidence of a problem" at every true rate and the accepted trade is
unmeasurable. Record **count and signal names only** — no content, no adjudication, no
taint.

Test (assertion 32).

Fix: `scanText` collects hits **before** the veto branches return, via a new `collectHits`
helper, and the veto branches return them as `suppressed`. The scan entry gains `suppressed`
(count) and `suppressedSignals` (deduped, sorted names) on every result — zero and empty when
there is no veto. No content, no adjudication, no taint: a veto still spends no classifier call,
and the extra work is prefilter-only, in-process, on bytes already in memory.

Three checks added; **two fail against the old body** (stashed: 302 passed, 2 failed). With the
fix: 304 passed, 0 failed.

## Task 5 — the four §2b gate fields, and the reader that consumes them — **DONE 2026-12-12**

§2b's acceptance criteria are currently uncomputable: nothing logs what they are computed
from. Add to the adjudication entry:

- `adjudicateMs` — wall time of the `classify()` call.
- `queueMs` — wait for a `MAX_CONCURRENT` slot. (Prefilter `ms` is sub-millisecond; it
  passes the latency gate vacuously.)
- `withheld: true` plus the dispatched provider — the denominator of the false-positive rate.
  **Superseded 2026-12-13**; see the addendum. The fields shipped as written; what they *mean*
  changed.
- `cause: "timeout" | "error" | "no-model" | "shape"` on every `unavailable`, and
  `cause: "throw"` on the fail-closed catch entry (not a classify observation).

The failure path appends one entry per gated result; a throw that writes nothing puts the
denominator and the numerator in different logs.

Then a reader script (`scripts/scan-log-report`, name to be chosen) that computes §2b's five
criteria over session JSONL. Without an owner and a script, a rate-based gate is a rate
nobody computes.

**Landed as `scripts/scan-log-report.mjs`.**

What shipped:

- `adjudicateMs` and `queueMs` on every adjudication that made a call. A cached verdict carries
  neither, because it made no call and waited for no slot.
- `withheld: true` plus `provider` on the adjudicate entry. The withhold is now decided **before**
  the entry is written — writing the entry first and the outcome later is how the numerator ends
  up in a different log from the denominator. `provider` is on every entry, not only a withheld
  one, so the false-positive sample is reviewable per destination.
- `cause: "timeout" | "error" | "no-model" | "shape"` on every `unavailable`.
- the **throw path writes an adjudicate entry too** (`cause: "throw"`, `why: "detector threw
  before a verdict"`; `throw` so criterion 2 does not count it as a call, and so a taint-append
  failure after a verdict does not count the same call twice). Before this, the results that never
  reached a verdict were absent from the same log their denominator lives in, and every rate was
  computed over a population with the failures quietly removed.

**One inference, recorded where it can be found.** `ClassifierResult` has no field distinguishing
a timeout from another error, so `cause` is derived: `aborted` is attributed to the one deadline
this call sets (`timeoutMs`), and an `error` counts as a timeout only when its message says so.
Probe P6 would replace the inference with a measurement; until then a laptop on a hotel wifi and
a dead endpoint are separated by a string match.

The reader computes all five criteria, prints the secret-verdict sample for labelling, and takes
verdicts back through `--labels`. An unlabelled sample is **unmeasured, never zero**. `--gate`
makes the exit status mean the verdict.

Nine checks added; **eight fail against the previous body** (stashed: 305 passed, 8 failed).
Suite with the fix: 322 passed, 0 failed. The reader's test feeds it entries a live harness
appended rather than a hand-written fixture — the point is the writer↔reader contract, and a
fixture would pass even if the two disagreed. **That claim was only half true when written**: the
remote-dispatch fixture was harness-built, but the local-dispatch and veto fixtures were typed by
hand, which is what let two of the criteria below be wrong while the suite was green. Corrected
in the addendum.

## Task 6 — evidence the design ships without

Run on a live host; each result goes back into spec §10 as an artefact, not a claim.

**P1b ran 2026-12-12 and passes** — it needed a key, not a host: the endpoint is reachable from a
Coder workspace and the key decrypts from `k8s-titan`'s `jev-secrets.yaml`. Run through pi's own
`classify()` rather than `curl`, 16/16 returned `type: "bool"` with a numeric probability; the
`noul` tag is wire-only and pi maps both ways. Two findings came out of it that matter more than
the probe itself — the clean/secret distributions overlap in a way no `CONFIDENCE` fixes, and the
p95 from a public-internet position ranged 495–965 ms against a 1000 ms gate. Both are recorded in
spec §6.3, §2b and §10.

| probe | question |
|---|---|
| **P1b** | **done 2026-12-12.** Does a real `classify()` against the endpoint return `answers.secret.type === "bool"`? It does — see §10 results. The `noul` P1 saw over raw `curl` is the wire tag; `system-one-shared.js:101-107` maps out, `:49-55` maps in |
| P3 | under `route/auto`, does `dispatchedProvider(ctx)` name the physical model across a switch-then-tool-call sequence? |
| P5 | does `model_select` stay silent across router dispatch, and does the classifier answer the §6.2 call shape with a usable probability? |
| P7 | does the endpoint log no request bodies? Produce the artefact (config or log inspection), not an assertion of faith. |
| P8 | is the classifier bit-identical across ≥ 50 varied inputs, including one across a model swap behind the alias? |

## Task 7 — design decisions this plan cannot make

Carried in spec §9 and §12; each needs an operator call, not an implementation:

1. **Rollback is a taint-losing event.** A comin health-gate rollback reverts extension code;
   decision 4 made the ledger the truth and deleted the module flag, so a session whose only
   carrier is a `secret-routing.taint` entry reads **clean** under a rolled-back guard. The
   heal is one-directional. Proposed close: a rolled-back guard treats a `secret-routing.taint`
   it did not write as a taint. Needs a decision on entry forward-compatibility.
2. **Kill path.** The only off switch is `pi.classifier.apiKey = ""` — a commit plus a
   comin build-and-switch per host, where comin can be stuck or suspended (issue #159).
   Spec §9 bullet 28 proposes a session-level circuit breaker after N consecutive
   `unavailable` results.
3. **MacBooks.** On `macbookpro`/`macbookair` the only "local" provider is
   `llm01-halogen-public` — a public WAN route. `/route-pin local` there sends
   secret-bearing context over the public internet in TLS. Accepted in spec §9 bullet 27;
   whether the footer should name the route class it will use when tainted is open.
4. **`local-models.ts`** is a new file the spec's §11 now carries a row for
   (`localChatModels(ctx)` + `probeCredentials(models)`), extracted from
   `compaction-summarizer.ts`. Phase-2 work; do not start it before the router.
5. **Harness**: add a fake `ctx.scopedModels` — the only remaining seam gap; assertions 6,
   24 and 28 depend on it. **Done 2026-12-12.** The fake carries pi's own shape —
   `readonly ScopedModel[]` of `{ model, thinkingLevel? }`, frozen on read — and models the one
   trap a naive fake would hide: **empty means nothing was scoped, i.e. every model is usable**,
   not "nothing is allowed". A router that read empty as an empty allowlist would block every
   dispatch on an unscoped host, and a fake that only ever held a populated list would let that
   ship. Frozen on read because pi's is `readonly`: the obvious candidate-sort, an in-place
   `.sort()`, now throws in the test instead of reordering the session's scope for every later
   reader. Seven checks pin the shape; assertions 6, 24 and 28 stay red for the remaining reason —
   no router is registered.

## Addendum — 2026-12-13: two of the criteria this plan defined did not measure what they claimed

A review of the landed reader found three defects, each of which could have been reported as a
pass on a gate that had not been measured. They are recorded here rather than quietly edited out of
Task 5, because Task 5 is what shipped them.

1. **Criterion 1 divided by a population that included repeats of one judgement.** The verdict memo
   answers a re-read of the same bytes with the same verdict and no request, and the handler logs
   it anyway. Four reads of one file were four `secret` entries and one classifier call, so the
   ≥ 20-label sample could be satisfied by 20 copies of the same text and the rate computed from
   n = 1. Cached verdicts are now excluded from the denominator, the timeout and latency rows
   already excluded them, and the count is reported as `cachedSecrets`. The sample is
   **non-cached**, not distinct content: the memo is per session and no content digest is logged,
   so identical content read in separate sessions still counts again.
2. **`withheld` is not a subset of `verdict: "secret"`, and a budget verdict is not a subset of
   `withheld`.** A budget verdict carries the verdict string
   `budget exceeded` or `turn budget exceeded` (`outcome` is the handler's in-memory field, never
   logged) — a prefilter-volume decision, not a classifier
   judgement — and on a local dispatch it sets no `withheld` at all. It is reported beside
   criterion 1 as `budgetWithholds`, from the verdict string, and kept out of the classifier's
   false-positive rate.
3. **Criterion 4's unit was match occurrences, and ciphertext is mostly matches.** One read of this
   repo's own `secrets.yaml` records **117 suppressed matches**, so a suppressed-over-seen ratio is
   dominated by content the veto was right to drop: a veto that discarded a real private key
   diluted below 1% in that population — one credential among 117 suppressed matches, before the
   seen hits join the denominator — and passed a 2% bar. The criterion is now a **kind** gate —
   any credential-shaped signal in `suppressedSignals` fails, one event is enough — with the ratio
   and the match count printed as context. A vetoed scan predating the `suppressed` field is `no
   data`, and `--gate` now fails closed on `no data` / `unmeasured` / `insufficient sample`.

The fixtures were the root cause, not a side issue: the sops fixture was `ENC[AES256_GCM,data:abc,
iv:def]`, which produces zero high-entropy runs, so the test could not see the multiplicity that
broke the metric. The block now generates ciphertext-shaped blobs and asserts the writer records
≥ 6 suppressed matches on it. Suite after the corrections, the round-2 fixes and the second
review round: 390 passed, 0 failed.

## Addendum — 2026-12-13, second review round: what the corrections still missed

A fresh review of the pushed head found these, and one more commit fixes them. Recorded here for
the same reason as the addendum above.

- **Criterion 2's denominator was every hit-bearing adjudication, including the classifier-free
  budget verdicts and `no-model` entries.** They carry `hits` but return before `classify()`, so
  they cannot time out: a budget-only log reported `0.00% pass` over adjudications with no call
  behind them, and one timeout beside 99 budget verdicts read as 1% under the 1% bar while the
  only call made had timed out. The population is now the calls, and §2b row 2 says so.
- **`--gate`'s `fail` and `insufficient sample` arms had no test** — deleting `fail` from the
  failing filter left the suite green — the reader's `"turn budget exceeded"` string had no
  fixture, and the newest-first sample test bypassed `readSession`, so dropping the parsed
  `timestamp` was silent.
- **The credential-set test was one-directional.** Deleting one member from `CREDENTIAL_SIGNALS`,
  or adding a signal to the writer, changed no assertion. It now classifies every name in
  `HIT_SIGNALS` against the set or an explicit exclusion list, and §2b row 4 states the blind
  spot: assignment-shaped names, the two header signals, the public key and the entropy
  pseudo-signal are not counted, so a veto that discards only those reports `pass`.
- **Malformed session lines never failed the gate**, and the session walk followed symlinks
  despite its docstring and could count one file twice against the 20-session floor. The gate now
  fails on a malformed line; the walk uses `lstatSync`, skips links and de-duplicates.
- Doc corrections: the §6.2 laptop latency figure is recorded as an unclassified observation
  (§10 P6's "No laptop-over-public-internet figure exists yet" now says exactly what is missing),
  the addendum no longer calls `outcome` a log field, and §11's drifted line numbers and stale
  line count are gone.

Suite after this round: **390 passed, 0 failed.**

## Addendum — 2026-12-13, targeted review of those fixes: the gate's arms and the walk

A focused review of the pushed head found the fixes still short in four places. One more commit
fixes them; the suite is **396 passed, 0 failed.**

- **`findSessionFiles` skipped a symlinked target**, so `--gate ~/.pi/agent/sessions` on a host
  where that path is a link reported zero files and a normal-looking "no data". Targets are now
  resolved with `realpathSync`; links *inside* the tree are still skipped, for the loop and
  duplicate reasons the docstring gives.
- **The malformed-line gate was unattributed, unbounded and miscounted read errors.** It failed on
  any bad line without naming the file, reported an unreadable session as a malformed line, and
  had no remedy for an append-only log. It now names the offending files, counts unreadable files
  under their own reason, and takes `--allow-malformed`, which prints the files it forgave and
  evaluates the criteria anyway — an unreadable file is never forgiven.
- **Criterion 2 still counted the catch entry.** `classify()` does not throw, so a throw before
  the call was not a call observation, and a throw after a verdict counted the same call twice.
  The catch entry now carries `cause: "throw"` and the denominator excludes it.
- Docs: §6.2 and §10 P6 now say the laptop endpoint is the default titan URL and that the
  unrecorded fact is the route, `queueMs: 0` no longer reads as "pure transport", row 2's "the
  throw path logs nothing" clause is replaced by the string-match caveat, and the stale `:199`
  reference in this plan is gone.

The gate's own arms are now tested: a `fail` criterion, an `insufficient sample`, an all-pass run,
and a malformed line inside the all-pass fixture, whose removal of the malformed arm would
otherwise leave the suite green.

## Explicitly not in this plan

- The router (`registerVirtualModel`, `route()`, `/route-pin`) and `route/auto` in
  `enabledModels`. Phase 2, gated on §2b.
- Widening the gated set beyond tool results.
- In-process adjudication.
