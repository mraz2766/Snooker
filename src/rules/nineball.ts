import type { Simulator } from '../physics/Simulator';
import type { BallInfo, Outcome, RulesEngine, ShotSummary } from './types';
import { t } from '../i18n';

export const POOL_COLORS = ['#f4f1e6', '#f2b705', '#1d4fb8', '#c8202a', '#4a2a7a', '#ef6c1a', '#11703c', '#7a1a22', '#141414', '#f2b705'];

export class NineBallRules implements RulesEngine {
  readonly mode = 'nineball' as const;
  readonly balls: BallInfo[] = [];
  player = 0;
  scores: [number, number] = [0, 0];
  frames: [number, number] = [0, 0];
  currentBreak = 0;
  highBreak: [number, number] = [0, 0];
  frameNumber = 1;
  private footX = 0;
  private headX = 0;
  breakShot = true;
  nameOf = (i: number) => t('player', { n: i + 1 });

  constructor() {
    this.balls.push({ id: 0, key: 'cue', color: POOL_COLORS[0], value: 0 });
    for (let i = 1; i <= 9; i++) {
      this.balls.push({ id: i, key: 'num', color: POOL_COLORS[i], value: i, number: i, stripe: i === 9 });
    }
  }

  newFrame(sim: Simulator): void {
    const R = sim.spec.R;
    const { HL } = sim.table;
    this.footX = HL / 2;
    this.headX = -HL / 2;
    this.breakShot = true;
    sim.createBalls(10);
    // diamond rack: rows 1,2,3,2,1 ; 1 at apex on the foot spot, 9 in the centre
    const rows = [1, 2, 3, 2, 1];
    const others = [2, 3, 4, 5, 6, 7, 8];
    // deterministic shuffle per rack
    let seed = this.frameNumber * 9301 + 49297;
    const rnd = () => {
      seed = (seed * 9301 + 49297) % 233280;
      return seed / 233280;
    };
    for (let i = others.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [others[i], others[j]] = [others[j], others[i]];
    }
    const gap = 0.0002;
    const dx = Math.sqrt(3) * (R + gap / 2);
    let k = 0;
    for (let r = 0; r < rows.length; r++) {
      for (let c = 0; c < rows[r]; c++) {
        let id: number;
        if (r === 0) id = 1;
        else if (r === 2 && c === 1) id = 9;
        else id = others[k++];
        sim.place(id, this.footX + r * dx, (c - (rows[r] - 1) / 2) * (2 * R + gap));
      }
    }
    sim.place(0, -HL / 2, 0.08);
    this.scores = [0, 0];
    this.currentBreak = 0;
    this.player = (this.frameNumber - 1) % 2;
  }

  private lowest(sim: Simulator): number {
    for (let i = 1; i <= 9; i++) if (sim.balls[i].state === 'table') return i;
    return 9;
  }

  target = 1;

  targetLabel(): string {
    return t('n.target', { n: this.target });
  }

  targetColors(): string[] {
    return [POOL_COLORS[this.target]];
  }

  isLegalFirst(id: number): boolean {
    return id === this.target;
  }

  ballInHandZone(): 'anywhere' {
    return 'anywhere';
  }

  canPlaceCue(sim: Simulator, x: number, z: number): boolean {
    if (this.breakShot && x > this.headX) return false;
    return sim.isFree(x, z, 0);
  }

  statusLine(sim: Simulator): string {
    let n = 0;
    for (let i = 1; i <= 9; i++) if (sim.balls[i].state === 'table') n++;
    return t('n.status', { n });
  }

  sync(sim: Simulator): void {
    this.target = this.lowest(sim);
  }

  evaluate(_sim: Simulator, shot: ShotSummary): Outcome {
    this.breakShot = false;
    const target = this.target;
    let foul = false;
    const reasons: string[] = [];
    if (shot.firstHit === null) {
      foul = true;
      reasons.push(t('n.noContact'));
    } else if (shot.firstHit !== target) {
      foul = true;
      reasons.push(t('n.wrongFirst', { a: shot.firstHit, b: target }));
    }
    if (shot.cuePotted) {
      foul = true;
      reasons.push(t('n.scratch'));
    }
    if (!foul && shot.potted.length === 0 && !shot.cushionAfterContact) {
      foul = true;
      reasons.push(t('n.noRail'));
    }
    const respot: number[] = [];
    const nine = shot.potted.includes(9);
    let frameOver = false;
    let winner = -1;
    let message = '';
    let detail = '';
    let continueTurn = false;
    if (foul) {
      if (nine) respot.push(9);
      message = t('n.foul');
      detail = reasons.join(' · ');
      this.player = 1 - this.player;
      this.currentBreak = 0;
    } else if (nine) {
      frameOver = true;
      winner = this.player;
      this.frames[winner]++;
      message = t('n.winsRack', { p: this.nameOf(winner) });
      detail = shot.firstHit === 9 ? t('n.ninePotted') : t('n.combo', { n: shot.firstHit ?? 0 });
    } else if (shot.potted.length > 0) {
      continueTurn = true;
      this.scores[this.player] += shot.potted.length;
      this.currentBreak += shot.potted.length;
      message = t('n.potted', { list: shot.potted.join('、') });
      detail = t('n.again');
    } else {
      message = t('n.safe');
      detail = t('n.toShoot', { p: this.nameOf(1 - this.player) });
      this.player = 1 - this.player;
      this.currentBreak = 0;
    }
    return {
      foul,
      foulPoints: 0,
      message,
      detail,
      continueTurn,
      ballInHand: foul ? 'anywhere' : 'none',
      respot,
      frameOver,
      winner,
      pointsScored: shot.potted.length,
    };
  }

  respot(sim: Simulator, id: number): void {
    for (let d = 0; d < 1.5; d += 0.001) {
      if (sim.isFree(this.footX + d, 0, id)) {
        sim.place(id, this.footX + d, 0);
        return;
      }
    }
  }
}
