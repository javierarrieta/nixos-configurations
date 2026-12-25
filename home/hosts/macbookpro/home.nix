# MacBook Pro host: mirrors the macbookair host (same modules and settings).
# Kept as a separate host directory so the two laptops can diverge without
# one silently changing the other; userOptions.nix carries the per-machine
# identity (user, home, git identity).
{
  config,
  pkgs,
  unstablePkgs,
  pkgsUnfree,
  unstablePkgsUnfree,
  lib,
  userOptions,
  hostname,
  ...
}:
let
  pythonVersion = lib.replaceStrings [ "." ] [ "" ] userOptions.pythonVersion;
in
{
  imports = [
    ../../../modules/home-manager/base.nix
    ../../../modules/home-manager/editors.nix
    ../../../modules/home-manager/term.nix
    ../../../modules/home-manager/media.nix
    ../../../modules/home-manager/macbook/dev-tools.nix
    ../../../modules/home-manager/local-llm.nix
    ../../../modules/home-manager/local-neutrino.nix
    ../../../modules/home-manager/nix-gc.nix
    ../../../modules/home-manager/kube-segregation.nix
  ];

  _module.args.localModels = import ./local-models.nix;

  # Read-only-by-default kubeconfig; admin via `kadm` (~/.kube/admin.yaml).
  # Defaults match the k8s-casa split done on this machine.
  kubeSegregation.enable = true;

  # coder-titan / coder-casa: one CLI config dir per Coder server, so switching
  # servers is not a re-login. Defaults carry both URLs.
  coderProfiles.enable = true;

  home.stateVersion = "25.05";

  home.sessionVariables = {
    SOPS_AGE_KEY_FILE = "${userOptions.userHome}/.config/sops/age/keys.txt";
  };

  # omlx's CLI shim (`omlx`, `omlx-cluster-python`) lives in ~/.omlx/bin, and the
  # oMLX app puts it on PATH by editing shell rc files itself. That is incompatible
  # with this repo: HM renders ~/.zshrc as a symlink into the store, and omlx's
  # write replaced it with a plain file (measured 2026-11-28 21:41). A plain file
  # where HM wants a link makes every later switch die in `checkLinkTargets` with
  # "Existing file '~/.zshrc' would be clobbered", and because HM repoints the
  # profile *before* activating, that abort is what leaves the running shell with a
  # ~/.nix-profile/bin holding one entry -- the atuin/starship "Unknown command" on
  # every prompt. `home-manager switch -b <suffix>` (what `hm-apply` passes) moves
  # the file aside, but the conflict came back on every omlx CLI reinstall.
  #
  # Three pieces, both host-local because omlx only runs on the MacBooks.
  #
  # 1. The PATH entry, declared properly, for every shell HM renders a session env
  #    for (zsh, fish -- programs.bash is never enabled on this host, so no
  #    .bashrc is rendered and bash is not in that set). Fish never got it from
  #    omlx at all -- the app's own list of files to patch is .zshrc, .zprofile,
  #    .zshenv, .bashrc, .bash_profile and .profile (read out of
  #    /Applications/oMLX.app/Contents/MacOS/oMLX with `strings`), no fish config.
  home.sessionPath = [ "${userOptions.userHome}/.omlx/bin" ];

  # 2. omlx's own marker block, verbatim, so its "did I already do this?" check
  #    finds the markers and leaves the symlink alone. The block is a no-op here --
  #    the `case` guard sees ~/.omlx/bin already on PATH from (1) and skips -- it
  #    exists only to be grepped. Reproduced byte-for-byte from the same binary
  #    strings read, including the `oMLX:` prefix and the two-space indent.
  #
  #    mkBefore is load-bearing, not style: the shared initContent in
  #    modules/home-manager/shell.nix ends with `exec fish -l`, so anything merged
  #    after it is unreachable. `programs.zsh.initContent` is types.lines, which is
  #    why ordering works on it at all rather than erroring as a duplicate str.
  programs.zsh.initContent = lib.mkBefore ''
    # oMLX: CLI shim path begin
    case ":$PATH:" in
      *":$HOME/.omlx/bin:"*) ;;
      *) export PATH="$HOME/.omlx/bin:$PATH" ;;
    esac
    # oMLX: CLI shim path end
  '';

  # 3. The same marker block in .zshenv. omlx's patch list covers .zshenv as well,
  #    and .zshenv is an HM symlink into the store in this config -- the same
  #    clobbering the initContent block above silences for .zshrc would recur
  #    there on the next omlx CLI reinstall. envExtra is appended to the .zshenv
  #    text (after the session-vars source) and carries no ordering constraint
  #    like initContent does -- .zshenv has no `exec fish` to cross. The case
  #    guard makes it a no-op there too, since hm-session-vars.sh already put
  #    ~/.omlx/bin on PATH.
  programs.zsh.envExtra = ''
    # oMLX: CLI shim path begin
    case ":$PATH:" in
      *":$HOME/.omlx/bin:"*) ;;
      *) export PATH="$HOME/.omlx/bin:$PATH" ;;
    esac
    # oMLX: CLI shim path end
  '';

  programs.fish.shellAliases = {
    "sshk" = "ssh-add -D && ssh-add -t 18h";
  };

  home.packages = [
    pkgs.nmap
    pkgs.opam
    pkgs.gemini-cli
    pkgs."python${pythonVersion}Packages".wakeonlan
    pkgs.minio-client
    pkgs.wp-cli

    # Blender from nixpkgs (5.2.3), not a hand-downloaded .dmg, so it upgrades
    # with the flake lock like everything else here. Taken from nixos-unstable on
    # purpose: nixpkgs lists aarch64-darwin as supported on both branches, but
    # cache.nixos.org only has NARs for the unstable one -- `nix build --dry-run`
    # for pkgs.blender (5.1.1) reports blender and manifold as local builds on
    # top of 271 fetches, while unstablePkgs.blender is fully substituted.
    # Installed on this host only -- modules/home-manager/media.nix is shared with
    # macbookair, which does not want a 3D suite.
    unstablePkgs.blender

    # Recursive's local Flint inference CLI (see pkgs/rec/default.nix). The
    # package is only the CLI; the ~30 GB model is fetched on the first
    # `rec pull` / `rec serve` into ~/.local/share/rec, and `rec doctor` refuses
    # to run on anything below an M4 Pro / M5 Pro / M5 Max with 48 GB unified
    # memory, so installing it here costs nothing until it is actually used.
    # `rec launch pi` / `rec launch opencode` also want node + npm, which
    # modules/home-manager/macbook/dev-tools.nix provides via nodejs_24 (the
    # docs name Node 22). Quoted because `rec` is a reserved word in Nix.
    # Neither `rec uninstall` nor `rec update` is safe on a packaged install --
    # both assume upstream's ~/.local/share/rec/releases layout -- so bump the
    # version in pkgs/rec/default.nix. `rec doctor` passes from the store path
    # (macbookpro, 2026-10-27); `rec pull` is the step still untested there.
    pkgs."rec"

    unstablePkgs.opencode
  ];
}
