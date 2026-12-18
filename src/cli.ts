// Command-line entry: run a proof and write PROOF.md + proof.json into the repository.
//   bun src/cli.ts [--dir <path>] [--base <ref> | --no-base] [--runs <n>] [--skip-strobe] [--skip-tear]
// Exit code: 0 passed or partial, 1 failed, 2 inconclusive or unproven.
import { proof, writeProof, type ProofOptions } from "./proof"

function parse(args: string[]): ProofOptions & { dir?: string } {
  const options: ProofOptions & { dir?: string } = { directory: process.cwd() }
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    const value = () => {
      const next = args[++i]
      if (next === undefined) throw new Error(`${arg} needs a value`)
      return next
    }
    if (arg === "--dir") options.dir = value()
    else if (arg === "--base") options.base = value()
    else if (arg === "--no-base") options.base = null
    else if (arg === "--runs") options.runs = Number(value())
    else if (arg === "--skip-strobe") options.skipStrobe = true
    else if (arg === "--skip-tear") options.skipTear = true
    else throw new Error(`unknown option ${arg}`)
  }
  if (options.dir) options.directory = options.dir
  return options
}

const options = parse(process.argv.slice(2))
const report = await proof(options)
const paths = writeProof(report, report.repo.root)
console.log(`${report.verdict.toUpperCase()}: ${report.summary}`)
console.log(`card: ${paths.card}`)
process.exit(report.verdict === "failed" ? 1 : report.verdict === "passed" || report.verdict === "partial" ? 0 : 2)
