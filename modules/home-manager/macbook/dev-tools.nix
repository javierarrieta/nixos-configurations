{
  config,
  pkgs,
  unstablePkgs,
  pkgsUnfree,
  unstablePkgsUnfree,
  codex-cli-nix,
  ...
}:

{
  home.packages = with pkgs; [
    # macOS ships no `timeout`; nixpkgs coreutils provides it (verified
    # 9.11 -- the flake's pin -- on aarch64-darwin: bin/timeout present).
    coreutils

    nvtopPackages.apple
    # Disabled: mactop's Nix build currently fails its integration test because
    # the test tries to create /homeless-shelter, which is read-only in the sandbox.
    # mactop

    nodejs_24

    codex-cli-nix.packages.${pkgs.stdenv.hostPlatform.system}.default
  ];
}
