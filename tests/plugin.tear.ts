import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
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

type Action = { Setup: {} } | { Command: {} } | { Manifest: {} }
type Reply =
  | {
      kind: "setup"
      id: string
      wrapperSame: boolean
      toolNames: string[]
      commandNames: string[]
      commandDescription: string | undefined
    }
  | {
      kind: "command"
      prompt: PromptInput
      cardPath: string
      cardExists: boolean
      jsonExists: boolean
      locationCardExists: boolean
      sessionLookups: string[]
      cardText: string
    }
  | {
      kind: "manifest"
      name: string
      version: string
      exports: Record<string, string>
      files: string[]
      dependencies: Record<string, string>
      private: boolean | undefined
    }
type App = {
  root: string
  sessionRoot: string
  tools: ToolDef[]
  commands: CommandDef[]
  prompts: PromptInput[]
  sessionLookups: string[]
  replies: Reply[]
}
type Snap = { count: number }

const pluginHost = host<App, Action, Reply, Snap>({
  async open() {
    const root = mkdtempSync(join(tmpdir(), "proofkit-plugin-"))
    const sessionRoot = mkdtempSync(join(tmpdir(), "proofkit-plugin-session-"))
    const app: App = { root, sessionRoot, tools: [], commands: [], prompts: [], sessionLookups: [], replies: [] }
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
        get: async (input: { sessionID: string }) => {
          app.sessionLookups.push(input.sessionID)
          return { location: { directory: sessionRoot } }
        },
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
    } else if ("Manifest" in action) {
      const manifest = JSON.parse(readFileSync(fileURLToPath(new URL("../package.json", import.meta.url)), "utf8")) as {
        name: string
        version: string
        exports: Record<string, string>
        files: string[]
        dependencies: Record<string, string>
        private?: boolean
      }
      reply = {
        kind: "manifest",
        name: manifest.name,
        version: manifest.version,
        exports: manifest.exports,
        files: manifest.files,
        dependencies: manifest.dependencies,
        private: manifest.private,
      }
    } else {
      const command = app.commands[0]
      if (!command) throw new Error("proof command was not registered")
      await command.execute({ sessionID: "s1", prompt: { text: "/proof" }, delivery: "steer" })
      const card = join(app.sessionRoot, "PROOF.md")
      const json = join(app.sessionRoot, "proof.json")
      reply = {
        kind: "command",
        prompt: app.prompts.at(-1) ?? {},
        cardPath: card,
        cardExists: existsSync(card),
        jsonExists: existsSync(json),
        locationCardExists: existsSync(join(app.root, "PROOF.md")),
        sessionLookups: app.sessionLookups,
        cardText: existsSync(card) ? readFileSync(card, "utf8") : "",
      }
    }
    app.replies.push(reply)
    return reply
  },
  observe: (app) => ({ count: app.replies.length }),
  close(app) {
    rmSync(app.root, { recursive: true, force: true })
    rmSync(app.sessionRoot, { recursive: true, force: true })
  },
})

export default test<Action, { calls: number }, { plugin: typeof pluginHost }>({
  id: "proofkit-plugin-entry",
  description: "The canonical plugin entry and local wrapper register the proof command and three tools and write the card",
  maxSteps: 6,
  hosts: { plugin: pluginHost },
  state: () => ({ calls: 0 }),
  choices: () => [choice<Action>({ Setup: {} }), choice<Action>({ Command: {} }), choice<Action>({ Manifest: {} })],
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
      } else if (reply.kind === "manifest") {
        expect(reply.name, "package name").toEqual("proofkit")
        expect(reply.version, "package version").toEqual("0.1.3")
        expect(Object.keys(reply.exports).sort(), "package exports").toEqual([".", "./server"])
        expect(reply.exports["."], "root export").toEqual("./src/plugin.ts")
        expect(reply.exports["./server"], "server export").toEqual("./src/plugin.ts")
        expect(reply.files.includes("src"), "runtime files include src").toEqual(true)
        expect(reply.private, "package is publishable").toEqual(undefined)
        expect(reply.dependencies["@opencode/plugin"], "plugin dependency").toEqual("2.6.4")
        expect(reply.dependencies["@opencode/schema"], "schema dependency").toEqual("2.6.4")
        expect(reply.dependencies["@opencode/sdk"], "sdk dependency").toEqual("2.6.4")
      } else {
        expect(reply.sessionLookups.at(-1), "command reads the session").toEqual("s1")
        expect(reply.prompt.sessionID, "prompt session").toEqual("s1")
        expect(reply.prompt.delivery, "prompt delivery").toEqual("steer")
        const text = String(reply.prompt.text ?? "")
        expect(text.startsWith("/proof\n\nUNPROVEN: Nothing was checked:"), "prompt starts with verdict").toEqual(true)
        expect(text.includes("this project has no tear tests and this project has no strobe bench"), "prompt summary").toEqual(true)
        expect(text.includes(`The proof card is at ${reply.cardPath}`), "prompt names session card path").toEqual(true)
        expect(
          text.includes("- UNPROVEN: nothing was checked. Report that; add no tests or benches unless asked."),
          "prompt gives UNPROVEN guidance",
        ).toEqual(true)
        expect(reply.cardExists, "PROOF.md written in session directory").toEqual(true)
        expect(reply.jsonExists, "proof.json written in session directory").toEqual(true)
        expect(reply.locationCardExists, "plugin location is not used for the card").toEqual(false)
        expect(reply.cardText.startsWith("# Proof card\n\n**UNPROVEN.**"), "card says UNPROVEN").toEqual(true)
      }
    })
  },
})
