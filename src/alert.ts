// Schema §5.2: severity is "info", "warn" or "critical".
// The pill shows only warn/critical (info is silent).
export type AlertSeverity = "warn" | "critical";

export type ActiveAlert = {
  code: string;
  severity: AlertSeverity;
  text: string;
  target?: string;
};

type RawAlertEntry = { code: string; severity: string; text: string; target?: string };

// Lane departure (design section 6.3). VisionPilot sends its warning at severity
// info with target trajectory, from the time when the page had no place for it.
// The page shows both codes as warn LDW, on the lane side.
const LDW_TARGET = new Map([
  ["LLDW", "lane_left"],
  ["RLDW", "lane_right"],
]);

// Union of the warn and critical alerts in a set of alerts messages (design
// section 4), with the lane departure warnings unless ldw is off.
export function collectAlerts(msgs: Record<string, unknown>[], ldw = true): ActiveAlert[] {
  return msgs
    .flatMap((m) => (m.alerts as RawAlertEntry[] | undefined) ?? [])
    .map((a) => {
      const target = ldw ? LDW_TARGET.get(a.code) : undefined;
      return target
        ? { ...a, code: "LDW", severity: a.severity === "info" ? "warn" : a.severity, target }
        : a;
    })
    .filter((a) => a.severity === "warn" || a.severity === "critical")
    .map((a) => ({
      code: a.code,
      severity: a.severity as AlertSeverity,
      text: a.text,
      target: a.target,
    }));
}

// A state message that replaces the alert text (design section 6.3): "lost" for
// Stack lost, "takeover" for Takeover and Stopped.
export type Banner = { text: string; kind: "lost" | "takeover"; opacity?: number };

export const ALERT_DEFAULT_HOLD_S = 1.5;

// The AEB over the other critical alerts over the warn alerts. Of the warn
// alerts, the FCW is first: a vehicle ahead over a lane line.
const rank = (a: ActiveAlert): number =>
  a.code === "AEB" ? 3 : a.severity === "critical" ? 2 : a.code === "FCW" ? 1 : 0;

// The pill shows one alert. That alert stays for holdS after its last frame, and
// only a higher alert replaces it before that (design section 6.3). A stack that
// switches between alerts from frame to frame gives a calm pill, and every alert
// shows from its first frame.
export class AlertPill {
  private el: HTMLElement;
  private textEl: HTMLElement;
  private codeEl: HTMLElement;
  private live: ActiveAlert[] = []; // the list of the last setAlerts
  private top: ActiveAlert | null = null; // the alert that the pill shows
  private topLive = false;
  private holdTimer = 0;
  private pulseTime = 0;
  private banner: Banner | null = null;
  holdS = ALERT_DEFAULT_HOLD_S;

  constructor(
    el: HTMLElement = document.getElementById("alert-pill") as HTMLElement,
    textEl: HTMLElement = document.getElementById("alert-pill-text") as HTMLElement,
    codeEl: HTMLElement = document.getElementById("alert-pill-code") as HTMLElement,
  ) {
    this.el = el;
    this.textEl = textEl;
    this.codeEl = codeEl;
  }

  // Call each frame with the active list, or with an empty array.
  setAlerts(alerts: ActiveAlert[]): void {
    this.live = alerts.filter((a) => a.severity === "critical" || a.severity === "warn");
    const best = this.best();
    const higher = best && (!this.top || rank(best) > rank(this.top));
    // The shown alert at a lower level does not count: the higher level holds.
    const top = this.top;
    const next = higher
      ? best
      : this.live.find((a) => a.code === top?.code && rank(a) >= rank(top));
    this.topLive = next !== undefined;
    if (next) this.setTop(next);
  }

  // The highest alert of the list. Of two with the same rank, the first.
  private best(): ActiveAlert | undefined {
    return this.live.reduce<ActiveAlert | undefined>(
      (b, a) => (b && rank(b) >= rank(a) ? b : a),
      undefined,
    );
  }

  private setTop(a: ActiveAlert): void {
    if (this.top?.severity !== a.severity) this.pulseTime = 0;
    this.top = a;
    this.holdTimer = 0;
    if (!this.banner) this.showTop();
  }

  // Show a state message instead of the alerts, or null to go back to them.
  // The alert list keeps its hold timing underneath.
  setBanner(banner: Banner | null): void {
    const had = this.banner !== null;
    if (banner?.kind === "lost" && this.banner?.kind !== "lost") this.pulseTime = 0;
    this.banner = banner;
    if (banner) {
      this.textEl.textContent = banner.text;
      this.codeEl.textContent = "";
      this.el.dataset.severity = banner.kind;
      this.el.hidden = false;
      this.el.style.opacity = String(banner.opacity ?? 1);
    } else if (had) {
      if (this.top) this.showTop();
      else this.hide();
    }
  }

  // The list of the last setAlerts, and the shown alert while it holds. Empty when idle.
  // main.ts takes the alert targets from it, so a target holds with its alert.
  get held(): ActiveAlert[] {
    return this.top && !this.topLive ? [...this.live, this.top] : this.live;
  }

  // Reset to idle immediately (call on stack reconnect and on key r).
  reset(): void {
    this.live = [];
    this.top = null;
    if (!this.banner) this.hide();
  }

  private showTop(): void {
    if (!this.top) return;
    this.textEl.textContent = this.top.text;
    this.codeEl.textContent = this.top.code;
    this.el.dataset.severity = this.top.severity;
    this.el.hidden = false;
    this.el.style.opacity = "1";
  }

  private hide(): void {
    this.el.hidden = true;
    this.el.style.opacity = "1";
  }

  tick(dt: number): void {
    // Stack lost pulses like a critical alert; the other banners are steady.
    if (this.banner?.kind === "lost") this.pulse(dt);

    if (!this.top) return;

    if (!this.topLive) {
      this.holdTimer += dt;
      if (this.holdTimer >= this.holdS) {
        // The hold ended: the highest alert of the list, or idle.
        this.top = null;
        this.setAlerts(this.live);
        if (!this.top) {
          if (!this.banner) this.hide();
          return;
        }
      }
    }

    // A banner hides the alert, so its pulse does not apply.
    if (this.banner) return;

    // AEB is the car acting, not a request to the driver, so it does not pulse.
    if (this.top.severity === "critical" && this.top.code !== "AEB") {
      this.pulse(dt);
    } else {
      this.el.style.opacity = "1";
    }
  }

  // 1 Hz sine pulse (opacity 0.3 → 1.0).
  private pulse(dt: number): void {
    this.pulseTime += dt;
    const t = 0.5 + 0.5 * Math.sin(2 * Math.PI * this.pulseTime);
    this.el.style.opacity = String(0.3 + 0.7 * t);
  }
}

const CUT_STILL_MPS = 0.1;
const CUT_MPS = 5;
const CUT_GAP_MS = 500; // two ego messages farther apart say nothing about a step
export const CUT_MUTE_S = 1.0;

// A cut of the source (design section 6.3): the ego speed steps between a
// standstill and more than 5 m/s from one ego message to the next. A car cannot
// do that. A clip player does at each clip change: it sends black frames at
// speed 0 between two clips. The alerts are muted from the cut to a standstill
// until CUT_MUTE_S after the cut back to speed, because the stack needs some
// frames of the new scene.
export class SceneCut {
  private prev: { t: number; v: number } | null = null;
  private still = false; // after a cut to a standstill
  private quietS = 0;

  // One page frame with the latest ego message. tMs is the vehicle clock.
  // Returns true while the alerts are muted.
  update(tMs: number | undefined, speedMps: number, dt: number): boolean {
    this.quietS = Math.max(0, this.quietS - dt);
    const p = this.prev;
    if (tMs === undefined || tMs === p?.t) return this.still || this.quietS > 0;
    this.prev = { t: tMs, v: speedMps };
    const step = p !== null && tMs > p.t && tMs - p.t <= CUT_GAP_MS;
    const down = step && p.v >= CUT_MPS && speedMps <= CUT_STILL_MPS;
    const up = step && p.v <= CUT_STILL_MPS && speedMps >= CUT_MPS;
    if (down || up) this.quietS = CUT_MUTE_S;
    this.still = down || (this.still && speedMps <= CUT_STILL_MPS);
    return this.still || this.quietS > 0;
  }
}
