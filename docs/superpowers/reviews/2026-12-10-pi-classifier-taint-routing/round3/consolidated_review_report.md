# Pass 3 — Consolidated Review Report

Target: `docs/superpowers/specs/2026-12-10-pi-classifier-taint-routing-design.md` (965 lines).
Reports: `round3/zoom_out_report.md`, `round3/comprehension_report.md`, `round3/critic_report.md`,
`round3/audit_report.md` (the reconciler, whose deduplicated list and verdicts this report adopts).

**Scope note.** Three of the five stages ran. Structural and Style were not run: passes 1 and 2 both
put zero blockers and zero security findings in them, and this pass's value is in the contract and
mechanism findings above. Running them now would add layout and prose nits to a round that already has
more actionable findings than one revision can carry. They can run on the round-4 text.

## Verdict

**Converging. Five blockers, three of which the document's own prose already prescribes, and two of
which are decisions about one object.**

The decisive evidence is provenance, not count: **all five blockers and at least six of the eleven
majors are consequences of earlier fixes**, not surviving original defects. Round 1's problems were
structural — no runtime carrier for the options, a taint that could not be shared or re-derived, a
patch that refused the only safe destination — and none of those remain. What remains is a document
whose fixes were each correct at their call site and wrong at the rule, and the error shapes are now
narrow: "the fix landed in one of the two places the rule applies" (C1, C6, C7, C8) and "the fix added
a mechanism without its branch" (C4, C12).

## Blockers

| id | Finding | Provenance |
|---|---|---|
| C1 | `route()`'s fallbacks return a model that pi converts into a session-ending error response. With no previous model and no resolvable candidate there is no legal return at all — that corner needs a decision, not a rule. | repeat of round-1/2 M14 through the "never return nothing" fix |
| C2 | **The persisted clear un-gates remote compaction.** The summarizer imports `taintFromTranscript`; its clean path is `[...SUMMARIZERS, ...local]`. A local session's detector taint → clear → compaction ships the transcript, secret included, to `opencode-go`/`openrouter`. The shipped clear's header states the invariant being broken. **The most serious finding of the pass; must not be traded away.** | new, created by the round-2 persistence fix |
| C3 | The fold's scope is undefined and the cache key cannot see it: `getEntries()` covers abandoned branches, so a clear on A resets a taint on B; entry counts are invariant under `/tree` and change on every gated result. | new, created by ledger-as-truth + clear-as-entry |
| C4 | The hit-window budget exists in two incompatible semantics and its only executable artifact has no taint branch — read literally it implements the option decision 17 rejects. Assertion 12 tests a third behaviour. | repeat: round-1 B5's fix never landed executably |
| C5 | `taintFromTranscript` is not a function of the ledger: its grep arm stats and lists directories and fails closed, so making it the per-request predicate lets a deleted directory move a working session local mid-task. | new, created by the round-2 reader fix |

## Majors

C6 `typesafe/jev-latest` becomes a summarizer candidate — decision 14's exclusion holds for
`enabledModels` and nowhere else, and §11's "not modified" cannot be true (new) ·
C7 the claimed shared candidate function shares a predicate the callers do not share (repeat) ·
C8 empty `ctx.scopedModels` means "everything usable"; the prescribed fall-through would turn an
unscoped host into a permanent local pin (new) ·
C9 returning `request.thinkingLevel` on continuation/retry changes the physical level mid-turn — the
thing decision 12 exists to prevent (new) ·
C10 the re-scan belongs in `context_with_system`, which runs last; `context` does not (new) ·
C11 no per-turn adjudication budget, and wide prefilter × 8-window cap means an ordinary large file
taints without adjudication — the fail-closed outcome §8 rejected (repeat) ·
C12 `TIMEOUT_MS` fixed before P6 measures anything, and a timeout is fail-open with one notify (new) ·
C13 G6 "enforced" contradicts §9 bullet 5, and the repo already contains the check being declined
(`pi-secret-guard-tests.sh:70-121`) (repeat, narrowed) ·
C14 `// piExtraProviders` runs after the `optionalAttrs` gate, creating the half-configured state §6.1
says cannot exist (new) ·
C15 `inherit (piCfg.classifier) baseUrl` fails evaluation on the minimal opt-in: `pi` is freeform (new) ·
C16 §11 says the `.sh` is unchanged and the seam list omits `getBranch`/`classify`; `mkCtx` has neither
(new) ·
C17 no ledger entry schema and no return types for the three exports; four components must agree and
all three signatures require guessing (new) ·
C18 the document is now an implementation plan, and that is the *mechanism* producing C1, C4, C9, C12
(repeat, sharper).

Nits: memoisation is a fourth cache keyed on the wrong thing · the pin has no indicator · citations
drifted (`default.nix:331`, `:99-101`, `models-configuration.md:11/16`) · the Nix snippet is
fragmented and `apiKey = 123` would pass the gate · "restarting pi is the only recovery" is absolute ·
`taintFromTranscript` returns the first trigger, which stops being right once a reset exists · §6.5
describes the status quo as a change · phase 1 ships an unmatched `route/auto` in `enabledModels` ·
two typos in load-bearing sentences.

## The one decision that closes three blockers

C2, C3 and C5 are the same object: **what the derivation is.** Resolving them as three edits is how
round 3 arrived here. One statement closes them:

> The derivation has two arms. A **conservative replay** — the shape-table walk over all entries,
> filesystem reads included, no resets — used by `session_start` and compaction. And a **reset-aware
> fold** — recorded `taint`/`clear` entries over the current branch only — used by the live readers
> and the router.

That keeps the summarizer's invariant verbatim (C2), gives the clear branch semantics (C3), and stops
the filesystem from being a per-request predicate (C5). The cache key then follows: branch identity
plus the count of *recorded routing* entries, excluding log entries — which also fixes the quadratic
walk that the "log every scan" rule would otherwise have created.

## The unargued question: is the classifier justified?

**Unresolved, and the burden is on the classifier — but it is decidable without building anything.**

Read strictly against decision 3, the classifier is monotonic for *taint*, not for *withholding*: a
"clean" verdict releases content a prefilter-only design would have withheld. Its entire contribution
is availability — fewer false-positive blinds — bought with a new false-negative source (unmeasured
transfer, §9 bullet 1), a hosted endpoint holding candidate secret material, a per-host credential, a
WAN hop on the hot path, and the `!command`-cache trap.

The number that decides whether it is needed at all is **the prefilter's hit and false-positive rate on
this repo's own tool output**. It needs no labels, no jev and no `models.json` change — it is the
existing signal patterns over a corpus of real results. That corpus is the cheapest artifact in the
whole plan and it appears nowhere in the document, while the document itself says of its threshold "a
security-relevant constant with no value is a behaviour nobody can audit".

Three outcomes:

1. **Low FP rate** → prefilter-only is usable, the classifier's marginal value is near zero, and the
   right design deletes jev, `pi.classifier.*`, decision 13, P1/P2/P6/P7, the `stopReason` branch,
   §9 bullet 7 and roughly a third of §6.
2. **High FP rate** → the classifier is justified, but the number belongs in §1, and §9 bullet 1 stops
   being a footnote and becomes the design's central bet.
3. **Either way, a third option is missing and cheaper than both:** prefilter-only as phase 1, the
   classifier as a *conditional* phase 1.5 gated on that number. The phasing already separates
   detector from router; this adds one gate and keeps the credential, the egress and the
   trust-boundary widening out of everything that ships first — which is what §5a's "read its logged
   scans" precondition is actually good for.

## Gate for round 4

1. **State the derivation's two arms** (above). Closes C2, C3, C5 and two majors.
2. **`route()`**: next-candidate fall-through, then last dispatched model, then pi's error response as
   the one documented corner. Closes C1.
3. **The window budget**: a branch that taints on budget exceeded, before any slice; restart
   assertion 12 and add the deep-single-hit case. Closes C4.
4. **Six one-liners**: C8 (empty scope = everything), C9 (physical thinking level), C10
   (`context_with_system`), C13 (G6 wording plus the existing warning), C14 (gate order), C15
   (`or` default), C16 (harness seams in §11).
5. **Write the three signatures and the entry schema** (C17) before any of the above lands, or the next
   regression is guaranteed.
6. **Answer the classifier question with the measurement**, and add the §8 row either way.

## Measurement: the prefilter's hit rate on this repo (added after the audit)

The audit said the classifier's justification turns on the prefilter's false-positive exposure on real
tool output, and that the measurement needs no classifier, no labels and no config change. It was run
over the worktree's tracked text files, counting the document's hit signals per file and excluding the
`ENC[` veto. Method: `git ls-files`, skip binaries and files over 2 MB, one count per matching line per
signal, veto lines skipped.

| population | files scanned | ≥1 hit | >8 hits (the window budget) |
|---|---|---|---|
| all tracked text files | 263 | 44 (16.7%) | 4 (1.5%) |
| excluding review and spec artifacts | 251 | 32 (12.7%) | 2 (0.8%) |
| code only (`.nix`/`.ts`/`.py`/`.sh`/`.mjs`) | 151 | 16 (10.6%) | 1 (0.7%) |

**What it means.** Roughly **one file read in eight** trips the prefilter on ordinary repository
content. Because these are committed files in a public repo, **every one of those hits is a false
positive by construction** — there are no live secrets in them. So:

1. **Prefilter-only would withhold about 12.7% of file reads on a remote session, essentially all of
   them wrongly.** That is the "blinds the agent" cost §9 bullet 3 describes, now quantified. The
   classifier is therefore **justified, not unnecessary** — its job is to clear a hit population that
   is close to 100% false positives on committed files.
2. **The window-budget overrun is rare** — 0.8% of files, one file in the code-only population. C4's
   "budget exceeded → taint without adjudication" is therefore cheap and safe, and C11's "an ordinary
   large file taints" concern is real but small.
3. **The proxy's limits, stated:** it measures the prefilter, not the classifier; it approximates a
   `read` result rather than arbitrating one; it does not model the entropy window; and it cannot
   speak for untracked or decrypted content, which is where real secrets live. It is enough to answer
   the question the audit asked — whether the classifier is needed at all — and not enough to set
   `CONFIDENCE`.

**Consequence for §8 and §12 item 2.** §8 gains the row it was missing, with this number in it:
prefilter-only is rejected because it withholds ~1 in 8 reads at ~100% false-positive rate. §12 item 2
keeps the labelled sample as the phase-2 gate, but it is no longer the *justification* question — that
one is answered — only the threshold question.
