import { describe, expect, it } from "vitest";
import { loadConfig, type Config } from "./config";

const file: Config = {
  endpoints: { stack: "ws://board:8090/stack", world: "ws://host:8091/world" },
  camera_url: "http://board:8080/",
  units: "mph",
  theme: "dark",
  fcw_ttc_s: 3,
  camera: {
    chase: { pitch_deg: 25, distance_m: 18, lookahead_m: 12 },
    high: { pitch_deg: 50, distance_m: 60, lookahead_m: 30 },
  },
};

describe("loadConfig", () => {
  it("returns the file configuration when the query is empty", () => {
    expect(loadConfig(new URLSearchParams(""), file)).toEqual(file);
  });

  it("replaces endpoints given in the query and keeps the others", () => {
    const q = new URLSearchParams("stack=ws://10.0.0.2:9000/s");
    const c = loadConfig(q, file);
    expect(c.endpoints).toEqual({ stack: "ws://10.0.0.2:9000/s", world: "ws://host:8091/world" });
  });

  it("overrides scalar keys from the query", () => {
    const q = new URLSearchParams("units=km/h&theme=light&camera_url=http://x/");
    const c = loadConfig(q, file);
    expect(c.units).toBe("km/h");
    expect(c.theme).toBe("light");
    expect(c.camera_url).toBe("http://x/");
  });

  it("takes ldw=0 and ldw=1 from the query and drops other values", () => {
    expect(loadConfig(new URLSearchParams(""), file).ldw).toBeUndefined();
    expect(loadConfig(new URLSearchParams("ldw=0"), file).ldw).toBe(false);
    expect(loadConfig(new URLSearchParams("ldw=1"), { ...file, ldw: false }).ldw).toBe(true);
    expect(loadConfig(new URLSearchParams("ldw=off"), file).ldw).toBeUndefined();
  });

  it("drops a scalar override whose value the type does not allow", () => {
    const q = new URLSearchParams("units=furlongs&theme=light");
    const c = loadConfig(q, file);
    expect(c.units).toBe("mph");
    expect(c.theme).toBe("light");
  });

  it("overrides the FCW threshold from the query", () => {
    const c = loadConfig(new URLSearchParams("fcw_ttc_s=2.5"), file);
    expect(c.fcw_ttc_s).toBe(2.5);
  });

  it("overrides the alert hold from the query, and drops a value that is not positive", () => {
    expect(loadConfig(new URLSearchParams("alert_hold_s=0.5"), file).alert_hold_s).toBe(0.5);
    expect(loadConfig(new URLSearchParams("alert_hold_s=0"), file)).toEqual(file);
  });

  it("drops an FCW threshold that is empty, non-numeric, infinite, zero, or negative", () => {
    expect(loadConfig(new URLSearchParams("fcw_ttc_s="), file)).toEqual(file);
    expect(loadConfig(new URLSearchParams("fcw_ttc_s=not-a-number"), file)).toEqual(file);
    expect(loadConfig(new URLSearchParams("fcw_ttc_s=Infinity"), file)).toEqual(file);
    expect(loadConfig(new URLSearchParams("fcw_ttc_s=0"), file)).toEqual(file);
    expect(loadConfig(new URLSearchParams("fcw_ttc_s=-1"), file)).toEqual(file);
  });

  it("overrides a camera preset value", () => {
    const q = new URLSearchParams("camera.chase.pitch_deg=30&camera.high.distance_m=80");
    const c = loadConfig(q, file);
    expect(c.camera.chase).toEqual({ pitch_deg: 30, distance_m: 18, lookahead_m: 12 });
    expect(c.camera.high.distance_m).toBe(80);
    expect(file.camera.chase.pitch_deg).toBe(25); // the file configuration is untouched
  });

  it("drops a camera preset value that is not a number", () => {
    const q = new URLSearchParams("camera.chase.pitch_deg=steep&camera.chase.distance_m=");
    expect(loadConfig(q, file)).toEqual(file);
  });

  it("ignores unknown query keys", () => {
    const c = loadConfig(new URLSearchParams("foo=bar"), file);
    expect(c).toEqual(file);
  });

  it("sets the device text of the status line by role, also to nothing", () => {
    const c = loadConfig(new URLSearchParams("device.stack=HPC&device.supervisor="), file);
    expect(c.device).toEqual({ stack: "HPC", supervisor: "" });
    expect(loadConfig(new URLSearchParams(""), file).device).toBeUndefined();
  });
});
