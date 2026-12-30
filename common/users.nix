{
  config,
  lib,
  pkgs,
  unstablePkgs,
  pkgsUnfree,
  unstablePkgsUnfree,
  herdrPkg,
  piPkg,
  agentSkills,
  ...
}:

{
  programs.zsh.enable = true;

  home-manager = {
    backupFileExtension = "orig";
    useGlobalPkgs = true;
    useUserPackages = true;
    extraSpecialArgs = {
      inherit unstablePkgs pkgsUnfree unstablePkgsUnfree;
      # base.nix -> dev-tools.nix expects these; home-manager modules get
      # their args from here, not from the NixOS specialArgs, so they have to
      # be re-exported explicitly.
      inherit herdrPkg piPkg agentSkills;
      hostname = config.networking.hostName;
      userOptions = {
        username = "javier";
        userHome = "/home/javier";
        codeDir = "/home/javier/code";
        gitName = "Javier Arrieta";
        gitEmail = "javier@techdelivery.es";
        gitDefaultBranch = "main";
        githubUser = "javierarrieta";
        pythonVersion = "3.13";
        homeManagerConfigDir = "/home/javier/code/nixos-configurations";
      };
    };
    users.javier = {
      imports = [
        ../modules/home-manager/base.nix
      ];
      home.stateVersion = "25.11";
    };
  };

  users.mutableUsers = false;
  users.users.javier = {
    isNormalUser = true;
    # On a key-only host (titan) there is no password to provision: turning off
    # sopsBase.javierPasswordHash drops the sops secret and locks the account instead,
    # so /etc/shadow holds "!" and password auth has nothing to succeed against even if
    # PasswordAuthentication were ever flipped back on.
    hashedPasswordFile =
      lib.mkIf config.sopsBase.javierPasswordHash
        config.sops.secrets.${config.sopsBase.javierPasswordSecret}.path;
    hashedPassword = lib.mkIf (!config.sopsBase.javierPasswordHash) "!";
    extraGroups = [
      "wheel"
      "networkmanager"
      "render"
      "video"
    ];
    shell = pkgs.zsh;
    # Single source of truth shared with the Pi bootstrap images; see the header there.
    openssh.authorizedKeys.keys = import ./ssh-keys.nix;
  };

  security.sudo.wheelNeedsPassword = true;

  systemd.tmpfiles.rules = [
    "d /home/javier/.ssh 0700 javier javier -"
    "d /home/javier/.ssh/agent 0700 javier javier -"
  ];

  system.activationScripts.postActivation = ''
    # sops provisions /home/javier/.ssh as root; re-chown to javier on every switch so agent-forwarding socket can be created without reboot
    # NB: resolve the group dynamically — llm01's live group db has drifted
    # (javier's primary group there is `users`, gid 100; group `javier` absent)
    mkdir -p /home/javier/.ssh /home/javier/.ssh/agent
    chmod 0700 /home/javier/.ssh /home/javier/.ssh/agent
    chown javier:"$(id -gn javier 2>/dev/null || echo users)" /home/javier/.ssh /home/javier/.ssh/agent
  '';

  systemd.services.javier-ssh-agent-fix = {
    description = "Ensure /home/javier/.ssh owned by javier after sops provisions secrets";
    after = [ "sops-nix.service" ];
    wantedBy = [ "multi-user.target" ];
    serviceConfig = {
      Type = "oneshot";
      ExecStart = pkgs.writeShellScript "javier-ssh-agent-fix" ''
        mkdir -p /home/javier/.ssh /home/javier/.ssh/agent
        chmod 0700 /home/javier/.ssh /home/javier/.ssh/agent
        chown javier:"$(id -gn javier 2>/dev/null || echo users)" /home/javier/.ssh /home/javier/.ssh/agent
      '';
    };
  };

}
