# Round 2 — Stage 6 Comprehension Test (Naive Reader)

Target: `docs/superpowers/specs/2026-12-10-pi-classifier-taint-routing-design.md`
Range: full file (760 lines). Document only — no repo, no predecessor, no harness docs, no
round-1 reports. No standard applied; this stage measures self-containment.
Reviewer: `egm-comprehension`.

---

## Paraphrase (feature)

The document proposes two coupled additions to a coding agent called **pi**. First, a *detector*:
whenever the agent runs a file read, a shell command, or a grep, the *result* is scanned for
secret-looking material — not the request — and if a self-hosted classifier judges the result to
contain a credential and the session is currently talking to a remote model, that content is replaced
by a placeholder before the next request is assembled. Second, a *router*: a virtual model named
`route/auto` that picks the physical model automatically, local while the session is "tainted" (has
seen secrets), remote otherwise, so the operator does not have to keep reaching for `/model` to stay
inside the data-residency rule. The classifier (`jevos-v5`, served on a host called jev, called over
pi's `typesafe-system-one` API) answers exactly one positively-phrased yes/no question per result over
small windows of text around pattern matches, and it may only ever *add* taint, never remove it; a
deterministic in-process prefilter decides whether the classifier is consulted at all. The stated
"why": today's gate only looks at the shape of a request (a path, command tokens, a grep root), so
`terraform output`, a piped `journalctl`, or a build log echoing an environment variable walk straight
through, and `$VAR` expansion is invisible; and because model switching only *notifies*, the only
available refusal is to revert a switch the operator already made. So: content-aware taint (G3),
prevention rather than reporting (G4), automatic outbound selection (G5), and actually enforcing the
declared "ZDR remote" model scope for routed sessions (G6).

## Paraphrase (implementation detail)

The detector is a `tool_result` handler in a new extension file `secret-routing.ts`. A prefilter
produces *hits* or *vetoes*; vetoes (sops ciphertext `ENC[`, SRI/Nix base32 hashes, a PEM certificate
without a private key) pass through untouched; hits get exactly one `ctx.modelRegistry.classify()`
call answering one `bool` over at most 8 windows of ±512 B, `maxRetries: 0`, memoised by content hash.
On a "secret" verdict: if `dispatchedProvider(ctx)` (taken from the last assistant message on the
branch, because the virtual model's provider id is not in `models.json` and would otherwise be misread
as remote) is local, the session is tainted and the content still passes; if remote or unknown, the
session is tainted *and* the content is replaced with a placeholder that tells the operator not to
retry and how to reach a local model. On classifier error/timeout, content passes with one notify per
session. Taint is never held in module memory: `taintFromTranscript` re-derives it from tool-call
shapes plus `secret-routing.taint` ledger entries plus withheld placeholders, which is what makes
reload/resume/fork work. The router is a virtual model registered under provider `route`, id `auto`;
`route()` returns a model plus `thinkingLevel`, keeps `previous` on continuation, `failed ?? previous`
on retry, and otherwise selects local when tainted or pinned local, else "declared default remote";
candidates are the scoped models ∩ chat models minus the router's own provider; the pin is a branch
entry, not router state. The guard gains `dispatchedProvider` at three call sites and admits a fourth
"routable" category in `model_select`. In Nix: two options (`pi.classifier.baseUrl`,
`pi.classifier.apiKey`), the built-in `typesafe` provider overridden with that `baseUrl`, `route/auto`
added to `enabledModels`, a filter that keeps `typesafe` out of that derivation, and the runtime enable
signal is simply the presence of `providers.typesafe` in the generated `models.json`. Verification is
7 probes and 17 assertions, plus a labelled sample of real tool results that must exist before phase 2
ships.

---

## Findings

| SEVERITY | Location | What is undefined or unstated | What a naive reader would assume instead |
|---|---|---|---|
| Blocker | §4 decision 15 / §6.4 vs §5 architecture diagram | The diagram says `model_select -> the *target*, admitting local, routable, and nothing else`. Decision 15 and §6.4 say `model_select` admits "a local target, **a remote target that is not tainted**, and a routable target". Opposite contracts for the same predicate: one forbids any remote target, the other allows it when clean. | I would believe the diagram (remote selection refused outright) and conclude decision 6's "selecting a plain model would drop the policy" is impossible — or believe §6.4 and conclude the diagram is wrong. Neither is workable. **Needed:** one canonical statement of `model_select`'s admit set, and deletion or correction of the other. |
| Blocker | §3 "router allowlist" + decision 7 + §9 bullet 5 vs §6.3 "Candidates come from `ctx.scopedModels` (resolved at session start)" | The policy set is defined three ways: the live `settings.enabledModels` read *at `route()`* (§3, decision 7, §9 bullet 5, §7's claim that "a running pi updates its router mid-session"), versus `ctx.scopedModels` resolved *at session start* (§6.3). §9 bullet 5 asserts a mid-session `Ctrl+S` append is observed by the router; §6.3's source implies it cannot be. | That a mid-session append changes routing in a routed session. If §6.3 governs, the append is invisible until restart and §9 bullet 5's entire "the change *is* the policy" argument describes a list nobody reads. **Needed:** one runtime source, its resolution time, and §7's row reconciled to it. |
| Major | §1, first bullet, `kubectl get secret -o yaml` | "`kubectl get secret -o yaml` is in the table and is still not caught, because the table matches the request and not the reply." Contradictory to a reader who does not know the table: if the command is in the table, the request-side gate should refuse it. | I assume "in the table" means exempted/passed by the table, or that the sentence is inverted. **Needed:** what the table entry matches, and why matching request text fails to taint — the reply is what carries the value. |
| Major | Header, `2026-12-02-pi-secret-provider-routing-design.md` | The document declares it is not self-contained ("Read it first") and then leans on it throughout: §2a, §8, §9 bullets 3/4/8, §12 items 1/4/6, decisions 5/6/8, §7, §10. No path is given, only a bare filename. | I assume it sits beside this file. If it does not, roughly a third of this document's assertions are unresolvable. **Needed:** a path or link, plus a one-line restatement of each inherited rule used as a premise — particularly 2026-12-02 §7 and §9 bullets 3/4, cited as the motivation for this whole design but never summarised. |
| Major | §2 Goals, G2 | "G1 and G2 are 2026-12-02's goals and stay in force… **G2 is unchanged and restated nowhere here.**" G2's text exists nowhere in the document. | I assume G2 is about something other than secrecy, which §2a seems to contradict. **Needed:** G2 in one sentence, even if only to say it is untouched. |
| Major | §3 "jev and halogen, one trust domain"; §1; §12 item 5 ("halogen", "llm01", "titan") | `halogen`, `titan` and `llm01` are never defined. §3 says jev and halogen are "operator-owned services on the operator's own network" but never says halogen is a *chat model*, though G5's "self-hosted model" concept, decision 12's cache argument and "shares no accelerator with any chat model" all depend on that. `titan` is used as a machine ("titan's CPU"); `llm01` appears once, as something inference must not run on. | Halogen is a local chat model on a GPU host (an inference, not a fact the doc gives). Titan is a host. llm01 is a GPU. **Needed:** one sentence each, plus the relationship between titan, llm01 and "the two hosts that run pi". |
| Major | Throughout — `pi` itself | The subject of the document is never defined or linked. "Both hosts that run pi", "pi supports the API natively", "pi loads each extension through its own jiti". An outside reader learns pi is an agent harness with extensions, sessions, a TUI footer, a model registry and virtual models — all inferred. | pi is an internal tool with no public documentation, so every `pi.*` API name is magic. **Needed:** one line on what pi is and where its extension API is documented. |
| Major | §6.3 `pinned == "remote"` branch | The third and fourth branches are identical, so `route-pin remote` has no observable effect, yet the command is documented as `local\|remote` and §9 bullet 3 treats the pin as one of "two hatches". | That `route-pin remote` forces a remote model while tainted (a loosening hatch) — elsewhere forbidden — or that the command is broken. **Needed:** state that `remote` is inert while tainted, and whether the argument is offered at all. |
| Major | §6.3 "declared default remote" | Appears twice in the pseudocode, never defined. Which option, file, host? First chat provider in the allowlist, a literal model id, or something in `userOptions.nix`? | The first remote entry in the router allowlist. **Needed:** the declaration site and the tie-break when several remotes are clean. |
| Major | §6.4 `taintedFromModel`, `previousModel`, `STATUS_KEY`, `localHint()`, `localProviderInfo()`, `piExtensionNames`, `piExtensionStoreDir`, "the pruner" | Existing guard/Nix symbols used as if already known. Nothing says which exist today and which are new; §11 lists files, not symbols. `taintedFromModel` matters most: §6.4's routable-target argument turns on when it is set. | All existing, behaving as named. `taintedFromModel` is not guessable. **Needed:** a short "symbols this document assumes exist" list, or a pointer to the predecessor section that defines them. |
| Major | §6.5 "the pruner reports anything undeclared and drops its `home.file` link" | "The pruner" is undefined. | A Nix-level hygiene step. **Needed:** one clause saying what mechanism this is and where it lives. |
| Major | §1, §9 bullet 9, §12 item 6 — `codemode`; §9 bullet 9 — `pi-web-access`, "subagent transcripts" | `codemode` appears twice as a content path carrying arbitrary text, never defined. `pi-web-access` is named as an extension with no link. "Subagent" is undefined for a harness reader. | `codemode` executes generated code and returns output. A guess. **Needed:** a clause per content path, since these define the deferred scope's boundary. |
| Major | §6.2 placeholder and decision 2 / G4 ("prevented", "The content was not sent to a remote model") vs §6.2 "the command has already run by the time `tool_result` fires"; probe P4 ("including where the original still lives in the session store") | The document claims prevention, but the result has already entered the transcript when the decision is made, and P4 concedes the original may still be in the session store. Nothing says what a `resume` does when the store holds the pre-withholding text; assertion 9 only mentions ledger entries and the placeholder. | That the tool result never entered the context at all, so "was not sent to a remote model" is literally true of every send — or that a resumed session reloads the secret text without re-withholding. **Needed:** an explicit statement of where the original text still exists after withholding, and what the next send and a resume do with it. |
| Major | §3 "taint" — "a shape-table match on a `toolCall`" | The shape table is the existing gate's table, never defined here, though §1 depends on knowing what it does and does not match. | A table of path/command patterns that produces a taint. Roughly right, but the reader cannot tell whether this design extends it. **Needed:** one sentence plus where the table lives. |
| Major | §10 "Extend `scripts/pi-secret-guard-tests.mjs`…"; "The command block is the one in 2026-12-02 §10" | The harness is assumed. How to run the suite, what the command block is, and how "no assertion may touch the network" is "structurally protected" are all inherited. | The reader can run the suite but cannot tell what it prints or what a pass means. **Needed:** the run command or a link. |
| Major | §3 "selected model" / §6.3 / `virtual-models.md:4`, `session-format.md`, `models-configuration.md:16`, `:22` | Four external references with no path or URL. `virtual-models.md` defines the central abstraction, cited by line number, unreachable. | These are pi's docs in some repo I do not have. **Needed:** links, or inline definitions of "virtual model", the `model_select` session-format entry, and `authHeader`. |
| Major | §6.3 candidates, §3 "branch", `/tree`, `--models`, `Ctrl+S`, `Ctrl+P` | pi vocabulary is load-bearing and undefined: `branch` (pin-as-entry, taint derivation, `dispatchedProvider` all rest on it), `/tree`, `Ctrl+S` (the mechanism by which policy can silently change — never explained), `Ctrl+P`, `--models`, and the `scopedModels`/`enabledModels`/`getAll()` triple. | `Ctrl+S` toggles model enablement in the picker; `/tree` navigates branches. Guesses. **Needed:** a "pi vocabulary used here" list, since the safety argument depends on these behaviours. |
| Major | §6.1 "the rule already written for `pi.publicApiKey`" and "a `!command` pi resolves at request time" | The `!command` convention is described obliquely ("it is a command, never a literal") but never defined, and `pi.publicApiKey` is an undefined existing option. | The `!` prefix means "look this up at runtime". Correct guess, but the security argument rests on it. **Needed:** define the form and where it is resolved. |
| Major | §3 "ZDR"; §9 bullet 5; §6.1 | `opencode-go`, `glm-5.3-flash`, `deepseek-v4.1-flash`, and `userOptions.nix` vs `pi.extraEnabledModels` (whose file?) are undefined. `piZdrRemoteModels` is "a module literal, not a host option" but `extraEnabledModels` is a host-level addition, and neither declaration site is named. | `opencode-go` is a provider id; `piZdrRemoteModels` lives in the pi module. **Needed:** a one-line map of the Nix options this design touches and where each is declared. |
| Major | §10 / §12 item 2 — `CONFIDENCE` | The security-critical threshold has no value and no stated default. §12 says "`CONFIDENCE` is a guess". | Any number between 0.5 and 0.9. **Needed:** at minimum a stated phase-1 value, flagged provisional, so behaviour is auditable. |
| Major | §6.2 error/timeout row vs §6.4 / §7 — the "unknown" dispatched state | §7 says "dispatched model unresolvable → treated as remote (fail closed for content)". The classifier may be consulted with an unknown dispatched provider, and on error passes. So the reader cannot tell whether "unknown" taints. Local+secret taints; unknown+error passes. Compounded by decision 5's "falling back to unknown is safe", the reader holds three treatments of "unknown". | "Unknown" withholds when the classifier says secret, and passes when the classifier fails. Probably right, but nowhere stated as one rule. **Needed:** one sentence defining "remote or unknown" as one category across verdicts and errors. |
| Nit | §6.1 `default.nix:117`, §9 bullet 5 `default.nix:113-126`, §6.4 `sops-routing-guard.ts:214-232` | Line numbers against files named without paths; the repo has at least `modules/home-manager/pi/default.nix`. | That is the file. **Needed:** paths on first use. |
| Nit | decision 14 and §6.1 — the hardcoded `"typesafe"` filter | The rename tradeoff is stated. Undefined: what the unmatched-pattern startup warning is and what it looks like, so a broken filter is unrecognisable. | pi warns at startup. **Needed:** what the warning says. |
| Nit | §1 "answers in 28-130 ms on **titan's CPU**" | A measured range with no protocol, percentile, payload size or hardware note, yet load-bearing for decision 10 ("a WAN round trip per tool call is not affordable") and decision 18. | Typical for real window payloads on a LAN, measured on a smaller probe. **Needed:** what was measured and which end is the LAN figure. |
| Nit | decision 16 / §6.2 — "±512 B", "8 windows maximum" | No basis for either number, shipped as phase-1 defaults, so the reader cannot tell whether 512 B contains, say, a multi-line private key block starting 600 B before the match. | 512 B was chosen to fit the classifier's expected input size. **Needed:** why ±512 B is sufficient for the signal it must capture. |
| Nit | §3 "jevos-v5 accuracy, as published" | "Source: jevos-v5 release notes, read 2026-12-10" — no URL; same for `DynaBench`. The non-transfer disclaimer is clear and good. | The release notes are reachable. **Needed:** the URL. |
| Nit | decision 3, §9 bullet 3, §7 — `/secret-guard-clear` | Referenced as existing, described as removing the taint behind a confirm. What it clears, and whether it clears a detector taint or only a shape-table taint, is not stated; assertion 4 requires "the detector never clears a taint", which the reader must reconcile with a command that does. | It clears the whole session taint, whatever the source — which reads as a contradiction with "monotonic" unless the human-confirmed path is named as the exemption. **Needed:** one sentence saying the human-confirmed clear is the sole exception to monotonicity and is unreachable by the model. |
| Nit | §12 "five Goldfish passes — initial zoom out, comprehension, design/structural/style critics, and an intermediate zoom out" | "Goldfish pass" and "zoom out" are internal methodology, undefined and unlinked. | Internal jargon. The review directory is linked, which is sufficient if that directory explains the method. |
| Nit | §6.2 "`jiti` with `moduleCache: false`" | `jiti` is a third-party loader named without a gloss, and decision 4's "three truths" argument depends on its caching semantics. | The harness's TS loader. **Needed:** one clause. |
| Nit | §5a "phase 1's hatch is `/model` plus the existing clear; phase 2 adds the pin" vs §6.2 placeholder | The placeholder always names `/route-pin local`, which does not exist in phase 1. | Phase 1 has the pin. **Needed:** say the pin sentence is phase-2 text, or that the placeholder is fixed per phase. |
| Nit | §6.2 "`bytes`, `ms`, `hit\|none`" | "ms" of what — prefilter only? §9 bullet 1 and §12 item 2 make this log the measurement instrument for the whole design, so each field's definition matters. | Prefilter duration. Probably right, but it should say, and whether the adjudication entry carries the result's byte count for the FP-rate calculation. |
| Nit | §6.3 `contextWindow`, `thinkingLevels`, `maxTokens` | `thinkingLevel`/`thinkingLevels` is used four times, never defined. | A reasoning-effort enum. **Needed:** one clause. |
| Nit | Date/status header | `**Date:** 2026-12-10` with `Status: draft, reviewed 2026-12-11`, and every decision carries an operator date, but the reader is never told that "operator" is one human whose dated decisions are authoritative. | "Operator" means the repo owner. **Needed:** one line in §3. |

## What a self-contained version would need

Beyond the fixes above: a short glossary of pi vocabulary (`virtual model`, `branch`,
`tool_call`/`tool_result`, `session_start`, `model_select`, `reason: continuation/retry/direct`,
`scopedModels`, `appendEntry`, `thinkingLevel`, `!command`, `/model`, `/tree`, `Ctrl+S`, `Ctrl+P`,
`--models`), a "symbols assumed to exist in the guard" list, and a link to the predecessor plus
one-line restatements of the four inherited facts the design actually uses (decisions 5/6/8
behaviour, 2026-12-02 §7, §9 bullets 3-4, and G2).
