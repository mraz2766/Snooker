import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { Simulator, type SimEvent } from '../src/physics/Simulator';
import { EIGHTBALL_SPEC, SNOOKER_SPEC } from '../src/physics/specs';
import { predictShot } from '../src/physics/predict';
import { packSim, runRequest } from '../src/physics/predictWire';
import { classifyPot, fitDistance, isBankContact } from '../src/game/shotRules';
import { CameraRig, type CameraContext } from '../src/game/CameraRig';
import { ReplayPlayer, type ShotRecording } from '../src/game/ShotTracker';
import { captureTable, restoreTable } from '../src/game/Practice';
import { EightBallRules } from '../src/rules/eightball';
import { SnookerRules } from '../src/rules/snooker';
import type { State } from '../src/game/types';

const snooker = () => new Simulator(SNOOKER_SPEC);

describe('bank-shot rule', () => {
  const sim = snooker();
  const { HL, HW, pockets } = sim.table;
  const R = SNOOKER_SPEC.R;

  it('a contact in a pocket mouth is never a bank', () => {
    for (const pk of pockets) expect(isBankContact(sim.table, R, pk.mx, pk.mz)).toBe(false);
  });

  it('a cross-table bank off the far side cushion counts', () => {
    // off the +z side cushion, halfway up, into the opposite middle pocket
    expect(isBankContact(sim.table, R, HL * 0.5, HW, 2)).toBe(true);
    // off the top cushion into a bottom corner
    expect(isBankContact(sim.table, R, HL, 0.1, 0)).toBe(true);
  });

  it('running along the rail the pocket lies on is not a bank', () => {
    // along the -z side cushion into the -z top corner (pocket 4)
    expect(isBankContact(sim.table, R, HL * 0.5, -HW, 4)).toBe(false);
    // off the top cushion into a top corner
    expect(isBankContact(sim.table, R, HL, 0.2, 5)).toBe(false);
  });

  it('a contact close to the pocket it drops in is a jaw rattle, not a bank', () => {
    const pk = pockets[5];
    expect(isBankContact(sim.table, R, pk.mx - 0.15, HW, 5)).toBe(false);
  });
});

describe('pot call-outs', () => {
  const sim = snooker();
  const base = { table: sim.table, R: SNOOKER_SPEC.R, playL: SNOOKER_SPEC.playL, id: 3, pocket: 0, potsThisShot: 1, firstHit: 3, cushions: [], start: { x: -sim.table.HL + 0.3, z: -0.2 } };
  it('two balls in one shot', () => expect(classifyPot({ ...base, potsThisShot: 2 })).toBe('multi'));
  it('a combination', () => expect(classifyPot({ ...base, firstHit: 5 })).toBe('combo'));
  it('a bank', () => expect(classifyPot({ ...base, cushions: [{ x: sim.table.HL, z: 0.1 }] })).toBe('bank'));
  it('a rail-run is not a bank', () => expect(classifyPot({ ...base, cushions: [{ x: -sim.table.HL * 0.5, z: -sim.table.HW }] })).toBe(null));
  it('a long pot', () => expect(classifyPot({ ...base, start: { x: sim.table.HL * 0.4, z: 0.5 } })).toBe('long'));
  it('a plain pot', () => expect(classifyPot(base)).toBe(null));
});

describe('shot framing', () => {
  it('fits every point on screen', () => {
    const pts = [
      { x: -1.5, z: -0.7 },
      { x: 1.6, z: 0.8 },
      { x: 0.2, z: -0.3 },
    ];
    const pitch = (48 * Math.PI) / 180;
    const fx = Math.cos(0.4);
    const fz = Math.sin(0.4);
    const f = fitDistance(pts, fx, fz, pitch, 0.82, 40, 16 / 9);
    const cam = new THREE.PerspectiveCamera(40, 16 / 9, 0.01, 80);
    cam.position.set(f.cx - fx * f.dist * Math.cos(pitch), f.dist * Math.sin(pitch), f.cz - fz * f.dist * Math.cos(pitch));
    cam.lookAt(f.cx, 0, f.cz);
    cam.updateMatrixWorld();
    for (const p of pts) {
      const v = new THREE.Vector3(p.x, 0, p.z).project(cam);
      expect(Math.abs(v.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(v.y)).toBeLessThanOrEqual(1);
    }
  });

  it('is always finite, even with no points or bad points', () => {
    expect(fitDistance([], 1, 0, 0.7, 0.8, 40, 1.5)).toEqual({ cx: 0, cz: 0, dist: 3 });
    const f = fitDistance([{ x: NaN, z: 0 }, { x: 0.2, z: Infinity }, { x: 0.5, z: 0.3 }], 1, 0, 0.7, 0.8, 40, 1.5);
    expect(Number.isFinite(f.cx) && Number.isFinite(f.cz) && Number.isFinite(f.dist)).toBe(true);
  });
});

describe('camera safety', () => {
  const states: State[] = ['menu', 'placing', 'aim', 'charge', 'stroke', 'running', 'frameover', 'replay', 'arrange'];
  const ctx = (state: State, over: Partial<CameraContext> = {}): CameraContext => ({
    state,
    topView: false,
    overlayVisible: false,
    R: 0.026,
    cue: { x: -1, y: 0.026, z: 0, onTable: true },
    yaw: 0.3,
    pitch: 0.2,
    dist: 1,
    distRange: [0.5, 2.6],
    elevMin: 0,
    tableOuter: { x: 2, z: 1.1 },
    placeX: -1.1,
    slowFocus: null,
    guideFocus: null,
    ...over,
  });
  const finite = (v: THREE.Vector3) => Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);

  it('never produces a NaN camera, whatever it is fed', () => {
    const bad: Partial<CameraContext>[] = [
      {},
      { cue: { x: NaN, y: NaN, z: NaN, onTable: true } },
      { yaw: NaN },
      { dist: NaN, pitch: NaN },
      { guideFocus: { kind: 'bank', pts: [] } },
      { guideFocus: { kind: 'bank', pts: [{ x: NaN, z: 0 }] } },
      { guideFocus: { kind: 'combo', pts: [{ x: 1e9, z: -1e9 }] } },
      { slowFocus: { x: NaN, z: NaN } },
      { replay: { t: NaN, focus: { x: NaN, z: 1 } } },
      { topView: true },
    ];
    for (const s of states) {
      for (const b of bad) {
        const cam = new THREE.PerspectiveCamera(40, 1.6, 0.01, 80);
        const rig = new CameraRig(cam);
        rig.syncProjection();
        for (let i = 0; i < 30; i++) rig.update(i === 3 ? NaN : 1 / 60, ctx(s, b));
        expect(finite(cam.position), `${s} ${JSON.stringify(b)}`).toBe(true);
        expect(finite(rig.camTarget)).toBe(true);
        // and it recovers once the input is sane again
        for (let i = 0; i < 5; i++) rig.update(1 / 60, ctx(s));
        expect(finite(cam.position)).toBe(true);
      }
    }
  });

  it('a shot frame from a real prediction is finite', () => {
    const sim = snooker();
    new SnookerRules().newFrame(sim);
    const cam = new THREE.PerspectiveCamera(40, 1.6, 0.01, 80);
    const rig = new CameraRig(cam);
    const params = { dirX: 1, dirZ: 0, cueSpeed: 3, side: 0, height: 0, elevation: 0.05 };
    rig.frameShot(predictShot(sim, params, 8), sim.table, SNOOKER_SPEC.R, 1, 0);
    const f = rig.shotFrame!;
    expect(f).not.toBeNull();
    expect([f.cx, f.cz, f.dist, f.pitch].every(Number.isFinite)).toBe(true);
  });
});

describe('replay playback', () => {
  const frame = (x: number, state = 0) => {
    const a = new Float32Array(16);
    a.set([x, 0.03, 0, 0, 0, 0, 1, 0, 1, 0.03, 0, 0, 0, 0, 1, state]);
    return a;
  };
  const rec: ShotRecording = {
    times: [0, 0.5, 1, 1.5, 2],
    frames: [frame(0), frame(0.5), frame(1), frame(1.5, 1), frame(1.5, 2)],
    events: [
      { type: 'strike', t: 0, id: 0, speed: 3 },
      { type: 'pocket', t: 1.5, id: 1, pocket: 5, speed: 1 } as SimEvent,
    ],
    fx: 1,
    fz: 0,
    frame: null,
  };

  it('plays to the end, interpolating positions and delivering each event once', () => {
    const p = new ReplayPlayer(rec);
    const seen: string[] = [];
    let lastX = -1;
    let n = 0;
    while (!p.done && n++ < 10000) {
      const { snap, events } = p.step(1 / 60);
      for (const e of events) seen.push(e.type);
      expect(snap[0]).toBeGreaterThanOrEqual(lastX - 1e-6);
      lastX = snap[0];
      // quaternion stays unit length
      expect(Math.hypot(snap[3], snap[4], snap[5], snap[6])).toBeCloseTo(1, 5);
    }
    expect(p.progress).toBe(1);
    expect(seen).toEqual(['strike', 'pocket']);
  });

  it('slows down around a pot', () => {
    const p = new ReplayPlayer(rec);
    expect(p.rate(0.2)).toBe(1);
    expect(p.rate(1.4)).toBeLessThan(0.5);
  });
});

describe('prediction worker wire format', () => {
  it('gives the same prediction as running it in place', () => {
    const sim = snooker();
    new SnookerRules().newFrame(sim);
    const params = { dirX: Math.cos(0.05), dirZ: Math.sin(0.05), cueSpeed: 4, side: 0.1, height: -0.2, elevation: 0.06 };
    const direct = predictShot(sim, params, 8);
    const wired = runRequest({ id: 1, mode: 'snooker', ...packSim(sim), params, maxTime: 8 });
    expect(wired.firstHit).toBe(direct.firstHit);
    expect(wired.paths.length).toBe(direct.paths.size);
    const a = direct.paths.get(0)!;
    const b = new Map(wired.paths).get(0)!;
    expect(b.pts.length).toBe(a.pts.length);
    expect(b.pts[b.pts.length - 2]).toBeCloseTo(a.pts[a.pts.length - 2], 9);
  });
});

describe('jump shots', () => {
  const R = SNOOKER_SPEC.R;
  const lone = () => {
    const sim = snooker();
    sim.createBalls(1);
    sim.place(0, -0.5, 0);
    return sim;
  };

  it('a steep, firm stroke lifts the cue ball off the cloth and it lands again', () => {
    const sim = lone();
    sim.strike({ dirX: 1, dirZ: 0, cueSpeed: 4, side: 0, height: 0, elevation: (40 * Math.PI) / 180 });
    let peak = 0;
    for (let i = 0; i < 20000 && !sim.settled; i++) {
      sim.advance(1 / 240);
      peak = Math.max(peak, sim.balls[0].y);
    }
    expect(peak).toBeGreaterThan(R + 0.01);
    // a hop, not a flight across the room
    expect(peak).toBeLessThan(R + 0.12);
    expect(sim.balls[0].y).toBeCloseTo(R, 6);
    expect(sim.settled).toBe(true);
  });

  it('a level stroke never leaves the cloth', () => {
    const sim = lone();
    sim.strike({ dirX: 1, dirZ: 0, cueSpeed: 6, side: 0, height: 0, elevation: (3 * Math.PI) / 180 });
    for (let i = 0; i < 500; i++) {
      sim.advance(1 / 240);
      expect(sim.balls[0].y).toBe(R);
    }
  });

  it('a jumping cue ball clears a ball in its path', () => {
    const sim = snooker();
    sim.createBalls(2);
    sim.place(0, -0.5, 0);
    sim.place(1, -0.5 + 0.18, 0);
    sim.strike({ dirX: 1, dirZ: 0, cueSpeed: 4, side: 0, height: 0, elevation: (45 * Math.PI) / 180 });
    // 0.3 s: the flight and landing, before any cushion could bring it back
    for (let i = 0; i < 72; i++) sim.advance(1 / 240);
    // the obstacle was jumped, not hit
    expect(sim.events.some((e) => e.type === 'ball')).toBe(false);
    expect(sim.balls[0].x).toBeGreaterThan(sim.balls[1].x);
  });
});

describe('Chinese 8-ball called pocket', () => {
  const onEight = () => {
    const sim = new Simulator(EIGHTBALL_SPEC);
    const rules = new EightBallRules();
    rules.newFrame(sim);
    rules.breakShot = false;
    rules.groups = ['solid', 'stripe'];
    for (const id of [1, 2, 3, 4, 5, 6, 7]) sim.balls[id].state = 'pocketed';
    rules.sync(sim);
    sim.balls[8].state = 'pocketed';
    return { sim, rules };
  };
  const potIn = (pocket: number): SimEvent[] => [{ type: 'pocket', t: 1, id: 8, pocket, speed: 1 }];
  const sum = (events: SimEvent[]) => ({ events, firstHit: 8, potted: [8], cuePotted: false, cushionAfterContact: true });

  it('the shooter must call; the 8 in the called pocket wins', () => {
    const { sim, rules } = onEight();
    expect(rules.onEight()).toBe(true);
    rules.called = 5;
    const o = rules.evaluate(sim, sum(potIn(5)));
    expect(o.frameOver && o.winner === 0 && !o.foul).toBe(true);
  });

  it('the 8 in another pocket loses', () => {
    const { sim, rules } = onEight();
    rules.called = 5;
    const o = rules.evaluate(sim, sum(potIn(4)));
    expect(o.frameOver).toBe(true);
    expect(o.winner).toBe(1);
  });

  it('the call is cleared after every shot', () => {
    const { sim, rules } = onEight();
    rules.called = 2;
    sim.balls[8].state = 'table';
    rules.evaluate(sim, { events: [], firstHit: 8, potted: [], cuePotted: false, cushionAfterContact: true });
    expect(rules.called).toBe(-1);
  });
});

describe('practice positions', () => {
  it('capture → change → restore brings back balls and score', () => {
    const sim = snooker();
    const rules = new SnookerRules();
    rules.newFrame(sim);
    rules.sync(sim);
    const snap = captureTable('snooker', sim, rules);
    const x0 = sim.balls[3].x;
    sim.balls[3].state = 'pocketed';
    sim.place(0, 0.3, 0.3);
    rules.scores = [42, 7];
    expect(restoreTable(JSON.parse(JSON.stringify(snap)), sim, rules)).toBe(true);
    expect(sim.balls[3].state).toBe('table');
    expect(sim.balls[3].x).toBe(x0);
    expect(rules.scores).toEqual([0, 0]);
  });
});
