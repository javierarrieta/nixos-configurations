# Crucible cutover on llm01: halogen-flash → crucible-strix-halo

**Status:** draft for review
**Date:** 2026-12-23
**Host:** llm01 — canary ring, auto-deploys from `main`
**Serving change:** halogen-flash-server (Qwen4-35B-A3B-HT4) → crucible (`jaedync/crucible-strix-halo`, deployed via `javierarrieta/crucible-strix-halo-flake`), profile **`nemochonk`** = Mistral 5 Nano.

## 1. Problem

llm01 serves `halogen-flash-server` bound to `0.0.0.0:8731`, unauthenticated. Every LLM client on the network points at that one endpoint:

| Client | Address |
|---|---|
| pi on llm01 + fleet (LAN/mesh) | `http://192.168.0.29:8731/v1` |
| coder workspaces (rootless podman on llm01) | `http://host.containers.internal:8731/v1` |
| titan coder workspaces (k8s pods) | `http://192.168.0.29:8731/v1` |
| two MacBooks, away from home | `https://llm.titan.arrieta.eu/v1` (titan forward-auth → llm01:8731) |

The operator wants the inference engine replaced by **crucible**, serving **Mistral 5 Nano**, with the served **model id `halogen-current`** and the **client-facing port `8731`** unchanged so **no client changes**.

halogen and crucible are **mutually exclusive at eval time**: the crucible module asserts it whenever the `services.halogenFlash` option tree is visible, which it is on llm01 (both flakes are wired as inputs). This is a hard cutover, not a gradual migration.

## 2. Goals / Non-Goals

**Goals**
- Serve `nemochonk` from crucible on llm01, exposing model id `halogen-current` on client port `8731`.
- Zero client-side changes: every endpoint above keeps working byte-identically.
- Keep halogen wired but disabled so rollback is a single generation revert.
- Fold the required pi client-declaration alignment into the same change; thinking stays enabled.

**Non-Goals**
- Removing the `halogen-flash` flake input/module (deliberate follow-up, after crucible is proven).
- Changing the titan public route, the forward-auth key model, or any client config.
- Serving more than one model/profile.
- Adding authentication to the LAN endpoint (Option A preserves the current unauthenticated posture; auth is a separate decision).

## 3. Design decisions

**D1 — Loopback crucible + reverse proxy (Option A).** crucible binds `127.0.0.1:8790` (loopback ⇒ no `apiKeyFile` needed); an nginx reverse proxy on llm01 listens on `0.0.0.0:8731` and forwards to it. Clients keep hitting `:8731`; the proxy presents that edge. Crucible stays on its default internal port `8790` — "keep the port" is satisfied at the client-facing edge, not inside crucible. Exposure posture is unchanged (unauthenticated, reachable from LAN / podman gateway / titan exactly as halogen was). The rejected alternative (Option B: routable crucible bind) would require a SOPS-provisioned `apiKeyFile`, a titan proxy change, and every client updated.

**D2 — halogen disabled-and-kept.** `services.halogenFlash.enable = false`; the flake input and module import stay. Reverting the generation brings halogen back, and its weights remain on disk. Removal is a follow-up once crucible is proven.

**D3 — pi alignment folded in; thinking enabled.** nemochonk is a different model from halogen's Qwen4, but the engine docs confirm the pi declaration is *already mostly correct*:
- **Vision is on by default** for nemochonk — the loader opens a BF16 vision tower unless `--no-vision` (`NEMOCHONK_DESIGN.md`; `OPENAI_CLIENTS.md` lists Mistral 5 Nano among multimodal checkpoints). So `input = [ "text" "image" ]` stays. *(Correction to the earlier framing that nemochonk was text-only.)*
- **Reasoning is supported** — `reasoning_effort` accepts wire values `low`/`high`(default)/`max` and maps OpenAI words (`off`/`none`/`minimal`→low, `medium`→high, `xhigh`→max). So `reasoning = true` and `compat.supportsReasoningEffort = true` stay.
- The real work is re-pointing `thinkingLevelMap` from halogen's value set to crucible's. See §5.5 and the one open semantic in §11.

## 4. Architecture

```
pi (llm01 + fleet)        coder workspaces (podman)        MacBooks (away)
192.168.0.29:8731         host.containers.internal:8731    llm.titan.arrieta.eu/v1
      │                            │                             │
      │              (titan forward-auth → 192.168.0.29:8731)   │
      └────────────────────────────┴─────────────────────────────┘
                                   │  unchanged addresses
                                   ▼
              llm01 :8731  ← nginx proxy (0.0.0.0:8731, unauthenticated)
                    │        proxy_set_header Host localhost
                    │        (crucible's DNS-rebind guard rejects the client Host)
                    │        SSE: proxy_buffering off, long read timeout, HTTP/1.1
                    ▼
              127.0.0.1:8790  ← crucible (loopback bind, no key)
                    │          modelName = "halogen-current", profile = nemochonk
                    ▼
              /opt/llm/models/nemochonk/versions/<rev>   (~64 GB, Mistral 5 Nano)
```

halogen: `enable = false` (mutually exclusive with crucible; its weights stay on disk for rollback).

## 5. Components

### 5.1 `flake.nix` + `flake.lock`
- Add input `crucible = { url = "github:javierarrieta/crucible-strix-halo-flake"; inputs.nixpkgs.follows = "nixpkgs"; }`.
- Pass `crucible` into llm01's `specialArgs` (same pattern as `halogen-flash`, which llm01's `configuration.nix` already takes as a function argument).
- Keep the `halogen-flash` input (D2).
- Refresh the lock (`nix flake lock`).

### 5.2 `hosts/llm01/configuration.nix`
- Import `crucible.nixosModules.default` (add to `imports`, resolved from the new specialArg).
- Add the `services.crucible` block:

  | Option | Value | Why |
 |---|---|---|
  | `enable` | `true` | the cutover |
  | `user` | `"ollama"` | rootless; reuse the existing user (§5.2a) |
  | `podmanHome` | `"/opt/llm/crucible"` | image layers on the big LUKS volume, not the 120 G root disk |
  | `modelsBaseDir` | `"/opt/llm/models"` | same base halogen uses; crucible creates `nemochonk/` under it |
  | `modelProfile` | `"nemochonk"` | Mistral 5 Nano |
  | `modelName` | `"halogen-current"` | preserves the served id; must be one safe token (it is) |
  | `bindAddress` | `"127.0.0.1"` | loopback ⇒ `apiKeyFile` stays `null` |
  | `port` | `8790` | default; the proxy presents 8731 |
  | `metricsTextfileDir` | `"/var/lib/node-exporter/textfiles"` | keeps the weights metric (§7) |
  | `download.enable` | `true` (default) | triggers the ~64 GB fetch |
  | `pull.enable` | `true` (default) | digest-pinned image pull unit |

- Set `services.halogenFlash.enable = false;` (D2).
- Swap `cominGitOps.healthGate.checks` from `[ "current-system" "halogen-flash" ]` to `[ "current-system" "crucible" ]`.
- Add the nginx proxy (§5.3) and make `8731` reachable (§5.3a).

#### 5.2a Rootless user
crucible's rootless mode requires the service user to be declared with exactly one of `isSystemUser`/`isNormalUser`, a `uid`, and a non-empty `group` (plus `extraGroups = [ "video" "render" ]` for `/dev/kfd`, `/dev/dri`). The existing `ollama` user (group `ollama`, the halogen rootless user) should already satisfy this — verify at eval time that it meets crucible's `rootlessUserComplete` assertion (§11).

### 5.3 nginx reverse proxy (new)
A `services.nginx` virtual host on llm01:
- Listen on `0.0.0.0:8731` (all interfaces: LAN IP, podman gateway, loopback).
- `location /` → `proxy_pass http://127.0.0.1:8790;`
- `proxy_set_header Host localhost;` — crucible's Host guard (`allowedHosts` defaults to `[ "localhost" "127.0.0.1" "[::1]" ]`) rejects the client's original Host; rewriting to a loopback name satisfies it without touching `allowedHosts`.
- SSE/streaming: `proxy_buffering off;`, `proxy_http_version 1.1;`, `proxy_set_header Connection "";`, and a long `proxy_read_timeout` / `proxy_send_timeout` (model loads and long generations).

#### 5.3a Firewall
halogen's module opened `8731` unconditionally; crucible's `openFirewall` defaults to `false` (and crucible is loopback-only, so it needs nothing). The **proxy** must make `8731` reachable: set `services.nginx.openFirewall` (or `networking.firewall.allowedTCPPorts = [ 8731 ]`), mirroring halogen's previous exposure. Confirm llm01's firewall state at implementation time (§11).

### 5.4 Health gate — `modules/nixos/comin-health-gate.nix` + `comin.nix`
- Add a `crucibleCheck` mirroring `halogenFlashCheck`: gated on `hasCheck "crucible" && config.services.crucible.enable`. Nix `&&` short-circuits, so `config.services.crucible` is only forced on a host that both requests the check and imports the module — the same safety the halogen check relies on today.
- Check body: `systemctl is-active crucible` **and** `curl -fsS http://127.0.0.1:8790/health` (loopback; `GET /health` is exempt from the API key, and there is no key here anyway). The curl must satisfy crucible's Host guard — use `curl -H 'Host: localhost'` or confirm the default curl Host is accepted (§11).
- On timeout past warmup: `rollback_and_suspend` (existing helper).
- Add `cominGitOps.healthGate.crucibleWarmupSec` (generous default — §6.1). The existing `halogenWarmupSec` stays; with halogen disabled its check is inert.

### 5.5 pi client — `modules/home-manager/pi/default.nix`
The `llm01-halogen` provider block (and the derived `llm01-halogen-public`) initially kept `baseUrl`, `apiKey = "dummy"`, model `id = "halogen-current"`, `contextWindow = 262144` (matched nemochonk's `--ctx 262144`), `input = [ "text" "image" ]` (vision on by default), `reasoning = true`, `supportsReasoningEffort = true`. The 2026-12-24 384k serving update (PR #245) raised crucible's `nemochonk` profile to `--streams 8 --ctx 393216 --conversation-cache-mib 3072`, and pi's `halogen-current` model to `contextWindow = 393216` with global `compaction.reserveTokens = 39321` (10% of the new window).
- The change is `thinkingLevelMap`: re-point it from halogen's value set (`["high","low","max","medium","minimal","none","xhigh"]`) to crucible's (`low`/`high`/`max` + OpenAI-word mapping). The map must emit values crucible accepts and must keep pi's `off` level behaving as "no thinking" — see the open semantic in §11.
- Update the stale comment that cites halogen's `reasoning_effort_values` and the Qwen4 evidence file.

## 6. Error handling and rollback

### 6.1 First-deploy warmup
On the first cutover deploy, `crucible-weights.service` downloads ~64 GB in the background and `crucible.service` **refuses to start** until `<modelsBaseDir>/nemochonk/current` exists — the engine is down for the duration of the transfer. The health-gate warmup must outlast transfer + load, or the gate rolls back a deploy that is still downloading.
- **Recommended:** pre-stage the nemochonk weights before the cutover merges (download `mistralai/NemoChonk-Nano-95B-A7B-Preview` @ `9cd610c3…` into `/opt/llm/models/nemochonk/versions/<rev>/` and point `current` at it), so the cutover deploy only needs to load. Turns a multi-hour gate wait into minutes.
- **Fallback:** if not pre-staged, set `crucibleWarmupSec` generously (the existing halogen window, 14400 s / 4 h, is the precedent) to cover the transfer. Later deploys converge fast (weights cached; `versionsToKeep = 2` keeps the live tree + one rollback tree).

### 6.2 Disk pre-flight
`/opt/llm` is the big LUKS volume (the remainder of the 500 G disk after 120 G root + 8 G swap ≈ 370 G). halogen and crucible share `modelsBaseDir = /opt/llm/models` in separate per-profile subdirs, so they coexist — but nemochonk (~64 GB, up to ~128 GB with `versionsToKeep = 2`) lands **alongside halogen's weights**, which stay on disk for rollback (D2). Verify free space before the cutover; if tight, the operator decides whether to trim halogen's footprint or crucible's retention.

### 6.3 Rollback
Reverting the comin profile (the health gate's `rollback_and_suspend`, or a manual `nixos-rebuild switch --rollback`) restores the previous generation: `halogenFlash.enable = true`, crucible absent. halogen's weights are still on disk, so halogen starts. This is why D2 keeps halogen wired.

### 6.4 Failure paths
- Weight download fails → `crucible-weights.service` fails, `crucible.service` stays down, gate rolls back after warmup (halogen returns).
- crucible starts but `/health` never answers → gate rolls back after warmup.
- nginx down → clients fail, but the gate (checking crucible directly on loopback) still passes; nginx is a separate, stateless concern. Optional: also assert `nginx` is active.

## 7. Observability
- `metricsTextfileDir = "/var/lib/node-exporter/textfiles"` keeps the weights metric: `crucible_weights_desired_revision_info`, `crucible_weights_current_revision_info`, `crucible_weights_state` (`pending|complete|failed`), scraped via the existing DS node_exporter textfile mount.
- halogen's weights metric goes stale once halogen is disabled (its sync unit stops); the `k8s-casa` prom-scrape list may need a follow-up to drop it (§11).

## 8. Migration / rollout
- llm01 is in the **canary ring** (`main` auto-deploys); merging the PR cuts llm01 over automatically, with no manual-confirm step for llm01.
- Sequence: (1) disk pre-flight + optional weight pre-staging; (2) PR with the full change; (3) CI (host smokes include llm01); (4) merge → auto-deploy → weight download (or pre-staged load) → gate verifies crucible healthy → done.
- The fleet ring (`stable`) is unaffected in *behaviour* (only llm01 imports crucible), though the flake input lands in the lock for everyone.

## 9. Verification
- **Eval:** `nix eval .#nixosConfigurations.llm01.config.system.build.toplevel` — mutual-exclusion assertion passes (halogen disabled); rootless-user and `modelName` assertions pass.
- **On-host (post-deploy):** `systemctl is-active crucible`; `curl -H 'Host: localhost' http://127.0.0.1:8790/health`; `curl http://192.168.0.29:8731/v1/models` through the proxy returns `halogen-current`; a chat completion with `model: "halogen-current"` returns a reply; `reasoning_effort` is honoured; an image part is accepted (vision).
- **Clients:** pi on llm01 reaches the model via `192.168.0.29:8731/v1`; a coder workspace via `host.containers.internal:8731`; the titan public route still answers.
- **Rollback drill:** confirm `nixos-rebuild switch --rollback` (or comin rollback) restores halogen.

## 10. Files touched

| File | Change |
|---|---|
| `flake.nix`, `flake.lock` | add `crucible` input; pass to llm01 specialArgs |
| `hosts/llm01/configuration.nix` | import crucible module; `services.crucible` block; `halogenFlash.enable = false`; health-gate check swap; nginx proxy + firewall |
| `modules/nixos/comin-health-gate.nix` | add `crucibleCheck` |
| `modules/nixos/comin.nix` | add `crucibleWarmupSec` option |
| `modules/home-manager/pi/default.nix` | align `thinkingLevelMap` to crucible; fix stale comment |

## 11. Open items (resolved during implementation, not design)
1. **`reasoning_effort: "none"` semantics.** `OPENAI_CLIENTS.md` says level `none` "disables thinking"; `NEMOCHONK_DESIGN.md` maps `off/none/minimal → low`. They conflict on whether pi's `off` level truly disables thinking on crucible or does low-effort thinking. Resolve against the live engine (or `docs/SERVER.md` "Supported request options") and set the `off` entry of `thinkingLevelMap` accordingly — possibly via `thinking.type: disabled` / `enable_thinking: false` rather than `reasoning_effort: "none"`.
2. **crucible Host guard vs the health-check curl.** Confirm `curl http://127.0.0.1:8790/health` (Host `127.0.0.1:8790`) passes the default `allowedHosts`, or use `curl -H 'Host: localhost'` in the gate.
3. **ollama user completeness.** Verify the existing `ollama` declaration satisfies crucible's `rootlessUserComplete` assertion (uid, group, exactly one `isSystemUser`/`isNormalUser`).
4. **llm01 firewall state.** Confirm whether the firewall is enabled and open `8731` for the proxy accordingly.
5. **halogen weights metric scrape.** After halogen is disabled its textfile metric goes stale; decide whether to drop it from the `k8s-casa` prom-scrape list (follow-up).