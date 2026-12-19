#!/usr/bin/env bash
# Composite-action entry for proofkit. Installs nothing itself; action.yml installs this repository's
# dependencies with Bun first. Writes `verdict` and `exit-code` to GITHUB_OUTPUT and exits with the CLI code.
set -euo pipefail

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
ACTION_ROOT=${PROOF_ACTION_PATH:-"$SCRIPT_DIR/.."}

is_true() {
  case "$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')" in
    true | yes | on | 1) return 0 ;;
    false | no | off | 0 | "") return 1 ;;
    *)
      echo "::error::invalid boolean input '$1' (use true or false)" >&2
      exit 2
      ;;
  esac
}

args=(--dir "${PROOF_DIRECTORY:-.}")

if is_true "${PROOF_NO_BASE:-}"; then
  args+=(--no-base)
elif [ -n "${PROOF_BASE:-}" ]; then
  args+=(--base "$PROOF_BASE")
fi

if [ -n "${PROOF_RUNS:-}" ]; then
  args+=(--runs "$PROOF_RUNS")
fi
if is_true "${PROOF_SKIP_TEAR:-}"; then
  args+=(--skip-tear)
fi
if is_true "${PROOF_SKIP_STROBE:-}"; then
  args+=(--skip-strobe)
fi

set +e
output=$(bun "$ACTION_ROOT/src/cli.ts" "${args[@]}" 2>&1)
code=$?
set -e

printf '%s\n' "$output"
verdict=$(printf '%s\n' "$output" | sed -n 's/^\([A-Z][A-Z]*\):.*/\1/p' | head -1 | tr '[:upper:]' '[:lower:]')
verdict=${verdict:-unknown}

if [ -n "${GITHUB_OUTPUT:-}" ]; then
  {
    printf 'verdict=%s\n' "$verdict"
    printf 'exit-code=%s\n' "$code"
  } >> "$GITHUB_OUTPUT"
else
  printf 'verdict=%s\nexit-code=%s\n' "$verdict" "$code"
fi

exit "$code"
