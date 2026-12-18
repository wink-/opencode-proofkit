import { spawn } from "node:child_process"
import type { OpenCode } from "@opencode/sdk"

export type CredentialEntry = Awaited<ReturnType<OpenCode.Interface["credential"]["create"]>>

// `opencode auth export` prints the credentials that `opencode auth login` stored, secrets included.
function exportCliCredentials(): Promise<CredentialEntry[]> {
  return new Promise((resolve, reject) => {
    // On Windows the CLI is an npm shim, which only a shell can start.
    const [command, prefix] = process.platform === "win32" ? ["cmd.exe", ["/c", "opencode"]] : ["opencode", []]
    const child = spawn(command, [...prefix, "auth", "export"], { windowsHide: true })
    let out = ""
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (out += chunk))
    child.on("error", reject)
    child.on("close", (code) => {
      if (code !== 0) return reject(new Error(`opencode auth export exited with code ${code}`))
      try {
        resolve(JSON.parse(out))
      } catch (error) {
        reject(error)
      }
    })
  })
}

// An embedded host starts with no credentials and does not read the ones the CLI stored. This hands it
// the entries named in `integrations`. Secrets pass from the CLI's output into the host's memory; they
// are never logged or written to disk. Returns the integration ids that were imported.
export async function importCliCredentials(
  create: OpenCode.Interface["credential"]["create"],
  integrations: ReadonlyArray<string>,
  read: () => Promise<CredentialEntry[]> = exportCliCredentials,
): Promise<string[]> {
  const imported: string[] = []
  for (const entry of await read()) {
    if (!integrations.includes(entry.integrationID)) continue
    await create({ integrationID: entry.integrationID, label: entry.label, value: entry.value, activate: true })
    imported.push(entry.integrationID)
  }
  return imported
}
