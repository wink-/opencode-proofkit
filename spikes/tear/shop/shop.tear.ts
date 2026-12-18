import { assert, choice, expect, host, test } from "@anomaly/tear/mbt";

type Action = { Add: { n: number } };
type App = { total: number; bug: boolean };
type State = { promised: number };
type Snap = { total: number };

const counterHost = host<App, Action, Snap, Snap>({
  open: (ctx) => ({ total: 0, bug: ctx.bug === "skip" }),
  act(app, action) {
    app.total += action.Add.n;
    if (app.bug && app.total >= 3) app.total += 1;
    return { total: app.total };
  },
  observe: (app) => ({ total: app.total }),
});

export default test<Action, State>({
  id: "shop",
  description: "a counter whose planted bug skips a count",
  maxSteps: 12,
  bug: "skip",
  hosts: { counter: counterHost },
  state: (): State => ({ promised: 0 }),
  choices: () => [
    choice({ Add: { n: 1 } }, 3),
    choice({ Add: { n: 2 } }),
  ],
  act(w, action) {
    w.hosts.counter.send(action);
    w.state.promised += action.Add.n;
  },
  check(w) {
    expect(w.apps.counter.total, "total").toEqual(w.state.promised);
  },
});
