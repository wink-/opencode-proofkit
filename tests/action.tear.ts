import { spawnSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { fileURLToPath } from "node:url"
import { choice, expect, host, test } from "@anomaly/tear/mbt"

const root = mkdtempSync(join(tmpdir(), "proofkit-action-"))
process.once("exit", () => rmSync(root, { recursive: true, force: true }))

const actionRoot = join(root, "action")
mkdirSync(join(actionRoot, "src"), { recursive: true })
writeFileSync(join(actionRoot, "src", "cli.ts"), "")
const bin = join(root, "bin")
mkdirSync(bin, { recursive: true })
const fakeBun = join(bin, "bun")
writeFileSync(
  fakeBun,
  [
    "#!/usr/bin/env bash",
    "printf '%s\\n' \"$@\" > \"$FAKE_BUN_ARGS\"",
    "FAKE_BUN_VERDICT=${FAKE_BUN_VERDICT-PARTIAL}",
    "if [ -n \"$FAKE_BUN_VERDICT\" ]; then printf '%s\\n' \"$FAKE_BUN_VERDICT: fake proof summary\"; fi",
    "printf '%s\\n' 'card: fake'",
    "junit=",
    "gate=0",
    "for arg in \"$@\"; do if [ \"$arg\" = --fail-on-partial ]; then gate=1; fi; done",
    "while [ $# -gt 0 ]; do if [ \"$1\" = --junit ]; then junit=$2; fi; shift; done",
    "if [ -n \"$junit\" ]; then",
    "  if [ \"${FAKE_BUN_JUNIT_FAIL:-}\" = 1 ]; then printf '%s\\n' \"junit error: could not write $junit\" >&2",
    "  else printf 'junit: %s\\n' \"/fake/$junit\"; fi",
    "fi",
    // The real CLI's exit codes: 0 passed or partial, 1 failed, 2 inconclusive or unproven, and 1 for
    // partial when --fail-on-partial is given. A scenario can still force a code with FAKE_BUN_EXIT.
    "code=${FAKE_BUN_EXIT-}",
    "if [ -z \"$code\" ]; then",
    "  code=0",
    "  case \"$FAKE_BUN_VERDICT\" in FAILED) code=1 ;; INCONCLUSIVE|UNPROVEN) code=2 ;; esac",
    "  if [ \"$code\" = 0 ] && [ \"$gate\" = 1 ] && [ \"$FAKE_BUN_VERDICT\" = PARTIAL ]; then code=1; fi",
    "  if [ -n \"$junit\" ] && [ \"${FAKE_BUN_JUNIT_FAIL:-}\" = 1 ]; then code=3; fi",
    "fi",
    // Like the CLI, the gate line is said only when the gate is what makes the run exit 1.
    "if [ \"$code\" = 1 ] && [ \"$gate\" = 1 ] && [ \"$FAKE_BUN_VERDICT\" = PARTIAL ]; then",
    "  printf '%s\\n' \"exit: 1 (partial counts as a failure because --fail-on-partial is set)\"",
    "fi",
    "exit \"$code\"",
    "",
  ].join("\n"),
)
chmodSync(fakeBun, 0o755)

const script = fileURLToPath(new URL("../scripts/action-proof.sh", import.meta.url))
const yaml = (Bun as unknown as { YAML: { parse(text: string): unknown } }).YAML
const manifest = yaml.parse(readFileSync(fileURLToPath(new URL("../action.yml", import.meta.url)), "utf8")) as {
  name: string
  inputs: Record<string, { default?: string; required?: boolean }>
  outputs: Record<string, { value: string }>
  runs: { using: string; steps: Array<Record<string, unknown>> }
}
const example = readFileSync(fileURLToPath(new URL("../examples/proof-on-pr.yml", import.meta.url)), "utf8")
const selfProof = readFileSync(fileURLToPath(new URL("../.github/workflows/proof.yml", import.meta.url)), "utf8")

type Scenario = {
  name: string
  env?: Record<string, string>
  expectedArgs: string[]
  expectedCode: number
  expectedVerdict: string
  expectedOutputs: string
  // "git": the proof directory is a small git checkout whose only remote-tracking ref is origin/develop.
  // "plain": an empty directory that is not a git repository. Either way PROOF_DIRECTORY is set to it.
  checkout?: "git" | "plain"
}

// A stand-in for a pull request checkout with fetch-depth: 0: the target branch is there as a remote ref.
function makeCheckout(directory: string, kind: "git" | "plain"): void {
  mkdirSync(directory, { recursive: true })
  if (kind === "plain") return
  const git = (...args: string[]) => spawnSync("git", ["-C", directory, ...args], { encoding: "utf8" })
  git("init", "-q")
  git("-c", "user.name=test", "-c", "user.email=test@example.invalid", "commit", "-q", "--allow-empty", "-m", "init")
  git("update-ref", "refs/remotes/origin/develop", "HEAD")
}

const REPO = "<checkout>"

const cli = join(actionRoot, "src", "cli.ts")
const outputs = (verdict: string, code: number, junit = "") => `verdict=${verdict}\nexit-code=${code}\njunit=${junit}\n`

const scenarios: Scenario[] = [
  {
    name: "defaults",
    expectedArgs: [cli, "--dir", "."],
    expectedCode: 0,
    expectedVerdict: "partial",
    expectedOutputs: outputs("partial", 0),
  },
  {
    name: "all-options",
    env: {
      PROOF_DIRECTORY: "packages/app",
      PROOF_BASE: "origin/main",
      PROOF_RUNS: "25",
      PROOF_SKIP_TEAR: "true",
      PROOF_SKIP_STROBE: "TRUE",
      PROOF_JUNIT: "true",
      PROOF_FAIL_ON_PARTIAL: "true",
    },
    expectedArgs: [
      cli,
      "--dir",
      "packages/app",
      "--base",
      "origin/main",
      "--runs",
      "25",
      "--skip-tear",
      "--skip-strobe",
      "--junit",
      "proof.junit.xml",
      "--fail-on-partial",
    ],
    // The gate is on and the fake proof is partial, so the effective code is 1.
    expectedCode: 1,
    expectedVerdict: "partial",
    expectedOutputs: outputs("partial", 1, "/fake/proof.junit.xml"),
  },
  {
    name: "no-base-wins",
    env: { PROOF_BASE: "origin/main", PROOF_NO_BASE: "true" },
    expectedArgs: [cli, "--dir", ".", "--no-base"],
    expectedCode: 0,
    expectedVerdict: "partial",
    expectedOutputs: outputs("partial", 0),
  },
  {
    name: "failed-verdict",
    env: { FAKE_BUN_EXIT: "1", FAKE_BUN_VERDICT: "FAILED" },
    expectedArgs: [cli, "--dir", "."],
    expectedCode: 1,
    expectedVerdict: "failed",
    expectedOutputs: outputs("failed", 1),
  },
  {
    name: "unknown-verdict",
    env: { FAKE_BUN_VERDICT: "" },
    expectedArgs: [cli, "--dir", "."],
    expectedCode: 0,
    expectedVerdict: "unknown",
    expectedOutputs: outputs("unknown", 0),
  },
  {
    name: "junit-enabled",
    env: { PROOF_JUNIT: "TRUE" },
    expectedArgs: [cli, "--dir", ".", "--junit", "proof.junit.xml"],
    expectedCode: 0,
    expectedVerdict: "partial",
    expectedOutputs: outputs("partial", 0, "/fake/proof.junit.xml"),
  },
  {
    // The CLI cannot write the XML: it exits 3 and prints "junit error:", so the junit output stays empty.
    name: "junit-write-failed",
    env: { PROOF_JUNIT: "true", FAKE_BUN_EXIT: "3", FAKE_BUN_JUNIT_FAIL: "1" },
    expectedArgs: [cli, "--dir", ".", "--junit", "proof.junit.xml"],
    expectedCode: 3,
    expectedVerdict: "partial",
    expectedOutputs: outputs("partial", 3),
  },
  {
    // The gate is on and the proof is partial: the CLI exits 1 and the verdict stays partial.
    name: "fail-on-partial",
    env: { PROOF_FAIL_ON_PARTIAL: "true" },
    expectedArgs: [cli, "--dir", ".", "--fail-on-partial"],
    expectedCode: 1,
    expectedVerdict: "partial",
    expectedOutputs: outputs("partial", 1),
  },
  {
    name: "passed-with-fail-on-partial",
    env: { PROOF_FAIL_ON_PARTIAL: "TRUE", FAKE_BUN_VERDICT: "PASSED" },
    expectedArgs: [cli, "--dir", ".", "--fail-on-partial"],
    expectedCode: 0,
    expectedVerdict: "passed",
    expectedOutputs: outputs("passed", 0),
  },
  {
    name: "failed-with-fail-on-partial",
    env: { PROOF_FAIL_ON_PARTIAL: "true", FAKE_BUN_VERDICT: "FAILED" },
    expectedArgs: [cli, "--dir", ".", "--fail-on-partial"],
    expectedCode: 1,
    expectedVerdict: "failed",
    expectedOutputs: outputs("failed", 1),
  },
  {
    name: "invalid-boolean",
    env: { PROOF_SKIP_TEAR: "maybe" },
    expectedArgs: [],
    expectedCode: 2,
    expectedVerdict: "",
    expectedOutputs: "",
  },
  {
    name: "invalid-fail-on-partial-boolean",
    env: { PROOF_FAIL_ON_PARTIAL: "maybe" },
    expectedArgs: [],
    expectedCode: 2,
    expectedVerdict: "",
    expectedOutputs: "",
  },
  {
    name: "invalid-junit-boolean",
    env: { PROOF_JUNIT: "maybe" },
    expectedArgs: [],
    expectedCode: 2,
    expectedVerdict: "",
    expectedOutputs: "",
  },
  {
    // The gate would exit 1, but the JUnit export failed: 3 wins and the gate line is not printed.
    name: "gate-junit-write-failed",
    env: { PROOF_FAIL_ON_PARTIAL: "true", PROOF_JUNIT: "true", FAKE_BUN_JUNIT_FAIL: "1" },
    expectedArgs: [cli, "--dir", ".", "--junit", "proof.junit.xml", "--fail-on-partial"],
    expectedCode: 3,
    expectedVerdict: "partial",
    expectedOutputs: outputs("partial", 3),
  },
  {
    // On a pull request the targeted branch is the base, when the checkout has it.
    name: "pr-base-used",
    checkout: "git",
    env: { PROOF_PR_BASE: "develop" },
    expectedArgs: [cli, "--dir", REPO, "--base", "origin/develop"],
    expectedCode: 0,
    expectedVerdict: "partial",
    expectedOutputs: outputs("partial", 0),
  },
  {
    // Missing in the checkout: said with a warning, never fatal, and proofkit's own detection is used.
    name: "pr-base-unresolvable",
    checkout: "git",
    env: { PROOF_PR_BASE: "release/9.9" },
    expectedArgs: [cli, "--dir", REPO],
    expectedCode: 0,
    expectedVerdict: "partial",
    expectedOutputs: outputs("partial", 0),
  },
  {
    // A branch name may hold a literal %0A: it must reach the warning as text, not as a line break.
    name: "pr-base-unresolvable-percent",
    checkout: "git",
    env: { PROOF_PR_BASE: "release/9%0A9" },
    expectedArgs: [cli, "--dir", REPO],
    expectedCode: 0,
    expectedVerdict: "partial",
    expectedOutputs: outputs("partial", 0),
  },
  {
    // No pull request (the variable is empty on other events): nothing changes.
    name: "pr-base-empty",
    checkout: "git",
    env: { PROOF_PR_BASE: "" },
    expectedArgs: [cli, "--dir", REPO],
    expectedCode: 0,
    expectedVerdict: "partial",
    expectedOutputs: outputs("partial", 0),
  },
  {
    name: "no-base-beats-pr-base",
    checkout: "git",
    env: { PROOF_PR_BASE: "develop", PROOF_NO_BASE: "true" },
    expectedArgs: [cli, "--dir", REPO, "--no-base"],
    expectedCode: 0,
    expectedVerdict: "partial",
    expectedOutputs: outputs("partial", 0),
  },
  {
    name: "base-beats-pr-base",
    checkout: "git",
    env: { PROOF_PR_BASE: "develop", PROOF_BASE: "origin/main" },
    expectedArgs: [cli, "--dir", REPO, "--base", "origin/main"],
    expectedCode: 0,
    expectedVerdict: "partial",
    expectedOutputs: outputs("partial", 0),
  },
  {
    name: "pr-base-outside-git",
    checkout: "plain",
    env: { PROOF_PR_BASE: "develop" },
    expectedArgs: [cli, "--dir", REPO],
    expectedCode: 0,
    expectedVerdict: "partial",
    expectedOutputs: outputs("partial", 0),
  },
]

type Action = { Run: { name: string } } | { Manifest: {} }
// The self-proof runs this suite inside the action, with the action's own PROOF_* variables in the
// environment. Each scenario starts from a clean copy, so only its own inputs reach the script.
const cleanEnv = (): NodeJS.ProcessEnv =>
  Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(PROOF_|FAKE_BUN_|GITHUB_OUTPUT$)/.test(key)))
type Reply =
  | { kind: "run"; name: string; code: number | null; args: string[]; outputs: string; stdout: string; stderr: string; checkout: string }
  | {
      kind: "manifest"
      name: string
      using: string
      inputs: string[]
      inputDefaults: Record<string, string | undefined>
      outputs: string[]
      outputValues: string[]
      steps: number
      installCommand: string
      runStepId: string
      exampleHasUses: boolean
      exampleUploads: boolean
      exampleAlways: boolean
      exampleComments: boolean
      exampleCommentPermission: boolean
      selfProofLocal: boolean
      selfProofPermissions: boolean
      selfProofSummary: boolean
      selfProofUploads: boolean
      selfProofAlways: boolean
      selfProofComments: boolean
      selfProofCommentPermission: boolean
      commentStepId: string
      commentStepIf: string
      commentStepRun: string
      commentToken: string
      commentRunToken: string
      commentStepVerdict: string
      proofStepJunit: string
      exampleJunit: boolean
      exampleUploadsJunit: boolean
      selfProofJunit: boolean
      selfProofUploadsJunit: boolean
      proofStepFailOnPartial: string
      exampleDocumentsGate: boolean
      exampleGateOff: boolean
      selfProofGateOff: boolean
      proofStepPrBase: string
      exampleDocumentsPrBase: boolean
    }
type App = { replies: Reply[] }
type Snap = { count: number }

const actionHost = host<App, Action, Reply, Snap>({
  open: () => ({ replies: [] }),
  act(app, action) {
    let reply: Reply
    if ("Manifest" in action) {
      const install = manifest.runs.steps.find((step) => String(step.run ?? "").includes("bun install"))
      const proof = manifest.runs.steps.find((step) => step.id === "proof")
      const comment = manifest.runs.steps.find((step) => step.id === "comment")
      reply = {
        kind: "manifest",
        name: manifest.name,
        using: manifest.runs.using,
        inputs: Object.keys(manifest.inputs).sort(),
        inputDefaults: Object.fromEntries(Object.entries(manifest.inputs).map(([key, value]) => [key, value.default])),
        outputs: Object.keys(manifest.outputs).sort(),
        outputValues: Object.values(manifest.outputs).map((output) => output.value),
        steps: manifest.runs.steps.length,
        installCommand: String(install?.run ?? ""),
        runStepId: String(proof?.id ?? ""),
        exampleHasUses: example.includes("uses: wink-/opencode-proofkit@main"),
        exampleUploads: example.includes("actions/upload-artifact@v4") && example.includes("PROOF.md") && example.includes("proof.json"),
        exampleAlways: example.includes("if: always()"),
        exampleComments: example.includes("comment: true"),
        exampleCommentPermission: example.includes("pull-requests: write"),
        selfProofLocal: selfProof.includes("uses: ./"),
        selfProofPermissions: selfProof.includes("contents: read"),
        selfProofSummary: selfProof.includes("GITHUB_STEP_SUMMARY"),
        selfProofUploads: selfProof.includes("actions/upload-artifact@v4") && selfProof.includes("PROOF.md") && selfProof.includes("proof.json"),
        selfProofAlways: selfProof.includes("if: always()"),
        selfProofComments: selfProof.includes("comment: true"),
        selfProofCommentPermission: selfProof.includes("pull-requests: write"),
        commentStepId: String(comment?.id ?? ""),
        commentStepIf: String(comment?.if ?? ""),
        commentStepRun: String(comment?.run ?? ""),
        commentToken: String((comment?.env as Record<string, string> | undefined)?.GH_TOKEN ?? ""),
        commentRunToken: String((comment?.env as Record<string, string> | undefined)?.GITHUB_TOKEN ?? ""),
        commentStepVerdict: String((comment?.env as Record<string, string> | undefined)?.PROOF_VERDICT ?? ""),
        proofStepJunit: String((proof?.env as Record<string, string> | undefined)?.PROOF_JUNIT ?? ""),
        exampleJunit: example.includes("junit: true"),
        exampleUploadsJunit: example.includes("proof.junit.xml"),
        selfProofJunit: selfProof.includes("junit: true"),
        selfProofUploadsJunit: selfProof.includes("proof.junit.xml"),
        proofStepFailOnPartial: String((proof?.env as Record<string, string> | undefined)?.PROOF_FAIL_ON_PARTIAL ?? ""),
        // Documented in a comment, but no uncommented `fail_on_partial:` setting: the gate stays opt-in.
        exampleDocumentsGate: /#[^\n]*fail_on_partial:/.test(example),
        exampleGateOff: !/^\s*fail_on_partial:/m.test(example),
        selfProofGateOff: !/^\s*fail_on_partial:/m.test(selfProof),
        proofStepPrBase: String((proof?.env as Record<string, string> | undefined)?.PROOF_PR_BASE ?? ""),
        exampleDocumentsPrBase: example.includes("pull request's base branch"),
      }
    } else {
      const scenario = scenarios.find((item) => item.name === action.Run.name)!
      const runDir = mkdtempSync(join(root, "run-"))
      const argsFile = join(runDir, "args.txt")
      const outputFile = join(runDir, "github-output.txt")
      const checkout = join(runDir, "checkout")
      if (scenario.checkout) makeCheckout(checkout, scenario.checkout)
      const result = spawnSync("bash", [script], {
        encoding: "utf8",
        env: {
          ...cleanEnv(),
          PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
          PROOF_ACTION_PATH: actionRoot,
          GITHUB_OUTPUT: outputFile,
          FAKE_BUN_ARGS: argsFile,
          ...(scenario.checkout ? { PROOF_DIRECTORY: checkout } : {}),
          ...(scenario.env ?? {}),
        },
      })
      const args = existsSync(argsFile) ? readFileSync(argsFile, "utf8").trim().split("\n").filter(Boolean) : []
      const outputs = existsSync(outputFile) ? readFileSync(outputFile, "utf8") : ""
      reply = {
        kind: "run",
        name: scenario.name,
        code: result.status,
        args,
        outputs,
        stdout: result.stdout,
        stderr: result.stderr,
        checkout,
      }
    }
    app.replies.push(reply)
    return reply
  },
  observe: (app) => ({ count: app.replies.length }),
})

export default test<Action, { calls: number }, { action: typeof actionHost }>({
  id: "proofkit-github-action",
  description: "The composite action manifest, proof invocation script, argument mapping, base precedence, outputs, effective exit code, and opt-in gates are correct",
  maxSteps: 22,
  hosts: { action: actionHost },
  state: () => ({ calls: 0 }),
  choices: () => [
    ...scenarios.map((scenario) => choice<Action>({ Run: { name: scenario.name } })),
    choice<Action>({ Manifest: {} }),
  ],
  act(w, action) {
    w.state.calls += 1
    w.hosts.action.send(action)
  },
  check(w) {
    w.apps.action.replies.forEach((reply) => {
      if (reply.kind === "manifest") {
        expect(reply.name, "action name").toEqual("Proofkit")
        expect(reply.using, "action runner").toEqual("composite")
        expect(reply.inputs, "action inputs").toEqual([
          "base",
          "bun_version",
          "comment",
          "directory",
          "fail_on_partial",
          "junit",
          "no_base",
          "runs",
          "skip_strobe",
          "skip_tear",
          "token",
        ])
        expect(reply.inputDefaults["directory"], "directory default").toEqual(".")
        expect(reply.inputDefaults["base"], "base default").toEqual("")
        expect(reply.inputDefaults["no_base"], "no_base default").toEqual("false")
        expect(reply.inputDefaults["runs"], "runs default").toEqual("")
        expect(reply.inputDefaults["skip_tear"], "skip_tear default").toEqual("false")
        expect(reply.inputDefaults["skip_strobe"], "skip_strobe default").toEqual("false")
        expect(reply.inputDefaults["bun_version"], "bun_version default").toEqual("1.4.5")
        expect(reply.inputDefaults["comment"], "comment default").toEqual("false")
        expect(reply.inputDefaults["token"], "token default").toEqual("")
        expect(reply.inputDefaults["junit"], "junit default").toEqual("false")
        expect(reply.inputDefaults["fail_on_partial"], "fail_on_partial default").toEqual("false")
        expect(reply.outputs, "action outputs").toEqual(["exit-code", "junit", "verdict"])
        expect(reply.outputValues, "action output values").toEqual([
          "${{ steps.proof.outputs.verdict }}",
          "${{ steps.proof.outputs.exit-code }}",
          "${{ steps.proof.outputs.junit }}",
        ])
        expect(reply.steps, "composite step count").toEqual(4)
        expect(reply.installCommand, "install command").toEqual("bun install --frozen-lockfile")
        expect(reply.runStepId, "proof step id").toEqual("proof")
        expect(reply.proofStepJunit, "proof step receives the junit input").toEqual("${{ inputs.junit }}")
        expect(reply.proofStepFailOnPartial, "proof step receives the fail_on_partial input").toEqual(
          "${{ inputs.fail_on_partial }}",
        )
        expect(reply.exampleDocumentsGate, "example documents the partial gate").toEqual(true)
        expect(reply.exampleGateOff, "example leaves the partial gate off").toEqual(true)
        expect(reply.selfProofGateOff, "self-proof leaves the partial gate off").toEqual(true)
        expect(reply.proofStepPrBase, "proof step receives the pull request's base branch").toEqual("${{ github.base_ref }}")
        expect(reply.exampleDocumentsPrBase, "example documents the pull request base").toEqual(true)
        expect(reply.commentStepId, "comment step id").toEqual("comment")
        expect(reply.commentStepIf, "comment step runs on failure").toEqual("always()")
        expect(reply.commentStepRun.includes("src/action-comment.ts"), "comment step runs the helper").toEqual(true)
        expect(reply.commentToken.includes("inputs.token || github.token"), "comment token fallback").toEqual(true)
        // A step is not given GITHUB_TOKEN by default. Without it the helper cannot know the token in use is the
        // run's own, and matches its comment by bot author instead of by name.
        expect(reply.commentRunToken, "comment step passes the run's own token beside the one in use").toEqual("${{ github.token }}")
        expect(reply.commentStepVerdict, "comment step receives the proof step's verdict").toEqual("${{ steps.proof.outputs.verdict }}")
        expect(reply.exampleHasUses, "example uses the action").toEqual(true)
        expect(reply.exampleUploads, "example uploads the card").toEqual(true)
        expect(reply.exampleAlways, "example uploads on failure").toEqual(true)
        expect(reply.exampleComments, "example enables comments").toEqual(true)
        expect(reply.exampleCommentPermission, "example grants pull-requests write").toEqual(true)
        expect(reply.exampleJunit, "example enables the JUnit export").toEqual(true)
        expect(reply.exampleUploadsJunit, "example uploads the JUnit XML").toEqual(true)
        expect(reply.selfProofLocal, "self-proof uses the local action").toEqual(true)
        expect(reply.selfProofPermissions, "self-proof has read-only contents permission").toEqual(true)
        expect(reply.selfProofSummary, "self-proof writes a job summary").toEqual(true)
        expect(reply.selfProofUploads, "self-proof uploads the card").toEqual(true)
        expect(reply.selfProofAlways, "self-proof uploads on failure").toEqual(true)
        expect(reply.selfProofComments, "self-proof enables comments").toEqual(true)
        expect(reply.selfProofCommentPermission, "self-proof grants pull-requests write").toEqual(true)
        expect(reply.selfProofJunit, "self-proof enables the JUnit export").toEqual(true)
        expect(reply.selfProofUploadsJunit, "self-proof uploads the JUnit XML").toEqual(true)
      } else {
        const scenario = scenarios.find((item) => item.name === reply.name)!
        expect(reply.args, `${reply.name}: proof arguments`).toEqual(scenario.expectedArgs.map((arg) => (arg === REPO ? reply.checkout : arg)))
        expect(reply.code, `${reply.name}: exit code`).toEqual(scenario.expectedCode)
        expect(reply.outputs, `${reply.name}: outputs`).toEqual(scenario.expectedOutputs)
        if (scenario.name.startsWith("invalid-")) {
          expect(reply.stderr.includes("invalid boolean input 'maybe'"), `${reply.name}: error message`).toEqual(true)
        }
        if (scenario.name === "junit-write-failed" || scenario.name === "gate-junit-write-failed") {
          // The script echoes the CLI's output, error line included, and must not read that line as the path.
          expect(reply.stdout.includes("junit error: could not write proof.junit.xml"), `${reply.name}: CLI error is echoed`).toEqual(true)
          expect(reply.outputs.endsWith("exit-code=3\njunit=\n"), `${reply.name}: 3 and no path after a failed export`).toEqual(true)
        }
        if (scenario.name === "gate-junit-write-failed") {
          expect(reply.stdout.includes("(partial counts as a failure"), `${reply.name}: the gate is not blamed for a failed export`).toEqual(false)
        }
        if (scenario.name === "fail-on-partial") {
          expect(reply.stdout.includes("exit: 1 (partial counts as a failure because --fail-on-partial is set)"), `${reply.name}: the gate is named when it causes the exit`).toEqual(true)
        }
        // What the script says about the base: a plain line when the pull request's base is used, a warning when it is not available.
        const said = reply.stdout.includes("proofkit: base is origin/develop (the pull request's base branch)")
        const warned = reply.stdout.includes("::warning::pull request base '")
        const missing = `'origin/${scenario.env?.PROOF_PR_BASE ?? ""}' is not in this checkout`
        if (scenario.name === "pr-base-used") {
          expect(said, `${reply.name}: the pull request's base is announced`).toEqual(true)
          expect(warned, `${reply.name}: nothing to warn about`).toEqual(false)
        }
        if (scenario.name === "pr-base-unresolvable" || scenario.name === "pr-base-outside-git") {
          expect(warned, `${reply.name}: the missing base is announced as a warning`).toEqual(true)
          expect(reply.stdout.includes(missing), `${reply.name}: the warning names the ref`).toEqual(true)
          expect(said, `${reply.name}: the base is not claimed as used`).toEqual(false)
        }
        if (scenario.name === "pr-base-unresolvable-percent") {
          // The literal %0A goes out as %250A: GitHub shows "%0A" instead of decoding a line break.
          expect(reply.stdout.includes("'origin/release/9%250A9' is not in this checkout"), `${reply.name}: the percent sign is escaped`).toEqual(true)
          expect(reply.stdout.includes("'origin/release/9%0A9'"), `${reply.name}: nothing left to decode`).toEqual(false)
          expect(said, `${reply.name}: the base is not claimed as used`).toEqual(false)
        }
        if (scenario.name === "pr-base-empty" || scenario.name === "no-base-beats-pr-base" || scenario.name === "base-beats-pr-base") {
          expect(said || warned, `${reply.name}: the pull request's base plays no part`).toEqual(false)
        }
      }
    })
  },
})
