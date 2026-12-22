import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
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

type Action = { Setup: {} } | { Command: {} } | { Fault: {} } | { ReportNotWritten: {} } | { Manifest: {} }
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
      kind: "fault"
      prompt: PromptInput
      promptCount: number
      threw: string | null
      cardExists: boolean
      jsonExists: boolean
    }
  | {
      kind: "report-not-written"
      prompt: PromptInput
      promptCount: number
      threw: string | null
      cardExists: boolean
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
    } else if ("Fault" in action) {
      const command = app.commands[0]
      if (!command) throw new Error("proof command was not registered")
      // A `.proofkitignore` line that is refused stops the proof before anything runs. Whatever an earlier
      // action wrote is cleared first, so that "no card" is about this run.
      const ignore = join(app.sessionRoot, ".proofkitignore")
      rmSync(join(app.sessionRoot, "PROOF.md"), { force: true })
      rmSync(join(app.sessionRoot, "proof.json"), { force: true })
      writeFileSync(ignore, "# what to leave out\n!keep-me\n")
      const before = app.prompts.length
      let threw: string | null = null
      try {
        await command.execute({ sessionID: "s1", prompt: { text: "/proof" }, delivery: "steer" })
      } catch (error) {
        threw = error instanceof Error ? error.message : String(error)
      } finally {
        rmSync(ignore, { force: true })
      }
      reply = {
        kind: "fault",
        prompt: app.prompts.at(-1) ?? {},
        promptCount: app.prompts.length - before,
        threw,
        cardExists: existsSync(join(app.sessionRoot, "PROOF.md")),
        jsonExists: existsSync(join(app.sessionRoot, "proof.json")),
      }
    } else if ("ReportNotWritten" in action) {
      const command = app.commands[0]
      if (!command) throw new Error("proof command was not registered")
      // The card is written before the report. A directory where the report goes leaves the card on disk and
      // no report, and the session is told that, as it is. Whatever an earlier action wrote is cleared first.
      const card = join(app.sessionRoot, "PROOF.md")
      const json = join(app.sessionRoot, "proof.json")
      rmSync(card, { force: true })
      rmSync(json, { recursive: true, force: true })
      mkdirSync(json)
      const before = app.prompts.length
      let threw: string | null = null
      try {
        await command.execute({ sessionID: "s1", prompt: { text: "/proof" }, delivery: "steer" })
      } catch (error) {
        threw = error instanceof Error ? error.message : String(error)
      } finally {
        rmSync(json, { recursive: true, force: true })
      }
      reply = {
        kind: "report-not-written",
        prompt: app.prompts.at(-1) ?? {},
        promptCount: app.prompts.length - before,
        threw,
        cardExists: existsSync(card),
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
  description:
    "The canonical plugin entry and local wrapper register the proof command and three tools and write the card; a refused .proofkitignore line is told to the session once, with no card and no verdict; a report that could not be written is told as it is, with the card it left",
  maxSteps: 9,
  hosts: { plugin: pluginHost },
  state: () => ({ calls: 0 }),
  choices: () => [
    choice<Action>({ Setup: {} }),
    choice<Action>({ Command: {} }),
    choice<Action>({ Fault: {} }),
    choice<Action>({ ReportNotWritten: {} }),
    choice<Action>({ Manifest: {} }),
  ],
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
      } else if (reply.kind === "fault") {
        expect(reply.threw, "a setup fault does not fail the command").toEqual(null)
        expect(reply.promptCount, "the session is told once").toEqual(1)
        expect(reply.prompt.sessionID, "prompt session").toEqual("s1")
        expect(reply.prompt.delivery, "prompt delivery").toEqual("steer")
        const text = String(reply.prompt.text ?? "")
        expect(
          text.startsWith("/proof\n\nThe proof could not run: .proofkitignore line 2: `!` negation is not supported: list what to leave out, not what to keep."),
          "prompt names the fault, the file and the line",
        ).toEqual(true)
        expect(text.includes("No verdict was reached, no proof card was written and nothing was checked."), "prompt says there is no verdict and no card").toEqual(true)
        expect(
          text.includes("This is a fault in the setup, not a failing check: fix what the message names, then run the proof again."),
          "prompt says what to do",
        ).toEqual(true)
        for (const verdict of ["FAILED", "PASSED", "PARTIAL", "INCONCLUSIVE", "UNPROVEN"])
          expect(text.includes(verdict), `prompt claims no verdict (${verdict})`).toEqual(false)
        expect(text.includes("fix the failing check"), "prompt does not send the agent after a failing check").toEqual(false)
        expect(text.includes("The proof card is at"), "prompt does not point at a card").toEqual(false)
        expect(reply.cardExists, "no PROOF.md").toEqual(false)
        expect(reply.jsonExists, "no proof.json").toEqual(false)
      } else if (reply.kind === "report-not-written") {
        expect(reply.threw, "a write that failed does not fail the command").toEqual(null)
        expect(reply.promptCount, "the session is told once").toEqual(1)
        const text = String(reply.prompt.text ?? "")
        expect(text.startsWith("/proof\n\nUNPROVEN: Nothing was checked:"), "prompt starts with the verdict").toEqual(true)
        expect(text.includes("The proof ran, but its files could not be written: "), "prompt says the files could not be written").toEqual(true)
        expect(
          text.includes("The verdict above is the run's; PROOF.md is on disk with this run's card; proof.json could not be written."),
          "prompt says what is on disk, as it is",
        ).toEqual(true)
        expect(text.includes("are not on disk") || text.includes("no card is on disk"), "prompt does not claim the card is absent").toEqual(false)
        expect(reply.cardExists, "the card is on disk").toEqual(true)
      } else if (reply.kind === "manifest") {
        expect(reply.name, "package name").toEqual("proofkit")
        expect(reply.version, "package version").toEqual("0.1.8")
        expect(Object.keys(reply.exports).sort(), "package exports").toEqual([".", "./server"])
        expect(reply.exports["."], "root export").toEqual("./src/plugin.ts")
        expect(reply.exports["./server"], "server export").toEqual("./src/plugin.ts")
        expect(reply.files.includes("src"), "runtime files include src").toEqual(true)
        expect(reply.private, "package is publishable").toEqual(undefined)
        expect(reply.dependencies["@opencode/plugin"], "plugin dependency").toEqual("2.6.5")
        expect(reply.dependencies["@opencode/schema"], "schema dependency").toEqual("2.6.5")
        expect(reply.dependencies["@opencode/sdk"], "sdk dependency").toEqual("2.6.5")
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
