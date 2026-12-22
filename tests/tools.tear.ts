import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { resolve } from "node:path"
import { join } from "node:path"
import { choice, expect, host, test } from "@anomaly/tear/mbt"
import type { ToolContext } from "@opencode/plugin/promise/tool"
import type { ProofReport } from "../src/proof"
import type { StrobeResult } from "../src/strobe"
import type { TearResult } from "../src/tear"
import { makeTools, type ToolDeps } from "../src/tools"

const sampleReport: ProofReport = {
  schema: 1,
  generatedAt: "2026-12-18T00:00:00.000Z",
  repo: { root: "/repo", name: "repo", branch: "main", commit: "abc1234567", dirty: false, base: "origin/main" },
  tear: { status: "pass", files: [], skipped: false },
  strobe: { status: "none", configured: false, files: [], skipped: false },
  verdict: "partial",
  summary: "Some checks passed; the others were not assessed.",
}

const longDetail = Array.from({ length: 45 }, (_, i) => `detail ${String(i + 1).padStart(2, "0")}`).join("\n")

type Scenario = {
  name: string
  tool: "proof" | "tear" | "strobe"
  input: Record<string, unknown>
  hostDir: string
  sessionDir: string | null
  proofReport?: ProofReport
  paths?: { card: string; json: string }
  tearResult?: TearResult
  strobeResult?: StrobeResult
  baseResult?: string | null
  // Faults the canned dependencies raise in place of a result.
  faults?: { proof?: Error; writeProof?: Error }
  // Run the real `proof` and `writeProof`, with nothing canned, in a temporary directory holding this `.proofkitignore`.
  // `blockReport` puts a directory where `proof.json` is written, so the card is written and the report is not.
  real?: { ignore: string; blockReport?: boolean }
}

const scenarios: Record<string, Scenario> = {
  "proof-session-base": {
    name: "proof-session-base",
    tool: "proof",
    input: { base: "origin/main" },
    hostDir: "/host",
    sessionDir: "/session",
    proofReport: sampleReport,
    paths: { card: "/repo/PROOF.md", json: "/repo/proof.json" },
  },
  "proof-host-fallback": {
    name: "proof-host-fallback",
    tool: "proof",
    input: {},
    hostDir: "/host",
    sessionDir: null,
    proofReport: sampleReport,
    paths: { card: "/repo/PROOF.md", json: "/repo/proof.json" },
  },
  "proof-setup-refused-ignore": {
    name: "proof-setup-refused-ignore",
    tool: "proof",
    input: {},
    hostDir: "/host",
    sessionDir: "/session",
    faults: { proof: new Error(".proofkitignore line 3: `!` negation is not supported: list what to leave out, not what to keep") },
  },
  "proof-setup-missing-directory": {
    name: "proof-setup-missing-directory",
    tool: "proof",
    input: {},
    hostDir: "/host",
    sessionDir: "/session",
    faults: { proof: Object.assign(new Error("ENOENT: no such file or directory, scandir '/session'"), { code: "ENOENT" }) },
  },
  "proof-card-not-written": {
    name: "proof-card-not-written",
    tool: "proof",
    input: {},
    hostDir: "/host",
    sessionDir: "/session",
    proofReport: sampleReport,
    faults: { writeProof: new Error("EACCES: permission denied, open '/repo/PROOF.md'") },
  },
  "proof-failed-verdict": {
    name: "proof-failed-verdict",
    tool: "proof",
    input: {},
    hostDir: "/host",
    sessionDir: "/session",
    proofReport: { ...sampleReport, verdict: "failed", summary: "At least one check failed. See the failing check below." },
    paths: { card: "/repo/PROOF.md", json: "/repo/proof.json" },
  },
  "proof-real-refused-ignore": {
    name: "proof-real-refused-ignore",
    tool: "proof",
    input: {},
    hostDir: "/host",
    sessionDir: "real",
    real: { ignore: "# what to leave out\n../outside\n" },
  },
  // The card is written before the report. A report that cannot be written leaves this run's card on disk,
  // and the tool says that, not that nothing is there.
  "proof-real-report-not-written": {
    name: "proof-real-report-not-written",
    tool: "proof",
    input: {},
    hostDir: "/host",
    sessionDir: "real",
    real: { ignore: "# nothing to leave out\n", blockReport: true },
  },
  "tear-pass": {
    name: "tear-pass",
    tool: "tear",
    input: { file: "tests/a.tear.ts" },
    hostDir: "/host",
    sessionDir: "/session",
    tearResult: {
      file: "tests/a.tear.ts",
      status: "pass",
      tests: [{ id: "a", runs: 50, passed: 48, failed: 2, steps: 10 }],
      failures: [],
      ms: 10,
    },
  },
  "tear-fail": {
    name: "tear-fail",
    tool: "tear",
    input: { file: "tests/fail.tear.ts" },
    hostDir: "/host",
    sessionDir: "/session",
    tearResult: {
      file: "tests/fail.tear.ts",
      status: "fail",
      tests: [{ id: "f", runs: 10, passed: 9, failed: 1, steps: 20 }],
      failures: [
        {
          message: "total: expected 3, observed 4",
          replay: "tear test tests/fail.tear.ts --test f --replay tok",
          steps: ['1. {"n":1} -> {"n":2}', '2. {"n":2} -> {"n":3}'],
          unshrunkSteps: 2,
        },
      ],
      detail: longDetail,
      ms: 20,
    },
  },
  "tear-error": {
    name: "tear-error",
    tool: "tear",
    input: { file: "broken.tear.ts" },
    hostDir: "/host",
    sessionDir: "/session",
    tearResult: { file: "broken.tear.ts", status: "error", tests: [], failures: [], detail: "could not load", ms: 5 },
  },
  "strobe-default-base": {
    name: "strobe-default-base",
    tool: "strobe",
    input: { file: "perf/a.bench.ts" },
    hostDir: "/host",
    sessionDir: "/session",
    baseResult: "origin/main",
    strobeResult: {
      file: "perf/a.bench.ts",
      mode: "compare",
      status: "same",
      warned: true,
      primaries: ["★ row"],
      warnings: [],
      report: "report body",
      ms: 1200,
    },
  },
  "strobe-default-base-null": {
    name: "strobe-default-base-null",
    tool: "strobe",
    input: { file: "perf/b.bench.ts" },
    hostDir: "/host",
    sessionDir: "/session",
    baseResult: null,
    strobeResult: {
      file: "perf/b.bench.ts",
      mode: "aa",
      status: "same",
      warned: false,
      primaries: [],
      warnings: [],
      report: "aa report",
      ms: 900,
    },
  },
  "strobe-explicit-base": {
    name: "strobe-explicit-base",
    tool: "strobe",
    input: { file: "perf/a.bench.ts", base: "main" },
    hostDir: "/host",
    sessionDir: "/session",
    baseResult: "ignored",
    strobeResult: {
      file: "perf/a.bench.ts",
      mode: "compare",
      status: "worse",
      warned: false,
      primaries: [],
      warnings: [],
      report: "worse report",
      ms: 2000,
    },
  },
  "strobe-detail-fallback": {
    name: "strobe-detail-fallback",
    tool: "strobe",
    input: { file: "perf/c.bench.ts", base: "main" },
    hostDir: "/host",
    sessionDir: "/session",
    strobeResult: {
      file: "perf/c.bench.ts",
      mode: "compare",
      status: "error",
      warned: false,
      primaries: [],
      warnings: [],
      report: "",
      detail: "strobe detail line",
      ms: 500,
    },
  },
}

type Calls = {
  proof: { directory: string; base: string | null }[]
  writeProof: { root: string; directory: string }[]
  tear: { directory: string; file: string }[]
  strobe: { directory: string; file: string; base: string | null }[]
  defaultBase: string[]
}
type Reply = {
  name: string
  content: string
  progress: string[]
  calls: Calls
  toolName: string
  input: unknown
  // How the call ended: a result, or a rejected promise with what it says.
  error: null | { tag: string; name: string; message: string }
  // Whether PROOF.md and proof.json are on disk afterwards; only a real run writes files.
  cardExists: boolean
  jsonExists: boolean
}
type Action = { Call: { name: string } }
type App = { replies: Reply[] }
type Snap = { count: number }

const toolsHost = host<App, Action, Reply, Snap>({
  open: () => ({ replies: [] }),
  async act(app, action) {
    const scenario = scenarios[action.Call.name]!
    const calls: Calls = { proof: [], writeProof: [], tear: [], strobe: [], defaultBase: [] }
    const progress: string[] = []
    // A real run proofs a temporary directory of its own; the canned ones name directories that need not exist.
    const directory = scenario.real ? mkdtempSync(join(tmpdir(), "proofkit-tools-real-")) : (scenario.sessionDir ?? scenario.hostDir)
    if (scenario.real) writeFileSync(join(directory, ".proofkitignore"), scenario.real.ignore)
    if (scenario.real?.blockReport) mkdirSync(join(directory, "proof.json"))
    const sessionDirectories = {
      get: async () => (scenario.sessionDir === null ? null : { location: { directory } }),
    }
    const overrides: Partial<ToolDeps> = {
      proof: async (options) => {
        calls.proof.push({ directory: options.directory, base: options.base ?? null })
        if (scenario.faults?.proof) throw scenario.faults.proof
        if (!scenario.proofReport) throw new Error(`${scenario.name}: proof called unexpectedly`)
        return scenario.proofReport
      },
      writeProof: (report, directory) => {
        calls.writeProof.push({ root: report.repo.root, directory })
        if (scenario.faults?.writeProof) throw scenario.faults.writeProof
        if (!scenario.paths) throw new Error(`${scenario.name}: writeProof called unexpectedly`)
        return scenario.paths
      },
      runTear: async (options) => {
        calls.tear.push(options)
        if (!scenario.tearResult) throw new Error(`${scenario.name}: runTear called unexpectedly`)
        return scenario.tearResult
      },
      runStrobeBench: async (options) => {
        calls.strobe.push({ directory: options.directory, file: options.file, base: options.base ?? null })
        if (!scenario.strobeResult) throw new Error(`${scenario.name}: runStrobeBench called unexpectedly`)
        return scenario.strobeResult
      },
      defaultBase: (directory) => {
        calls.defaultBase.push(directory)
        return scenario.baseResult ?? null
      },
    }
    const tools = makeTools(
      { location: { directory: scenario.hostDir }, session: sessionDirectories },
      scenario.real ? {} : overrides,
    )
    const tool = scenario.tool === "proof" ? tools.proof : scenario.tool === "tear" ? tools.tear : tools.strobe
    const context = {
      sessionID: "s1",
      agent: "build",
      messageID: "m1",
      id: "c1",
      signal: new AbortController().signal,
      progress: async (update: { status?: string }) => {
        if (update.status) progress.push(update.status)
      },
    } as unknown as ToolContext
    const execute = tool.execute as (input: unknown, context: ToolContext) => Promise<{ content?: unknown }>
    let reply: Reply
    try {
      const result = await execute(scenario.input, context)
      reply = {
        name: scenario.name,
        content: typeof result.content === "string" ? result.content : String(result.content ?? ""),
        progress,
        calls,
        toolName: tool.name,
        input: tool.input,
        error: null,
        cardExists: existsSync(join(directory, "PROOF.md")),
        jsonExists: existsSync(join(directory, "proof.json")),
      }
    } catch (error) {
      reply = {
        name: scenario.name,
        content: "",
        progress,
        calls,
        toolName: tool.name,
        input: tool.input,
        error: {
          tag: String((error as { _tag?: unknown })._tag ?? ""),
          name: error instanceof Error ? error.constructor.name : typeof error,
          message: error instanceof Error ? error.message : String(error),
        },
        cardExists: existsSync(join(directory, "PROOF.md")),
        jsonExists: existsSync(join(directory, "proof.json")),
      }
    } finally {
      if (scenario.real) rmSync(directory, { recursive: true, force: true })
    }
    app.replies.push(reply)
    return reply
  },
  observe: (app) => ({ count: app.replies.length }),
})

const has = (content: string, needle: string, label: string) => expect(content.includes(needle), label).toEqual(true)
const lacks = (content: string, needle: string, label: string) => expect(content.includes(needle), label).toEqual(false)
const toolNames = { proof: "proofkit_proof", tear: "proofkit_tear", strobe: "proofkit_strobe" } as const

export default test<Action, { calls: number }, { tools: typeof toolsHost }>({
  id: "proofkit-tools",
  description:
    "The three agent tools resolve session directories, forward bases, format results, and write proof cards; a proof that cannot run fails the call as a tool error with no card and no verdict, and a card that cannot be written keeps its verdict",
  maxSteps: 24,
  hosts: { tools: toolsHost },
  state: () => ({ calls: 0 }),
  choices: () => Object.keys(scenarios).map((name) => choice<Action>({ Call: { name } })),
  act(w, action) {
    w.state.calls += 1
    w.hosts.tools.send(action)
  },
  check(w) {
    w.apps.tools.replies.forEach((reply) => {
      const scenario = scenarios[reply.name]!
      const name = reply.name
      const dir = scenario.sessionDir ?? scenario.hostDir
      expect(reply.toolName, `${name}: tool name`).toEqual(toolNames[scenario.tool])
      expect(reply.progress, `${name}: progress`).toEqual(
        scenario.tool === "proof"
          ? ["running proofs"]
          : scenario.tool === "tear"
            ? [`tear test ${scenario.input.file}`]
            : [`strobe ${scenario.input.file}`],
      )
      const input = reply.input as { type?: string; required?: string[]; properties?: Record<string, unknown> }
      expect(input.type, `${name}: input schema type`).toEqual("object")
      expect(Object.keys(input.properties ?? {}), `${name}: input schema properties`).toEqual(
        scenario.tool === "proof" ? ["base"] : scenario.tool === "tear" ? ["file"] : ["file", "base"],
      )
      expect(input.required ?? [], `${name}: required input fields`).toEqual(
        scenario.tool === "proof" ? [] : ["file"],
      )

      if (name === "proof-session-base" || name === "proof-host-fallback") {
        const base = name === "proof-session-base" ? "origin/main" : null
        expect(reply.calls.proof, `${name}: proof options`).toEqual([{ directory: dir, base }])
        expect(reply.calls.writeProof, `${name}: writeProof call`).toEqual([{ root: "/repo", directory: "/repo" }])
        expect(reply.calls.tear, `${name}: no tear call`).toEqual([])
        expect(reply.calls.strobe, `${name}: no strobe call`).toEqual([])
        expect(reply.calls.defaultBase, `${name}: no base detection`).toEqual([])
        has(reply.content, "Proof card written to /repo/PROOF.md and /repo/proof.json.", `${name}: card paths`)
        has(reply.content, "# Proof card", `${name}: card heading`)
        has(reply.content, "**PARTIAL.** Some checks passed; the others were not assessed.", `${name}: card verdict`)
      }
      const noVerdict = (reason: string) =>
        `The proof could not run: ${reason}. No verdict was reached, no proof card was written and nothing was checked. ` +
        "This is a fault in the setup, not a failing check: fix what the message names, then run the proof again."
      if (name === "proof-setup-refused-ignore" || name === "proof-setup-missing-directory") {
        const reason =
          name === "proof-setup-refused-ignore"
            ? ".proofkitignore line 3: `!` negation is not supported: list what to leave out, not what to keep"
            : "ENOENT: no such file or directory, scandir '/session'"
        expect(reply.error?.tag, `${name}: the call fails as a tool error`).toEqual("Tool.Error")
        expect(reply.error?.message, `${name}: the model is told exactly this`).toEqual(noVerdict(reason))
        expect(reply.content, `${name}: no result content`).toEqual("")
        expect(reply.calls.writeProof, `${name}: no card is written`).toEqual([])
        expect(reply.calls.proof, `${name}: proof was asked for once`).toEqual([{ directory: "/session", base: null }])
      }
      if (name === "proof-real-refused-ignore") {
        expect(reply.error?.tag, `${name}: the real proof's fault fails the call as a tool error`).toEqual("Tool.Error")
        expect(
          reply.error?.message.startsWith(
            "The proof could not run: .proofkitignore line 2: a pattern cannot contain `..`: it is already relative to the repository root. ",
          ),
          `${name}: the real fault names the file and the line`,
        ).toEqual(true)
        expect(
          reply.error?.message.endsWith("This is a fault in the setup, not a failing check: fix what the message names, then run the proof again."),
          `${name}: the real fault is called a setup fault, not a failing check`,
        ).toEqual(true)
        expect(reply.cardExists, `${name}: no PROOF.md`).toEqual(false)
        expect(reply.jsonExists, `${name}: no proof.json`).toEqual(false)
      }
      if (name === "proof-real-report-not-written") {
        expect(reply.error, `${name}: the call does not fail`).toEqual(null)
        expect(reply.content.startsWith("Proof card could not be written: "), `${name}: the failed write and its reason`).toEqual(true)
        has(reply.content, "proof.json", `${name}: the reason names the report`)
        has(
          reply.content,
          "The verdict below is the run's; PROOF.md is on disk with this run's card; proof.json could not be written.\n\n# Proof card\n\n**UNPROVEN.**",
          `${name}: what is on disk is said as it is, then the verdict`,
        )
        lacks(reply.content, "are not on disk", `${name}: the card is not claimed absent`)
        expect(reply.cardExists, `${name}: the card is on disk`).toEqual(true)
      }
      if (name === "proof-card-not-written") {
        expect(reply.error, `${name}: the call does not fail`).toEqual(null)
        expect(
          reply.content.startsWith(
            "Proof card could not be written: EACCES: permission denied, open '/repo/PROOF.md'. The verdict below is the run's; PROOF.md and proof.json are not on disk.\n\n# Proof card\n\n**PARTIAL.** Some checks passed; the others were not assessed.",
          ),
          `${name}: the verdict is still returned and the missing card is said`,
        ).toEqual(true)
        expect(reply.calls.writeProof, `${name}: the card was attempted once`).toEqual([{ root: "/repo", directory: "/repo" }])
      }
      if (name === "proof-failed-verdict") {
        expect(reply.error, `${name}: a failed proof is a result, not an error`).toEqual(null)
        has(reply.content, "Proof card written to /repo/PROOF.md and /repo/proof.json.\n\n# Proof card\n\n**FAILED.** At least one check failed.", `${name}: the failed verdict is a card`)
        lacks(reply.content, "could not run", `${name}: no setup fault is claimed`)
        lacks(reply.content, "No verdict was reached", `${name}: a verdict was reached`)
      }
      if (name === "tear-pass") {
        expect(reply.calls.tear, `${name}: runTear options`).toEqual([
          { directory: dir, file: resolve(dir, "tests/a.tear.ts") },
        ])
        expect(reply.calls.proof, `${name}: no proof call`).toEqual([])
        expect(reply.content, `${name}: pass content`).toEqual("tests/a.tear.ts: pass (48/50 runs passed)")
      }
      if (name === "tear-fail") {
        expect(reply.calls.tear, `${name}: runTear options`).toEqual([
          { directory: dir, file: resolve(dir, "tests/fail.tear.ts") },
        ])
        has(reply.content, "tests/fail.tear.ts: fail (9/10 runs passed)", `${name}: fail summary`)
        has(
          reply.content,
          'total: expected 3, observed 4\n```\n1. {"n":1} -> {"n":2}\n2. {"n":2} -> {"n":3}\n```\nReplay: `tear test tests/fail.tear.ts --test f --replay tok`',
          `${name}: failure steps and replay`,
        )
        has(reply.content, "```\ndetail 06", `${name}: detail keeps last 40 lines`)
        lacks(reply.content, "detail 05", `${name}: detail drops old lines`)
        has(reply.content, "detail 45\n```", `${name}: detail ends at last line`)
      }
      if (name === "tear-error") {
        expect(reply.content, `${name}: error content`).toEqual("broken.tear.ts: error\n\n```\ncould not load\n```")
        expect(reply.calls.tear, `${name}: runTear options`).toEqual([
          { directory: dir, file: resolve(dir, "broken.tear.ts") },
        ])
      }
      if (name === "strobe-default-base" || name === "strobe-default-base-null") {
        const expectedBase = name === "strobe-default-base" ? "origin/main" : null
        expect(reply.calls.defaultBase, `${name}: defaultBase call`).toEqual([dir])
        expect(reply.calls.strobe, `${name}: runStrobeBench options`).toEqual([
          {
            directory: dir,
            file: resolve(dir, scenario.input.file as string),
            base: expectedBase,
          },
        ])
        expect(reply.calls.proof, `${name}: no proof call`).toEqual([])
        expect(reply.calls.tear, `${name}: no tear call`).toEqual([])
        expect(reply.content, `${name}: strobe content`).toEqual(
          name === "strobe-default-base"
            ? "strobe perf/a.bench.ts: same (warned)\n\nreport body"
            : "strobe perf/b.bench.ts: same\n\naa report",
        )
      }
      if (name === "strobe-explicit-base") {
        expect(reply.calls.defaultBase, `${name}: explicit base skips detection`).toEqual([])
        expect(reply.calls.strobe, `${name}: runStrobeBench options`).toEqual([
          { directory: dir, file: resolve(dir, "perf/a.bench.ts"), base: "main" },
        ])
        expect(reply.content, `${name}: strobe content`).toEqual("strobe perf/a.bench.ts: worse\n\nworse report")
      }
      if (name === "strobe-detail-fallback") {
        expect(reply.calls.defaultBase, `${name}: explicit base skips detection`).toEqual([])
        expect(reply.content, `${name}: detail fallback`).toEqual(
          "strobe perf/c.bench.ts: error\n\n```\nstrobe detail line\n```",
        )
      }
    })
  },
})
