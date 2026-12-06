import * as THREE from 'three';
import type { Simulator } from '../physics/Simulator';
import type { BallInfo } from '../rules/types';
import { makeBallTexture, makeBlob } from './textures';

/** Phenolic-resin balls with clear-coat, true radius, exact orientation from the physics quaternion. */
export class BallSet {
  readonly group = new THREE.Group();
  readonly meshes: THREE.Mesh[] = [];
  private shadows: THREE.Mesh[] = [];
  private R: number;
  private textures: THREE.Texture[] = [];
  private materials: THREE.Material[] = [];
  private geo: THREE.SphereGeometry;
  private shadowGeo: THREE.PlaneGeometry;
  private blob: THREE.Texture;

  constructor(R: number, infos: BallInfo[]) {
    this.R = R;
    this.geo = new THREE.SphereGeometry(R, 64, 40);
    this.blob = makeBlob();
    this.shadowGeo = new THREE.PlaneGeometry(R * 2.9, R * 2.9);
    this.shadowGeo.rotateX(-Math.PI / 2);
    for (const info of infos) {
      const tex = makeBallTexture({
        color: info.color,
        number: info.number,
        stripe: info.stripe,
        spots: info.id === 0,
      });
      this.textures.push(tex);
      const mat = new THREE.MeshPhysicalMaterial({
        map: tex,
        roughness: 0.06,
        metalness: 0,
        clearcoat: 1,
        clearcoatRoughness: 0.02,
        ior: 1.55,
        specularIntensity: 1,
      });
      this.materials.push(mat);
      const mesh = new THREE.Mesh(this.geo, mat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.userData.ballId = info.id;
      this.meshes.push(mesh);
      this.group.add(mesh);
      const smat = new THREE.MeshBasicMaterial({ map: this.blob, transparent: true, depthWrite: false, opacity: 0.75 });
      this.materials.push(smat);
      const sh = new THREE.Mesh(this.shadowGeo, smat);
      sh.renderOrder = 2;
      this.shadows.push(sh);
      this.group.add(sh);
    }
  }

  sync(sim: Simulator): void {
    for (let i = 0; i < this.meshes.length; i++) {
      const b = sim.balls[i];
      const m = this.meshes[i];
      const sh = this.shadows[i];
      if (!b) {
        m.visible = false;
        sh.visible = false;
        continue;
      }
      m.visible = true;
      m.position.set(b.x, b.y, b.z);
      m.quaternion.set(b.qx, b.qy, b.qz, b.qw);
      const onTable = b.state === 'table';
      sh.visible = onTable || (b.state === 'falling' && b.y > -0.02);
      sh.position.set(b.x, 0.0006, b.z);
      (sh.material as THREE.MeshBasicMaterial).opacity = onTable ? 0.75 : 0.75 * Math.max(0, (b.y + 0.02) / (this.R + 0.02));
    }
  }

  /** Raw positions for replay recording. */
  snapshot(sim: Simulator): Float32Array {
    const out = new Float32Array(sim.balls.length * 8);
    sim.balls.forEach((b, i) => {
      out.set([b.x, b.y, b.z, b.qx, b.qy, b.qz, b.qw, b.state === 'pocketed' ? 2 : b.state === 'falling' ? 1 : 0], i * 8);
    });
    return out;
  }

  applySnapshot(s: Float32Array): void {
    for (let i = 0; i < this.meshes.length; i++) {
      const o = i * 8;
      if (o + 7 >= s.length) break;
      const m = this.meshes[i];
      m.position.set(s[o], s[o + 1], s[o + 2]);
      m.quaternion.set(s[o + 3], s[o + 4], s[o + 5], s[o + 6]);
      const sh = this.shadows[i];
      sh.visible = s[o + 7] === 0;
      sh.position.set(s[o], 0.0006, s[o + 2]);
    }
  }

  dispose(): void {
    this.geo.dispose();
    this.shadowGeo.dispose();
    this.blob.dispose();
    for (const t of this.textures) if (!t.userData.shared) t.dispose();
    for (const m of this.materials) m.dispose();
  }
}
