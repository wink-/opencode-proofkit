import { relative } from "node:path"
import { run, toolBin } from "./runner"

export type StrobeStatus = "better" | "same" | "worse" | "unclear" | "refused" | "error"
export type StrobeResult = {
  file: string
  mode: "compare" | "aa"
  status: StrobeStatus
  experiment?: string
  warned: boolean
  primaries: string[]
  warnings: string[]
  report: string
  ms: number
  detail?: string
}

const tail = (text: string, lines: number) => text.trimEnd().split("\n").slice(-lines).join("\n")
const WORST: StrobeStatus[] = ["error", "refused", "worse", "unclear", "same", "better"]

// The verdict cell is the last column of a metrics row, e.g. "more (warned)", "better in 8 of 8 pairs".
export function classify(row: string): StrobeStatus | null {
  const cell = row.split(/\s{2,}/).pop() ?? ""
  if (/refused/i.test(cell)) return "refused"
  if (/unclear|underpowered|undecided/i.test(cell)) return "unclear"
  if (/\bno worse\b/i.test(cell)) return "same"
  if (/\b(more|slower|worse)\b/i.test(cell)) return "worse"
  if (/\b(less|faster|better)\b/i.test(cell)) return "better"
  if (/\bsame\b/i.test(cell)) return "same"
  return null
}

// Bench one file with strobe: the working tree against a base ref, or against itself when no base is given.
// Strobe exits 0 whenever it reached a verdict, 4 when it refused to give one.
export async function runStrobeBench(options: { directory: string; file: string; base?: string | null }): Promise<StrobeResult> {
  const { directory, file, base } = options
  const target = relative(directory, file)
  const mode: StrobeResult["mode"] = base ? "compare" : "aa"
  const args = [toolBin("@hona/strobe", "strobe"), "bench", target, "--head", ".", ...(base ? ["--base", base] : ["--aa"])]
  const result = await run(process.execPath, args, { cwd: directory, timeoutMs: 600_000 })

  // Strobe writes progress to stderr and the markdown report to stdout, ending with the experiment id.
  const report = result.stdout.trim()
  const rows = report.split("\n")
  const primaries = rows.filter((row) => row.startsWith("★") && /%/.test(row)).map((row) => row.trimEnd())
  const warnings = rows.filter((row) => row.startsWith("! ") || row.startsWith("i ")).map((row) => row.trimEnd())
  const experiment = /^exp_[a-z0-9]+/m.exec(report)?.[0]

  const baseResult = {
    file: target,
    mode,
    experiment,
    warned: /\(warned\)/.test(report),
    primaries,
    warnings,
    report,
    ms: result.ms,
  }
  if (result.code === 4) return { ...baseResult, status: "refused" }
  if (primaries.length === 0) return { ...baseResult, status: "error", detail: tail(result.stderr || result.stdout, 12) }
  const statuses = primaries.map(classify).filter((status): status is StrobeStatus => status !== null)
  const status = statuses.sort((a, b) => WORST.indexOf(b) - WORST.indexOf(a))[0] ?? "unclear"
  return { ...baseResult, status }
}
