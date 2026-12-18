import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { choice, expect, host, test } from "@anomaly/tear/mbt"
import localPlugin from "../.opencode/plugins/proofkit/server"
import plugin from "../src/plugin"

type ToolDef = { name: string; description: string; input: unknown }
type CommandDef = {
  name: string
  description?: string
  execute: (input: { sessionID: string; prompt: { text: string }; delivery: "steer" | "queue" }) => Promise<void>
}
type PromptInput = { sessionID?: string; delivery?: string; text?: string; [key: string]: unknown }

type Action = { Setup: {} } | { Command: {} }
type Reply =
  | {
      kind: "setup"
      id: string
      wrapperSame: boolean
      toolNames: string[]
      commandNames: string[]
      commandDescription: string | undefined
    }
  | { kind: "command"; prompt: PromptInput; cardExists: boolean; jsonExists: boolean; cardText: string }
type App = { root: string; tools: ToolDef[]; commands: CommandDef[]; prompts: PromptInput[]; replies: Reply[] }
type Snap = { count: number }

const pluginHost = host<App, Action, Reply, Snap>({
  async open() {
    const root = mkdtempSync(join(tmpdir(), "proofkit-plugin-"))
    const app: App = { root, tools: [], commands: [], prompts: [], replies: [] }
    const ctx = {
      location: { directory: root },
      tool: {
        transform: async (callback: (editor: { add: (tool: ToolDef) => void }) => void) => {
          callback({ add: (tool) => app.tools.push(tool) })
          return { dispose: async () => {} }
        },
      },
      command: {
        transform: async (callback: (editor: { add: (command: CommandDef) => void }) => void) => {
          callback({ add: (command) => app.commands.push(command) })
          return { dispose: async () => {} }
        },
      },
      session: {
        prompt: async (input: PromptInput) => {
          app.prompts.push(input)
          return {}
        },
      },
    }
    await plugin.setup(ctx as never)
    return app
  },
  async act(app, action) {
    let reply: Reply
    if ("Setup" in action) {
      reply = {
        kind: "setup",
        id: plugin.id,
        wrapperSame: localPlugin === plugin,
        toolNames: app.tools.map((tool) => tool.name),
        commandNames: app.commands.map((command) => command.name),
        commandDescription: app.commands[0]?.description,
      }
    } else {
      const command = app.commands[0]
      if (!command) throw new Error("proof command was not registered")
      await command.execute({ sessionID: "s1", prompt: { text: "/proof" }, delivery: "steer" })
      const card = join(app.root, "PROOF.md")
      const json = join(app.root, "proof.json")
      reply = {
        kind: "command",
        prompt: app.prompts.at(-1) ?? {},
        cardExists: existsSync(card),
        jsonExists: existsSync(json),
        cardText: existsSync(card) ? readFileSync(card, "utf8") : "",
      }
    }
    app.replies.push(reply)
    return reply
  },
  observe: (app) => ({ count: app.replies.length }),
  close(app) {
    rmSync(app.root, { recursive: true, force: true })
  },
})

export default test<Action, { calls: number }, { plugin: typeof pluginHost }>({
  id: "proofkit-plugin-entry",
  description: "The canonical plugin entry and local wrapper register the proof command and three tools and write the card",
  maxSteps: 6,
  hosts: { plugin: pluginHost },
  state: () => ({ calls: 0 }),
  choices: () => [choice<Action>({ Setup: {} }), choice<Action>({ Command: {} })],
  act(w, action) {
    w.state.calls += 1
    w.hosts.plugin.send(action)
  },
  check(w) {
    w.apps.plugin.replies.forEach((reply) => {
      if (reply.kind === "setup") {
        expect(reply.id, "plugin id").toEqual("proofkit")
        expect(reply.wrapperSame, "local wrapper exports the same plugin").toEqual(true)
        expect(reply.toolNames, "registered tools").toEqual(["proofkit_proof", "proofkit_tear", "proofkit_strobe"])
        expect(reply.commandNames, "registered commands").toEqual(["proof"])
        expect(reply.commandDescription, "proof command description").toEqual(
          "Run the model tests and the perf comparison, write PROOF.md, and report the verdict",
        )
      } else {
        expect(reply.prompt.sessionID, "prompt session").toEqual("s1")
        expect(reply.prompt.delivery, "prompt delivery").toEqual("steer")
        const text = String(reply.prompt.text ?? "")
        expect(text.startsWith("/proof\n\nUNPROVEN: Nothing was checked:"), "prompt starts with verdict").toEqual(true)
        expect(text.includes("this project has no tear tests and this project has no strobe bench"), "prompt summary").toEqual(true)
        expect(text.includes("The proof card is at "), "prompt names card path").toEqual(true)
        expect(
          text.includes("- UNPROVEN: nothing was checked. Report that; add no tests or benches unless asked."),
          "prompt gives UNPROVEN guidance",
        ).toEqual(true)
        expect(reply.cardExists, "PROOF.md written").toEqual(true)
        expect(reply.jsonExists, "proof.json written").toEqual(true)
        expect(reply.cardText.startsWith("# Proof card\n\n**UNPROVEN.**"), "card says UNPROVEN").toEqual(true)
      }
    })
  },
})
