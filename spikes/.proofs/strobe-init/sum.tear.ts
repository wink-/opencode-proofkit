import { choice, expect, host, test } from "@anomaly/tear/mbt"
import { sum } from "./src/index.ts"

type Action = { Sum: { n: number } }
type Result = { n: number; value: number }
type App = { results: Result[] }
type Snap = { results: Result[] }

// The host wraps the real code: each action calls sum() and records what it returned.
const sumHost = host<App, Action, { value: number }, Snap>({
  open: () => ({ results: [] }),
  act(app, action) {
    const { n } = action.Sum
    const value = sum(n)
    app.results.push({ n, value })
    return { value }
  },
  observe: (app) => ({ results: app.results.map((result) => ({ ...result })) }),
})

// The reference: add up 0 .. n-1 the obvious way. (The closed form n(n-1)/2 yields -0 at n = 0.)
const reference = (n: number) => Array.from({ length: n }, (_, i) => i).reduce((total, i) => total + i, 0)

export default test<Action, Record<string, never>>({
  id: "sum",
  description: "sum(n) equals adding up 0 .. n-1",
  maxSteps: 12,
  hosts: { sum: sumHost },
  state: () => ({}),
  choices: () => [
    choice({ Sum: { n: 0 } }),
    choice({ Sum: { n: 1 } }),
    choice({ Sum: { n: 2 } }),
    choice({ Sum: { n: 7 } }),
    choice({ Sum: { n: 100 } }),
    choice({ Sum: { n: 1000 } }),
  ],
  act(w, action) {
    w.hosts.sum.send(action)
  },
  check(w) {
    for (const { n, value } of w.apps.sum.results) expect(value, `sum(${n})`).toEqual(reference(n))
  },
})
