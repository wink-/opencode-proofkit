// Command-line entry: run a proof and write PROOF.md + proof.json into the repository.
//   bun src/cli.ts [--dir <path>] [--base <ref> | --no-base] [--runs <n>] [--skip-strobe] [--skip-tear]
//                  [--junit <path>] [--fail-on-partial]
// Exit code: 0 passed or partial, 1 failed, 2 inconclusive or unproven; 3 when --junit was asked for and
// the XML could not be written. With --fail-on-partial a partial proof exits 1 instead of 0: the verdict,
// the card and the other codes stay the same, and everything is written before the exit.
import { resolve } from "node:path"
import { exportJUnit } from "./junit"
import { proof, writeProof, type ProofOptions, type ProofReport, type Verdict } from "./proof"

export type CliOptions = ProofOptions & { junit?: string; failOnPartial?: boolean }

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

const GATE_NOTE = "exit: 1 (partial counts as a failure because --fail-on-partial is set)"

// Ends a proof: writes the card, prints the result lines, exports the JUnit XML when asked, and returns
// the exit code. Everything is written before the code is returned.
export function finish(
  report: ProofReport,
  options: Pick<CliOptions, "junit" | "failOnPartial">,
  io: ProofOutput = { log: (line) => console.log(line), error: (line) => console.error(line) },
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

if (import.meta.main) {
  try {
    const options = parseArgs(process.argv.slice(2))
    const report = await proof(options)
    process.exit(finish(report, options))
  } catch (error) {
    // A fault in the setup (an argument, a `.proofkitignore` line): said once, without a stack trace.
    console.error(`error: ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  }
}
