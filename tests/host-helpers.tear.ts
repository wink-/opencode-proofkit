import type { OpenCode } from "@opencode/sdk"
import { choice, expect, host, test } from "@anomaly/tear/mbt"
import { describe, executionDone, quiet, settled, sleep, waitForModel, withTimeout } from "../src/host"

type FakeEvent = { type: string; data: { sessionID?: string } }
type Subscription = { queue: FakeEvent[]; wake?: () => void; ended: boolean; types?: readonly string[] }

function fakeEvents() {
  const subscriptions: Subscription[] = []
  const api = {
    subscribe(options: { types?: readonly string[]; signal?: AbortSignal }) {
      const sub: Subscription = { queue: [], ended: false, types: options.types }
      subscriptions.push(sub)
      const onAbort = () => {
        sub.ended = true
        sub.queue.length = 0
        const wake = sub.wake
        sub.wake = undefined
        wake?.()
      }
      options.signal?.addEventListener("abort", onAbort)
      if (options.signal?.aborted) onAbort()
      return {
        [Symbol.asyncIterator]() {
          return {
            async next(): Promise<IteratorResult<FakeEvent>> {
              while (sub.queue.length === 0 && !sub.ended) {
                await new Promise<void>((resolve) => {
                  sub.wake = resolve
                })
              }
              if (sub.queue.length > 0) return { value: sub.queue.shift()!, done: false }
              return { value: undefined, done: true }
            },
          }
        },
      }
    },
  }
  const push = (event: FakeEvent) => {
    for (const sub of subscriptions) {
      if (sub.ended) continue
      if (sub.types && !sub.types.includes(event.type)) continue
      sub.queue.push(event)
      const wake = sub.wake
      sub.wake = undefined
      wake?.()
    }
  }
  return { opencode: { events: api } as unknown as OpenCode.Interface, push }
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

const describeCases: Record<string, ReadonlyArray<object>> = {
  "text-truncate": [{ type: "text", text: "x".repeat(650) }],
  "text-and-tool": [
    { type: "text", text: "hello" },
    { type: "tool", name: "grep", args: { pattern: "x" } },
  ],
  "tool-truncate": [{ type: "tool", name: "big", args: "y".repeat(300) }],
  "other-part": [{ type: "image", data: "abc" }],
}

type Action =
  | { Describe: { name: string } }
  | { Timeout: { name: string } }
  | { Settled: { name: string } }
  | { Model: { name: string } }
  | { Done: { name: string } }
  | { Quiet: { name: string } }
type Reply =
  | { kind: "describe"; name: string; result: string }
  | { kind: "timeout"; name: string; value?: unknown; error?: string }
  | { kind: "settled"; name: string; value?: { n: number }; reads?: number }
  | { kind: "model"; name: string; count?: number; error?: string; listCalls?: number; dir?: string }
  | { kind: "done"; name: string; outcome?: string; error?: string }
  | { kind: "quiet"; name: string; before?: boolean; stillBefore?: boolean; after?: boolean; error?: string }
type App = { replies: Reply[] }
type Snap = { count: number }

const helpersHost = host<App, Action, Reply, Snap>({
  open: () => ({ replies: [] }),
  async act(app, action) {
    let reply: Reply
    if ("Describe" in action) {
      reply = { kind: "describe", name: action.Describe.name, result: describe(describeCases[action.Describe.name]!) }
    } else if ("Timeout" in action) {
      const name = action.Timeout.name
      if (name === "resolve") {
        const value = await withTimeout(Promise.resolve({ ok: true }), 1000, "the value")
        reply = { kind: "timeout", name, value }
      } else if (name === "reject") {
        let error: string | undefined
        try {
          await withTimeout(Promise.reject(new Error("boom")), 1000, "the value")
        } catch (caught) {
          error = messageOf(caught)
        }
        reply = { kind: "timeout", name, error }
      } else {
        let error: string | undefined
        try {
          await withTimeout(new Promise(() => {}), 1, "the reply")
        } catch (caught) {
          error = messageOf(caught)
        }
        reply = { kind: "timeout", name, error }
      }
    } else if ("Settled" in action) {
      const name = action.Settled.name
      if (name === "stabilizes") {
        let reads = 0
        const sequence = [0, 1, 1, 1, 1, 1, 1, 1]
        const value = await settled(
          async () => ({ n: sequence[Math.min(reads++, sequence.length - 1)]! }),
          (item) => item.n,
          (item) => item.n > 0,
          1000,
          2,
          1,
        )
        reply = { kind: "settled", name, value, reads }
      } else {
        let reads = 0
        const value = await settled(
          async () => ({ n: ++reads }),
          (item) => item.n,
          () => false,
          10,
          100,
          1,
        )
        reply = { kind: "settled", name, value, reads }
      }
    } else if ("Model" in action) {
      const name = action.Model.name
      if (name === "named-appears") {
        let listCalls = 0
        let dir = ""
        const opencode = {
          model: {
            list: async (options: { location: { directory: string } }) => {
              dir ||= options.location.directory
              listCalls += 1
              return { data: listCalls >= 2 ? [{ providerID: "p", id: "m" }] : [] }
            },
            default: async () => ({ data: undefined }),
          },
        } as unknown as OpenCode.Interface
        const count = await waitForModel(opencode, "/dir", { providerID: "p", id: "m" }, 100, 1)
        reply = { kind: "model", name, count, listCalls, dir }
      } else if (name === "named-timeout") {
        let listCalls = 0
        const opencode = {
          model: {
            list: async () => {
              listCalls += 1
              return { data: [] }
            },
            default: async () => ({ data: undefined }),
          },
        } as unknown as OpenCode.Interface
        try {
          const count = await waitForModel(opencode, "/dir", { providerID: "p", id: "m" }, 5, 1)
          reply = { kind: "model", name, count, listCalls }
        } catch (caught) {
          reply = { kind: "model", name, error: messageOf(caught), listCalls }
        }
      } else if (name === "default-stabilizes") {
        let listCalls = 0
        const opencode = {
          model: {
            list: async () => {
              listCalls += 1
              return {
                data:
                  listCalls >= 2
                    ? [
                        { providerID: "p", id: "m" },
                        { providerID: "p", id: "n" },
                      ]
                    : [],
              }
            },
            default: async () => ({ data: { providerID: "p", modelID: "m" } }),
          },
        } as unknown as OpenCode.Interface
        const count = await waitForModel(opencode, "/dir", undefined, 100, 1, 2)
        reply = { kind: "model", name, count, listCalls }
      } else if (name === "default-none") {
        const opencode = {
          model: {
            list: async () => ({ data: [] }),
            default: async () => ({ data: undefined }),
          },
        } as unknown as OpenCode.Interface
        try {
          const count = await waitForModel(opencode, "/dir", undefined, 5, 1, 1)
          reply = { kind: "model", name, count }
        } catch (caught) {
          reply = { kind: "model", name, error: messageOf(caught) }
        }
      } else {
        const opencode = {
          model: {
            list: async () => ({ data: [{ providerID: "p", id: "x" }] }),
            default: async () => ({ data: { providerID: "p", modelID: "m" } }),
          },
        } as unknown as OpenCode.Interface
        try {
          const count = await waitForModel(opencode, "/dir", undefined, 5, 1, 1)
          reply = { kind: "model", name, count }
        } catch (caught) {
          reply = { kind: "model", name, error: messageOf(caught) }
        }
      }
    } else if ("Done" in action) {
      const name = action.Done.name
      const { opencode, push } = fakeEvents()
      const done = executionDone(opencode, "s1")
      if (name === "matches-session") {
        push({ type: "session.execution.succeeded", data: { sessionID: "other" } })
        push({ type: "session.execution.failed", data: { sessionID: "s1" } })
        reply = { kind: "done", name, outcome: await done.outcome }
      } else if (name === "interrupted") {
        push({ type: "session.execution.interrupted", data: { sessionID: "s1" } })
        reply = { kind: "done", name, outcome: await done.outcome }
      } else if (name === "ignores-idle") {
        push({ type: "session.idle", data: { sessionID: "s1" } })
        push({ type: "session.execution.succeeded", data: { sessionID: "s1" } })
        reply = { kind: "done", name, outcome: await done.outcome }
      } else {
        done.stop()
        try {
          reply = { kind: "done", name, outcome: await done.outcome }
        } catch (caught) {
          reply = { kind: "done", name, error: messageOf(caught) }
        }
      }
    } else {
      const name = action.Quiet.name
      const { opencode, push } = fakeEvents()
      if (name === "waits-for-finish") {
        const watcher = quiet(opencode, 0)
        push({ type: "session.execution.started", data: { sessionID: "s1" } })
        let resolved = false
        const tracked = watcher.quiet.then(() => {
          resolved = true
        })
        await sleep(2)
        const before = resolved
        push({ type: "session.execution.succeeded", data: { sessionID: "s2" } })
        await sleep(2)
        const stillBefore = resolved
        push({ type: "session.execution.succeeded", data: { sessionID: "s1" } })
        await withTimeout(tracked, 200, "quiet after finish")
        reply = { kind: "quiet", name, before, stillBefore, after: resolved }
      } else if (name === "no-running") {
        const watcher = quiet(opencode, 0)
        await withTimeout(watcher.quiet, 200, "quiet with no sessions")
        reply = { kind: "quiet", name, after: true }
      } else {
        const watcher = quiet(opencode, 0)
        push({ type: "session.execution.started", data: { sessionID: "s1" } })
        await sleep(2)
        watcher.stop()
        try {
          await withTimeout(watcher.quiet, 200, "quiet after stop")
          reply = { kind: "quiet", name, after: true }
        } catch (caught) {
          reply = { kind: "quiet", name, error: messageOf(caught) }
        }
      }
    }
    app.replies.push(reply)
    return reply
  },
  observe: (app) => ({ count: app.replies.length }),
})

export default test<Action, { actions: Action[] }, { helpers: typeof helpersHost }>({
  id: "proofkit-host-helpers",
  description: "Host helpers describe messages, bound waits, poll settled state, pick models, and track run completion",
  maxSteps: 12,
  hosts: { helpers: helpersHost },
  state: () => ({ actions: [] }),
  choices: () => [
    ...Object.keys(describeCases).map((name) => choice<Action>({ Describe: { name } })),
    ...["resolve", "reject", "time-out"].map((name) => choice<Action>({ Timeout: { name } })),
    ...["stabilizes", "times-out-not-ready"].map((name) => choice<Action>({ Settled: { name } })),
    ...["named-appears", "named-timeout", "default-stabilizes", "default-none", "default-not-listed"].map((name) =>
      choice<Action>({ Model: { name } }),
    ),
    ...["matches-session", "interrupted", "ignores-idle", "stream-ends"].map((name) => choice<Action>({ Done: { name } })),
    ...["waits-for-finish", "no-running", "stop-resolves"].map((name) => choice<Action>({ Quiet: { name } })),
  ],
  act(w, action) {
    w.state.actions.push(action)
    w.hosts.helpers.send(action)
  },
  check(w) {
    w.apps.helpers.replies.forEach((reply, i) => {
      const action = w.state.actions[i]
      if ("Describe" in action && reply.kind === "describe") {
        const name = reply.name
        if (name === "text-truncate") {
          expect(reply.result, `${name}: text truncates to 600 chars`).toEqual(`text: ${JSON.stringify("x".repeat(600))}`)
        }
        if (name === "text-and-tool") {
          expect(reply.result, `${name}: text and tool parts`).toEqual(
            `text: "hello"\n  tool: {"name":"grep","args":{"pattern":"x"}}`,
          )
        }
        if (name === "tool-truncate") {
          expect(reply.result, `${name}: tool part truncates to 220 chars`).toEqual(
            `tool: ${JSON.stringify({ name: "big", args: "y".repeat(300) }).slice(0, 220)}`,
          )
        }
        if (name === "other-part") {
          expect(reply.result, `${name}: other part shows type and length`).toEqual(
            `image (${JSON.stringify({ type: "image", data: "abc" }).length} chars)`,
          )
        }
      }
      if ("Timeout" in action && reply.kind === "timeout") {
        const name = reply.name
        if (name === "resolve") expect(reply.value, `${name}: resolves value`).toEqual({ ok: true })
        if (name === "reject") expect(reply.error, `${name}: propagates rejection`).toEqual("boom")
        if (name === "time-out") {
          expect(reply.error, `${name}: times out`).toEqual("timed out after 1 ms waiting for the reply")
        }
      }
      if ("Settled" in action && reply.kind === "settled") {
        const name = reply.name
        if (name === "stabilizes") {
          expect(reply.value?.n, `${name}: stable value`).toEqual(1)
          expect((reply.reads ?? 0) >= 3, `${name}: polled until quiet`).toEqual(true)
        }
        if (name === "times-out-not-ready") {
          expect(reply.value?.n, `${name}: returns last read`).toEqual(reply.reads)
          expect((reply.reads ?? 0) >= 2, `${name}: polled before deadline`).toEqual(true)
        }
      }
      if ("Model" in action && reply.kind === "model") {
        const name = reply.name
        if (name === "named-appears") {
          expect(reply.count, `${name}: model count`).toEqual(1)
          expect(reply.dir, `${name}: list directory`).toEqual("/dir")
          expect((reply.listCalls ?? 0) >= 2, `${name}: polled for model`).toEqual(true)
        }
        if (name === "named-timeout") {
          expect(reply.error, `${name}: missing named model error`).toEqual("model p/m is not available to the embedded host")
        }
        if (name === "default-stabilizes") {
          expect(reply.count, `${name}: catalog count`).toEqual(2)
          expect((reply.listCalls ?? 0) >= 2, `${name}: polled catalog`).toEqual(true)
        }
        if (name === "default-none") {
          expect(reply.error, `${name}: no models error`).toEqual("no models loaded")
        }
        if (name === "default-not-listed") {
          expect(reply.error, `${name}: default not listed error`).toEqual(
            "the host's default model p/m is not in its catalog",
          )
        }
      }
      if ("Done" in action && reply.kind === "done") {
        const name = reply.name
        if (name === "matches-session") expect(reply.outcome, `${name}: matching session wins`).toEqual("session.execution.failed")
        if (name === "interrupted") expect(reply.outcome, `${name}: interrupted outcome`).toEqual("session.execution.interrupted")
        if (name === "ignores-idle") expect(reply.outcome, `${name}: session.idle is ignored`).toEqual("session.execution.succeeded")
        if (name === "stream-ends") {
          expect(reply.error, `${name}: ended stream error`).toEqual("the event stream ended before the run did")
        }
      }
      if ("Quiet" in action && reply.kind === "quiet") {
        const name = reply.name
        if (name === "waits-for-finish") {
          expect(reply.before, `${name}: does not resolve while running`).toEqual(false)
          expect(reply.stillBefore, `${name}: unrelated finish does not resolve`).toEqual(false)
          expect(reply.after, `${name}: resolves after finish`).toEqual(true)
        }
        if (name === "no-running") expect(reply.after, `${name}: resolves with no sessions`).toEqual(true)
        if (name === "stop-resolves") expect(reply.after, `${name}: stop resolves waiting quiet`).toEqual(true)
      }
    })
  },
})
