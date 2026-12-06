import { describe, expect, it } from 'vitest';
import { Simulator } from '../src/physics/Simulator';
import { NINEBALL_SPEC, SNOOKER_SPEC, GRAVITY } from '../src/physics/specs';

function run(sim: Simulator, max = 30) {
  let t = 0;
  while (!sim.settled && t < max) {
    sim.advance(1 / 120);
    t += 1 / 120;
  }
  return t;
}

function rollingBall(sim: Simulator, id: number, x: number, z: number, vx: number, vz: number) {
  sim.place(id, x, z);
  const b = sim.balls[id];
  const R = sim.spec.R;
  b.vx = vx;
  b.vz = vz;
  b.wx = vz / R;
  b.wz = -vx / R;
  b.moving = true;
}

describe('cloth friction', () => {
  it('rolling ball stops after v²/(2 μr g)', () => {
    const sim = new Simulator(SNOOKER_SPEC);
    sim.createBalls(1);
    rollingBall(sim, 0, -1.5, 0, 0.5, 0);
    run(sim);
    const expected = (0.5 * 0.5) / (2 * SNOOKER_SPEC.muR * GRAVITY);
    expect(sim.balls[0].x + 1.5).toBeCloseTo(expected, 1);
  });

  it('centre-ball hit slides then rolls at 5/7 speed', () => {
    const sim = new Simulator(NINEBALL_SPEC);
    sim.createBalls(1);
    sim.place(0, -1.0, 0);
    const r = sim.strike({ dirX: 1, dirZ: 0, cueSpeed: 2, side: 0, height: 0, elevation: 0 });
    // advance until rolling
    const v0 = r.speed;
    sim.advance(0.6);
    const b = sim.balls[0];
    const slip = Math.abs(b.vx + sim.spec.R * b.wz);
    expect(slip).toBeLessThan(1e-3);
    // speed after sliding phase ≈ 5/7 v0 minus a little rolling resistance
    expect(b.vx / v0).toBeGreaterThan(0.66);
    expect(b.vx / v0).toBeLessThan(0.72);
  });
});

describe('ball-ball', () => {
  it('stun shot: sliding cue ball stops dead on a full hit', () => {
    const sim = new Simulator(SNOOKER_SPEC);
    sim.createBalls(2);
    const R = sim.spec.R;
    sim.place(0, 0, 0);
    sim.place(1, 0.2, 0);
    sim.strike({ dirX: 1, dirZ: 0, cueSpeed: 2.5, side: 0, height: -0.05, elevation: 0 });
    sim.advance(0.5);
    expect(Math.abs(sim.balls[0].x - (0.2 - 2 * R))).toBeLessThan(0.05);
    expect(sim.balls[1].x).toBeGreaterThan(1.0);
    expect(Math.abs(sim.balls[0].vx)).toBeLessThan(0.05);
  });

  it('30° rule: rolling cue ball deflects ~34° after a half-ball hit', () => {
    const sim = new Simulator(NINEBALL_SPEC);
    sim.createBalls(2);
    const R = sim.spec.R;
    // object ball offset by R from the cue ball line → half-ball hit
    sim.place(1, 0, R);
    rollingBall(sim, 0, -0.5, 0, 1.5, 0);
    // track the cue-ball direction after it has re-rolled
    let t = 0;
    while (t < 1.2) {
      sim.advance(1 / 240);
      t += 1 / 240;
    }
    const b = sim.balls[0];
    const ang = (Math.atan2(-b.vz, b.vx) * 180) / Math.PI;
    expect(Math.abs(ang)).toBeGreaterThan(30);
    expect(Math.abs(ang)).toBeLessThan(37);
  });

  it('cut-induced throw pushes the object ball a few degrees off the line of centres', () => {
    const sim = new Simulator(NINEBALL_SPEC);
    sim.createBalls(2);
    const R = sim.spec.R;
    sim.place(1, 0, R); // half ball: line of centres at 30°
    sim.place(0, -0.15, 0);
    sim.strike({ dirX: 1, dirZ: 0, cueSpeed: 1.2, side: 0, height: -0.3, elevation: 0 });
    sim.advance(0.15);
    const ob = sim.balls[1];
    const ang = (Math.atan2(ob.vz, ob.vx) * 180) / Math.PI;
    const throwDeg = 30 - ang;
    expect(throwDeg).toBeGreaterThan(1);
    expect(throwDeg).toBeLessThan(6);
  });

  it('no tunnelling through a ball at break speed', () => {
    const sim = new Simulator(NINEBALL_SPEC);
    sim.createBalls(2);
    sim.place(0, -1, 0);
    sim.place(1, 0, 0);
    sim.strike({ dirX: 1, dirZ: 0, cueSpeed: 9.5, side: 0, height: 0, elevation: 0 });
    sim.advance(0.08);
    expect(sim.events.some((e) => e.type === 'ball')).toBe(true);
  });
});

describe('cushions and pockets', () => {
  it('perpendicular rebound loses energy realistically', () => {
    const sim = new Simulator(SNOOKER_SPEC);
    sim.createBalls(1);
    rollingBall(sim, 0, 0.6, 0.5, 0, 1.0);
    let t = 0;
    let before = 0;
    while (t < 2) {
      const vz = sim.balls[0].vz;
      sim.advance(1 / 480);
      t += 1 / 480;
      if (vz > 0 && sim.balls[0].vz < 0) {
        before = vz;
        break;
      }
    }
    const after = -sim.balls[0].vz;
    const ratio = after / before;
    expect(ratio).toBeGreaterThan(0.55);
    expect(ratio).toBeLessThan(0.95);
  });

  it('a straight ball into the corner pocket drops; one at the jaw does not', () => {
    for (const [offset, shouldPot] of [
      [0, true],
      [0.05, false],
    ] as const) {
      const sim = new Simulator(SNOOKER_SPEC);
      sim.createBalls(1);
      const p = sim.table.pockets[5];
      const sx = p.mx - p.ax * 0.8 + -p.az * offset;
      const sz = p.mz - p.az * 0.8 + p.ax * offset;
      rollingBall(sim, 0, sx, sz, p.ax * 1.0, p.az * 1.0);
      run(sim, 10);
      expect(sim.balls[0].state === 'pocketed').toBe(shouldPot);
    }
  });

  it('snooker break spreads the pack and settles', () => {
    const sim = new Simulator(SNOOKER_SPEC);
    sim.createBalls(16);
    const R = sim.spec.R;
    const apex = sim.table.HL / 2 + 2 * R + 0.001;
    let id = 1;
    for (let row = 0; row < 5; row++) {
      for (let k = 0; k <= row; k++) {
        sim.place(id++, apex + row * Math.sqrt(3) * (R + 0.00005), (k - row / 2) * (2 * R + 0.0001));
      }
    }
    sim.place(0, -sim.table.HL + 0.737, 0.15);
    const dx = apex - sim.balls[0].x;
    const dz = 0.03 - 0.15;
    const l = Math.hypot(dx, dz);
    sim.strike({ dirX: dx / l, dirZ: dz / l, cueSpeed: 5, side: 0.2, height: 0.1, elevation: 0.05 });
    const t = run(sim, 40);
    expect(t).toBeLessThan(40);
    for (const b of sim.balls) {
      if (b.state !== 'table') continue;
      expect(Math.abs(b.x)).toBeLessThan(sim.table.HL);
      expect(Math.abs(b.z)).toBeLessThan(sim.table.HW);
    }
  });
});

describe('cue strike', () => {
  it('an elevated centre-ball hit imparts no spin', () => {
    const sim = new Simulator(SNOOKER_SPEC);
    sim.createBalls(1);
    sim.place(0, 0, 0);
    const r = sim.strike({ dirX: 1, dirZ: 0, cueSpeed: 2, side: 0, height: 0, elevation: (10 * Math.PI) / 180 });
    expect(Math.hypot(r.wx, r.wy, r.wz)).toBeLessThan(1e-9);
  });

  it('side spin squirts the cue ball the opposite way by a few degrees', () => {
    const sim = new Simulator(NINEBALL_SPEC);
    sim.createBalls(1);
    sim.place(0, 0, 0);
    const r = sim.strike({ dirX: 1, dirZ: 0, cueSpeed: 2, side: 0.5, height: 0, elevation: 0 });
    // right english → ball deflects to the left (−z is left when facing +x)
    expect(r.squirtDeg).toBeLessThan(-1.5);
    expect(r.squirtDeg).toBeGreaterThan(-4.5);
    expect(r.vz).toBeLessThan(0);
  });

  it('elevated cue with side spin swerves (masse curve)', () => {
    const sim = new Simulator(NINEBALL_SPEC);
    sim.createBalls(1);
    sim.place(0, -1.0, 0);
    const r = sim.strike({ dirX: 1, dirZ: 0, cueSpeed: 1.5, side: 0.4, height: 0, elevation: (25 * Math.PI) / 180 });
    const launch = Math.atan2(r.vz, r.vx);
    sim.advance(0.8);
    const b = sim.balls[0];
    const now = Math.atan2(b.vz, b.vx);
    // the path bends back toward the side of english
    expect(now - launch).toBeGreaterThan(0.02);
  });
});
