import type { Simulator } from '../physics/Simulator';
import type { GameMode } from '../physics/specs';
import type { RulesEngine } from '../rules/types';

/** A table position: where every ball is, plus the rules state (score, ball on, groups …). */
export interface TableSnap {
  mode: GameMode;
  balls: { x: number; y: number; z: number; s: 'table' | 'pocketed'; p: number }[];
  bags: number[];
  rules: string;
}

export function captureTable(mode: GameMode, sim: Simulator, rules: RulesEngine): TableSnap {
  return {
    mode,
    balls: sim.balls.map((b) => ({ x: b.x, y: b.y, z: b.z, s: b.state === 'table' ? 'table' : 'pocketed', p: b.pocket })),
    bags: sim.bagCounts.slice(),
    rules: JSON.stringify(rules),
  };
}

export function restoreTable(snap: TableSnap, sim: Simulator, rules: RulesEngine): boolean {
  if (snap.balls.length !== sim.balls.length) return false;
  snap.balls.forEach((s, i) => {
    const b = sim.balls[i];
    b.x = s.x;
    b.z = s.z;
    b.y = s.s === 'table' ? sim.spec.R : s.y;
    b.vx = b.vy = b.vz = b.wx = b.wy = b.wz = 0;
    b.state = s.s;
    b.pocket = s.p;
    b.moving = false;
  });
  sim.bagCounts = snap.bags.slice();
  const keepName = rules.nameOf;
  Object.assign(rules, JSON.parse(snap.rules));
  rules.nameOf = keepName;
  rules.sync(sim);
  return true;
}

const key = (mode: GameMode) => `csa.position.${mode}`;

export function savePosition(snap: TableSnap): boolean {
  try {
    localStorage.setItem(key(snap.mode), JSON.stringify(snap));
    return true;
  } catch {
    return false;
  }
}

export function loadPosition(mode: GameMode): TableSnap | null {
  try {
    const raw = localStorage.getItem(key(mode));
    return raw ? (JSON.parse(raw) as TableSnap) : null;
  } catch {
    return null;
  }
}
