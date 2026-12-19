import { choice, expect, host, test } from "@anomaly/tear/mbt"
import { parseTearOutput, type TearResult } from "../src/tear"

type Output = { code: number | null; stdout: string; stderr: string }
type Fixture = { target: string; ms: number; output: Output; expected: Omit<TearResult, "detail"> & { detail?: string } }
type Action = { Parse: { name: string } }
type Reply = { name: string; result: TearResult }
type App = { replies: Reply[] }
type Snap = { count: number }

const stderrLines = Array.from({ length: 14 }, (_, i) => `error line ${String(i + 1).padStart(2, "0")}`).join("\n")

const fixtures: Record<string, Fixture> = {
  "pass-real": {
    target: "spikes/tear/shop/shop.tear.ts",
    ms: 42,
    output: {
      code: 0,
      stderr: "",
      stdout:
        '{"operation":"test","testId":"shop","target":"spikes/tear/shop/shop.tear.ts","runs":5,"passed":5,"failedRuns":0,"totalSteps":60,"masked":false,"failure":null,"failures":[],"status":"pass","verdict":"pass"}\n',
    },
    expected: {
      file: "spikes/tear/shop/shop.tear.ts",
      status: "pass",
      tests: [{ id: "shop", runs: 5, passed: 5, failed: 0, steps: 60 }],
      failures: [],
      ms: 42,
    },
  },
  "fail-real": {
    target: "spikes/tear/shop/shop.tear.ts",
    ms: 77,
    output: {
      code: 1,
      stderr: "",
      stdout:
        '{"operation":"test","testId":"shop","target":"spikes/tear/shop/shop.tear.ts","runs":1,"passed":0,"failedRuns":1,"totalSteps":2,"failures":[{"seed":12905205531164239171,"kind":{"kind":"assert","step":1,"phase":"check","name":"total","message":"expected 3, observed 4","expected":3,"observed":4},"steps":[{"index":0,"step":{"Add":{"n":1}},"reply":{"total":1}},{"index":1,"step":{"Add":{"n":2}},"reply":{"total":4}}],"replayToken":"tpbt1_VFBCVAEBsxiADk5zZUMCAAACAAAAAAABAgAAAACRIAv8","unshrunkSteps":2,"shrinkTrials":7}],"status":"fail","verdict":"fail"}\n',
    },
    expected: {
      file: "spikes/tear/shop/shop.tear.ts",
      status: "fail",
      tests: [{ id: "shop", runs: 1, passed: 0, failed: 1, steps: 2 }],
      failures: [
        {
          message: "total: expected 3, observed 4",
          replay: "tear test spikes/tear/shop/shop.tear.ts --test shop --replay tpbt1_VFBCVAEBsxiADk5zZUMCAAACAAAAAAABAgAAAACRIAv8",
          steps: ['1. {"Add":{"n":1}} -> {"total":1}', '2. {"Add":{"n":2}} -> {"total":4}'],
          unshrunkSteps: 2,
          test: "shop",
        },
      ],
      ms: 77,
    },
  },
  "failure-shapes": {
    target: "dir/test.tear.ts",
    ms: 12,
    output: {
      code: 1,
      stderr: "",
      stdout: [
        JSON.stringify({
          testId: "multi",
          runs: 3,
          passed: 0,
          failedRuns: 3,
          totalSteps: 5,
          status: "fail",
          failures: [
            { kind: { name: "check", message: "boom" }, replayToken: "r1", steps: [{ index: 0, step: { a: 1 }, reply: { b: 2 } }] },
            { kind: { name: "named" } },
            { kind: { message: "msg only" } },
            { kind: {} },
            { replayToken: "r5", unshrunkSteps: 4, steps: [] },
          ],
        }),
      ].join("\n"),
    },
    expected: {
      file: "dir/test.tear.ts",
      status: "fail",
      tests: [{ id: "multi", runs: 3, passed: 0, failed: 3, steps: 5 }],
      failures: [
        {
          message: "check: boom",
          replay: "tear test dir/test.tear.ts --test multi --replay r1",
          steps: ['1. {"a":1} -> {"b":2}'],
          test: "multi",
        },
        { message: "named", replay: "tear test dir/test.tear.ts --test multi --replay", steps: [], test: "multi" },
        { message: "msg only", replay: "tear test dir/test.tear.ts --test multi --replay", steps: [], test: "multi" },
        { message: "failed", replay: "tear test dir/test.tear.ts --test multi --replay", steps: [], test: "multi" },
        {
          message: "failed",
          replay: "tear test dir/test.tear.ts --test multi --replay r5",
          steps: [],
          unshrunkSteps: 4,
          test: "multi",
        },
      ],
      ms: 12,
    },
  },
  "filter-lines": {
    target: "dir/test.tear.ts",
    ms: 5,
    output: {
      code: 0,
      stderr: "",
      stdout: [
        "some log line",
        '  {"runs":10,"passed":10,"failedRuns":0,"totalSteps":4,"status":"pass"}',
        "{bad json",
      ].join("\n"),
    },
    expected: {
      file: "dir/test.tear.ts",
      status: "pass",
      tests: [{ id: "dir/test.tear.ts", runs: 10, passed: 10, failed: 0, steps: 4 }],
      failures: [],
      ms: 5,
    },
  },
  "fail-status-only": {
    target: "s.tear.ts",
    ms: 3,
    output: {
      code: 0,
      stderr: "",
      stdout: '{"testId":"s","runs":1,"passed":1,"failedRuns":0,"status":"fail"}',
    },
    expected: {
      file: "s.tear.ts",
      status: "fail",
      tests: [{ id: "s", runs: 1, passed: 1, failed: 0, steps: 0 }],
      failures: [],
      ms: 3,
    },
  },
  "fail-by-failed-runs": {
    target: "r.tear.ts",
    ms: 4,
    output: {
      code: 0,
      stderr: "",
      stdout: '{"testId":"r","runs":5,"passed":3,"failedRuns":2,"totalSteps":9}',
    },
    expected: {
      file: "r.tear.ts",
      status: "fail",
      tests: [{ id: "r", runs: 5, passed: 3, failed: 2, steps: 9 }],
      failures: [],
      ms: 4,
    },
  },
  "error-stderr-tail": {
    target: "broken.tear.ts",
    ms: 8,
    output: { code: 3, stdout: "not json\n", stderr: stderrLines },
    expected: {
      file: "broken.tear.ts",
      status: "error",
      tests: [],
      failures: [],
      ms: 8,
      detail: stderrLines.split("\n").slice(2).join("\n"),
    },
  },
  "error-stdout-fallback": {
    target: "broken.tear.ts",
    ms: 1,
    output: { code: null, stdout: "boom line\n", stderr: "" },
    expected: {
      file: "broken.tear.ts",
      status: "error",
      tests: [],
      failures: [],
      ms: 1,
      detail: "boom line",
    },
  },
  "error-code-only": {
    target: "broken.tear.ts",
    ms: 2,
    output: { code: 7, stdout: "", stderr: "" },
    expected: {
      file: "broken.tear.ts",
      status: "error",
      tests: [],
      failures: [],
      ms: 2,
      detail: "tear exited with 7",
    },
  },
}

const tearHost = host<App, Action, Reply, Snap>({
  open: () => ({ replies: [] }),
  act(app, action) {
    const fixture = fixtures[action.Parse.name]
    const reply = { name: action.Parse.name, result: parseTearOutput(fixture.output, fixture.target, fixture.ms) }
    app.replies.push(reply)
    return reply
  },
  observe: (app) => ({ count: app.replies.length }),
})

export default test<Action, { actions: Action[] }, { tear: typeof tearHost }>({
  id: "proofkit-tear-parse",
  description: "Tear JSON lines parse into pass/fail tests, failure details, and error tail messages",
  maxSteps: 12,
  hosts: { tear: tearHost },
  state: () => ({ actions: [] }),
  choices: () => Object.keys(fixtures).map((name) => choice<Action>({ Parse: { name } })),
  act(w, action) {
    w.state.actions.push(action)
    w.hosts.tear.send(action)
  },
  check(w) {
    w.apps.tear.replies.forEach((reply, i) => {
      const action = w.state.actions[i]
      if (!("Parse" in action)) return
      const { expected } = fixtures[action.Parse.name]
      const result = reply.result
      const name = reply.name
      expect(result.file, `${name}: file`).toEqual(expected.file)
      expect(result.status, `${name}: status`).toEqual(expected.status)
      expect(result.tests, `${name}: tests`).toEqual(expected.tests)
      expect(result.failures, `${name}: failures`).toEqual(expected.failures)
      expect(result.ms, `${name}: ms`).toEqual(expected.ms)
      expect(result.detail ?? null, `${name}: detail`).toEqual(expected.detail ?? null)
    })
  },
})
