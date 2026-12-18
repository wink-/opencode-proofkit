import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { choice, expect, host, test } from "@anomaly/tear/mbt"
import { defaultBase } from "../src/proof"

const root = mkdtempSync(join(tmpdir(), "proofkit-gitbase-"))
process.once("exit", () => rmSync(root, { recursive: true, force: true }))
const gitConfig = join(root, "empty.gitconfig")
writeFileSync(gitConfig, "")
const gitEnv = {
  ...process.env,
  GIT_CONFIG_GLOBAL: gitConfig,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "proofkit",
  GIT_AUTHOR_EMAIL: "proofkit@example.invalid",
  GIT_COMMITTER_NAME: "proofkit",
  GIT_COMMITTER_EMAIL: "proofkit@example.invalid",
}

function git(directory: string, ...args: string[]): string {
  const result = spawnSync("git", args, { cwd: directory, encoding: "utf8", env: gitEnv, windowsHide: true })
  if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr.trim()}`)
  return result.stdout.trim()
}

function makeRepo(name: string, branch: string, setup?: (directory: string) => void): string {
  const directory = join(root, name)
  mkdirSync(directory, { recursive: true })
  git(directory, "-c", `init.defaultBranch=${branch}`, "init", "-q")
  writeFileSync(join(directory, "file.txt"), `${name}\n`)
  git(directory, "add", ".")
  git(directory, "commit", "-q", "-m", "base")
  setup?.(directory)
  return directory
}

const dirs: Record<string, string> = {
  "origin-head": makeRepo("origin-head", "main", (directory) => {
    git(directory, "update-ref", "refs/remotes/origin/main", "HEAD")
    git(directory, "update-ref", "refs/remotes/origin/feature", "HEAD")
    git(directory, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/feature")
  }),
  "origin-main": makeRepo("origin-main", "main", (directory) => {
    git(directory, "update-ref", "refs/remotes/origin/main", "HEAD")
  }),
  "local-main": makeRepo("local-main", "main"),
  "origin-master": makeRepo("origin-master", "topic", (directory) => {
    git(directory, "update-ref", "refs/remotes/origin/master", "HEAD")
  }),
  "local-master": makeRepo("local-master", "master"),
  "no-base": makeRepo("no-base", "dev"),
  "stale-origin-head": makeRepo("stale-origin-head", "main", (directory) => {
    git(directory, "update-ref", "refs/remotes/origin/main", "HEAD")
    git(directory, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/gone")
  }),
  "stale-origin-head-local": makeRepo("stale-origin-head-local", "main", (directory) => {
    git(directory, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/gone")
  }),
  "not-repo": (() => {
    const directory = join(root, "not-repo")
    mkdirSync(directory, { recursive: true })
    return directory
  })(),
}
const nested = join(dirs["origin-main"]!, "nested")
mkdirSync(nested, { recursive: true })

const expected: Record<string, string | null> = {
  "origin-head": "origin/feature",
  "origin-main": "origin/main",
  "local-main": "main",
  "origin-master": "origin/master",
  "local-master": "master",
  "no-base": null,
  "stale-origin-head": "origin/main",
  "stale-origin-head-local": "main",
  "not-repo": null,
  nested: "origin/main",
}
const targets: Record<string, string> = { ...dirs, nested }

// The fixture repositories never change after module load, so each case needs the real git probe once.
const cache = new Map<string, string | null>()
function baseOf(name: string): string | null {
  if (!cache.has(name)) cache.set(name, defaultBase(targets[name]!))
  return cache.get(name) ?? null
}

type Action = { Base: { name: string } }
type Reply = { base: string | null }
type App = { replies: Reply[] }
type Snap = { count: number }

const gitHost = host<App, Action, Reply, Snap>({
  open: () => ({ replies: [] }),
  act(app, action) {
    const reply = { base: baseOf(action.Base.name) }
    app.replies.push(reply)
    return reply
  },
  observe: (app) => ({ count: app.replies.length }),
})

export default test<Action, { actions: Action[] }, { git: typeof gitHost }>({
  id: "proofkit-git-base",
  description: "Base detection prefers origin/HEAD, falls back to common main/master refs and null, and works from subdirectories",
  maxSteps: 12,
  hosts: { git: gitHost },
  state: () => ({ actions: [] }),
  choices: () => Object.keys(targets).map((name) => choice<Action>({ Base: { name } })),
  act(w, action) {
    w.state.actions.push(action)
    w.hosts.git.send(action)
  },
  check(w) {
    w.apps.git.replies.forEach((reply, i) => {
      const action = w.state.actions[i]
      if ("Base" in action) {
        expect(reply.base, `defaultBase(${action.Base.name})`).toEqual(expected[action.Base.name] ?? null)
      }
    })
  },
})
