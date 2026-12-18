import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import {
  deriveStrobeStatus,
  deriveVerdict,
  summarize,
  type StrobeStatus as AggregateStrobeStatus,
  type TearStatus,
  type Verdict,
} from "../src/proof"
import type { StrobeResult, StrobeStatus as FileStrobeStatus } from "../src/strobe"

type StrobeCase = { status: FileStrobeStatus; warned: boolean }

type Action =
  | { Verdict: { tear: TearStatus; strobe: AggregateStrobeStatus } }
  | { Strobe: { configured: boolean; results: StrobeCase[] } }
  | { Summary: { verdict: Verdict; tearSkipped: boolean; strobeSkipped: boolean } }

type Reply = { verdict: Verdict } | { strobeStatus: AggregateStrobeStatus } | { summary: string }
type App = { replies: Reply[] }
type Snap = { replies: Reply[] }

// The host calls the real decision functions; it holds no expectations of its own.
const proofkitHost = host<App, Action, Reply, Snap>({
  open: () => ({ replies: [] }),
  act(app, action) {
    let reply: Reply
    if ("Verdict" in action) {
      reply = { verdict: deriveVerdict(action.Verdict.tear, action.Verdict.strobe) }
    } else if ("Strobe" in action) {
      const results = action.Strobe.results.map(
        (entry): StrobeResult => ({
          file: "perf/x.bench.ts",
          mode: "compare",
          status: entry.status,
          warned: entry.warned,
          primaries: [],
          warnings: [],
          report: "",
          ms: 1,
        }),
      )
      reply = { strobeStatus: deriveStrobeStatus(action.Strobe.configured, results) }
    } else {
      reply = {
        summary: summarize(action.Summary.verdict, {
          tear: { status: "none", files: [], skipped: action.Summary.tearSkipped },
          strobe: { status: "none", configured: false, files: [], skipped: action.Summary.strobeSkipped },
        }),
      }
    }
    app.replies.push(reply)
    return reply
  },
  observe: (app) => ({ replies: app.replies.map((reply) => ({ ...reply })) }),
})

const TEAR: TearStatus[] = ["pass", "fail", "error", "none"]
const STROBE: AggregateStrobeStatus[] = ["pass", "warn", "fail", "error", "none"]

const strobeCases: { configured: boolean; results: StrobeCase[] }[] = [
  { configured: false, results: [{ status: "same", warned: false }] },
  { configured: true, results: [] },
  { configured: true, results: [{ status: "better", warned: false }, { status: "same", warned: false }] },
  { configured: true, results: [{ status: "same", warned: true }] },
  { configured: true, results: [{ status: "worse", warned: false }, { status: "error", warned: false }] },
  { configured: true, results: [{ status: "unclear", warned: false }] },
  { configured: true, results: [{ status: "refused", warned: false }] },
  { configured: true, results: [{ status: "error", warned: false }] },
  { configured: true, results: [{ status: "better", warned: true }] },
]

const summaryCases: Choice<Action>[] = [
  ...[false, true].flatMap((tearSkipped) =>
    [false, true].map((strobeSkipped) => choice<Action>({ Summary: { verdict: "unproven", tearSkipped, strobeSkipped } })),
  ),
  ...(["passed", "failed", "partial", "inconclusive"] as Verdict[]).map((verdict) =>
    choice<Action>({ Summary: { verdict, tearSkipped: false, strobeSkipped: false } }),
  ),
]

export default test<Action, { actions: Action[] }, { proofkit: typeof proofkitHost }>({
  id: "proofkit-verdict",
  description: "Proof verdicts follow the status table, strobe status folds file results, and summaries state what was missing",
  maxSteps: 24,
  hosts: { proofkit: proofkitHost },
  state: () => ({ actions: [] }),
  choices: () => [
    ...TEAR.flatMap((tear) => STROBE.map((strobe) => choice<Action>({ Verdict: { tear, strobe } }))),
    ...strobeCases.map((item) => choice<Action>({ Strobe: item })),
    ...summaryCases,
  ],
  act(w, action) {
    w.state.actions.push(action)
    w.hosts.proofkit.send(action)
  },
  check(w) {
    w.apps.proofkit.replies.forEach((reply, i) => {
      const action = w.state.actions[i]
      if ("Verdict" in action && "verdict" in reply) {
        const { tear, strobe } = action.Verdict
        let expected: Verdict
        if (tear === "fail" || strobe === "fail") expected = "failed"
        else if (tear === "none" && strobe === "none") expected = "unproven"
        else if (tear === "error" || strobe === "error") expected = "inconclusive"
        else if (tear === "pass" && (strobe === "pass" || strobe === "warn")) expected = "passed"
        else expected = "partial"
        expect(reply.verdict, `verdict for tear=${tear} strobe=${strobe}`).toEqual(expected)
      }
      if ("Strobe" in action && "strobeStatus" in reply) {
        const { configured, results } = action.Strobe
        let expected: AggregateStrobeStatus
        if (!configured || results.length === 0) expected = "none"
        else if (results.some((entry) => entry.status === "worse")) expected = "fail"
        else if (results.some((entry) => entry.status !== "better" && entry.status !== "same")) expected = "error"
        else expected = results.some((entry) => entry.warned) ? "warn" : "pass"
        expect(reply.strobeStatus, `strobe status for ${JSON.stringify(action.Strobe)}`).toEqual(expected)
      }
      if ("Summary" in action && "summary" in reply) {
        const { verdict, tearSkipped, strobeSkipped } = action.Summary
        if (verdict === "unproven") {
          const tearText = tearSkipped ? "the model tests were skipped on request" : "this project has no tear tests"
          const strobeText = strobeSkipped
            ? "the performance comparison was skipped on request"
            : "this project has no strobe bench"
          expect(reply.summary, `unproven summary skipped=${tearSkipped}/${strobeSkipped}`).toEqual(
            `Nothing was checked: ${tearText} and ${strobeText}.`,
          )
        } else {
          assert(
            reply.summary.length > 0 && !reply.summary.startsWith("Nothing was checked"),
            `summary for ${verdict}`,
            reply.summary,
          )
        }
      }
    })
  },
})
