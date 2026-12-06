import type { TableSpec } from './specs';

/**
 * Table collision geometry derived from a TableSpec.
 * Coordinate system: x along the length (baulk end at -x), z across, y up. Bed surface is y = 0.
 */

export interface Vec2 {
  x: number;
  z: number;
}

export interface CushionSeg {
  rail: number;
  ax: number;
  az: number;
  bx: number;
  bz: number;
  jaw: boolean;
  pocket: number; // -1 for straight cushion faces
}

export interface Knuckle {
  rail: number;
  x: number;
  z: number;
  r: number;
  pocket: number;
}

export interface Pocket {
  id: number;
  name: string;
  kind: 'corner' | 'middle';
  /** Drop-hole centre and radius. */
  x: number;
  z: number;
  r: number;
  /** Midpoint of the mouth (between the virtual cushion-nose intersections). */
  mx: number;
  mz: number;
  /** Unit axis pointing out of the table through the pocket. */
  ax: number;
  az: number;
  mouth: number;
}

export interface CushionOutline {
  /** Nose polyline from one jaw end to the other (used for rendering). */
  points: Vec2[];
  /** Same outline with sharp (un-rounded) knuckles: jawEnd, tip, tip, jawEnd. */
  sharp: Vec2[];
  /** For each point, index of its anchor in `sharp`. */
  anchor: number[];
  /** Unit normal pointing away from the playing surface for the straight face. */
  nx: number;
  nz: number;
}

export interface TableGeom {
  HL: number;
  HW: number;
  segs: CushionSeg[];
  knuckles: Knuckle[];
  pockets: Pocket[];
  cushions: CushionOutline[];
}

const POCKET_NAMES = ['Bottom-left', 'Top-left', 'Left-middle', 'Right-middle', 'Bottom-right', 'Top-right'];

function norm(x: number, z: number): Vec2 {
  const l = Math.hypot(x, z) || 1;
  return { x: x / l, z: z / l };
}

interface Tip {
  p: Vec2; // virtual sharp intersection
  pocket: number;
  angle: number; // degrees
  k: number; // knuckle radius
}

export function buildTable(spec: TableSpec): TableGeom {
  const HL = spec.playL / 2;
  const HW = spec.playW / 2;
  const dC = spec.cornerMouth / Math.SQRT2;
  const mM = spec.middleMouth / 2;

  // Pocket ids: 0 BL(-x,-z) 1 TL(-x,+z) 2 middle(-z) 3 middle(+z) 4 BR(+x,-z) 5 TR(+x,+z)
  // ("Bottom"/"Top" refer to the left/right side of the screen in top-down view.)
  const pockets: Pocket[] = [];
  const cornerIds: Record<string, number> = { '-1,-1': 0, '-1,1': 1, '1,-1': 4, '1,1': 5 };
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const id = cornerIds[`${sx},${sz}`];
      const mx = sx * (HL - dC / 2);
      const mz = sz * (HW - dC / 2);
      const ax = sx / Math.SQRT2;
      const az = sz / Math.SQRT2;
      const off = spec.cornerShelf + spec.cornerHoleR;
      pockets[id] = {
        id,
        name: POCKET_NAMES[id],
        kind: 'corner',
        x: mx + ax * off,
        z: mz + az * off,
        r: spec.cornerHoleR,
        mx,
        mz,
        ax,
        az,
        mouth: spec.cornerMouth,
      };
    }
  }
  for (const sz of [-1, 1]) {
    const id = sz < 0 ? 2 : 3;
    const off = spec.middleShelf + spec.middleHoleR;
    pockets[id] = {
      id,
      name: POCKET_NAMES[id],
      kind: 'middle',
      x: 0,
      z: sz * (HW + off),
      r: spec.middleHoleR,
      mx: 0,
      mz: sz * HW,
      ax: 0,
      az: sz,
      mouth: spec.middleMouth,
    };
  }
  // Rename pockets in player-friendly terms (baulk end = -x)
  pockets[0].name = 'Baulk left';
  pockets[1].name = 'Baulk right';
  pockets[2].name = 'Middle left';
  pockets[3].name = 'Middle right';
  pockets[4].name = 'Top left';
  pockets[5].name = 'Top right';

  const corner = (pocket: number): Pick<Tip, 'angle' | 'k' | 'pocket'> => ({
    pocket,
    angle: spec.cornerAngle,
    k: spec.cornerKnuckle,
  });
  const middle = (pocket: number): Pick<Tip, 'angle' | 'k' | 'pocket'> => ({
    pocket,
    angle: spec.middleAngle,
    k: spec.middleKnuckle,
  });

  // Six cushions defined by two tips and the outward normal.
  const defs: { a: Tip; b: Tip; n: Vec2 }[] = [];
  for (const sz of [-1, 1]) {
    const mid = sz < 0 ? 2 : 3;
    // left half (x<0)
    defs.push({
      a: { p: { x: -(HL - dC), z: sz * HW }, ...corner(sz < 0 ? 0 : 1) },
      b: { p: { x: -mM, z: sz * HW }, ...middle(mid) },
      n: { x: 0, z: sz },
    });
    // right half
    defs.push({
      a: { p: { x: mM, z: sz * HW }, ...middle(mid) },
      b: { p: { x: HL - dC, z: sz * HW }, ...corner(sz < 0 ? 4 : 5) },
      n: { x: 0, z: sz },
    });
  }
  for (const sx of [-1, 1]) {
    defs.push({
      a: { p: { x: sx * HL, z: -(HW - dC) }, ...corner(sx < 0 ? 0 : 4) },
      b: { p: { x: sx * HL, z: HW - dC }, ...corner(sx < 0 ? 1 : 5) },
      n: { x: sx, z: 0 },
    });
  }

  const segs: CushionSeg[] = [];
  const knuckles: Knuckle[] = [];
  const cushions: CushionOutline[] = [];
  const jawLenFor = (angleDeg: number) => {
    const s = Math.sin(((180 - angleDeg) * Math.PI) / 180);
    return Math.min(0.12, (spec.cushionDepth + 0.02) / Math.max(0.3, s));
  };

  for (const [rail, d] of defs.entries()) {
    const ends: { tangentNose: Vec2; tangentJaw: Vec2; jawEnd: Vec2; arc: Vec2[]; tip: Vec2 }[] = [];
    for (const [tip, other] of [
      [d.a, d.b],
      [d.b, d.a],
    ] as const) {
      const u1 = norm(other.p.x - tip.p.x, other.p.z - tip.p.z);
      const al = (tip.angle * Math.PI) / 180;
      const u2 = { x: u1.x * Math.cos(al) + d.n.x * Math.sin(al), z: u1.z * Math.cos(al) + d.n.z * Math.sin(al) };
      const half = al / 2;
      const tdist = tip.k / Math.tan(half);
      const bis = norm(u1.x + u2.x, u1.z + u2.z);
      const cdist = tip.k / Math.sin(half);
      const c = { x: tip.p.x + bis.x * cdist, z: tip.p.z + bis.z * cdist };
      const t1 = { x: tip.p.x + u1.x * tdist, z: tip.p.z + u1.z * tdist };
      const t2 = { x: tip.p.x + u2.x * tdist, z: tip.p.z + u2.z * tdist };
      const jl = jawLenFor(tip.angle);
      const jawEnd = { x: tip.p.x + u2.x * jl, z: tip.p.z + u2.z * jl };
      knuckles.push({ rail, x: c.x, z: c.z, r: tip.k, pocket: tip.pocket });
      segs.push({ rail, ax: t2.x, az: t2.z, bx: jawEnd.x, bz: jawEnd.z, jaw: true, pocket: tip.pocket });
      // arc from t2 to t1 around c (the short way)
      const a0 = Math.atan2(t2.z - c.z, t2.x - c.x);
      let a1 = Math.atan2(t1.z - c.z, t1.x - c.x);
      let da = a1 - a0;
      while (da > Math.PI) da -= 2 * Math.PI;
      while (da < -Math.PI) da += 2 * Math.PI;
      a1 = a0 + da;
      const arc: Vec2[] = [];
      const n = 10;
      for (let i = 0; i <= n; i++) {
        const a = a0 + (da * i) / n;
        arc.push({ x: c.x + Math.cos(a) * tip.k, z: c.z + Math.sin(a) * tip.k });
      }
      ends.push({ tangentNose: t1, tangentJaw: t2, jawEnd, arc, tip: tip.p });
    }
    segs.push({
      rail, ax: ends[0].tangentNose.x,
      az: ends[0].tangentNose.z,
      bx: ends[1].tangentNose.x,
      bz: ends[1].tangentNose.z,
      jaw: false,
      pocket: -1,
    });
    // outline: jawEnd(a) -> arc(a: t2->t1) -> nose -> arc(b reversed: t1->t2) -> jawEnd(b)
    const pts: Vec2[] = [ends[0].jawEnd, ...ends[0].arc, ...ends[1].arc.slice().reverse(), ends[1].jawEnd];
    const anchor = [0, ...ends[0].arc.map(() => 1), ...ends[1].arc.map(() => 2), 3];
    const sharp = [ends[0].jawEnd, ends[0].tip, ends[1].tip, ends[1].jawEnd];
    cushions.push({ points: pts, sharp, anchor, nx: d.n.x, nz: d.n.z });
  }

  return { HL, HW, segs, knuckles, pockets, cushions };
}
