import type { Simulator, SimEvent } from '../physics/Simulator';
import type { GameMode } from '../physics/specs';
import { t } from '../i18n';

export interface BallInfo {
  id: number;
  /** i18n key suffix: cue, red, yellow … or num (pool). */
  key: string;
  color: string;
  value: number;
  number?: number;
  stripe?: boolean;
}

export interface ShotSummary {
  events: SimEvent[];
  firstHit: number | null;
  simultaneous?: number[];
  potted: number[];
  cuePotted: boolean;
  cushionAfterContact: boolean;
}

export interface Outcome {
  foul: boolean;
  foulPoints: number;
  message: string;
  detail: string;
  continueTurn: boolean;
  ballInHand: 'none' | 'D' | 'head' | 'anywhere';
  respot: number[];
  frameOver: boolean;
  winner: number;
  pointsScored: number;
}

export interface RulesEngine {
  readonly mode: GameMode;
  readonly balls: BallInfo[];
  player: number;
  scores: [number, number];
  frames: [number, number];
  currentBreak: number;
  highBreak: [number, number];
  frameNumber: number;
  /** Display name for player i (set by the game: player / computer / practice). */
  nameOf: (i: number) => string;
  newFrame(sim: Simulator): void;
  /** Short label of the ball(s) on. */
  targetLabel(): string;
  /** Colour chip(s) of the target for the HUD. */
  targetColors(): string[];
  isLegalFirst(id: number): boolean;
  evaluate(sim: Simulator, shot: ShotSummary): Outcome;
  respot(sim: Simulator, id: number): void;
  /** Extra line for the scoreboard (points remaining etc.). */
  statusLine(sim: Simulator): string;
  ballInHandZone(): 'D' | 'head' | 'anywhere';
  canPlaceCue(sim: Simulator, x: number, z: number): boolean;
  /** Re-derive the ball on after the table changed (respots, new rack). */
  sync(sim: Simulator): void;
}

export function summarise(events: SimEvent[]): ShotSummary {
  const hits = events.filter((e): e is Extract<SimEvent, { type: 'ball' }> => e.type === 'ball' && (e.a === 0 || e.b === 0));
  const firstTime = hits.reduce((time, e) => Math.min(time, e.t), Infinity);
  const simultaneous = [...new Set(hits.filter(e => e.t <= firstTime + 1e-6).map(e => e.a === 0 ? e.b : e.a))];
  const firstHit = simultaneous[0] ?? null;
  const cushionAfterContact = events.some(e => e.type === 'cushion' && !e.frozen && e.t >= firstTime);
  const potted: number[] = [];
  let cuePotted = false;
  for (const e of events) {
    if (e.type === 'pocket') {
      if (e.id === 0) cuePotted = true;
      else potted.push(e.id);
    }
  }
  return { events, firstHit, simultaneous, potted, cuePotted, cushionAfterContact };
}

export function ballName(info: BallInfo): string {
  return info.key === 'num' ? t('ball.num', { n: info.number ?? info.id }) : t(`ball.${info.key}`);
}

export function distinctRailBalls(shot: ShotSummary): number {
  return new Set(shot.events.flatMap(e => e.type === 'cushion' && !e.frozen && e.id !== 0 ? [e.id] : [])).size;
}

/** Place on the long string, searching the foot-rail side first. */
export function spotOnLine(sim: Simulator, id: number, x: number, z: number, backwards = true): void {
  const limit = sim.table.HL - sim.spec.R;
  for (const sign of backwards ? [1, -1] : [1]) {
    let at = x;
    const clearance = 2 * sim.spec.R + 1e-6;
    for (let i = 0; i <= sim.balls.length && Math.abs(at) <= limit; i++) {
      let next = at;
      for (const b of sim.balls) {
        if (b.id === id || b.state !== 'table') continue;
        const dz = z - b.z;
        if (Math.abs(dz) >= clearance) continue;
        const dx = Math.sqrt(clearance * clearance - dz * dz);
        if (Math.abs(at - b.x) < dx) {
          const edge = b.x + sign * (dx + 1e-7);
          next = sign > 0 ? Math.max(next, edge) : Math.min(next, edge);
        }
      }
      if (next === at) {
        sim.place(id, at, z);
        return;
      }
      at = next;
    }
  }
}
