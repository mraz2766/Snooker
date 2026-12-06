import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import type { Quality } from '../game/Settings';

/**
 * Separable tilt-shift blur: a sharp horizontal band (centre `focus`, half-width `band`) fading to
 * a soft blur at the top and bottom of the frame — the shallow focus of a macro lens that makes a
 * real table read as a crafted miniature.
 */
const TiltShiftShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    dir: { value: new THREE.Vector2(1, 0) },
    amount: { value: 0.5 },
    focus: { value: 0.5 },
    band: { value: 0.2 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec2 dir;
    uniform float amount, focus, band;
    varying vec2 vUv;
    void main() {
      float d = abs(vUv.y - focus);
      float k = smoothstep(band, band + 0.32, d) * amount;
      vec2 s = dir * k * 1.8;
      vec4 c = texture2D(tDiffuse, vUv) * 0.2270;
      c += texture2D(tDiffuse, vUv + s * 1.3846) * 0.3162;
      c += texture2D(tDiffuse, vUv - s * 1.3846) * 0.3162;
      c += texture2D(tDiffuse, vUv + s * 3.2308) * 0.0703;
      c += texture2D(tDiffuse, vUv - s * 3.2308) * 0.0703;
      gl_FragColor = c;
    }`,
};

/** Final display-space grade: gentle S-curve, a touch of warmth, soft vignette and fine grain. */
const GradeShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    time: { value: 0 },
    vignette: { value: 0.4 },
  },
  vertexShader: TiltShiftShader.vertexShader,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float time, vignette;
    varying vec2 vUv;
    float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233)) + time) * 43758.5453); }
    void main() {
      vec3 c = texture2D(tDiffuse, vUv).rgb;
      // soft S-curve around mid grey for a richer, model-photo look
      c = mix(c, c * c * (3.0 - 2.0 * c), 0.22);
      // warm highlights, slightly cool shadows
      float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
      c += vec3(0.012, 0.004, -0.010) * smoothstep(0.35, 1.0, l);
      c += vec3(-0.006, 0.0, 0.010) * (1.0 - smoothstep(0.0, 0.35, l));
      c = mix(vec3(l), c, 1.06);
      vec2 q = vUv - 0.5;
      c *= 1.0 - vignette * smoothstep(0.25, 0.85, dot(q, q) * 2.2);
      c += (hash(vUv * 937.0) - 0.5) * 0.012;
      gl_FragColor = vec4(clamp(c, 0.0, 1.0), 1.0);
    }`,
};

/**
 * Post-processing chain: MSAA scene render → ground-truth AO (contact darkening between balls,
 * under cushions) → tilt-shift (miniature lens) → gentle bloom on ball highlights → tone mapping
 * → colour grade. "auto" quality watches the frame time and sheds the expensive passes.
 */
export class PostFX {
  private composer: EffectComposer;
  private gtao: GTAOPass;
  private tiltH: ShaderPass;
  private tiltV: ShaderPass;
  private bloom: UnrealBloomPass;
  private grade: ShaderPass;
  private quality: Quality = 'auto';
  private level = 0; // auto: 0 = everything, 1 = no AO, 2 = lower resolution, 3 = no bloom / tilt
  private ft = 16;
  private sampleN = 0;
  private basePR: number;
  private w = 1;
  private h = 1;
  private tilt = 0.5;
  private tiltTarget = 0.5;

  constructor(
    private renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
  ) {
    this.basePR = Math.min(window.devicePixelRatio, 2);
    const rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
    this.composer = new EffectComposer(renderer, rt);
    this.composer.addPass(new RenderPass(scene, camera));
    this.gtao = new GTAOPass(scene, camera, 1, 1);
    this.gtao.output = GTAOPass.OUTPUT.Default;
    this.gtao.blendIntensity = 0.9;
    this.gtao.updateGtaoMaterial({ radius: 0.07, distanceExponent: 1.4, thickness: 1, scale: 1, samples: 12 });
    this.gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 12 });
    this.composer.addPass(this.gtao);
    this.tiltH = new ShaderPass(TiltShiftShader);
    this.tiltV = new ShaderPass(TiltShiftShader);
    this.composer.addPass(this.tiltH);
    this.composer.addPass(this.tiltV);
    this.bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.1, 0.4, 1.0);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());
    this.grade = new ShaderPass(GradeShader);
    this.composer.addPass(this.grade);
  }

  /** `mobile`: "auto" starts without AO at a lower resolution and sheds more from there. */
  setQuality(q: Quality, mobile = false): void {
    this.quality = q;
    this.level = q === 'low' ? 3 : q === 'auto' && mobile ? 2 : 0;
    this.apply();
  }

  private apply(): void {
    const lv = this.quality === 'high' ? 0 : this.level;
    this.gtao.enabled = lv < 1;
    this.bloom.enabled = lv < 3;
    this.tiltH.enabled = this.tiltV.enabled = lv < 3;
    const pr = lv >= 2 ? Math.min(1, this.basePR) : this.basePR;
    if (this.renderer.getPixelRatio() !== pr) {
      this.renderer.setPixelRatio(pr);
      this.setSize(this.w, this.h);
    }
  }

  setSize(w: number, h: number): void {
    this.w = w;
    this.h = h;
    const pr = this.renderer.getPixelRatio();
    this.composer.setPixelRatio(pr);
    this.composer.setSize(w, h);
    this.gtao.setSize(w * pr, h * pr);
    const px = 1 / Math.max(1, w * pr);
    const py = 1 / Math.max(1, h * pr);
    (this.tiltH.uniforms.dir.value as THREE.Vector2).set(px * pr, 0);
    (this.tiltV.uniforms.dir.value as THREE.Vector2).set(0, py * pr);
  }

  /** Miniature-lens strength 0..1 (eased towards the target each frame). */
  setTiltShift(amount: number, focus = 0.48): void {
    this.tiltTarget = amount;
    this.tiltH.uniforms.focus.value = this.tiltV.uniforms.focus.value = focus;
  }

  private lastT = 0;

  render(): void {
    this.tilt += (this.tiltTarget - this.tilt) * 0.08;
    for (const p of [this.tiltH, this.tiltV]) {
      p.uniforms.amount.value = this.tilt;
      p.uniforms.band.value = 0.24 - 0.08 * this.tilt;
    }
    this.grade.uniforms.time.value = (performance.now() % 10000) / 1000;
    this.composer.render();
    const now = performance.now();
    const dtMs = now - this.lastT;
    this.lastT = now;
    // ignore stalls and background-tab throttling: only judge steady foreground frames
    if (this.quality !== 'auto' || dtMs > 70 || document.hidden) return;
    this.ft += (dtMs - this.ft) * 0.05;
    if (++this.sampleN > 120 && this.ft > 24 && this.level < 3) {
      this.level++;
      this.sampleN = 0;
      this.apply();
    }
  }
}
