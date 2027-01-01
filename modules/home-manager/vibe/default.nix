{
  config,
  pkgs,
  unstablePkgs,
  lib,
  userOptions,
  ...
}:

let
  tomlFormat = pkgs.formats.toml { };
  # Coder workspaces get Vibe from their image; HM still owns its configuration.
  configOnly = userOptions.configOnly or false;
  piSecretScanner = ../pi/extensions/pi-secret-guard-scanner.ts;
  gitSecretGuard = ./hooks/git-secret-guard.mjs;
  gitSecretHook =
    action:
    pkgs.writeShellScript "vibe-git-secret-guard-${action}" ''
      set -eu
      export PI_SECRET_SCANNER="${piSecretScanner}"
      exec ${pkgs.bun}/bin/bun "${gitSecretGuard}" ${action} "$@"
    '';

  # core.hooksPath replaces the repository's .git/hooks directory. Install a
  # wrapper for every standard hook so the non-scanning hooks can still invoke
  # the repository's original hook instead of silently disappearing.
  gitHookNames = [
    "applypatch-msg"
    "pre-applypatch"
    "post-applypatch"
    "pre-commit"
    "pre-merge-commit"
    "prepare-commit-msg"
    "commit-msg"
    "post-commit"
    "pre-rebase"
    "post-checkout"
    "post-merge"
    "pre-push"
    "pre-receive"
    "update"
    "proc-receive"
    "post-receive"
    "post-update"
    "reference-transaction"
    "push-to-checkout"
    "pre-auto-gc"
    "post-rewrite"
    "sendemail-validate"
    "fsmonitor-watchman"
    "post-index-change"
  ];
  # Global Git hooks are part of the full module, not the configOnly workspace
  # configuration, which gets Vibe and its runtime from the workspace image.
  gitHookFiles = lib.optionalAttrs (!configOnly) (
    builtins.listToAttrs (
      map (action: {
        name = ".config/git/hooks/${action}";
        value = {
          source = gitSecretHook action;
        };
      }) gitHookNames
    )
  );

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

  reviewerAgent = {
    agent_type = "agent";
    display_name = "Reviewer";
    description = "Approval-gated maintainer review of the current Git changes.";
    instructions = ''
      Review the current Git changes as a maintainer.

      First inspect the repository instructions, git status, and the complete
      diff. Read the surrounding implementation and relevant tests before
      judging a change. Look for correctness bugs, security problems,
      regressions, missing tests, and inconsistencies with the repository's
      conventions. Prioritize actionable findings over style preferences.

      Report each finding with severity, a concise explanation, and an exact
      file and line reference when possible. If there are no findings, say so
      and mention any remaining testing uncertainty.

      Shell access is approval-gated rather than read-only. Do not edit,
      create, delete, stage, commit, push, or otherwise mutate files as part
      of the review. Do not treat the absence of a test as a defect when the
      change is configuration-only unless the behavior is unvalidated or
      risky.
    '';
    disabled_tools = [
      "edit"
      "write_file"
    ];
    tools = {
      bash = {
        permission = "ask";
      };
    };
  };

  vibeConfig = {
    # Vibe scans each skill root one level deep. Home Manager links the
    # superpowers collection at ~/.agents/skills/superpowers, so search its
    # child directories to expose each skill, including brainstorming.
    skill_paths = [ "${userOptions.userHome}/.agents/skills/superpowers" ];

    # Auto-run calls Vibe classifies as safe while keeping risky commands and
    # sensitive reads as visible decisions.
    default_approval_policy = "smart-approve";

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

  # Keep this binding in let: the module's attribute set is not recursive.
  # Code review plugin: ports pi-review and pi-review-loop functionality.
  # Installed as a Vibe plugin under ~/.vibe/plugins/code-review/.
  codeReviewPlugin = pkgs.runCommand "vibe-code-review-plugin" { } ''
    mkdir -p $out
    cp -r ${./plugins/code-review}/. $out/
  '';
in
{
  # configOnly workspaces already provide Vibe in their image. HM still manages
  # the configuration without adding Vibe itself to the Home Manager profile.
  home.packages = lib.optionals (!configOnly) [ unstablePkgs.mistral-vibe ];

  # Install the deterministic half of Pi's outbound secret guard as ordinary
  # Git hooks. This protects commits and pushes even when no agent is running.
  # A repository-local core.hooksPath (for example Husky or Lefthook) takes
  # precedence over this global setting and must chain these hooks itself.
  programs.git.settings.core.hooksPath = lib.mkIf (
    !configOnly
  ) "${userOptions.userHome}/.config/git/hooks";

  # Vibe's native agent profile is the portable equivalent of Pi's one-shot
  # review extension. It is opt-in via `/agent reviewer` or `vibe --agent
  # reviewer`; the normal coding agent remains the default. File-editing tools
  # are disabled; bash remains approval-gated rather than read-only.
  # Vibe writes credentials, sessions and mutable state under ~/.vibe. Only the
  # declarative config is managed here, so `vibe --setup` remains usable.
  home.file = {
    ".vibe/config.toml".source = tomlFormat.generate "vibe-config.toml" vibeConfig;
    ".vibe/agents/reviewer.toml".source = tomlFormat.generate "vibe-reviewer.toml" reviewerAgent;
    ".vibe/plugins/code-review" = {
      source = codeReviewPlugin;
      force = true;
    };
  }
  // gitHookFiles;

  # Vibe reads ~/.vibe/AGENTS.md as its global instructions. Symlink it to the
  # pi local copy so both agents share the same file -- including any local
  # edits that have drifted from the declared source. The target is a runtime
  # path created by the pi module's activation, so this must be ordered after
  # piAgentConfig. home.file cannot express this: its sources must be Nix store
  # paths, not runtime home-directory paths.
  #
  # NOTE: this creates a dependency of the vibe module on the pi module. If the
  # pi module is ever removed or renamed, this activation entry breaks. Tracked
  # in a GitHub issue.
  home.activation.vibeAgentsMd = lib.hm.dag.entryAfter [ "piAgentConfig" ] ''
    _vibe_agents="${config.home.homeDirectory}/.vibe/AGENTS.md"
    _pi_agents="${config.home.homeDirectory}/.pi/agent/AGENTS.md"
    if [ -z "''${DRY_RUN:-}" ]; then
      mkdir -p "$(dirname "$_vibe_agents")"
      ln -sfn "$_pi_agents" "$_vibe_agents"
    fi
  '';
}
