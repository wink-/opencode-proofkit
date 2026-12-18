// Lists what the embedded host can actually use: providers, models, and whether a model is selectable.
// No prompt is sent, so this costs nothing.  Usage: bun src/models.ts [providerID/modelID ...]
import { OpenCode } from "@opencode/sdk"

const wanted = process.argv.slice(2)
const opencode = await OpenCode.create()
try {
  const directory = process.cwd()
  // The catalog loads asynchronously after the host starts: an empty list at t=0 is not "no models".
  let all: Array<{ id: string; providerID: string; name?: string }> = []
  const deadline = Date.now() + 60_000
  let waits = 0
  while (all.length === 0 && Date.now() < deadline) {
    const models = await opencode.model.list({ location: { directory } })
    all = (models as { data?: typeof all }).data ?? []
    if (all.length === 0) {
      waits++
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
  }
  console.log(`models visible to the embedded host: ${all.length} (after ${waits} poll(s))`)
  if (all[0]) console.log("sample model record:", JSON.stringify(all[0]).slice(0, 500))
  const byProvider = new Map<string, number>()
  for (const m of all) byProvider.set(m.providerID, (byProvider.get(m.providerID) ?? 0) + 1)
  console.log(`models visible to the embedded host: ${all.length}`)
  for (const [provider, count] of [...byProvider].sort((a, b) => b[1] - a[1])) console.log(`  ${provider}: ${count}`)
  if (all.length <= 20) for (const m of all) console.log(`    ${m.providerID}/${m.id}`)

  for (const target of wanted) {
    const [providerID, id] = target.split("/")
    const listed = all.some((m) => m.providerID === providerID && m.id === id)
    console.log(`\n${target}: listed=${listed}`)
    try {
      const session = await opencode.sessions.create({ location: { directory }, model: { providerID, id } })
      const info = await opencode.sessions.get({ sessionID: session.id })
      console.log(`  session created with model ${JSON.stringify(info.model)}`)
      await opencode.sessions.remove({ sessionID: session.id })
    } catch (error) {
      console.log(`  session with this model rejected: ${String(error).slice(0, 300)}`)
    }
  }
} finally {
  await opencode.close()
}
