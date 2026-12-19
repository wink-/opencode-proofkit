#!/usr/bin/env bash
# Composite-action entry for proofkit. Installs nothing itself; action.yml installs this repository's
# dependencies with Bun first. Writes `verdict`, `exit-code` and `junit` to GITHUB_OUTPUT and exits with
# the CLI code.
set -euo pipefail

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
ACTION_ROOT=${PROOF_ACTION_PATH:-"$SCRIPT_DIR/.."}

is_true() {
  case "$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')" in
    true | yes | on | 1) return 0 ;;
    false | no | off | 0 | "") return 1 ;;
    *)
      echo "::error::invalid boolean input '$(command_text "$1")' (use true or false)" >&2
      exit 2
      ;;
  esac
}

# The message of a workflow command (a ::warning:: or ::error:: line), from a value that comes from outside:
# one line, and every percent sign written as %25, so that GitHub does not decode a %0A in a branch name
# into a line break. A branch name cannot hold a colon or a line break itself, so it cannot forge a command.
command_text() {
  printf '%s' "$1" | tr -d '\r\n' | sed 's/%/%25/g'
}

directory=${PROOF_DIRECTORY:-.}

args=(--dir "$directory")

# Base precedence: no_base > base > the pull request's base branch > proofkit's own detection.
if is_true "${PROOF_NO_BASE:-}"; then
  args+=(--no-base)
elif [ -n "${PROOF_BASE:-}" ]; then
  args+=(--base "$PROOF_BASE")
elif [ -n "${PROOF_PR_BASE:-}" ]; then
  # On a pull request, compare against the branch it targets, when the checkout has that remote ref.
  if git -C "$directory" rev-parse --verify --quiet "origin/${PROOF_PR_BASE}^{commit}" > /dev/null 2>&1; then
    args+=(--base "origin/${PROOF_PR_BASE}")
    echo "proofkit: base is origin/${PROOF_PR_BASE} (the pull request's base branch)"
  else
    # Not fatal: the proof still runs, against whatever base proofkit finds on its own.
    echo "::warning::pull request base 'origin/$(command_text "$PROOF_PR_BASE")' is not in this checkout, so proofkit uses its default base detection. Fetch the full history (fetch-depth: 0), or set base or no_base."
  fi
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
if is_true "${PROOF_JUNIT:-}"; then
  args+=(--junit proof.junit.xml)
fi
if is_true "${PROOF_FAIL_ON_PARTIAL:-}"; then
  args+=(--fail-on-partial)
fi

set +e
output=$(bun "$ACTION_ROOT/src/cli.ts" "${args[@]}" 2>&1)
code=$?
set -e

printf '%s\n' "$output"
verdict=$(printf '%s\n' "$output" | sed -n 's/^\([A-Z][A-Z]*\):.*/\1/p' | head -1 | tr '[:upper:]' '[:lower:]')
verdict=${verdict:-unknown}
# The path the CLI wrote the JUnit XML to: empty when the junit input is false or the export failed
# (the CLI reports a failed export as "junit error:", which the `junit: ` pattern does not match).
junit=$(printf '%s\n' "$output" | sed -n 's/^junit: //p' | head -1)

if [ -n "${GITHUB_OUTPUT:-}" ]; then
  {
    printf 'verdict=%s\n' "$verdict"
    printf 'exit-code=%s\n' "$code"
    printf 'junit=%s\n' "$junit"
  } >> "$GITHUB_OUTPUT"
else
  printf 'verdict=%s\nexit-code=%s\njunit=%s\n' "$verdict" "$code" "$junit"
fi

exit "$code"
