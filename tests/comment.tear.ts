import { spawnSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { fileURLToPath } from "node:url"
import { choice, expect, host, test } from "@anomaly/tear/mbt"

const root = mkdtempSync(join(tmpdir(), "proofkit-comment-"))
process.once("exit", () => rmSync(root, { recursive: true, force: true }))
const bin = join(root, "bin")
mkdirSync(bin, { recursive: true })
const fakeGh = join(bin, "gh")
writeFileSync(
  fakeGh,
  [
    "#!/usr/bin/env bash",
    "set -eu",
    'if [ "${FAKE_GH_DENY:-}" = "1" ]; then echo "HTTP 403: Resource not accessible by integration" >&2; exit 1; fi',
    'if [[ " $* " == *" --paginate "* ]]; then',
    '  [ -n "${FAKE_GH_COMMENT_ID:-}" ] && echo "$FAKE_GH_COMMENT_ID"',
    "  exit 0",
    "fi",
    'printf "%s\\n" "$*" > "$FAKE_GH_CALLS"',
    'for arg in "$@"; do case "$arg" in body=@*) cp "${arg#body=@}" "$FAKE_GH_BODY" ;; esac; done',
    'echo "{\\"id\\":123}"',
    "",
  ].join("\n"),
)
chmodSync(fakeGh, 0o755)
const script = fileURLToPath(new URL("../src/action-comment.ts", import.meta.url))

const report = {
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
const card = ["# Proof card", "", "**PARTIAL.** Some checks passed; the others were not assessed.", "", "CARD-EXCERPT-MARKER", ""].join("\n")

type Scenario = {
  name: string
  env?: Record<string, string>
  commentId?: string
  deny?: boolean
  skip?: string
  method?: "POST" | "PATCH"
}

const scenarios: Scenario[] = [
  { name: "disabled", env: { PROOF_COMMENT: "false" }, skip: "comment input is false" },
  { name: "non-pr", env: { GITHUB_EVENT_NAME: "push" }, skip: "not a pull_request event" },
  { name: "no-token", env: { GH_TOKEN: "", GITHUB_TOKEN: "" }, skip: "no GitHub token" },
  { name: "missing-proof", skip: "proof.json not found" },
  { name: "permission-denied", deny: true, skip: "permission denied" },
  { name: "create", method: "POST" },
  { name: "update", commentId: "123", method: "PATCH" },
]

type Action = { Run: { name: string } }
type Reply = {
  name: string
  code: number | null
  stdout: string
  stderr: string
  calls: string
  body: string
}
type App = { replies: Reply[] }
type Snap = { count: number }

const commentHost = host<App, Action, Reply, Snap>({
  open: () => ({ replies: [] }),
  act(app, action) {
    const scenario = scenarios.find((item) => item.name === action.Run.name)!
    const caseRoot = mkdtempSync(join(root, "case-"))
    const proofDir = join(caseRoot, "proof")
    mkdirSync(proofDir, { recursive: true })
    const emptyDir = join(caseRoot, "empty")
    mkdirSync(emptyDir, { recursive: true })
    writeFileSync(join(proofDir, "proof.json"), JSON.stringify(report))
    writeFileSync(join(proofDir, "PROOF.md"), card)
    writeFileSync(join(proofDir, "run.log"), "RAW-LOG-SECRET\n")
    const calls = join(caseRoot, "calls.txt")
    const body = join(caseRoot, "body.md")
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
        PROOF_COMMENT: "true",
        PROOF_DIRECTORY: scenario.name === "missing-proof" ? emptyDir : proofDir,
        GH_TOKEN: "test-token",
        GITHUB_EVENT_NAME: "pull_request",
        PR_NUMBER: "1",
        GITHUB_REPOSITORY: "owner/repo",
        RUN_URL: "https://github.com/owner/repo/actions/runs/1",
        FAKE_GH_CALLS: calls,
        FAKE_GH_BODY: body,
        FAKE_GH_COMMENT_ID: scenario.commentId ?? "",
        FAKE_GH_DENY: scenario.deny ? "1" : "",
        ...(scenario.env ?? {}),
      },
    })
    const reply: Reply = {
      name: scenario.name,
      code: result.status,
      stdout: result.stdout,
      stderr: result.stderr,
      calls: existsSync(calls) ? readFileSync(calls, "utf8") : "",
      body: existsSync(body) ? readFileSync(body, "utf8") : "",
    }
    app.replies.push(reply)
    return reply
  },
  observe: (app) => ({ count: app.replies.length }),
})

export default test<Action, { calls: number }, { comment: typeof commentHost }>({
  id: "proofkit-pr-comment",
  description: "The PR comment helper skips safely, posts once, updates by hidden marker, and includes only card data",
  maxSteps: 10,
  hosts: { comment: commentHost },
  state: () => ({ calls: 0 }),
  choices: () => scenarios.map((scenario) => choice<Action>({ Run: { name: scenario.name } })),
  act(w, action) {
    w.state.calls += 1
    w.hosts.comment.send(action)
  },
  check(w) {
    w.apps.comment.replies.forEach((reply) => {
      const scenario = scenarios.find((item) => item.name === reply.name)!
      expect(reply.code, `${reply.name}: exit code`).toEqual(0)
      if (scenario.skip) {
        expect(reply.calls, `${reply.name}: no comment API write`).toEqual("")
        expect(reply.stdout.includes(scenario.skip), `${reply.name}: skip reason`).toEqual(true)
      } else {
        expect(reply.calls.includes(`--method ${scenario.method}`), `${reply.name}: comment method`).toEqual(true)
        expect(reply.body.startsWith("<!-- proofkit:proof-card -->"), `${reply.name}: hidden marker`).toEqual(true)
        expect(reply.body.includes("## Proofkit: PARTIAL"), `${reply.name}: verdict heading`).toEqual(true)
        expect(reply.body.includes("Some checks passed; the others were not assessed."), `${reply.name}: summary`).toEqual(true)
        expect(reply.body.includes("48/50 runs passed"), `${reply.name}: tear stats`).toEqual(true)
        expect(reply.body.includes("https://github.com/owner/repo/actions/runs/1"), `${reply.name}: run link`).toEqual(true)
        expect(reply.body.includes("CARD-EXCERPT-MARKER"), `${reply.name}: card excerpt`).toEqual(true)
        expect(reply.body.includes("RAW-LOG-SECRET"), `${reply.name}: raw logs excluded`).toEqual(false)
        expect(reply.stdout.includes(`proof comment ${scenario.method === "PATCH" ? "updated" : "posted"}`), `${reply.name}: result`).toEqual(true)
      }
    })
  },
})
