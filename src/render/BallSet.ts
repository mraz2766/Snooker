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

  constructor(R: number, infos: BallInfo[], clothColor: string) {
    this.R = R;
    this.geo = new THREE.SphereGeometry(R, 48, 32);
    this.blob = makeBlob();
    this.shadowGeo = new THREE.PlaneGeometry(R * 2.65, R * 2.48);
    this.shadowGeo.rotateX(-Math.PI / 2);
    // Only balls see the nearby bed filling the bottom of their reflection.
    const clothRadiance = new THREE.Color(clothColor).multiplyScalar(1.5);
    const reflection = THREE.ShaderChunk.envmap_physical_pars_fragment.replace(
      'return envMapColor.rgb * envMapIntensity;',
      'return mix(envMapColor.rgb, clothRadiance, smoothstep(0.04, 0.55, -reflectVec.y)) * envMapIntensity;',
    );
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
        roughness: 0.14,
        metalness: 0,
        clearcoat: 0.52,
        clearcoatRoughness: 0.085,
        ior: 1.54,
        specularIntensity: 1,
      });
      mat.onBeforeCompile = shader => {
        shader.uniforms.clothRadiance = { value: clothRadiance };
        shader.fragmentShader = shader.fragmentShader.replace('#include <envmap_physical_pars_fragment>',
          'uniform vec3 clothRadiance;\n' + reflection);
      };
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
      m.visible = b.state !== 'pocketed' || b.y < 0;
      m.position.set(b.x, b.y, b.z);
      m.quaternion.set(b.qx, b.qy, b.qz, b.qw);
      const onTable = b.state === 'table';
      sh.visible = onTable || (b.state === 'falling' && b.y > -0.02);
      if (sh.visible) this.placeShadow(sh, b.x, b.y, b.z);
    }
  }

  private placeShadow(sh: THREE.Mesh, x: number, y: number, z: number): void {
    const lift = Math.max(0, y / this.R - 1);
    sh.position.set(x + this.R * 0.12, 0.0006, z + this.R * 0.05);
    sh.scale.setScalar(1 + lift * 0.22);
    (sh.material as THREE.MeshBasicMaterial).opacity =
      0.96 * THREE.MathUtils.clamp((y + 0.02) / (this.R + 0.02), 0, 1) / (1 + lift * 1.8);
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
      m.visible = s[o + 7] !== 2 || s[o + 1] < 0;
      m.position.set(s[o], s[o + 1], s[o + 2]);
      m.quaternion.set(s[o + 3], s[o + 4], s[o + 5], s[o + 6]);
      const sh = this.shadows[i];
      sh.visible = s[o + 7] === 0;
      if (sh.visible) this.placeShadow(sh, s[o], s[o + 1], s[o + 2]);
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
