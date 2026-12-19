import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { choice, expect, host, test } from "@anomaly/tear/mbt"
import { runStrobeBench } from "../src/strobe"
import { runTear } from "../src/tear"

type Action = { Run: { tool: "tear" | "strobe" } }
type Reply = { tool: "tear" | "strobe"; status: string; detail: string | undefined; file: string; mode?: string }
type App = { root: string; replies: Reply[] }
type Snap = { count: number }

const errorsHost = host<App, Action, Reply, Snap>({
  open: () => {
    const root = mkdtempSync(join(tmpdir(), "proofkit-tool-errors-"))
    return { root, replies: [] }
  },
  async act(app, action) {
    const savedExecPath = process.execPath
    const savedPath = process.env.PATH
    let reply: Reply
    try {
      // Inside the OpenCode server process.execPath is the compiled OpenCode binary, not Bun.
      process.execPath = "/home/ubuntu/.opencode/bin/opencode"
      process.env.PATH = ""
      if (action.Run.tool === "tear") {
        const result = await runTear({ directory: app.root, file: join(app.root, "missing.tear.ts") })
        reply = { tool: "tear", status: result.status, detail: result.detail, file: result.file }
      } else {
        const result = await runStrobeBench({ directory: app.root, file: join(app.root, "missing.bench.ts") })
        reply = {
          tool: "strobe",
          status: result.status,
          detail: result.detail,
          file: result.file,
          mode: result.mode,
        }
      }
    } finally {
      process.execPath = savedExecPath
      process.env.PATH = savedPath
    }
    app.replies.push(reply)
    return reply
  },
  observe: (app) => ({ count: app.replies.length }),
  close(app) {
    rmSync(app.root, { recursive: true, force: true })
  },
})

export default test<Action, { calls: number }, { errors: typeof errorsHost }>({
  id: "proofkit-tool-errors",
  description: "When Bun is unavailable, tear and strobe return an error result with an actionable message instead of throwing",
  maxSteps: 4,
  hosts: { errors: errorsHost },
  state: () => ({ calls: 0 }),
  choices: () => [choice<Action>({ Run: { tool: "tear" } }), choice<Action>({ Run: { tool: "strobe" } })],
  act(w, action) {
    w.state.calls += 1
    w.hosts.errors.send(action)
  },
  check(w) {
    w.apps.errors.replies.forEach((reply) => {
      expect(reply.status, `${reply.tool}: error status`).toEqual("error")
      expect(reply.detail?.includes("Bun was not found on PATH"), `${reply.tool}: actionable detail`).toEqual(true)
      expect(reply.detail?.startsWith(`could not start ${reply.tool}:`), `${reply.tool}: detail prefix`).toEqual(true)
      expect(reply.file, `${reply.tool}: file`).toEqual(reply.tool === "tear" ? "missing.tear.ts" : "missing.bench.ts")
      if (reply.tool === "strobe") expect(reply.mode, "strobe: mode").toEqual("aa")
    })
  },
})
