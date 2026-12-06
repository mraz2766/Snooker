import * as THREE from 'three';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';

export interface GuideLine {
  pts: number[]; // x,z pairs
  color: number;
  width: number;
  opacity: number;
  dashed?: boolean;
  /** fade the opacity out along the path (split into several pieces) */
  fade?: boolean;
  /** draw a soft dark under-stroke so the line reads on any cloth colour */
  halo?: boolean;
}

export type MarkerKind = 'bounce' | 'stop' | 'contact';

export interface GuideMarker {
  x: number;
  z: number;
  kind: MarkerKind;
  color: number;
}

const POOL = 36;
const FADE_PIECES = 5;

/**
 * Screen-space fat lines (with halo under-strokes and fading tails), a ghost ball with its
 * contact point, and small ground markers: cushion bounce ticks and the cue-ball stop ring.
 */
export class AimGuide {
  readonly group = new THREE.Group();
  private lines: Line2[] = [];
  private mats: LineMaterial[] = [];
  private ghost: THREE.Mesh;
  private ghostRing: THREE.Mesh;
  private contactDot: THREE.Mesh;
  private markers: THREE.Mesh[] = [];
  private y = 0.0025;
  private R: number;

  constructor(R: number) {
    this.R = R;
    for (let i = 0; i < POOL; i++) {
      const mat = new LineMaterial({
        color: 0xffffff,
        linewidth: 2,
        transparent: true,
        opacity: 0.9,
        depthTest: true,
        depthWrite: false,
        dashed: false,
        dashSize: 0.018,
        gapSize: 0.012,
      });
      const line = new Line2(new LineGeometry(), mat);
      line.visible = false;
      line.renderOrder = 10;
      this.mats.push(mat);
      this.lines.push(line);
      this.group.add(line);
    }
    // ghost ball: faint body + crisp ring on the cloth
    this.ghost = new THREE.Mesh(
      new THREE.SphereGeometry(R, 40, 24),
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.12, depthWrite: false }),
    );
    this.ghost.renderOrder = 11;
    this.group.add(this.ghost);
    this.ghostRing = new THREE.Mesh(
      new THREE.RingGeometry(R * 0.93, R * 1.03, 56),
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85, depthWrite: false }),
    );
    this.ghostRing.rotation.x = -Math.PI / 2;
    this.ghostRing.renderOrder = 11;
    this.group.add(this.ghostRing);
    this.contactDot = new THREE.Mesh(
      new THREE.SphereGeometry(R * 0.11, 14, 10),
      new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: true }),
    );
    this.group.add(this.contactDot);
    for (let i = 0; i < 12; i++) {
      const m = new THREE.Mesh(
        new THREE.RingGeometry(0.78, 1, 40),
        new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.6, depthWrite: false, side: THREE.DoubleSide }),
      );
      m.rotation.x = -Math.PI / 2;
      m.visible = false;
      m.renderOrder = 11;
      this.markers.push(m);
      this.group.add(m);
    }
  }

  setResolution(w: number, h: number): void {
    for (const m of this.mats) m.resolution.set(w, h);
  }

  /** Split a polyline into `n` pieces of equal length. */
  private static pieces(pts: number[], n: number): number[][] {
    let total = 0;
    for (let i = 2; i < pts.length; i += 2) total += Math.hypot(pts[i] - pts[i - 2], pts[i + 1] - pts[i - 1]);
    if (total <= 0) return [pts];
    const out: number[][] = [];
    let cur: number[] = [pts[0], pts[1]];
    let acc = 0;
    let k = 1;
    for (let i = 2; i < pts.length; i += 2) {
      let ax = pts[i - 2];
      let az = pts[i - 1];
      const bx = pts[i];
      const bz = pts[i + 1];
      let sl = Math.hypot(bx - ax, bz - az);
      while (k < n && acc + sl >= (total * k) / n) {
        const t = ((total * k) / n - acc) / sl;
        const mx = ax + (bx - ax) * t;
        const mz = az + (bz - az) * t;
        cur.push(mx, mz);
        out.push(cur);
        cur = [mx, mz];
        acc += Math.hypot(mx - ax, mz - az);
        sl = Math.hypot(bx - mx, bz - mz);
        ax = mx;
        az = mz;
        k++;
      }
      cur.push(bx, bz);
      acc += sl;
    }
    if (cur.length >= 4) out.push(cur);
    return out;
  }

  setLines(list: GuideLine[]): void {
    // expand halos and fades into plain strokes (halos first so they sit underneath)
    const flat: GuideLine[] = [];
    for (const l of list) {
      if (l.pts.length < 4) continue;
      if (l.halo) flat.push({ pts: l.pts, color: 0x000000, width: l.width + 3, opacity: l.opacity * 0.22, dashed: l.dashed });
    }
    for (const l of list) {
      if (l.pts.length < 4) continue;
      if (l.fade) {
        const ps = AimGuide.pieces(l.pts, FADE_PIECES);
        ps.forEach((p, i) => flat.push({ ...l, pts: p, opacity: l.opacity * (1 - (i / ps.length) * 0.85), fade: false }));
      } else flat.push(l);
    }
    for (let i = 0; i < this.lines.length; i++) {
      const line = this.lines[i];
      const spec = flat[i];
      if (!spec) {
        line.visible = false;
        continue;
      }
      const pos: number[] = [];
      for (let k = 0; k < spec.pts.length; k += 2) pos.push(spec.pts[k], this.y, spec.pts[k + 1]);
      line.geometry.dispose();
      const g = new LineGeometry();
      g.setPositions(pos);
      line.geometry = g;
      const mat = this.mats[i];
      mat.color.setHex(spec.color);
      mat.linewidth = spec.width;
      mat.opacity = spec.opacity;
      if (mat.dashed !== !!spec.dashed) {
        mat.dashed = !!spec.dashed;
        mat.needsUpdate = true;
      }
      if (spec.dashed) line.computeLineDistances();
      line.visible = true;
    }
  }

  setGhost(visible: boolean, x = 0, y = 0, z = 0, color = 0xffffff): void {
    this.ghost.visible = visible;
    this.ghostRing.visible = visible;
    if (!visible) return;
    this.ghost.position.set(x, y, z);
    this.ghostRing.position.set(x, 0.0018, z);
    (this.ghostRing.material as THREE.MeshBasicMaterial).color.setHex(color);
    (this.ghost.material as THREE.MeshBasicMaterial).color.setHex(color);
  }

  setContact(visible: boolean, x = 0, y = 0, z = 0, color = 0xffffff): void {
    this.contactDot.visible = visible;
    if (!visible) return;
    this.contactDot.position.set(x, y, z);
    (this.contactDot.material as THREE.MeshBasicMaterial).color.setHex(color);
  }

  setMarkers(list: GuideMarker[]): void {
    const R = this.R;
    this.markers.forEach((m, i) => {
      const s = list[i];
      m.visible = !!s;
      if (!s) return;
      m.position.set(s.x, 0.0021, s.z);
      const mat = m.material as THREE.MeshBasicMaterial;
      mat.color.setHex(s.color);
      if (s.kind === 'bounce') {
        m.scale.setScalar(R * 0.42);
        mat.opacity = 0.9;
      } else if (s.kind === 'stop') {
        m.scale.setScalar(R * 1.02);
        mat.opacity = 0.65;
      } else {
        m.scale.setScalar(R * 0.3);
        mat.opacity = 0.9;
      }
    });
  }

  dispose(): void {
    const geometries = new Set<THREE.BufferGeometry>();
    const materials = new Set<THREE.Material>();
    this.group.traverse(node => {
      if (!(node instanceof THREE.Mesh)) return;
      geometries.add(node.geometry);
      for (const material of Array.isArray(node.material) ? node.material : [node.material]) materials.add(material);
    });
    geometries.forEach(geometry => geometry.dispose());
    materials.forEach(material => material.dispose());
  }

  hide(): void {
    this.setLines([]);
    this.setGhost(false);
    this.setContact(false);
    this.setMarkers([]);
  }
}
