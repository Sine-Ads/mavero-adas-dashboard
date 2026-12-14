import { describe, it, expect, beforeEach } from "vitest";
import * as THREE from "three";
import { egoToScene } from "./frames";
import { meshName, ObjectManager, poseAt, retarget, type Motion, type RawObject } from "./objects";

// ---------------------------------------------------------------------------
// egoToScene — pure function
// ---------------------------------------------------------------------------

describe("egoToScene", () => {
  it("places object directly ahead when ego faces north (yaw = 0)", () => {
    // Ego at origin, yaw 0. Object 10 m ahead (x = 10, y = 0 in ego frame).
    // scene.z = map.x = 10, scene.x = map.y = 0.
    const p = egoToScene(10, 0, 0, 0, 0, 0);
    expect(p.x).toBeCloseTo(0);
    expect(p.z).toBeCloseTo(10);
    expect(p.ry).toBeCloseTo(0);
  });

  it("places object to the left when ego faces north", () => {
    // Ego at origin, yaw 0. Object 5 m to the left (x = 0, y = 5).
    // scene.x = map.y = 5, scene.z = 0.
    const p = egoToScene(0, 5, 0, 0, 0, 0);
    expect(p.x).toBeCloseTo(5);
    expect(p.z).toBeCloseTo(0);
  });

  it("rotates ego-frame offset by egoYaw = π/2 (east)", () => {
    // Ego at origin, yaw π/2. Object 10 m ahead in ego frame should appear
    // 10 m to the right in the scene (east).
    // scene.x = 0 + 10*sin(π/2) + 0 = 10
    // scene.z = 0 + 10*cos(π/2) - 0 ≈ 0
    const p = egoToScene(10, 0, 0, 0, 0, Math.PI / 2);
    expect(p.x).toBeCloseTo(10);
    expect(p.z).toBeCloseTo(0);
  });

  it("offsets from a non-zero ego scene position", () => {
    const p = egoToScene(0, 0, 0, 100, 200, 0);
    expect(p.x).toBeCloseTo(100);
    expect(p.z).toBeCloseTo(200);
  });

  it("adds egoYaw and object yaw for scene rotation", () => {
    const p = egoToScene(0, 0, Math.PI / 4, 0, 0, Math.PI / 4);
    expect(p.ry).toBeCloseTo(Math.PI / 2);
  });
});

// ---------------------------------------------------------------------------
// Object motion between messages — pure functions
// ---------------------------------------------------------------------------

describe("object motion", () => {
  // Message k arrives at arriveMs(k), and main.ts picks it up on the next
  // 60 Hz frame. Returns the drawn x at every frame for 2 s.
  function drive(xs: number[], arriveMs = (k: number) => k * 100): number[] {
    let m: Motion | null = null;
    const drawn: number[] = [];
    let k = 0;
    for (let i = 0; i < 120; i++) {
      const t = (i * 1000) / 60;
      if (k < xs.length && t >= arriveMs(k)) {
        const before = m ? poseAt(m, t).x : xs[k];
        m = retarget(m, { x: xs[k], y: 0, yaw: 0 }, t);
        expect(poseAt(m, t).x).toBeCloseTo(before, 9); // no jump at message arrival
        k++;
      }
      drawn.push(poseAt(m!, t).x);
    }
    return drawn;
  }

  it("moves a constant-speed object smoothly", () => {
    const drawn = drive([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]); // 10 m/s
    for (let i = 1; i < drawn.length; i++) {
      const step = drawn[i] - drawn[i - 1];
      expect(step).toBeGreaterThanOrEqual(0);
      expect(step).toBeLessThan(0.17); // 10 m/s is 1/6 m per frame
    }
    expect(drawn[drawn.length - 1]).toBeCloseTo(9);
  });

  it("never passes the last reported position of an object that stops", () => {
    // Every other message is 20 ms late, so some moves start mid-way.
    const drawn = drive([0, 1, 2, 3, 4, 4, 4, 4], (k) => k * 100 + (k % 2) * 20);
    expect(Math.max(...drawn)).toBeLessThanOrEqual(4);
    expect(drawn[drawn.length - 1]).toBe(4);
  });

  it("turns the short way across ±π", () => {
    const m = retarget(retarget(null, { x: 0, y: 0, yaw: 3.1 }, 0), { x: 0, y: 0, yaw: -3.1 }, 100);
    expect(Math.abs(poseAt(m, 150).yaw)).toBeCloseTo(Math.PI, 2);
  });

  it("does not stretch the move over a long message gap", () => {
    const m = retarget(retarget(null, { x: 0, y: 0, yaw: 0 }, 0), { x: 5, y: 0, yaw: 0 }, 5000);
    expect(poseAt(m, 5300).x).toBe(5);
  });
});

// ---------------------------------------------------------------------------
// ObjectManager — fade and stack-lost behaviour
// ---------------------------------------------------------------------------

function makeScene() {
  return new THREE.Scene();
}

function makeObj(id: number, lead = false): RawObject {
  return { id, class: "unknown", x: 0, y: 0, yaw: 0, length: 4, width: 2, height: 1.5, lead };
}

function forceReady(mgr: ObjectManager) {
  (mgr as unknown as { ready: boolean }).ready = true;
}

describe("ObjectManager fade", () => {
  let scene: THREE.Scene;
  let mgr: ObjectManager;

  beforeEach(() => {
    scene = makeScene();
    mgr = new ObjectManager(scene);
    forceReady(mgr);
  });

  it("starts with opacity 0 and fades in over FADE_IN_S = 0.3 s", () => {
    mgr.update([makeObj(1)], "map");
    const tracked = (mgr as unknown as { tracked: Map<number, { opacity: number }> }).tracked;

    mgr.tick(0.15, 0, 0, 0); // half of fade-in
    expect(tracked.get(1)!.opacity).toBeCloseTo(0.5, 1);

    mgr.tick(0.15, 0, 0, 0); // full fade-in
    expect(tracked.get(1)!.opacity).toBeCloseTo(1, 1);
  });

  it("fades out and removes the object after FADE_OUT_S = 0.5 s", () => {
    mgr.update([makeObj(1)], "map");
    mgr.tick(0.3, 0, 0, 0); // fully faded in

    mgr.update([], "map"); // object gone
    mgr.tick(0.25, 0, 0, 0); // half of fade-out
    const tracked = (mgr as unknown as { tracked: Map<number, { opacity: number }> }).tracked;
    expect(tracked.get(1)!.opacity).toBeCloseTo(0.5, 1);

    mgr.tick(0.25, 0, 0, 0); // full fade-out
    expect(tracked.has(1)).toBe(false);
    expect(scene.children.length).toBe(0);
  });

  it("stackLost fades objects to 15% opacity and holds them", () => {
    mgr.update([makeObj(1)], "map");
    mgr.tick(0.3, 0, 0, 0); // fully faded in

    mgr.stackLost();
    mgr.tick(0.5, 0, 0, 0); // enough time to reach 15%

    const tracked = (mgr as unknown as { tracked: Map<number, { opacity: number }> }).tracked;
    expect(tracked.get(1)!.opacity).toBeCloseTo(0.15, 2);

    mgr.tick(1.0, 0, 0, 0); // further ticks must not go below 15%
    expect(tracked.get(1)!.opacity).toBeCloseTo(0.15, 2);
    expect(tracked.has(1)).toBe(true); // object stays in scene
  });

  it("setLeadAlert(false) hides ring on former lead when lead flag moves to another id", () => {
    mgr.update([makeObj(1, true), makeObj(2, false)], "map");
    mgr.tick(0.3, 0, 0, 0);
    mgr.setLeadAlert(true); // id 1 gets a ring
    const tracked = (mgr as unknown as { tracked: Map<number, { ring: THREE.Mesh | null }> })
      .tracked;
    expect(tracked.get(1)!.ring?.visible).toBe(true);

    // Lead flag moves: id 1 is no longer lead.
    mgr.update([makeObj(1, false), makeObj(2, true)], "map");
    mgr.tick(0, 0, 0, 0);
    mgr.setLeadAlert(true); // id 2 should get ring, id 1's ring should be hidden
    expect(tracked.get(1)!.ring?.visible).toBe(false);
    expect(tracked.get(2)!.ring?.visible).toBe(true);
  });

  it("draws the lead alert ring as a flat 0.15 m wide circle on the ground", () => {
    mgr.update([{ ...makeObj(1, true), x: 10, y: 2 }], "map"); // scene x = 2, z = 10
    mgr.tick(0.3, 0, 0, 0);
    mgr.setLeadAlert(true);
    mgr.tick(0, 0, 0, 0);
    const ring = (
      mgr as unknown as { tracked: Map<number, { ring: THREE.Mesh | null }> }
    ).tracked.get(1)!.ring!;
    const { innerRadius, outerRadius } = (ring.geometry as THREE.RingGeometry).parameters;
    expect(outerRadius - innerRadius).toBeCloseTo(0.15);
    expect((innerRadius + outerRadius) / 2).toBeCloseTo(3); // 0.75 × max(length 4, width 2)

    // In world space: a circle around the car, not stretched by its size, on the ground.
    scene.updateMatrixWorld();
    const box = new THREE.Box3().setFromObject(ring);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    expect(size.x).toBeCloseTo(2 * outerRadius, 1);
    expect(size.z).toBeCloseTo(2 * outerRadius, 1);
    expect(size.y).toBeCloseTo(0);
    expect(center.x).toBeCloseTo(2);
    expect(center.z).toBeCloseTo(10);
    expect(center.y).toBeLessThan(0.1);
  });

  it("leadLabelPoint is 0.5 m above the live lead's roof, null once the stack is lost", () => {
    // Map (30, 2) is scene (x=2, z=30); makeObj height is 1.5 m.
    mgr.update([{ ...makeObj(1, true), x: 30, y: 2 }], "map");
    mgr.tick(0, 0, 0, 0);
    const p = mgr.leadLabelPoint()!;
    expect([p.x, p.y, p.z]).toEqual([2, 2, 30]);
    mgr.stackLost();
    expect(mgr.leadLabelPoint()).toBeNull();
  });

  it("leadDistM prefers distance_m from the stack", () => {
    mgr.update([{ ...makeObj(1, true), x: 32.1, y: 3, distance_m: 29.8 }], "ego");
    expect(mgr.leadDistM(0, 0)).toBeCloseTo(29.8);
  });

  it("leadDistM measures map-frame leads from ego, not from the map origin", () => {
    // Ego at map (1200, -40) is scene (x=-40, z=1200). Lead 30 m ahead at map (1230, -40).
    mgr.update([{ ...makeObj(1, true), x: 1230, y: -40 }], "map");
    expect(mgr.leadDistM(-40, 1200)).toBeCloseTo(30);
  });

  it("leadDistM is null without a lead and after stackLost", () => {
    mgr.update([makeObj(1, false)], "ego");
    expect(mgr.leadDistM(0, 0)).toBeNull();
    mgr.update([{ ...makeObj(1, true), x: 20 }], "ego");
    expect(mgr.leadDistM(0, 0)).toBeCloseTo(20);
    mgr.stackLost();
    expect(mgr.leadDistM(0, 0)).toBeNull();
  });

  it("unfreezes and resumes normal tracking when object reappears after stackLost", () => {
    mgr.update([makeObj(1)], "map");
    mgr.tick(0.3, 0, 0, 0);
    mgr.stackLost();
    mgr.tick(0.5, 0, 0, 0);

    // Stack reconnects and sends the object again.
    mgr.update([makeObj(1)], "map");
    mgr.tick(0.3, 0, 0, 0);

    const tracked = (mgr as unknown as { tracked: Map<number, { opacity: number }> }).tracked;
    expect(tracked.get(1)!.opacity).toBeCloseTo(1, 1);
  });
});

// ---------------------------------------------------------------------------
// meshName — the class picks the mesh, and an object without a class is a sedan
// ---------------------------------------------------------------------------

describe("meshName", () => {
  it("keeps the kind that the stack sends", () => {
    for (const cls of ["truck", "bus", "trailer", "pedestrian", "cyclist", "bicycle"]) {
      expect(meshName(cls, 1.5, 4.5)).toBe(cls);
    }
  });

  it("picks the suv for a tall car, as the rviz plugin does", () => {
    expect(meshName("car", 1.5, 4.5)).toBe("car");
    expect(meshName("car", 1.8, 4.6)).toBe("suv");
  });

  // A camera stack such as VisionPilot cannot tell the kind of a vehicle.
  it("draws an object without a class as the sedan, also when it is tall", () => {
    expect(meshName(undefined, 1.5, 4.5)).toBe("car");
    expect(meshName("", 3.2, 10)).toBe("car");
  });

  it("leaves an unknown kind to the box", () => {
    expect(meshName("unknown", 1.5, 4.5)).toBe("unknown");
  });
});
