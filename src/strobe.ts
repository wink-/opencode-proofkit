import { relative } from "node:path"
import { bunPath, run, toolBin, type RunResult } from "./runner"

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

// The worst verdict in a set, by the priority order above; null when the list is empty.
export function worstStrobeStatus(statuses: StrobeStatus[]): StrobeStatus | null {
  for (const status of WORST) if (statuses.includes(status)) return status
  return null
}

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

// Reads strobe's stdout report and stderr/exit code into a StrobeResult.
export function parseStrobeOutput(
  output: { code: number | null; stdout: string; stderr: string },
  options: { file: string; mode: StrobeResult["mode"]; ms: number },
): StrobeResult {
  // Strobe writes progress to stderr and the markdown report to stdout, ending with the experiment id.
  const report = output.stdout.trim()
  const rows = report.split("\n")
  const primaries = rows.filter((row) => row.startsWith("★") && /%/.test(row)).map((row) => row.trimEnd())
  const warnings = rows.filter((row) => row.startsWith("! ") || row.startsWith("i ")).map((row) => row.trimEnd())
  const experiment = /^exp_[a-z0-9]+/m.exec(report)?.[0]

  const baseResult = {
    file: options.file,
    mode: options.mode,
    experiment,
    warned: /\(warned\)/.test(report),
    primaries,
    warnings,
    report,
    ms: options.ms,
  }
  if (output.code === 4) return { ...baseResult, status: "refused" }
  if (primaries.length === 0) return { ...baseResult, status: "error", detail: tail(output.stderr || output.stdout, 12) }
  const statuses = primaries.map(classify).filter((status): status is StrobeStatus => status !== null)
  return { ...baseResult, status: worstStrobeStatus(statuses) ?? "unclear" }
}

// Bench one file with strobe: the working tree against a base ref, or against itself when no base is given.
// Strobe exits 0 whenever it reached a verdict, 4 when it refused to give one.
export async function runStrobeBench(options: { directory: string; file: string; base?: string | null }): Promise<StrobeResult> {
  const { directory, file, base } = options
  const target = relative(directory, file)
  const mode: StrobeResult["mode"] = base ? "compare" : "aa"
  const args = [toolBin("@hona/strobe", "strobe"), "bench", target, "--head", ".", ...(base ? ["--base", base] : ["--aa"])]
  let result: RunResult
  try {
    result = await run(bunPath(), args, { cwd: directory, timeoutMs: 600_000 })
  } catch (error) {
    return {
      file: target,
      mode,
      status: "error",
      warned: false,
      primaries: [],
      warnings: [],
      report: "",
      ms: 0,
      detail: `could not start strobe: ${error instanceof Error ? error.message : String(error)}`,
    }
  }
  return parseStrobeOutput(result, { file: target, mode, ms: result.ms })
}
