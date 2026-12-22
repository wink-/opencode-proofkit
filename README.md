# proofkit

A "proof-of-work" layer for changes made by coding agents. It is an [opencode](https://github.com/anomalyco/opencode)
plugin whose `/proof` command runs every tear model test and every strobe bench in a repository, writes a
**proof card** (`PROOF.md` for people, `proof.json` for tools), and tells the agent the verdict so it can fix
what failed. The card says what was checked, what was not, and never claims more than that.

Built on Anomaly's opencode v2 SDK and plugin API, [tear](https://github.com/anomalyco/tear) (deterministic
model tests) and [strobe](https://github.com/anomalyco/strobe) (statistical performance verdicts). All
MIT-licensed. Versions are pinned on purpose: opencode ships breaking SDK changes between minors. Current pin:
`@opencode/plugin`, `@opencode/schema`, and `@opencode/sdk` **2.6.5**. proofkit is server-only, with no GUI/TUI
part, so the OpenCode 2.6.4/2.6.5 GUI contract 1.22 does not apply. Release notes: [CHANGELOG.md](CHANGELOG.md).

## Install

Requirements: OpenCode V2 with a plugin API compatible with `@opencode/plugin` 2.6.5, Bun 1.4.5+ on `PATH` for
the CLI and the tear/strobe tools, and git. Tested on Linux arm64 and Windows 11. If Bun is missing, `/proof`
reports an actionable error instead of running the checks. proofkit is server-only: it exports the server parts
`.` and `./server`, with no `./gui-experimental` or `./tui` part, so the OpenCode 2.6.4/2.6.5 GUI contract 1.22 does not
apply to it.

- **OpenCode from GitHub (one line):**

  ```sh
  opencode plugin add github:wink-/opencode-proofkit#main
  ```

  This installs package `proofkit` into your global OpenCode configuration and loads plugin id `proofkit`, the
  `/proof` command, and tools `proofkit_proof`, `proofkit_tear`, and `proofkit_strobe`.
- **Pin a release** (the same form, with a tag instead of the branch):

  ```sh
  opencode plugin add github:wink-/opencode-proofkit#v0.1.8
  ```

  The installer writes that exact string to `plugins` and resolves it to the tag's commit. It needs no SSH
  key: the public repository is fetched over HTTPS. It is an npm install of the package and its dependencies
  into `$XDG_CACHE_HOME/opencode/npm/` (229 packages, about 400 MB, 42–53 s here). Do not write
  `…opencode-proofkit@v0.1.8`: that is tried over SSH and fails.
  Checked with OpenCode 2.6.5, 2.6.4 and 2.6.3 on Linux arm64, Dec 19 2026 (see the released-tag tables below).
- **Local development:** clone the repository and run `bun install`. With this checkout open in OpenCode, the
  plugin is auto-discovered from `.opencode/plugins/proofkit/`, which re-exports the same `src/plugin.ts` entry
  the package exports. To load a checkout globally instead, add its absolute path to `plugins` in
  `~/.config/opencode/opencode.json(c)` (or `$XDG_CONFIG_HOME/opencode/opencode.json(c)`):

  ```jsonc
  {
    "$schema": "https://opencode.ai/config.json",
    "plugins": ["/absolute/path/to/opencode-proofkit"]
  }
  ```

  Use one route or the other for a checkout of this repository. OpenCode loads project plugins from the
  directory it is started in: with the package installed globally **and** OpenCode started in a checkout that
  holds `.opencode/plugins/proofkit`, both load under plugin id `proofkit`, and the installed package's plugin
  ends up `failed` with `Duplicate plugin ID: proofkit`. Keep the package install for other repositories, or
  take it out of `plugins` while working in the checkout.
- **Command line only:** `bun install`, then `bun run proof --dir <repo>`.

## Use

- **In OpenCode:** type `/proof` in a session. The agent can also call `proofkit_proof`, `proofkit_tear`, and
  `proofkit_strobe` directly.
- **Command line:** `bun run proof [--dir <repo>] [--base <ref> | --no-base] [--skip-strobe] [--skip-tear] [--runs <n>]
  [--junit <path>] [--fail-on-partial]`. Exit code 0 for passed or partial, 1 for failed, 2 for inconclusive or
  unproven, 3 when `--junit` was given and the XML could not be written.
- **Help and version:** `bun run proof --help` (or `-h`) prints the options with their defaults and the exit
  codes; `bun run proof --version` (or `-V`) prints the package's version. Both exit 0, and neither runs a
  proof nor writes a card. An unknown option still prints one `error:` line and exits 1.
- **Strict gate:** with `--fail-on-partial` a `PARTIAL` proof exits 1 instead of 0, for repositories where a
  proof must be complete. Nothing else changes: the verdict is still `PARTIAL`, the card says so, `proof.json`
  and any JUnit XML are written first, and `passed`, `failed`, `inconclusive` and `unproven` keep their codes.
  One line names the gate when it is what makes the run exit 1; when a JUnit export fails instead, the run
  exits 3 with only the `junit error:` line.
- **JUnit XML:** with `--junit <path>` the same report is also written as JUnit XML, for test reporters and
  dashboards. A relative path is taken from the repository being checked, so the file sits beside `PROOF.md`
  and `proof.json`. The file holds one suite per tear test file and per strobe bench, and nothing else:
  - A tear test is one case: a pass with `runs`, `passed`, `failed` and `steps` counts in its output, a
    `<failure>` with the failure messages, shrunk steps and replay commands when runs failed, `<skipped>` when
    it has no runs. A file where tear could not report results is one `<error>`.
  - A strobe bench is one case: `better` and `same` pass (a warned bench passes and keeps its warning rows),
    `worse` is a `<failure>`, and `unclear`, `refused` and `error` are `<error>`. Its status, mode, base and
    experiment are suite properties.
  - A check that was not assessed (skipped on request, or nothing to run) is one `<skipped>` case that says why.
  - Only structured results are written, escaped; tear/strobe `detail` (raw tool output) is not. The verdict
    does not depend on the export.
- **The agent that runs the fix loop must be allowed to edit.** The session's agent decides who fixes a
  failure; an agent whose permissions deny `edit` can only delegate.

## Ignoring files

A proof covers every tear test and every strobe bench it finds under the repository root. To leave some out
(generated clones, fixtures, a test that needs a service), put a `.proofkitignore` at that root. Discovery
reads it, so it holds for the command line, `/proof` and the `proofkit_proof` tool, and the GitHub Action
alike; the action needs no input for it.

```
# generated clones and fixtures
spikes/repos/**
fixtures/
# every system test, anywhere
**/*.system.ts
# one slow test, and a directory with or without the slash
tests/slow.tear.ts
vendor
```

- One pattern per line: a glob relative to the repository root, `/` as the separator, case-sensitive. Blank
  lines and lines that start with `#` are ignored; whitespace around a line and a CR are removed.
- A pattern matches a file, or a directory on the way to it, so a directory pattern leaves out everything
  under it: `vendor` and `vendor/` both leave out the `vendor` tree.
- `*` stays within one name, `**` crosses directories (`**/*.system.ts` also matches one at the root), and
  `?`, `[…]` and `{a,b}` work as in shell globs: inside `[…]`, `[`, `{` and `}` are ordinary characters. A
  leading `/` is allowed and means nothing more.
- Not supported, and an error that stops the proof before anything runs, naming the file and the line:
  `!` negation (list what to leave out, not what to keep; with or without a leading `/`), `..`, a second
  leading `/`, a backslash, and an unclosed `[` or `{`. What each entry point then says is in
  [When the proof cannot run](#when-the-proof-cannot-run).

Dot-directories and `node_modules` are never scanned, with or without the file. The file does not touch
`strobe.json` detection or the choice of base. `proofkit_tear` and `proofkit_strobe` run the file they are
given: `.proofkitignore` decides what a proof covers, not what can be run.

The report and the card say what was left out, so a reader can tell "none" from "not run":

- `proof.json` gains an `ignored` field with the tear tests and benches that were not run, as sorted paths
  relative to the root: `{ "tear": ["slow.tear.ts"], "benches": [] }`. It is additive and appears only when
  something was left out, so a report without it is what earlier versions wrote and `schema` stays 1.
- The card counts the files under **Context** (`- Left out by .proofkitignore: 2 model test files, 1 bench
  file`) and names them in the section of their check. A line names at most 20 files and counts the rest,
  with a pointer to `proof.json`.
- When every file of a kind was left out, the section says `Not assessed: every *.tear.ts file (3) is left
  out by .proofkitignore: …` rather than that none was found, and so do the verdict's summary line, the JUnit
  placeholder and the sticky comment's cell.
- The verdict rules do not change: with nothing left to run the verdict is `UNPROVEN`, explained that way. A
  skip on request, or a missing `strobe.json`, is still the stated reason where it applies (those alone keep
  the check from running); the left-out files are named after it.

## GitHub Action

Use the composite action from a caller workflow:

```yaml
name: Proof
on:
  pull_request:
permissions:
  contents: read
  pull-requests: write
jobs:
  proof:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0   # strobe compares against a base commit
      - name: Run proofkit
        id: proof
        uses: wink-/opencode-proofkit@main
        with:
          directory: .
          comment: true
          junit: true
          # Opt-in gate: exit 1 on PARTIAL as well. Leave it off while a partial proof should pass.
          # fail_on_partial: true
          # Optional: force a base ref. Leave empty to compare against this pull request's base branch,
          # which fetch-depth: 0 puts in the checkout; proofkit falls back to its own detection otherwise.
          # base: origin/main
      - name: Upload proof card
        if: always()
        uses: actions/upload-artifact@v4
        with:
          name: proof-card
          path: |
            PROOF.md
            proof.json
            proof.junit.xml
          if-no-files-found: warn
```

Inputs: `directory` (default `.`), `base` (default empty = the pull request's base branch on
`pull_request` events, else auto-detect), `no_base` (default `false`; forces
`--no-base`), `runs` (default empty = tear default), `skip_tear` and `skip_strobe` (default `false`),
`bun_version` (default `1.4.5`), `comment` (default `false`), `token` (optional; defaults to `github.token`),
`junit` (default `false`), and `fail_on_partial` (default `false`). Outputs: `verdict` (`passed`, `failed`,
`partial`, `inconclusive`, `unproven`, or `unknown`), `exit-code` (0 passed or partial, 1 failed, 2 inconclusive
or unproven, 3 when the JUnit export failed; 1 also for partial when `fail_on_partial` is true), and `junit` (the
absolute path of `proof.junit.xml` when the `junit` input is true, empty otherwise). The action step exits with
the proof CLI code; use `if: always()` on later steps that upload artifacts, write a summary, or post a comment.
A complete caller workflow is in [`examples/proof-on-pr.yml`](examples/proof-on-pr.yml). Pin to a release tag
instead of `@main` for reproducible CI.

With `junit: true` the action runs the CLI with `--junit proof.junit.xml`, so the file lands beside the card in
the repository that was checked, and exposes that path as the `junit` output. Upload it with the card, or hand
the path to a JUnit test reporter.

With `fail_on_partial: true` the action passes `--fail-on-partial`: a `PARTIAL` proof makes the step exit 1 and
`exit-code` reports 1, while `verdict` stays `partial` and the card is unchanged. The sticky comment runs
regardless (`if: always()`) and posts the `PARTIAL` card.

On a `pull_request`, with `base` and `no_base` unset, the action compares against the branch the pull request
targets: it passes `--base origin/<base branch>`, as long as the checkout has that remote ref, which it does
with `fetch-depth: 0`. When the ref is missing (a shallow checkout) the action posts a warning annotation and
proofkit's default detection is used; the proof never fails for this. On other events nothing changes. The
precedence is `no_base`, then `base`, then the pull request's base, then the default detection. When the pull
request's base is used, the step log says so in a `proofkit: base is …` line.

When `comment: true`, the action posts or updates one sticky PR comment containing the verdict, headline,
key stats, workflow-run link, and a short card excerpt. The caller workflow must grant
`permissions: pull-requests: write` (plus `contents: read`). Fork pull requests have read-only tokens, so a
comment permission failure skips the comment without failing the proof; non-PR events and missing tokens skip
too.

Which comment is updated is decided by who wrote it, not only by the hidden marker. Anyone can put the marker
in a comment (quoting the bot's comment does), so only a comment by the token's own identity is updated, the
oldest such one; when there is none, a new comment is posted. With a personal access token or a user-to-server
token the login is read with `GET /user` and the match is exact. The token the run was given needs no lookup:
it is always `github-actions[bot]`, so the match is exact there too. The helper knows it holds that token when
the one in use is the run's own `GITHUB_TOKEN`: the action passes that token to the step beside the one in use
(a step is not given it by default), and with the `token` input left empty the two are the same. Only a GitHub
App installation token cannot name itself; with one, a bot-written comment whose body opens with the marker qualifies, newest first (one
that merely quotes a proof comment does not), and a comment GitHub refuses to let the token edit, or that has
vanished, is skipped; the log then says that the match was by bot author. A refusal is not what protects
anyone else's comment: with write access GitHub lets a token edit a comment another author wrote, so a
comment by anyone else is never tried. A `token` that differs from the run before therefore leaves the
earlier comment alone and adds a new one. Comments that earlier runs already duplicated are left as they
are: one is updated, none is deleted.

The comment is made only when the proof step produced a verdict, and from the report with that verdict. The card
excerpt is rendered from that report without what a failed `tear` or `strobe` call printed, to stderr or, for a
bench, to stdout: process output can hold anything a test printed, so it stays in the card on disk, in
`proof.json` and in the `proof-card` artifact, and the excerpt names the file and says where the output is. Text
from the repository stays where it is put: the card excerpt sits in a tilde fence one character longer than
any run of tildes in it, with lines cut at 500 characters and at most 60 lines and 10,000 characters in all
(a note says when the card was cut), and bench file names are code spans with pipes escaped. An unexpected
error in the comment step is reported and skipped; it never fails the job.

## Release workflow

Releases are tag-driven. [`.github/workflows/release.yml`](.github/workflows/release.yml) runs on pushed `v*`
tags; [`v0.1.1`](https://github.com/wink-/opencode-proofkit/releases/tag/v0.1.1),
[`v0.1.2`](https://github.com/wink-/opencode-proofkit/releases/tag/v0.1.2),
[`v0.1.3`](https://github.com/wink-/opencode-proofkit/releases/tag/v0.1.3),
[`v0.1.4`](https://github.com/wink-/opencode-proofkit/releases/tag/v0.1.4),
[`v0.1.5`](https://github.com/wink-/opencode-proofkit/releases/tag/v0.1.5),
[`v0.1.6`](https://github.com/wink-/opencode-proofkit/releases/tag/v0.1.6),
[`v0.1.7`](https://github.com/wink-/opencode-proofkit/releases/tag/v0.1.7) and
[`v0.1.8`](https://github.com/wink-/opencode-proofkit/releases/tag/v0.1.8) were released this way:

1. `bun run release:check -- --tag "$GITHUB_REF_NAME"` verifies that `package.json` is semver and matches the
   latest released `CHANGELOG.md` heading, that the changelog section/link exists, that the package exports
   resolve and the local plugin metadata agrees, and that the tag is `v<version>`.
2. `bun run check` and `bun run test` run.
3. The matching changelog section becomes the GitHub Release notes, and `gh release create --verify-tag`
   creates the release with `contents: write`.

`workflow_dispatch` with a `tag` input validates the same checks but creates no release.

The preflight has two modes. Without a tag it is the branch check and passes while an `## [Unreleased]` section
sits at the top of the changelog, which is where work in progress goes. With a tag the checkout must be exactly
that release, so an `Unreleased` section fails the check: move it into a `## [<version>] - <date>` heading
before tagging. A tag comes from `--tag`, or from the environment, but only when the environment clearly says
so: `GITHUB_REF_TYPE` is `tag`, or `GITHUB_REF` lies under `refs/tags/`. On a branch push or a pull request
(`GITHUB_REF_NAME` is `main` or `<n>/merge`) the ref name is ignored. Set on its own, `GITHUB_REF_NAME=<vX.Y.Z>`
still names a tag, for running the release check by hand.

CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) runs `bun run release:check` on every pull request
and push to `main`. There it is the branch check: `package.json`, the latest released changelog heading, the
release link and the plugin metadata must agree, and an `Unreleased` section is allowed.

This repository runs its own action on pull requests and pushes to `main` in
[`.github/workflows/proof.yml`](.github/workflows/proof.yml), using the local action (`uses: ./`), posting a sticky
PR comment (`comment: true`, `pull-requests: write`), and uploading `PROOF.md`, `proof.json` and `proof.junit.xml`
(`junit: true`) as the `proof-card` artifact.

## Verdicts

| Verdict | Meaning | What `/proof` tells the agent |
|---|---|---|
| `PASSED` | Model tests passed and performance is not worse than the base | Report it; add nothing |
| `FAILED` | A model test failed, or performance is worse | Fix the failing check, then run `/proof` again |
| `PARTIAL` | Something passed; the rest was not assessed | Report it; add nothing unless asked |
| `INCONCLUSIVE` | Nothing failed, but a check could not reach a decision | Do not change code to force a decision |
| `UNPROVEN` | Nothing was checked: no tear tests and no strobe bench | Report it; add nothing unless asked |

## When the proof cannot run

A fault in the setup stops a proof before it has a result: a refused [`.proofkitignore`](#ignoring-files) line,
or a directory that cannot be read. Nothing is checked and no card is written, so no verdict is reported.

- `/proof` tells the session once, in one sentence: what stopped it (the file and the line, or the path), that
  no verdict was reached and no card was written, and that this is a fault in the setup to fix, not a failing
  check. It does not send the agent after a failing check.
- `proofkit_proof` fails its call with the same sentence. That is how a tool says it could not do its job:
  OpenCode gives the model the sentence, and the call counts as failed. It returns no card and no verdict.
- The CLI prints the fault as its one `error:` line and exits 1.

If the proof ran but its files could not be written (a read-only directory, say), the verdict stands: `/proof`
reports it, and `proofkit_proof` returns the card's text. Both then say what is on disk, as it is: the card is
written before the report, so a report that could not be written leaves this run's `PROOF.md` there without a
`proof.json`, and anything else in their place is from an earlier run. Neither says a card is absent when one
is there.

## What a repository needs

- **Model tests:** `*.tear.ts` files anywhere in the tree. Dot-directories and `node_modules` are not scanned,
  and a [`.proofkitignore`](#ignoring-files) at the root can leave files out.
- **Performance:** a `strobe.json` and `*.bench.ts` files (`bunx @hona/strobe init --target lib` writes a first
  one). Use `script()` targets and give each run at least 100 ms of work.
- The base for the comparison is detected from `origin/HEAD`, else `origin/main`, `main`, `origin/master` or `master`;
  override with `--base` or force an A/A comparison with `--no-base`. The GitHub Action tries the pull request's
  base branch before that detection; see [GitHub Action](#github-action).

## An embedded host has no credentials

`OpenCode.create()` starts with an empty credential store and does not read what `opencode auth login` stored.
Left alone, it only offers the `opencode` provider's anonymous free models, and they stop at the free limit.
`src/credentials.ts` hands the host the CLI's stored credentials: it runs `opencode auth export` and creates each
requested entry with `credential.create`. Secrets pass from the CLI's output into the host's memory; they are
never logged or written to disk.

Import the **account sign-in** (`PROOFKIT_IMPORT=opencode`). That alone unlocks `opencode-go` and the Console
providers, exactly as the CLI sees them. The separate **Z.AI Coding Plan** key is its own integration
(`zai-coding-plan`): import it by name for z.ai models, for example
`PROOFKIT_IMPORT=opencode,zai-coding-plan PROOFKIT_MODEL=zai-coding-plan/glm-5.4`. The separate "OpenCode Go" API-key
entry is expired (the gateway says so) and the CLI does not depend on it.

The import is not effective the moment it returns. One to three seconds later the catalog changes, and the
host's default model changes with it: until then it is a free `opencode` model (here `opencode/big-pickle`),
afterwards the configured one. A session started in between runs on the free model without a word. So
`src/host.ts` waits, and naming the model (`PROOFKIT_MODEL=provider/model`) makes that wait exact.

## Verified on Windows 11, Dec 18 2026

Without a model:

| Scenario | Result |
|---|---|
| `vercel/ms`, untouched clone | `UNPROVEN`, exit 2 |
| `vercel/ms` + proofs, source unchanged | `INCONCLUSIVE`: tear 50/50; strobe `cpu.work` +1% (CI −4% … +6%), "underpowered" on this busy desktop after 12 pairs in 26 s |
| `vercel/ms`, one wrong factor in the parser (a minute of 61 s) | `FAILED`, with a 3-step trace and a replay command |
| `vercel/ms`, correct but slower | `FAILED`: tear 50/50, strobe `cpu.work` +85% (CI +70% … +97%) in 28 s |
| `camelcase` + proofs, clean / planted bug (`_` dropped from the separators) | 50/50 passed / `FAILED` on `"foo _ bar"` → `"foo_Bar"` |
| `escape-string-regexp` + proofs, clean / planted bug (`.` no longer escaped) | 50/50 passed / `FAILED` on `escaped "a.b" rejects "axb"`, shrunk from 15 steps to 1 |
| This project, whole tree, after `bun run fixtures` | 5 model tests found in subfolders, 250/250 runs (before `tests/` was added; see the Linux run below) |
| `ms` with `--skip-strobe`, with both checks skipped | `PARTIAL` / `UNPROVEN`, and the card says the checks were skipped on request |

With a real model (`opencode-go/deepseek-v4.1-flash`, on an OpenCode Go subscription), all on the final code:

| Scenario | Result |
|---|---|
| One headless prompt, model named | Reply "OK", `session.execution.succeeded`, 6.6 s end to end |
| One headless prompt, no model named | Lands on the configured Go model, not the free fallback: reply "OK", 7.5 s |
| `/proof` on a clean repo, then the agent | Card `PARTIAL`; the agent read it, reported "Nothing failed", changed nothing: 13.5 s, 2 steps |
| `/proof` on the planted bug, `build` agent | Card `FAILED`; the agent restored `_` in `SEPARATOR`, re-ran `/proof`, reported `PARTIAL`; source byte-identical to the original: 25.4 s, 6 steps |
| Same, with the default `interpreter` agent | The agent cannot edit (`deny edit:*`) and delegated to an `orchestrator` subagent; nothing was fixed within the run |

The fixtures live in `spikes/repos/`, which the repository does not keep: three libraries, each with its proofs,
and a sample package. Their sources are in `spikes/.proofs/`. `bun run fixtures` fetches each library at the
commit it was verified against, copies its proofs in, and builds the sample package with a history. After that,
`bun run proof --dir spikes/repos/ms` runs any of it again. The sources are in a dot-directory because a copy of
a test whose library is not there yet would fail the whole-tree proof of a fresh checkout.

## Verified on Linux (arm64), Dec 18–19 2026

Ubuntu 26.04.1 LTS on an Oracle VPS (2 logical CPUs, KVM), Bun 1.4.5, OpenCode 2.6.3, 2.6.4 and 2.6.5. The first pass had
no credentials or model configured; the live-model rows below used the stored Z.AI Coding Plan credential through
`PROOFKIT_IMPORT` (secrets were not logged). A fresh checkout with `bun install` (338 packages):

| Command | Result |
|---|---|
| `bun run check` | passed |
| `bun run test` | 19 tests, 50/50 runs each (950/950), about 76 s |
| `bun run fixtures` | cloned `ms`, `camelcase`, `escape-string-regexp` at the pinned commits; built `strobe-init` |
| `bun run tools-check` (default `strobe-init`) | `proofkit_proof`: `PASSED` (tear 50/50; strobe `same (warned)`) in two runs and `INCONCLUSIVE` (strobe `unclear (warned)`) in another; `proofkit_tear`: pass 50/50; `proofkit_strobe`: `same (warned)` and `unclear (warned)` observed |
| `bun run proof --dir spikes/repos/camelcase` | `PARTIAL`, exit 0: tear passed, no strobe configured |
| `bash scripts/action-proof.sh` with `PROOF_DIRECTORY=spikes/repos/camelcase` | exit 0; outputs `verdict=partial`, `exit-code=0`; card `PARTIAL` |
| `bun run proof --dir .` after `fixtures` | `PARTIAL`, exit 0: 24 model tests, 1200/1200 runs (5 fixture tests + 19 in `tests/`) |
| same with `--junit proof.junit.xml` | `PARTIAL`, exit 0; `proof.junit.xml` beside the card parses: 25 suites, 25 cases (24 tear passes with run counts that sum to the 1200 runs, 1 skipped strobe placeholder), 0 failures, 0 errors, 11.0 KB |
| `bun run proof --dir <scratch repo> --junit out/proof.junit.xml` on a failing, a passing and a broken tear test | `FAILED`, exit 1; the XML has `<failure>` on the failing test with its message, step and replay command, `<error>` for the file tear could not read, the passing test with counts, and a skipped strobe placeholder; `out/` was created |
| same with `--junit <a regular file>/proof.junit.xml` | exit 3 and `junit error: could not write …` on stderr; card and verdict unchanged |
| `bash scripts/action-proof.sh` with `PROOF_DIRECTORY=<scratch repo>` and `PROOF_JUNIT=true`, run from another directory | exit 1 (`FAILED`); outputs `verdict=failed`, `exit-code=1`, `junit=<scratch repo>/proof.junit.xml` beside the card. With `PROOF_JUNIT=false`: `junit=` empty |
| `bun run proof --dir spikes/repos/camelcase --fail-on-partial` | `PARTIAL`, exit 1, and the line `exit: 1 (partial counts as a failure because --fail-on-partial is set)`; the card says `PARTIAL`. Without the flag: exit 0 |
| `bun run proof --dir spikes/repos/strobe-init --fail-on-partial` | `PASSED`, exit 0: the gate leaves a passed proof alone. With both checks skipped (`UNPROVEN`), the flag on: exit 2 |
| `bash scripts/action-proof.sh` with `PROOF_DIRECTORY=spikes/repos/camelcase` and `PROOF_FAIL_ON_PARTIAL=true` | exit 1; outputs `verdict=partial`, `exit-code=1`, `junit=`; the card is written and says `PARTIAL`. With `PROOF_FAIL_ON_PARTIAL=false`: exit 0, `exit-code=0`. With `PROOF_JUNIT=true` as well: `junit=<repo>/proof.junit.xml`, the XML written (2 tests, 1 skipped) before the exit |
| `bash scripts/action-proof.sh` with `PROOF_FAIL_ON_PARTIAL=maybe` | exit 2, `invalid boolean input 'maybe' (use true or false)`, no outputs written |
| `bun src/cli.ts --dir spikes/repos/camelcase --fail-on-partial --junit <a regular file>/proof.junit.xml` | exit 3; `junit error: could not write …` on stderr; no gate line; the card is written and says `PARTIAL`. With a writable path: exit 1 and the gate line |
| `bash scripts/action-proof.sh` with `PROOF_DIRECTORY=<scratch checkout>` and `PROOF_PR_BASE=release/1.x`, a remote ref that checkout has | exit 0; the log says `proofkit: base is origin/release/1.x (the pull request's base branch)`; the card's base is `origin/release/1.x` |
| same with `PROOF_PR_BASE=nope/xyz`, which the checkout does not have | exit 0; `::warning::pull request base 'origin/nope/xyz' is not in this checkout, so proofkit uses its default base detection. …`; the card's base is what the default detection found |
| same with `PROOF_PR_BASE` empty, and with it unset | exit 0; nothing about a pull request base in the log; the default detection is used |
| same with `PROOF_PR_BASE=release/1.x` and `PROOF_NO_BASE=true`, then with `PROOF_BASE=origin/master` | the explicit input wins: the card's base is `none found` (A/A), respectively `origin/master`; no line about a pull request base |
| `PROOF_DIRECTORY=<an empty directory, no git>` with `PROOF_PR_BASE=develop` | the warning, then the proof runs: `UNPROVEN`, exit 2 |
| `bash scripts/action-proof.sh` with `PROOF_PR_BASE=release/9%0A9`, a ref the checkout does not have | the warning carries `'origin/release/9%250A9'`: the percent sign is written as `%25`, so GitHub shows `%0A` instead of a line break. `git check-ref-format` rejects branch names with `:` or a line break (`x::warning::spoofed`, a name with a newline) and accepts `bug%0Afix`, so a base ref cannot forge a workflow command |
| `tests/comment.tear.ts`, 35 scenarios against a fake `gh` (offline), three of them with the environment `action.yml` gives the comment step (`action-default-token-foreign-bot-only`, `action-default-token-own-behind-foreign`, `action-custom-token`) | updates only a comment by the token's own login, oldest first; a marker in someone else's comment is ignored and a new comment posted; with a login `GET /user` will not give, bot-written marker comments are tried newest first and a refused one is skipped, and a comment that only quotes a proof comment is not a candidate; the run's own `GITHUB_TOKEN` is matched as `github-actions[bot]` without a lookup, and a foreign bot's marker comment is never written to; in Actions with another token in the `token` input the bot fallback applies and says so; a vanished comment leads to a new one; a run whose tear file and bench both crashed publishes the card without what they printed to stderr or to stdout, with a line in each place; with the environment from `action.yml` and the `token` input empty the identity is known with no login lookup, and a foreign bot's marker comment gets a new comment beside it; no run writes more than one comment. The body: a card with `~~~` and `~~~~~~~` lines sits in an 8-tilde fence and every card line is inside it; `<script>`, `@everyone`, a link and an image stay inside too; 203 lines with one of 5,000 characters come out as 60 lines of at most 502 characters with a note; bench paths with a backtick, a pipe, `@` and link syntax become one cell each; a run URL that is not a plain address makes no link |
| the same eight times with one defence removed at a time (ownership filter, fence length, code spans, verdict gate, new-comment fallback, bot fallback, report check, excerpt limit) | each removal fails its scenario |
| on a pull request: a decoy comment written by a user account and carrying the marker, next to the bot's own comment; then the Proof workflow rerun | `proof comment updated (<id>) (the token's login is not readable; matched by bot author)`: the bot's comment was updated, the decoy's body and time were untouched. The default Actions token is refused by `GET /user`, like any installation token |
| the bot's comment removed, so that only the decoy carried the marker; rerun | `proof comment posted`: a new comment by `github-actions[bot]`, the decoy still untouched; the next rerun updated that new comment and added none |
| the same decoy beside the bot's comment with the run's own `GITHUB_TOKEN`, after that token's identity was made known without a lookup (`actions-token-exact-identity`, `actions-token-foreign-bot-only`, `actions-run-custom-token`, `app-token-quoted-marker-only`, against a fake `gh`) | `proof comment updated (<id>)` with no note, for the token is `github-actions[bot]` by name; with only a foreign bot's marker comment `proof comment posted`, and no write to it is attempted; a comment that only quotes a proof comment is never a candidate. Before this, a foreign bot's comment was written to and the run relied on GitHub refusing it |
| `tests/card.tear.ts`, the same report rendered for disk and for a pull request comment (`failed-bench-stdout-kept`, `failed-bench-stdout-left-out`, `verdict-and-refusal-reports-kept`) | a failed bench call's stdout and stderr are in the first and out of the second, the bench named in both and a line left in place; a verdict's report and a refusal's report are in both. Before this, the comment's card still carried the stdout |
| `action.yml` as `tests/action.tear.ts` reads it | the comment step passes the run's own token beside the one in use: `GITHUB_TOKEN: ${{ github.token }}` next to `GH_TOKEN`. A step is not given `GITHUB_TOKEN` by default, and with the helper's change alone the rule could not apply: on the Proof run of that commit the log still read `matched by bot author`. With the environment built from each manifest and a fake `gh`: with the helper's change alone the default token still wrote to a foreign bot's marker comment; with both it posts a new comment, and updates its own with no note. `tests/comment.tear.ts` runs the helper with that environment as well: without the line, its default-token scenarios write to a foreign bot's comment |
| `discoverChecks` on this repository, without and with a `.proofkitignore` holding `spikes/repos/**` | 24 tear files and 2 benches, 4 of the tests under `spikes/repos`; then 20 and 0, none under `spikes/repos`. With a third line `!keep` added: it throws `.proofkitignore line 3: `!` negation is not supported: …` |
| a scratch repository with three passing tear tests, `fast.tear.ts`, `slow.tear.ts` and `vendor/deep/vendored.tear.ts`, through `bun src/cli.ts --dir` | no file: the card covers all three, `PARTIAL`, exit 0. `slow.tear.ts`: the other two. `vendor/`, and `vendor`: `fast` and `slow`. `fast.tear.ts` and `vendor/`: `slow` alone. `**/*.tear.ts`: `UNPROVEN`, exit 2. A second line `!fast.tear.ts`: exit 1, ``error: .proofkitignore line 2: `!` negation is not supported: …``, one line, no card written |
| the same scratch repository through `bash scripts/action-proof.sh` | `**`: exit 2, `verdict=unproven`, `exit-code=2`; the refused line: exit 1, `verdict=unknown`, `exit-code=1`, with the `error:` line in the step log |
| `tests/ignore.tear.ts`, 40 scenarios | the rules (27 texts: what each leaves out, or what it refuses and on which line), discovery over 8 trees (what is covered and what `ignored` says was left out), three whole proofs with nothing to run (everything left out, benches left out next to a `strobe.json`, and nothing to ignore), the real CLI on a refused line, and the path form on every platform. Seven rules removed one at a time (a directory on the way, the trailing slash, `..`, `!`, discovery itself, the POSIX form, the one-line error) each fail a scenario |
| a scratch repository with three passing tear tests and one bench, and a `.proofkitignore` of `slow.tear.ts`, `vendor/` and `perf/`, through `bun src/cli.ts --dir --junit` | `PARTIAL`, exit 0. Context: `- Left out by .proofkitignore: 2 model test files, 1 bench file`. Model tests: `2 files (*.tear.ts) left out by .proofkitignore, not run: slow.tear.ts, vendor/v.tear.ts.` then the one that ran. Performance: `Not assessed: This project has no strobe.json.`, then `1 file (*.bench.ts) left out by .proofkitignore, not run: perf/big.bench.ts.` `proof.json` has `ignored: { tear: [slow.tear.ts, vendor/v.tear.ts], benches: [perf/big.bench.ts] }`. The comment's cell: `1 file, 50/50 runs passed, 2 left out by .proofkitignore` |
| the same with `**/*.tear.ts` and `**/*.bench.ts` | `UNPROVEN`, exit 2: `Nothing was checked: every model test is left out by .proofkitignore (3 files) and this project has no strobe bench.` Model tests: `Not assessed: every *.tear.ts file (3) is left out by .proofkitignore: fast.tear.ts, slow.tear.ts, vendor/v.tear.ts.` The JUnit placeholder: `Not assessed: every *.tear.ts file (3) is left out by .proofkitignore.` |
| the same card, JUnit and comment changes with one removed at a time (seven: the section's wording, the Context count, the summary, the JUnit placeholder, the comment's note, the only-when-something-was-left-out rule, the cap of 20) | each removal fails a scenario |
| `discoverChecks` on this repository, which has no `.proofkitignore` | 24 tear files and 2 benches, `ignored` empty; the report and the card are as before |
| `bun run release:check` | `Release preflight: ok`, package 0.1.8, tag not checked (the branch check) |
| `bun run release:check -- --tag v0.1.8` | `Release preflight: ok`, tag v0.1.8 |
| `bun run release:check -- --tag v0.1.7` | failed, exit 1: `tag v0.1.7 does not match package version 0.1.8` |
| `bun run release:check -- --tag v0.1.1` | failed, exit 1: `tag v0.1.1 does not match package version 0.1.8` |
| `bun src/release-check.ts --tag v0.1.8 --notes` | the `[0.1.8]` section and nothing else: its Added entry (`--help` and `--version` for the command line, answered before anything is run) and its Changed entry (the README's note on a package install beside a checkout's local plugin), without link definitions, any other version heading or any `Unreleased` text |
| `bun run release:check` under a simulated pull request (`GITHUB_REF_TYPE=branch`, `GITHUB_REF=refs/pull/34/merge`, `GITHUB_REF_NAME=34/merge`) and under a push to `main` | `Release preflight: ok`, tag not checked, both times. The preflight of v0.1.1 failed both: `tag "34/merge" is not v<semver>`, `tag "main" is not v<semver>` |
| same under a simulated tag push (`GITHUB_REF_TYPE=tag`, `GITHUB_REF=refs/tags/v0.1.8`, `GITHUB_REF_NAME=v0.1.8`) | ok, tag v0.1.8; with `refs/tags/v0.1.7` instead it fails with the tag mismatch |
| `GITHUB_REF_NAME=v0.1.8 bun run release:check`, nothing else set | ok, tag v0.1.8: a bare ref name still names a tag |
| on a copy of the checkout with `## Unreleased` put back above the release heading: tag-push environment, then pull-request environment | failed, exit 1: `CHANGELOG.md still has an Unreleased section; move it into the [0.1.8] heading before tagging v0.1.8`; then ok, exit 0 |
| `bun run auth-check` (no `PROOFKIT_IMPORT`) | 341 integrations, 0 credentials, 10 `opencode` free models |
| `opencode auth export` (CLI 2.6.3 and 2.6.4) | exit 0; 2 entries: `opencode` (oauth) and `zai-coding-plan` (key); secrets not logged |
| `bun run auth-check` with `PROOFKIT_IMPORT=opencode,zai-coding-plan` | 2 credentials imported (`opencode` oauth, `zai-coding-plan` key), 63 models including `zai-coding-plan` |
| `PROOFKIT_IMPORT=opencode PROOFKIT_MODEL=zai-coding-plan/glm-5.4 bun run embed` | exit 1 after ~60 s: `model zai-coding-plan/glm-5.4 is not available to the embedded host` because the z.ai key was not imported |
| `PROOFKIT_IMPORT=opencode,zai-coding-plan PROOFKIT_MODEL=zai-coding-plan/glm-5.4 bun run embed` | exit 0, 8.6 s: `session.execution.succeeded`, reply `OK`, cost 0, tokens `{input: 6643, output: 2, reasoning: 13}` |
| `PROOFKIT_IMPORT=opencode,zai-coding-plan PROOFKIT_MODEL=zai-coding-plan/glm-5.4 bun run events-check` | exit 0, 9.5 s: `session.execution.succeeded`, reply `OK`; event stream included `session.execution.started` through `session.execution.succeeded` |
| `PROOFKIT_IMPORT=opencode,zai-coding-plan PROOFKIT_MODEL=zai-coding-plan/glm-5.4 bun run host-check spikes/repos/camelcase` | exit 0: `/proof` registered; card `PARTIAL`; agent run `session.execution.succeeded` in 17.8 s, 2 steps, tool `read`, cost 0 |
| `PROOFKIT_IMPORT=opencode,zai-coding-plan bun run embed` (no model named) | script exit 0 but session `failed` in 8.0 s: default was `opencode/gemini-helium`, `AI.Error: Spend limit exhausted`; no assistant text |
| `PROOFKIT_IMPORT=opencode,zai-coding-plan bun run host-check spikes/repos/camelcase` (no model named) | `/proof` still wrote `PARTIAL`; agent run `session.execution.failed` in 15.6 s, no text |
| Isolated OpenCode 2.6.3 server + plugin from `main` | `/proof` wrote a `PARTIAL` card (`camelcase.tear.ts` 50/50, 1500 steps); `proofkit_tear` completed inside the server with `camelcase.tear.ts: pass (50/50 runs passed)` |

### OpenCode 2.6.4 upgrade check, Dec 19 2026

Dependencies bumped from `@opencode/*` 2.6.3 to **2.6.4**; the server plugin surface is unchanged. proofkit has no
GUI/TUI part, so GUI contract 1.22 and Desktop scoped `Commands.Run` permissions do not apply; server
`CommandDefinition` remains `name`/`description`/`execute`.

| Command | Result |
|---|---|
| `bun run check` with 2.6.4 types | passed |
| `bun run test` with 2.6.4 types | 19 tests, 50/50 runs each (950/950) |
| `PROOFKIT_IMPORT=opencode,zai-coding-plan PROOFKIT_MODEL=zai-coding-plan/glm-5.4 bun run host-check spikes/repos/camelcase` with 2.6.4 SDK | `/proof` registered; card `PARTIAL`; agent `session.execution.succeeded` in 18.8 s, 2 steps, tool `read`, cost 0 |
| `bun run tools-check` with 2.6.4 SDK | `proofkit_proof` `PASSED` (tear 50/50; strobe `same (warned)`); `proofkit_tear` pass 50/50; `proofkit_strobe` `same (warned)` |
| Isolated OpenCode **2.6.4** server + package plugin (`a48e475`) | `opencode plugin add github:wink-/opencode-proofkit#feat/opencode-2.6.4` exit 0; `/api/plugin` active; `/api/command` has `proof`; `/proof` wrote a `PARTIAL` card (`camelcase.tear.ts` 50/50, 1500 steps); `proofkit_tear` completed with `camelcase.tear.ts: pass (50/50 runs passed)` |
| `bun run models` / `bun run agents-check` | 10 free models on `opencode` / 7 agents |

The strobe comparisons on the 2-core VM took 10–29 s and returned `same (±2%) (warned)` in some runs and
`unclear (warned)` in another, with warnings for running in a VM, `VariantPlacement` and `OverheadBudget`. The VM
can reach a verdict on the small sample, but it is not reliably quiet.

Live-model runs used the stored Z.AI Coding Plan credential through `PROOFKIT_IMPORT`; secrets were not logged.
Name the model: without `PROOFKIT_MODEL` the host's default was `opencode/gemini-helium`, which failed with
`Spend limit exhausted`. The Windows-machine observations (the npm Bun shim and the `strobe run` refusal) were not
re-tested. On Linux strobe kept its base checkout under `~/.local/share/strobe/builds/`, not `%LOCALAPPDATA%`.

### OpenCode 2.6.5 upgrade check, Dec 19 2026

Dependencies bumped from `@opencode/*` 2.6.4 to **2.6.5**; the server-side declarations are unchanged. In
`@opencode/plugin` only `package.json` and one doc-comment line of `gui-experimental/opencode.d.ts` differ; in
`@opencode/schema` only `package.json`; `@opencode/sdk` keeps its public declarations and changes one internal type
(`dist/internal/host.d.ts`) that none of proofkit's imports names. proofkit imports `@opencode/plugin`,
`@opencode/plugin/promise/tool`, `@opencode/schema/tool` and the root of `@opencode/sdk`. The package version stays
0.1.8: this is a pin move, not a release.

| Command | Result |
|---|---|
| `bun run check` with 2.6.5 types | passed |
| `bun run test` with 2.6.5 types | 20 tests, 50/50 runs each (1000/1000) |
| `PROOFKIT_IMPORT=opencode,zai-coding-plan PROOFKIT_MODEL=zai-coding-plan/glm-5.4 bun run host-check spikes/repos/camelcase` with 2.6.5 SDK | `/proof` registered; card `PARTIAL`; agent `session.execution.succeeded` in 25.5 s, 3 steps, tools `read` and `shell`, with the fixture's tracked files and `HEAD` unchanged afterwards, cost 0 |
| `bun run tools-check` with 2.6.5 SDK | exit 0 twice: `proofkit_proof` `PASSED` on the first run and `INCONCLUSIVE` on the second (tear 50/50 both times; the strobe comparison found performance not worse than the base once and could not decide the next time); `proofkit_tear` pass 50/50; `proofkit_strobe` `unclear (warned)` |
| Isolated OpenCode **2.6.5** server + the released package (`v0.1.8`) | see the released-tag table below |

The two `proofkit_proof` verdicts differ only in the strobe comparison, which is statistical and ran on a loaded
2-core VM; nothing failed in either run.

### Released tag `v0.1.6` in OpenCode, Dec 19 2026

Everything below ran isolated: a wrapper with an empty environment (`env -i`), its own `HOME` and `XDG_*`
directories in a temporary location, and `serve --hostname 127.0.0.1 --port <its own>`. No credentials existed
in it. The released tag was checked on both an OpenCode 2.6.4 and an OpenCode 2.6.3 build, on Linux arm64.

| Scenario | Result |
|---|---|
| `opencode plugin add github:wink-/opencode-proofkit#v0.1.6` with an OpenCode **2.6.4** build, and with an OpenCode **2.6.3** build | exit 0 both times (42 s and 72 s). The installer wrote `"plugins": ["github:wink-/opencode-proofkit#v0.1.6"]` and installed `proofkit` 0.1.6 under `$XDG_CACHE_HOME/opencode/npm/git-opencode-proofkit-…/node_modules/proofkit` (334 packages, 925 MB); its lock resolves the package to `…opencode-proofkit.git#67a35595b4a3487fa426842eb9c678cd0f860392`, the commit the tag points at |
| Isolated **2.6.4** server with that install (`127.0.0.1:42646`) | `/api/plugin`: `id: proofkit`, source `package`, target `github:wink-/opencode-proofkit#v0.1.6`, version `67a3559…`, state `active`; the log has `loading plugin id=github:wink-/opencode-proofkit#v0.1.6`. `/api/command` lists `proof`. `POST /api/session/{id}/command {name: proof}` → 204, and a `PARTIAL` card in the scratch repository (`split.tear.ts` passed 50/50 runs). The agent then read the card and reported "Verdict: PARTIAL … Nothing failed"; the session ended `succeeded`, on the anonymous `opencode/big-pickle` without credentials (about 2 300 tokens, reasoning included) |
| The three tools on that server, as the agent sees them | asked for its `proofkit_*` tools, the agent (the anonymous `opencode/big-pickle`, no credentials, about 2 000 tokens, reasoning included) listed `proofkit_proof`, `proofkit_strobe` and `proofkit_tear`, then ran `proofkit_tear` with `split.tear.ts`: `split.tear.ts: pass (50/50 runs passed)` |
| The same server check on an OpenCode **2.6.3** build (`127.0.0.1:42647`) | `/api/plugin` active from the same commit, `/api/command` has `proof`, `/proof` wrote a `PARTIAL` card. The listing fills in a moment after the port answers: asked at once it was still empty, settled about a second later |
| The `#main` form, and the `@` form | `plugin add github:wink-/opencode-proofkit#main` exit 0 (45 s), written as given, resolved to `main`'s head `67a3559…`, today the tag's own commit. `github:wink-/opencode-proofkit@v0.1.6` fails at once: the installer tries it over SSH (`Permission denied (publickey)` without a key). The `#` form needs no key |
| Isolation, before and after | each isolated server had no inherited `OPENCODE_*` variable and wrote its database and log into its own root; the test host's existing OpenCode server stayed the same process on the same port; its configuration files had the same sha256 (content never read or printed); no `opencode-proofkit` was installed into it; every isolated root was deleted afterwards |
| One installer stall | one of four `plugin add` runs on the 2.6.4 build (the first `#main` attempt) did not return: after the install it sat idle with one TLS connection open for over ten minutes. Killed, and the retry finished in 45 s. A matter of the installer, not of the package |

### Released tag `v0.1.7` in OpenCode, Dec 19 2026

Everything below ran isolated: a wrapper with an empty environment (`env -i`), its own `HOME` and `XDG_*`
directories in a temporary location, and `serve --hostname 127.0.0.1 --port <its own>`. No credentials existed
in it. The released tag was checked on both an OpenCode 2.6.4 and an OpenCode 2.6.3 build, on Linux arm64, each
build in one run from a clean root.

| Scenario | Result |
|---|---|
| `opencode plugin add github:wink-/opencode-proofkit#v0.1.7` with an OpenCode **2.6.4** build, and with an OpenCode **2.6.3** build | exit 0 (58 s and 44 s): `Plugin "github:wink-/opencode-proofkit#v0.1.7" installed and added to …/opencode/opencode.json`. The configuration holds `"plugins": ["github:wink-/opencode-proofkit#v0.1.7"]`; `proofkit` 0.1.7 is installed under `$XDG_CACHE_HOME/opencode/npm/git-opencode-proofkit-…/node_modules/proofkit` (229 packages, about 400 MB), and its `package-lock.json` resolves the package to `…opencode-proofkit.git#8c5a0b133bca70f01395c28ca6342536a0735b49`, the commit the tag points at |
| Isolated **2.6.4** server with that install (`127.0.0.1`, on a port of its own) | `GET /api/plugin`: `id: proofkit`, source `package`, target `github:wink-/opencode-proofkit#v0.1.7`, version `8c5a0b133bca70f01395c28ca6342536a0735b49`, state `active`, and the only plugin on the server that is not one of OpenCode's own; the log has `loading plugin id=github:wink-/opencode-proofkit#v0.1.7`. `GET /api/command` lists `proof` (beside `automation`, `goal`, `init` and `review`). `POST /api/session/{id}/command` with `{"name":"proof","text":""}` → 204, and `PROOF.md` and `proof.json` were there at once: **`PARTIAL`**, `split.tear.ts` passed 50/50 runs (200 steps) |
| The turn that `/proof` starts on that server | the command's text reached the session as its user message (`PARTIAL: Some checks passed; … The proof card is at …/PROOF.md. What to do next depends on the verdict: …`). The agent (the anonymous `opencode/big-pickle`, no credentials) read `PROOF.md` and answered "**Verdict:** PARTIAL (nothing failed) … `split.tear.ts` passed (1 file, 50/50 runs, 200 steps total) … No fixes needed based on this card. I haven’t added any tests or benches." The turn ended 25 s later with the session `idle`, outcome `succeeded` |
| The three tools on that server, as the agent sees them | asked through `POST /api/session/{id}/prompt` for its `proofkit_*` tools, in a turn of its own: it searched the Code Mode catalog, which lists `tools.proofkit_proof`, `tools.proofkit_strobe` and `tools.proofkit_tear` with their signatures; it ran `tools.proofkit_tear({ file: "split.tear.ts" })` → `split.tear.ts: pass (50/50 runs passed)`; and it answered, in two lines, `proofkit_ tools: proofkit_proof, proofkit_strobe, proofkit_tear` / `proofkit_tear(split.tear.ts): pass (50/50 runs passed)`. 40 s, outcome `succeeded` |
| The same on an OpenCode **2.6.3** build | `/api/plugin` active from the same commit, again the only plugin that is not OpenCode's own; `/api/command` lists `proof`; the command returned 204 and wrote a **`PARTIAL` card** at once (`split.tear.ts` passed 50/50 runs). The agent read the card and answered "**Verdict (from `PROOF.md`): PARTIAL** — some checks passed; others were not assessed. Nothing failed. …". Asked for its tools in a turn of its own, it found the same three catalog entries, and `tools.proofkit_tear({ file: "split.tear.ts" })` gave `split.tear.ts: pass (50/50 runs passed)`. Both turns ended `idle`, outcome `succeeded` (35 s each) |
| The `#main` form, and the `@` form | `plugin add github:wink-/opencode-proofkit#main` (2.6.4 build): exit 0 (39 s), written as given, `proofkit` 0.1.7, resolved to `main`'s head `8c5a0b1…`, today the tag's own commit. `github:wink-/opencode-proofkit@v0.1.7` fails at once: the installer tries it over SSH (`git@github.com: Permission denied (publickey)` without a key) and writes no configuration. The `#` form needs no key |
| Isolation, before and after | each isolated server ran with exactly its wrapper's variables (its `HOME`, four `XDG_*` directories, `TMPDIR` and `PATH`, plus the shell's `PWD`), none of them `OPENCODE_*`; it wrote its database and log into its own root and listened on one socket, its own port. The test host's existing OpenCode server stayed the same process on the same port; its configuration files had the same sha256 (content never read or printed); no `opencode-proofkit` was installed into it. Every isolated root was deleted afterwards |
| Where the server is started | OpenCode loads project plugins from the server's working directory. In an earlier pass of this verification the server was started in a checkout of this repository while the package was installed: `/api/plugin` then listed a `local` proofkit beside the `package` one, and the package's state was `failed`, `Duplicate plugin ID: proofkit`. Started in a directory without a project plugin, the package was the only proofkit |
| How the sessions above were read | `GET /api/session/{id}/message`: a turn's end is its `idle` message (`outcome: succeeded`); a tool call keeps its result in `state.content`, and a Code Mode call lists the tools it ran, with their status, in `state.metadata.toolCalls`. The rows above quote those, not only what the agent wrote |
| One installer failure that was the disk's | one `#main` install on the 2.6.4 build failed with `EDQUOT` (disk quota exceeded on write): the temporary filesystem still held the earlier isolated installs, about 1 GB each, and had 1.3 GB free. Retried after removing them, it installed (58 s). A matter of the disk, not of the package |

### Command line: `--help` and `--version`, Dec 19 2026

| Command | Result |
|---|---|
| `bun src/cli.ts --help`, and `-h` | 23 lines: the two usage lines, what the command does, each option with its default, `-h, --help`, `-V, --version`, and the four exit codes; exit 0; no `PROOF.md` or `proof.json` written |
| `bun src/cli.ts --version`, and `-V` | the `version` in `package.json`, `0.1.7` when this was verified; exit 0; nothing written |
| `bun src/cli.ts --version --help` | the help: help is answered before version |
| `bun src/cli.ts --unknown`, then `bun src/cli.ts -v` | `error: unknown option --unknown`, then `error: unknown option -v`: one line on stderr, nothing on stdout; exit 1 |
| `bun src/cli.ts --dir` | `error: --dir needs a value`; exit 1, as before |
| `tests/cli.tear.ts` under the release runner | 50/50 runs, 2000 steps: the parser takes `--help`, `-h`, `--version` and `-V` beside the other options and still rejects an unknown option, even beside `--help`; the command answers help and version with exit 0, in-process and as `bun src/cli.ts`, and writes no card; a bad option is one `error:` line and exit 1 |

### Released tag `v0.1.8` in OpenCode, Dec 19 2026

Everything below ran isolated: a wrapper with an empty environment (`env -i`), its own `HOME` and `XDG_*`
directories in a temporary location, and `serve --hostname 127.0.0.1 --port <its own>`. No credentials existed
in it. The released tag was checked on both an OpenCode 2.6.4 and an OpenCode 2.6.3 build, on Linux arm64, each
build in one run from a clean root, and later that day once more on an OpenCode 2.6.5 build. `/proof` ran on a
scratch git repository holding one passing model test, `split.tear.ts`, with `@anomaly/tear` as its own
devDependency and no strobe bench.

| Scenario | Result |
|---|---|
| `opencode plugin add github:wink-/opencode-proofkit#v0.1.8` with an OpenCode **2.6.4** build, and with an OpenCode **2.6.3** build | exit 0 (53 s and 48 s): `Plugin "github:wink-/opencode-proofkit#v0.1.8" installed and added to …/opencode/opencode.json`. The configuration holds `"plugins": ["github:wink-/opencode-proofkit#v0.1.8"]`; `proofkit` 0.1.8 is installed as `$XDG_CACHE_HOME/opencode/npm/git-opencode-proofkit-…/<timestamp>/node_modules/proofkit` (229 packages, about 400 MB in that directory), and its `package-lock.json` resolves the package to `…opencode-proofkit.git#7404650605b40603df985767aaea7abb7bb26af9`, the commit the tag points at |
| Isolated **2.6.4** server with that install (`127.0.0.1`, on a port of its own) | `GET /api/plugin`: `id: proofkit`, source `package`, target `github:wink-/opencode-proofkit#v0.1.8`, version `7404650605b40603df985767aaea7abb7bb26af9`, state `active`, and the only plugin on the server that is not one of OpenCode's own; the log has `loading plugin id=github:wink-/opencode-proofkit#v0.1.8`. `GET /api/command` lists `proof` (beside `automation`, `goal`, `init` and `review`). `POST /api/session/{id}/command` with `{"name":"proof","text":""}` → 204, and `PROOF.md` and `proof.json` were there at once: **`PARTIAL`**, `split.tear.ts` passed 50/50 runs (200 steps) |
| The turn that `/proof` starts on that server | the command's text reached the session as its user message (`PARTIAL: Some checks passed; … The proof card is at …/PROOF.md. What to do next depends on the verdict: …`). The agent (the anonymous `opencode/big-pickle`, no credentials, cost 0) read `PROOF.md` and answered "The proof card verdict is **PARTIAL** — no checks failed. … Per the guidance for a PARTIAL verdict, I'm reporting the card as-is and making no code, test, or bench changes." The turn ended 6 s later with the session `idle`, outcome `succeeded` |
| The three tools on that server, as the agent sees them | asked through `POST /api/session/{id}/prompt` for its `proofkit_*` tools, in a turn of its own: it searched the Code Mode catalog, which lists `tools.proofkit_proof`, `tools.proofkit_strobe` and `tools.proofkit_tear` with their signatures, and nothing else for `proofkit`; it named the three; it ran `tools.proofkit_tear({ file: "split.tear.ts" })` → `split.tear.ts: pass (50/50 runs passed)`; and it answered with that exact return value and "No files were changed." 7 s, outcome `succeeded` |
| The same on an OpenCode **2.6.3** build | `/api/plugin` active from the same commit, again the only plugin that is not OpenCode's own; `/api/command` lists `proof`; the command returned 204 and wrote a **`PARTIAL` card** at once (`split.tear.ts` passed 50/50 runs). The agent read the card and answered "**Verdict: PARTIAL** (nothing failed). …". Asked for its tools in a turn of its own, it searched the catalog for the same three entries, and `tools.proofkit_tear({ file: "split.tear.ts" })` gave `split.tear.ts: pass (50/50 runs passed)`. Both turns ended `idle`, outcome `succeeded` (8 s and 20 s) |
| `v0.1.8` on an OpenCode **2.6.5** build, later that day: install, load and `/proof` (the tools turn was not repeated) | `plugin add github:wink-/opencode-proofkit#v0.1.8` exit 0 (47 s), resolved to the same commit, with `@opencode/*` 2.6.4 in its lock as the release pins them; `/api/plugin` active from that commit, again the only plugin that is not OpenCode's own; `/api/command` lists `proof`; the command wrote a **`PARTIAL` card** two seconds later (`split.tear.ts` passed 50/50 runs, 600 steps). The agent read the card and answered "**Verdict: PARTIAL** (nothing failed). …"; the session ended with outcome `succeeded`, 14 s after the command, cost 0 |
| The released package's command line | from the installed package, `bun …/node_modules/proofkit/src/cli.ts --version`, and `-V`, print `0.1.8` and exit 0; `--help` prints its 23 lines and exits 0; `--unknown` prints `error: unknown option --unknown` and exits 1. Run in an empty directory, on the install of each build, none of them wrote a card. The package has no `bin` entry: a checkout has `bun run proof`, an installed copy is run from its path |
| The `#main` form, and the `@` form | `plugin add github:wink-/opencode-proofkit#main` (2.6.4 build): exit 0 (42 s), written as given, `proofkit` 0.1.8, resolved to `main`'s head `7404650…`, today the tag's own commit. `github:wink-/opencode-proofkit@v0.1.8` fails at once (exit 1 in a second): the installer tries it over SSH (`git@github.com: Permission denied (publickey)` without a key) and writes no configuration. The `#` form needs no key |
| Where the server is started | OpenCode loads project plugins from the server's working directory. The servers above were started in a directory without a project plugin, so the package was the only proofkit. Checked the other way round as well, on the 2.6.4 build with the same install and the server started in a checkout of this repository with `bun install` done: `/api/plugin` listed a `local` proofkit (`…/.opencode/plugins/proofkit`, `active`) beside the `package` one, and the package's state was `failed`, `Duplicate plugin ID: proofkit` (see [Known limits](#known-limits)) |
| Where `/proof` runs | in the session's location. `POST /api/session` takes that location as `{"location":{"directory":"<the repository>"}}`; left out, the session took the server's working directory as its location, which is not where the scratch repository was |
| Isolation, before and after | each isolated server ran with exactly its wrapper's variables (its `HOME`, five `XDG_*` directories, `TMPDIR` and `PATH`), none of them `OPENCODE_*`; the only files it held open were its database, its log and its output file, all in its own root, and `/dev/null`; it listened on one socket, its own port. The test host's existing OpenCode server stayed the same process on the same port; its configuration files had the same sha256 (content never read or printed); no `opencode-proofkit` was installed into it. Every isolated root was deleted afterwards |
| How the sessions above were read | `GET /api/session/{id}/message`, which lists the newest message first on both builds: a turn's end is its newest `idle` message (`outcome: succeeded`); a tool call keeps its name in `name` and its input, output and status in `state`, and a Code Mode call lists the tools it ran, with their status, in `state.metadata.toolCalls`. The rows above quote those, not only what the agent wrote |
| Installer behaviour | five `plugin add` runs (the tag on both builds, `#main`, and `@v0.1.8` twice): each returned within 53 s, none stalled and none failed for the disk's sake |

## Known limits

- **A package install and a checkout's local plugin do not mix.** With package `proofkit` installed globally and
  OpenCode started in a checkout of this repository, both load under plugin id `proofkit`, and the package's
  plugin ends up `failed` with `Duplicate plugin ID: proofkit`. Use one route for that checkout, the global
  package or its auto-discovered local plugin, never both (see Install). Seen on OpenCode 2.6.4 while verifying
  the released `v0.1.7` and `v0.1.8` tags, in the tables above.
- **A clean change comes out `INCONCLUSIVE` on the Windows desktop.** Strobe decides a large difference in 15–30 s
  but returns "unclear" or "underpowered" when there is no difference, because other processes run on the measured
  CPUs. On the Linux arm64 VM above it returned `same` once and `unclear` on a repeat, always with warnings (VM,
  placement, overhead) and only for the small `strobe-init` sample; a quiet-machine pass with no warnings is still
  untested.
- **Strobe's launched-command mode (`strobe run`) refused every command on the Windows desktop** with
  `RunIncomplete: exited while a process it started was still running`, for both `node` and `bun`. Its bench
  mode with `script()` targets works, so `/proof` only uses bench files. Cause not identified; not re-tested on Linux.
- **A run can end before its work does.** An agent may delegate to subagents and finish its own turn while they
  are still running, so anything that waits on a loop must wait for every session, not just the first one
  (`quiet()` in `src/host.ts`).
- **A failed prompt is not reported to the SDK caller** (unknown model, no quota): `prompt()` resolves, nothing is
  queued, no event fires. Wait for the model before prompting and watch the log output.
- **An embedded host loads nothing at start.** Each list (agents, integrations, the model catalog) is filled on
  its first request: empty for a moment, then the built-ins, then what the user configured. One read means
  nothing; poll until the list holds still (`settled()` in `src/host.ts`).
- **The host's default model is whatever its catalog offers right then.** See "An embedded host has no
  credentials" above for how an imported credential changes it a few seconds later. On this Linux host the
  no-model default was `opencode/gemini-helium` and failed with `Spend limit exhausted`; name `PROOFKIT_MODEL`.
- **OpenCode 2.6.4/2.6.5 GUI contract 1.22 does not apply to proofkit.** proofkit exports only the server parts `.`
  and `./server`; it has no `./gui-experimental` or `./tui` part, so the new GUI slots/menus, shaders, storage,
  registries, and Desktop scoped `Commands.Run` permissions are not used. The host refactors in 2.6.4 are
  desktop plugin-host internals; the server `CommandDefinition` remains `name`/`description`/`execute`.
- **`PROOFKIT_IMPORT` must name every integration you need.** `opencode` imports the account sign-in and unlocks
  `opencode-go`/Console, but the separate `zai-coding-plan` key must be imported by name for z.ai models. Without
  it a named z.ai model waits 60 s and fails with `model ... is not available to the embedded host`.
- **Completion is `session.execution.succeeded` / `.failed` / `.interrupted`.** `session.idle` exists as a
  message type but is not what the event stream emits at the end of a run.
- **The user's global config leaks into an embedded host:** their MCP servers, skills and agents. Here the
  `opencode_console` MCP server fails to authenticate in the host (401, `needs_auth`). Harmless, but noisy.
- **proofkit's own logic has tear tests, with gaps.** `tests/` covers the verdict table, strobe result status
  folding, verdict-cell classification, worst-status selection, tear JSON-line and strobe report parsing from
  recorded/synthetic output, CLI argument parsing with `--help` and `--version`, card rendering, JUnit XML rendering and escaping, git base
  detection, file discovery and the `.proofkitignore` rules, release preflight (metadata, and which environments
  count as a tag), the three
  agent tools through a fake host with injected runners, the canonical plugin entry/local wrapper registration,
  `/proof` running in the session directory, Bun runtime resolution and missing-Bun errors, package exports and
  the 2.6.5 dependency pin, GitHub Action manifest/invocation behavior, who the sticky PR comment may
  update and what keeps repository text inside its code span or fence (both against a fake `gh`), and
  embedded-host helpers (timeouts,
  settling, model waits, execution/quiet events, credential filtering) without real credentials or models. Live
  `runTear`/`runStrobeBench` success is covered by `tools-check` and the OpenCode server smoke above; the
  real-model `embed`/`events-check`/`host-check` runs are manual diagnostics, not tear tests. Tests do not cover
  spawning `opencode auth export`.
- **strobe keeps state outside the repository.** For each base it compares, it checks that commit out under
  `%LOCALAPPDATA%\strobe\builds\` on Windows (on Linux, `~/.local/share/strobe/builds/`) and registers it as a git
  worktree of the repository; experiments are kept under the same directory's `experiments/`.
- **Bun installed through npm is a shell shim.** tear and strobe look for a real `bun` executable;
  `src/runner.ts` puts the current runtime's folder first on the child PATH, which fixes it for the plugin. To
  run `bunx strobe` or `bunx tear` by hand, put `...\npm\node_modules\bun\bin` on PATH first. Bun 1.3.6 is too
  old (strobe's launcher segfaults, the plugin loader breaks); 1.4.5 works.
- **Writing tear tests:** `expect(...).toEqual(...)` exists; `.toBe` does not. tear compares `-0` and `0` as
  different values. Four first-draft properties here failed on correct code because they were assumptions, not
  the library's contract.
- **GitHub Actions did not show `proof.junit.xml` as a native test-results view in our probe.** On 2026-12-19
  the self-proof workflow uploaded the file as its own artifact, under two `.xml` artifact names; the run page
  listed them only as artifacts and the pull request's checks showed only the `Proof` and `CI` checks. That was
  a signed-out view of a public repository and says nothing about other views. The XML is in the `proof-card`
  artifact for third-party or custom reporters; the action's `junit` output is its path, and no marketplace
  reporter is bundled.

## Layout

| Path | What |
|---|---|
| `src/runner.ts` | Child processes, tool binaries, git |
| `src/tear.ts`, `src/strobe.ts` | Run one tear target / one strobe bench and read the result |
| `src/proof.ts` | Finds checks, runs them, decides the verdict, renders the card |
| `src/ignore.ts` | `.proofkitignore` at the repository root: which tear tests and benches a proof leaves out |
| `src/junit.ts` | Renders the report as JUnit XML (`--junit`) and writes it beside the card |
| `src/tools.ts` | The three agent tools |
| `src/fault.ts` | What `/proof` and `proofkit_proof` say when a proof cannot run, or when its card cannot be written |
| `src/plugin.ts` | Canonical package server entry: registers plugin id `proofkit`, `/proof`, and the three tools |
| `src/cli.ts` | Command-line entry (`bun run proof`), `--help` and `--version`, and argument parsing |
| `tests/*.tear.ts` | Model tests for proofkit's own logic: verdicts, parsing, detection, tools, host helpers, cards, JUnit XML, release preflight, and the GitHub Action |
| `.github/workflows/ci.yml` | Linux CI: frozen install, release preflight, typecheck, proofkit's own tear tests |
| `.github/workflows/proof.yml` | Self-proof: runs the local action on PRs and pushes to `main`, summarizes the verdict, uploads the card and `proof.junit.xml` |
| `action.yml` | Composite GitHub Action: install Bun/dependencies, run the proof CLI, expose `verdict`, `exit-code`, and `junit` |
| `src/action-comment.ts` | Sticky PR comment helper: verdict, stats, run link, contained card excerpt; updates only its own comment; safe skips |
| `src/release-check.ts` | Release preflight: package/changelog/plugin metadata/tag consistency and notes extraction |
| `.github/workflows/release.yml` | Tag-driven release: preflight, check/test, GitHub Release from the changelog section |
| `scripts/action-proof.sh` | Action invocation script: input-to-argument mapping, output capture, exit-code propagation |
| `examples/proof-on-pr.yml` | Caller workflow that runs proof on pull requests and uploads `PROOF.md`, `proof.json` and `proof.junit.xml` |
| `CHANGELOG.md` | Release notes for v0.1.0 and later |
| `.opencode/plugins/proofkit/` | Local auto-discovery wrapper re-exporting `src/plugin.ts` (`server.ts` and its `package.json`) |
| `src/credentials.ts`, `src/host.ts` | Import the CLI's credentials into an embedded host; wait for models, runs and quiet |
| `src/embed.ts` | Embed opencode in-process and run one headless prompt |
| `src/host-check.ts` | The whole loop on a real model: `/proof`, then the agent |
| `src/auth-check.ts`, `src/agents-check.ts`, `src/models.ts`, `src/events-check.ts`, `src/tools-check.ts` | Diagnostics; none sends a prompt except `events-check` |
| `src/fixtures.ts` | Builds `spikes/repos/`: the three clones with their proofs, and the sample package with a history |
| `spikes/.proofs/` | Sources of the fixtures: proofs for three libraries, and a sample package with a model test and a bench |
| `spikes/tear/shop/`, `spikes/strobe/` | tear's scaffold as generated, and two scripts for the `strobe run` problem in Known limits |

## Checks

```sh
bun install            # the tools and the opencode SDK
bun run fixtures       # build spikes/repos: three libraries at the commits their proofs were verified against, and the sample package
bun run check          # typecheck against the real plugin types
bun run test           # proofkit's own tear tests (no fixtures, credentials or model needed)
bun run release:check  # release preflight: package/changelog/plugin metadata/tag consistency
bun run tools-check    # the three tools against a repository, through a fake host (no model); exits 1 with the
                       # proof tool's sentence when a proof cannot run
bun run auth-check     # integrations, an imported credential, and the models it unlocks (no model turn)
bun run agents-check   # the agents the host offers and what each may do (no model turn)
bun run embed          # one headless prompt on a real model
bun run events-check   # the event stream of one headless prompt (needs a model)
bun run host-check     # /proof plus the agent's response on a real model
```

`embed`, `events-check` and `host-check` need credentials and a model. `PROOFKIT_MODEL` is optional (the configured
default is used) but naming it avoids the free/default-model fallback and makes the wait exact:

```sh
PROOFKIT_IMPORT=opencode,zai-coding-plan PROOFKIT_MODEL=zai-coding-plan/glm-5.4 bun run host-check spikes/repos/camelcase
```

Run logs are not kept in the repository. Most of the runs in the tables above left one in `spikes/*.log` on the
machine they ran on; the `ms` slowdown run and the `interpreter` run left none.

CI (`.github/workflows/ci.yml`) runs `bun run release:check`, `bun run check` and `bun run test` on Ubuntu with Bun 1.4.5,
on pull requests and pushes to `main`; it does not fetch
the fixtures or run a model.
