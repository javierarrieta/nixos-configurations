# The same workspace dotfiles as ../coder-workspace, for the workspaces Coder
# provisions on titan (k8s pods, ../k8s-titan coder/templates/dev) rather than in
# llm01's podman. Everything is shared except how pi reaches halogen.
#
# Why a second flake attribute instead of one config that figures it out at
# runtime: pi.baseUrl is baked into ~/.pi/agent/models.json by the activation
# script in modules/home-manager/dev-tools.nix, and that merge lets the *declared*
# value win over whatever is already in the file (`.[0] * .[1]`, declared is [1]).
# A hand-edit of models.json to point pi somewhere reachable is therefore silently
# reverted on the next `home-manager switch`. So the value has to be decided at
# eval time, and eval time only knows which flake attribute it is building.
let
  base = import ../coder-workspace/userOptions.nix;
in
base
// {
  # Merged per-key rather than with a plain `//` on the whole attrset: `//` would
  # replace `pi` wholesale and drop any future `pi.enable` the base grows, which is
  # exactly the kind of silent loss this file exists to prevent.
  pi = (base.pi or { }) // {
    # halogen runs on llm01 with `--network=host`, bound 0.0.0.0 on :8731, and is
    # reached from here over the WireGuard mesh: titan's only path into the home
    # LAN is the OPNsense peer advertising 192.168.0.0/24
    # (hosts/titan/configuration.nix). Checked from a `dev` workspace pod on
    # 2026-10-12: `curl http://192.168.0.29:8731/health` -> 200.
    #
    # This is the same address the non-workspace hosts get from the default in
    # dev-tools.nix, which is why it looks redundant. It is not: the default is
    # correct here by coincidence of value, and stating it keeps the reason --
    # the mesh route -- next to the thing that depends on it.
    #
    # The podman value is unusable in a k8s pod. `host.containers.internal` is
    # injected by podman's own DNS and is not a kubernetes thing at all; from this
    # pod it fails to resolve outright (socket.gaierror), which is what broke pi
    # here before this file existed.
    baseUrl = "http://192.168.0.29:8731/v1";

    # The classifier endpoint (2026-12-14). jev runs in this same cluster, so the
    # in-cluster Service is the route: `apps`/jev, port 80, ClusterIP
    # (k8s-titan apply/50-apps/jev/jev.yaml). Same-path alternative is the public
    # default, but that egresses to the ingress and back for a call this file's own
    # §2b row measures at p95 <= 1 s; the pod-to-service trip is milliseconds.
    classifier.baseUrl = "http://jev.apps.svc.cluster.local/v1";

    # No keychain here (Linux pod) and no sops-nix (this is a home-manager-only
    # workspace), so the key is a file in the workspace's persistent home, created
    # once per workspace. It is runtime state like the MacBooks' keychain entry, and
    # nothing in Nix verifies it:
    #
    #   security find-generic-password -a javier -s jev-classifier -w \
    #     | coder ssh <workspace> -- 'mkdir -p /home/coder/.config/jev && umask 077 && cat > /home/coder/.config/jev/classifier-key'
    #
    # Missing or unreadable file does NOT disable the detector: it registers and then
    # every hit takes the fail-open "unavailable" path (one notice per session). Prove
    # it before trusting it with the status probe in the design doc's §6.1 table.
    classifier.apiKey = "!cat /home/coder/.config/jev/classifier-key";
  };
}
