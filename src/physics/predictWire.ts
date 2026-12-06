import { Simulator, type SimEvent, type StrikeParams } from './Simulator';
import { predictInSlices, type BallPath } from './predict';
import { specFor, type GameMode } from './specs';

/**
 * Wire format for running the aim-guide prediction off the main thread: the table state goes in
 * as plain arrays, the prediction comes back without the simulator (maps flattened to arrays).
 */

const FIELDS = 16;

export interface PredictRequest {
  id: number;
  mode: GameMode;
  balls: Float64Array;
  states: string[];
  bagCounts: number[];
  params: StrikeParams;
  maxTime: number;
}

export interface WirePrediction {
  id: number;
  paths: [number, BallPath][];
  events: SimEvent[];
  firstHit: number | null;
  firstHitEvent: Extract<SimEvent, { type: 'ball' }> | null;
  final: [number, { x: number; z: number; state: string }][];
}

export function packSim(sim: Simulator): { balls: Float64Array; states: string[]; bagCounts: number[] } {
  const balls = new Float64Array(sim.balls.length * FIELDS);
  const states: string[] = [];
  sim.balls.forEach((b, i) => {
    balls.set([b.x, b.y, b.z, b.vx, b.vy, b.vz, b.wx, b.wy, b.wz, b.qx, b.qy, b.qz, b.qw, b.pocket, b.moving ? 1 : 0, 0], i * FIELDS);
    states.push(b.state);
  });
  return { balls, states, bagCounts: sim.bagCounts.slice() };
}

const sims = new Map<GameMode, Simulator>();

export function runRequest(r: PredictRequest): WirePrediction {
  const task = runRequestInSlices(r);
  let next = task.next();
  while (!next.done) next = task.next();
  return next.value;
}

export function* runRequestInSlices(r: PredictRequest): Generator<void, WirePrediction> {
  let sim = sims.get(r.mode);
  if (!sim) {
    sim = new Simulator(specFor(r.mode));
    sims.set(r.mode, sim);
  }
  const n = r.states.length;
  if (sim.balls.length !== n) sim.createBalls(n);
  for (let i = 0; i < n; i++) {
    const b = sim.balls[i];
    const o = i * FIELDS;
    const a = r.balls;
    b.x = a[o];
    b.y = a[o + 1];
    b.z = a[o + 2];
    b.vx = a[o + 3];
    b.vy = a[o + 4];
    b.vz = a[o + 5];
    b.wx = a[o + 6];
    b.wy = a[o + 7];
    b.wz = a[o + 8];
    b.qx = a[o + 9];
    b.qy = a[o + 10];
    b.qz = a[o + 11];
    b.qw = a[o + 12];
    b.pocket = a[o + 13];
    b.moving = a[o + 14] === 1;
    b.state = r.states[i] as typeof b.state;
  }
  sim.bagCounts = r.bagCounts.slice();
  const p = yield* predictInSlices(sim, r.params, r.maxTime);
  return {
    id: r.id,
    paths: [...p.paths],
    events: p.events,
    firstHit: p.firstHit,
    firstHitEvent: p.firstHitEvent,
    final: [...p.final],
  };
}
