import * as THREE from 'three';
import { RectAreaLightUniformsLib } from 'three/examples/jsm/lights/RectAreaLightUniformsLib.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import type { TableSpec } from '../physics/specs';
import { makeBlob, makeGalleryFloor } from './textures';

const BG = 0x242322;

// built once per table type and kept for the session (switching games is then instant)
const envCache = new Map<string, THREE.WebGLRenderTarget>();
const texCache = new Map<string, THREE.CanvasTexture>();
/** Free the cached environment maps of every table type not in `keep` (mobile GPU memory). */
export function trimEnvCache(keep: string[]): void {
  for (const [k, t] of envCache) {
    if (keep.includes(k)) continue;
    t.dispose();
    envCache.delete(k);
  }
}

function galleryTex(base: string, grain: number, repeat: number): THREE.CanvasTexture {
  const key = `${base}|${grain}|${repeat}`;
  let t = texCache.get(key);
  if (!t) {
    t = makeGalleryFloor(base, grain, repeat);
    texCache.set(key, t);
  }
  return t;
}

/**
 * Dark gallery plinth: the table is displayed like a museum scale model — on a low satin plinth in
 * a charcoal room, under a warm spotlight whose soft edge falls off onto the floor. Two overhead
 * softboxes keep the cloth evenly lit and give the balls long rectangular highlights; the
 * environment map is a dark room with the same softboxes, so reflections match the lighting.
 * The table is always the brightest thing in frame.
 */
export class Arena {
  readonly group = new THREE.Group();
  readonly displayBounds: THREE.Vector3[] = [];
  readonly envMap: THREE.Texture;
  private disposables: { dispose(): void }[] = [];

  constructor(renderer: THREE.WebGLRenderer, scene: THREE.Scene, spec: TableSpec, outerX: number, outerZ: number) {
    RectAreaLightUniformsLib.init();
    const floorY = -spec.tableHeight;
    const boxY = 1.35;
    const reach = Math.max(outerX, outerZ);

    scene.background = new THREE.Color(BG);
    scene.fog = new THREE.Fog(BG, 4.5, 12);

    // overhead softboxes over the cloth (geometry only in the env map)
    const boxL = spec.playL * 0.56;
    const boxW = spec.playW * 0.40;
    for (const sx of [-1, 1]) {
      const area = new THREE.RectAreaLight(0xfff8ed, sx < 0 ? 3.2 : 1.75, boxL, boxW);
      area.position.set((sx * spec.playL) / 4.2, boxY, -boxW * 0.42);
      area.lookAt((sx * spec.playL) / 4.2, 0, 0);
      this.group.add(area);
    }

    // gallery spotlight: high, slightly front-left; soft penumbra pools on the plinth and fades out
    const spot = new THREE.SpotLight(0xffefde, 1.65, 0, 0, 0.75, 0);
    spot.position.set(-1.1, 5.6, 1.3);
    spot.target.position.set(0, floorY * 0.4, 0);
    const dist = spot.position.distanceTo(spot.target.position);
    spot.angle = Math.atan((reach + 0.75) / dist);
    spot.castShadow = true;
    const shadowSize = matchMedia('(pointer: coarse)').matches ? 1024 : 2048;
    spot.shadow.mapSize.set(shadowSize, shadowSize);
    this.disposables.push(spot.shadow);
    spot.shadow.camera.near = 3;
    spot.shadow.camera.far = 9;
    spot.shadow.bias = -0.00008;
    spot.shadow.normalBias = 0.0008;
    spot.shadow.radius = 6;
    spot.shadow.blurSamples = 20;
    this.group.add(spot, spot.target);
    // faint cool fill so the shadow side of rails and legs never goes pure black
    this.group.add(new THREE.HemisphereLight(0xe4e9ef, 0x51483e, 0.38));
    // a soft rim from behind the table separates its silhouette from the dark room
    const rim = new THREE.DirectionalLight(0xc8d6ff, 0.25);
    rim.position.set(1.5, 2.2, -4);
    this.group.add(rim);
    // A low studio bounce picks out the apron, turned legs and nets under the rails.
    const fill = new THREE.DirectionalLight(0xffe3c8, 0.82);
    fill.position.set(-3, 1.6, 3);
    this.group.add(fill);

    // room floor
    const floorTex = galleryTex('#514b43', 10, 24);
    const floorMat = new THREE.MeshStandardMaterial({ map: floorTex, roughness: 0.95, metalness: 0 });
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(40, 40), floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = floorY - 0.07; // the plinth top is the table's floor
    floor.receiveShadow = true;
    this.group.add(floor);

    // display plinth: low, satin, rounded edges that catch a thin line of light
    const plinthH = 0.07;
    const plinthTex = galleryTex('#474548', 6, 8);
    const plinthMat = new THREE.MeshPhysicalMaterial({
      map: plinthTex,
      roughness: 0.62,
      clearcoat: 0.25,
      clearcoatRoughness: 0.5,
      envMapIntensity: 0.5,
    });
    const baseX = outerX + 0.25;
    const baseZ = outerZ + 0.22;
    const plinth = new THREE.Mesh(new RoundedBoxGeometry(baseX * 2, plinthH, baseZ * 2, 3, 0.025), plinthMat);
    plinth.position.y = floorY - plinthH / 2;
    plinth.receiveShadow = true;
    plinth.castShadow = true;
    this.group.add(plinth);
    // A life-size chalk on the worktop gives the little table a familiar scale reference.
    const chalkSize = 0.32;
    const chalk = this.makeDisplayChalk(chalkSize);
    chalk.rotation.y = -0.17;
    chalk.position.set(outerX * 0.48, floorY - plinthH + chalkSize / 2, baseZ + chalkSize * 0.85);
    this.group.add(chalk);
    for (const x of [-baseX, baseX]) {
      for (const z of [-baseZ, baseZ]) {
        this.displayBounds.push(new THREE.Vector3(x, floorY - plinthH, z));
        this.displayBounds.push(new THREE.Vector3(Math.sign(x) * outerX, spec.cushionTopH, Math.sign(z) * outerZ));
      }
    }
    const chalkBounds = new THREE.Box3().setFromObject(chalk);
    for (const x of [chalkBounds.min.x, chalkBounds.max.x]) {
      for (const z of [chalkBounds.min.z, chalkBounds.max.z]) this.displayBounds.push(new THREE.Vector3(x, chalkBounds.min.y, z), new THREE.Vector3(x, chalkBounds.max.y, z));
    }
    // ambient-occlusion pool under the table on the plinth
    const blob = makeBlob();
    const aoMat = new THREE.MeshBasicMaterial({ map: blob, transparent: true, opacity: 0.6, depthWrite: false });
    const ao = new THREE.Mesh(new THREE.PlaneGeometry(outerX * 2 + 0.9, outerZ * 2 + 0.8), aoMat);
    ao.rotation.x = -Math.PI / 2;
    ao.position.y = floorY + 0.002;
    ao.renderOrder = 1;
    this.group.add(ao);
    const chalkShadow = new THREE.Mesh(new THREE.PlaneGeometry(chalkSize * 2, chalkSize * 1.8), aoMat);
    chalkShadow.rotation.x = -Math.PI / 2;
    chalkShadow.position.set(chalk.position.x + 0.025, floorY - plinthH + 0.002, chalk.position.z + 0.015);
    this.group.add(chalkShadow);
    this.disposables.push(floorMat, plinthMat, blob, aoMat);
    scene.add(this.group);

    // ---- environment: dark room, bright softboxes overhead, one dim strip light at the side
    const envKey = spec.mode;
    const cachedEnv = envCache.get(envKey);
    if (cachedEnv) {
      this.envMap = cachedEnv.texture;
      scene.environment = this.envMap;
      scene.environmentIntensity = 0.8;
      return;
    }
    const envScene = new THREE.Scene();
    envScene.background = new THREE.Color(0x101113);
    const room = new THREE.Mesh(
      new THREE.BoxGeometry(16, 7, 16),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(0.05, 0.05, 0.055), side: THREE.BackSide }),
    );
    room.position.y = 2.5;
    envScene.add(room);
    const floorEnv = new THREE.Mesh(new THREE.PlaneGeometry(16, 16), new THREE.MeshBasicMaterial({ color: new THREE.Color(0.07, 0.07, 0.075) }));
    floorEnv.rotation.x = -Math.PI / 2;
    floorEnv.position.y = floorY;
    envScene.add(floorEnv);
    const white = (k: number) => new THREE.MeshBasicMaterial({ color: new THREE.Color(k, k * 0.97, k * 0.92), side: THREE.DoubleSide });
    for (const sx of [-1, 1]) {
      const p = new THREE.Mesh(new THREE.PlaneGeometry(boxL, boxW), white(sx < 0 ? 3.9 : 2.0));
      p.rotation.x = Math.PI / 2;
      p.position.set((sx * spec.playL) / 4.2, boxY, -boxW * 0.42);
      envScene.add(p);
    }
    const strip = new THREE.Mesh(new THREE.PlaneGeometry(0.32, 2.4), white(2.2));
    strip.position.set(-3.4, 1.2, -2.6);
    strip.lookAt(0, 0, 0);
    envScene.add(strip);
    const pmrem = new THREE.PMREMGenerator(renderer);
    const target = pmrem.fromScene(envScene, 0.038, 0.01, 30, { size: 128 });
    this.envMap = target.texture;
    envCache.set(envKey, target);
    pmrem.dispose();
    envScene.traverse((o) => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose();
      (m.material as THREE.Material | undefined)?.dispose?.();
    });
    scene.environment = this.envMap;
    scene.environmentIntensity = 0.8;
  }

  private makeDisplayChalk(size: number): THREE.Mesh {
    const n = 128;
    const face = document.createElement('canvas');
    face.width = face.height = n;
    const ctx = face.getContext('2d')!;
    ctx.fillStyle = '#387663';
    ctx.fillRect(0, 0, n, n);
    ctx.fillStyle = '#aeb397';
    ctx.fillRect(0, 0, n, 4);
    ctx.fillRect(0, n - 3, n, 3);
    ctx.fillRect(0, n * 0.75, n, 1);
    for (let i = 0; i < 1100; i++) {
      ctx.fillStyle = i % 2 ? 'rgba(226,223,187,.25)' : 'rgba(10,40,31,.18)';
      ctx.fillRect(Math.random() * n, Math.random() * n, 1, 1);
    }
    const paper = new THREE.CanvasTexture(face);
    paper.colorSpace = THREE.SRGBColorSpace;
    const paperMat = new THREE.MeshStandardMaterial({ map: paper, roughness: 0.87 });
    const top = document.createElement('canvas');
    top.width = top.height = n;
    const t = top.getContext('2d')!;
    const cup = t.createRadialGradient(57, 57, 5, 64, 64, 63);
    cup.addColorStop(0, '#285346');
    cup.addColorStop(0.56, '#4d8a72');
    cup.addColorStop(0.70, '#a4b794');
    cup.addColorStop(0.78, '#7c9c80');
    cup.addColorStop(1, '#b7baa0');
    t.fillStyle = cup;
    t.fillRect(0, 0, n, n);
    for (let i = 0; i < 2100; i++) {
      t.fillStyle = i % 2 ? 'rgba(240,237,209,.23)' : 'rgba(16,58,43,.19)';
      t.fillRect(Math.random() * n, Math.random() * n, 1, 1);
    }
    const topMap = new THREE.CanvasTexture(top);
    topMap.colorSpace = THREE.SRGBColorSpace;
    const topMat = new THREE.MeshStandardMaterial({ map: topMap, roughness: 1 });
    this.disposables.push(paper, topMap, paperMat, topMat);
    const block = new THREE.Mesh(new RoundedBoxGeometry(size, size, size, 3, 0.018), [paperMat, paperMat, topMat, paperMat, paperMat, paperMat]);
    block.castShadow = block.receiveShadow = true;
    return block;
  }

  dispose(scene: THREE.Scene): void {
    scene.remove(this.group);
    this.group.traverse((o) => (o as THREE.Mesh).geometry?.dispose());
    for (const d of this.disposables) d.dispose();
  }
}
