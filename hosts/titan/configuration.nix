{
  config,
  lib,
  pkgs,
  ...
}:
let
  vars = import ./vars.nix { inherit config pkgs; };
in
{
  imports = [
    ./hardware-configuration.nix
    ./disko.nix
    ../../common/users.nix
    ../../modules/nixos/base.nix
    ../../modules/nixos/system-packages.nix
    ../../modules/nixos/ssh.nix
    ../../modules/nixos/static-network.nix
    ../../modules/nixos/sops-base.nix
    ../../modules/nixos/nix-sweep.nix
    ../../modules/nixos/wireguard.nix
    ../../modules/nixos/public-host.nix
    ../../modules/nixos/mesh-dns.nix
    ../../modules/nixos/k3s.nix
    ../../modules/nixos/k8s-network.nix
    ../../modules/nixos/prometheus.nix
    ../../modules/nixos/k3s-snapshot-monitor.nix
    ../../modules/nixos/etcd-metrics-proxy.nix
    ../../modules/nixos/rsyslog.nix
    ../../modules/nixos/comin.nix
    ../../modules/nixos/comin-health-gate.nix
  ];

  base.enable = true;
  systemPackages.enable = true;
  # python3 for ad-hoc admin scripting. This is deliberately *not* the
  # home-manager python toolchain, which stays off this host
  # (common/minimal-hosts.nix): that one drags in virtualenv, uv, pylint and
  # pyenv, and it is what the fish venv bootstrap would have used. A bare
  # interpreter from the system set is a cached download and keeps ~/.venv off a
  # headless box, since shell.nix skips the venv bootstrap for minimal hosts.
  systemPackages.extraPackages = with pkgs; [ python3 ];
  # Public on the internet from the first boot (spec D3): key-only, off the
  # default port, and never dependent on the mesh being up.
  ssh = {
    enable = true;
    port = 13491;
    passwordAuthentication = false;
  };
  sopsBase.enable = true;
  # javier's personal SSH private key does not belong on an internet-facing host: it is
  # a lateral-movement path paid for nothing (titan reaches the fleet over the mesh, not
  # by impersonating a laptop). Dropping it is also what lets Task 17 scope titan's own
  # age key to titan's secrets alone.
  sopsBase.javierSshKey = false;
  # The password stays, but as titan's own hash in titan's own sops file. sshd is key-only
  # here (ssh.passwordAuthentication above), so this password is unreachable over the
  # network: it exists for the IP-KVM console and for sudo. Without it there is no console
  # login at all -- root has no password and the account was locked, so the only way into
  # a box that had lost its network was editing init=/bin/sh at the boot menu. That is not
  # a recovery path worth relying on at 3am (learned 2026-10-02, the day it happened).
  sopsBase.javierPasswordHash = true;
  sopsBase.javierPasswordSecret = "users/javier_password_hash_titan";
  sopsBase.javierPasswordSopsFile = ../../secrets/titan.yaml;

  # common/users.nix turns the sudo password off fleet-wide. A box reachable from the
  # internet should not hand root to whoever lands a shell as javier, so it comes back
  # here. mkForce because the common module assigns it unconditionally.
  security.sudo.wheelNeedsPassword = lib.mkForce true;
  nixSweep.enable = true;

  networking.hostName = vars.hostname;

  staticNetwork = {
    enable = true;
    interface = vars.networkInterface;
    ipAddress = vars.ipAddress;
    defaultGateway = vars.defaultGateway;
    nameservers = vars.nameservers;
    # OVH's primary IP is a /24 with an on-link gateway, so this is empty.
    routeFlags = [ ];
  };
  networking.interfaces.${vars.networkInterface}.useDHCP = false;
  # eno2 is present and physically down (confirmed in rescue mode). Declaring it
  # keeps a DHCP client off a dead link and documents that the second NIC is
  # unused rather than overlooked.
  networking.interfaces.eno2.useDHCP = false;

  # These five live in secrets/titan.yaml, not secrets.yaml. SOPS encrypts a data key to
  # every recipient of a file, so any key that opens secrets.yaml opens all of it -- the
  # only way to give titan a key that reads just titan's secrets is to put those secrets in
  # a file of their own (see .sops.yaml and Task 17). The path is relative to this file and
  # must move with it.
  sops.secrets."titan/network_env" = {
    sopsFile = ../../secrets/titan.yaml;
    mode = "0400";
    owner = "root";
  };
  sops.secrets."wireguard/titan_private_key" = {
    sopsFile = ../../secrets/titan.yaml;
    mode = "0400";
    owner = "root";
  };

  wireguard = {
    enable = true;
    role = "hub";
    address = "${vars.meshAddress}/24";
    privateKeyFile = config.sops.secrets."wireguard/titan_private_key".path;
    forwardToLan = true;
    # Exit node for the roadwarriors (the peers marked exitNode below). Enforcement is
    # the SNAT scope in wireguard.nix, not a route and not a filter rule: a peer that
    # default-routes without the flag forwards out with a mesh source the internet has
    # no return path for, so it black-holes instead of leaking. The two infrastructure
    # peers are deliberately NOT exits -- OPNsense already routes the LAN and the VPS is
    # a hub in its own right, and giving either of them titan as an egress would
    # silently re-parent a whole network onto one OVH box.
    exitNode = {
      enable = true;
      wanInterface = vars.networkInterface;
    };
    # Hub migration (spec §11a). One mesh, one set of addresses that never change.
    #
    # Shape: this file lists titan's side, but the CORE is a triangle -- titan, the
    # techdelivery VPS and the OPNsense box each hold a direct link to the other
    # two, so losing titan costs the leaves and whatever sits behind titan, and not
    # home-to-VPS. Those two links live in the VPS's and OPNsense's own configs
    # (hand-maintained; private companion doc §5), which is also where titan
    # advertises the leaf /32s it forwards for. No shared keys, no standby hub, no
    # failover procedure: redundancy here is just a link that is still up.
    #
    # The VPS peer is present now that its new-mesh keypair exists, and it dials
    # titan like everyone else -- hence no endpoint. It used to be a hub on the OLD
    # mesh and a client on this one at the same time; that dual identity is gone --
    # its own hub (wg0, 192.168.2.0/24, listen 51820) was retired on 2026-10-13, so
    # inbound 51820 there is dead and its wg-mesh listens on 51821 while dialing
    # titan:51820. Client here and nothing else.
    #
    # llm01 is absent on purpose: its mesh peer is a leftover from when it had to
    # be bridged to the VPS, and it now sits inside the home LAN. titan reaches it
    # at 192.168.0.29 through the OPNsense peer's 192.168.0.0/24, so it needs no
    # tunnel of its own. Retiring llm01's own wg0 is a Task 15 step, sequenced
    # AFTER whatever monitored it over the mesh is repointed at the LAN address --
    # doing it first is a self-inflicted outage of your own monitoring.
    #
    # chiclana joined on 2026-10-13 and is the LAST member the old hub had, which
    # is what finally makes 192.168.2.0/24 scoping-out-able. It is a Home Assistant
    # on a Pi whose tunnel is managed by the HA add-on, and that add-on holds
    # exactly ONE tunnel: there is no overlap window and no remote rollback, so a
    # bad client config means nobody reaches that house until someone drives there.
    # Hence the ordering -- hub first (the peer entry below, inert until the Pi
    # handshakes), then the Pi, and the old hub stays up until the new path is
    # proven from both ends.
    #
    # What this costs, stated plainly: home<->chiclana used to ride
    # OPNsense -> VPS -> chiclana, kept independent of titan on purpose (plan
    # 2026-10-01 §"Update 2026-10-02": routing it through the bridge "would make
    # that path depend on titan, which is exactly the dependency the triangle exists
    # to remove"). It now rides titan. Losing titan costs chiclana from home. That
    # was the old hub's last reason to exist and the trade is accepted.
    #
    # WHY 192.168.0.0/24 IS IN allowedIPs NOW, AND WHY IT WAITED. AllowedIPs become
    # routes the moment the generation is deployed, whether or not the peer ever
    # handshakes. Advertising the LAN before the tunnel worked would have installed
    # `192.168.0.0/24 dev wg0` on a box with no live path to it, and titan's Attic
    # cache resolves into that range: nix-cache.home.arrieta.eu -> 192.168.0.42
    # (verified 2026-10-02, and it is in nix.settings.extra-substituters). Before the
    # tunnel, a build wanting it got "no route to host" and fell through to
    # cache.nixos.org in milliseconds; with a black hole route it eats a full connect
    # timeout per narinfo lookup instead -- every path in the closure, silently, which
    # is a slow-build mystery with no error to grep. So it waited until the tunnel was
    # proven live in both directions on 2026-10-02.
    #
    # Two things need this route, and neither works without it:
    #   - backups: extraHosts pins s3.l.arrieta.eu to 192.168.0.42, so restic cannot
    #     reach MinIO until titan has a path into the LAN;
    #   - the binary cache: same address, so without it every deploy on titan
    #     compiles from source instead of downloading.
    #
    # Roadwarriors sit at .129/.130, NOT the .101/.102 they had on the old flat
    # /24. publicHost answers 6443/10250/9100/4243 to wireguard.staticSubnet
    # (192.168.133.0/25 = .0-.127) by default, so .101 and .102 would have handed the
    # two laptops the whole control-plane port list and made the static/roadwarrior
    # split decorative. The split still decides the DEFAULT: the two admin laptops get
    # exactly one port back, 6443, by name in publicHost.meshTCPPortRules below.
    peers = [
      # OPNsense, home LAN gateway. Its own /32 plus the LAN range it routes for --
      # see the note above for why that range waited for a live tunnel, and the Q5d
      # decision in spec §11a for why OPNsense must hold a return route for it.
      #
      # This is NOT the key OPNsense uses on the old mesh (that one was
      # PZ00ZAz1...). That pairing is historical: the old instance on OPNsense was
      # disabled on 2026-10-13 and the VPS side it dialed is gone, so this box is no
      # longer in two meshes at once -- `wg_titan` is its only tunnel. The separate
      # keypairs are kept anyway, and for the original reason: one key on two
      # interfaces means a roaming bug on one mesh can silently corrupt the other.
      # The old instance is disabled on OPNsense, not deleted, so the identity still
      # exists as dead config on that box.
      {
        publicKey = "dkpVTI+DtKSo2giq6HVUF5WHQzwmxH5tofQW65bCRhg=";
        allowedIPs = [
          "192.168.133.2/32"
          # titan's only path to the home network: MinIO for backups, and the Attic
          # cache, both at 192.168.0.42.
          "192.168.0.0/24"
        ];
      }
      # chiclana -- second-home Home Assistant on a Pi. Keeps .3 from the old mesh
      # (spec §11a preserves last octets so the renumber stays legible).
      #
      # REUSES the keypair it had on the old hub -- pMTNHoTV..., which was also live
      # on the VPS's wg0 as 192.168.2.3/32. That is the dual-mesh identity this file
      # refuses for OPNsense above, and it was deliberate here: the HA add-on drives
      # one tunnel, so a second identity would mean repointing the only tunnel the
      # box has, with nobody able to reach the Pi if it goes wrong. One key on two
      # meshes was the cheaper risk, and it self-expired on schedule: the old hub was
      # retired 2026-10-13, so this entry is now the only place that key is trusted.
      #
      # Its own /32 only. The old mesh had `192.168.1.1/32` commented out, i.e. its
      # LAN route was disabled on purpose, so nothing sits behind it here either.
      #
      # THE PI IS FLIPPED (2026-10-13): it dials titan as 192.168.133.3 and answers
      # node_exporter there.
      #
      # TWO DIFFERENT allowed_ips, easy to conflate. This peer's `allowedIPs` below
      # is what TITAN routes into the tunnel: a /32, because nothing is reachable
      # behind the Pi. The HA add-on's `allowed_ips` is what the PI sends into the
      # tunnel, and that one is 192.168.133.0/24 *plus* 192.168.0.0/24 (widened
      # 2026-12-02; it was the mesh /24 alone before).
      #
      # WHY THE EXTRA /24: so the Pi can push its journal to the casa rsyslog intake
      # at 192.168.0.41:514. HAOS cannot ship host logs any other way -- read-only
      # rootfs, no rsyslog, and journald never creates /dev/log -- so reaching the
      # LAN is the only path. Return traffic works because forwardToLan masquerades
      # 192.168.133.0/24 -> 192.168.0.0/24 on this host.
      #
      # LOCKOUT WARNING, STILL IN FORCE: what must never appear on the Pi is a
      # DEFAULT ROUTE. The add-on commonly defaults allowed_ips to 0.0.0.0/0, which
      # grabs that route, kills the Pi's internet and takes the tunnel down with it;
      # that is the lockout and it is not fixable remotely. A named /24 does not
      # reopen it -- which is exactly why widening to 192.168.0.0/24 was safe to do
      # over the tunnel and 0.0.0.0/0 never would have been.
      #
      # NOTE ON SCOPE: .3 is inside staticSubnet (192.168.133.0/25), so public-host
      # answers 6443/10250/9100/4243 to it. That follows the spec's addressing
      # scheme (.3 = chiclana) but it is wider than a Home Assistant box needs; if
      # that is not wanted, move it into the roadwarrior /25 instead.
      {
        publicKey = "pMTNHoTVo/MZow0sFpBdIdP/HrSazz8mFVS+PvpnTzc=";
        allowedIPs = [ "192.168.133.3/32" ];
      }
      # pixel7 (roadwarrior)
      {
        publicKey = "e7WsXBdlcjQP1GF8NjDsNzlKVtds55AA3ZaNltoQtno=";
        allowedIPs = [ "192.168.133.129/32" ];
        exitNode = true;
      }
      # macbookair (roadwarrior). Keypair replaced 2026-10-10, NOT because the old one
      # leaked: the same keypair was in use on the old VPS-hub mesh too, so one identity
      # belonged to two meshes at once -- the exact dual-membership this file refuses for
      # OPNsense above. This is now the laptop's new-mesh-only identity, generated on the
      # laptop itself. The tunnel address stays .130, so nothing else moved; the superseded
      # key is recorded in the peer inventory of the private companion doc §4, which is
      # what keeps old `wg show` output attributable.
      {
        publicKey = "SRpxzv7sZNNIqYBPkVdwIzz4LdIWSBEN4MzW6mAKBwE=";
        allowedIPs = [ "192.168.133.130/32" ];
        exitNode = true;
      }
      # macbookpro (roadwarrior), added 2026-10-03. Same machine as the `macbookpro
      # laptop` sops recipient -- i.e. the daily-driver admin box, not a phone.
      # Mesh-only like the others: one /32, nothing routed beyond it, deliberately
      # inside 192.168.133.128/25 so publicHost's staticSubnet (192.168.133.0/25 =
      # .0-.127) keeps titan's 6443/10250/9100/4243 off it by default.
      #
      # THE OPEN QUESTION IS CLOSED (2026-10-20): both admin laptops now get 6443 and
      # nothing else, via publicHost.meshTCPPortRules below. The old worry -- that the
      # only way to grant it was meshTCPPortExtraSources, a single multiport rule that
      # would also open 9100/4243 (unauthenticated metrics) and 10250 -- is what
      # motivated splitting meshTCPPorts into per-source port lists in public-host.nix.
      # 10250, 9100, 4243, 10257 and 10259 stay off both laptops.
      {
        publicKey = "knrQmeNK2Jy94nqKYveB+f2vSVVX9UispvlbhQYTCgM=";
        allowedIPs = [ "192.168.133.131/32" ];
        exitNode = true;
      }
      # techdelivery VPS -- the old hub, retired 2026-10-13 and now a plain client
      # of this mesh.
      # Its own /32 only: it advertises nothing it routes for, so there is no
      # overlap with the OPNsense peer's 192.168.0.0/24. Overlapping AllowedIPs
      # across peers is the trap here -- the kernel picks a route arbitrarily and
      # you get a green handshake with black-holed traffic.
      #
      # What this edge is FOR: the leaf -> titan -> VPS path, so a flipped laptop
      # can still reach VPS-internal addresses, and -- since 2026-10-13 -- the
      # casa LAN -> VPS path that motivated keeping this link at all.
      #
      # OUT OF BAND AND INVISIBLE HERE, so it is written down. The VPS side of this
      # peer is hand-edited (companion doc §5) and its AllowedIPs for titan MUST
      # read `192.168.133.0/24, 192.168.0.0/24`. Without that second range
      # WireGuard drops every casa-sourced packet on the floor -- source not in
      # AllowedIPs -- while titan's side looks perfectly healthy: green handshake,
      # tcpdump showing the request leave wg0, nothing coming back. Verified the
      # hard way 2026-10-13. Two constraints on that range:
      #   - it belongs on the `wg-mesh` interface (port 51821), NOT on the VPS's
      #     old `wg0` (port 51820), which is the interface that already carried
      #     192.168.0.0/24 for the old hub;
      #   - exactly one VPS interface may claim it. If both do, the kernel picks by
      #     metric and the reply can leave an interface OPNsense's pf state does not
      #     match -- same green-handshake-timeouts symptom, different cause.
      # `wg show` is the only proof of either; the file proves only survival
      # across a reboot.
      #
      # THE FAR SIDE HAD A BOOT HOLE, and it is written here because titan cannot
      # see it: on 2026-10-13 the VPS's wg-quick@wg-mesh was `disabled` and its
      # interface had been created by hand, so a reboot there would have left the
      # mesh down while titan's side looked perfectly healthy -- green peer, no
      # traffic. Now enabled, and proven by an actual reboot on 2026-10-14 that
      # rebuilt the tunnel unaided in ~90s. Its endpoint is a hostname
      # (titan.arrieta.eu:51820), so that box's boot depends on resolving this one;
      # the stock wg-quick@.service declares nss-lookup.target, which is what makes
      # that safe. Full record: k8s-techdelivery, apply/20-infra/mesh-api-path.md.
      {
        publicKey = "gmIG3/ixbRJhOTYYfbE+F7uXqfEfNMwLtSgUoy81BGQ=";
        allowedIPs = [ "192.168.133.5/32" ];
      }
    ];
  };

  # Inbound default-deny; the allowlist is the contract in spec §4.4.
  publicHost.enable = true;

  # Home LAN devices reach titan through the OPNsense peer with a 192.168.0.x
  # source, not a mesh /32, so the static /25 alone would refuse them the mesh
  # ports even with a healthy tunnel. Blast radius, stated plainly: every device
  # on the LAN -- including the IoT ones nobody trusts -- can now reach 6443,
  # 10250 and the exporters on titan. The k3s API still demands credentials; 9100
  # and 4243 are unauthenticated metrics, so "read titan's metrics" stops being a
  # mesh-peer privilege. Narrow it to specific hosts later if that turns out to be
  # more than was needed.
  #
  # Still matched with -i wg0, so this cannot expose the ports on the public NIC, and
  # it needs the OPNsense peer to advertise 192.168.0.0/24 -- without that route titan
  # has no way back to a LAN source. It does now.
  publicHost.meshTCPPortExtraSources = [ "192.168.0.0/24" ];

  # CNPG-backed postgres_exporter NodePort. Unauthenticated metrics on 30087
  # are accepted through wg0 from the static mesh and the LAN CIDR above only.
  publicHost.meshTCPPortExtras = [ 30087 ];

  # The admin laptops, and the reason meshTCPPortRules exists.
  #
  # Both laptops are roadwarriors (.130 macbookair, .131 macbookpro) and the base rule
  # answers the mesh ports only to staticSubnet (192.168.133.0/25) plus the LAN CIDR
  # above, so kubectl from either one was a silent DROP: the tunnel is healthy, SSH on
  # 13491 connects, 6443 does not. Verified from macbookair on 2026-10-20 with
  # `nc -z 192.168.133.1 6443` failing while 13491 on the same address succeeded.
  #
  # 6443 and nothing else. meshTCPPortExtraSources would have been the one-liner, but it
  # widens the SINGLE multiport rule, so it would also have opened 9100 and 4243 --
  # unauthenticated metrics -- and 10250 to two laptops that need none of them. A rule
  # pairs sources with ports instead.
  #
  # What this buys is cluster admin, and it is worth saying plainly rather than
  # reassuringly: reaching 6443 is not authenticating, but the credential that does
  # authenticate is already on both laptops. ~/.kube/admin.yaml -- the file
  # kubeSegregation names as the admin kubeconfig -- carries a titan context with a
  # system:masters client certificate copied off titan's /etc/rancher/k3s/k3s.yaml and
  # repointed at this address. The rule and a key that satisfies it therefore live on
  # the same two machines, and what stands between a lost laptop and the API server is
  # the WireGuard private key plus the disk it sits on, not this line. That is the
  # trade made 2026-10-20; the alternative was leaving 6443 DROP and copying a
  # kubeconfig over ssh every time an admin needed kubectl. Unchanged by any of it:
  # the on-host credential stays root:root 0600 on titan (README, "Operating the
  # cluster from the box"), and nothing here widens that.
  #
  # Both /32s are listed here and in wireguard.peers below, and public-host.nix refuses
  # the build when a rule source is covered by no peer, so the two lists cannot drift
  # into a laptop that silently cannot reach the API -- or a grant to an address that
  # no peer owns yet.
  publicHost.meshTCPPortRules = [
    {
      sources = [
        "192.168.133.130/32"
        "192.168.133.131/32"
      ];
      ports = [ 6443 ];
    }
  ];

  # Embedded etcd's /metrics, republished on the tunnel. Bound to wg0's own address
  # for the same reason meshDns is: unreachable from the internet by construction,
  # not by a firewall rule alone.
  #
  # This is the ONLY way to get etcd metrics off titan without a k3s restart.
  # --etcd-expose-metrics is the flag that looks right and is wrong here: k3s binds
  # that extra listener to the node's own address, and this host registers its
  # InternalIP as its PUBLIC OVH address (see `kubectl get node -o wide`), so the
  # flag would put unauthenticated plaintext metrics on the internet-facing NIC and
  # still not answer on 192.168.133.1. Full reasoning in
  # modules/nixos/etcd-metrics-proxy.nix.
  #
  # Nothing here restarts k3s: the loopback listener etcd already has is what this
  # forwards to. Deploy is a new socket and one iptables rule.
  etcdMetricsProxy = {
    enable = true;
    listenAddress = vars.meshAddress;
  };

  # DNS for mesh clients (modules/nixos/mesh-dns.nix): bound to wg0's own address, so
  # it answers the tunnel and is unreachable from the internet by construction. A
  # roadwarrior that default-routes through titan has to be pointed at a resolver that
  # is reachable through the tunnel, and this is it.
  meshDns = {
    enable = true;
    allowedSubnets = [ config.wireguard.meshSubnet ];
    # Hardcoded rather than vars.nameservers: those are the $DNS1/$DNS2 placeholders
    # that only become real at activation from the SOPS network_env, while unbound.conf
    # is rendered at eval time -- forwarding to a literal "$DNS1" fails at the first
    # query instead of at build, which is the worse way to find out.
    #
    # External validating resolvers first, OVH's own last.
    #
    # This ordering was earned the hard way on 2026-10-10: from titan, `dig @1.1.1.1` and
    # `@9.9.9.9` timed out while `@213.186.33.99` answered, and every client query stalled
    # behind a forwarder that could never reply -- which looks exactly like a broken
    # tunnel, not a broken upstream. Pointed at the OVH Edge Network Firewall, which is
    # stateless and inbound-only: the query leaves and only the UDP *reply* is filtered,
    # matched solely by source port (ENF rule 1 in hosts/titan/README.md). OVH's resolver
    # answers because it sits inside the OVHcloud network and the ENF never sees it.
    #
    # So the external pair is listed first because it validates DNSSEC and is not a host
    # provider, and 213.186.33.99 stays last as the one upstream that does not depend on
    # an ENF rule holding -- it costs nothing while the first answers, and it is what keeps
    # name resolution alive if that rule is ever deleted (OVH's own warning is that rules
    # stay in force during DDoS mitigation even when the firewall reads "off").
    forwardAddresses = [
      "1.1.1.1"
      "9.9.9.9"
      "213.186.33.99"
    ];
    # The two zones public DNS does not answer. l.arrieta.eu is split-horizon -- that is
    # why s3.l.arrieta.eu is pinned in networking.hosts further down -- and casa.arrieta
    # is the home bind zone the fleet is reached by (<host>.casa.arrieta). Both live
    # behind the mesh on the home resolver, so a laptop roaming while the home link is
    # down simply does not resolve them: correct, not a bug. home.arrieta.eu is NOT here
    # on purpose -- it is publicly resolvable, which is why nix-cache.home.arrieta.eu
    # sits in extra-substituters with no hosts pin at all.
    splitZones = {
      "l.arrieta.eu." = [ "192.168.0.41" ];
      "casa.arrieta." = [ "192.168.0.41" ];
    };
  };

  # The secret itself. It lives in secrets/titan.yaml, NOT secrets.yaml: an etcd snapshot is every
  # Secret in the cluster in plaintext, so the key that writes it should be
  # decryptable by titan's own age key and by no other host (Task 17's split).
  sops.secrets."titan/minio_env" = {
    sopsFile = ../../secrets/titan.yaml;
    mode = "0400";
    owner = "root";
  };

  # Credentials for the scheduled etcd snapshots. k3s reads --etcd-s3-access-key from
  # $AWS_ACCESS_KEY_ID and --etcd-s3-secret-key from $AWS_SECRET_ACCESS_KEY, so the file
  # is exactly two KEY=value lines and no flag carries a secret into the world-readable
  # unit file. It is wired into the k3s unit via k3s.environmentFiles below -- see the
  # note there for why serviceConfig.EnvironmentFiles (plural) is not an option.

  # Nothing else watches whether snapshots actually land. k3s swallows S3 failures
  # inside the server (Rancher #14144): the node stays Ready, k3s stays healthy, and
  # the bucket quietly stops receiving objects. This publishes the age of the newest
  # object in the bucket so a stale backup becomes a metric instead of a rumour.
  # Scraping it needs a Prometheus that can reach titan over the mesh -- see README.
  k3sSnapshotMonitor = {
    enable = true;
    envFile = config.sops.secrets."titan/minio_env".path;
    s3Flags = vars.snapshotS3Flags;
    # Age proves an upload landed; this proves the bytes open as a database.
    verify.enable = true;
  };

  sops.secrets."ssh_keys/titan_host_private" = {
    sopsFile = ../../secrets/titan.yaml;
    mode = "0600";
    owner = "root";
    path = "/etc/ssh/ssh_host_ed25519_key";
  };
  sops.secrets."ssh_keys/titan_host_public" = {
    sopsFile = ../../secrets/titan.yaml;
    mode = "0644";
    owner = "root";
    path = "/etc/ssh/ssh_host_ed25519_key.pub";
  };

  # environmentFiles is merged here rather than assigned separately because `k3s` is
  # already defined wholesale from vars.nix.
  #
  # It MUST be k3s.environmentFiles, not systemd.services.k3s.serviceConfig.
  # EnvironmentFiles (plural): systemd has no such [Service] key, silently ignores it,
  # and k3s then authenticates to MinIO anonymously -- every scheduled snapshot fails
  # with `Access Denied` while the node stays Ready and the build stays green. Found
  # 2026-10-03; the restore drill had passed only because the manual `etcd-snapshot save`
  # inherited credentials from the operator's shell, not from the unit.
  k3s = vars.k3s // {
    environmentFiles = [ config.sops.secrets."titan/minio_env".path ];
  };

  # k8s-network contributes the network_env file to k3s.environmentFiles (and forces it
  # onto network-addresses-eno1), which is what resolves the $IP_ADDRESS placeholders for
  # k3s' own node-ip detection. k3s.nix joins the whole list into one EnvironmentFile=
  # directive, so both files land on the unit.
  k8sNetwork = {
    enable = true;
    primaryInterface = vars.networkInterface;
    hostName = vars.hostname;
  };

  sops.secrets."k3s_token_titan" = {
    sopsFile = ../../secrets/titan.yaml;
    mode = "0600";
    owner = "root";
  };

  # Observability and backups over the mesh (spec Q9). Every target below is a
  # home LAN address reachable only through wg0, so none of them may depend on
  # the home resolver being right.
  rsyslog = {
    enable = true;
    # Target is the home LAN collector, reached through wg0.
    diskQueue = {
      enable = true;
    };
  };

  # Scraped by home Prometheus through wg0. No firewall rule here:
  # public-host.nix already allows 9100/4243 from wireguard.staticSubnet only.
  prometheus.nodeExporter.enable = true;

  # Pin the MinIO host so etcd snapshots and restic do not depend on
  # split-horizon DNS resolving s3.l.arrieta.eu to the LAN address. The mesh
  # route exists; this removes the resolver from the critical path (spec Q7).
  networking.hosts = {
    "192.168.0.42" = [ "s3.l.arrieta.eu" ];
  };

  # The module default is the LAN name, and substitution must not hinge on the
  # mesh: a deploy that cannot substitute builds the whole closure on a 150 G
  # root (spec §12 note on build-on-remote). This is the public DDNS name the
  # CI runners already push and pull through -- verified live, and the signing
  # key is per-cache, not per-host, so nothing else changes.
  atticCache.url = "https://nix-cache.home.arrieta.eu/nixos-config";

  # journald on a k3s host with a 150 G root filesystem needs a ceiling; the
  # fleet learned that the hard way when a runaway logger filled a node's disk.
  # This is an override of base.nix's option, not an extraConfig append: an
  # appended SystemMaxUse line only wins because journald keeps the last one and
  # the host merges after its imports -- true, but invisible when it stops being
  # true.
  base.journald.systemMaxUse = "2G";

  # disko creates the arrays and LVs but does not configure the initrd to
  # assemble them at boot; without swraid the root filesystem is never found.
  boot.swraid.enable = true;
  # boot.swraid writes an mdadm.conf with neither MAILADDR nor PROGRAM, which
  # nixpkgs warns will crash mdmon. RAID1 with 1.2 metadata never starts mdmon,
  # so this is noise today — but noise that hides the next real mdadm warning.
  boot.swraid.mdadmConf = ''
    MAILADDR root
  '';
  # services.lvm drives boot.initrd.services.lvm.enable (which otherwise only
  # follows services.lvm.enable). Asserted in the task's verification step --
  # a missing LVM in the initrd is a panic on a box whose only console is IP-KVM.
  services.lvm.enable = true;
  boot.initrd.availableKernelModules = [
    "nvme"
    "raid1"
    "dm-mod"
  ];
  # Keep the OVH-generated boot entry working: disko formats a fresh ESP and
  # base.nix installs systemd-boot into it.
  boot.loader.systemd-boot.configurationLimit = 5;

  # Canary ring, auto-confirm: titan is the only WAN-reached host, so a bad
  # deploy is caught by its own health gate rather than by a human at 3am.
  # Revisit confirmerMode when it holds workloads worth a manual gate (spec D10).
  cominGitOps = {
    enable = true;
    branch = "main";
    confirmerMode = "auto";
    hermesEnable = false;
    healthGate = {
      enable = true;
      # No iSCSI on titan (no Longhorn), and halogen-flash is llm01-only.
      checks = [
        "route"
        "k3s"
        "current-system"
      ];
    };
  };

  # comin.nix opens 4243 globally, which is harmless on the fleet (firewall off)
  # but would publish the exporter on a host whose firewall is up. public-host.nix
  # already accepts 4243 from the mesh only, and its assertion refuses the build
  # if a mesh port ever reaches the global allowlist -- this is what keeps that
  # assertion green. Plain false, not mkForce: comin.nix sets this at mkDefault
  # priority precisely so a firewalled host can refuse it without a force that
  # no later module could legitimately override.
  services.comin.exporter.openFirewall = false;

  system.stateVersion = "26.05";
}
