# Stage 6 — Comprehension Test (Naive Reader)

Target: `docs/superpowers/specs/2026-12-10-pi-classifier-taint-routing-design.md`
Range tested: full file (1..470). Reviewer saw the document alone — no repo, no predecessor,
no pi harness docs. No document standard applied: this stage measures self-containment.
Reviewer: `egm-comprehension` (persona `agents/comprehension.md`).

---

## Paraphrase (feature)

The document adds a content-based second layer to an existing guard around the pi coding
agent. Today that guard only judges a *request by its shape* — which path a `read` names,
which tokens a `bash` command contains, what root a `grep` uses — and blocks or allows before
the command runs. It never looks at what the command returned. The document builds a separate
extension that runs *after* a tool result exists: it performs a cheap deterministic byte-scan
(a "prefilter") of the returned text, and if the scan hits anything secret-shaped it asks a
self-hosted yes/no classifier at `https://jev.titan.arrieta.eu` (model family named
`jev-v5`/`jev-latest`) one question — "does this text contain a live credential that would be
disclosed to a third party?" — and gets back a probability. If that probability is at or above
a threshold, the session is marked "tainted". A taint is one-way: the classifier may create
one and may never remove one; only a human confirmation path can clear it. Whether the
offending content *survives* depends on which physical model is currently answering: on a local
model it is kept and merely noted, on a remote (or unknown) model the tool result is replaced
with a placeholder that tells the agent not to retry, so the secret never enters a request
bound for a third party.

The second half is a virtual model called `route/auto` that picks the physical model per
request: when the session is tainted only local models are candidates, when it is clean the
candidates are the local models plus an allowlist of remotes, and a per-session pin can force
`local` or `remote`. The stated motivation is four goals numbered G3–G6: catch secrets by
content rather than by command shape, withhold them before egress instead of reporting after
the fact, move the operator's session automatically so they never have to hand-manage `/model`,
and turn an existing declared-but-unenforced "ZDR remote models" list into something a routed
session actually obeys. The guard stays the authority and the router is described as a
convenience layer that must be optional, because a session on a plain model must be no weaker
than today.

## Paraphrase (implementation detail)

Nix side: the endpoint and key become `pi.classifier.*` options, the routing behaviour becomes
`pi.routeModel.*` options, and the built-in `typesafe` provider gets its `baseUrl`/`apiKey`
overridden in place rather than being redeclared, so pi's own catalog entry and API
implementation survive; the credential is supplied as a `!command` and never stored in the repo
or the Nix store. Because that override puts `typesafe` into the same attribute set that
`enabledModels` is derived from, the derivation gets an explicit filter so a classifier
provider does not produce a `typesafe/*` pattern matching no chat model. `route/auto` is added
to `enabledModels`; the classifier is not.

TypeScript side: a new file `extensions/secret-routing.ts` registers a `tool_result` handler
(prefilter signal list, then one `bool` classify call through `ctx.modelRegistry.classify()`
with a confidence threshold, a byte cap, and a timeout) and registers the virtual model with a
`route(request, ctx)` function whose pseudocode is given. A placeholder string is specified
verbatim. The existing `sops-routing-guard.ts` gains three exports (`dispatchedProvider`,
`sessionIsTainted`, `taintSession`) and four existing call sites stop reading
`ctx.model?.provider` in favour of the dispatched physical model, because under a virtual model
the selected model's provider id is the router's own id, is absent from `models.json`, and
would therefore be classified as remote — which the document says would make every secret read
under the virtual model get blocked. Sections then cover failure handling in a table,
alternatives rejected, what the design still does not stop, six probes and ten assertions to
run, the file list, and four open questions.

## Findings

| SEVERITY | Location | What is undefined or unstated | What a naive reader would assume instead |
|---|---|---|---|
| Blocker | Lines 4-7 (header) and §3 "taint" | The document states it "names only what changes" and relies on `2026-12-02-pi-secret-provider-routing-design.md` for "decisions 1-10, §7, §9". Several load-bearing rules are cited only by number: "decision 6" (§1), "decision 5 of 2026-12-02" (§6.4), "2026-12-02 decision 8 already fixed the gated set" (decision 10), "decision 2" (decision 7), "§2a", "§12 open item 6". Those rules are never restated, and no path or link to the predecessor is given. | A reader assumes the predecessor is a sibling file they can open, and assumes each cited decision number means whatever they imagine ("decision 8 = the gated set" — with no list of what the gated set contains beyond the three tool names named elsewhere). |
| Blocker | §3 "taint" | The central mechanism is defined only as "Unchanged from 2026-12-02 §3. Module state in `sops-routing-guard.ts`, re-derived from the transcript on `reload`/`resume`/`fork`." No statement of what the flag is, how it is re-derived (which transcript pattern produces it), whether it is per session, per branch, or global, or what it blocks in the guard. | Taint is a per-session boolean that the guard uses to block secret reads; its interaction with branch switching and with `/secret-guard-clear` must be guessed. |
| Blocker | §2 Goals (G6), §9 bullet 4 | `G1` is referenced twice as if defined ("G6 — G1 becomes enforced for routed sessions", "G1 stays a scope there exactly as it is today") but is never stated anywhere in the document. `G2` never appears, confirming G1/G2 live only in the predecessor. | G1 is "no secret crosses to a remote provider"; the reader cannot tell whether G1 is a goal, a scope, or a Nix option, and cannot judge whether G6 actually achieves it. |
| Major | §3 "selected model", §4 decision 5, diagram in §5 | `ZDR` is never expanded, and `piZdrRemoteModels` — the list the whole of G6 and §12 item 1 turn on — is never defined: no option type, no default, no statement of where in the Nix tree it lives, and it does not appear in the §6.1 options table. | "ZDR" = zero data retention; `piZdrRemoteModels` is an existing `pi.`-level option of type list-of-strings that the reader is expected to find in the predecessor or the repo. |
| Major | §5 diagram vs §4 decision 7 vs §2 G6 vs §9 bullet 5 | The architecture diagram says a clean session's candidates are "local + **declared** remote allowlist". Decision 7 says the candidate set is `enabledModels`, and §9 bullet 5 says outright that `enabledModels` drifts and is *not* the declared list. G6 then claims this "closes §12 open item 1 for routed sessions". All three cannot hold at once. | The router enforces the operator's declared policy; it actually enforces the live, drifting `settings.json` list, so open item 1 is not closed — only renamed. |
| Major | §4 decision 8 vs §7 table row "dispatched model unresolvable" | The same word is used for opposite postures: decision 8 calls "remote unless tainted" **fail-open**, while §7 calls "treated as remote" **fail closed**. | "Assume remote" is both the permissive and the restrictive outcome, so a reader cannot work out which direction each fallback errs in. |
| Major | §4 decision 5 vs §6.4 | Decision 5's safety argument for `undefined` is scoped to `tool_call` only: "a tool call cannot exist before the first assistant message, so the `tool_call` gate always has a dispatched model to read". §6.4 lists four call sites, two of which (`model_select`, `session_start`'s resumed-session warning) *do* fire before any assistant message exists, and §6.4 says "every caller treats `undefined` as remote". | A resumed session already on `route/auto` produces no warning; in fact it hits the "treated as remote" branch with nothing to resolve, and the reader is never told whether that is an intended warning, a false alarm, or a bug. |
| Major | §4 decision 12 vs §2 G5 / §6.3 | `continuation`/`retry` return `previous`, but G5 promises "taint moves the session to a self-hosted model by itself" and taint is set mid-turn by a `tool_result`. The two rules are never reconciled: whether a taint discovered mid-turn takes effect only at the next turn, or immediately, is unstated. | Taint routes local on the very next request in the same turn, contradicting decision 12's prompt-cache rule. |
| Major | §6.2 "Placeholder"; §9 bullet 3; §9 bullet 4 | The placeholder tells the agent "switch to a local model (`route/auto` moves there on its own)" and §9 bullet 3 calls `/route-pin local` "the escape hatch". But §9 bullet 4 says unrouted sessions also get the detector and withholding, and `/route-pin` and `route/auto` exist only when `pi.routeModel.enable` is on. Nothing states what the escape hatch is for an unrouted session that has just been withheld. | The placeholder's instruction always works; in fact on a plain-model remote session it names a model and a command that do not exist in that session. |
| Major | §4 decision 3 vs §9 bullet 3 | Two different human escape hatches are named for the same class of problem (false positive on a remote), `/secret-guard-clear` (behind `ctx.ui.confirm`) and `/route-pin local`, with no statement of which one applies where or whether they are cumulative. Decision 3's rationale depends on `/secret-guard-clear` existing; §6.3's command list omits it. | Both clear the taint; the reader cannot tell that `/route-pin local` avoids the false positive without clearing anything, or that clearing is the one loosening direction §2a forbids the classifier from taking. |
| Major | §6.1 `maxBytes`; §7 row "prefilter hit larger than `maxBytes`" | The prefilter scans the whole result, but adjudication sees only "the first `maxBytes`". A prefilter hit located past the cap is therefore adjudicated on text that does not contain it — the classifier will answer "no" and the content passes unwithheld, which defeats G4. The document only says "truncation is logged". | Truncation degrades gracefully; in fact it silently converts a true positive into a pass, and the only trace is a log line nobody is told where to find. |
| Major | §6.2 "Adjudication"; §4 decision 9; §6.1 `confidence` | It is never stated which probability `pi.classifier.confidence` is compared against, nor how the `text` variable in the question sentence is bound to the classify call, nor what the `state` of the System One API holds. The API is described as "a `state` plus typed `bool`/`choice`/`score` questions", and `criteria.true`/`criteria.false` appear with no statement of how they are passed. | `confidence` is P(true) of the single `bool` question, `state` is the (truncated) tool result text, and `criteria` is a field on the request whose encoding the reader must invent. |
| Major | §6.2 "Every hit is logged…"; §9 bullet 1; §10; §12 item 2 | "Logged" appears throughout as the mitigation for prefilter misses and for wrong verdicts, and §12 item 2 assumes "a week of logged adjudications" will be read to tune the threshold. No log destination, format, path, or retrieval command is given, and no assertion in §10 checks a log line. | Logs land somewhere obvious in pi's existing log stream; the reader who must tune the threshold has no stated way to read them. |
| Major | §6.1, `typesafe` override; §4 decision 13 | Decision 13 commits to overriding the built-in provider and conditions it on "Probe P2 confirms before implementation". No fallback is described if P2 fails, yet declaring a new provider is said to require a `classifiers` implementation that "is not exported for reuse" — so the failure mode appears to be a dead end with no stated recovery. | P2 will pass; if it does not, the reader has no sanctioned alternative. |
| Major | §3 "jev-v5 accuracy, as published" | The per-task accuracy numbers that justify decisions 2, 3, 8, 9 and the entire risk posture are attributed to "the release notes" with no link, no version, and no author. "999 hand-written questions" and "DynaBench" are likewise unreferenced. | The figures can be re-verified; in fact the most consequential numbers in the document are uncheckable from it. |
| Major | §7 row "`pi.enable = false` on a host" | `pi.enable` is used once and never defined; the only enable flags introduced are `pi.classifier.enable` and `pi.routeModel.enable`. | `pi.enable` is the same thing as `pi.classifier.enable`, or a master switch that exists but is documented elsewhere. |
| Major | §3 "dispatched model" (`session-format.md`), decision 12 (`virtual-models.md`), decision 13 (`custom-provider.md`), §12 item 4 (`jev-router.ts`) | Four external documents are cited by bare filename or example name with no path, link, or inline summary. `session-format.md` is cited as the authority for the selected/dispatched distinction the whole design rests on. | The reader can find these by name in the pi repository, and the quoted snippets are sufficient. |
| Major | §4 decision 1, §6.4, §7, §6.3, §3 | A large set of pi-harness concepts is used without definition: `before_provider_request`, `model_select`, `updateStatus`, `session_start`, `tool_call`, `stopReason: "error"`, `streamSimple`, `reason: "direct"`, `STATUS_KEY`, `previous` in the router pseudocode, "the branch", "fork", "compaction", `/tree`. The reader is expected to know which of these are events, which are request reasons, and what shape `previous` holds. | Each is guessable individually, but their combined contract (which hook fires when, on what, with what payload) is never established. |
| Major | §6.5 "`piExtensionStoreDir`… the sibling-import constraint already documented at `default.nix:727`" | The constraint is cited by line number of a file the reader is not shown, and `piExtensionStoreDir` is never introduced as an option or explained. The reader is told the new file "must come from `piExtensionStoreDir`" without being told what that directory is or who creates it. | `piExtensionStoreDir` is a store path holding all extensions; a per-file `./extensions/${n}` reference would break the relative import. |
| Major | §6.1 "same as the halogen public key"; §10 probe P6 "(LAN, mesh, public internet)"; P1 "`/health`"; decision 3 "issue #204 F3" | Unlinked project-specific references: `halogen` (a prior key that is never explained), "mesh" as a network class (presumably a VPN, unnamed), the `/health` endpoint (never introduced; P1 compares its `jevos-v5` report against a `jev-latest` model name), and a bare issue number. | `halogen` is another existing key pipeline; "mesh" is Tailscale; `/health` is a conventional unauthenticated liveness route returning a JSON body with a model name. |
| Major | §6.3 "`pick first candidate with resolvable credentials`" and §7 row "router candidate has no credentials" | "Resolvable credentials" is never defined for the virtual-model path — the reader is not told whether resolution means the `!command` ran successfully, whether it is retried per request, or how it interacts with the `!command` being "resolved at request time". | Credential resolution is a cheap in-memory check; in fact it may shell out on every request, which is a per-request cost never discussed. |
| Nit | §4 decision 14 heading | The heading says "**declare it outside the derivation**" while the mechanism shown in §6.1 is a `filter` *inside* the derivation. | The classifier provider is declared in a separate attrset; it is actually declared in `piModels.providers` and then filtered. |
| Nit | §6.1 Nix snippet | The parent attribute set the `typesafe` block belongs to is not named; `piCfg` is never defined. | It is `piModels.providers.typesafe` and `piCfg` is the module's `config.pi` argument alias. |
| Nit | §5 diagram "One list, one reader, extended" | The diagram draws `piModels.providers` and `settings.enabledModels` as parallel sources, although decision 7 says `enabledModels` is *rendered from* `piZdrRemoteModels`; the `pi.classifier.baseUrl/apiKey` branch has no arrow to or from anything. | The two are derived from one declaration as the caption claims; the classifier branch feeds `models.json`. |
| Nit | §6.3 `/route-status` | "classifier reachability" is listed as a status field with no statement of how it is determined (a probe call? last call result? config presence?). | A live classify ping at command time, which is a WAN round trip for a status read. |
| Nit | §1 vs §3 vs §10 P1 | Three names are in play — `jevos-v5`, `jev-v5`, `jev-latest`/`classifier/jev-latest` — and their relationship (server version, model id, alias) is never stated; P1 exists because the reader cannot tell. | They are aliases of one thing. |
| Nit | §7 row "a second extension also returns a replacement from `tool_result`" | The reader is told "last handler wins" but not how ordering is determined, nor whether "asserted in the harness" covers only the two-extension case. | Registration order determines precedence, and there are no other replacements today. |
| Nit | §10 "which already carries the lesson that a broken named import is *not* reported as a load error" | The lesson is referenced but not stated, so a reader writing the new assertions does not know what failure it warns against. | Test failures for bad imports must be asserted explicitly rather than relying on a load-time error. |
| Nit | §6.2 "Actions" table, withheld path | Nothing says whether a withheld result remains visible to the human operator in their own transcript view, or how they can recover the original content they were just told not to re-run. | Only the model loses the content; the operator can still read it. |
| Nit | §2 "Both hosts that run pi get this from one declaration" | The host inventory is never enumerated in the goals; it is only inferable later from "On NixOS hosts… on the macBook". | "Both hosts" = a NixOS machine and a macOS laptop, with different key backends. |
