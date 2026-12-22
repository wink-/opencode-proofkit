import { choice, expect, host, test } from "@anomaly/tear/mbt"
import { renderCard, type ProofReport } from "../src/proof"
import type { StrobeResult } from "../src/strobe"
import type { TearResult } from "../src/tear"

type Action = { Render: { name: string; report: ProofReport; diagnostics?: boolean } }
type Reply = { name: string; card: string }
type App = { replies: Reply[] }
type Snap = { count: number }

// The host calls the real card renderer; it holds no expectations of its own.
const cardHost = host<App, Action, Reply, Snap>({
  open: () => ({ replies: [] }),
  act(app, action) {
    const reply = { name: action.Render.name, card: renderCard(action.Render.report, { diagnostics: action.Render.diagnostics }) }
    app.replies.push(reply)
    return reply
  },
  observe: (app) => ({ count: app.replies.length }),
})

const tearFile = (overrides: Partial<TearResult> = {}): TearResult => ({
  file: "tests/a.tear.ts",
  status: "pass",
  tests: [{ id: "a", runs: 50, passed: 50, failed: 0, steps: 300 }],
  failures: [],
  ms: 900,
  ...overrides,
})

const strobeFile = (overrides: Partial<StrobeResult> = {}): StrobeResult => ({
  file: "perf/a.bench.ts",
  mode: "compare",
  status: "same",
  warned: false,
  primaries: [],
  warnings: [],
  report: "",
  ms: 15000,
  ...overrides,
})

const makeReport = (overrides: Partial<ProofReport> & Pick<ProofReport, "verdict" | "summary">): ProofReport => ({
  schema: 1,
  generatedAt: "2026-12-18T00:00:00.000Z",
  repo: {
    root: "/work/repo",
    name: "repo",
    branch: "main",
    commit: "abc1234567",
    dirty: false,
    base: "origin/main",
  },
  tear: { status: "pass", files: [tearFile()], skipped: false },
  strobe: { status: "none", configured: false, files: [], skipped: false },
  ...overrides,
})

// A bench whose strobe call printed to stdout and to stderr and read no metrics: as `parseStrobeOutput` keeps
// it, the stdout is the report and the stderr the detail.
const failedBenchReport = (): ProofReport =>
  makeReport({
    verdict: "failed",
    summary: "At least one check failed. See the failing check below.",
    strobe: {
      status: "fail",
      configured: true,
      skipped: false,
      files: [
        strobeFile({
          file: "perf/crash.bench.ts",
          status: "error",
          report: "STDOUT-SECRET from the failed call",
          detail: "STDERR-SECRET from the failed call",
          ms: 0,
        }),
      ],
    },
  })

const scenarios: { name: string; report: ProofReport; diagnostics?: boolean }[] = [
  {
    name: "no-checks",
    report: makeReport({
      verdict: "unproven",
      summary: "Nothing was checked: this project has no tear tests and this project has no strobe bench.",
      tear: { status: "none", files: [], skipped: false },
      strobe: { status: "none", configured: false, files: [], skipped: false },
    }),
  },
  {
    name: "skipped-configured",
    report: makeReport({
      verdict: "unproven",
      summary:
        "Nothing was checked: the model tests were skipped on request and the performance comparison was skipped on request.",
      tear: { status: "none", files: [], skipped: true },
      strobe: { status: "none", configured: true, files: [], skipped: true },
    }),
  },
  {
    name: "skipped-not-configured",
    report: makeReport({
      verdict: "unproven",
      summary:
        "Nothing was checked: the model tests were skipped on request and the performance comparison was skipped on request.",
      tear: { status: "none", files: [], skipped: true },
      strobe: { status: "none", configured: false, files: [], skipped: true },
    }),
  },
  {
    name: "tear-failure",
    report: makeReport({
      verdict: "failed",
      summary: "At least one check failed. See the failing check below.",
      tear: {
        status: "fail",
        skipped: false,
        files: [
          tearFile({
            status: "fail",
            tests: [{ id: "a", runs: 50, passed: 48, failed: 2, steps: 123 }],
            failures: [
              {
                message: "expect: value equals 1",
                replay: "tear test tests/a.tear.ts --test a --replay tpbt1_token",
                steps: ['1. {"n":1} -> {"n":2}', '2. {"n":2} -> {"n":3}'],
                unshrunkSteps: 9,
              },
              {
                message: "expect: other",
                replay: "tear test tests/a.tear.ts --test a --replay tpbt1_other",
                steps: ["1. {} -> {}", "2. {} -> {}"],
                unshrunkSteps: 2,
              },
            ],
            detail: "extra detail line",
            ms: 1200,
          }),
        ],
      },
    }),
  },
  {
    name: "strobe-unclear",
    report: makeReport({
      verdict: "inconclusive",
      summary: "Nothing failed, but a check could not reach a decision.",
      strobe: {
        status: "error",
        configured: true,
        skipped: false,
        files: [
          strobeFile({
            status: "unclear",
            report: "★ cpu.work            3,896 µs  3,880 µs    +0.2%  −4% … +6%  unclear (underpowered)",
            ms: 12345,
          }),
        ],
      },
    }),
  },
  {
    name: "strobe-worse-experiment",
    report: makeReport({
      verdict: "failed",
      summary: "At least one check failed. See the failing check below.",
      strobe: {
        status: "fail",
        configured: true,
        skipped: false,
        files: [
          strobeFile({
            status: "worse",
            warned: true,
            experiment: "exp_abc123",
            report: "report body line",
            detail: "stderr detail line",
            ms: 28000,
          }),
        ],
      },
    }),
  },
  // A bench whose call failed printed to stdout and to stderr; `report` and `detail` are the two. The card on
  // disk keeps them. The card a pull request comment is made from (`diagnostics: false`) leaves both out.
  {
    name: "failed-bench-stdout-kept",
    report: failedBenchReport(),
  },
  {
    name: "failed-bench-stdout-left-out",
    report: failedBenchReport(),
    diagnostics: false,
  },
  // A verdict's report and a refusal's report are strobe's own: they stay with the diagnostics off as well.
  {
    name: "verdict-and-refusal-reports-kept",
    report: makeReport({
      verdict: "failed",
      summary: "At least one check failed. See the failing check below.",
      strobe: {
        status: "fail",
        configured: true,
        skipped: false,
        files: [
          strobeFile({ file: "perf/refused.bench.ts", status: "refused", report: "strobe refused: the base commit has no such bench", ms: 1200 }),
          strobeFile({ file: "perf/slow.bench.ts", status: "worse", report: "★ cpu.work            3,896 µs  4,900 µs    +25.8%  +20% … +30%  worse", ms: 28000 }),
        ],
      },
    }),
    diagnostics: false,
  },
  {
    name: "dirty-no-base-empty-bench",
    report: makeReport({
      verdict: "partial",
      summary: "Some checks passed; the others were not assessed.",
      repo: {
        root: "/work/repo",
        name: "repo",
        branch: "feature",
        commit: "def9876543",
        dirty: true,
        base: null,
      },
      tear: { status: "pass", skipped: false, files: [tearFile({ tests: [] })] },
      strobe: { status: "none", configured: true, files: [], skipped: false },
    }),
  },
  {
    name: "strobe-aa-mode",
    report: makeReport({
      verdict: "passed",
      summary: "The model tests passed and performance is not worse than the base.",
      strobe: {
        status: "pass",
        configured: true,
        skipped: false,
        files: [strobeFile({ mode: "aa", status: "same", ms: 8700 })],
      },
    }),
  },
  {
    // Some files of each kind were left out: said in Context and in each section, next to what did run.
    name: "some-left-out",
    report: makeReport({
      verdict: "partial",
      summary: "Some checks passed; the others were not assessed.",
      strobe: {
        status: "pass",
        configured: true,
        skipped: false,
        files: [strobeFile({ status: "better" })],
      },
      ignored: { tear: ["tests/slow.tear.ts", "tests/vendored/a.tear.ts"], benches: ["perf/big.bench.ts"] },
    }),
  },
  {
    // Every tear test was left out: the section says so, not that none was found.
    name: "all-tear-left-out",
    report: makeReport({
      verdict: "unproven",
      summary:
        "Nothing was checked: every model test is left out by `.proofkitignore` (2 files) and this project has no strobe bench.",
      tear: { status: "none", files: [], skipped: false },
      ignored: { tear: ["a.tear.ts", "vendor/b.tear.ts"], benches: [] },
    }),
  },
  {
    name: "all-benches-left-out",
    report: makeReport({
      verdict: "partial",
      summary: "Some checks passed; the others were not assessed.",
      strobe: { status: "none", configured: true, files: [], skipped: false },
      ignored: { tear: [], benches: ["perf/a.bench.ts"] },
    }),
  },
  {
    // A skip on request is the stronger reason; the left-out files are still named.
    name: "skipped-and-left-out",
    report: makeReport({
      verdict: "unproven",
      summary:
        "Nothing was checked: the model tests were skipped on request and the performance comparison was skipped on request.",
      tear: { status: "none", files: [], skipped: true },
      strobe: { status: "none", configured: true, files: [], skipped: true },
      ignored: { tear: ["tests/a.tear.ts"], benches: ["perf/a.bench.ts"] },
    }),
  },
  {
    name: "long-left-out-list",
    report: makeReport({
      verdict: "unproven",
      summary:
        "Nothing was checked: every model test is left out by `.proofkitignore` (25 files) and this project has no strobe bench.",
      tear: { status: "none", files: [], skipped: false },
      ignored: { tear: Array.from({ length: 25 }, (_, index) => `tests/t${index}.tear.ts`), benches: [] },
    }),
  },
]

const has = (card: string, needle: string, label: string) => expect(card.includes(needle), label).toEqual(true)
const lacks = (card: string, needle: string, label: string) => expect(card.includes(needle), label).toEqual(false)
// The line a card for a pull request comment leaves in place of what a failed call printed.
const LEFT_OUT_NOTE = "What the failed call printed is not in this comment; it is in the `proof-card` artifact."

export default test<Action, { rendered: number }, { card: typeof cardHost }>({
  id: "proofkit-card",
  description:
    "Proof cards state the verdict, context, results, skipped/missing checks, what .proofkitignore left out, failures, and not-covered note; a card made for a pull request comment leaves out what a failed call printed, to either stream",
  maxSteps: 16,
  hosts: { card: cardHost },
  state: () => ({ rendered: 0 }),
  choices: () => scenarios.map((scenario) => choice<Action>({ Render: scenario })),
  act(w, action) {
    w.state.rendered += 1
    w.hosts.card.send(action)
  },
  check(w) {
    w.apps.card.replies.forEach(({ name, card }) => {
      has(card, "# Proof card\n", `${name}: title`)
      has(card, "## Context\n", `${name}: context section`)
      has(card, "- Generated 2026-12-18T00:00:00.000Z", `${name}: timestamp`)
      has(
        card,
        "## Not covered\n\nThis card covers only the checks above. Unit tests, type-checking and lint are not run here.",
        `${name}: not covered note`,
      )
      if (name === "no-checks") {
        has(
          card,
          "**UNPROVEN.** Nothing was checked: this project has no tear tests and this project has no strobe bench.",
          `${name}: verdict line`,
        )
        has(card, "| Model tests | tear | not assessed |", `${name}: tear row`)
        has(card, "| Performance | strobe | not assessed |", `${name}: strobe row`)
        has(
          card,
          "- Repository `repo`, branch `main`, commit `abc1234567`\n",
          `${name}: clean repo context`,
        )
        has(card, "- Base for the performance comparison: `origin/main`", `${name}: base context`)
        has(card, "Not assessed: no `*.tear.ts` test was found.", `${name}: no tear files`)
        has(
          card,
          "Not assessed: This project has no `strobe.json`. To add a bench: `bunx @hona/strobe init --target lib`.",
          `${name}: no strobe config`,
        )
      }
      if (name === "skipped-configured") {
        has(card, "Not assessed: the model tests were skipped on request.", `${name}: tear skipped`)
        has(card, "Not assessed: the performance comparison was skipped on request.", `${name}: strobe skipped`)
        lacks(card, "This project has no `strobe.json`", `${name}: configured strobe is not called missing`)
        lacks(card, "this project has no tear tests", `${name}: skipped tear is not called missing`)
      }
      if (name === "skipped-not-configured") {
        has(card, "Not assessed: the performance comparison was skipped on request.", `${name}: strobe skipped`)
        has(
          card,
          "This project has no `strobe.json`. To add a bench: `bunx @hona/strobe init --target lib`.",
          `${name}: missing config still noted`,
        )
      }
      if (name === "tear-failure") {
        has(card, "**FAILED.** At least one check failed. See the failing check below.", `${name}: verdict line`)
        has(card, "| Model tests | tear | 1 file, 48/50 runs passed |", `${name}: tear summary row`)
        has(card, "- `tests/a.tear.ts`: **fail** 48/50 runs, 123 steps in all", `${name}: failing file line`)
        has(card, "  - expect: value equals 1 (shrunk from 9 steps)", `${name}: shrunk failure`)
        has(card, '  1. {"n":1} -> {"n":2}', `${name}: failure step`)
        has(card, "  Replay: `tear test tests/a.tear.ts --test a --replay tpbt1_token`", `${name}: replay command`)
        has(card, "  - expect: other\n", `${name}: second failure message`)
        lacks(card, "shrunk from 2 steps", `${name}: unshrunk failure has no shrunk note`)
        has(card, "  extra detail line", `${name}: detail`)
      }
      if (name === "strobe-unclear") {
        has(card, "**INCONCLUSIVE.** Nothing failed, but a check could not reach a decision.", `${name}: verdict line`)
        has(card, "| Performance | strobe | perf/a.bench.ts: unclear |", `${name}: strobe summary row`)
        has(
          card,
          "- `perf/a.bench.ts`: **unclear**, working tree against `origin/main`, 12.3 s",
          `${name}: unclear file line`,
        )
        has(card, "★ cpu.work", `${name}: strobe report`)
        has(
          card,
          "No decision was reached. Strobe will not guess: give each bench run at least 100 ms of work, or re-run on a quieter machine.",
          `${name}: unclear note`,
        )
      }
      if (name === "strobe-worse-experiment") {
        has(card, "| Performance | strobe | perf/a.bench.ts: worse (warned) |", `${name}: strobe summary row`)
        has(
          card,
          "- `perf/a.bench.ts`: **worse** (warned), working tree against `origin/main`, 28.0 s; experiment `exp_abc123` (open with `strobe report experiment exp_abc123 --open`)",
          `${name}: worse file line`,
        )
        has(card, "report body line", `${name}: strobe report body`)
        has(card, "  stderr detail line", `${name}: strobe detail`)
      }
      if (name === "failed-bench-stdout-kept") {
        has(card, "- `perf/crash.bench.ts`: **error**, working tree against `origin/main`, 0.0 s", `${name}: the failed bench is named`)
        has(card, "STDOUT-SECRET from the failed call", `${name}: the card on disk keeps the stdout`)
        has(card, "  STDERR-SECRET from the failed call", `${name}: the card on disk keeps the stderr`)
        lacks(card, LEFT_OUT_NOTE, `${name}: nothing is left out of the card on disk`)
      }
      if (name === "failed-bench-stdout-left-out") {
        has(card, "- `perf/crash.bench.ts`: **error**, working tree against `origin/main`, 0.0 s", `${name}: the failed bench is still named`)
        lacks(card, "STDOUT-SECRET", `${name}: the stdout is not published`)
        lacks(card, "STDERR-SECRET", `${name}: the stderr is not published`)
        expect(card.split(LEFT_OUT_NOTE).length - 1, `${name}: one line in its place`).toEqual(1)
      }
      if (name === "verdict-and-refusal-reports-kept") {
        has(card, "strobe refused: the base commit has no such bench", `${name}: a refusal's report stays`)
        has(card, "★ cpu.work", `${name}: a verdict's report stays`)
        lacks(card, LEFT_OUT_NOTE, `${name}: nothing is left out`)
      }
      if (name === "dirty-no-base-empty-bench") {
        has(
          card,
          "- Repository `repo`, branch `feature`, commit `def9876543`, with uncommitted changes",
          `${name}: dirty context`,
        )
        has(card, "- Base for the performance comparison: none found", `${name}: no base context`)
        has(card, "- `tests/a.tear.ts`: **passed** no result (900 ms)", `${name}: empty tear tests fallback`)
        has(
          card,
          "Not assessed: `strobe.json` exists but no `*.bench.ts` file was found.",
          `${name}: configured without benches`,
        )
      }
      if (name === "strobe-aa-mode") {
        has(card, "| Performance | strobe | perf/a.bench.ts: same |", `${name}: strobe summary row`)
        has(
          card,
          "- `perf/a.bench.ts`: **same**, the working tree against itself (A/A), 8.7 s",
          `${name}: aa file line`,
        )
        lacks(card, "experiment `", `${name}: no experiment note without an id`)
      }
      if (name === "some-left-out") {
        has(card, "- Left out by `.proofkitignore`: 2 model test files, 1 bench file\n", `${name}: counted in Context`)
        has(
          card,
          "2 files (`*.tear.ts`) left out by `.proofkitignore`, not run: `tests/slow.tear.ts`, `tests/vendored/a.tear.ts`.\n",
          `${name}: named under Model tests`,
        )
        has(
          card,
          "1 file (`*.bench.ts`) left out by `.proofkitignore`, not run: `perf/big.bench.ts`.\n",
          `${name}: named under Performance`,
        )
        lacks(card, "Not assessed: no `*.tear.ts` test was found.", `${name}: what ran is still reported`)
        lacks(card, "is left out by `.proofkitignore`:", `${name}: not everything was left out`)
      }
      if (name === "all-tear-left-out") {
        has(
          card,
          "## Model tests\n\nNot assessed: every `*.tear.ts` file (2) is left out by `.proofkitignore`: `a.tear.ts`, `vendor/b.tear.ts`.\n",
          `${name}: the section says why nothing ran`,
        )
        lacks(card, "no `*.tear.ts` test was found", `${name}: the tests exist`)
        has(card, "- Left out by `.proofkitignore`: 2 model test files\n", `${name}: counted in Context`)
        has(card, "Not assessed: This project has no `strobe.json`.", `${name}: strobe is a separate matter`)
        lacks(card, "*.bench.ts", `${name}: no bench was left out`)
      }
      if (name === "all-benches-left-out") {
        has(
          card,
          "Not assessed: every `*.bench.ts` file (1) is left out by `.proofkitignore`: `perf/a.bench.ts`.\n",
          `${name}: the section says why nothing ran`,
        )
        lacks(card, "no `*.bench.ts` file was found", `${name}: the benches exist`)
        has(card, "- Left out by `.proofkitignore`: 1 bench file\n", `${name}: counted in Context`)
        lacks(card, "*.tear.ts", `${name}: no tear test was left out`)
      }
      if (name === "skipped-and-left-out") {
        has(card, "## Model tests\n\nNot assessed: the model tests were skipped on request.\n", `${name}: the request comes first`)
        has(card, "1 file (`*.tear.ts`) left out by `.proofkitignore`, not run: `tests/a.tear.ts`.\n", `${name}: still named`)
        has(card, "Not assessed: the performance comparison was skipped on request.\n", `${name}: strobe too`)
        has(card, "1 file (`*.bench.ts`) left out by `.proofkitignore`, not run: `perf/a.bench.ts`.\n", `${name}: still named`)
        lacks(card, "is left out by `.proofkitignore`:", `${name}: the skip, not the file, is why nothing ran`)
      }
      if (name === "long-left-out-list") {
        has(card, "every `*.tear.ts` file (25) is left out by `.proofkitignore`: ", `${name}: the count is right`)
        has(card, "`tests/t19.tear.ts`, and 5 more, all under `ignored` in `proof.json`.\n", `${name}: twenty named, the rest counted`)
        lacks(card, "`tests/t20.tear.ts`", `${name}: the list is capped`)
      }
    })
  },
})
