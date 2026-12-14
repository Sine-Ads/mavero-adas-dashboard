import { describe, it, expect } from "vitest";
import {
  AEB_ALERT,
  AebHold,
  aheadRange,
  Fcw,
  FCW_ALERT,
  FCW_CAUTION,
  confirmAeb,
  FCW_DEFAULT_TTC_S,
  pathLateral,
  withAebHold,
  withPageFcw,
} from "./fcw";

// One sample every 100 ms, like VisionPilot at 10 Hz.
const feed = (f: Fcw, ds: (number | null)[], ego: number, t0 = 1000) =>
  ds.map((d, i) => f.update(t0 + i * 100, d, ego));
const n = <T>(k: number, g: (i: number) => T) => Array.from({ length: k }, (_, i) => g(i));

describe("Fcw", () => {
  it("measures the closing speed from the range change", () => {
    const s = feed(
      new Fcw(),
      n(15, (i) => 40 - 0.65 * i),
      12,
    );
    expect(s.at(-1)!.ttcS).toBeCloseTo((40 - 0.65 * 14) / 6.5, 1);
    expect(s.at(-1)!.warn).toBe(false);
  });
  it("warns after three frames below the threshold", () => {
    const s = feed(
      new Fcw(),
      n(40, (i) => 40 - 0.65 * i),
      12,
    );
    expect(s.findIndex((x) => x.ttcS !== null && x.ttcS < 3)).toBe(32); // 19.2 m, TTC 2.95 s
    expect(s.findIndex((x) => x.warn)).toBe(34);
  });
  it("gives the same TTC when the range has a scale error", () => {
    const d = n(15, (i) => 80 - 1.9 * i);
    const a = feed(new Fcw(), d, 19).at(-1)!.ttcS!;
    const b = feed(
      new Fcw(),
      d.map((x) => 1.4 * x),
      19,
    ).at(-1)!.ttcS!;
    expect(b).toBeCloseTo(a, 5);
  });
  it("gives no warning during steady following with noise", () => {
    const s = feed(
      new Fcw(),
      n(50, (i) => 28 + 0.3 * Math.sin(1.7 * i)),
      13.9,
    );
    expect(s.every((x) => !x.warn)).toBe(true);
  });
  it("gives no TTC for an opening gap", () => {
    expect(
      feed(
        new Fcw(),
        n(20, (i) => 20 + 0.5 * i),
        12,
      ).every((x) => x.ttcS === null),
    ).toBe(true);
  });
  it("starts a new history after a jump of more than a quarter of the range", () => {
    const f = new Fcw();
    feed(
      f,
      n(15, (i) => 60 - 1.5 * i),
      15,
    );
    // Another vehicle at 20 m. The step from 39 m is no closing speed.
    const s = feed(
      f,
      n(6, () => 20),
      15,
      2500,
    );
    expect(s.every((x) => x.ttcS === null && !x.warn)).toBe(true);
  });
  it("keeps the warning over a gap of three frames", () => {
    const f = new Fcw();
    const closing = n(40, (i) => 40 - 0.65 * i);
    expect(feed(f, closing, 12).at(-1)!.warn).toBe(true);
    const s = feed(f, [null, null, null, 13.4], 12, 5000);
    expect(s.every((x) => x.warn)).toBe(true);
  });
  it("ends the warning and the history after a longer gap", () => {
    const f = new Fcw();
    feed(
      f,
      n(40, (i) => 40 - 0.65 * i),
      12,
    );
    const s = feed(f, [...n(5, () => null), 12, 11.3, 10.7], 12, 5000);
    expect(s.slice(4).every((x) => !x.warn && x.ttcS === null)).toBe(true);
  });
  it("gives no TTC below the ego speed floor", () => {
    const s = feed(
      new Fcw(),
      n(10, (i) => 28 - i),
      0.5,
    );
    expect(s.every((x) => x.ttcS === null)).toBe(true);
  });
  it("starts over when time goes back (time going back)", () => {
    const f = new Fcw();
    feed(
      f,
      n(20, (i) => 40 - 0.65 * i),
      12,
    );
    expect(f.update(500, 30, 12).ttcS).toBeNull();
  });
  it("uses 3.0 s when no threshold is given (default threshold)", () => {
    expect(FCW_DEFAULT_TTC_S).toBe(3);
    expect(new Fcw().thresholdS).toBe(3);
  });
});

describe("aheadRange", () => {
  const msg = (objects: object[], frame = "ego") => ({ type: "objects", frame, objects });
  const car = (x: number, y: number, more: object = {}) => ({ x, y, length: 4.5, ...more });
  it("returns the range to the rear of the lead object", () => {
    expect(aheadRange(msg([car(20, 0), car(52.25, 0.4, { lead: true, distance_m: 31.5 })]))).toBe(
      50,
    );
  });
  it("takes the nearest object in the path when the stack marks no lead", () => {
    // 3 m beside the path at 60 m is another lane. 2.7 m at 127 m is in the path.
    expect(aheadRange(msg([car(60, 3), car(127.25, 2.7), car(140, -1)]))).toBe(125);
    expect(aheadRange(msg([car(60, 3)]))).toBeNull();
  });
  it("measures the side offset from the path, not from the ego axis", () => {
    const curve = pathLateral([
      [10, 0.2],
      [50, 5],
    ]);
    expect(aheadRange(msg([car(50, 5)]))).toBeNull();
    expect(aheadRange(msg([car(50, 5)]), curve)).toBe(47.75);
  });
  it("uses distance_m of the lead in a map frame message", () => {
    expect(aheadRange(msg([car(900, 40, { lead: true, distance_m: 31.5 })], "map"))).toBe(31.5);
    expect(aheadRange(msg([car(900, 40)], "map"))).toBeNull();
  });
});

describe("pathLateral", () => {
  it("gives the path's y at x, and the last point's y past the end", () => {
    const y = pathLateral([
      [1, 0.1],
      [2, 0.2],
      [3, 0.4],
    ]);
    expect([y(0), y(2), y(2.5), y(80)]).toEqual([0.1, 0.2, 0.4, 0.4]);
    expect(pathLateral([])(30)).toBe(0);
  });
});

describe("withPageFcw", () => {
  const aeb = {
    code: "AEB",
    severity: "critical" as const,
    text: "Emergency braking",
    target: "lead",
  };
  const vpFcw = {
    code: "FCW",
    severity: "critical" as const,
    text: "Brake: vehicle ahead",
    target: "lead",
  };
  it("shows one FCW when the stack or the page warns", () => {
    expect(withPageFcw([vpFcw, aeb], true)).toEqual([aeb, FCW_ALERT]);
    expect(withPageFcw([], true)).toEqual([FCW_ALERT]);
    expect(withPageFcw([aeb], false)).toEqual([aeb]);
  });
  it("shows the stack FCW as a caution while the page does not warn", () => {
    expect(withPageFcw([vpFcw], false)).toEqual([FCW_CAUTION]);
    expect(FCW_CAUTION.severity).toBe("warn");
  });
});

describe("confirmAeb", () => {
  const aeb = { code: "AEB", severity: "critical" as const, text: "Emergency braking" };
  const ldw = { code: "LDW", severity: "warn" as const, text: "Drifting left" };
  it("keeps the stack AEB with a TTC on the scale of the bar, or during the hold", () => {
    expect(confirmAeb([aeb, ldw], 4.9, false)).toEqual([aeb, ldw]);
    expect(confirmAeb([aeb], null, true)).toEqual([aeb]);
    expect(confirmAeb([aeb], 30, true)).toEqual([aeb]);
  });
  it("counts the stack AEB as its FCW without a collision course", () => {
    // VisionPilot on the clip lane_8: a brake command for a bend of the path, no car near.
    expect(confirmAeb([aeb, ldw], null, false).map((a) => a.code)).toEqual(["FCW", "LDW"]);
    expect(confirmAeb([aeb], 6, false).map((a) => a.code)).toEqual(["FCW"]);
    expect(withPageFcw(confirmAeb([aeb], null, false), false)).toEqual([FCW_CAUTION]);
  });
});

describe("AebHold", () => {
  // One call every 100 ms. Returns the hold after each call.
  const run = (h: AebHold, frames: [boolean, number][], t0 = 0) =>
    frames.map(([aeb, v], i) => h.update(t0 + i * 0.1, aeb, v));

  it("holds the AEB after the stack ends it, until the car stands", () => {
    // The twin at 20 m/s: 0.5 s of AEB, then the car slows and creeps to the stop.
    const braking = n(5, (i): [boolean, number] => [true, 14 - 0.5 * i]);
    const creep = n(40, (i): [boolean, number] => [false, Math.max(0.2, 9 - 0.25 * i)]);
    const held = run(new AebHold(), [...braking, ...creep, [false, 0.05], [false, 0]]);
    expect(held.slice(0, -2).every(Boolean)).toBe(true);
    expect(held.slice(-2)).toEqual([false, false]);
  });
  it("does not hold when the car does not slow, as with a clip", () => {
    const h = new AebHold();
    const held = run(h, [...n(10, (): [boolean, number] => [true, 29]), [false, 29], [false, 29]]);
    expect(held).toEqual([...n(10, () => true), false, false]);
  });
  it("ends the hold when the car drives again", () => {
    const h = new AebHold();
    run(
      h,
      n(6, (i): [boolean, number] => [true, 14 - i]),
    );
    expect(h.update(1, false, 6)).toBe(true);
    expect(h.update(1.1, false, 6.9)).toBe(true);
    expect(h.update(1.2, false, 7.1)).toBe(false);
  });
  it("ends the hold after 20 s without an AEB from the stack", () => {
    const h = new AebHold();
    run(
      h,
      n(6, (i): [boolean, number] => [true, 14 - i]),
    );
    expect(h.update(20, false, 3)).toBe(true);
    expect(h.update(20.7, false, 3)).toBe(false);
  });
  it("starts again after a reset", () => {
    const h = new AebHold();
    run(
      h,
      n(6, (i): [boolean, number] => [true, 14 - i]),
    );
    h.reset();
    expect(h.update(1, false, 6)).toBe(false);
  });
});

describe("withAebHold", () => {
  const stackAeb = { ...AEB_ALERT, text: "Emergency braking" };
  it("puts the AEB first, so the pill shows it over the FCW", () => {
    expect(withAebHold([FCW_ALERT], true)).toEqual([AEB_ALERT, FCW_ALERT]);
    expect(withAebHold([FCW_ALERT, stackAeb], true)).toEqual([stackAeb, FCW_ALERT]);
    expect(withAebHold([FCW_ALERT, stackAeb], false)).toEqual([stackAeb, FCW_ALERT]);
  });
  it("adds nothing without a hold", () => {
    expect(withAebHold([FCW_ALERT], false)).toEqual([FCW_ALERT]);
  });
});
