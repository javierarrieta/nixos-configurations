{
  pkgs,
  unstablePkgs,
  userOptions,
  ...
}:

let
  tomlFormat = pkgs.formats.toml { };
  piSecretScanner = ../pi/extensions/pi-secret-guard-scanner.ts;
  gitSecretGuard = ./hooks/git-secret-guard.mjs;
  gitSecretHook =
    action:
    pkgs.writeShellScript "vibe-git-secret-guard-${action}" ''
      set -eu
      export PI_SECRET_SCANNER="${piSecretScanner}"
      exec ${pkgs.bun}/bin/bun "${gitSecretGuard}" ${action} "$@"
    '';

  # Vibe resolves file-tool patterns against absolute paths. Keep this tied to
  # the Home Manager user's home rather than duplicating the macOS path.
  sopsKeysPath = "${userOptions.userHome}/.config/sops/**";
  codeDir = userOptions.codeDir;
  codeDirPatterns = [
    codeDir
    "${codeDir}/**"
  ];

  # Vibe's sensitive-file checks are an approval boundary, not a sandbox. Keep
  # them deliberately conservative for the same credential-bearing paths that
  # Pi's secret guard treats specially. The defaults are repeated because
  # setting these lists replaces Vibe's built-in defaults.
  sensitivePatterns = [
    "**/.env"
    "**/.env.*"
    "**/.env~"
    "**/.envrc"
    "**/.envrc.*"
    "**/.envrc~"
    "**/secrets/**"
    "**/*.pem"
    "**/*.key"
    "**/*_host_key*"
    "**/.aws/**"
    "**/.pi/agent/auth.json"
    "**/.vibe/.env"
    sopsKeysPath
  ];

  vibeConfig = {
    # Match Pi's operator-in-the-loop workflow. Edits may be proposed, but
    # commands and sensitive reads should remain visible decisions.
    default_approval_policy = "ask";

    # Home Manager owns the installed version; Vibe must not mutate itself.
    enable_update_checks = false;

    # Do not export anonymous telemetry from this infrastructure workstation.
    enable_telemetry = false;

    # The agent may ask before leaving the checkout, rather than silently
    # traversing adjacent repositories or the user's home directory.
    outside_workdir = "ask";

    # Pi's shared Halogen endpoint is bounded to avoid a review swarm consuming
    # every available KV slot. Keep Vibe's default delegation similarly small.
    max_subagents = 4;
    max_concurrent_subagents = 2;

    tools = {
      read_file = {
        # Hard-deny the SOPS age-key directory; approval cannot override this.
        denylist = [ sopsKeysPath ];
        # Repositories under $CODE_DIR are trusted working material, including
        # paths outside the current repository's worktree.
        allowlist = codeDirPatterns;
        sensitive_patterns = sensitivePatterns;
      };
      write_file = {
        denylist = [ sopsKeysPath ];
        allowlist = codeDirPatterns;
        sensitive_patterns = sensitivePatterns;
      };
      edit = {
        denylist = [ sopsKeysPath ];
        allowlist = codeDirPatterns;
        sensitive_patterns = sensitivePatterns;
      };
      bash = {
        sensitive_file_patterns = sensitivePatterns;
        # Bash denylist entries match command prefixes, not paths, so the
        # code-directory allowlist cannot be expressed for Bash. Keep shell
        # access outside the worktree interactive rather than blocking it;
        # direct file tools above allow $CODE_DIR without prompting.
        outside_workdir = "ask";
      };
    };
  };
in
{
  home.packages = [ unstablePkgs.mistral-vibe ];

  # Install the deterministic half of Pi's outbound secret guard as ordinary
  # Git hooks. This protects commits and pushes even when no agent is running.
  programs.git.settings.core.hooksPath = "${userOptions.userHome}/.config/git/hooks";

  home.file.".config/git/hooks/pre-commit".source = gitSecretHook "pre-commit";
  home.file.".config/git/hooks/pre-push".source = gitSecretHook "pre-push";

  # Vibe writes credentials, sessions and mutable state under ~/.vibe. Only the
  # declarative config is managed here, so `vibe --setup` remains usable.
  home.file.".vibe/config.toml".source = tomlFormat.generate "vibe-config.toml" vibeConfig;
}
