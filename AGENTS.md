# NixOS Configuration Agent Guidelines

## Infrastructure Overview

### Host Inventory

Counts here name the machines in each category; the flake additionally defines
`k8s-node05` (canary worker), `wsl`, and the three `*-minimal` Raspberry Pi bootstrap
images. `ryzen7` was removed on 2026-10-03 -- the box was rebuilt as Windows.

**K3s Servers (3):**
- `k8s-server01`, `k8s-server02`, `k8s-server03` - Control plane nodes with etcd

**K3s Nodes (4):**
- `k8s-node01`, `k8s-node02`, `k8s-node03`, `k8s-node04` - Worker nodes

**Raspberry Pi Nodes (3):**
- `k8s-pi01`, `k8s-pi02`, `k8s-pi03` - ARM64 worker nodes

**Special Purpose (1):**
- `llm01` - LLM inference server (AMD Strix Halo iGPU, ROCm, halogen-flash-server)

**Standalone Cluster (1):**
- `titan` - OVH baremetal, its own single-node k3s cluster and the WireGuard hub.
  Public-facing: SSH on 13491 key-only, default-deny firewall. Not in the home
  bind zone, so `scripts/comin-approve.sh` addresses it by FQDN on a custom port.
  Its **cluster manifests are not here** -- see "Where cluster manifests live".

### Module Architecture

**NixOS Modules (`modules/nixos/`):**
| Module | Purpose |
|--------|--------|
| `base.nix` | Base NixOS configuration, system settings |
| `system-packages.nix` | Common system packages across all hosts |
| `ssh.nix` | SSH server with host key configuration (includes defaults) |
| `static-network.nix` | Static network configuration |
| `prometheus.nix` | Prometheus node exporter |
| `rsyslog.nix` | Rsyslog configuration for log forwarding |
| `openiscsi.nix` | iSCSI initiator configuration |
| `sops-base.nix` | SOPS base configuration |
| `k3s.nix` | Unified k3s module (handles both server and agent roles) |
| `k8s-network.nix` | Kubernetes network configuration |
| `comin.nix` | GitOps with Comin |
| `nix-sweep.nix` | Nix garbage collection |
| `minimal-image.nix` | Minimal image for Raspberry Pi bootstrap |
| `raspberry-pi.nix` | Raspberry Pi specific configuration |

**Home Manager Modules (`modules/home-manager/`):**
| Module | Purpose |
|--------|--------|
| `base.nix` | Entry point importing all submodules |
| `host-common.nix` | User options and base settings |
| `shell.nix` | Shell configuration (fish, zsh, starship, fzf, zoxide, git, tmux) |
| `dev-tools.nix` | Development tools |
| `pi/` | The pi coding agent, imported by `dev-tools.nix`: settings, model catalog, vendored skills, extensions, EGM personas, and the declared copy of the global `AGENTS.md` |
| `python.nix` | Python configuration |
| `k8s.nix` | Kubernetes tools |
| `coder.nix` | One coder CLI config dir per Coder server (`coder-titan` / `coder-casa`) |
| `llm.nix` | LLM-related configuration |

---

## Commands

### Configuration Management
- **Apply Config**: `nixos-rebuild switch --flake .#<hostname>`
- **Test Config (NixOS)**: `nixos-rebuild test --flake .#<hostname>`
- **Test Evaluation (macOS)**: `nix eval .#nixosConfigurations.<hostname>.config.system.build.toplevel --show-trace`
- **Format**: `nixfmt .`

### Secrets (SOPS)
- **Edit**: `sops secrets.yaml` (opens editor, encrypts on save)
- **Decrypt**: `sops -d secrets.yaml`
- **Verify Encryption**: `cat secrets.yaml` (must show `ENC[...]`)
- **Update Keys**: `sops updatekeys secrets.yaml`

---

## Code Style & Conventions

### Formatting
- Indent with **2 spaces**
- Align `=` in sets when readable
- Use `inherit (pkgs) ...` for brevity
- Prefer `let ... in` for local variables

### Modularity
- Keep `configuration.nix` minimal - only module imports and host-specific overrides
- Put host-specific variables in `vars.nix`
- Create new modules in `modules/nixos/` for reusable configurations
- Use `modules/home-manager/` for user environment modules

### Secrets
- NEVER commit plaintext secrets
- Use `config.sops.secrets."path"` for secret files
- Add trailing newline to SSH private keys

### Comments
- Explain *why*, not *what*
- Document unusual hardware quirks in `hardware-configuration.nix`

---

## Critical Safety Rules

1. **Always read** `secrets.yaml` (via `sops -d`) before adding keys
2. **Always verify** `secrets.yaml` is encrypted before committing
3. **Do not change** `system.stateVersion` unless performing full release upgrade
4. **Clean up** temporary files after operations (secrets.dec.yaml, *_host_key*)
5. **Never commit or push without explicit human permission.** A direct user request (e.g., "commit and push") counts as permission; ask if ambiguous.

---

## Creating a New Host

### Complete Checklist

1. **Create host directory structure**:
   ```bash
   mkdir -p hosts/<hostname>
   ```

2. **Create required files**:
   - `configuration.nix` - Main NixOS configuration
   - `default.nix` - Required by NixOS for host lookup
   - `hardware-configuration.nix` - Hardware scan results
   - `vars.nix` - Host-specific variables
   - `users.nix` - User accounts and SSH keys

3. **Generate SSH host keys**:
   ```bash
   ssh-keygen -t ed25519 -f <hostname>_host_key -N "" -C "<hostname>"
   ```

4. **Add to `secrets.yaml`**:
   ```yaml
   <hostname>/network_env: |
     IP_ADDRESS=192.168.0.X
     DEFAULT_GATEWAY=192.168.0.1
     DNS1=192.168.0.1
     DNS2=192.168.0.41
   
   ssh_keys/<hostname>_host_private: |
     -----BEGIN OPENSSH PRIVATE KEY-----
     ... (with trailing newline)
     -----END OPENSSH PRIVATE KEY-----
   ssh_keys/<hostname>_host_public: ssh-ed25519 ... <hostname>
   ```

5. **Add host public key to `.sops.yaml`** recipients list

6. **Add to `flake.nix`** with correct modules

7. **Track with Git**: `git add hosts/<hostname>` before evaluation

### Required Files Template

**`default.nix`** (mandatory):
```nix
{ ... }:
{
  imports = [
    ./configuration.nix
    ./hardware-configuration.nix
  ];
}
```

**`vars.nix`** (host-specific variables):
```nix
{ config, pkgs }:
{
  hostname = "<hostname>";
  ipAddress = "$IP_ADDRESS";
  defaultGateway = "$DEFAULT_GATEWAY";
  nameservers = [
    "$DNS1"
    "$DNS2"
  ];

  k3s = {
    enable = true;
    role = "server";  # or "agent"
    serverAddr = "https://<server-ip>:6443";
    tokenFile = config.sops.secrets."k3s_token".path;
    disable = [ "traefik" "servicelb" ];
  };
}
```

**Note**: Network placeholders (`$IP_ADDRESS`, etc.) are ignored during evaluation. The actual values come from the SOPS secret `secrets.yaml#<hostname>/network_env` at runtime via the `network-addresses-<interface>` service.

**`configuration.nix`** (minimal, use modules):
```nix
{ config, pkgs, lib, hostVars, ... }:
{
  imports = [
    ../../modules/nixos/base
    ../../modules/nixos/ssh
    # ... other modules
  ];

  networking.hostName = "<hostname>";
}
```

### Important Notes
- **default.nix is mandatory** - NixOS requires it for host lookup
- **vars.nix is mandatory** - Used for host-specific configuration
- **No home-manager.nix needed** - Home manager is configured globally in modules/
- **git add before evaluation** - Untracked directories cause "path does not exist" errors

---

## Lessons Learned & Troubleshooting

### SOPS & Secrets Management

**Key Location**: If decryption fails, ensure `SOPS_AGE_KEY_FILE` is set:
```bash
export SOPS_AGE_KEY_FILE=~/.config/sops/age/keys.txt
```

**Agent Decryption Limitations**: When SSH key has a passphrase, `sops updatekeys` fails non-interactively. Solution:
1. Add public keys to `.sops.yaml` manually
2. Ask user to run `sops updatekeys secrets.yaml -y` in their terminal

**Manual Workflow**:
```bash
# Decrypt
sops -d secrets.yaml > secrets.dec.yaml

# Edit secrets.dec.yaml

# Encrypt
sops -e secrets.dec.yaml > secrets.yaml

# CLEANUP - critical security step
rm secrets.dec.yaml
```

**In-place Encryption**: `sops -e -i secrets.yaml` - useful after accidental plaintext overwrite

### Onboarding a New Machine (2026-09-23, macbookpro)

Adding a laptop is **two independent steps**; the first one alone does nothing for
existing secrets:

1. **Generate + register the key** (works anywhere, no decrypt access needed):
   ```bash
   umask 077 && mkdir -p ~/.config/sops/age
   age-keygen -o ~/.config/sops/age/keys.txt   # never cat this file into a chat/log
   age-keygen -y ~/.config/sops/age/keys.txt   # recipient to paste into .sops.yaml
   ```
   Add the recipient under `key_groups[0].age` in `.sops.yaml` with a `# <machine>`
   comment so future key rotations know who is who.
2. **Re-encrypt the existing file** — `sops updatekeys secrets.yaml -y` must
   *decrypt* first, so it can only run on a machine that already holds a current
   recipient key. Editing `.sops.yaml` and pushing does **not** make the new key
   usable; until step 2 lands, `sops -d secrets.yaml` on the new machine fails with
   `Failed to get the data key ... group 0: FAILED`.

   If the new machine is the one being onboarded and no other box is handy,
   temporarily append an existing `AGE-SECRET-KEY-…` line to `keys.txt`, run
   `updatekeys`, verify `sops -d secrets.yaml | head`, then delete the borrowed
   line.

**Verify before trusting a recipient list**: `sops -d secrets.yaml >/dev/null` on
the new machine, and compare `.sops.yaml` against the file's own footer
(`sops.key_groups[].age[].recipient` in `secrets.yaml`) — a key listed in
`.sops.yaml` but missing from the footer means step 2 was never run. As of this
commit the footer still has only the 3 pre-existing recipients.

**Back up** `~/.config/sops/age/keys.txt` off-machine — losing it loses access,
and it is deliberately outside the repo.

### SOPS Chicken-and-Egg Problem

**Issue**: If you add `age.sshKeyPaths = [ "/etc/ssh/ssh_host_ed25519_key" ]` to `sops-base.nix`, SOPS will fail to decrypt because the SSH key is provisioned BY SOPS.

**Solution**: Remove `age.sshKeyPaths` from `sops-base.nix`. The age key alone is sufficient for SOPS decryption.

**Lesson learned**: During `nixos-anywhere` bootstrap, the age key is provisioned to `/var/lib/sops-nix/key.txt` before SOPS tries to decrypt secrets. Don't create circular dependencies.

### SSH Keys

**Trailing Newline Required**: SSH private keys MUST end with newline:
- **Check**: `cat -e keyfile` should show `-----END OPENSSH PRIVATE KEY-----$`
- **Fix**: Ensure secret value ends with `\n`

**Login Keys — Single Source of Truth**: `common/ssh-keys.nix` is the *only* place
javier's `openssh.authorizedKeys.keys` list is maintained. It is imported by both
`common/users.nix` (all 13 full NixOS hosts) and `modules/nixos/minimal-image.nix`
(`k8s-piXX-minimal` bootstrap images). Before 2026-09-23 the lists were duplicated
and had drifted (the `nixos@WSL-PC-Javier` key existed only in `users.nix`, so the
bootstrap images could not be reached from WSL). Do not add a key inline in a host's
`configuration.nix` or in `users.nix` — add it to `common/ssh-keys.nix`.

- **Verify after a change** (eval only, no build):
  ```bash
  nix eval --raw --impure --expr \
    'builtins.concatStringsSep "\n" (builtins.getFlake (toString ./.)).nixosConfigurations.<host>.config.users.users.javier.openssh.authorizedKeys.keys'
  ```
- **Not in this list**: the `hermes` automation account (`modules/nixos/hermes-ssh.nix`)
  has its own forced-command-restricted key, and `hosts/wsl` uses `mutableUsers = true`
  with no managed authorized keys.

### Tool Quirks

**yq Version**: Older version (3.4.3) lacks `-i` flag:
```bash
# Workaround
yq . file.yaml > file.json
jq '.key = "value"' file.json > new.json
yq -y . new.json > file.yaml
```

### llama-cpp Router Mode: Scraping `/metrics?model=` Autoloads Models (2026-09-01) — HISTORICAL

> **No longer applies to llm01.** The llama.cpp stack was removed there on
> 2026-09-30 and replaced by halogen-flash-server. Kept because the failure
> mode is a general lesson about any endpoint that can mutate server state as a
> side effect of being observed — and because the `llamacpp:*` metric names this
> incident shaped are still live: halogen emits them as a compatibility shim.

llm01 ran a single `llama-server --models-preset` (router mode). In router mode
**any endpoint that names a model autoloads it** (upstream default; `/metrics`
even requires `?model=`). The cluster Prometheus scrapes `/metrics?model=<id>`
for every preset model — once the preset's combined weights+KV exceeded the
118GB GTT budget (commit `9040d47` dual-Ornith + `6dafe6b` 160k/parallel-2),
each scrape of an evicted model force-loaded it, evicting another → permanent
unload/load churn (~35GB reads per swap, `request cancelled while waiting for
model` log flood, load average 7). With everything resident, the same scraping
is invisible — which is why it looked like "started suddenly".

Rules:
- The preset must stay fully resident: sum of weights + KV (KV ≈ layers ×
  2 × kv_heads × head_dim × total_ctx_tokens × ~1.06B for q8_0) must fit GTT
  with headroom, or scrapes/requests thrash.
- `/models` reports per-model status (`{"value":"loaded"}` object in current
  llama.cpp); only scrape models whose status is `loaded`. The nixos
  `llama-cpp-metrics` oneshot did this (in the now-deleted
  `modules/nixos/llama-cpp/agent.nix`); the cluster Prometheus
  target list must be curated by hand (k8s-casa repo).
- Per-request escape hatch: `?autoload=false` on a routed GET returns an
  error instead of loading — candidate for Prometheus scrape URLs.

### OVH Baremetal (titan) — bring-up lessons (2026-10-02)

Four traps, each of which cost real time. Full detail in `hosts/titan/README.md`.

1. **Never trust an interface name read from a rescue image.** The hardware survey
   recorded `eth0`/`eth1`; the installed system has `eno1`/`eno2`. OVH rescue images
   differ on whether predictable network naming is on, and installed NixOS always uses
   it. A wrong name is not cosmetic: `staticNetwork`, `k8sNetwork.primaryInterface` and
   `--flannel-iface` all derive from `vars.nix`, and k3s refuses to start with
   `interface eth0 does not have a correct global unicast ip`. Confirm the name in the
   installed system, not just in rescue.
2. **OVH's proactive DDoS mitigation raises an intervention when the primary IP stops
   answering ICMP, and keeps it raised while the condition holds.** A host with a broken
   network config therefore sits in intervention indefinitely, and inbound traffic is
   dropped at the edge -- which looks from outside exactly like a local firewall drop.
   ICMP and TCP timeouts are not host diagnostics on OVH. Disable proactive interventions
   during bring-up; re-enable after a few unattended deploys.
3. **`nixos-anywhere` must come from `nixpkgs`, not the GitHub flake, in a Coder
   workspace.** Any *local* build fails with `fchmodat2 ... Operation not permitted`:
   seccomp blocks the syscall Nix 2.34 uses to make store paths writable, and Nix
   retries on `ENOSYS` but not on `EPERM`. Substitution from cache.nixos.org is
   unaffected, which is why `nix build` of a fully-cached toplevel succeeds while a flake
   that must be built does not. `bootstrap_host.sh` uses `nixpkgs#nixos-anywhere`;
   override with `NIXOS_ANYWHERE=`.
4. **Secrets passed as shell arguments get mangled.** `--age-key "$(cat keys.txt)"`
   produced an empty key file and a `setupSecrets` failure that looked like a key
   mismatch. `bootstrap_host.sh` now takes `--age-key-file`, extracts exactly the
   `AGE-SECRET-KEY-` line, prints what it is shipping, and refuses to install if it is
   missing. Verify a shipped key by hash, never by printing it:
   `sha256sum` of the single key line on both ends.

Two more worth keeping handy: `switch-to-configuration` is at
`/run/current-system/bin/switch-to-configuration`, **not** `sw/bin`. And a public host
needs a console path that does not depend on SSH -- titan now has a break-glass password
(`users/javier_password_hash_titan` in `secrets/titan.yaml`) with `sudo` requiring it,
while `ssh.passwordAuthentication` stays false so the password is unreachable over the
network.

### Titan break-glass password — drift and diagnosis (2026-12-17)

A "my password stopped working" report on titan cost a long investigation because the
logs were misread. Measured facts, so the next one starts here:

- **Scope of the password.** `users/javier_password_hash_titan` in `secrets/titan.yaml`
  is deliberately **not** the fleet password (`users/javier_password_hash` in
  `secrets.yaml`) -- see `modules/nixos/sops-base.nix`, whose whole point is that titan's
  loss must not open every other machine. It is valid for the OVH IP-KVM console and for
  `sudo` on titan. Full NixOS hosts set `security.sudo.wheelNeedsPassword = true`, so `sudo`
  prompts for the host's configured password. It will **never** work at an SSH password
  prompt --
  `PasswordAuthentication = false` there is by design, not a regression.
- **PAM log interpretation.** `auth could not identify password for [javier]` is logged
  by `pam_unix_auth.c` when `pam_get_authtok` never received a password from the
  conversation (`sudo -n`, or an interrupted prompt) -- **before** shadow is read. It is
  NOT evidence of a missing hash. A missing/`!` hash and a wrong password both log only
  `authentication failure; logname=...` (Linux-PAM `passverify.c`), so syslog alone
  cannot distinguish them.
- **Test a candidate without touching the host.** Decrypt and compare locally:
  `crypt.crypt(candidate, stored_hash) == stored_hash`. This is what proved the drift:
  the password-manager entry did not match the repo hash, while the repo hash was
  unchanged since `ccb4752` and Loki showed sudo working through 2026-11-10. The host
  was healthy the whole time; the credential drifted.
- **Reset procedure** (hash is one-way; a lost password means a new hash, not recovery):
  ```sh
  python3 -c 'import crypt,getpass; print(crypt.crypt(getpass.getpass(), crypt.mksalt(crypt.METHOD_SHA512)))'
  sops set secrets/titan.yaml '["users"]["javier_password_hash_titan"]' '"<hash>"'  # value must be JSON-quoted
  ```
  PR it; comin re-provisions `/etc/shadow` on the next switch (`neededForUsers = true`
  forces the hash into user activation). Verify with a `sudo` attempt, and confirm from
  Loki: `{hostname="titan",application="sudo"} |~ "session opened"`.
- **Loki has titan's syslog** (`{hostname="titan",application="sudo"}`), and sudo session
  lines prove when the password last actually worked -- that is what bounded the drift
  window. Note every syslog line arrives **twice** (rsyslog UDP+TCP); dedupe before
  counting.

### Longhorn iSCSI Disk Medium Errors (2026-08-26)

**Observed**: During `nixos-rebuild switch` on k8s-node03 (and node02), kernel logged critical medium errors on iSCSI devices (sdy, sdz - Longhorn volumes from TrueNAS):
```
critical medium error, dev sdz, sector 0 ...
Unrecovered read error
Buffer I/O error on dev sdz, logical block 0
```

**Impact**: Likely contributed to I/O slowness during switch, exacerbating dbus-broker reload timeout. Not the direct cause of exit 4 (that was dbus-broker), but a compounding factor.

**Investigation needed**:
1. Check TrueNAS SMART status for underlying zvols/disks
2. Check TrueNAS pool health (`zpool status`)
3. Check iSCSI network path (MTU, switch ports, cables)
4. Consider Longhorn replica rebuild if data integrity at risk

**Commands for investigation**:
```bash
# On TrueNAS
smartctl -a /dev/<disk>
zpool status <pool>
iscsiadm -m session -P 3

# On NixOS nodes
iscsiadm -m session
dmesg -T | grep -iE "medium error|unrecovered read|Buffer I/O"
```

**Workaround**: The dbus-broker timeout fix (Task 3) provides headroom. If disk errors persist, consider migrating Longhorn volumes to healthy storage.

### D-Bus Broker Reload Timeout (2026-08-31, k8s-pi02)

**Observed**: `switch-to-configuration switch` exits with status 4. User session `dbus-broker.service` reload times out (`Reload operation timed out. Killing reload process.`). Comin deploy fails before health gate runs (`/var/log/comin-health-gate.log` empty). `iscsiadm -m node` clean; root cause is user dbus reload, not iSCSI.

**Recovery**: `systemctl --user restart dbus-broker.service` then redeploy (`systemctl restart comin.service` or manual `nixos-rebuild switch`). Verify with `systemctl --user status dbus-broker.service` and `readlink /run/current-system`.

---

## Kubernetes (k3s) Configuration

### Where cluster manifests live

This repo configures **machines**. Kubernetes objects do not belong in it:

| What | Repo |
|---|---|
| `titan` cluster: cert-manager + OVH DNS-01 webhook, Reflector, the `*.titan.arrieta.eu` certificate, CloudNativePG, every workload | **`../k8s-titan`** (Flux + sops) |
| Home cluster (`k8s-casa`) manifests, including the central Prometheus scrape list that watches these hosts | `k8s-casa` |
| The `techdelivery.es` cluster | `k8s-techdelivery` -- precedent for the OVH DNS-01 pattern, and nothing else for `titan` |

What stays here is the host that the cluster runs on: `modules/nixos/k3s.nix`,
`k8s-network.nix`, the firewall that fences 6443/10250 to the mesh, the etcd snapshot
flags, and the mesh that makes the home MinIO reachable from `titan`. If a task says
"the cert", "the ingress" or "the scrape" for `titan`, look in the cluster repo before
touching a `.nix`.

### Unified k3s Module

The `k3s.nix` module handles both server and agent roles. Configuration goes in `vars.nix`:

```nix
hostVars = {
  k3sOptions = {
    enable = true;
    role = "server";  # or "agent"
    serverUrl = "https://192.168.0.10:6443";  # for agents
    token = "K10...";  # for agents
    extraFlags = toString [
      "--kubelet-arg pod-max-pids=500"
    ];
  };
}
```

### Module Options
| Option | Description |
|--------|------------|
| `enable` | Enable k3s service |
| `role` | `"server"` or `"agent"` |
| `serverUrl` | Control plane URL (agents only) |
| `token` | Join token (agents only) |
| `extraFlags` | Additional k3s flags |

### Important Settings

**Kernel Parameters** (for cgroup support):
```nix
boot.kernelParams = [
  "overlay.override_cgroup=1"
  "cgroup.no_restrict=1"
];
```

**SMART Monitoring**:
```nix
services.smartd.enable = true;
```

**Firewall**: Keep disabled on Kubernetes nodes with MetalLB

---

## Raspberry Pi Configuration

### Platform Setup
```nix
{ config, pkgs, lib, ... }:
{
  imports = [
    ../../modules/nixos/raspberry-pi
  ];

  boot.kernelPackages = pkgs.linuxPackages_rpi4;
}
```

### Key Settings
- **System**: `aarch64-linux`
- **Bootloader**: `boot.loader.generic-extlinux-compatible.enable = true`
- **Kernel Params**: `8250.nr_uarts=1`, `console=ttyAMA0,115200`, `console=tty1`
- **Filesystem**: Label-based `/dev/disk/by-label/NIXOS_SD`

### SD Image Building

**Recommended approach**: Use bootstrap image + Comin

**Bootstrap image** (no SOPS dependencies):
```bash
nixos-rebuild build-image --flake .#k8s-pi01-minimal --image-variant sd-card
```

**Full image** (requires SOPS access, build on Linux):
```bash
export SOPS_AGE_KEY_FILE=~/.config/sops/age/keys.txt
nixos-rebuild build-image --flake .#k8s-pi01 --image-variant sd-card
```

### Package Slimming (2026-08)

> **Updated 2026-09 — the kernel is no longer the cost.** All three Pis now run
> `raspberryPi.kernelFlavour = "mainline"`, whose `linuxPackages_6_18` **is** on
> `cache.nixos.org`, so kernel + modules + initrd download instead of compiling
> (see item 5 under "Pi Upgrade Pitfalls"). What is still compiled on-device is the
> **~258 non-kernel derivations per Pi** — a `--dry-run` of `k8s-pi01` reports 258
> built against 1,277 fetched. The slimming below targets exactly that residue.

This section was written when the dominant cost was compiling `linuxPackages_rpi4`
natively on-device (~5h per Pi), which sat in no public aarch64 binary cache.
To keep everything else fast, the Pis exclude heavy common tooling that has no
value on a worker node:

- `systemPackages.excludePackages` (in each `hosts/k8s-piXX/configuration.nix`)
  removes `kubernetes-helm` and `tpm2-tss` from the common set. `nfs-utils` is
  deliberately kept (cluster uses NFS mounts).
- `modules/home-manager/base.nix` gates on `hostname`: `k8s-pi01..03` only import
  `host-common` + `shell`; the heavy `dev-tools`, `python`, and `k8s` home-manager
  modules (rustup, scala-cli, bun, nodejs_24, uv, k9s, …) are skipped.

### Pi Upgrade Pitfalls (learned 2026-08 — read before any Pi migration)

1. **No shared cache for our own outputs.** The kernel half of this pitfall is
   gone — the `mainline` flavour is cached upstream, so no Pi compiles a kernel any
   more. The remaining half stands: all three Pis poll the same repo via comin and
   each compiles the same ~258 non-kernel derivations locally, in parallel.
   Identical flake lock ⇒ identical store paths, so a manual
   `nix copy --from ssh-ng://<pi1> --to ssh-ng://<pi2>` of the toplevel closure
   still dedupes perfectly — but must be done **before** the slower Pis start
   building (i.e. comin stopped on them) or it's wasted. A self-hosted binary cache
   would remove this entirely; see `k8s-casa`
   `docs/superpowers/specs/2026-09-26-nix-binary-cache-attic-design.md` §17.3. It
   is deliberately out of scope there, because only a Pi can *produce* aarch64
   store paths — which means a push-capable credential on a Pi.
2. **Cancelling a running Pi build** requires killing the process tree in stages:
   `systemctl stop comin` → kill `nixos-rebuild` → kill the reparented `nix build`
   process → `pkill -9` any lingering `make -j4`/`cc1` (these run under the *nix
   daemon* sandbox and survive killing the client).
   **Afterwards clean the abandoned build sandboxes** (incident 2026-08-29,
   k8s-pi02): the surviving sandbox dirs under `/nix/var/nix/builds` are NOT
   garbage — `nix-collect-garbage` never touches them, and a killed kernel build
   can leave ~78G behind (pi02's root fs hit 96G/118G with only 9.6G in the
   actual store). Cleanup once no `nixbld`/`make`/`cc1` processes remain:
   ```bash
   ps aux | grep -E 'nixbld|cc1|make' | grep -v grep
   sudo find /nix/var/nix/builds -mindepth 1 -maxdepth 1 -exec rm -rf {} +
   df -h /
   ```
   Diagnostic shortcut: if `/nix` is huge but `/nix/store` is small, it's
   `/nix/var/nix/builds`, not garbage: `sudo du -xsh /nix/var/nix/builds`.
3. **Fresh worker switches drop the default route** mid-activation despite the
   `network-runtime` ordering fix. Keep the gateway watchdog running through every
   build + switch:
   `sudo systemd-run --unit=routewatch --collect bash -c 'while true; do /run/current-system/sw/bin/ip route replace default via 192.168.0.1 dev eth0; /run/current-system/sw/bin/sleep 10; done'`
   (stop after settle with `systemctl stop routewatch`).
4. Launch rebuilds as
   `sudo NIX_CONFIG="experimental-features = nix-command flakes" nixos-rebuild switch --flake /var/lib/comin/repository#k8s-piXX`
   (`nixos-rebuild --extra-experimental-features` flag does not exist).
5. **Kernel flavour: `raspberryPi.kernelFlavour`** (`modules/nixos/raspberry-pi.nix`).
   `vendor` (default) = `linuxPackages_rpi4`, which is in **no** aarch64 binary
   cache: every deploy recompiles it natively (~5h per Pi) and nixpkgs warns
   `linux-rpi series will be removed in a future release`. `mainline` =
   `linuxPackages_6_18`, the generic aarch64 kernel, which **is** cached, so
   kernel + modules + initrd download instead of compiling. Proven on k8s-pi01
   (2026-09): same `bcm2711-rpi-*.dtb` set and same `ethernet0 = &genet`
   device-tree alias, so the boot chain and `eth0` are unchanged; node `Ready`,
   clean dmesg, rollback entries intact. Do **not** take the warning's advice and
   move to `nixos-hardware` for this — its own rpi kernel is just as uncached,
   so it does not fix the build-time problem. **All three Pis are on `mainline`
   now** (`0daf662` put pi01 on it, `35b72c7` moved pi02 and pi03) — the
   "pi02/pi03 remain on `vendor`" note that used to sit here is out of date. See
   the module comment for the `genet` module vs `bcmgenet` driver-name trap.

---

## Services Configuration

### SSH Server
Defaults in `modules/nixos/ssh.nix`:
- `PermitRootLogin = "no"`
- `PasswordAuthentication = yes`

Override in `vars.nix` if needed:
```nix
hostVars = {
  sshOverrides = {
    services.openssh.settings.PermitRootLogin = "prohibit-password";
  };
}
```

### Prometheus Node Exporter
Enabled via `modules/nixos/prometheus.nix`, default port 9100

### Rsyslog
Use `modules/nixos/rsyslog.nix` for log forwarding:
```nix
hostVars = {
  rsyslogTarget = "192.168.0.41:514";
}
```

### ComfyUI (llm01) — wired, but NOT enabled

`comfyui-nix` is still a flake input and is still applied to llm01 three ways:
as `specialArgs`, as a `nixpkgs.overlays` entry, and as a nixos module. But
**no host ever sets `services.comfyui.enable`**, so nothing runs. The overlay is
the part with teeth — it mutates llm01's package set for a service that never
starts.

If it were ever picked up, note `rocm`, not `cuda`: llm01 is an AMD Strix Halo
iGPU box and has never held an NVIDIA card.

```nix
services.comfyui = {
  enable = true;
  gpuSupport = "rocm";
  enableManager = true;
  listenAddress = "0.0.0.0";
  openFirewall = true;
};
```

This wiring is dead weight and a candidate for removal. It was deliberately left
out of the 2026-09-30 llama.cpp cleanup because dropping a flake input plus an
overlay is its own decision, not part of that one.

---

## Coder Workspaces (llm01)

### Overview

Coder OSS runs in the Kubernetes cluster (`casa` namespace) using its built-in
provisioner. Workspaces are rootless Podman containers on `llm01` with
iSCSI-backed home directories (TrueNAS zvols) and an in-cluster Docker registry.

> **There are two Coder servers now.** This one (`https://coder.home.arrieta.eu`, v2.35.1) and
> `https://coder.titan.arrieta.eu` on the titan cluster (its own repo, `k8s-titan`). The coder CLI
> stores exactly one URL and session per config directory, so laptops and WSL get `coder-titan` /
> `coder-casa` aliases from `modules/home-manager/coder.nix` rather than a re-login on every hop.
> A client/server version mismatch there is a warning, not a failure — one CLI serves both.
>
> **So there are two home-manager attributes, and they cannot be merged.**
> `homeConfigurations.coder-workspace` is the llm01 podman workspace; `coder-workspace-titan`
> is the k8s-pod one built by `../k8s-titan/coder/templates/dev`. They differ only in
> `pi.baseUrl`: podman workspaces use `host.containers.internal` (the gateway to llm01, where
> halogen listens on :8731) and titan workspaces use `192.168.0.29` over the mesh, because
> `host.containers.internal` is a podman DNS entry and does not resolve in a pod at all. It
> has to be decided at eval time — `dev-tools.nix` merges its declared `models.json` **over**
> the existing file, so a hand-edit there is reverted by the next switch. Each template's
> `startup_script` names its own attribute; a wrong one is invisible except in
> `~/.hm-switch.log`, because a failed switch is deliberately non-fatal.

### Architecture

- **Coder server**: v2.35.1 at `https://coder.home.arrieta.eu`, backed by a
  Postgres instance (`postgres-18` database `coder`).
- **Built-in provisioner**: runs Terraform in the Coder pod. The Docker provider
  talks to `llm01`'s rootless Podman API over mTLS (`tcp://192.168.0.29:2376`).
- **Podman API**: `systemd.services.podman-api` on `llm01` (UID/GID 27003),
  mTLS with certs from `coder-podman-client-secrets`.
- **iSCSI helper**: `coder-iscsi-helper` (root service on `llm01`) handles
  privileged iSCSI operations (TrueNAS zvol create/delete, login/logout,
  mount/umount). Provisioner calls it over mTLS (`https://192.168.0.29:2377`)
  with per-workspace capabilities.
- **Workspace image**: `ghcr.io/javierarrieta/coder-workspaces-nix:<tag>` (built in the `javierarrieta/coder-workspaces` repo, includes `/etc/os-release` for the Coder agent's `clistat`).
- **Registry**: `registry.l.arrieta.eu` (nginx + Docker registry), TLS via
  Traefik. Push user `push`, pull user `coder`.

### Template

- Location: `https://github.com/javierarrieta/coder-templates` (repo `coder-templates`, template `llm01-podman`)
- `main.tf`: Coder `~>0.17`, Docker `~>3.6`, `llm01_workspace_target` provider.
- Resources: `llm01_workspace_target.workspace` (lease acquire/provision/attach),
  `docker_volume.home` (count = start_count), `docker_container` (count = start_count).
- Workspace naming: `coder-<ws>`, IQN: `iqn.2005-10.org.freenas.ctl:coder-<ws>`.

### Commands

```bash
# Login (no OIDC; API key in /tmp/coder_session_token.txt)
export CODER_URL=https://coder.home.arrieta.eu
export CODER_SESSION_TOKEN="$(cat /tmp/coder_session_token.txt)"

# Workspace lifecycle
coder create llm01-podman <name> --yes
coder start <name>
coder stop <name> --yes
coder delete <name> --yes
coder ssh <name>

# Template management
coder templates push llm01-podman   # must clear stale provider cache first

# Clear stale provisioner cache (after provider rebuild)
kubectl exec -n casa deploy/coder -- rm -rf /home/coder/.cache/coder/provisioner-2/tf/registry.l.arrieta.eu
```

### TrueNAS Helper Flow

1. **Provision**: acquire global lease → create zvol (`tank/iscsi/k8s/<ws>`) →
   create iSCSI target/extent → login → format ext4 → mount at
   `/srv/coder/workspaces/coder-<ws>` → chown to coder.
2. **Attach** (start): login → mount → chown.
3. **Detach** (stop): unmount → logout. Lease released by Terraform.
4. **Destroy** (delete): detach → delete TrueNAS target/extent/zvol.
5. **Lease**: global, one active workspace at a time. Conflicting acquire
   returns HTTP 409. Capabilities are per-workspace, passed via
   `X-Coder-Capability` header, never logged or sent to TrueNAS.

### Notes

- The helper caches lease state in memory; restart `coder-iscsi-helper` to
  clear a stuck lease.
- Workspace size: 10–200 GiB.
- The provisioner pod's Docker provider reads the read-only pull credential
  from `/run/secrets/coder-registry-pull/{username,password}` via `file()`.
- llm01's `coder` home must NOT contain a registry auth file (pulls use the
  provisioner-supplied credential).

---

## GitOps with Comin

### Configuration
```nix
services.comin = {
  enable = true;
  remotes = [
    {
      name = "origin";
      url = "git@github.com:user/infra.git";
      branches.main.name = "main";
      poller.period = 900;  # 15 minutes
    }
  ];
};
```

### Options Reference
| Option | Description |
|--------|------------|
| `enable` | Enable comin service |
| `remotes` | List of Git repositories |
| `remotes.*.url` | Repository URL |
| `remotes.*.branches.main.name` | Branch to deploy |
| `remotes.*.poller.period` | Poll interval (seconds, default 60) |
| `hostname` | Machine name (defaults to `networking.hostName`) |

### Unsticking Comin after a force-push to `main` (learned 2026-08)

Comin (and pis run an older `v0.12.0` while x86 hosts run `0.14.0`) can end up in a
loop / never deploy after an interactive rebase or `git push --force` to `main`.
The two symptoms seen:

- **Stuck on unborn `master`**: `git -C /var/lib/comin/repository branch -a` shows
  only `master` with no commits, even though fetches succeed. Comin never switches
  the local branch and never builds (pis' `0.12.0` also never logs deploys, so no
  feedback). Fix: repoint the local checkout at upstream before deploying manually:
  ```bash
  sudo git -C /var/lib/comin/repository checkout -B main origin/main
  ```
- **Stuck in a build/apply loop after a force-push**: comin evaluates the *new*
  commit but its done-path never converges. Stop it, settle the machine, then let it
  poll the new main:
  ```bash
  sudo systemctl stop comin.service
  sudo ip route replace default via 192.168.0.1 dev <iface>   # see network section
  sudo systemctl reset-failed k3s.service
  sudo systemctl start k3s.service
  sudo systemctl start comin.service
  ```
  Verify convergence with:
  ```bash
  nix-env --list-generations
  readlink /run/current-system
  ```
  `generations[0].out_path` must equal `/run/current-system`; if not, apply a
  manual deploy (below).

**Manual deploy is the reliable path.** With comin stopped, run
`sudo NIX_CONFIG="experimental-features = nix-command flakes" nixos-rebuild switch
--flake /var/lib/comin/repository#<host>` (or `--flake .#<host>` from a checkout on
the host). Do this after any force-push rather than waiting out the loop.

#### Deployer Suspension After Restart (comin issue #159)

When the health gate calls `comin suspend` and comin then restarts (which happens
when the switch changes the comin unit file), the deployer restores `isSuspended =
true` from the persisted store but the manager does **not** restore its own
`isSuspended` (it stays `false`). The deployer's `Run()` goroutine receives the
pending-generation signal but then blocks on `<-d.resumeCh` — no "deployer:
deploying generation..." log appears. `comin resume` fails because the manager
thinks it's not suspended.

**Recovery:**
```bash
# 1. Sync the manager state so resume() will accept the call
comin suspend
# 2. Now clear both the manager and deployer suspension
comin resume
# 3. The pending generation will be picked up automatically
```

**Check if affected:**
```bash
# Manager state (false after restart even if deployer is suspended)
comin status --json | jq '.is_suspended'
# Deployer state (true if suspended from store restore)
comin status --json | jq '.deployer.is_suspended'
# Health gate logs for the cause
cat /var/log/comin-health-gate.log
journalctl -u comin -n 50 --no-pager | grep "deployer: suspended because of"
```

This is a known comin bug: https://github.com/nlewo/comin/issues/159. The
`scripts/comin-approve.sh` `is_suspended()` helper checks both `.is_suspended`
and `.deployer.is_suspended` to detect this state.

### Known Network Issues (learned 2026-08 during the 26.05 migration)

Static network is applied in two layers (see `modules/nixos/static-network.nix`):
`network-addresses-<iface>.service` from the interface config, plus a runtime
gateway/DNS layer from the SOPS `network_env` secret via the `network-runtime-config`
oneshot and the `network-runtime` activation script. These are the issues hit and the
known caveats:

1. **Fresh worker switches drop the default route mid-activation.** Despite the
   `network-runtime` activation script (depends on `setupSecrets`) and the
   `network-runtime-config` service, every *fresh* worker `nixos-rebuild switch`
   still loses the default route. Servers survive (persistent `EnvironmentFile` +
   interface ordering), Pis and freshly-switched workers do not. Until fixed
   properly, run the watchdog around any build/switch:
   ```bash
    sudo systemd-run --unit=routewatch --collect bash -c 'while true; do /run/current-system/sw/bin/ip route replace default via 192.168.0.1 dev <iface>; /run/current-system/sw/bin/sleep 10; done'
   # stop after the switch settles:
   sudo systemctl stop routewatch
   ```
   If the route is already gone, re-add it and bounce k3s:
   `sudo ip route replace default via 192.168.0.1 dev <iface>` then
   `systemctl reset-failed k3s.service && systemctl start k3s.service`.

2. **`network-runtime-config` is not re-run on `switch`.** Because
   `switch-to-configuration` does not re-trigger units whose
   `WantedBy`/`OnlyBy` target (`network.target`) is already active, the oneshot only
   fires on a *fresh boot*. The `network-runtime` activation script was the
   workaround for switches — it is the correct layer but still insufficient on its
   own for workers (see above).

3. **`nixpkgs >= 26.05` parses addresses/gateways at eval time.** Placeholders like
   `$IP_ADDRESS`/`$DEFAULT_GATEWAY` can no longer be baked into
   `networking.defaultGateway`/`nameservers`; the module only sets those when the
   values are real, deferring everything to the runtime layers.

4. **open-iscsi 2.1.11 → 2.1.12 regression** (cluster-wide during the migration):
   stale `/etc/iscsi/nodes/*` records carry a `node.session.conn_reopen_log_freq`
   param that breaks `iscsiadm`, killing Longhorn engine frontends. **Since
   2026-08-26 this self-heals** (see `modules/nixos/openiscsi.nix`): `iscsid`
   preStart wipes `/etc/iscsi/nodes` + `/etc/iscsi/send_targets` only when
   `iscsiadm -m node` actually fails, and a tmpfiles rule ensures
   `/run/lock/iscsi` exists (2.1.12 expects it, upstream unit never creates
   it). The manual fix below is only needed on hosts running old code:
   `sudo iscsid stop`, `rm -rf /etc/iscsi/nodes /etc/iscsi/send_targets`,
   `sudo mkdir -p /etc/iscsi/nodes /etc/iscsi/send_targets`, `sudo iscsid start`,
   then verify `iscsiadm -m node` is clean.
5. **On the placeholder hosts, `/etc/resolv.conf` is runtime state, not
   NixOS-owned state** -- `networking.nameservers` is `mkIf`'d off while the
   values are still `$DNS1`/`$DNS2`, so nothing in `environment.etc` writes it,
   `resolvconf -u` can regenerate it to zero nameservers with exit 0, and
   `network-route-watch` is what re-asserts it every 10s. `k8s-node04` ran 17
   hours on a dead resolver this way on 2026-11-17 and nothing noticed. Which
   hosts those are, and how many, is derived in one place: the write-up below.
   Its §3 covers the other half: dhcpcd claims `flannel.1`/`cni0`/every pod veth
   because nixpkgs only ignores interfaces NixOS declares, and installs a default
   route through the pod overlay. Full write-up, measurements and rollout gates:
   `docs/superpowers/incidents/2026-11-17-k8s-node04-dead-host-resolver.md`.

### Route Watchdog Pattern (2026-08-26)

When running a route watchdog during builds/switches, use the host's configured interface from vars.nix:

```bash
# On the target host, get the interface:
INTERFACE=$(nix eval --raw .#nixosConfigurations.$(hostname).config.staticNetwork.interface)

# Run watchdog with correct interface:
sudo systemd-run --unit=routewatch --collect bash -c "
  while true; do
    /run/current-system/sw/bin/ip route replace default via 192.168.0.1 dev \$INTERFACE
    /run/current-system/sw/bin/sleep 2
  done
"
```

**Note**: Do NOT hardcode `enp3s0` or `eth0` - interfaces vary by host (node02: enp3s0, node03: enp3s0, node04: enp2s0, Pis: eth0).

#### Runaway watchdog when `sleep` is missing from PATH (incident 2026-08-27, k8s-node03)

A routewatch-style `while true; ...; sleep N; done` loop started from a *user*
session (not root) uses `/etc/profiles/per-user/<user>/bin/bash` whose HM
profile PATH has no `sleep` (coreutils not in the HM profile). `sleep` fails
instantly, the loop becomes a ~200 spawns/sec tight loop, and every stderr
line goes journald → imjournal → rsyslog → `/var/log/messages`, filling the
disk. Symptoms: `bash[NNN]: ... sleep: command not found` flood in
`/var/log/messages`, rapidly increasing PIDs, tripled duplicate lines (3
instances).

Rules:
- Always use absolute paths for BOTH commands inside watchdog loops:
  `/run/current-system/sw/bin/ip ...` AND `/run/current-system/sw/bin/sleep N`.
- Run watchdogs via `sudo systemd-run` only; never leave one behind after a
  build settles (`systemctl stop routewatch`).
- Cleanup on an affected host:
  ```bash
  sudo systemctl stop routewatch 2>/dev/null
  sudo pkill -f 'while true; do /run/current-system'   # or kill the bash PPID
  sudo journalctl --vacuum-size=500M
  sudo truncate -s 0 /var/log/messages
  ```

### Branch-Based Rollout (2026-08)

Two rings, two branches:

- **Canary ring (branch `main`, auto-deploy):** `k8s-node05` + `llm01` +
  `titan`. Every commit to `main` auto-deploys to all three
  (`deployConfirmer.mode = "auto"`), exercising the health-gate rollback path
  with a three-host blast radius. `titan` is the only canary reached over WAN —
  and the only one outside the bind zone, so the gatekeeper uses its FQDN on port
  13491.
- **Fleet ring (branch `stable`, manual-confirm):** `k8s-node01..04`,
  `k8s-server01..03`, `k8s-pi01..03` (`deployConfirmer.mode = "manual"`).
  They fetch/build automatically but pause before
  `switch-to-configuration switch` until `comin confirmation accept` runs
  on that host (local unix socket only — never from the Mac).

Promotion is a manual git merge — the human gate:
```bash
git checkout stable && git merge main && git push origin stable
```

Manual fleet order — default `COMIN_ORDER=servers-first`: `k8s-server01 ->
k8s-server02 -> k8s-server03 -> k8s-node01 -> k8s-node02 -> k8s-node03 ->
k8s-node04 -> k8s-pi01 -> k8s-pi02 -> k8s-pi03`. Control plane first, because
the fleet ring is one k3s cluster and k3s follows the Kubernetes skew policy:
servers may run newer than agents, never the reverse. Accepting a worker first
puts a newer kubelet on a cluster whose API servers are still old.

`COMIN_ORDER=risk` restores the previous least -> most critical order
(`k8s-node04 -> k8s-node03 -> k8s-node02 -> k8s-node01 -> k8s-pi01 -> k8s-pi02 ->
k8s-pi03 -> k8s-server01 -> k8s-server02 -> k8s-server03`). Use it for a change
that is risky but version-neutral, where losing a worker is cheaper than losing
a server; it is wrong for a k3s version bump.

Gatekeeper:
```bash
./scripts/comin-approve.sh
```
Run 1 waits for both canaries to converge (deploy done **and** not
suspended, node Ready where applicable) and prints "merge main -> stable".
Run it again after the merge: it verifies canaries again, then auto-accepts
the fleet in order with a `kubectl get node` wait between hosts. Aborts if
a canary (or any host) is suspended — the health gate rolled it back.

For a k3s version bump, add `EXPECT_VERSION` so each host is proved to have
actually moved rather than just reported `done` (see "deploy done is not proof
of a switch" below — a node stays Ready across a k3s restart, so the Ready wait
alone passes with the old binary still running):
```bash
EXPECT_VERSION=v1.36.4+k3s1 ./scripts/comin-approve.sh
```

Gatekeeper environment variables:

| Variable | Default | Effect |
|---|---|---|
| `COMIN_ORDER` | `servers-first` | Fleet accept order; `risk` = least -> most critical. |
| `COMIN_DOMAIN` | `casa.arrieta` | Bind-zone suffix appended to short host names. |
| `COMIN_KUBE_CONTEXT` | `casa` | Named kube context for every `kubectl` call. The script refuses to run if that context cannot reach the cluster. |
| `EXPECT_VERSION` | unset | When set, each fleet node must report this `kubeletVersion`. |
| `VERSION_TIMEOUT` | `600` | Seconds to wait per node for `EXPECT_VERSION`. |

**The gatekeeper fails closed on unreadable hosts (2026-11-07).** A host whose
`comin status --json` cannot be read -- stale host key in `known_hosts`, host
powered off, `comin` not installed -- aborts the run with the ssh reason on
stderr. It used to print "nothing pending, skipping", which is how `k8s-server03`
sat unconfirmed for five weeks after its host key was rotated in `5029fe6`. Same
rule for the cluster: `kubectl` is pointed at a **named** context instead of the
ambient `current-context`, because an empty `current-context` fell back to
`localhost:8080` and looked exactly like a node that was not Ready. A host held
back on purpose must be removed from `ORDER` for that run, not left unreachable.

The canary ring does not cover the skew constraint for the home cluster:
`k8s-node05` is a *worker* and auto-deploys off `main`, so a k3s bump lands
there before any casa server does. `sudo comin suspend` on node05 before
merging to `main`, resume it once the servers have converged.

Runner requirements (portable since 2026-08-26, macOS optional):
ssh access to all 12 hosts by `<hostname>.casa.arrieta` (bind zone;
override the suffix with `COMIN_DOMAIN`), `jq`, `kubectl` with node
read access and a context named `casa` (or `COMIN_KUBE_CONTEXT` pointing at
it). Desktop notifications only fire when `osascript` exists.

#### Hermes rollout account (`modules/nixos/hermes-ssh.nix`)

Every comin host (`cominGitOps.enable`) gets a `hermes` user for the
hermes agent to run `scripts/comin-approve.sh`. Key-only login (locked
password), authorized key wrapped with an SSH forced command
(`/etc/hermes-allowlist`, `no-pty,no-port-forwarding,...`) that allows
**exactly** `comin status --json` and `comin confirmation accept`;
everything else is logged to `/var/log/hermes-ssh.log` and rejected.
Note: comin's grpc socket (`/var/lib/comin/grpc.sock`) is chmod 0777 by
the daemon itself, so host-side access control = SSH auth + this forced
command; keep the agent's private key restricted on the runner side.

Health gate (`postDeploymentCommand`, all 12 hosts): per-host `checks`.
k3s hosts (node05 + fleet) check the default route, the k3s service, and
that `/run/current-system` matches the switched generation's `out_path`.
`llm01` checks current-system plus halogen-flash (active **and** `/health`
answering on the configured API port, with a warmup retry bounded by
`cominGitOps.healthGate.halogenWarmupSec`). Auto-heal (restore route
from the SOPS `network_env` / restart k3s) and on persistent failure roll back
the comin profile (`/nix/var/nix/profiles/system-profiles/comin`, NOT
`nixos-rebuild --rollback`) and suspend comin — on k3s hosts only (llm01 checks
only current-system+halogen-flash, so its failed-branch heal is a no-op). On
`COMIN_STATUS=failed` it heals (route from SOPS `network_env`, k3s reset/start),
then retries the generation once (`comin deployment submit-latest`, bounded by
the flag file `/var/lib/comin-health-gate/failed-retry-pending`); it suspends
comin only if the retry fails again. Note: after a rollback
`deployer.deployment.status` stays `"done"` — the approve script detects
rollback via `is_suspended`, not status.

Metric: `comin_pending_confirmation` is written to
`/var/lib/node-exporter/textfiles/comin.prom` every 60s and scraped by the
cluster Prometheus via the DS node_exporter textfile mount.

#### Partial-Switch + GC Dangling Binaries (incident 2026-08-26, k8s-node05)

A switch that dies mid-activation leaves the system in a split state: home-manager
files are already updated (fish config sourced atuin hooks), but `/run/current-system`
never advances. The health gate then rolls back to the old generation, and the next
nix-sweep GC deletes the discarded generation's closure — so the *new* config now
references binaries that no longer exist (`which atuin` → not found on every prompt,
`ls` alias to eza broken). Recovery: fix the switch blocker (here: stale iscsi node
db + missing `/run/lock/iscsi`), manual deploy, verify `readlink /run/current-system`.

Hardening added 2026-08-26:

- `modules/nixos/openiscsi.nix`: iscsid `preStart` self-heals an unreadable node db
  (wipes `/etc/iscsi/nodes` + `send_targets` only when `iscsiadm -m node` fails) and
  creates `/run/lock/iscsi`; tmpfiles rule covers early boots. Removes the abort
  trigger at its source.
- `modules/nixos/comin-health-gate.nix`: new `iscsi` check (default-on for k3s hosts,
  no-op without `openiscsi.enable`) — heals once, rolls back if still broken.
- Lesson: any failed switch must be followed by a redeploy **before** nix-sweep's GC
  runs, or expect dangling binaries in per-user/HM profiles.

#### Health-gate ENOENT after GC (incident 2026-08-29, fleet ring)

**Symptom**: deploys report `done` and the switch completes, but comin logs
`post deployment command [/nix/store/<hash>-comin-health-gate] failed fork/exec ... no
such file or directory`. The health gate silently stops running — no route/k3s checks,
no rollback protection. The referenced store path exists nowhere (not even as .drv).
Hit on k8s-node02/03/04 + server03 on 2026-08-29; canaries (node05, llm01) were spared
only because their daemons had restarted recently.

**Root cause**: comin's deployer caches `postDeploymentCommand` as a literal store path
in the daemon's `comin.yaml` **at daemon startup**. Each generation's yaml embeds its
own copy of the gate; comin keeps only the last 3 deployment profiles, so once the
daemon's source generation is evicted, nix-sweep's GC deletes that gate copy and the
daemon keeps exec-ing the dead path until it happens to be restarted.

**Fix** (commit 2026-08-29): `comin-health-gate.nix` installs the gate into the system
environment and sets `services.comin.postDeploymentCommand = "/run/current-system/sw/bin/comin-health-gate"`
— a constant path, GC-protected by the system profile, always resolving to the
*current* generation's gate regardless of daemon age.

**Detection**: `journalctl -u comin | grep "no such file or directory"` and check
`/var/log/comin-health-gate.log` for recent `health gate OK` entries — a deploy without
one means the gate did not run.

#### comin-approve.sh "deploy done" is not proof of a switch (2026-08-29)

The gatekeeper's convergence check reads comin's `deployment.status == done`, which
also reports true for the *previous* deployment when the deployer stalls. After any
rollout, verify per host that `/run/current-system` actually advanced to the new
generation's `out_path` (from `comin status --json`, builder section) — or at minimum
that a new unit introduced by the deploy is present. Also seen 2026-08-29 on
k8s-node05: a built generation sat undeployed with `generation_to_deploy: null` and no
suspension; neither `comin suspend`+`resume` nor waiting fixed it —
`sudo systemctl restart comin` re-triggered the evaluation and the switch landed
within ~1 min. Use that as the recovery for a stalled deployer.

#### TODO features (not yet implemented)
- [ ] Alert rule `comin_pending_confirmation > 0` — blocked on enabling Alertmanager.
- [ ] Pi closure-copy: after package trims, build once on pi01 then
      `nix-copy-closure --to k8s-pi02 / --to k8s-pi03` (kernel drv
      unaffected by trims; pi01 kernel build currently running in
      background).
- [ ] Reboot watchdog (`modules/nixos/comin-reboot.nix` on k8s-server01):
      drain -> reboot -> uncordon per host when
      `/run/current-system/kernel` != `/run/booted-system/kernel`;
      skip servers, llm01 notify-only.
- [ ] Migrate remaining hosts to 26.05: pi02 -> pi03; final sweep.
- [ ] Replace the hardcoded `comin.devices` target list in
      `k8s-casa/apply/50-apps/monitoring/prom-scrapes.yaml` with k8s
      autodiscovery (`kubernetesSDConfigs.role: node`, relabel
      `__meta_kubernetes_node_address_InternalIP` -> `$IP:4243`, plus
      `instance`/`node`/`hostname` labels). Covers all cluster nodes
      automatically; non-node hosts (llm01, esphome) stay as a small
      static list.

---

## Host Management

### Renaming a Host
1. Update `flake.nix`: `nixosConfigurations.oldname` → `nixosConfigurations.newname`
2. Rename host directory: `mv hosts/oldname hosts/newname`
3. Update `networking.hostName` in `configuration.nix`
4. Update secrets keys if needed
5. Update `.sops.yaml` recipients if SSH key changes

### Common Operations

**List all hosts**:
```bash
nix flake show | grep nixosConfigurations
```

**Evaluate specific host**:
```bash
nix eval .#nixosConfigurations.<hostname>.config.system.build.toplevel --show-trace
```

**Build without activating**:
```bash
nixos-rebuild build --flake .#<hostname>
```

---

## Architecture Decisions

### Why Unified k3s Module?
- Single source of truth for k3s configuration
- Reduces duplication between server/agent configs
- Easier to maintain and update
- Configuration driven by `vars.nix` per host

### Why vars.nix Pattern?
- Clear separation of module logic vs host configuration
- Easier to compare hosts
- Reduces duplication in `configuration.nix`
- Follows DRY principle

### Network Configuration with SOPS

**Important**: Network configuration uses a placeholder pattern that is replaced at runtime via SOPS:

1. `vars.nix` contains placeholders like `"$IP_ADDRESS"`, `"$DEFAULT_GATEWAY"`, `"$DNS1"`, `"$DNS2"`
2. Sops provisions `secrets.yaml#<hostname>/network_env` to `/run/secrets/<hostname>/network_env`
3. `k8s-network.nix` (line 30) sets `EnvironmentFile` for the `network-addresses-<interface>` systemd service to that sops secret path
4. The service script reads `$IP_ADDRESS` from the environment and applies it to the network interface

**This means**:
- Placeholders in `vars.nix` are **ignored** for actual network configuration
- The actual IP comes from the SOPS secret at runtime
- Each host must have a `secrets.yaml#<hostname>/network_env` entry with the correct values

**Example `secrets.yaml` entry**:
```yaml
k8s-server03:
    network_env: |
        IP_ADDRESS=192.168.0.13
        DEFAULT_GATEWAY=192.168.0.1
        DNS1=192.168.0.1
        DNS2=192.168.0.41
```

### Why No Host-Level home-manager.nix?
- Home manager configuration is generic across hosts
- Per-user customization via `modules/home-manager/`
- Reduces maintenance burden
- Consistent user experience across infrastructure

---

## Quick Reference

### File Locations
| Purpose | Location |
|---------|----------|
| NixOS Modules | `modules/nixos/` |
| Home Manager Modules | `modules/home-manager/` |
| Host Configurations | `hosts/<hostname>/` |
| User Definitions | `common/users.nix` |
| Secrets | `secrets.yaml` |
| SOPS Config | `.sops.yaml` |

### Common Commands
```bash
# Apply configuration
sudo nixos-rebuild switch --flake .#<hostname>

# Test evaluation
nix eval .#nixosConfigurations.<hostname>.config.system.build.toplevel --show-trace

# Format code
nixfmt .

# Decrypt secrets
sops -d secrets.yaml

# List hosts
nix flake show | grep nixosConfigurations
```

## Safety Reminder (added after incident)
Never commit or push without explicit user confirmation (e.g., direct 'commit and push'). Ask if ambiguous.

## Branch Policy: `main` is PR-only

`main` is the canary branch — every commit to it auto-deploys to `k8s-node05`
and `llm01` (see *Branch-Based Rollout*). Because of that blast radius, **no
change lands on `main` by direct push**. Everything goes through a pull request.

This **is** enforced — by a GitHub **ruleset** named `default` (id 14106538,
`enforcement: active`, `bypass_actors: []`, so it binds admins too).
Verified 2026-09-26:

```bash
gh api repos/javierarrieta/nixos-configurations/rules/branches/main
```

Note this is a **ruleset**, not legacy branch protection: the older
`GET /branches/main/protection` returns `404` even though `main` *is*
protected. Check the rulesets endpoint, not the protection endpoint.

| Rule | Effect on `main` |
|---|---|
| `pull_request` | a PR is required before merging |
| `non_fast_forward` | force-push is rejected |
| `deletion` | `main` cannot be deleted |
| `required_linear_history` | **merge commits disabled** — squash or rebase only |

Rules for agents:

- **Never** `git push origin main` — not plain, not `--force`, not
  `--force-with-lease`.
- Work on a feature branch branched from `main`, then open a PR against `main`:
  ```bash
  git checkout -b feat/<topic> main
  # ... commit ...
  git push origin feat/<topic>
  gh pr create --base main --head feat/<topic>
  ```
- Merge with `gh pr merge --squash` or `gh pr merge --rebase`. A plain
  `gh pr merge` (merge commit) is **blocked** by `required_linear_history`.
  Do not merge locally and push either — that bypasses the PR record.
- Force-pushing to update an **open feature branch** is fine and expected
  (e.g. amending after review). The restriction is on `main` itself.
- **Check the PR is still open before pushing to its branch.** This bit twice on
  2026-10-03: a follow-up commit was pushed to a branch whose PR had already been
  squash-merged, so the fix sat on a dead branch while `main` kept the bug — and
  nothing complained. Before any push to a PR branch:
  ```bash
  gh pr view <n> --json state,mergedAt --jq '.state'   # must be OPEN
  ```
  If it is `MERGED`, branch a fresh PR off `origin/main` and cherry-pick. Note that
  after a squash merge `git log origin/main..<branch>` still lists the original
  commits as unmerged even though their content is in `main` — verify **content**
  (`git show origin/main:<file> | grep ...`), not commit reachability.
- Branch off `main`, not off another open feature branch — otherwise the PR
  inherits that branch's commits and looks like it contains unrelated work.
- `stable` is promoted from `main` by a human merge. Agents do not push
  `stable` either.

> **The gate is a record, not a review.** The `pull_request` rule is
> configured with `required_approving_review_count: 0`,
> `require_code_owner_review: false` and `require_last_push_approval: false`
> — the author can open a PR and merge it immediately with no reviewer and
> no thread resolution. It guarantees every change reaching the canary ring
> has a PR trail; it does **not** guarantee anyone else looked at it. The
> only extra gate is `require_extra_approval_for_unattributed_changes: true`
> (changes not attributable to a GitHub identity). To get real review,
> raise `required_approving_review_count` in ruleset 14106538.
