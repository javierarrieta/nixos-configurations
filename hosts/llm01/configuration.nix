{
  config,
  lib,
  pkgs,
  unstablePkgs,
  nix-sweep,
  home-manager,
  halogen-flash,
  crucible,
  ...
}:
{
  imports = [
    # Hardware
    ./disko.nix
    ./hardware-configuration.nix

    # Modules
    ../../modules/nixos/base.nix
    ../../modules/nixos/system-packages.nix
    ../../modules/nixos/ssh.nix
    ../../modules/nixos/prometheus.nix
    ../../modules/nixos/rsyslog.nix
    ../../modules/nixos/sops-base.nix
    ../../modules/nixos/nix-sweep.nix
    ../../modules/nixos/comin.nix
    ../../modules/nixos/comin-health-gate.nix
    ../../modules/nixos/coder-host.nix
    ../../modules/nixos/jev.nix
    ../../modules/nixos/openiscsi.nix
    halogen-flash.nixosModules.default
    crucible.nixosModules.default

    # Users
    ../../common/users.nix
  ];

  # Module enablement
  base.enable = true;
  systemPackages.enable = true;
  ssh.enable = true;
  prometheus.nodeExporter.enable = true;
  prometheus.nodeExporter.collectors = [
    "drm"
    "textfile"
  ];
  # The NixOS node_exporter does not read a textfile dir unless told to, and
  # `collectors` above replaces the module default rather than extending it.
  # The crucible weights sync publishes desired/current/state there; a fetch
  # that fails hours after its deploy reported success is otherwise invisible.
  # Same pattern as modules/nixos/k3s-snapshot-monitor.nix.
  services.prometheus.exporters.node.extraFlags = [
    "--collector.textfile.directory=/var/lib/node-exporter/textfiles"
  ];
  rsyslog.enable = true;
  sopsBase.enable = true;
  nixSweep.enable = true;
  cominGitOps.enable = true;
  cominGitOps.pollInterval = 900;
  cominGitOps.confirmerMode = "auto";
  cominGitOps.healthGate.enable = true;
  cominGitOps.healthGate.checks = [
    "current-system"
    "crucible"
    "jev"
  ];
  # The service answers /health only once the checkpoint is resident, and a
  # weight load takes minutes, so the gate waits rather than calling a healthy
  # start failed. This used to also have to outlast the fetch: a
  # download.revision change blocked ExecStartPre on a ~112 GiB download for
  # hours. Since halogen-flash 21a686c the fetch runs in a background unit and
  # the deploy returns immediately, so that reason no longer applies and this
  # window covers the weight LOAD only. 4h is kept deliberately -- see
  # docs/superpowers/specs/2026-10-15-zero-downtime-weights-bump-design.md §11 --
  # so it is now generous rather than tight, and retuning it is its own decision.
  cominGitOps.healthGate.halogenWarmupSec = 14400; # 4h
  # crucible.service refuses to start until its pinned ~64 GB weights are on
  # disk, so on a first deploy the service is down for the whole background
  # transfer. 4h covers transfer + load; with pre-staged weights a successful
  # start converges in minutes and this stays a safe ceiling. A startup
  # failure (bad flag or allocation error) waits out the full 4h before the
  # gate rolls back, not minutes.
  cominGitOps.healthGate.crucibleWarmupSec = 14400; # 4h
  # The store-hosted model still needs image-pull/start time; Jev idle warm-up
  # is disabled independently with --warmup 0.
  cominGitOps.healthGate.jevWarmupSec = 1800;
  coderHost.enable = true;
  # The built-in Coder provisioner runs in k3s and reaches llm01's Podman/helper
  # APIs from the LAN; restrict to the cluster network only.
  coderHost.allowedApiSources = [ "192.168.0.0/24" ];

  # SOPS host-specific secrets (base secrets are provided by sops-base module)
  #
  # Five `wireguard/*` secrets used to be declared here and materialised on every
  # deploy. Nothing ever read them: llm01 has no `networking.wireguard` interface, no
  # /etc/wireguard, and no wireguard unit -- confirmed on the host. They were the tail
  # of an older design that bridged llm01 to the VPS hub; llm01 lives inside the home
  # LAN (192.168.0.29) and is not a member of the new 192.168.133.0/24 mesh either.
  # The values themselves were deleted from secrets.yaml on 2026-10-05 (recipients
  # unchanged, 4 before and after), so nothing is left to materialise or leak.
  #
  # One loose end, and it is not in this repo: the public key in that block is the same
  # string the operator companion doc records as the old hub's own wg0 identity on the
  # VPS. Either the block was a copy of the hub's identity rather than an llm01 keypair,
  # or the doc mislabels it. If it was the hub's, the key is still live in
  # /etc/wireguard there and the real fix is rotation -- deleting it from a sops file
  # revokes nothing. The old hub also still carries the dead `192.168.2.4` peer entry.
  sops.secrets."ssh_keys/llm01_host_private" = {
    mode = "0600";
    owner = "root";
    path = "/etc/ssh/ssh_host_ed25519_key";
  };
  sops.secrets."ssh_keys/llm01_host_public" = {
    mode = "0644";
    owner = "root";
    path = "/etc/ssh/ssh_host_ed25519_key.pub";
  };

  # Disk configuration
  disko.enableConfig = true;

  # Boot (boot loader and initrd come from base module)
  security.tpm2.enable = true; # Enables TPM2 userspace tools

  # Hardware
  hardware.graphics.enable = true;
  hardware.enableRedistributableFirmware = true;
  boot.initrd.kernelModules = [
    "amdgpu"
    "nfs"
    "nfs4"
  ];

  # Kernel configuration
  boot.kernelPackages = pkgs.linuxPackages_latest;
  # GPU memory params per upstream's measured configuration
  # (halogen-flash-server README, "the host settings these numbers were
  # measured on"): gttsize/pages_limit scale to installed RAM — llm01 has
  # ~126 GiB usable, so the 128 GB row applies (124 GiB = 99.3% of RAM; the
  # values are ceilings, not reservations). amd_iommu=off is upstream's one
  # measured lever: 13-16% of prefill vs amd_iommu=pt, at the cost of DMA
  # translation machine-wide and the NPU. vm_update_mode/noretry/
  # sg_display are deliberately NOT set (upstream: "leave them off").
  # cwsr_enable=0 is our own addition: ROCm#5724 GPU-hang workaround.
  boot.kernelParams = [
    "amdgpu.gttsize=126976"
    "ttm.pages_limit=32505856"
    "amd_iommu=off"
    "amdgpu.cwsr_enable=0"
  ];
  # Modprobe copies of the same values (module-load time; kernel params
  # above win when both apply) — kept in sync to avoid divergent GTT sizing
  # depending on load order.
  boot.extraModprobeConfig = ''
    options amdgpu gttsize=126976
    options ttm pages_limit=32505856
  '';

  # Network
  networking.networkmanager.enable = true;
  networking.hostName = "llm01";
  # The crucible nginx proxy presents 8731; halogen's module opened it
  # unconditionally and disabling halogen removes that. NixOS's firewall is
  # enabled by default (llm01 sets no explicit config), so this rule is
  # load-bearing for the proxy to be reachable from the LAN; it is additive
  # (merges with other modules' openFirewall contributions).
  # Crucible remains on 8731. Jev's proxy port is derived from its module
  # option and is opened only when the proxy is enabled. Other firewall
  # declarations, including SSH/Comin, 2376/2377, and 9100, remain separate.
  networking.firewall.allowedTCPPorts = [
    8731
  ]
  ++ lib.optionals config.services.jev.proxyEnable [
    config.services.jev.proxyPort
  ];

  # System packages (common set comes from system-packages module)
  systemPackages.extraPackages =
    (with pkgs; [
      zsh
      wireguard-tools
      dig
      hdparm
      nix-tree
      nix-index
      python3Packages.huggingface-hub
      qemu
    ])
    ++ (with unstablePkgs; [
      rocmPackages.rocm-smi
      rocmPackages.clr
    ]);

  home-manager.users.javier.imports = [
    ../../modules/home-manager/llm.nix
  ];

  # System users for LLM services
  users.users = {
    ollama = {
      isSystemUser = true;
      group = "ollama";
      uid = 27002;
      extraGroups = [
        "render"
        "video"
      ];
      # Pinned at its existing auto-allocated range; Task 0 audit.
      # mkForce because the crucible module sets autoSubUidGidRange = true.
      autoSubUidGidRange = lib.mkForce false;
      subUidRanges = [
        {
          startUid = 231072;
          count = 65536;
        }
      ];
      subGidRanges = [
        {
          startGid = 231072;
          count = 65536;
        }
      ];
    };
    # Pinned at its existing auto-allocated range; Task 0 audit.
    hermes = {
      autoSubUidGidRange = false;
      subUidRanges = [
        {
          startUid = 165536;
          count = 65536;
        }
      ];
      subGidRanges = [
        {
          startGid = 165536;
          count = 65536;
        }
      ];
    };
    # Moved off 100000:65536, which collided with coder's explicit range.
    javier = {
      autoSubUidGidRange = false;
      subUidRanges = [
        {
          startUid = 296608;
          count = 65536;
        }
      ];
      subGidRanges = [
        {
          startGid = 296608;
          count = 65536;
        }
      ];
    };
    jev = {
      isSystemUser = true;
      uid = 27004;
      group = "jev";
      autoSubUidGidRange = false;
      subUidRanges = [
        {
          startUid = 362144;
          count = 65536;
        }
      ];
      subGidRanges = [
        {
          startGid = 362144;
          count = 65536;
        }
      ];
    };
  };

  users.groups = {
    ollama = {
      gid = 27002;
    };
    jev = {
      gid = 27004;
    };
  };

  # Services
  services = {
    # SSH comes entirely from the ssh module (PermitRootLogin = "no")
    # Node exporter enable/collectors come from the prometheus module
    prometheus.exporters.node.openFirewall = true;
  };

  # Logs are forwarded to Loki via rsyslog; keep the local journal small.
  # Same value base.nix already ships, stated explicitly because the intent (Loki
  # holds the history, the journal is a ring buffer) is the point. An option, not
  # an extraConfig append: two SystemMaxUse lines in one file work only because
  # journald keeps the last one.
  base.journald.systemMaxUse = "500M";

  # halogen-flash-server (Strix Halo, ROCm) was the serving stack on this host
  # until the 2026-12-23 crucible cutover; it is disabled below (enable = false)
  # and kept wired as the one-revert rollback path. When it runs it owns the
  # iGPU's ~112-120 GiB GTT pool; the serving stack now is crucible
  # (services.crucible below), which claims the iGPU. Both Qwen3.8-Flash-Next
  # and Qwen4-35B-A3B-HT4 profiles live in halogen-flash-flake; `modelProfile`
  # selects exactly one at a time.
  #
  # The llama.cpp stack that used to sit here is gone (2026-09-30): the
  # service was already disabled and halogen-flash replaced it. Note that
  # `llamaPkgs.vulkan` was also in systemPackages.extraPackages, so the
  # package stayed in the system closure even with the service off -- that is
  # why removal, not just leaving it disabled, was the point.
  # Disabled for the crucible cutover (2026-12-23) but deliberately kept wired:
  # reverting the generation restores halogen as the serving stack, and its
  # weights stay on disk. Removal is a separate decision once crucible is
  # proven. See docs/superpowers/specs/2026-12-23-crucible-cutover-llm01-design.md.
  services.halogenFlash = {
    enable = false;
    # Rootless podman: the container runs as ollama. The uid pin below is NOT
    # cosmetic and must not be deleted -- the flake module derives the unit's
    # XDG_RUNTIME_DIR and a tmpfiles rule from `users.users.ollama.uid`, so a
    # null uid yields `XDG_RUNTIME_DIR=/run/user/` (root's dir; podman cannot
    # use it) and, worse, `d /run/user/ 0700 ollama`, which would chown and
    # chmod /run/user itself and break every other user's runtime dir. Both
    # confirmed by eval, not theory.
    #
    # The declared 27002 is also not what /etc/passwd has: ollama is uid 993
    # gid 990 here, because NixOS does not retune the uid of an existing user
    # and the pin was added after ollama already existed. Nothing depends on the
    # two agreeing -- the unit and its tmpfiles dir both use the declared value,
    # so they stay self-consistent -- but it does mean podman's
    # `loginctl enable-linger 993` warning is noise about a runtime dir the
    # service never uses. Do not chase 993; do not resolve the mismatch by
    # dropping the pin.
    user = "ollama";
    podmanHome = "/opt/llm/halogen"; # ollama's podman storage + unit $HOME (image layers live here)
    mode = "all";
    # Profile pins repo/revision/exclude in halogen-flash-flake, and the flake
    # defaults image to the digest-pinned 0.23.6 release. Toggle models here;
    # the effective weight cache is /opt/llm/models/<modelProfile>.
    # Before changing modelProfile, move every client to HALOGEN_MODEL_ID below.
    # The loaded profile's canonical id still works, but becomes a known
    # unloaded model after the switch and starts returning 404. See README.
    modelProfile = "qwen4-35b-a3b-ht4"; # or "qwen38-flash-next"
    modelsBaseDir = "/opt/llm/models";
    download.enable = true;
    # Pull the pinned image at service start, as `user` — rootless podman
    # stores images per-user, so a root `podman pull` would be invisible to
    # this unit. Safe to leave on because the module pins `image` by digest:
    # if the registry is unreachable but that exact digest is already local
    # the unit still succeeds, so an outage does not take the server down.
    # A digest that is neither pullable nor present fails the unit, and the
    # role units Require it — loud, and caught by the comin health gate.
    pull.enable = true;
    # Vision sidecar: the flake module (bumped to 8206b5c) now passes
    # HALOGEN_VISION_TOWER=1, the upstream shorthand for "find the sidecar
    # beside the checkpoint inside the /models mount". The pre-bump module
    # passed a host absolute path that does not exist inside the container.
    enableVision = true;
    # Stable model id for every client across profile switches. Upstream treats
    # HALOGEN_MODEL_ID as the advertised label: /v1/models, /health and response
    # bodies report it, while the loaded profile's canonical id (e.g.
    # halogen-qwen4-35b-a3b) is still accepted. A known halogen model that
    # is not loaded gets 404 model_not_found; unknown names are answered. Move
    # clients here before switching modelProfile, or the old canonical id becomes
    # a known unloaded model and returns 404.
    environment = {
      HALOGEN_MODEL_ID = "halogen-current";
    };
    # KV sizing is stored on the Qwen3.8 profile, not in top-level environment,
    # so selecting Qwen4 leaves its upstream defaults untouched. Read from the
    # live server on 2026-10-20 (/health, /cache, /metrics):
    # nothing queued (queue_waited_total 0, requests_deferred 0) but the pool
    # sat at 393728/524288 positions with 3 conversations held and 64 cache
    # entries evicted. The pool default is 2 x HALOGEN_CTX, so at the native
    # 262144 context two full-length conversations fill it and slots 3 and 4
    # only ever serve shorter ones. HALOGEN_CTX is deliberately NOT lowered:
    # halogen is this host's only payload, and a prompt over that cap is a
    # hard 400 rather than a truncation.
    #
    # Paid for with memory, not precision. HALOGEN_KV8=1 would fit 925184
    # positions in the ~27 GiB the bf16 524288 took, but its published quality
    # evidence stops short of how this host is used: docs/quality.md runs its
    # needle battery only to 32768 and says of itself that it "says the model
    # finds a fact it was given, not that its reasoning holds at depth", and
    # the 128k/250k parity quoted for KV8 is retrieval of planted facts, not
    # reasoning over 200k of code -- which is what this endpoint serves.
    # So the pool grows in bf16 instead; upstream lists 786432 (~34 GiB) as a
    # supported configuration on the same 128 GiB reference machine. If int8
    # is ever revisited, settle it on recorded real prompts replayed at
    # temperature 0 against both arms, not on perplexity.
    #
    # Why 786432: a request reserves prompt + max_tokens, so a 200k turn at the
    # default 8192 budget holds ~208k positions -- 2.5 of those fit today,
    # ~3.7 after this. The pool must be restated explicitly or it drops back to
    # 2 x ctx. HALOGEN_KV_POOL_FIT (default on) lowers an ask that will not fit
    # and logs what it chose, so the settled value is a post-deploy check at
    # /health, not a promise made here. Do not go to the 1048576 cap without
    # HALOGEN_MAX_TOK=16384: a 1M pool leaves no room for the prefill arena on
    # a 128 GiB machine. If 786432 itself does not fit, HALOGEN_MAX_TOK=16384
    # is the precision-free way to make room (that scratch is ~9 GiB at 32768)
    # for ~8% slower prefill. The pool is also RAM the 47.7 GiB n-gram table
    # would otherwise page-cache -- if long prompts start crawling on disk
    # reads, the fix is a smaller pool or a larger HALOGEN_HOST_RESERVE_GIB.
    #
    # CACHE_BRANCHES=3 is the fan-out case: 2 branches is a conversation plus
    # one side turn, 3 is a parent forked into two subagents, and at 2 the
    # parent's resume point is the one the children's stores replace, so the
    # parent re-reads its history next turn. Costs ~0.8 GiB (32 entries, was
    # 24). HALOGEN_KV_SLOTS stays at 4: eight admits more clients at ~10 tok/s
    # each against ~19, and nothing is queueing.
    profiles."qwen38-flash-next".environment = {
      HALOGEN_KV_POOL_POSITIONS = "786432";
      HALOGEN_CACHE_BRANCHES = "3";
    };
    # Qwen4 keeps upstream defaults for slots (8) and pool (524288); only the
    # cache branch count is set to match the same pi subagent fan-out.
    profiles."qwen4-35b-a3b-ht4".environment = {
      HALOGEN_CACHE_BRANCHES = "3";
    };
  };

  # crucible (jaedync/crucible-strix-halo) serving Mistral 5 Nano, replacing
  # halogen-flash. Binds loopback only; the nginx proxy below is the sole thing
  # that presents 8731 to the network. Mutually exclusive with halogenFlash at
  # eval time (the module asserts it), which is why halogen is disabled above.
  services.crucible = {
    enable = true;
    # Rootless podman as the existing ollama user (uid 27002, groups render/
    # video) -- the same user halogen runs as. It already satisfies crucible's
    # rootless-user assertion (isSystemUser + uid + non-empty group), so no
    # users.users change is needed.
    user = "ollama";
    # Image layers + unit $HOME on the big LUKS volume, not the 120G root disk.
    podmanHome = "/opt/llm/crucible";
    # Same base halogen uses; crucible keeps a versioned nemochonk/ tree under it
    # (current -> versions/<rev>). Weight cache: /opt/llm/models/nemochonk.
    modelsBaseDir = "/opt/llm/models";
    modelProfile = "nemochonk"; # Mistral 5 Nano (NemoChonk-Nano-95B-A7B-Preview)
    # Preserve the client-visible model id every pi/coder client sends.
    modelName = "halogen-current";
    # Loopback bind => no apiKeyFile. A routable bind would require one.
    bindAddress = "127.0.0.1";
    port = 8790; # upstream default; the proxy maps 8731 -> 8790
    # Keep the weights textfile metric the cluster Prometheus already scrapes.
    metricsTextfileDir = "/var/lib/node-exporter/textfiles";
    download.enable = true; # background fetch of the pinned revision
    pull.enable = true; # digest-pinned image pull unit
    # Upstream's nemochonk profile pins `--streams 4 --ctx 262144`. Serve 8
    # concurrent slots at a 384k window (384 * 1024 = 393216 tokens). A --ctx
    # above 262144 makes the server imply CRUCIBLE_ROPE_MODE=auto:2: requests
    # within 262144 positions stay plain, longer ones use YaRN factor 2.
    # This assignment replaces, not extends, the upstream mkDefault list, so
    # re-check it and restore any newly added upstream flags on every crucible
    # flake bump. `--conversation-cache-mib 3072` because a full 384k host
    # snapshot is ~2.39 GiB, larger than the 2048 MiB default, so deep
    # follow-up turns would otherwise miss the cache and re-prefill every turn.
    # 8 full 384k slots need 48 dynamic KV segments (~18.9 GiB) on top of
    # ~69 GiB fixed and the ~3 GiB cache (~91 GiB total), which fits llm01's
    # ~112-120 GiB GTT with headroom.
    profiles.nemochonk.serveArgs = [
      "--streams"
      "8"
      "--ctx"
      "393216"
      "--conversation-cache-mib"
      "3072"
    ];
  };

  services.jev = {
    enable = true;
    user = "jev";
    podmanHome = "/opt/llm/jev";
    port = 8017;
    proxyEnable = true;
    proxyPort = 8018;
    threads = 4;
  };

  # Reverse proxy presenting the legacy client port 8731 -> crucible's loopback
  # 8790. crucible's DNS-rebind guard (allowedHosts defaults to loopback names)
  # rejects the client's original Host, so rewrite it to `localhost`. SSE
  # streaming needs buffering off and long timeouts (model loads, long
  # generations).
  services.nginx = {
    enable = true;
    commonHttpConfig = lib.mkIf config.services.jev.proxyEnable ''
      map $http_host $jev_proxy_host_allowed {
        default 0;
        "localhost" 1;
        "localhost:${toString config.services.jev.proxyPort}" 1;
        "127.0.0.1" 1;
        "127.0.0.1:${toString config.services.jev.proxyPort}" 1;
        # The titan k8s workspace cannot resolve llm01.casa.arrieta and uses
        # the LAN address for its classifier route.
        "192.168.0.29" 1;
        "192.168.0.29:${toString config.services.jev.proxyPort}" 1;
        "llm01.casa.arrieta" 1;
        "llm01.casa.arrieta:${toString config.services.jev.proxyPort}" 1;
      }
      map $http_origin $jev_proxy_origin_allowed {
        default 0;
        "" 1;
      }
    '';
    virtualHosts."llm01-crucible-proxy" = {
      listen = [
        {
          addr = "0.0.0.0";
          port = 8731;
        }
      ];
      extraConfig = ''
        access_log syslog:server=unix:/dev/log;
      '';
      locations."/" = {
        proxyPass = "http://127.0.0.1:${toString config.services.crucible.port}";
        # client_max_body_size lifted from nginx's 1m default: pi inlines
        # images as base64 and sends long-context prompts, both over 1m, and
        # halogen imposed no cap. 0 = unlimited; crucible enforces its own
        # ~256 MiB body limit and the upstream is loopback-only.
        extraConfig = ''
          client_max_body_size 0;
          proxy_set_header Host localhost;
          proxy_http_version 1.1;
          proxy_set_header Connection "";
          proxy_buffering off;
          proxy_request_buffering off;
          proxy_read_timeout 1h;
          proxy_send_timeout 1h;
        '';
      };
    };
    virtualHosts."llm01-jev-proxy" = lib.mkIf config.services.jev.proxyEnable {
      listen = [
        {
          addr = "0.0.0.0";
          port = config.services.jev.proxyPort;
        }
      ];
      extraConfig = ''
        access_log syslog:server=unix:/dev/log;
        if ($jev_proxy_host_allowed = 0) { return 403; }
        if ($jev_proxy_origin_allowed = 0) { return 403; }
      '';
      locations."/" = {
        proxyPass = "http://127.0.0.1:${toString config.services.jev.port}";
        extraConfig = ''
          proxy_set_header Host localhost;
          proxy_http_version 1.1;
          proxy_set_header Connection "";
          proxy_read_timeout 5m;
          proxy_send_timeout 5m;
        '';
      };
    };
  };

  # Nix settings
  nix.settings = {
    download-buffer-size = 536870912;
  };
  nixpkgs.config.allowUnfree = true;
  nixpkgs.config.allowUnfreePredicate = pkg: builtins.elem (lib.getName pkg) [ "open-webui" ];

  system.stateVersion = "25.11";
}
