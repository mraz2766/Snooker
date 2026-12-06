import * as THREE from 'three';
import type { BallPath, Prediction } from '../physics/predict';
import type { TableGeom } from '../physics/table';
import { finite3, fitDistance, isBankContact, type Pt } from './shotRules';
import { DEG, type GuideFocus, type ShotFrame, type State } from './types';

/** Everything the camera needs to know about the game this frame. */
export interface CameraContext {
  state: State;
  topView: boolean;
  overlayVisible: boolean;
  R: number;
  cue: { x: number; y: number; z: number; onTable: boolean };
  yaw: number;
  /** pitch the player chose for the aiming view */
  pitch: number;
  /** aiming-view distance the player chose (wheel) */
  dist: number;
  distRange: [number, number];
  /** minimum cue elevation (radians): the view never dips below the cue */
  elevMin: number;
  tableOuter: { x: number; z: number };
  /** Corners of the displayed model, base and scale prop, in world space. */
  displayBounds?: THREE.Vector3[];
  openingProgress?: number;
  movingTarget?: Pt;
  /** x of the ball-in-hand area (baulk line or head string) */
  placeX: number;
  slowFocus: Pt | null;
  guideFocus: GuideFocus | null;
  /** replay: progress 0..1 and the centroid of the moving balls */
  replay?: { t: number; focus: Pt | null };
}

/**
 * The game camera: menu orbit, overhead and ball-in-hand views, the aiming view (which lifts to
 * keep bank / combination routes in frame), the fitted shot view, the replay sweep, the strike
 * kick, and guards that keep a NaN out of the smoothed state (one would stick forever and black
 * the screen).
 */
export class CameraRig {
  readonly camPos = new THREE.Vector3(-4, 2, 0);
  readonly camTarget = new THREE.Vector3();
  readonly camUp = new THREE.Vector3(0, 1, 0);
  shotFrame: ShotFrame | null = null;
  autoFrame = 0;
  private shake = 0;
  private shakeT = 0;
  private fitCam = new THREE.PerspectiveCamera();
  private debugCam: { pos: THREE.Vector3; target: THREE.Vector3 } | null = null;
  private fitPoint = new THREE.Vector3();
  private smoothFocus = new THREE.Vector3();

  constructor(private camera: THREE.PerspectiveCamera) {}

  /** Call after the main camera's projection changed. */
  syncProjection(): void {
    this.fitCam.copy(this.camera);
    this.fitCam.updateProjectionMatrix();
  }

  /** QA: pin the camera (pass null to release). */
  pin(pos: number[] | null, target?: number[]): void {
    this.debugCam = pos && target ? { pos: new THREE.Vector3(...pos), target: new THREE.Vector3(...target) } : null;
  }

  /** Impact feel on the strike: a camera kick that scales with the stroke. */
  kick(power: number): void {
    this.shake = 0.0012 + 0.006 * Math.pow(power, 1.6);
    this.shakeT = 0;
  }

  /**
   * Frame the running shot: an elevated view from behind the stroke whose distance is fitted so
   * every predicted ball path (cue ball, object balls, cushions it banks off, the pocket) stays in
   * shot. Bank and combination shots get a higher, more top-down angle so the geometry reads.
   */
  frameShot(pred: Prediction | { paths: Map<number, BallPath>; firstHit: number | null }, table: TableGeom, R: number, fx: number, fz: number, subjects: Pt[] = []): void {
    const pts: Pt[] = [...subjects];
    const pockets: Pt[] = [];
    let banks = false;
    let combo = false;
    for (const [id, p] of pred.paths) {
      if (p.pts.length < 4) continue;
      let len = 0;
      for (let i = 0; i < p.pts.length; i += 2) {
        if (i > 0) len += Math.hypot(p.pts[i] - p.pts[i - 2], p.pts[i + 1] - p.pts[i - 1]);
        if (len > (id === 0 ? 2.2 : 3)) break;
        if (i % 6 === 0 || i === p.pts.length - 2) pts.push({ x: p.pts[i], z: p.pts[i + 1] });
      }
      if (id !== 0 && p.potted >= 0) {
        const pk = table.pockets[p.potted];
        pts.push(pk);
        if (!pockets.includes(pk)) pockets.push(pk);
        if (p.partners.some((q, k) => q < 0 && isBankContact(table, R, p.pts[p.contacts[k] * 2], p.pts[p.contacts[k] * 2 + 1], p.potted))) banks = true;
        if (pred.firstHit !== null && pred.firstHit !== id) combo = true;
      }
    }
    if (!pts.length) {
      this.shotFrame = null;
      return;
    }
    const pitch = (banks || combo ? 56 : 42) * DEG;
    const f = fitDistance(pts, fx, fz, pitch, 0.82, this.camera.fov, this.camera.aspect);
    this.shotFrame = { ...f, pitch, fx, fz, pockets: pockets.map(({ x, z }) => ({ x, z })) };
  }

  /** Compute the wanted pose for this frame, smooth toward it, and apply it. Returns the tilt-shift strength. */
  update(dt: number, c: CameraContext): number {
    if (this.debugCam) {
      this.camera.up.set(0, 1, 0);
      this.camera.position.copy(this.debugCam.pos);
      this.camera.lookAt(this.debugCam.target);
      return 0.4;
    }
    const cb = c.cue;
    const d = { x: Math.cos(c.yaw), z: Math.sin(c.yaw) };
    const pos = new THREE.Vector3();
    const target = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0);
    const aspect = this.camera.aspect;
    const overhead = c.topView || c.state === 'placing' || c.state === 'frameover' || c.state === 'arrange';
    if (c.state === 'opening') {
      this.aimPose(dt, c, d, pos, target);
      this.openingPose(c, pos, target);
    } else if (c.state === 'menu' || (c.state === 'frameover' && c.overlayVisible)) {
      // slow showcase orbit behind the menu (a little closer and quicker for the victory screen)
      const win = c.state === 'frameover';
      const a = performance.now() * (win ? 0.00011 : 0.00006);
      const r = win ? 2.9 : 3.4;
      pos.set(Math.cos(a) * r, win ? 1.7 : 2.0, Math.sin(a) * r);
      target.set(0, -0.15, 0);
    } else if (c.state === 'replay') {
      this.replayPose(c, pos, target);
    } else if (overhead) {
      const fitX = (c.tableOuter.x + 0.08) * 1.08;
      const fitZ = (c.tableOuter.z + 0.08) * 1.08;
      const tf = Math.tan((this.camera.fov * DEG) / 2);
      if (aspect >= 1) {
        // a slightly tilted overhead reads as a model on a table rather than a flat map
        const h = Math.max(fitZ / tf, fitX / (tf * aspect)) * 1.02;
        pos.set(0, h, h * 0.2);
        up.set(0, 0, -1);
      } else {
        const h = Math.max(fitX / tf, fitZ / (tf * aspect)) * 1.02;
        pos.set(-h * 0.2, h, 0);
        up.set(1, 0, 0);
      }
      target.set(0, 0, 0);
      if (c.state === 'placing' && !c.topView) {
        target.set(c.placeX + 0.85, -0.05, 0);
        pos.set(c.placeX - 1.05, 1.85, 0);
        up.set(0, 1, 0);
      }
    } else if (c.state === 'running') {
      const sf = this.shotFrame;
      if (sf) {
        // fitted to the predicted paths; drifts toward a pocket during the slow-motion finish
        let dist = sf.dist;
        target.set(sf.cx, 0, sf.cz);
        if (c.slowFocus) {
          target.lerp(new THREE.Vector3(c.slowFocus.x, 0, c.slowFocus.z), 0.3);
          dist *= 0.88;
        }
        pos.set(target.x - sf.fx * dist * Math.cos(sf.pitch), dist * Math.sin(sf.pitch), target.z - sf.fz * dist * Math.cos(sf.pitch));
      } else {
        const cx = cb.onTable ? cb.x : 0;
        const cz = cb.onTable ? cb.z : 0;
        target.set(cx * 0.55, 0, cz * 0.55);
        if (c.slowFocus) target.lerp(new THREE.Vector3(c.slowFocus.x, 0, c.slowFocus.z), 0.5);
        pos.set(target.x - d.x * 1.9, 1.05, target.z - d.z * 1.9);
      }
      const subjects = [...(sf?.pockets ?? [])];
      if (cb.onTable) subjects.push(cb);
      if (c.movingTarget) subjects.push(c.movingTarget);
      if (c.slowFocus) subjects.push(c.slowFocus);
      this.fitSubjects(pos, target, subjects, c.R, c.R * 1.7, 0.78);
    } else {
      this.aimPose(dt, c, d, pos, target);
    }
    // never let a bad value into the smoothed camera: one NaN would stick forever (black screen)
    if (!finite3(pos) || !finite3(target)) {
      this.autoFrame = 0;
      this.shotFrame = null;
      pos.set(cb.x - d.x * 1.2, 0.6, cb.z - d.z * 1.2);
      target.set(cb.x, 0, cb.z);
      if (!finite3(pos) || !finite3(target)) {
        pos.set(-3, 2, 0);
        target.set(0, 0, 0);
      }
    }
    if (!finite3(this.camPos) || !finite3(this.camTarget) || !finite3(this.camUp)) {
      this.camPos.copy(pos);
      this.camTarget.copy(target);
      this.camUp.copy(up);
    }
    const aimCam = (c.state === 'aim' || c.state === 'charge' || c.state === 'stroke') && !c.topView;
    const rate = aimCam ? 12 : c.state === 'menu' ? 1.5 : c.state === 'replay' ? 2.2 : 3.5;
    const k = c.state === 'opening' ? 1 : 1 - Math.exp(-Math.max(0, dt) * rate);
    this.camPos.lerp(pos, k);
    this.camTarget.lerp(target, k);
    this.camUp.lerp(up, k).normalize();
    if (!finite3(this.camUp) || this.camUp.lengthSq() < 0.5) this.camUp.set(0, 1, 0);
    this.camera.position.copy(this.camPos);
    this.camera.up.copy(this.camUp);
    this.camera.lookAt(this.camTarget);
    // camera kick on the strike
    if (this.shake > 0) {
      this.shakeT += dt;
      const a = this.shake * Math.exp(-this.shakeT * 16);
      if (a < 1e-5) this.shake = 0;
      else {
        this.camera.position.addScaledVector(this.camera.up, a * Math.sin(this.shakeT * 90));
        this.camera.translateZ(a * 2.5 * Math.cos(this.shakeT * 70));
      }
    }
    if (c.state === 'opening') return 0.4 * (1 - (c.openingProgress ?? 0));
    return c.state === 'menu' || c.state === 'frameover' || c.state === 'replay' ? 0.45 : 0;
  }

  /** Fit the subjects to the usable part of the frame. Only the display shot may shift off the cue line. */
  private fitSubjects(pos: THREE.Vector3, target: THREE.Vector3, points: (Pt & { y?: number })[], y: number, radius: number, fill: number, center = false): void {
    this.fitCam.position.copy(pos);
    this.fitCam.up.set(0, 1, 0);
    this.fitCam.lookAt(target);
    this.fitCam.updateMatrixWorld();
    const tanV = Math.tan(this.camera.fov * DEG / 2) * fill;
    const tanH = tanV * this.camera.aspect;
    let left = Infinity, right = -Infinity, bottom = Infinity, top = -Infinity;
    for (const p of points) {
      const v = this.fitPoint.set(p.x, p.y ?? y, p.z).applyMatrix4(this.fitCam.matrixWorldInverse);
      if (!finite3(v)) continue;
      // At distance D the allowed interval on each axis is ±tan(fov/2) * (D - z).
      left = Math.min(left, v.x - radius - tanH * v.z);
      right = Math.max(right, v.x + radius + tanH * v.z);
      bottom = Math.min(bottom, v.y - radius - tanV * v.z);
      top = Math.max(top, v.y + radius + tanV * v.z);
    }
    if (left === Infinity) return;
    const x = center ? (left + right) * 0.5 : 0;
    const dy = center ? (bottom + top) * 0.5 : 0;
    const back = Math.max((right - x) / tanH, (x - left) / tanH, (top - dy) / tanV, (dy - bottom) / tanV, 0);
    const offset = this.fitPoint.set(x, dy, back).applyQuaternion(this.fitCam.quaternion);
    pos.add(offset);
    if (center) target.add(offset.set(x, dy, 0).applyQuaternion(this.fitCam.quaternion));
  }

  /** Arc around the baulk corner as the lens moves from the entire plinth down to the cue. */
  private openingPose(c: CameraContext, pos: THREE.Vector3, target: THREE.Vector3): void {
    const t = c.openingProgress ?? 0;
    const center = new THREE.Vector3(0, -0.32, 0);
    const wideYaw = (this.camera.aspect < 1 ? -27 : -52) * DEG;
    const widePitch = 26 * DEG;
    const axis = (yaw: number, pitch: number) => new THREE.Vector3(-Math.cos(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.sin(yaw) * Math.cos(pitch));
    const wide = center.clone().add(axis(wideYaw, widePitch));
    this.fitSubjects(wide, center, c.displayBounds ?? [], 0, 0, 0.9, true);
    const toEye = pos.clone().sub(target);
    const aimPitch = Math.atan2(toEye.y, Math.hypot(toEye.x, toEye.z));
    const angle = Math.atan2(Math.sin(c.yaw - wideYaw), Math.cos(c.yaw - wideYaw));
    const distance = THREE.MathUtils.lerp(wide.distanceTo(center), toEye.length(), t);
    target.lerp(center, 1 - t);
    pos.copy(target).addScaledVector(axis(wideYaw + angle * t, THREE.MathUtils.lerp(widePitch, aimPitch, t)), distance);
  }

  /** Aiming view: behind the cue ball; rises and pulls back for bank / combination / kick routes. */
  private aimPose(dt: number, c: CameraContext, d: Pt, pos: THREE.Vector3, target: THREE.Vector3): void {
    const { R, cue: cb } = c;
    const [dLo, dHi] = c.distRange;
    const dist0 = THREE.MathUtils.clamp(c.dist, dLo, dHi);
    // pulled back, the view tilts down so the table stays in frame instead of sliding off
    const far = THREE.MathUtils.clamp((dist0 - 1) / (dHi - 1), 0, 1);
    const pitch0 = Math.max(c.pitch, c.elevMin + 4 * DEG, far * 24 * DEG);
    // look a fixed way ahead of the cue ball, not proportionally to the zoom
    const lead = Math.min(dist0, 1) * 0.35;
    const gf = c.guideFocus;
    const pose = (af: number) => {
      const pitch = Math.min(72 * DEG, pitch0 + af * 38 * DEG);
      const dist = dist0 * (1 + af * 1.7);
      const tg = new THREE.Vector3(cb.x + d.x * lead, R, cb.z + d.z * lead);
      if (gf && af > 0 && gf.pts.length) {
        let mx = 0;
        let mz = 0;
        for (const p of gf.pts) {
          mx += p.x;
          mz += p.z;
        }
        tg.lerp(new THREE.Vector3(mx / gf.pts.length, R, mz / gf.pts.length), 0.55 * af);
      }
      const ps = new THREE.Vector3(tg.x - d.x * dist * Math.cos(pitch), tg.y + dist * Math.sin(pitch), tg.z - d.z * dist * Math.cos(pitch));
      return { tg, ps };
    };
    let want = 0;
    if (gf && gf.kind !== 'plain' && gf.pts.length && !c.topView) {
      want = 1;
      for (const af of [0, 0.2, 0.4, 0.6, 0.8]) {
        const p = pose(af);
        this.fitCam.position.copy(p.ps);
        this.fitCam.up.set(0, 1, 0);
        this.fitCam.lookAt(p.tg);
        this.fitCam.updateMatrixWorld();
        const ok = gf.pts.every((q) => {
          const v = new THREE.Vector3(q.x, R, q.z).project(this.fitCam);
          return v.z < 1 && Math.abs(v.x) < 0.9 && v.y < 0.72 && v.y > -0.88;
        });
        if (ok) {
          want = af;
          break;
        }
      }
    }
    this.autoFrame += (want - this.autoFrame) * (1 - Math.exp(-dt * 3));
    if (this.autoFrame < 0.002 || !Number.isFinite(this.autoFrame)) this.autoFrame = 0;
    const p = pose(this.autoFrame);
    target.copy(p.tg);
    pos.copy(p.ps);
    const subjects: Pt[] = [cb, ...(gf?.pts ?? [])];
    this.fitSubjects(pos, target, subjects, R, R * 1.7, 0.76);
  }

  /** Replay: a slow sweep around the shot, following the balls in play. */
  private replayPose(c: CameraContext, pos: THREE.Vector3, target: THREE.Vector3): void {
    const r = c.replay ?? { t: 0, focus: null };
    const sf = this.shotFrame;
    const base = new THREE.Vector3(sf ? sf.cx : 0, 0, sf ? sf.cz : 0);
    if (r.focus) this.smoothFocus.lerp(new THREE.Vector3(r.focus.x, 0, r.focus.z), 0.06);
    else this.smoothFocus.lerp(base, 0.03);
    if (!finite3(this.smoothFocus)) this.smoothFocus.copy(base);
    target.copy(base).lerp(this.smoothFocus, 0.45);
    const yaw0 = sf ? Math.atan2(sf.fz, sf.fx) : c.yaw;
    // swing from one side of the stroke line to the other while the shot plays
    const yaw = yaw0 + (r.t - 0.5) * 1.1;
    const pitch = 34 * DEG;
    const dist = Math.max(1.1, (sf ? sf.dist : 2.4) * 0.82);
    pos.set(target.x - Math.cos(yaw) * dist * Math.cos(pitch), dist * Math.sin(pitch), target.z - Math.sin(yaw) * dist * Math.cos(pitch));
  }

  /** Start the replay sweep from the current framing. */
  beginReplay(focus: Pt): void {
    this.smoothFocus.set(focus.x, 0, focus.z);
  }
}
