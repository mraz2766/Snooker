import * as THREE from 'three';

/**
 * Worsted billiard cloth, done in the shader so it holds up at any distance:
 *
 *  - fibre fuzz: a tiling field of short hairs, mostly lying along the nap (towards the top
 *    cushion), sampled at two scales (5 cm and ~18 cm, rotated) so it never visibly repeats;
 *    it modulates colour, roughness and a micro-bump normal
 *  - mottling: soft low-frequency unevenness of the dye and the brushing
 *  - nap: the cloth looks a touch lighter looking against the nap and darker looking with it,
 *    as real napped cloth does
 *  - sheen (from MeshPhysicalMaterial) gives the velvety rim at grazing angles
 *
 * Texture coordinates come from world position (planar on the bed, side-planar on the cushion
 * faces), so beds and cushions share the same fibre scale.
 */

const N = 512;
let shared: THREE.DataTexture | null = null;

function mulberry(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Tileable value noise with `cells` cells per side. */
function valueNoise(rnd: () => number, cells: number): Float32Array {
  const g = new Float32Array(cells * cells);
  for (let i = 0; i < g.length; i++) g[i] = rnd();
  const out = new Float32Array(N * N);
  const s = (t: number) => t * t * (3 - 2 * t);
  for (let y = 0; y < N; y++) {
    const fy = (y / N) * cells;
    const y0 = Math.floor(fy);
    const ty = s(fy - y0);
    const ya = y0 % cells;
    const yb = (y0 + 1) % cells;
    for (let x = 0; x < N; x++) {
      const fx = (x / N) * cells;
      const x0 = Math.floor(fx);
      const tx = s(fx - x0);
      const xa = x0 % cells;
      const xb = (x0 + 1) % cells;
      const a = g[ya * cells + xa] * (1 - tx) + g[ya * cells + xb] * tx;
      const b = g[yb * cells + xa] * (1 - tx) + g[yb * cells + xb] * tx;
      out[y * N + x] = a * (1 - ty) + b * ty;
    }
  }
  return out;
}

/** RGBA detail tile: R fuzz, G mottle, B/A fibre normal (x, y). Built once (~15 ms). */
export function feltDetail(): THREE.DataTexture {
  if (shared) return shared;
  const rnd = mulberry(4242);
  const h = new Float32Array(N * N);
  // base: fine random grain (the weave under the fuzz)
  for (let i = 0; i < h.length; i++) h[i] = rnd() * 0.35;
  // hairs: short strokes, mostly along +x (the nap), wrapped so the tile is seamless
  for (let k = 0; k < 9000; k++) {
    let x = rnd() * N;
    let y = rnd() * N;
    const ang = (rnd() - 0.5) * (rnd() < 0.8 ? 0.7 : 2.6);
    const dx = Math.cos(ang);
    const dy = Math.sin(ang);
    const len = 5 + rnd() * 16;
    const v = 0.35 + rnd() * 0.65;
    for (let s = 0; s < len; s++) {
      const xi = ((Math.round(x) % N) + N) % N;
      const yi = ((Math.round(y) % N) + N) % N;
      const fade = Math.sin((s / len) * Math.PI);
      const i = yi * N + xi;
      h[i] = Math.max(h[i], v * (0.5 + 0.5 * fade));
      x += dx;
      y += dy;
    }
  }
  // soften by one pixel
  const b = new Float32Array(N * N);
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++) {
      let s = 0;
      for (let oy = -1; oy <= 1; oy++)
        for (let ox = -1; ox <= 1; ox++) s += h[((y + oy + N) % N) * N + ((x + ox + N) % N)] * (ox === 0 && oy === 0 ? 4 : 1);
      b[y * N + x] = s / 12;
    }
  let mn = Infinity;
  let mx = -Infinity;
  for (const v of b) {
    mn = Math.min(mn, v);
    mx = Math.max(mx, v);
  }
  const m1 = valueNoise(rnd, 4);
  const m2 = valueNoise(rnd, 9);
  const data = new Uint8Array(N * N * 4);
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++) {
      const i = y * N + x;
      const hx = b[y * N + ((x + 1) % N)] - b[y * N + ((x - 1 + N) % N)];
      const hy = b[((y + 1) % N) * N + x] - b[((y - 1 + N) % N) * N + x];
      const o = i * 4;
      data[o] = Math.round(((b[i] - mn) / (mx - mn)) * 255);
      data[o + 1] = Math.round((m1[i] * 0.65 + m2[i] * 0.35) * 255);
      data[o + 2] = Math.max(0, Math.min(255, Math.round(128 + hx * 260)));
      data[o + 3] = Math.max(0, Math.min(255, Math.round(128 + hy * 260)));
    }
  const t = new THREE.DataTexture(data, N, N, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 8;
  t.needsUpdate = true;
  shared = t;
  return t;
}

export interface FeltOptions {
  /** metres per fine tile */
  tile?: number;
  /** colour contrast of the fuzz */
  contrast?: number;
  /** micro-bump strength */
  bump?: number;
  /** brightness change with/against the nap */
  nap?: number;
}

/** Patch a MeshPhysicalMaterial into billiard cloth. */
export function makeFelt(mat: THREE.MeshPhysicalMaterial, opts: FeltOptions = {}): THREE.MeshPhysicalMaterial {
  const uniforms = {
    feltMap: { value: feltDetail() },
    feltTile: { value: opts.tile ?? 0.032 },
    feltContrast: { value: opts.contrast ?? 0.52 },
    feltBump: { value: opts.bump ?? 0.85 },
    feltNap: { value: opts.nap ?? 0.048 },
  };
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, uniforms);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vFeltPos;\nvarying vec3 vFeltN;')
      .replace(
        '#include <worldpos_vertex>',
        '#include <worldpos_vertex>\nvFeltPos = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvFeltN = normalize(mat3(modelMatrix) * objectNormal);',
      );
    sh.fragmentShader = sh.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vFeltPos;
varying vec3 vFeltN;
uniform sampler2D feltMap;
uniform float feltTile;
uniform float feltContrast;
uniform float feltBump;
uniform float feltNap;`,
      )
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
vec3 fN = normalize(vFeltN);
vec2 fuv = abs(fN.y) > 0.5 ? vFeltPos.xz : (abs(fN.x) > abs(fN.z) ? vFeltPos.zy : vFeltPos.xy);
float footprint = max(length(dFdx(fuv)), length(dFdy(fuv)));
float fibreDetail = 1.0 - smoothstep(0.00045, 0.0028, footprint);
vec4 fd1 = texture2D(feltMap, fuv / feltTile);
vec4 fd2 = texture2D(feltMap, mat2(0.8, -0.6, 0.6, 0.8) * fuv / (feltTile * 3.7) + 0.37);
float fuzz = fd1.r * 0.65 + fd2.r * 0.35;
float mott = fd2.g * 0.6 + fd1.g * 0.4;
diffuseColor.rgb *= (1.0 + (fuzz - 0.5) * feltContrast * fibreDetail) * (1.0 + (mott - 0.5) * 0.12);
vec3 fV = normalize(cameraPosition - vFeltPos);
vec2 fh = fV.xz;
float fl = length(fh);
float along = fl > 1e-4 ? (fh.x / fl) * min(1.0, fl * 1.5) : 0.0;
diffuseColor.rgb *= 1.0 - along * feltNap * step(0.5, fN.y);`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        '#include <roughnessmap_fragment>\nroughnessFactor = clamp(roughnessFactor * (0.88 + fuzz * 0.24), 0.0, 1.0);',
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
{
  vec3 fq0 = dFdx(-vViewPosition);
  vec3 fq1 = dFdy(-vViewPosition);
  vec2 fst0 = dFdx(fuv / feltTile);
  vec2 fst1 = dFdy(fuv / feltTile);
  vec3 fq1p = cross(fq1, normal);
  vec3 fq0p = cross(normal, fq0);
  vec3 fT = fq1p * fst0.x + fq0p * fst1.x;
  vec3 fB = fq1p * fst0.y + fq0p * fst1.y;
  float fdet = max(dot(fT, fT), dot(fB, fB));
  float fsc = fdet == 0.0 ? 0.0 : inversesqrt(fdet);
  vec2 fnm = (fd1.ba * 2.0 - 1.0) * feltBump * fibreDetail;
  normal = normalize(fT * (fnm.x * fsc) + fB * (fnm.y * fsc) + normal);
}`,
      );
  };
  mat.userData.felt = uniforms;
  mat.customProgramCacheKey = () => 'felt';
  return mat;
}
