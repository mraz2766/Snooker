import type { Simulator } from '../physics/Simulator';
import type { BallInfo, Outcome, RulesEngine, ShotSummary } from './types';
import { distinctRailBalls, spotOnLine } from './types';
import { POOL_COLORS } from './nineball';
import { t } from '../i18n';

export type Group = 'solid' | 'stripe';

const SOLIDS = [1, 2, 3, 4, 5, 6, 7];
const STRIPES = [9, 10, 11, 12, 13, 14, 15];

export class EightBallRules implements RulesEngine {
  readonly mode = 'eightball' as const;
  readonly balls: BallInfo[] = [];
  player = 0;
  scores: [number, number] = [0, 0];
  frames: [number, number] = [0, 0];
  currentBreak = 0;
  highBreak: [number, number] = [0, 0];
  frameNumber = 1;
  breakShot = true;
  behindHead = false;
  weakBreak = false;
  breakCuePosition: { x: number; z: number } | null = null;
  warnedBreak = false;
  /** group of player 0 / 1; null while the table is open */
  groups: [Group | null, Group | null] = [null, null];
  /** remaining balls per group (kept in sync with the table) */
  left = { solid: 7, stripe: 7 };
  private footX = 0;
  private headX = 0;
  nameOf = (i: number) => t('player', { n: i + 1 });

  constructor() {
    this.balls.push({ id: 0, key: 'cue', color: POOL_COLORS[0], value: 0 });
    for (let i = 1; i <= 15; i++) {
      const c = i === 8 ? '#141414' : POOL_COLORS[((i - 1) % 8) + 1];
      this.balls.push({ id: i, key: 'num', color: c, value: i, number: i, stripe: i > 8 });
    }
  }

  newFrame(sim: Simulator): void {
    const R = sim.spec.R;
    const { HL } = sim.table;
    this.footX = HL / 2;
    this.headX = -HL / 2;
    this.breakShot = true;
    this.behindHead = this.weakBreak = this.warnedBreak = false;
    this.breakCuePosition = null;
    this.groups = [null, null];
    sim.createBalls(16);
    // triangle, apex on the foot spot, 8 in the middle of row 3, a solid and a stripe in the back corners
    let seed = this.frameNumber * 7919 + 104729;
    const rnd = () => {
      seed = (seed * 9301 + 49297) % 233280;
      return seed / 233280;
    };
    const shuffle = (a: number[]) => {
      for (let i = a.length - 1; i > 0; i--) {
        const j = Math.floor(rnd() * (i + 1));
        [a[i], a[j]] = [a[j], a[i]];
      }
      return a;
    };
    const solids = shuffle([...SOLIDS]);
    const stripes = shuffle([...STRIPES]);
    const cornerSolid = solids.pop()!;
    const cornerStripe = stripes.pop()!;
    const rest = shuffle([...solids, ...stripes]);
    const leftCorner = rnd() < 0.5 ? cornerSolid : cornerStripe;
    const rightCorner = leftCorner === cornerSolid ? cornerStripe : cornerSolid;
    const gap = 0.0002;
    const dx = Math.sqrt(3) * (R + gap / 2);
    for (let r = 0; r < 5; r++) {
      for (let c = 0; c <= r; c++) {
        let id: number;
        if (r === 2 && c === 1) id = 8;
        else if (r === 4 && c === 0) id = leftCorner;
        else if (r === 4 && c === 4) id = rightCorner;
        else id = rest.pop()!;
        sim.place(id, this.footX + r * dx, (c - r / 2) * (2 * R + gap));
      }
    }
    sim.place(0, this.headX - 0.05, 0.1);
    this.scores = [0, 0];
    this.currentBreak = 0;
    this.player = (this.frameNumber - 1) % 2;
    this.sync(sim);
  }

  private groupOf(id: number): Group | null {
    if (id >= 1 && id <= 7) return 'solid';
    if (id >= 9 && id <= 15) return 'stripe';
    return null;
  }

  /** The group the current shooter must hit ('eight' once cleared, null on an open table). */
  private onFor(p: number): Group | 'eight' | null {
    const g = this.groups[p];
    if (!g) return null;
    return this.left[g] === 0 ? 'eight' : g;
  }

  targetLabel(): string {
    const on = this.onFor(this.player);
    if (this.breakShot) return t('e.break');
    if (on === null) return t('e.open');
    if (on === 'eight') return t('e.eight');
    return t(on === 'solid' ? 'e.solids' : 'e.stripes');
  }

  targetColors(): string[] {
    const on = this.onFor(this.player);
    if (on === 'eight') return ['#141414'];
    if (on === null) return [POOL_COLORS[1], POOL_COLORS[2], POOL_COLORS[3]];
    return (on === 'solid' ? SOLIDS : STRIPES).slice(0, 6).map((i) => this.balls[i].color);
  }

  /** Group text for the scoreboard under a player's name. */
  groupText(p: number): string {
    const g = this.groups[p];
    if (!g) return '';
    return t(g === 'solid' ? 'e.solidsLeft' : 'e.stripesLeft', { n: this.left[g] });
  }

  isLegalFirst(id: number): boolean {
    if (id < 1 || id > 15) return false;
    if (this.breakShot) return true;
    const on = this.onFor(this.player);
    if (on === null) return id !== 8;
    if (on === 'eight') return id === 8;
    return this.groupOf(id) === on;
  }

  ballInHandZone(): 'head' | 'anywhere' {
    return this.breakShot || this.behindHead ? 'head' : 'anywhere';
  }

  canPlaceCue(sim: Simulator, x: number, z: number): boolean {
    if (this.ballInHandZone() === 'head' && x >= this.headX) return false;
    return sim.isFree(x, z, 0);
  }

  kitchenTargets(sim: Simulator): number[] {
    if (!this.behindHead) return [];
    const legal = sim.balls.filter(b => b.state === 'table' && b.id !== 0 && this.isLegalFirst(b.id));
    if (!legal.length || legal.some(b => b.x >= this.headX)) return [];
    const nearest = Math.max(...legal.map(b => b.x));
    return legal.filter(b => nearest - b.x < 1e-7).map(b => b.id);
  }

  statusLine(): string {
    return t('e.status', { s: this.left.solid, t: this.left.stripe });
  }

  sync(sim: Simulator): void {
    let s = 0;
    let st = 0;
    for (const i of SOLIDS) if (sim.balls[i]?.state === 'table') s++;
    for (const i of STRIPES) if (sim.balls[i]?.state === 'table') st++;
    this.left = { solid: s, stripe: st };
  }

  evaluate(sim: Simulator, shot: ShotSummary): Outcome {
    const p = this.player;
    const opp = 1 - p;
    this.breakCuePosition = null;
    this.weakBreak = false;
    const wasBreak = this.breakShot;
    const onBefore = this.onFor(p);
    const first = shot.simultaneous?.find(id => this.isLegalFirst(id)) ?? shot.firstHit;
    this.breakShot = false;
    let foul = false;
    const reasons: string[] = [];
    if (shot.firstHit === null) {
      foul = true;
      reasons.push(t('n.noContact'));
    } else if (!wasBreak) {
      const fh = first!;
      const ok = onBefore === null ? fh !== 8 : onBefore === 'eight' ? fh === 8 : this.groupOf(fh) === onBefore;
      if (!ok) {
        foul = true;
        reasons.push(t('e.wrongFirst', { n: fh }));
      }
    }
    if (shot.cuePotted) {
      foul = true;
      reasons.push(t('n.scratch'));
    }
    const off = shot.events.flatMap(e => e.type === 'offTable' ? [e.id] : []);
    if (off.length) {
      foul = true;
      reasons.push(t('rules.offTable'));
    }
    if (wasBreak && shot.potted.includes(8)) {
      foul = true;
      reasons.push(t('e.blackBreak'));
      const cue = sim.balls[0];
      if (!shot.cuePotted && !off.includes(0) && cue.state === 'table') this.breakCuePosition = { x: cue.x, z: cue.z };
    }
    const strike = shot.events.find(e => e.type === 'strike');
    if (strike?.underCentre && shot.events.some(e => e.type === 'clearance')) {
      foul = true;
      reasons.push(t('e.lowJump'));
    }
    if (this.behindHead && shot.firstHit !== null) {
      const contact = shot.events.find(e => e.type === 'ball' && (e.a === 0 || e.b === 0));
      if ((strike?.dirX !== undefined && strike.dirX <= 0) || (contact?.type === 'ball' && (contact.a === 0 ? contact.bx : contact.ax) < this.headX &&
          !shot.events.some(e => e.type === 'headString' && e.id === 0 && !e.towardsHead && e.t <= contact.t))) {
        foul = true;
        reasons.push(t('e.kitchen'));
      }
    }
    if (wasBreak && !shot.potted.length && !shot.cuePotted && !off.length) {
      if (distinctRailBalls(shot) < 4) {
        foul = true;
        this.weakBreak = true;
        reasons.push(t('e.weakBreak'));
      }
    } else if (!wasBreak && !foul && shot.potted.length === 0 && !shot.cushionAfterContact) {
      foul = true;
      reasons.push(t('n.noRail'));
    }

    this.behindHead = wasBreak && foul && !this.weakBreak;
    const eight = shot.potted.includes(8) || off.includes(8);
    const respot: number[] = [];
    // ---- the 8-ball decides the frame (except on the break, where it is re-spotted)
    if (off.includes(8) || (eight && !wasBreak) || (this.warnedBreak && this.weakBreak)) {
      const legalWin = !foul && onBefore === 'eight';
      const winner = legalWin ? p : opp;
      this.frames[winner]++;
      this.sync(sim);
      return {
        foul: !legalWin,
        foulPoints: 0,
        message: t('n.winsRack', { p: this.nameOf(winner) }),
        detail: this.warnedBreak && this.weakBreak ? t('e.repeatWeak') : legalWin ? t('e.eightIn') : foul ? t('e.eightFoul') : t('e.eightEarly'),
        continueTurn: false,
        ballInHand: 'none',
        respot,
        frameOver: true,
        winner,
        pointsScored: 0,
      };
    }
    this.warnedBreak = false;
    if (eight) respot.push(8);

    // ---- groups are decided by the first legally potted ball after the break
    const pottedGroups = shot.potted.map((id) => this.groupOf(id)).filter((g): g is Group => g !== null);
    const firstGroup = this.groupOf(first ?? 0);
    let assignedNow = false;
    if (!foul && !wasBreak && this.groups[p] === null && firstGroup && pottedGroups.includes(firstGroup)) {
      const g = firstGroup;
      assignedNow = true;
      this.groups[p] = g;
      this.groups[opp] = g === 'solid' ? 'stripe' : 'solid';
    }
    this.sync(sim);

    let message: string;
    let detail: string;
    let continueTurn = false;
    const own = this.groups[p];
    const pottedOwn = own ? pottedGroups.filter((g) => g === own).length : (wasBreak ? pottedGroups.length : 0);
    if (foul) {
      message = t('n.foul');
      detail = reasons.join(' · ');
    } else if (wasBreak) {
      continueTurn = shot.potted.length > 0;
      message = continueTurn ? t('e.goodBreak', { n: shot.potted.length }) : t('e.breakDone');
      detail = continueTurn ? t('e.openTable') : t('n.toShoot', { p: this.nameOf(opp) });
    } else if (pottedOwn > 0) {
      continueTurn = true;
      message = t('n.potted', { list: shot.potted.filter((i) => i !== 8).join('、') });
      detail = assignedNow ? t('e.assigned', { g: t(own === 'solid' ? 'e.solids' : 'e.stripes') }) : t('n.again');
    } else {
      message = shot.potted.length ? t('e.pottedTheirs') : t('n.safe');
      detail = t('n.toShoot', { p: this.nameOf(opp) });
    }
    if (continueTurn) {
      this.currentBreak += pottedOwn || shot.potted.length;
      this.scores[p] += pottedOwn;
    } else {
      this.player = opp;
      this.currentBreak = 0;
    }
    return {
      foul,
      foulPoints: 0,
      message,
      detail,
      continueTurn,
      ballInHand: foul ? this.ballInHandZone() : 'none',
      respot,
      frameOver: false,
      winner: -1,
      pointsScored: continueTurn ? pottedOwn : 0,
    };
  }

  respot(sim: Simulator, id: number): void {
    spotOnLine(sim, id, this.footX, 0);
  }
}
