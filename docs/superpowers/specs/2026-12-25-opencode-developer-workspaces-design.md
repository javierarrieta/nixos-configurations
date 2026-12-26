# OpenCode in the Coder Workspaces and Developer Hosts Design

**Date:** 2026-12-25
**Status:** Revised design (review findings addressed; pending spec review)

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
  explicitly cleans up OpenCode-owned generated config, activation links, and
  agent files. Pi-owned shared-skill links remain as documented in §4. On
  `configOnly` workspaces, the Bun uninstall is a separate manual step
  (`bun uninstall -g @opencode/cli`), since Home Manager cannot remove the
  Bun-installed binary.
- **Providers/models:** local self-hosted endpoints only, derived from the same
  source as `pi`'s `models.json` (`userOptions.pi.baseUrl`, `extraProviders`,
  etc.). Translation is default-deny over the fully merged catalog: only
  explicitly unauthenticated endpoints or exact approved dummy keys are included.
  Credentialed providers, including `llm01-halogen-public`, are deferred; remote
  providers (`openrouter`, `opencode-go`, others) are left to `opencode auth login`
  / `/connect` or environment variables. Real credentials and pi `!command` values
  are never rendered from Nix.
- **Instructions:** `~/.config/opencode/AGENTS.md` is an activation-generated,
  filtered render of `~/.pi/agent/AGENTS.md`; pi-only secret-guard/command sections
  and credential/token-producing commands are excluded.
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
  ├── activation: filtered render of pi AGENTS.md at ~/.config/opencode/AGENTS.md
  ├── activation: ~/.config/opencode/skills/egm-* (from pi/egm.nix opencode render)
  ├── activation: ~/.config/opencode/agents/egm-*.md (collision-safe renderer)
  └── shared skills: pi-owned extended piSharedAgentSkillLinks -> ~/.agents/skills/<name>

modules/home-manager/pi/egm.nix               (extended with opencode renderers)
modules/home-manager/dev-tools.nix            (imports ./opencode)
modules/home-manager/pi/default.nix           (uses shared catalogue; shares skills)
```

Both the pi and OpenCode modules own an always-run retirement activation entry
and a managed-path manifest; see Error Handling.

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
        "apiKey": "<exact approved dummy value; never a real credential or !command>"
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

- Build the candidate set from the fully merged provider catalog, including
  `pi.extraProviders` and same-named overrides. Include a provider only when it
  declares chat `models`, uses the supported OpenCode-compatible API, has an
  explicitly approved local endpoint (including a declared per-host `baseUrl`
  override), and has either an explicit unauthenticated declaration or exactly
  the approved literal dummy value. A missing key alone is not proof of no
  authentication. Define "recognized" by the complete provider shape and approved
  endpoint; apply the predicate after merging so an override cannot bypass it.
  Default-deny `!command` values, literal non-dummy credentials, unknown key
  types, unknown security-relevant fields, and unrecognized overrides; report
  and exclude them without rendering any credential field. `typesafe` / Jev has
  no chat model and is consumed only by pi's classifier extension, so it is not
  translated now. `llm01-halogen-public` and other credentialed providers are
  deferred.
- `settings.baseURL` comes from the shared provider `baseUrl`. For an included
  endpoint that requires a placeholder, copy only the exact approved dummy value.
  Never copy `!command` values or real credentials, and emit no real secret.
  Excluded providers are not emitted at all; do not emit an unauthenticated
  configuration for them.
- Validate the complete rendered model/reference set, not just provider keys.
  `thinkingLevelMap` values, model IDs/names, and `userOptions.opencode.model`
  must be strings from the approved catalog/endpoint; unknown levels, `!command`
  values, credentials, and references to excluded providers are default-denied.
  The model override must resolve to an included provider/model or be rejected
  with a report.
- Model limits map from `contextWindow` → `limit.context` and `maxTokens` →
  `limit.output`; map pi's `input` to OpenCode `capabilities.input` (and output
  when declared) instead of relying on OpenCode's text+image fallback. Reasoning
  output support maps from pi's `reasoning` independently of effort control.
  For each pi-supported level, emit an OpenCode variant whose `id` is the pi
  level and whose `settings.reasoningEffort` is the `thinkingLevelMap` value, or
  the level name when the map has no entry (for halogen, `off` maps to `none`).
  Set `capabilities.reasoning.effort`
  to exactly those variant IDs, including `off` where supported; do not use the
  server wire values as variant IDs. When pi `reasoning` is false, emit
  `{ supported: false }` and no variants. When there is no map, emit no variants
  and set `capabilities.reasoning` explicitly to `{ supported: true, effort: [] }`
  (or `{ supported: false }` when reasoning output is unsupported), leaving only
  the default no-effort choice. Always declare either `variants` or
  `capabilities.reasoning`: OpenCode 2.6.7 otherwise falls
  back to generic `low`/`medium`/`high` efforts for custom providers. Pi-only
  compatibility fields are omitted rather than invented.
- `model` is `<defaultProvider>/<defaultModel>`. An optional
  `userOptions.opencode.model` overrides the default model reference only after
  the validation above; otherwise it is reported and rejected.
- `update: "disable"` because the binary is versioned by the flake/workspace
  install, matching pi's disabled update check.

The file is installed by activation as a read-only symlink into the Nix store.
Do not reuse `_link_pi_json` or `_pi_skill_link` unchanged. The OpenCode and
shared-skill activation uses a collision-safe writer/linker with these rules;
the existing pi shared-skill targets and ownership remain unchanged:

- A correct symlink is a no-op. Foreign, wrong, or dangling symlinks, regular
  files, and directories are reported and handled without silent deletion.
- Before replacing a foreign path, create a unique, no-clobber `*.pre-link`
  backup and report it; never overwrite an existing backup. If the backup cannot
  be created, skip the replacement.
- Every mutation is guarded by `DRY_RUN`. Write failures are reported and
  contained so later activation entries still run; no `exit` is used.

### 3. Instructions sharing

The opencode activation generates `~/.config/opencode/AGENTS.md` as a filtered
copy of the current `~/.pi/agent/AGENTS.md`, ordered after pi's `piAgentConfig`
activation so the pi seed copy exists first. The renderer removes or explicitly
marks pi-only secret-guard and command sections, including `/secret-guard-clear`
and `secret-routing.clear`, because those mechanisms are not shared with OpenCode.
It also removes or rewrites the general Git credential section containing commands
that print tokens (for example `coder external-auth access-token` and `gh auth
token`) or read keychain/SOPS secrets; Pi's guard is not present in OpenCode.
Safe Git workflow guidance remains, but no token-producing command, real credential,
or `!command` value is emitted.
The pi file remains unchanged. The generated file is only created when the pi
module is active (`userOptions.pi.enable`, default true); if the pi source is
missing, activation reports and skips rather than creating a dangling file.
Pre-existing OpenCode files are handled by the common collision/backup rules.
The generated file is activation-owned; if it differs from the current filtered
render, report and back up the local version before replacing it. If the pi
source is missing, any existing managed render is retired rather than left stale.
The declared source remains `modules/home-manager/pi/AGENTS.md`; local pi edits
are preserved in the pi file and filtered into the OpenCode render.

### 4. Skills sharing

- Extend `piSharedAgentSkillLinks` in `pi/default.nix` from superpowers-only to
  every standard skill in `piVendoredSkills`, creating
  `~/.agents/skills/<name>` symlinks to pi's store-backed skill directories.
  Derive each vendored target with the same `dir` / `root` / `<input>/skills/<name>`
  selection used by `piSkillFiles`; do not use a uniform path. Keep the existing
  superpowers checkout target as a separate case, explicitly exclude the EGM
  entry, and do not let an absent optional superpowers package suppress the
  other standard links. These links remain pi-owned and are created only
  while pi is enabled. Both pi and opencode auto-discover `~/.agents/skills`, and
  pi's pruner already skips shared names and reports undeclared entries. Side
  effect: Codex also scans `~/.agents/skills` and will see these skills too.
  `opencode.enable = false` does not remove these pi-owned links; pi retirement
  removes only their managed targets. EGM is not included in the standard shared
  list.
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
- Permissions start with a broad deny and then allow only the intended actions.
  Reviewers receive only verified read/discovery actions and required directory
  boundaries; every other action, including `edit`, `shell`, `subagent`,
  `webfetch`, `websearch`, `skill`, `execute`, and MCP actions, is denied. Only
  `egm-synthesizer` and `egm-bootstrap-orchestrator` receive the same read/
  discovery allowlist plus producer permissions mapped from pi's `extraTools`:
  `write`/`edit` → `edit`, `bash` → `shell`, and `subagent` → `subagent`;
  all non-mapped actions remain denied.
- OpenCode permission action names are verified against 2.6.7 in testing.
- OpenCode merges agent permission rules across global and project configuration
  and uses the last match. User-global Markdown alone is not sufficient for the
  read-only guarantee. Verify an agent-scoped managed/hard-deny mechanism for
  2.6.7 with a project `opencode.json` that appends `allow` rules for `edit` and
  `shell`; if it cannot enforce the boundary, record an explicit behavior change
  instead of claiming hard read-only permissions.
- EGM Goldfish isolation requires no inherited project/global instructions or
  skills. OpenCode subagents may still receive project instructions, skills, and
  references with a fresh conversation. Verify the effective reviewer prompt with
  those sources present, and either use a verified isolation mechanism or document
  this as an intentional behavior change.
- Advertisement/hiding: if opencode's `hidden: true` still allows invoking the
  agent by ID, use it to mirror pi's `advertise: false`; otherwise leave the
  agents visible and document that choice rather than silently changing
  behavior.
- Hand-written OpenCode agents are not deleted or overwritten. A collision
  with a generated `egm-*` path gets a unique, no-clobber `<name>.pre-link`
  backup and is reported before replacement; if the backup cannot be created,
  skip the generated file. Foreign links and directories follow the same rule.
  Unrelated hand-written agents are left untouched.

### 6. Host wiring and package deduplication

- `modules/home-manager/dev-tools.nix` imports `./opencode`.
- `llm01` is an explicit removal, not a deduplication target. The standalone
  configuration uses `home/hosts/llm01/userOptions.nix`; NixOS uses the hardcoded
  `home-manager.extraSpecialArgs.userOptions` from `common/users.nix`. Set
  `pi.enable = false` and `opencode.enable = false` in each path, using an
  `llm01`-specific override in `hosts/llm01/configuration.nix` rather than a
  fleet-wide edit to `common/users.nix`. Remove `opencode` from
  `modules/home-manager/llm.nix`, and clean up existing pi/OpenCode activation
  files. Do not enable OpenCode there; keep the module imported only so its
  always-run retirement entry can clean up existing files.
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

- Activation uses the common collision-safe writer/linker. Every mutation is
  `DRY_RUN`-aware; failures are reported and contained so later activation entries
  still run. Foreign files, links, and directories are backed up with unique,
  no-clobber `*.pre-link` names or left untouched; existing backups are never
  overwritten. Backups and OpenCode auth state are preserved.
- Pi and OpenCode each have an always-run retirement entry, independent of their
  enable flags. Each activation writes (or updates) a managed-path manifest with
  path, ownership, expected store target, and content hash; manifest updates use
  the same `DRY_RUN` and failure-containment rules. Retirement uses the previous
  manifest, not a newly computed source hash, so missing or changed Pi source
  cannot make an old managed file look foreign. It removes only activation-owned
  paths whose current target or content matches that manifest; foreign paths are
  backed up or skipped. If no prior manifest exists, report and leave paths
  untouched rather than guessing.
  OpenCode disable removes OpenCode-owned config, instructions, links, and agents.
  The extended standard-skill links remain pi-owned and are removed only on pi
  retirement, preserving their documented Codex side effect on OpenCode opt-out.
  Pi's seeded/local `AGENTS.md`, backups, and OpenCode auth state are not
  deletion-owned. Workspace Bun uninstall remains a manual step.
- Missing pi source or disabled pi module is reported and skipped for rendering;
  the opencode module still installs its own package/config where applicable. The
  OpenCode instructions render, `~/.agents/skills` links, and EGM opencode renders
  are tied to pi being enabled; pi retirement still uses the previous manifest and
  removes managed links rather than leaving dangling links.
- No credentials are stored in git; remote auth is managed only by opencode's
  own auth store or environment variables.

## Testing

1. Evaluate/build all affected `homeConfigurations` (`coder-workspace`,
   `coder-workspace-titan`, `oracle`, `vps`, `macbookair`, `macbookpro`) and
   `nixosConfigurations.wsl`. Evaluate both llm01 configurations, including the
   NixOS path's host-specific `userOptions` override, to confirm pi and OpenCode
   are removed from both Home Manager paths. Confirm unchanged hosts (`k8s-*`,
   `titan`, minimal Pis) do not gain the module/package.
2. Compare generated pi `models.json` and `settings.json` byte-for-byte before
   and after the shared-catalogue extraction for every host where pi remains
   enabled; llm01 and oracle are explicit exceptions.
3. Load the generated `opencode.json` with opencode 2.6.7 (config debug/server
   startup); confirm `llm01-halogen/halogen-current` resolves as the default
   model, `llm01-halogen-public` and other credentialed providers are absent,
   no `!command` or real credential is present, and the OpenCode auth store is
   untouched. Add synthetic provider fixtures for literal credentials, `!command`
   values in provider keys and `thinkingLevelMap`, missing keys, same-named
   overrides with remote `baseUrl`, unknown fields, and model overrides naming
   excluded providers; assert default-deny exclusion and that no credential or
   command value is rendered for excluded providers or fields.
4. Verify link behavior: correct symlink targets, backup/report of pre-existing
   real `opencode.json`, `AGENTS.md`, and same-named hand-written `egm-*` agent
   files, and pruning/reporting of conflicting entries. Include wrong and dangling
   symlinks, real directories, pre-existing backups, and backup failure. A dry run
   must make no filesystem changes, and induced failures must not stop later
   activation entries. Include every vendored skill layout (`root`, `dir`, and
   normal), plus the superpowers aggregate link; assert each link resolves to
   its intended directory and each per-skill link contains `SKILL.md`. Assert
   that the filtered `AGENTS.md` omits Pi-only sections and
   credential/token-producing commands, and that the Pi source remains unchanged.
5. In an opencode session: confirm all standard skills and EGM skills are
   discovered; EGM agent IDs are registered; reviewer permissions deny every
   non-read action (including web, skill, execute, and MCP actions), including
   when a project `opencode.json` appends conflicting `allow` rules; producer
   permissions allow only the mapped tools. Record the observed hidden/visible
   behavior and verify fresh subagent context plus the effective reviewer prompt
   with project/global instructions, skills, and references present.
6. On a Coder workspace, confirm the translated local provider reaches
   `userOptions.pi.baseUrl` (`host.containers.internal` on podman, the mesh IP
   on titan) and remote providers require `/connect` or env authentication.
7. Manual workspace path: in a fresh `coder-workspace` terminal run
   `bun install -g --trust @opencode/cli@2.6.7`; confirm
   `~/.bun/bin/opencode --version` and that the HM-generated config, skills, and
   agents are picked up. Repeat on a titan workspace.
8. Confirm generated model capabilities preserve text-only `local-neutrino`
   input and independently represent reasoning output and effort control for
   `halogen-current`, `local-omlx`, and `neutrino-2`. An absent map must produce
   no invented effort list and no generic OpenCode fallback; verify resolved
   variants, `settings.reasoningEffort`, and requests for `off`, `xhigh`, and `max`
   where the endpoint supports them.
9. Enable OpenCode and pi, then disable each independently; verify the always-run
   retirement entries remove only managed files and links, preserve foreign files,
   backups, and auth state. Repeat with Pi source missing and changed after a prior
   activation to prove the previous manifest is used. Assert that OpenCode disable
   preserves pi-owned shared links while pi disable removes only their managed
   targets, and document the resulting Codex behavior. Follow the workspace Bun
   uninstall step manually.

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
- On hosts with pi enabled, OpenCode receives an OpenCode-specific filtered
  render of pi's global instructions, with Pi-only sections and credential/token-producing
  commands excluded; standard skills are shared via `~/.agents/skills` using the
  existing source layouts; EGM skills and agents are available to opencode from
  the same upstream/persona source as pi. Pi-disabled hosts skip those pi-linked
  assets explicitly, and pi retirement removes managed links using the previous
  manifest.
- EGM reviewer agents are read-only across all OpenCode actions even with
  conflicting project-level permission rules, and Goldfish isolation excludes
  project/global instructions, skills, and references. If OpenCode 2.6.7 cannot
  guarantee either property with the generated configuration, change these to
  best-effort criteria and document the behavior difference rather than claiming
  an unconditional guarantee. Provider translation is default-deny for
  credentials, `!command` values, malformed fields, and overridden providers.
  Generated model capabilities preserve input media and distinguish reasoning
  output from effort control, including explicit no-effort configurations for
  providers without a thinking-level map and no generic OpenCode fallback.
- Existing hand-written files are backed up and reported rather than silently
  lost; `opencode.enable = false` removes OpenCode-owned managed configuration and
  links while preserving the documented pi-owned shared-link behavior. Pi
  retirement handles pi-owned links, with the workspace Bun removal documented.
