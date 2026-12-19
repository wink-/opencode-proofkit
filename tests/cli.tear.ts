import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { choice, expect, host, test } from "@anomaly/tear/mbt"
import { exitCode, finish, parseArgs } from "../src/cli"
import type { ProofReport, Verdict } from "../src/proof"

const root = mkdtempSync(join(tmpdir(), "proofkit-cli-"))
process.once("exit", () => rmSync(root, { recursive: true, force: true }))

type Parsed =
  | {
      ok: true
      directory: string
      base: string | null
      baseKind: "auto" | "aa" | "ref"
      runs: number | null
      skipTear: boolean
      skipStrobe: boolean
      junit: string | null
      failOnPartial: boolean
    }
  | { ok: false; error: string }

type Expected =
  | {
      ok: true
      directory: string
      base: string | null
      baseKind: "auto" | "aa" | "ref"
      runs: number | null
      skipTear: boolean
      skipStrobe: boolean
      junit: string | null
      failOnPartial: boolean
    }
  | { ok: false; errorIncludes: string }

// The exit code for every verdict, with and without --fail-on-partial: only `partial` moves.
const exits: { name: string; verdict: Verdict; failOnPartial: boolean; code: number }[] = [
  { name: "passed", verdict: "passed", failOnPartial: false, code: 0 },
  { name: "passed-gate", verdict: "passed", failOnPartial: true, code: 0 },
  { name: "partial", verdict: "partial", failOnPartial: false, code: 0 },
  { name: "partial-gate", verdict: "partial", failOnPartial: true, code: 1 },
  { name: "failed", verdict: "failed", failOnPartial: false, code: 1 },
  { name: "failed-gate", verdict: "failed", failOnPartial: true, code: 1 },
  { name: "inconclusive", verdict: "inconclusive", failOnPartial: false, code: 2 },
  { name: "inconclusive-gate", verdict: "inconclusive", failOnPartial: true, code: 2 },
  { name: "unproven", verdict: "unproven", failOnPartial: false, code: 2 },
  { name: "unproven-gate", verdict: "unproven", failOnPartial: true, code: 2 },
]

// How a run ends: the card and the result lines are always written, the JUnit export when asked, and the
// gate line is said only when the gate is what makes the run exit 1 — never over a failed JUnit export.
const finishes: {
  name: string
  verdict: Verdict
  gate: boolean
  junit: "none" | "writable" | "unwritable"
  code: number
  gateNote: boolean
  junitLine: boolean
  junitError: boolean
}[] = [
  { name: "partial-gate", verdict: "partial", gate: true, junit: "none", code: 1, gateNote: true, junitLine: false, junitError: false },
  { name: "partial-gate-junit", verdict: "partial", gate: true, junit: "writable", code: 1, gateNote: true, junitLine: true, junitError: false },
  { name: "partial-gate-junit-unwritable", verdict: "partial", gate: true, junit: "unwritable", code: 3, gateNote: false, junitLine: false, junitError: true },
  { name: "partial-no-gate", verdict: "partial", gate: false, junit: "none", code: 0, gateNote: false, junitLine: false, junitError: false },
  { name: "failed-gate-junit-unwritable", verdict: "failed", gate: true, junit: "unwritable", code: 3, gateNote: false, junitLine: false, junitError: true },
  { name: "passed-gate", verdict: "passed", gate: true, junit: "none", code: 0, gateNote: false, junitLine: false, junitError: false },
]

type Action =
  | { Parse: { name: string; args: string[]; expected: Expected } }
  | { Exit: { name: string } }
  | { Finish: { name: string } }
type Reply =
  | { parsed: Parsed }
  | { code: number }
  | { finish: { name: string; code: number; lines: string[]; errors: string[]; card: boolean; json: boolean; xml: boolean } }
type App = { replies: Reply[] }
type Snap = { replies: Reply[] }

const CWD = "/work/project"

function run(args: string[]): Parsed {
  try {
    const options = parseArgs(args, CWD)
    return {
      ok: true,
      directory: options.directory,
      base: options.base ?? null,
      baseKind: options.base === undefined ? "auto" : options.base === null ? "aa" : "ref",
      runs: options.runs ?? null,
      skipTear: Boolean(options.skipTear),
      skipStrobe: Boolean(options.skipStrobe),
      junit: options.junit ?? null,
      failOnPartial: Boolean(options.failOnPartial),
    }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

const cliHost = host<App, Action, Reply, Snap>({
  open: () => ({ replies: [] }),
  act(app, action) {
    let reply: Reply
    if ("Exit" in action) {
      const row = exits.find((item) => item.name === action.Exit.name)!
      reply = { code: exitCode(row.verdict, row.failOnPartial) }
    } else if ("Finish" in action) {
      const row = finishes.find((item) => item.name === action.Finish.name)!
      const directory = mkdtempSync(join(root, "finish-"))
      const blocker = join(directory, "blocker")
      writeFileSync(blocker, "a file where a directory is needed")
      const report: ProofReport = {
        schema: 1,
        generatedAt: "2026-12-19T00:00:00.000Z",
        repo: { root: directory, name: "repo", branch: "main", commit: "abc1234567", dirty: false, base: null },
        tear: { status: "pass", files: [], skipped: false },
        strobe: { status: "none", configured: false, files: [], skipped: false },
        verdict: row.verdict,
        summary: `summary for ${row.verdict}`,
      }
      const junit =
        row.junit === "none" ? undefined : row.junit === "writable" ? "proof.junit.xml" : join(blocker, "proof.junit.xml")
      const lines: string[] = []
      const errors: string[] = []
      const code = finish(report, { junit, failOnPartial: row.gate }, { log: (line) => lines.push(line), error: (line) => errors.push(line) })
      reply = {
        finish: {
          name: row.name,
          code,
          lines,
          errors,
          card: existsSync(join(directory, "PROOF.md")),
          json: existsSync(join(directory, "proof.json")),
          xml: existsSync(join(directory, "proof.junit.xml")),
        },
      }
    } else {
      reply = { parsed: run(action.Parse.args) }
    }
    app.replies.push(reply)
    return reply
  },
  observe: (app) => ({ replies: app.replies.map((reply) => ({ ...reply })) }),
})

const defaults = {
  directory: CWD,
  base: null,
  baseKind: "auto",
  runs: null,
  skipTear: false,
  skipStrobe: false,
  junit: null,
  failOnPartial: false,
} as const

const cases: { name: string; args: string[]; expected: Expected }[] = [
  { name: "defaults", args: [], expected: { ok: true, ...defaults } },
  {
    name: "directory",
    args: ["--dir", "/tmp/other"],
    expected: { ok: true, ...defaults, directory: "/tmp/other" },
  },
  {
    name: "base ref",
    args: ["--base", "origin/main"],
    expected: { ok: true, ...defaults, base: "origin/main", baseKind: "ref" },
  },
  {
    name: "no base",
    args: ["--no-base"],
    expected: { ok: true, ...defaults, baseKind: "aa" },
  },
  {
    name: "runs",
    args: ["--runs", "25"],
    expected: { ok: true, ...defaults, runs: 25 },
  },
  {
    name: "skip flags",
    args: ["--skip-strobe", "--skip-tear"],
    expected: { ok: true, ...defaults, skipTear: true, skipStrobe: true },
  },
  {
    name: "junit",
    args: ["--junit", "reports/proof.junit.xml"],
    expected: { ok: true, ...defaults, junit: "reports/proof.junit.xml" },
  },
  {
    name: "fail on partial",
    args: ["--fail-on-partial"],
    expected: { ok: true, ...defaults, failOnPartial: true },
  },
  {
    name: "combined",
    args: ["--dir", "repo", "--base", "main", "--runs", "1", "--skip-tear", "--junit", "out.xml", "--fail-on-partial"],
    expected: {
      ok: true,
      directory: "repo",
      base: "main",
      baseKind: "ref",
      runs: 1,
      skipTear: true,
      skipStrobe: false,
      junit: "out.xml",
      failOnPartial: true,
    },
  },
  { name: "runs zero", args: ["--runs", "0"], expected: { ok: false, errorIncludes: "--runs" } },
  { name: "runs negative", args: ["--runs", "-3"], expected: { ok: false, errorIncludes: "--runs" } },
  { name: "runs fraction", args: ["--runs", "1.5"], expected: { ok: false, errorIncludes: "--runs" } },
  { name: "runs text", args: ["--runs", "abc"], expected: { ok: false, errorIncludes: "--runs" } },
  { name: "runs empty", args: ["--runs", ""], expected: { ok: false, errorIncludes: "--runs" } },
  { name: "runs NaN", args: ["--runs", "NaN"], expected: { ok: false, errorIncludes: "--runs" } },
  { name: "missing base value", args: ["--base"], expected: { ok: false, errorIncludes: "needs a value" } },
  { name: "missing dir value", args: ["--dir"], expected: { ok: false, errorIncludes: "needs a value" } },
  { name: "missing runs value", args: ["--runs"], expected: { ok: false, errorIncludes: "needs a value" } },
  { name: "missing junit value", args: ["--junit"], expected: { ok: false, errorIncludes: "needs a value" } },
  { name: "junit empty", args: ["--junit", ""], expected: { ok: false, errorIncludes: "--junit needs a path" } },
  { name: "junit blank", args: ["--junit", "  "], expected: { ok: false, errorIncludes: "--junit needs a path" } },
  { name: "unknown option", args: ["--unknown"], expected: { ok: false, errorIncludes: "unknown option" } },
  { name: "positional", args: ["repo"], expected: { ok: false, errorIncludes: "unknown option" } },
]

export default test<Action, { actions: Action[] }, { cli: typeof cliHost }>({
  id: "proofkit-cli-parse",
  description:
    "The CLI argument parser sets proof options, defaults, and rejects bad values, and the exit code follows the verdict, with partial failing only on request",
  maxSteps: 40,
  hosts: { cli: cliHost },
  state: () => ({ actions: [] }),
  choices: () => [
    ...cases.map((item) => choice<Action>({ Parse: item })),
    ...exits.map((item) => choice<Action>({ Exit: { name: item.name } })),
    ...finishes.map((item) => choice<Action>({ Finish: { name: item.name } })),
  ],
  act(w, action) {
    w.state.actions.push(action)
    w.hosts.cli.send(action)
  },
  check(w) {
    w.apps.cli.replies.forEach((reply, i) => {
      const action = w.state.actions[i]
      if ("Exit" in action) {
        if ("code" in reply) {
          const row = exits.find((item) => item.name === action.Exit.name)!
          expect(reply.code, `exit code: ${row.name}`).toEqual(row.code)
        }
        return
      }
      if ("Finish" in action) {
        if (!("finish" in reply)) return
        const row = finishes.find((item) => item.name === action.Finish.name)!
        const seen = reply.finish
        expect(seen.code, `${row.name}: exit code`).toEqual(row.code)
        expect(seen.card, `${row.name}: card written`).toEqual(true)
        expect(seen.json, `${row.name}: proof.json written`).toEqual(true)
        expect(seen.lines[0], `${row.name}: verdict line`).toEqual(`${row.verdict.toUpperCase()}: summary for ${row.verdict}`)
        expect(seen.lines.some((line) => line.startsWith("card: ")), `${row.name}: card line`).toEqual(true)
        expect(seen.lines.some((line) => line.startsWith("junit: ")), `${row.name}: junit line`).toEqual(row.junitLine)
        expect(seen.errors.some((line) => line.startsWith("junit error: ")), `${row.name}: junit error`).toEqual(row.junitError)
        expect(seen.lines.some((line) => line.startsWith("exit: ")), `${row.name}: gate line`).toEqual(row.gateNote)
        expect(seen.xml, `${row.name}: XML written`).toEqual(row.junit === "writable")
        return
      }
      if (!("Parse" in action) || !("parsed" in reply)) return
      const { expected, name } = action.Parse
      if (expected.ok) {
        expect(reply.parsed.ok, `${name}: ok`).toEqual(true)
        if (!reply.parsed.ok) return
        expect(reply.parsed.directory, `${name}: directory`).toEqual(expected.directory)
        expect(reply.parsed.base, `${name}: base`).toEqual(expected.base)
        expect(reply.parsed.baseKind, `${name}: base kind`).toEqual(expected.baseKind)
        expect(reply.parsed.runs, `${name}: runs`).toEqual(expected.runs)
        expect(reply.parsed.skipTear, `${name}: skip tear`).toEqual(expected.skipTear)
        expect(reply.parsed.skipStrobe, `${name}: skip strobe`).toEqual(expected.skipStrobe)
        expect(reply.parsed.junit, `${name}: junit path`).toEqual(expected.junit)
        expect(reply.parsed.failOnPartial, `${name}: fail on partial`).toEqual(expected.failOnPartial)
      } else {
        expect(reply.parsed.ok, `${name}: rejected`).toEqual(false)
        if (reply.parsed.ok) return
        expect(
          reply.parsed.error.includes(expected.errorIncludes),
          `${name}: error mentions ${expected.errorIncludes} (got ${reply.parsed.error})`,
        ).toEqual(true)
      }
    })
  },
})
