# Jev on llm01 alongside Crucible

**Status:** draft implementation-plan revision
**Date:** 2026-12-24
**Host:** llm01
**Serving change:** add jevos-v5 as a CPU-only classifier service beside Crucible/NemoChonk

## 1. Problem

The official `jevos-v5` Linux archive is a dynamically linked glibc binary. Running it directly on NixOS fails because NixOS does not provide the generic `/lib64/ld-linux-x86-64.so.2` loader. The throwaway probe proved that the same official archive runs successfully in a Debian 12 container.

llm01 needs a local Jev endpoint for classification while Crucible continues serving Mistral 5 Nano/NemoChonk. Other machines must be able to reach Jev. The exposure model is the same as Crucible: Jev remains on loopback and nginx presents a LAN-facing proxy.

## 2. Goals / Non-Goals

### Goals

- Add a reusable, disabled-by-default `services.jev` NixOS module and enable it on llm01.
- Run the official jevos-v5 OpenVINO INT8 server with four CPU threads and `--warmup 0` so idle scheduler warm-up does not consume CPU or memory.
- Keep Jev internal on `127.0.0.1:8017`; expose it through nginx on `0.0.0.0:8018`.
- Preserve Crucible's existing `127.0.0.1:8790` service and its GTT allocation.
- Add health-gate coverage for Jev and its nginx path, including failed-start cleanup and generation verification.
- Verify the module with artifact checks, Nix evaluation/build, and on-host requests.

### Non-Goals

- Do not change pi's classifier provider or routing in this change.
- Do not add GPU devices or GPU inference. The official archive contains the OpenVINO CPU plugin, not a GPU plugin, and Crucible already owns the shared GTT.
- Do not expose Jev directly on a routable address.
- Do not add authentication to the LAN proxy in this change; it deliberately matches Crucible's existing unauthenticated LAN posture. Host and Origin rejection is edge policy, not authentication.
- Do not claim a completed paired Crucible latency comparison from the throwaway probe.
- Do not claim a full Comin failed-switch rollback drill unless one is separately approved and completed on a disposable generation.

## 3. Measured basis

The 2026-12-24 throwaway probe ran the checksum-verified official binary and model in rootless Podman with the upstream default warm-up. Its short-run observations were:

- Jev RSS was approximately 1.17–1.18 GiB.
- Host GTT usage stayed unchanged at `84,127,117,312` bytes.
- Crucible's allocated KV bytes stayed exactly `24,885,592,064` bytes; pressure remained `normal`, with no spills or preemptions.
- Jev's median synthetic request latency was 23.8 ms.

These numbers are provisional, not acceptance evidence for the service: the probe did not use `--warmup 0`, and `/health` does not prove that scheduler warm-up has finished. Repeat the idle CPU/RSS and first-request latency measurements with `--warmup 0` before recording final values.

The probe did not time equivalent Crucible requests before, during, and after Jev. That paired latency test remains a separate validation gate before classifier routing is changed.

## 4. Architecture

```text
other machines
      |
      v
llm01 :8018  nginx LAN proxy (firewall-open, unauthenticated like Crucible)
      |     rejects unapproved Host and every non-empty Origin
      | Host: localhost (upstream only)
      v
127.0.0.1:8017  Jev port publication (loopback only)
      |
      v
rootless Podman container: official jevos-v5 + OpenVINO INT8 model
      |  jev serve --warmup 0
      +-- CPU only; no /dev/kfd or /dev/dri

Crucible remains independently available on 127.0.0.1:8790 and owns GTT.
```

The container publishes only `127.0.0.1:8017:8017`; Jev's `0.0.0.0` bind is confined to the container network namespace. nginx listens on `0.0.0.0:8018` and forwards to `127.0.0.1:8017` with `Host: localhost`. The edge accepts only `localhost`, `127.0.0.1`, and `llm01.casa.arrieta` Host values, with or without `:8018`. It rejects every non-empty Origin because this endpoint is a non-browser LAN API; browser clients need a separate authenticated design.

## 5. Components and files

### 5.1 `pkgs/jev/default.nix`

- Fetch the official release artifacts as fixed-output Nix sources.
- Verify these release hashes:
  - `jev-linux-x64.tar.gz`: `1ce77566405514ed2f20d64f8222cf9eba9b714d332f05f6296e0cad84dd7b04`
  - `jevos-v5-openvino-int8.zip`: `0a1159c31b9c2abc484af9c866cdcfe5279fdf592b368636625c5a795f970acc`
- Unpack the binary, bundled OpenVINO libraries, and model into one Nix store derivation.
- Preserve the official archive layout so the binary's `$ORIGIN` library runpath continues to find its bundled libraries.
- Assert all required model files are present: `model.json`, `openvino_model.xml`, `openvino_model.bin`, and `tokenizer.gguf`.

### 5.2 `modules/nixos/jev.nix`

- Add `services.jev`, disabled by default, with options for the service user, Podman home, internal port, an explicit `proxyEnable` boolean, proxy port, and thread count. `proxyEnable` defaults to `false`; `proxyPort` defaults to `8018` and is always a port, never null.
- Use the digest-pinned Debian 12 slim runtime:
  `docker.io/library/debian:12-slim@sha256:8fc23199a66929a35c183c2592c022cd5a99f07fd512fc0e1b9cee4b7329fe2c`.
- Enable `virtualisation.podman` and `virtualisation.containers` with `lib.mkDefault true` when Jev is enabled, so the module does not depend on `coderHost` having enabled them.
- Run as a dedicated rootless `jev` user with its own Podman home; do not request GPU devices or GPU groups.
- Provision linger, setuid `newuidmap`/`newgidmap` wrappers, tmpfiles rules for `/run/user/<uid>` (0700) and `<podmanHome>` (0750) owned by `jev:jev`, and `HOME=<podmanHome>` plus `XDG_RUNTIME_DIR=/run/user/<uid>` in the unit environment.
- Do not use automatic subordinate-ID allocation for Jev. The host must declare one explicit 65536-entry UID range and one explicit 65536-entry GID range with `autoSubUidGidRange = false`. Before enabling Jev, audit every existing `/etc/subuid` and `/etc/subgid` entry and the NixOS automatic map. Pin any existing automatic allocations to their current ranges, or stop and resolve the collision; never choose an overlapping range.
- Pass `--warmup 0` to `jev serve`.
- Publish only `127.0.0.1:<port>:<port>` and pass `LD_LIBRARY_PATH` for the mounted bundled libraries.
- Clear `JEV_API_KEY` inside the container; the internal endpoint is loopback-only.
- Give the service a fixed container name (`jev`) and explicit cleanup lifecycle: `ExecStart` runs the container, `ExecStop=-podman stop -t 130 --ignore jev`, `ExecStopPost=-podman rm -f --ignore jev`, and `TimeoutStopSec` longer than the stop timeout. Clean any stale container before start so a failed start, restart, or rollback does not leave a rootless container holding `127.0.0.1:8017`.

### 5.3 `hosts/llm01/configuration.nix`

- Import the Jev module and declare a dedicated `jev` system user/group (UID/GID `27004`, currently unused in this repository), with no GPU groups. Apply the exact subordinate-range stanzas produced by the preflight audit; do not invent a range.
- Set `podmanHome = "/opt/llm/jev"`, internal port `8017`, `proxyEnable = true`, `proxyPort = 8018`, and four threads.
- Add an nginx virtual host named `llm01-jev-proxy`, conditionally defined when `proxyEnable` is true, listening on `0.0.0.0:${proxyPort}` and proxying to `127.0.0.1:${port}` with upstream `Host: localhost`.
- Add nginx HTTP maps for the allowed Host list and Origin policy. Reject an unapproved Host or any non-empty Origin with HTTP 403. Keep the existing Crucible vhost unchanged.
- Add `proxyPort` to `networking.firewall.allowedTCPPorts` only when `proxyEnable` is true, keeping `8731` open for Crucible. Do not open `8017`. Preserve the existing SSH/Comin, separate `2376`/`2377`, and `9100` rules; verify required ports as a subset rather than assuming an exact evaluated list.
- Add `"jev"` to the Comin health-gate checks and use the Jev warmup setting.

### 5.4 `modules/nixos/comin.nix` and `modules/nixos/comin-health-gate.nix`

- Add `"jev"` to the health-check enum and add `jevWarmupSec` (default `1800` seconds, positive integer).
- When both the check and `services.jev.enable` are present, verify:
  - `jev.service` is active;
  - `http://127.0.0.1:${toString config.services.jev.port}/health` answers;
  - when `services.jev.proxyEnable` is true, nginx is active and `http://127.0.0.1:${toString config.services.jev.proxyPort}/health` answers through the proxy with `Host: localhost`. Build both URLs from the service options; never hardcode `8018` in the generic gate.
- On a successful generation switch, a Jev timeout uses the existing `rollback_and_suspend` path. Cleanup runs after the rollback attempt and before `comin suspend`, so a failed rollback still reaches cleanup and cannot leave Jev behind; the `failed` branch cleans before retry/suspend.
- On `COMIN_STATUS=failed`, do not roll back a half-activated switch. Stop/remove Jev, then retain the existing bounded retry/suspend behavior. A full failed-switch rollback drill is a separate operator-approved canary task, not a claimed result of this plan.

## 6. Security and failure handling

- Jev itself is never bound to a routable host address and has no API key on its loopback endpoint.
- The nginx LAN proxy is intentionally unauthenticated, matching Crucible. Its Host allowlist and rejection of non-empty Origin headers reduce browser/DNS-rebinding risk but do not authenticate LAN clients.
- No GPU device access is granted to the Jev container.
- A failed image pull, model load, Jev health check, or nginx proxy check after a successful switch causes the health gate to roll back/suspend after the configured warmup. A failed switch follows the separate retry/suspend path above.
- A failed start, stop, restart, or rollback must leave no `jev` container behind; the explicit `ExecStop`/`ExecStopPost`, pre-start cleanup, and Comin cleanup must be verified before routing clients.
- Reverting the NixOS generation restores the previous configuration without changing Crucible's model or routing.

## 7. Verification and rollout

1. Check the fixed-output artifact hashes and required archive contents (`jev`, all four model files, and OpenVINO CPU libraries).
2. Run the subordinate-ID audit before evaluating the enabled llm01 configuration. Prove that Jev's explicit ranges do not overlap any existing UID/GID range and that automatic allocations have been pinned or resolved.
3. Evaluate and build the llm01 NixOS configuration with `--no-link`; also evaluate an alternate proxy port and a `proxyEnable = false` configuration to prove the nginx, firewall, and health-gate rendering follows the options.
4. On llm01, verify the `jev` user has linger, the audited subordinate UID/GID range, runtime directory `/run/user/27004`, and ownership of `/opt/llm/jev`; verify `jev.service` and nginx are active and both loopback and proxy health endpoints answer.
5. Verify `127.0.0.1:8017` is loopback-only, `0.0.0.0:8018` is the Jev proxy listener, and firewall exposure contains the required existing ports plus `8018`, while `8017` is absent. Test that an unapproved Host and a non-empty Origin receive HTTP 403.
6. Exercise stop, restart, and a simulated failed start; confirm no `jev` container remains and port `8017` is free after each. Exercise a successful-generation health failure/rollback only with operator approval, and confirm Crucible remains reachable on `8731`. Do not claim a full Comin failed-switch rollback without a separate disposable-generation drill.
7. After an approved Comin deployment, compare `/run/current-system` with the deployed generation's `out_path`, require manager and deployer suspension flags to be false, require deployment status `done`, and require a recent `health gate OK` log entry. Active units plus status `done` alone are not sufficient.
8. Run a synthetic `/v1/systemone` request and assert `model == "jevos-v5"`, `answers.billing.type == "noul"`, numeric `answers.billing.noul` in `[0,1]`, and numeric `usage.input_tokens`; JSON syntax alone is not enough.
9. Record idle Jev CPU/RSS and first-request latency with `--warmup 0`, host memory/GTT, and Crucible KV-pool state. Compare Crucible's `serveArgs`, GTT, and KV pool against the authorized current baseline.
10. Before any pi classifier cutover, run the paired Crucible latency test with equivalent requests before, during, and after Jev. This module change does not perform that cutover.

The change will follow the repository's feature-branch/PR workflow. No commit, push, PR creation, merge, or deployment is authorized by this spec alone; each requires separate explicit operator approval.

## 8. Follow-ups

- Evaluate GPU support only as a separate design if a GPU OpenVINO plugin/model is obtained and Crucible's shared-memory competition is measured.
- Design authentication or browser-compatible Origin policy separately if browser clients are required.
- Complete the paired Crucible latency comparison before changing pi's classifier endpoint.
