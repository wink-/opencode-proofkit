# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project follows
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## Unreleased

### Fixed

- A `.proofkitignore` line that is a negation behind a leading `/` (`/!slow.tear.ts`) is refused, as
  `!slow.tear.ts` is. It passed the check, became that negation, and Bun read it as "everything but this file":
  a proof then left out every other file of its kind and said nothing. Found by review on #23.
- A `[` or `{` inside a bracket expression (`tests/[{].tear.ts`, `tests/[[]*.tear.ts`) no longer makes a
  `.proofkitignore` line "unclosed": inside `[…]` they are ordinary characters, as in shell globs and as Bun
  reads them. A `[` or `{` that is really unclosed is still refused, now naming the one that is open. Found by
  review on #21.
- The sticky PR comment no longer publishes what a failed `tear` or `strobe` call printed. Its card excerpt
  was the first 60 lines of `PROOF.md`, which keeps that output; it is now rendered from the report without
  it, names each file that failed all the same, and says where the output is (the `proof-card` artifact).
  Process output can hold anything a test printed. What a failed bench call wrote to stdout, kept as its
  report, is left out as well; a verdict's report stays. Found by review on #10 and #37.
- The sticky PR comment is never written to another bot's comment. With the token the run was given (the
  default of the `token` input) the helper's own identity is known without a lookup (`github-actions[bot]`,
  always), so the match is exact; before, it tried any bot-written comment carrying the marker, newest
  first, and relied on GitHub refusing the write, which GitHub does not do for a token with write access. The
  action passes the run's own token to the comment step beside the one in use (a step is not given it by
  default), which is what lets the helper tell. With a GitHub App installation token, which still
  cannot name itself, a comment qualifies only when the marker opens its body: one that merely quotes a
  proof comment does not. Found by review on #19.
- When the proof ran but its files could not be written, `/proof` and `proofkit_proof` said that `PROOF.md`
  and `proof.json` were not on disk. The card is written before the report, so a report that could not be
  written left this run's card there, and files from an earlier run could be there as well. Both now say
  what is on disk: this run's card without its report, files from an earlier run, or nothing. Found by
  review on #29.
- The release preflight's version check accepts only whole SemVer 2.0.0. `0.1.1-01`, `0.1.1-alpha..1` and
  `0.1.1+.` passed it before, in `package.json` and in a tag; a prerelease with numbered identifiers and a
  build are still accepted. Found by review on #11.
- Two tests no longer assume a POSIX host, one step towards a suite that runs on Windows as well (not run
  there for this change). The discovery test compared paths in the platform's own separator with
  `/`-separated expectations, and the Bun lookup test relied on a permission bit that Windows does not have;
  that case now runs only where it can mean something. Found by review on #2 and #3.

## [0.1.8] - 2026-12-19

### Added

- The command line answers `--help` (`-h`) and `--version` (`-V`) before anything is run. `--help` prints the
  options with their defaults and the exit codes, `--version` the package's version; both exit 0, and neither
  runs a proof nor writes a card. An unknown option is still one `error:` line and exit 1, also beside
  `--help`. The entry is a `main(argv, io)` function now, which is what lets a test drive it.

### Changed

- The README records a finding from verifying the released `v0.1.7` tag: with package `proofkit` installed
  globally and OpenCode started in a checkout of this repository, the installed package and the project-local
  `.opencode/plugins/proofkit` wrapper both load under plugin id `proofkit`, and the package's plugin ends up
  `failed` with `Duplicate plugin ID: proofkit`. Use one route or the other for a checkout of this repository.

## [0.1.7] - 2026-12-19

### Changed

- `/proof` and the `proofkit_proof` tool report a fault in the setup as such, instead of failing where only the
  client's error toast would see it. A fault that stops a proof before it has a result (a refused
  `.proofkitignore` line, a directory that cannot be read) is told to the session once by `/proof`, in one
  sentence that names what stopped it and says that no verdict was reached and no card was written. The tool
  fails its call with the same sentence, the way OpenCode's own tools fail for a file that is not there. If the
  proof ran but `PROOF.md` could not be written, the verdict is still reported and the missing card is said,
  where it used to be lost with the error. The CLI, the success paths and the verdict rules are unchanged.
- `bun run tools-check` prints the one sentence `proofkit_proof` fails with when a proof cannot run, and exits 1,
  where it used to end in Bun's report for an uncaught error, stack frames included. Its output when the proof
  runs, and its exit code then, are as before.

## [0.1.6] - 2026-12-19

### Added

- The report and the card say what `.proofkitignore` left out, so a reader can tell "none" from "not run".
  `proof.json` gains an additive `ignored` field with the tear tests and benches that were not run, as sorted
  paths relative to the root; it appears only when something was left out, so `schema` stays 1 and a report
  without it is what earlier versions wrote. The card counts the files under Context and names them in the
  section of their check (at most 20 on a line, the rest counted). When every file of a kind was left out,
  the section, the summary line, the JUnit placeholder and the sticky comment's results cell say that
  instead of that none was found. The verdict rules are unchanged: with nothing left to run the verdict is
  `unproven`, explained that way. The reasons are stated in one order everywhere, so the summary line, the
  card's sections and the JUnit placeholder agree: a skip on request, then a missing `strobe.json`, then the
  ignore file, then none in the project.

## [0.1.5] - 2026-12-19

### Added

- `.proofkitignore` at the repository root: which tear tests and strobe benches a proof leaves out. One glob
  per line, relative to the root, with `*`, `**`, `?`, `[…]` and `{a,b}`; a directory pattern leaves out
  everything under it, so `vendor` and `vendor/` both leave out the `vendor` tree. Discovery reads it, so it
  holds for the command line, `/proof`, the `proofkit_proof` tool and the GitHub Action without a new input.
  `!` negation, `..`, a second leading `/`, a backslash and an unclosed `[` or `{` are refused, naming the
  file and the line, before anything runs. A file that is left out counts as absent: with everything left
  out the verdict is `unproven` with the usual explanation.

### Changed

- The command line reports a fault in its setup (an unknown option, a refused `.proofkitignore` line) as one
  `error:` line, without a stack trace. The exit code is still 1.

## [0.1.4] - 2026-12-19

### Fixed

- Sticky PR comment: only a comment written by the same identity is updated. A hidden marker in the body used
  to be enough to pick the comment, so a marker in someone else's comment (on purpose, or by quoting the
  bot's comment) got edited in place of the bot's, or, when GitHub refused, kept the bot's comment from
  appearing at all. Now the lookup needs the token's own login, or, for the Actions token and GitHub App
  installation tokens, which cannot read their login, a bot-written comment, newest first. It skips a
  comment GitHub refuses or that has vanished, and posts a new comment only when there is none of its own.
  Comments that earlier runs already duplicated are left as they are: one is updated, none is deleted.
- Sticky PR comment: text from the repository could leave its place. A line of `~~~` in a failure message or
  in tool output closed the card excerpt, and a bench file name with a pipe, a backtick or link syntax broke
  the results table. The excerpt now sits in a fence one character longer than any run of tildes in it, with
  lines cut at 500 characters and at most 60 lines and 10,000 characters in all; file names are code spans
  with pipes escaped; the run link is made only for a plain http(s) address.
- Sticky PR comment: posted only when this run's proof step produced a verdict, and only from the report with
  that verdict. A `proof.json` that is merely in the checkout is no longer spoken for, a pull request number
  that is not a number stops before any request, and an unexpected error in the comment step no longer fails
  the job.
- Action script: a branch name may carry a literal `%0A`, which GitHub decoded into a line break inside the
  warning about a missing pull request base. The script now writes every percent sign as `%25` in its two
  workflow-command messages, the missing-base warning and the invalid-boolean error.

## [0.1.3] - 2026-12-19

### Added

- `--fail-on-partial` for `bun run proof`, and `fail_on_partial` for the GitHub Action (default `false`):
  a `PARTIAL` proof then exits 1, as a failed one does. The verdict, the card, `proof.json` and any JUnit XML
  are unchanged and written before the exit; the action's `exit-code` output carries the effective code, and
  the sticky comment still posts the `PARTIAL` card. The example workflow documents the input and leaves it
  off.
- GitHub Action: on `pull_request` events, with `base` and `no_base` unset, the action compares against the
  branch the pull request targets (`origin/<base_ref>`), when the checkout has that ref. Precedence is
  `no_base`, then `base`, then the pull request's base, then proofkit's own detection. A missing ref is
  reported with a warning annotation and the default detection is used; the proof never fails for it.

### Fixed

- With `--fail-on-partial` the line that names the gate is printed only when the gate is what makes the run
  exit 1. It used to be printed for every partial proof, also when a failed JUnit export (exit 3) had caused
  the exit.

### Changed

- README, Known limits: GitHub Actions did not show the uploaded JUnit XML as a native test-results view in a
  probe on 2026-12-19. The XML stays available as an artifact for third-party or custom reporters.

## [0.1.2] - 2026-12-19

### Added

- JUnit XML export of the proof report: `bun run proof --junit <path>` writes one flat suite per tear test
  file and per strobe bench (one skipped placeholder when a check was not assessed). Passing tests carry their
  run counts, failing ones their failure messages, shrunk steps and replay commands, and a strobe bench is a
  pass, a failure (`worse`), an error (`unclear`, `refused`, `error`) or skipped. Everything is escaped, and
  raw tool output stays out. The verdict and exit code do not change; exit code 3 means only the XML could
  not be written.
- GitHub Action: `junit` input (default `false`) writes `proof.junit.xml` beside the proof card, and the
  `junit` output carries its path. The example and self-proof workflows enable it and upload the file with
  the card.
- CI runs `bun run release:check` on pull requests and on pushes to `main`, so package, changelog and plugin
  metadata stay consistent between releases.

### Changed

- `bun run release:check` accepts an `Unreleased` changelog section when no release tag is given (the branch
  check). With a tag (`--tag` or a tag named by the environment) the section is still an error.
- The preflight reads a tag from the environment only when it clearly is one: `GITHUB_REF_TYPE` is `tag`, or
  `GITHUB_REF` lies under `refs/tags/`. On branch pushes and pull requests (`GITHUB_REF_NAME` is `main` or
  `<n>/merge`) the ref name is ignored, so the branch check runs there. `GITHUB_REF_NAME=<vX.Y.Z>` on its own
  still names a tag, as before.
- Each tear failure in `proof.json` carries the id of the test it came from (`test`).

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

[0.1.8]: https://github.com/wink-/opencode-proofkit/releases/tag/v0.1.8
[0.1.7]: https://github.com/wink-/opencode-proofkit/releases/tag/v0.1.7
[0.1.6]: https://github.com/wink-/opencode-proofkit/releases/tag/v0.1.6
[0.1.5]: https://github.com/wink-/opencode-proofkit/releases/tag/v0.1.5
[0.1.4]: https://github.com/wink-/opencode-proofkit/releases/tag/v0.1.4
[0.1.3]: https://github.com/wink-/opencode-proofkit/releases/tag/v0.1.3
[0.1.2]: https://github.com/wink-/opencode-proofkit/releases/tag/v0.1.2
[0.1.1]: https://github.com/wink-/opencode-proofkit/releases/tag/v0.1.1
[0.1.0]: https://github.com/wink-/opencode-proofkit/releases/tag/v0.1.0
