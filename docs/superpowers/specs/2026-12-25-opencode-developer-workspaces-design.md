# OpenCode in the Coder Workspaces and Developer Hosts Design

**Date:** 2026-12-25
**Status:** Approved design (ready for implementation plan)

## Background

`opencode` is installed ad hoc on `macbookair`, `macbookpro`, and `llm01` today
(via `unstablePkgs.opencode` / `pkgs.opencode` in host files), and not at all on
`oracle`, `vps`, or the two Coder workspace hosts. `llm01` is an inference
server, not an OpenCode rollout target: the implementation will remove its
existing pi and OpenCode packages/configuration instead of extending them. `pi` is the shared
coding agent on the pi-enabled developer hosts; on the `configOnly` Coder
workspaces its binary is a per-user Bun global install in `~/.bun` (not a Home
Manager package), because the workspace image owns `/nix/store` and the
configOnly contract does not install the agent package through Home Manager.

The goal is to install `opencode` across the developer hosts in scope, with
declarative configuration for local providers/models, shared global
instructions, and shared skills/agents wherever the two agents' formats allow.

## Scope and Decisions

- **Hosts:** `vps`, `macbookair`, `macbookpro`, `coder-workspace`,
  `coder-workspace-titan`, and `wsl` (NixOS). `oracle` is included only for
  OpenCode; its existing `pi.enable = false` remains unchanged, and pi-linked
  instructions, skills, and agents are skipped. `llm01` is explicitly excluded:
  remove its existing pi and OpenCode packages/configuration rather than
  rolling out either agent. Hosts excluded from `dev-tools.nix` by the existing
  `skipDevTools` rules (`k8s-*`, `titan`, and minimal/Pi hosts) are unchanged.
- **Installation, non-workspace hosts:** `unstablePkgs.opencode` (2.6.7 at the
  time of this spec; available for `x86_64-linux`, `aarch64-linux`,
  `aarch64-darwin`) installed by the new module for in-scope hosts when not `configOnly`.
- **Installation, Coder workspaces (`configOnly = true`):** no Nix package, no
  workspace image change, no template change. The per-workspace manual step is
  documented (option 1): run
  `bun install -g --trust @opencode/cli@2.6.7` in the workspace terminal; the
  binary lands at `~/.bun/bin/opencode` next to the existing Bun-installed
  `pi`. The pin tracks `unstablePkgs.opencode` and is updated by hand in the
  documentation when the flake input moves.
- **Opt-out:** `userOptions.opencode.enable = false` removes the package and
  explicitly cleans up generated config, activation links, and agent files.
  On `configOnly` workspaces, also run `bun uninstall -g @opencode/cli` (or
  document the equivalent manual removal), since Home Manager cannot remove
  the Bun-installed binary.
- **Providers/models:** local self-hosted endpoints only, derived from the same
  source as `pi`'s `models.json` (`userOptions.pi.baseUrl`, `extraProviders`,
  etc.). Only providers using no authentication or a non-secret dummy key are
  translated. Credentialed providers, including `llm01-halogen-public`, are
  deferred; remote providers (`openrouter`, `opencode-go`, others) are left to
  `opencode auth login` / `/connect` or environment variables. Real credentials
  and pi `!command` values are never rendered from Nix.
- **Instructions:** `~/.config/opencode/AGENTS.md` is a symlink to
  `~/.pi/agent/AGENTS.md`.
- **Skills/agents:** share the same content where possible. Standard vendored
  skills are exposed through `~/.agents/skills`; EGM gets opencode-specific
  renders of the same upstream source in `~/.config/opencode/skills` and
  `~/.config/opencode/agents`.

## Architecture

```
modules/home-manager/shared/llm-catalog.nix   (new; extracted from pi/default.nix)
        ├── consumed by modules/home-manager/pi/default.nix        -> pi models.json (unchanged)
        └── consumed by modules/home-manager/opencode/default.nix  -> opencode.json

modules/home-manager/opencode/default.nix     (new; imported by dev-tools.nix)
  ├── home.packages: unstablePkgs.opencode unless configOnly
  ├── activation: ~/.config/opencode/opencode.json  (read-only store symlink)
  ├── activation: ~/.config/opencode/AGENTS.md -> ~/.pi/agent/AGENTS.md
  ├── activation: ~/.config/opencode/skills/egm-* (from pi/egm.nix opencode render)
  ├── activation: ~/.config/opencode/agents/egm-*.md (collision-safe renderer)
  └── shared skills: extended piSharedAgentSkillLinks -> ~/.agents/skills/<name>

modules/home-manager/pi/egm.nix               (extended with opencode renderers)
modules/home-manager/dev-tools.nix            (imports ./opencode)
modules/home-manager/pi/default.nix           (uses shared catalogue; shares skills)
```

### 1. Shared provider/model catalogue

Extract the self-hosted provider/model construction from
`modules/home-manager/pi/default.nix` into
`modules/home-manager/shared/llm-catalog.nix`, parameterised by
`userOptions.pi` (`baseUrl`, `classifier`, `extraProviders`, and other existing
pi options). It returns the same pi-shaped `providers` attribute set plus the
default provider/model (`llm01-halogen` / `halogen-current` today).

`pi/default.nix` imports this file and must produce byte-identical
`models.json` and `settings.json` to the current output for every host where
pi remains enabled. The planned llm01 removal and oracle's existing pi opt-out
are excluded from this comparison.

### 2. Opencode configuration (`~/.config/opencode/opencode.json`)

The opencode module translates the shared catalogue into opencode v2 JSON:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "update": "disable",
  "model": "<defaultProvider>/<defaultModel>",
  "providers": {
    "<provider-id>": {
      "package": "@opencode/ai/providers/openai-compatible",
      "settings": {
        "baseURL": "<provider baseUrl>",
        "apiKey": "<non-secret dummy only; omit for credentialed providers>"
      },
      "models": {
        "<model-id>": {
          "name": "<name>",
          "limit": { "context": 393216, "output": 65536 },
          "capabilities": { "reasoning": { "supported": true, "effort": ["..."] } }
        }
      }
    }
  }
}
```

Mapping rules:

- Only providers that declare chat `models` and use no authentication or a
  non-secret dummy key are included. `typesafe` / Jev has no chat model and is
  consumed only by pi's classifier extension, so it is not translated now.
  `llm01-halogen-public` and other credentialed providers are deferred.
- `settings.baseURL` comes from the shared provider `baseUrl`; copy only an
  existing non-secret dummy `apiKey` for an unauthenticated local endpoint.
  Never copy `!command` values or real credentials, and emit no real secret.
- Model limits map from `contextWindow` → `limit.context` and `maxTokens` →
  `limit.output`; map pi's `input` to OpenCode `capabilities.input` (and output
  when declared) instead of relying on OpenCode's text+image fallback.
  `capabilities.reasoning` is derived from pi's `reasoning` +
  `thinkingLevelMap`; pi-only compatibility fields are omitted rather than
  invented.
- `model` is `<defaultProvider>/<defaultModel>`. An optional
  `userOptions.opencode.model` overrides the default model reference.
- `update: "disable"` because the binary is versioned by the flake/workspace
  install, matching pi's disabled update check.

The file is installed by activation as a read-only symlink into the Nix store,
following pi's `models.json` contract (`_link_pi_json`):

- If the path is already the correct symlink, no-op.
- If a different regular file exists, save it as `opencode.json.pre-link` and
  report on stderr before replacing.
- Activation respects `DRY_RUN` for all writes.

### 3. Instructions sharing

The opencode activation creates
`~/.config/opencode/AGENTS.md -> ~/.pi/agent/AGENTS.md`, ordered after pi's
`piAgentConfig` activation so the pi seed copy exists first. The link is only
created when the pi module is active (`userOptions.pi.enable`, default true);
if the target is missing, activation reports and skips rather than creating a
dangling link. A pre-existing regular `AGENTS.md` is kept as
`AGENTS.md.pre-link` and reported. The single source remains
`modules/home-manager/pi/AGENTS.md`.

### 4. Skills sharing

- Extend `piSharedAgentSkillLinks` in `pi/default.nix` from superpowers-only to
  every standard skill in `piVendoredSkills`, creating
  `~/.agents/skills/<name>` symlinks to pi's store-backed skill directories.
  Both pi and opencode auto-discover `~/.agents/skills`, and pi's pruner already
  skips shared names and reports undeclared entries. Side effect: Codex also
  scans `~/.agents/skills` and will see these skills too.
- EGM is the one harness-specific family: its `SKILL.md` embeds harness tool
  names and its personas need registered subagents. Keep pi's copies in
  `~/.pi/agent/skills` with pi notes; have `egm.nix` render an opencode variant
  of the same upstream skill tree (same upstream patches and `agents/` +
  `resources/` merge, opencode harness notes) linked into
  `~/.config/opencode/skills/`.

### 5. Agents sharing

`pi/egm.nix` remains the single persona source. Add an opencode renderer next
to `personaAgent` producing `~/.config/opencode/agents/<name>.md` for the ten
existing personas:

- `description` read from the upstream persona exactly as the pi renderer does,
- `mode: subagent`,
- permissions enforce the same split as pi: reviewers deny edit, shell and
  subagent; only `egm-synthesizer` and `egm-bootstrap-orchestrator` receive the
  producer permissions corresponding to pi's `extraTools`.
- OpenCode permission action names are verified against 2.6.7 in testing.
- Advertisement/hiding: if opencode's `hidden: true` still allows invoking the
  agent by ID, use it to mirror pi's `advertise: false`; otherwise leave the
  agents visible and document that choice rather than silently changing
  behavior.
- Hand-written OpenCode agents are not deleted or overwritten. A collision
  with a generated `egm-*` path is backed up as `<name>.pre-link` and reported
  before replacement; if the backup cannot be created, skip the generated file.
  Unrelated hand-written agents are left untouched.

### 6. Host wiring and package deduplication

- `modules/home-manager/dev-tools.nix` imports `./opencode`.
- `llm01` is an explicit removal, not a deduplication target: set
  `pi.enable = false` and `opencode.enable = false` in both the NixOS and
  standalone llm01 Home Manager configurations, remove `opencode` from
  `modules/home-manager/llm.nix`, and clean up existing pi/OpenCode activation
  files. Do not enable the new OpenCode module there.
- Remove the remaining duplicate `opencode` package declarations:
  - `home/hosts/macbookair/home.nix` (`unstablePkgs.opencode`),
  - `home/hosts/macbookpro/home.nix` (`unstablePkgs.opencode`).
- `unstablePkgs` is already provided to Home Manager modules by
  `mkExtraArgs` / `common/users.nix`; the module can consume it directly.
- On `configOnly` workspace hosts the module installs no Nix package; config and
  links still activate through the existing workspace `home-manager switch`
  startup script. The manual Bun install is documented in the module/comment
  and/or repo README:
  `bun install -g --trust @opencode/cli@2.6.7` (pin updated by hand with the
  flake's opencode version).

## Error Handling

- Activation is `DRY_RUN` aware for all writes. Disabling OpenCode explicitly
  removes activation-owned files; on `configOnly` workspaces, also perform the
  documented Bun global uninstall. Backups and OpenCode auth state are preserved.
- Foreign files are backed up (`*.pre-link`) and reported, never silently
  overwritten or deleted. If a backup cannot be created, skip the replacement.
- Missing pi seed target or disabled pi module is reported and skipped; the
  opencode module still installs its own package/config where applicable.
  Shared instructions, `~/.agents/skills` links, and the EGM opencode renders
  are tied to pi being enabled; when `pi.enable = false` they are skipped and
  reported rather than left as dangling links.
- Failures in opencode activation do not abort the entire Home Manager switch
  (same non-fatal reporting style as the pi drift checks).
- No credentials are stored in git; remote auth is managed only by opencode's
  own auth store or environment variables.

## Testing

1. Evaluate/build all affected `homeConfigurations` (`coder-workspace`,
   `coder-workspace-titan`, `oracle`, `vps`, `macbookair`, `macbookpro`) and
   `nixosConfigurations.wsl`. Evaluate both llm01 configurations to confirm pi
   and OpenCode are removed. Confirm unchanged hosts (`k8s-*`, `titan`,
   minimal Pis) do not gain the module/package.
2. Compare generated pi `models.json` and `settings.json` byte-for-byte before
   and after the shared-catalogue extraction for every host where pi remains
   enabled; llm01 and oracle are explicit exceptions.
3. Load the generated `opencode.json` with opencode 2.6.7 (config debug/server
   startup); confirm `llm01-halogen/halogen-current` resolves as the default
   model, `llm01-halogen-public` and other credentialed providers are absent,
   no `!command` or real credential is present, and the OpenCode auth store is
   untouched.
4. Verify link behavior: correct symlink targets, backup/report of pre-existing
   real `opencode.json`, `AGENTS.md`, and same-named hand-written `egm-*`
   agent files, and pruning/reporting of conflicting entries.
5. In an opencode session: confirm all standard skills and EGM skills are
   discovered; EGM agent IDs are registered; reviewer permissions deny
   write/shell/subagent and producer permissions allow the documented tools;
   record the observed hidden/visible behavior.
6. On a Coder workspace, confirm the translated local provider reaches
   `userOptions.pi.baseUrl` (`host.containers.internal` on podman, the mesh IP
   on titan) and remote providers require `/connect` or env authentication.
7. Manual workspace path: in a fresh `coder-workspace` terminal run
   `bun install -g --trust @opencode/cli@2.6.7`; confirm
   `~/.bun/bin/opencode --version` and that the HM-generated config, skills, and
   agents are picked up. Repeat on a titan workspace.
8. Confirm generated model capabilities preserve text-only `local-neutrino`
   input and the intended reasoning behavior for `halogen-current`.
9. Enable OpenCode, then set `opencode.enable = false`; verify activation-owned
   config, links, and agents are removed and the documented workspace Bun
   uninstall step is followed.

## Rollout

- Changes are confined to this repository: new shared catalogue and opencode
  module, skill/agent/instructions wiring, duplicate package removals, and the
  explicit pi/OpenCode removal from llm01.
- No changes to `coder-workspaces`, `coder-templates`, or
  `k8s-titan/coder/templates/dev`.
- Fleet hosts pick up the change on their normal Home Manager deployment;
  Coder workspaces pick up config on the next start's `home-manager switch`;
  each workspace then needs the one-time manual Bun install.
- The documented Bun version is pinned to the flake's opencode version
  (2.6.7 at spec time) and updated by hand when `unstable` moves.

## Out of Scope / Future Work

- Credentialed self-hosted providers, including `llm01-halogen-public` and its
  keychain/`!command` API-key flow, are deferred. They are not translated in
  this phase; revisit their OpenCode authentication separately.
- Opencode model router, taint tracking, secret-routing gate, and Jev-backed
  classification equivalent to pi's extensions. This needs a separate design
  because pi's extensions rely on pi-specific extension/transcript APIs; the
  shared catalogue keeps the Jev/classifier endpoint inputs available for that
  follow-up.
- Mirroring pi's remote provider/model picker configuration into opencode
  (remote providers stay with `/connect`, auth login, or env vars).
- Baking `opencode` into the workspace image or adding an automated install
  hook to workspace activation/templates (chosen manual model).
- Sharing pi extensions/plugins, MCP servers, or commands with opencode.

## Success Criteria

- Every in-scope host has `opencode` either from `unstablePkgs.opencode`
  (non-`configOnly`) or documented Bun install (`configOnly`); llm01 is an
  explicit exception and has neither pi nor OpenCode after rollout.
- `pi`'s generated configuration is byte-identical after the catalogue
  extraction for every host where pi remains enabled.
- Opencode loads the generated config and exposes the unauthenticated/dummy-key
  local provider/models using the same per-host endpoints as pi. Credentialed
  providers are excluded, and no real credentials are committed or rendered.
- On hosts with pi enabled, `~/.config/opencode/AGENTS.md` resolves to the same
  instructions as pi; standard skills are shared via `~/.agents/skills`; EGM
  skills and agents are available to opencode from the same upstream/persona
  source as pi. Pi-disabled hosts skip those pi-linked assets explicitly.
- Existing hand-written files are backed up and reported rather than silently
  lost; `opencode.enable = false` cleanly removes managed configuration and
  links, with the workspace Bun removal documented.
