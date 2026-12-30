{
  imports = [
    ../../../modules/home-manager/base.nix
    ../../../modules/home-manager/vibe
  ];

  home.stateVersion = "25.11";

  home.sessionVariables = {
    NIX_CONFIG = "experimental-features = nix-command flakes";
  };
}
