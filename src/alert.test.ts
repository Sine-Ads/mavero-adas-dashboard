import { describe, it, expect, beforeEach } from "vitest";
import { AlertPill, collectAlerts, SceneCut, type ActiveAlert } from "./alert";
import { withPageFcw } from "./fcw";

// ---------------------------------------------------------------------------
// Minimal DOM element mock — no jsdom needed for pure state logic.
// ---------------------------------------------------------------------------
function mockEl() {
  return {
    hidden: false,
    dataset: {} as Record<string, string>,
    style: { opacity: "1" } as CSSStyleDeclaration,
    textContent: "",
  } as unknown as HTMLElement;
}

function makePill() {
  const el = mockEl();
  const textEl = mockEl();
  const codeEl = mockEl();
  const pill = new AlertPill(el, textEl, codeEl);
  return { pill, el, textEl, codeEl };
}

const warn: ActiveAlert = { code: "LLDW", severity: "warn", text: "Lane departure left" };
const crit: ActiveAlert = { code: "FCW", severity: "critical", text: "Brake: vehicle ahead" };

// ---------------------------------------------------------------------------
// setAlerts — activation
// ---------------------------------------------------------------------------

describe("AlertPill.setAlerts — activation", () => {
  it("stays idle when only info-level alerts arrive (filtered out)", () => {
    const { pill, el } = makePill();
    // info is not in ActiveAlert's severity union, but pass an empty array to
    // confirm the idle path.
    pill.setAlerts([]);
    expect(el.hidden).toBe(false); // hidden is false by default (not yet set)
    // Tick should not change state from idle.
    pill.tick(1.0);
    expect(el.hidden).toBe(false);
  });

  it("shows the pill when a warn alert arrives", () => {
    const { pill, el, textEl, codeEl } = makePill();
    pill.setAlerts([warn]);
    expect(el.hidden).toBe(false);
    expect(el.dataset.severity).toBe("warn");
    expect(textEl.textContent).toBe("Lane departure left");
    expect(codeEl.textContent).toBe("LLDW");
  });

  it("shows the pill when a critical alert arrives", () => {
    const { pill, el } = makePill();
    pill.setAlerts([crit]);
    expect(el.dataset.severity).toBe("critical");
  });

  it("prefers critical over warn when both are present", () => {
    const { pill, el, textEl } = makePill();
    pill.setAlerts([warn, crit]);
    expect(el.dataset.severity).toBe("critical");
    expect(textEl.textContent).toBe(crit.text);
  });
});

// ---------------------------------------------------------------------------
// setAlerts — hold and clear
// ---------------------------------------------------------------------------

describe("AlertPill.setAlerts — hold and clear", () => {
  const aeb: ActiveAlert = { code: "AEB", severity: "critical", text: "Emergency braking" };

  it("clears 1.5 s after the alert list becomes empty", () => {
    const { pill, el } = makePill();
    pill.setAlerts([warn]);
    pill.setAlerts([]); // the hold starts
    pill.tick(1.4);
    expect(el.hidden).toBe(false); // still visible during the hold
    pill.tick(0.11); // total > 1.5 s
    expect(el.hidden).toBe(true);
  });

  it("uses the hold time that it gets", () => {
    const { pill, el } = makePill();
    pill.holdS = 0.5;
    pill.setAlerts([warn]);
    pill.setAlerts([]);
    pill.tick(0.51);
    expect(el.hidden).toBe(true);
  });

  it("does not start hold when already idle", () => {
    const { pill, el } = makePill();
    el.hidden = true;
    pill.setAlerts([]); // idle → calling clear from idle should do nothing
    pill.tick(1.0);
    expect(el.hidden).toBe(true); // unchanged
  });

  it("shows a higher alert at once, also during a hold", () => {
    const { pill, el } = makePill();
    pill.setAlerts([warn]);
    pill.setAlerts([]); // start hold
    pill.tick(0.1);
    pill.setAlerts([crit]);
    expect(el.dataset.severity).toBe("critical");
    pill.setAlerts([aeb, crit]);
    expect(pill.held[0].code).toBe("AEB");
    // Now after the hold without alerts it should clear
    pill.setAlerts([]);
    pill.tick(1.51);
    expect(el.hidden).toBe(true);
  });

  it("keeps the shown alert over a lower one until its hold ends", () => {
    // VisionPilot on a clip: AEB for a few frames between its FCW frames.
    const { pill, codeEl } = makePill();
    pill.setAlerts([aeb, crit]);
    pill.setAlerts([crit]);
    pill.tick(1.4);
    expect(codeEl.textContent).toBe("AEB");
    pill.setAlerts([aeb, crit]); // the AEB comes back: the hold starts anew
    pill.setAlerts([crit]);
    pill.tick(1.4);
    expect(codeEl.textContent).toBe("AEB");
    pill.tick(0.11);
    expect(codeEl.textContent).toBe("FCW"); // the FCW is still in the list
  });

  it("shows a warn FCW over a lane departure, and holds its critical level", () => {
    const caution: ActiveAlert = { code: "FCW", severity: "warn", text: "Vehicle ahead" };
    const { pill, el, codeEl } = makePill();
    pill.setAlerts([warn]);
    pill.setAlerts([warn, caution]);
    expect(codeEl.textContent).toBe("FCW");
    expect(el.dataset.severity).toBe("warn");
    pill.setAlerts([crit]);
    expect(el.dataset.severity).toBe("critical");
    pill.setAlerts([caution]); // the TTC is long again
    pill.tick(1.4);
    expect(el.dataset.severity).toBe("critical");
    pill.tick(0.11);
    expect(el.dataset.severity).toBe("warn");
  });

  it("does not show a lower alert that ended during the hold", () => {
    const { pill, el } = makePill();
    pill.setAlerts([aeb, crit, warn]);
    pill.setAlerts([crit, warn]);
    pill.tick(0.5);
    pill.setAlerts([]);
    pill.tick(1.01); // 1.51 s after the AEB, 1.01 s after the others
    expect(el.hidden).toBe(true);
    expect(pill.held).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// tick — critical pulse
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// held list and reset
// ---------------------------------------------------------------------------

describe("AlertPill.held and reset", () => {
  it("held returns active alerts while active", () => {
    const { pill } = makePill();
    pill.setAlerts([warn, crit]);
    expect(pill.held.length).toBe(2);
  });

  it("held returns the shown alert while holding", () => {
    const { pill } = makePill();
    pill.setAlerts([warn]);
    pill.setAlerts([]); // trigger hold
    pill.tick(0.1);
    expect(pill.held.length).toBe(1);
    expect(pill.held[0].code).toBe("LLDW");
  });

  it("held returns the list and the shown alert that left it", () => {
    const { pill } = makePill();
    pill.setAlerts([crit]);
    pill.setAlerts([warn]);
    expect(pill.held.map((a) => a.code)).toEqual(["LLDW", "FCW"]);
  });

  it("held returns empty after hold expires", () => {
    const { pill } = makePill();
    pill.setAlerts([warn]);
    pill.setAlerts([]);
    pill.tick(1.51);
    expect(pill.held).toEqual([]);
  });

  it("reset sets pill to idle and clears held", () => {
    const { pill, el } = makePill();
    pill.setAlerts([crit]);
    pill.reset();
    expect(pill.held).toEqual([]);
    expect(el.hidden).toBe(true);
  });
});

describe("AlertPill.tick — critical pulse", () => {
  it("critical alert pulses opacity between 0.3 and 1.0 over time", () => {
    const { pill, el } = makePill();
    pill.setAlerts([crit]);
    // At t=0 sin(0)=0, so opacity = 0.3+0.7*0.5 = 0.65
    pill.tick(0);
    const opacity0 = parseFloat(el.style.opacity);
    pill.tick(0.25); // quarter period → sin(π/2)=1 → opacity=1.0
    const opacity1 = parseFloat(el.style.opacity);
    expect(opacity1).toBeGreaterThan(opacity0);
    expect(opacity1).toBeCloseTo(1.0, 1);
  });

  it("does not pulse an AEB alert", () => {
    const { pill, el } = makePill();
    pill.setAlerts([
      { code: "AEB", severity: "critical", text: "Emergency braking", target: "lead" },
    ]);
    pill.tick(0.75); // the pulse is at its lowest here, opacity 0.3
    expect(el.style.opacity).toBe("1");
  });

  it("shows the stack AEB over the page FCW", () => {
    const { pill, textEl } = makePill();
    pill.setAlerts(
      withPageFcw(
        [{ code: "AEB", severity: "critical", text: "Emergency braking", target: "lead" }],
        true,
      ),
    );
    expect(textEl.textContent).toBe("Emergency braking");
  });

  it("keeps the pulse of a critical alert during its hold", () => {
    const { pill, el } = makePill();
    pill.setAlerts([crit]);
    pill.setAlerts([]);
    pill.tick(0.75); // the pulse is at its lowest here
    expect(parseFloat(el.style.opacity)).toBeCloseTo(0.3, 5);
  });

  it("warn alert holds opacity at 1.0 (no pulse)", () => {
    const { pill, el } = makePill();
    pill.setAlerts([warn]);
    pill.tick(0.5);
    expect(parseFloat(el.style.opacity)).toBeCloseTo(1.0, 5);
  });
});

describe("collectAlerts", () => {
  it("unions the lists of every message and drops info", () => {
    const got = collectAlerts([
      {
        type: "alerts",
        alerts: [{ code: "FCW", severity: "critical", text: "Brake", target: "lead" }],
      },
      { type: "alerts", alerts: [{ code: "SI", severity: "info", text: "standby" }] },
      { type: "alerts", alerts: [{ code: "LLDW", severity: "warn", text: "Lane" }] },
    ]);
    expect(got.map((a) => a.code)).toEqual(["FCW", "LDW"]);
    expect(got[0].target).toBe("lead");
  });

  it("treats a message without a list as empty", () => {
    expect(collectAlerts([{ type: "alerts" }])).toEqual([]);
  });

  it("shows a lane departure warning sent at info as warn LDW on its lane side", () => {
    // What VisionPilot sends.
    const msg = {
      type: "alerts",
      alerts: [
        { code: "LLDW", severity: "info", text: "Drifting left", target: "trajectory" },
        { code: "RLDW", severity: "info", text: "Drifting right", target: "trajectory" },
      ],
    };
    expect(collectAlerts([msg])).toEqual([
      { code: "LDW", severity: "warn", text: "Drifting left", target: "lane_left" },
      { code: "LDW", severity: "warn", text: "Drifting right", target: "lane_right" },
    ]);
    expect(collectAlerts([msg], false)).toEqual([]);
  });
});

describe("AlertPill.setBanner", () => {
  it("shows the banner over an active alert and returns to the alert after", () => {
    const { pill, el, textEl } = makePill();
    pill.setAlerts([crit]);
    pill.setBanner({ text: "VisionPilot lost", kind: "lost" });
    expect(el.dataset.severity).toBe("lost");
    expect(textEl.textContent).toBe("VisionPilot lost");
    pill.setAlerts([crit]); // alerts keep arriving under the banner
    expect(textEl.textContent).toBe("VisionPilot lost");
    pill.setBanner(null);
    expect(el.dataset.severity).toBe("critical");
    expect(textEl.textContent).toBe(crit.text);
  });

  it("hides the pill when the banner ends and no alert is held", () => {
    const { pill, el } = makePill();
    pill.setBanner({ text: "Emergency Stop by Safety Island", kind: "takeover" });
    expect(el.hidden).toBe(false);
    pill.setBanner(null);
    expect(el.hidden).toBe(true);
  });

  it("does not pulse, applies the banner opacity and shows no code", () => {
    const { pill, el, codeEl } = makePill();
    pill.setAlerts([crit]);
    pill.setBanner({ text: "x", kind: "takeover", opacity: 0.4 });
    pill.tick(0.25);
    expect(parseFloat(el.style.opacity)).toBeCloseTo(0.4, 5);
    expect(codeEl.textContent).toBe("");
  });

  it("pulses the Stack lost banner like a critical alert, with no alert held", () => {
    const { pill, el } = makePill();
    const lost = { text: "VisionPilot lost", kind: "lost" } as const;
    pill.setBanner(lost);
    pill.tick(0.75); // three quarters of a period → sin=-1 → opacity 0.3
    expect(parseFloat(el.style.opacity)).toBeCloseTo(0.3, 5);
    pill.setBanner(lost); // main.ts sets the banner on every frame
    pill.tick(0.25); // one full period → sin=0 → opacity 0.65
    expect(parseFloat(el.style.opacity)).toBeCloseTo(0.65, 5);
  });

  it("starts the Stack lost pulse from its first phase, like a new critical alert", () => {
    const { pill, el } = makePill();
    pill.setAlerts([crit]);
    pill.tick(0.75); // the critical pulse is at its dimmest
    pill.setBanner({ text: "VisionPilot lost", kind: "lost" });
    pill.tick(0);
    expect(parseFloat(el.style.opacity)).toBeCloseTo(0.65, 5);
  });

  it("keeps the hold timing of the alerts under a banner", () => {
    const { pill, el } = makePill();
    pill.setAlerts([warn]);
    pill.setBanner({ text: "x", kind: "lost" });
    pill.setAlerts([]);
    pill.tick(1.51);
    expect(pill.held).toEqual([]);
    expect(el.hidden).toBe(false); // the banner is still up
    pill.setBanner(null);
    expect(el.hidden).toBe(true);
  });
});

describe("SceneCut", () => {
  // One ego message every 100 ms, six page frames each. Returns the mute after each message.
  const run = (c: SceneCut, speeds: number[], t0 = 0) =>
    speeds.map((v, i) => {
      let muted = false;
      for (let k = 0; k < 6; k++) muted = c.update(t0 + i * 100, v, 1 / 60);
      return muted;
    });

  it("mutes from the cut to a standstill until 1 s after the cut back to speed", () => {
    // A clip change: black frames at speed 0, then the next clip.
    const c = new SceneCut();
    const speeds = [28.5, 28.5, 0, 0, 0, 0, ...Array(14).fill(29.5)];
    const muted = run(c, speeds);
    expect(muted.slice(0, 2)).toEqual([false, false]);
    expect(muted.slice(2, 15).every(Boolean)).toBe(true); // black frames, then 0.9 s of the clip
    expect(muted.slice(17).some(Boolean)).toBe(false);
  });

  it("does not mute a car that brakes to a stop and starts again", () => {
    const c = new SceneCut();
    const brake = Array.from({ length: 40 }, (_, i) => Math.max(0, 20 - 0.8 * i)); // -8 m/s²
    const start = Array.from({ length: 40 }, (_, i) => 0.3 * i);
    expect(run(c, [...brake, 0, 0, 0, ...start]).some(Boolean)).toBe(false);
  });

  it("does not take a gap in the ego messages for a cut", () => {
    const c = new SceneCut();
    expect(c.update(0, 0, 0)).toBe(false);
    expect(c.update(2000, 20, 0)).toBe(false); // the endpoint was away for 2 s
  });
});
