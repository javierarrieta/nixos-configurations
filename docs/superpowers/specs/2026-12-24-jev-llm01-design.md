# Jev on llm01 alongside Crucible

**Status:** draft for review  
**Date:** 2026-12-24  
**Host:** llm01  
**Serving change:** add jevos-v5 as a CPU-only classifier service beside Crucible/NemoChonk

## 1. Problem

The official `jevos-v5` Linux archive is a dynamically linked glibc binary. Running it directly on NixOS fails because NixOS does not provide the generic `/lib64/ld-linux-x86-64.so.2` loader. The throwaway probe proved that the same official archive runs successfully in a Debian 12 container.

llm01 needs a local Jev endpoint for classification while Crucible continues serving Mistral 5 Nano/NemoChonk. Other machines must be able to reach Jev. The exposure model is the same as Crucible: Jev remains on loopback and nginx presents a LAN-facing proxy.

## 2. Goals / Non-Goals

### Goals

- Add a reusable, disabled-by-default `services.jev` NixOS module and enable it on llm01.
- Run the official jevos-v5 OpenVINO INT8 server with four CPU threads.
- Keep Jev internal on `127.0.0.1:8017`; expose it through nginx on `0.0.0.0:8018`.
- Preserve Crucible's existing `127.0.0.1:8790` service and its GTT allocation.
- Add health-gate coverage for Jev and its nginx path.
- Verify the module with artifact checks, Nix evaluation/build, and on-host requests.

### Non-Goals

- Do not change pi's classifier provider or routing in this change.
- Do not add GPU devices or GPU inference. The official archive contains the OpenVINO CPU plugin, not a GPU plugin, and Crucible already owns the shared GTT.
- Do not expose Jev directly on a routable address.
- Do not add authentication to the LAN proxy in this change; it deliberately matches Crucible's existing unauthenticated LAN posture.
- Do not claim a completed paired Crucible latency comparison from the throwaway probe.

## 3. Measured basis

The 2026-12-24 throwaway probe ran the checksum-verified official binary and model in rootless Podman:

- Jev RSS was approximately 1.17–1.18 GiB.
- Host GTT usage stayed unchanged at `84,127,117,312` bytes.
- Crucible's allocated KV bytes stayed exactly `24,885,592,064` bytes; pressure remained `normal`, with no spills or preemptions.
- Jev's median synthetic request latency was 23.8 ms.

The probe did not time equivalent Crucible requests before, during, and after Jev. That paired latency test remains a separate validation gate before classifier routing is changed.

## 4. Architecture

```text
other machines
      |
      v
llm01 :8018  nginx LAN proxy (firewall-open, unauthenticated like Crucible)
      |
      | Host: localhost
      v
127.0.0.1:8017  Jev port publication (loopback only)
      |
      v
rootless Podman container: official jevos-v5 + OpenVINO INT8 model
      |
      +-- CPU only; no /dev/kfd or /dev/dri

Crucible remains independently available on 127.0.0.1:8790 and owns GTT.
```

The container publishes only `127.0.0.1:8017:8017`; Jev's `0.0.0.0` bind is confined to the container network namespace. nginx listens on `0.0.0.0:8018` and forwards to `127.0.0.1:8017` with `Host: localhost`.

## 5. Components and files

### 5.1 `pkgs/jev/default.nix`

- Fetch the official release artifacts as fixed-output Nix sources.
- Verify these release hashes:
  - `jev-linux-x64.tar.gz`: `1ce77566405514ed2f20d64f8222cf9eba9b714d332f05f6296e0cad84dd7b04`
  - `jevos-v5-openvino-int8.zip`: `0a1159c31b9c2abc484af9c866cdcfe5279fdf592b368636625c5a795f970acc`
- Unpack the binary, bundled OpenVINO libraries, and model into one Nix store derivation.
- Preserve the official archive layout so the binary's `$ORIGIN` library runpath continues to find its bundled libraries.

### 5.2 `modules/nixos/jev.nix`

- Add `services.jev`, disabled by default, with options for the service user, Podman home, internal port, proxy port (optional, for a LAN nginx proxy), and thread count.
- Use the digest-pinned Debian 12 slim runtime:
  `docker.io/library/debian:12-slim@sha256:8fc23199a66929a35c183c2592c022cd5a99f07fd512fc0e1b9cee4b7329fe2c`.
- Run as a dedicated rootless `jev` user with its own Podman home; do not request GPU devices or GPU groups.
- Provision the full rootless Podman setup for the new `jev` user rather than relying on the probe's pre-existing unprivileged environment. Mirror Crucible's rootless support block: `users.users.jev.linger = true`, `autoSubUidGidRange = true`, setuid `newuidmap`/`newgidmap` wrappers, tmpfiles rules for `/run/user/<uid>` (0700) and `<podmanHome>` (0750) owned by `jev:jev`, and `HOME=<podmanHome>` plus `XDG_RUNTIME_DIR=/run/user/<uid>` in the unit environment.
- Publish only `127.0.0.1:<port>:<port>` and pass `LD_LIBRARY_PATH` for the mounted bundled libraries.
- Clear `JEV_API_KEY` inside the container; the internal endpoint is loopback-only.
- Give the service a fixed container name (`jev`) and explicit cleanup lifecycle: `ExecStart` runs the container, `ExecStop=-podman stop -t 130 --ignore jev`, `ExecStopPost=-podman rm -f --ignore jev`, and `TimeoutStopSec` longer than the stop timeout. Clean any stale container before start (or use `--replace`) so a failed start, restart, or Comin rollback never leaves a rootless container holding `127.0.0.1:8017`.

### 5.3 `hosts/llm01/configuration.nix`

- Import the Jev module and declare a dedicated `jev` system user/group (UID/GID `27004`, currently unused in this repository), with no GPU groups.
- Set `podmanHome = "/opt/llm/jev"`, internal port `8017`, `proxyPort = 8018`, and four threads.
- Add an nginx virtual host named `llm01-jev-proxy` listening on `0.0.0.0:8018` (derived from `proxyPort`) and proxying to `127.0.0.1:8017` with `Host: localhost`.
- Add TCP port `8018` to the existing `networking.firewall.allowedTCPPorts` list, keeping `8731` open for Crucible. Do not open `8017`.
- Add `"jev"` to the Comin health-gate checks and use the Jev warmup setting.

### 5.4 `modules/nixos/comin.nix` and `modules/nixos/comin-health-gate.nix`

- Add `"jev"` to the health-check enum and add `jevWarmupSec` (default `1800` seconds).
- When both the check and `services.jev.enable` are present, verify:
  - `jev.service` is active;
  - `http://127.0.0.1:${toString config.services.jev.port}/health` answers;
  - when `services.jev.proxyPort` is set, nginx is active and `http://127.0.0.1:${toString config.services.jev.proxyPort}/health` answers through the proxy. Build this URL from `services.jev.proxyPort`; do not hardcode `8018` in the generic gate.
- On timeout, use the existing `rollback_and_suspend` path.

## 6. Security and failure handling

- Jev itself is never bound to a routable host address and has no API key on its loopback endpoint.
- The nginx LAN proxy is intentionally unauthenticated, matching Crucible; Jev adds only firewall port `8018`, while Crucible's existing port `8731` remains open.
- No GPU device access is granted to the Jev container.
- A failed image pull, model load, Jev health check, or nginx proxy check causes the health gate to roll back/suspend after the configured warmup.
- A failed start, stop, restart, or rollback must leave no `jev` container behind; the explicit `ExecStop`/`ExecStopPost` cleanup and pre-start cleanup above must be verified before routing clients.
- Reverting the NixOS generation restores the previous configuration without changing Crucible's model or routing.

## 7. Verification and rollout

1. Check the fixed-output artifact hashes and required archive contents (`jev`, `model.json`, OpenVINO CPU libraries).
2. Evaluate and build the llm01 NixOS configuration.
3. On llm01, verify the `jev` user has linger, subordinate UID/GID range, runtime directory `/run/user/27004`, and ownership of `/opt/llm/jev`; verify `jev.service` and nginx are active and both loopback and proxy health endpoints answer.
4. Verify `127.0.0.1:8017` is loopback-only, `0.0.0.0:8018` is the Jev proxy listener, and firewall exposure includes both `8018` and the existing Crucible port `8731`.
5. Exercise stop, restart, and a simulated failed start; confirm no `jev` container remains and port `8017` is free after each, and that rollback leaves Crucible reachable on `8731`. Run a synthetic `/v1/systemone` request and confirm it returns the official `noul` response shape.
6. Record Jev RSS, host memory/GTT, and Crucible KV-pool state during the on-host request.
7. Before any pi classifier cutover, run the paired Crucible latency test with equivalent requests before, during, and after Jev. This module change does not perform that cutover.

The change will follow the repository's feature-branch/PR workflow. No commit or push is authorized by this spec alone.

## 8. Follow-ups

- Evaluate GPU support only as a separate design if a GPU OpenVINO plugin/model is obtained and Crucible's shared-memory competition is measured.
- Consider authentication or network restrictions for the LAN proxy as a separate security decision.
- Complete the paired Crucible latency comparison before changing pi's classifier endpoint.
