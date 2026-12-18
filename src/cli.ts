// Command-line entry: run a proof and write PROOF.md + proof.json into the repository.
//   bun src/cli.ts [--dir <path>] [--base <ref> | --no-base] [--runs <n>] [--skip-strobe] [--skip-tear]
// Exit code: 0 passed or partial, 1 failed, 2 inconclusive or unproven.
import { proof, writeProof, type ProofOptions } from "./proof"

export function parseArgs(args: string[], cwd = process.cwd()): ProofOptions {
  const options: ProofOptions = { directory: cwd }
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
    else throw new Error(`unknown option ${arg}`)
  }
  return options
}

if (import.meta.main) {
  const options = parseArgs(process.argv.slice(2))
  const report = await proof(options)
  const paths = writeProof(report, report.repo.root)
  console.log(`${report.verdict.toUpperCase()}: ${report.summary}`)
  console.log(`card: ${paths.card}`)
  process.exit(report.verdict === "failed" ? 1 : report.verdict === "passed" || report.verdict === "partial" ? 0 : 2)
}
