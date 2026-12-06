import { describe, expect, it } from 'vitest';
import { Simulator, type SimEvent } from '../src/physics/Simulator';
import { EIGHTBALL_SPEC, NINEBALL_SPEC, SNOOKER_SPEC } from '../src/physics/specs';
import { EightBallRules } from '../src/rules/eightball';
import { NineBallRules } from '../src/rules/nineball';
import { SnookerRules } from '../src/rules/snooker';
import { snookered, snookeredFromD } from '../src/rules/snookerSight';
import { summarise } from '../src/rules/types';
import { captureTable, restoreTable } from '../src/game/Practice';

const hit = (id: number, t = 1): SimEvent => ({
  type: 'ball', t, a: 0, b: id, speed: 1, x: 0, z: 0, ax: 0, az: 0, bx: 0, bz: 0,
});
const rail = (id: number, t = 2): SimEvent => ({ type: 'cushion', id, t, speed: 1, x: 0, z: 0, jaw: false, pocket: -1 });
const pot = (id: number): SimEvent => ({ type: 'pocket', t: 2, id, pocket: 3, speed: 1 });
const cross = (id: number): SimEvent => ({ type: 'headString', t: 2, id, towardsHead: true });
const off = (id: number): SimEvent => ({ type: 'offTable', t: 2, id });
const stroke = (...events: SimEvent[]) => summarise(events);

function table<R extends EightBallRules | NineBallRules | SnookerRules>(r: R) {
  const s = new Simulator(r.mode === 'eightball' ? EIGHTBALL_SPEC : r.mode === 'nineball' ? NINEBALL_SPEC : SNOOKER_SPEC);
  r.newFrame(s);
  const play = (...events: SimEvent[]) => {
    for (const e of events) if (e.type === 'pocket' || e.type === 'offTable') s.remove(e.id);
    const out = r.evaluate(s, stroke(...events));
    for (const id of out.respot) r.respot(s, id);
    r.sync(s);
    return out;
  };
  return { s, r, play };
}

describe('Chinese eight-ball decisions', () => {
  it.each([false, true])('spots the break eight and switches to kitchen hand, scratch=%s', scratch => {
    const { s, r, play } = table(new EightBallRules());
    const o = play(hit(3), pot(8), ...(scratch ? [pot(0)] : []));
    expect(o).toMatchObject({ foul: true, frameOver: false, respot: [8], ballInHand: 'head', pointsScored: 0 });
    expect(r.player).toBe(1);
    expect(r.groups).toEqual([null, null]);
    expect(r.canPlaceCue(s, 0, 0)).toBe(false);
    expect(r.breakCuePosition !== null).toBe(!scratch);
    expect(s.balls[8].state).toBe('table');
  });
  it('keeps the table open after a cross-group combination', () => {
    const { r, play } = table(new EightBallRules());
    r.breakShot = false;
    expect(play(hit(4), pot(12))).toMatchObject({ foul: false, continueTurn: false });
    expect(r.groups).toEqual([null, null]);
    expect(r.player).toBe(1);
  });
  it('awards a split hit to the legal group and ignores rails before contact', () => {
    const { r, play } = table(new EightBallRules());
    r.breakShot = false;
    r.groups = ['solid', 'stripe'];
    expect(play(hit(9), hit(1), rail(0)).foul).toBe(false);
    expect(play(rail(0, 0.7), hit(9)).foul).toBe(true);
  });
  it('loses on the last group ball and eight together, or on an eight off the table', () => {
    for (const offTable of [false, true]) {
      const { s, r, play } = table(new EightBallRules());
      r.breakShot = false;
      r.groups = ['solid', 'stripe'];
      for (let i = 1; i <= 6; i++) s.remove(i);
      r.sync(s);
      expect(play(hit(7), pot(7), offTable ? off(8) : pot(8))).toMatchObject({ frameOver: true, winner: 1 });
    }
  });
  it('treats a frozen rail as a new cushion only after the ball leaves and returns', () => {
    const { s, r } = table(new EightBallRules());
    r.breakShot = false;
    for (let i = 2; i <= 15; i++) s.remove(i);
    const z = s.table.HW - s.spec.R;
    s.place(1, .3, z);
    s.place(0, .3, z - .14);
    s.strike({ dirX: 0, dirZ: 1, side: 0, height: 0, elevation: 0, cueSpeed: 1.6 });
    s.advance(.3);
    expect(s.events.some(e => e.type === 'cushion' && e.id === 1 && e.frozen)).toBe(true);
    expect(summarise(s.events).cushionAfterContact).toBe(false);
    s.place(1, .3, z - .006);
    s.place(0, .3, z - .14);
    s.events = [];
    s.strike({ dirX: 0, dirZ: 1, side: 0, height: 0, elevation: 0, cueSpeed: 1.6 });
    s.advance(.3);
    expect(summarise(s.events).cushionAfterContact).toBe(true);
  });
  it('gives the re-break warning effect only on a repeated weak break', () => {
    const { r, play } = table(new EightBallRules());
    r.warnedBreak = true;
    expect(play(hit(4), rail(1), rail(1), rail(0))).toMatchObject({ foul: true, winner: 1, frameOver: true });
  });
});

describe('WPA nine-ball decisions', () => {
  it('places the nine on the spot and one at the front', () => {
    const { s } = table(new NineBallRules());
    expect(s.balls[9].x).toBeCloseTo(s.table.HL / 2);
    expect(s.balls[1].x).toBeLessThan(s.balls[9].x);
    expect(s.balls[0].x).toBeLessThan(-s.table.HL / 2);
  });
  it('requires distinct object balls at a rail on a dry break', () => {
    const { play } = table(new NineBallRules());
    expect(play(hit(1), rail(1), rail(0), rail(1), rail(2), rail(3), cross(1), cross(2), cross(3)))
      .toMatchObject({ foul: true, ballInHand: 'anywhere' });
  });
  it('spots the nine on an otherwise legal break with fewer than three distinct balls and permits a pass back', () => {
    const { r, play } = table(new NineBallRules());
    expect(play(hit(1), cross(1), cross(1), cross(9), pot(9))).toMatchObject({ foul: false, frameOver: false, respot: [9] });
    expect(r.passOption).toBe('break');
    expect(r.canPush).toBe(false);
    r.passBack();
    expect([r.player, r.canPush]).toEqual([0, true]);
  });
  it('a nine on a legal three-ball break wins, and simultaneous first contact may include the lowest', () => {
    const { play } = table(new NineBallRules());
    expect(play(hit(2), hit(1), cross(2), cross(1), pot(9))).toMatchObject({ foul: false, frameOver: true, winner: 0 });
  });
  it('waives first contact and rail only on the declared push out', () => {
    const { r, play } = table(new NineBallRules());
    play(hit(1), pot(1), cross(2), cross(5));
    expect(r.canPush).toBe(true);
    r.pushing = true;
    expect(play(pot(9))).toMatchObject({ foul: false, ballInHand: 'none', respot: [9], continueTurn: false });
    expect(r.passOption).toBe('push');
    r.passBack();
    expect(r.canPush).toBe(false);
    expect(play().foul).toBe(true);
  });
  it('a scratch on a push is still a foul', () => {
    const { r, play } = table(new NineBallRules());
    r.breakShot = false;
    r.canPush = r.pushing = true;
    expect(play(pot(0))).toMatchObject({ foul: true, ballInHand: 'anywhere' });
    expect(r.passOption).toBeNull();
  });
  it('tracks three consecutive fouls by player across visits, including off-table fouls', () => {
    const { r, play } = table(new NineBallRules());
    r.breakShot = false;
    for (let i = 0; i < 2; i++) {
      expect(play(hit(2), off(5 + i)).frameOver).toBe(false);
      expect(play(hit(1), rail(0)).foul).toBe(false);
    }
    expect(r.consecutiveFouls).toEqual([2, 0]);
    expect(play()).toMatchObject({ frameOver: true, winner: 1, ballInHand: 'none' });
  });
  it('clears a prior foul when the same player next plays legally', () => {
    const { r, play } = table(new NineBallRules());
    r.breakShot = false;
    play(); play();
    play(hit(1), rail(0));
    expect(r.consecutiveFouls).toEqual([0, 1]);
  });
});

describe('snooker adjudication', () => {
  it('uses the declared colour and awards the higher of the ball on and ball involved', () => {
    const { r, play } = table(new SnookerRules());
    r.phase = 'colour'; r.nominated = 21;
    expect(play(hit(16), pot(16))).toMatchObject({ foul: true, pointsScored: 0, foulPoints: 7, respot: [16] });
    expect(r.scores).toEqual([0, 7]);
  });
  it('allows simultaneous reds but penalises simultaneous red and black at seven', () => {
    const { play } = table(new SnookerRules());
    expect(play(hit(1), hit(2)).foul).toBe(false);
    expect(play(hit(1), hit(21))).toMatchObject({ foul: true, foulPoints: 7 });
  });
  it('allows playing away from a touching ball on, and penalises moving a touching black', () => {
    const { play } = table(new SnookerRules());
    expect(play({ type: 'touching', t: 0, id: 2, away: true }, hit(21)).foul).toBe(false);
    expect(play({ type: 'touching', t: 0, id: 21, away: false }, hit(1))).toMatchObject({ foul: true, foulPoints: 7 });
  });
  it('values a nominated free ball as a red and counts an actual red as well', () => {
    const { r, play } = table(new SnookerRules());
    r.freeBall = true; r.nominated = 21;
    expect(play(hit(21), hit(4), pot(21), pot(4))).toMatchObject({ foul: false, pointsScored: 2, respot: [21] });
    expect(r.phase).toBe('colour');
  });
  it.each([false, true])('scores a colour only once when played via a free ball, real yellow potted=%s', alsoYellow => {
    const { s, r, play } = table(new SnookerRules());
    for (let i = 1; i <= 15; i++) s.remove(i);
    r.phase = 'sequence'; r.seqTarget = 16; r.freeBall = true; r.nominated = 19;
    expect(play(hit(19), pot(19), ...(alsoYellow ? [pot(16)] : []))).toMatchObject({ pointsScored: 2, respot: [19] });
    expect(r.seqTarget).toBe(alsoYellow ? 17 : 16);
  });
  it('spots colours in descending order and leaves reds off after a foul', () => {
    const { play } = table(new SnookerRules());
    expect(play(hit(1), pot(1), pot(16), pot(20), off(21))).toMatchObject({ foulPoints: 7, pointsScored: 0, respot: [21, 20, 16] });
  });
  it.each([false, true])('ends the frame on a final black foul or re-spots for a tie, tie=%s', tie => {
    const { r, s, play } = table(new SnookerRules());
    for (let i = 1; i < 21; i++) s.remove(i);
    r.phase = 'sequence'; r.seqTarget = 21; r.scores = [tie ? 7 : 0, 0];
    expect(play(pot(0))).toMatchObject(tie
      ? { frameOver: false, ballInHand: 'D', respot: [21] }
      : { frameOver: true, winner: 1, foulPoints: 7 });
    expect(r.blackChoice).toBe(tie);
  });
  it('warned third miss from the restored full-ball position loses the frame', () => {
    const { r, play } = table(new SnookerRules());
    expect(play()).toMatchObject({ foul: true, frameOver: false });
    expect(r.replaceOffered).toBe(true);
    r.repeatedMisses = 2;
    expect(play()).toMatchObject({ foul: true, frameOver: true, winner: 0 });
  });
  it('judges access to both extreme edges and excludes fellow reds as snookering balls', () => {
    const { r, s } = table(new SnookerRules());
    for (let i = 1; i <= 21; i++) s.remove(i);
    s.place(1, .65, 0); s.place(0, 0, 0); s.place(21, .32, .05);
    expect(snookered(s, id => r.on(id))).toBe(true);
    s.remove(21); s.place(2, .32, .05);
    expect(snookered(s, id => r.on(id))).toBe(false);
  });
  it('considers placements across the D and recognises a fully screened target', () => {
    const { s, r } = table(new SnookerRules());
    for (let i = 1; i <= 21; i++) s.remove(i);
    const baulk = -s.table.HL + s.spec.baulkFromBottom;
    s.place(0, baulk, 0);
    s.place(1, baulk + .6, 0);
    s.place(21, baulk + .2, 0);
    expect(snookered(s, id => r.on(id))).toBe(true);
    expect(snookeredFromD(s, id => r.on(id), baulk, s.spec.dRadius)).toBe(false);
    for (let i = 16; i <= 21; i++) s.place(i, baulk + .35, (i - 18.5) * .06);
    expect(snookeredFromD(s, id => r.on(id), baulk, s.spec.dRadius)).toBe(true);
  });
  it('withholds a miss when the foul removes a red and leaves a player needing penalty points', () => {
    const { s, r, play } = table(new SnookerRules());
    for (let i = 2; i <= 15; i++) s.remove(i);
    r.scores = [0, 25];
    expect(play(hit(16), pot(1))).toMatchObject({ foul: true, foulPoints: 4 });
    expect(r.replaceOffered).toBe(false);
  });
  it('loading an old practice position resets newer decision state', () => {
    const { s, r } = table(new NineBallRules());
    const save = captureTable('nineball', s, r);
    const old = JSON.parse(save.rules);
    delete old.consecutiveFouls; delete old.pushing;
    save.rules = JSON.stringify(old);
    r.consecutiveFouls = [2, 1]; r.pushing = true;
    expect(restoreTable(save, s, r)).toBe(true);
    expect(r.consecutiveFouls).toEqual([0, 0]);
    expect(r.pushing).toBe(false);
  });
});
