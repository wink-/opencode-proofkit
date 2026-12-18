// Runs the plugin's three tools against a repository through a fake host. Uses no model quota.
// Usage: bun src/tools-check.ts [directory]   (default: spikes/repos/strobe-init, built by `bun run fixtures`)
import { existsSync, readdirSync } from "node:fs"
import { resolve } from "node:path"
import type { ToolContext } from "@opencode/plugin/promise/tool"
import { makeTools } from "./tools"

const directory = resolve(process.argv[2] ?? "spikes/repos/strobe-init")
const host = { location: { directory }, session: { get: async () => ({ location: { directory } }) } }
const { proof, tear, strobe } = makeTools(host)
// A fake call context: enough for these tools, which read only the session identity.
const context = {
  sessionID: "tools-check",
  agent: "build",
  messageID: "msg_tools-check",
  id: "call_tools-check",
  signal: new AbortController().signal,
  progress: async () => {},
} as unknown as ToolContext
const text = (result: { content?: string | readonly unknown[] }) => String(result.content ?? "")
const seconds = (from: number) => `${((Date.now() - from) / 1000).toFixed(1)} s`

let started = Date.now()
const full = text(await proof.execute({}, context))
console.log(`proofkit_proof   -> ${seconds(started)}, PROOF.md written: ${existsSync(resolve(directory, "PROOF.md"))}`)
console.log(full.split("\n").filter((line) => line.trim()).slice(1, 6).join("\n"))

const files = readdirSync(directory, { recursive: true, encoding: "utf8" }).filter((path) => !path.startsWith("node_modules"))
const tearFile = files.find((path) => path.endsWith(".tear.ts"))
const benchFile = files.find((path) => path.endsWith(".bench.ts"))

if (tearFile) {
  started = Date.now()
  const result = text(await tear.execute({ file: tearFile }, context))
  console.log(`\nproofkit_tear   -> ${seconds(started)}\n${result.split("\n")[0]}`)
}
if (benchFile) {
  started = Date.now()
  const result = text(await strobe.execute({ file: benchFile }, context))
  console.log(`\nproofkit_strobe -> ${seconds(started)}\n${result.split("\n").slice(0, 2).join("\n")}`)
}
