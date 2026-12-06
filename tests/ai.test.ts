import { describe, expect, it } from 'vitest';
import { Simulator } from '../src/physics/Simulator';
import { NINEBALL_SPEC, SNOOKER_SPEC, cueSpeedFromPower, type TableSpec } from '../src/physics/specs';
import { predictShot } from '../src/physics/predict';
import { SnookerRules } from '../src/rules/snooker';
import { NineBallRules } from '../src/rules/nineball';
import type { RulesEngine } from '../src/rules/types';
import { AIPlayer, type AIContext, type AIPlan } from '../src/game/AI';

function ctxFor(sim: Simulator, rules: RulesEngine, spec: TableSpec, make: () => RulesEngine): AIContext {
  return {
    sim,
    rules,
    spec,
    placing: false,
    breakShot: false,
    canPlace: (s, x, z) => rules.canPlaceCue(s, x, z),
    minElev: () => 0,
    cloneRules: () => Object.assign(make(), JSON.parse(JSON.stringify(rules))),
  };
}

function runPlan(gen: Generator<void, AIPlan, void>): AIPlan {
  let r = gen.next();
  while (!r.done) r = gen.next();
  return r.value;
}

function play(sim: Simulator, spec: TableSpec, plan: AIPlan) {
  return predictShot(sim, {
    dirX: Math.cos(plan.yaw),
    dirZ: Math.sin(plan.yaw),
    cueSpeed: cueSpeedFromPower(spec, plan.power),
    side: plan.side,
    height: plan.height,
    elevation: 0,
  });
}

describe('computer opponent', () => {
  it('pots an easy red into a corner', () => {
    const sim = new Simulator(SNOOKER_SPEC);
    const rules = new SnookerRules();
    rules.newFrame(sim);
    const { HL, HW } = sim.table;
    for (let id = 2; id <= 15; id++) sim.balls[id].state = 'pocketed';
    sim.place(1, HL - 0.22, HW - 0.22);
    sim.place(0, HL - 0.62, HW - 0.6);
    rules.sync(sim);
    const ai = new AIPlayer('master');
    const plan = runPlan(ai.think(ctxFor(sim, rules, SNOOKER_SPEC, () => new SnookerRules())));
    expect(plan.kind).toBe('pot');
    expect(plan.target).toBe(1);
    const pred = play(sim, SNOOKER_SPEC, plan);
    expect(pred.firstHit).toBe(1);
    expect(pred.potted.map((p) => p.id)).toContain(1);
    expect(pred.potted.map((p) => p.id)).not.toContain(0);
  });

  it('9-ball: plays the lowest ball first', () => {
    const sim = new Simulator(NINEBALL_SPEC);
    const rules = new NineBallRules();
    rules.newFrame(sim);
    const { HL } = sim.table;
    for (let id = 1; id <= 9; id++) sim.balls[id].state = 'pocketed';
    sim.balls[3].state = 'table';
    sim.balls[9].state = 'table';
    sim.place(3, 0.3, 0.25);
    sim.place(9, -0.4, -0.3);
    sim.place(0, -HL / 2, 0.1);
    rules.breakShot = false;
    rules.sync(sim);
    const ai = new AIPlayer('pro');
    const plan = runPlan(ai.think(ctxFor(sim, rules, NINEBALL_SPEC, () => new NineBallRules())));
    const pred = play(sim, NINEBALL_SPEC, plan);
    expect(pred.firstHit).toBe(3);
  });

  it('execution noise grows as the level drops', () => {
    const plan: AIPlan = { yaw: 0, power: 0.5, side: 0, height: 0, place: null, kind: 'pot', target: 1, pocket: 0, score: 0 };
    const spread = (lv: 'amateur' | 'master') => {
      const ai = new AIPlayer(lv);
      let s = 0;
      for (let i = 0; i < 400; i++) s += Math.abs(ai.perturb(plan).yaw);
      return s / 400;
    };
    expect(spread('amateur')).toBeGreaterThan(spread('master') * 4);
  });
});
