import type { Simulator } from '../physics/Simulator';
import { ballName, type BallInfo, type Outcome, type RulesEngine, type ShotSummary } from './types';
import { t } from '../i18n';

export const SNOOKER_COLORS = {
  red: '#b3121c',
  yellow: '#f3c623',
  green: '#11713b',
  brown: '#6d3a1e',
  blue: '#1844a8',
  pink: '#f38fb0',
  black: '#121212',
};

const COLOUR_KEYS = ['yellow', 'green', 'brown', 'blue', 'pink', 'black'];
const COLOUR_HEX = [
  SNOOKER_COLORS.yellow,
  SNOOKER_COLORS.green,
  SNOOKER_COLORS.brown,
  SNOOKER_COLORS.blue,
  SNOOKER_COLORS.pink,
  SNOOKER_COLORS.black,
];
export const FIRST_COLOUR = 16; // ids 16..21 = yellow..black

type Phase = 'red' | 'colour' | 'sequence';

export class SnookerRules implements RulesEngine {
  readonly mode = 'snooker' as const;
  readonly balls: BallInfo[] = [];
  player = 0;
  scores: [number, number] = [0, 0];
  frames: [number, number] = [0, 0];
  currentBreak = 0;
  highBreak: [number, number] = [0, 0];
  frameNumber = 1;
  phase: Phase = 'red';
  nameOf = (i: number) => t('player', { n: i + 1 });
  private spots: { x: number; z: number }[] = [];
  private baulkX = 0;
  private dR = 0;

  constructor() {
    this.balls.push({ id: 0, key: 'cue', color: '#f4f1e6', value: 0 });
    for (let i = 1; i <= 15; i++) this.balls.push({ id: i, key: 'red', color: SNOOKER_COLORS.red, value: 1 });
    for (let i = 0; i < 6; i++) {
      this.balls.push({ id: FIRST_COLOUR + i, key: COLOUR_KEYS[i], color: COLOUR_HEX[i], value: i + 2 });
    }
  }

  newFrame(sim: Simulator): void {
    const s = sim.spec;
    const { HL } = sim.table;
    const R = s.R;
    this.baulkX = -HL + s.baulkFromBottom;
    this.dR = s.dRadius;
    this.spots = [
      { x: this.baulkX, z: this.dR }, // yellow (right of D seen from baulk end)
      { x: this.baulkX, z: -this.dR }, // green
      { x: this.baulkX, z: 0 }, // brown
      { x: 0, z: 0 }, // blue
      { x: HL / 2, z: 0 }, // pink
      { x: HL - s.blackFromTop, z: 0 }, // black
    ];
    sim.createBalls(22);
    for (let i = 0; i < 6; i++) sim.place(FIRST_COLOUR + i, this.spots[i].x, this.spots[i].z);
    // reds: apex as close to pink as possible without touching
    const gap = 0.0002;
    const apex = this.spots[4].x + 2 * R + 0.0015;
    let id = 1;
    for (let row = 0; row < 5; row++) {
      for (let k = 0; k <= row; k++) {
        sim.place(id++, apex + row * Math.sqrt(3) * (R + gap / 2), (k - row / 2) * (2 * R + gap));
      }
    }
    sim.place(0, this.baulkX - 0.06, this.dR * 0.45);
    this.scores = [0, 0];
    this.currentBreak = 0;
    this.phase = 'red';
    this.player = (this.frameNumber - 1) % 2;
  }

  private redsOnTable(sim: Simulator): number {
    let n = 0;
    for (let i = 1; i <= 15; i++) if (sim.balls[i].state === 'table') n++;
    return n;
  }

  seqTarget = FIRST_COLOUR;

  private nm(id: number): string {
    return ballName(this.balls[id]);
  }

  targetLabel(): string {
    if (this.phase === 'red') return t('s.red');
    if (this.phase === 'colour') return t('s.anyColour');
    return this.nm(this.seqTarget);
  }

  targetColors(): string[] {
    if (this.phase === 'red') return [SNOOKER_COLORS.red];
    if (this.phase === 'colour') return COLOUR_HEX;
    return [COLOUR_HEX[this.seqTarget - FIRST_COLOUR]];
  }

  isLegalFirst(id: number): boolean {
    if (id <= 0) return false;
    if (this.phase === 'red') return id <= 15;
    if (this.phase === 'colour') return id >= FIRST_COLOUR;
    return id === this.seqTarget;
  }

  ballInHandZone(): 'D' {
    return 'D';
  }

  canPlaceCue(sim: Simulator, x: number, z: number): boolean {
    if (x > this.baulkX) return false;
    if (Math.hypot(x - this.baulkX, z) > this.dR) return false;
    return sim.isFree(x, z, 0);
  }

  statusLine(sim: Simulator): string {
    const reds = this.redsOnTable(sim);
    let rem = 0;
    if (this.phase === 'sequence') {
      for (let i = FIRST_COLOUR; i <= FIRST_COLOUR + 5; i++) if (sim.balls[i].state === 'table') rem += this.balls[i].value;
    } else {
      rem = reds * 8 + 27 + (this.phase === 'colour' ? 7 : 0);
    }
    const diff = Math.abs(this.scores[0] - this.scores[1]);
    const behind = this.scores[0] === this.scores[1] ? -1 : this.scores[0] < this.scores[1] ? 0 : 1;
    let extra = '';
    if (behind >= 0 && diff > rem) extra = t('s.needsSnookers', { p: this.nameOf(behind) });
    return t('s.status', { reds, rem }) + extra;
  }

  evaluate(sim: Simulator, shot: ShotSummary): Outcome {
    const value = (id: number) => this.balls[id].value;
    const reds = this.redsOnTable(sim);
    const phase = this.phase;
    let foul = false;
    let foulVal = 4;
    const reasons: string[] = [];
    const first = shot.firstHit;
    const pottedReds = shot.potted.filter((i) => i <= 15);
    const pottedColours = shot.potted.filter((i) => i >= FIRST_COLOUR);
    let points = 0;
    const respot: number[] = [];
    let nominated = -1;

    const onValue = phase === 'red' ? 1 : phase === 'colour' ? 7 : value(this.seqTarget);

    if (first === null) {
      foul = true;
      reasons.push(t('s.missedAll'));
      foulVal = Math.max(foulVal, phase === 'colour' ? 4 : onValue);
    } else if (phase === 'red') {
      if (first > 15) {
        foul = true;
        reasons.push(t('s.hitFirst', { b: this.nm(first) }));
        foulVal = Math.max(foulVal, value(first));
      }
      if (pottedColours.length) {
        foul = true;
        reasons.push(t('s.potted', { b: pottedColours.map((i) => this.nm(i)).join('、') }));
        for (const c of pottedColours) foulVal = Math.max(foulVal, value(c));
      }
      if (!foul) points = pottedReds.length;
    } else if (phase === 'colour') {
      if (first <= 15) {
        foul = true;
        reasons.push(t('s.hitRedOnColour'));
      } else {
        nominated = first;
      }
      for (const c of pottedColours) {
        if (c !== nominated) {
          foul = true;
          reasons.push(t('s.pottedNotNominated', { b: this.nm(c) }));
          foulVal = Math.max(foulVal, value(c));
        }
      }
      if (pottedReds.length) {
        foul = true;
        reasons.push(t('s.pottedRedOnColour'));
      }
      if (nominated > 0) foulVal = Math.max(foulVal, value(nominated));
      if (!foul && nominated > 0 && pottedColours.includes(nominated)) points = value(nominated);
    } else {
      if (first !== this.seqTarget) {
        foul = true;
        reasons.push(t('s.hitFirst', { b: this.nm(first) }));
        foulVal = Math.max(foulVal, value(first), onValue);
      }
      for (const c of shot.potted) {
        if (c !== this.seqTarget) {
          foul = true;
          reasons.push(t('s.potted', { b: this.nm(c) }));
          foulVal = Math.max(foulVal, value(c), onValue);
        }
      }
      if (!foul && shot.potted.includes(this.seqTarget)) points = value(this.seqTarget);
    }
    if (shot.cuePotted) {
      foul = true;
      reasons.push(t('s.inOff'));
      foulVal = Math.max(foulVal, onValue === 7 && phase === 'colour' ? (nominated > 0 ? value(nominated) : 4) : onValue);
    }
    foulVal = Math.min(7, Math.max(4, foulVal));

    // colours come back unless legally potted in the final sequence
    for (const c of pottedColours) {
      const legalSeqPot = phase === 'sequence' && !foul && c === this.seqTarget;
      if (!legalSeqPot) respot.push(c);
    }

    const opp = 1 - this.player;
    let message = '';
    let detail = '';
    let continueTurn = false;
    if (foul) {
      this.scores[opp] += foulVal;
      message = t('s.foul', { n: foulVal });
      detail = reasons.join(' · ');
      this.endBreak();
      this.player = opp;
    } else if (points > 0) {
      this.scores[this.player] += points;
      this.currentBreak += points;
      this.highBreak[this.player] = Math.max(this.highBreak[this.player], this.currentBreak);
      continueTurn = true;
      message = t('s.score', { p: points, b: this.currentBreak });
      detail =
        phase === 'red'
          ? t('s.redsPotted', { n: pottedReds.length })
          : t('s.ballPotted', { b: this.nm(phase === 'colour' ? nominated : this.seqTarget) });
    } else {
      message = first !== null ? t('s.noScore') : t('s.miss');
      detail = t('s.toPlay', { p: this.nameOf(opp) });
      this.endBreak();
      this.player = opp;
    }

    // next phase
    const redsAfter = reds; // reds already removed from table in sim
    if (phase === 'red') {
      if (!foul && points > 0) this.phase = 'colour';
      else this.phase = redsAfter > 0 ? 'red' : 'sequence';
    } else if (phase === 'colour') {
      this.phase = redsAfter > 0 ? 'red' : 'sequence';
    }
    if (this.phase === 'sequence') {
      // respotted colours are still "on the table" for the purpose of the sequence
      let target = -1;
      for (let i = FIRST_COLOUR; i <= FIRST_COLOUR + 5; i++) {
        if (sim.balls[i].state === 'table' || respot.includes(i)) {
          target = i;
          break;
        }
      }
      this.seqTarget = target;
    }

    let frameOver = false;
    let winner = -1;
    if (this.phase === 'sequence' && this.seqTarget === -1) {
      if (this.scores[0] === this.scores[1]) {
        // re-spotted black
        respot.push(FIRST_COLOUR + 5);
        this.seqTarget = FIRST_COLOUR + 5;
        message = t('s.respotted');
        detail = t('s.respottedSub', { p: this.nameOf(this.player) });
        return {
          foul,
          foulPoints: foul ? foulVal : 0,
          message,
          detail,
          continueTurn: false,
          ballInHand: 'D',
          respot,
          frameOver: false,
          winner: -1,
          pointsScored: points,
        };
      }
      frameOver = true;
      winner = this.scores[0] > this.scores[1] ? 0 : 1;
      this.frames[winner]++;
      message = t('s.winsFrame', { p: this.nameOf(winner) });
      detail = `${this.scores[0]} – ${this.scores[1]}`;
    }

    return {
      foul,
      foulPoints: foul ? foulVal : 0,
      message,
      detail,
      continueTurn,
      ballInHand: shot.cuePotted ? 'D' : 'none',
      respot,
      frameOver,
      winner,
      pointsScored: points,
    };
  }

  sync(_sim: Simulator): void {}

  private endBreak(): void {
    this.currentBreak = 0;
  }

  respot(sim: Simulator, id: number): void {
    const idx = id - FIRST_COLOUR;
    const own = this.spots[idx];
    if (sim.isFree(own.x, own.z, id)) {
      sim.place(id, own.x, own.z);
      return;
    }
    for (let k = 5; k >= 0; k--) {
      const s = this.spots[k];
      if (sim.isFree(s.x, s.z, id)) {
        sim.place(id, s.x, s.z);
        return;
      }
    }
    // as near as possible to own spot, towards the top cushion, else back towards baulk
    for (let d = 0.001; d < 4; d += 0.001) {
      if (sim.isFree(own.x + d, own.z, id)) {
        sim.place(id, own.x + d, own.z);
        return;
      }
      if (sim.isFree(own.x - d, own.z, id)) {
        sim.place(id, own.x - d, own.z);
        return;
      }
    }
  }
}
