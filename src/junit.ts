// JUnit XML export of a proof report, opt-in from the CLI with --junit <path>.
//
// One flat suite per file, the shape the common JUnit consumers expect (no nested suites):
//   <testsuites name="proofkit" tests failures errors skipped time>
//     <testsuite id name="<file>" package="tear|strobe" timestamp time tests failures errors skipped>
//       <properties>…</properties>
//       <testcase name classname>…</testcase>
//       <system-err>…</system-err>      (failures that match no failing test)
//     </testsuite>
//   </testsuites>
//
// A tear test is one testcase: nothing below it when it passed, <failure> when runs failed, <skipped>
// when it has no runs. A strobe bench is one testcase: better and same pass, worse is a <failure>, and
// unclear, refused and error are <error>. A check that was not assessed is one skipped placeholder case.
//
// Only structured result fields are written: paths, test ids, counts, times, failure messages, shrunk
// steps, replay commands, and strobe's primary/warning rows. Raw tool output (tear `detail`, the full
// strobe `report`) is left out, and every value is escaped, so the file is always well-formed XML.
import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import type { ProofReport } from "./proof"
import type { StrobeResult } from "./strobe"
import type { TearFailure, TearResult } from "./tear"

// XML 1.0 cannot hold most control characters or lone surrogates, escaped or not; they are dropped.
const ILLEGAL =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g

const clean = (value: string) => value.replace(ILLEGAL, "")

export function escapeText(value: string): string {
  return clean(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
}

export function escapeAttribute(value: string): string {
  return escapeText(value)
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")
    .replace(/\t/g, "&#9;")
    .replace(/\n/g, "&#10;")
    .replace(/\r/g, "&#13;")
}

const seconds = (ms: number): string => (Number.isFinite(ms) && ms > 0 ? (ms / 1000).toFixed(3) : "0.000")

// `2026-12-19T03:46:50`, the form the Ant/Jenkins schemas ask for (UTC, no zone).
function timestamp(generatedAt: string): string | null {
  const time = Date.parse(generatedAt)
  return Number.isNaN(time) ? null : new Date(time).toISOString().slice(0, 19)
}

type Kind = "pass" | "failure" | "error" | "skipped"
type Case = { name: string; kind: Kind; lines: string[] }
type Suite = {
  name: string
  package: "tear" | "strobe"
  ms: number
  properties: [string, string][]
  cases: Case[]
  // Failures of the file that belong to no failing test of it.
  stray: string
}

// A text element. One line stays inline; longer text keeps its lines verbatim, so the content is
// exactly the text (plus one closing newline).
function textBlock(indent: string, tag: string, attributes: string, text: string): string[] {
  const open = `${indent}<${tag}${attributes ? ` ${attributes}` : ""}>`
  const lines = escapeText(text).split("\n")
  if (lines.length === 1) return [`${open}${lines[0]}</${tag}>`]
  return [`${open}${lines[0]}`, ...lines.slice(1), `${indent}</${tag}>`]
}

function tally(cases: Case[]) {
  const count = (kind: Kind) => cases.filter((c) => c.kind === kind).length
  return { tests: cases.length, failures: count("failure"), errors: count("error"), skipped: count("skipped") }
}

function failureText(failure: TearFailure): string {
  const shrunk =
    failure.unshrunkSteps !== undefined && failure.unshrunkSteps > failure.steps.length
      ? ` (shrunk from ${failure.unshrunkSteps} steps)`
      : ""
  return [`${failure.message}${shrunk}`, ...failure.steps, `replay: ${failure.replay}`].join("\n")
}

const counts = (test: TearResult["tests"][number]) =>
  `runs: ${test.runs}, passed: ${test.passed}, failed: ${test.failed}, steps: ${test.steps}`

function tearSuite(file: TearResult): Suite {
  const failing = new Set(file.tests.filter((test) => test.failed > 0).map((test) => test.id))
  const belongs = (failure: TearFailure) => failure.test !== undefined && failing.has(failure.test)
  const cases: Case[] = file.tests.map((test) => {
    if (test.failed > 0) {
      const groups = file.failures.filter((failure) => failure.test === test.id).map(failureText)
      const message = escapeAttribute(`${test.failed} of ${test.runs} runs failed`)
      const detail = groups.length ? groups.join("\n\n") : "See PROOF.md for details."
      return {
        name: test.id,
        kind: "failure",
        lines: textBlock("      ", "failure", `message="${message}" type="tear"`, `${counts(test)}\n\n${detail}`),
      }
    }
    if (test.runs === 0) {
      return { name: test.id, kind: "skipped", lines: ['      <skipped message="no runs recorded"/>'] }
    }
    return { name: test.id, kind: "pass", lines: textBlock("      ", "system-out", "", counts(test)) }
  })
  if (file.status === "error") {
    cases.push({
      name: "tear",
      kind: "error",
      lines: textBlock(
        "      ",
        "error",
        'message="tear did not report results for this file" type="tear"',
        "See PROOF.md for details.",
      ),
    })
  }
  // The file failed although no test of it did: keep the suite's failure count true to the file status.
  if (file.status === "fail" && !cases.some((c) => c.kind === "failure")) {
    cases.push({
      name: "tear",
      kind: "failure",
      lines: textBlock(
        "      ",
        "failure",
        'message="tear reported a failure for this file" type="tear"',
        "See PROOF.md for details.",
      ),
    })
  }
  const stray = file.failures
    .filter((failure) => !belongs(failure))
    .map(failureText)
    .join("\n\n")
  return { name: file.file, package: "tear", ms: file.ms, properties: [], cases, stray }
}

// The one skipped case that stands for a check that ran nothing, and why: left out by `.proofkitignore`
// comes before "the project has none" (those files do exist), after a skip on request or a missing strobe.json
// (those alone keep the check from running).
function placeholder(report: ProofReport, check: "tear" | "strobe"): Suite {
  const leftOut = report.ignored?.[check === "tear" ? "tear" : "benches"].length ?? 0
  const message =
    check === "tear"
      ? report.tear.skipped
        ? "Not assessed: the model tests were skipped on request."
        : leftOut
          ? `Not assessed: every \`*.tear.ts\` file (${leftOut}) is left out by \`.proofkitignore\`.`
          : "Not assessed: this project has no tear tests."
      : report.strobe.skipped
        ? "Not assessed: the performance comparison was skipped on request."
        : !report.strobe.configured
          ? "Not assessed: this project has no strobe.json."
          : leftOut
            ? `Not assessed: every \`*.bench.ts\` file (${leftOut}) is left out by \`.proofkitignore\`.`
            : "Not assessed: strobe.json exists but no *.bench.ts file was found."
  return {
    name: check,
    package: check,
    ms: 0,
    properties: [],
    cases: [{ name: check, kind: "skipped", lines: [`      <skipped message="${escapeAttribute(message)}"/>`] }],
    stray: "",
  }
}

// How a bench verdict shows up in JUnit: null for a pass, else the element, its message and its text.
function strobeProblem(file: StrobeResult): { kind: "failure" | "error"; message: string } | null {
  if (file.status === "worse") {
    return {
      kind: "failure",
      message: file.mode === "compare" ? "performance is worse than the base" : "performance is worse than itself (A/A)",
    }
  }
  if (file.status === "unclear") return { kind: "error", message: "strobe could not reach a decision" }
  if (file.status === "refused") return { kind: "error", message: "strobe refused to give a verdict" }
  if (file.status === "error") return { kind: "error", message: "strobe did not produce a result" }
  return null
}

function strobeSuite(file: StrobeResult, report: ProofReport): Suite {
  const properties: [string, string][] = [
    ["strobe.status", file.warned ? `${file.status} (warned)` : file.status],
    ["strobe.mode", file.mode],
  ]
  if (file.mode === "compare" && report.repo.base) properties.push(["strobe.base", report.repo.base])
  if (file.experiment) properties.push(["strobe.experiment", file.experiment])

  const output = [...file.primaries, ...file.warnings]
  if (file.warned && file.warnings.length === 0) output.push("warned")
  const problem = strobeProblem(file)
  let lines: string[]
  if (!problem) {
    lines = output.length ? textBlock("      ", "system-out", "", output.join("\n")) : []
  } else {
    const detail = output.length ? output.join("\n") : "See PROOF.md for details."
    lines = textBlock(
      "      ",
      problem.kind,
      `message="${escapeAttribute(problem.message)}" type="strobe"`,
      `strobe: ${file.warned ? `${file.status} (warned)` : file.status}\n\n${detail}`,
    )
  }
  return { name: file.file, package: "strobe", ms: file.ms, properties, cases: [{ name: file.file, kind: problem?.kind ?? "pass", lines }], stray: "" }
}

function renderSuite(suite: Suite, id: number, stamp: string | null, verdict: string): string[] {
  const counts = tally(suite.cases)
  const attributes = [
    `id="${id}"`,
    `name="${escapeAttribute(suite.name)}"`,
    `package="${suite.package}"`,
    ...(stamp ? [`timestamp="${stamp}"`] : []),
    `time="${seconds(suite.ms)}"`,
    `tests="${counts.tests}"`,
    `failures="${counts.failures}"`,
    `errors="${counts.errors}"`,
    `skipped="${counts.skipped}"`,
  ]
  const lines = [`  <testsuite ${attributes.join(" ")}>`, "    <properties>"]
  for (const [name, value] of [["proofkit.verdict", verdict], ...suite.properties]) {
    lines.push(`      <property name="${escapeAttribute(name)}" value="${escapeAttribute(value)}"/>`)
  }
  lines.push("    </properties>")
  for (const c of suite.cases) {
    const attributes = `name="${escapeAttribute(c.name)}" classname="${escapeAttribute(suite.name)}"`
    if (c.lines.length === 0) lines.push(`    <testcase ${attributes}/>`)
    else lines.push(`    <testcase ${attributes}>`, ...c.lines, "    </testcase>")
  }
  if (suite.stray) lines.push(...textBlock("    ", "system-err", "", suite.stray))
  lines.push("  </testsuite>")
  return lines
}

export function renderJUnit(report: ProofReport): string {
  const suites: Suite[] = [
    ...(report.tear.files.length ? report.tear.files.map(tearSuite) : [placeholder(report, "tear")]),
    ...(report.strobe.files.length ? report.strobe.files.map((file) => strobeSuite(file, report)) : [placeholder(report, "strobe")]),
  ]
  const counts = tally(suites.flatMap((suite) => suite.cases))
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuites name="proofkit" tests="${counts.tests}" failures="${counts.failures}" errors="${counts.errors}" skipped="${counts.skipped}" time="${seconds(suites.reduce((sum, suite) => sum + suite.ms, 0))}">`,
    ...suites.flatMap((suite, id) => renderSuite(suite, id, timestamp(report.generatedAt), report.verdict)),
    "</testsuites>",
  ]
  return lines.join("\n") + "\n"
}

// Writes the report as JUnit XML and returns the absolute path. A relative path is taken from `base`
// (the current directory by default); missing parent directories are created.
export function exportJUnit(report: ProofReport, path: string, base = process.cwd()): string {
  const target = resolve(base, path)
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, renderJUnit(report), "utf8")
  return target
}
