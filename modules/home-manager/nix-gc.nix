{ config, ... }:

# Weekly Nix store garbage collection for the MacBooks.
#
# Home Manager manages per-user LaunchAgents declaratively; macOS runs them as
# the logged-in user, while the store GC itself is handled by the Nix daemon.
# Deliberately plain `nix-collect-garbage` (no `--delete-older-than`): Nix
# 2.32.3 aborts on non-monotonic generation timestamps, and the repo's
# modules/home-manager/base.nix already prunes old profile generations to
# current + 2.
{
  launchd.agents.nix-gc = {
    enable = true;
    config = {
      ProgramArguments = [
        "/nix/var/nix/profiles/default/bin/nix-collect-garbage"
      ];
      StartCalendarInterval = [
        {
          Weekday = 0;
          Hour = 4;
          Minute = 0;
        }
      ];
      EnvironmentVariables.PATH = "/nix/var/nix/profiles/default/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin";
      RunAtLoad = false;
      Nice = 10;
      StandardOutPath = "${config.home.homeDirectory}/Library/Logs/nix-gc.log";
      StandardErrorPath = "${config.home.homeDirectory}/Library/Logs/nix-gc.err";
    };
  };
}
