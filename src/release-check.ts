// Release preflight: package version, changelog section/link, plugin package metadata, and optional tag.
//   bun src/release-check.ts [--tag v0.1.1] [--root <dir>] [--json] [--notes]
// Exits 0 when the checkout is releasable, 1 when a check fails, 2 on a usage error.
// Without a tag this is the branch check: an `Unreleased` changelog section is fine then. With a tag
// (--tag, or a tag the environment clearly names) the checkout must be exactly that release.
import { existsSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

// SemVer 2.0.0, whole. The core has no leading zeroes; a prerelease is dot-separated identifiers, and a
// numeric one has no leading zero; a build is dot-separated identifiers of alphanumerics and hyphens. A
// looser pattern let `0.1.1-01`, `0.1.1-alpha..1` and `0.1.1+.` through the gate.
const CORE = "(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)"
const IDENTIFIER = "(?:0|[1-9]\\d*|\\d*[a-zA-Z-][0-9a-zA-Z-]*)"
const PRERELEASE = `${IDENTIFIER}(?:\\.${IDENTIFIER})*`
const BUILD = "[0-9a-zA-Z-]+(?:\\.[0-9a-zA-Z-]+)*"
const SEMVER = new RegExp(`^${CORE}(?:-${PRERELEASE})?(?:\\+${BUILD})?$`)
const TAG = new RegExp(`^v${CORE}(?:-${PRERELEASE})?(?:\\+${BUILD})?$`)
const HEADING = /^## \[([^\]]+)\](?:\s+-\s+(\d{4}-\d{2}-\d{2}))?\s*$/
const UNRELEASED = /^## \[?Unreleased\]?\s*$/
const LINK = /^\[([^\]]+)\]:\s+(\S+)\s*$/
const DEFAULT_ROOT = fileURLToPath(new URL("..", import.meta.url))

export type ReleaseCheck = {
  ok: boolean
  version: string | null
  tag: string | null
  errors: string[]
  notes: string
}

type Options = { root?: string; tag?: string | null }

class UsageError extends Error {}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"))
  } catch (error) {
    throw new Error(`${path}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

/** The changelog headings, in file order. `Unreleased` headings are kept for the release check. */
export function changelogHeadings(text: string): { version: string; date: string | null; line: number }[] {
  const headings: { version: string; date: string | null; line: number }[] = []
  text.split("\n").forEach((line, index) => {
    const released = HEADING.exec(line)
    if (released) {
      headings.push({ version: released[1], date: released[2] ?? null, line: index + 1 })
      return
    }
    if (UNRELEASED.test(line)) headings.push({ version: "Unreleased", date: null, line: index + 1 })
  })
  return headings
}

/** The body of one released changelog section, without trailing link definitions. */
export function changelogNotes(text: string, version: string): string | null {
  const lines = text.split("\n")
  const start = lines.findIndex((line) => {
    const match = HEADING.exec(line)
    return match?.[1] === version
  })
  if (start < 0) return null
  const body: string[] = []
  for (let index = start + 1; index < lines.length; index++) {
    if (/^##\s/.test(lines[index])) break
    body.push(lines[index])
  }
  while (body.length && (!body.at(-1)?.trim() || LINK.test(body.at(-1)?.trim() ?? ""))) body.pop()
  return body.join("\n").trim()
}

const REF_VARS = ["GITHUB_REF", "GITHUB_REF_NAME", "GITHUB_REF_TYPE"] as const

// The release tag the environment names, or null when it does not clearly name one. GitHub Actions sets
// GITHUB_REF_NAME on every event (a branch on push, `<n>/merge` on pull_request), so it only counts as a
// tag when GITHUB_REF_TYPE is "tag" or GITHUB_REF lies under refs/tags/. With neither of those set,
// GITHUB_REF_NAME alone is honored: that is the documented local usage, GITHUB_REF_NAME=vX.Y.Z.
export function envTag(env: NodeJS.ProcessEnv = process.env): string | null {
  const type = (env.GITHUB_REF_TYPE ?? "").trim().toLowerCase()
  const ref = (env.GITHUB_REF ?? "").trim()
  const name = (env.GITHUB_REF_NAME ?? "").trim()
  if (type && type !== "tag") return null
  if (ref && !ref.startsWith("refs/tags/")) return null
  if (type === "tag" || ref.startsWith("refs/tags/")) return name || ref.slice("refs/tags/".length) || null
  return name || null
}

export function checkRelease(options: Options = {}): ReleaseCheck {
  const root = resolve(options.root ?? DEFAULT_ROOT)
  const errors: string[] = []
  let version: string | null = null
  let notes = ""

  const packagePath = join(root, "package.json")
  if (!existsSync(packagePath)) {
    errors.push("package.json is missing")
  } else {
    const pkg = readJson(packagePath) as Record<string, unknown>
    if (typeof pkg.version !== "string" || !SEMVER.test(pkg.version)) {
      errors.push(`package.json version ${JSON.stringify(pkg.version)} is not semver`)
    } else {
      version = pkg.version
    }
    if (typeof pkg.name !== "string" || !pkg.name.trim()) errors.push("package.json name is missing")
    const exports = pkg.exports
    if (!exports || typeof exports !== "object" || Array.isArray(exports)) {
      errors.push("package.json exports must be an object")
    } else {
      for (const key of [".", "./server"]) {
        const target = (exports as Record<string, unknown>)[key]
        if (typeof target !== "string" || !target.trim()) {
          errors.push(`package.json exports["${key}"] is missing`)
        } else if (!existsSync(resolve(root, target))) {
          errors.push(`package.json exports["${key}"] points to missing file ${target}`)
        }
      }
    }
    if (!Array.isArray(pkg.files) || !pkg.files.includes("src")) {
      errors.push('package.json files must include "src"')
    }
  }

  // The tag being validated: --tag wins, else a tag the environment clearly names, else none.
  const rawTag = options.tag === undefined ? (envTag() ?? "") : options.tag === null ? "" : options.tag.trim()
  const tag = rawTag ? rawTag.replace(/^refs\/tags\//, "") : null

  // The local auto-discovery wrapper's manifest must agree with the package name/version when present.
  const localPath = join(root, ".opencode/plugins/proofkit/package.json")
  if (existsSync(localPath)) {
    const local = readJson(localPath) as Record<string, unknown>
    const pkg = existsSync(packagePath) ? (readJson(packagePath) as Record<string, unknown>) : {}
    if (typeof local.name !== "string" || local.name !== pkg.name) {
      errors.push(`.opencode/plugins/proofkit/package.json name ${JSON.stringify(local.name)} differs from package.json ${JSON.stringify(pkg.name)}`)
    }
    if (local.version !== undefined && local.version !== version) {
      errors.push(`.opencode/plugins/proofkit/package.json version ${JSON.stringify(local.version)} differs from package.json ${JSON.stringify(version)}`)
    }
  }

  const changelogPath = join(root, "CHANGELOG.md")
  if (!existsSync(changelogPath)) {
    errors.push("CHANGELOG.md is missing")
  } else {
    const text = readFileSync(changelogPath, "utf8")
    const headings = changelogHeadings(text)
    const released = headings.filter((heading) => heading.version !== "Unreleased")
    const latest = released[0]
    if (!latest) {
      errors.push("CHANGELOG.md has no released heading")
    } else if (version && latest.version !== version) {
      errors.push(`CHANGELOG.md latest released heading is ${latest.version}, but package.json is ${version}`)
    }
    if (version && !headings.some((heading) => heading.version === version)) {
      errors.push(`CHANGELOG.md has no [${version}] section`)
    }
    // In-progress work may sit under Unreleased until a release is cut from this checkout.
    if (tag && headings.some((heading) => heading.version === "Unreleased")) {
      errors.push(`CHANGELOG.md still has an Unreleased section; move it into the [${version ?? "release"}] heading before tagging ${tag}`)
    }
    if (version) {
      const link = new RegExp(`^\\[${escapeRegExp(version)}\\]:\\s+(\\S+)\\s*$`, "m").exec(text)
      if (!link) errors.push(`CHANGELOG.md is missing the [${version}]: release link definition`)
      else if (!link[1].endsWith(`/releases/tag/v${version}`)) {
        errors.push(`CHANGELOG.md [${version}]: link ${link[1]} does not point at v${version}`)
      }
      const body = changelogNotes(text, version)
      if (body === null) errors.push(`CHANGELOG.md [${version}] section is missing`)
      else if (!body) errors.push(`CHANGELOG.md [${version}] section is empty`)
      else notes = body
    }
  }

  if (tag) {
    if (!TAG.test(tag)) errors.push(`tag ${JSON.stringify(tag)} is not v<semver>`)
    else if (version && tag !== `v${version}`) errors.push(`tag ${tag} does not match package version ${version}`)
  }

  return { ok: errors.length === 0, version, tag, errors, notes }
}

function help(): string {
  return [
    "Release preflight for proofkit.",
    "",
    "Usage: bun src/release-check.ts [--root <dir>] [--tag <vX.Y.Z>] [--json] [--notes]",
    "       GITHUB_REF_NAME=<vX.Y.Z> bun src/release-check.ts",
    "",
    "Checks that package.json is semver and matches CHANGELOG.md's latest released heading, that the",
    "changelog has the version section and link, that package exports resolve, that the local plugin",
    "metadata agrees with package.json, and that an optional tag is v<version>. Without a tag an",
    "Unreleased changelog section is allowed; with a tag it is an error.",
    "A tag comes from --tag, or from the environment only when GITHUB_REF_TYPE is \"tag\" or GITHUB_REF",
    "starts with refs/tags/. On branch and pull_request events the ref name is ignored.",
    "With --notes, prints the matching changelog section as release notes (errors still go to stderr).",
  ].join("\n")
}

export function parseArgs(argv: string[]): { root?: string; tag?: string | null; json: boolean; notes: boolean; help: boolean } {
  const options: { root?: string; tag?: string | null; json: boolean; notes: boolean; help: boolean } = {
    json: false,
    notes: false,
    help: false,
  }
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    const value = () => {
      const next = argv[++index]
      if (next === undefined) throw new UsageError(`${arg} needs a value`)
      return next
    }
    if (arg === "--root") options.root = value()
    else if (arg === "--tag") options.tag = value()
    else if (arg === "--json") options.json = true
    else if (arg === "--notes") options.notes = true
    else if (arg === "--help" || arg === "-h") options.help = true
    else throw new UsageError(`unknown option ${arg}`)
  }
  return options
}

export function main(argv: string[] = process.argv.slice(2)): number {
  let options: ReturnType<typeof parseArgs>
  try {
    options = parseArgs(argv)
  } catch (error) {
    console.error(`error: ${error instanceof Error ? error.message : String(error)}`)
    return 2
  }
  if (options.help) {
    console.log(help())
    return 0
  }
  try {
    const result = checkRelease({ root: options.root, tag: options.tag })
    if (options.notes) {
      if (!result.ok) {
        for (const error of result.errors) console.error(`error: ${error}`)
        return 1
      }
      console.log(result.notes)
      return 0
    }
    if (options.json) {
      console.log(JSON.stringify({ ok: result.ok, version: result.version, tag: result.tag, errors: result.errors }, null, 2))
    } else {
      console.log(`Release preflight: ${result.ok ? "ok" : "failed"}`)
      console.log(`  package: ${result.version ?? "(invalid)"}`)
      console.log(`  tag: ${result.tag ?? "(not checked)"}`)
      for (const error of result.errors) console.error(`  error: ${error}`)
    }
    return result.ok ? 0 : 1
  } catch (error) {
    console.error(`error: ${error instanceof Error ? error.message : String(error)}`)
    return 1
  }
}

if (import.meta.main) process.exit(main())
