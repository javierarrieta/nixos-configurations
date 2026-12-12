# Round 2 — Stage 7 Critic Review

Target: `docs/superpowers/specs/2026-12-10-pi-classifier-taint-routing-design.md`
Range: 1..760 (whole file; no semantic split). GoldfishContext: none.
Reviewers: `egm-design` + `egm-structural` (`feature-spec-standard`), `egm-style` (no standard).
Each reviewer blind to the other two and to round 1.

---

## Reviewer 1 — Design Critic

Standard compliance is met: problem (§1), goals and non-goals (§2/§2a), architecture (§5),
alternatives with concrete rejection rationales (§8), and a marked risk register (§9) all exist and
are substantive. The findings are about internal consistency and claims about the harness, not
missing sections.

### BLOCKER — §6.1 (249-256): the `typesafe` snippet is unconditional, which destroys the enable rule three paragraphs below it

The code emits `providers.typesafe = { baseUrl, apiKey }` for *every* host, including hosts where
`pi.classifier.apiKey` is the option default `""`. The load-bearing claim at 283-288 is "the provider
block is emitted if and only if that key is a non-empty string… An empty key emits nothing". As
written the opposite happens on all seven hosts: a classifier with an empty key enters `models.json`,
the detector registers (its signal is `providers.typesafe` present), `route/auto` enters
`enabledModels`, and every adjudication fails in `postJsonRequest` with `No API key for provider:
typesafe` — the "one notify per session, content passes" path on every gated hit, which is G4
disabled while looking enabled.
**Fix:** wrap the block — `// lib.optionalAttrs (piCfg.classifier.apiKey or "" != "") { typesafe = { inherit (piCfg.classifier) baseUrl apiKey; }; }` — and state the exact expression, since
it is the only thing separating "opted in" from "running with a dead detector".

### BLOCKER — §6.2 (321-340), decision 18 (168), §7 (501): there is no deadline on the classifier call

The worked call passes no `timeoutMs` and no `signal`. `pi-ai/dist/api/json-request.js:39` creates a
timeout signal only when `options.timeoutMs` is provided, and `dist/utils/provider-retry.js` imposes
none. `maxRetries: 0` removes retries, not the wait. A blackholed endpoint — the LAN/mesh failure
mode `compaction-summarizer.ts` already documents for `192.168.0.29` — hangs the `tool_result`
handler forever, which blocks the turn, and `ctx.signal` is not wired so Esc cannot cancel it
(`docs/extensions.md:1052`). Decision 18's premise is half true: retries default to 2, but a timeout
exists only if the caller sets one. §7's "the deadline is one request" names a deadline that does not
exist.
**Fix:** specify `timeoutMs` with its reasoning, pass `signal: ctx.signal`, state the worst-case
added latency per gated result, and add the hang assertion (fake classifier never resolves → content
passes, one notify, turn completes).

### BLOCKER — §6.3 (400-412): the clean path's destination is undefined and two branches are the same

The router's most common case — untainted under fail-open — lands on "declared default remote", a
phrase with no option, carrier or derivation. It also contradicts the paragraph below: "within the
chosen set, take the first candidate whose credentials resolve". The candidate set is
`ctx.scopedModels ∩ chat ∩ (not route)`, and `enabledModels` is derived local-providers-first
(`default.nix:117-121`), so "first candidate" resolves to `llm01-halogen` — a *local* model, the
opposite of the invariant. And `pinned == "remote"` and the default branch both yield the same
result, so `/route-pin remote` has no observable effect.
**Fix:** name the concrete default (an option, or "first remote candidate in allowlist order", or
`settings.defaultProvider`/`defaultModel` — noting those resolve to `llm01-halogen`, a local model
today), give the ordering rule, and give `/route-pin remote` a distinct meaning or drop the argument.

### MAJOR — §6.1 enable signal vs 2026-12-02 decision 2: emitting `providers.typesafe` widens the guard's trust boundary

`readLocalProviders()` is `Object.keys(providers)` of `models.json`, and the predecessor's decision 2
makes that set the definition of "local". The guard's own header warns that "a hosted endpoint
declared there would be trusted with secret reads… that is the intended trust boundary". This design
adds a hosted endpoint (`https://jev.titan.arrieta.eu/v1`, not a LAN address) to that set and §11
lists no change to `readLocalProviders`. Concrete symptom: `localHint()` answers "Read it under
llm01-halogen or typesafe instead" — a classifier provider with no chat model. Latent: any chat model
later declared under `typesafe` becomes trusted with secret reads.
**Fix:** exclude `typesafe` and generally `type: "classifier"` providers from the local-provider
predicate, or state and justify the change to decision 2 in §9.
*Partial already in the document:* §6.4's `localHint` and §6.3's candidate lists are chat-filtered, so
the naming symptom is smaller than stated; the predicate itself is not filtered and the trust-boundary
note is absent, which is the part that survives.

### MAJOR — §6.2 / §7: any exception in the detector is fail-open, and no row covers it

`tool_result` is a chained-transformation hook; `docs/extensions.md:3279` — "Extension errors are
logged, agent continues", and `:425` — "gate handlers should fail closed when their safety decision
cannot be made". An uncaught throw in the prefilter (entropy scan over a binary block, a malformed
content block, a `!command` failure raised out of `classify`) means no replacement, so the original
bytes go to the remote provider. §7 has rows for classifier failure, none for detector failure; §9
bullet 1 covers prefilter *misses*, not crashes.
**Fix:** §7 row "detector throws → withhold on remote/unknown, taint, log, one notify per session";
the handler's top-level `catch` is a withhold, not a pass.

### MAJOR — §6.4 (452), decision 15 (165): the "routable" predicate has no runtime definition

`model_select` must decide at runtime whether a virtual model "provably selects local while tainted".
The only stated mechanism is a harness assertion, which cannot run inside the guard. The two
implementable rules are "hardcode provider id `route`" (safe, must be said and pinned) and "any
virtual model" (fail-open: a future or third-party virtual model is admitted as routable while
dispatching remote — exactly the failure §8 rejects for the local-provider-id alternative).
**Fix:** runtime rule is a hardcoded allowlist of routable `provider/id` pairs, plus an assertion that
a *second* virtual model is refused by `model_select` on a tainted session.

### MAJOR — §7 (511), §6.2: "the detector re-scans for the withheld marker" names no hook

`tool_result` fires once per result (`docs/extensions.md:366`), and later handlers can overwrite the
content. Assertion 15 depends on a re-scan with no implementation site. Decision 1 rejects
`before_provider_request`, but `context` / `context_with_system` receive the full message list and are
the right place for a *re-inspection*, not a re-adjudication — the distinction the document needs.
**Fix:** name the hook, say what it does (re-withhold any gated result whose content carries a
prefilter hit while the dispatched provider is remote/unknown), and note it is a cheap scan.

### MAJOR — §3 (117), decision 7 (157), §7 (508), §9 bullet 5 (597-606): "the live `enabledModels` read at `route()`" is not what §6.3 implements

`ctx.scopedModels` is resolved at session start from `--models` + `enabledModels`
(`docs/extensions.md:1220`, `dist/core/model-resolver.js:231`) and is mutated live only by
`/scoped-models` and by `Ctrl+S`'s `_addPersistedDefaultToNonEmptyScope`
(`dist/core/agent-session.js:2167-2179`). Consequences: (a) §7's "a running pi updates its router
mid-session but not its guard" is false for a Nix switch — `pi.extraEnabledModels` reaches
`settings.json` and takes effect at the *next* session, so the router keeps the old set too; (b) §9
bullet 5's mutation list omits `/scoped-models`, the one path that adds or removes many models
mid-session with no Nix involvement; (c) the §3 entry describes a mechanism that would not work.
**Fix:** restate the allowlist as "the session's resolved scope (`ctx.scopedModels`), fixed at
session start and mutable live only by `/scoped-models` and a `Ctrl+S` default save"; correct the §7
row; add `/scoped-models` to §9 bullet 5.

### MAJOR — §9 bullet 7 (600-608): "on the operator's own network" is false for the default configuration and for two hosts

The default `baseUrl` is `https://jev.titan.arrieta.eu/v1` — a public hostname, structurally
identical to `llm01-halogen-public`'s `https://llm.titan.arrieta.eu/v1`. P6 itself contemplates
adjudicating "from each network position (LAN, mesh, public internet)". So on the two MacBooks,
candidate secret windows leave the host over the public internet, and the residual is larger than
"whoever operates the classifier sees candidate material".
**Fix:** say which positions are LAN/mesh and which are public, and name the mitigation the Nix
surface already supports — a per-host `pi.classifier.baseUrl` override pointing at the LAN/mesh
address where one exists, with the public route as the documented exception rather than the default.

### MAJOR — §9 bullet 9 (615): the "other content paths" list omits `!` / `!!` user bash

`user_bash` output enters model context unless `event.excludeFromContext` is set
(`docs/extensions.md:1078-1087`), and it fires neither `tool_call` nor `tool_result`.
`!journalctl -u x | grep password` or `!terraform output` bypasses the guard, the prefilter and the
detector entirely on a remote provider — §1's own examples, one keystroke away.
**Fix:** add it to §9 bullet 9 with an explicit accepted/deferred mark; it is the same class as
`codemode` and MCP.

### MAJOR — §5a (224-236) vs §6.2: the phase boundary assigns a phase-2 dependency to a phase-1 component

§5a says phase 1 is "§6.2 plus the derivation change it needs" and phase 2 is "§6.3 plus
`dispatchedProvider` (§6.4)". But §6.2's action table keys every decision on "dispatched provider",
and the placeholder already names `/route-pin local` (a phase-2 command). Either phase 1 ships with
a predicate it does not have, or it uses `ctx.model?.provider` — correct only because phase 1 has no
router — and §6.2 must say so.
**Fix:** state phase 1's predicate explicitly and mark the two placeholder sentences as
phase-dependent.

### MAJOR — §6.5 (476-484): "load order" is asserted to matter but nothing the design touches controls it

`piExtensionNames` builds `piExtensionStoreDir` and the `home.file` links; the loader discovers
extensions from `~/.pi/agent/extensions` plus installed packages, so list order has no effect on
handler order. The claim that list order is "not irrelevant for the detector's `tool_result`
transformation", and assertion 15's "the detector's load position is pinned", have no mechanism —
`secret-routing.ts` sorts between the other two files only by filename.
**Fix:** drop the list-order claim, state that load order is not controllable, and make the named
re-scan hook the actual defence; keep assertion 15 as a property test, not a position test.

### NIT — §6.3 (415-419): the candidate function is claimed shared, but the two callers want different orders

`compaction-summarizer.ts` orders by largest `contextWindow`, then `endpointRank`
(loopback → RFC1918 → `.local` → other), then a locale-independent key — chosen because a plain name
sort once put the *public* route first. The router's "first local candidate" instead inherits
`ctx.scopedModels` order. Sharing the function as-is gives the router contextWindow-first ordering,
which is not what "first local candidate" means.
**Fix:** the shared function is the filter and auth probe, with ordering supplied by each caller; give
the router's ordering rule.

### NIT — §11 (682) vs §6.4: `taintedFromModel` needs a change §11 does not list

Under `route/auto`, `ctx.model` is the virtual model, so the existing `taintedFromModel = ctx.model`
records `route/auto` as the revert target. §6.4 says it "is only set when the tainted read happened
on a physical model" — but under the router the read always happens on a dispatched physical model,
so the sentence is self-contradictory and implies a fourth call-site change absent from §11. Outcome
is safe either way (reverting to `route/auto` is admissible under decision 15), so this is a clarity
fix.
**Fix:** "`taintedFromModel` is set from the dispatched model".

### NIT — §6.2 "Every scan is logged": no bound on ledger growth or TUI noise

One entry per gated result plus one per adjudication, both rendered. A 500-tool-call session gains
500-1000 rendered rows and matching session-file growth, with no cap and no stated cost.
**Fix:** record the trade-off and a bound (collapsed verbosity, or a per-session cap).

### NIT — §6.1 (317): citation off by a section

`default.nix:117` is the `enabledModels =` line; the unmatched-pattern warning is described at
`default.nix:100-101`. The warning itself is real (`dist/core/model-resolver.js:237`, `No models
match pattern`).
**Fix:** correct the citation.

### NIT — §10 probes: two gaps

(a) No probe for a failing `!command` apiKey (sops secret absent, keychain locked) — the likeliest
first-run state, which produces the unreachable path on every hit. (b) P2 checks that the transport
survives the `baseUrl` override, not which `baseUrl` wins; the answer is favourable
(`provider-composer.js:169`: `config.baseUrl ?? model.baseUrl`, overriding the catalog's
`https://api.typesafe.ai/v1/`) and worth stating, because if it flipped, candidate secret windows
would go to TypeSafe's public API. Also worth stating that the classifier path resolves the same auth
as chat (`json-request.js` uses the registry-resolved key and always sends `Authorization: Bearer`,
which confirms the `authHeader` paragraph).
**Fix:** add the `!command`-failure probe; state which `baseUrl` wins and that auth is shared.

### NIT — §10 harness: virtual-model assertions have no stated seam

The existing harness records only `on` handlers; assertions 5, 6, 7, 11 and 17 need
`registerVirtualModel` captured, a fake `ctx.scopedModels` and a fake `ctx.modelRegistry`.
**Fix:** name the seam the way §10 already names the classifier seam.

### Verdict

**NOT READY — one more revision before implementation.** The architecture is sound and unusually
well-grounded in the harness (the `typesafe` baseUrl override, the `bool` answer shape and
`probability` field, `maxRetries: 0` being honoured, the `tool_result` chaining semantics, custom
entries being readable via `getEntries()`, and decision 5's "a tool call cannot exist before the
first assistant message" all check out against `pi-ai` and `pi-coding-agent` source and docs). The
problem is that three things the implementation would be built from are wrong or missing: the Nix
snippet does not implement its own enable rule, the adjudication has no deadline so the whole
failure taxonomy in §7/decision 11 has no mechanism, and the router's default destination — the path
every untainted session takes — is undefined and self-contradictory.

---

## Reviewer 2 — Structural Layout Validator

### Findings

| SEVERITY | Location | Problem | Fix |
|---|---|---|---|
| Major | L27 (§1, third bullet) | `2026-12-02 §9 bullet 8 / §12 open item 6` — the prefix covers only the first half. Under the document's own grammar (L10-12: "Bare `§N` … refer to this document"), `§12 open item 6` resolves to **this** document's item 6, "Widening the gated set". The intended referent is the sibling's item 6 ("Payload gate"). A live regression of round-1 finding B7, which §12 claims "Fixed: header grammar rule, references qualified" — the fix was applied to the first half of a compound reference and not the second. | Repeat the prefix: `2026-12-02 §9 bullet 8 / 2026-12-02 §12 item 6`, or split into two prefixed clauses. |
| Major | L134 (§3, jevos accuracy) and L346 (§6.2, `CONFIDENCE`) | `the labelled sample in §10` / `unvalidated until §10's sample exists` point at §10 *Verification*, which holds probes and seventeen assertions and no labelled sample. The sample is specified only in §12 item 2. Both references resolve to a section that exists but does not hold the referenced artefact. | Change both to `§12 item 2`, or add the sample's definition to §10 and keep §12 item 2 as the schedule. |
| Major | L211-221 (§5, "One declaration, two readers" figure) | Dangling connectors. The caret on L212 sits at column ~72 — under `--read at session_start-->` on L211, not under any label — and terminates a right-hand vertical column running L212-L216. The `+` junction closing `+-- pi.classifier.baseUrl/apiKey ------+` (L215) joins that same anonymous column, so the option's edge terminates at an unnamed box. The left-hand column (L212-L216, col 9) lands inside the word `settings.enabledModels` on L217 and cannot be distinguished from the `^` on L218 that anchors the `+-- derived from piZdrRemoteModels` branch. Two nested branches render at the same indent. The figure is the only place the enable-signal chain (`pi.classifier.apiKey` -> `providers.typesafe` -> detector) is drawn, and §6.1's argument rests on it. | Redraw with one labelled endpoint per column: name the box the classifier config feeds (`models.json: providers.typesafe`), put the `^` directly under its label, and indent the `pi.classifier` branch and the `derived from piZdrRemoteModels` branch at different depths. |
| Major | §3 (L92-145) | `ledger` is load-bearing and used seven times (L87, decision 4 at L154, L188, L661, L682, L698, L745) with no §3 entry. The sibling's §3 registers every load-bearing name it relies on, and this document otherwise follows that convention. Its only near-definition is the parenthetical "the transcript is the ledger" inside a table cell. | Add a `**ledger.**` entry: the branch's recorded entries (tool calls, `secret-routing.taint` entries, withheld placeholders) from which taint is derived; state that it is the transcript, not a side file. |
| Major | L40 (§1) vs L82 (§2a) | Adjacent sections contradict each other on the inheritance claim. §1: "A decision model closes all three" — the three being sibling §9 bullets 3, 4 and 8. §2a: "It removes none of the 2026-12-02 §9 limits." Both cannot hold, and the second interacts with the header's "its §9 limits stay in force". | Scope both: §1 "closes all three **for gated results only**"; §2a "removes none of the **request-side** limits — sibling §9 bullets 3, 4 and 8 are addressed on the reply side, for gated tools, and stand as written for every other path (§9 bullets 6 and 9)." |
| Nit | L621-623 (§9 bullet 10); L663-664, L667-668 (assertions 10, 12) | Continuation lines indented four spaces where every other item uses three. | Normalise to three spaces. |
| Nit | L3-5 (front matter) | No `**Updated:**` line although the document was substantially revised; the sibling carries one and uses it to record what changed. `**Status:**` cites a directory where the sibling cites a named report file. | Add `**Updated:** 2026-12-11 — round-2 revisions` and name a file rather than a directory. |
| Nit | L731-742 (§12, open questions) | Item 1 is already decided ("decided 2026-12-11: the live list") but remains the first entry of an open list. The sibling renders closed items as `~~text~~ **Done <date>**`. | Strike item 1 with a `Done 2026-12-11` note, or move it above the list. |
| Nit | L52-77 (§2) | Goal-set asymmetry: G1/G2 are prose, G3-G6 are bullets. | Keep the prose but emit G3-G6 under a `**New goals.**` lead-in. |
| Nit | L92 (§3 heading) | Titled `Terms` where the sibling's is `Terms this document depends on`, and §3 has no closing `References:` line, so the pi-version baseline the sibling pins there is absent. | Retitle and append a `References:` line naming the pi version and the docs cited inline. |
| Nit | L678-687 (§11) | Header `\| file \| change \|` where the sibling uses title case; `scripts/pi-secret-guard-tests.mjs`/`.sh` merged into one row; `home/hosts/*/userOptions.nix` is a glob. | Title-case headers, split the test-script row, mark the host row as a class explicitly. |
| Nit | L479 (§6.5) | `Wiring and hygiene` breaks the `path — topic` pattern set by 6.1-6.4. | `### 6.5 Wiring, extension list and hygiene` plus a first sentence naming the files. |
| Nit | L727 (§12, M23 disposition) | "`confidence` defined" uses lowercase where the defined symbol is `CONFIDENCE`. | `CONFIDENCE`. |
| Nit | L10-12 (header grammar) | The rule enumerates `§N`, `§N.M`, `decision N`, but the document also relies on `assertion N` (10 uses), `P<n>` (4 uses) and letter-suffixed sections `§2a`/`§5a`, none declared. | Extend the rule: "`assertion N` refers to §10's list; `P<n>` to §10's probe table; `§Na` is a section number like any other." |
| Nit | L700 (§12, B3) | "Endpoint choice is §12 item 5" — item 5 is titled "In-process adjudication"; correct referent, mapping unstated. | "deferred to §12 item 5 (in-process adjudication)". |
| Nit | L517-521 (§8), L158 (decision 8), L590-595 (§9 bullet 5) | Rejections and postures attributed to "the operator" with a date and no pointer. | Add one pointer where the operator decisions are recorded. |

**No blockers.**

### Section-by-section conformance

| § | Present | Conforms |
|---|---|---|
| — | H1 + Date/Status | partial — no `Updated:` line, directory-not-file reference |
| 1 Problem | yes | yes, with one bad cross-reference (S1) |
| 2 Goals | yes | yes; layout asymmetry (N4) |
| 2a Non-goals | yes | yes; contradicts §1 on "closes all three" (S5) |
| 3 Terms | yes | partial — `ledger` missing (S4), no `References:` line (N5) |
| 4 Design decisions | yes | yes — 4-column shape, 18 numbered rows, no gaps |
| 5 Architecture | yes | partial — second figure has dangling connectors (S3) |
| 5a Phasing | yes | acceptable — letter suffix established by the sibling's `2a` |
| 6 Components | yes | yes — 6.1-6.4 are `path — topic`; 6.5 breaks it (N7) |
| 7 Failure handling | yes | yes — 14 rows, inherited rows prefixed `2026-12-02 §7` |
| 8 Alternatives | yes | yes — eight alternatives, concrete trade-offs |
| 9 What this does not stop | yes | yes — ten numbered bullets, marked **Accepted**/**Mitigated**/**Deferred** |
| 10 Verification | yes | partial — no runnable command of its own; the labelled sample is credited here but lives in §12 (S2) |
| 11 Files touched | yes | partial — lowercase headers, merged row, glob path (N6) |
| 12 Review outcome | yes | partial — decided item sits in the open list (N3) |

**Extension relationship.** Reproduces the sibling's full section set, in the sibling's order, with the
sibling's titles. Defers sibling decisions 1-10, §7 rows, §9 limits, §10's command block, §12 item
4's CI smoke test, §8's two-profile isolation. Every deferral is declared at point of use and prefixed
correctly except L27. Adds §5a, decisions 11-18, §6.2-6.5, the probe table, and a third column in the
disposition table.

### Mechanical checks

| Check | Result | Detail |
|---|---|---|
| Heading hierarchy | pass | 1 x H1; 13 x H2 (1, 2, 2a, 3, 4, 5, 5a, 6, 7, 8, 9, 10, 11, 12); 5 x H3 (6.1-6.5); no H4+; no skipped level; `#`-prefixed lines at L246-248 and L296-297 are Nix comments inside fences |
| Fenced-block balance | pass | 14 fence lines, 7 balanced pairs: 172-207, 211-221, 245-255, 295-299, 324-343, 365-370, 396-419 |
| Table well-formedness | pass | 8 tables, every separator and body row matches its header: §4 4x18, §6.1 options 4x2, §6.2 actions 3x4, §6.4 exports 2x2, §7 2x14, §10 probes 2x7, §11 2x9, §12 dispositions 3x32 |
| List markers | pass with nit | `-` for unordered, `1.`…`n.` ordered, no `*`/`+`/tabs; continuation indent 3 spaces except at the three cited ranges (N1) |
| Numbering continuity | pass | decisions 1-18; §9 bullets 1-10; P1-P7; assertions 1-17; dispositions B1-B7 and M1-M25; open items 1-6 — no gaps or duplicates |
| Internal cross-references | 2 defects | All of `§1, §3, §6.1-6.4, §8, §9 bullet {1,3,5,7,8,9}, §10, §11, §12 item {1,2,5}`, `decision {2,3,4,5,6,8,12,14,15,17,18}`, `assertion {11,12,13,16,17}`, `P{2,5,7}` resolve. Exceptions: L27 (S1), L134/L346 (S2). L700 resolves but is titled differently from what is cited (N10) |
| Inherited cross-references | pass | 23 prefixed references checked against the sibling; every `2026-12-02 decision/§/§9 bullet/§12 item` resolves to the right content. Only defect is the unprefixed tail at L27 |
| Header grammar coverage | partial | Uses `assertion N` (10x), `P<n>` (4x) and `§2a`/`§5a`, none declared (N9) |
| Emphasis and code-span balance | pass | Every bold lead-in and backtick pair in prose closed |
| Front matter vs house pattern | partial | `Updated:` absent; Status format differs (N2) |

### Verdict

**Conditional pass — 0 blockers, 5 majors, 12 nits.** The architecture conforms: the section set is
the sibling's plus §5a, in the sibling's order and largely with the sibling's titles; the inheritance
claim is explicit and, with one exception, correctly qualified at every use site; heading hierarchy,
fence balance, table well-formedness, list markers and every numbering sequence are clean. The five
majors are all repairable without touching the architecture: one unqualified cross-reference that
resolves to the wrong document, one intra-document reference to a section without the artefact it
names, one broken figure carrying a load-bearing claim, one load-bearing term absent from the term
registry, and one pair of adjacent sections contradicting each other about what the design closes.
Three of the five sit in the first four sections, where a fresh reader forms the inheritance model —
that clustering, not volume, is why it should not ship unamended.

---

## Reviewer 3 — Style / Technical Copy Editor

### Blockers

**1** — `Blocker | §1, lines 17-40 | "A decision model closes all three."` The antecedent is unresolvable and, on its most natural reading, false. The nearest count is the three bullets (17-30), but two further problems follow under "Separately" (31) and "And" (37), so "all three" has three possible referents. On the bullet reading the claim also overruns the design: decision 1 rejects the payload-level gate, and §9 bullet 9 defers `codemode`/MCP/web-fetch paths, so the third bullet is narrowed rather than closed. A naive reader takes away coverage the document does not provide.
→ "The classifier and the router close these five problems, with one limit: content is judged as it enters the context, not in the outbound payload, so the third bullet above is narrowed rather than closed (§9 bullet 9)."

**2** — `Blocker | §3 Terms (88-135), §2 G4/G6 (56-72), §6.3 | G6 "the scope becomes enforced for routed sessions"; decision 15 "three, not two: local physical, remote physical, routable"; §3 defines neither local, remote, routed session nor branch` Every scope statement in the document is written in words §3 does not define, and two of them changed meaning because this document adds a provider to the same file. "Local" cannot still mean "any provider in `models.json`", since `typesafe` now lives there (decisions 13/14); "routed session" carries G4, G5 and G6 and appears in normative text (§9 bullet 8, assertion 5) with no definition; "remote" is defined only in the predecessor, by negation against a set this document alters.
→ Add three §3 entries: "**local provider, remote provider.** As in 2026-12-02 decision 1: a provider named in `models.json` is local, every provider not named there is remote. `typesafe` is named there and is neither — it serves the classifier and is excluded by name wherever a chat model is chosen (decision 14). **routed session.** A session whose selected model is `route/auto`. G4, G5 and G6 bind only there. **branch.** pi's transcript branch as named in `session-format.md`; 'last entry on the branch' means the branch the current session is on."

### Majors

**3** — `§3 (124-129) | "**ZDR.** Zero data retention: an endpoint whose provider terms the operator has read and treats as not retaining request bodies."` Shared term redefined without a note. 2026-12-02 §3 defines it as "the provider keeps no copy of the prompt and cannot be compelled to produce one". The new wording drops the compulsion clause, swaps the object (prompt → request bodies) and makes the unit an endpoint rather than a provider. A reader taking the definition from either document gets a different gate, and `piZdrRemoteModels`, G1 and G6 all rest on it.
→ "**ZDR.** Zero data retention, as 2026-12-02 §3 defines it: the provider keeps no copy of the prompt and cannot be compelled to produce one. This document adds one operational test — the operator has read the terms and treats the endpoint as not retaining request bodies — and does not widen the term."

**4** — `§3 (105); §8 (551); §9 bullet 1 (558) | "appended by the detector"; "a 79.6% detector asked about a blank"; "a detector whose transfer to this corpus is unmeasured"` "detector" and "classifier" are used for one another exactly where accuracy is asserted. 79.6% is the classifier's figure; the detector is the composite handler whose recall is unmeasured. The conflation makes a measured claim about one component read as a claim about the other.
→ Define once in §3 — "**detector.** The `tool_result` handler: prefilter plus one adjudication." — and fix the two attributions: "a classifier at 79.6% asked about a blank", "a classifier whose transfer to tool output is unmeasured".

**5** — `§2 (53); §9 bullet 4 (584); decision 10 (160); §3 (140) | "G1 … is a scope there, not a boundary"; "G1 stays a scope there exactly as it is today"; "so the scope does not need to widen today"; "It is the recall bottleneck of G3"` One word, two opposed senses: a declared-but-unenforced limit (53, 584) and coverage (140, 160). The predecessor labels the first sense "declared scope" (its G1 heading), so bare "scope" is ambiguous here, and the ambiguity lands on the goal statement G6 is written against.
→ Keep "scope" for coverage only; use the predecessor's phrase for the other: "G1 is a declared scope there, not an enforced boundary"; "G1 stays a declared scope there, exactly as it is today".

**6** — `§1 (32); decision 12 (162); §8 (526) | "the only refusal available is to revert a switch the operator already made"; "a switch would discard the prompt cache"; "today a missed taint matters only if the operator chooses to switch"` 2026-12-02 §3 states the pair's rule explicitly — "**Nix switch** means `home-manager switch` … **Model switch** means `/model`, `Ctrl+P`, or `pi.setModel()`. The document never uses 'switch' alone." This document breaks it three times, in sentences where the referent matters.
→ "revert a model switch the operator already made"; "a model switch would discard the prompt cache"; "only if the operator chooses to switch models".

**7** — `§6.1 (274-291) | three consecutive paragraphs stating one proposition` "There is no enable switch and no second carrier", "The loop closes at Nix evaluation", "Registration is gated by what Nix emits". Repetition is not the only cost: the middle paragraph introduces a distinction with no consequence which the reader must decode and cannot act on.
→ One paragraph: "**No enable switch, no second carrier.** Adjudication is on when `providers.typesafe` is present in `models.json`, the file the guard already reads; Nix emits that block if and only if `pi.classifier.apiKey` is a non-empty string. An empty key emits nothing — no classifier in the catalog, no detector, no `route/auto` — so there is no half-configured state and the router-only combination §8 rejects cannot be built."

**8** — `near-verbatim duplication in ten places` "Two hatches, and they are not interchangeable"; the memoisation sentence; "a *local* session, which today sends nothing anywhere"; "A prefilter miss is visible as a scan with no hit"; "in the only sense available without a second authority" (x3); "recall bottleneck" (x3); "a provider id the operator cannot select without leaving the router"; "a generated artifact was deleted rather than keep two"; "no half-configured state" (x3); "one notify per session" (x4). A spec reader cannot tell whether the repetition is emphasis or a second, slightly different rule — and d7/d14 read as two separate events until checked.
→ Keep one statement per pair and cross-reference: hatches → §9 bullet 3; memoisation → §6.2; jev egress → §9 bullet 7; scan-log attribution → §9 bullet 1; second authority → §3; recall bottleneck → §3; `localHint` → §6.4; generated artifact → decision 7 only; half-configured state → §6.1 only; notify cadence → decision 11 only.

**9** — `§6.2 (313) | "`ENC[` (sops ciphertext, which is the most-read secret-shaped content in this repo and is safe to disclose)"` "most-read" is a measured-sounding superlative with no measurement, doing load-bearing work: it is the reason `ENC[` is in the veto set. "safe to disclose" is the same class of unbacked claim.
→ "`ENC[` (sops ciphertext: it appears throughout this repo's configuration and is safe to disclose)" — and put any frequency claim behind the measurement §12 item 2 requires.

**10** — `§1 (44); §3 (139); §12 item 5 (749); §3 (117) | "answers in 28-130 ms on **titan's CPU**"; "a deterministic, in-process, sub-millisecond scan"; "answers in tens of milliseconds on a CPU"; "88.8% on held-out rules … (DynaBench)"` Numbers without their basis, and two that disagree: "tens of milliseconds" contradicts the 130 ms upper bound in the same document; "sub-millisecond" is stated before anything measures the prefilter; "held-out rules" does not say held out from what.
→ §1: "answers in 28-130 ms per single-question call on titan's CPU (measured 2026-12-10)". §3: drop "sub-millisecond" until §10 measures it. §12 item 5: "answers in 28-130 ms on a CPU (§1)". §3 accuracy: state what the held-out set is and what the DynaBench task is.

**11** — `§3 (142) | "a veto is content that is secret-shaped and known safe to disclose"` "known" names no knower and no evidence, and §6.2 states the opposite rule in the same terms: "nothing joins that set without a measurement". **CALIBRATE.**
→ "a veto is content that is secret-shaped and approved for disclosure; §6.2 fixes the set and the rule for adding to it".

**12** — `§7 (502) | "classifier reachable but not ours"` Undefined referent in a normative failure row; the behaviour depends on which of three readings is meant.
→ "classifier reachable but not serving `jev-latest`".

**13** — `decision 18 (168) | "so the deadline would not be the deadline"` "the deadline" is used nowhere else and is not one of the document's terms.
→ "The transport retries twice by default, each attempt with a fresh timeout, so a timeout would bound one attempt and not the call; `maxRetries: 0` makes it bound the call."

**14** — `decision 16 (166) | "the smallest thing that can answer the question"` Unverifiable superlative; nothing establishes that ±512 B x 8 is the minimum, and §6.2 calls the same numbers "unvalidated".
→ "limited to the bytes the question needs: ±512 B around each hit, overlaps merged, 8 windows at most."

**15** — `§6.5 (481-483) | "the pruner reports anything undeclared and drops its `home.file` link, so an omission here is a silent removal"` Self-contradiction in one sentence: a pruner that reports cannot produce a silent removal.
→ "the pruner deletes any file in the extensions directory whose name is not in that list, and reports the deletion, so an omission here removes the detector on the next Nix switch while the build still succeeds".

**16** — `§11 (683) vs §6.4 (452-453) | "Its `providerIsLocal(ctx.model?.provider)` site is left alone because it asks what is in context"` Contradicts the document's own rule: "`model_select` asks about the *target*, not about what is in context". If `ctx.model` answers "what is in context", decision 5 fails; if it does not, this rationale is wrong.
→ "… because it asks which provider serves the summarisation call, not which provider the router would select."

**17** — `decision 4 (154) | "Duplicating the flag would create two truths; importing it creates three."` The third truth is never named, and it is the argument that rejects the alternative.
→ "Duplicating the flag leaves two copies of one fact; importing it leaves three — the transcript, the guard's module state, and the importer's copy."

**18** — `§2a (89) | "Nothing here blocks it."` An assurance with no evidence, no actor and no reader decision. **DROP.**
→ Delete. The preceding clause survives on its own.

**19** — `decision 7 (157); decision 14 (164) | "A second generated artifact was deleted once already in review."; "the predecessor deleted a generated artifact rather than keep two"` Review history offered as the technical reason, twice in one table. **CALIBRATE** and de-duplicate.
→ Decision 7: "2026-12-02 decision 2 removed a generated `config.json` for the same reason." Decision 14: keep "one list, filtered, not a second list" and drop the artifact sentence.

**20** — `§9 bullet 3 (571-582) | "**Mitigated** by … **Accepted** as the cost of decision 2."` §9's preamble promises one marking per bullet; this carries two, making the register unparseable at a glance and leaving the residual unstated. Bullet 1 shows the correct shape.
→ "**Mitigated** by the closed veto set, by naming ciphertext and hashes as `false` in the question, and by a placeholder that forbids retry and names both ways out. Residual, **accepted**: a false positive on a remote provider still costs the operator the pin or the clear (decision 2)."

**21** — `§6.3 (428-431) | "notify once and go local rather than treating it as unscoped"` Passive evasion: nobody is named as the party that would "treat it as unscoped", and "unscoped" is defined nowhere; "go local" has no candidate on the stated premise.
→ "notify once and fall through to the local branch."

**22** — `§6.3 (436) | "Credential presence is not credential validity — the summarizer already measured that."` "measured that" does not say what was measured or where the result lives. **CALIBRATE.**
→ "Credential presence is not credential validity: `compaction-summarizer.ts` treats a candidate whose credentials do not work as failed when its call fails (2026-12-02 §6.1)."

**23** — `§9 bullet 1 (564) | "a result the gate never saw is attributable to the gate"` "the gate" has two referents here — the guard, and the gated tool set — and the first reading reverses the attribution.
→ "a result that never reached the detector is attributable to the gated set, not to the classifier".

**24** — `§2 G5 (62) | "**G5 — automatic selection, outbound.**"` The headline claims automation for a goal whose second half is a manual command, and "self-hosted" is the predecessor's word for what this document elsewhere calls "local".
→ "**G5 — automatic outbound selection.** … taint moves the session to a local model by itself. Inbound — reading a secret path on a routed session — stays manual: `/route-pin local`, one command, which keeps `route/auto` selected (§9 bullet 8)."

**25** — `§9 bullet 5 (588-590) | "the set the router reads is local providers plus the declared ZDR list"` Incomplete enumeration: it omits `route/auto` itself, which §6.1 requires in `enabledModels`, and `pi.extraEnabledModels`, which the same bullet names two sentences later.
→ "local providers, plus the declared ZDR list, plus `route/auto` itself, plus anything `Ctrl+S` or `pi.extraEnabledModels` has added".

**26** — `§8 (517-518, 525, 536-537) | "front-runs the deferred complexity phase"; "**Router only.** Cheapest"; "still the fallback if this proves annoying"` Three subjective or unbacked evaluations: "front-runs" is finance jargon and names a section titled "Complexity tiering"; "cheapest" has no comparator; "annoying" is a feeling offered as a decision criterion.
→ "settles model choice before the deferred complexity tiering (§12 item 4) is measured"; "**Router only.** The smallest of the three: no classifier, no payload egress. It closes G6."; "still the fallback if phase 1's measured friction proves unacceptable".

### Nits

27. Header (10): "Supersedes nothing." → "Supersedes: nothing. Extends `2026-12-02-pi-secret-provider-routing-design.md`; …"
28. §2 (54): "G2 is unchanged and restated nowhere here." → "G2 is unchanged and is not restated here."
29. Decision 5 (155): "the router would be dead on arrival" → "so every secret read under the virtual model would be blocked as remote and the router could never dispatch".
30. Decision 13 (163): "Probe P2 confirms before implementation." → "Probe P2 confirms this before implementation."
31. §3 (105-106): "Derived in one function … by the guard and by every reader." → "…, called by the guard and by every other reader."
32. §6.2 (374): "It is repeated in the notify, which is where the human reads it." → "The notify carries the same remedy."
33. §6.5 (491-493): the double negative → "`piExtensionNames` order does not affect the router, which calls the guard's getters at request time. It does affect the detector's `tool_result` transformation, which is ordered against every other transformer."
34. §5a (229): "nothing about operator muscle memory changes" → "no operator command changes".
35. §6.2 (380): "which is exactly the attribution §9 bullet 1 needs" → "so a prefilter miss is attributable (§9 bullet 1)".
36. §10 (635, 643): "Probes, the operator runs …" → "Probes the operator runs …"; P6 → "does a classify round trip work from each network position (LAN, mesh, public internet)?"
37. §12 item 3 (744): "a second key is easy but the footer is not empty" → "a second key costs one footer slot; the footer already shows the selected model, the dispatched model, the taint and its trigger".
38. §12 item 5 (757): "nothing in this design runs inference on llm01" → "nothing in this design runs inference on halogen's host (llm01)".
39. §9 bullet 9 (618): "the two laptop hosts" → name them.
40. §6.4 (468-470): "The extension contract … is why:" → "… explains why: an export must be a pure function of its arguments and the filesystem, never of module state."
41. §3 (109, 116): headwords that argue rather than define → "**jev.** The classifier endpoint `https://jev.titan.arrieta.eu`, operator-owned and on the same network as halogen; §9 bullet 7 records what that does and does not change."; "**router allowlist.** The live `settings.enabledModels` set read at `route()`; it is the policy (see §2 G6)."
42. §8 (551): "loses the only thing that made it better than the prefilter" → "loses the semantics that make it better than the prefilter".
43. §10 (630): "the suite already protects that property structurally" → "the rule the suite already enforces".
44. §5a (237): "Phase 1's derivation change reaches compaction without touching it, which is the argument for one derivation over two." → "is inherited by compaction with no change to `compaction-summarizer.ts`, which is why the design keeps one derivation."
45. §6.2 (347): "The same is true of the window size and the hit budget." → "The window size and the hit budget are unvalidated constants in the same file, for the same reason."
46. §6.3 (433-436): "the opposite of branch behaviour" → "… where it was never set, which is not branch-scoped behaviour".

### Verdict

**Not ready.** Two blockers, both in load-bearing prose: §1's "closes all three" misstates what the design
covers in the sentence a reader will remember, and the scope words G4/G5/G6 are built from ("local",
"remote", "routed session") are used normatively without definitions, one of them because this document
changes the provider set it refers to. The ten majors are a second editing pass — six are verbatim or
near-verbatim duplication that a reader cannot distinguish from a second rule, and four state claims more
strongly than their evidence (a `ZDR` definition narrowed from the predecessor's, "most-read",
"sub-millisecond", "known safe"). No rewrite is warranted.
