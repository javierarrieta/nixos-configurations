#!/bin/bash
# Entry point for the sops-routing-guard behavioural tests.
#
# Why a wrapper: the extension imports `@earendil-works/pi-coding-agent` by name, so
# the suite needs a resolvable copy of pi and a JS runtime that will execute a .ts
# import. Neither is a Nix build input -- `nix flake check` never loads the .ts at
# all, which is precisely why the guard's silent failures need this file.
#
#   scripts/pi-secret-guard-tests.sh
#
# Override discovery when pi is installed somewhere unusual:
#   PI_MODULE_DIR=/path/to/@earendil-works/pi-coding-agent scripts/pi-secret-guard-tests.sh
set -uo pipefail

REPO=$(cd "$(dirname "$0")/.." && pwd)
GUARD="$REPO/modules/home-manager/pi/extensions/sops-routing-guard.ts"
COMPACTION="$REPO/modules/home-manager/pi/extensions/compaction-summarizer.ts"
TESTS="$REPO/scripts/pi-secret-guard-tests.mjs"

if [ ! -f "$GUARD" ]; then
  echo "guard extension not found at $GUARD" >&2
  exit 1
fi

if [ ! -f "$COMPACTION" ]; then
  echo "compaction extension not found at $COMPACTION" >&2
  exit 1
fi

BUN=${BUN:-$(command -v bun || true)}
if [ -z "$BUN" ]; then
  echo "bun is required (it runs the .ts import). Set BUN=/path/to/bun." >&2
  exit 1
fi

# First hit wins. The bun global install is the one that exists on a dev machine
# that has pi; the store glob covers a system where pi is built but not linked.
CANDIDATES=(
  "${PI_MODULE_DIR:-}"
  "$HOME/.bun/install/global/node_modules/@earendil-works/pi-coding-agent"
  "$(npm root -g 2>/dev/null)/@earendil-works/pi-coding-agent"
  "/run/current-system/sw/lib/node_modules/@earendil-works/pi-coding-agent"
)
for dir in /nix/store/*-pi-coding-agent-*/lib/node_modules/@earendil-works/pi-coding-agent; do
  CANDIDATES+=("$dir")
done

MODULE=""
for c in "${CANDIDATES[@]}"; do
  if [ -n "$c" ] && [ -f "$c/package.json" ]; then
    MODULE="$c"
    break
  fi
done

if [ -z "$MODULE" ]; then
  echo "could not find @earendil-works/pi-coding-agent." >&2
  echo "Install pi, or point PI_MODULE_DIR at the package directory." >&2
  exit 1
fi

echo "bun:    $BUN ($($BUN --version 2>/dev/null))"
echo "module: $MODULE"
echo "guard:  $GUARD"

GUARD_PATH="$GUARD" COMPACTION_PATH="$COMPACTION" PI_MODULE="$MODULE" "$BUN" "$TESTS"
