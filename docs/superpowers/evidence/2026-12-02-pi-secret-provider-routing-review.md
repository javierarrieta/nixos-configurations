> Committed as evidence for the design doc it reviews. The five per-stage reports it names
> (zoom_out, comprehension, critic, intermediate_zoom_out, implementation_readiness) were
> kept out of the repo; they live in the reviewer's working directory and total ~600 lines.

# Consolidated Goldfish review — pi secret-provider routing design

**Target:** `docs/superpowers/specs/2026-12-02-pi-secret-provider-routing-design.md` (231 lines)
**Reviewed:** 2026-12-02, Preset 1 (consolidated, all rubrics, no checkpoints)
**Reviewers:** egm-zoom-out ×2, inventive-catalyst, egm-comprehension, egm-design, egm-structural, egm-style ×2, egm-implementation-readiness, egm-codebase-details
**Raw findings:** ~206 across ten reports → 9 blockers, 18 majors, 8 nit groups, 6 rejected
**Stage reports:** `zoom_out_report.md`, `comprehension_report.md`, `critic_report.md`, `intermediate_zoom_out_report.md`, `implementation_readiness_report.md`

## How to read this

Two deviations from the skill's pipeline, both recorded so the run is reproducible:

- **No implementation-plan header exists** in the document, so `FeatureRange = 1..231` (whole document) per the no-plan branch. I bound `DetailedRange = 100..218` (§5 Components → §10 Files touched) instead of `N/A`, because the spec describes code that already exists and Stage 9 is the stage that checks it against that code.
- **`egm-inventive-catalyst` is not a registered persona here**, so Stage 5's catalyst pass ran as a fresh-context `delegate` instructed to adopt `agents/inventive_catalyst.md`. Its findings are labelled "catalyst" in the matrix.
- The first Stage 9 attempt was killed by a 40-minute workflow deadline; `egm-implementation-readiness` and `egm-codebase-details` were re-run individually.

**Every factual claim below was checked against the code or pi's own docs before being repeated here.** Reviewers were wrong in places (§7). The verdict column is mine, not theirs.

## Verdict

The document is structurally sound and unusually honest about its limits — and it still contains **five statements that are simply false**, one of which (`grep`) is load-bearing for the decision it justifies. The deeper problem is that the document claims two goals and the implementation enforces one of them: the ZDR restriction has no enforcement at all, while the taint gate — the part that was built — has three fail-open paths that the document describes as a single disclosed limitation.

The review's most useful output is not the defect list. It is that **three of the design's moving parts exist only because of how the local-provider list is plumbed**, and reading it from the already-generated `models.json` deletes a generated artifact, two design decisions, a fallback list, and one of the fail-open paths in one move (§6).

## 1. Blockers

| ID | Finding | Raised by | My verification | Verdict |
|---|---|---|---|---|
| **B1** | Decision 8's premise is false: pi's `grep` returns matching line **content**, so a remote model can pull secret bytes through a tool the gate never inspects. §8 repeats the claim as a mitigation | zoom-out, design, style, style-impl, impl-readiness, code-details, zoom-out-8 | `dist/core/tools/grep.js` is a ripgrep wrapper that decodes matched-line text (`Decode a ripgrep JSON text field (path or line)`) | **Accept.** Fix §3 row 8 and §8 bullet 4. Either add a `grep` branch reusing the path matcher, or state the hole as accepted and delete the claim |
| **B2** | Goal 1 ("remote models limited to ZDR endpoints") is enforced by nothing. `enabledModels` is disclaimed by decision 4 and §8 bullet 1; the extension never inspects a model id against `piZdrRemoteModels` | design, catalyst, zoom-out-8, style | Confirmed: the revert path is wired only to taint | **Accept.** The enforcement mechanism already exists and is spent on the weaker property. Either feed the ZDR list into `config.json` as `allowedRemoteModels` and reuse the revert, or delete goal 1 |
| **B3** | `session_start` clears taint unconditionally, but fires with `reason: "reload" \| "resume" \| "fork"` — all three carry the previous conversation. Forking a tainted session yields an untainted session that may switch to remote | zoom-out, catalyst, design, zoom-out-8 | pi docs: `session_start` carries `reason: "startup" \| "reload" \| "new" \| "resume" \| "fork"` | **Accept.** Clear only on `startup`/`new`. pi also offers `session_before_fork` and `session_before_switch`, both of which accept `{ cancel: true }` (verified) — the design used the weakest hook where pi offers a real cancel hook for exactly these transitions |
| **B4** | `pi.setModel()` **returns `false`** on missing auth; it does not throw. §6's row and the extension's `try/catch` both assume an exception, so the documented failure case is unhandled | zoom-out, catalyst, design, structural, style, style-impl, impl-readiness, code-details, zoom-out-8 | pi `pi-setModel.md`; `sops-routing-guard.ts:247-255` ignores the return value | **Accept.** Check the boolean. State plainly that a failed revert means the leak proceeds and only `/new` stops it |
| **B5** | §9's "40 behavioural checks" and the `discoverAndLoadExtensions` load test exist in no file. §10 lists three files; the flake has no `checks` | **all ten** | Confirmed: the harness was run in `/tmp` and deleted | **Accept — my error.** The checks were real but ephemeral, and the section reads as durable. Either commit the harness and list it in §10, or relabel §9 as one-off manual verification with its date and the commands used |
| **B6** | `FALLBACK_LOCAL_PROVIDERS` is fail-**open**: when `config.json` is missing it grants secret-read permission to three named providers. Its own code comment claims the opposite, and it is exactly the second source of truth decision 2 rejects | catalyst, design, style, style-impl, impl-readiness, code-details, zoom-out-8 | `sops-routing-guard.ts:59-60`, comment reads "so the guard still fails closed"; also fires when the file parses but `localProviders` is absent, non-array, or empty | **Accept — code defect, not just doc.** Fallback must be the empty set plus a visible "config unreadable" notify. Reading locality from `models.json` (§6/S1) removes it entirely |
| **B7** | `model_select.previousModel` is "undefined if first selection"; the code's `if (previous)` means a tainted first switch notifies and does nothing, leaving secret material live on the remote model | design, code-details, impl-readiness (nit), zoom-out-8 | pi docs confirm the field contract | **Accept.** Capture the local model at taint time and revert to that when `previous` is absent |
| **B8** | §2 misattributes pi's `docs/security.md`. That document says project trust "does not limit what tool calls can access" and that "watching the transcript, using project trust, and reviewing changes do not create a security boundary" — it disclaims the boundary the citation claims for it. The path also does not resolve from the repo root | structural, zoom-out-8 | pi `docs/security.md` lines 7 and 33, read directly | **Accept.** Restate as "extensions run with the agent's own permissions; no OS boundary is claimed here", and cite it as pi's upstream doc. pi's container/VM statement is the honest frame for §8 |
| **B9** | The two concepts the gate turns on are never defined: what a "provider" is in pi (how `piModels.providers`, `models.json` and the `"p/*"` string form relate), and where `piModels` lives, its shape, and its per-host merge | comprehension (×2), zoom-out-8 | Confirmed: `piModels` is a module-internal `let` at `default.nix:227`, not a public option — which is also why §9's per-host numbers cannot be re-derived by `nix eval` | **Accept.** Four sentences plus one worked example (provider → model id → `enabledModels` string), and one line on `piModels`'s location and merge |

## 2. Majors

| ID | Finding | Raised by | Verdict |
|---|---|---|---|
| **M1** | Decision 9 rests on an exhaustive claim ("the loader treats `extensions/*` as an extension **only** when …") that pi's own doc contradicts: `extensions/*/package.json` with a `pi.extensions` field is a third loaded shape | structural, zoom-out-8 | **Accept** (verified in pi's Extension Locations table). Likely moot if S1 lands |
| **M2** | §5.1's pattern inventory has already drifted from the code: `.env*` is really `/\.env([.#]|$)/`; `secrets.dec.ya?ml` covers `.yml`; `coder` is not in the `external-auth` pattern; `~/.ssh`-style entries are component-matched, not home-anchored; `.keystore` is omitted from the prose | style, style-impl, impl-readiness, code-details | **Accept as doc drift.** Delete the enumeration rather than maintain a second copy |
| **M3** | The `$HOME/.ssh/id_ed25519` explanation is wrong in the document **and in the code comment**: the split class is `[\s;\|&()<>\`"'$\t\n]` and does not break on `/`, so the token is `HOME/.ssh/id_ed25519`, not three components. The block still happens — the token matches `.ssh([/.]\|$)` — but the stated mechanism is false | code-details | **Accept** (verified). Fix the doc and the comment at `sops-routing-guard.ts:166-167` |
| **M4** | "`sops` with a decrypt flag" understates `/\bsops\b[^|;&\n]*\s-{1,2}[a-z]*d[a-z]*\b/i`, which matches any command mentioning `sops` plus any flag containing `d` (`--output-dir`, `--decorate`) | code-details, style | **Accept.** Document it literally and list the false-positive class |
| **M5** | No operator recourse. Clearing taint requires `/new` (discard the conversation); there is no documented way to knowingly send a tainted context to a remote model, and no allowlist for false-positive paths | comprehension, design, zoom-out-8 | **Accept the gap, reject the proposed surface.** One `pi.registerCommand` behind a confirm is enough; the per-host enable flag, append-only pattern list and decision log are machinery for a single-operator repo |
| **M6** | §8 lists six limits and assigns none of them a status, so three bare acknowledgements read as "handled" | design, zoom-out-8 | **Accept.** Add accepted / mitigated-by-X / deferred-to-§11 per bullet |
| **M7** | No Alternatives section. The whole-design alternatives are never weighed: keep secret material out of the agent's reach (sops-nix renders templates the agent cannot read, making taint impossible), and per-profile / per-user isolation, which is pi's own recommendation | design, zoom-out, catalyst, zoom-out-8 | **Accept.** ~6 lines rejecting both with concrete cost (this repo's workflow does have the agent edit `secrets.dec.yaml`) |
| **M8** | §7 duplicates the `default.nix` pin comment near-verbatim and has already drifted ("could drop" vs "might drop"); §11 repeats the risk a third time | structural, style, zoom-out-8 | **Accept.** One canonical statement at the pin, a pointer here |
| **M9** | `pi-secret-guard` reviews the diff with the session's current model — so a secret-bearing diff can be sent to a non-ZDR remote model. The interaction between the two guards is stated nowhere | comprehension, impl-readiness | **Accept.** State it and record whether it is accepted |
| **M10** | In print/JSON mode `ctx.hasUI` is `false` and `notify`/`setStatus` are the guarded methods, so under `pi -p` the revert happens with no visible signal | impl-readiness | **Accept** (verified in pi docs). Add a §6 row |
| **M11** | The block reason hardcodes a provider name: `Read it under a local model (llm01-halogen) instead`. On a host where that provider is not declared the advice is impossible | impl-readiness | **Accept** (verified, `sops-routing-guard.ts:225`). Derive the suggestion from `localProviders` |
| **M12** | `hosts/wsl` imports `base.nix` → `dev-tools.nix` → `./pi`, so it installs the extension, the config and the pin — and it is not among the seven `homeConfigurations` §9 enumerates | code-details | **Accept** (verified by import chain; its derived `localProviders` was not measured, and cannot be `nix eval`'d — see B9). Add it or state the coverage rule |
| **M13** | `pi.extraEnabledModels` and `pi.secretGuardLocalProviders` are consumed by no host (only `pi.extraProviders` has a consumer), and `secretGuardLocalProviders` feeds `localProviders` but not `enabledModels`, so the two consumers §4 says cannot drift can diverge here by design | zoom-out, style-impl, zoom-out-8 | **Accept.** Drop both until a host needs one, or state the asymmetry |
| **M14** | `localProviders` is cached per process (`??=`) and refreshed only at `session_start`, so a switch that regenerates `config.json` is invisible to a running pi | style, style-impl, code-details | **Accept** (verified). One sentence in §5.1 |
| **M15** | Structural: `**Non-goals.**` is a bold pseudo-heading invisible to the outline siblings follow; §7 is an H2 altitude outlier; front-matter `**Touches:**` (2 files) and §10 (3 files) disagree; "switch" is ambiguous between Nix switch and model switch throughout a document about model switching; pi APIs are cited without path or version | structural, comprehension, style | **Accept.** House style is numbered sections (`2a`/`4a` suffix precedent exists) |
| **M16** | The real trust predicate is "this provider name appears in `piModels.providers`", not "self-hosted". `pi.extraProviders` or `secretGuardLocalProviders` therefore grant unrestricted secret reads to any declared endpoint, including a cloud one — decision 5's fail-closed has a fail-open door | design, catalyst, zoom-out, zoom-out-8 | **Accept.** State the predicate out loud; make locality an explicit per-provider attribute rather than membership |
| **M17** | §6's `pi.enable = false` row overstates: `settings.json` is merged by activation and never removed, so a host that turns pi off keeps its `enabledModels` | style, zoom-out-8 | **Accept.** Calibrate |
| **M18** | §9's claims carry no reproduction commands, and "remote blocks every listed path and command" cannot follow from 40 checks when the tables hold ~30 patterns and the same run covers negatives, taint, revert and unknown providers | impl-readiness, style-impl, zoom-out | **Accept.** One copy-pasteable command per claim; state coverage as one case per class |

## 3. Nit groups (consolidated)

- **N1 — Naming.** The component is called `sops-routing-guard`, `the guard`, `the gate`, `the extension` and `the tool gate` in one document; the Nix attrs `piSecretGuardConfig`/`piSecretGuardFiles` read as belonging to the unrelated `pi-secret-guard` npm package. The name says SOPS while the gate covers ssh, keychain, env dumps and cloud SDKs. Rename to `provider-routing-guard` now — it is three places today (extension file, config dir, store name), not thirty later.
- **N2 — Undefined terms.** `ZDR`, `the startup pruner`, `drift`, `escape hatch`, `Bun`, `the operator`, "natively" (for a provider pi knows about), and `docs/security.md` as a repo-relative-looking path.
- **N3 — Overstatement.** "One declaration, two consumers, neither of which can drift" (two per-host overrides exist); "ordinary work is untouched" (`.env.example`, `cd env`, `npm run env` all block); "Nothing in pi tracks that" (pi fires `model_select`); "nothing runs unless a commit or push is attempted" (the extension loads and registers on every start); "the expansion an agent reaches for most often" (unmeasured superlative).
- **N4 — Self-commentary.** "measured, not assumed" in a heading, "both data rather than logic", "recorded in §8 rather than smoothed over", "which is the point of it being a named list", "Worth knowing before trusting this test".
- **N5 — Pattern false positives.** `/age-key/i` is unanchored and matches `message-key`, `storage-key`; bare `env` matches `cd env`, `ls env`, `cp src env`; `.env([.#]|$)` blocks `.env.example`. None of these classes is in §8.
- **N6 — Diagram.** The ASCII flow inverts branch order between its two decision nodes and the `yes |` marker does not sit under its own node.
- **N7 — Citation form.** `loader.js:74 in 1.7.0` is pinned to a build, but `piPkg` comes from nixos-unstable with no version pin, so both the line number and the version drift silently. pi's docs state the alias mapping as a stable fact — cite that instead.
- **N8 — Reproduction.** Per-host `localProviders` counts and the generated `settings.json` are asserted without the command that produces them; the bare counts don't name the providers.

## 4. Findings I rejected

| ID | Claim | Why rejected |
|---|---|---|
| **D1** | style-impl: "`.keystore` is omitted" from the pattern table | False. `keystore` is in `/\.(pem|key|p12|pfx|jks|keystore)$/i`. code-details independently reached the correct version of this (doc omits it, code has it) |
| **D2** | catalyst: gate on `tool_result` **instead of** `tool_call` | The hook is real — `tool_result` can modify result content (verified) — but as a replacement it is weaker for this goal: by the time a result exists the bytes were read and are in the transcript until rewritten. Keep as defence in depth, not as the gate |
| **D3** | catalyst: "a subagent's file read returns secret content as a non-`read` tool result, so no block, no taint" | Mechanism wrong. A delegated child runs its own pi process with its own copy of the extension, so its `read` is gated by its own model's provider. The real residual is narrower and worth one §8 bullet: taint is per-process, so a child reading under a local model can hand content back to a parent already on a remote model |
| **D4** | design: key state on `sessionManager.getSessionId()` and replace `revertingModel` with a counter | Speculative concurrency machinery. Nothing demonstrates two live sessions sharing one module instance; pi reloads and rebinds extensions per session. zoom-out-8 rejected this too, and I agree |
| **D5** | catalyst, design: promote the `before_provider_request` payload gate into this change | Rejected for the reason zoom-out-8 gave and pi's docs support: delta transports may send only the new part, so the payload is not reliably the transcript. The deferral reason in §8 is sound and should be stated as the reason, not as a caveat |
| **D6** | design: add `pi.secretGuard.enable`, an append-only pattern list, and a decision log | Rejected for a single-operator repo that can edit the vendored `.ts` and already has `/new` and a status line. zoom-out-8 concurs |

## 5. The three simplifications that delete more than they add

These came from the two zoom-out passes and the catalyst, and they are the part of the review worth acting on beyond the defect list.

**S1 — read locality from `models.json`, drop the second generated config.** `piModelsFile = jsonFormat.generate "pi-models.json" piModels` already renders exactly `builtins.attrNames piModels.providers` to `~/.pi/agent/models.json`, at a path the extension already resolves via `agentDir()`. Reading it there deletes `piSecretGuardConfig`, `piSecretGuardFiles`, the `piExtensionDirNames` entry, decisions 9 and 10, and the fail-open fallback (B6) — one fewer store path and one fewer pruner entry. **Accept.**

**S2 — derive taint from the session instead of holding a flag.** `ctx.sessionManager.buildContextEntries()` carries every past tool-call input, so taint can be computed at `model_select` rather than stored. That deletes the flag, its lifetime question, B3's resume/fork hole, and §11's resume follow-up in one move. **Accept as the right shape**; the per-switch cost on long sessions is unmeasured, so measure before committing to it.

**S3 — the isolation alternative, stated and rejected.** pi's own security doc names container/VM/profile isolation as the strongest practical option, and keeping the secret out of the agent's reach (sops-nix rendering templates the agent cannot read) makes taint impossible rather than policed. **Accept as a documented alternative** (M7), not as a replacement: this repo's workflow does have the agent edit `secrets.dec.yaml`, and that cost is the honest reason.

## 6. Recommended order of work

1. **Fix the five false statements** — B1 (`grep`), B4 (`setModel`), B8 (`security.md` misattribution), M1 (loader exhaustiveness), M2/M3 (pattern and split descriptions). These are claims the document makes that are not true; everything else is judgement.
2. **Decide B2.** Enforce the ZDR list with the revert that already exists, or delete goal 1. Leaving a goal that two other sections disclaim is the worst option.
3. **Fix the fail-open paths in code** — B3 (clear only on `startup`/`new`, use `session_before_fork`/`session_before_switch`), B6 (empty fallback, or S1), B7 (previous-model fallback).
4. **Take S1**, then re-run the guard harness and commit it (B5) so §9 becomes reproducible.
5. **Add Alternatives (M7) and assign every §8 limit a status (M6).**
6. **Structural and style pass** — M8, M15, N1-N8.

Items 1-3 change what the document claims is true. Item 4 changes whether the claim is checkable. The rest is presentation.

## 7. Traceability matrix

| Consolidated | Raw sources (reviewer → finding) |
|---|---|
| B1 grep content | zoom-out #1; design #2; style #1; style-impl #3; impl-readiness #2; code-details —; zoom-out-8 #2 |
| B2 ZDR unenforced | design #1; catalyst #3; zoom-out-8 #1; style MAJOR #2 |
| B3 taint cleared on reload/resume/fork | zoom-out MAJOR #3; catalyst #2, #7; design #3; zoom-out-8 #3 |
| B4 setModel returns false | zoom-out MAJOR #9; catalyst #4; design #4; structural MAJOR #7; style MAJOR #5; style-impl MAJOR #4; impl-readiness MAJOR #5; code-details MAJOR #2; zoom-out-8 #4 |
| B5 verification not committed | zoom-out MAJOR #12; catalyst MAJOR #11; comprehension MAJOR #12; design #6; structural #1; style MAJOR #2; style-impl #1; impl-readiness #1; code-details #1; zoom-out-8 #5 |
| B6 fail-open fallback | catalyst #5; design MAJOR #2, #8; style MAJOR #4; style-impl #2; impl-readiness MAJOR #4; code-details MAJOR #5; zoom-out-8 MAJOR #2 |
| B7 previousModel undefined | design #5; code-details MAJOR #7; impl-readiness NIT #14; zoom-out-8 MAJOR #9 |
| B8 security.md misattributed | structural MAJOR #10; zoom-out-8 MAJOR #14 |
| B9 provider / piModels undefined | comprehension #1, #2; zoom-out-8 #6 |
| M1 loader "only" claim | structural MAJOR #8; zoom-out-8 MAJOR #15 |
| M2 pattern-table drift | style MAJOR #12; style-impl MAJOR #8; impl-readiness NIT #10; code-details NIT #8-#12 |
| M3 split-token explanation | code-details MAJOR #3 |
| M4 sops regex | code-details MAJOR #4; style NIT (env) |
| M5 no operator recourse | comprehension MAJOR #12; design MAJOR #15; zoom-out-8 MAJOR #13 |
| M6 §8 limits unassigned | design MAJOR #14; zoom-out-8 MAJOR #10 |
| M7 no Alternatives | design #7; zoom-out MAJOR #3; catalyst MAJOR #10; zoom-out-8 MAJOR #11 |
| M8 §7 duplicates pin comment | structural MAJOR #6; style MAJOR #13; zoom-out-8 MAJOR #12 |
| M9 pi-secret-guard cross-guard | comprehension MAJOR #8; impl-readiness MAJOR #7 |
| M10 print mode invisible revert | impl-readiness MAJOR #9 |
| M11 hardcoded provider in reason | impl-readiness NIT #12 |
| M12 wsl unreported install path | code-details MAJOR #6 |
| M13 unused escape hatches | zoom-out NIT #14; style-impl MAJOR #7; zoom-out-8 NIT #22 |
| M14 config cached per process | style NIT #17; style-impl MAJOR #10; code-details NIT #14 |
| M15 structural | structural MAJOR #2-#5, #9, #11; comprehension MAJOR #6, #7 |
| M16 trust predicate is membership | design MAJOR #1; catalyst MAJOR #5, #6; zoom-out MAJOR #5; zoom-out-8 MAJOR #3 |
| M17 pi.enable row | style MAJOR #11; zoom-out-8 MAJOR #16 |
| M18 unreproducible claims | impl-readiness MAJOR #8, NIT #13; style-impl MAJOR #5; zoom-out NIT #18 |
| N1 naming | zoom-out NIT #15; catalyst NIT #18; comprehension MAJOR #5; style-impl NIT #24 |
| N2 undefined terms | comprehension NIT #17-#23; style NIT #19-#21; structural NIT |
| N3 overstatement | style NIT #16-#18, #22; style-impl MAJOR #3, #9 |
| N4 self-commentary | style NIT #15, #20, #23; style-impl NIT #16-#19 |
| N5 pattern false positives | catalyst NIT #16, #17; design NIT #17; code-details NIT #15; style NIT #17 |
| N6 diagram | structural NIT #12 |
| N7 citation form | style NIT #18; code-details NIT #13 |
| N8 reproduction | zoom-out NIT #18; impl-readiness NIT #13 |
| D1-D6 rejected | style-impl #8 (D1); catalyst #1 (D2, D3); design MAJOR #13 (D4); catalyst MAJOR #8 / design MAJOR #12 (D5); design MAJOR #15 (D6) |
