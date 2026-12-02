# Provider-Aware Secret Routing for pi

**Date:** 2026-12-02
**Status:** Implemented in PR #199 (commit `e89deb5`), documented after the fact at the
operator's request. The design decisions below are the ones actually taken; where the
implementation revealed a limit that the design had not stated, the limit is recorded in
§8 rather than smoothed over.
**Touches:** `modules/home-manager/pi/default.nix`,
`modules/home-manager/pi/extensions/sops-routing-guard.ts`

## 1. Problem

pi sends the entire conversation to whichever model is selected. Tool results are part of
that conversation, so any secret an agent read — a decrypted SOPS file, `~/.ssh/id_ed25519`,
the output of `printenv` — is in the context of every later request.

Nothing in pi tracks that. `docs/security.md` warns about extensions and project trust, not
about the model switch, and `model_select` is documented as a notification. So the ordinary
workflow of "do the infra work on the local model, then switch to a bigger remote model to
think" silently ships whatever the local session learned to the remote provider.

The remote provider in use is `opencode-go`, whose catalog makes this worse than a single
policy decision would suggest. It serves zero-data-retention and retaining endpoints
side by side: measured 2026-12-02 with `pi --list-models opencode`, the same list that
contains `kimi-k3` and `glm-5.3` also contains `claude-haiku-5-5`, `gpt-6-luna`,
`gemini-4-argon` and `grok-4.7`. "Use opencode-go" is therefore not a retention policy.

Two separate things were missing:

1. no statement of which remote models are acceptable at all, and
2. no gate that stops a session's secret material from crossing from a self-hosted provider
   to a remote one.

## 2. Goal

- Remote models are limited to the endpoints the operator treats as zero-data-retention.
- A secret read under a self-hosted provider cannot reach a remote provider's context in
  the same session; the switch is refused and the operator is told what to do.
- Both properties hold on every host that runs pi, from one declaration, and survive a
  switch — nothing that makes them work may live in `~/.pi/agent` as hand-made state.

**Non-goals.**

- This is not a defence against a malicious extension or a compromised pi. Extensions run
  in-process with the agent's own permissions; `docs/security.md` is explicit that project
  trust is the boundary there.
- No secret is managed here. `OPENCODE_API_KEY` and `~/.pi/agent/auth.json` stay outside
  Nix and SOPS, exactly as `modules/home-manager/pi/default.nix` already declares in its
  "Deliberately NOT declared" block.
- Outbound leakage to *git* is a different problem with a different mechanism
  (`pi-secret-guard`), included in the same change but not designed here.

## 3. Design decisions

| # | Decision | Choice | Why not the alternative |
|---|---|---|---|
| 1 | What is the gate keyed on | **the provider of the running model** | Keying on the *model id* means a list per model that rots on every catalog refresh. Keying on "is the baseUrl private" misclassifies `llm01-halogen-public`, which is a self-hosted endpoint reached over the public internet. |
| 2 | Where local providers are defined | **generated from `builtins.attrNames piModels.providers`** | A second hardcoded list in the `.ts` is a second source of truth a switch cannot keep honest, and it silently rots the day a host adds a provider. |
| 3 | Remote-model restriction | **`settings.enabledModels`, derived the same way** | Overriding the `opencode-go` provider in `models.json` to hide the non-ZDR half would mean redeclaring `baseUrl`/`api`/auth for a built-in provider pi already configures correctly. |
| 4 | Enforcement vs. narrowing | **both, and say which is which** | `enabledModels` alone is not enforcement: the `/model` picker can be toggled to `all` (`model-selector.js`, `scope = "scoped" \| "all"`). The extension is the gate; the whitelist only removes the path of least resistance. |
| 5 | Unknown provider | **treated as remote (fail closed)** | The failure mode of the opposite choice is a silent leak on the day someone adds a provider. |
| 6 | Tainted → remote switch | **notify + revert via `pi.setModel(event.previousModel)`** | `model_select` is notification-only; there is no `{ block: true }` to return. Reverting is the closest thing to a refusal pi offers. |
| 7 | Taint lifetime | **cleared on `session_start`** | A new session has a new context, so the flag should die with the old one. The cost — a *resumed* session also starts clean — is stated in §8. |
| 8 | Which tools are gated | **`read` and `bash`** | Those are the two that put file contents into context. `grep`/`find`/`ls` can name a path but do not return its contents. |
| 9 | Generated config location | **`extensions/sops-routing-guard/config.json`** | pi's loader treats `extensions/*` as an extension only when it is `.ts`/`.js` or a directory holding `index.ts`/`index.js` (`dist/core/extensions/loader.js`); a bare `.json` sibling is inert but reads like an extension. This is also the shape `extensions/subagent/config.json` already uses. |
| 10 | How the extension finds its config | **`$PI_CODING_AGENT_DIR` else `~/.pi/agent`** | It cannot resolve a path relative to itself: the extension is a symlink into the store, so `import.meta.url` points inside the store and finds nothing next to it. |

## 4. Architecture

```
                    tool_call(read | bash)
                             |
                    matches a secret pattern?
                     no -> allow            (ordinary work is untouched)
                    yes |
             provider in localProviders?
              yes |                    | no (remote, or unknown)
     sessionTaintedWithSecrets = true   BLOCK { reason }
     notify once, status "secrets in context"

  model_select ->  tainted && target is remote ?
                     notify "start /new"  +  pi.setModel(previousModel)
                     (re-entrancy guard: the revert's own model_select falls through)

  session_start -> sessionTaintedWithSecrets = false, config re-read
```

The provider classification is produced at eval time and travels with the generation:

```
piModels.providers  --attrNames-->  piSecretGuardConfig.localProviders
        |                                    |
        |                                    +--> ~/.pi/agent/extensions/sops-routing-guard/config.json
        |
        +--attrNames--> "${p}/*" --> settings.enabledModels  ++ piZdrRemoteModels
```

One declaration, two consumers, neither of which can drift from the other.

## 5. Components

### 5.1 `extensions/sops-routing-guard.ts`

Module state: `localProviders` (lazily read), `sessionTaintedWithSecrets`, `revertingModel`.

Two pattern tables, both data rather than logic:

- `SECRET_PATH_PATTERNS` — age keys (`age-key`, `keys.txt`), `~/.ssh`, `~/.gnupg`,
  `~/.config/sops`, cloud SDK credential dirs, `.netrc`/`.npmrc`/`.pypirc`/
  `.git-credentials`, `.pi/agent/auth.json`, `/run/secrets*`, `/run/agenix*`,
  `**/sops-nix/secrets/**`, `.env*` and `.envrc`, `*.pem`/`*.key`/`*.p12`/`*.pfx`/
  `*.jks`, `id_rsa`/`id_ed25519`/`id_ecdsa`/`id_dsa`, and `secrets.dec.yaml` (the
  plaintext scratch file this repo's own SOPS workflow creates).
  The left boundary is `(^|[^A-Za-z0-9])` rather than `^|/` so a bash token like
  `--env-file=.env` matches without pre-splitting the argument.
- `SECRET_COMMAND_PATTERNS` — `sops` with a decrypt flag, `age -d`, `gpg --decrypt`,
  `printenv`, bare `env`, `export -p`, `security find-generic-password`/`dump-keychain`
  (the MacBooks read their pi key from the login keychain, so this is a live path),
  `gh auth token`, `coder external-auth access-token`, `kubectl get secret`,
  `vault read`/`kv get`.

For `bash`, the command is matched against the command table, then split on shell syntax
and each word tested against the path table. `$HOME/.ssh/id_ed25519` arrives as `HOME`,
`.ssh`, `id_ed25519` — the expansion is gone, but the components still name the secret,
which is enough to block it.

### 5.2 `modules/home-manager/pi/default.nix`

- `piZdrRemoteModels` — the four `opencode-go` ids the operator treats as ZDR:
  `kimi-k3`, `kimi-k3.1-pro`, `glm-5.3`, `qwen4-max`. Adding a fifth is a deliberate act
  by whoever reads the provider's terms, which is the point of it being a named list.
- `settings.enabledModels` — derived local patterns + the ZDR list + `pi.extraEnabledModels`.
- `piSecretGuardConfig` / `piSecretGuardFiles` — the generated `config.json`, plus
  `pi.secretGuardLocalProviders` as the per-host escape hatch for a self-hosted endpoint
  pi knows about natively (a llama.cpp router, say).
- `piExtensionNames += "sops-routing-guard.ts"`, `piExtensionDirNames += "sops-routing-guard"`
  so the startup pruner reports neither as drift.
- `packages += "npm:pi-secret-guard@1.2.15"`.

## 6. Failure handling

| Situation | Behaviour |
|---|---|
| `config.json` missing or unparseable | falls back to a compiled-in conservative list; the guard stays on rather than disabling itself |
| `ctx.model` undefined | treated as remote: blocked |
| provider unknown to the list | treated as remote: blocked |
| `pi.setModel(previous)` fails (no auth) | the operator has already been told to start `/new`; the tool gate still blocks further secret reads |
| revert triggers `model_select` again | `revertingModel` makes the nested call fall through — verified to fire exactly once |
| a host opts out of pi (`pi.enable = false`) | no extension, no config, no whitelist — the whole block is gated on `piEnable` |

## 7. Why pi-secret-guard is in the same change

`sops-routing-guard` guards the inbound direction: what a model is shown.
`pi-secret-guard@1.2.15` guards the outbound one: it intercepts `git commit` and
`git push`, regex-scans the diff, then asks the session's own model to review what the
regex missed. No extra key, no extra provider, and nothing runs unless a commit or push is
attempted.

The pin carries a real dependency risk, recorded at the pin: it imports its *values* from
the old package name `@mariozechner/pi-coding-agent`, and an extension that fails to load
exits the run rather than warning. It works because pi still aliases that name to its own
entry (`dist/core/extensions/loader.js:74` in 1.7.0). Its `peerDependency` on the same old
name is never solved — managed npm packages install with `--legacy-peer-deps` — so the
alias is the only thing that has to hold, and it is the one thing a future pi could drop.

## 8. What this does not stop

Stated because a guard whose limits are unknown is trusted too broadly.

- **`enabledModels` is a narrowing, not a wall.** The `/model` picker can be toggled to show
  every model, and pi appends to `enabledModels` when a model is saved as default with
  `Ctrl+S`. A switch re-asserts the declared list; between switches the operator can leave
  it. The extension is what enforces.
- **A resumed session starts untainted.** `session_start` clears the flag, and pi does not
  replay history into extension state. Resuming a session that had read secrets does not
  re-taint it. The rule for the operator is: start `/new` after secret work, do not resume
  out of it.
- **Expansion is invisible.** `echo $TOKEN` or `$(...)` never shows the value to the guard,
  which sees command text. `printenv` and `export -p` are blocked because they are the
  expansion an agent reaches for most often, not because the class is covered.
- **`write` and `edit` are not gated**, and `grep`/`find`/`ls` can still name a secret path
  under a remote model. They cannot put its contents in context, which is what leaks.
- **A secret already in the transcript from before this change** is not retroactively found.
- **Payload-level egress is not inspected.** pi's `before_provider_request` can replace the
  outbound payload and would be the place for a second, content-matching gate. It is not
  implemented, and it is not a complete substitute anyway: providers that continue from a
  previous response may send only the new part, so the payload is not always the transcript.

## 9. Verification (measured, not assumed)

- **40 behavioural checks** driving the extension through pi's own `isToolCallEventType`:
  local allows `sops -d` and `~/.ssh/id_ed25519` then taints; remote blocks every listed
  path and command; `git status`, `nix flake check`, `--env-file`, `sops updatekeys` and
  `sops -e` still pass; the tainted→remote revert fires exactly once and lands back on the
  local model; unknown and missing providers block.
- **Load test through `discoverAndLoadExtensions`**: 0 errors for the guard and for
  `pi-secret-guard@1.2.15` installed as a package. The negative control — a deliberate
  top-level `throw` — *is* reported as a load error, so the check is sensitive rather than
  vacuous. (A broken *named import* is not reported; Bun resolves the aliased entry
  loosely. Worth knowing before trusting this test to catch that class of breakage.)
- **`nix flake check --no-build`** → rc 0. All seven home configurations dry-run OK.
  `nixfmt` clean.
- **Derived per-host `localProviders`**: macbookpro 3 (`llm01-halogen`, `-public`,
  `local-omlx`), macbookair 2, coder-workspace / coder-workspace-titan / vps 1. oracle
  (`pi.enable = false`) and llm01 (pi not imported into its home config) get none.
- **Generated `settings.json`** on coder-workspace:
  `enabledModels = ["llm01-halogen/*", "opencode-go/kimi-k3", "opencode-go/kimi-k3.1-pro",
  "opencode-go/glm-5.3", "opencode-go/qwen4-max"]`, `packages` ends with
  `npm:pi-secret-guard@1.2.15`.

## 10. Files touched

| File | Change |
|---|---|
| `modules/home-manager/pi/extensions/sops-routing-guard.ts` | new — the gate |
| `modules/home-manager/pi/default.nix` | `piZdrRemoteModels`, `enabledModels`, guard config generation, `piExtensionNames`, `piExtensionDirNames`, `pi-secret-guard` pin |
| `docs/superpowers/specs/2026-12-02-pi-secret-provider-routing-design.md` | this document |

## 11. Open follow-ups (not in this change)

- **Payload gate.** A `before_provider_request` handler that scans the outbound payload for
  secret material when the provider is remote — defence in depth for §8's last bullet.
- **Resume-aware taint.** On `session_start` with `reason: "resume" | "fork"`, scan the
  session transcript for earlier secret reads and re-taint. The data is reachable through
  `ctx.sessionManager`; it was left out to keep this change's surface small.
- **`pi-secret-guard` alias watch.** If a pi upgrade drops the `@mariozechner` alias, that
  extension stops loading and takes the run with it. A load smoke test in CI would catch it
  at the pin rather than at the switch.
- **ZDR list provenance.** The four `opencode-go` ids are the operator's assertion about
  retention, not something measured from the provider. If opencode publishes a machine-readable
  retention flag, `piZdrRemoteModels` should be derived from it rather than maintained.
