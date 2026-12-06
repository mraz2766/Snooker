import { GRAVITY, type TableSpec } from './specs';
import { buildTable, type TableGeom, type Pocket } from './table';

/**
 * Billiard-ball physics with the full sliding / rolling / spinning model.
 *
 *  - Cloth: Coulomb sliding friction at the contact patch (μs), rolling resistance (μr) and
 *    spin (pivot) friction about the vertical axis (μsp). The sliding→rolling transition is solved
 *    analytically inside a step so follow / draw / stun behave exactly.
 *  - Ball–ball: impulse model with restitution and speed-dependent surface friction
 *    (Alciatore), producing cut-induced throw, spin-induced throw and spin transfer.
 *  - Cushion: Han (2005) impulse model at the true nose height, giving realistic rebound angles,
 *    running / check side effects, and spin reversal.
 *  - Jaws: angled jaw faces with rounded knuckles; pockets are physical drop holes, so balls can
 *    rattle, hang on the edge, or drop off the shelf.
 *  - Continuous collision: adaptive sub-steps (≤ 5% of R travel) with time-of-impact back-off.
 */

export type BallState = 'table' | 'falling' | 'pocketed';

export class Ball {
  id: number;
  x = 0;
  y = 0;
  z = 0;
  vx = 0;
  vy = 0;
  vz = 0;
  wx = 0;
  wy = 0;
  wz = 0;
  /** Orientation quaternion (x, y, z, w). */
  qx = 0;
  qy = 0;
  qz = 0;
  qw = 1;
  state: BallState = 'table';
  pocket = -1;
  moving = false;

  constructor(id: number) {
    this.id = id;
  }

  copyFrom(o: Ball): void {
    this.x = o.x;
    this.y = o.y;
    this.z = o.z;
    this.vx = o.vx;
    this.vy = o.vy;
    this.vz = o.vz;
    this.wx = o.wx;
    this.wy = o.wy;
    this.wz = o.wz;
    this.qx = o.qx;
    this.qy = o.qy;
    this.qz = o.qz;
    this.qw = o.qw;
    this.state = o.state;
    this.pocket = o.pocket;
    this.moving = o.moving;
  }

  get speed(): number {
    return Math.hypot(this.vx, this.vz);
  }
}

export type SimEvent =
  | { type: 'ball'; t: number; a: number; b: number; speed: number; x: number; z: number; ax: number; az: number; bx: number; bz: number }
  | { type: 'cushion'; frozen?: boolean; t: number; id: number; speed: number; x: number; z: number; jaw: boolean; pocket: number }
  | { type: 'pocket'; t: number; id: number; pocket: number; speed: number }
  | { type: 'offTable'; t: number; id: number }
  | { type: 'headString'; t: number; id: number; towardsHead: boolean }
  | { type: 'touching'; t: number; id: number; away: boolean }
  | { type: 'clearance'; t: number; obstacle: number }
  | { type: 'strike'; t: number; id: number; speed: number; dirX?: number; underCentre?: boolean };

export interface StrikeParams {
  /** Unit aim direction in the table plane. */
  dirX: number;
  dirZ: number;
  /** Cue speed at impact (m/s). */
  cueSpeed: number;
  /** Tip offset as a fraction of R: side (+ = right) and height (+ = top). */
  side: number;
  height: number;
  /** Cue elevation (radians). */
  elevation: number;
}

export interface StrikeResult {
  vx: number;
  vz: number;
  speed: number;
  wx: number;
  wy: number;
  wz: number;
  squirtDeg: number;
  miscue: boolean;
}

const EPS_V = 1e-3;
const EPS_SLIP = 2e-4;
const EPS_SPIN = 0.08;
/** slate restitution for a ball driven down into the bed by an elevated cue */
const SLATE_E = 0.32;
/** ball–cloth friction during the slate impact (eats forward speed on a jump) */
const SLATE_MU = 0.2;
/** below this upward speed (m/s) the ball just stays on the cloth */
const JUMP_MIN = 0.28;
/** the cloth and the slate give: a jump never rises much more than a ball-height or two */
const JUMP_MAX = 1.3;

export class Simulator {
  readonly spec: TableSpec;
  readonly table: TableGeom;
  balls: Ball[] = [];
  time = 0;
  events: SimEvent[] = [];
  private frozenRails: number[] = [];
  /** Optional hook called at the exact moment of every collision (used for path recording). */
  onContact: ((ids: number[]) => void) | null = null;
  bagCounts: number[] = [0, 0, 0, 0, 0, 0];

  private readonly I: number;
  private readonly invI: number;
  private readonly sinTheta: number;
  private readonly cosTheta: number;

  constructor(spec: TableSpec, table?: TableGeom) {
    this.spec = spec;
    this.table = table ?? buildTable(spec);
    this.I = 0.4 * spec.m * spec.R * spec.R;
    this.invI = 1 / this.I;
    const th = Math.asin(Math.min(0.9, Math.max(0, spec.noseH / spec.R - 1)));
    this.sinTheta = Math.sin(th);
    this.cosTheta = Math.cos(th);
  }

  createBalls(n: number): void {
    this.balls = [];
    for (let i = 0; i < n; i++) {
      const b = new Ball(i);
      b.y = this.spec.R;
      this.balls.push(b);
    }
    this.bagCounts = [0, 0, 0, 0, 0, 0];
  }

  clone(): Simulator {
    const s = new Simulator(this.spec, this.table);
    s.balls = this.balls.map((b) => {
      const c = new Ball(b.id);
      c.copyFrom(b);
      return c;
    });
    s.frozenRails = this.frozenRails.slice();
    s.time = this.time;
    s.bagCounts = this.bagCounts.slice();
    return s;
  }

  copyStateFrom(o: Simulator): void {
    this.frozenRails = o.frozenRails.slice();
    for (let i = 0; i < this.balls.length; i++) this.balls[i].copyFrom(o.balls[i]);
    this.bagCounts = o.bagCounts.slice();
  }

  place(id: number, x: number, z: number): void {
    const b = this.balls[id];
    b.x = x;
    b.z = z;
    b.y = this.spec.R;
    b.vx = b.vy = b.vz = 0;
    b.wx = b.wy = b.wz = 0;
    b.state = 'table';
    b.pocket = -1;
    b.moving = false;
  }

  remove(id: number): void {
    const b = this.balls[id];
    b.state = 'pocketed';
    b.moving = false;
    b.vx = b.vy = b.vz = b.wx = b.wy = b.wz = 0;
  }

  isFree(x: number, z: number, ignore = -1, margin = 0.0005): boolean {
    const R = this.spec.R;
    const { HL, HW } = this.table;
    if (Math.abs(x) > HL - R || Math.abs(z) > HW - R) return false;
    for (const b of this.balls) {
      if (b.id === ignore || b.state !== 'table') continue;
      if ((b.x - x) ** 2 + (b.z - z) ** 2 < (2 * R + margin) ** 2) return false;
    }
    return true;
  }

  get settled(): boolean {
    for (const b of this.balls) if (b.moving || b.state === 'falling') return false;
    return true;
  }

  /** Effective tip-to-ball strike with squirt and miscue. `rng` enables miscue randomness. */
  strike(p: StrikeParams, rng?: () => number): StrikeResult {
    const { R, m } = this.spec;
    this.frozenRails = this.spec.mode === 'snooker' ? [] : this.balls.map(b => b.state === 'table' ? this.touchingRails(b) : 0);
    const cb = this.balls[0];
    const fx = p.dirX;
    const fz = p.dirZ;
    // right vector = forward × up
    const rx = -fz;
    const rz = fx;
    let side = p.side;
    let height = p.height;
    const off = Math.hypot(side, height);
    let miscue = false;
    let speedScale = 1;
    let extraYaw = 0;
    if (rng && off > this.spec.miscueLimit) {
      const prob = Math.min(1, (off - this.spec.miscueLimit) / 0.12);
      if (rng() < prob) {
        miscue = true;
        speedScale = 0.25 + rng() * 0.25;
        extraYaw = ((side >= 0 ? -1 : 1) * (4 + rng() * 10) * Math.PI) / 180;
        side *= 0.3;
        height *= 0.3;
      }
    }
    const a = side * R;
    const bH = height * R;
    const c = Math.sqrt(Math.max(0, R * R - a * a - bH * bH));
    // impulse direction: forward and tilted down by elevation
    const ce = Math.cos(p.elevation);
    const se = Math.sin(p.elevation);
    const Dx = fx * ce;
    const Dy = -se;
    const Dz = fz * ce;
    // tip offsets are measured perpendicular to the cue axis: right r, and u' = r × D (cue "up")
    const ux = se * fx;
    const uy = ce;
    const uz = se * fz;
    // contact point relative to the centre: back along the cue axis, offset right / up
    const Px = -Dx * c + rx * a + ux * bH;
    const Py = -Dy * c + uy * bH;
    const Pz = -Dz * c + rz * a + uz * bH;
    // P × D
    const cx = Py * Dz - Pz * Dy;
    const cy = Pz * Dx - Px * Dz;
    const cz = Px * Dy - Py * Dx;
    const cross2 = cx * cx + cy * cy + cz * cz;
    const invMeff = 1 / m + cross2 * this.invI;
    const V0 = p.cueSpeed * speedScale;
    const J = ((1 + this.spec.tipE) * V0) / (1 / this.spec.cueMass + invMeff);
    let vx = (J * Dx) / m;
    let vz = (J * Dz) / m;
    const wx = J * cx * this.invI;
    const wy = J * cy * this.invI;
    const wz = J * cz * this.invI;
    // Squirt: cue-ball deflection away from the side of english (Alciatore TP A.31).
    const xs = Math.min(0.7, Math.abs(side));
    const mr = m / this.spec.cueEndMass;
    const squirt = Math.atan((2.5 * xs * Math.sqrt(1 - xs * xs)) / (1 + mr + 2.5 * (1 - xs * xs)));
    const yaw = -Math.sign(side) * squirt + extraYaw;
    const cy2 = Math.cos(yaw);
    const sy2 = Math.sin(yaw);
    // rotate (vx, vz) by yaw around up (positive yaw turns forward toward right vector)
    const fwd = vx * fx + vz * fz;
    const nvx = fwd * (fx * cy2 + rx * sy2);
    const nvz = fwd * (fz * cy2 + rz * sy2);
    vx = nvx;
    vz = nvz;
    cb.vx = vx;
    cb.vz = vz;
    cb.wx = wx;
    cb.wy = wy;
    cb.wz = wz;
    cb.moving = true;
    // an elevated cue drives the ball down into the slate, which throws it back up: a jump shot
    const vDown = (J * se) / m;
    const vUp = Math.min(JUMP_MAX, SLATE_E * vDown);
    if (this.spec.mode !== 'snooker' && vUp > JUMP_MIN) {
      cb.vy = vUp;
      cb.y = R + 1e-5;
      // friction at the slate during the bounce takes some of the forward speed
      const h0 = Math.hypot(vx, vz);
      const loss = Math.min(h0 * 0.5, SLATE_MU * (1 + SLATE_E) * vDown);
      if (h0 > 1e-9) {
        vx *= 1 - loss / h0;
        vz *= 1 - loss / h0;
        cb.vx = vx;
        cb.vz = vz;
      }
    } else cb.vy = 0;
    const speed = Math.hypot(vx, vz);
    if (this.spec.mode === 'snooker') {
      for (const b of this.balls) {
        if (b.id === 0 || b.state !== 'table') continue;
        const dx = b.x - cb.x, dz = b.z - cb.z;
        if (dx * dx + dz * dz <= (2 * R + 1e-6) ** 2)
          this.events.push({ type: 'touching', id: b.id, away: dx * vx + dz * vz <= 1e-9, t: this.time });
      }
    }
    this.events.push({ type: 'strike', t: this.time, id: 0, speed, dirX: fx, underCentre: Py < 0 });
    return { vx, vz, speed, wx, wy, wz, squirtDeg: (yaw * 180) / Math.PI, miscue };
  }

  /** Advance the simulation by `dt` seconds using adaptive sub-steps. Returns sub-steps taken. */
  advance(dt: number, maxSteps = 40000): number {
    let remaining = dt;
    let steps = 0;
    const R = this.spec.R;
    while (remaining > 1e-9 && steps < maxSteps) {
      let vmax = 0;
      let active = false;
      for (const b of this.balls) {
        if (b.state === 'falling') {
          active = true;
          vmax = Math.max(vmax, Math.hypot(b.vx, b.vy, b.vz));
        } else if (b.moving) {
          active = true;
          vmax = Math.max(vmax, Math.hypot(b.vx, b.vz));
        }
      }
      if (!active) {
        this.time += remaining;
        return steps;
      }
      let h = Math.min(remaining, 1 / 400, (0.05 * R) / Math.max(vmax, 1e-6));
      h = Math.max(h, 2e-6);
      this.substep(h);
      remaining -= h;
      steps++;
    }
    return steps;
  }

  private substep(h: number): void {
    const R = this.spec.R;
    const cue = this.balls[0];
    const airborne = cue.state === 'table' && (cue.vy > 0 || cue.y > R + 1e-6);
    const startX = cue.x, startZ = cue.z, startY = cue.y;
    for (const b of this.balls) {
      if (b.state === 'table' && b.moving) {
        if (b.y > R + 1e-6 || b.vy > 0) this.flight(b, h);
        else this.cloth(b, h);
        const oldX = b.x;
        b.x += b.vx * h;
        b.z += b.vz * h;
        const head = -this.table.HL / 2;
        if (this.spec.mode !== 'snooker' && (oldX < head) !== (b.x < head))
          this.events.push({ type: 'headString', t: this.time + (head - oldX) / b.vx, id: b.id, towardsHead: b.vx < 0 });
        this.integrateRotation(b, h);
      } else if (b.state === 'falling') {
        this.fall(b, h);
      }
    }
    this.time += h;
    if (airborne) {
      // Test the point of closest approach on this substep. A hop over bare cloth
      // or alongside a ball has no clearance event. Use relative motion for both balls.
      for (const b of this.balls) {
        if (b.id === 0 || b.state !== 'table') continue;
        const dx = cue.x - b.x, dz = cue.z - b.z;
        const vx = cue.x - startX - b.vx * h, vz = cue.z - startZ - b.vz * h;
        const travel2 = vx * vx + vz * vz;
        const dot = dx * vx + dz * vz;
        if (travel2 === 0 || dot < 0 || dot >= travel2) continue;
        const back = dot / travel2;
        const lateral2 = (dx - back * vx) ** 2 + (dz - back * vz) ** 2;
        const dy = cue.y + back * (startY - cue.y) - b.y;
        if (dy > 0 && lateral2 < 4 * R * R && lateral2 + dy * dy >= 4 * R * R)
          this.events.push({ type: 'clearance', t: this.time - back * h, obstacle: b.id });
      }
    }
    // collisions (a few passes so momentum propagates through frozen clusters)
    for (let pass = 0; pass < 6; pass++) {
      let any = false;
      const n = this.balls.length;
      for (let i = 0; i < n; i++) {
        const A = this.balls[i];
        if (A.state !== 'table') continue;
        for (let j = i + 1; j < n; j++) {
          const B = this.balls[j];
          if (B.state !== 'table') continue;
          if (!A.moving && !B.moving) continue;
          const dx = B.x - A.x;
          const dz = B.z - A.z;
          const d2 = dx * dx + dz * dz;
          const dy = B.y - A.y;
          // a jumping ball clears the balls it passes over
          if (d2 + dy * dy >= 4 * R * R) continue;
          if (this.collideBalls(A, B, h)) any = true;
        }
      }
      if (!any) break;
    }
    for (const b of this.balls) {
      if (b.state !== 'table' || !b.moving) continue;
      this.collideCushions(b, h);
      if (this.frozenRails[b.id]) this.frozenRails[b.id] &= this.touchingRails(b);
      this.checkPocket(b);
    }
  }

  /** Airborne after a jump: ballistic flight, then a damped bounce on the slate. */
  private flight(b: Ball, h: number): void {
    const R = this.spec.R;
    b.vy -= GRAVITY * h;
    b.y += b.vy * h;
    if (b.y <= R) {
      b.y = R;
      if (-b.vy > 0.3) {
        b.vy = -b.vy * SLATE_E;
        b.vx *= 0.96;
        b.vz *= 0.96;
      } else b.vy = 0;
    }
  }

  /** Cloth friction: sliding (analytic transition to rolling), rolling resistance, pivot spin. */
  private cloth(b: Ball, h: number): void {
    const { R, muS, muR, muSp } = this.spec;
    const g = GRAVITY;
    let t = h;
    let ux = b.vx + R * b.wz;
    let uz = b.vz - R * b.wx;
    let u = Math.hypot(ux, uz);
    if (u > EPS_SLIP) {
      const slipDecel = 3.5 * muS * g;
      const tRoll = u / slipDecel;
      const tt = Math.min(t, tRoll);
      const nx = ux / u;
      const nz = uz / u;
      const dv = muS * g * tt;
      b.vx -= nx * dv;
      b.vz -= nz * dv;
      const dw = ((5 * muS * g) / (2 * R)) * tt;
      b.wx += nz * dw;
      b.wz -= nx * dw;
      t -= tt;
      if (t <= 0) {
        this.pivot(b, h, muSp, g, R);
        return;
      }
    }
    // rolling
    const s = Math.hypot(b.vx, b.vz);
    if (s > 0) {
      const ns = Math.max(0, s - muR * g * t);
      const k = ns / s;
      b.vx *= k;
      b.vz *= k;
    }
    b.wx = b.vz / R;
    b.wz = -b.vx / R;
    this.pivot(b, h, muSp, g, R);
    ux = b.vx + R * b.wz;
    uz = b.vz - R * b.wx;
    u = Math.hypot(ux, uz);
    if (Math.hypot(b.vx, b.vz) < EPS_V && u < EPS_SLIP * 5 && Math.abs(b.wy) < EPS_SPIN) {
      b.vx = b.vz = 0;
      b.wx = b.wz = 0;
      b.wy = 0;
      b.moving = false;
    }
  }

  private pivot(b: Ball, h: number, muSp: number, g: number, R: number): void {
    if (b.wy === 0) return;
    const alpha = (5 * muSp * g) / (2 * R);
    const d = alpha * h;
    if (Math.abs(b.wy) <= d) b.wy = 0;
    else b.wy -= Math.sign(b.wy) * d;
    // a ball that is only pivoting comes to rest once spin dies
    if (b.wy === 0 && Math.hypot(b.vx, b.vz) < EPS_V) {
      const ux = b.vx + R * b.wz;
      const uz = b.vz - R * b.wx;
      if (Math.hypot(ux, uz) < EPS_SLIP * 5) {
        b.vx = b.vz = b.wx = b.wz = 0;
        b.moving = false;
      }
    }
  }

  private integrateRotation(b: Ball, h: number): void {
    const wx = b.wx;
    const wy = b.wy;
    const wz = b.wz;
    const wl = Math.hypot(wx, wy, wz);
    if (wl < 1e-6) return;
    const ang = wl * h;
    const s = Math.sin(ang / 2) / wl;
    const dx = wx * s;
    const dy = wy * s;
    const dz = wz * s;
    const dw = Math.cos(ang / 2);
    const { qx, qy, qz, qw } = b;
    // q = dq * q
    b.qx = dw * qx + dx * qw + dy * qz - dz * qy;
    b.qy = dw * qy - dx * qz + dy * qw + dz * qx;
    b.qz = dw * qz + dx * qy - dy * qx + dz * qw;
    b.qw = dw * qw - dx * qx - dy * qy - dz * qz;
  }

  private collideBalls(A: Ball, B: Ball, h: number): boolean {
    const R = this.spec.R;
    const m = this.spec.m;
    let dx = B.x - A.x;
    let dy = B.y - A.y;
    let dz = B.z - A.z;
    const uvx = B.vx - A.vx;
    const uvy = B.vy - A.vy;
    const uvz = B.vz - A.vz;
    const du = dx * uvx + dy * uvy + dz * uvz;
    const D2 = 4 * R * R;
    if (du >= 0) {
      // overlapping but separating: just separate positionally
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-9;
      const push = (2 * R - d) / 2 + 1e-7;
      if (push > 1e-6) {
        const nx = dx / d;
        const nz = dz / d;
        A.y = Math.max(R, A.y - dy / d * push);
        B.y = Math.max(R, B.y + dy / d * push);
        A.x -= nx * push;
        A.z -= nz * push;
        B.x += nx * push;
        B.z += nz * push;
      }
      return false;
    }
    // time of impact back-off
    const uu = uvx * uvx + uvy * uvy + uvz * uvz;
    const dd = dx * dx + dy * dy + dz * dz;
    let tb = 0;
    if (uu > 1e-12) {
      const disc = du * du - uu * (dd - D2);
      tb = (du + Math.sqrt(Math.max(0, disc))) / uu;
      tb = Math.max(0, Math.min(h * 1.5, tb));
    }
    A.x -= A.vx * tb;
    A.z -= A.vz * tb;
    B.x -= B.vx * tb;
    B.z -= B.vz * tb;
    dy -= uvy * tb;
    dx = B.x - A.x;
    dz = B.z - A.z;
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-9;
    const nx = dx / d;
    const nz = dz / d;
    const ny = dy / d;
    const vn = -uvx * nx - uvy * ny - uvz * nz; // approach speed (>0)
    if (vn <= 0) {
      A.x += A.vx * tb;
      A.z += A.vz * tb;
      B.x += B.vx * tb;
      B.z += B.vz * tb;
      return false;
    }
    const airborne = A.y > R + 1e-6 || B.y > R + 1e-6 || A.vy !== 0 || B.vy !== 0;
    // The slate supplies a reaction when the normal points down into a grounded ball.
    const supported = (ny > 0 && A.y <= R && A.vy === 0) || (ny < 0 && B.y <= R && B.vy === 0);
    const Jn = ((1 + this.spec.eBall) * m * vn) / (supported ? 2 - ny * ny : 2);
    const cAx = A.vx + R * (A.wy * nz - A.wz * ny);
    const cAy = A.vy + R * (A.wz * nx - A.wx * nz);
    const cAz = A.vz + R * (A.wx * ny - A.wy * nx);
    const cBx = B.vx - R * (B.wy * nz - B.wz * ny);
    const cBy = B.vy - R * (B.wz * nx - B.wx * nz);
    const cBz = B.vz - R * (B.wx * ny - B.wy * nx);
    let sx = cAx - cBx;
    let sy = cAy - cBy;
    let sz = cAz - cBz;
    const sn = sx * nx + sy * ny + sz * nz;
    sx -= sn * nx;
    sy -= sn * ny;
    sz -= sn * nz;
    const s = Math.hypot(sx, sy, sz);
    let Jt = 0;
    let tx = 0;
    let ty = 0;
    let tz = 0;
    if (s > 1e-9) {
      const mu = this.spec.ballFricA + this.spec.ballFricB * Math.exp(-this.spec.ballFricC * vn);
      Jt = Math.min(mu * Jn, (m * s) / 7);
      tx = sx / s;
      ty = sy / s;
      tz = sz / s;
    }
    if (airborne) {
      const dv = (Jn * ny + Jt * ty) / m;
      const ay = Math.max(R, A.y - A.vy * tb), by = Math.max(R, B.y - B.vy * tb);
      A.vy = ay <= R ? Math.max(0, A.vy - dv) : A.vy - dv;
      B.vy = by <= R ? Math.max(0, B.vy + dv) : B.vy + dv;
      A.y = Math.max(R, ay + A.vy * tb);
      B.y = Math.max(R, by + B.vy * tb);
    }
    A.vx += (-Jn * nx - Jt * tx) / m;
    A.vz += (-Jn * nz - Jt * tz) / m;
    B.vx += (Jn * nx + Jt * tx) / m;
    B.vz += (Jn * nz + Jt * tz) / m;
    // angular: ΔwA = (rA × (−Jt t)) / I = −R Jt (n × t)/I, ΔwB = (rB × (Jt t))/I = same
    if (Jt > 0) {
      const crx = ny * tz - nz * ty;
      const cry = nz * tx - nx * tz;
      const crz = nx * ty - ny * tx;
      const k = -R * Jt * this.invI;
      A.wx += k * crx;
      A.wy += k * cry;
      A.wz += k * crz;
      B.wx += k * crx;
      B.wy += k * cry;
      B.wz += k * crz;
    }
    A.moving = true;
    B.moving = true;
    A.x += A.vx * tb;
    A.z += A.vz * tb;
    B.x += B.vx * tb;
    B.z += B.vz * tb;
    const t = this.time - tb;
    this.events.push({
      type: 'ball',
      t,
      a: A.id,
      b: B.id,
      speed: vn,
      x: (A.x - A.vx * tb + B.x - B.vx * tb) / 2,
      z: (A.z - A.vz * tb + B.z - B.vz * tb) / 2,
      ax: A.x - A.vx * tb,
      az: A.z - A.vz * tb,
      bx: B.x - B.vx * tb,
      bz: B.z - B.vz * tb,
    });
    this.onContact?.([A.id, B.id]);
    return true;
  }

  private touchingRails(b: Ball): number {
    const { HL, HW, segs, knuckles } = this.table;
    const r = this.spec.R + 1e-6;
    if (b.y - this.spec.R > this.spec.cushionTopH || (Math.abs(b.x) < HL - r && Math.abs(b.z) < HW - r)) return 0;
    let rails = 0;
    for (const s of segs) {
      const dx = s.bx - s.ax, dz = s.bz - s.az;
      const along = Math.max(0, Math.min(1, ((b.x - s.ax) * dx + (b.z - s.az) * dz) / (dx * dx + dz * dz)));
      if ((b.x - s.ax - along * dx) ** 2 + (b.z - s.az - along * dz) ** 2 <= r * r) rails |= 1 << s.rail;
    }
    for (const k of knuckles)
      if ((b.x - k.x) ** 2 + (b.z - k.z) ** 2 <= (r + k.r) ** 2) rails |= 1 << k.rail;
    return rails;
  }

  private collideCushions(b: Ball, h: number): void {
    const R = this.spec.R;
    const { HL, HW } = this.table;
    if (b.y - R > this.spec.cushionTopH) return;
    // quick reject: far from all cushions
    if (Math.abs(b.x) < HL - R - 0.01 && Math.abs(b.z) < HW - R - 0.01) return;
    for (let iter = 0; iter < 2; iter++) {
      let best = -1;
      let bestPen = 0;
      let bnx = 0;
      let bnz = 0;
      let rail = -1;
      let isJaw = false;
      let pocket = -1;
      const segs = this.table.segs;
      for (let i = 0; i < segs.length; i++) {
        const s = segs[i];
        const ex = s.bx - s.ax;
        const ez = s.bz - s.az;
        const l2 = ex * ex + ez * ez;
        let t = ((b.x - s.ax) * ex + (b.z - s.az) * ez) / l2;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const px = s.ax + ex * t;
        const pz = s.az + ez * t;
        const dx = px - b.x;
        const dz = pz - b.z;
        const d2 = dx * dx + dz * dz;
        if (d2 < R * R) {
          const d = Math.sqrt(d2) || 1e-9;
          const pen = R - d;
          if (pen > bestPen) {
            bestPen = pen;
            best = i;
            rail = s.rail;
            bnx = dx / d;
            bnz = dz / d;
            isJaw = s.jaw;
            pocket = s.pocket;
          }
        }
      }
      for (const k of this.table.knuckles) {
        const dx = k.x - b.x;
        const dz = k.z - b.z;
        const rr = R + k.r;
        const d2 = dx * dx + dz * dz;
        if (d2 < rr * rr) {
          const d = Math.sqrt(d2) || 1e-9;
          const pen = rr - d;
          if (pen > bestPen) {
            bestPen = pen;
            best = 1000;
            rail = k.rail;
            bnx = dx / d;
            bnz = dz / d;
            isJaw = true;
            pocket = k.pocket;
          }
        }
      }
      if (best < 0) return;
      const vn = b.vx * bnx + b.vz * bnz;
      if (vn <= 1e-6) {
        // resting / sliding along: positional correction only
        b.x -= bnx * bestPen;
        b.z -= bnz * bestPen;
        continue;
      }
      const tb = Math.min(h * 1.5, bestPen / vn);
      b.x -= b.vx * tb;
      b.z -= b.vz * tb;
      this.cushionImpulse(b, bnx, bnz);
      b.x += b.vx * tb;
      b.z += b.vz * tb;
      this.events.push({ type: 'cushion', frozen: !!(this.frozenRails[b.id] & (1 << rail)), t: this.time - tb, id: b.id, speed: vn, x: b.x, z: b.z, jaw: isJaw, pocket });
      this.onContact?.([b.id]);
    }
  }

  /** Han (2005) cushion impulse in the cushion frame (n into cushion, t = up × n, z up). */
  private cushionImpulse(b: Ball, nx: number, nz: number): void {
    const { R, m } = this.spec;
    const tx = nz;
    const tz = -nx;
    const vX = b.vx * nx + b.vz * nz;
    const vY = b.vx * tx + b.vz * tz;
    const wX = b.wx * nx + b.wz * nz;
    const wY = b.wx * tx + b.wz * tz;
    const wZ = b.wy;
    const sn = this.sinTheta;
    const cs = this.cosTheta;
    const e = Math.max(0.6, this.spec.eCushion - this.spec.eCushionSlope * vX);
    const mu = this.spec.muCushion;
    const sx = vX * sn + R * wY;
    const sy = -vY - R * wZ * cs + R * wX * sn;
    const c = vX * cs;
    const A = 7 / (2 * m);
    const Bc = 1 / m;
    const PzE = ((1 + e) * c) / Bc;
    const sMag = Math.hypot(sx, sy);
    const PzS = sMag / A;
    const scale = PzS <= mu * PzE || PzS === 0 ? 1 : (mu * PzE) / PzS;
    const tX = (scale * sx) / A;
    const tY = (scale * sy) / A;
    const PX = -tX * sn - PzE * cs;
    const PY = tY;
    const PZ = tX * cs - PzE * sn;
    const nvX = vX + PX / m;
    const nvY = vY + PY / m;
    const k = R * this.invI;
    const nwX = wX - k * PY * sn;
    const nwY = wY + k * (PX * sn - PZ * cs);
    const nwZ = wZ + k * PY * cs;
    b.vx = nvX * nx + nvY * tx;
    b.vz = nvX * nz + nvY * tz;
    b.wx = nwX * nx + nwY * tx;
    b.wz = nwX * nz + nwY * tz;
    b.wy = nwZ;
    b.moving = true;
  }

  private checkPocket(b: Ball): void {
    const { HL, HW } = this.table;
    const R = this.spec.R;
    if (Math.abs(b.x) < HL - 0.02 && Math.abs(b.z) < HW - 0.02) return;
    if (b.y > R * 1.6) return; // flying over the pocket
    for (const p of this.table.pockets) {
      const dx = b.x - p.x;
      const dz = b.z - p.z;
      if (dx * dx + dz * dz < p.r * p.r) {
        this.capture(b, p);
        return;
      }
    }
    const edge = this.spec.cushionDepth + this.spec.railW;
    if (Math.abs(b.x) > HL + edge || Math.abs(b.z) > HW + edge) {
      this.remove(b.id);
      b.pocket = -1;
      this.events.push({ type: 'offTable', t: this.time, id: b.id });
    }
  }

  private capture(b: Ball, p: Pocket): void {
    b.state = 'falling';
    b.pocket = p.id;
    b.vy = 0;
    this.events.push({ type: 'pocket', t: this.time, id: b.id, pocket: p.id, speed: b.speed });
    this.onContact?.([b.id]);
  }

  private fall(b: Ball, h: number): void {
    const R = this.spec.R;
    const p = this.table.pockets[b.pocket];
    b.vy -= GRAVITY * h;
    b.x += b.vx * h;
    b.y += b.vy * h;
    b.z += b.vz * h;
    this.integrateRotation(b, h);
    // roll over the rim: allowed radius shrinks as the ball sinks below the bed
    const sink = Math.min(1, Math.max(0, (R - b.y) / R));
    const maxRad = p.r - R * 0.95 * sink;
    const dx = b.x - p.x;
    const dz = b.z - p.z;
    const d = Math.hypot(dx, dz);
    if (d > maxRad && d > 1e-6) {
      const nx = dx / d;
      const nz = dz / d;
      b.x = p.x + nx * maxRad;
      b.z = p.z + nz * maxRad;
      const vr = b.vx * nx + b.vz * nz;
      if (vr > 0) {
        b.vx -= 1.25 * vr * nx;
        b.vz -= 1.25 * vr * nz;
      }
      b.vx *= 0.985;
      b.vz *= 0.985;
    }
    const bottom = -0.16 + this.bagCounts[p.id] * R * 0.55;
    if (b.y < bottom) {
      b.y = bottom;
      b.state = 'pocketed';
      b.moving = false;
      b.vx = b.vy = b.vz = 0;
      b.wx = b.wy = b.wz = 0;
      // settle near the bottom of the net, spread a little
      const a = this.bagCounts[p.id] * 2.4;
      const rr = Math.min(p.r - R, 0.012) * (this.bagCounts[p.id] > 0 ? 1 : 0);
      b.x = p.x + Math.cos(a) * rr;
      b.z = p.z + Math.sin(a) * rr;
      this.bagCounts[p.id]++;
    }
  }
}
