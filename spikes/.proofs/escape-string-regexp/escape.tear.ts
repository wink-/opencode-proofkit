import { choice, expect, host, test } from "@anomaly/tear/mbt"
import escapeStringRegexp from "./index.js"

type Action =
  | { MatchesItself: { text: string; unicode: boolean } }
  | { RejectsOther: { pattern: string; text: string; unicode: boolean } }
  | { Plain: { text: string } }
  | { RejectsType: {} }
type Reply = { result?: boolean; text?: string }
type App = { replies: Reply[] }
type Model = { actions: Action[] }

// Strings that exercise every character with a special meaning, in and outside character classes.
const SPECIAL = [
  "a.b",
  "a|b",
  "a\\b",
  "a{2}",
  "a(b)",
  "a[ab]",
  "a^b",
  "a$b",
  "a+b",
  "a*b",
  "a?b",
  "a.b*c",
  "(a)",
  "[",
  "]",
  "{}",
  "||",
  "..",
  "\\\\",
  "^$",
  "a-b",
  "-",
  "a-b.c",
  "\\d",
  "x{1,2}",
  "π.ω",
  "😀.😀",
  "[a-z]+\\s",
  "a\\x2db",
]

const escapeHost = host<App, Action, Reply, App>({
  open: () => ({ replies: [] }),
  act(app, action) {
    const reply: Reply =
      "MatchesItself" in action
        ? { result: new RegExp(`^${escapeStringRegexp(action.MatchesItself.text)}$`, action.MatchesItself.unicode ? "u" : "").test(action.MatchesItself.text) }
        : "RejectsOther" in action
          ? { result: !new RegExp(`^${escapeStringRegexp(action.RejectsOther.pattern)}$`, action.RejectsOther.unicode ? "u" : "").test(action.RejectsOther.text) }
          : "Plain" in action
            ? { text: escapeStringRegexp(action.Plain.text) }
            : (() => {
                try {
                  escapeStringRegexp(123 as never)
                  return { result: false }
                } catch (error) {
                  return { result: error instanceof TypeError }
                }
              })()
    app.replies.push(reply)
    return reply
  },
  observe: (app) => ({ replies: app.replies.map((reply) => ({ ...reply })) }),
})

export default test<Action, Model>({
  id: "escape-string-regexp",
  description: "An escaped string, used as a pattern, matches itself exactly, nothing else, and is unchanged when plain",
  maxSteps: 30,
  hosts: { escape: escapeHost },
  state: () => ({ actions: [] }),
  choices: () => [
    ...SPECIAL.flatMap((text) => [
      choice<Action>({ MatchesItself: { text, unicode: false } }),
      choice<Action>({ MatchesItself: { text, unicode: true } }),
    ]),
    ...[
      ["a.b", "axb"],
      ["a.b", "a\\.b"],
      ["a-b", "a\\x2db"],
      ["[ab]", "ab"],
      ["a|b", "a"],
      ["^$", "^$."],
      ["a^b", "ab"],
      ["x{1,2}", "xx"],
      ["\\d", "1"],
    ].flatMap(([pattern, text]) => [
      choice<Action>({ RejectsOther: { pattern: pattern ?? "", text: text ?? "", unicode: false } }),
      choice<Action>({ RejectsOther: { pattern: pattern ?? "", text: text ?? "", unicode: true } }),
    ]),
    ...["abc", "", "a b", "héllo π", "123", "a/b"].map((text) => choice<Action>({ Plain: { text } })),
    choice<Action>({ RejectsType: {} }),
  ],
  act(w, action) {
    w.hosts.escape.send(action)
    w.state.actions.push(action)
  },
  check(w) {
    w.apps.escape.replies.forEach((reply, i) => {
      const action = w.state.actions[i]
      if ("MatchesItself" in action) expect(reply.result, `escaped ${JSON.stringify(action.MatchesItself.text)} matches itself`).toEqual(true)
      if ("RejectsOther" in action) {
        expect(reply.result, `escaped ${JSON.stringify(action.RejectsOther.pattern)} rejects ${JSON.stringify(action.RejectsOther.text)}`).toEqual(true)
      }
      if ("Plain" in action) expect(reply.text, `plain ${JSON.stringify(action.Plain.text)} unchanged`).toEqual(action.Plain.text)
      if ("RejectsType" in action) expect(reply.result, "non-string input rejected with a TypeError").toEqual(true)
    })
  },
})
