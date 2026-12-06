import { Simulator, type SimEvent, type StrikeParams, type StrikeResult } from './Simulator';

export interface BallPath {
  id: number;
  /** Flattened x,z pairs. */
  pts: number[];
  /** Index (in pairs) of each collision along the path. */
  contacts: number[];
  /** For each contact: the other ball's id, or -1 for a cushion / jaw. */
  partners: number[];
  potted: number; // pocket id or -1
}

export interface Prediction {
  strike: StrikeResult;
  paths: Map<number, BallPath>;
  events: SimEvent[];
  firstHit: number | null;
  firstHitEvent: Extract<SimEvent, { type: 'ball' }> | null;
  potted: { id: number; pocket: number }[];
  final: Map<number, { x: number; z: number; state: string }>;
  settled: boolean;
  simTime: number;
  /** The simulator in its final (post-shot) state. */
  sim: Simulator;
}

/**
 * Runs the full physics model on a copy of the table to predict a shot exactly as it will play
 * (no miscue randomness). Used for the aim guide and for pot / miss analysis.
 */
export function predictShot(sim: Simulator, params: StrikeParams, maxTime = 14): Prediction {
  const task = predictInSlices(sim, params, maxTime);
  let next = task.next();
  while (!next.done) next = task.next();
  return next.value;
}

export function* predictInSlices(sim: Simulator, params: StrikeParams, maxTime: number): Generator<void, Prediction> {
  const s = sim.clone();
  s.events = [];
  s.time = 0;
  const paths = new Map<number, BallPath>();
  const lastPt = new Map<number, [number, number]>();
  const ensure = (id: number): BallPath => {
    let p = paths.get(id);
    if (!p) {
      const b = s.balls[id];
      p = { id, pts: [b.x, b.z], contacts: [], partners: [], potted: -1 };
      paths.set(id, p);
      lastPt.set(id, [b.x, b.z]);
    }
    return p;
  };
  const push = (id: number, force: boolean) => {
    const b = s.balls[id];
    const p = ensure(id);
    const lp = lastPt.get(id)!;
    const d2 = (b.x - lp[0]) ** 2 + (b.z - lp[1]) ** 2;
    if (force || d2 > 0.004 * 0.004) {
      p.pts.push(b.x, b.z);
      lp[0] = b.x;
      lp[1] = b.z;
    }
  };
  s.onContact = (ids) => {
    for (const id of ids) {
      const b = s.balls[id];
      // record contact position (ball centre at impact = current pos minus post-impact travel; close enough)
      push(id, true);
      ensure(id).contacts.push(ensure(id).pts.length / 2 - 1);
      ensure(id).partners.push(ids.length === 2 ? (ids[0] === id ? ids[1] : ids[0]) : -1);
      if (b.state === 'falling') ensure(id).potted = b.pocket;
    }
  };
  ensure(0);
  const strike = s.strike(params);
  const frame = 1 / 240;
  let t = 0;
  let steps = 0;
  let frames = 0;
  while (!s.settled && t < maxTime && steps < 60000) {
    steps += s.advance(frame, 4000);
    t += frame;
    for (const b of s.balls) {
      if (b.moving && b.state === 'table') push(b.id, false);
      else if (b.state === 'falling' && paths.has(b.id)) push(b.id, false);
    }
    if (++frames % 12 === 0) yield;
  }
  for (const p of paths.values()) push(p.id, true);
  let firstHitEvent: Extract<SimEvent, { type: 'ball' }> | null = null;
  for (const e of s.events) {
    if (e.type === 'ball' && (e.a === 0 || e.b === 0) && (!firstHitEvent || e.t < firstHitEvent.t)) firstHitEvent = e;
  }
  const firstHit = firstHitEvent ? (firstHitEvent.a === 0 ? firstHitEvent.b : firstHitEvent.a) : null;
  const potted: { id: number; pocket: number }[] = [];
  for (const e of s.events) if (e.type === 'pocket') potted.push({ id: e.id, pocket: e.pocket });
  const final = new Map<number, { x: number; z: number; state: string }>();
  for (const b of s.balls) final.set(b.id, { x: b.x, z: b.z, state: b.state });
  s.onContact = null;
  return { strike, paths, events: s.events, firstHit, firstHitEvent, potted, final, settled: s.settled, simTime: t, sim: s };
}

export interface PotVerdict {
  potted: boolean;
  pocket: number;
  /** Distance (m) by which the ball missed the drop hole (0 when potted). */
  missBy: number;
  hitJaw: boolean;
}

/** Find how a ball's path relates to the pockets: potted, or nearest miss and by how much. */
export function analysePath(sim: Simulator, path: BallPath, events: SimEvent[]): PotVerdict {
  const hitJaw = events.some((e) => e.type === 'cushion' && e.id === path.id && e.jaw);
  if (path.potted >= 0) return { potted: true, pocket: path.potted, missBy: 0, hitJaw };
  let best = Infinity;
  let bestP = -1;
  const pts = path.pts;
  for (const p of sim.table.pockets) {
    for (let i = 0; i + 3 < pts.length; i += 2) {
      // distance from hole centre to segment
      const ax = pts[i];
      const az = pts[i + 1];
      const bx = pts[i + 2];
      const bz = pts[i + 3];
      const ex = bx - ax;
      const ez = bz - az;
      const l2 = ex * ex + ez * ez || 1e-12;
      let t = ((p.x - ax) * ex + (p.z - az) * ez) / l2;
      t = Math.max(0, Math.min(1, t));
      const d = Math.hypot(ax + ex * t - p.x, az + ez * t - p.z) - p.r;
      if (d < best) {
        best = d;
        bestP = p.id;
      }
    }
  }
  return { potted: false, pocket: bestP, missBy: Math.max(0, best), hitJaw };
}
