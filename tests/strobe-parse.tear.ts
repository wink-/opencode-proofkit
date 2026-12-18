import { choice, expect, host, test } from "@anomaly/tear/mbt"
import { parseStrobeOutput, worstStrobeStatus, type StrobeResult, type StrobeStatus } from "../src/strobe"

type Output = { code: number | null; stdout: string; stderr: string }
type Expected = {
  status: StrobeStatus
  experiment: string | null
  warned: boolean
  primaries: string[]
  warnings: string[]
  report: string
  detail: string | null
}
type Fixture = { target: string; mode: StrobeResult["mode"]; ms: number; output: Output; expected: Expected }
type Action = { Parse: { name: string } } | { Worst: { name: string } }
type Reply =
  | { kind: "parse"; name: string; result: StrobeResult }
  | { kind: "worst"; name: string; status: StrobeStatus | null }
type App = { replies: Reply[] }
type Snap = { count: number }

const rowSame =
  "★ cpu.work            3,896 µs  3,880 µs    −0.4%  −1.9% … +0.6%  same (±2%) (warned)"
const rowWorse = "★ cpu.work            3,896 µs  5,000 µs    +85%  +70% … +97%  worse (>2%)"
const rowBetter = "★ cpu.work            3,896 µs  3,500 µs    −10%  −20% … −5%  better"
const rowNoVerdict = "★ cpu.work            1 µs  1 µs    +0.0%"
const warningOutlier = "i Outliers                cpu.work: 4 past the Tukey fences"
const warningBackground = "! Background              other work ran on the measured CPUs"
const warningPlacement = "! VariantMismatch         base and head differ"
const stderrLines = Array.from({ length: 14 }, (_, i) => `strobe error ${String(i + 1).padStart(2, "0")}`).join("\n")

const sameReport = [
  "strobe bench smoke.bench.ts · work · lib   base main@2a67168f5d   head strobe-init@2a67168f5d",
  "metric                    base      head        Δ  CI             verdict",
  rowSame,
  warningOutlier,
  warningBackground,
  "exp_17c2d1 · strobe report experiment exp_17c2d1 --open",
].join("\n")
const worseReport = ["strobe bench parse.bench.ts", "metric                    base      head        Δ  CI             verdict", rowWorse].join("\n")
const twoPrimariesReport = [
  "strobe bench both.bench.ts",
  "metric                    base      head        Δ  CI             verdict",
  rowBetter,
  rowWorse,
].join("\n")
const refusedReport = ["strobe bench smoke.bench.ts", warningPlacement].join("\n")
const unclearReport = ["strobe bench odd.bench.ts", "metric                    base      head        Δ  CI             verdict", rowNoVerdict].join("\n")
const aaReport = ["strobe bench smoke.bench.ts --aa", "metric                    base      head        Δ  CI             verdict", rowSame].join("\n")

const fixtures: Record<string, Fixture> = {
  "same-warned": {
    target: "perf/smoke.bench.ts",
    mode: "compare",
    ms: 15273,
    output: { code: 0, stdout: `${sameReport}\n\n`, stderr: "progress\n" },
    expected: {
      status: "same",
      experiment: "exp_17c2d1",
      warned: true,
      primaries: [rowSame],
      warnings: [warningOutlier, warningBackground],
      report: sameReport,
      detail: null,
    },
  },
  "worse-row": {
    target: "perf/parse.bench.ts",
    mode: "compare",
    ms: 28000,
    output: { code: 0, stdout: `${worseReport}\n`, stderr: "" },
    expected: {
      status: "worse",
      experiment: null,
      warned: false,
      primaries: [rowWorse],
      warnings: [],
      report: worseReport,
      detail: null,
    },
  },
  "two-primaries-picks-worst": {
    target: "perf/both.bench.ts",
    mode: "compare",
    ms: 21000,
    output: { code: 0, stdout: `${twoPrimariesReport}\n`, stderr: "" },
    expected: {
      status: "worse",
      experiment: null,
      warned: false,
      primaries: [rowBetter, rowWorse],
      warnings: [],
      report: twoPrimariesReport,
      detail: null,
    },
  },
  "refused-code-4": {
    target: "perf/smoke.bench.ts",
    mode: "aa",
    ms: 500,
    output: { code: 4, stdout: `${refusedReport}\n`, stderr: "progress\n" },
    expected: {
      status: "refused",
      experiment: null,
      warned: false,
      primaries: [],
      warnings: [warningPlacement],
      report: refusedReport,
      detail: null,
    },
  },
  "no-primaries-error-stderr": {
    target: "perf/smoke.bench.ts",
    mode: "compare",
    ms: 33,
    output: { code: 1, stdout: "partial report\n", stderr: stderrLines },
    expected: {
      status: "error",
      experiment: null,
      warned: false,
      primaries: [],
      warnings: [],
      report: "partial report",
      detail: stderrLines.split("\n").slice(2).join("\n"),
    },
  },
  "no-primaries-error-stdout": {
    target: "perf/smoke.bench.ts",
    mode: "compare",
    ms: 34,
    output: { code: null, stdout: "fatal from stdout\n", stderr: "" },
    expected: {
      status: "error",
      experiment: null,
      warned: false,
      primaries: [],
      warnings: [],
      report: "fatal from stdout",
      detail: "fatal from stdout",
    },
  },
  "unclassifiable-primary": {
    target: "perf/odd.bench.ts",
    mode: "compare",
    ms: 44,
    output: { code: 0, stdout: `${unclearReport}\n`, stderr: "" },
    expected: {
      status: "unclear",
      experiment: null,
      warned: false,
      primaries: [rowNoVerdict],
      warnings: [],
      report: unclearReport,
      detail: null,
    },
  },
  "aa-mode": {
    target: "perf/smoke.bench.ts",
    mode: "aa",
    ms: 8700,
    output: { code: 0, stdout: `${aaReport}\n`, stderr: "" },
    expected: {
      status: "same",
      experiment: null,
      warned: true,
      primaries: [rowSame],
      warnings: [],
      report: aaReport,
      detail: null,
    },
  },
}

const worstCases: { name: string; statuses: StrobeStatus[]; expected: StrobeStatus | null }[] = [
  { name: "empty", statuses: [], expected: null },
  { name: "single-better", statuses: ["better"], expected: "better" },
  { name: "better-worse", statuses: ["better", "worse"], expected: "worse" },
  { name: "worse-better", statuses: ["worse", "better"], expected: "worse" },
  { name: "better-same", statuses: ["better", "same"], expected: "same" },
  { name: "same-unclear", statuses: ["same", "unclear"], expected: "unclear" },
  { name: "unclear-refused", statuses: ["unclear", "refused"], expected: "refused" },
  { name: "refused-error", statuses: ["refused", "error"], expected: "error" },
  { name: "all", statuses: ["better", "same", "unclear", "worse", "refused", "error"], expected: "error" },
  { name: "duplicate-better", statuses: ["better", "better"], expected: "better" },
]
const worstByName = Object.fromEntries(worstCases.map((item) => [item.name, item.statuses]))

const strobeHost = host<App, Action, Reply, Snap>({
  open: () => ({ replies: [] }),
  act(app, action) {
    let reply: Reply
    if ("Parse" in action) {
      const fixture = fixtures[action.Parse.name]
      reply = {
        kind: "parse",
        name: action.Parse.name,
        result: parseStrobeOutput(fixture.output, { file: fixture.target, mode: fixture.mode, ms: fixture.ms }),
      }
    } else {
      reply = { kind: "worst", name: action.Worst.name, status: worstStrobeStatus(worstByName[action.Worst.name] ?? []) }
    }
    app.replies.push(reply)
    return reply
  },
  observe: (app) => ({ count: app.replies.length }),
})

export default test<Action, { calls: number }, { strobe: typeof strobeHost }>({
  id: "proofkit-strobe-parse",
  description: "Strobe reports parse primaries, warnings, experiments, exits, and pick the worst verdict across rows",
  maxSteps: 16,
  hosts: { strobe: strobeHost },
  state: () => ({ calls: 0 }),
  choices: () => [
    ...Object.keys(fixtures).map((name) => choice<Action>({ Parse: { name } })),
    ...worstCases.map((item) => choice<Action>({ Worst: { name: item.name } })),
  ],
  act(w, action) {
    w.state.calls += 1
    w.hosts.strobe.send(action)
  },
  check(w) {
    w.apps.strobe.replies.forEach((reply) => {
      if (reply.kind === "parse") {
        const { expected } = fixtures[reply.name]
        const name = reply.name
        const result = reply.result
        expect(result.file, `${name}: file`).toEqual(fixtures[name]!.target)
        expect(result.mode, `${name}: mode`).toEqual(fixtures[name]!.mode)
        expect(result.ms, `${name}: ms`).toEqual(fixtures[name]!.ms)
        expect(result.status, `${name}: status`).toEqual(expected.status)
        expect(result.experiment ?? null, `${name}: experiment`).toEqual(expected.experiment)
        expect(result.warned, `${name}: warned`).toEqual(expected.warned)
        expect(result.primaries, `${name}: primaries`).toEqual(expected.primaries)
        expect(result.warnings, `${name}: warnings`).toEqual(expected.warnings)
        expect(result.report, `${name}: report`).toEqual(expected.report)
        expect(result.detail ?? null, `${name}: detail`).toEqual(expected.detail)
      } else {
        const item = worstCases.find((candidate) => candidate.name === reply.name)
        expect(reply.status, `worst ${reply.name}`).toEqual(item?.expected ?? null)
      }
    })
  },
})
