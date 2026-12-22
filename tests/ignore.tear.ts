import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, relative, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { choice, expect, host, test } from "@anomaly/tear/mbt"
import { IGNORE_FILE, isIgnored, parseIgnore } from "../src/ignore"
import { discoverChecks, posixPath, proof } from "../src/proof"

const root = mkdtempSync(join(tmpdir(), "proofkit-ignore-"))
process.once("exit", () => rmSync(root, { recursive: true, force: true }))
const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url))

// A tree of empty files, with a `.proofkitignore` when `ignore` is given.
function makeTree(directory: string, files: string[], ignore?: string): void {
  for (const path of files) {
    mkdirSync(dirname(join(directory, path)), { recursive: true })
    writeFileSync(join(directory, path), "")
  }
  if (ignore !== undefined) writeFileSync(join(directory, IGNORE_FILE), ignore)
}
const posix = (rootDirectory: string, file: string) => relative(rootDirectory, file).split(sep).join("/")

// The rules of a `.proofkitignore`, one text at a time: what each leaves out, or what it refuses.
const ruleCases: { name: string; text: string; paths: [path: string, ignored: boolean][]; error?: string }[] = [
  { name: "empty-file", text: "", paths: [["a.tear.ts", false]] },
  {
    name: "comments-blanks-crlf",
    text: "# generated clones\r\n\r\n  vendor/  \r\n\t# more\r\n**/*.system.ts",
    paths: [
      ["vendor/a/b.tear.ts", true],
      ["src/a.tear.ts", false],
      ["x.system.ts", true],
      ["deep/x/y.system.ts", true],
      ["deep/x/y.tear.ts", false],
    ],
  },
  {
    name: "directory-with-slash",
    text: "fixtures/\n",
    paths: [
      ["fixtures/a.tear.ts", true],
      ["fixtures/deep/b.bench.ts", true],
      ["fixturesx/a.tear.ts", false],
      ["src/fixtures/a.tear.ts", false],
    ],
  },
  {
    name: "directory-without-slash",
    text: "vendor",
    paths: [
      ["vendor/a.tear.ts", true],
      ["vendor/deep/b.bench.ts", true],
      ["vendorx/a.tear.ts", false],
      ["src/vendor/a.tear.ts", false],
    ],
  },
  { name: "root-file", text: "a.tear.ts", paths: [["a.tear.ts", true], ["sub/a.tear.ts", false]] },
  { name: "root-star", text: "*.tear.ts", paths: [["a.tear.ts", true], ["sub/a.tear.ts", false], ["a.bench.ts", false]] },
  {
    name: "double-star-also-zero-directories",
    text: "**/*.system.ts",
    paths: [["a.system.ts", true], ["x/y/a.system.ts", true], ["a.tear.ts", false]],
  },
  {
    name: "children-only",
    text: "tests/*.tear.ts",
    paths: [["tests/a.tear.ts", true], ["tests/deep/a.tear.ts", false], ["a.tear.ts", false]],
  },
  {
    name: "deep-tree",
    text: "spikes/repos/**",
    paths: [
      ["spikes/repos/ms/a.tear.ts", true],
      ["spikes/repos/a.bench.ts", true],
      ["spikes/repos-other/a.tear.ts", false],
      ["spikes/a.tear.ts", false],
    ],
  },
  { name: "question-mark", text: "a?.tear.ts", paths: [["ab.tear.ts", true], ["a.tear.ts", false], ["abc.tear.ts", false]] },
  {
    name: "character-class",
    text: "tests/[ab]*.tear.ts",
    paths: [["tests/a1.tear.ts", true], ["tests/bench.tear.ts", true], ["tests/c.tear.ts", false]],
  },
  // Inside a bracket expression `[`, `{` and `}` are ordinary characters, and a `]` that comes first does not
  // close it: these were refused as unclosed, although Bun reads each as written.
  { name: "brace-inside-a-class", text: "tests/[{].tear.ts", paths: [["tests/{.tear.ts", true], ["tests/a.tear.ts", false]] },
  { name: "bracket-inside-a-class", text: "tests/[[]*.tear.ts", paths: [["tests/[x.tear.ts", true], ["tests/ax.tear.ts", false]] },
  {
    name: "closing-bracket-first-in-a-class",
    text: "tests/[]].tear.ts",
    paths: [["tests/].tear.ts", true], ["tests/a.tear.ts", false]],
  },
  { name: "negated-class", text: "tests/[!x].tear.ts", paths: [["tests/y.tear.ts", true], ["tests/x.tear.ts", false]] },
  {
    name: "both-braces-inside-a-class",
    text: "tests/[{}].tear.ts",
    paths: [["tests/{.tear.ts", true], ["tests/}.tear.ts", true], ["tests/a.tear.ts", false]],
  },
  {
    name: "class-inside-braces",
    text: "x/{a[bc],d}.tear.ts",
    paths: [["x/ab.tear.ts", true], ["x/ac.tear.ts", true], ["x/d.tear.ts", true], ["x/ad.tear.ts", false]],
  },
  {
    name: "negated-class-after-a-leading-slash",
    text: "/[!x].tear.ts",
    paths: [["y.tear.ts", true], ["x.tear.ts", false]],
  },
  { name: "braces", text: "x/{a,b}.tear.ts", paths: [["x/a.tear.ts", true], ["x/b.tear.ts", true], ["x/c.tear.ts", false]] },
  { name: "glob-matching-a-directory", text: "spikes/repo*", paths: [["spikes/repos/deep/a.tear.ts", true], ["spikes/other/a.tear.ts", false]] },
  { name: "leading-slash", text: "/vendor/", paths: [["vendor/a.tear.ts", true], ["src/a.tear.ts", false]] },
  { name: "everything", text: "**", paths: [["a/b.tear.ts", true], ["a.bench.ts", true]] },
  { name: "not-matching", text: "tests/slow.tear.ts", paths: [["tests/slow.tear.ts", true], ["tests/fast.tear.ts", false]] },
  { name: "case-sensitive", text: "Vendor/", paths: [["vendor/a.tear.ts", false]] },
  {
    name: "several-rules",
    text: "a.tear.ts\nb/*.bench.ts",
    paths: [["a.tear.ts", true], ["a.bench.ts", false], ["b/x.bench.ts", true], ["b/x.tear.ts", false]],
  },
  // Refused, with the line number: none of these would do what it looks like it does.
  { name: "negation", text: "vendor/\n!keep.tear.ts", error: "line 2: `!` negation is not supported", paths: [] },
  // `/!keep.tear.ts` passed that check, became the negation `!keep.tear.ts`, and Bun read it as "everything
  // but": a proof would have left out every other file and said nothing.
  { name: "negation-after-a-leading-slash", text: "/!keep.tear.ts", error: "line 1: `!` negation is not supported", paths: [] },
  {
    name: "negation-after-a-leading-slash-deep-in-the-file",
    text: "# generated clones\nspikes/repos/**\n/vendor/\n/!keep.tear.ts",
    error: "line 4: `!` negation is not supported",
    paths: [],
  },
  { name: "parent-directory", text: "../x.tear.ts", error: "line 1: a pattern cannot contain `..`", paths: [] },
  { name: "parent-in-the-middle", text: "a/../b.tear.ts", error: "a pattern cannot contain `..`", paths: [] },
  { name: "second-leading-slash", text: "//x", error: "an absolute path is not supported", paths: [] },
  { name: "root-only", text: "/", error: "the pattern is empty", paths: [] },
  { name: "unclosed-class", text: "vendor/\nab[", error: "line 2: unclosed `[`: it would match nothing", paths: [] },
  { name: "unclosed-brace", text: "x/{a", error: "unclosed `{`", paths: [] },
  // A bracket expression does not stand in for a closing brace, nor a brace for its own.
  { name: "unclosed-class-holding-a-brace", text: "tests/[{.tear.ts", error: "unclosed `[`", paths: [] },
  { name: "closed-class-then-unclosed-brace", text: "tests/[{]/{a", error: "unclosed `{`", paths: [] },
  { name: "open-brace-then-unclosed-class", text: "x{a/[", error: "unclosed `[`", paths: [] },
  { name: "backslash", text: "vendor\\", error: "a backslash is not supported", paths: [] },
]

// Discovery over a tree: what a proof would cover, and what it would say was left out.
const scanCases: {
  name: string
  files: string[]
  ignore?: string
  tear: string[]
  benches: string[]
  ignored?: { tear: string[]; benches: string[] }
  error?: string
}[] = [
  { name: "absent", files: ["a.tear.ts", "vendor/b.tear.ts", "c.bench.ts"], tear: ["a.tear.ts", "vendor/b.tear.ts"], benches: ["c.bench.ts"] },
  {
    name: "leaves-out-both-kinds",
    files: ["a.tear.ts", "vendor/b.tear.ts", "vendor/c.bench.ts", "d.bench.ts"],
    ignore: "vendor/\n",
    tear: ["a.tear.ts"],
    benches: ["d.bench.ts"],
    ignored: { tear: ["vendor/b.tear.ts"], benches: ["vendor/c.bench.ts"] },
  },
  {
    name: "globs-and-subdirectories",
    files: ["tests/a.tear.ts", "tests/deep/b.tear.ts", "tests/c.system.ts", "x/b.bench.ts", "perf/y.bench.ts"],
    ignore: "**/*.system.ts\ntests/deep/\nperf/",
    tear: ["tests/a.tear.ts"],
    benches: ["x/b.bench.ts"],
    ignored: { tear: ["tests/c.system.ts", "tests/deep/b.tear.ts"], benches: ["perf/y.bench.ts"] },
  },
  {
    name: "everything-left-out",
    files: ["a.tear.ts", "x/b.bench.ts"],
    ignore: "**\n",
    tear: [],
    benches: [],
    ignored: { tear: ["a.tear.ts"], benches: ["x/b.bench.ts"] },
  },
  { name: "matching-nothing", files: ["a.tear.ts"], ignore: "nothing/here/**\n", tear: ["a.tear.ts"], benches: [] },
  {
    name: "dot-directories-still-skipped",
    files: ["a.tear.ts", ".hidden/b.tear.ts", "node_modules/p/c.tear.ts"],
    tear: ["a.tear.ts"],
    benches: [],
  },
  { name: "only-comments", files: ["a.tear.ts"], ignore: "\n# only a comment\n", tear: ["a.tear.ts"], benches: [] },
  { name: "invalid-line", files: ["a.tear.ts"], ignore: "a.tear.ts\n!b.tear.ts", tear: [], benches: [], error: "line 2: `!` negation is not supported" },
]

const NOTHING = "Nothing was checked: this project has no tear tests and this project has no strobe bench."
const LEFT_OUT = "left out by `.proofkitignore`"

// Whole proofs over small trees where nothing runs: the verdict is the existing one, and the explanation
// says why nothing ran.
const proveCases: {
  name: string
  files: string[]
  ignore?: string
  strobeJson?: boolean
  configured: boolean
  summary: string
  ignored?: { tear: string[]; benches: string[] }
}[] = [
  {
    // Benches were left out too, but without strobe.json they would not have run anyway: the summary says
    // what the Performance section says.
    name: "everything-left-out",
    files: ["a.tear.ts", "b.bench.ts"],
    ignore: "**\n",
    configured: false,
    summary: `Nothing was checked: every model test is ${LEFT_OUT} (1 file) and this project has no strobe bench.`,
    ignored: { tear: ["a.tear.ts"], benches: ["b.bench.ts"] },
  },
  {
    name: "strobe-json-still-detected",
    files: ["b.bench.ts"],
    ignore: "**\n",
    strobeJson: true,
    configured: true,
    summary: `Nothing was checked: this project has no tear tests and every strobe bench is ${LEFT_OUT} (1 file).`,
    ignored: { tear: [], benches: ["b.bench.ts"] },
  },
  { name: "nothing-to-ignore", files: [], configured: false, summary: NOTHING },
]

type Action = { Rules: { name: string } } | { Scan: { name: string } } | { Prove: { name: string } } | { Cli: {} } | { Path: {} }
type LeftOut = { tear: string[]; benches: string[] }
type Reply =
  | { kind: "rules"; name: string; ignored: boolean[]; error: string }
  | { kind: "scan"; name: string; tear: string[]; benches: string[]; ignored: LeftOut | null; error: string }
  | {
      kind: "prove"
      name: string
      verdict: string
      summary: string
      tear: { status: string; files: number }
      strobe: { status: string; configured: boolean; files: number }
      ignored: LeftOut | null
    }
  | { kind: "cli"; code: number | null; stdout: string; stderr: string }
  | { kind: "path"; windows: string; posix: string; native: string }
type App = { replies: Reply[] }
type Snap = { count: number }

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

const ignoreHost = host<App, Action, Reply, Snap>({
  open: () => ({ replies: [] }),
  async act(app, action) {
    let reply: Reply
    if ("Rules" in action) {
      const scenario = ruleCases.find((item) => item.name === action.Rules.name)!
      try {
        const rules = parseIgnore(scenario.text)
        reply = { kind: "rules", name: scenario.name, ignored: scenario.paths.map(([path]) => isIgnored(rules, path)), error: "" }
      } catch (error) {
        reply = { kind: "rules", name: scenario.name, ignored: [], error: message(error) }
      }
    } else if ("Scan" in action) {
      const scenario = scanCases.find((item) => item.name === action.Scan.name)!
      const tree = mkdtempSync(join(root, "scan-"))
      makeTree(tree, scenario.files, scenario.ignore)
      try {
        const found = discoverChecks(tree)
        reply = {
          kind: "scan",
          name: scenario.name,
          tear: found.tear.map((file) => posix(tree, file)),
          benches: found.benches.map((file) => posix(tree, file)),
          ignored: { tear: found.ignored.tear.map((file) => posix(tree, file)), benches: found.ignored.benches.map((file) => posix(tree, file)) },
          error: "",
        }
      } catch (error) {
        reply = { kind: "scan", name: scenario.name, tear: [], benches: [], ignored: null, error: message(error) }
      }
    } else if ("Prove" in action) {
      const scenario = proveCases.find((item) => item.name === action.Prove.name)!
      const tree = mkdtempSync(join(root, "prove-"))
      makeTree(tree, [...scenario.files, ...(scenario.strobeJson ? ["strobe.json"] : [])], scenario.ignore)
      const report = await proof({ directory: tree })
      reply = {
        kind: "prove",
        name: scenario.name,
        verdict: report.verdict,
        summary: report.summary,
        tear: { status: report.tear.status, files: report.tear.files.length },
        strobe: { status: report.strobe.status, configured: report.strobe.configured, files: report.strobe.files.length },
        ignored: report.ignored ?? null,
      }
    } else if ("Path" in action) {
      // Patterns are written with `/`; on Windows the paths discovery compares are not.
      reply = {
        kind: "path",
        windows: posixPath("vendor\\deep\\a.tear.ts", "\\"),
        posix: posixPath("vendor/deep/a.tear.ts", "/"),
        native: posixPath(join("vendor", "deep", "a.tear.ts")),
      }
    } else {
      // The real CLI on a tree whose `.proofkitignore` has a refused line: it must stop before anything runs.
      const tree = mkdtempSync(join(root, "cli-"))
      makeTree(tree, ["a.tear.ts"], "a.tear.ts\n!b.tear.ts")
      const result = spawnSync(process.execPath, [cli, "--dir", tree], { encoding: "utf8" })
      reply = { kind: "cli", code: result.status, stdout: result.stdout, stderr: result.stderr }
    }
    app.replies.push(reply)
    return reply
  },
  observe: (app) => ({ count: app.replies.length }),
})

export default test<Action, { calls: number }, { ignore: typeof ignoreHost }>({
  id: "proofkit-ignore-file",
  description:
    "A `.proofkitignore` at the repository root leaves tear tests and benches out of every proof, with plain glob rules, the report and the card say what was left out, and a refused line stops the run",
  maxSteps: 40,
  hosts: { ignore: ignoreHost },
  state: () => ({ calls: 0 }),
  choices: () => [
    ...ruleCases.map((scenario) => choice<Action>({ Rules: { name: scenario.name } })),
    ...scanCases.map((scenario) => choice<Action>({ Scan: { name: scenario.name } })),
    ...proveCases.map((scenario) => choice<Action>({ Prove: { name: scenario.name } })),
    choice<Action>({ Cli: {} }),
    choice<Action>({ Path: {} }),
  ],
  act(w, action) {
    w.state.calls += 1
    w.hosts.ignore.send(action)
  },
  check(w) {
    w.apps.ignore.replies.forEach((reply) => {
      if (reply.kind === "path") {
        expect(reply.windows, "a Windows path becomes the form patterns are written in").toEqual("vendor/deep/a.tear.ts")
        expect(reply.posix, "a POSIX path is already in that form").toEqual("vendor/deep/a.tear.ts")
        expect(reply.native, "this platform's path is in that form").toEqual("vendor/deep/a.tear.ts")
      }
      if (reply.kind === "rules") {
        const scenario = ruleCases.find((item) => item.name === reply.name)!
        if (scenario.error) {
          expect(reply.error.startsWith(`${IGNORE_FILE} `), `${reply.name}: the error names the file`).toEqual(true)
          expect(reply.error.includes(scenario.error), `${reply.name}: the error says why (got ${reply.error})`).toEqual(true)
          expect(reply.ignored, `${reply.name}: nothing is matched by a refused file`).toEqual([])
        } else {
          expect(reply.error, `${reply.name}: accepted`).toEqual("")
          expect(reply.ignored, `${reply.name}: what is left out`).toEqual(scenario.paths.map(([, ignored]) => ignored))
        }
      }
      if (reply.kind === "scan") {
        const scenario = scanCases.find((item) => item.name === reply.name)!
        if (scenario.error) {
          expect(reply.error.startsWith(`${IGNORE_FILE} `), `${reply.name}: the error names the file`).toEqual(true)
          expect(reply.error.includes(scenario.error), `${reply.name}: the error says why (got ${reply.error})`).toEqual(true)
        } else {
          expect(reply.error, `${reply.name}: no error`).toEqual("")
          expect(reply.tear, `${reply.name}: tear files`).toEqual(scenario.tear)
          expect(reply.benches, `${reply.name}: bench files`).toEqual(scenario.benches)
          expect(reply.ignored, `${reply.name}: what discovery says was left out`).toEqual(scenario.ignored ?? { tear: [], benches: [] })
        }
      }
      if (reply.kind === "prove") {
        const scenario = proveCases.find((item) => item.name === reply.name)!
        expect(reply.verdict, `${reply.name}: verdict`).toEqual("unproven")
        expect(reply.summary, `${reply.name}: the card's explanation says why nothing ran`).toEqual(scenario.summary)
        expect(reply.ignored, `${reply.name}: the report carries what was left out, only when something was`).toEqual(scenario.ignored ?? null)
        expect(reply.tear, `${reply.name}: nothing was run`).toEqual({ status: "none", files: 0 })
        expect(reply.strobe, `${reply.name}: strobe.json is still detected, its benches are left out`).toEqual({
          status: "none",
          configured: scenario.configured,
          files: 0,
        })
      }
      if (reply.kind === "cli") {
        expect(reply.code, "CLI: a refused line fails the run").toEqual(1)
        expect(reply.stdout, "CLI: nothing is reported").toEqual("")
        expect(reply.stderr.trim().split("\n").length, "CLI: the error is one line, without a stack trace").toEqual(1)
        expect(reply.stderr.trim(), "CLI: the error line").toEqual("error: .proofkitignore line 2: `!` negation is not supported: list what to leave out, not what to keep")
      }
    })
  },
})
