import { SnookerRules } from '../rules/snooker';
import type { Simulator, StrikeParams } from '../physics/Simulator';
import { cueSpeedFromPower, type TableSpec } from '../physics/specs';
import { summarise, type Outcome, type RulesEngine } from '../rules/types';

/**
 * Computer opponent. It plans with the same physics engine the game runs on: candidate shots are
 * generated geometrically (ghost-ball pots, thickness-varied safeties), then each is simulated in
 * full and judged by the real rules engine on a copy of the table. Pots are scored by points and the
 * next shot left; safeties by how hard the leave is for the opponent. Skill only affects how many
 * options it explores and how accurately it delivers the cue (aim / power error).
 */

export type AILevel = 'amateur' | 'pro' | 'master';
export const AI_LEVELS: AILevel[] = ['amateur', 'pro', 'master'];

interface LevelCfg {
  aimSigmaDeg: number;
  powerSigma: number;
  potCandidates: number;
  safetyTargets: number;
  refine: boolean;
  positionWeight: number;
}

const CFG: Record<AILevel, LevelCfg> = {
  amateur: { aimSigmaDeg: 0.45, powerSigma: 0.08, potCandidates: 4, safetyTargets: 2, refine: false, positionWeight: 0.3 },
  pro: { aimSigmaDeg: 0.14, powerSigma: 0.035, potCandidates: 7, safetyTargets: 4, refine: true, positionWeight: 1 },
  master: { aimSigmaDeg: 0.05, powerSigma: 0.015, potCandidates: 10, safetyTargets: 5, refine: true, positionWeight: 1.4 },
};

export interface AIPlan {
  yaw: number;
  power: number;
  side: number;
  height: number;
  place: { x: number; z: number } | null;
  kind: 'pot' | 'safety' | 'break';
  target: number;
  pocket: number;
  score: number;
}

export interface AIContext {
  sim: Simulator;
  rules: RulesEngine;
  spec: TableSpec;
  placing: boolean;
  breakShot: boolean;
  canPlace: (sim: Simulator, x: number, z: number) => boolean;
  /** Minimum cue elevation (degrees) for a cue ball position, aim and tip height. */
  minElev: (sim: Simulator, yaw: number, height: number) => number;
  cloneRules: () => RulesEngine;
}

interface PotOption {
  target: number;
  pocket: number;
  yaw: number;
  cut: number;
  dCue: number;
  dObj: number;
  ease: number;
}

const DEG = Math.PI / 180;

/** Is the straight corridor (width 2R) from a to b free of balls other than `ignore`? */
function clearPath(sim: Simulator, ax: number, az: number, bx: number, bz: number, ignore: number[]): boolean {
  const R = sim.spec.R;
  const ex = bx - ax;
  const ez = bz - az;
  const l2 = ex * ex + ez * ez || 1e-12;
  for (const b of sim.balls) {
    if (b.state !== 'table' || ignore.includes(b.id)) continue;
    let t = ((b.x - ax) * ex + (b.z - az) * ez) / l2;
    if (t <= 0 || t >= 1) continue;
    t = Math.max(0, Math.min(1, t));
    const d = Math.hypot(ax + ex * t - b.x, az + ez * t - b.z);
    if (d < 2 * R - 1e-4) return false;
  }
  return true;
}

/** Geometric pot options for a cue-ball position (no physics): used for ranking and position play. */
export function potOptions(sim: Simulator, cbx: number, cbz: number, targets: number[]): PotOption[] {
  const R = sim.spec.R;
  const out: PotOption[] = [];
  for (const id of targets) {
    const ob = sim.balls[id];
    if (ob.state !== 'table') continue;
    for (const p of sim.table.pockets) {
      // aim a little inside the mouth
      const inset = p.kind === 'middle' ? R * 1.2 : R * 0.6;
      const ax = p.mx + p.ax * inset;
      const az = p.mz + p.az * inset;
      let dx = ax - ob.x;
      let dz = az - ob.z;
      const dObj = Math.hypot(dx, dz);
      if (dObj < 1e-4) continue;
      dx /= dObj;
      dz /= dObj;
      const entry = dx * p.ax + dz * p.az;
      if (entry < (p.kind === 'middle' ? Math.cos(52 * DEG) : Math.cos(58 * DEG))) continue;
      const gx = ob.x - dx * 2 * R;
      const gz = ob.z - dz * 2 * R;
      let vx = gx - cbx;
      let vz = gz - cbz;
      const dCue = Math.hypot(vx, vz);
      if (dCue < 1e-4) continue;
      vx /= dCue;
      vz /= dCue;
      const cosCut = vx * dx + vz * dz;
      if (cosCut < Math.cos(80 * DEG)) continue;
      if (!clearPath(sim, cbx, cbz, gx, gz, [0, id])) continue;
      if (!clearPath(sim, ob.x, ob.z, ax, az, [0, id])) continue;
      const cut = Math.acos(Math.min(1, cosCut));
      // difficulty grows with cut, object-ball distance, and cue-ball distance (aim error leverage)
      const ease = Math.pow(cosCut, 2.2) * entry / (1 + dObj * 0.9 + dCue * 0.45 + dObj * dCue * 0.6);
      out.push({ target: id, pocket: p.id, yaw: Math.atan2(vz, vx), cut, dCue, dObj, ease });
    }
  }
  return out.sort((a, b) => b.ease - a.ease);
}

function gauss(): number {
  let u = 0;
  let v = 0;
  while (u === 0) u = Math.random();
  while (v === 0) v = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

interface Eval {
  score: number;
  potted: boolean;
}

export class AIPlayer {
  level: AILevel;

  constructor(level: AILevel = 'pro') {
    this.level = level;
  }

  /** Execution error for the chosen plan (aim and power). */
  perturb(plan: AIPlan): { yaw: number; power: number } {
    const c = CFG[this.level];
    return {
      yaw: plan.yaw + gauss() * c.aimSigmaDeg * DEG,
      power: Math.min(1, Math.max(0.03, plan.power * (1 + gauss() * c.powerSigma))),
    };
  }

  /** Cooperative planner: yields between simulations so the game keeps rendering. */
  *think(ctx: AIContext): Generator<void, AIPlan, void> {
    const cfg = CFG[this.level];
    const me = ctx.rules.player;
    const sim = ctx.sim.clone();
    let place: { x: number; z: number } | null = null;
    if (ctx.placing) {
      place = this.choosePlacement(ctx, sim);
      sim.place(0, place.x, place.z);
      yield;
    }
    const cb = sim.balls[0];
    const legal = sim.balls.filter((b) => b.id !== 0 && b.state === 'table' && ctx.rules.isLegalFirst(b.id)).map((b) => b.id);

    // 9-ball break: full and hard into the 1-ball with a touch of stun
    if (ctx.breakShot && ctx.spec.mode !== 'snooker') {
      // the apex ball is the one nearest the foot spot
      const fx = sim.table.HL / 2;
      let apex = sim.balls[1];
      for (const b of sim.balls) if (b.id !== 0 && b.state === 'table' && Math.hypot(b.x - fx, b.z) < Math.hypot(apex.x - fx, apex.z)) apex = b;
      const one = ctx.spec.mode === 'nineball' ? sim.balls[1] : apex;
      return {
        yaw: Math.atan2(one.z - cb.z, one.x - cb.x),
        power: 0.93,
        side: 0,
        height: -0.12,
        place,
        kind: 'break',
        target: one.id,
        pocket: -1,
        score: 0,
      };
    }

    function* evaluate(yaw: number, power: number, side: number, height: number): Generator<void, Eval, void> {
      const elev = ctx.minElev(sim, yaw, height);
      const params: StrikeParams = {
        dirX: Math.cos(yaw),
        dirZ: Math.sin(yaw),
        cueSpeed: cueSpeedFromPower(ctx.spec, power),
        side,
        height,
        elevation: elev * DEG,
      };
      const result = sim.clone();
      result.strike(params);
      // Only the final layout and events are scored. Yield inside long candidates
      // so a hard break cannot occupy a whole render frame.
      for (let i = 0; i < 2160 && !result.settled; i++) {
        result.advance(1 / 240);
        if (i % 32 === 31) yield;
      }
      const rules = ctx.cloneRules();
      if (rules instanceof SnookerRules && rules.phase === 'colour' && rules.nominated < 0)
        rules.nominated = rules.aimedColour(sim, params.dirX, params.dirZ);
      const summary = summarise(result.events);
      const out: Outcome = rules.evaluate(result, summary);
      for (const id of out.respot) rules.respot(result, id);
      rules.sync(result);
      if (out.frameOver) return { score: out.winner === me ? 10000 : -10000, potted: out.winner === me };
      let score = 0;
      if (out.foul) score -= 80 + out.foulPoints * 10;
      const fc = result.balls[0];
      if (out.continueTurn) {
        score += 120 + out.pointsScored * 7;
        if (fc.state === 'table') {
          const next = result.balls.filter((b) => b.id !== 0 && b.state === 'table' && rules.isLegalFirst(b.id)).map((b) => b.id);
          const opts = potOptions(result, fc.x, fc.z, next);
          // reward the best follow-up pot and, in snooker, a valuable one
          let best = 0;
          for (const o of opts.slice(0, 6)) best = Math.max(best, o.ease * (1 + 0.06 * rules.balls[o.target].value));
          score += cfg.positionWeight * 90 * Math.min(1, best * 2.2);
        }
        return { score, potted: true };
      }
      if (!out.foul && fc.state === 'table') {
        // safety quality: how good is the opponent's best pot from here?
        const oppTargets = result.balls.filter((b) => b.id !== 0 && b.state === 'table' && rules.isLegalFirst(b.id)).map((b) => b.id);
        const opts = potOptions(result, fc.x, fc.z, oppTargets);
        const threat = opts.length ? Math.min(1, opts[0].ease * 2.2) : 0;
        score += 30 - 90 * threat;
        // snookered: no legal ball directly hittable
        const visible = oppTargets.some((id) => clearPath(result, fc.x, fc.z, result.balls[id].x, result.balls[id].z, [0, id]));
        if (!visible) score += 35;
      }
      return { score, potted: false };
    };

    let best: AIPlan | null = null;
    const consider = (plan: Omit<AIPlan, 'score' | 'place'>, e: Eval) => {
      if (!best || e.score > best.score) best = { ...plan, place, score: e.score };
    };

    // ---- pot attempts
    const opts = potOptions(sim, cb.x, cb.z, legal).slice(0, cfg.potCandidates);
    const potResults: { plan: Omit<AIPlan, 'score' | 'place'>; e: Eval }[] = [];
    for (const o of opts) {
      const base = this.basePower(ctx.spec, o);
      for (const height of [-0.32, -0.08, 0.3]) {
        for (const pm of [1, 1.45]) {
          const power = Math.min(0.95, base * pm);
          const plan = { yaw: o.yaw, power, side: 0, height, kind: 'pot' as const, target: o.target, pocket: o.pocket };
          const e = yield* evaluate(o.yaw, power, 0, height);
          potResults.push({ plan, e });
          consider(plan, e);
          yield;
        }
      }
    }
    // refine near-misses: throw and squirt shift the ball a little off the geometric line
    if (cfg.refine) {
      const misses = potResults.filter((r) => !r.e.potted).slice(0, 4);
      for (const r of misses) {
        for (const d of [-0.5, -0.25, -0.12, 0.12, 0.25, 0.5]) {
          const yaw = r.plan.yaw + d * DEG;
          const e = yield* evaluate(yaw, r.plan.power, 0, r.plan.height);
          consider({ ...r.plan, yaw }, e);
          yield;
        }
      }
    }
    const b0 = best as AIPlan | null;
    if (b0 && b0.score >= 150) return b0;

    // ---- safety play: vary thickness and weight on the nearest legal balls
    const byDist = legal
      .map((id) => ({ id, d: Math.hypot(sim.balls[id].x - cb.x, sim.balls[id].z - cb.z) }))
      .filter((o) => clearPath(sim, cb.x, cb.z, sim.balls[o.id].x, sim.balls[o.id].z, [0, o.id]))
      .sort((a, b) => a.d - b.d)
      .slice(0, cfg.safetyTargets);
    if (!byDist.length) {
      // nothing visible: try every legal ball anyway (cushion escapes emerge from the physics)
      for (const id of legal.slice(0, cfg.safetyTargets)) byDist.push({ id, d: 0 });
    }
    const R = ctx.spec.R;
    for (const { id } of byDist) {
      const ob = sim.balls[id];
      const dx = ob.x - cb.x;
      const dz = ob.z - cb.z;
      const L = Math.hypot(dx, dz) || 1;
      for (const off of [-1.7, -1.1, -0.5, 0, 0.5, 1.1, 1.7]) {
        // lateral offset of the aim point (in R) → contact thickness
        const px = ob.x + (-dz / L) * off * R;
        const pz = ob.z + (dx / L) * off * R;
        const yaw = Math.atan2(pz - cb.z, px - cb.x);
        for (const power of [0.2, 0.34, 0.5]) {
          const plan = { yaw, power, side: 0, height: -0.05, kind: 'safety' as const, target: id, pocket: -1 };
          consider(plan, yield* evaluate(yaw, power, 0, -0.05));
          yield;
        }
      }
    }
    const b1 = best as AIPlan | null;
    if (b1) return b1;
    // fallback: roll gently at the nearest legal ball
    const tId = legal[0] ?? 1;
    const tb = sim.balls[tId];
    return { yaw: Math.atan2(tb.z - cb.z, tb.x - cb.x), power: 0.3, side: 0, height: 0, place, kind: 'safety', target: tId, pocket: -1, score: -999 };
  }

  /** Cue power that delivers the object ball to the pocket with some pace to spare. */
  private basePower(spec: TableSpec, o: PotOption): number {
    const g = 9.81;
    const vOb = Math.sqrt(2 * spec.muR * g * (o.dObj + 0.35)) * 1.25 + 0.25;
    const vCb = vOb / Math.max(0.25, Math.cos(o.cut)) / 0.92 + Math.sqrt(2 * spec.muR * g * o.dCue) * 0.6;
    // invert cueSpeedFromPower using the cue→ball speed ratio for a centre hit
    const ratio = ((1 + spec.tipE) * spec.cueMass) / (spec.cueMass + spec.m);
    const cueSpeed = vCb / ratio;
    const x = (cueSpeed - spec.cueSpeedMin) / (spec.cueSpeedMax - spec.cueSpeedMin);
    return Math.min(0.9, Math.max(0.08, Math.pow(Math.max(0, x), 1 / 1.55)));
  }

  /** Ball in hand: choose the spot that leaves the easiest pot (geometric search). */
  private choosePlacement(ctx: AIContext, sim: Simulator): { x: number; z: number } {
    const { HL, HW } = sim.table;
    const R = ctx.spec.R;
    const legal = sim.balls.filter((b) => b.id !== 0 && b.state === 'table' && ctx.rules.isLegalFirst(b.id)).map((b) => b.id);
    const cands: { x: number; z: number }[] = [];
    // straight-in style positions behind each ghost ball
    for (const id of legal) {
      const ob = sim.balls[id];
      for (const p of sim.table.pockets) {
        let dx = p.mx - ob.x;
        let dz = p.mz - ob.z;
        const l = Math.hypot(dx, dz) || 1;
        dx /= l;
        dz /= l;
        for (const dist of [0.22, 0.4, 0.65])
          for (const a of [0, 14, -14, 28, -28]) {
            const ca = Math.cos(a * DEG);
            const sa = Math.sin(a * DEG);
            const rx = dx * ca - dz * sa;
            const rz = dx * sa + dz * ca;
            cands.push({ x: ob.x - dx * 2 * R - rx * dist, z: ob.z - dz * 2 * R - rz * dist });
          }
      }
    }
    // coarse grid as a fallback
    for (let i = 0; i <= 14; i++)
      for (let j = 0; j <= 8; j++) cands.push({ x: -HL + R + ((2 * HL - 2 * R) * i) / 14, z: -HW + R + ((2 * HW - 2 * R) * j) / 8 });
    // the D / baulk area itself
    const bx = -HL + ctx.spec.baulkFromBottom;
    for (let i = 0; i <= 8; i++)
      for (let j = -6; j <= 6; j++) cands.push({ x: bx - (ctx.spec.dRadius * i) / 8, z: (ctx.spec.dRadius * j) / 6 });

    let best = { x: 0, z: 0 };
    let bestScore = -Infinity;
    for (const c of cands) {
      if (!ctx.canPlace(sim, c.x, c.z)) continue;
      const opts = potOptions(sim, c.x, c.z, legal);
      // prefer the easiest pot, with a little weight on having alternatives
      const s = (opts[0]?.ease ?? 0) + 0.15 * (opts[1]?.ease ?? 0);
      if (s > bestScore) {
        bestScore = s;
        best = c;
      }
    }
    if (bestScore === -Infinity) return { x: sim.balls[0].x, z: sim.balls[0].z };
    if (bestScore <= 0) {
      // e.g. snooker break: classic position between brown and yellow
      const cand = { x: bx, z: ctx.spec.dRadius * 0.45 };
      if (ctx.canPlace(sim, cand.x, cand.z)) return cand;
    }
    return best;
  }
}
