// Embeds opencode in-process and runs one headless prompt.
// Usage: bun src/embed.ts ["your prompt"]
//   PROOFKIT_MODEL=providerID/modelID  pick a model (recommended; unset: the host's default)
//   PROOFKIT_IMPORT=opencode,zai-coding-plan  give the host the CLI's stored credentials for these integrations
//   PROOFKIT_PASS=1                    register the local plugin (default: none)
//   PROOFKIT_LOG=info|debug            raise log verbosity (default warn)
//   PROOFKIT_TIMEOUT_MS=<n>            how long to wait for the reply (default 240000)
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { OpenCode } from "@opencode/sdk"
import proofkit from "../.opencode/plugins/proofkit/server"
import { importCliCredentials } from "./credentials"
import { describe, executionDone, waitForModel, withTimeout } from "./host"

const text = process.argv[2] ?? "Reply with exactly the word OK. Do not call any tools."
const model = (process.env.PROOFKIT_MODEL ?? "").split("/").filter(Boolean)
const imports = (process.env.PROOFKIT_IMPORT ?? "").split(",").filter(Boolean)
// Empty scratch directory: the session sees no project files and inherits no project config.
const workdir = mkdtempSync(join(tmpdir(), "proofkit-embed-"))
const started = Date.now()

const opencode = await OpenCode.create({
  plugins: process.env.PROOFKIT_PASS === "1" ? [proofkit] : [],
  log: {
    level: (process.env.PROOFKIT_LOG ?? "warn") as OpenCode.LogLevel,
    emit: (entry) => {
      const detail = [entry.attributes, entry.cause].filter((x) => x !== undefined)
      console.error("[opencode]", entry.message, ...detail.map((x) => JSON.stringify(x).slice(0, 600)))
    },
  },
})
try {
  // An embedded host has no credentials of its own; without this it only offers anonymous free models.
  if (imports.length) console.log(`imported credentials: ${(await importCliCredentials(opencode.credential.create, imports)).join(", ")}`)
  console.log(`catalog: ${await waitForModel(opencode, workdir, model.length === 2 ? { providerID: model[0], id: model[1] } : undefined)} model(s)`)

  const session = await opencode.sessions.create({
    location: { directory: workdir },
    ...(model.length === 2 ? { model: { providerID: model[0], id: model[1] } } : {}),
  })
  const done = executionDone(opencode, session.id)
  await opencode.sessions.prompt({ sessionID: session.id, text })
  const outcome = await withTimeout(done.outcome, Number(process.env.PROOFKIT_TIMEOUT_MS ?? 240_000), "the reply")
  done.stop()

  const info = await opencode.sessions.get({ sessionID: session.id })
  console.log(`outcome: ${outcome} | session outcome: ${info.outcome} | cost: ${JSON.stringify(info.cost)} | tokens: ${JSON.stringify(info.tokens)}`)
  for (const message of await opencode.sessions.context({ sessionID: session.id })) {
    if (message.type === "assistant") console.log(`assistant (${JSON.stringify(message.model)}, finish ${message.finish}):\n  ${describe(message.content)}`)
  }
  console.log(`done in ${((Date.now() - started) / 1000).toFixed(1)}s`)
} finally {
  await opencode.close()
  rmSync(workdir, { recursive: true, force: true })
}
