{
  config,
  lib,
  pkgs,
  ...
}:

let
  checks = config.cominGitOps.healthGate.checks;
  hasCheck = name: builtins.elem name checks;

  envFile = lib.optionalString (
    config.sops.secrets ? "${config.networking.hostName}/network_env"
  ) config.sops.secrets."${config.networking.hostName}/network_env".path;

  # Same placeholder detection as static-network.nix: vars.nix either carries
  # "$..." placeholders resolved at runtime from the SOPS network_env secret,
  # or real values baked in at eval time (k8s-pi*, which have no network_env).
  isPlaceholder = s: lib.hasPrefix "$" s;
  # Shell reference for the expected gateway. MUST be a single $ (no \$
  # escaping): inside an indented Nix string the backslash survives eval, so
  # "\$DEFAULT_GATEWAY" reaches grep as match-text containing a literal '$'
  # instead of expanding at runtime.
  defaultGatewayRef =
    if isPlaceholder config.staticNetwork.defaultGateway then
      "$DEFAULT_GATEWAY"
    else
      config.staticNetwork.defaultGateway;

  routeFlagsStr =
    if config.staticNetwork.routeFlags == [ ] then
      ""
    else
      lib.concatStringsSep " " config.staticNetwork.routeFlags + " ";

  routeCheckBody = ''
    if ! ${pkgs.iproute2}/bin/ip route show default | ${pkgs.gnugrep}/bin/grep -q "default via ${defaultGatewayRef} dev ${config.staticNetwork.interface}"; then
      log "no correct default route — healing"
      ${pkgs.iproute2}/bin/ip route replace ${routeFlagsStr}default via "${defaultGatewayRef}" dev ${config.staticNetwork.interface}
    fi
  '';

  # Placeholder hosts: $DEFAULT_GATEWAY only exists after sourcing network_env
  # and the script runs under `set -u`, so source BEFORE the test — which also
  # lets the heal branch rely on the sourced vars. Literal-gateway hosts need
  # no sourcing; if a placeholder host lost its env file, skip the check with a
  # log instead of expanding unset vars.
  routeCheck = lib.optionalString (hasCheck "route") (
    if envFile != "" then
      lib.replaceStrings [ "\n" ] [ "\n  " ] ''
        if [ -f "${envFile}" ]; then
          . "${envFile}"
          ${routeCheckBody}
        else
          log "network_env not found at ${envFile} — cannot check/heal route"
        fi
      ''
    else
      routeCheckBody
  );

  k3sCheck = lib.optionalString (hasCheck "k3s") ''
    if ! ${pkgs.systemd}/bin/systemctl is-active --quiet k3s; then
      log "k3s not active — resetting and starting"
      ${pkgs.systemd}/bin/systemctl reset-failed k3s
      ${pkgs.systemd}/bin/systemctl start k3s
    fi
  '';

  # halogen-flash (mode "all"): active + /health answering on the configured
  # API port. /health only answers once the checkpoint is resident, and a weight
  # load takes minutes, so the window is generous and configurable
  # (cominGitOps.healthGate.halogenWarmupSec) rather than a fixed 30 min -- a
  # fixed window rolls back a deploy whose model is merely still loading.
  # It no longer has to outlast a weights transfer: since halogen-flash 21a686c
  # a download.revision change fetches in a background unit and the deploy
  # returns immediately.
  halogenFlashCheck =
    lib.optionalString (hasCheck "halogen-flash" && config.services.halogenFlash.enable)
      ''
        i=0
        until ${pkgs.systemd}/bin/systemctl is-active --quiet halogen-flash \
            && ${pkgs.curl}/bin/curl -fsS --max-time 10 http://127.0.0.1:${toString config.services.halogenFlash.port}/health >/dev/null; do
          if [ $i -ge ${toString config.cominGitOps.healthGate.halogenWarmupSec} ]; then
            log "halogen-flash not healthy after ${toString config.cominGitOps.healthGate.halogenWarmupSec}s warmup (active + :${toString config.services.halogenFlash.port} /health) — rolling back"
            rollback_and_suspend "halogen-flash unhealthy"
            exit 0
          fi
          ${pkgs.coreutils}/bin/sleep 10; i=$((i + 10))
        done
      '';

  # crucible: active + /health answering on the configured port. crucible's
  # OpenAI-compatible endpoint is OpenAI-shaped, but the served id is set by
  # services.crucible.modelName, so /health is the readiness signal. The curl
  # carries an explicit Host header because crucible's DNS-rebind guard rejects
  # requests whose Host is not in allowedHosts (loopback default); the gate runs
  # on-host, so `localhost` is always allowed. Unlike halogen, crucible.service
  # refuses to start until its pinned weights are on disk, so on a first deploy
  # the service is down for the whole background weight transfer -- the warmup
  # window (crucibleWarmupSec) must cover that, not just the model load.
  # nginx must also be active: it is the edge presenting 8731 to clients and
  # forwarding to crucible on loopback, so checking crucible alone would log
  # "health gate OK" while every client is locked out if nginx failed to bind.
  crucibleCheck = lib.optionalString (hasCheck "crucible" && config.services.crucible.enable) ''
    i=0
    until ${pkgs.systemd}/bin/systemctl is-active --quiet crucible \
        && ${pkgs.systemd}/bin/systemctl is-active --quiet nginx \
        && ${pkgs.curl}/bin/curl -fsS --max-time 10 -H 'Host: localhost' http://127.0.0.1:${toString config.services.crucible.port}/health >/dev/null; do
      if [ $i -ge ${toString config.cominGitOps.healthGate.crucibleWarmupSec} ]; then
        log "crucible not healthy after ${toString config.cominGitOps.healthGate.crucibleWarmupSec}s warmup (active + :${toString config.services.crucible.port} /health) — rolling back"
        rollback_and_suspend "crucible unhealthy"
        exit 0
      fi
      ${pkgs.coreutils}/bin/sleep 10; i=$((i + 10))
    done
  '';

  # Stop the unit before removing its rootless container. The runuser path is
  # needed because the health gate runs as root while Podman storage belongs
  # to the Jev user. Failed starts are cleaned here as well as by systemd.
  jevCleanup = lib.optionalString (hasCheck "jev" && config.services.jev.enable) ''
    ${pkgs.systemd}/bin/systemctl stop jev.service >/dev/null 2>&1 || true
    if [ "${config.services.jev.user}" != "root" ]; then
      ${pkgs.util-linux}/bin/runuser -u ${config.services.jev.user} -- \
        env HOME=${config.services.jev.podmanHome} \
        XDG_RUNTIME_DIR=/run/user/${toString config.users.users.${config.services.jev.user}.uid} \
        ${config.virtualisation.podman.package}/bin/podman rm -f --ignore jev \
        >/dev/null 2>&1 || log "jev container cleanup failed"
    else
      ${config.virtualisation.podman.package}/bin/podman rm -f --ignore jev \
        >/dev/null 2>&1 || log "jev container cleanup failed"
    fi
  '';

  # A successful switch requires both the loopback endpoint and, when enabled,
  # the nginx edge. The edge allowlist includes localhost, so use it explicitly.
  jevCheck = lib.optionalString (hasCheck "jev" && config.services.jev.enable) (
    let
      proxyCheck = lib.optionalString config.services.jev.proxyEnable ''
        ${pkgs.systemd}/bin/systemctl is-active --quiet nginx || return 1
        ${pkgs.curl}/bin/curl -fsS --max-time 10 -H 'Host: localhost' \
          http://127.0.0.1:${toString config.services.jev.proxyPort}/health >/dev/null || return 1
      '';
    in
    ''
      jev_healthy() {
        ${pkgs.systemd}/bin/systemctl is-active --quiet jev || return 1
        ${pkgs.curl}/bin/curl -fsS --max-time 10 \
          http://127.0.0.1:${toString config.services.jev.port}/health >/dev/null || return 1
        ${proxyCheck}
        return 0
      }
      i=0
      until jev_healthy; do
        if [ $i -ge ${toString config.cominGitOps.healthGate.jevWarmupSec} ]; then
          log "jev not healthy after ${toString config.cominGitOps.healthGate.jevWarmupSec}s warmup — rolling back"
          rollback_and_suspend "jev unhealthy"
          exit 0
        fi
        ${pkgs.coreutils}/bin/sleep 10; i=$((i + 10))
      done
    ''
  );

  # A switch that dies mid-activation (e.g. iscsid.socket refusing to start on
  # a stale node db, seen 2026-08-26 on k8s-node05) leaves home-manager files
  # updated while /run/current-system stays old; a later GC then deletes the
  # rolled-back generation's binaries. Catch the iSCSI variant here: heal once,
  # roll back if still broken. Only active on hosts with openiscsi.enable.
  # iscsiadm exit codes are load-bearing and must not be collapsed into
  # "non-zero = sick":
  #   0  -> db readable, records present
  #   21 -> "No records found". A perfectly valid steady state on a host that
  #         runs no host-level iSCSI. Longhorn is INVISIBLE to this check: it logs
  #         into its own targets with the initiator bundled in its instance-manager
  #         pods and never writes to /etc/iscsi, so a node can carry dozens of
  #         healthy Longhorn engines with an empty host db (verified 2026-09-21 on
  #         k8s-server01: `-m node` -> 21, `-m session` -> 21, empty
  #         /etc/iscsi/nodes, 20 Longhorn pods running).
  #   *  -> genuine failure needing attention, e.g. 6 = cannot create
  #         /run/lock/iscsi/lock, or an unparseable db from a version skew.
  # Treating 21 as unhealthy made this gate wipe /etc/iscsi/nodes on every deploy;
  # nothing repopulates it via discovery, so the re-check returned 21 again and the
  # gate rolled back EVERY deployment on such hosts from 2026-08-29 onward while
  # still reporting comin status "done".
  iscsiCheck = lib.optionalString (hasCheck "iscsi" && config.openiscsi.enable) ''
    rc=0
    ${pkgs.openiscsi}/bin/iscsiadm -m node >/dev/null 2>&1 || rc=$?
    if [ "$rc" -eq 21 ]; then
      log "iscsi node db empty (exit 21) — no host-level iSCSI on this host, treating as healthy"
    elif [ "$rc" -ne 0 ]; then
      # Guard the wipe. Kernel sessions outlive the on-disk records, so deleting
      # /etc/iscsi/nodes underneath a live session leaves the volume attached now
      # but unable to auto-login after the next reboot — a storage outage queued up
      # weeks later by an unrelated config deploy. Never wipe while sessions are up.
      sess=0
      ${pkgs.openiscsi}/bin/iscsiadm -m session >/dev/null 2>&1 || sess=$?
      if [ "$sess" -eq 0 ]; then
        log "iscsiadm -m node failed (exit $rc) with ACTIVE sessions — refusing to wipe, rolling back"
        rollback_and_suspend "iscsi db unreadable while sessions active (exit $rc)"
        exit 0
      fi
      log "iscsiadm -m node failing (exit $rc) — healing stale node db"
      ${pkgs.systemd}/bin/systemctl stop iscsid.socket iscsid.service
      ${pkgs.coreutils}/bin/rm -rf /etc/iscsi/nodes /etc/iscsi/send_targets
      ${pkgs.coreutils}/bin/mkdir -p /etc/iscsi/nodes /etc/iscsi/send_targets
      ${pkgs.systemd}/bin/systemctl start iscsid.service iscsid.socket
      ${pkgs.coreutils}/bin/sleep 5
      rc=0
      ${pkgs.openiscsi}/bin/iscsiadm -m node >/dev/null 2>&1 || rc=$?
      if [ "$rc" -ne 0 ] && [ "$rc" -ne 21 ]; then
        rollback_and_suspend "iscsi unhealthy after heal (exit $rc)"
        exit 0
      fi
    fi
  '';

  # /run/current-system can legitimately lag behind the last comin-switched
  # generation right after a boot (boot entry vs last switch); that mismatch
  # caused false rollbacks on 2026-08-18/21. Give the machine 10 min of uptime
  # before enforcing this check.
  currentSystemCheck = ''
    uptime_s=$(cut -d. -f1 /proc/uptime)
    if [ "$uptime_s" -lt 600 ]; then
      log "up $uptime_s s — skipping current-system check (post-boot grace period)"
    else
      current=$(${pkgs.coreutils}/bin/readlink /run/current-system)
      expected=$(${config.services.comin.package}/bin/comin status --json 2>/dev/null \
        | ${pkgs.jq}/bin/jq -r '.deployer.deployment.generation.out_path // empty')

      if [ -n "$expected" ] && [ "$current" != "$expected" ]; then
        log "current-system ($current) != switched ($expected) — rolling back"
        rollback_and_suspend "current-system != switched generation"
        exit 0
      fi
    fi
  '';

  healthGate = pkgs.writeShellScriptBin "comin-health-gate" healthGateText;
  healthGateText = ''
    set -u
    LOG=/var/log/comin-health-gate.log
    log() { echo "$(date -u +%FT%TZ) $*" >> "$LOG"; }

    ${pkgs.coreutils}/bin/mkdir -p /var/log

    FLAG_DIR=/var/lib/comin-health-gate
    RETRY_FLAG="$FLAG_DIR/failed-retry-pending"
    ${pkgs.coreutils}/bin/mkdir -p "$FLAG_DIR"

    rollback_and_suspend() { # reason
      local reason="$1"
      local current prev
      current=$(${pkgs.coreutils}/bin/readlink /run/current-system)
      prev=$(${config.services.comin.package}/bin/comin status --json 2>/dev/null \
        | ${pkgs.jq}/bin/jq -r --arg cur "$current" '[.store.deployments[] | select(.status == "done" and .generation.out_path != $cur) | .generation.out_path] | .[0] // empty' 2>/dev/null)
      # Clean up the newly-attempted Jev container BEFORE any rollback switch:
      # the previous generation may itself enable Jev, and its switch starts
      # jev.service. Running cleanup after the switch would stop the service
      # and remove the container the rolled-back generation just started.
      ${jevCleanup}
      if [ -n "$prev" ] && [ "$prev" != "$current" ] && [ -x "$prev/bin/switch-to-configuration" ]; then
        log "rolling back to $prev ($reason)"
        ${pkgs.nix}/bin/nix-env --profile /nix/var/nix/profiles/system-profiles/comin --set "$prev"
        if ! "$prev/bin/switch-to-configuration" switch >> "$LOG" 2>&1; then
          log "rollback switch failed ($reason); continuing cleanup and suspension"
        fi
      elif [ -n "$prev" ] && [ ! -x "$prev/bin/switch-to-configuration" ]; then
        # Rollback target was garbage-collected (seen 2026-08-21) — switching to
        # it would fail anyway; keep the running system and just suspend.
        log "rollback target $prev not usable ($reason) — suspending without rollback"
      else
        log "no previous generation to roll back to ($reason)"
      fi
      ${config.services.comin.package}/bin/comin suspend
    }

    case "$COMIN_STATUS" in
      failed)
        # Never roll back on a failed switch (half-activated system is unsafe
        # to re-switch), but do not just suspend either: heal what we can,
        # then retry once so transient dbus-broker reload timeouts self-recover.
        log "deployment FAILED: $COMIN_ERROR_MSG — running pre-suspend healing"
        ${routeCheck}
        ${k3sCheck}
        ${jevCleanup}
        if [ -f "$RETRY_FLAG" ]; then
          ${pkgs.coreutils}/bin/rm -f "$RETRY_FLAG"
          log "already retried after this failure — suspending comin"
          ${config.services.comin.package}/bin/comin suspend
          exit 0
        fi
        ${pkgs.coreutils}/bin/touch "$RETRY_FLAG"
        log "retrying same generation once (comin deployment submit-latest)"
        ${config.services.comin.package}/bin/comin deployment submit-latest >> "$LOG" 2>&1
        exit 0
        ;;
      done)
        # Success resets the bounded-retry counter for future failures.
        ${pkgs.coreutils}/bin/rm -f "$RETRY_FLAG"
        ;;
      *)
        exit 0
        ;;
    esac

    log "deployment done (sha=$COMIN_GIT_SHA) — running health gate"

    ${routeCheck}
    ${k3sCheck}
    ${halogenFlashCheck}
    ${crucibleCheck}
    ${jevCheck}
    ${iscsiCheck}
    ${currentSystemCheck}

    log "health gate OK"
  '';
in
{
  config = lib.mkIf config.cominGitOps.healthGate.enable {
    # The gate must live at a CONSTANT path: comin's deployer caches
    # postDeploymentCommand (a store path) in its yaml at daemon startup and
    # runs it after every deploy. If the daemon outlives its source
    # generation (comin keeps only 3 deployment profiles), nix-sweep's GC
    # deletes that generation's gate copy and the cached path goes dead —
    # the gate then silently stops running (fork/exec ENOENT, seen
    # 2026-08-29 on the fleet ring). The system-environment path is
    # GC-protected by the system profile and always resolves to the
    # current generation's gate, even when an old daemon deploys it.
    environment.systemPackages = [ healthGate ];
    services.comin.postDeploymentCommand = "/run/current-system/sw/bin/comin-health-gate";
  };
}
