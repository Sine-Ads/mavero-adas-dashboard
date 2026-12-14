import type { ActiveAlert } from "./alert";

// The page's own forward collision warning (design section 6.3): time to
// collision (TTC) to the vehicle ahead. TTC is the range of its box in the
// stack's objects divided by the closing speed, and the closing speed is the
// slope of that range. Both come from one box, so a scale error of the range
// cancels. A camera has such an error at long distance. The stack's own lead
// distance follows a stopped car late, and VisionPilot's own FCW is a braking
// label, not an early warning.

export const FCW_DEFAULT_TTC_S = 3.0;
export const TTC_BAR_MAX_S = 6;

// Set on the recorded digital twin runs and clips (design section 6.3).
const WINDOW_S = 1.0; // range history for the closing speed
const MIN_SAMPLES = 5; // samples before the slope counts
const JUMP_FRAC = 0.2; // a larger range step is a different vehicle
const GAP_S = 0.35; // the history and the warning live over a gap this long
const ON_FRAMES = 3; // frames below the threshold before the warning starts
const MIN_EGO_MPS = 1.0;
const MIN_CLOSING_MPS = 0.5;
const HYST_S = 0.5; // the warning ends at threshold + HYST_S
const IN_PATH_RAD = 0.035; // half a lane at 50 m, as an angle: a range error moves y with x

export type FcwState = { ttcS: number | null; warn: boolean };

export const FCW_ALERT: ActiveAlert = {
  code: "FCW",
  severity: "critical",
  text: "Brake: vehicle ahead",
  target: "lead",
};

type Box = { x: number; y: number; length: number; lead?: boolean; distance_m?: unknown };

// The lateral position of the path at x, from the points of an ego frame
// trajectory. Past the last point it keeps that point's value.
export function pathLateral(pts: [number, number][]): (x: number) => number {
  return (x) => (pts.find((p) => p[0] >= x) ?? pts.at(-1))?.[1] ?? 0;
}

// Range in meters to the rear of the vehicle ahead in a stack objects message:
// the object marked lead, or without one the nearest object in the path. The
// stack marks a far lead late. A map frame message has no ego position, so
// there the range is the lead's distance_m.
export function aheadRange(
  objectsMsg: Record<string, unknown>,
  pathY: (x: number) => number = () => 0,
): number | null {
  const objs = (objectsMsg.objects as Box[] | undefined) ?? [];
  const lead = objs.find((o) => o.lead === true);
  if (objectsMsg.frame !== "ego") {
    return typeof lead?.distance_m === "number" ? lead.distance_m : null;
  }
  const ahead = lead
    ? [lead]
    : objs.filter((o) => o.x > 0 && Math.abs(o.y - pathY(o.x)) < IN_PATH_RAD * o.x);
  return ahead.length ? Math.min(...ahead.map((o) => o.x - o.length / 2)) : null;
}

// The stack's FCW while the page's own warning is off: the TTC is above the
// threshold, or the page has none.
export const FCW_CAUTION: ActiveAlert = {
  code: "FCW",
  severity: "warn",
  text: "Vehicle ahead",
  target: "lead",
};

// One FCW for the page's own warning and for the stack's, at two levels. The
// page's warning is critical: the TTC is below the threshold. The stack's FCW
// alone is a caution at warn. It is a braking label, so it comes late and says
// nothing about the TTC. But it comes before the stack's AEB, also when the
// stack marks the lead late and the page has no distance for a TTC.
export function withPageFcw(alerts: ActiveAlert[], warn: boolean): ActiveAlert[] {
  const rest = alerts.filter((a) => a.code !== "FCW");
  if (warn) return [...rest, FCW_ALERT];
  return rest.length < alerts.length ? [...rest, FCW_CAUTION] : rest;
}

// The stack's AEB counts only on a collision course: the page has a TTC on the
// scale of the TTC bar, or the page already holds the AEB. VisionPilot sets its
// AEB for a brake command below -5 m/s², whatever the cause. A short path with a
// tight bend gives such a command through the curve speed limit, with no vehicle
// near. Without a collision course the AEB counts as the stack's FCW.
export function confirmAeb(
  alerts: ActiveAlert[],
  ttcS: number | null,
  held: boolean,
): ActiveAlert[] {
  if (held || (ttcS !== null && ttcS < TTC_BAR_MAX_S)) return alerts;
  return alerts.map((a) => (a.code === "AEB" ? { ...a, code: "FCW" } : a));
}

export const AEB_ALERT: ActiveAlert = {
  code: "AEB",
  severity: "critical",
  text: "Emergency braking",
  target: "lead",
};

const STOP_MPS = 0.1;
const SLOWED_MPS = 2.0; // less speed lost than this: the car does not react, as with a clip
const RESUME_MPS = 1.0; // faster than the slowest speed by this: the car drives again
const MAX_HOLD_S = 20;

// The stack's AEB is a braking label too: it ends when the brake command gets
// weaker, seconds before the car stands. The page holds it until the stop.
export class AebHold {
  private v0: number | null = null; // speed at the first AEB, null without a hold
  private vMin = 0;
  private lastAebS = 0;

  reset(): void {
    this.v0 = null;
  }

  get active(): boolean {
    return this.v0 !== null;
  }

  // tS is the page clock in seconds. Returns true while the AEB shows.
  update(tS: number, stackAeb: boolean, egoMps: number): boolean {
    if (stackAeb) {
      if (this.v0 === null) this.v0 = this.vMin = egoMps;
      this.lastAebS = tS;
    }
    if (this.v0 === null) return false;
    this.vMin = Math.min(this.vMin, egoMps);
    if (stackAeb) return true;
    if (
      egoMps <= STOP_MPS ||
      this.v0 - this.vMin < SLOWED_MPS ||
      egoMps >= this.vMin + RESUME_MPS ||
      tS - this.lastAebS > MAX_HOLD_S
    )
      this.v0 = null;
    return this.v0 !== null;
  }
}

// The AEB first, so the pill shows it over the FCW. A hold adds it when the stack's is gone.
export function withAebHold(alerts: ActiveAlert[], held: boolean): ActiveAlert[] {
  const aeb = alerts.find((a) => a.code === "AEB") ?? (held ? AEB_ALERT : undefined);
  return aeb ? [aeb, ...alerts.filter((a) => a.code !== "AEB")] : alerts;
}

export class Fcw {
  private samples: { t: number; d: number }[] = [];
  private below = 0; // frames in a row with the TTC below the threshold
  private last: FcwState = { ttcS: null, warn: false };

  constructor(public thresholdS = FCW_DEFAULT_TTC_S) {}

  get state(): FcwState {
    return this.last;
  }

  reset(): void {
    this.samples = [];
    this.below = 0;
    this.last = { ttcS: null, warn: false };
  }

  // One stack objects message. trajMsg is that stack's latest trajectory.
  feed(
    objectsMsg: Record<string, unknown>,
    trajMsg: Record<string, unknown> | undefined,
    egoMps: number,
  ): FcwState {
    const pts = trajMsg?.frame === "ego" ? (trajMsg.pts as [number, number][]) : [];
    const range = aheadRange(objectsMsg, pathLateral(pts));
    return this.update(objectsMsg.t_ms as number, range, egoMps);
  }

  // tMs is the stack clock. Never pass a vehicle time. rangeM is aheadRange().
  update(tMs: number, rangeM: number | null, egoMps: number): FcwState {
    const prev = this.samples.at(-1);
    if (prev && tMs <= prev.t) this.reset();
    if (rangeM === null) {
      // A detector drops a far box for a frame or two. Keep the state over that.
      if (!prev || tMs - prev.t > GAP_S * 1000) this.reset();
      return this.last;
    }

    this.samples = this.samples.filter((s) => tMs - s.t <= WINDOW_S * 1000);
    const kept = this.samples.at(-1);
    if (kept && Math.abs(rangeM - kept.d) > JUMP_FRAC * kept.d) this.samples = [];
    this.samples.push({ t: tMs, d: rangeM });

    let ttcS: number | null = null;
    if (this.samples.length >= MIN_SAMPLES && egoMps >= MIN_EGO_MPS) {
      const closing = -slope(this.samples);
      if (closing > MIN_CLOSING_MPS) ttcS = rangeM / closing;
    }
    this.below = ttcS !== null && ttcS < this.thresholdS ? this.below + 1 : 0;
    const warn =
      ttcS !== null &&
      (this.last.warn ? ttcS <= this.thresholdS + HYST_S : this.below >= ON_FRAMES);
    return (this.last = { ttcS, warn });
  }
}

// Least-squares slope of the range over time, in m/s.
function slope(s: { t: number; d: number }[]): number {
  const tm = s.reduce((a, p) => a + p.t, 0) / s.length;
  const dm = s.reduce((a, p) => a + p.d, 0) / s.length;
  let num = 0;
  let den = 0;
  for (const p of s) {
    num += (p.t - tm) * (p.d - dm);
    den += (p.t - tm) ** 2;
  }
  return (num / den) * 1000;
}
