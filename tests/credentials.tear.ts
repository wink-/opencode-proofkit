import { choice, expect, host, test } from "@anomaly/tear/mbt"
import type { OpenCode } from "@opencode/sdk"
import { importCliCredentials, type CredentialEntry } from "../src/credentials"

type CredentialCall = { integrationID: string; label?: string; value: unknown; activate?: boolean }

const entries = [
  {
    id: "c1",
    integrationID: "opencode",
    label: "account",
    active: true,
    value: { type: "oauth", methodID: "login", refresh: "refresh-token-1", access: "access-token-1", expires: 123 },
  },
  {
    id: "c2",
    integrationID: "other",
    label: "other",
    active: false,
    value: { type: "key", key: "secret-other" },
  },
  {
    id: "c3",
    integrationID: "opencode",
    label: "second",
    active: false,
    value: { type: "key", key: "secret-two" },
  },
  {
    id: "c4",
    integrationID: "openai",
    label: "oai",
    active: true,
    value: { type: "key", key: "secret-oai" },
  },
] as unknown as CredentialEntry[]

type Scenario = {
  name: string
  entries: CredentialEntry[]
  wanted: string[]
  reject?: string
}

const scenarios: Record<string, Scenario> = {
  "requested-subset": { name: "requested-subset", entries, wanted: ["opencode", "openai"] },
  "empty-wanted": { name: "empty-wanted", entries, wanted: [] },
  "missing-wanted": { name: "missing-wanted", entries, wanted: ["anthropic"] },
  "empty-export": { name: "empty-export", entries: [], wanted: ["opencode"] },
  "reader-rejects": { name: "reader-rejects", entries: [], wanted: ["opencode"], reject: "export failed" },
}

type Action = { Import: { name: string } }
type Reply = { name: string; imported: string[] | null; calls: CredentialCall[]; error: string | null }
type App = { replies: Reply[] }
type Snap = { count: number }

const credentialsHost = host<App, Action, Reply, Snap>({
  open: () => ({ replies: [] }),
  async act(app, action) {
    const scenario = scenarios[action.Import.name]!
    const calls: CredentialCall[] = []
    const create = (async (input: CredentialCall) => {
      calls.push(input)
      return input
    }) as unknown as OpenCode.Interface["credential"]["create"]
    const read = async () => {
      if (scenario.reject) throw new Error(scenario.reject)
      return scenario.entries
    }
    let imported: string[] | null = null
    let error: string | null = null
    try {
      imported = await importCliCredentials(create, scenario.wanted, read)
    } catch (caught) {
      error = caught instanceof Error ? caught.message : String(caught)
    }
    const reply: Reply = { name: scenario.name, imported, calls, error }
    app.replies.push(reply)
    return reply
  },
  observe: (app) => ({ count: app.replies.length }),
})

export default test<Action, { calls: number }, { credentials: typeof credentialsHost }>({
  id: "proofkit-credentials",
  description: "Credential import filters by integration id and activates only the requested entries",
  maxSteps: 10,
  hosts: { credentials: credentialsHost },
  state: () => ({ calls: 0 }),
  choices: () => Object.keys(scenarios).map((name) => choice<Action>({ Import: { name } })),
  act(w, action) {
    w.state.calls += 1
    w.hosts.credentials.send(action)
  },
  check(w) {
    w.apps.credentials.replies.forEach((reply) => {
      const name = reply.name
      if (name === "requested-subset") {
        expect(reply.error, `${name}: no error`).toEqual(null)
        expect(reply.imported, `${name}: imported ids`).toEqual(["opencode", "opencode", "openai"])
        expect(reply.calls, `${name}: create calls`).toEqual([
          {
            integrationID: "opencode",
            label: "account",
            value: { type: "oauth", methodID: "login", refresh: "refresh-token-1", access: "access-token-1", expires: 123 },
            activate: true,
          },
          { integrationID: "opencode", label: "second", value: { type: "key", key: "secret-two" }, activate: true },
          { integrationID: "openai", label: "oai", value: { type: "key", key: "secret-oai" }, activate: true },
        ])
      }
      if (name === "empty-wanted" || name === "missing-wanted" || name === "empty-export") {
        expect(reply.error, `${name}: no error`).toEqual(null)
        expect(reply.imported, `${name}: imported ids`).toEqual([])
        expect(reply.calls, `${name}: no create calls`).toEqual([])
      }
      if (name === "reader-rejects") {
        expect(reply.error, `${name}: error propagates`).toEqual("export failed")
        expect(reply.imported, `${name}: no imported ids`).toEqual(null)
        expect(reply.calls, `${name}: no create calls`).toEqual([])
      }
    })
  },
})
