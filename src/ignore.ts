// `.proofkitignore`: which tear tests and strobe benches a proof leaves out. Discovery reads it from the
// root of the checked repository, so the CLI, `/proof`, the proof tool and the GitHub Action all agree,
// without a new option anywhere.
//
// One pattern per line: a glob relative to the repository root, `/` as the separator, case-sensitive.
// Blank lines and lines that start with `#` are ignored. A pattern matches a file, or a directory on the
// way to it: a directory pattern leaves out everything under it, so `vendor` and `vendor/` both leave out
// the `vendor` tree. `*` stays within one name, `**` crosses directories, and `?`, `[…]` and `{a,b}` work
// as in shell globs.
//
// What is refused, with the line number, before anything runs: `!` negation (list what to leave out, not
// what to keep), `..` (a pattern is already relative to the root, and cannot leave it), a second leading
// `/`, a backslash, and an unclosed `[` or `{` (it would match nothing, silently).
import { existsSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"

export const IGNORE_FILE = ".proofkitignore"

export type IgnoreRule = { line: number; pattern: string; glob: Bun.Glob }

// The glob a line stands for, or an error naming the file and the line.
function patternFor(source: string, line: number): string {
  const fail = (reason: string): never => {
    throw new Error(`${IGNORE_FILE} line ${line}: ${reason}`)
  }
  if (source.startsWith("!")) fail("`!` negation is not supported: list what to leave out, not what to keep")
  if (source.includes("\\")) fail("a backslash is not supported: write `/` as the separator")
  // One leading `/` is allowed and means nothing more: every pattern is relative to the repository root.
  const relative = source.replace(/^\//, "")
  const pattern = relative.replace(/\/+$/, "").replace(/\/{2,}/g, "/")
  if (pattern === "") fail(relative === "" ? "the pattern is empty" : "the pattern names the repository root")
  if (pattern.startsWith("/")) fail("an absolute path is not supported: write the pattern relative to the repository root")
  if (pattern.split("/").includes("..")) fail("a pattern cannot contain `..`: it is already relative to the repository root")
  const open: string[] = []
  for (const char of pattern) {
    if (char === "[" || char === "{") open.push(char)
    else if (char === "]" && open.at(-1) === "[") open.pop()
    else if (char === "}" && open.at(-1) === "{") open.pop()
  }
  if (open.length) fail(`unclosed \`${open.at(-1)}\`: it would match nothing`)
  return pattern
}

/** The rules in the text of a `.proofkitignore`; throws on a line that is refused. */
export function parseIgnore(text: string): IgnoreRule[] {
  const rules: IgnoreRule[] = []
  text.split(/\r?\n/).forEach((raw, index) => {
    const source = raw.trim()
    if (!source || source.startsWith("#")) return
    const pattern = patternFor(source, index + 1)
    rules.push({ line: index + 1, pattern, glob: new Bun.Glob(pattern) })
  })
  return rules
}

// The rules at the root of the checked repository; none when there is no file there.
export function loadIgnore(root: string): IgnoreRule[] {
  const file = join(root, IGNORE_FILE)
  if (!existsSync(file) || !statSync(file).isFile()) return []
  return parseIgnore(readFileSync(file, "utf8"))
}

// Whether the rules leave `path` out. The path is relative to the repository root with `/` as the
// separator; it counts as left out when a rule matches it or any directory on the way to it.
export function isIgnored(rules: IgnoreRule[], path: string): boolean {
  if (rules.length === 0) return false
  const segments = path.split("/")
  for (let depth = 1; depth <= segments.length; depth++) {
    const candidate = segments.slice(0, depth).join("/")
    if (rules.some((rule) => rule.glob.match(candidate))) return true
  }
  return false
}
