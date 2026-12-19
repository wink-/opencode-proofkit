import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { isAbsolute, join } from "node:path"
import { choice, expect, host, test } from "@anomaly/tear/mbt"
import { escapeAttribute, escapeText, exportJUnit, renderJUnit } from "../src/junit"
import type { ProofReport } from "../src/proof"
import type { StrobeResult } from "../src/strobe"
import type { TearResult } from "../src/tear"

const root = mkdtempSync(join(tmpdir(), "proofkit-junit-"))
process.once("exit", () => rmSync(root, { recursive: true, force: true }))

// Minimal well-formedness check for the documents proofkit emits: a declaration, elements with
// double-quoted attributes, and text; no DTD, comments or CDATA. Null when the document is well-formed.
function wellFormed(xml: string): string | null {
  const tag =
    /<\?xml [^>]*\?>|<\/([A-Za-z][\w.-]*)>|<([A-Za-z][\w:-]*)((?:\s+[A-Za-z][\w:-]*="[^"]*")*)\s*(\/?)>|([^<]+)/g
  const stack: string[] = []
  let position = 0
  for (const match of xml.matchAll(tag)) {
    if (match.index !== position) return `markup at ${position}`
    position = match.index + match[0].length
    const [, closing, opening, , selfClosing, text] = match
    if (text !== undefined) {
      if (/&(?!amp;|lt;|gt;|quot|apos|#\d+|#x[0-9A-Fa-f]+);/.test(text)) return `entity at ${match.index}`
      continue
    }
    if (closing !== undefined) {
      if (stack.pop() !== closing) return `closing ${closing} at ${match.index}`
      continue
    }
    if (opening !== undefined && !selfClosing) stack.push(opening)
  }
  if (position !== xml.length) return `unparsed from ${position}`
  return stack.length ? `unclosed ${stack.join(", ")}` : null
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }

// The reverse of escapeText/escapeAttribute, for round-trip checks.
function unescapeXml(value: string): string {
  return value.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[0-9A-Fa-f]+);/g, (whole, entity: string) =>
    entity[0] === "#"
      ? String.fromCodePoint(entity[1] === "x" ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10))
      : (ENTITIES[entity] ?? whole),
  )
}

const count = (xml: string, needle: string) => xml.split(needle).length - 1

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
  repo: { root: "/work/repo", name: "repo", branch: "main", commit: "abc1234567", dirty: false, base: "origin/main" },
  tear: { status: "pass", files: [tearFile()], skipped: false },
  strobe: { status: "none", configured: false, files: [], skipped: false },
  ...overrides,
})

const PASSED = "The model tests passed and performance is not worse than the base."
const FAILED = "At least one check failed. See the failing check below."
const PARTIAL = "Some checks passed; the others were not assessed."
const UNPROVEN = "Nothing was checked: this project has no tear tests and this project has no strobe bench."

const noStrobe = { status: "none" as const, configured: false, files: [], skipped: false }
const noTear = { status: "none" as const, files: [], skipped: false }

const WEIRD_ID = 'a <b> & "c" \'d\' e]]>'
const WEIRD_FILE = 'tests/<a> & "b".tear.ts'
const weirdSteps = ['1. {"a":"<b>&"} -> {"c":"\'d\'"}', "2. tab\there", "3. \u0001 dropped \u{1F600} kept \uD800 lone \uDC00"]
const weirdStep3 = "3.  dropped \u{1F600} kept  lone "

const scenarios: { name: string; report: ProofReport }[] = [
  {
    name: "all-pass",
    report: makeReport({
      verdict: "partial",
      summary: PARTIAL,
      tear: {
        status: "pass",
        skipped: false,
        files: [
          tearFile({
            tests: [
              { id: "a", runs: 50, passed: 50, failed: 0, steps: 300 },
              { id: "b", runs: 50, passed: 50, failed: 0, steps: 120 },
            ],
            ms: 900,
          }),
          tearFile({ file: "tests/b.system.ts", tests: [{ id: "c", runs: 10, passed: 10, failed: 0, steps: 40 }], ms: 600 }),
        ],
      },
    }),
  },
  {
    name: "tear-failure",
    report: makeReport({
      verdict: "failed",
      summary: FAILED,
      tear: {
        status: "fail",
        skipped: false,
        files: [
          tearFile({
            status: "fail",
            ms: 1200,
            tests: [{ id: "a", runs: 50, passed: 48, failed: 2, steps: 123 }],
            detail: "RAW-TEAR-LOG: stderr tail",
            failures: [
              {
                message: "expect: value equals 1",
                replay: "tear test tests/a.tear.ts --test a --replay tpbt1_token",
                steps: ['1. {"n":1} -> {"n":2}', '2. {"n":2} -> {"n":3}'],
                unshrunkSteps: 9,
                test: "a",
              },
              { message: "expect: other", replay: "tear test tests/a.tear.ts --test a --replay tpbt1_other", steps: ["1. {} -> {}", "2. {} -> {}"], unshrunkSteps: 2, test: "a" },
              // Belongs to no failing test of the file: reported at the suite level instead.
              { message: "stray failure message", replay: "tear test tests/a.tear.ts --test zzz --replay t9", steps: ['1. {"z":1} -> {"z":2}'], test: "zzz" },
            ],
          }),
        ],
      },
    }),
  },
  {
    name: "escaping",
    report: makeReport({
      verdict: "failed",
      summary: FAILED,
      repo: { root: "/work/repo", name: 're<po>&', branch: 'feat "x"', commit: "abc1234567", dirty: false, base: null },
      tear: {
        status: "fail",
        skipped: false,
        files: [
          tearFile({
            file: WEIRD_FILE,
            status: "fail",
            ms: 1234,
            tests: [{ id: WEIRD_ID, runs: 50, passed: 48, failed: 2, steps: 123 }],
            detail: "RAW-TEAR-LOG <&>",
            failures: [
              {
                message: 'expect: "x" < y && z',
                replay: `tear test ${WEIRD_FILE} --test a --replay tpbt1_<&>`,
                steps: weirdSteps,
                unshrunkSteps: 9,
                test: WEIRD_ID,
              },
            ],
          }),
        ],
      },
    }),
  },
  {
    name: "tear-error",
    report: makeReport({
      verdict: "inconclusive",
      summary: "Nothing failed, but a check could not reach a decision.",
      tear: { status: "error", skipped: false, files: [tearFile({ status: "error", tests: [], detail: "RAW-TEAR-LOG: tear exited with 1" })] },
    }),
  },
  {
    name: "tear-skipped",
    report: makeReport({ verdict: "unproven", summary: UNPROVEN, tear: { ...noTear, skipped: true } }),
  },
  {
    name: "tear-none",
    report: makeReport({ verdict: "unproven", summary: UNPROVEN, tear: noTear }),
  },
  {
    name: "zero-runs",
    report: makeReport({
      verdict: "partial",
      summary: PARTIAL,
      tear: { status: "pass", skipped: false, files: [tearFile({ tests: [{ id: "empty", runs: 0, passed: 0, failed: 0, steps: 0 }] })] },
    }),
  },
  {
    name: "fail-without-failing-test",
    report: makeReport({
      verdict: "failed",
      summary: FAILED,
      tear: {
        status: "fail",
        skipped: false,
        files: [tearFile({ status: "fail", tests: [{ id: "a", runs: 50, passed: 50, failed: 0, steps: 10 }] })],
      },
    }),
  },
  {
    name: "strobe-states",
    report: makeReport({
      verdict: "failed",
      summary: FAILED,
      tear: noTear,
      strobe: {
        status: "fail",
        configured: true,
        skipped: false,
        files: [
          strobeFile({
            file: "perf/better.bench.ts",
            status: "better",
            primaries: ["★ cpu.work 100 µs 120 µs −17% better in 8 of 8 pairs"],
            ms: 11000,
          }),
          strobeFile({
            file: "perf/same.bench.ts",
            warned: true,
            warnings: ["! running in a VM"],
            primaries: ["★ cpu.work 100 µs 101 µs +1% no worse"],
            ms: 12000,
          }),
          strobeFile({
            file: "perf/worse.bench.ts",
            status: "worse",
            warned: true,
            experiment: "exp_abc123",
            report: "RAW-STROBE-REPORT",
            detail: "RAW-STROBE-DETAIL",
            primaries: ["★ cpu.work 200 µs 100 µs +85% worse"],
            ms: 13000,
          }),
          strobeFile({ file: "perf/unclear.bench.ts", status: "unclear", ms: 14000 }),
          strobeFile({ file: "perf/refused.bench.ts", status: "refused", mode: "aa", ms: 15000 }),
          strobeFile({ file: "perf/broken.bench.ts", status: "error", detail: "RAW-STROBE-DETAIL: could not start strobe", ms: 0 }),
        ],
      },
    }),
  },
  {
    name: "strobe-skipped",
    report: makeReport({ verdict: "partial", summary: PARTIAL, strobe: { ...noStrobe, configured: true, skipped: true } }),
  },
  {
    name: "strobe-no-bench-files",
    report: makeReport({ verdict: "partial", summary: PARTIAL, strobe: { ...noStrobe, configured: true } }),
  },
  {
    name: "strobe-aa-worse",
    report: makeReport({
      verdict: "failed",
      summary: FAILED,
      tear: { ...noTear, skipped: true },
      strobe: { status: "fail", configured: true, skipped: false, files: [strobeFile({ mode: "aa", status: "worse", ms: 500 })] },
    }),
  },
  {
    name: "all-passed",
    report: makeReport({
      verdict: "passed",
      summary: PASSED,
      strobe: { status: "pass", configured: true, skipped: false, files: [strobeFile({ status: "better", ms: 8700 })] },
    }),
  },
  {
    // Not assessed because every file was left out: the placeholder says that, not that there are none.
    name: "all-tear-left-out",
    report: makeReport({
      verdict: "unproven",
      summary: UNPROVEN,
      tear: { ...noTear, skipped: false },
      ignored: { tear: ["a.tear.ts", "vendor/b.tear.ts"], benches: [] },
    }),
  },
  {
    name: "all-benches-left-out",
    report: makeReport({
      verdict: "partial",
      summary: PARTIAL,
      strobe: { ...noStrobe, configured: true },
      ignored: { tear: [], benches: ["perf/a.bench.ts"] },
    }),
  },
  {
    name: "skipped-and-left-out",
    report: makeReport({
      verdict: "unproven",
      summary: UNPROVEN,
      tear: { ...noTear, skipped: true },
      strobe: { ...noStrobe, configured: true, skipped: true },
      ignored: { tear: ["tests/a.tear.ts"], benches: ["perf/a.bench.ts"] },
    }),
  },
]

const GOLDEN = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<testsuites name="proofkit" tests="2" failures="1" errors="0" skipped="1" time="1.234">',
  '  <testsuite id="0" name="tests/&lt;a&gt; &amp; &quot;b&quot;.tear.ts" package="tear" timestamp="2026-12-18T00:00:00" time="1.234" tests="1" failures="1" errors="0" skipped="0">',
  "    <properties>",
  '      <property name="proofkit.verdict" value="failed"/>',
  "    </properties>",
  '    <testcase name="a &lt;b&gt; &amp; &quot;c&quot; &apos;d&apos; e]]&gt;" classname="tests/&lt;a&gt; &amp; &quot;b&quot;.tear.ts">',
  '      <failure message="2 of 50 runs failed" type="tear">runs: 50, passed: 48, failed: 2, steps: 123',
  "",
  'expect: "x" &lt; y &amp;&amp; z (shrunk from 9 steps)',
  '1. {"a":"&lt;b&gt;&amp;"} -&gt; {"c":"\'d\'"}',
  "2. tab\there",
  weirdStep3,
  "replay: tear test tests/&lt;a&gt; &amp; \"b\".tear.ts --test a --replay tpbt1_&lt;&amp;&gt;",
  "      </failure>",
  "    </testcase>",
  "  </testsuite>",
  '  <testsuite id="1" name="strobe" package="strobe" timestamp="2026-12-18T00:00:00" time="0.000" tests="1" failures="0" errors="0" skipped="1">',
  "    <properties>",
  '      <property name="proofkit.verdict" value="failed"/>',
  "    </properties>",
  '    <testcase name="strobe" classname="strobe">',
  '      <skipped message="Not assessed: this project has no strobe.json."/>',
  "    </testcase>",
  "  </testsuite>",
  "</testsuites>",
].join("\n")

// Reports are built here and looked up by name inside the host: an action crosses tear's protocol as
// JSON, which cannot carry the lone surrogates the escaping scenario deliberately contains.
type Action = { Render: { name: string } } | { Export: {} } | { Escape: {} }
type Reply =
  | { kind: "render"; name: string; xml: string; stable: boolean }
  | { kind: "export"; path: string; exists: boolean; same: boolean; error: string }
  | { kind: "escape"; text: string; attribute: string }
type App = { replies: Reply[] }
type Snap = { count: number }

const junitHost = host<App, Action, Reply, Snap>({
  open: () => ({ replies: [] }),
  act(app, action) {
    let reply: Reply
    if ("Render" in action) {
      const report = scenarios.find((scenario) => scenario.name === action.Render.name)!.report
      const xml = renderJUnit(report)
      reply = { kind: "render", name: action.Render.name, xml, stable: xml === renderJUnit(report) }
    } else if ("Export" in action) {
      const report = scenarios[0].report
      const directory = mkdtempSync(join(root, "case-"))
      // A relative path is taken from the base directory given, not from wherever the process runs.
      const path = exportJUnit(report, "nested/proof.junit.xml", directory)
      const blocker = join(directory, "blocker")
      writeFileSync(blocker, "a file where a directory is needed")
      let error = ""
      try {
        exportJUnit(report, "proof.junit.xml", blocker)
      } catch (caught) {
        error = caught instanceof Error ? caught.message : String(caught)
      }
      reply = {
        kind: "export",
        path,
        exists: existsSync(path),
        same: readFileSync(path, "utf8") === renderJUnit(report),
        error,
      }
    } else {
      const tricky = 'a"b\'c\td\ne\rf<g>&h\u0001\u0000\u{1F600}\uD800x\uDC00'
      reply = { kind: "escape", text: escapeText(tricky), attribute: escapeAttribute(tricky) }
    }
    app.replies.push(reply)
    return reply
  },
  observe: (app) => ({ count: app.replies.length }),
})

const has = (xml: string, needle: string, label: string) => expect(xml.includes(needle), label).toEqual(true)
const lacks = (xml: string, needle: string, label: string) => expect(xml.includes(needle), label).toEqual(false)

export default test<Action, { calls: number }, { junit: typeof junitHost }>({
  id: "proofkit-junit-export",
  description:
    "JUnit XML is well-formed, deterministic, escaped, carries no raw logs, says when .proofkitignore left everything out, and maps every tear and strobe state",
  maxSteps: 19,
  hosts: { junit: junitHost },
  state: () => ({ calls: 0 }),
  choices: () => [
    ...scenarios.map((scenario) => choice<Action>({ Render: { name: scenario.name } })),
    choice<Action>({ Export: {} }),
    choice<Action>({ Escape: {} }),
  ],
  act(w, action) {
    w.state.calls += 1
    w.hosts.junit.send(action)
  },
  check(w) {
    w.apps.junit.replies.forEach((reply) => {
      if (reply.kind === "export") {
        expect(reply.path.endsWith(join("nested", "proof.junit.xml")), "export returns the path").toEqual(true)
        expect(isAbsolute(reply.path), "export path is absolute").toEqual(true)
        expect(reply.exists, "export writes the file and its parent directory").toEqual(true)
        expect(reply.same, "exported file is the rendered XML").toEqual(true)
        expect(reply.error !== "", "export fails loudly when the path cannot be written").toEqual(true)
        return
      }
      if (reply.kind === "escape") {
        expect(reply.text, "text escaping").toEqual('a"b\'c\td\ne\rf&lt;g&gt;&amp;h\u{1F600}x')
        expect(reply.attribute, "attribute escaping").toEqual("a&quot;b&apos;c&#9;d&#10;e&#13;f&lt;g&gt;&amp;h\u{1F600}x")
        return
      }
      const { name, xml } = reply
      expect(wellFormed(xml), `${name}: well-formed`).toEqual(null)
      expect(reply.stable, `${name}: rendering is deterministic`).toEqual(true)
      has(xml, '<?xml version="1.0" encoding="UTF-8"?>\n<testsuites name="proofkit" ', `${name}: declaration and root`)
      expect(xml.endsWith("</testsuites>\n"), `${name}: document ends cleanly`).toEqual(true)
      lacks(xml, "RAW-", `${name}: no raw tool output`)
      const totals = /<testsuites name="proofkit" tests="(\d+)" failures="(\d+)" errors="(\d+)" skipped="(\d+)"/.exec(xml)!
      expect(Number(totals[1]), `${name}: root tests`).toEqual(count(xml, "<testcase "))
      expect(Number(totals[2]), `${name}: root failures`).toEqual(count(xml, "<failure "))
      expect(Number(totals[3]), `${name}: root errors`).toEqual(count(xml, "<error "))
      expect(Number(totals[4]), `${name}: root skipped`).toEqual(count(xml, "<skipped "))
      expect(
        [...xml.matchAll(/<testsuite id="(\d+)"/g)].map((match) => Number(match[1])),
        `${name}: suites are numbered in order`,
      ).toEqual(Array.from({ length: count(xml, "<testsuite ") }, (_, index) => index))
      expect(count(xml, "<testsuite "), `${name}: suites close`).toEqual(count(xml, "</testsuite>"))
      const selfClosing = (xml.match(/<testcase [^>]*\/>/g) ?? []).length
      expect(count(xml, "<testcase ") - selfClosing, `${name}: testcases close`).toEqual(count(xml, "</testcase>"))

      if (name === "all-pass") {
        has(xml, '<testsuites name="proofkit" tests="4" failures="0" errors="0" skipped="1" time="1.500">', `${name}: root`)
        has(
          xml,
          '<testsuite id="0" name="tests/a.tear.ts" package="tear" timestamp="2026-12-18T00:00:00" time="0.900" tests="2" failures="0" errors="0" skipped="0">',
          `${name}: first suite`,
        )
        has(
          xml,
          '<testcase name="a" classname="tests/a.tear.ts">\n      <system-out>runs: 50, passed: 50, failed: 0, steps: 300</system-out>\n    </testcase>',
          `${name}: passing test`,
        )
        has(xml, '<system-out>runs: 50, passed: 50, failed: 0, steps: 120</system-out>', `${name}: second test counts`)
        has(xml, '<testcase name="c" classname="tests/b.system.ts">', `${name}: second file`)
        has(
          xml,
          '<testsuite id="2" name="strobe" package="strobe" timestamp="2026-12-18T00:00:00" time="0.000" tests="1" failures="0" errors="0" skipped="1">',
          `${name}: strobe placeholder suite`,
        )
        has(xml, '<testcase name="strobe" classname="strobe">\n      <skipped message="Not assessed: this project has no strobe.json."/>', `${name}: not configured`)
        expect(count(xml, '<property name="proofkit.verdict" value="partial"/>'), `${name}: verdict property`).toEqual(3)
        lacks(xml, "<failure ", `${name}: no failures`)
        lacks(xml, "<error ", `${name}: no errors`)
        lacks(xml, "system-err", `${name}: no stray failures`)
      }
      if (name === "tear-failure") {
        has(xml, '<testsuites name="proofkit" tests="2" failures="1" errors="0" skipped="1" time="1.200">', `${name}: root`)
        has(xml, 'time="1.200" tests="1" failures="1" errors="0" skipped="0">', `${name}: suite counts`)
        has(
          xml,
          [
            '      <failure message="2 of 50 runs failed" type="tear">runs: 50, passed: 48, failed: 2, steps: 123',
            "",
            "expect: value equals 1 (shrunk from 9 steps)",
            '1. {"n":1} -&gt; {"n":2}',
            '2. {"n":2} -&gt; {"n":3}',
            "replay: tear test tests/a.tear.ts --test a --replay tpbt1_token",
            "",
            "expect: other",
            "1. {} -&gt; {}",
            "2. {} -&gt; {}",
            "replay: tear test tests/a.tear.ts --test a --replay tpbt1_other",
            "      </failure>",
          ].join("\n"),
          `${name}: failure carries counts, messages, steps and replay`,
        )
        lacks(xml, "shrunk from 2 steps", `${name}: no shrunk note when nothing was removed`)
        has(
          xml,
          [
            "    <system-err>stray failure message",
            '1. {"z":1} -&gt; {"z":2}',
            "replay: tear test tests/a.tear.ts --test zzz --replay t9",
            "    </system-err>",
          ].join("\n"),
          `${name}: unmatched failures go to the suite`,
        )
        expect(count(xml, "<failure "), `${name}: one failure element`).toEqual(1)
      }
      if (name === "escaping") {
        expect(xml, `${name}: exact document`).toEqual(GOLDEN + "\n")
        const nameAttribute = /<testcase name="([^"]*)"/.exec(xml)![1]
        expect(unescapeXml(nameAttribute), `${name}: testcase name round-trips`).toEqual(WEIRD_ID)
        const body = /<failure [^>]*>([\s\S]*?)\n      <\/failure>/.exec(xml)![1]
        expect(unescapeXml(body), `${name}: failure text round-trips`).toEqual(
          [
            "runs: 50, passed: 48, failed: 2, steps: 123",
            "",
            'expect: "x" < y && z (shrunk from 9 steps)',
            '1. {"a":"<b>&"} -> {"c":"\'d\'"}',
            "2. tab\there",
            `3.  dropped \u{1F600} kept  lone `,
            `replay: tear test ${WEIRD_FILE} --test a --replay tpbt1_<&>`,
          ].join("\n"),
        )
        has(
          xml,
          'name="tests/&lt;a&gt; &amp; &quot;b&quot;.tear.ts" package="tear" timestamp="2026-12-18T00:00:00" time="1.234"',
          `${name}: file name in attribute`,
        )
      }
      if (name === "tear-error") {
        has(xml, '<testsuites name="proofkit" tests="2" failures="0" errors="1" skipped="1" time="0.900">', `${name}: root`)
        has(xml, 'time="0.900" tests="1" failures="0" errors="1" skipped="0">', `${name}: suite counts`)
        has(
          xml,
          '    <testcase name="tear" classname="tests/a.tear.ts">\n      <error message="tear did not report results for this file" type="tear">See PROOF.md for details.</error>\n    </testcase>',
          `${name}: error case`,
        )
      }
      if (name === "tear-skipped" || name === "tear-none") {
        const reason = name === "tear-skipped" ? "the model tests were skipped on request." : "this project has no tear tests."
        has(
          xml,
          [
            '  <testsuite id="0" name="tear" package="tear" timestamp="2026-12-18T00:00:00" time="0.000" tests="1" failures="0" errors="0" skipped="1">',
            "    <properties>",
            '      <property name="proofkit.verdict" value="unproven"/>',
            "    </properties>",
            '    <testcase name="tear" classname="tear">',
            `      <skipped message="Not assessed: ${reason}"/>`,
            "    </testcase>",
            "  </testsuite>",
            '  <testsuite id="1" name="strobe"',
          ].join("\n"),
          `${name}: skipped tear placeholder`,
        )
        expect(count(xml, "<skipped "), `${name}: both checks skipped`).toEqual(2)
      }
      if (name === "zero-runs") {
        has(xml, '    <testcase name="empty" classname="tests/a.tear.ts">\n      <skipped message="no runs recorded"/>\n    </testcase>', `${name}: skipped case`)
        has(xml, 'time="0.900" tests="1" failures="0" errors="0" skipped="1">', `${name}: suite counts`)
        lacks(xml, "<system-out>", `${name}: nothing to count`)
      }
      if (name === "fail-without-failing-test") {
        has(xml, 'tests="2" failures="1" errors="0" skipped="0">', `${name}: suite stays true to the file status`)
        has(xml, '<testcase name="a" classname="tests/a.tear.ts">', `${name}: passing test kept`)
        has(
          xml,
          '    <testcase name="tear" classname="tests/a.tear.ts">\n      <failure message="tear reported a failure for this file" type="tear">See PROOF.md for details.</failure>\n    </testcase>',
          `${name}: file-level failure case`,
        )
      }
      if (name === "strobe-states") {
        has(xml, '<testsuites name="proofkit" tests="7" failures="1" errors="3" skipped="1" time="65.000">', `${name}: root`)
        has(xml, '<testsuite id="1" name="perf/better.bench.ts" package="strobe" timestamp="2026-12-18T00:00:00" time="11.000" tests="1" failures="0" errors="0" skipped="0">', `${name}: better suite`)
        has(
          xml,
          '      <property name="strobe.status" value="better"/>\n      <property name="strobe.mode" value="compare"/>\n      <property name="strobe.base" value="origin/main"/>\n    </properties>\n    <testcase name="perf/better.bench.ts" classname="perf/better.bench.ts">\n      <system-out>★ cpu.work 100 µs 120 µs −17% better in 8 of 8 pairs</system-out>',
          `${name}: better passes`,
        )
        has(xml, '      <property name="strobe.status" value="same (warned)"/>', `${name}: warned status property`)
        has(
          xml,
          '    <testcase name="perf/same.bench.ts" classname="perf/same.bench.ts">\n      <system-out>★ cpu.work 100 µs 101 µs +1% no worse\n! running in a VM\n      </system-out>',
          `${name}: warned passes with warnings shown`,
        )
        has(xml, '      <property name="strobe.experiment" value="exp_abc123"/>', `${name}: experiment property`)
        has(
          xml,
          '    <testcase name="perf/worse.bench.ts" classname="perf/worse.bench.ts">\n      <failure message="performance is worse than the base" type="strobe">strobe: worse (warned)\n\n★ cpu.work 200 µs 100 µs +85% worse\nwarned\n      </failure>',
          `${name}: worse fails`,
        )
        has(
          xml,
          '    <testcase name="perf/unclear.bench.ts" classname="perf/unclear.bench.ts">\n      <error message="strobe could not reach a decision" type="strobe">strobe: unclear\n\nSee PROOF.md for details.\n      </error>',
          `${name}: unclear errors`,
        )
        has(xml, '      <property name="strobe.mode" value="aa"/>\n    </properties>\n    <testcase name="perf/refused.bench.ts" classname="perf/refused.bench.ts">\n      <error message="strobe refused to give a verdict" type="strobe">strobe: refused', `${name}: refused errors`)
        has(xml, '<error message="strobe did not produce a result" type="strobe">strobe: error', `${name}: error errors`)
        expect(count(xml, 'property name="strobe.base"'), `${name}: base only for compare benches`).toEqual(5)
        expect(count(xml, "<system-out>"), `${name}: output for passing benches`).toEqual(2)
      }
      if (name === "strobe-skipped") {
        has(xml, '<skipped message="Not assessed: the performance comparison was skipped on request."/>', `${name}: skipped message`)
        has(xml, 'name="strobe" package="strobe" timestamp="2026-12-18T00:00:00" time="0.000" tests="1" failures="0" errors="0" skipped="1"', `${name}: placeholder suite`)
      }
      if (name === "strobe-no-bench-files") {
        has(xml, '<skipped message="Not assessed: strobe.json exists but no *.bench.ts file was found."/>', `${name}: no bench files message`)
      }
      if (name === "strobe-aa-worse") {
        has(xml, '<failure message="performance is worse than itself (A/A)" type="strobe">strobe: worse', `${name}: A/A wording`)
        expect(count(xml, 'property name="strobe.base"'), `${name}: no base for A/A`).toEqual(0)
      }
      if (name === "all-passed") {
        has(xml, '<testsuites name="proofkit" tests="2" failures="0" errors="0" skipped="0" time="9.600">', `${name}: root`)
        expect(count(xml, '<property name="proofkit.verdict" value="passed"/>'), `${name}: verdict property`).toEqual(2)
        lacks(xml, "<skipped ", `${name}: nothing skipped`)
        // A passing bench without report rows has nothing to show: its case is self-closing.
        has(xml, '    <testcase name="perf/a.bench.ts" classname="perf/a.bench.ts"/>', `${name}: bench case has no output`)
        expect(count(xml, "<system-out>"), `${name}: only the tear counts are output`).toEqual(1)
      }
      if (name === "all-tear-left-out") {
        has(xml, '<skipped message="Not assessed: every `*.tear.ts` file (2) is left out by `.proofkitignore`."/>', `${name}: the tear placeholder says why`)
        lacks(xml, "this project has no tear tests", `${name}: the tests exist`)
        has(xml, '<skipped message="Not assessed: this project has no strobe.json."/>', `${name}: the other reason is unchanged`)
      }
      if (name === "all-benches-left-out") {
        has(xml, '<skipped message="Not assessed: every `*.bench.ts` file (1) is left out by `.proofkitignore`."/>', `${name}: the strobe placeholder says why`)
        lacks(xml, "no *.bench.ts file was found", `${name}: the benches exist`)
        expect(count(xml, "<system-out>"), `${name}: the tear tests still ran`).toEqual(1)
      }
      if (name === "skipped-and-left-out") {
        has(xml, '<skipped message="Not assessed: the model tests were skipped on request."/>', `${name}: the request is the reason`)
        has(xml, '<skipped message="Not assessed: the performance comparison was skipped on request."/>', `${name}: for strobe too`)
        lacks(xml, "left out by", `${name}: not blamed on the file`)
      }
    })
  },
})
