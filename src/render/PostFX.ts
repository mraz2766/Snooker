import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import type { Quality } from '../game/Settings';

/** Lens, display transform and vignette in one pass. During play the lens uses one sample. */
const finishShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    pixel: { value: new THREE.Vector2() },
    tilt: { value: 0 },
    focus: { value: 0.48 },
  },
  vertexShader: `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: `
    uniform sampler2D tDiffuse;
    uniform vec2 pixel;
    uniform float tilt, focus;
    varying vec2 vUv;
    void main() {
      vec3 color = texture2D(tDiffuse, vUv).rgb;
      float blur = tilt * smoothstep(0.20, 0.54, abs(vUv.y - focus));
      if (blur > 0.01) {
        vec2 d = pixel * blur * 2.6;
        color = 0.4 * color + 0.15 * (
          texture2D(tDiffuse, vUv + d).rgb + texture2D(tDiffuse, vUv - d).rgb +
          texture2D(tDiffuse, vUv + vec2(d.x, -d.y)).rgb + texture2D(tDiffuse, vUv + vec2(-d.x, d.y)).rgb);
      }
      gl_FragColor = vec4(color, 1.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
      vec2 c = vUv - 0.5;
      gl_FragColor.rgb *= 1.0 - 0.14 * smoothstep(0.14, 0.50, dot(c,c));
    }`,
};

export class PostFX {
  private composer: EffectComposer;
  private finish = new ShaderPass(finishShader);
  private ao?: GTAOPass;
  private bloom?: UnrealBloomPass;
  private quality: Quality = 'auto';
  private mobile = false;
  private level = 0;
  private slowTime = 0;
  private fastTime = 0;
  private lastTime = 0;
  private w = 1;
  private h = 1;

  constructor(private renderer: THREE.WebGLRenderer, private scene: THREE.Scene, private camera: THREE.PerspectiveCamera) {
    const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 2 });
    this.composer = new EffectComposer(renderer, target);
    this.composer.addPass(new RenderPass(scene, camera));
    this.composer.addPass(this.finish);
  }

  setQuality(q: Quality, mobile = false): void {
    if (q === 'high' && !this.ao) {
      this.ao = new GTAOPass(this.scene, this.camera, 1, 1);
      this.ao.blendIntensity = 0.55;
      this.ao.updateGtaoMaterial({ radius: 0.055, distanceExponent: 1.4, thickness: 1, samples: 8 });
      this.ao.updatePdMaterial({ radius: 4, rings: 2, samples: 8 });
      this.bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.065, 0.28, 1.1);
      this.composer.insertPass(this.ao, 1);
      this.composer.insertPass(this.bloom, 2);
    }
    if (this.ao && this.bloom) this.ao.enabled = this.bloom.enabled = q === 'high';
    this.quality = q;
    this.mobile = mobile;
    this.level = 0;
    this.fastTime = this.slowTime = 0;
    this.setSize(this.w, this.h);
  }

  private get direct(): boolean {
    return this.quality === 'low' || (this.mobile && this.quality === 'auto');
  }

  setSize(w: number, h: number): void {
    this.w = w;
    this.h = h;
    const cap = this.quality === 'high' ? 2 : this.quality === 'low' ? 1 : this.mobile ? 1.25 : 1.5;
    const pixels = this.quality === 'high' ? 6000000 : this.mobile ? 1100000 : 2400000;
    const pr = Math.min(devicePixelRatio, cap, Math.sqrt(pixels / Math.max(1, w * h))) * Math.pow(0.82, this.level);
    if (this.renderer.getPixelRatio() !== pr) this.renderer.setPixelRatio(pr);
    if (this.direct) return;
    // Composer sizes are physical pixels throughout, avoiding a second resize for a DPR change.
    this.composer.setPixelRatio(1);
    this.composer.setSize(Math.max(1, Math.round(w * pr)), Math.max(1, Math.round(h * pr)));
    this.ao?.setSize(Math.max(1, Math.round(w * pr / 2)), Math.max(1, Math.round(h * pr / 2)));
    this.finish.uniforms.pixel.value.set(1 / w, 1 / h);
  }

  setTiltShift(amount: number, focus = 0.48): void {
    this.finish.uniforms.tilt.value = amount;
    this.finish.uniforms.focus.value = focus;
  }

  render(): void {
    if (this.direct) this.renderer.render(this.scene, this.camera);
    else this.composer.render();
    const now = performance.now();
    const dt = now - this.lastTime;
    this.lastTime = now;
    if (this.quality !== 'auto' || document.hidden || dt > 500) return;
    this.slowTime = dt > 22 ? this.slowTime + dt : Math.max(0, this.slowTime - dt * 2);
    this.fastTime = dt < 18 ? this.fastTime + dt : 0;
    if (this.level < 2 && this.slowTime > 650) this.level++;
    else if (this.level > 0 && this.fastTime > 8000) this.level--;
    else return;
    this.fastTime = this.slowTime = 0;
    this.setSize(this.w, this.h);
  }
}
