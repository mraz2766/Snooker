import type { Simulator } from '../physics/Simulator';
import type { Vec2 } from '../physics/table';

function bothEdgesClear(target: Vec2, obstacles: Vec2[], x: number, z: number, diameter: number): boolean {
  const dx = target.x - x, dz = target.z - z;
  const distance = Math.hypot(dx, dz);
  if (distance <= diameter + 1e-7) return true;
  const sin = diameter / distance, cos = Math.sqrt(1 - sin * sin);
  const length = distance * cos;
  for (const side of [-1, 1]) {
    const ux = (dx * cos - side * dz * sin) / distance;
    const uz = (dz * cos + side * dx * sin) / distance;
    for (const o of obstacles) {
      const ox = o.x - x, oz = o.z - z;
      const along = Math.max(0, Math.min(length, ux * ox + uz * oz));
      if ((ox - ux * along) ** 2 + (oz - uz * along) ** 2 < diameter ** 2 - 1e-10) return false;
    }
  }
  return true;
}

/** A ball on cannot itself snooker the striker on another ball on. */
export function snookered(sim: Simulator, on: (id: number) => boolean, x = sim.balls[0].x, z = sim.balls[0].z, blocker?: number): boolean {
  const balls = sim.balls.filter(b => b.id && b.state === 'table');
  const obstacles = balls.filter(b => !on(b.id) && (blocker === undefined || blocker === b.id));
  return !balls.some(b => on(b.id) && bothEdgesClear(b, obstacles, x, z, 2 * sim.spec.R));
}

interface Line { nx: number; nz: number; h: number }
interface Circle extends Vec2 { r: number }

/**
 * From in-hand, any legal point in the D can give sight. Visibility of a target edge
 * changes at the common tangents of the expanded target and obstacle circles. A
 * leftmost visible placement lies at a boundary intersection or a circle extremum.
 * Testing those candidates also finds narrow lanes between nearby balls.
 */
export function snookeredFromD(sim: Simulator, on: (id: number) => boolean, baulk: number, radius: number): boolean {
  const balls = sim.balls.filter(b => b.id && b.state === 'table');
  const obstacles = balls.filter(b => !on(b.id));
  const diameter = 2 * sim.spec.R;
  const clearance = diameter + 0.0005; // matches the placement tolerance in Simulator.isFree
  const circles: Circle[] = [{ x: baulk, z: 0, r: radius }];
  for (const b of balls) {
    if (Math.hypot(b.x - baulk, b.z) <= radius + clearance) circles.push({ x: b.x, z: b.z, r: clearance });
  }
  for (const target of balls.filter(b => on(b.id))) {
    const visible = (x: number, z: number) =>
      x <= baulk + 1e-10 && Math.hypot(x - baulk, z) <= radius + 1e-10 &&
      sim.isFree(x, z, 0, 0.0005 - 1e-10) && bothEdgesClear(target, obstacles, x, z, diameter);
    if (visible(baulk - radius / 2, 0)) return false;
    const lines: Line[] = [{ nx: 1, nz: 0, h: baulk }];
    for (const o of obstacles) {
      const dx = o.x - target.x, dz = o.z - target.z, distance = Math.hypot(dx, dz);
      if (distance === 0) continue;
      for (const offset of [0, 2 * diameter]) {
        const cos = offset / distance;
        if (cos > 1) continue;
        for (const side of [-1, 1]) {
          const sin = side * Math.sqrt(1 - cos * cos);
          const nx = (cos * dx - sin * dz) / distance, nz = (cos * dz + sin * dx) / distance;
          const h = nx * target.x + nz * target.z + diameter;
          if (Math.abs(h - nx * baulk) <= radius + 1e-10) lines.push({ nx, nz, h });
        }
      }
    }
    for (let i = 0; i < lines.length; i++) {
      const a = lines[i];
      for (let j = 0; j < i; j++) {
        const b = lines[j], det = a.nx * b.nz - a.nz * b.nx;
        if (Math.abs(det) > 1e-12 && visible((a.h * b.nz - b.h * a.nz) / det, (b.h * a.nx - a.h * b.nx) / det)) return false;
      }
      for (const c of circles) {
        const d = a.h - a.nx * c.x - a.nz * c.z;
        if (Math.abs(d) > c.r) continue;
        const span = Math.sqrt(Math.max(0, c.r * c.r - d * d));
        const x = c.x + d * a.nx, z = c.z + d * a.nz;
        if (visible(x - span * a.nz, z + span * a.nx) || visible(x + span * a.nz, z - span * a.nx)) return false;
      }
    }
    for (let i = 0; i < circles.length; i++) {
      const a = circles[i];
      if (visible(a.x - a.r, a.z) || visible(a.x + a.r, a.z)) return false;
      for (let j = 0; j < i; j++) {
        const b = circles[j], dx = b.x - a.x, dz = b.z - a.z, d = Math.hypot(dx, dz);
        if (!d || d > a.r + b.r || d < Math.abs(a.r - b.r)) continue;
        const along = (a.r * a.r - b.r * b.r + d * d) / (2 * d);
        const span = Math.sqrt(Math.max(0, a.r * a.r - along * along));
        const x = a.x + along * dx / d, z = a.z + along * dz / d;
        if (visible(x - span * dz / d, z + span * dx / d) || visible(x + span * dz / d, z - span * dx / d)) return false;
      }
    }
  }
  return true;
}
