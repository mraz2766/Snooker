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
  ballInHand: 'none' | 'D' | 'anywhere';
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
  ballInHandZone(): 'D' | 'anywhere';
  canPlaceCue(sim: Simulator, x: number, z: number): boolean;
  /** Re-derive the ball on after the table changed (respots, new rack). */
  sync(sim: Simulator): void;
}

export function summarise(events: SimEvent[]): ShotSummary {
  let firstHit: number | null = null;
  let cushionAfterContact = false;
  const potted: number[] = [];
  let cuePotted = false;
  for (const e of events) {
    if (e.type === 'ball' && firstHit === null && (e.a === 0 || e.b === 0)) {
      firstHit = e.a === 0 ? e.b : e.a;
    } else if (e.type === 'cushion' && firstHit !== null) {
      cushionAfterContact = true;
    } else if (e.type === 'pocket') {
      if (e.id === 0) cuePotted = true;
      else potted.push(e.id);
    }
  }
  return { events, firstHit, potted, cuePotted, cushionAfterContact };
}

export function ballName(info: BallInfo): string {
  return info.key === 'num' ? t('ball.num', { n: info.number ?? info.id }) : t(`ball.${info.key}`);
}
