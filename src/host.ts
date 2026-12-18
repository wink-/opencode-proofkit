import type { OpenCode } from "@opencode/sdk"

export const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms))

// Nothing is loaded when an embedded host starts: each list (the agents, the integrations, the model
// catalog) is filled on its first request, stays empty for a moment, and then grows in batches, with
// the built-ins ahead of what the user configured. A single early read therefore means nothing.
// Poll until the value is ready and its fingerprint has not changed for `quietFor` ms.
export async function settled<T>(
  read: () => Promise<T>,
  fingerprint: (value: T) => string | number,
  ready: (value: T) => boolean = () => true,
  ms = 30_000,
  quietFor = 2500,
  pollMs = 500,
): Promise<T> {
  let value = await read()
  let changed = Date.now()
  for (const deadline = Date.now() + ms; ; ) {
    if (ready(value) && Date.now() - changed >= quietFor) return value
    if (Date.now() > deadline) return value
    await sleep(pollMs)
    const next = await read()
    if (fingerprint(next) !== fingerprint(value)) changed = Date.now()
    value = next
  }
}

// Prompting with a model the host cannot see fails silently: no error is returned to the caller and
// no event fires. So wait for the model, then it is safe to prompt.
// With a named model this waits until that model is listed, which is exact.
// Without one the session uses the host's default, and that follows the catalog: an imported
// credential changes it (here from a free `opencode` model to the configured `opencode-go` one) one to
// three seconds after the import, and a session started before that runs on the free model. So wait for
// the default and the catalog to hold still, and name the model when you can.
export async function waitForModel(
  opencode: OpenCode.Interface,
  directory: string,
  model?: { providerID: string; id: string },
  ms = 60_000,
  pollMs = 500,
  quietMs = 3000,
): Promise<number> {
  const list = () => opencode.model.list({ location: { directory } })
  const key = (entry: { providerID: string; id: string }) => `${entry.providerID}/${entry.id}`
  if (!model) {
    const state = () =>
      Promise.all([list(), opencode.model.default({ location: { directory } })]).then(([catalog, fallback]) => {
        const chosen = fallback.data ? key({ providerID: fallback.data.providerID, id: fallback.data.modelID ?? fallback.data.id }) : ""
        return { count: catalog.data.length, chosen, listed: catalog.data.some((entry) => key(entry) === chosen) }
      })
    const { count, chosen, listed } = await settled(
      state,
      (value) => `${value.count}|${value.chosen}`,
      (value) => value.count > 0 && value.chosen !== "" && value.listed,
      ms,
      quietMs,
      pollMs,
    )
    if (count === 0) throw new Error("no models loaded")
    if (!listed) throw new Error(`the host's default model ${chosen || "(none)"} is not in its catalog`)
    return count
  }
  const deadline = Date.now() + ms
  for (let catalog = await list(); ; ) {
    if (catalog.data.some((entry) => key(entry) === key(model))) return catalog.data.length
    if (Date.now() > deadline) throw new Error(`model ${key(model)} is not available to the embedded host`)
    await sleep(pollMs)
    catalog = await list()
  }
}

// How a run announces that it ended. (`session.idle` exists as a message type but is not what the
// event stream emits at the end of a run.)
const DONE = ["session.execution.succeeded", "session.execution.failed", "session.execution.interrupted"] as const
export type Outcome = (typeof DONE)[number]

// Resolves when the session's current run ends. Create it *before* the prompt or command that starts
// the run, so the event cannot be missed.
export function executionDone(opencode: OpenCode.Interface, sessionID: string): { outcome: Promise<Outcome>; stop: () => void } {
  const controller = new AbortController()
  const events = opencode.events.subscribe({ types: [...DONE], signal: controller.signal })
  const outcome = (async () => {
    for await (const event of events) {
      if ((event.data as { sessionID?: string }).sessionID === sessionID) return event.type as Outcome
    }
    throw new Error("the event stream ended before the run did")
  })()
  return { outcome, stop: () => controller.abort() }
}

// A session's turn can end while work it delegated to subagents is still running, so "the turn
// finished" is not "the work finished". Resolves when no session in this host is running anything.
// Subscribe before the work starts so that no run can be missed.
export function quiet(opencode: OpenCode.Interface, delayMs = 500): { quiet: Promise<void>; stop: () => void } {
  const controller = new AbortController()
  const events = opencode.events.subscribe({ types: [...DONE, "session.execution.started"], signal: controller.signal })
  const running = new Set<string>()
  let woke: (() => void) | undefined
  const watch = (async () => {
    for await (const event of events) {
      const sessionID = (event.data as { sessionID?: string }).sessionID
      if (!sessionID) continue
      if (event.type === "session.execution.started") running.add(sessionID)
      else running.delete(sessionID)
      woke?.()
    }
  })()
  const quiet = (async () => {
    await sleep(delayMs)
    while (running.size > 0) await new Promise<void>((resolve) => (woke = resolve))
    controller.abort()
    await watch.catch(() => {})
  })()
  return {
    quiet,
    stop: () => {
      controller.abort()
      running.clear()
      woke?.()
    },
  }
}

export const withTimeout = <T>(promise: Promise<T>, ms: number, what: string): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms waiting for ${what}`)), ms)
    promise.then(
      (value) => (clearTimeout(timer), resolve(value)),
      (error) => (clearTimeout(timer), reject(error)),
    )
  })

// The text an assistant message says, and the tools it called.
export function describe(content: ReadonlyArray<object>): string {
  return content
    .map((part) => {
      const { type, text, ...rest } = part as { type?: string; text?: unknown } & Record<string, unknown>
      if (type === "text") return `text: ${JSON.stringify(String(text).slice(0, 600))}`
      if (type === "tool") return `tool: ${JSON.stringify(rest).slice(0, 220)}`
      return `${type} (${JSON.stringify(part).length} chars)`
    })
    .join("\n  ")
}
