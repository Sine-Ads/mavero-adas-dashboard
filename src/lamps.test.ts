import { describe, it, expect } from "vitest";
import { BrakeLamp, HazardLamp } from "./lamps";

// One ego message every 100 ms. Returns the lamp after each message.
const brake = (speeds: number[], b = new BrakeLamp()) => speeds.map((v, i) => b.update(i * 100, v));
const n = <T>(k: number, g: (i: number) => T) => Array.from({ length: k }, (_, i) => g(i));

describe("BrakeLamp", () => {
  it("is on while the car slows by 1 m/s² or more", () => {
    const on = brake([...n(10, () => 20), ...n(20, (i) => 20 - 0.3 * i)]); // -3 m/s²
    expect(on.slice(0, 10).some(Boolean)).toBe(false);
    expect(on.slice(12).every(Boolean)).toBe(true);
  });

  it("stays off for the small speed changes of a cruise", () => {
    // The digital twin at 20 m/s: the speed slope stays within 1 m/s² most of the time.
    expect(brake(n(100, (i) => 20 + 0.03 * Math.sin(i))).some(Boolean)).toBe(false);
    expect(brake(n(50, (i) => 20 - 0.05 * i)).some(Boolean)).toBe(false); // -0.5 m/s²
  });

  it("goes off below 0.5 m/s², and is on while the car stands", () => {
    const slow = n(15, (i) => 10 - 0.2 * i); // -2 m/s², down to 7.2 m/s
    const on = brake([...slow, ...n(15, () => 7.2), ...n(5, () => 0)]);
    expect(on[14]).toBe(true);
    expect(on[29]).toBe(false);
    expect(on.at(-1)).toBe(true);
  });

  it("starts anew after a gap in the ego messages", () => {
    const b = new BrakeLamp();
    b.update(0, 20);
    expect(b.update(5000, 10)).toBe(false); // 5 s later: no slope from that
  });
});

describe("HazardLamp", () => {
  // Each frame: [trigger, speed]. Returns the lamp after each frame.
  const run = (frames: [boolean, number][], h = new HazardLamp()) =>
    frames.map(([t, v]) => h.update(t, v));

  it("stays on through the stop, until the car drives off", () => {
    // The digital twin: 0.7 s of AEB at 17 m/s, the car slows, creeps and stands.
    const aeb = n(7, (i): [boolean, number] => [true, 17 - 0.5 * i]);
    const slows = n(30, (i): [boolean, number] => [false, Math.max(0, 13.5 - 0.45 * i)]);
    const stands = n(20, (): [boolean, number] => [false, 0]);
    const drivesOff = n(10, (i): [boolean, number] => [false, 0.3 * i]);
    const on = run([...aeb, ...slows, ...stands, ...drivesOff]);
    expect(on.slice(0, 57).every(Boolean)).toBe(true);
    expect(on.at(-1)).toBe(false); // 2.7 m/s: more than 1 m/s over the slowest speed
  });

  it("stays on while the supervisor holds the stopped car", () => {
    const h = new HazardLamp();
    run(
      n(40, (i): [boolean, number] => [true, Math.max(0, 12 - 0.4 * i)]),
      h,
    );
    expect(h.update(true, 0)).toBe(true);
    expect(h.update(false, 0)).toBe(true); // the stack has the car again, and it still stands
    expect(h.update(false, 1.5)).toBe(false);
  });

  it("ends with the trigger when the car did not slow, as with a clip", () => {
    const on = run([
      [true, 29],
      [true, 29],
      [false, 29],
    ]);
    expect(on).toEqual([true, true, false]);
  });
});
