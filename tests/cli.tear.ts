import { choice, expect, host, test } from "@anomaly/tear/mbt"
import { parseArgs } from "../src/cli"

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
    }
  | { ok: false; errorIncludes: string }

type Action = { Parse: { name: string; args: string[]; expected: Expected } }
type Reply = { parsed: Parsed }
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
    }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

const cliHost = host<App, Action, Reply, Snap>({
  open: () => ({ replies: [] }),
  act(app, action) {
    const reply = { parsed: run(action.Parse.args) }
    app.replies.push(reply)
    return reply
  },
  observe: (app) => ({ replies: app.replies.map((reply) => ({ ...reply })) }),
})

const defaults = { directory: CWD, base: null, baseKind: "auto", runs: null, skipTear: false, skipStrobe: false, junit: null } as const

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
    name: "combined",
    args: ["--dir", "repo", "--base", "main", "--runs", "1", "--skip-tear", "--junit", "out.xml"],
    expected: { ok: true, directory: "repo", base: "main", baseKind: "ref", runs: 1, skipTear: true, skipStrobe: false, junit: "out.xml" },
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
  description: "The CLI argument parser sets proof options, defaults, and rejects bad values",
  maxSteps: 24,
  hosts: { cli: cliHost },
  state: () => ({ actions: [] }),
  choices: () => cases.map((item) => choice<Action>({ Parse: item })),
  act(w, action) {
    w.state.actions.push(action)
    w.hosts.cli.send(action)
  },
  check(w) {
    w.apps.cli.replies.forEach((reply, i) => {
      const action = w.state.actions[i]
      if (!("Parse" in action)) return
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
