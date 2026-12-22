import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { choice, expect, host, test } from "@anomaly/tear/mbt"
import { checkRelease, envTag } from "../src/release-check"

const root = mkdtempSync(join(tmpdir(), "proofkit-release-"))
process.once("exit", () => rmSync(root, { recursive: true, force: true }))
const read = (name: string) => readFileSync(fileURLToPath(new URL(`../.github/workflows/${name}`, import.meta.url)), "utf8")
const workflow = read("release.yml")
const ci = read("ci.yml")

const BASE_CHANGELOG = `# Changelog

All notable changes to this project are documented here.

## [0.1.1] - 2026-12-19

### Added

- Sticky PR comment reporter for the GitHub Action.
- Release preflight and release workflow.

[0.1.1]: https://github.com/wink-/opencode-proofkit/releases/tag/v0.1.1
[0.1.0]: https://github.com/wink-/opencode-proofkit/releases/tag/v0.1.0
`

// The day-to-day state of a branch: work in progress above the last release.
const UNRELEASED_CHANGELOG = BASE_CHANGELOG.replace(
  "## [0.1.1] - 2026-12-19",
  "## Unreleased\n\n### Added\n\n- JUnit XML export of the proof report.\n\n## [0.1.1] - 2026-12-19",
)

type Fixture = {
  version?: string
  changelog?: string
  removeServerExport?: boolean
  localName?: string
  localVersion?: string
}

function writeFixture(directory: string, fixture: Fixture): void {
  mkdirSync(join(directory, "src"), { recursive: true })
  mkdirSync(join(directory, ".opencode/plugins/proofkit"), { recursive: true })
  writeFileSync(join(directory, "src/plugin.ts"), "export default {}\n")
  const exports: Record<string, string> = { ".": "./src/plugin.ts" }
  if (!fixture.removeServerExport) exports["./server"] = "./src/plugin.ts"
  writeFileSync(
    join(directory, "package.json"),
    JSON.stringify(
      {
        name: "proofkit",
        version: fixture.version ?? "0.1.1",
        exports,
        files: ["src", "README.md", "LICENSE"],
      },
      null,
      2,
    ),
  )
  writeFileSync(
    join(directory, ".opencode/plugins/proofkit/package.json"),
    JSON.stringify({ name: fixture.localName ?? "proofkit", private: true, ...(fixture.localVersion ? { version: fixture.localVersion } : {}) }),
  )
  writeFileSync(join(directory, "CHANGELOG.md"), fixture.changelog ?? BASE_CHANGELOG)
}

// The environments GitHub Actions sets for the three events proofkit cares about.
const TAG_PUSH = { GITHUB_REF_TYPE: "tag", GITHUB_REF: "refs/tags/v0.1.1", GITHUB_REF_NAME: "v0.1.1" }
const PULL_REQUEST = { GITHUB_REF_TYPE: "branch", GITHUB_REF: "refs/pull/12/merge", GITHUB_REF_NAME: "12/merge" }
const PUSH_MAIN = { GITHUB_REF_TYPE: "branch", GITHUB_REF: "refs/heads/main", GITHUB_REF_NAME: "main" }

type Scenario = {
  name: string
  fixture?: Fixture
  // An explicit tag; null (the default) means "no tag, ignore the environment".
  tag?: string | null
  // Variables the environment supplies instead of --tag. All three GITHUB_REF* variables are replaced.
  env?: Record<string, string>
  // The tag the check is expected to report, when the environment supplies it.
  showsTag?: string | null
  ok?: boolean
  error?: string
  notes?: string
}

const scenarios: Scenario[] = [
  { name: "valid", ok: true, notes: "Sticky PR comment reporter" },
  { name: "valid-tag", tag: "v0.1.1", ok: true, notes: "Sticky PR comment reporter" },
  { name: "invalid-package-version", fixture: { version: "0.1", changelog: BASE_CHANGELOG.replace("0.1.1", "0.1") }, error: "not semver" },
  // SemVer's own rules for what follows the core: no empty identifier, and no leading zero in a numeric
  // prerelease identifier. Each of these passed the pattern before.
  { name: "prerelease-numeric-identifier-leading-zero", fixture: { version: "0.1.1-01", changelog: BASE_CHANGELOG.replaceAll("0.1.1", "0.1.1-01") }, error: "not semver" },
  { name: "prerelease-identifier-empty", fixture: { version: "0.1.1-alpha..1", changelog: BASE_CHANGELOG.replaceAll("0.1.1", "0.1.1-alpha..1") }, error: "not semver" },
  { name: "prerelease-identifier-trailing-dot", fixture: { version: "0.1.1-rc.", changelog: BASE_CHANGELOG.replaceAll("0.1.1", "0.1.1-rc.") }, error: "not semver" },
  { name: "build-identifier-empty", fixture: { version: "0.1.1+.", changelog: BASE_CHANGELOG.replaceAll("0.1.1", "0.1.1+.") }, error: "not semver" },
  { name: "build-identifier-double-dot", fixture: { version: "0.1.1+build..5", changelog: BASE_CHANGELOG.replaceAll("0.1.1", "0.1.1+build..5") }, error: "not semver" },
  // What it allows: a prerelease with numbered identifiers, and a build whose identifiers keep their zeroes.
  { name: "valid-prerelease", fixture: { version: "0.1.1-rc.1", changelog: BASE_CHANGELOG.replaceAll("0.1.1", "0.1.1-rc.1") }, tag: "v0.1.1-rc.1", ok: true, notes: "Sticky PR comment reporter" },
  { name: "valid-build", fixture: { version: "0.1.1+build.005", changelog: BASE_CHANGELOG.replaceAll("0.1.1", "0.1.1+build.005") }, ok: true, notes: "Sticky PR comment reporter" },
  {
    name: "changelog-latest-mismatch",
    fixture: { changelog: BASE_CHANGELOG.replace("## [0.1.1] - 2026-12-19", "## [0.1.0] - 2026-12-19").replace("[0.1.1]:", "[0.1.0]:") },
    error: "latest released heading is 0.1.0",
  },
  {
    name: "missing-section",
    fixture: { changelog: BASE_CHANGELOG.replace("## [0.1.1] - 2026-12-19", "## [0.1.0] - 2026-12-19").replace("[0.1.1]:", "[0.1.0]:") },
    error: "has no [0.1.1] section",
  },
  // An Unreleased section is fine on a branch, but a checkout that is tagged must be exactly that release.
  { name: "unreleased-tag", fixture: { changelog: UNRELEASED_CHANGELOG }, tag: "v0.1.1", error: "Unreleased section; move it into the [0.1.1] heading before tagging v0.1.1" },
  { name: "unreleased-dev-ok", fixture: { changelog: UNRELEASED_CHANGELOG }, ok: true, notes: "Sticky PR comment reporter" },
  { name: "tag-mismatch", tag: "v0.1.0", error: "does not match package version" },
  { name: "tag-bad-format", tag: "0.1.1", error: "is not v<semver>" },
  // The tag is held to the same SemVer, identifiers included.
  { name: "tag-prerelease-numeric-identifier-leading-zero", tag: "v0.1.1-01", error: "is not v<semver>" },
  { name: "tag-build-identifier-empty", tag: "v0.1.1+.", error: "is not v<semver>" },
  { name: "missing-server-export", fixture: { removeServerExport: true }, error: 'exports["./server"] is missing' },
  { name: "local-name-mismatch", fixture: { localName: "other-plugin" }, error: "differs from package.json" },
  { name: "missing-link", fixture: { changelog: BASE_CHANGELOG.replace("[0.1.1]: https://github.com/wink-/opencode-proofkit/releases/tag/v0.1.1\n", "") }, error: "missing the [0.1.1]: release link" },
  // A tag push is a release, wherever the runner says so.
  { name: "env-tag-push-ok", env: TAG_PUSH, showsTag: "v0.1.1", ok: true, notes: "Sticky PR comment reporter" },
  {
    name: "env-tag-push-unreleased",
    env: TAG_PUSH,
    fixture: { changelog: UNRELEASED_CHANGELOG },
    showsTag: "v0.1.1",
    error: "Unreleased section; move it into the [0.1.1] heading before tagging v0.1.1",
  },
  {
    name: "env-tag-push-mismatch",
    env: { ...TAG_PUSH, GITHUB_REF: "refs/tags/v0.1.0", GITHUB_REF_NAME: "v0.1.0" },
    showsTag: "v0.1.0",
    error: "does not match package version",
  },
  // On a pull request and on a branch push the ref name is not a tag: the branch check runs, Unreleased and all.
  { name: "env-pull-request", env: PULL_REQUEST, fixture: { changelog: UNRELEASED_CHANGELOG }, showsTag: null, ok: true, notes: "Sticky PR comment reporter" },
  { name: "env-push-branch", env: PUSH_MAIN, fixture: { changelog: UNRELEASED_CHANGELOG }, showsTag: null, ok: true, notes: "Sticky PR comment reporter" },
  // Without GITHUB_REF_TYPE or GITHUB_REF, GITHUB_REF_NAME alone still names the tag (the documented local usage).
  { name: "env-name-only", env: { GITHUB_REF_NAME: "v0.1.1" }, fixture: { changelog: UNRELEASED_CHANGELOG }, showsTag: "v0.1.1", error: "Unreleased section; move it into the [0.1.1] heading before tagging v0.1.1" },
  { name: "env-ref-tags-only", env: { GITHUB_REF: "refs/tags/v0.1.1" }, showsTag: "v0.1.1", ok: true, notes: "Sticky PR comment reporter" },
  // The ref wins over the type when they disagree: refs/heads/... is never a tag.
  { name: "env-type-tag-branch-ref", env: { GITHUB_REF_TYPE: "tag", GITHUB_REF: "refs/heads/main", GITHUB_REF_NAME: "main" }, fixture: { changelog: UNRELEASED_CHANGELOG }, showsTag: null, ok: true },
]

// What `envTag` reads from an environment, checked on its own.
const refShapes: { name: string; env: Record<string, string>; tag: string | null }[] = [
  { name: "tag push", env: TAG_PUSH, tag: "v0.1.1" },
  { name: "pull request", env: PULL_REQUEST, tag: null },
  { name: "push to branch", env: PUSH_MAIN, tag: null },
  { name: "workflow dispatch", env: { GITHUB_REF_TYPE: "branch", GITHUB_REF: "refs/heads/feat/x", GITHUB_REF_NAME: "feat/x" }, tag: null },
  { name: "local name only", env: { GITHUB_REF_NAME: "v0.1.1" }, tag: "v0.1.1" },
  { name: "ref under refs/tags only", env: { GITHUB_REF: "refs/tags/v0.1.1" }, tag: "v0.1.1" },
  { name: "type tag with ref only", env: { GITHUB_REF_TYPE: "tag", GITHUB_REF: "refs/tags/v0.1.2" }, tag: "v0.1.2" },
  { name: "type tag without names", env: { GITHUB_REF_TYPE: "tag" }, tag: null },
  { name: "type tag but branch ref", env: { GITHUB_REF_TYPE: "tag", GITHUB_REF: "refs/heads/main", GITHUB_REF_NAME: "main" }, tag: null },
  { name: "name only, not a version", env: { GITHUB_REF_NAME: "main" }, tag: "main" },
  { name: "upper-case type and padded name", env: { GITHUB_REF_TYPE: "TAG", GITHUB_REF_NAME: " v0.1.1 " }, tag: "v0.1.1" },
  { name: "empty", env: {}, tag: null },
]

type Action = { Check: { name: string } } | { Ref: { name: string } } | { Workflow: {} }
type Reply =
  | { kind: "check"; name: string; ok: boolean; version: string | null; tag: string | null; errors: string[]; notes: string }
  | { kind: "ref"; name: string; tag: string | null }
  | {
      kind: "workflow"
      tags: boolean
      write: boolean
      verify: boolean
      release: boolean
      preflight: boolean
      dispatch: boolean
      releaseOnlyPush: boolean
      ciPreflight: boolean
      ciPullRequest: boolean
      ciPushMain: boolean
    }
type App = { replies: Reply[] }
type Snap = { count: number }

// Runs `run` with exactly the given GITHUB_REF* variables, and puts the environment back afterwards,
// so an ambient runner environment cannot leak into a scenario (or the other way round).
function withRefEnv<T>(vars: Record<string, string>, run: () => T): T {
  const names = ["GITHUB_REF", "GITHUB_REF_NAME", "GITHUB_REF_TYPE"]
  const before = names.map((name) => [name, process.env[name]] as const)
  try {
    for (const name of names) delete process.env[name]
    for (const [name, value] of Object.entries(vars)) process.env[name] = value
    return run()
  } finally {
    for (const [name, value] of before) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
}

const releaseHost = host<App, Action, Reply, Snap>({
  open: () => ({ replies: [] }),
  act(app, action) {
    let reply: Reply
    if ("Workflow" in action) {
      reply = {
        kind: "workflow",
        tags: workflow.includes('tags: ["v*"]'),
        write: workflow.includes("contents: write"),
        verify: workflow.includes("--verify-tag"),
        release: workflow.includes("gh release create"),
        preflight: workflow.includes("bun run release:check"),
        dispatch: workflow.includes("workflow_dispatch"),
        releaseOnlyPush: workflow.includes("if: github.event_name == 'push'"),
        ciPreflight: ci.includes("- run: bun run release:check"),
        ciPullRequest: /^ {2}pull_request:\s*$/m.test(ci),
        ciPushMain: /branches: \[main\]/.test(ci),
      }
    } else if ("Ref" in action) {
      const shape = refShapes.find((item) => item.name === action.Ref.name)!
      reply = { kind: "ref", name: shape.name, tag: envTag(shape.env) }
    } else {
      const scenario = scenarios.find((item) => item.name === action.Check.name)!
      const directory = mkdtempSync(join(root, "case-"))
      writeFixture(directory, scenario.fixture ?? {})
      // An env scenario means --tag was not given, so the check reads the environment itself.
      const result = scenario.env
        ? withRefEnv(scenario.env, () => checkRelease({ root: directory }))
        : checkRelease({ root: directory, tag: scenario.tag === undefined ? null : scenario.tag })
      reply = {
        kind: "check",
        name: scenario.name,
        ok: result.ok,
        version: result.version,
        tag: result.tag,
        errors: result.errors,
        notes: result.notes,
      }
    }
    app.replies.push(reply)
    return reply
  },
  observe: (app) => ({ count: app.replies.length }),
})

export default test<Action, { calls: number }, { release: typeof releaseHost }>({
  id: "proofkit-release-preflight",
  description:
    "Release preflight validates package/changelog/tag/plugin metadata, allows Unreleased only without a tag, reads a tag from the environment only on a tag push, and the release and CI workflows run it correctly",
  maxSteps: 32,
  hosts: { release: releaseHost },
  state: () => ({ calls: 0 }),
  choices: () => [
    ...scenarios.map((scenario) => choice<Action>({ Check: { name: scenario.name } })),
    ...refShapes.map((shape) => choice<Action>({ Ref: { name: shape.name } })),
    choice<Action>({ Workflow: {} }),
  ],
  act(w, action) {
    w.state.calls += 1
    w.hosts.release.send(action)
  },
  check(w) {
    w.apps.release.replies.forEach((reply) => {
      if (reply.kind === "workflow") {
        expect(reply.tags, "release workflow triggers on v* tags").toEqual(true)
        expect(reply.write, "release workflow can create releases").toEqual(true)
        expect(reply.verify, "release workflow verifies the tag").toEqual(true)
        expect(reply.release, "release workflow creates a GitHub release").toEqual(true)
        expect(reply.preflight, "release workflow runs the preflight").toEqual(true)
        expect(reply.dispatch, "release workflow supports manual validation").toEqual(true)
        expect(reply.releaseOnlyPush, "release workflow only releases on tag push").toEqual(true)
        expect(reply.ciPreflight, "CI runs the release preflight").toEqual(true)
        expect(reply.ciPullRequest, "CI runs on pull requests").toEqual(true)
        expect(reply.ciPushMain, "CI runs on pushes to main").toEqual(true)
        return
      }
      if (reply.kind === "ref") {
        const shape = refShapes.find((item) => item.name === reply.name)!
        expect(reply.tag, `envTag, ${reply.name}`).toEqual(shape.tag)
        return
      }
      const scenario = scenarios.find((item) => item.name === reply.name)!
      expect(reply.ok, `${reply.name}: ok`).toEqual(scenario.ok ?? false)
      const expectedTag = scenario.showsTag === undefined ? (scenario.tag ?? null) : scenario.showsTag
      expect(reply.tag, `${reply.name}: tag`).toEqual(expectedTag)
      if (scenario.error) {
        expect(reply.errors.some((error) => error.includes(scenario.error!)), `${reply.name}: error`).toEqual(true)
      }
      if (scenario.ok) {
        expect(reply.errors, `${reply.name}: no errors`).toEqual([])
        const version = scenario.fixture?.version ?? "0.1.1"
        expect(reply.version, `${reply.name}: version`).toEqual(version)
        expect(reply.notes.includes(scenario.notes ?? ""), `${reply.name}: notes`).toEqual(true)
        expect(reply.notes.includes(`[${version}]:`), `${reply.name}: notes exclude link definitions`).toEqual(false)
        expect(reply.notes.includes("Unreleased"), `${reply.name}: notes come from the released section`).toEqual(false)
      }
    })
  },
})
