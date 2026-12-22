import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { choice, expect, host, test } from "@anomaly/tear/mbt"
import { bunPath } from "../src/runner"

const root = mkdtempSync(join(tmpdir(), "proofkit-bunpath-"))
process.once("exit", () => rmSync(root, { recursive: true, force: true }))

function makeDir(name: string): string {
  const directory = join(root, name)
  mkdirSync(directory, { recursive: true })
  return directory
}
function makeBun(directory: string, name: string, executable = true): string {
  const file = join(directory, name)
  writeFileSync(file, "#!/bin/sh\n")
  chmodSync(file, executable ? 0o755 : 0o644)
  return file
}

const binA = makeDir("bin-a")
const binB = makeDir("bin-b")
const empty = makeDir("empty")
const winBin = makeDir("win-bin")
const bunA = makeBun(binA, "bun")
makeBun(binB, "bun")
const nonExec = makeDir("non-exec")
makeBun(nonExec, "bun", false)
const winBunExe = makeBun(winBin, "bun.exe")

// Whether a file is executable is a POSIX permission bit. On Windows a file chmod'ed to 0o644 still passes the
// executable check, so `bun` would be found in `nonExec` first: the case runs only where it can mean something.
const skipsNonExecutable: { name: string; args: Parameters<typeof bunPath>; expected?: string; errorIncludes?: string }[] =
  process.platform === "win32"
    ? []
    : [{ name: "skips-non-executable", args: ["/home/ubuntu/.opencode/bin/opencode", `${nonExec}${delimiter}${binA}`, "linux"], expected: bunA }]

const cases: { name: string; args: Parameters<typeof bunPath>; expected?: string; errorIncludes?: string }[] = [
  { name: "current-bun", args: ["/usr/local/bin/bun", empty, "linux"], expected: "/usr/local/bin/bun" },
  { name: "current-bun-exe", args: ["/tools/bun.exe", empty, "win32"], expected: "/tools/bun.exe" },
  {
    name: "finds-bun-on-path",
    args: ["/home/ubuntu/.opencode/bin/opencode", `${empty}${delimiter}${binA}`, "linux"],
    expected: bunA,
  },
  {
    name: "first-path-entry-wins",
    args: ["/home/ubuntu/.opencode/bin/opencode", `${binA}${delimiter}${binB}`, "linux"],
    expected: bunA,
  },
  ...skipsNonExecutable,
  {
    name: "windows-prefers-bun-exe",
    args: ["C:\\opencode\\opencode.exe", `${empty}${delimiter}${winBin}`, "win32"],
    expected: winBunExe,
  },
  {
    name: "throws-when-bun-missing",
    args: ["/home/ubuntu/.opencode/bin/opencode", empty, "linux"],
    errorIncludes: "Bun was not found on PATH",
  },
]

type Action = { Resolve: { name: string } }
type Reply = { name: string; result: string | null; error: string | null }
type App = { replies: Reply[] }
type Snap = { count: number }

const runnerHost = host<App, Action, Reply, Snap>({
  open: () => ({ replies: [] }),
  act(app, action) {
    const item = cases.find((candidate) => candidate.name === action.Resolve.name)!
    let result: string | null = null
    let error: string | null = null
    try {
      result = bunPath(...item.args)
    } catch (caught) {
      error = caught instanceof Error ? caught.message : String(caught)
    }
    const reply = { name: action.Resolve.name, result, error }
    app.replies.push(reply)
    return reply
  },
  observe: (app) => ({ count: app.replies.length }),
})

export default test<Action, { calls: number }, { runner: typeof runnerHost }>({
  id: "proofkit-runner-bun-path",
  description: "Tool runtime resolution keeps Bun when already running under it, finds bun on PATH, and fails clearly without it",
  maxSteps: 12,
  hosts: { runner: runnerHost },
  state: () => ({ calls: 0 }),
  choices: () => cases.map((item) => choice<Action>({ Resolve: { name: item.name } })),
  act(w, action) {
    w.state.calls += 1
    w.hosts.runner.send(action)
  },
  check(w) {
    w.apps.runner.replies.forEach((reply) => {
      const item = cases.find((candidate) => candidate.name === reply.name)!
      if (item.errorIncludes) {
        expect(reply.result, `bunPath ${reply.name} result`).toEqual(null)
        expect(reply.error?.includes(item.errorIncludes), `bunPath ${reply.name} error`).toEqual(true)
      } else {
        expect(reply.result, `bunPath ${reply.name}`).toEqual(item.expected ?? null)
        expect(reply.error, `bunPath ${reply.name} error`).toEqual(null)
      }
    })
  },
})
