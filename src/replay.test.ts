// Replay smoke test (design sections 8 and 14): play the kill route recording
// through the page's store and state machine, the way tools/replay.py serves it
// without --loop, and check that all six states of section 6.3 are reached.
import { describe, it, expect } from "vitest";
import stackJsonl from "../recordings/ces2027-kill-route/stack.jsonl?raw";
import worldJsonl from "../recordings/ces2027-kill-route/world.jsonl?raw";
import cutStackJsonl from "../recordings/ces2027-cut-out/stack.jsonl?raw";
import cutWorldJsonl from "../recordings/ces2027-cut-out/world.jsonl?raw";
import twinStackJsonl from "../recordings/twin-highway-stop/stack.jsonl?raw";
import twinWorldJsonl from "../recordings/twin-highway-stop/world.jsonl?raw";
import { setRoles, recordMessage, closeEndpoint, allByRole, hasRole, latestByRole } from "./state";
import { AlertPill, collectAlerts, type ActiveAlert } from "./alert";
import { AebHold, confirmAeb, Fcw, withAebHold, withPageFcw } from "./fcw";
import { StateMachine, isGhost, readInputs, type PageState } from "./states";

type Msg = Record<string, unknown> & { type: string; t_ms: number };
type Event = { at: number; endpoint: string; kind: "hello" | "msg" | "close"; msg?: Msg };

const DT = 1 / 60;

// Like replay.py: hello at connect, the playback clock starts at the message
// after hello, and the endpoint closes once its file has played out.
function schedule(endpoint: string, jsonl: string): Event[] {
  const msgs = jsonl
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as Msg);
  const t0 = msgs[1].t_ms;
  const events: Event[] = [{ at: 0, endpoint, kind: "hello", msg: msgs[0] }];
  for (const msg of msgs.slice(1))
    events.push({ at: (msg.t_ms - t0) / 1000, endpoint, kind: "msg", msg });
  events.push({ at: events[events.length - 1].at, endpoint, kind: "close" });
  return events;
}

// The page's message handling from main.ts, without the DOM. The state rules
// themselves live in states.ts and are shared with main.ts.
function deliver(m: StateMachine, fcw: Fcw, e: Event) {
  if (e.kind === "hello") {
    const hello = e.msg as unknown as { roles: string[]; name: string };
    if (hello.roles.includes("stack")) fcw.reset();
    setRoles(e.endpoint, hello.roles, hello.name);
  } else if (e.kind === "msg") {
    recordMessage(e.endpoint, e.msg!);
    m.onMessage(e.endpoint, e.msg!);
    feedFcw(fcw, m.state, e.endpoint, e.msg!);
  } else {
    closeEndpoint(e.endpoint);
  }
}

// Same as onMessage in main.ts.
function feedFcw(fcw: Fcw, state: PageState, endpoint: string, msg: Msg) {
  if (msg.type !== "objects" || !hasRole(endpoint, "stack") || isGhost(state)) return;
  const ego = latestByRole("vehicle", "ego") as { speed_mps?: number } | undefined;
  fcw.feed(msg, latestByRole("stack", "trajectory"), ego?.speed_mps ?? 0);
}

// One page frame: the alert list the pill gets and the new state.
function step(
  m: StateMachine,
  fcw: Fcw,
  hold: AebHold,
  t: number,
): { state: PageState; alerts: ActiveAlert[] } {
  const stack = confirmAeb(
    collectAlerts([...allByRole("stack", "alerts"), ...allByRole("supervisor", "alerts")]),
    fcw.state.ttcS,
    hold.active,
  );
  const ego = latestByRole("vehicle", "ego") as { speed_mps?: number } | undefined;
  const held = hold.update(
    t,
    stack.some((a) => a.code === "AEB"),
    ego?.speed_mps ?? 0,
  );
  const alerts = withAebHold(withPageFcw(stack, fcw.state.warn), held);
  const state = m.update(readInputs(alerts.length > 0), DT);
  if (isGhost(state)) {
    fcw.reset();
    hold.reset();
  }
  return { state, alerts };
}

type Frame = {
  t: number;
  state: PageState;
  warn: boolean;
  alerts: ActiveAlert[];
  codes: string[];
  egoMps: number;
};

// Play both files to their end plus 2 s, one page frame at a time.
function play(stack: string, world: string, fcwTtcS?: number) {
  const m = new StateMachine();
  const fcw = new Fcw(fcwTtcS);
  const hold = new AebHold();
  const events = [...schedule("stack", stack), ...schedule("world", world)].sort(
    (a, b) => a.at - b.at,
  );
  // Each state and the time it was first reached.
  const firstAt = new Map<PageState, number>();
  firstAt.set(step(m, fcw, hold, -DT).state, -DT); // before any endpoint has connected
  const frames: Frame[] = [];
  let next = 0;
  const end = events[events.length - 1].at + 2;
  for (let t = 0; t <= end; t += DT) {
    while (next < events.length && events[next].at <= t) deliver(m, fcw, events[next++]);
    const { state, alerts } = step(m, fcw, hold, t);
    if (!firstAt.has(state)) firstAt.set(state, t);
    const ego = latestByRole("vehicle", "ego") as { speed_mps?: number } | undefined;
    const codes = alerts.map((a) => a.code);
    frames.push({ t, state, warn: fcw.state.warn, alerts, codes, egoMps: ego?.speed_mps ?? 0 });
  }
  const firstWarnAt = frames.find((f) => f.warn)?.t;
  return { m, fcw, hold, firstAt, frames, firstWarnAt };
}

describe("replay of the kill route", () => {
  it("plays through Connecting, Driving, Alert, Stack lost, Takeover and Stopped", () => {
    const { m, fcw, hold, firstAt, frames, firstWarnAt } = play(stackJsonl, worldJsonl);

    expect([...firstAt.keys()]).toEqual([
      "connecting",
      "driving",
      "alert",
      "stack_lost",
      "takeover",
      "stopped",
    ]);
    // The recording's timeline (recordings/README.md): lane departure at 12 s,
    // kill at 40 s, Safety Island takeover at 40.5 s, car stopped by 44.5 s.
    expect(firstAt.get("alert")!).toBeCloseTo(12, 0);
    expect(firstAt.get("stack_lost")!).toBeCloseTo(40, 0);
    expect(firstAt.get("takeover")!).toBeGreaterThanOrEqual(40.5);
    expect(firstAt.get("stopped")!).toBeGreaterThan(45);
    expect(firstAt.get("stopped")!).toBeLessThan(46);
    expect(m.state).toBe("stopped"); // held after both endpoints have closed

    // The page's own warning (src/fcw.ts) in place of the stack FCW.
    const warnAt = (at: number) => frames.find((f) => f.t >= at)!.warn;
    const warnAfter = (at: number) => frames.some((f) => f.t > at && f.warn);
    // The kill route closes from 40 m to 14 m between 20 and 24 s at 6.5 m/s, ego 12 m/s.
    // TTC < 3.0 s at 19.5 m, about 23.15 s. The gap holds at 14 m from 24 s, so the warning ends.
    expect(firstWarnAt).toBeGreaterThan(23.0);
    expect(firstWarnAt).toBeLessThan(23.4);
    expect(warnAt(25.5)).toBe(false);
    expect(warnAfter(40)).toBe(false); // no warning in Stack lost, Takeover or Stopped

    // The stack comes back (replay restarted): its first frame says active.
    const restart = schedule("stack", stackJsonl).filter((e) => e.at === 0);
    for (const e of restart) deliver(m, fcw, e);
    expect(step(m, fcw, hold, 0).state).toBe("driving");
    expect(m.releaseFade).toBeGreaterThan(0);
    for (let t = 0; t < 1.1; t += DT) step(m, fcw, hold, t);
    expect(m.releaseFade).toBe(0);
  });
});

describe("replay of the cut-out", () => {
  it("warns before the automatic emergency braking", () => {
    const { frames, firstWarnAt } = play(cutStackJsonl, cutWorldJsonl);
    const warnBefore = (at: number) => frames.some((f) => f.t < at && f.warn);
    const firstAebAt = frames.find((f) => f.codes.includes("AEB"))!.t;
    const topCodeAt = (at: number) => frames.find((f) => f.t >= at)!.codes[0];

    expect(warnBefore(14.9)).toBe(false); // no warning in far-lead churn, closing, following
    // The stopped car shows at 15.0 s, 35 m ahead. Its range needs five samples
    // for a closing speed, then three frames below the threshold.
    expect(firstWarnAt).toBeGreaterThanOrEqual(15.5);
    expect(firstWarnAt).toBeLessThan(15.8);
    expect(firstAebAt).toBeCloseTo(16.5, 1); // first frame with a gap of 15 m or less
    expect(topCodeAt(17)).toBe("AEB"); // withPageFcw(...)[0].code during AEB
  });
});

describe("replay of the twin stop", () => {
  it("shows the FCW, then the AEB without a break until the car stands", () => {
    const { frames } = play(twinStackJsonl, twinWorldJsonl);
    const firstFcw = frames.findIndex((f) => f.codes.includes("FCW"));
    const firstAeb = frames.findIndex((f) => f.codes[0] === "AEB");
    const stopped = frames.findIndex((f, i) => i > firstAeb && f.egoMps <= 0.1);

    expect(firstFcw).toBeGreaterThan(0);
    expect(firstFcw).toBeLessThan(firstAeb);
    // The stack sends its AEB for 0.6 s. The car needs 8 s more to stand.
    expect(frames[stopped].t - frames[firstAeb].t).toBeGreaterThan(5);
    expect(frames.slice(firstAeb, stopped).every((f) => f.codes[0] === "AEB")).toBe(true);
    expect(frames[frames.length - 1].codes).not.toContain("AEB");
  });
  it("shows one FCW and then one AEB on the pill", () => {
    // The alert hold must not change the order of this stop, and no state is a flicker.
    const { frames } = play(twinStackJsonl, twinWorldJsonl);
    const el = { hidden: true, dataset: {}, style: {} } as unknown as HTMLElement;
    const codeEl = { textContent: "" } as HTMLElement;
    const pill = new AlertPill(el, { textContent: "" } as HTMLElement, codeEl);
    const shown: { code: string; t: number }[] = [];
    for (const f of frames) {
      pill.setAlerts(f.alerts);
      pill.tick(DT);
      const code = el.hidden ? "" : codeEl.textContent ?? "";
      if (code !== shown.at(-1)?.code) shown.push({ code, t: f.t });
    }
    expect(shown.map((s) => s.code)).toEqual(["", "FCW", "AEB", ""]);
  });
  it("warns 1.2 s or more before the AEB with the twin's limit of 4.5 s", () => {
    // 1.2 s is the reaction time of the braking robot in the Euro NCAP AEB
    // car-to-car protocol. In this run the stack marks the stopped car as lead
    // 1.0 s after its AEB, so the warning comes from the box in the path.
    const { frames, firstWarnAt } = play(twinStackJsonl, twinWorldJsonl, 4.5);
    const firstAebAt = frames.find((f) => f.codes[0] === "AEB")!.t;
    expect(firstAebAt - firstWarnAt!).toBeGreaterThanOrEqual(1.2);
    expect(frames.filter((f) => f.t >= firstWarnAt! && f.t < firstAebAt).every((f) => f.warn)).toBe(
      true,
    );
  });
});
