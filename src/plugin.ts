// Canonical OpenCode V2 server plugin. The root package exports this as "." and "./server";
// the local .opencode/plugins/proofkit wrapper re-exports it for in-repo auto-discovery.
import { Plugin } from "@opencode/plugin"
import { proof, writeProof } from "./proof"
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
          const report = await proof({ directory })
          const paths = writeProof(report, report.repo.root)
          await ctx.session.prompt({
            ...prompt,
            sessionID,
            delivery,
            text: [
              prompt.text,
              "",
              `${report.verdict.toUpperCase()}: ${report.summary}`,
              `The proof card is at ${paths.card}.`,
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
