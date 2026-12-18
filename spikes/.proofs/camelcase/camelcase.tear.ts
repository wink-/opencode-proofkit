import { choice, expect, host, test } from "@anomaly/tear/mbt"
import camelCase from "./index.js"

type Action =
  | { Shape: { text: string } }
  | { Same: { left: string | string[]; right: string | string[] } }
  | { Empty: { text: string } }
  | { RejectsType: { value: number } }
type Reply = { outputs?: string[]; threw?: boolean }
type App = { replies: Reply[] }
type Model = { actions: Action[] }

const SEPARATORS = [" ", "-", "_", ".", "  ", "--", " _ "]
const texts: string[] = []
for (const separator of SEPARATORS) {
  for (const [first, second] of [["foo", "bar"], ["FOO", "BAR"], ["Foo", "Bar"], ["user", "ids"], ["x1", "y2"], ["ÄBc", "Déf"]]) {
    texts.push(first + separator + second)
  }
}
texts.push("fooBar", "fooBAR", "fooBAr", "--foo.bar", "_foo_", "$foo", "1foo", "foo 2 bar", "a-b-c", "foo1bar", "  spaced  ", "Pi", "π", "用户Id", "a.b_c-d e")

// The host wraps the real library and records what it returned. It asserts nothing itself.
const camelcaseHost = host<App, Action, Reply, App>({
  open: () => ({ replies: [] }),
  act(app, action) {
    const reply: Reply =
      "Shape" in action
        ? { outputs: [camelCase(action.Shape.text)] }
        : "Same" in action
          ? { outputs: [camelCase(action.Same.left), camelCase(action.Same.right)] }
          : "Empty" in action
              ? { outputs: [camelCase(action.Empty.text)] }
              : (() => {
                  try {
                    camelCase(action.RejectsType.value as never)
                    return { threw: false }
                  } catch (error) {
                    return { threw: error instanceof TypeError }
                  }
                })()
    app.replies.push(reply)
    return reply
  },
  observe: (app) => ({ replies: app.replies.map((reply) => ({ ...reply })) }),
})

export default test<Action, Model>({
  id: "camelcase",
  description:
    "camelCase() returns a separator-free identifier that starts uncapitalized, and treats every separator alike",
  maxSteps: 30,
  hosts: { camelcase: camelcaseHost },
  state: () => ({ actions: [] }),
  choices: () => [
    ...texts.map((text) => choice<Action>({ Shape: { text } })),
    // The same words with any separator, any uniform casing, or as an array, give one identifier.
    ...SEPARATORS.map((separator) => choice<Action>({ Same: { left: "foo bar", right: `foo${separator}bar` } })),
    choice<Action>({ Same: { left: "foo bar", right: ["foo", "bar"] } }),
    choice<Action>({ Same: { left: "foo bar", right: "FOO BAR" } }),
    choice<Action>({ Same: { left: "foo bar", right: "Foo Bar" } }),
    choice<Action>({ Same: { left: "foo-bar-baz", right: ["foo", "bar", "baz"] } }),
    choice<Action>({ Same: { left: "foo-bar-baz", right: "foo_bar.baz" } }),
    // A leading _ or $ is kept on purpose, so only the other separators vanish when nothing follows them.
    ...["", " ", "   ", "-", ".", "-.", " .- "].map((text) => choice<Action>({ Empty: { text } })),
    choice<Action>({ RejectsType: { value: 123 } }),
  ],
  act(w, action) {
    w.hosts.camelcase.send(action)
    w.state.actions.push(action)
  },
  check(w) {
    w.apps.camelcase.replies.forEach((reply, i) => {
      const action = w.state.actions[i]
      const [first, second] = reply.outputs ?? []
      if ("Shape" in action) {
        // A leading run of _ or $ is kept; after it, no separator survives and nothing is capitalized.
        const body = (first ?? "").replace(/^[$_]+/, "")
        expect(!/[ \-._]/.test(body), `separator left in ${JSON.stringify(first)}`).toEqual(true)
        expect(/\p{Uppercase_Letter}/u.test(Array.from(body)[0] ?? ""), `leading capital in ${JSON.stringify(first)}`).toEqual(false)
      }
      if ("Same" in action) expect(second, `agrees with ${JSON.stringify(first)}`).toEqual(first)
      if ("Empty" in action) expect(first, "result for empty input").toEqual("")
      if ("RejectsType" in action) expect(reply.threw, "non-string input rejected with a TypeError").toEqual(true)
    })
  },
})
