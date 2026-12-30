#!/bin/bash
set -euo pipefail

REPO=$(cd "$(dirname "$0")/.." && pwd)
BUN=${BUN:-$(command -v bun || true)}
if [ -z "$BUN" ]; then
  echo "bun is required; set BUN=/path/to/bun" >&2
  exit 1
fi

GLOBAL_NPM_ROOT=""
if [ -z "${PI_SUBAGENTS_DIR:-}" ] && command -v npm >/dev/null 2>&1; then
  GLOBAL_NPM_ROOT=$(npm root -g 2>/dev/null || true)
fi

resolve_module() {
  local global_npm_root=$1
  local -a candidates
  local dir

  # An explicit runtime override is a pin, not a hint to fall back.
  if [ -n "${PI_SUBAGENTS_DIR:-}" ]; then
    candidates=("$PI_SUBAGENTS_DIR")
  else
    candidates=(
      "$REPO/node_modules/pi-subagents"
      "$HOME/.pi/agent/npm/node_modules/pi-subagents"
    )
    if [ -n "$global_npm_root" ]; then
      candidates+=("$global_npm_root/pi-subagents")
    fi
    for dir in /nix/store/*-pi-subagents-*/lib/node_modules/pi-subagents; do
      candidates+=("$dir")
    done
  fi

  MODULE=""
  for dir in "${candidates[@]}"; do
    [ -n "$dir" ] || continue
    [ -f "$dir/package.json" ] || continue
    if node -e 'const p = require(process.argv[1] + "/package.json"); process.exit(p.version === "0.76.0" ? 0 : 1);' "$dir"; then
      MODULE="$dir"
      return 0
    fi
  done
  return 1
}

if ! resolve_module "$GLOBAL_NPM_ROOT"; then
  echo "could not find pi-subagents@0.76.0; set PI_SUBAGENTS_DIR to its package directory" >&2
  exit 1
fi

TMP_DIR=$(mktemp -d)
trap 'rm -rf "$TMP_DIR"' EXIT

# Regression: a wrong explicit pin must not select a valid fallback runtime.
PIN_DIR="$TMP_DIR/pin"
mkdir -p "$PIN_DIR/wrong" "$PIN_DIR/fallback/pi-subagents"
printf '%s\n' '{"name":"pi-subagents","version":"0.75.0"}' > "$PIN_DIR/wrong/package.json"
printf '%s\n' '{"name":"pi-subagents","version":"0.76.0"}' > "$PIN_DIR/fallback/pi-subagents/package.json"
awk '/^resolve_module\(\) \{/{p=1} p{print} p&&/^}/{exit}' \
  "$REPO/scripts/pi-subagent-model-scope-tests.sh" > "$PIN_DIR/resolve-module.sh"
if [ ! -s "$PIN_DIR/resolve-module.sh" ]; then
  echo "could not extract resolve_module for the runtime-pin regression" >&2
  exit 1
fi
if (
  set -u
  REPO="$REPO"
  HOME="$HOME"
  PI_SUBAGENTS_DIR="$PIN_DIR/wrong"
  . "$PIN_DIR/resolve-module.sh"
  resolve_module "$PIN_DIR/fallback"
) >"$PIN_DIR/output.log" 2>&1; then
  echo "explicit PI_SUBAGENTS_DIR fell back to another runtime" >&2
  cat "$PIN_DIR/output.log" >&2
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
awk '/^_merge_pi_json\(\) \{/{p=1} p{print} p&&/^}/{exit}' \
  "$ACTIVATION_SCRIPT" > "$TMP_DIR/merge-function.sh"
if [ ! -s "$TMP_DIR/merge-function.sh" ]; then
  echo "could not extract _merge_pi_json for the activation regression" >&2
  exit 1
fi

# Check the raw effective JSON, including unrelated existing settings.
EXISTING_SETTINGS="$TMP_DIR/existing-settings.json"
EFFECTIVE_SETTINGS="$TMP_DIR/effective-settings.json"
printf '%s\n' '{"subagents":{"modelScope":{"allow":["llm01-halogen/halogen-current"]},"agentOverrides":{"worker":{"model":"worker-model"}}},"unrelated":{"keep":true}}' > "$EXISTING_SETTINGS"
"$JQ" -s -S "$MERGE_FILTER" "$EXISTING_SETTINGS" "$SETTINGS" > "$EFFECTIVE_SETTINGS"
"$JQ" -e '
  .subagents.modelScope == {
    "enforce": true,
    "strict": true,
    "agents": {"reviewer": {"allow": ["inherit"]}}
  } and
  .subagents.agentOverrides.worker.model == "worker-model" and
  .unrelated.keep == true
' "$EFFECTIVE_SETTINGS" >/dev/null

# Without a declared scope, the existing settings must remain unchanged.
NO_SCOPE_EXISTING="$TMP_DIR/no-scope-existing.json"
NO_SCOPE_DECLARED="$TMP_DIR/no-scope-declared.json"
NO_SCOPE_EFFECTIVE="$TMP_DIR/no-scope-effective.json"
NO_SCOPE_EXPECTED="$TMP_DIR/no-scope-expected.json"
printf '%s\n' '{"subagents":{"modelScope":{"allow":["legacy"]}},"unrelated":{"keep":true},"theme":"dark"}' > "$NO_SCOPE_EXISTING"
printf '%s\n' '{"theme":"dark"}' > "$NO_SCOPE_DECLARED"
"$JQ" -s -S "$MERGE_FILTER" "$NO_SCOPE_EXISTING" "$NO_SCOPE_DECLARED" > "$NO_SCOPE_EFFECTIVE"
"$JQ" -S . "$NO_SCOPE_EXISTING" > "$NO_SCOPE_EXPECTED"
"$JQ" -e -s '.[0] == .[1]' "$NO_SCOPE_EXPECTED" "$NO_SCOPE_EFFECTIVE" >/dev/null

# A malformed existing file must fail closed only when a scope is declared.
MALFORMED_SETTINGS="$TMP_DIR/malformed-settings.json"
printf '%s\n' '{malformed' > "$MALFORMED_SETTINGS"
cp "$MALFORMED_SETTINGS" "$TMP_DIR/malformed-expected.json"
if (
  set -u
  _pi_jq="$JQ"
  . "$TMP_DIR/merge-function.sh"
  _merge_pi_json "$SETTINGS" "$MALFORMED_SETTINGS"
) >"$TMP_DIR/malformed.log" 2>&1; then
  echo "merge failure with a declared model scope must abort activation" >&2
  cat "$TMP_DIR/malformed.log" >&2
  exit 1
fi
cmp -s "$MALFORMED_SETTINGS" "$TMP_DIR/malformed-expected.json"

NO_SCOPE_MALFORMED="$TMP_DIR/no-scope-malformed.json"
printf '%s\n' '{malformed' > "$NO_SCOPE_MALFORMED"
cp "$NO_SCOPE_MALFORMED" "$TMP_DIR/no-scope-malformed-expected.json"
if ! (
  set -u
  _pi_jq="$JQ"
  . "$TMP_DIR/merge-function.sh"
  _merge_pi_json "$NO_SCOPE_DECLARED" "$NO_SCOPE_MALFORMED"
) >"$TMP_DIR/no-scope-malformed.log" 2>&1; then
  echo "merge failure without a declared scope must remain best-effort" >&2
  cat "$TMP_DIR/no-scope-malformed.log" >&2
  exit 1
fi
cmp -s "$NO_SCOPE_MALFORMED" "$TMP_DIR/no-scope-malformed-expected.json"

# Missing target + declared scope: a copy failure must abort, not skip the scope.
FAIL_COPY_JQ="$TMP_DIR/fail-copy-jq"
printf '%s\n' \
  '#!/bin/bash' \
  'if [ "$1" = "-S" ] && [ "$2" = "." ]; then exit 1; fi' \
  "exec \"$JQ\" \"\$@\"" > "$FAIL_COPY_JQ"
chmod +x "$FAIL_COPY_JQ"

MISSING_TARGET="$TMP_DIR/missing-target.json"
if (
  set -u
  _pi_jq="$FAIL_COPY_JQ"
  . "$TMP_DIR/merge-function.sh"
  _merge_pi_json "$SETTINGS" "$MISSING_TARGET"
) >"$TMP_DIR/missing-target.log" 2>&1; then
  echo "copy failure with a missing target and declared model scope must abort activation" >&2
  cat "$TMP_DIR/missing-target.log" >&2
  exit 1
fi
[ ! -e "$MISSING_TARGET" ]

MISSING_NO_SCOPE="$TMP_DIR/missing-no-scope.json"
if ! (
  set -u
  _pi_jq="$FAIL_COPY_JQ"
  . "$TMP_DIR/merge-function.sh"
  _merge_pi_json "$NO_SCOPE_DECLARED" "$MISSING_NO_SCOPE"
) >"$TMP_DIR/missing-no-scope.log" 2>&1; then
  echo "copy failure without a declared scope must remain best-effort" >&2
  cat "$TMP_DIR/missing-no-scope.log" >&2
  exit 1
fi
[ ! -e "$MISSING_NO_SCOPE" ]

PI_SUBAGENTS_DIR="$MODULE" PI_SETTINGS_JSON="$EFFECTIVE_SETTINGS" \
  "$BUN" test "$REPO/scripts/pi-subagent-model-scope-tests.mjs"
