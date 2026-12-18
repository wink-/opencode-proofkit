// Lists the agents an embedded host offers and what each may do. No prompt is sent.
import { OpenCode } from "@opencode/sdk"
import { settled } from "./host"

const opencode = await OpenCode.create({ log: { level: "warn", emit: () => {} } })
try {
  // The list is filled on this first request: the built-in agents first, then the ones in the user's config.
  const { data: agents } = await settled(
    () => opencode.agent.list({ location: { directory: process.cwd() } }),
    (list) => list.data.length,
    (list) => list.data.length > 0,
  )
  console.log(`agents: ${agents.length}`)
  for (const agent of agents) {
    const rules = (agent.permissions ?? []).map((rule) => `${rule.effect} ${rule.action}:${rule.resource}`).join("; ")
    console.log(`- ${agent.id} (${agent.mode}${agent.hidden ? ", hidden" : ""}) ${JSON.stringify(agent.description ?? "").slice(0, 110)}`)
    console.log(`    permissions: ${rules || "(inherit)"}`)
    const extra = JSON.stringify(agent).match(/"(tools|disallowedTools|disabledTools)":\[[^\]]*\]/g)
    if (extra) console.log(`    ${extra.join(" ")}`)
  }
} finally {
  await opencode.close()
}
