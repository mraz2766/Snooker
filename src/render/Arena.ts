import * as THREE from 'three';
import { RectAreaLightUniformsLib } from 'three/examples/jsm/lights/RectAreaLightUniformsLib.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import type { TableSpec } from '../physics/specs';
import { makeBlob, makeGalleryFloor } from './textures';

const BG = 0x1d1e21;

// built once per table type and kept for the session (switching games is then instant)
const envCache = new Map<string, THREE.Texture>();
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
    const boxL = spec.playL * 0.55;
    const boxW = spec.playW * 0.85;
    for (const sx of [-1, 1]) {
      const area = new THREE.RectAreaLight(0xfff6ea, 1.25, boxL, boxW);
      area.position.set((sx * spec.playL) / 4.2, boxY, 0);
      area.lookAt((sx * spec.playL) / 4.2, 0, 0);
      this.group.add(area);
    }

    // gallery spotlight: high, slightly front-left; soft penumbra pools on the plinth and fades out
    const spot = new THREE.SpotLight(0xffe9cf, 2.0, 0, 0, 0.75, 0);
    spot.position.set(-1.1, 5.6, 1.3);
    spot.target.position.set(0, floorY * 0.4, 0);
    const dist = spot.position.distanceTo(spot.target.position);
    spot.angle = Math.atan((reach + 0.75) / dist);
    spot.castShadow = true;
    spot.shadow.mapSize.set(4096, 4096);
    spot.shadow.camera.near = 3;
    spot.shadow.camera.far = 9;
    spot.shadow.bias = -0.00008;
    spot.shadow.normalBias = 0.0008;
    spot.shadow.radius = 6;
    spot.shadow.blurSamples = 20;
    this.group.add(spot, spot.target);
    // faint cool fill so the shadow side of rails and legs never goes pure black
    this.group.add(new THREE.HemisphereLight(0x9fb0c8, 0x2a2420, 0.14));
    // a soft rim from behind the table separates its silhouette from the dark room
    const rim = new THREE.DirectionalLight(0xc8d6ff, 0.25);
    rim.position.set(1.5, 2.2, -4);
    this.group.add(rim);

    // room floor
    const floorTex = galleryTex('#1c1d20', 8, 24);
    const floorMat = new THREE.MeshStandardMaterial({ map: floorTex, roughness: 0.95, metalness: 0 });
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(40, 40), floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = floorY - 0.07; // the plinth top is the table's floor
    floor.receiveShadow = true;
    this.group.add(floor);

    // display plinth: low, satin, rounded edges that catch a thin line of light
    const plinthH = 0.07;
    const plinthTex = galleryTex('#18191c', 6, 8);
    const plinthMat = new THREE.MeshPhysicalMaterial({
      map: plinthTex,
      roughness: 0.62,
      clearcoat: 0.25,
      clearcoatRoughness: 0.5,
      envMapIntensity: 0.5,
    });
    const plinth = new THREE.Mesh(new RoundedBoxGeometry(outerX * 2 + 1.5, plinthH, outerZ * 2 + 1.3, 4, 0.025), plinthMat);
    plinth.position.y = floorY - plinthH / 2;
    plinth.receiveShadow = true;
    plinth.castShadow = true;
    this.group.add(plinth);
    // ambient-occlusion pool under the table on the plinth
    const blob = makeBlob();
    const aoMat = new THREE.MeshBasicMaterial({ map: blob, transparent: true, opacity: 0.6, depthWrite: false });
    const ao = new THREE.Mesh(new THREE.PlaneGeometry(outerX * 2 + 0.9, outerZ * 2 + 0.8), aoMat);
    ao.rotation.x = -Math.PI / 2;
    ao.position.y = floorY + 0.002;
    ao.renderOrder = 1;
    this.group.add(ao);
    this.disposables.push(floorMat, plinthMat, blob, aoMat);
    scene.add(this.group);

    // ---- environment: dark room, bright softboxes overhead, one dim strip light at the side
    const envKey = spec.mode;
    const cachedEnv = envCache.get(envKey);
    if (cachedEnv) {
      this.envMap = cachedEnv;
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
      const p = new THREE.Mesh(new THREE.PlaneGeometry(boxL, boxW), white(6));
      p.rotation.x = Math.PI / 2;
      p.position.set((sx * spec.playL) / 4.2, boxY, 0);
      envScene.add(p);
    }
    const strip = new THREE.Mesh(new THREE.PlaneGeometry(0.5, 2.4), white(1.6));
    strip.position.set(-3.4, 1.2, -2.6);
    strip.lookAt(0, 0, 0);
    envScene.add(strip);
    const pmrem = new THREE.PMREMGenerator(renderer);
    this.envMap = pmrem.fromScene(envScene, 0.02).texture;
    envCache.set(envKey, this.envMap);
    pmrem.dispose();
    envScene.traverse((o) => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose();
      (m.material as THREE.Material | undefined)?.dispose?.();
    });
    scene.environment = this.envMap;
    scene.environmentIntensity = 0.8;
  }

  dispose(scene: THREE.Scene): void {
    scene.remove(this.group);
    this.group.traverse((o) => (o as THREE.Mesh).geometry?.dispose());
    for (const d of this.disposables) d.dispose();
  }
}
