import { resolve } from "node:path"
import type { ToolContext } from "@opencode/plugin/promise/tool"
import type { Tool } from "@opencode/schema/tool"
import { defaultBase, proof, renderCard, writeProof } from "./proof"
import { runStrobeBench } from "./strobe"
import { runTear } from "./tear"

// The slice of the plugin's context the tools use: where the plugin runs, and how to read a session.
export type ToolHost = {
  location: { directory: string }
  session: { get: (input: { sessionID: string }) => Promise<{ location?: { directory?: string } } | null> }
}

// A tool as the plugin's editor accepts it (name, JSON Schema input, description, execute).
type PluginTool<I> = Omit<Tool.Info<any, undefined>, "execute"> & {
  execute: (input: I, context: ToolContext) => Promise<Tool.Result>
}

const fence = (text: string) => "```\n" + text.trimEnd().split("\n").slice(-40).join("\n") + "\n```"

// Tool functions overridable for tests; production uses the real implementations.
export type ToolDeps = {
  proof: typeof proof
  writeProof: typeof writeProof
  runTear: typeof runTear
  runStrobeBench: typeof runStrobeBench
  defaultBase: typeof defaultBase
}

// Tools for one host. Each tool runs in the directory of the session that called it.
export function makeTools(host: ToolHost, overrides: Partial<ToolDeps> = {}) {
  const deps: ToolDeps = { proof, writeProof, runTear, runStrobeBench, defaultBase, ...overrides }

  async function directoryOf(context: ToolContext): Promise<string> {
    const info = await host.session.get({ sessionID: context.sessionID })
    return info?.location?.directory ?? host.location.directory
  }

  // Full proof: every tear test and every strobe bench, as a card the agent can read and act on.
  const proofTool: PluginTool<{ base?: string }> = {
    name: "proofkit_proof",
    description:
      "Run every tear test and strobe bench in the project and return a proof card: a verdict (passed, failed, partial, inconclusive, unproven) with the evidence behind it. Call it after making a change and before claiming it is done.",
    input: { type: "object", properties: { base: { type: "string", description: "Git ref to compare performance against; omit for the default branch" } } },
    async execute(input, context) {
      await context.progress?.({ status: "running proofs" })
      const report = await deps.proof({ directory: await directoryOf(context), base: input.base })
      const paths = deps.writeProof(report, report.repo.root)
      return { content: `Proof card written to ${paths.card} and ${paths.json}.\n\n${renderCard(report)}` }
    },
  }

  const tearTool: PluginTool<{ file: string }> = {
    name: "proofkit_tear",
    description:
      "Run one tear test (a *.tear.ts model test) and report whether it passed. On failure, returns the shrunk steps and the exact replay command.",
    input: {
      type: "object",
      properties: { file: { type: "string", description: "Path to the test file, relative to the project" } },
      required: ["file"],
    },
    async execute(input, context) {
      await context.progress?.({ status: `tear test ${input.file}` })
      const directory = await directoryOf(context)
      const result = await deps.runTear({ directory, file: resolve(directory, input.file) })
      return {
        content: [
          `${result.file}: ${result.status}${result.tests.length ? ` (${result.tests.map((t) => `${t.passed}/${t.runs} runs passed`).join(", ")})` : ""}`,
          ...result.failures.map((f) => `${f.message}\n${fence(f.steps.join("\n"))}\nReplay: \`${f.replay}\``),
          ...(result.detail ? [fence(result.detail)] : []),
        ].join("\n\n"),
      }
    },
  }

  const strobeTool: PluginTool<{ file: string; base?: string }> = {
    name: "proofkit_strobe",
    description:
      "Run one strobe bench (*.bench.ts) comparing the working tree against a base ref and return the verdict. Prefer this over ad-hoc timing.",
    input: {
      type: "object",
      properties: {
        file: { type: "string", description: "Path to the bench file, relative to the project" },
        base: { type: "string", description: "Git ref to compare against; omit for the default branch" },
      },
      required: ["file"],
    },
    async execute(input, context) {
      await context.progress?.({ status: `strobe ${input.file}` })
      const directory = await directoryOf(context)
      const base = input.base === undefined ? deps.defaultBase(directory) : input.base
      const result = await deps.runStrobeBench({ directory, file: resolve(directory, input.file), base })
      return {
        content: [`strobe ${result.file}: ${result.status}${result.warned ? " (warned)" : ""}`, result.report || fence(result.detail ?? "")].join(
          "\n\n",
        ),
      }
    },
  }

  return { proof: proofTool, tear: tearTool, strobe: strobeTool } as const
}
