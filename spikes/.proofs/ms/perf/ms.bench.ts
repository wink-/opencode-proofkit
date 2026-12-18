import { bench, script } from "@hona/strobe"

export default bench({
  targets: {
    lib: script("./lib.ts"),
  },
  cases: {
    parse: {
      targets: ["lib"],
      primary: "cpu.work",
      metrics: ["run.duration", "js.heap.retained"],
      run: (ctx) => ctx.call("parse"),
    },
  },
})
