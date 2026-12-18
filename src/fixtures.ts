// Rebuilds the fixtures under spikes/repos/, which the repository does not keep. Each one is built from the
// sources in spikes/.proofs/<name>:
//   - three libraries, fetched at the commit their proofs were verified against, with the proofs copied in
//   - a sample package, given a history: strobe compares a working tree with a base commit
// Usage: bun run fixtures [directory]   (default: spikes/repos; pass another directory to build a copy elsewhere)
// A fixture that exists already is left alone, except that a library's proofs are copied in again. To rebuild
// one after changing its sources, delete its folder and run this again.
import { spawnSync } from "node:child_process"
import { cpSync, existsSync, mkdirSync, readdirSync } from "node:fs"
import { join, resolve } from "node:path"

const root = resolve(import.meta.dir, "..")
const sources = join(root, "spikes", ".proofs")
const destination = resolve(process.argv[2] ?? join(root, "spikes", "repos"))

// The commits the proofs were written and verified against.
const LIBRARIES = [
  { name: "ms", url: "https://github.com/vercel/ms", commit: "4ff48cec099f0514c3e9bbca18706c9c21122bfb" },
  { name: "camelcase", url: "https://github.com/sindresorhus/camelcase", commit: "78cb275991c513b7fc824a4ba8f6a99de021df57" },
  { name: "escape-string-regexp", url: "https://github.com/sindresorhus/escape-string-regexp", commit: "a7f7dabaf336bda98d2166848af15d9168b10bcf" },
]

function git(directory: string, ...args: string[]): string {
  const result = spawnSync("git", args, { cwd: directory, encoding: "utf8", windowsHide: true })
  if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed in ${directory}:\n${result.stderr.trim()}`)
  return result.stdout.trim()
}

// Copies a folder without its git data, installed packages and generated proof cards.
function copyFixture(from: string, to: string) {
  const skip = new Set([".git", "node_modules", "PROOF.md", "proof.json"])
  mkdirSync(to, { recursive: true })
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    if (skip.has(entry.name)) continue
    if (entry.isDirectory()) copyFixture(join(from, entry.name), join(to, entry.name))
    else cpSync(join(from, entry.name), join(to, entry.name))
  }
}

for (const { name, url, commit } of LIBRARIES) {
  const directory = join(destination, name)
  if (existsSync(join(directory, ".git"))) {
    console.log(`${name}: already cloned, at ${git(directory, "rev-parse", "--short=10", "HEAD")}`)
  } else {
    mkdirSync(directory, { recursive: true })
    // Only the pinned commit is fetched, and it becomes the local `main`. The base that strobe compares
    // against is then this commit, whatever upstream's main has become since.
    git(directory, "-c", "init.defaultBranch=main", "init")
    git(directory, "remote", "add", "origin", url)
    git(directory, "fetch", "--depth", "1", "origin", commit)
    git(directory, "reset", "--hard", "FETCH_HEAD")
    console.log(`${name}: cloned ${url} at ${commit.slice(0, 10)} into ${directory}`)
  }
  cpSync(join(sources, name), directory, { recursive: true })
}

// The sample package has no upstream: its sources are copied as they are and committed once, under a fixture
// identity so that it does not depend on anyone's git configuration.
const sample = join(destination, "strobe-init")
if (existsSync(join(sample, ".git"))) {
  console.log("strobe-init: already built")
} else {
  copyFixture(join(sources, "strobe-init"), sample)
  git(sample, "-c", "init.defaultBranch=main", "init")
  git(sample, "add", ".")
  git(sample, "-c", "user.name=proofkit fixtures", "-c", "user.email=fixtures@proofkit.invalid", "commit", "-m", "base")
  console.log(`strobe-init: built in ${sample}`)
}

console.log("\nTry one:")
console.log(`  bun run proof --dir ${join(destination, "ms")}`)
console.log(`  bun run proof --dir ${join(destination, "camelcase")}`)
console.log(`  bun run tools-check ${sample}`)
