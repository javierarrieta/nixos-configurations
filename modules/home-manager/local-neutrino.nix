{ pkgs, ... }:

# Fermion Research's Neutrino-2, started on demand rather than by a LaunchAgent.
#
# `neutrino-server` serves the OpenAI-compatible endpoint in the foreground;
# Ctrl-C stops it. Port 8001 is used on every MacBook because 8000 is omlx on
# macbookpro and 8081 is the autocomplete server. The pi provider with the same
# address lives under `pi.extraProviders.local-neutrino` in the userOptions.nix
# of the hosts where pi is enabled; oracle disables pi and gets only the
# package and alias.
#
# The first run downloads ~4.84 GB of weights plus the 131 MB draft head into
# ~/.fermion/models (override with FERMION_HOME); none of that lives in the Nix
# store.
{
  home.packages = [ pkgs.fermion ];

  programs.fish.shellAliases."neutrino-server" =
    "fermion serve neutrino-2 --host 127.0.0.1 --port 8001 --ctx 131k --kv auto";
}
