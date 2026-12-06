import * as THREE from 'three';

/**
 * Wear on the cloth, built up as the session goes on: a pale blue-white dust smudge where the cue
 * ball sat when it was struck (chalk from the tip), and faint burnished tracks where balls ran,
 * a little heavier where they skidded. Drawn into a canvas laid over the bed; each new frame of
 * play softens older marks a touch so the cloth never saturates.
 */
export class ClothMarks {
  readonly mesh: THREE.Mesh;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private tex: THREE.CanvasTexture;
  private sx: number;
  private sz: number;
  private last = new Map<number, { x: number; z: number }>();
  private dirty = false;
  private lastUpload = 0;

  constructor(
    private HL: number,
    private HW: number,
    res = 1024,
  ) {
    const w = res;
    const h = Math.round((res * HW) / HL);
    this.canvas = document.createElement('canvas');
    this.canvas.width = w;
    this.canvas.height = h;
    this.ctx = this.canvas.getContext('2d')!;
    this.sx = w / (2 * HL);
    this.sz = h / (2 * HW);
    this.tex = new THREE.CanvasTexture(this.canvas);
    this.tex.colorSpace = THREE.SRGBColorSpace;
    this.tex.anisotropy = 4;
    const mat = new THREE.MeshBasicMaterial({
      map: this.tex,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(2 * HL, 2 * HW), mat);
    this.mesh.rotation.x = -Math.PI / 2;
    this.mesh.position.y = 0.0003;
    this.mesh.renderOrder = 1;
    this.mesh.raycast = () => {};
  }

  private px(x: number, z: number): [number, number] {
    return [(x + this.HL) * this.sx, (z + this.HW) * this.sz];
  }

  /** Chalk dust where the tip struck the cue ball (it lands on the cloth just in front of it). */
  chalk(x: number, z: number, dirX: number, dirZ: number, power: number): void {
    const c = this.ctx;
    const [px, py] = this.px(x + dirX * 0.012, z + dirZ * 0.012);
    const r = 2.2 + power * 2.2;
    const g = c.createRadialGradient(px, py, 0, px, py, r * 2.2);
    g.addColorStop(0, 'rgba(150, 190, 235, 0.30)');
    g.addColorStop(0.5, 'rgba(150, 190, 235, 0.12)');
    g.addColorStop(1, 'rgba(150, 190, 235, 0)');
    c.fillStyle = g;
    c.beginPath();
    c.arc(px, py, r * 2.2, 0, Math.PI * 2);
    c.fill();
    // a few specks thrown forward
    c.fillStyle = 'rgba(160, 200, 240, 0.22)';
    for (let i = 0; i < 5; i++) {
      const a = Math.atan2(dirZ, dirX) + (Math.random() - 0.5) * 1.2;
      const d = 2 + Math.random() * (3 + power * 6);
      c.fillRect(px + Math.cos(a) * d, py + Math.sin(a) * d, 1, 1);
    }
    this.dirty = true;
  }

  /** Extend the tracks of the moving balls; `skid` per ball (0..1) darkens the burnish. */
  track(balls: { id: number; x: number; z: number; moving: boolean; onTable: boolean; skid: number }[]): void {
    const c = this.ctx;
    c.lineCap = 'round';
    for (const b of balls) {
      if (!b.onTable || !b.moving) {
        this.last.delete(b.id);
        continue;
      }
      const prev = this.last.get(b.id);
      this.last.set(b.id, { x: b.x, z: b.z });
      if (!prev) continue;
      const d = Math.hypot(b.x - prev.x, b.z - prev.z);
      if (d < 1e-4 || d > 0.3) continue;
      const [ax, ay] = this.px(prev.x, prev.z);
      const [bx, by] = this.px(b.x, b.z);
      c.strokeStyle = `rgba(255, 255, 240, ${0.035 + b.skid * 0.045})`;
      c.lineWidth = 1.1;
      c.beginPath();
      c.moveTo(ax, ay);
      c.lineTo(bx, by);
      c.stroke();
      this.dirty = true;
    }
  }

  /** Between shots: forget track ends and let older marks settle into the cloth a little. */
  settle(): void {
    this.last.clear();
    const c = this.ctx;
    c.save();
    c.globalCompositeOperation = 'destination-out';
    c.fillStyle = 'rgba(0,0,0,0.035)';
    c.fillRect(0, 0, this.canvas.width, this.canvas.height);
    c.restore();
    this.dirty = true;
  }

  clear(): void {
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this.last.clear();
    this.dirty = true;
  }

  /** Upload changes (call once per frame; uploads at most ~8 times a second). */
  update(): void {
    if (!this.dirty) return;
    const now = performance.now();
    if (now - this.lastUpload < 120) return;
    this.lastUpload = now;
    this.dirty = false;
    this.tex.needsUpdate = true;
  }

  dispose(): void {
    this.tex.dispose();
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}
