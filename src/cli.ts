// Command-line entry: run a proof and write PROOF.md + proof.json into the repository.
//   bun run proof [--dir <path>] [--base <ref> | --no-base] [--runs <n>] [--skip-strobe] [--skip-tear]
//                 [--junit <path>] [--fail-on-partial]
//   bun run proof --help | --version
// Exit code: 0 passed or partial, 1 failed, 2 inconclusive or unproven; 3 when --junit was asked for and
// the XML could not be written. With --fail-on-partial a partial proof exits 1 instead of 0: the verdict,
// the card and the other codes stay the same, and everything is written before the exit.
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { exportJUnit } from "./junit"
import { proof, writeProof, type ProofOptions, type ProofReport, type Verdict } from "./proof"

export type CliOptions = ProofOptions & { junit?: string; failOnPartial?: boolean; help?: boolean; version?: boolean }

export function help(): string {
  return [
    "usage: bun run proof [options]",
    "       bun src/cli.ts [options]",
    "",
    "Runs every tear test and strobe bench of the repository, writes PROOF.md and proof.json there, and",
    "reports the verdict.",
    "",
    "options:",
    "  --dir <path>         the repository to prove (default: the working directory)",
    "  --base <ref>         the Git ref to compare performance against (default: the default branch)",
    "  --no-base            compare strobe's variant against itself (A/A) instead of a base",
    "  --runs <n>           runs per tear test (default: 50)",
    "  --skip-strobe        leave the strobe benches out",
    "  --skip-tear          leave the tear tests out",
    "  --junit <path>       also write the report as JUnit XML there, relative to the repository",
    "  --fail-on-partial    exit 1 on a partial proof",
    "  -h, --help           print this help and exit; nothing is run",
    "  -V, --version        print the version and exit; nothing is run",
    "",
    "exit code:",
    "  0  passed, or partial",
    "  1  failed; a partial proof with --fail-on-partial; a bad option or a fault in the setup",
    "  2  inconclusive or unproven",
    "  3  --junit was asked for and the XML could not be written",
  ].join("\n")
}

// The package's version, from the package.json beside `src/`. That is the same place in a checkout and
// in an installed package, because the package ships its sources.
export function version(): string {
  const info = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version?: unknown }
  return typeof info.version === "string" ? info.version : "unknown"
}

export function parseArgs(args: string[], cwd = process.cwd()): CliOptions {
  const options: CliOptions = { directory: cwd }
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    const value = () => {
      const next = args[++i]
      if (next === undefined) throw new Error(`${arg} needs a value`)
      return next
    }
    if (arg === "--dir") options.directory = value()
    else if (arg === "--base") options.base = value()
    else if (arg === "--no-base") options.base = null
    else if (arg === "--runs") {
      const raw = value()
      const runs = Number(raw)
      if (!Number.isInteger(runs) || runs < 1) throw new Error(`--runs needs a positive integer, got ${raw}`)
      options.runs = runs
    } else if (arg === "--skip-strobe") options.skipStrobe = true
    else if (arg === "--skip-tear") options.skipTear = true
    else if (arg === "--junit") {
      const path = value()
      if (!path.trim()) throw new Error(`--junit needs a path, got ${JSON.stringify(path)}`)
      options.junit = path
    } else if (arg === "--fail-on-partial") options.failOnPartial = true
    else if (arg === "--help" || arg === "-h") options.help = true
    else if (arg === "--version" || arg === "-V") options.version = true
    else throw new Error(`unknown option ${arg}`)
  }
  return options
}

// 0 passed or partial, 1 failed, 2 inconclusive or unproven. With --fail-on-partial, partial exits 1 as well:
// the proof itself is not changed, only what its exit code says.
export function exitCode(verdict: Verdict, failOnPartial = false): number {
  if (verdict === "failed") return 1
  if (verdict === "passed") return 0
  if (verdict === "partial") return failOnPartial ? 1 : 0
  return 2
}

export type ProofOutput = { log: (line: string) => void; error: (line: string) => void }

export const consoleOutput: ProofOutput = { log: (line) => console.log(line), error: (line) => console.error(line) }

const GATE_NOTE = "exit: 1 (partial counts as a failure because --fail-on-partial is set)"

// Ends a proof: writes the card, prints the result lines, exports the JUnit XML when asked, and returns
// the exit code. Everything is written before the code is returned.
export function finish(
  report: ProofReport,
  options: Pick<CliOptions, "junit" | "failOnPartial">,
  io: ProofOutput = consoleOutput,
): number {
  const paths = writeProof(report, report.repo.root)
  io.log(`${report.verdict.toUpperCase()}: ${report.summary}`)
  io.log(`card: ${paths.card}`)
  let code = exitCode(report.verdict, options.failOnPartial)
  if (options.junit) {
    // A relative path sits beside the card, in the repository that was checked, wherever the CLI ran from.
    const target = resolve(report.repo.root, options.junit)
    try {
      io.log(`junit: ${exportJUnit(report, target)}`)
    } catch (error) {
      // Not `junit: `, so the action script does not read the error as the report path.
      io.error(`junit error: could not write ${target}: ${error instanceof Error ? error.message : String(error)}`)
      code = 3
    }
  }
  // Said only when the gate is what makes the run fail: after a failed JUnit export (exit 3) partial did
  // not cause it. Lower-case, so the action script does not read this line as the verdict.
  if (code === 1 && options.failOnPartial && report.verdict === "partial") io.log(GATE_NOTE)
  return code
}

// The command. --help and --version are answered before anything is run: no proof, no card. A bad option
// is one `error:` line and exit 1, as is a fault in the setup; nothing gets a stack trace.
export async function main(argv: string[] = process.argv.slice(2), io: ProofOutput = consoleOutput): Promise<number> {
  let options: CliOptions
  try {
    options = parseArgs(argv)
  } catch (error) {
    io.error(`error: ${error instanceof Error ? error.message : String(error)}`)
    return 1
  }
  try {
    if (options.help) {
      // One line per call, as `finish` reports: `io` is a line at a time.
      for (const line of help().split("\n")) io.log(line)
      return 0
    }
    if (options.version) {
      io.log(version())
      return 0
    }
    return finish(await proof(options), options, io)
  } catch (error) {
    // A fault in the setup (a `.proofkitignore` line, a directory that cannot be read): said once.
    io.error(`error: ${error instanceof Error ? error.message : String(error)}`)
    return 1
  }
}

if (import.meta.main) process.exit(await main())
