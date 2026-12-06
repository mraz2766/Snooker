import type { Simulator } from '../physics/Simulator';
import { ballName, type BallInfo, type Outcome, type RulesEngine, type ShotSummary } from './types';
import { spotOnLine } from './types';
import { snookered, snookeredFromD } from './snookerSight';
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
  nominated = -1;
  freeBall = false;
  mayReturn = false;
  blackChoice = false;
  replaceOffered = false;
  repeatedMisses = 0;

  private checkFree = false;
  fromHand = false;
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
    this.seqTarget = FIRST_COLOUR;
    this.nominated = -1;
    this.replaceOffered = false;
    this.repeatedMisses = 0;
    this.fromHand = this.freeBall = this.checkFree = this.mayReturn = this.blackChoice = false;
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
    if (this.nominated > 0) return (this.freeBall ? t('s.freeBall') + ' · ' : '') + this.nm(this.nominated);
    if (this.freeBall) return t('s.freeBall') + ' · ' + (this.phase === 'red' ? t('s.red') : this.nm(this.seqTarget));
    if (this.phase === 'red') return t('s.red');
    if (this.phase === 'colour') return t('s.anyColour');
    return this.nm(this.seqTarget);
  }

  targetColors(): string[] {
    if (this.nominated > 0) return [this.balls[this.nominated].color];
    if (this.phase === 'red') return [SNOOKER_COLORS.red];
    if (this.phase === 'colour') return COLOUR_HEX;
    return [COLOUR_HEX[this.seqTarget - FIRST_COLOUR]];
  }

  isLegalFirst(id: number): boolean {
    if (this.nominated > 0) return id === this.nominated;
    return this.on(id);
  }

  aimedColour(sim: Simulator, dirX: number, dirZ: number): number {
    const cue = sim.balls[0];
    let nearest = -1, best = -Infinity;
    for (const b of sim.balls) {
      if (b.id < FIRST_COLOUR || b.state !== 'table') continue;
      const dx = b.x - cue.x, dz = b.z - cue.z;
      const alignment = (dx * dirX + dz * dirZ) / Math.hypot(dx, dz);
      if (alignment > best) { best = alignment; nearest = b.id; }
    }
    return nearest;
  }

  on(id: number): boolean {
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
    const finalBlack = phase === 'sequence' && this.seqTarget === 21;
    const declared = this.nominated;
    const free = this.freeBall && declared > 0 && !this.on(declared) ? declared : -1;
    const contacts = shot.events.filter(e => e.type === 'touching');
    const away = contacts.find(e => e.away && this.isLegalFirst(e.id));
    const physicalHits = shot.simultaneous ?? (shot.firstHit === null ? [] : [shot.firstHit]);
    const hit = away?.id ?? (physicalHits.includes(free) ? free : shot.firstHit);
    const illegalSplit = !away && physicalHits.length > 1 && physicalHits.some(id =>
      free > 0 ? id !== free && !this.on(id) : phase !== 'red' || !this.on(id));
    const missedOn = hit === null || !this.isLegalFirst(hit);
    const off = shot.events.flatMap(e => e.type === 'offTable' ? [e.id] : []);
    const remaining = phase === 'sequence'
      ? this.balls.slice(this.seqTarget).reduce((sum,b) => sum + b.value, 0)
      : (reds + [...shot.potted, ...off].filter(id => id > 0 && id <= 15).length) * 8 + 27 + (phase === 'colour' ? 7 : 0);
    const leadBefore = Math.abs(this.scores[0] - this.scores[1]);
    const first = free > 0 && hit === free ? (phase === 'red' ? 1 : this.seqTarget) : hit;
    const pots = shot.potted.filter(id => id !== free);
    if (free > 0 && shot.potted.includes(free) && (phase === 'red' || !pots.includes(this.seqTarget)))
      pots.push(phase === 'red' ? 1 : this.seqTarget);
    const clearedByProxy = phase === 'sequence' && shot.potted.includes(free) && !shot.potted.includes(this.seqTarget);
    this.nominated = -1;
    this.mayReturn = this.freeBall = this.blackChoice = this.replaceOffered = false;
    const pottedReds = pots.filter((i) => i <= 15);
    const pottedColours = pots.filter((i) => i >= FIRST_COLOUR);
    let points = 0;
    const respot: number[] = [];
    let nominated = -1;

    const onValue = phase === 'red' ? 1 : phase === 'colour' ? (declared >= FIRST_COLOUR ? value(declared) : 4) : value(this.seqTarget);

    if (first === null) {
      foul = true;
      reasons.push(t('s.missedAll'));
      foulVal = Math.max(foulVal, onValue);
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
        nominated = declared >= FIRST_COLOUR ? declared : first;
        if (first !== nominated) {
          foul = true;
          reasons.push(t('s.hitFirst', { b: this.nm(first) }));
          foulVal = Math.max(foulVal, value(first), value(nominated));
        }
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
      for (const c of pots) {
        if (c !== this.seqTarget) {
          foul = true;
          reasons.push(t('s.potted', { b: this.nm(c) }));
          foulVal = Math.max(foulVal, value(c), onValue);
        }
      }
      if (!foul && pots.includes(this.seqTarget)) points = value(this.seqTarget);
    }
    if (contacts.some(e => !e.away) || (free > 0 && hit !== free)) {
      foul = true;
      reasons.push(t(contacts.some(e => !e.away) ? 's.touchFoul' : 's.wrongFree'));
    }
    if (illegalSplit) {
      foul = true;
      reasons.push(t('s.split'));
    }
    if (off.length) {
      foul = true;
      reasons.push(t('rules.offTable'));
    }
    if (free > 0 && !points && sim.balls[0].state === 'table' && sim.balls.filter(b => b.id && b.state === 'table').length > 2 &&
        snookered(sim, id => this.on(id), sim.balls[0].x, sim.balls[0].z, free)) {
      foul = true;
      reasons.push(t('s.freeSnooker'));
    }
    if (shot.cuePotted) {
      foul = true;
      reasons.push(t('s.inOff'));
      foulVal = Math.max(foulVal, onValue === 7 && phase === 'colour' ? (nominated > 0 ? value(nominated) : 4) : onValue);
    }
    if (foul) {
      points = 0;
      foulVal = Math.max(foulVal, onValue);
      for (const id of [...shot.potted, ...off, ...(away ? [away.id] : physicalHits), ...contacts.filter(e => !e.away).map(e => e.id)]) {
        if (id > 0) foulVal = Math.max(foulVal, id === free ? onValue : value(id));
      }
    }
    foulVal = Math.min(7, Math.max(4, foulVal));
    for (const id of [...new Set([...shot.potted, ...off])].sort((a,b) => b-a)) {
      if (id !== free && id < FIRST_COLOUR) continue;
      if (id === free || phase !== 'sequence' || foul || id !== this.seqTarget) respot.push(id);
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
        if (sim.balls[i].state === 'table' || respot.includes(i) || (clearedByProxy && i === this.seqTarget)) {
          target = i;
          break;
        }
      }
      this.seqTarget = target < 0 ? 21 : target;
    }

    let frameOver = false;
    let winner = -1;
    const nonStriker = 1 - this.player;
    const awardBlack = this.phase === 'sequence' && this.seqTarget === 21 && this.scores[nonStriker] - this.scores[this.player] > 7;
    if ((finalBlack && (foul || points > 0)) || awardBlack) {
      if (this.scores[0] === this.scores[1]) {
        // re-spotted black
        if (!respot.includes(21)) respot.push(21);
        this.endBreak();
        this.player = Math.random() < 0.5 ? 0 : 1;
        this.blackChoice = this.fromHand = true;
        this.checkFree = false;
        this.repeatedMisses = 0;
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
      this.seqTarget = 21;
      respot.length = 0;
      continueTurn = false;
      frameOver = true;
      winner = this.scores[0] > this.scores[1] ? 0 : 1;
      this.frames[winner]++;
      message = t('s.winsFrame', { p: this.nameOf(winner) });
      detail = `${this.scores[0]} – ${this.scores[1]}`;
    }

    const leadAfter = Math.abs(this.scores[0] - this.scores[1]);
    const remainingAfter = this.phase === 'sequence'
      ? this.balls.slice(this.seqTarget).reduce((sum, b) => sum + b.value, 0)
      : reds * 8 + 27 + (this.phase === 'colour' ? 7 : 0);
    this.replaceOffered = foul && !frameOver && missedOn &&
      (this.repeatedMisses > 0 || (leadBefore <= remaining && leadAfter <= remainingAfter));
    if (!this.replaceOffered) this.repeatedMisses = 0;
    if (this.replaceOffered && this.repeatedMisses >= 2) {
      winner = opp;
      this.frames[winner]++;
      frameOver = true;
      message = t('s.winsFrame', { p: this.nameOf(winner) });
      detail = t('s.threeMisses');
    }
    this.mayReturn = this.checkFree = foul && !frameOver;
    if (frameOver) this.replaceOffered = false;
    this.fromHand = shot.cuePotted || off.includes(0);
    return {
      foul,
      foulPoints: foul ? foulVal : 0,
      message,
      detail,
      continueTurn,
      ballInHand: this.fromHand && !frameOver ? 'D' : 'none',
      respot,
      frameOver,
      winner,
      pointsScored: points,
    };
  }

  sync(sim: Simulator): void {
    if (!this.checkFree) return;
    this.checkFree = false;
    const on = (id: number) => this.on(id);
    this.freeBall = this.fromHand ? snookeredFromD(sim, on, this.baulkX, this.dR) : snookered(sim, on);
  }

  private endBreak(): void {
    this.currentBreak = 0;
  }

  respot(sim: Simulator, id: number): void {
    if (id < FIRST_COLOUR) return;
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
    spotOnLine(sim, id, own.x, own.z, id >= 20);
  }
}
