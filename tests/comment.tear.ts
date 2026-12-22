import { spawnSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { fileURLToPath } from "node:url"
import { choice, expect, host, test } from "@anomaly/tear/mbt"
import { commentBody, excerpt, type Excerpt } from "../src/action-comment"
import { renderCard, type ProofReport } from "../src/proof"

const root = mkdtempSync(join(tmpdir(), "proofkit-comment-"))
process.once("exit", () => rmSync(root, { recursive: true, force: true }))
const bin = join(root, "bin")
mkdirSync(bin, { recursive: true })
const fakeGh = join(bin, "gh")
// A stand-in for the GitHub CLI: `gh api user` is recorded in FAKE_GH_LOOKUPS and answers with FAKE_GH_LOGIN
// (or refuses), the comment listing answers with FAKE_GH_COMMENTS (id, login, type per line), and every write is
// recorded in FAKE_GH_CALLS as "<METHOD> <id or comments>". Writes can be refused (403) or made to vanish (404).
writeFileSync(
  fakeGh,
  [
    "#!/usr/bin/env bash",
    "set -eu",
    'if [ "${FAKE_GH_DENY:-}" = 1 ]; then echo "HTTP 403: Resource not accessible by integration" >&2; exit 1; fi',
    'if [ "$1" = api ] && [ "$2" = user ]; then',
    '  printf \'user\\n\' >> "$FAKE_GH_LOOKUPS"',
    '  if [ -z "${FAKE_GH_LOGIN:-}" ]; then echo "HTTP 403: Resource not accessible by integration" >&2; exit 1; fi',
    '  printf \'%s\\n\' "$FAKE_GH_LOGIN"',
    "  exit 0",
    "fi",
    'if [[ " $* " == *" --paginate "* ]]; then',
    '  [ -n "${FAKE_GH_COMMENTS:-}" ] && printf \'%s\\n\' "$FAKE_GH_COMMENTS"',
    "  exit 0",
    "fi",
    'for arg in "$@"; do case "$arg" in body=@*) cp "${arg#body=@}" "$FAKE_GH_BODY" ;; esac; done',
    'printf \'%s\\n\' "$3 ${4##*/}" >> "$FAKE_GH_CALLS"',
    'for id in ${FAKE_GH_FORBIDDEN:-}; do',
    '  if [ "$4" = "repos/owner/repo/issues/comments/$id" ]; then echo "HTTP 403: Resource not accessible by integration" >&2; exit 1; fi',
    "done",
    'for id in ${FAKE_GH_GONE:-}; do',
    '  if [ "$4" = "repos/owner/repo/issues/comments/$id" ]; then echo "HTTP 404: Not Found" >&2; exit 1; fi',
    "done",
    'echo "{\\"id\\":123}"',
    "",
  ].join("\n"),
)
chmodSync(fakeGh, 0o755)
const script = fileURLToPath(new URL("../src/action-comment.ts", import.meta.url))

// The environment action.yml gives its comment step, as the runner supplies it: the runner's defaults, then the
// step's `env` with each `${{ … }}` evaluated for a pull request. `inputs.token` is left empty, or set to another
// token. An expression not modelled here is reported, so one added to the manifest cannot pass unexamined.
const yaml = (Bun as unknown as { YAML: { parse(text: string): unknown } }).YAML
const manifest = yaml.parse(readFileSync(fileURLToPath(new URL("../action.yml", import.meta.url)), "utf8")) as {
  runs: { steps: Array<Record<string, unknown>> }
}
const commentStep = manifest.runs.steps.find((step) => step.id === "comment")
function actionEnv(variant: "default" | "custom", proofDirectory: string): { env: Record<string, string>; unevaluated: string[] } {
  const values: Record<string, string> = {
    "inputs.comment": "true",
    "inputs.directory": proofDirectory,
    "steps.proof.outputs.verdict": "partial",
    "inputs.token || github.token": variant === "custom" ? "an-installation-token" : "the-run-token",
    "github.token": "the-run-token",
    "github.event_name": "pull_request",
    "github.event.pull_request.number": "1",
    "github.repository": "owner/repo",
    "github.server_url": "https://github.com",
    "github.run_id": "1",
  }
  const unevaluated: string[] = []
  const env: Record<string, string> = { GITHUB_ACTIONS: "true" }
  for (const [key, template] of Object.entries((commentStep?.env ?? {}) as Record<string, string>)) {
    env[key] = template.replace(/\$\{\{\s*(.*?)\s*\}\}/g, (_, expression: string) => {
      if (expression in values) return values[expression]
      unevaluated.push(expression)
      return ""
    })
  }
  return { env, unevaluated }
}

const report: ProofReport = {
  schema: 1,
  generatedAt: "2026-12-19T00:00:00.000Z",
  repo: { root: "/repo", name: "repo", branch: "main", commit: "abc1234567", dirty: false, base: "origin/main" },
  tear: {
    status: "pass",
    files: [{ file: "tests/a.tear.ts", status: "pass", tests: [{ id: "a", runs: 50, passed: 48, failed: 2, steps: 10 }], failures: [], ms: 1 }],
    skipped: false,
  },
  strobe: { status: "none", configured: false, files: [], skipped: false },
  verdict: "partial",
  summary: "Some checks passed; the others were not assessed.",
}
// A card as text, for the scenarios that hand `commentBody` whatever a repository might put in one.
const card = ["# Proof card", "", "**PARTIAL.** Some checks passed; the others were not assessed.", "", "CARD-EXCERPT-MARKER", ""].join("\n")
const BOT = "github-actions[bot]"

// A run in which a tear file and a bench both failed before producing a result: `detail` is what each call
// printed to stderr, the bench's `report` is what it printed to stdout, and the card on disk keeps both. None of
// it may reach a published comment. (A bench whose stderr is empty keeps its stdout as the detail as well.)
const withDiagnostics: ProofReport = {
  ...report,
  tear: {
    status: "error",
    files: [
      {
        file: "tests/crash.tear.ts",
        status: "error",
        tests: [],
        failures: [],
        ms: 1,
        detail: "DIAGNOSTIC-SECRET from tear's stderr\n    at somewhere in the runner",
      },
    ],
    skipped: false,
  },
  strobe: {
    status: "error",
    configured: true,
    skipped: false,
    files: [
      {
        file: "perf/crash.bench.ts",
        mode: "compare",
        status: "error",
        warned: false,
        primaries: [],
        warnings: [],
        report: "STDOUT-SECRET from strobe",
        ms: 1,
        detail: "DIAGNOSTIC-SECRET from strobe's stderr",
      },
    ],
  },
}

type Scenario = {
  name: string
  env?: Record<string, string>
  // What proof.json holds instead of the report.
  json?: string
  // What PROOF.md holds beside it; by default a card that is not this run's, since its text is not published:
  // the excerpt is rendered from the report.
  cardFile?: string
  // Marker comments already on the pull request: id, login, type per line, oldest first; a fourth column,
  // `false`, for a comment that carries the marker behind other text, as a quotation of one of ours does.
  comments?: string
  // The token in use is the one the run was given: `GH_TOKEN` and `GITHUB_TOKEN` carry the same value, as when
  // the action leaves its `token` input empty. It acts as `github-actions[bot]`, and `gh api user` is refused.
  actionsToken?: boolean
  // The run is in Actions, but the `token` input carries another token: `GH_TOKEN` differs from `GITHUB_TOKEN`.
  customInActions?: boolean
  // The environment is the one action.yml gives the comment step (see `actionEnv`), not one written here:
  // `default` leaves the `token` input empty, `custom` sets it to another token.
  action?: "default" | "custom"
  // What `gh api user` answers; empty when the token cannot read its own login (a GitHub App installation token).
  login?: string
  // Comment ids GitHub refuses to let this identity edit, and ids that no longer exist.
  forbidden?: string
  gone?: string
  // GitHub refuses every write.
  deny?: boolean
  // The reason the helper must give, writing nothing.
  skip?: string
  // The writes it must attempt, in order, and how the last one ends.
  calls?: string[]
  result?: "posted" | "updated"
  // What the Model tests cell of the table says; by default the report's "1 file, 48/50 runs passed, 2 failed".
  tearStats?: string
}

const scenarios: Scenario[] = [
  { name: "disabled", env: { PROOF_COMMENT: "false" }, skip: "comment input is false" },
  { name: "non-pr", env: { GITHUB_EVENT_NAME: "push" }, skip: "not a pull_request event" },
  { name: "no-token", env: { GH_TOKEN: "", GITHUB_TOKEN: "" }, skip: "no GitHub token" },
  { name: "missing-proof", skip: "proof.json not found" },
  { name: "permission-denied", deny: true, skip: "permission denied" },
  // Only this run's report is spoken for.
  { name: "no-step-verdict", env: { PROOF_VERDICT: "" }, skip: "the proof step reported no verdict" },
  { name: "unknown-step-verdict", env: { PROOF_VERDICT: "unknown" }, skip: "the proof step reported no verdict" },
  { name: "foreign-report", env: { PROOF_VERDICT: "passed" }, skip: "not this run's report" },
  { name: "not-a-report", json: '{"verdict":"partial"}', skip: "is not a proof report" },
  { name: "bad-pr-number", env: { PR_NUMBER: "1/comments" }, skip: "is not a number" },
  // Who wrote the marker comment is what counts, not the marker.
  { name: "create", calls: ["POST comments"], result: "posted" },
  { name: "update-own", comments: `123\t${BOT}\tBot`, calls: ["PATCH 123"], result: "updated" },
  { name: "foreign-only", comments: "111\teve\tUser", calls: ["POST comments"], result: "posted" },
  { name: "foreign-then-own", comments: `111\teve\tUser\n222\t${BOT}\tBot`, calls: ["PATCH 222"], result: "updated" },
  { name: "own-then-foreign", comments: `111\t${BOT}\tBot\n222\teve\tUser`, calls: ["PATCH 111"], result: "updated" },
  { name: "two-own", comments: `111\t${BOT}\tBot\n222\t${BOT}\tBot`, calls: ["PATCH 111"], result: "updated" },
  // A custom token acts as its own login; the Actions bot's comment is not its own.
  { name: "custom-login", login: "alice", comments: `111\t${BOT}\tBot\n222\talice\tUser`, calls: ["PATCH 222"], result: "updated" },
  { name: "custom-login-foreign-bot-only", login: "alice", comments: `111\t${BOT}\tBot`, calls: ["POST comments"], result: "posted" },
  // The Actions token and GitHub App installation tokens cannot read their login from the API: bot-written
  // marker comments are tried newest first, and one that carries the marker behind other text is not one of
  // ours, so a quotation never qualifies.
  {
    name: "app-token-newest-bot",
    login: "",
    comments: "111\tother-app[bot]\tBot\n222\tmy-app[bot]\tBot",
    forbidden: "111",
    calls: ["PATCH 222"],
    result: "updated",
  },
  {
    name: "app-token-foreign-bot-only",
    login: "",
    comments: "111\tother-app[bot]\tBot",
    forbidden: "111",
    calls: ["PATCH 111", "POST comments"],
    result: "posted",
  },
  {
    name: "app-token-quoted-marker-only",
    login: "",
    comments: "111\tquote-app[bot]\tBot\tfalse",
    calls: ["POST comments"],
    result: "posted",
  },
  {
    name: "app-token-own-behind-a-quotation",
    login: "",
    comments: "111\tquote-app[bot]\tBot\tfalse\n222\tmy-app[bot]\tBot",
    calls: ["PATCH 222"],
    result: "updated",
  },
  // The Actions token needs no lookup: it is `github-actions[bot]`, so the match is exact, and a foreign
  // bot's comment is never written to, although `GET /user` is refused as for any installation token.
  {
    name: "actions-token-exact-identity",
    actionsToken: true,
    login: "",
    comments: "111\tother-app[bot]\tBot\n222\tgithub-actions[bot]\tBot",
    calls: ["PATCH 222"],
    result: "updated",
  },
  {
    name: "actions-token-foreign-bot-only",
    actionsToken: true,
    login: "",
    comments: "111\tother-app[bot]\tBot",
    calls: ["POST comments"],
    result: "posted",
  },
  // In Actions with the `token` input set to another token that cannot name itself: as with any installation
  // token, bot-written comments that open with the marker are tried newest first, and the log says so.
  {
    name: "actions-run-custom-token",
    customInActions: true,
    login: "",
    comments: "111\tother-app[bot]\tBot\n222\tmy-app[bot]\tBot",
    calls: ["PATCH 222"],
    result: "updated",
  },
  // With the environment action.yml gives the comment step, the `token` input left empty: the step is passed the
  // run's own token beside the one in use, the helper knows who it is without asking, and its comment is matched
  // by name. A step is not given `GITHUB_TOKEN` by default: take that line from the manifest and these fall back
  // to matching by bot author.
  {
    name: "action-default-token-foreign-bot-only",
    action: "default",
    login: "",
    comments: "111\tother-app[bot]\tBot",
    calls: ["POST comments"],
    result: "posted",
  },
  {
    name: "action-default-token-own-behind-foreign",
    action: "default",
    login: "",
    comments: `111\tother-app[bot]\tBot\n222\t${BOT}\tBot`,
    calls: ["PATCH 222"],
    result: "updated",
  },
  // With the `token` input set to a token that cannot name itself, the two differ and the bot fallback applies.
  {
    name: "action-custom-token",
    action: "custom",
    login: "",
    comments: "111\tother-app[bot]\tBot\n222\tmy-app[bot]\tBot",
    calls: ["PATCH 222"],
    result: "updated",
  },
  // A comment that was ours and is gone must not keep a new one from being posted.
  { name: "own-comment-gone", comments: `123\t${BOT}\tBot`, gone: "123", calls: ["PATCH 123", "POST comments"], result: "posted" },
  // What a failed call printed stays out of the published comment, though the card on disk holds all of it.
  {
    name: "diagnostics-left-out",
    json: JSON.stringify(withDiagnostics),
    cardFile: renderCard(withDiagnostics),
    tearStats: "1 file, 0/0 runs passed",
    calls: ["POST comments"],
    result: "posted",
  },
]

// A report with bench results: `status` is the folded status of the whole performance check.
const withBenches = (files: ProofReport["strobe"]["files"]): ProofReport => ({
  ...report,
  strobe: { status: "pass", configured: true, skipped: false, files },
})
// A bench status outside proofkit's vocabulary, as a tampered report could carry.
const notAStatus = "<img src=x>" as ProofReport["strobe"]["files"][number]["status"]

// What the comment must hold, whatever the repository put in the card or named its files.
const bodyScenarios: { name: string; report?: ProofReport; card?: string; url?: string }[] = [
  {
    name: "tilde-fence",
    card: ["# Proof card", "", "~~~", "after the fake close", "~~~~~~~", "```", "end"].join("\n"),
  },
  {
    name: "html-mentions",
    card: [
      "# Proof card",
      "",
      "<script>alert(1)</script>",
      "@everyone @owner please look",
      "[click](https://evil.example/x)",
      '<img src="x" onerror="alert(1)">',
      "<!-- proofkit:proof-card -->",
      "end",
    ].join("\n"),
  },
  {
    name: "long-content",
    card: ["# Proof card", "", "x".repeat(5000), ...Array.from({ length: 200 }, (_, index) => `line ${index} ${"y".repeat(60)}`)].join("\n"),
  },
  {
    name: "hostile-bench-paths",
    report: withBenches([
      { file: "perf/`x`|@someone.bench.ts", mode: "compare", status: "same", warned: false, primaries: [], warnings: [], report: "", ms: 1 },
      { file: "perf/[x](https:/evil.example).bench.ts", mode: "compare", status: notAStatus, warned: true, primaries: [], warnings: [], report: "", ms: 1 },
    ]),
  },
  { name: "odd-run-url", url: "https://github.com/x)y](https://evil.example" },
  {
    // What `.proofkitignore` left out, as a note in the cell of the check it belongs to.
    name: "some-left-out",
    report: { ...report, ignored: { tear: ["tests/slow.tear.ts"], benches: [] } },
  },
  {
    name: "all-left-out",
    report: {
      ...report,
      verdict: "unproven",
      summary:
        "Nothing was checked: every model test is left out by `.proofkitignore` (1 file) and every strobe bench is left out by `.proofkitignore` (1 file).",
      tear: { status: "none", files: [], skipped: false },
      strobe: { status: "none", configured: true, files: [], skipped: false },
      ignored: { tear: ["tests/a.tear.ts"], benches: ["perf/a.bench.ts"] },
    },
  },
]

type Action = { Run: { name: string } } | { Body: { name: string } }
type Reply =
  | { kind: "run"; name: string; code: number | null; stdout: string; stderr: string; calls: string[]; body: string; lookups: string[]; unevaluated: string[] }
  | { kind: "body"; name: string; body: string; excerpt: Excerpt }
type App = { replies: Reply[] }
type Snap = { count: number }

const commentHost = host<App, Action, Reply, Snap>({
  open: () => ({ replies: [] }),
  act(app, action) {
    let reply: Reply
    if ("Body" in action) {
      const scenario = bodyScenarios.find((item) => item.name === action.Body.name)!
      const proof = scenario.report ?? report
      reply = { kind: "body", name: scenario.name, body: commentBody(proof, scenario.card ?? card, scenario.url ?? ""), excerpt: excerpt(scenario.card ?? card) }
    } else {
      const scenario = scenarios.find((item) => item.name === action.Run.name)!
      const caseRoot = mkdtempSync(join(root, "case-"))
      const proofDir = join(caseRoot, "proof")
      mkdirSync(proofDir, { recursive: true })
      const emptyDir = join(caseRoot, "empty")
      mkdirSync(emptyDir, { recursive: true })
      writeFileSync(join(proofDir, "proof.json"), scenario.json ?? JSON.stringify(report))
      writeFileSync(join(proofDir, "PROOF.md"), scenario.cardFile ?? "CARD-FILE-TEXT-SECRET\n")
      writeFileSync(join(proofDir, "run.log"), "RAW-LOG-SECRET\n")
      const calls = join(caseRoot, "calls.txt")
      const lookups = join(caseRoot, "lookups.txt")
      const body = join(caseRoot, "body.md")
      // For an `action` scenario the helper's inputs are the ones its step is given by action.yml; otherwise
      // they are written here.
      const fromAction = scenario.action ? actionEnv(scenario.action, proofDir) : undefined
      // Same hygiene as tests/action.tear.ts: the self-proof runs with the action's variables in the
      // environment, so the helper only sees this scenario's inputs.
      const cleanEnv = (): NodeJS.ProcessEnv =>
        Object.fromEntries(
          Object.entries(process.env).filter(([key]) => !/^(PROOF_|FAKE_GH_|GH_TOKEN$|GITHUB_(TOKEN|EVENT_NAME|REPOSITORY)$|PR_NUMBER$|RUN_URL$)/.test(key)),
        )
      const result = spawnSync(process.execPath, [script], {
        encoding: "utf8",
        env: {
          ...cleanEnv(),
          PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
          ...(fromAction?.env ?? {
            PROOF_COMMENT: "true",
            PROOF_DIRECTORY: scenario.name === "missing-proof" ? emptyDir : proofDir,
            PROOF_VERDICT: "partial",
            GH_TOKEN: scenario.actionsToken ? "the-run-token" : "test-token",
            ...(scenario.actionsToken || scenario.customInActions ? { GITHUB_TOKEN: "the-run-token", GITHUB_ACTIONS: "true" } : {}),
            GITHUB_EVENT_NAME: "pull_request",
            PR_NUMBER: "1",
            GITHUB_REPOSITORY: "owner/repo",
            RUN_URL: "https://github.com/owner/repo/actions/runs/1",
          }),
          FAKE_GH_LOGIN: scenario.login === undefined ? BOT : scenario.login,
          FAKE_GH_COMMENTS: scenario.comments ?? "",
          FAKE_GH_FORBIDDEN: scenario.forbidden ?? "",
          FAKE_GH_GONE: scenario.gone ?? "",
          FAKE_GH_DENY: scenario.deny ? "1" : "",
          FAKE_GH_CALLS: calls,
          FAKE_GH_LOOKUPS: lookups,
          FAKE_GH_BODY: body,
          ...(scenario.env ?? {}),
        },
      })
      reply = {
        kind: "run",
        name: scenario.name,
        code: result.status,
        stdout: result.stdout,
        stderr: result.stderr,
        calls: existsSync(calls) ? readFileSync(calls, "utf8").split("\n").filter(Boolean) : [],
        body: existsSync(body) ? readFileSync(body, "utf8") : "",
        lookups: existsSync(lookups) ? readFileSync(lookups, "utf8").split("\n").filter(Boolean) : [],
        unevaluated: fromAction?.unevaluated ?? [],
      }
    }
    app.replies.push(reply)
    return reply
  },
  observe: (app) => ({ count: app.replies.length }),
})

// Where the excerpt sits: the opening fence, the line that closes it, and what is between and after.
function fenceParts(body: string) {
  const lines = body.split("\n")
  const open = lines.findIndex((line) => /^~+markdown$/.test(line))
  const width = lines[open].length - "markdown".length
  const close = lines.findIndex((line, index) => index > open && new RegExp(`^~{${width},}\\s*$`).test(line))
  return { lines, open, width, close, inside: lines.slice(open + 1, close), after: lines.slice(close + 1), outside: [...lines.slice(0, open + 1), ...lines.slice(close + 1)] }
}

// What every comment holds. The tear cell is checked apart, since a scenario's report may count differently.
const CARD_CHECKS: [string, string][] = [
  ["hidden marker", "<!-- proofkit:proof-card -->\n"],
  ["verdict heading", "## Proofkit: PARTIAL"],
  ["summary", "Some checks passed; the others were not assessed."],
  ["run link", "[Workflow run](https://github.com/owner/repo/actions/runs/1)"],
  // Rendered from the report, so the comment says this whatever PROOF.md holds.
  ["card excerpt", "- Repository `repo`, branch `main`, commit `abc1234567`"],
]
// The line the published card leaves in place of what a failed call printed.
const LEFT_OUT_NOTE = "What the failed call printed is not in this comment; it is in the `proof-card` artifact."

export default test<Action, { calls: number }, { comment: typeof commentHost }>({
  id: "proofkit-pr-comment",
  description:
    "The PR comment helper skips safely, posts or updates exactly one comment of its own identity, counts what .proofkitignore left out, and keeps text from the repository inside its code span or fence",
  maxSteps: 28,
  hosts: { comment: commentHost },
  state: () => ({ calls: 0 }),
  choices: () => [
    ...scenarios.map((scenario) => choice<Action>({ Run: { name: scenario.name } })),
    ...bodyScenarios.map((scenario) => choice<Action>({ Body: { name: scenario.name } })),
  ],
  act(w, action) {
    w.state.calls += 1
    w.hosts.comment.send(action)
  },
  check(w) {
    w.apps.comment.replies.forEach((reply) => {
      if (reply.kind === "body") return checkBody(bodyScenarios.find((item) => item.name === reply.name)!, reply.body, reply.excerpt)
      const scenario = scenarios.find((item) => item.name === reply.name)!
      expect(reply.code, `${reply.name}: exit code`).toEqual(0)
      if (scenario.skip) {
        expect(reply.calls, `${reply.name}: no comment API write`).toEqual([])
        expect(reply.stdout.includes(scenario.skip), `${reply.name}: skip reason`).toEqual(true)
        return
      }
      expect(reply.calls, `${reply.name}: writes in order`).toEqual(scenario.calls ?? [])
      expect(reply.stdout.includes(`proof comment ${scenario.result}`), `${reply.name}: result`).toEqual(true)
      // Whether the helper knew its identity without asking GitHub: it holds the run's own token, by name.
      const exact = scenario.actionsToken || scenario.action === "default"
      expect(reply.stdout.includes("matched by bot author"), `${reply.name}: says when the match was not exact`).toEqual(
        scenario.result === "updated" && scenario.login === "" && !exact,
      )
      expect(reply.unevaluated, `${reply.name}: every expression of the comment step's environment is modelled`).toEqual([])
      if (scenario.action || scenario.actionsToken) {
        expect(reply.lookups, `${reply.name}: login lookups, none when the identity is known`).toEqual(exact ? [] : ["user"])
      }
      for (const [label, needle] of CARD_CHECKS) expect(reply.body.includes(needle), `${reply.name}: ${label}`).toEqual(true)
      expect(reply.body.includes(`| Model tests | ${scenario.tearStats ?? "1 file, 48/50 runs passed, 2 failed"} |`), `${reply.name}: tear stats`).toEqual(true)
      expect(reply.body.includes("RAW-LOG-SECRET"), `${reply.name}: raw logs excluded`).toEqual(false)
      expect(reply.body.includes("CARD-FILE-TEXT-SECRET"), `${reply.name}: the card file's own text is not published`).toEqual(false)
      if (scenario.name === "diagnostics-left-out") {
        expect(reply.body.includes("DIAGNOSTIC-SECRET"), `${reply.name}: what the failed calls printed to stderr is not published`).toEqual(false)
        expect(reply.body.includes("STDOUT-SECRET"), `${reply.name}: what the failed bench printed to stdout is not published either`).toEqual(false)
        expect(reply.body.includes("`tests/crash.tear.ts`: **error**"), `${reply.name}: the tear file is still named, with its status`).toEqual(true)
        expect(reply.body.includes("`perf/crash.bench.ts`: **error**"), `${reply.name}: the bench is still named, with its status`).toEqual(true)
        expect(reply.body.split(LEFT_OUT_NOTE).length - 1, `${reply.name}: one line in place of each failed call's output`).toEqual(2)
      }
    })
  },
})

function checkBody(scenario: { name: string; report?: ProofReport }, body: string, part: Excerpt): void {
  const name = scenario.name
  const parts = fenceParts(body)
  expect(parts.open > 0 && parts.close > parts.open, `${name}: the excerpt has a fence that closes`).toEqual(true)
  expect(parts.inside.join("\n"), `${name}: the whole excerpt is inside the fence`).toEqual(part.text)
  const verdict = (scenario.report?.verdict ?? "partial").toUpperCase()
  expect(body.startsWith(`<!-- proofkit:proof-card -->\n\n## Proofkit: ${verdict}\n`), `${name}: marker and heading`).toEqual(true)
  if (name === "tilde-fence") {
    expect(parts.width, `${name}: fence longer than the longest run of tildes`).toEqual(8)
    expect(parts.inside.includes("~~~") && parts.inside.includes("~~~~~~~"), `${name}: fake fences are literal lines`).toEqual(true)
    expect(parts.after.join("\n"), `${name}: nothing after the closing fence but the details end`).toEqual("</details>\n")
    expect(part.truncated, `${name}: short card is not cut`).toEqual(false)
  }
  if (name === "html-mentions") {
    expect(parts.outside.join("\n").includes("<script"), `${name}: no script tag outside`).toEqual(false)
    expect(parts.outside.join("\n").includes("@everyone"), `${name}: no mention outside`).toEqual(false)
    expect(parts.outside.join("\n").includes("](https://evil.example"), `${name}: no link outside`).toEqual(false)
    expect(parts.outside.join("\n").includes("<img"), `${name}: no image outside`).toEqual(false)
    expect(parts.outside.filter((line) => line.includes("<!-- proofkit:proof-card -->")).length, `${name}: one marker`).toEqual(1)
    expect(parts.inside.join("\n").includes("<script>alert(1)</script>"), `${name}: the script tag is shown as text`).toEqual(true)
    expect(parts.after.join("\n"), `${name}: nothing after the closing fence but the details end`).toEqual("</details>\n")
  }
  if (name === "long-content") {
    expect(part.truncated, `${name}: the card is cut`).toEqual(true)
    expect(part.shown, `${name}: at most sixty lines`).toEqual(60)
    expect(part.total, `${name}: the whole card is counted`).toEqual(203)
    expect(parts.inside.every((line) => line.length <= 502), `${name}: long lines are cut`).toEqual(true)
    expect(parts.inside.some((line) => line === `${"x".repeat(500)} …`), `${name}: the long line ends with an ellipsis`).toEqual(true)
    expect(parts.after.join("\n"), `${name}: a note says what was cut`).toEqual("\n_First 60 of 203 lines; the whole card is in the `proof-card` artifact._\n</details>\n")
    expect(body.length < 6000, `${name}: the comment stays small`).toEqual(true)
  }
  if (name === "hostile-bench-paths") {
    const row = parts.lines.find((line) => line.startsWith("| Performance |"))!
    expect(
      row,
      `${name}: file names are code spans, pipes are escaped, statuses are known words`,
    ).toEqual("| Performance | `` perf/`x`\\|@someone.bench.ts ``: same; ` perf/[x](https:/evil.example).bench.ts `: unknown (warned) |")
    expect(row.split(/(?<!\\)\|/).length, `${name}: the row keeps its three cells`).toEqual(4)
  }
  if (name === "odd-run-url") {
    expect(body.includes("[Workflow run]("), `${name}: no link from an address that is not plain`).toEqual(false)
    expect(body.includes("](https://evil.example"), `${name}: the odd address is not a link`).toEqual(false)
    expect(body.includes("Artifact `proof-card`"), `${name}: the artifact is still named`).toEqual(true)
  }
  if (name === "some-left-out") {
    expect(
      body.includes("| Model tests | 1 file, 48/50 runs passed, 2 failed, 1 left out by `.proofkitignore` |\n"),
      `${name}: the tear cell counts what was left out`,
    ).toEqual(true)
    expect(body.includes("| Performance | not assessed |\n"), `${name}: nothing was left out of strobe`).toEqual(true)
  }
  if (name === "all-left-out") {
    expect(body.includes("| Model tests | not assessed: 1 left out by `.proofkitignore` |\n"), `${name}: the tear cell says why`).toEqual(true)
    expect(body.includes("| Performance | not assessed: 1 left out by `.proofkitignore` |\n"), `${name}: the strobe cell says why`).toEqual(true)
    expect(body.includes("every model test is left out by `.proofkitignore` (1 file)"), `${name}: the summary line says why`).toEqual(true)
  }
}
