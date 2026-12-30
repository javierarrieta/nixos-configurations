{
  pkgs,
  unstablePkgs,
  userOptions,
  ...
}:

let
  tomlFormat = pkgs.formats.toml { };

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

  # Vibe's native agent profile is the portable equivalent of Pi's one-shot
  # review extension. It is opt-in via `/agent reviewer` or `vibe --agent
  # reviewer`; the normal coding agent remains the default. File-editing tools
  # are disabled; bash remains approval-gated rather than read-only.
  home.file.".vibe/agents/reviewer.toml".source =
    tomlFormat.generate "vibe-reviewer.toml" reviewerAgent;

  # Vibe writes credentials, sessions and mutable state under ~/.vibe. Only the
  # declarative config is managed here, so `vibe --setup` remains usable.
  home.file.".vibe/config.toml".source = tomlFormat.generate "vibe-config.toml" vibeConfig;
}
