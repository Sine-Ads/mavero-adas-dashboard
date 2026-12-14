import { describe, it, expect } from "vitest";
import { ttcBarView } from "./ttcbar";

describe("ttcBarView", () => {
  it("hides without an FCW, also with a short TTC", () => {
    expect(ttcBarView(null, 3, false, false).visible).toBe(false);
    expect(ttcBarView(2.1, 3, false, false).visible).toBe(false);
  });
  it("places the marker and the warning zone on a 0 to 6 s scale during the FCW", () => {
    expect(ttcBarView(2.1, 3, true, false)).toEqual({
      visible: true,
      markFrac: 2.1 / 6,
      warnFrac: 0.5,
      label: "TTC 2.1 s",
    });
    expect(ttcBarView(2.1, 9, true, false).warnFrac).toBe(1);
    expect(ttcBarView(9, 3, true, false).markFrac).toBe(1);
  });
  it("shows the bar with no marker for an FCW without a TTC", () => {
    expect(ttcBarView(null, 3, true, false)).toEqual({
      visible: true,
      markFrac: 0,
      warnFrac: 0.5,
      label: "",
    });
  });
  it("hides during the AEB, because the TTC then gets longer", () => {
    expect(ttcBarView(1.5, 3, true, true).visible).toBe(false);
    expect(ttcBarView(null, 3, false, true).visible).toBe(false);
  });
});
