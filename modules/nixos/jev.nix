{
  config,
  lib,
  pkgs,
  ...
}:

let
  cfg = config.services.jev;
  rootless = cfg.user != "root";
  userConfigured = builtins.hasAttr cfg.user config.users.users;
  userEntry =
    if userConfigured then
      config.users.users.${cfg.user}
    else
      {
        uid = 0;
        group = "";
      };
  jevUser = if userConfigured then config.users.users.${cfg.user} else { };
  jevSubUidRanges = if userConfigured then jevUser.subUidRanges else [ ];
  jevSubGidRanges = if userConfigured then jevUser.subGidRanges else [ ];

  podmanPkg = if rootless then config.virtualisation.podman.package else pkgs.podman;
  jevPackage = pkgs.callPackage ../../pkgs/jev { };
  image = "docker.io/library/debian:12-slim@sha256:8fc23199a66929a35c183c2592c022cd5a99f07fd512fc0e1b9cee4b7329fe2c";

  unitEnvironment = lib.optionals rootless [
    "HOME=${cfg.podmanHome}"
    "XDG_RUNTIME_DIR=/run/user/${toString userEntry.uid}"
  ];

  jevRun = lib.concatStringsSep " " [
    "${podmanPkg}/bin/podman run"
    "--rm"
    "--name jev"
    "--publish 127.0.0.1:${toString cfg.port}:${toString cfg.port}"
    "--volume ${jevPackage}:/jev:ro"
    "--workdir /jev"
    "--env LD_LIBRARY_PATH=/jev"
    "--env JEV_API_KEY="
    image
    "/jev/jev serve"
    "--host 0.0.0.0"
    "--port ${toString cfg.port}"
    "--threads ${toString cfg.threads}"
    "--warmup 0"
    "--model-dir /jev/model"
  ];
in
{
  options.services.jev = {
    enable = lib.mkEnableOption "Jev OpenVINO INT8 CPU classifier";

    user = lib.mkOption {
      type = lib.types.str;
      default = "jev";
      description = "Service user for the rootless Podman Jev container.";
    };

    podmanHome = lib.mkOption {
      type = lib.types.str;
      default = "/var/lib/jev";
      description = "HOME and rootless Podman storage directory for the service user.";
    };

    port = lib.mkOption {
      type = lib.types.port;
      default = 8017;
      description = "Loopback TCP port on the host and inside the container.";
    };

    proxyEnable = lib.mkEnableOption "nginx LAN proxy for Jev";

    proxyPort = lib.mkOption {
      type = lib.types.port;
      default = 8018;
      description = "TCP port used by the optional nginx LAN proxy and firewall rule.";
    };

    threads = lib.mkOption {
      type = lib.types.ints.positive;
      default = 4;
      description = "Number of CPU threads passed to jev serve.";
    };
  };

  config = lib.mkIf cfg.enable {
    virtualisation.podman.enable = lib.mkDefault true;
    virtualisation.containers.enable = lib.mkDefault true;

    assertions = [
      {
        assertion = !rootless || (userConfigured && userEntry.uid != null && userEntry.group != "");
        message = "services.jev.user must be declared with a non-null uid and a group for rootless operation.";
      }
      {
        assertion = !rootless || (lib.hasPrefix "/" cfg.podmanHome && cfg.podmanHome != "/");
        message = "services.jev.podmanHome must be an absolute path other than / for a rootless user.";
      }
      {
        assertion =
          !rootless
          || (
            userConfigured
            && jevUser.autoSubUidGidRange == false
            && builtins.length jevSubUidRanges == 1
            && builtins.length jevSubGidRanges == 1
            && (builtins.head jevSubUidRanges).count == 65536
            && (builtins.head jevSubGidRanges).count == 65536
          );
        message = "Jev requires autoSubUidGidRange = false and exactly one explicit 65536-entry UID and GID range for the rootless user.";
      }
      {
        assertion = !cfg.proxyEnable || cfg.proxyPort != cfg.port;
        message = "services.jev.proxyPort must differ from services.jev.port.";
      }
    ];

    users.users.${cfg.user} = lib.mkIf rootless {
      linger = true;
      # The host supplies the audited explicit ranges and disables automatic allocation.
    };

    security.wrappers = lib.mkIf rootless {
      newuidmap = {
        setuid = lib.mkDefault true;
        owner = lib.mkDefault "root";
        group = lib.mkDefault "root";
        source = lib.mkDefault "${pkgs.shadow}/bin/newuidmap";
      };
      newgidmap = {
        setuid = lib.mkDefault true;
        owner = lib.mkDefault "root";
        group = lib.mkDefault "root";
        source = lib.mkDefault "${pkgs.shadow}/bin/newgidmap";
      };
    };

    systemd.tmpfiles.rules = lib.optionals rootless [
      "d /run/user/${toString userEntry.uid} 0700 ${cfg.user} ${userEntry.group} - -"
      "d ${cfg.podmanHome} 0750 ${cfg.user} ${userEntry.group} - -"
    ];

    systemd.services.jev = {
      description = "Jev OpenVINO INT8 CPU classifier";
      wantedBy = [ "multi-user.target" ];
      wants = [ "network-online.target" ];
      after = [ "network-online.target" ];

      serviceConfig = {
        User = cfg.user;
        Group = if rootless then userEntry.group else "root";
        Environment = unitEnvironment;
        ExecStartPre = "-${podmanPkg}/bin/podman rm -f --ignore jev";
        ExecStart = jevRun;
        ExecStop = "-${podmanPkg}/bin/podman stop -t 130 --ignore jev";
        ExecStopPost = "-${podmanPkg}/bin/podman rm -f --ignore jev";
        TimeoutStopSec = 150;
        Restart = "on-failure";
        RestartSec = 10;
      };
    };
  };
}
