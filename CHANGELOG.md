# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project follows
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.1] - 2026-12-19

### Added

- Sticky PR comment reporter for the GitHub Action: opt-in `comment` input (default `false`) and optional
  `token`; posts or updates one hidden-marker comment with the verdict, key stats, workflow-run link and a short
  card excerpt. Callers need `pull-requests: write`; fork read-only tokens, non-PR events and missing tokens skip
  the comment without failing the proof. Covered by `tests/comment.tear.ts` (create/update marker, safe skips).
  The example and self-proof workflows enable it.
- Release preflight (`bun run release:check`) and a tag-driven GitHub release workflow that validates the
  package/changelog/tag, runs the test suites, and creates the GitHub Release from the matching changelog
  section.

## [0.1.0] - 2026-12-19

### Added

- Installable OpenCode V2 server plugin package (`proofkit`) with `exports` for `.` and
  `./server`, runtime `files`, and a local `.opencode/plugins/proofkit` wrapper for in-repo
  auto-discovery.
- `/proof` command plus `proofkit_proof`, `proofkit_tear`, and `proofkit_strobe` agent tools.
  The command runs in the session's directory and writes `PROOF.md`/`proof.json` with an
  explicit verdict: passed, failed, partial, inconclusive, or unproven.
- CLI: `bun run proof --dir <repo> [--base <ref> | --no-base] [--runs <n>] [--skip-tear]
  [--skip-strobe]`, with exit code 0 for passed/partial, 1 for failed, and 2 for
  inconclusive/unproven.
- Composite GitHub Action (`action.yml`) with `directory`, `base`, `no_base`, `runs`,
  `skip_tear`, `skip_strobe`, and `bun_version` inputs; `verdict`/`exit-code` outputs; and an
  example pull-request workflow under `examples/`.
- Self-proof workflow (`.github/workflows/proof.yml`) runs the local action on pull requests and
  pushes to `main`, summarizes the verdict, and uploads `PROOF.md`/`proof.json`. The first PR run
  reported `PARTIAL` (exit 0; 16 model tests, 800/800 runs).
- Tear model tests for proofkit's own verdict logic, parsing, classification, discovery, git
  base detection, tools, host helpers, plugin entry, Bun runtime resolution, and GitHub Action
  manifest/invocation behavior.
- `CHANGELOG.md` and release-readiness documentation.

### Changed

- Updated `@opencode/plugin`, `@opencode/schema`, and `@opencode/sdk` to **2.6.4**; proofkit
  is server-only and does not declare the 2.6.4 GUI contract 1.22.
- Tool execution inside the OpenCode server resolves `bun` from `PATH` instead of assuming
  `process.execPath` is Bun; missing Bun produces an actionable error.
- `/proof` uses the session directory rather than only the plugin location.
- `events-check` requires a named model and uses the bounded `waitForModel` helper.

### Verification

- Linux arm64 and Windows 11 checks; live Z.AI Coding Plan model runs for `embed`,
  `events-check`, and `host-check`; isolated OpenCode 2.6.3/2.6.4 server smoke tests for
  `/proof` and `proofkit_tear`; GitHub Action manifest and invocation-shell tests.
- See the Linux verification table in `README.md` for exact commands and results.

[0.1.1]: https://github.com/wink-/opencode-proofkit/releases/tag/v0.1.1
[0.1.0]: https://github.com/wink-/opencode-proofkit/releases/tag/v0.1.0
