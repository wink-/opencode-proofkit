// Runs the whole loop once inside an embedded opencode host, on a real model: the plugin registers,
// /proof runs and writes its card, and the agent answers from the card.
// Usage: PROOFKIT_IMPORT=opencode,zai-coding-plan PROOFKIT_MODEL=zai-coding-plan/glm-5.4 [PROOFKIT_AGENT=build] bun src/host-check.ts [directory]
//   The directory defaults to spikes/repos/camelcase; without PROOFKIT_MODEL the session's default model is used.
import { existsSync, readFileSync, rmSync } from "node:fs"
import { resolve } from "node:path"
import { OpenCode } from "@opencode/sdk"
import proofkit from "../.opencode/plugins/proofkit/server"
import { importCliCredentials } from "./credentials"
import { executionDone, quiet, sleep, waitForModel, withTimeout } from "./host"

const directory = resolve(process.argv[2] ?? "spikes/repos/camelcase")
const model = (process.env.PROOFKIT_MODEL ?? "").split("/").filter(Boolean)
const selected = model.length === 2 ? { providerID: model[0], id: model[1] } : undefined
const imports = (process.env.PROOFKIT_IMPORT ?? "").split(",").filter(Boolean)
const card = resolve(directory, "PROOF.md")
const started = Date.now()
// A card from an earlier run would make the check pass without the command doing anything.
for (const file of [card, resolve(directory, "proof.json")]) if (existsSync(file)) rmSync(file)

const opencode = await OpenCode.create({
  plugins: [proofkit],
  log: {
    level: "warn",
    emit: (entry) => {
      if (!/drain|mcp/i.test(entry.message)) console.error("[opencode]", entry.message)
    },
  },
})
try {
  if (imports.length) await importCliCredentials(opencode.credential.create, imports)
  await waitForModel(opencode, directory, selected)

  // The session's agent decides who may fix a failure: the default "interpreter" cannot edit files
  // and must delegate, while "build" can. PROOFKIT_AGENT picks it (default: build).
  const session = await opencode.sessions.create({ location: { directory }, agent: process.env.PROOFKIT_AGENT ?? "build", ...(selected ? { model: selected } : {}) })
  // Plugins initialize when a session first acquires its capabilities. Reading the session's pending
  // permissions does that without spending a model turn.
  await opencode.permission.list({ sessionID: session.id })
  let registered = false
  for (const deadline = Date.now() + 30_000; !registered && Date.now() < deadline; await sleep(500)) {
    registered = (await opencode.command.list({ location: { directory } })).data.some((command) => command.name === "proof")
  }
  console.log(`/proof registered: ${registered}`)

  const watcher = quiet(opencode)
  const done = executionDone(opencode, session.id)
  await opencode.sessions.command({ sessionID: session.id, name: "proof", text: "/proof" })
  const outcome = await withTimeout(done.outcome, Number(process.env.PROOFKIT_TIMEOUT_MS ?? 540_000), "the agent's answer")
  done.stop()
  // The agent may have delegated work to subagents; wait for those too before judging the result.
  await sleep(1500)
  await withTimeout(watcher.quiet, Number(process.env.PROOFKIT_TIMEOUT_MS ?? 540_000), "subagents to finish")
  watcher.stop()

  const sessions = (await opencode.sessions.list({})).data
  console.log(`card written: ${existsSync(card)} | the agent's run: ${outcome} | ${((Date.now() - started) / 1000).toFixed(1)} s | sessions: ${sessions.length}`)
  if (existsSync(card)) console.log("card says:", readFileSync(card, "utf8").split("\n").slice(2, 4).join(" ").trim())
  const info = await opencode.sessions.get({ sessionID: session.id })
  console.log(`session tokens: ${JSON.stringify(info.tokens)} | cost: ${JSON.stringify(info.cost)}`)
  // Every session in the tree: the tools it called, its final text, and anything still awaiting an answer.
  for (const entry of [session, ...sessions.filter((other) => other.id !== session.id)]) {
    const steps = (await opencode.sessions.context({ sessionID: entry.id })).filter((message) => message.type === "assistant")
    const tools = steps.flatMap((step) => step.content.flatMap((part) => (part.type === "tool" ? [String(part.name)] : [])))
    const finalText = steps.flatMap((step) => step.content.flatMap((part) => (part.type === "text" ? [part.text] : []))).at(-1)
    const pending = await opencode.permission.list({ sessionID: entry.id })
    console.log(
      `${entry.id === session.id ? "session" : `subagent ${entry.id.slice(0, 10)}`} (${entry.agent ?? "?"}, outcome ${entry.outcome ?? "none"}, ${steps.length} steps, ${tools.length ? `tools ${tools.join(", ")}` : "no tools"}): ${JSON.stringify((finalText ?? "(no text)").slice(0, 900))}`,
    )
    if (pending.length) console.log(`  waiting on ${pending.length} permission answer(s): ${JSON.stringify(pending[0]).slice(0, 500)}`)
  }
} finally {
  await opencode.close()
}
