// Runs the plugin's three tools against a repository through a fake host. Uses no model quota.
// Usage: bun src/tools-check.ts [directory]   (default: spikes/repos/strobe-init, built by `bun run fixtures`)
// Exit code: 0, or 1 when the proof could not run. Its sentence is printed then, without a stack trace.
import { existsSync, readdirSync } from "node:fs"
import { resolve } from "node:path"
import type { ToolContext } from "@opencode/plugin/promise/tool"
import { messageOf } from "./fault"
import { makeTools } from "./tools"

export type CheckOutput = { log: (line: string) => void; error: (line: string) => void }

/** The three tools against one repository, printing as it goes. Returns 1 when the proof could not run. */
export async function toolsCheck(
  directory: string,
  io: CheckOutput = { log: (line) => console.log(line), error: (line) => console.error(line) },
): Promise<number> {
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
  let full: string
  try {
    full = text(await proof.execute({}, context))
  } catch (error) {
    // A fault in the setup stopped the proof before it had a result, and the tool has said it in one sentence.
    // Print that sentence and stop: there is nothing more to check, and no call for a stack trace.
    io.error(messageOf(error))
    return 1
  }
  io.log(`proofkit_proof   -> ${seconds(started)}, PROOF.md written: ${existsSync(resolve(directory, "PROOF.md"))}`)
  io.log(full.split("\n").filter((line) => line.trim()).slice(1, 6).join("\n"))

  const files = readdirSync(directory, { recursive: true, encoding: "utf8" }).filter((path) => !path.startsWith("node_modules"))
  const tearFile = files.find((path) => path.endsWith(".tear.ts"))
  const benchFile = files.find((path) => path.endsWith(".bench.ts"))

  if (tearFile) {
    started = Date.now()
    const result = text(await tear.execute({ file: tearFile }, context))
    io.log(`\nproofkit_tear   -> ${seconds(started)}\n${result.split("\n")[0]}`)
  }
  if (benchFile) {
    started = Date.now()
    const result = text(await strobe.execute({ file: benchFile }, context))
    io.log(`\nproofkit_strobe -> ${seconds(started)}\n${result.split("\n").slice(0, 2).join("\n")}`)
  }
  return 0
}

if (import.meta.main) {
  const code = await toolsCheck(resolve(process.argv[2] ?? "spikes/repos/strobe-init"))
  if (code !== 0) process.exit(code)
}
