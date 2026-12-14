import * as THREE from "three";

// Brake and hazard lamps on the ego model (design section 6.5). The page works
// them out from the ego speed, the page state and the alerts, with the rules of
// a simulator that lights its car: brake lamps while the car slows or stands,
// hazard lamps for an emergency stop until the car drives off again.

const SLOPE_S = 0.5; // speed history for the deceleration
const GAP_MS = 1000; // a longer gap between ego messages starts the history anew
const BRAKE_ON_MPS2 = 1.0;
const BRAKE_OFF_MPS2 = 0.5;
const STAND_MPS = 0.1;
const SLOWED_MPS = 2.0; // less speed lost than this: the car did not react, as with a clip
const RESUME_MPS = 1.0; // faster than the slowest speed by this: the car drives again
const BLINK_HZ = 1.5;

// Brake lamps from the ego speed: on while the car slows by 1 m/s² or more, and
// while it stands. The speed is smoother than the accel_mps2 of a simulator.
export class BrakeLamp {
  private samples: { t: number; v: number }[] = [];
  private on = false;

  reset(): void {
    this.samples = [];
    this.on = false;
  }

  // One ego message. tMs is the vehicle clock. Returns true while the lamps are on.
  update(tMs: number, speedMps: number): boolean {
    const last = this.samples.at(-1);
    if (last && tMs === last.t) return this.on;
    if (last && (tMs < last.t || tMs - last.t > GAP_MS)) this.samples = [];
    this.samples.push({ t: tMs, v: speedMps });
    this.samples = this.samples.filter((s) => tMs - s.t <= SLOPE_S * 1000);
    const first = this.samples[0];
    const dt = (tMs - first.t) / 1000;
    const decel = dt > 0 ? (first.v - speedMps) / dt : 0;
    this.on = speedMps <= STAND_MPS || decel >= (this.on ? BRAKE_OFF_MPS2 : BRAKE_ON_MPS2);
    return this.on;
  }
}

// Hazard lamps: on while an emergency stop goes on (the supervisor drives, or
// the stack sends an AEB), and then until the car drives off again. A car that
// did not slow, as with a clip, ends them with the trigger.
export class HazardLamp {
  private v0: number | null = null; // speed at the start, null while off
  private vMin = 0;

  reset(): void {
    this.v0 = null;
  }

  update(trigger: boolean, speedMps: number): boolean {
    if (trigger && this.v0 === null) this.v0 = this.vMin = speedMps;
    if (this.v0 === null) return false;
    this.vMin = Math.min(this.vMin, speedMps);
    const slowed = this.v0 - this.vMin >= SLOWED_MPS;
    if (!trigger && (!slowed || speedMps >= this.vMin + RESUME_MPS)) this.v0 = null;
    return this.v0 !== null;
  }
}

const lamp = (color: number, w: number, x: number, y: number, z: number): THREE.Mesh => {
  const m = new THREE.Mesh(
    new THREE.BoxGeometry(w, 0.12, 0.06),
    new THREE.MeshBasicMaterial({ color }),
  );
  m.position.set(x, y, z);
  return m;
};

// The lamp meshes, in the ego frame of the scene: the origin is the rear axle on
// the ground and the car looks along +z. main.ts moves the group with the ego.
// It is no child of the ego mesh, because a theme change recolors that mesh.
export function createEgoLamps(): {
  group: THREE.Group;
  show: (hazard: boolean, brake: boolean, tS: number) => void;
} {
  const REAR_Z = -0.88;
  const FRONT_Z = 3.6;
  // The body is about 1.5 m wide at its ends: the 1.8 m of the model include the
  // mirrors. At the rear, the hazard lamps sit above the outer ends of the brake lamps.
  const brake = [-0.43, 0.43].map((x) => lamp(0xff2a2a, 0.46, x, 0.8, REAR_Z));
  const hazard = [
    lamp(0xffb020, 0.2, -0.56, 0.95, REAR_Z),
    lamp(0xffb020, 0.2, 0.56, 0.95, REAR_Z),
    lamp(0xffb020, 0.16, -0.55, 0.62, FRONT_Z),
    lamp(0xffb020, 0.16, 0.55, 0.62, FRONT_Z),
  ];
  const group = new THREE.Group();
  group.add(...brake, ...hazard);
  const show = (hazardOn: boolean, brakeOn: boolean, tS: number): void => {
    const lit = hazardOn && Math.floor(tS * 2 * BLINK_HZ) % 2 === 0;
    for (const m of brake) m.visible = brakeOn;
    for (const m of hazard) m.visible = lit;
  };
  show(false, false, 0);
  return { group, show };
}
