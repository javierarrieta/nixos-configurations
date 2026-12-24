# LLM01 Bootstrap Guide

## Prerequisites

- NixOS Live ISO (booted on the target machine)
- Network connectivity to your Git repository
- Your flake repository URL
- Access to your SOPS age key for secrets decryption

## Quick Bootstrap with Nix Anywhere

This is the fastest way to bootstrap your NixOS configuration:

```bash
# 1. Boot the NixOS Live ISO

# 2. Connect to network (if not already connected)
nmcli

# 3. Write the luks key to /tmp/disko-password in the target machine

# 4. Create a local file with your bootstrap age private key in a _deployment_ folder that we will use with `nix-anywhere`, using that folder as root of the overlay in the filesystem, ie `<deploy_dir>/var/lib/sops-nix`
mkdir -p <deploy_dir>/var/lib/sops-nix
cat > <deploy_dir>/var/lib/sops-nix/sops-key.txt << 'EOF'
AGE-PRIVATE-KEY-HERE
EOF

# 5. Run nix-anywhere with the bootstrap key
nix --extra-experimental-features "nix-command flakes" run github:nix-community/nixos-anywhere -- --flake .#llm01 --target-host nixos@<ip_addr> --build-on-remote --extra-files <deployment_dir>

# 6. Clean up local key file
rm sops-key.txt
```

**Important**: The bootstrap age key is placed at `/var/lib/sops-nix/key.txt` during installation to resolve the circular dependency where sops-nix needs SSH host keys (which are secrets) to decrypt secrets. After first boot, the system uses its own SSH host key.

## Manual Bootstrap

If you prefer manual control:

**Critical**: SOPS has a circular dependency during installation - it needs SSH host keys (which are encrypted secrets) to decrypt secrets. You must create the age key file on the mounted filesystem before running nixos-install.

```bash
# 1. Copy the LUKS password to a file on the target machine
echo "YOUR_LUKS_PASSWORD" > /tmp/disko-password

# 2. Copy the bootstrap age private key to a file
echo "AGE-PRIVATE-KEY-HERE" > /tmp/age-key

# 3. Enable flakes
mkdir -p ~/.config/nix && \
echo "experimental-features = nix-command flakes" >> ~/.config/nix/nix.conf

# 4. Clone your repository
git clone https://github.com/javierarrieta/nixos-configurations.git $HOME/nixos-configurations && \
cd $HOME/nixos-configurations

# 5. Mount your filesystem (if using disko, it will be at /mnt)
# If using disko: sudo disko --mode mount --flake .#llm01

# 6. CRITICAL: Create age key file on the mounted filesystem
mkdir -p /mnt/var/lib/sops-nix
cp /tmp/age-key /mnt/var/lib/sops-nix/key.txt
chmod 600 /mnt/var/lib/sops-nix/key.txt

# 7. Install NixOS
sudo nixos-install --flake .#llm01

# 8. Reboot and clean up temporary files
sudo reboot

# After first boot, you can remove the bootstrap key:
sudo rm /var/lib/sops-nix/key.txt
```

**Why this is necessary**: The configuration stores SSH host keys as SOPS secrets (`ssh_keys/llm01_host_private` and `ssh_keys/llm01_host_public`). During `nixos-install`, sops-nix needs to decrypt these secrets to place them at `/etc/ssh/ssh_host_ed25519_key`. However, sops-nix also needs either:
- The age key file at `/var/lib/sops-nix/key.txt`, OR
- SSH host keys to use for decryption (but these don't exist yet!)

By placing the bootstrap age key directly on the mounted filesystem before installation, we break this circular dependency. After first boot, the system uses its own SSH host key for decryption.

## Important Notes

- **Disk Setup**: This configuration uses disko for automated disk partitioning with two encrypted partitions:
  - `disk0-root` - mounted at `/` (root filesystem, 120GB)
  - `disk0-llm` - mounted at `/opt/llm` (LLM models, remaining space)
- **TPM2 Auto-unlock**: Both LUKS partitions are configured for TPM2 auto-unlock (`crypttabExtraOpts = [ "tpm2-device=auto" ]`). You must enroll the LUKS key in TPM2 after installation for automatic unlocking on boot.
- **Secrets**: SOPS secrets are encrypted. Make sure your age key is available when running sops-nix.
- **Hardware**: The configuration includes AMD GPU optimizations and ROCm support.

## After Installation

1. Reboot: `sudo reboot`
2. Enroll LUKS passwords in TPM2 for automatic unlocking:
   ```bash
   # For root partition (/)
   sudo systemd-cryptenroll --tpm2-device=auto /dev/disk/by-partlabel/disk-disk0-luks-root

   # For LLM partition (/opt/llm)
   sudo systemd-cryptenroll --tpm2-device=auto /dev/disk/by-partlabel/disk-disk0-luks-llm
   ```
3. Remove the bootstrap age key (if using manual bootstrap):
   ```bash
   sudo rm /var/lib/sops-nix/key.txt
   ```
 4. The system will use persistent SSH host keys from secrets
 5. WireGuard and other services will start automatically
 6. halogen-flash-server is reachable on its configured API port

> **Note:** ComfyUI is referenced in `flake.nix` — input, overlay and nixos
> module — but is **not enabled**: nothing anywhere sets `services.comfyui.enable`.
> That is dead wiring awaiting a decision, not a stopped service. Open WebUI is
> likewise absent.

## Troubleshooting

### Nix Anywhere fails with "flake not found"
- Verify your repository URL is correct
- Check that `llm01` exists in the flake's `nixosConfigurations`
- Test evaluation locally: `nix eval .#nixosConfigurations.llm01.config.system.build.toplevel`

### SOPS decryption errors during installation

**Error**: `cannot read keyfile '/var/lib/sops-nix/key.txt': no such file or directory` or `Cannot read ssh key '/etc/ssh/ssh_host_ed25519_key': no such file or directory`

**Solution**: This is a circular dependency - sops-nix needs SSH host keys (which are secrets) to decrypt secrets. You must create the age key file on the mounted filesystem:

```bash
# If using nix-anywhere:
nix-anywhere --extra-files sops-key.txt:/var/lib/sops-nix/key.txt ...

# If installing manually:
mkdir -p /mnt/var/lib/sops-nix
cp /tmp/age-key /mnt/var/lib/sops-nix/key.txt
chmod 600 /mnt/var/lib/sops-nix/key.txt
sudo nixos-install --flake .#llm01
```

**Other SOPS issues**:
- Ensure your age key matches the one used to encrypt secrets (check `.sops.yaml`)
- The bootstrap age key is: `age1rlvgte0l7225vqdusvkzmdqmsyfd3u255rfy7ku93xx99k4vldsqhxnyxx`

### Disk partitioning issues
- Review `./hosts/llm01/disko.nix` before running
- Use `sudo nixos-install --flake .#llm01 --dry-run` to preview changes

### TPM2 auto-unlock not working

**Symptoms**: System prompts for LUKS password on boot despite TPM2 being configured.

**Solution**: You must enroll the LUKS key in TPM2 after installation:

```bash
# Check if TPM2 is available
systemd-cryptenroll --tpm2-device=list

# Enroll root partition
sudo systemd-cryptenroll --tpm2-device=auto /dev/mapper/disk0-root

# Enroll LLM partition
sudo systemd-cryptenroll --tpm2-device=auto /dev/mapper/disk0-llm

# Verify enrollment
sudo systemd-cryptenroll /dev/mapper/disk0-root
sudo systemd-cryptenroll /dev/mapper/disk0-llm
```

**Note**: TPM2 auto-unlock requires the same hardware and firmware configuration as when the key was enrolled. Changing hardware or firmware updates may require re-enrollment.

## Serving Stack

`crucible` (`services.crucible` in `configuration.nix`, from the
`crucible-strix-halo-flake` module) is the inference server on this host. It
runs profile `nemochonk` (Mistral 5 Nano) on the Strix Halo iGPU with pinned
weights and a digest-pinned container image. Crucible binds loopback
`127.0.0.1:8790`; an nginx reverse proxy listens on `0.0.0.0:8731` (the legacy
client port), rewrites `Host` to `localhost` for crucible's DNS-rebind guard,
and streams SSE without buffering. Clients keep using port `8731`.

`halogen-flash-server` (`services.halogenFlash`) is **disabled and kept wired**
(flake input, module import, config and weights on disk) as the one-revert
rollback path. Reverting the generation restores halogen; the two stacks are
mutually exclusive at eval time because they share the host's iGPU/GTT pool.

`llama.cpp` was removed on 2026-09-30 (`modules/nixos/llama-cpp/`, old metrics,
flake input and health-gate check). It is not coming back; the remaining
`llamacpp:*` cluster-side metrics were halogen's compatibility shim and stop
updating while halogen is disabled. Crucible publishes its weight-sync state as
`crucible_weights_*` through the node-exporter textfile collector; cleaning the
retired halogen/Llama.cpp scrape entries in `k8s-casa` is a separate follow-up.

### Model IDs and profile switches

`modelName = "halogen-current"` is the stable client-facing ID. pi, the coder
workspace providers, and the titan forward-auth route all send it. Crucible
serves that base ID (and its mode suffixes), plus the family alias `nemochonk`
and the compatibility alias `crucible`.

**Known compatibility caveat:** crucible rejects unknown model IDs with HTTP
`404 model_not_found`, whereas halogen answered arbitrary unknown names and
also accepted its old canonical IDs such as `halogen-qwen4-35b-a3b`. Those old
canonical IDs are not aliases after this cutover. Every client must therefore
send `halogen-current`; pi and its public provider already do. Out-of-repo
clients and settings (Sure, the rspamd GPT filter, Open WebUI, Investing Agent,
Hermes, and anything else holding a model ID) must be checked against this
before switching profiles or rolling back.

`modelProfile` selects the loaded model; changing it does not require client
changes while `modelName` stays `halogen-current`. Before changing the profile,
confirm every client sends `halogen-current` and verify `/v1/models` and
`/health` after the deploy.
