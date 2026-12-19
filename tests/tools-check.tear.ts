import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { choice, expect, host, test } from "@anomaly/tear/mbt"
import { toolsCheck } from "../src/tools-check"

type Case = "clean" | "refused-ignore-line" | "missing-directory"
type Action = { Run: { case: Case } }
type Reply = {
  case: Case
  code: number | null
  out: string[]
  err: string[]
  cardExists: boolean
  threw: string | null
}
type App = { replies: Reply[] }
type Snap = { count: number }

const cases: Record<Case, { ignore: string | null; missing: boolean }> = {
  "clean": { ignore: null, missing: false },
  "refused-ignore-line": { ignore: "!keep-me\n", missing: false },
  "missing-directory": { ignore: null, missing: true },
}

// Each call gets a directory of its own, so that "no card" is about that call.
const checkHost = host<App, Action, Reply, Snap>({
  open: () => ({ replies: [] }),
  async act(app, action) {
    const scenario = cases[action.Run.case]
    const root = mkdtempSync(join(tmpdir(), "proofkit-tools-check-"))
    try {
      if (scenario.ignore !== null) writeFileSync(join(root, ".proofkitignore"), scenario.ignore)
      const out: string[] = []
      const err: string[] = []
      let code: number | null = null
      let threw: string | null = null
      try {
        code = await toolsCheck(scenario.missing ? join(root, "missing") : root, {
          log: (line) => out.push(line),
          error: (line) => err.push(line),
        })
      } catch (error) {
        threw = error instanceof Error ? error.message : String(error)
      }
      const reply: Reply = { case: action.Run.case, code, out, err, cardExists: existsSync(join(root, "PROOF.md")), threw }
      app.replies.push(reply)
      return reply
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  },
  observe: (app) => ({ count: app.replies.length }),
})

export default test<Action, { calls: number }, { check: typeof checkHost }>({
  id: "proofkit-tools-check",
  description:
    "The tools-check script runs the tools against a directory and exits 0; when a proof cannot run it prints the tool's one sentence, writes no card, and exits 1",
  maxSteps: 4,
  hosts: { check: checkHost },
  state: () => ({ calls: 0 }),
  choices: () => [
    choice<Action>({ Run: { case: "clean" } }),
    choice<Action>({ Run: { case: "refused-ignore-line" } }),
    choice<Action>({ Run: { case: "missing-directory" } }),
  ],
  act(w, action) {
    w.state.calls += 1
    w.hosts.check.send(action)
  },
  check(w) {
    w.apps.check.replies.forEach((reply) => {
      const name = reply.case
      expect(reply.threw, `${name}: the script does not throw`).toEqual(null)
      for (const line of [...reply.out, ...reply.err]) {
        expect(/^\s+at /.test(line), `${name}: no stack frame is printed`).toEqual(false)
      }
      if (name === "clean") {
        expect(reply.code, `${name}: exit code`).toEqual(0)
        expect(reply.err, `${name}: nothing on stderr`).toEqual([])
        expect(reply.out.length, `${name}: the proof line and the card's head`).toEqual(2)
        expect(/^proofkit_proof   -> \d+\.\d s, PROOF\.md written: true$/.test(reply.out[0] ?? ""), `${name}: the proof line`).toEqual(true)
        expect((reply.out[1] ?? "").startsWith("# Proof card\n**UNPROVEN.** Nothing was checked:"), `${name}: the card's verdict`).toEqual(true)
        expect(reply.cardExists, `${name}: PROOF.md on disk`).toEqual(true)
      } else {
        const reason =
          name === "refused-ignore-line"
            ? ".proofkitignore line 1: `!` negation is not supported: list what to leave out, not what to keep"
            : "ENOENT: no such file or directory, scandir 'DIR'"
        const expected = `The proof could not run: ${reason}. No verdict was reached, no proof card was written and nothing was checked. This is a fault in the setup, not a failing check: fix what the message names, then run the proof again.`
        const actual = reply.err[0] ?? ""
        // The missing directory's message carries the temporary directory's name.
        expect(actual.replace(/scandir '[^']*\/missing'/, "scandir 'DIR'") === expected, `${name}: the tool's one sentence on stderr`).toEqual(true)
        expect(reply.code, `${name}: exit code`).toEqual(1)
        expect(reply.out, `${name}: nothing on stdout`).toEqual([])
        expect(reply.err.length, `${name}: one line on stderr`).toEqual(1)
        expect(reply.cardExists, `${name}: no card`).toEqual(false)
      }
    })
  },
})
