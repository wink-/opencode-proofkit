// Watches the event stream of one headless prompt: which events fire, and when the reply exists.
// Usage: PROOFKIT_IMPORT=opencode,zai-coding-plan PROOFKIT_MODEL=zai-coding-plan/glm-5.4 bun src/events-check.ts
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { OpenCode } from "@opencode/sdk"
import { importCliCredentials } from "./credentials"
import { waitForModel } from "./host"

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms))
const [providerID, modelID] = (process.env.PROOFKIT_MODEL ?? "").split("/")
if (!providerID || !modelID) throw new Error("PROOFKIT_MODEL=provider/model is required")
const imports = (process.env.PROOFKIT_IMPORT ?? "").split(",").filter(Boolean)
const workdir = mkdtempSync(join(tmpdir(), "proofkit-events-"))
const started = Date.now()
const at = () => `${String(((Date.now() - started) / 1000).toFixed(1)).padStart(5)}s`

const opencode = await OpenCode.create({ log: { level: "warn", emit: () => {} } })
const controller = new AbortController()
try {
  if (imports.length) await importCliCredentials(opencode.credential.create, imports)
  // Wait for the requested model to appear in the catalog; a missing credential fails with an actionable error
  // after the wait instead of polling forever.
  await waitForModel(opencode, workdir, { providerID, id: modelID })
  const session = await opencode.sessions.create({ location: { directory: workdir }, model: { providerID, id: modelID } })
  console.log(at(), "session created")

  const counts = new Map<string, number>()
  const events = opencode.events.subscribe({ signal: controller.signal })
  const seen = (async () => {
    for await (const event of events) {
      counts.set(event.type, (counts.get(event.type) ?? 0) + 1)
      if (event.type.startsWith("session.") || counts.get(event.type) === 1) {
        console.log(at(), "event", event.type, JSON.stringify((event as { data?: unknown }).data ?? {}).slice(0, 160))
      }
    }
  })()

  await opencode.sessions.prompt({ sessionID: session.id, text: "Reply with exactly the word OK. Do not call any tools." })
  console.log(at(), "prompt enqueued")

  // Poll the session's messages alongside the event stream.
  for (let i = 0; i < 60; i++) {
    await sleep(1000)
    const messages = await opencode.sessions.context({ sessionID: session.id })
    const types = messages.map((message) => message.type)
    const info = await opencode.sessions.get({ sessionID: session.id })
    console.log(at(), "messages:", types.join(","), "| outcome:", info.outcome ?? "-", "| busy:", info.time.busy ? "yes" : "no", "| idle:", info.time.idle ? "yes" : "no")
    if (types.includes("idle")) break
  }
  controller.abort()
  await seen.catch(() => {})
  console.log("event types seen:", [...counts].map(([type, count]) => `${type} x${count}`).join(", "))
  const reply = (await opencode.sessions.context({ sessionID: session.id })).find((message) => message.type === "assistant")
  if (reply?.type === "assistant") {
    console.log("assistant:", JSON.stringify({ model: reply.model, finish: reply.finish, cost: reply.cost, error: reply.error }))
    for (const part of reply.content) console.log("  part:", JSON.stringify(part).slice(0, 300))
  }
} finally {
  controller.abort()
  await opencode.close()
  rmSync(workdir, { recursive: true, force: true })
}
