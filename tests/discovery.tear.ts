import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, relative } from "node:path"
import { choice, expect, host, test } from "@anomaly/tear/mbt"
import { discoverChecks, isBench, isTearTarget, posixPath } from "../src/proof"

const root = mkdtempSync(join(tmpdir(), "proofkit-discovery-"))
process.once("exit", () => rmSync(root, { recursive: true, force: true }))

const fixtureFiles = [
  "a.tear.ts",
  "dir/b.bench.ts",
  "dir/c.system.tsx",
  "dir/d.tear.tsx",
  "dir/e.bench.tsx",
  "dir/f.txt",
  ".hidden/g.tear.ts",
  "node_modules/pkg/h.tear.ts",
  ".git/i.tear.ts",
  "nested/.dotdir/j.bench.ts",
]
for (const path of fixtureFiles) {
  const full = join(root, path)
  mkdirSync(dirname(full), { recursive: true })
  writeFileSync(full, "")
}

type Action = { Scan: {} } | { Match: { path: string } }
type Reply =
  | { kind: "scan"; tear: string[]; benches: string[]; ignored: { tear: string[]; benches: string[] } }
  | { kind: "match"; tear: boolean; bench: boolean }
type App = { replies: Reply[] }
type Snap = { count: number }

const matchPaths = [
  "a.tear.ts",
  "a.tear.tsx",
  "a.system.ts",
  "a.system.tsx",
  "a.bench.ts",
  "a.bench.tsx",
  "a.ts",
  "a.tear.js",
  "tear.ts",
  "x.tear.ts.map",
]

// The path from the root in the form the expectations below are written in, `/` as the separator, whatever
// the platform's own separator is: `relative` alone gives `dir\c.system.tsx` on Windows.
const fromRoot = (file: string) => posixPath(relative(root, file))

const discoveryHost = host<App, Action, Reply, Snap>({
  open: () => ({ replies: [] }),
  act(app, action) {
    let reply: Reply
    if ("Scan" in action) {
      const found = discoverChecks(root)
      reply = {
        kind: "scan",
        tear: found.tear.map(fromRoot),
        benches: found.benches.map(fromRoot),
        ignored: {
          tear: found.ignored.tear.map(fromRoot),
          benches: found.ignored.benches.map(fromRoot),
        },
      }
    } else {
      reply = { kind: "match", tear: isTearTarget(action.Match.path), bench: isBench(action.Match.path) }
    }
    app.replies.push(reply)
    return reply
  },
  observe: (app) => ({ count: app.replies.length }),
})

const matchExpected: Record<string, { tear: boolean; bench: boolean }> = {
  "a.tear.ts": { tear: true, bench: false },
  "a.tear.tsx": { tear: true, bench: false },
  "a.system.ts": { tear: true, bench: false },
  "a.system.tsx": { tear: true, bench: false },
  "a.bench.ts": { tear: false, bench: true },
  "a.bench.tsx": { tear: false, bench: true },
  "a.ts": { tear: false, bench: false },
  "a.tear.js": { tear: false, bench: false },
  "tear.ts": { tear: false, bench: false },
  "x.tear.ts.map": { tear: false, bench: false },
}

export default test<Action, { actions: Action[] }, { discovery: typeof discoveryHost }>({
  id: "proofkit-discovery",
  description: "Discovery finds tear/system and bench files, skips dot and generated directories, and sorts paths",
  maxSteps: 12,
  hosts: { discovery: discoveryHost },
  state: () => ({ actions: [] }),
  choices: () => [
    choice<Action>({ Scan: {} }),
    ...matchPaths.map((path) => choice<Action>({ Match: { path } })),
  ],
  act(w, action) {
    w.state.actions.push(action)
    w.hosts.discovery.send(action)
  },
  check(w) {
    w.apps.discovery.replies.forEach((reply, i) => {
      const action = w.state.actions[i]
      if ("Scan" in action && reply.kind === "scan") {
        expect(reply.tear, "scan tear files").toEqual(["a.tear.ts", "dir/c.system.tsx", "dir/d.tear.tsx"])
        expect(reply.benches, "scan bench files").toEqual(["dir/b.bench.ts", "dir/e.bench.tsx"])
        expect(reply.ignored, "nothing is left out without a .proofkitignore").toEqual({ tear: [], benches: [] })
      }
      if ("Match" in action && reply.kind === "match") {
        const expected = matchExpected[action.Match.path]!
        expect(reply.tear, `${action.Match.path}: tear match`).toEqual(expected.tear)
        expect(reply.bench, `${action.Match.path}: bench match`).toEqual(expected.bench)
      }
    })
  },
})
