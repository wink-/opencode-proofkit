import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { choice, expect, host, test } from "@anomaly/tear/mbt"
import { changelogNotes, checkRelease } from "../src/release-check"

const root = mkdtempSync(join(tmpdir(), "proofkit-release-"))
process.once("exit", () => rmSync(root, { recursive: true, force: true }))
const workflow = readFileSync(fileURLToPath(new URL("../.github/workflows/release.yml", import.meta.url)), "utf8")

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

type Scenario = {
  name: string
  fixture?: Fixture
  // An explicit tag; null (the default) means "no tag, ignore GITHUB_REF_NAME".
  tag?: string | null
  // A tag that arrives through the environment instead of --tag.
  envTag?: string
  ok?: boolean
  error?: string
  notes?: string
}

const scenarios: Scenario[] = [
  { name: "valid", ok: true, notes: "Sticky PR comment reporter" },
  { name: "valid-tag", tag: "v0.1.1", ok: true, notes: "Sticky PR comment reporter" },
  { name: "invalid-package-version", fixture: { version: "0.1", changelog: BASE_CHANGELOG.replace("0.1.1", "0.1") }, error: "not semver" },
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
  { name: "unreleased-env-tag", fixture: { changelog: UNRELEASED_CHANGELOG }, envTag: "v0.1.1", error: "Unreleased" },
  { name: "unreleased-dev-ok", fixture: { changelog: UNRELEASED_CHANGELOG }, ok: true, notes: "Sticky PR comment reporter" },
  { name: "tag-mismatch", tag: "v0.1.0", error: "does not match package version" },
  { name: "tag-bad-format", tag: "0.1.1", error: "is not v<semver>" },
  { name: "missing-server-export", fixture: { removeServerExport: true }, error: 'exports["./server"] is missing' },
  { name: "local-name-mismatch", fixture: { localName: "other-plugin" }, error: "differs from package.json" },
  { name: "missing-link", fixture: { changelog: BASE_CHANGELOG.replace("[0.1.1]: https://github.com/wink-/opencode-proofkit/releases/tag/v0.1.1\n", "") }, error: "missing the [0.1.1]: release link" },
]

type Action = { Check: { name: string } } | { Workflow: {} }
type Reply =
  | { kind: "check"; name: string; ok: boolean; version: string | null; tag: string | null; errors: string[]; notes: string }
  | { kind: "workflow"; tags: boolean; write: boolean; verify: boolean; release: boolean; preflight: boolean; dispatch: boolean; releaseOnlyPush: boolean }
type App = { replies: Reply[] }
type Snap = { count: number }

// Runs `run` with one environment variable set, and puts the environment back afterwards.
function withEnv<T>(name: string, value: string, run: () => T): T {
  const before = process.env[name]
  process.env[name] = value
  try {
    return run()
  } finally {
    if (before === undefined) delete process.env[name]
    else process.env[name] = before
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
      }
    } else {
      const scenario = scenarios.find((item) => item.name === action.Check.name)!
      const directory = mkdtempSync(join(root, "case-"))
      writeFixture(directory, scenario.fixture ?? {})
      // An env tag means --tag was not given, so the check reads GITHUB_REF_NAME itself.
      const result = scenario.envTag
        ? withEnv("GITHUB_REF_NAME", scenario.envTag, () => checkRelease({ root: directory }))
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
  description: "Release preflight validates package/changelog/tag/plugin metadata, allows Unreleased only without a tag, and the release workflow is wired correctly",
  maxSteps: 17,
  hosts: { release: releaseHost },
  state: () => ({ calls: 0 }),
  choices: () => [...scenarios.map((scenario) => choice<Action>({ Check: { name: scenario.name } })), choice<Action>({ Workflow: {} })],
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
      } else {
        const scenario = scenarios.find((item) => item.name === reply.name)!
        expect(reply.ok, `${reply.name}: ok`).toEqual(scenario.ok ?? false)
        if (scenario.error) {
          expect(reply.errors.some((error) => error.includes(scenario.error!)), `${reply.name}: error`).toEqual(true)
        }
        if (scenario.envTag) {
          expect(reply.tag, `${reply.name}: tag read from GITHUB_REF_NAME`).toEqual(scenario.envTag)
        }
        if (scenario.ok) {
          expect(reply.errors, `${reply.name}: no errors`).toEqual([])
          expect(reply.version, `${reply.name}: version`).toEqual("0.1.1")
          expect(reply.tag, `${reply.name}: tag`).toEqual(scenario.tag ?? null)
          expect(reply.notes.includes(scenario.notes ?? ""), `${reply.name}: notes`).toEqual(true)
          expect(reply.notes.includes("[0.1.1]:"), `${reply.name}: notes exclude link definitions`).toEqual(false)
          expect(reply.notes.includes("Unreleased"), `${reply.name}: notes come from the released section`).toEqual(false)
        }
      }
    })
  },
})
