import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { Simulator, type SimEvent } from '../src/physics/Simulator';
import { EIGHTBALL_SPEC, NINEBALL_SPEC, SNOOKER_SPEC } from '../src/physics/specs';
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
  const states: State[] = ['menu', 'opening', 'placing', 'aim', 'charge', 'stroke', 'running', 'frameover', 'replay', 'arrange'];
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

  it.each([16 / 9, 390 / 844])('keeps the complete display and the cue-side shot framed at aspect %s', (aspect) => {
    const cam = new THREE.PerspectiveCamera(aspect < 1 ? 55 : 40, aspect, 0.01, 80);
    const rig = new CameraRig(cam);
    rig.syncProjection();
    const displayBounds: THREE.Vector3[] = [];
    for (const x of [-2.1, 2.1]) for (const z of [-1.25, 1.6]) {
      displayBounds.push(new THREE.Vector3(x, -0.93, z), new THREE.Vector3(x, 0.05, z));
    }
    const target = { x: 0.65, z: 0.3 };
    const pocket = { x: 1.8, z: 0.92 };
    const c = ctx('opening', { displayBounds, openingProgress: 0, guideFocus: { kind: 'plain', pts: [target, pocket] } });
    const assertInFrame = (world: THREE.Vector3, fill: number) => {
      const ndc = world.clone().project(cam);
      expect(Math.abs(ndc.x)).toBeLessThanOrEqual(fill + 1e-6);
      expect(Math.abs(ndc.y)).toBeLessThanOrEqual(fill + 1e-6);
      expect(ndc.z).toBeLessThan(1);
      expect(ndc.z).toBeGreaterThan(-1);
    };
    rig.update(1 / 60, c);
    cam.updateMatrixWorld();
    for (const point of displayBounds) assertInFrame(point, 0.9);
    c.openingProgress = 1;
    expect(rig.update(1 / 60, c)).toBe(0);
    const lastOpening = cam.position.clone();
    c.state = 'aim';
    expect(rig.update(1 / 60, c)).toBe(0);
    expect(cam.position.distanceTo(lastOpening)).toBeLessThan(1e-6);
    cam.updateMatrixWorld();
    for (const p of [c.cue, target, pocket]) assertInFrame(new THREE.Vector3(p.x, c.R, p.z), 0.76);
    for (const state of ['charge', 'stroke', 'running', 'placing'] as const) {
      expect(rig.update(1 / 60, { ...c, state })).toBe(0);
    }
  });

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

describe('elevated strokes', () => {
  const strike = { dirX: 1, dirZ: 0, cueSpeed: 5, side: 0, height: 0, elevation: Math.PI / 4 };
  const layout = (spec: typeof SNOOKER_SPEC, z = 0) => {
    const sim = new Simulator(spec);
    sim.createBalls(2);
    sim.place(0, -0.5, 0);
    sim.place(1, -0.16, z);
    return sim;
  };

  it('keeps snooker on the cloth, including the predicted first contact', () => {
    const sim = layout(SNOOKER_SPEC);
    expect(runRequest({ ...packSim(sim), mode: 'snooker', params: strike, id: 1, maxTime: 0.3 }).firstHit).toBe(1);
    sim.strike(strike);
    for (let i = 0; i < 72; i++) {
      sim.advance(1 / 240);
      expect(sim.balls[0].y).toBe(sim.spec.R);
    }
    expect(sim.events.some(e => e.type === 'ball')).toBe(true);
    expect(sim.events.some(e => e.type === 'clearance')).toBe(false);
  });

  it.each([EIGHTBALL_SPEC, NINEBALL_SPEC])('records a real clearance and landing in $mode', spec => {
    const sim = layout(spec);
    sim.strike(strike);
    sim.advance(0.42);
    expect(sim.events.filter(e => e.type === 'clearance')).toHaveLength(1);
    expect(sim.events.find(e => e.type === 'clearance')).toMatchObject({ obstacle: 1 });
    expect(sim.events.some(e => e.type === 'ball')).toBe(false);
    expect(sim.balls[0].y).toBeCloseTo(spec.R, 5);
  });

  it('a low airborne clip transfers momentum and counts as contact', () => {
    const sim = layout(NINEBALL_SPEC);
    sim.place(1, -0.39, 0);
    sim.strike(strike);
    sim.advance(0.14);
    expect(sim.balls[1].vx).toBeGreaterThan(0.1);
    expect(sim.events.find(e => e.type === 'ball')).toMatchObject({ a: 0, b: 1 });
    expect(sim.balls[1].y).toBeGreaterThanOrEqual(sim.spec.R);
  });

  it('does not count an airborne near miss or a level collision as a jump over a ball', () => {
    const sim = layout(NINEBALL_SPEC, 0.07);
    sim.strike(strike);
    expect(sim.balls[0].vy).toBeGreaterThan(0);
    sim.advance(0.3);
    expect(sim.events.some(e => e.type === 'clearance')).toBe(false);
    const level = layout(NINEBALL_SPEC);
    level.strike({ ...strike, elevation: 0.045 });
    level.advance(0.12);
    expect(level.balls[0].y).toBe(level.spec.R);
    expect(level.events.some(e => e.type === 'ball')).toBe(true);
    expect(level.events.some(e => e.type === 'clearance')).toBe(false);
  });
});

describe('Chinese 8-ball finish', () => {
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

  it.each([0, 1, 2, 3, 4, 5])('a legal eight wins in pocket %i', pocket => {
    const { sim, rules } = onEight();
    const o = rules.evaluate(sim, sum(potIn(pocket)));
    expect(o).toMatchObject({ frameOver: true, winner: 0, foul: false });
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
