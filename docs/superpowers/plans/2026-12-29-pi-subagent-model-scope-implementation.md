# Reviewer Subagent Model Scope Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Enforce the approved reviewer-only inherited-model policy through native `pi-subagents@0.76.0` and prove it with regression tests.

**Architecture:** Add `subagents.modelScope` to the existing Nix-rendered Pi `settings.json`; pi-subagents reads that settings-level key, not the separate extension `config.json`. Activation must replace the complete declared `subagents.modelScope` subtree when merging settings so a legacy global scope cannot survive. The regression test renders the real `coder-workspace` activation, applies its own settings-merge filter to a fixture containing a legacy global scope, and drives the pinned package's model-resolution functions without spawning a child or making a network request.

**Tech Stack:** NixOS/Home Manager, Nix JSON formatter, Bash, Bun, `pi-subagents@0.76.0`.

**Spec:** `docs/superpowers/specs/2026-12-29-pi-subagent-model-scope-design.md`

## Global Constraints

- Use the existing `npm:pi-subagents@0.76.0` pin; do not add a dispatch wrapper or a new extension.
- The only policy is `enforce = true`, `strict = true`, and `agents.reviewer.allow = [ "inherit" ]` under `piSettings.subagents.modelScope`.
- `inherit` means the current parent session model. It does not mean local-only; a local-only policy requires a separate operator decision and exact model ID.
- Do not change the parent default model, model catalogs, `piZdrRemoteModels`, `piScopedRemoteModels`, `modules/home-manager/pi/AGENTS.md`, secret routing, or live host configuration.
- No commit, push, PR merge, Nix switch, or live reload is authorized by this plan. Ask for each separately.
- At the 2026-12-29 #265 merge, GitHub `main` was `1f938ad8ed75d1ee091432a0fd6edb5e91f9d77c` (squash merge), while the local cached `origin/main` was still `a3b2a0a`. Refresh and verify `origin/main` before rebasing; never use the stale cached ref as the implementation base.

## Review Focus

1. Effective merged settings must contain the reviewer-scoped block and no global `modelScope.allow`; a legacy global scope must not survive activation — pinned by `rendered settings declare the reviewer-only scope` in Task 1.
2. An explicit `opencode-go/qwen3.8-max` reviewer override must be rejected — pinned by `reviewer rejects an explicit unapproved model` in Task 1.
3. An inherited out-of-scope model must be rejected under `strict`, while an omitted override inherits the parent — pinned by `strict scope rejects an inherited out-of-scope model` and `reviewer inherits the current parent model` in Task 1.
4. Other agents must retain their existing model behavior — pinned by `other agents keep their existing model behavior` in Task 1.
5. A missing parent model and a changed pinned runtime must fail closed rather than silently passing or testing another version — pinned by `reviewer fails closed without a parent model` in Task 1 and the version check in Task 1's wrapper.

## Pre-flight: rebase the design branch

- [ ] **Step 1: Rebase locally onto verified current main**

  First run `git status -sb` in `/home/coder/wt-nixos-configurations-pi-model-scope`. The current review state includes an unstaged tracked edit to the design spec. The operator must explicitly land or stash that edit before continuing; if any tracked files are modified, stop and ask the operator rather than rebasing or discarding the edit. An untracked plan file does not block the rebase.

  Once no tracked files are modified, run:

  ```bash
  timeout 30 git fetch origin main
  git rebase origin/main
  git status -sb
  git log -1 --oneline origin/main
  ```

  Expected: the fetch succeeds and `origin/main` is `1f938ad8ed75d1ee091432a0fd6edb5e91f9d77c` or a newer verified commit; the design commit is replayed onto that base, no tracked files are modified, and the only worktree change is this untracked plan file. Record the actual `origin/main` SHA and do not claim a fresh fetch if it was not fetched. If Git requires browser authentication, stop and hand the printed URL to the operator rather than retrying. Do not push the rewritten branch yet.

## Task 1: Add the red regression test and its entry point

**Files:**
- Create: `scripts/pi-subagent-model-scope-tests.mjs`
- Create: `scripts/pi-subagent-model-scope-tests.sh`

**Interfaces:**
- Consumes: `PI_SUBAGENTS_DIR` (package root), `PI_SETTINGS_JSON` (effective merged Pi settings path), and `BUN` (optional override).
- Produces: a Bun test process whose exit status is the regression result; no child agent is spawned.

- [ ] **Step 1: Write the behavioral test**

  Create `scripts/pi-subagent-model-scope-tests.mjs` with the following test body. It reads the effective settings produced by the wrapper's merge of a legacy global scope and the declared settings, so the first run on the current branch fails because the effective settings contain that legacy scope instead of the approved reviewer block:

  ```js
  import assert from "node:assert/strict";
  import { readFileSync } from "node:fs";
  import { join } from "node:path";
  import { pathToFileURL } from "node:url";
  import { test } from "node:test";

  const packageDir = process.env.PI_SUBAGENTS_DIR;
  const settingsPath = process.env.PI_SETTINGS_JSON;
  assert.ok(packageDir, "PI_SUBAGENTS_DIR must name the pinned pi-subagents package");
  assert.ok(settingsPath, "PI_SETTINGS_JSON must name the effective merged Pi settings");

  const { parseModelScopeConfig, resolveModelScopesForAgent } = await import(
    pathToFileURL(join(packageDir, "src/runs/shared/model-scope.js")).href
  );
  const { resolveSubagentModelOverride } = await import(
    pathToFileURL(join(packageDir, "src/runs/shared/model-resolution.js")).href
  );

  const settings = JSON.parse(readFileSync(settingsPath, "utf8"));
  const scopeConfig = parseModelScopeConfig(settings.subagents?.modelScope, {
    filePath: settingsPath,
  });
  const parent = { provider: "llm01-halogen", id: "halogen-current" };
  const models = [
    { provider: parent.provider, id: parent.id, fullId: "llm01-halogen/halogen-current" },
    { provider: "opencode-go", id: "qwen3.8-max", fullId: "opencode-go/qwen3.8-max" },
  ];
  const scopesFor = (agent, parentModel) =>
    resolveModelScopesForAgent(scopeConfig, agent, parentModel, []);
  const resolve = (
    requested,
    agent = "reviewer",
    parentModel = parent,
    source = requested === undefined ? "inherited" : "explicit",
  ) =>
    resolveSubagentModelOverride(requested, parentModel, models, parentModel?.provider, {
      scope: scopesFor(agent, parentModel),
      source,
    });

  test("rendered settings declare the reviewer-only scope", () => {
    assert.deepEqual(scopeConfig, {
      enforce: true,
      strict: true,
      agents: { reviewer: { allow: ["inherit"] } },
    });
  });

  test("reviewer inherits the current parent model", () => {
    assert.equal(resolve(undefined), "llm01-halogen/halogen-current");
  });

  test("reviewer rejects an explicit unapproved model", () => {
    assert.throws(
      () => resolve("opencode-go/qwen3.8-max"),
      /outside the configured subagent model scope/,
    );
  });

  test("strict scope rejects an inherited out-of-scope model", () => {
    assert.throws(
      () => resolve("opencode-go/qwen3.8-max", "reviewer", parent, "inherited"),
      /outside the configured subagent model scope/,
    );
  });

  test("other agents keep their existing model behavior", () => {
    assert.equal(
      resolve("opencode-go/qwen3.8-max", "worker"),
      "opencode-go/qwen3.8-max",
    );
  });

  test("reviewer fails closed without a parent model", () => {
    assert.throws(
      () => resolve(undefined, "reviewer", null, "inherited"),
      /requires a current parent session model/,
    );
  });

  test("inherit follows the parent rather than pinning a local model", () => {
    const remote = { provider: "opencode-go", id: "qwen3.8-max" };
    assert.equal(
      resolve(undefined, "reviewer", remote, "inherited"),
      "opencode-go/qwen3.8-max",
    );
  });
  ```

- [ ] **Step 2: Write the test wrapper**

  Create `scripts/pi-subagent-model-scope-tests.sh` with the following complete entry point. It discovers the package in the order `PI_SUBAGENTS_DIR`, repository `node_modules`, the Pi npm directory, the global npm root, and Nix store; every candidate must have `package.json` and version exactly `0.76.0`.

  ```bash
  #!/bin/bash
  set -euo pipefail

  REPO=$(cd "$(dirname "$0")/.." && pwd)
  BUN=${BUN:-$(command -v bun || true)}
  if [ -z "$BUN" ]; then
    echo "bun is required; set BUN=/path/to/bun" >&2
    exit 1
  fi

  GLOBAL_NPM_ROOT=""
  if command -v npm >/dev/null 2>&1; then
    GLOBAL_NPM_ROOT=$(npm root -g 2>/dev/null || true)
  fi

  CANDIDATES=(
    "${PI_SUBAGENTS_DIR:-}"
    "$REPO/node_modules/pi-subagents"
    "$HOME/.pi/agent/npm/node_modules/pi-subagents"
  )
  if [ -n "$GLOBAL_NPM_ROOT" ]; then
    CANDIDATES+=("$GLOBAL_NPM_ROOT/pi-subagents")
  fi
  for dir in /nix/store/*-pi-subagents-*/lib/node_modules/pi-subagents; do
    CANDIDATES+=("$dir")
  done

  MODULE=""
  for dir in "${CANDIDATES[@]}"; do
    [ -n "$dir" ] || continue
    [ -f "$dir/package.json" ] || continue
    if node -e 'const p = require(process.argv[1] + "/package.json"); process.exit(p.version === "0.76.0" ? 0 : 1);' "$dir"; then
      MODULE="$dir"
      break
    fi
  done
  if [ -z "$MODULE" ]; then
    echo "could not find pi-subagents@0.76.0; set PI_SUBAGENTS_DIR to its package directory" >&2
    exit 1
  fi

  ACTIVATION=$(nix build --extra-experimental-features 'nix-command flakes' \
    "$REPO#homeConfigurations.coder-workspace.activationPackage" \
    --no-link --print-out-paths)
  ACTIVATION_SCRIPT="$ACTIVATION/activate"
  SETTINGS=$(grep -m1 -o '/nix/store/[a-z0-9]*-pi-settings.json' "$ACTIVATION_SCRIPT" || true)
  if [ -z "$SETTINGS" ] || [ ! -f "$SETTINGS" ]; then
    echo "could not resolve the rendered pi-settings.json from $ACTIVATION_SCRIPT" >&2
    exit 1
  fi

  # Use the activation's own jq and merge filter, not a test-only approximation.
  JQ=$(grep -m1 -o '/nix/store/[a-z0-9]*-jq-[^ "]*/bin/jq' "$ACTIVATION_SCRIPT" || true)
  MERGE_FILTER=$(grep -m1 -o " -S '[^']*'" "$ACTIVATION_SCRIPT" | cut -d"'" -f2 || true)
  if [ -z "$JQ" ] || [ ! -x "$JQ" ] || [ -z "$MERGE_FILTER" ]; then
    echo "could not resolve jq or the settings merge filter from $ACTIVATION_SCRIPT" >&2
    exit 1
  fi

  TMP_DIR=$(mktemp -d)
  trap 'rm -rf "$TMP_DIR"' EXIT
  EXISTING_SETTINGS="$TMP_DIR/existing-settings.json"
  EFFECTIVE_SETTINGS="$TMP_DIR/effective-settings.json"
  printf '%s\n' '{"subagents":{"modelScope":{"allow":["llm01-halogen/halogen-current"]}}}' > "$EXISTING_SETTINGS"
  "$JQ" -s -S "$MERGE_FILTER" "$EXISTING_SETTINGS" "$SETTINGS" > "$EFFECTIVE_SETTINGS"

  PI_SUBAGENTS_DIR="$MODULE" PI_SETTINGS_JSON="$EFFECTIVE_SETTINGS" \
    "$BUN" test "$REPO/scripts/pi-subagent-model-scope-tests.mjs"
  ```

  Do not silently substitute an unpinned package or a hand-written declared-settings fixture. The legacy existing-settings fixture is intentional: it tests activation's merge behavior, while the declared settings must come from the rendered activation.

- [ ] **Step 3: Verify RED**

  Run:

  ```bash
  ./scripts/pi-subagent-model-scope-tests.sh
  ```

  Expected: the rendered-settings test fails because the effective settings contain the legacy global `allow` instead of the reviewer block, and the explicit and inherited out-of-scope tests fail because the override is currently accepted. The missing-parent test also fails while the legacy scope is present. If the test errors before reaching those assertions, fix the harness until it fails for the missing policy, not for a typo or missing test dependency.

## Task 2: Add the minimal reviewer-only Nix policy

**Files:**
- Modify: `modules/home-manager/pi/default.nix` in the existing `piSettings` attrset and `piAgentConfig` settings merge

- [ ] **Step 1: Add the approved block and replace the scope during activation merge**

  Place this block in `piSettings`, alongside `compaction` and before `enabledModels`:

  ```nix
  subagents = {
    modelScope = {
      enforce = true;
      strict = true;
      agents.reviewer.allow = [ "inherit" ];
    };
  };
  ```

  In `piAgentConfig`, replace the settings merge filter `.[0] * .[1]` with:

  ```jq
  .[0] as $existing | .[1] as $declared | ($existing * $declared) | if $declared.subagents?.modelScope == null then . else .subagents.modelScope = $declared.subagents.modelScope end
  ```

  This preserves unrelated settings and replaces the complete declared model scope when one is declared; without a declared scope it leaves existing settings unchanged. Do not add a global `allow` list, change `defaultModel`, or touch `piSubagentConfig`; the latter remains limited to concurrency settings.

- [ ] **Step 2: Verify GREEN**

  Run:

  ```bash
  ./scripts/pi-subagent-model-scope-tests.sh
  ```

  Expected: all seven tests pass. The effective-settings test must now see the exact reviewer-only object after merging the legacy global-scope fixture, the explicit and inherited out-of-scope cases must throw, and the inheritance and other-agent cases must remain allowed.

## Task 3: Run the new regression test in CI

**Files:**
- Modify: `.github/workflows/verify.yml` in the existing `pi-guard` job

This is test infrastructure only; it does not deploy or change a host. It is included so the new regression test is not merely a manual script.

- [ ] **Step 1: Install the exact test runtime**

  Add a step after the existing pi/bun resolution step and before the behavioral test step:

  ```yaml
  - name: Install pinned pi-subagents test runtime
    run: |
      npm install --prefix "$RUNNER_TEMP/pi-subagents" \
        --ignore-scripts --legacy-peer-deps --no-audit --no-fund \
        pi-subagents@0.76.0
      echo "PI_SUBAGENTS_DIR=$RUNNER_TEMP/pi-subagents/node_modules/pi-subagents" >> "$GITHUB_ENV"
  ```

- [ ] **Step 2: Run the model-scope suite**

  Add a step after the existing guard tests:

  ```yaml
  - name: Model-scope behavioural tests
    run: ./scripts/pi-subagent-model-scope-tests.sh
  ```

- [ ] **Step 3: Verify the workflow locally**

  Run `./scripts/pi-subagent-model-scope-tests.sh` with `PI_SUBAGENTS_DIR` pointing at the exact pinned package and confirm the workflow diff contains only the two steps above.

## Task 4: Full verification and final review

- [ ] **Step 1: Run the existing regression suite**

  ```bash
  ./scripts/pi-secret-guard-tests.sh
  ```

  Expected: the existing 444 secret-guard tests plus 20 commit-guard tests pass (the #265 baseline).

- [ ] **Step 2: Check the rendered settings and diff**

  ```bash
  ./scripts/pi-subagent-model-scope-tests.sh
  git diff --check
  git diff --stat origin/main...HEAD
  git diff origin/main...HEAD -- \
    modules/home-manager/pi/default.nix \
    scripts/pi-subagent-model-scope-tests.mjs \
    scripts/pi-subagent-model-scope-tests.sh \
    .github/workflows/verify.yml
  ```

  Expected: the new test passes, `git diff --check` is clean, and the diff contains no model catalog, secret-routing, global-instruction, or live-deployment changes. Review the complete diff, including the design and plan files, before requesting any commit or push permission.
