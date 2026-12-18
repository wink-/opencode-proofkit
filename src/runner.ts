import { spawn, spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { delimiter, dirname, join } from "node:path"

const require = createRequire(import.meta.url)

export type RunResult = { code: number | null; stdout: string; stderr: string; ms: number }

// Path for child processes: the directory of the *real* executable of the current runtime goes first.
// When Bun is installed through npm, `bun` on PATH is a shell shim with no bun.exe next to it, and
// native tools that look for a `bun` executable (tear, strobe) fail with "program not found".
export function childPath(): string {
  return `${dirname(process.execPath)}${delimiter}${process.env.PATH ?? ""}`
}

// Runs a command without a shell, captures its output, and kills it at timeoutMs.
export function run(
  command: string,
  args: string[],
  options: { cwd: string; timeoutMs?: number },
): Promise<RunResult> {
  const { cwd, timeoutMs = 120_000 } = options
  return new Promise((resolve, reject) => {
    const started = Date.now()
    const child = spawn(command, args, { cwd, env: { ...process.env, PATH: childPath() }, windowsHide: true })
    let stdout = ""
    let stderr = ""
    const timer = setTimeout(() => child.kill(), timeoutMs)
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk))
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk))
    child.on("error", (error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.on("close", (code) => {
      clearTimeout(timer)
      resolve({ code, stdout, stderr, ms: Date.now() - started })
    })
  })
}

// Path of a CLI shipped inside one of this package's dependencies, e.g. tear's `bin/tear.mjs`.
// Resolving from here rather than from the project under proof lets proofs run in projects that
// do not depend on the tools themselves.
export function toolBin(packageName: string, name: string): string {
  const manifest = require.resolve(`${packageName}/package.json`)
  const directory = dirname(manifest)
  const bin = JSON.parse(readFileSync(manifest, "utf8")).bin as string | Record<string, string>
  return join(directory, typeof bin === "string" ? bin : bin[name])
}

// One git query. Returns null when git fails: not a repository, or an unknown ref.
export function git(directory: string, ...args: string[]): string | null {
  const result = spawnSync("git", args, { cwd: directory, encoding: "utf8", windowsHide: true })
  return result.status === 0 ? result.stdout.trim() : null
}
