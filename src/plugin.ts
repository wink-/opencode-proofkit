// Canonical OpenCode V2 server plugin. The root package exports this as "." and "./server";
// the local .opencode/plugins/proofkit wrapper re-exports it for in-repo auto-discovery.
import { Plugin } from "@opencode/plugin"
import { noVerdict, written } from "./fault"
import { proof, writeProof, type ProofReport } from "./proof"
import { makeTools } from "./tools"

export default Plugin.define({
  id: "proofkit",
  async setup(ctx) {
    for (const tool of Object.values(makeTools(ctx))) {
      await ctx.tool.transform((editor) => editor.add(tool))
    }

    // /proof: run everything, write the card, then hand the verdict to the agent to act on.
    await ctx.command.transform((editor) => {
      editor.add({
        name: "proof",
        description: "Run the model tests and the perf comparison, write PROOF.md, and report the verdict",
        execute: async ({ sessionID, prompt, delivery }) => {
          // Run in the session's directory, not only the plugin instance's location: a session may be
          // opened in a subdirectory or worktree while the plugin is loaded at the project root.
          const session = await ctx.session.get({ sessionID }).catch(() => undefined)
          const directory = session?.location.directory ?? ctx.location.directory
          let report: ProofReport
          try {
            report = await proof({ directory })
          } catch (error) {
            // A fault in the setup (a refused `.proofkitignore` line, a directory that cannot be read) stopped
            // the proof before it had a result. Hand it to the agent, as the verdict is handed below: a command
            // that throws reaches only the client's error toast, and leaves the session with nothing.
            await ctx.session.prompt({
              ...prompt,
              sessionID,
              delivery,
              text: [prompt.text, "", noVerdict(error)].join("\n"),
            })
            return
          }
          const card = written(() => writeProof(report, report.repo.root), report.repo.root, report)
          await ctx.session.prompt({
            ...prompt,
            sessionID,
            delivery,
            text: [
              prompt.text,
              "",
              `${report.verdict.toUpperCase()}: ${report.summary}`,
              // The proof ran and has its verdict; if the files could not be written whole, the verdict is still
              // reported and what is on disk is said as it is.
              card.ok
                ? `The proof card is at ${card.card}.`
                : `The proof ran, but its files could not be written: ${card.reason}. The verdict above is the run's; ${card.onDisk}`,
              "What to do next depends on the verdict:",
              "- FAILED: fix the failing check, or hand the fix to an agent that can edit files, then run /proof again.",
              "- INCONCLUSIVE: do not change code to make a check decide. Report the card as it is.",
              "- PASSED or PARTIAL: nothing failed. Report the card's verdict; add no tests or benches unless asked.",
              "- UNPROVEN: nothing was checked. Report that; add no tests or benches unless asked.",
            ].join("\n"),
          })
        },
      })
    })
  },
})
