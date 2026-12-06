import * as THREE from 'three';
import type { TableSpec } from '../physics/specs';
import { makeTipChalk } from './textures';

type Kind =
  | 'leather'
  | 'brass'
  | 'ferrule'
  | 'shaft'
  | 'steel'
  | 'ringBlack'
  | 'ringSilver'
  | 'forearm'
  | 'wrap'
  | 'sleeve'
  | 'cap'
  | 'bumper';

interface Seg {
  d0: number;
  d1: number;
  kind: Kind;
  r: (d: number) => number;
  n: number;
}

/** [colour, roughness, metalness, clearcoat] per surface */
const SURF: Record<Kind, [string, number, number, number]> = {
  leather: ['#4a2d1a', 0.85, 0, 0],
  brass: ['#c8a04c', 0.24, 1, 0],
  ferrule: ['#f0ece1', 0.32, 0, 0.5],
  shaft: ['#ead6aa', 0.42, 0, 0.55],
  steel: ['#c9ced3', 0.22, 1, 0],
  ringBlack: ['#0f0f10', 0.3, 0, 1],
  ringSilver: ['#d7dbe0', 0.2, 1, 0],
  forearm: ['#d9bb88', 0.35, 0, 1],
  wrap: ['#18181a', 0.88, 0, 0],
  sleeve: ['#17100c', 0.3, 0, 1],
  cap: ['#0c0c0d', 0.25, 0, 1],
  bumper: ['#121212', 0.75, 0, 0],
};

function rng(seed: number) {
  return () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
}

/**
 * Hand-built cue turned on a lathe, one continuous mesh: layered leather tip with a chalked dome,
 * ferrule, pro-taper shaft, joint collar, and a butt with spliced points.
 * - snooker: one-piece-look ash shaft with its arrow grain, brass ferrule and 3/4 brass joint,
 *   ebony butt with four long splice points.
 * - pool: maple shaft, white ferrule, steel joint with black rings, bird's-eye forearm with
 *   four veneered ebony points, Irish-linen wrap, ebony sleeve with pearl inlays, rubber bumper.
 * One atlas (colour + roughness/metalness/clearcoat) maps along the length, so every inlay and
 * ring sits exactly where the profile changes. Built along -Z with the tip at the origin.
 */
export class CueModel {
  readonly group = new THREE.Group();
  readonly length: number;
  private disposables: { dispose(): void }[] = [];
  /** last posed contact point on the cue ball and the cue axis (toward the ball) */
  readonly contact = new THREE.Vector3();
  readonly axis = new THREE.Vector3(1, 0, 0);

  constructor(spec: TableSpec, maxAniso: number) {
    const L = spec.cueLength;
    this.length = L;
    const tipR = spec.tipRadius;
    const snooker = spec.mode === 'snooker';
    const dome = 0.0016;
    const tipEnd = snooker ? 0.0075 : 0.0095;
    const ferruleEnd = tipEnd + (snooker ? 0.017 : 0.022);
    const jointAt = snooker ? L * 0.7 : L * 0.5;
    const jointR = snooker ? 0.0112 : 0.0107;
    const buttR = snooker ? 0.0148 : 0.0152;
    const fR = tipR * 1.03;
    const shaftR = (d: number) => {
      const k = Math.max(0, (d - 0.28) / (jointAt - 0.28));
      return fR + (jointR - fR) * Math.pow(k, 1.2);
    };
    const jointEnd = jointAt + (snooker ? 0.022 : 0.026);
    const buttStart = jointEnd;
    const buttR0 = jointR + 0.0004;
    const buttRad = (d: number) => {
      const k = THREE.MathUtils.clamp((d - buttStart) / (L - 0.012 - buttStart), 0, 1);
      return buttR0 + (buttR - buttR0) * Math.pow(k, 0.85);
    };
    const c = (r: number) => () => r;
    const segs: Seg[] = [];
    segs.push({ d0: dome, d1: tipEnd, kind: 'leather', r: c(tipR), n: 2 });
    segs.push({ d0: tipEnd, d1: ferruleEnd, kind: snooker ? 'brass' : 'ferrule', r: c(fR), n: 2 });
    segs.push({ d0: ferruleEnd, d1: jointAt, kind: 'shaft', r: shaftR, n: 48 });
    let forearmEnd = 0;
    let wrapStart = 0;
    let wrapEnd = 0;
    let sleeveEnd = 0;
    if (snooker) {
      segs.push({ d0: jointAt, d1: jointEnd, kind: 'brass', r: c(jointR + 0.0007), n: 2 });
      segs.push({ d0: jointEnd, d1: L - 0.05, kind: 'forearm', r: buttRad, n: 30 });
      segs.push({ d0: L - 0.05, d1: L - 0.044, kind: 'brass', r: (d) => buttRad(d) + 0.0002, n: 2 });
      segs.push({ d0: L - 0.044, d1: L - 0.012, kind: 'cap', r: buttRad, n: 3 });
    } else {
      const B = L - jointEnd;
      forearmEnd = jointEnd + 0.36 * B;
      wrapStart = forearmEnd + 0.007;
      wrapEnd = wrapStart + 0.38 * B;
      sleeveEnd = L - 0.03;
      segs.push({ d0: jointAt - 0.003, d1: jointAt, kind: 'ringBlack', r: c(jointR + 0.0004), n: 2 });
      segs.push({ d0: jointAt, d1: jointEnd - 0.003, kind: 'steel', r: c(jointR + 0.0006), n: 2 });
      segs.push({ d0: jointEnd - 0.003, d1: jointEnd, kind: 'ringBlack', r: c(jointR + 0.0004), n: 2 });
      segs.push({ d0: jointEnd, d1: forearmEnd, kind: 'forearm', r: buttRad, n: 16 });
      segs.push({ d0: forearmEnd, d1: wrapStart, kind: 'ringSilver', r: buttRad, n: 2 });
      segs.push({ d0: wrapStart, d1: wrapEnd, kind: 'wrap', r: buttRad, n: 12 });
      segs.push({ d0: wrapEnd, d1: wrapEnd + 0.007, kind: 'ringSilver', r: buttRad, n: 2 });
      segs.push({ d0: wrapEnd + 0.007, d1: sleeveEnd, kind: 'sleeve', r: buttRad, n: 6 });
      segs.push({ d0: sleeveEnd, d1: L - 0.012, kind: 'cap', r: buttRad, n: 2 });
    }
    segs.push({ d0: L - 0.012, d1: L, kind: 'bumper', r: (d) => buttRad(L - 0.012) * (1 - 0.3 * Math.pow((d - (L - 0.012)) / 0.012, 3)), n: 5 });

    // ---- lathe profile (radius, -distance) along the whole cue
    const prof: THREE.Vector2[] = [];
    for (const s of segs) {
      for (let i = 0; i <= s.n; i++) {
        const d = s.d0 + ((s.d1 - s.d0) * i) / s.n;
        prof.push(new THREE.Vector2(s.r(d), -d));
      }
    }
    prof.push(new THREE.Vector2(0.0004, -L));
    const geo = new THREE.LatheGeometry(prof, 48);
    // v = distance along the cue (the default lathe v is per profile point)
    const pos = geo.attributes.position as THREE.BufferAttribute;
    const uv = geo.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) uv.setY(i, 1 - -pos.getY(i) / L);

    // ---- atlas
    const W = 256;
    const H = 4096;
    const yOf = (d: number) => (d / L) * H; // canvas y grows with distance from the tip (v = 1 − d/L)
    const col = document.createElement('canvas');
    col.width = W;
    col.height = H;
    const cx = col.getContext('2d')!;
    const pbr = document.createElement('canvas');
    pbr.width = W;
    pbr.height = H;
    const px = pbr.getContext('2d')!;
    const rnd = rng(snooker ? 77 : 91);
    const paint = (d0: number, d1: number, kind: Kind) => {
      const [hex, rough, metal, coat] = SURF[kind];
      cx.fillStyle = hex;
      cx.fillRect(0, yOf(d0), W, yOf(d1) - yOf(d0) + 1);
      px.fillStyle = `rgb(${Math.round(coat * 255)},${Math.round(rough * 255)},${Math.round(metal * 255)})`;
      px.fillRect(0, yOf(d0), W, yOf(d1) - yOf(d0) + 1);
    };
    for (const s of segs) paint(s.d0, s.d1, s.kind);

    // leather tip: laminated layers with chalk dust near the face
    {
      const y0 = yOf(dome);
      const y1 = yOf(tipEnd);
      const layers = snooker ? 5 : 8;
      for (let i = 1; i < layers; i++) {
        cx.fillStyle = 'rgba(15,8,4,0.55)';
        cx.fillRect(0, y0 + ((y1 - y0) * i) / layers, W, 1.2);
      }
      for (let i = 0; i < 260; i++) {
        cx.fillStyle = `rgba(70,120,190,${0.25 + rnd() * 0.4})`;
        cx.fillRect(rnd() * W, y0 + rnd() * rnd() * (y1 - y0), 1 + rnd() * 2, 1 + rnd() * 2);
      }
    }
    // shaft grain (lengthwise); ash on snooker cues shows bold arrow grain
    const grain = (d0: number, d1: number, n: number, dark: string, alpha: number, wave: number) => {
      const y0 = yOf(d0);
      const y1 = yOf(d1);
      for (let i = 0; i < n; i++) {
        const x = rnd() * W;
        cx.strokeStyle = `rgba(${dark},${alpha * (0.4 + rnd())})`;
        cx.lineWidth = 0.6 + rnd() * 1.4;
        cx.beginPath();
        const ph = rnd() * 6;
        for (let y = y0; y <= y1; y += 24) {
          const xx = x + Math.sin(y * 0.004 + ph) * wave;
          if (y === y0) cx.moveTo(xx, y);
          else cx.lineTo(xx, y);
        }
        cx.stroke();
      }
    };
    if (snooker) {
      grain(ferruleEnd, jointAt, 140, '150,105,50', 0.16, 3);
      // arrow grain: nested chevrons pointing toward the tip
      for (let k = 0; k < 2; k++) {
        const ux = (k + 0.25) * (W / 2);
        for (let a = 0; a < 7; a++) {
          const apex = ferruleEnd + 0.08 + rnd() * (jointAt - ferruleEnd - 0.25);
          const len = 0.06 + rnd() * 0.12;
          for (let j = 0; j < 4; j++) {
            cx.strokeStyle = `rgba(140,95,45,${0.18 + rnd() * 0.12})`;
            cx.lineWidth = 1.2 + rnd();
            const w = 10 + j * 9;
            cx.beginPath();
            cx.moveTo(ux - w, yOf(apex + len + j * 0.012));
            cx.lineTo(ux, yOf(apex + j * 0.012));
            cx.lineTo(ux + w, yOf(apex + len + j * 0.012));
            cx.stroke();
          }
        }
      }
      grain(jointEnd, L - 0.05, 120, '150,105,50', 0.16, 3);
    } else {
      grain(ferruleEnd, jointAt, 110, '170,135,80', 0.12, 2);
    }

    // spliced / inlaid points
    const points = (base: number, apex: number, colors: string[], main: string) => {
      const yb = yOf(base);
      const ya = yOf(apex);
      for (let k = 0; k < 4; k++) {
        const ux = (k + 0.5) * (W / 4);
        const hw = (W / 8) * 0.92;
        colors.forEach((cc, i) => {
          const g = (colors.length - i) * 2.2;
          cx.fillStyle = cc;
          cx.beginPath();
          cx.moveTo(ux - hw - g, yb);
          cx.lineTo(ux, ya - g * 2.5 * Math.sign(ya - yb));
          cx.lineTo(ux + hw + g, yb);
          cx.closePath();
          cx.fill();
        });
        cx.fillStyle = main;
        cx.beginPath();
        cx.moveTo(ux - hw, yb);
        cx.lineTo(ux, ya);
        cx.lineTo(ux + hw, yb);
        cx.closePath();
        cx.fill();
      }
    };
    if (snooker) {
      // ebony butt with four long splice points reaching up into the ash
      cx.fillStyle = '#17100c';
      cx.fillRect(0, yOf(L - 0.34), W, yOf(L - 0.05) - yOf(L - 0.34) + 1);
      points(L - 0.34, L - 0.68, ['#c9a24a'], '#17100c');
    } else {
      // bird's-eye maple forearm, four veneered ebony points from the wrap toward the joint
      const fy0 = yOf(jointEnd);
      const fy1 = yOf(forearmEnd);
      for (let i = 0; i < 420; i++) {
        cx.fillStyle = `rgba(120,80,40,${0.12 + rnd() * 0.2})`;
        cx.beginPath();
        cx.ellipse(rnd() * W, fy0 + rnd() * (fy1 - fy0), 0.8 + rnd() * 1.3, 1 + rnd() * 1.6, 0, 0, Math.PI * 2);
        cx.fill();
      }
      grain(jointEnd, forearmEnd, 60, '150,110,60', 0.12, 2);
      points(forearmEnd, jointEnd + 0.045, ['#f1ede2', '#8a1c1c', '#101010', '#f1ede2'], '#15100d');
      // linen wrap: fine cross-hatch
      const wy0 = yOf(wrapStart);
      const wy1 = yOf(wrapEnd);
      cx.save();
      cx.beginPath();
      cx.rect(0, wy0, W, wy1 - wy0);
      cx.clip();
      cx.strokeStyle = 'rgba(120,120,128,0.32)';
      cx.lineWidth = 1;
      for (let x = -wy1; x < W + wy1; x += 5) {
        cx.beginPath();
        cx.moveTo(x, wy0);
        cx.lineTo(x + (wy1 - wy0) * 0.6, wy1);
        cx.stroke();
        cx.beginPath();
        cx.moveTo(x, wy1);
        cx.lineTo(x + (wy1 - wy0) * 0.6, wy0);
        cx.stroke();
      }
      cx.restore();
      // sleeve: pearl diamonds between two silver lines
      const sMid = (wrapEnd + 0.007 + sleeveEnd) / 2;
      for (const off of [-0.022, 0.022]) {
        cx.fillStyle = '#d7dbe0';
        cx.fillRect(0, yOf(sMid + off), W, 3);
        px.fillStyle = 'rgb(0,51,255)';
        px.fillRect(0, yOf(sMid + off), W, 3);
      }
      for (let k = 0; k < 6; k++) {
        const ux = (k + 0.5) * (W / 6);
        const y = yOf(sMid);
        cx.fillStyle = '#e9e4da';
        cx.beginPath();
        cx.moveTo(ux, y - 22);
        cx.lineTo(ux + 9, y);
        cx.lineTo(ux, y + 22);
        cx.lineTo(ux - 9, y);
        cx.closePath();
        cx.fill();
      }
    }

    const colTex = new THREE.CanvasTexture(col);
    colTex.colorSpace = THREE.SRGBColorSpace;
    colTex.anisotropy = maxAniso;
    const pbrTex = new THREE.CanvasTexture(pbr);
    pbrTex.anisotropy = maxAniso;
    const mat = new THREE.MeshPhysicalMaterial({
      map: colTex,
      roughness: 1,
      roughnessMap: pbrTex,
      metalness: 1,
      metalnessMap: pbrTex,
      clearcoat: 1,
      clearcoatMap: pbrTex,
      clearcoatRoughness: 0.08,
      envMapIntensity: 0.9,
    });
    const body = new THREE.Mesh(geo, mat);
    body.castShadow = true;

    // chalked dome of the tip
    const chalk = makeTipChalk();
    const tipMat = new THREE.MeshStandardMaterial({ map: chalk, roughness: 0.97 });
    const domePts: THREE.Vector2[] = [];
    for (let i = 0; i <= 8; i++) {
      const a = (i / 8) * (Math.PI / 2);
      domePts.push(new THREE.Vector2(Math.max(0.0003, Math.sin(a) * tipR), -dome * (1 - Math.cos(a))));
    }
    const domeGeo = new THREE.LatheGeometry(domePts, 48);
    const tip = new THREE.Mesh(domeGeo, tipMat);
    this.disposables.push(colTex, pbrTex, mat, chalk, tipMat);

    for (const m of [body, tip]) {
      m.geometry.rotateX(Math.PI / 2); // lathe axis (y) → z
      this.group.add(m);
    }
    // keep the butt behind the tip (−Z)
    const box = new THREE.Box3().setFromObject(this.group);
    if (box.max.z > 0.5) this.group.children.forEach((ch) => (ch as THREE.Mesh).geometry.scale(1, 1, -1));
  }

  /**
   * Place the cue so its tip sits `gap` metres behind the contact point on the cue ball.
   * dir: horizontal aim unit vector; side/height: tip offset fractions of R.
   */
  pose(ball: THREE.Vector3, R: number, dirX: number, dirZ: number, side: number, height: number, elevation: number, gap: number): void {
    const rx = -dirZ;
    const rz = dirX;
    const a = side * R;
    const b = height * R;
    const c = Math.sqrt(Math.max(0, R * R - a * a - b * b));
    const ce = Math.cos(elevation);
    const se = Math.sin(elevation);
    const D = new THREE.Vector3(dirX * ce, -se, dirZ * ce);
    // offsets perpendicular to the cue axis (same convention as the physics)
    const up = new THREE.Vector3(se * dirX, ce, se * dirZ);
    const contact = new THREE.Vector3(ball.x, ball.y, ball.z)
      .addScaledVector(D, -c)
      .add(new THREE.Vector3(rx * a, 0, rz * a))
      .addScaledVector(up, b);
    this.contact.copy(contact);
    this.axis.copy(D);
    this.group.position.copy(contact).addScaledVector(D, -gap);
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), D);
    this.group.quaternion.copy(q);
  }

  dispose(): void {
    this.group.traverse((o) => (o as THREE.Mesh).geometry?.dispose());
    for (const d of this.disposables) d.dispose();
  }
}
