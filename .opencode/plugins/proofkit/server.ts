// Local opencode server plugin. opencode discovers it from .opencode/plugins/ when it runs in this project.
import { Plugin } from "@opencode/plugin"
import { proof, writeProof } from "../../../src/proof"
import { makeTools } from "../../../src/tools"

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
          const report = await proof({ directory: ctx.location.directory })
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
