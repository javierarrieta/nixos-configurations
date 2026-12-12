# Pass 3 — Stage 5 Initial Zoom Out Review (blind)

Target: `docs/superpowers/specs/2026-12-10-pi-classifier-taint-routing-design.md` (965 lines).
Reviewer: `egm-zoom-out` (`zoom-out-standard`). No access to `docs/superpowers/reviews/`.
Three cosmetic edits (review-history sentences in decision 4 and a §7 row; decision 15 aligned
with §6.4) landed while it read; none changes behaviour.

Verified in source for this record: the guard's clear comment ("does not persist, so
resume/reload/fork re-derive the taint from the transcript… compaction stays transcript-gated"),
the summarizer's clean path (remote `SUMMARIZERS` first, described in its own comment as "the
higher-priority remote one"), and `taintFromTranscript` walking `getEntries()` — all entries, not
`getBranch()`.

---

## A. Findings that would make an implementer build wrong behaviour or ship a regression

### F2 — Blocker: persisting the clear silently reopens remote compaction egress

Decision 3 makes `/secret-guard-clear` write a `secret-routing.clear` entry, and §7/§11 say the
summarizer "inherits the extended `taintFromTranscript`" and is "not modified in code". Trace it:
when the summarizer is **not** tainted, `candidates = [...SUMMARIZERS, ...local]` — the hardcoded
`opencode-go`/`openrouter` list, i.e. **remote**. The shipped code states the invariant it relies
on, in the clear's own header: the clear "is live-session only and is deliberately NOT
persisted… the summarizer … re-derives the taint from the raw transcript on every compaction, and
this clear deliberately does not persist — compaction stays transcript-gated."

So: a **local** session where the detector tainted a result (content deliberately left in the
transcript), then a clear, then a compaction ⇒ the fold returns clean ⇒ the transcript, including
the secret, is summarised by an `opencode-go`/`openrouter` model. The withhold does not help: it
only fires on remote/unknown.

This reverses an inherited, explicitly **accepted** boundary (2026-12-02 §9: "the clear is
deliberately not persisted … so clearing cannot launder a real leak across a restart"). After this
change, laundering needs no restart — a compaction will do. Decision 3's rationale ("a clear that
lived only in memory would be undone by the next request") is true for the router and the guard's
readers and **not** true for compaction, which derives once per compaction.

**Consequence of an earlier fix:** yes — decision 3's persistence is the round-2 fix for the router
needing a durable hatch. **Correction:** the fold takes a mode, or the summarizer keeps a fold that
ignores `secret-routing.clear` (today's invariant, preserved verbatim) while the router and the live
readers honour it.

### F3 — Blocker: the ledger's fold scope is undefined, and the two candidate answers differ in safety

§3 defines the ledger as "**the branch's** recorded entries". The code it extends uses
`ctx.sessionManager.getEntries()` — **all** entries, including abandoned `/tree` branches — and says
so deliberately ("conservative, and the right direction for a guard"). Meanwhile `dispatchedProvider`
and the pin are branch-scoped reads, which the docs recommend.

The document uses both scopes and never reconciles them, and the choice is not cosmetic:

- **All-entries fold** + a clear entry: a clear appended on *any* branch sits later in insertion
  order than a taint entry on the branch the operator returns to. `/tree` back and the fold says
  clean while the secret-bearing result is still in context.
- **Branch fold**: correct clear semantics, but it drops the conservative property the guard and
  summarizer rely on.
- **The cache key decides it silently.** §6.4 keys `sessionTainted` on "cached entry count", which is
  invariant under `/tree` navigation — sound only for the all-entries fold; with a branch fold the
  cache returns the pre-navigation verdict forever.

**Consequence of earlier fixes:** yes — the clear-as-entry design created a fold whose order
matters; the ledger-as-truth rewrite made that fold the single source. Needs a decision, not a
paragraph.

### F4 — Blocker: `route()` can return a model that ends the request with an error, which the document forbids three lines earlier

`virtual-models.md`: "If `route()` throws, or returns a virtual model or **a model without
credentials**, the request ends with an error response." §6.3 says "Never return nothing and never
throw: an error response here would stop the session, including the message where the operator
clears the taint" — then prescribes "if none resolves, take its first entry anyway", which *is* a
model without credentials.

Second half: candidates are scope ∩ registry ∩ chat minus the router's provider. Virtual models
appear in scoped models like any other, so a second virtual model in scope is a candidate, and
returning it is the other documented way to kill the request. Assertion 18 guards `model_select`, but
nothing filters the **candidate set** to physical models.

**Consequence of an earlier fix:** yes — "take its first entry anyway" is a bolt-on for the round-1
"never return nothing" requirement. **Correction:** filter to physical chat models; on no resolvable
credentials return `request.previous.model`.

### F5 — Major: reverting to the *dispatched* model ejects the operator from `route/auto`

§6.4's rationale — "recording a selector as the revert target would name something that is not a
model" — is false: `route/auto` **is** a registered model, `ctx.model` under the router *is* that
model, and `event.previousModel` is a `Model` too. The chosen behaviour costs the operator the
virtual selection on a tainted routed session, so G5's "does not touch `/model`" stops being true for
the rest of the session. `route/auto` is on the admissible list while tainted (decision 15), so it is
also the correct revert target.

**Consequence of an earlier fix:** yes — the B4 patch.

### F6 — Major: the timeout is fail-open, its value predates the measurement the document demands, and the residual is unrecorded

`TIMEOUT_MS = 1500` is fixed **before** P6 measures round trips from each network position, and a
timeout is fail-open with one notify per session. The 28-130 ms figure is a single-question call on
titan's CPU, not a laptop-to-public-hostname WAN round trip — and §9 bullet 7 concedes the default
hostname is a public route. So on the two laptops the detector's coverage is unknown and silently
degrades to "pass", which is not among the residuals §9 records.
**Correction:** move the constant behind P6, or withhold on timeout for the remote case (§9 bullet 3
already prices one `/route-pin local`), or record it as a §9 bullet.

**Consequence of an earlier fix:** yes — the `timeoutMs`/`maxRetries` bolt-on from round 3.

### F7 — Major: the claimed shared candidate function would change the summarizer's behaviour, and §11 says the file is not touched

`localSummarizers()` enumerates `ctx.modelRegistry.getAll().filter(provider in declaredLocal)` —
declared local, whole registry. The router wants scope ∩ chat, minus router. Different *predicates*,
not just different orderings, so only the ordering can be shared. Extracting the filter as written
would narrow the compaction fallback on any host whose scope is narrower than its declared providers
— a refactor of a security control in the direction that turns "summarize locally" into "cancel".
§11 cannot also be true: sharing requires editing the summarizer.

Same neighbourhood, same root: §11's defence of the summarizer's `providerIsLocal(ctx.model?.provider)`
site ("it asks which provider serves the summarisation call") — under `route/auto` that predicate is
`"route"`, not in `models.json`, so the summarizer treats the selected model as **remote on every
routed session**, clean or tainted. The justification is wrong and the behaviour it produces (a clean
routed session's compaction bypasses the router entirely) is unrecorded.

**Consequence of an earlier fix:** the shared-function claim is the round-1 reuse fix,
over-generalised from "reuse the candidate loop" to "reuse the filter".

### F1 — Major: G6 overclaims "enforced", and the repo already contains the check the design declines to reuse

A `Ctrl+S` default save is not visible as a policy change; the operator's intent is "remember this
model". §9 bullet 5 concedes that ("nothing warns"), so G6 contradicts §9. The design also refuses to
compare the scope against `piZdrRemoteModels`, leaving the declared ZDR list — the thing 2026-12-02
§12 item 1 was about — as a seed that enforces nothing.

**Existing reuse:** `scripts/pi-secret-guard-tests.sh:70-89` already asserts that the summarizer's
`opencode-go` candidates are a subset of `piZdrRemoteModels`, and `:96-121` does the same against
`OPENROUTER_ADMITTED`. A one-line runtime warning — resolved scope contains a remote not named in
`piZdrRemoteModels` — would make G6 honest at near-zero cost, using a list that already exists.

## B. Simplicity, YAGNI, and the unexamined root alternative

### F8 — Major: the alternative that deletes a third of the document is not in §8

**Prefilter-only, no classifier.** On a remote provider a prefilter hit ⇒ withhold, same placeholder,
same two hatches. What disappears: jev, hit-window payloads, the public-hostname egress and its
residual; `pi.classifier.baseUrl`/`apiKey`, the `!command` cache trap and its §7 row; `typesafe`
entering `models.json` and the trust-boundary widening; `CONFIDENCE`, the provisional note and the
labelled-sample precondition; probes P1, P2, P6, P7; the `stopReason` branch; the second classifier
version to keep in step.

What is paid: more false positives on this repo's own text. And a second false-negative source —
decision 3's monotonic-additive rule means a classifier **miss** converts a prefilter hit into a pass,
and §9 bullet 1 admits the 79.6% transfer is unmeasured. The document's own headline residual is
therefore a residual the classifier *creates*.

The reviewer is explicit that this is not an assertion to delete the classifier, only that §8 owes the
alternative a row: at 965 lines with a new credential and a new egress path, it is the single largest
simplicity decision in the document and it is invisible.

### F9-F11 — Nits

- **F9** per-session verdict memoisation is a fourth cache in a design whose thesis is one derivation
  plus a cache; repeated identical results are rare and the cache is gone on resume. Measure first.
- **F10** the `context`-hook re-inspection defends against a third-party `tool_result` handler that
  does not exist; the repo ships two extensions, both here.
- **F11** `/route-pin` state is invisible, and §6.3 drops `/route-status` on the ground that the footer
  already reports the source — but it does not report the pin. A forgotten pin silently holds a
  session local.

## C. Anti-weeds

### F12 — Major: the document is now an implementation plan, and that is the mechanism behind the regression pattern

Literal Nix, literal TypeScript with four constants, `route()` pseudocode, the exact placeholder
string, 20 assertions, 7 probes, 25 disposition rows — and §12 itself records "round 3 added
`timeoutMs`, `ctx.signal`, `maxRetries: 0` and the `stopReason` branch". Three of the seven
implementation-relevant findings here (F4, F5, F6) are that shape: a fix expressed as a line of code,
with the interaction unexamined. The cure is a different altitude: state the **invariant** per
component ("`route()` returns only a physical model whose credentials resolve; any other return is a
session-ending error") and let §10 pin the rest. Keep code only where the sample *is* the decision.

### F13 — Major: phase 1 as specified puts an unmatched pattern in `enabledModels`

§5a says phase 1 has no router; §6.1/§11 put `route/auto` in `enabledModels` under the same condition.
During phase 1 no `route/auto` model is registered, so the entry is an unmatched pattern — the exact
symptom decision 14 spends a paragraph avoiding for `typesafe`. The document never says what phase 1
ships in that list.

## D. Leverage existing

**Claims that check out** (no action): `ctx.scopedModels` is the resolved scope, resolved at session
start; `classify()` never rejects and the `stopReason`/`answers` guard is necessary, not defensive;
`maxRetries`/`timeoutMs`/`signal` are real `ClassifierOptions`, and the transport does retry twice with
a fresh timeout per attempt; `typesafe/jev-latest` with `api: "typesafe-system-one"` is a real catalog
entry; `providerIsLocal`, `localProviderInfo`, `taintFromTranscript` are real exports with the
pure-function contract; the summarizer's local ordering is real and measured; the three
`ctx.model?.provider` sites are exactly the three; the `!command` cache stores `undefined` too.

**Claims that do not check out:**

- **F14** §6.5 — "The pruner deletes any file … and reports the deletion." Skills are deleted
  (`default.nix:972-984`); extensions are **reported and left alone** (`:995-1013`). The conclusion
  survives by a different route, but the mechanism is misstated in a paragraph whose purpose is that
  mechanism.
- **F15** §6.1 — `pi` is a freeform `userOptions.pi` attrset, not a declared option set, so there is no
  Nix-side default for `baseUrl`; `inherit (piCfg.classifier) baseUrl` fails evaluation for the minimal
  opt-in (a host supplying only `apiKey`). Needs `or "https://jev.titan.arrieta.eu/v1"`.
- **F16** `default.nix:315` still says a `!command` key "is not cached". The design correctly
  contradicts it, which makes an in-repo comment false; §11 lists no row for it.
- **F17** line citations have drifted: `models-configuration.md:16`/`:22` are 14/24; `default.nix:117`'s
  unmatched-pattern comment is at 99-101.
- **F18** §11 says `scripts/pi-secret-guard-tests.sh` is "unchanged" — it exports exactly two extension
  paths (`GUARD`, `COMPACTION`), so a third sibling must be added to both files, and assertion 14 needs
  the third file loaded. The seam list also omits `getBranch`, which both `dispatchedProvider` and the
  pin require and which the harness's fake `sessionManager` does not provide. Same for `localHint()`:
  it takes no `ctx` today, so "filtered to chat providers" is a signature change.
- **F19** §3's ledger lets scan-log entries and taint entries share one carrier, so the fold must ignore
  almost every entry to find the few that matter, and the entry-count cache key is invalidated by the
  log on every gated tool call — the M4 fix (log everything) partially defeats the B1 fix (cache the
  derivation). One sentence acknowledging the interaction, or an aggregate record for "no hit".

## E. Is it converging?

**Implementable as written?** No — but not because it is vague. It is implementable for ~90% of its
surface and blocked on four decisions presented as settled prose:

1. Fold scope (F3) — branch vs all-entries, and the cache key that depends on it.
2. Clear vs compaction (F2) — whether the persisted hatch also un-gates the summarizer.
3. Router return contract (F4) — the document mandates a return that pi turns into a fatal error.
4. Whether the classifier exists at all (F8) — the alternative that deletes a third of the document
   has no row in §8.

**Converging or still structural?** **Converging, and the shift is visible in the shape of the
defects.** Round 1's problems were structural: no runtime carrier for the options, a taint that could
not be shared or re-derived, a patch that refused the only safe destination. None of those remain.
What remains is the second-order population a heavily reviewed security design produces: **five of
the seven implementation-relevant findings are consequences of earlier fixes** (F2 ← decision 3
persistence, F3 ← clear-as-entry + ledger-as-truth, F4 ← "never return nothing", F5 ← B4,
F6 ← M23, F7 ← M10). Each failure is smaller and more local than the last.

**The caveat:** two of them (F2, F3) fail in the leaking direction, and F4 fails into a
session-ending state the document explicitly designed against. Those three are the difference between
"implements the design" and "implements a design that leaks on a path the previous document closed at
cost".

**What is not converging:** F8 has been carried through all three passes without being argued. Every
round refined the classifier's mechanics while "do we need a classifier to satisfy G3/G4?" never had a
row in §8. That is where a fourth pass would spend its time most profitably, and it is the only live
way to make the document substantially shorter.
