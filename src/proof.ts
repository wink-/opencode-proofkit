import { existsSync, readdirSync, writeFileSync } from "node:fs"
import { basename, join, relative, sep } from "node:path"
import { isIgnored, loadIgnore } from "./ignore"
import { git } from "./runner"
import { runStrobeBench, type StrobeResult } from "./strobe"
import { runTear, type TearResult } from "./tear"

export type Verdict = "passed" | "failed" | "partial" | "inconclusive" | "unproven"
export type TearStatus = "pass" | "fail" | "error" | "none"
export type StrobeStatus = "pass" | "warn" | "fail" | "error" | "none"

export type ProofReport = {
  schema: 1
  generatedAt: string
  repo: { root: string; name: string; branch: string; commit: string; dirty: boolean; base: string | null }
  // `skipped` is set when the caller asked to leave a check out, so the card can say that instead of
  // guessing from the project's files why nothing ran.
  tear: { status: TearStatus; files: TearResult[]; skipped: boolean }
  strobe: { status: StrobeStatus; configured: boolean; files: StrobeResult[]; skipped: boolean }
  // Set only when `.proofkitignore` left files out: the tear tests and benches the proof did not run, as
  // sorted paths relative to the repository root with `/`. Additive and optional, so `schema` stays 1 and
  // a report without it is exactly what earlier versions wrote.
  ignored?: Ignored
  verdict: Verdict
  summary: string
}

export type Ignored = { tear: string[]; benches: string[] }

export type ProofOptions = {
  directory: string
  // Undefined: detect the default branch. Null: compare strobe's variant against itself (A/A).
  base?: string | null
  runs?: number
  skipTear?: boolean
  skipStrobe?: boolean
}

const SKIP_DIRS = new Set(["node_modules", ".git"])
export const isTearTarget = (path: string) => /\.(tear|system)\.tsx?$/.test(path)
export const isBench = (path: string) => /\.bench\.tsx?$/.test(path)

function* walk(root: string): Generator<string> {
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name) && !entry.name.startsWith(".")) yield* walk(join(root, entry.name))
    } else if (entry.isFile()) {
      yield join(root, entry.name)
    }
  }
}

// Test and bench files under root, as absolute paths in sorted order. Dot-directories, node_modules and .git
// are skipped, and so is whatever `.proofkitignore` at the root leaves out; those come back separately, under
// `ignored`, so a card can say what was left out instead of that nothing was found. An invalid line there
// throws, before anything is run.
export function discoverChecks(root: string): { tear: string[]; benches: string[]; ignored: Ignored } {
  const rules = loadIgnore(root)
  const files = [...walk(root)].sort()
  const leftOut: string[] = []
  const kept = files.filter((file) => {
    if (rules.length === 0 || !isIgnored(rules, posixPath(relative(root, file)))) return true
    leftOut.push(file)
    return false
  })
  return { tear: kept.filter(isTearTarget), benches: kept.filter(isBench), ignored: { tear: leftOut.filter(isTearTarget), benches: leftOut.filter(isBench) } }
}

// The path with `/` as its only separator: the form `.proofkitignore` patterns are written in, whichever
// separator this platform uses. `separator` is this platform's, and is a parameter only for the tests.
export const posixPath = (path: string, separator: string = sep): string => path.split(separator).join("/")

// The branch a change will be merged into: origin's default branch when git knows it, else a common name.
export function defaultBase(root: string): string | null {
  const origin = git(root, "symbolic-ref", "--short", "refs/remotes/origin/HEAD")
  const common = ["origin/main", "main", "origin/master", "master"]
  // If origin/HEAD points at a ref that no longer exists, fall through to the common names.
  const candidates = origin ? [...new Set([origin, origin.replace(/^origin\//, ""), ...common])] : common
  for (const candidate of candidates) {
    if (git(root, "rev-parse", "--verify", "--quiet", `${candidate}^{commit}`)) return candidate
  }
  return null
}

const SUMMARIES: Record<Exclude<Verdict, "unproven">, string> = {
  passed: "The model tests passed and performance is not worse than the base.",
  failed: "At least one check failed. See the failing check below.",
  partial: "Some checks passed; the others were not assessed.",
  inconclusive: "Nothing failed, but a check could not reach a decision.",
}

// Why a check is missing from a card, in the order the card's sections state it: skipped on request, then
// (for strobe) no `strobe.json`, then `.proofkitignore` left every file out, then the project has none. The
// last is news about the project; the others are about this run.
type Coverage = Pick<ProofReport, "tear" | "strobe" | "ignored">

const count = (files: number) => `${files} file${files === 1 ? "" : "s"}`

const MISSING = {
  tear: ({ tear, ignored }: Coverage) =>
    tear.skipped
      ? "the model tests were skipped on request"
      : ignored?.tear.length
        ? `every model test is left out by \`.proofkitignore\` (${count(ignored.tear.length)})`
        : "this project has no tear tests",
  strobe: ({ strobe, ignored }: Coverage) =>
    strobe.skipped
      ? "the performance comparison was skipped on request"
      : !strobe.configured
        ? "this project has no strobe bench"
        : ignored?.benches.length
          ? `every strobe bench is left out by \`.proofkitignore\` (${count(ignored.benches.length)})`
          : "this project has no strobe bench",
}

export function summarize(verdict: Verdict, report: Coverage): string {
  if (verdict !== "unproven") return SUMMARIES[verdict]
  return `Nothing was checked: ${MISSING.tear(report)} and ${MISSING.strobe(report)}.`
}

export async function proof(options: ProofOptions): Promise<ProofReport> {
  const { directory, runs } = options
  const root = git(directory, "rev-parse", "--show-toplevel") ?? directory
  const { tear: tearTargets, benches: benchTargets, ignored: leftOut } = discoverChecks(root)
  const base = options.base === undefined ? defaultBase(root) : options.base

  const tearFiles = options.skipTear ? [] : tearTargets
  const tearResults: TearResult[] = []
  for (const file of tearFiles) tearResults.push(await runTear({ directory: root, file, runs }))
  const tearStatus: TearStatus =
    tearResults.length === 0
      ? "none"
      : tearResults.some((r) => r.status === "fail")
        ? "fail"
        : tearResults.some((r) => r.status === "error")
          ? "error"
          : "pass"

  // strobe.json is strobe's own signal that a project's benches are set up; without it nothing is run.
  const configured = existsSync(join(root, "strobe.json"))
  const strobeResults: StrobeResult[] = []
  if (configured && !options.skipStrobe) {
    for (const file of benchTargets) strobeResults.push(await runStrobeBench({ directory: root, file, base }))
  }
  const strobeStatus: StrobeStatus = deriveStrobeStatus(configured, strobeResults)

  const verdict = deriveVerdict(tearStatus, strobeStatus)
  // What `.proofkitignore` left out, relative to the root. Carried only when it is something: a report
  // without it is what earlier versions wrote.
  const ignored: Ignored = {
    tear: leftOut.tear.map((file) => posixPath(relative(root, file))),
    benches: leftOut.benches.map((file) => posixPath(relative(root, file))),
  }
  const checks = {
    tear: { status: tearStatus, files: tearResults, skipped: Boolean(options.skipTear) },
    strobe: { status: strobeStatus, configured, files: strobeResults, skipped: Boolean(options.skipStrobe) },
    ...(ignored.tear.length || ignored.benches.length ? { ignored } : {}),
  }
  return {
    schema: 1,
    generatedAt: new Date().toISOString(),
    repo: {
      root,
      name: basename(root),
      branch: git(root, "rev-parse", "--abbrev-ref", "HEAD") ?? "unknown",
      commit: git(root, "rev-parse", "--short=10", "HEAD") ?? "unknown",
      dirty: Boolean(git(root, "status", "--porcelain")),
      base,
    },
    ...checks,
    verdict,
    summary: summarize(verdict, checks),
  }
}

export function deriveStrobeStatus(configured: boolean, results: StrobeResult[]): StrobeStatus {
  if (!configured || results.length === 0) return "none"
  if (results.some((r) => r.status === "worse")) return "fail"
  if (results.some((r) => r.status !== "better" && r.status !== "same")) return "error"
  return results.some((r) => r.warned) ? "warn" : "pass"
}

// Only a clean "pass" on the model tests plus a perf check that is not worse counts as passed.
// Anything not assessed keeps the verdict short of "passed".
export function deriveVerdict(tear: TearStatus, strobe: StrobeStatus): Verdict {
  if (tear === "fail" || strobe === "fail") return "failed"
  if (tear === "none" && strobe === "none") return "unproven"
  if (tear === "error" || strobe === "error") return "inconclusive"
  if (tear === "pass" && (strobe === "pass" || strobe === "warn")) return "passed"
  return "partial"
}

// How many left-out files a card names on one line; the rest are counted, with a pointer to `proof.json`.
const LISTED = 20

const named = (files: number, kind: string) => `${files} ${kind} file${files === 1 ? "" : "s"}`

// One line about the files `.proofkitignore` left out of a check, or null when there are none. `every`
// says they were all the files of that kind, so that the check was not assessed because of them.
function leftOut(kind: string, files: string[], every: boolean): string | null {
  if (!files.length) return null
  const listed = files.slice(0, LISTED).map((file) => `\`${file}\``).join(", ")
  const more = files.length > LISTED ? `, and ${files.length - LISTED} more, all under \`ignored\` in \`proof.json\`` : ""
  return every
    ? `Not assessed: every ${kind} file (${files.length}) is left out by \`.proofkitignore\`: ${listed}${more}.`
    : `${count(files.length)} (${kind}) left out by \`.proofkitignore\`, not run: ${listed}${more}.`
}

// `diagnostics: false` leaves out what a failed `tear` or `strobe` call printed: process output can hold anything
// a test printed, so the card published in a pull request comment is rendered without it. For strobe that is the
// `detail` and the `report` both: when no metrics were read, the report is the call's stdout as the detail is its
// stderr. A verdict's or a refusal's report is strobe's own and stays. The card on disk and `proof.json` keep
// everything, and the line left in its place says where it is.
export function renderCard(report: ProofReport, options: { diagnostics?: boolean } = {}): string {
  const showDiagnostics = options.diagnostics !== false
  const { repo, tear, strobe } = report
  const out: string[] = []
  out.push("# Proof card", "")
  out.push(`**${report.verdict.toUpperCase()}.** ${report.summary}`, "")
  out.push("| Check | Tool | Result |", "|---|---|---|")
  out.push(`| Model tests | tear | ${tearCell(tear)} |`)
  out.push(`| Performance | strobe | ${strobeCell(strobe)} |`)
  out.push("", "## Context", "")
  out.push(`- Repository \`${repo.name}\`, branch \`${repo.branch}\`, commit \`${repo.commit}\`${repo.dirty ? ", with uncommitted changes" : ""}`)
  out.push(`- Base for the performance comparison: ${repo.base ? `\`${repo.base}\`` : "none found"}`)
  out.push(`- Generated ${report.generatedAt}`)

  // What `.proofkitignore` left out is said where the reader looks for the check, and counted here.
  const leftOutTear = report.ignored?.tear ?? []
  const leftOutBenches = report.ignored?.benches ?? []
  const leftOutParts = [
    ...(leftOutTear.length ? [named(leftOutTear.length, "model test")] : []),
    ...(leftOutBenches.length ? [named(leftOutBenches.length, "bench")] : []),
  ]
  if (leftOutParts.length) out.push(`- Left out by \`.proofkitignore\`: ${leftOutParts.join(", ")}`)

  out.push("", "## Model tests", "")
  const everyTearLeftOut = tear.files.length === 0 && !tear.skipped && leftOutTear.length > 0
  if (tear.files.length === 0 && !everyTearLeftOut) {
    out.push(tear.skipped ? "Not assessed: the model tests were skipped on request." : "Not assessed: no `*.tear.ts` test was found.")
  }
  const tearLeftOut = leftOut("`*.tear.ts`", leftOutTear, everyTearLeftOut)
  if (tearLeftOut) out.push(tearLeftOut)
  for (const file of tear.files) {
    out.push(`- \`${file.file}\`: ${file.status === "pass" ? "**passed**" : `**${file.status}**`} ${describeTear(file)}`)
    for (const failure of file.failures) {
      // The step count of a run covers all its steps; the trace below is what tear kept after shrinking.
      const shrunk =
        failure.unshrunkSteps !== undefined && failure.unshrunkSteps > failure.steps.length
          ? ` (shrunk from ${failure.unshrunkSteps} steps)`
          : ""
      out.push(`  - ${failure.message}${shrunk}`, "", "  ```", ...failure.steps.map((step) => `  ${step}`), "  ```", "")
      out.push(`  Replay: \`${failure.replay}\``)
    }
    if (file.detail) {
      if (showDiagnostics) out.push("  ```", ...file.detail.split("\n").map((line) => `  ${line}`), "  ```")
      else out.push("  - What the failed call printed is not in this comment; it is in the `proof-card` artifact.")
    }
  }

  out.push("", "## Performance", "")
  const noConfig = "This project has no `strobe.json`. To add a bench: `bunx @hona/strobe init --target lib`."
  const everyBenchLeftOut = strobe.files.length === 0 && !strobe.skipped && strobe.configured && leftOutBenches.length > 0
  if (strobe.skipped) {
    out.push("Not assessed: the performance comparison was skipped on request.", ...(strobe.configured ? [] : [noConfig]))
  } else if (!strobe.configured) {
    out.push(`Not assessed: ${noConfig}`)
  } else if (strobe.files.length === 0 && !everyBenchLeftOut) {
    out.push("Not assessed: `strobe.json` exists but no `*.bench.ts` file was found.")
  }
  const benchLeftOut = leftOut("`*.bench.ts`", leftOutBenches, everyBenchLeftOut)
  if (benchLeftOut) out.push(benchLeftOut)
  for (const file of strobe.files) {
    const label = file.mode === "compare" ? `working tree against \`${report.repo.base}\`` : "the working tree against itself (A/A)"
    const open = file.experiment
      ? `; experiment \`${file.experiment}\` (open with \`strobe report experiment ${file.experiment} --open\`)`
      : ""
    out.push(`- \`${file.file}\`: **${file.status}**${file.warned ? " (warned)" : ""}, ${label}, ${(file.ms / 1000).toFixed(1)} s${open}`)
    // A call that failed left a `detail`; its report is then what it printed, not a report.
    if (file.report && (showDiagnostics || !file.detail)) out.push("", ...file.report.split("\n"))
    if (file.detail) {
      if (showDiagnostics) out.push("", "  ```", ...file.detail.split("\n").map((line) => `  ${line}`), "  ```")
      else out.push("", "  What the failed call printed is not in this comment; it is in the `proof-card` artifact.")
    }
  }
  if (strobe.files.some((file) => file.status === "unclear")) {
    out.push(
      "",
      "No decision was reached. Strobe will not guess: give each bench run at least 100 ms of work, or re-run on a quieter machine.",
    )
  }

  out.push("", "## Not covered", "")
  out.push("This card covers only the checks above. Unit tests, type-checking and lint are not run here.")
  return out.join("\n") + "\n"
}

function tearCell(tear: ProofReport["tear"]): string {
  if (tear.status === "none") return "not assessed"
  const tests = tear.files.flatMap((file) => file.tests)
  const runs = tests.reduce((sum, test) => sum + test.runs, 0)
  const failed = tests.reduce((sum, test) => sum + test.failed, 0)
  return `${tear.files.length} file${tear.files.length === 1 ? "" : "s"}, ${runs - failed}/${runs} runs passed`
}

function strobeCell(strobe: ProofReport["strobe"]): string {
  if (strobe.status === "none") return "not assessed"
  return strobe.files.map((file) => `${file.file}: ${file.status}${file.warned ? " (warned)" : ""}`).join("; ")
}

function describeTear(file: TearResult): string {
  return file.tests.map((test) => `${test.passed}/${test.runs} runs, ${test.steps} steps in all`).join(", ") || `no result (${file.ms} ms)`
}

/** Where a proof's two files go under `directory`: the card and the report. */
export const proofPaths = (directory: string): { card: string; json: string } => ({
  card: join(directory, "PROOF.md"),
  json: join(directory, "proof.json"),
})

export function writeProof(report: ProofReport, directory: string): { card: string; json: string } {
  const paths = proofPaths(directory)
  // The card first, then the report: a failed second write leaves a card without its report, which the
  // callers say (see `written` in fault.ts) instead of claiming that nothing is on disk.
  writeFileSync(paths.card, renderCard(report))
  writeFileSync(paths.json, JSON.stringify(report, null, 2) + "\n")
  return paths
}
