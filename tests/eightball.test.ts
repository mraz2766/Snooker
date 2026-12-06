import { describe, expect, it } from 'vitest';
import { Simulator, type SimEvent } from '../src/physics/Simulator';
import { EIGHTBALL_SPEC } from '../src/physics/specs';
import { EightBallRules } from '../src/rules/eightball';
import type { ShotSummary } from '../src/rules/types';

function setup() {
  const sim = new Simulator(EIGHTBALL_SPEC);
  const rules = new EightBallRules();
  rules.newFrame(sim);
  return { sim, rules };
}

function pot(sim: Simulator, ...ids: number[]) {
  for (const id of ids) sim.balls[id].state = 'pocketed';
}

function shot(s: Partial<ShotSummary>): ShotSummary {
  return { events: [], firstHit: null, potted: [], cuePotted: false, cushionAfterContact: false, ...s };
}

const rails = (...ids: number[]): SimEvent[] =>
  ids.map((id) => ({ type: 'cushion', t: 0, id, speed: 1, x: 0, z: 0, jaw: false, pocket: -1 }));

describe('Chinese eight-ball rules', () => {
  it('racks 15 balls with the 8 in the centre of the third row and the cue behind the head string', () => {
    const { sim } = setup();
    const onTable = sim.balls.filter((b) => b.state === 'table');
    expect(onTable.length).toBe(16);
    const eight = sim.balls[8];
    expect(Math.abs(eight.z)).toBeLessThan(1e-6);
    expect(eight.x).toBeGreaterThan(sim.table.HL / 2);
    expect(sim.balls[0].x).toBeLessThan(-sim.table.HL / 2);
  });

  it('a break that pots nothing and drives fewer than 4 balls to a cushion is a foul', () => {
    const { sim, rules } = setup();
    const o = rules.evaluate(sim, shot({ firstHit: 1, events: rails(1, 2, 3) }));
    expect(o.foul).toBe(true);
    expect(o.ballInHand).toBe('anywhere');
    expect(rules.player).toBe(1);
  });

  it('a break with 4 balls to a cushion is legal and leaves an open table', () => {
    const { sim, rules } = setup();
    const o = rules.evaluate(sim, shot({ firstHit: 1, events: rails(1, 2, 3, 4) }));
    expect(o.foul).toBe(false);
    expect(o.continueTurn).toBe(false);
    expect(rules.groups).toEqual([null, null]);
  });

  it('the 8 potted on the break is re-spotted and does not end the rack', () => {
    const { sim, rules } = setup();
    pot(sim, 8, 3);
    const o = rules.evaluate(sim, shot({ firstHit: 1, potted: [8, 3] }));
    expect(o.frameOver).toBe(false);
    expect(o.respot).toContain(8);
    expect(o).toMatchObject({ foul: true, continueTurn: false, ballInHand: 'head', pointsScored: 0 });
    expect(rules.player).toBe(1);
    // the break pot does not assign groups
    expect(rules.groups).toEqual([null, null]);
  });

  it('the first legal pot on an open table assigns groups', () => {
    const { sim, rules } = setup();
    rules.evaluate(sim, shot({ firstHit: 1, events: rails(1, 2, 3, 4) })); // player 1 → 2
    expect(rules.player).toBe(1);
    pot(sim, 11);
    const o = rules.evaluate(sim, shot({ firstHit: 11, potted: [11] }));
    expect(o.foul).toBe(false);
    expect(o.continueTurn).toBe(true);
    expect(rules.groups).toEqual(['solid', 'stripe']);
    expect(rules.left.stripe).toBe(6);
  });

  it('hitting the opponent group first is a foul with ball in hand', () => {
    const { sim, rules } = setup();
    rules.breakShot = false;
    rules.groups = ['solid', 'stripe'];
    const o = rules.evaluate(sim, shot({ firstHit: 12, cushionAfterContact: true }));
    expect(o.foul).toBe(true);
    expect(o.ballInHand).toBe('anywhere');
    expect(rules.player).toBe(1);
  });

  it('no pot and no cushion after contact is a foul', () => {
    const { sim, rules } = setup();
    rules.breakShot = false;
    rules.groups = ['solid', 'stripe'];
    const o = rules.evaluate(sim, shot({ firstHit: 2 }));
    expect(o.foul).toBe(true);
  });

  it('potting the 8 before clearing the group loses the rack', () => {
    const { sim, rules } = setup();
    rules.breakShot = false;
    rules.groups = ['solid', 'stripe'];
    pot(sim, 8);
    const o = rules.evaluate(sim, shot({ firstHit: 2, potted: [8], cushionAfterContact: true }));
    expect(o.frameOver).toBe(true);
    expect(o.winner).toBe(1);
  });

  it('potting the 8 legally after clearing the group wins the rack', () => {
    const { sim, rules } = setup();
    rules.breakShot = false;
    rules.groups = ['solid', 'stripe'];
    pot(sim, 1, 2, 3, 4, 5, 6, 7);
    rules.sync(sim);
    expect(rules.isLegalFirst(8)).toBe(true);
    expect(rules.isLegalFirst(3)).toBe(false);
    pot(sim, 8);
    const o = rules.evaluate(sim, shot({ firstHit: 8, potted: [8] }));
    expect(o.frameOver).toBe(true);
    expect(o.winner).toBe(0);
    expect(rules.frames).toEqual([1, 0]);
  });

  it('potting the 8 with a scratch loses even after clearing', () => {
    const { sim, rules } = setup();
    rules.breakShot = false;
    rules.groups = ['solid', 'stripe'];
    pot(sim, 1, 2, 3, 4, 5, 6, 7, 8, 0);
    rules.sync(sim);
    const o = rules.evaluate(sim, shot({ firstHit: 8, potted: [8], cuePotted: true }));
    expect(o.frameOver).toBe(true);
    expect(o.winner).toBe(1);
  });
});
