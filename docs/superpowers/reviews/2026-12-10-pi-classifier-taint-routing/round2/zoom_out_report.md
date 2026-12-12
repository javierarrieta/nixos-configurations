# Round 2 — Stage 5 Initial Zoom Out Review

Target: `docs/superpowers/specs/2026-12-10-pi-classifier-taint-routing-design.md`
Range: full file. GoldfishContext: none. Reviewer: `egm-zoom-out` (`zoom-out-standard`).
Read without any knowledge of round 1 — independent re-derivation, no access to
`docs/superpowers/reviews/`. Verified against the predecessor, `default.nix`,
`sops-routing-guard.ts`, `compaction-summarizer.ts`, the test scripts, and pi's docs and types.

**Note on state:** the reviewer read the 757-line revision. Between dispatch and return, the
document gained the enable-predicate fix (Finding 7 below) and now stands at 760 lines; the
resolution pass marks it accordingly.

---

## 0. Context sufficiency — pass

The objective, the motivating failures (2026-12-02 §9 bullets 3/4/8, §12 item 1), the trust model
(§3 "jev and halogen, one trust domain"), the accuracy figures with their source and their stated
non-transfer, and the two-phase split are all present. A reader who follows the header's one
instruction ("read the predecessor first") can reconstruct what is being built and why. G2's
absence from §2 is acceptable under that instruction.

## 1. Root problem focus — pass for G3/G4, fails for G5/G6

G3 and G4 extend the predecessor's root problem from request shape to reply content, and the
motivating examples are all content the request-side table never sees. G5/G6 are a different kind
of goal: G5 removes an operator keystroke, G6 narrows a list the document concedes is
operator-appendable and unwarned. Neither is the root problem; both are convenience and
scope-tidying. §8's rejection of "detector only" argues "it leaves G5 and G6 unaddressed" — the
goals are used to justify the work that exists to satisfy the goals. See Finding 4.

## 2. Findings

### Finding 1 — The taint's carrier changes, but the guard's live paths are untouched: two readers, two answers

**Severity: Blocker** · §3 `taint` (104-108); §5 diagram (200-206); §6.4 (442-478); §11 `sops-routing-guard.ts` (682)

§3 asserts the taint is "derived … by the guard and by every reader", and the diagram routes
`transcript -> taintFromTranscript -> guard, router, summarizer`. The code does not work that way:
`sops-routing-guard.ts:177-191` holds `sessionTaintedWithSecrets` / `taintReason` in module state
and sets them in exactly three places — the live `tool_call` gate (`:662-693`), `session_start`
(`:633-659`), and the clear command (`:790-793`). `taintFromTranscript` is called only on
`reload|resume|fork` and by the summarizer. §6.4 lists the guard's changes as one new export, one
extended export, three call-site swaps, the `model_select` category and a `localHint` variant —
nothing that makes the live gate, the status line, or `model_select` re-derive.

Consequence: the detector appends `secret-routing.taint` and replaces content in
`secret-routing.ts`, a different module instance. The guard's `tool_call`, `updateStatus` and
`model_select` therefore stay clean for the rest of the session. On a plain model a later operator
`/model` to remote is allowed with the tainted context, and the footer says nothing. The router,
reading the derived function, disagrees with the guard in the same session. This is the
architectural claim the design rests on, and as written it is unimplementable — and the two callers
would give different answers if it were.

Choose one carrier: a per-event derivation (a transcript replay on every `tool_call`/`model_select`/
status update, with the cost stated) or the existing flag plus a documented way for the detector to
set it. Say which, with the cost.

### Finding 2 — `/secret-guard-clear` cannot clear a taint the router derives; §9 bullet 3 promises it does

**Severity: Blocker** · §3 `taint`; decision 3 (153); §6.3 `route()` (404); §9 bullet 3 (571-581); §12 M20

The clear sets `sessionTaintedWithSecrets = false` (`:790-793`) and is deliberately
non-persisting. But `route()` is specified as `tainted = taintFromTranscript(ctx) !== undefined` on
**every request** (404). A cleared taint whose ledger entry and placeholder are still in the
transcript comes straight back on the next request, with no restart needed. So §9 bullet 3's
statement that the clear "removes the taint and lets the router dispatch remote again with that
content in context" is false for the component it describes, and the "two hatches, not
interchangeable" framing collapses to one hatch: the pin.

Either the clear writes something the derivation honours (a newer entry, an ordering rule, and a
stated change to "the clear does not persist"), or the document says the clear no longer unblocks
the router and `/new` is the only way out of a wrongly-tainted routed session.

### Finding 3 — The policy set is defined twice, from two different snapshots

**Severity: Blocker** · §3 `router allowlist` (117); decision 7 (157); §5 diagram (218); §6.3 candidates (421-425); §7; §9 bullet 5 (587-599)

§3 and decision 7 define the allowlist as "the live `settings.enabledModels` set read at `route()`".
§5's own diagram and §6.3 define it as `ctx.scopedModels`, which the docs describe as resolved *at
session start* from `--models` and `enabledModels` (`extensions.md:1220`). Those are not the same
object, and the difference is load-bearing for the risk story: from the session-start snapshot, a
mid-session `Ctrl+S` append is **not** routable at all — stronger than §9 bullet 5 claims — and the
§7 row about the router reading at `route()` is wrong. Reading the live file per request instead
reintroduces the hand-rolled settings reader and glob matcher that §6.3 was written to delete.

Pick one and propagate it through all six places. The `scopedModels` answer is simpler and better
for G6; it just requires rewriting the bullet.

### Finding 4 — The router half is a large, risk-increasing build for a one-keystroke problem (YAGNI)

**Severity: Major** · §2 G5/G6 (62-72); §5a (222-240); §8 "Detector only" (519-524) and "Router only" (526-531); §12 items 1-2

What the second half buys: the operator does not type `/model` (or `/route-pin local`) to stay
inside policy. What it costs: a virtual model with advertised `thinkingLevels`/`contextWindow`/
`maxTokens`, a third provider category in `model_select`, `dispatchedProvider` threaded through
three guard call sites, a pin carried as ledger entries, candidate resolution per request,
`continuation`/`retry`/`failed` semantics, a no-local-model degradation path, and 8 of the 17 §10
assertions. It also, by the document's own admission (526-531), converts every detector miss from
latent to live.

The document already half-agrees: §5a ships phase 1 first, phase 2 "only after the operator has run
the detector on a live host and read its logged scans", and §12 item 2 makes a labelled sample a
precondition for phase 2. A component whose justification is deferred to data that does not exist
should be sketched or split out rather than specified to this depth, so phase 1 can land at roughly
half the size with none of the router's added risk. If it stays, §8 needs something stronger than
"it leaves G5 and G6 unaddressed".

### Finding 5 — `/route-pin remote` is a no-op branch

**Severity: Major** · §6.3 (407-410), (432-438)

`else if pinned == "remote" -> declared default remote` and `else -> declared default remote` are the
same outcome under decision 8's fail-open default, so half the command's surface changes nothing
observable. Either delete the `remote` argument — the command becomes a boolean `/route-pin local` —
or define the state it overrides, which would be a fail-closed default and belongs in the decision
that changes the default.

### Finding 6 — "declared default remote" is undefined, the clean path is specified twice, and the local set has no order

**Severity: Major** · §6.3 (404-418), (427-430)

Two selection rules appear in one block: the branch table picks "declared default remote", and the
paragraph under it says "within the chosen set, take the first candidate whose credentials resolve".
Nothing says which set the clean path draws from, and `declared default remote` is defined nowhere.
For the tainted path the rule is "first local candidate" with no ordering at all — while
`compaction-summarizer.ts`'s `localSummarizers()` already encodes a *measured* ordering (largest
`contextWindow` first, then loopback → RFC1918 → `.local` → anything else, then locale-independent
key order), with the predecessor recording why: a name sort put the public WAN route ahead of the
LAN one. The document says the loop is shared and never says the router inherits that ordering, so
the most likely implementation sends a tainted session at the WAN route first. This is the routing
behaviour G5 is entirely about.

### Finding 7 — The enable predicate is undefined, and one of its two stated carriers contradicts §6.3

**Severity: Major** · §6.1 (274-288), options table (259-267); §6.5; §11

Three statements that cannot all be implemented: "**There is no enable switch** … adjudication is on
when `providers.typesafe` is present in `models.json`"; "The `typesafe` provider block is emitted
**only when the classifier is enabled for the host**"; "the router registers when `route/auto` is in
`enabledModels`". The first claims no switch exists; the second requires an unnamed per-host
predicate (the options table has `baseUrl` with a default and `apiKey` defaulting to `""`, and the
old §7 said the empty key was a 401 path, so neither value could carry it); the third requires the
extension to read `settings.json` at registration, the reader §6.3 just deleted. One named
host-level condition resolves all three.

**Resolution pass: already fixed in the working tree.** The predicate is now named (`pi.classifier.apiKey`
non-empty), the loop closes at Nix evaluation, the empty key emits nothing, and §7's 401 row is gone.
Confirmed independently by this finding, which was written against the pre-fix text.

### Finding 8 — The placeholder is a third taint carrier, which is what decision 4 argued against

**Severity: Major** · §3 `taint` (104-106); §6.2 placeholder (361-380); §7 last row (533-535)

The taint is "shape match **or** `secret-routing.taint` entry **or** withheld placeholder". The entry
already records the same event with more information (trigger, tool, verdict), which is why decision
4 chose the ledger. The placeholder creates a fact with a different lifetime and no owner, and makes
the marker load-bearing in two mechanisms at once (derivation and the §7 re-withhold defence). One
carrier; the placeholder's job is the model-facing message and the TUI. This also removes half of
Finding 2's surface.

### Finding 9 — A withheld false positive is irrecoverable for the session

**Severity: Major** · §6.2 actions table (355-360), placeholder (361-380); §9 bullet 3; §7 no-local row

Withhold ⇒ taint ⇒ the session routes local until it ends, compaction stays gated, and the content
is gone. The exits named are `/new` and `/secret-guard-clear`; `/new` throws the task away, and the
clear does not reach the router (Finding 2). The false-positive population the document itself names
— a base64 blob, an entropy window — is exactly what the closed veto set does not cover, so this is
not hypothetical. The codebase already has the pattern for a human-gated reversal
(`ctx.ui.confirm`, `:766-793`); the cheapest structural remedy is a confirm-gated "admit this
result" that writes a non-tainting entry keyed by the result hash. As written, one base64 file costs
a session.

### Finding 10 — The classifier's phase-1 inclusion is not supported by the numbers the document disclaims

**Severity: Major** · §3 accuracy (127-137); decisions 9-11; §9 bullets 1 and 7; §12 item 2

The deterministic prefilter plus the closed veto set is the cheap classifier; the `bool` model is the
precision stage. Its published figures are explicitly said not to transfer, the threshold is a guess,
window size and budget are guesses, and recall cannot be measured until a labelled sample exists —
which §12 says is "a precondition for phase 2, not for phase 1". So phase 1 ships an unmeasured
component that brings a network dependency on every hit, a second trust domain and a new egress
(§9 bullet 7), a 401/unreachable/degraded path, an unspecified timeout, four probes and two Nix
options. A phase 1 of prefilter + veto set + withhold-on-remote + ledger is strictly smaller, has no
new egress, needs no threshold, and the sample then decides whether the classifier earns its place.
If the classifier stays in phase 1, say what recall the deterministic path cannot buy — right now the
veto set is what carries the false-positive reduction the question is asked to solve.

### Finding 11 — A dead classifier is indistinguishable from a clean session

**Severity: Major** · §6.2 error/timeout row (359); §6.5 announce (487-490); §7 rows 1-2 (498-500); §12 item 3

Fail-open plus "one notify per session" means a permanently mis-wired key, an endpoint that moved, or
a `jev` version the built-in transport rejects all leave a detector that does nothing while the
footer looks normal. The codebase already has the pattern for a persistent indicator (`STATUS_KEY`,
`:251-254`, `updateStatus`), and §12 item 3 is already asking about a second status key — so this is
a reuse opportunity and an open question the design can answer now. The load announce does not
distinguish *loaded* from *working*, which is the distinction §9 bullet 1's attribution depends on.

### Finding 12 — §12 is a 25-row changelog inside the design

**Severity: Nit (altitude)** · §12 (689-757)

The dispositions restate findings whose authoritative record is the review report the section names,
and several rows argue with the review. A design document carrying its own review minutes drifts
from them and forces every future reader through archaeology. The six open items have forward value;
the 25 dispositions do not. Five lines of summary keep the record without the second copy.

### Finding 13 — Citation accuracy

**Severity: Nit** · §6.1 (281-285, 306-309); §9 bullet 5 (587-589)

`default.nix:117` is the `enabledModels` binding, not the comment about an unmatched pattern being a
startup warning (that comment is at `default.nix:99-101`); §9 bullet 5's `default.nix:113-126`
likewise lands mostly on the comment above the binding. `models-configuration.md:16` is the `baseUrl`
row; the "a built-in provider ID changes that provider" sentence is line 11.

### Finding 14 — No timeout value, while §7 depends on "the deadline"

**Severity: Nit** · decision 18 (173); §7 row 3 (501); §9 bullet 1

`classify()` takes `ModelsClassifierOptions`, which includes `timeoutMs` and `signal`
(`pi-ai/dist/types.d.ts:48-100`), and `maxRetries: 0` is real and its default of 2 is real, so the
mechanism is sound. But the design never names the deadline it keeps referring to, and §6.2 says the
window size, hit budget and threshold are file constants while omitting this one. Name it, and prefer
the platform's `timeoutMs` + `ctx.signal` over a bespoke race.

### Finding 15 — The classifier model is never resolved

**Severity: Nit** · §6.2 (325); §7 row 4 (505)

Every other component names its call; here `model` is a free variable in the snippet, though §7 has a
"classifier model unresolvable" row and `findOfType("classifier", "typesafe", "jev-latest")` is the
documented one-liner.

### Finding 16 — The `authHeader`/bearer sentence asserts more than its source

**Severity: Nit** · §6.1 (289-293); probes P1/P2 (643-644)

`models-configuration.md:22` says `authHeader` controls whether the resolved key is sent as
`Authorization: Bearer`, default false. The document's conclusion — that the built-in
`typesafe-system-one` implementation sends the key itself, so leaving the field unset is correct — is
an inference about the API implementation, not a statement in the reference. This matters because the
failure is silent: §7 turns a wrong key into "unreachable", and Finding 11 makes that read as a clean
session. P1 and P2 should assert that the resolved `!command` key is *accepted*, not merely that the
model id and transport survive.

### Finding 17 — The shared candidate loop has a different cost profile in the router

**Severity: Nit** · §6.3 (427-430)

`localSummarizers()` runs once per compaction. The router would run the same loop per request, and
credential resolution per candidate can execute a `!command` — a keychain lookup on the laptops, a
sops read on NixOS — a per-request process spawn the summarizer never pays. The reuse is right; the
note that the loop was sized for a once-per-compaction caller is missing. Say "cached per session" or
measure.

### Finding 18 — Credential plumbing is described at code altitude

**Severity: Nit** · §6.1 (270-297)

Two paragraphs and a Nix snippet on `baseUrl`/`apiKey`/`authHeader`, including a comment inside the
snippet explaining that the second field is `apiKey`. The rule that matters ("no key in the repo or
the store; each host supplies a `!command`") is one sentence and is already the rule for
`pi.publicApiKey`; the rest belongs in the implementation, with P2 as its verification.

## 3. Anti-weeds (altitude)

Mostly controlled. The `route()` pseudocode, the `classify()` call and the placeholder string are
interface contracts a reviewer cannot check otherwise, and the decision table's "why not the
alternative" column is the right altitude. Two exceptions: Findings 5-6 (pseudocode that encodes
undefined behaviour, which is worse than no pseudocode) and Finding 12 (§12 as process record).

## 4. Leverage existing — what the document gets right

Candidates from `ctx.scopedModels` + `ctx.modelRegistry.getAll()` instead of a hand-rolled
`settings.json` parser and glob engine; the pin as a branch entry instead of module state (correctly
reasoned from `/tree` behaviour); `route/auto` refused a local provider id (§8) because
`isLocalProvider` would then lie; the summarizer's loop reused rather than re-specified; the
classifier's verdict constrained to be monotonic, so an unvalidated model cannot loosen a validated
gate; and the phase ordering. The detector also avoids inventing a fourth category of thing to
install — it rides `piExtensionNames` and `piExtensionStoreDir`.

The one reuse the document does not consider, and should at least dismiss in §8: the repo already
pins `pi-secret-guard@1.2.15` (regex secret scanning plus a model review of what the regex missed),
and `sops-routing-guard.ts` already carries two pattern tables covering several of the prefilter's
signals. That is a third secret-pattern table in the same module tree. The prefilter is inbound where
the package is outbound, so the answer is probably "different job, not reusable" — but §8 is where a
one-line answer belongs.

## 5. Verdict

**Not ready — major revisions required.** The goals, the fail-open posture, the monotonic classifier
rule and the phase split are sound, and the revision from round 1 has visibly removed parts of the
option surface and the duplicated policy list. But three load-bearing claims are still internally
inconsistent in ways an implementer cannot resolve by reading: the taint's carrier versus the guard's
live state (Finding 1), the clear hatch versus a per-request derivation (Finding 2), and the policy
set's snapshot (Finding 3). Fixing those three forces Finding 4's question to be answered honestly —
whether the router belongs in this phase at all — and Findings 5-11 are then mostly consequences of
whichever answers are chosen.
