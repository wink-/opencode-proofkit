import { choice, expect, host, test } from "@anomaly/tear/mbt"
import { classify, type StrobeStatus } from "../src/strobe"

type Action = { Classify: { row: string; expected: StrobeStatus | null } }
type Reply = { status: StrobeStatus | null }
type App = { replies: Reply[] }
type Snap = { replies: Reply[] }

const classifyHost = host<App, Action, Reply, Snap>({
  open: () => ({ replies: [] }),
  act(app, action) {
    const reply = { status: classify(action.Classify.row) }
    app.replies.push(reply)
    return reply
  },
  observe: (app) => ({ replies: app.replies.map((reply) => ({ ...reply })) }),
})

const rows: { row: string; expected: StrobeStatus | null }[] = [
  {
    row: "★ cpu.work            3,896 µs  3,880 µs    −0.4%  −1.9% … +0.6%  same (±2%) (warned)",
    expected: "same",
  },
  {
    row: "★ cpu.work            3,896 µs  3,880 µs    +1.2%  +0.5% … +2.0%  more (warned)",
    expected: "worse",
  },
  {
    row: "★ cpu.work            3,896 µs  3,880 µs    −1.2%  −2.0% … −0.5%  less (warned)",
    expected: "better",
  },
  {
    row: "★ cpu.work            3,896 µs  3,880 µs    −1.2%  −2.0% … −0.5%  better in 8 of 8 pairs",
    expected: "better",
  },
  {
    row: "★ cpu.work            3,896 µs  3,880 µs    +1.2%  +0.5% … +2.0%  slower",
    expected: "worse",
  },
  {
    row: "★ cpu.work            3,896 µs  3,880 µs    +1.2%  +0.5% … +2.0%  worse (>2%)",
    expected: "worse",
  },
  {
    row: "★ cpu.work            3,896 µs  3,880 µs    +0.2%  −0.5% … +0.9%  no worse (≤2%)",
    expected: "same",
  },
  {
    row: "★ cpu.work            3,896 µs  3,880 µs    +0.2%  −4% … +6%  unclear (underpowered)",
    expected: "unclear",
  },
  {
    row: "★ cpu.work            3,896 µs  3,880 µs    +0.2%  −4% … +6%  underpowered",
    expected: "unclear",
  },
  {
    row: "★ cpu.work            3,896 µs  3,880 µs    +0.2%  −4% … +6%  undecided",
    expected: "unclear",
  },
  {
    row: "★ cpu.work            3,896 µs  3,880 µs    +0.2%  −4% … +6%  refused (OverheadBudget)",
    expected: "refused",
  },
  {
    row: "★ cpu.work            1 µs  1 µs    +0.0%",
    expected: null,
  },
]

export default test<Action, { actions: Action[] }, { classify: typeof classifyHost }>({
  id: "proofkit-strobe-classify",
  description: "Strobe's report verdict cells classify into better, same, worse, unclear, refused, or null",
  maxSteps: 16,
  hosts: { classify: classifyHost },
  state: () => ({ actions: [] }),
  choices: () => rows.map((item) => choice<Action>({ Classify: item })),
  act(w, action) {
    w.state.actions.push(action)
    w.hosts.classify.send(action)
  },
  check(w) {
    w.apps.classify.replies.forEach((reply, i) => {
      const action = w.state.actions[i]
      if ("Classify" in action) {
        expect(reply.status, `classify row ${JSON.stringify(action.Classify.row.slice(-40))}`).toEqual(
          action.Classify.expected,
        )
      }
    })
  },
})
