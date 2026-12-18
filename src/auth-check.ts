// Shows which integrations and credentials an embedded host can see, imports the CLI's stored
// credential for one integration, and lists the models that unlocks. Prints metadata only, never a secret.
// Usage: PROOFKIT_IMPORT=opencode bun src/auth-check.ts
import { OpenCode } from "@opencode/sdk"
import { importCliCredentials } from "./credentials"
import { settled } from "./host"

const opencode = await OpenCode.create({ log: { level: "warn", emit: () => {} } })
try {
  // Integrations and models are filled on their first request and grow in batches; wait for them to hold still.
  const integrations = await settled(
    () => opencode.integration.list(),
    (list) => list.data.length,
    (list) => list.data.length > 0,
  )
  console.log(`integrations: ${integrations.data.length}`)
  for (const id of ["opencode-go", "opencode", "openai"]) {
    const integration = integrations.data.find((item) => item.id === id)
    console.log(`  ${id}: ${integration ? `methods ${integration.methods.map((method) => method.type).join(",")}` : "not listed"}`)
  }
  console.log(`credentials before import: ${(await opencode.credential.list()).length}`)

  const wanted = (process.env.PROOFKIT_IMPORT ?? "").split(",").filter(Boolean)
  if (wanted.length) console.log(`imported from the CLI: ${(await importCliCredentials(opencode.credential.create, wanted)).join(", ")}`)

  for (const credential of await opencode.credential.list()) {
    console.log(`  credential ${credential.integrationID} "${credential.label}" (${credential.value.type}), active: ${credential.active}`)
  }

  // The imported credential takes effect one to three seconds later: until then the catalog holds only
  // what the anonymous host offers, so the quiet window has to outlast that.
  const catalog = await settled(
    () => opencode.model.list({ location: { directory: process.cwd() } }),
    (list) => list.data.length,
    (list) => list.data.length > 0,
    30_000,
    3000,
  )
  const byProvider = new Map<string, string[]>()
  for (const model of catalog.data) byProvider.set(model.providerID, [...(byProvider.get(model.providerID) ?? []), model.id])
  console.log(`models: ${catalog.data.length}`)
  for (const [provider, ids] of byProvider) console.log(`  ${provider} (${ids.length}): ${ids.join(", ")}`)
} finally {
  await opencode.close()
}
