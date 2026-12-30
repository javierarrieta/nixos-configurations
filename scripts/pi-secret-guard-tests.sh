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
SECRET_ROUTING="$REPO/modules/home-manager/pi/extensions/secret-routing.ts"
COMMIT_GUARD="$REPO/modules/home-manager/pi/extensions/pi-secret-guard.ts"
COMMIT_GUARD_SCANNER="$REPO/modules/home-manager/pi/extensions/pi-secret-guard-scanner.ts"
TESTS="$REPO/scripts/pi-secret-guard-tests.mjs"
COMMIT_TESTS="$REPO/scripts/commit-secret-guard-tests.mjs"

if [ ! -f "$GUARD" ]; then
  echo "guard extension not found at $GUARD" >&2
  exit 1
fi

if [ ! -f "$COMPACTION" ]; then
  echo "compaction extension not found at $COMPACTION" >&2
  exit 1
fi

if [ ! -f "$SECRET_ROUTING" ]; then
  echo "detector extension not found at $SECRET_ROUTING" >&2
  exit 1
fi

if [ ! -f "$COMMIT_GUARD" ]; then
  echo "commit guard extension not found at $COMMIT_GUARD" >&2
  exit 1
fi

if [ ! -f "$COMMIT_GUARD_SCANNER" ]; then
  echo "commit guard scanner not found at $COMMIT_GUARD_SCANNER" >&2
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
  "$REPO/node_modules/@earendil-works/pi-coding-agent"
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

# The summarizer's opencode-go candidates have to be a subset of
# piZdrRemoteModels. That list in default.nix is the retention decision --
# opencode-go also serves retaining endpoints -- and a .ts cannot read a Nix `let`
# at runtime, so nothing at runtime keeps the two in step. This does: dropping a
# model from the ZDR list must not leave it summarizing sessions from a stale copy
# in the extension.
ZDR_NIX="$REPO/modules/home-manager/pi/default.nix"
ZDR_DECLARED=$(sed -n '/^  piZdrRemoteModels = \[/,/^  \];/p' "$ZDR_NIX" | grep -o '"[^"]*"' | tr -d '"' | tr '\n' ' ')
ZDR_USED=$(grep -o '{ provider: "opencode-go", id: "[^"]*" }' "$COMPACTION" | sed 's/.*id: "//; s/".*//; s|^|opencode-go/|')
if [ -z "$ZDR_USED" ]; then
  echo "no opencode-go candidates found in $COMPACTION -- the subset check has gone vacuous" >&2
  echo "(SUMMARIZERS was reformatted; fix this check rather than deleting it)" >&2
  exit 1
fi
ZDR_BAD=""
for m in $ZDR_USED; do
  case " $ZDR_DECLARED " in
    *" $m "*) ;;
    *) ZDR_BAD="$ZDR_BAD $m" ;;
  esac
done
if [ -n "$ZDR_BAD" ]; then
  echo "compaction-summarizer.ts offers opencode-go models that are not in piZdrRemoteModels:$ZDR_BAD" >&2
  echo "Add them to piZdrRemoteModels (a retention decision someone has to read the terms for)," >&2
  echo "or drop them from SUMMARIZERS in the extension." >&2
  exit 1
fi

# The OpenRouter half is the default route -- every clean-session compaction goes
# there unless it fails -- and nothing in Nix declares it. What makes it safe is the
# operator's OpenRouter account guardrail, which admits only providers that do not
# store prompts and filters GET /models accordingly. That is an out-of-band setting,
# so the measurement it was established by is duplicated here on purpose, in the same
# shape as the piZdrRemoteModels check above: widening the default route has to be a
# deliberate edit to this list, made by someone who re-measured the guardrail.
OPENROUTER_ADMITTED="openrouter/deepseek/deepseek-v4.1-flash-1017 openrouter/deepseek/deepseek-v4.1-flash openrouter/z-ai/glm-5.3-flash"
OPENROUTER_USED=$(grep -o '{ provider: "openrouter", id: "[^"]*" }' "$COMPACTION" | sed 's/.*id: "//; s/".*//; s|^|openrouter/|')
if [ -z "$OPENROUTER_USED" ]; then
  echo "no openrouter candidates found in $COMPACTION -- the guardrail check has gone vacuous" >&2
  echo "(SUMMARIZERS was reformatted; fix this check rather than deleting it)" >&2
  exit 1
fi
OPENROUTER_BAD=""
for m in $OPENROUTER_USED; do
  case " $OPENROUTER_ADMITTED " in
    *" $m "*) ;;
    *) OPENROUTER_BAD="$OPENROUTER_BAD $m" ;;
  esac
done
if [ -n "$OPENROUTER_BAD" ]; then
  echo "compaction-summarizer.ts offers openrouter models no guardrail measurement recorded:$OPENROUTER_BAD" >&2
  echo "Re-measure GET openrouter.ai/api/v1/models with the operator's key, confirm the" >&2
  echo "guardrail admits that provider (it must not store prompts), then add it to" >&2
  echo "OPENROUTER_ADMITTED in this script and to the measurement block in the extension." >&2
  exit 1
fi

echo "bun:    $BUN ($($BUN --version 2>/dev/null))"
echo "module: $MODULE"
echo "guard:  $GUARD"

# Pin the bare `@earendil-works/pi-coding-agent` specifier (compaction-summarizer.ts
# imports `compact` by name at runtime; the guard imports the types by name too)
# to the SAME module the tests drive. Without the pin, bun resolves the specifier
# through its install cache, which can pick a different copy than $MODULE --
# measured 2026-12-06: a stale ~/.bun cache entry made every run die with
# "Unexpected while resolving package 'brace-expansion'" while the direct import
# of the same loader succeeded. node_modules/ is gitignored; only what this
# script creates is removed.
LINK_DIR="$REPO/node_modules/@earendil-works"
CREATED_LINK=""
if [ ! -e "$LINK_DIR/pi-coding-agent" ]; then
  mkdir -p "$LINK_DIR"
  # Fail loudly: an unchecked ln here would run the suite UNPINNED -- the exact
  # stale-cache failure mode the pin exists to prevent -- and the cleanup trap
  # would then remove a link this script never created.
  if ! ln -s "$MODULE" "$LINK_DIR/pi-coding-agent"; then
    echo "could not link the pi module pin at $LINK_DIR/pi-coding-agent -- refusing to run unpinned" >&2
    exit 1
  fi
  CREATED_LINK=yes
fi
cleanup() {
  if [ -n "$CREATED_LINK" ]; then
    rm -f "$LINK_DIR/pi-coding-agent"
    rmdir "$LINK_DIR" "$REPO/node_modules" 2>/dev/null || true
  fi
}
trap cleanup EXIT

STATUS=0
GUARD_PATH="$GUARD" COMPACTION_PATH="$COMPACTION" SECRET_ROUTING_PATH="$SECRET_ROUTING" PI_MODULE="$MODULE" "$BUN" "$TESTS" || STATUS=$?
COMMIT_GUARD_PATH="$COMMIT_GUARD" SCANNER_PATH="$COMMIT_GUARD_SCANNER" PI_MODULE="$MODULE" "$BUN" "$COMMIT_TESTS" || STATUS=$?
VIBE_GIT_GUARD="$REPO/modules/home-manager/vibe/hooks/git-secret-guard.mjs" SCANNER_PATH="$COMMIT_GUARD_SCANNER" "$BUN" "$REPO/scripts/vibe-git-secret-guard-tests.mjs" || STATUS=$?
exit "$STATUS"
