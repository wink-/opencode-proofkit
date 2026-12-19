import { relative } from "node:path"
import { bunPath, run, toolBin, type RunResult } from "./runner"

export type TearFailure = {
  message: string
  replay: string
  // The steps tear kept after shrinking; `unshrunkSteps` is how many the failing run executed.
  steps: string[]
  unshrunkSteps?: number
  // Id of the test the failure came from; failures are listed per file, not per test.
  test?: string
}
export type TearResult = {
  file: string
  status: "pass" | "fail" | "error"
  tests: { id: string; runs: number; passed: number; failed: number; steps: number }[]
  failures: TearFailure[]
  ms: number
  detail?: string
}

type Failure = {
  kind?: { name?: string; message?: string }
  steps?: { index?: number; step?: unknown; reply?: unknown }[]
  replayToken?: string
  unshrunkSteps?: number
}
type TestLine = {
  testId?: string
  status?: string
  runs?: number
  passed?: number
  failedRuns?: number
  totalSteps?: number
  failures?: Failure[]
}

const tail = (text: string, lines: number) => text.trimEnd().split("\n").slice(-lines).join("\n")

// Reads the JSON lines tear prints for one target into a TearResult.
export function parseTearOutput(
  output: { code: number | null; stdout: string; stderr: string },
  target: string,
  ms: number,
): TearResult {
  const base = { file: target, tests: [], failures: [], ms }

  const tests = output.stdout
    .split("\n")
    .filter((line) => line.trimStart().startsWith("{"))
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as TestLine]
      } catch {
        return []
      }
    })
  if (tests.length === 0) {
    return { ...base, status: "error", detail: tail(output.stderr || output.stdout, 12) || `tear exited with ${output.code}` }
  }

  const failures: TearFailure[] = tests.flatMap((test) =>
    (test.failures ?? []).map((failure) => ({
      // The check's own name says what failed; "expected true, observed false" alone does not.
      message: [failure.kind?.name, failure.kind?.message].filter(Boolean).join(": ") || "failed",
      replay: `tear test ${target} --test ${test.testId} --replay ${failure.replayToken ?? ""}`.trimEnd(),
      steps: (failure.steps ?? []).map((step) => `${(step.index ?? 0) + 1}. ${JSON.stringify(step.step)} -> ${JSON.stringify(step.reply)}`),
      test: test.testId ?? target,
      ...(failure.unshrunkSteps === undefined ? {} : { unshrunkSteps: failure.unshrunkSteps }),
    })),
  )
  const failed = tests.some((test) => test.status === "fail" || (test.failedRuns ?? 0) > 0)
  return {
    ...base,
    status: failed ? "fail" : "pass",
    tests: tests.map((test) => ({
      id: test.testId ?? target,
      runs: test.runs ?? 0,
      passed: test.passed ?? 0,
      failed: test.failedRuns ?? 0,
      steps: test.totalSteps ?? 0,
    })),
    failures,
  }
}

// Runs one tear target (a *.tear.ts model test, a *.system.ts, or a Rust crate) and reads its JSON lines.
export async function runTear(options: { directory: string; file: string; runs?: number }): Promise<TearResult> {
  const { directory, file, runs } = options
  const target = relative(directory, file)
  const args = [toolBin("@anomaly/tear", "tear"), "test", target, "--json"]
  if (runs) args.push("--runs", String(runs))
  let result: RunResult
  try {
    result = await run(bunPath(), args, { cwd: directory, timeoutMs: 300_000 })
  } catch (error) {
    return {
      file: target,
      status: "error",
      tests: [],
      failures: [],
      ms: 0,
      detail: `could not start tear: ${error instanceof Error ? error.message : String(error)}`,
    }
  }
  return parseTearOutput(result, target, result.ms)
}
