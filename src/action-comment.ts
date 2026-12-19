// Posts or updates one sticky PR comment from the proof card. Used by action.yml.
// Skips silently (exit 0) when comments are disabled, the event is not a pull request, no token is
// available, the card is missing, or GitHub denies the comment permission (for example a fork PR).
import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import type { ProofReport } from "./proof"

const MARKER = "<!-- proofkit:proof-card -->"
const trueValue = (value: string | undefined) => /^(1|true|yes|on)$/i.test((value ?? "").trim())

type ProofFiles = { json: string; card?: string }

function gitRoot(directory: string): string | null {
  const result = spawnSync("git", ["-C", directory, "rev-parse", "--show-toplevel"], { encoding: "utf8" })
  return result.status === 0 ? result.stdout.trim() : null
}

function findProofFiles(directory: string): ProofFiles | null {
  const candidates = [resolve(directory)]
  const root = gitRoot(directory)
  if (root) candidates.unshift(root)
  for (const candidate of candidates) {
    const json = join(candidate, "proof.json")
    if (existsSync(json)) return { json, card: join(candidate, "PROOF.md") }
  }
  return null
}

function tearCell(report: ProofReport): string {
  if (report.tear.skipped) return "skipped on request"
  const files = report.tear.files
  if (files.length === 0) return "not assessed"
  const runs = files.reduce((sum, file) => sum + file.tests.reduce((total, test) => total + test.runs, 0), 0)
  const passed = files.reduce((sum, file) => sum + file.tests.reduce((total, test) => total + test.passed, 0), 0)
  const failed = runs - passed
  return `${files.length} file${files.length === 1 ? "" : "s"}, ${passed}/${runs} runs passed${failed ? `, ${failed} failed` : ""}`
}

function strobeCell(report: ProofReport): string {
  if (report.strobe.skipped) return "skipped on request"
  if (!report.strobe.configured) return "not assessed"
  if (report.strobe.files.length === 0) return "not assessed (no bench files)"
  return report.strobe.files.map((file) => `${file.file}: ${file.status}${file.warned ? " (warned)" : ""}`).join("; ")
}

export function commentBody(report: ProofReport, card: string | undefined, runUrl: string): string {
  const lines = [
    MARKER,
    "",
    `## Proofkit: ${report.verdict.toUpperCase()}`,
    "",
    report.summary,
    "",
    "| Check | Result |",
    "|---|---|",
    `| Model tests | ${tearCell(report)} |`,
    `| Performance | ${strobeCell(report)} |`,
    "",
    runUrl ? `[Workflow run](${runUrl}) · artifact \`proof-card\`` : "Artifact `proof-card`",
  ]
  if (card) {
    lines.push("", "<details>", "<summary>Proof card excerpt</summary>", "", "~~~markdown", ...card.split("\n").slice(0, 60), "~~~", "</details>")
  }
  return `${lines.join("\n")}\n`
}

function skip(reason: string): number {
  console.log(`proof comment skipped: ${reason}`)
  return 0
}

export function main(env: NodeJS.ProcessEnv = process.env): number {
  if (!trueValue(env.PROOF_COMMENT)) return skip("comment input is false")
  if (env.GITHUB_EVENT_NAME !== "pull_request") return skip("not a pull_request event")
  const pr = (env.PR_NUMBER ?? "").trim()
  if (!pr) return skip("no pull request number")
  const token = env.GH_TOKEN || env.GITHUB_TOKEN
  if (!token) return skip("no GitHub token")
  const repo = env.GITHUB_REPOSITORY
  if (!repo) return skip("no GITHUB_REPOSITORY")

  const files = findProofFiles(env.PROOF_DIRECTORY ?? ".")
  if (!files) return skip("proof.json not found")
  let report: ProofReport
  try {
    report = JSON.parse(readFileSync(files.json, "utf8")) as ProofReport
  } catch {
    return skip("proof.json is not valid JSON")
  }
  const card = files.card && existsSync(files.card) ? readFileSync(files.card, "utf8") : undefined
  const runUrl = env.RUN_URL ?? ""
  const body = commentBody(report, card, runUrl)

  const endpoint = `repos/${repo}/issues/${pr}/comments`
  const list = spawnSync("gh", ["api", "--paginate", endpoint, "--jq", `.[] | select(.body | contains("${MARKER}")) | .id`], {
    encoding: "utf8",
    env,
  })
  if (list.status !== 0) return skip("GitHub API unavailable or comment permission denied")
  const id = list.stdout.split(/\s+/).find(Boolean)

  const directory = mkdtempSync(join(tmpdir(), "proofkit-comment-"))
  const bodyFile = join(directory, "comment.md")
  try {
    writeFileSync(bodyFile, body)
    const args = id
      ? ["api", "--method", "PATCH", `repos/${repo}/issues/comments/${id}`, "-F", `body=@${bodyFile}`]
      : ["api", "--method", "POST", endpoint, "-F", `body=@${bodyFile}`]
    const result = spawnSync("gh", args, { encoding: "utf8", env })
    if (result.status !== 0) return skip("GitHub API unavailable or comment permission denied")
    console.log(`proof comment ${id ? "updated" : "posted"}${id ? ` (${id})` : ""}`)
    return 0
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

if (import.meta.main) process.exit(main())
