import * as THREE from 'three';
import type { TableSpec } from '../physics/specs';
import type { TableGeom } from '../physics/table';

/** Procedural, high-resolution textures (no external assets needed). */

function canvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  return [c, ctx];
}

function mulberry(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}


export interface BedTextureResult {
  map: THREE.CanvasTexture;
  minX: number;
  minZ: number;
  w: number;
  h: number;
}

/** Bed cloth with exact markings (baulk line, D, spots) at physical positions. */
export function makeBedTexture(spec: TableSpec, geom: TableGeom, extent: number, maxAniso: number): BedTextureResult {
  const minX = -geom.HL - extent;
  const minZ = -geom.HW - extent;
  const w = 2 * (geom.HL + extent);
  const h = 2 * (geom.HW + extent);
  const W = bedWidth;
  const H = Math.round((W * h) / w);
  const sx = W / w;
  const px = (x: number) => (x - minX) * sx;
  const pz = (z: number) => (z - minZ) * sx;
  // base with very soft vignette from canopy light pooling (subtle, physical-looking)
  const key = `${spec.mode}|${W}|${H}`;
  const cached = bedCache.get(key);
  if (cached) return { map: cached, minX, minZ, w, h };
  const [c, ctx] = canvas(W, H);
  ctx.fillStyle = spec.clothColor;
  ctx.fillRect(0, 0, W, H);
  // large, soft unevenness of the dye and the brushing (fine fibre detail is in the felt shader)
  {
    const rnd = mulberry(7);
    for (let i = 0; i < 140; i++) {
      const x = rnd() * W;
      const y = rnd() * H;
      const r = (0.15 + rnd() * 0.45) * sx;
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      const c = rnd() < 0.5 ? '255,255,240' : '0,10,0';
      g.addColorStop(0, `rgba(${c},${0.012 + rnd() * 0.018})`);
      g.addColorStop(1, `rgba(${c},0)`);
      ctx.fillStyle = g;
      ctx.fillRect(x - r, y - r, 2 * r, 2 * r);
    }
  }
  // brushed nap: long faint streaks running from the baulk end to the top
  {
    const rnd = mulberry(91);
    for (let i = 0; i < 340; i++) {
      const y = rnd() * H;
      const x = rnd() * W;
      ctx.strokeStyle = rnd() < 0.5 ? 'rgba(255,255,255,0.003)' : 'rgba(0,0,0,0.004)';
      ctx.lineWidth = 2 + rnd() * 6;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + W * (0.08 + rnd() * 0.2), y + (rnd() - 0.5) * 4);
      ctx.stroke();
    }
  }
  // wear: the cloth is a touch paler where the cue ball is placed and along the spot line
  const wear = (x: number, z: number, r: number, a: number) => {
    const g = ctx.createRadialGradient(px(x), pz(z), 0, px(x), pz(z), r * sx);
    g.addColorStop(0, `rgba(235, 245, 225, ${a})`);
    g.addColorStop(1, 'rgba(235, 245, 225, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(px(x) - r * sx, pz(z) - r * sx, 2 * r * sx, 2 * r * sx);
  };
  if (spec.mode === 'snooker') {
    const bx0 = -geom.HL + spec.baulkFromBottom;
    wear(bx0 - 0.08, 0, 0.32, 0.05);
    for (const x of [0, geom.HL / 2, geom.HL - spec.blackFromTop]) wear(x, 0, 0.18, 0.035);
  } else {
    wear(-geom.HL / 2, 0, 0.3, 0.05);
    wear(geom.HL / 2, 0, 0.25, 0.04);
  }
  // chalk smudges: tiny blue specks where tips brushed the cloth
  {
    const rnd = mulberry(17);
    const cx0 = spec.mode === 'snooker' ? -geom.HL + spec.baulkFromBottom - 0.1 : -geom.HL / 2;
    for (let i = 0; i < 70; i++) {
      const x = cx0 + (rnd() - 0.5) * 0.7 + (rnd() < 0.35 ? rnd() * geom.HL : 0);
      const z = (rnd() - 0.5) * geom.HW * 1.4;
      ctx.fillStyle = `rgba(70, 120, 200, ${0.08 + rnd() * 0.12})`;
      ctx.beginPath();
      ctx.ellipse(px(x), pz(z), (0.002 + rnd() * 0.004) * sx, (0.0015 + rnd() * 0.002) * sx, rnd() * 3, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.strokeStyle = 'rgba(240, 248, 240, 0.55)';
  ctx.fillStyle = 'rgba(245, 250, 245, 0.8)';
  ctx.lineWidth = Math.max(1.5, 0.0025 * sx);
  if (spec.mode === 'snooker') {
    const bx = -geom.HL + spec.baulkFromBottom;
    ctx.beginPath();
    ctx.moveTo(px(bx), pz(-geom.HW));
    ctx.lineTo(px(bx), pz(geom.HW));
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(px(bx), pz(0), spec.dRadius * sx, Math.PI / 2, (3 * Math.PI) / 2);
    ctx.stroke();
    const spots = [
      [bx, spec.dRadius],
      [bx, -spec.dRadius],
      [bx, 0],
      [0, 0],
      [geom.HL / 2, 0],
      [geom.HL - spec.blackFromTop, 0],
    ];
    for (const [x, z] of spots) {
      ctx.beginPath();
      ctx.arc(px(x), pz(z), 0.0045 * sx, 0, Math.PI * 2);
      ctx.fill();
    }
  } else {
    for (const x of [-geom.HL / 2, geom.HL / 2]) {
      ctx.beginPath();
      ctx.arc(px(x), pz(0), 0.006 * sx, 0, Math.PI * 2);
      ctx.fill();
    }
    // head string, very faint
    ctx.strokeStyle = 'rgba(240, 248, 240, 0.12)';
    ctx.beginPath();
    ctx.moveTo(px(-geom.HL / 2), pz(-geom.HW));
    ctx.lineTo(px(-geom.HL / 2), pz(geom.HW));
    ctx.stroke();
  }
  const map = new THREE.CanvasTexture(c);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = maxAniso;
  map.generateMipmaps = true;
  // kept on the GPU for the session, so switching back to this table is instant
  map.userData.shared = true;
  bedCache.set(key, map);
  return { map, minX, minZ, w, h };
}

const bedCache = new Map<string, THREE.CanvasTexture>();
/** bed texture width in texels: phones use half (a quarter of the memory) */
let bedWidth = 2048;

/** Smaller cloth textures for phones and small tablets. */
export function setMobileTextures(on: boolean): void {
  bedWidth = on ? 1024 : 2048;
}

/** Free the cached cloth textures of every table type not in `keep` (mobile GPU memory). */
export function trimBedCache(keep: string[]): void {
  for (const [k, t] of bedCache) {
    if (keep.includes(k.split('|')[0])) continue;
    t.dispose();
    bedCache.delete(k);
  }
}

/** Figured mahogany / walnut grain. */
export function makeWood(base: string, dark: string, seed: number, maxAniso: number): THREE.CanvasTexture {
  const W = 1024;
  const H = 256;
  const [c, ctx] = canvas(W, H);
  const rnd = mulberry(seed);
  const grd = ctx.createLinearGradient(0, 0, 0, H);
  grd.addColorStop(0, base);
  grd.addColorStop(0.5, dark);
  grd.addColorStop(1, base);
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, W, H);
  // grain lines
  for (let i = 0; i < 520; i++) {
    const y0 = rnd() * H;
    const amp = 1 + rnd() * 3;
    const freq = 0.002 + rnd() * 0.006;
    const ph = rnd() * 10;
    ctx.strokeStyle = rnd() < 0.5 ? `rgba(20, 8, 3, ${0.05 + rnd() * 0.16})` : `rgba(255, 190, 130, ${0.01 + rnd() * 0.035})`;
    ctx.lineWidth = 0.6 + rnd() * 2.2;
    ctx.beginPath();
    for (let x = 0; x <= W; x += 16) {
      const y = y0 + Math.sin(x * freq + ph) * amp + Math.sin(x * freq * 3.1 + ph) * amp * 0.25;
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  // figure: long soft tonal streaks running WITH the grain (cross-grain bands read as plaid)
  for (let i = 0; i < 40; i++) {
    const y = rnd() * H;
    const h = 8 + rnd() * 40;
    const g = ctx.createLinearGradient(0, y - h, 0, y + h);
    const light = rnd() < 0.5;
    const col = light ? '255,210,160' : '10,4,2';
    const a = light ? 0.02 + rnd() * 0.04 : 0.04 + rnd() * 0.08;
    g.addColorStop(0, `rgba(${col},0)`);
    g.addColorStop(0.5, `rgba(${col},${a})`);
    g.addColorStop(1, `rgba(${col},0)`);
    ctx.fillStyle = g;
    ctx.fillRect(0, y - h, W, 2 * h);
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = maxAniso;
  return t;
}

type V3 = [number, number, number];
const cross3 = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm3 = (a: V3): V3 => {
  const l = Math.hypot(a[0], a[1], a[2]);
  return [a[0] / l, a[1] / l, a[2] / l];
};

/**
 * Project a square decal onto the sphere around `axis` (orthographic, cap half-angle `cap`) and
 * composite it into an equirectangular image laid out like THREE.SphereGeometry's UVs. This gives
 * truly round, undistorted number discs and spots at any latitude.
 */
function stampDecal(img: ImageData, decal: ImageData, axis: V3, cap: number): void {
  const W = img.width;
  const H = img.height;
  const D = decal.width;
  const a = norm3(axis);
  const up: V3 = Math.abs(a[1]) > 0.9 ? [0, 0, -1] : [0, 1, 0];
  const e1 = norm3(cross3(up, a));
  const e2 = cross3(a, e1);
  const cosCap = Math.cos(cap);
  const sinCap = Math.sin(cap);
  const out = img.data;
  const src = decal.data;
  // only the rows whose latitude can reach the cap, and per-column trig tables
  const thA = Math.acos(Math.max(-1, Math.min(1, a[1])));
  const row0 = Math.max(0, Math.floor(((thA - cap) / Math.PI) * H) - 1);
  const row1 = Math.min(H - 1, Math.ceil(((thA + cap) / Math.PI) * H) + 1);
  const cosP = new Float32Array(W);
  const sinP = new Float32Array(W);
  for (let px = 0; px < W; px++) {
    const ph = ((px + 0.5) / W) * Math.PI * 2;
    cosP[px] = Math.cos(ph);
    sinP[px] = Math.sin(ph);
  }
  const D4 = D * 4;
  for (let py = row0; py <= row1; py++) {
    const th = ((py + 0.5) / H) * Math.PI;
    const st = Math.sin(th);
    const ct = Math.cos(th);
    const rowDot = ct * a[1];
    const rowE1 = ct * e1[1];
    const rowE2 = ct * e2[1];
    for (let px = 0; px < W; px++) {
      const dx = -cosP[px] * st;
      const dz = sinP[px] * st;
      const dot = dx * a[0] + rowDot + dz * a[2];
      if (dot < cosCap) continue;
      const s = (dx * e1[0] + rowE1 + dz * e1[2]) / sinCap;
      const t = (dx * e2[0] + rowE2 + dz * e2[2]) / sinCap;
      // bilinear sample
      const fx = ((s + 1) / 2) * (D - 1);
      const fy = ((1 - t) / 2) * (D - 1);
      const x0 = Math.max(0, Math.floor(fx));
      const y0 = Math.max(0, Math.floor(fy));
      const x1 = Math.min(D - 1, x0 + 1);
      const y1 = Math.min(D - 1, y0 + 1);
      const wx = fx - x0;
      const wy = fy - y0;
      const i00 = y0 * D4 + x0 * 4;
      const i01 = y0 * D4 + x1 * 4;
      const i10 = y1 * D4 + x0 * 4;
      const i11 = y1 * D4 + x1 * 4;
      const w00 = (1 - wx) * (1 - wy);
      const w01 = wx * (1 - wy);
      const w10 = (1 - wx) * wy;
      const w11 = wx * wy;
      const al = (src[i00 + 3] * w00 + src[i01 + 3] * w01 + src[i10 + 3] * w10 + src[i11 + 3] * w11) / 255;
      if (al <= 0) continue;
      const o = (py * W + px) * 4;
      for (let c = 0; c < 3; c++) {
        const v = src[i00 + c] * w00 + src[i01 + c] * w01 + src[i10 + c] * w10 + src[i11 + c] * w11;
        out[o + c] = out[o + c] * (1 - al) + v * al;
      }
    }
  }
}

const ballCache = new Map<string, THREE.CanvasTexture>();

/**
 * Equirectangular ball texture: plain, numbered, striped, or the spotted training cue ball.
 * The canvas is cached, so starting another game (or switching back to a mode) is instant.
 */
export function makeBallTexture(opts: { color: string; number?: number; stripe?: boolean; spots?: boolean }): THREE.CanvasTexture {
  const key = `${opts.color}|${opts.number ?? ''}|${opts.stripe ? 1 : 0}|${opts.spots ? 1 : 0}`;
  let t = ballCache.get(key);
  if (!t) {
    t = new THREE.CanvasTexture(drawBall(opts));
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 8;
    // shared and kept on the GPU for the whole session: never dispose
    t.userData.shared = true;
    ballCache.set(key, t);
  }
  return t;
}

function drawBall(opts: {
  color: string;
  number?: number;
  stripe?: boolean;
  spots?: boolean;
}): HTMLCanvasElement {
  const hi = opts.number !== undefined || opts.spots;
  const W = hi ? 1024 : 128;
  const H = W / 2;
  const [c, ctx] = canvas(W, H);
  const ivory = '#ebe6d8';
  if (opts.stripe) {
    ctx.fillStyle = ivory;
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = opts.color;
    // band ±36° of latitude, with a hair of anti-aliasing from the canvas
    ctx.fillRect(0, H * (0.5 - 0.2), W, H * 0.4);
  } else {
    ctx.fillStyle = opts.color;
    ctx.fillRect(0, 0, W, H);
  }
  // very subtle resin mottling, so the colour is not a flat CG fill
  const rnd = mulberry(opts.number ?? 99);
  for (let i = 0; i < 340; i++) {
    ctx.fillStyle = `rgba(255,255,255,${rnd() * 0.014})`;
    ctx.beginPath();
    ctx.arc(rnd() * W, rnd() * H, 2 + rnd() * (W / 100), 0, Math.PI * 2);
    ctx.fill();
  }
  const img = ctx.getImageData(0, 0, W, H);
  if (opts.number !== undefined) {
    const D = 256;
    const [dc, dctx] = canvas(D, D);
    const r = D / 2 - 2;
    dctx.fillStyle = ivory;
    dctx.beginPath();
    dctx.arc(D / 2, D / 2, r, 0, Math.PI * 2);
    dctx.fill();
    dctx.strokeStyle = 'rgba(0,0,0,0.08)';
    dctx.lineWidth = 3;
    dctx.stroke();
    const txt = String(opts.number);
    dctx.fillStyle = '#121212';
    dctx.textAlign = 'center';
    dctx.textBaseline = 'middle';
    const size = txt.length > 1 ? 124 : 150;
    dctx.font = `700 ${size}px "Inter", "Helvetica Neue", Arial, sans-serif`;
    if (txt.length > 1) {
      dctx.save();
      dctx.translate(D / 2, D / 2 + 8);
      dctx.scale(0.86, 1);
      dctx.fillText(txt, 0, 0);
      dctx.restore();
    } else {
      dctx.fillText(txt, D / 2, D / 2 + 8);
    }
    if (opts.number === 6 || opts.number === 9) dctx.fillRect(D / 2 - 26, D / 2 + 66, 52, 8);
    const decal = dctx.getImageData(0, 0, D, D);
    void dc;
    const cap = 0.44; // ~25° half-angle: the disc spans ~0.43 R either side of its centre
    stampDecal(img, decal, [0, 0, 1], cap);
    stampDecal(img, decal, [0, 0, -1], cap);
  }
  if (opts.spots) {
    // six red measle dots on the octahedral axes: makes spin directly visible
    const D = 64;
    const [, dctx] = canvas(D, D);
    dctx.fillStyle = '#c51f2b';
    dctx.beginPath();
    dctx.arc(D / 2, D / 2, D / 2 - 1, 0, Math.PI * 2);
    dctx.fill();
    const decal = dctx.getImageData(0, 0, D, D);
    const axes: V3[] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
    for (const ax of axes) stampDecal(img, decal, ax, 0.12);
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

/** Linear height and roughness detail for pebbled leather, in the liner's UV space. */
export function makeLeatherGrain(): THREE.CanvasTexture {
  const n = 128;
  const [surface, ctx] = canvas(n, n);
  const rnd = mulberry(817);
  ctx.fillStyle = '#b4b4b4';
  ctx.fillRect(0, 0, n, n);
  for (let i = 0; i < 1450; i++) {
    const x = rnd() * n, y = rnd() * n, size = 0.3 + rnd() * 1.7;
    const shade = 105 + Math.floor(rnd() * 115);
    ctx.fillStyle = `rgb(${shade},${shade},${shade})`;
    ctx.beginPath();
    ctx.ellipse(x, y, size, size * 0.65, rnd() * Math.PI, 0, 2 * Math.PI);
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(surface);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(4, 2);
  return tex;
}

/** Netting alpha texture for snooker pocket bags. */
export function makeNet(): THREE.CanvasTexture {
  const [c, ctx] = canvas(256, 256);
  ctx.clearRect(0, 0, 256, 256);
  ctx.strokeStyle = '#d9cfb8';
  ctx.lineWidth = 5;
  for (let i = -256; i < 512; i += 32) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i + 256, 256);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(i + 256, 0);
    ctx.lineTo(i, 256);
    ctx.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(6, 2);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Gallery surface: dark charcoal matte with a fine felt-like grain (no visible tiling). */
export function makeGalleryFloor(base = '#2b2c30', grain = 9, repeat = 24): THREE.CanvasTexture {
  const N = 512;
  const [c, ctx] = canvas(N, N);
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, N, N);
  const img = ctx.getImageData(0, 0, N, N);
  let seed = 4242;
  for (let i = 0; i < img.data.length; i += 4) {
    seed = (seed * 16807) % 2147483647;
    const n = (seed / 2147483647 - 0.5) * grain;
    img.data[i] += n;
    img.data[i + 1] += n;
    img.data[i + 2] += n;
  }
  ctx.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(repeat, repeat);
  t.anisotropy = 8;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Soft radial blob used for contact shadows / ambient occlusion under balls. */
export function makeBlob(): THREE.CanvasTexture {
  const N = 128;
  const [c, ctx] = canvas(N, N);
  const g = ctx.createRadialGradient(N / 2, N / 2, 0, N / 2, N / 2, N / 2);
  g.addColorStop(0, 'rgba(0,0,0,0.85)');
  g.addColorStop(0.35, 'rgba(0,0,0,0.45)');
  g.addColorStop(0.7, 'rgba(0,0,0,0.1)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, N, N);
  return new THREE.CanvasTexture(c);
}

export function makeTipChalk(): THREE.CanvasTexture {
  const [c, ctx] = canvas(128, 128);
  ctx.fillStyle = '#2f62ad';
  ctx.fillRect(0, 0, 128, 128);
  const rnd = mulberry(5);
  for (let i = 0; i < 600; i++) {
    const r = rnd();
    ctx.fillStyle = r < 0.55 ? `rgba(150, 190, 240, ${0.2 + rnd() * 0.4})` : r < 0.8 ? `rgba(20, 40, 80, ${0.2 + rnd() * 0.3})` : `rgba(90, 60, 40, ${0.15 + rnd() * 0.2})`;
    ctx.fillRect(rnd() * 128, rnd() * 128, 1 + rnd() * 2, 1 + rnd() * 2);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
