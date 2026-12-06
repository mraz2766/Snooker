import type { TableGeom } from '../physics/table';

/**
 * Pure shot geometry shared by the aim guide, the pot call-outs and the shot camera. Kept free of
 * rendering and game state so it can be unit-tested.
 */

export interface Pt {
  x: number;
  z: number;
}

/**
 * Whether a cushion contact at (x, z) counts as a bank. Rattling the cushion right beside a pocket
 * mouth is a jaw/approach contact, not a bank: the physics only flags the angled jaw faces
 * themselves, so a ball that grazes the straight cushion just before dropping used to be called a
 * bank. A bank must be clear of every pocket mouth and, when the pocket the ball ends in is known,
 * well away from it and off a rail that pocket does not lie on.
 */
export function isBankContact(table: TableGeom, R: number, x: number, z: number, targetPocket = -1): boolean {
  for (const pk of table.pockets) if (Math.hypot(pk.x - x, pk.z - z) < pk.r + 3 * R) return false;
  if (targetPocket >= 0) {
    const pk = table.pockets[targetPocket];
    if (!pk) return true;
    if (Math.hypot(pk.x - x, pk.z - z) < pk.r + 0.22) return false;
    // which rail was hit: a pocket lying on that same rail line can only be reached by running
    // along the cushion (a rail shot), never by banking off it
    const { HL, HW } = table;
    const side = HW - Math.abs(z) < HL - Math.abs(x);
    const perp = side ? Math.abs(pk.z - Math.sign(z) * HW) : Math.abs(pk.x - Math.sign(x) * HL);
    if (perp < 0.3) return false;
  }
  return true;
}

export type FlairKind = 'multi' | 'combo' | 'bank' | 'long' | null;

/** Which special call-out a pot deserves (two in one, combination, bank, long pot). */
export function classifyPot(o: {
  table: TableGeom;
  R: number;
  playL: number;
  id: number;
  pocket: number;
  potsThisShot: number;
  firstHit: number;
  start: Pt | undefined;
  cushions: Pt[];
}): FlairKind {
  const pk = o.table.pockets[o.pocket];
  if (o.potsThisShot >= 2) return 'multi';
  if (o.firstHit >= 0 && o.firstHit !== o.id) return 'combo';
  if (o.cushions.some((c) => isBankContact(o.table, o.R, c.x, c.z, o.pocket))) return 'bank';
  if (pk && o.start && Math.hypot(o.start.x - pk.x, o.start.z - pk.z) > o.playL * 0.55) return 'long';
  return null;
}

/**
 * Camera distance from the bbox centre of `pts` so that all of them fit on screen, for a camera at
 * `pitch` (radians below horizontal) facing (fx, fz). Always returns finite numbers.
 */
export function fitDistance(
  pts: Pt[],
  fx: number,
  fz: number,
  pitch: number,
  fill: number,
  fovDeg: number,
  aspect: number,
): { cx: number; cz: number; dist: number } {
  let x0 = Infinity;
  let x1 = -Infinity;
  let z0 = Infinity;
  let z1 = -Infinity;
  for (const p of pts) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.z)) continue;
    x0 = Math.min(x0, p.x);
    x1 = Math.max(x1, p.x);
    z0 = Math.min(z0, p.z);
    z1 = Math.max(z1, p.z);
  }
  const cx = (x0 + x1) / 2;
  const cz = (z0 + z1) / 2;
  // forward F, right Rt = F × up, up U = Rt × F (only its x/z parts matter: the points lie at y = 0)
  const cp = Math.cos(pitch);
  let Fx = fx * cp;
  let Fy = -Math.sin(pitch);
  let Fz = fz * cp;
  const fl = Math.hypot(Fx, Fy, Fz) || 1;
  Fx /= fl;
  Fy /= fl;
  Fz /= fl;
  let Rx = -Fz;
  let Rz = Fx;
  const rl = Math.hypot(Rx, Rz) || 1;
  Rx /= rl;
  Rz /= rl;
  const Ux = -Rz * Fy;
  const Uz = Rx * Fy;
  const tanV = Math.tan(((fovDeg * Math.PI) / 180) / 2) * fill;
  const tanH = tanV * aspect;
  let d = 0.9;
  for (const p of pts) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.z)) continue;
    const vx = p.x - cx;
    const vz = p.z - cz;
    const along = vx * Fx + vz * Fz;
    const right = vx * Rx + vz * Rz;
    const up = vx * Ux + vz * Uz;
    d = Math.max(d, Math.abs(right) / tanH - along, Math.abs(up) / tanV - along);
  }
  const dist = Math.min(5.5, d * 1.06 + 0.1);
  return Number.isFinite(cx) && Number.isFinite(cz) && Number.isFinite(dist) ? { cx, cz, dist } : { cx: 0, cz: 0, dist: 3 };
}

/** True when every component is a finite number. */
export function finite3(v: { x: number; y: number; z: number }): boolean {
  return Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);
}
