import type { SimEvent, Simulator } from '../physics/Simulator';
import { classifyPot, type FlairKind, type Pt } from './shotRules';
import type { ShotFrame } from './types';

/**
 * What happened during the running shot, for the pot call-outs: where each ball started, which
 * cushions it touched, the first ball the cue ball hit and how many balls have dropped.
 */
export class ShotTracker {
  readonly start = new Map<number, Pt>();
  readonly cushions = new Map<number, Pt[]>();
  firstHit = -1;
  pots = 0;
  private cleared = new Set<number>();

  get clearedBeforeContact(): boolean {
    return this.cleared.size > (this.cleared.has(this.firstHit) ? 1 : 0);
  }

  begin(sim: Simulator): void {
    this.start.clear();
    this.cushions.clear();
    this.firstHit = -1;
    this.pots = 0;
    this.cleared.clear();
    for (const b of sim.balls) if (b.state === 'table') this.start.set(b.id, { x: b.x, z: b.z });
  }

  /** Record a collision event. */
  note(e: SimEvent): void {
    if (e.type === 'clearance' && this.firstHit < 0) {
      this.cleared.add(e.obstacle);
    } else if (e.type === 'ball') {
      if (this.firstHit < 0 && (e.a === 0 || e.b === 0)) this.firstHit = e.a === 0 ? e.b : e.a;
    } else if (e.type === 'cushion' && !e.jaw && !e.frozen) {
      const list = this.cushions.get(e.id) ?? [];
      list.push({ x: e.x, z: e.z });
      this.cushions.set(e.id, list);
    }
  }

  /** A ball dropped: count it and say which call-out it earns. */
  pot(sim: Simulator, id: number, pocket: number): FlairKind {
    this.pots++;
    return classifyPot({
      table: sim.table,
      R: sim.spec.R,
      playL: sim.spec.playL,
      id,
      pocket,
      potsThisShot: this.pots,
      firstHit: this.firstHit,
      start: this.start.get(id),
      cushions: this.cushions.get(id) ?? [],
    });
  }
}

/** One recorded shot: ball snapshots over (simulation) time, plus the sound events. */
export interface ShotRecording {
  times: number[];
  frames: Float32Array[];
  events: SimEvent[];
  /** stroke direction, for the replay camera */
  fx: number;
  fz: number;
  /** the camera framing the shot was played with */
  frame: ShotFrame | null;
}

const MAX_FRAMES = 1500;

/** Records the running shot frame by frame so it can be replayed. */
export class ReplayRecorder {
  last: ShotRecording | null = null;
  private cur: ShotRecording | null = null;
  private t0 = 0;

  begin(simTime: number, snap: Float32Array, fx: number, fz: number): void {
    this.t0 = simTime;
    this.cur = { times: [0], frames: [snap], events: [], fx, fz, frame: null };
  }

  add(simTime: number, snap: Float32Array, events: SimEvent[]): void {
    const c = this.cur;
    if (!c) return;
    for (const e of events) c.events.push({ ...e, t: e.t - this.t0 });
    if (c.frames.length >= MAX_FRAMES) {
      // keep the last frame current so the replay ends where the shot ended
      c.frames[c.frames.length - 1] = snap;
      c.times[c.times.length - 1] = simTime - this.t0;
      return;
    }
    c.times.push(simTime - this.t0);
    c.frames.push(snap);
  }

  end(): void {
    if (this.cur && this.cur.frames.length > 2) this.last = this.cur;
    this.cur = null;
  }

  clear(): void {
    this.cur = null;
    this.last = null;
  }
}

/**
 * Plays a recording back. Time runs at normal speed and slows down around each pot so the drop
 * reads; `step` returns the interpolated snapshot and the events that fall in the step.
 */
export class ReplayPlayer {
  t = 0;
  private i = 0;
  private ev = 0;
  private buf: Float32Array;

  constructor(readonly rec: ShotRecording) {
    this.buf = new Float32Array(rec.frames[0].length);
  }

  get duration(): number {
    return this.rec.times[this.rec.times.length - 1];
  }

  get done(): boolean {
    return this.t >= this.duration;
  }

  get progress(): number {
    return this.duration > 0 ? Math.min(1, this.t / this.duration) : 1;
  }

  /** Playback rate at time t: slower just before and after a pot. */
  rate(t: number): number {
    let r = 1;
    for (const e of this.rec.events) {
      if (e.type !== 'pocket') continue;
      const d = t - e.t;
      if (d > -0.45 && d < 0.35) r = Math.min(r, 0.35);
    }
    return r;
  }

  step(dt: number): { snap: Float32Array; events: SimEvent[] } {
    const t0 = this.t;
    this.t = Math.min(this.duration, this.t + dt * this.rate(this.t));
    const { times, frames } = this.rec;
    while (this.i < times.length - 2 && times[this.i + 1] <= this.t) this.i++;
    const a = frames[this.i];
    const b = frames[Math.min(this.i + 1, frames.length - 1)];
    const span = times[Math.min(this.i + 1, times.length - 1)] - times[this.i];
    const k = span > 0 ? Math.min(1, Math.max(0, (this.t - times[this.i]) / span)) : 1;
    for (let j = 0; j < a.length; j++) this.buf[j] = a[j] + (b[j] - a[j]) * k;
    // the state flag and the quaternion are not lerped component-wise into nonsense: take the
    // nearer frame's state, renormalise the quaternion
    for (let o = 0; o + 7 < a.length; o += 8) {
      this.buf[o + 7] = k < 0.5 ? a[o + 7] : b[o + 7];
      const l = Math.hypot(this.buf[o + 3], this.buf[o + 4], this.buf[o + 5], this.buf[o + 6]) || 1;
      for (let q = 3; q < 7; q++) this.buf[o + q] /= l;
    }
    const events: SimEvent[] = [];
    const ev = this.rec.events;
    while (this.ev < ev.length && ev[this.ev].t <= this.t) {
      if (ev[this.ev].t >= t0 - 1e-6) events.push(ev[this.ev]);
      this.ev++;
    }
    return { snap: this.buf, events };
  }

  /** Centroid of the balls that are moving at the playhead (null when all are still). */
  focus(): Pt | null {
    const { times, frames } = this.rec;
    const i = this.i;
    const a = frames[Math.max(0, i - 3)];
    const b = frames[Math.min(i + 3, frames.length - 1)];
    if ((times[Math.min(i + 3, times.length - 1)] ?? 0) - (times[Math.max(0, i - 3)] ?? 0) <= 0) return null;
    let x = 0;
    let z = 0;
    let n = 0;
    for (let o = 0; o + 7 < a.length; o += 8) {
      if (b[o + 7] === 2) continue;
      if (Math.hypot(b[o] - a[o], b[o + 2] - a[o + 2]) > 0.004) {
        x += b[o];
        z += b[o + 2];
        n++;
      }
    }
    return n ? { x: x / n, z: z / n } : null;
  }
}
