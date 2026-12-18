import { choice, expect, host, test } from "@anomaly/tear/mbt"
import { ms } from "./src/index.ts"

const SECOND = 1000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const WEEK = 7 * DAY
const YEAR = 365.25 * DAY
const MONTH = YEAR / 12

// The contract, from the README: every spelling of a unit, in any case, means this many milliseconds.
const UNITS: [string, number][] = (
  [
    [["years", "year", "yrs", "yr", "y"], YEAR],
    [["months", "month", "mo"], MONTH],
    [["weeks", "week", "w"], WEEK],
    [["days", "day", "d"], DAY],
    [["hours", "hour", "hrs", "hr", "h"], HOUR],
    [["minutes", "minute", "mins", "min", "m"], MINUTE],
    [["seconds", "second", "secs", "sec", "s"], SECOND],
    [["milliseconds", "millisecond", "msecs", "msec", "ms"], 1],
  ] as [string[], number][]
).flatMap(([spellings, factor]) => spellings.map((spelling) => [spelling, factor] as [string, number]))
const NUMBERS = [1, 2, 3, 7, 42, 100, 1000]
const capitalize = (unit: string) => unit[0].toUpperCase() + unit.slice(1)

type Action = { Parse: { text: string; expected: number | null } } | { RoundTrip: { text: string; long: string } }
// null stands for NaN, so an unparseable string can be compared.
type Reply = { value?: number | null; short?: string; long?: string }
type App = { replies: Reply[] }
type Model = { expectations: Reply[] }

const parses: Action[] = []
for (const [unit, factor] of UNITS) {
  for (const n of NUMBERS) {
    for (const spelling of [`${n}${unit}`, `${n} ${unit}`, `${n}  ${unit}`, `${n}${unit.toUpperCase()}`, `${n}${capitalize(unit)}`]) {
      parses.push({ Parse: { text: spelling, expected: n * factor } })
    }
    parses.push({ Parse: { text: `-${n}${unit}`, expected: -(n * factor) } })
  }
  parses.push({ Parse: { text: `1.5${unit}`, expected: 1.5 * factor } })
}
for (const n of NUMBERS) parses.push({ Parse: { text: `${n}`, expected: n } })
for (const text of ["abc", "1x", "d", " 1d", "1d ", "1 d2", "1.2.3s"]) parses.push({ Parse: { text, expected: null } })

// A whole number of a unit, below the next unit up, formats back to exactly the same string.
const roundTrips: Action[] = []
for (const [unit, name, max] of [
  ["d", "day", 6],
  ["h", "hour", 23],
  ["m", "minute", 59],
  ["s", "second", 59],
] as const) {
  for (let k = 1; k <= max; k++) roundTrips.push({ RoundTrip: { text: `${k}${unit}`, long: `${k} ${name}${k > 1 ? "s" : ""}` } })
}

// The host wraps the real library; it holds no expectations of its own.
const msHost = host<App, Action, Reply, App>({
  open: () => ({ replies: [] }),
  act(app, action) {
    const reply: Reply =
      "Parse" in action
        ? (() => {
            const value = ms(action.Parse.text as never)
            return { value: Number.isNaN(value) ? null : value }
          })()
        : (() => {
            const value = ms(action.RoundTrip.text as never)
            return { short: ms(value), long: ms(value, { long: true }) }
          })()
    app.replies.push(reply)
    return reply
  },
  observe: (app) => ({ replies: app.replies.map((reply) => ({ ...reply })) }),
})

export default test<Action, Model>({
  id: "ms",
  description: "ms() parses every unit spelling to its milliseconds and round-trips whole units",
  maxSteps: 40,
  hosts: { ms: msHost },
  state: () => ({ expectations: [] }),
  choices: () => [...parses, ...roundTrips].map((action) => choice(action)),
  act(w, action) {
    w.hosts.ms.send(action)
    w.state.expectations.push(
      "Parse" in action ? { value: action.Parse.expected } : { short: action.RoundTrip.text, long: action.RoundTrip.long },
    )
  },
  check(w) {
    w.apps.ms.replies.forEach((reply, i) => {
      const expected = w.state.expectations[i]
      for (const key of ["value", "short", "long"] as const) {
        if (key in expected) expect(reply[key], `reply ${i} ${key}`).toEqual(expected[key])
      }
    })
  },
})
