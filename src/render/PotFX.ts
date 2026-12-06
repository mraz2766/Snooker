import * as THREE from 'three';

interface Burst {
  rings: THREE.Mesh[];
  t: number;
  x: number;
  z: number;
  r: number;
}

/**
 * Pot feedback in the scene: two thin rings ripple out across the cloth from the pocket mouth and
 * a warm light blooms above it for a moment. The point light always exists (intensity 0 at rest)
 * so a pot never changes the light count and never triggers a shader recompile.
 */
export class PotFX {
  readonly group = new THREE.Group();
  private pool: THREE.Mesh[] = [];
  private bursts: Burst[] = [];
  private light: THREE.PointLight;
  private lightT = 1;
  private geo = new THREE.RingGeometry(0.965, 1, 96);

  constructor() {
    for (let i = 0; i < 8; i++) {
      const m = new THREE.Mesh(
        this.geo,
        new THREE.MeshBasicMaterial({
          color: 0xffe0a0,
          transparent: true,
          opacity: 0,
          depthWrite: false,
        }),
      );
      m.rotation.x = -Math.PI / 2;
      m.visible = false;
      m.renderOrder = 12;
      this.pool.push(m);
      this.group.add(m);
    }
    this.light = new THREE.PointLight(0xffd9a0, 0, 0.9, 2);
    this.group.add(this.light);
  }

  /** `strength` 0..1 (a great shot rings brighter); `color` for the rings. */
  pot(x: number, z: number, r: number, strength = 0.6, color = 0xffe0a0): void {
    const free = this.pool.filter((m) => !m.visible).slice(0, 2);
    if (!free.length) return;
    for (const m of free) {
      m.visible = true;
      (m.material as THREE.MeshBasicMaterial).color.setHex(color);
    }
    this.bursts.push({ rings: free, t: 0, x, z, r: r * (1 + strength * 0.4) });
    this.light.position.set(x, 0.12, z);
    this.light.userData.peak = 0.006 + strength * 0.014;
    this.lightT = 0;
  }

  update(dt: number): void {
    for (let i = this.bursts.length - 1; i >= 0; i--) {
      const b = this.bursts[i];
      b.t += dt;
      b.rings.forEach((m, k) => {
        const t = Math.max(0, b.t - k * 0.12) / 0.75;
        const e = 1 - Math.pow(1 - Math.min(1, t), 3);
        m.position.set(b.x, 0.0024, b.z);
        m.scale.setScalar(b.r * (1 + e * 1.9));
        (m.material as THREE.MeshBasicMaterial).opacity = t <= 0 ? 0 : (1 - Math.min(1, t)) * 0.85;
      });
      if (b.t > 1.1) {
        for (const m of b.rings) m.visible = false;
        this.bursts.splice(i, 1);
      }
    }
    if (this.lightT < 1) {
      this.lightT = Math.min(1, this.lightT + dt / 0.6);
      const k = this.lightT < 0.12 ? this.lightT / 0.12 : 1 - (this.lightT - 0.12) / 0.88;
      this.light.intensity = (this.light.userData.peak ?? 0.5) * Math.max(0, k);
    } else this.light.intensity = 0;
  }

  dispose(): void {
    this.geo.dispose();
    for (const m of this.pool) (m.material as THREE.Material).dispose();
  }
}
