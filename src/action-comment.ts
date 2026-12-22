// Posts or updates one sticky PR comment from the proof card. Used by action.yml.
// Skips (exit 0) when comments are disabled, the event is not a pull request, no token is available, the
// proof step produced no verdict, the card is missing, or GitHub denies the comment permission (a fork PR).
// Nothing here fails the job: the comment is a courtesy.
//
// Only a comment the token's own identity wrote is updated. The hidden marker alone does not identify it,
// since anyone can put one in a comment; the author is what cannot be forged. The Actions token's identity is
// known without a lookup; with an installation token, which cannot name itself, a comment qualifies only when
// the marker opens its body, as one of ours does and a quotation of one does not. And text that comes from the
// repository (file names, failure messages, tool output) stays inside a code span or a fence it cannot close.
// What a failed call printed is not published at all: the card excerpt is rendered from the report without it.
import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { renderCard, type ProofReport } from "./proof"

const MARKER = "<!-- proofkit:proof-card -->"
const VERDICTS = new Set(["passed", "failed", "partial", "inconclusive", "unproven"])
const STROBE_STATUSES = new Set(["better", "same", "worse", "unclear", "refused", "error"])
// The card excerpt: at most this many lines, this many characters on a line, and this many in all.
const EXCERPT_LINES = 60
const EXCERPT_LINE = 500
const EXCERPT_CHARS = 10_000
const trueValue = (value: string | undefined) => /^(1|true|yes|on)$/i.test((value ?? "").trim())

type ProofFiles = { json: string; card?: string }
type MarkerComment = { id: string; login: string; type: string; opens: boolean }

// Runs `gh` with the environment (the token included) and without a shell: arguments are passed as they
// are, so nothing that comes from the repository is ever interpreted.
function gh(args: string[], env: NodeJS.ProcessEnv) {
  return spawnSync("gh", args, { encoding: "utf8", env })
}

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

function isReport(value: unknown): value is ProofReport {
  if (typeof value !== "object" || value === null) return false
  const report = value as Partial<ProofReport>
  return (
    typeof report.verdict === "string" &&
    typeof report.summary === "string" &&
    typeof report.tear?.skipped === "boolean" &&
    Array.isArray(report.tear.files) &&
    typeof report.strobe?.configured === "boolean" &&
    Array.isArray(report.strobe.files)
  )
}

// The files `.proofkitignore` left out, as a note for a results cell; nothing when there are none.
function leftOutNote(ignored: string[] | undefined): string {
  return ignored?.length ? `, ${ignored.length} left out by \`.proofkitignore\`` : ""
}

function tearCell(report: ProofReport): string {
  if (report.tear.skipped) return "skipped on request"
  const files = report.tear.files
  const leftOut = report.ignored?.tear
  if (files.length === 0) return leftOut?.length ? `not assessed: ${leftOut.length} left out by \`.proofkitignore\`` : "not assessed"
  const runs = files.reduce((sum, file) => sum + file.tests.reduce((total, test) => total + test.runs, 0), 0)
  const passed = files.reduce((sum, file) => sum + file.tests.reduce((total, test) => total + test.passed, 0), 0)
  const failed = runs - passed
  return `${files.length} file${files.length === 1 ? "" : "s"}, ${passed}/${runs} runs passed${failed ? `, ${failed} failed` : ""}${leftOutNote(leftOut)}`
}

// Text from the repository as one table cell: a code span whose delimiter is longer than any run of
// backticks in the text, with pipes escaped, so it can neither split the row nor become markdown or a mention.
export function cell(text: string): string {
  const flat = text.replace(/\s*\n\s*/g, " ").replace(/\|/g, "\\|")
  const longest = Math.max(0, ...(flat.match(/`+/g) ?? []).map((run) => run.length))
  const fence = "`".repeat(longest + 1)
  return `${fence} ${flat} ${fence}`
}

function strobeCell(report: ProofReport): string {
  if (report.strobe.skipped) return "skipped on request"
  if (!report.strobe.configured) return "not assessed"
  const leftOut = report.ignored?.benches
  if (report.strobe.files.length === 0) {
    return leftOut?.length ? `not assessed: ${leftOut.length} left out by \`.proofkitignore\`` : "not assessed (no bench files)"
  }
  return (
    report.strobe.files
      .map((file) => `${cell(String(file.file))}: ${STROBE_STATUSES.has(file.status) ? file.status : "unknown"}${file.warned ? " (warned)" : ""}`)
      .join("; ") + leftOutNote(leftOut)
  )
}

// A link only for a plain http(s) address: in a link target anything else could end the link early.
function runLine(runUrl: string): string {
  const url = /^https?:\/\/[^\s()<>"]+$/.exec(runUrl)?.[0]
  return url ? `[Workflow run](${url}) · artifact \`proof-card\`` : "Artifact `proof-card`"
}

// A tilde fence one character longer than the longest run of tildes in the text, so no line of the text can
// close it. Three is the shortest fence there is.
export function fenceFor(text: string): string {
  const longest = Math.max(0, ...(text.match(/~+/g) ?? []).map((run) => run.length))
  return "~".repeat(Math.max(3, longest + 1))
}

export type Excerpt = { text: string; shown: number; total: number; truncated: boolean }

// The start of the card: long lines are cut and the whole is capped, so the comment stays readable and well
// under GitHub's size limit whatever the repository put in it. Control characters (terminal colour codes
// among them) are dropped.
export function excerpt(card: string): Excerpt {
  const all = card
    .replace(/\r/g, "")
    .replace(/\n+$/, "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .split("\n")
  const kept: string[] = []
  let used = 0
  for (const line of all) {
    const characters = [...line]
    const cut = characters.length > EXCERPT_LINE ? `${characters.slice(0, EXCERPT_LINE).join("")} …` : line
    if (kept.length >= EXCERPT_LINES || used + cut.length > EXCERPT_CHARS) break
    kept.push(cut)
    used += cut.length + 1
  }
  return { text: kept.join("\n"), shown: kept.length, total: all.length, truncated: kept.length < all.length }
}

export function commentBody(report: ProofReport, card: string | undefined, runUrl: string): string {
  // Only the words proofkit uses; the heading must stay one line that says what it means.
  const verdict = VERDICTS.has(report.verdict) ? report.verdict.toUpperCase() : "UNKNOWN"
  const lines = [
    MARKER,
    "",
    `## Proofkit: ${verdict}`,
    "",
    report.summary,
    "",
    "| Check | Result |",
    "|---|---|",
    `| Model tests | ${tearCell(report)} |`,
    `| Performance | ${strobeCell(report)} |`,
    "",
    runLine(runUrl),
  ]
  if (card) {
    const part = excerpt(card)
    const fence = fenceFor(part.text)
    lines.push("", "<details>", "<summary>Proof card excerpt</summary>", "", `${fence}markdown`, part.text, fence)
    if (part.truncated) {
      lines.push("", `_First ${part.shown} of ${part.total} lines; the whole card is in the \`proof-card\` artifact._`)
    }
    lines.push("</details>")
  }
  return `${lines.join("\n")}\n`
}

// Every comment on the pull request that carries the marker, oldest first, with who wrote it and whether the
// marker opens its body, as one of ours does. A comment that merely quotes ours has other text first.
function markerComments(repo: string, pr: string, env: NodeJS.ProcessEnv): MarkerComment[] | null {
  const jq = `.[] | select(.body | contains("${MARKER}")) | [(.id | tostring), (.user.login // ""), (.user.type // ""), (.body | startswith("${MARKER}"))] | @tsv`
  const list = gh(["api", "--paginate", `repos/${repo}/issues/${pr}/comments`, "--jq", jq], env)
  if (list.status !== 0) return null
  return list.stdout.split("\n").flatMap((line) => {
    const [id, login, type, opens] = line.split("\t")
    return id && /^\d+$/.test(id) ? [{ id, login: login ?? "", type: type ?? "", opens: opens !== "false" }] : []
  })
}

// The login the token acts as, or null when the token cannot read it. A personal access token or a
// user-to-server token can; the Actions token and GitHub App installation tokens cannot. The Actions token is
// known without a lookup, though: it always acts as `github-actions[bot]`. The helper sees it when the token in
// use is the run's own `GITHUB_TOKEN`, as it is by default: the action passes that token beside `GH_TOKEN`, set
// to the `token` input or to that same token, and only the second leaves the two equal. A step is not given
// `GITHUB_TOKEN` by default, so the action has to pass it; without that line the helper can never tell, and
// matches by bot author. Only an installation token is left without a name of its own.
const ACTIONS_BOT = "github-actions[bot]"
const isActionsToken = (env: NodeJS.ProcessEnv): boolean =>
  env.GITHUB_ACTIONS === "true" && !!env.GITHUB_TOKEN && env.GH_TOKEN === env.GITHUB_TOKEN
function ownLogin(env: NodeJS.ProcessEnv): string | null {
  if (isActionsToken(env)) return ACTIONS_BOT
  const result = gh(["api", "user", "--jq", ".login"], env)
  const login = result.status === 0 ? result.stdout.trim() : ""
  return login || null
}

function skip(reason: string): number {
  console.log(`proof comment skipped: ${reason}`)
  return 0
}

const refused = (result: { stderr: string }) => /HTTP (403|404)\b/.test(result.stderr)

export function main(env: NodeJS.ProcessEnv = process.env): number {
  if (!trueValue(env.PROOF_COMMENT)) return skip("comment input is false")
  if (env.GITHUB_EVENT_NAME !== "pull_request") return skip("not a pull_request event")
  const pr = (env.PR_NUMBER ?? "").trim()
  if (!pr) return skip("no pull request number")
  if (!/^\d+$/.test(pr)) return skip("the pull request number is not a number")
  const token = env.GH_TOKEN || env.GITHUB_TOKEN
  if (!token) return skip("no GitHub token")
  const repo = env.GITHUB_REPOSITORY
  if (!repo) return skip("no GITHUB_REPOSITORY")
  // Only a report from this run's proof step. Without its verdict, a proof.json that is merely in the
  // checkout (committed, or left behind) must not be spoken for.
  const stepVerdict = (env.PROOF_VERDICT ?? "").trim()
  if (!VERDICTS.has(stepVerdict)) return skip("the proof step reported no verdict")

  const files = findProofFiles(env.PROOF_DIRECTORY ?? ".")
  if (!files) return skip("proof.json not found")
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(files.json, "utf8"))
  } catch {
    return skip("proof.json is not valid JSON")
  }
  if (!isReport(parsed)) return skip("proof.json is not a proof report")
  if (parsed.verdict !== stepVerdict) return skip("proof.json is not this run's report")
  // The excerpt is rendered from this run's report, without what a failed call printed (process output can
  // hold anything a test printed), and not read from PROOF.md: the card on disk keeps that output, and it
  // is in the `proof-card` artifact for whoever can read the run.
  const card = files.card && existsSync(files.card) ? renderCard(parsed, { diagnostics: false }) : undefined
  const body = commentBody(parsed, card, env.RUN_URL ?? "")

  const comments = markerComments(repo, pr, env)
  if (!comments) return skip("GitHub API unavailable or comment permission denied")
  // The comments this identity wrote, and only those are updated: with write access GitHub lets a token edit
  // another author's comment, so a refusal is not what keeps a foreign comment intact. With the login known the
  // match is exact and the oldest is kept. Without it (an installation token), a bot-written comment whose
  // body opens with the marker qualifies, newest first: one that merely quotes ours does not.
  const login = ownLogin(env)
  const ours = comments.filter((comment) => (login ? comment.login === login : comment.type === "Bot" && comment.opens))
  const candidates = login ? ours : ours.reverse()

  const endpoint = `repos/${repo}/issues/${pr}/comments`
  const directory = mkdtempSync(join(tmpdir(), "proofkit-comment-"))
  const bodyFile = join(directory, "comment.md")
  try {
    writeFileSync(bodyFile, body)
    for (const comment of candidates) {
      const result = gh(["api", "--method", "PATCH", `repos/${repo}/issues/comments/${comment.id}`, "-F", `body=@${bodyFile}`], env)
      if (result.status === 0) {
        // Said when the match could not be exact, so a custom token's setup can be understood from the log.
        const how = login ? "" : " (the token's login is not readable; matched by bot author)"
        console.log(`proof comment updated (${comment.id})${how}`)
        return 0
      }
      if (!refused(result)) return skip("GitHub API unavailable or comment permission denied")
      // Not this identity's to edit any more, or gone: try the next one, else post a new comment.
    }
    const created = gh(["api", "--method", "POST", endpoint, "-F", `body=@${bodyFile}`], env)
    if (created.status !== 0) return skip("GitHub API unavailable or comment permission denied")
    console.log("proof comment posted")
    return 0
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

if (import.meta.main) {
  try {
    process.exit(main())
  } catch (error) {
    console.error(`proof comment skipped: ${error instanceof Error ? error.message : String(error)}`)
    process.exit(0)
  }
}
