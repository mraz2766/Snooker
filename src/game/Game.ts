import * as THREE from 'three';
import { Simulator, type StrikeParams } from '../physics/Simulator';
import { cueSpeedFromPower, specFor, type GameMode, type TableSpec } from '../physics/specs';
import { SnookerRules } from '../rules/snooker';
import { NineBallRules } from '../rules/nineball';
import { EightBallRules } from '../rules/eightball';
import { ballName, summarise, type RulesEngine } from '../rules/types';
import { TableModel } from '../render/TableModel';
import { BallSet } from '../render/BallSet';
import { CueModel } from '../render/CueModel';
import { PotFX } from '../render/PotFX';
import { ClothMarks } from '../render/ClothMarks';
import { AimGuide } from '../render/AimGuide';
import { Arena } from '../render/Arena';
import { PostFX } from '../render/PostFX';
import { Hud, MAX_ELEV, type HudAction } from '../ui/Hud';
import { Audio } from '../audio/Audio';
import { getLang, playerName, setLang, t } from '../i18n';
import { AIPlayer, AI_LEVELS, type AILevel, type AIPlan } from './AI';
import { isMobile, loadSettings, saveSettings, type Settings } from './Settings';
import { CameraRig } from './CameraRig';
import { buildGuide, type GuideView } from './GuideController';
import { Predictor } from './Predictor';
import { ReplayPlayer, ReplayRecorder, ShotTracker } from './ShotTracker';
import { captureTable, loadPosition, restoreTable, savePosition, type TableSnap } from './Practice';
import { DEG, type GuideFocus, type State } from './types';
import { setMobileTextures, trimBedCache } from '../render/textures';
import { trimEnvCache } from '../render/Arena';

/** screen pixels of pull-back for full power */
const PULL_PX = 260;
/** visual cue draw-back at full power (m) */
const PULL_M = 0.26;
/** thrust duration of the cue from the pulled position to the ball (s) */
const THRUST = 0.075;

type PoolRules = NineBallRules | EightBallRules;

function loadAILevel(): AILevel {
  try {
    const v = localStorage.getItem('csa.ai') as AILevel | null;
    if (v && AI_LEVELS.includes(v)) return v;
  } catch {
    /* ignore */
  }
  return 'pro';
}

interface Stroke {
  t: number;
  phase: 'pull' | 'thrust' | 'follow';
  gap: number;
  from: number;
  params: StrikeParams;
  power: number;
}

/**
 * Game flow and input. The controls are deliberately minimal:
 *   drag anywhere            aim (the camera sits behind the cue ball and turns with the aim)
 *   press the cue ball,      draw the cue back — distance = power
 *   pull back, release       the cue thrusts through and strikes
 *   spin ball (bottom-left)  tip position; the track beside it sets cue elevation (jump / massé)
 * Keyboard: ←/→ aim (Shift fine), hold Space to power and release, T top view, R replay,
 * U undo and B place balls (practice), Esc menu.
 *
 * The camera lives in CameraRig, the aim-guide drawing in GuideController (fed by a prediction
 * worker), the per-shot bookkeeping and replay in ShotTracker.
 */
export class Game {
  readonly ready: Promise<unknown>;
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(40, 1, 0.01, 80);
  private rig = new CameraRig(this.camera);
  private hud: Hud;
  private audio = new Audio();
  private raycaster = new THREE.Raycaster();
  private post: PostFX;
  private settings: Settings = loadSettings();
  private mobile = isMobile();

  private mode: GameMode = 'snooker';
  private practice = false;
  private vsAI = false;
  private started = false;
  private spec!: TableSpec;
  private sim!: Simulator;
  private rules!: RulesEngine;
  private table!: TableModel;
  private balls!: BallSet;
  private cue!: CueModel;
  private guide!: AimGuide;
  private arena!: Arena;
  private marks!: ClothMarks;

  private state: State = 'menu';
  private prevState: State = 'aim';
  private yaw = 0;
  private spinSide = 0;
  private spinHeight = 0;
  /** minimum cue elevation the table forces (degrees) */
  private elevMin = 0;
  /** cue elevation the player chose (degrees) */
  private elevUser = 0;
  private power = 0;
  private topView = false;
  private camPitch = 22 * DEG;
  private openingElapsed = 0;
  private canMoveCue = false;
  private camDist = 1;
  private shotSubjects: { x: number; z: number }[] = [];
  private shadowState?: State;
  private shadowTime = 0;
  private shadowYaw = NaN;
  private shadowElevation = NaN;
  private shadowHeight = NaN;
  private shadowSide = NaN;

  // aim guide: the prediction runs in a worker; the view is rebuilt when a new one lands
  private predictor = new Predictor();
  private predDirty = true;
  private predTime = 0;
  private guideVersion = -1;
  private guideView: GuideView | null = null;
  private guideFocus: GuideFocus | null = null;

  private stroke: Stroke | null = null;
  private chargeFrom = { x: 0, y: 0 };
  private chargeKey = false;
  private chargeT = 0;
  private shotStartEvent = 0;
  private cueFade = 0;
  private strikeOrigin = { x: 0, z: 0 };
  private placeValid = true;
  private lastFrame = performance.now();

  // computer opponent
  private ai = new AIPlayer(loadAILevel());
  private aiTask: Generator<void, AIPlan, void> | null = null;
  private aiPlan: AIPlan | null = null;
  private aiT = 0;
  private aiYaw0 = 0;

  // pot slow motion
  private timeScale = 1;
  private slowBudget = 0;
  private slowFocus: { x: number; z: number } | null = null;

  // pot feedback, shot bookkeeping and replay
  private potFX = new PotFX();
  private shot = new ShotTracker();
  private potStreak = 0;
  private recorder = new ReplayRecorder();
  private recEvent = 0;
  private replay: ReplayPlayer | null = null;
  private replayFrom: State = 'aim';
  private replayHold = 0;
  private lastVictory: Parameters<Hud['victory']>[0] | null = null;

  // practice: undo, free placement
  private previousStroke: TableSnap | null = null;
  private fullBallAvailable = false;
  private undoSnap: TableSnap | null = null;
  private dragBall = -1;

  private pointer = { down: false, button: 0, x: 0, y: 0, sx: 0, sy: 0, dragged: false, t: 0 };

  constructor(private container: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, this.mobile ? 1.75 : 2));
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.toneMappingExposure = 1.12;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.shadowMap.autoUpdate = false;
    container.appendChild(this.renderer.domElement);
    // if the GPU drops the context (driver reset, memory pressure), let the browser restore it
    // instead of leaving a black canvas
    this.renderer.domElement.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      console.warn('WebGL context lost — waiting for restore');
    });
    this.renderer.domElement.addEventListener('webglcontextrestored', () => {
      console.warn('WebGL context restored');
      this.resize();
    });
    setMobileTextures(this.mobile);
    this.post = new PostFX(this.renderer, this.scene, this.camera);
    this.post.setQuality(this.settings.quality, this.mobile);
    this.audio.setVolumes(this.settings.sfxVolume, this.settings.musicVolume);

    this.hud = new Hud(document.body, {
      action: (a) => this.onAction(a),
      rule: choice => this.chooseRule(choice),
      spin: (x, y) => {
        if (this.humanCanAim) this.setSpin(x, y);
      },
      elev: (deg) => {
        if (this.humanCanAim) this.setElevation(deg);
      },
    });

    this.scene.add(this.potFX.group);
    this.buildMode('snooker');
    this.bindInput();
    window.addEventListener('resize', () => this.resize());
    this.resize();
    this.showMenu(true);
    // Compile the currently selected mobile table, including its cue and guide, while the splash is up.
    this.ready = this.mobile && this.settings.quality !== 'high'
      ? this.renderer.compileAsync(this.scene, this.camera)
      : Promise.resolve();
    this.renderer.setAnimationLoop(() => this.frame());
    (window as unknown as { __game: Game }).__game = this;
  }

  // ------------------------------------------------------------------ setup
  private buildMode(mode: GameMode): void {
    // build the new table before disposing the old one: the old materials keep their shader
    // programs alive, so the new (identically configured) materials reuse them instead of
    // recompiling — switching games then costs no shader compiles
    const old = this.table
      ? { table: this.table, balls: this.balls, cue: this.cue, guide: this.guide, arena: this.arena, marks: this.marks, mode: this.mode }
      : null;
    this.renderer.shadowMap.needsUpdate = true;
    this.mode = mode;
    this.spec = specFor(mode);
    this.sim = new Simulator(this.spec);
    this.rules = this.makeRules();
    const aniso = this.renderer.capabilities.getMaxAnisotropy();
    this.table = new TableModel(this.spec, this.sim.table, aniso);
    this.balls = new BallSet(this.spec.R, this.rules.balls, this.spec.clothColor);
    this.cue = new CueModel(this.spec, aniso);
    this.guide = new AimGuide(this.spec.R);
    this.arena = new Arena(this.renderer, this.scene, this.spec, this.table.outerX, this.table.outerZ);
    this.marks = new ClothMarks(this.sim.table.HL, this.sim.table.HW, this.mobile ? 512 : 1024);
    this.marks.mesh.visible = this.settings.clothMarks;
    if (old) {
      this.scene.remove(old.table.group, old.balls.group, old.cue.group, old.guide.group, old.arena.group, old.marks.mesh);
      // the scene must render once with the new materials before the old ones release their programs
      const keep = old;
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          keep.table.dispose();
          keep.balls.dispose();
          keep.cue.dispose();
          keep.arena.dispose(this.scene);
          keep.marks.dispose();
          keep.guide.dispose();
          // phones: keep the cached textures of this table and the last one only
          if (this.mobile && this.mode === mode) {
            trimBedCache([mode, keep.mode]);
            trimEnvCache([mode, keep.mode]);
          }
        }),
      );
    }
    this.scene.add(this.table.group, this.balls.group, this.cue.group, this.guide.group, this.marks.mesh);
    this.hud.setMiscueLimit(this.spec.miscueLimit);
    this.audio.halfLength = this.spec.playL / 2;
    this.recorder.clear();
    this.undoSnap = null;
    this.predictor.reset();
    this.resize();
    this.rules.newFrame(this.sim);
    this.rules.sync(this.sim);
    this.balls.sync(this.sim);
  }

  /** Allowed aiming-camera distance (m) for the current table. */
  private camDistRange(): [number, number] {
    return this.mode === 'snooker' ? [0.5, 2.6] : [0.45, 2.1];
  }

  private makeRules(): RulesEngine {
    const r = this.mode === 'snooker' ? new SnookerRules() : this.mode === 'eightball' ? new EightBallRules() : new NineBallRules();
    r.nameOf = (i: number) => playerName(i, { practice: this.practice, vsAI: this.vsAI });
    return r;
  }

  /** Deep copy of the rules state (for the AI's look-ahead). */
  private cloneRules(): RulesEngine {
    const r = this.makeRules();
    Object.assign(r, JSON.parse(JSON.stringify(this.rules)));
    return r;
  }

  private get poolBreak(): boolean {
    return this.mode !== 'snooker' && (this.rules as PoolRules).breakShot;
  }

  private get aiTurn(): boolean {
    return this.vsAI && this.rules.player === 1 && (this.state === 'placing' || this.state === 'aim' || this.state === 'stroke');
  }

  private get humanCanAim(): boolean {
    return this.state === 'aim' && !this.aiTurn;
  }

  private resetAI(): void {
    this.aiTask = null;
    this.aiPlan = null;
    this.hud.setAIBadge(null);
  }

  private startGame(mode: GameMode, practice: boolean, vsAI = false): void {
    this.practice = practice;
    this.vsAI = vsAI;
    this.started = true;
    this.resetAI();
    if (mode !== this.mode || !this.sim.balls.length) this.buildMode(mode);
    this.rules.frames = [0, 0];
    this.rules.highBreak = [0, 0];
    this.rules.frameNumber = 1;
    this.newFrame();
    this.hud.hideOverlay();
    this.audio.unlock();
  }

  private newFrame(): void {
    this.rules.newFrame(this.sim);
    this.rules.sync(this.sim);
    if (this.practice) this.rules.player = 0;
    this.setSpin(0, 0);
    this.elevUser = 0;
    this.yaw = 0;
    this.topView = false;
    this.camPitch = 22 * DEG;
    this.camDist = this.mode === 'snooker' ? 1.22 : 1.03;
    this.undoSnap = this.previousStroke = null;
    this.recorder.clear();
    this.resetAI();
    this.enterPlacing();
    this.enterAim();
    this.rig.autoFrame = 0;
    this.canMoveCue = true;
    this.pointer.down = false;
    this.openingElapsed = 0;
    this.state = 'opening';
    this.cue.group.visible = false;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) this.finishOpening();
    const label = t(this.mode === 'snooker' ? 'b.frame' : 'b.rack', { n: this.rules.frameNumber });
    this.hud.banner(label, this.practice ? t('practice') : t('b.toBreak', { p: this.rules.nameOf(this.rules.player) }), 'info', 2.2);
  }

  private finishOpening(): void {
    this.state = 'aim';
    this.guideVersion = -1;
    if (this.aiTurn || !this.placeValid) this.enterPlacing();
  }

  private showMenu(first: boolean): void {
    if (!first) this.prevState = this.state;
    const resume = !first && this.state !== 'menu' ? `<button data-a="resume" class="primary wide">${t('menu.resume')}</button>` : '';
    const prac =
      !first && this.practice && this.state !== 'menu'
        ? `<div class="row3 r2b"><button data-a="savePos">${t('pr.save')}</button><button data-a="loadPos">${t('pr.load')}</button><button data-a="undo">${t('btn.undo').replace(/[（(].*$/, '')}</button></div>`
        : '';
    const lvl = t(`ai.${this.ai.level}`);
    const card = (cls: string, icon: string, title: string, sub: string, buttons: string) =>
      `<div class="card ${cls}"><div class="bi">${icon}</div><div class="ct">${title}</div><div class="cs">${sub}</div><div class="cb">${buttons}</div></div>`;
    this.hud.showOverlay(`
      <div class="menu home">
        <div class="brand">
          <div class="eyebrow">${t('brand.eyebrow')}</div>
          <h1>${t('title')}</h1>
          <div class="rule"><i></i><b></b><i></i></div>
        </div>
        ${resume}
        ${prac}
        <div class="cards">
          ${card('snk', '', t('menu.snookerTitle'), t('menu.snookerCard'), `<button data-a="startSnookerAI" class="primary">${t('menu.vsAI')}</button><div class="r2"><button data-a="startSnooker">${t('menu.twoP')}</button><button data-a="startPractice">${t('menu.solo')}</button></div>`)}
          ${card('eight', '<span>8</span>', t('menu.eightball'), t('menu.eightballSub'), `<button data-a="startEightballAI" class="primary">${t('menu.vsAI')}</button><div class="r2"><button data-a="startEightball">${t('menu.twoP')}</button><button data-a="startEightballSolo">${t('menu.solo')}</button></div>`)}
          ${card('nine', '<span>9</span>', t('menu.nineballTitle'), t('menu.nineballCard'), `<button data-a="startNineballAI" class="primary">${t('menu.vsAI')}</button><div class="r2"><button data-a="startNineball">${t('menu.twoP')}</button><button data-a="startNineballSolo">${t('menu.solo')}</button></div>`)}
        </div>
        <div class="row3">
          <button data-a="aiLevel">${t('menu.aiLevel', { level: lvl })}</button>
          <button data-a="settings">${t('menu.settings')}</button>
          <button data-a="lang">${t('menu.lang')}</button>
        </div>
        <div class="how">${t('hud.hint2')}</div>
      </div>`);
    if (!first) this.state = 'menu';
  }

  private rerenderMenu(): void {
    if (this.state !== 'menu') return;
    if (!this.started) {
      this.showMenu(true);
      return;
    }
    const keep = this.prevState;
    this.state = keep;
    this.showMenu(false);
    this.prevState = keep;
    this.state = 'menu';
  }

  private showSettings(): void {
    const s = this.settings;
    const onoff = (b: boolean) => t(b ? 'set.on' : 'set.off');
    const row = (label: string, a: HudAction, val: string) => `<button data-a="${a}">${label}：<b>${val}</b></button>`;
    const slider = (label: string, key: 'sfxVolume' | 'musicVolume') =>
      `<label class="slider"><span>${label}</span><b data-v="${key}">${Math.round(s[key] * 100)}%</b><input type="range" min="0" max="100" step="1" value="${Math.round(s[key] * 100)}" data-k="${key}"></label>`;
    this.hud.showOverlay(`
      <div class="menu narrow">
        <div class="brand"><h1>${t('set.title')}</h1><div class="rule"><i></i><b></b><i></i></div></div>
        <div class="opts">
          ${row(t('set.guide'), 'setGuide', t(`set.guide.${s.guideLevel}`))}
          ${row(t('set.slowmo'), 'setSlowmo', onoff(s.slowmo))}
          ${row(t('set.marks'), 'setMarks', onoff(s.clothMarks))}
          ${row(t('set.haptics'), 'setHaptics', onoff(s.haptics))}
          ${row(t('set.quality'), 'setQuality', t(`set.quality.${s.quality}`))}
          ${slider(t('set.sfx'), 'sfxVolume')}
          ${slider(t('set.music'), 'musicVolume')}
          <button data-a="back" class="primary">${t('set.back')}</button>
        </div>
      </div>`);
    this.hud.root.querySelectorAll<HTMLInputElement>('#overlay input[type=range]').forEach((inp) => {
      const key = inp.dataset.k as 'sfxVolume' | 'musicVolume';
      const lbl = this.hud.root.querySelector<HTMLElement>(`#overlay b[data-v="${key}"]`);
      inp.addEventListener('input', () => {
        s[key] = Number(inp.value) / 100;
        if (lbl) lbl.textContent = `${inp.value}%`;
        this.audio.setVolumes(s.sfxVolume, s.musicVolume);
      });
      inp.addEventListener('change', () => {
        saveSettings(s);
        // let the player hear the new level
        if (key === 'sfxVolume') this.audio.ballClick(1.2, 0);
        else this.audio.potChime(1);
      });
    });
  }

  // ------------------------------------------------------------------ input
  private bindInput(): void {
    const el = this.renderer.domElement;
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    el.addEventListener('pointerdown', (e) => {
      this.audio.unlock();
      if (this.state === 'opening') {
        this.finishOpening();
        return;
      }
      el.setPointerCapture(e.pointerId);
      this.pointer = { down: true, button: e.button, x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, dragged: false, t: performance.now() };
      if (this.state === 'replay') {
        this.endReplay();
        return;
      }
      if (this.state === 'arrange') {
        this.dragBall = this.ballAt(e.clientX, e.clientY);
        return;
      }
      // press on the cue ball = take the cue back
      if (this.humanCanAim && e.button === 0 && this.onCueBall(e.clientX, e.clientY)) {
        this.state = 'charge';
        this.chargeFrom = { x: e.clientX, y: e.clientY };
        this.power = 0;
        this.hud.fadeHint();
      }
    });
    el.addEventListener('pointermove', (e) => {
      const dx = e.clientX - this.pointer.x;
      const dy = e.clientY - this.pointer.y;
      const now = performance.now();
      const dtMs = Math.max(1, now - this.pointer.t);
      this.pointer.x = e.clientX;
      this.pointer.y = e.clientY;
      this.pointer.t = now;
      if (this.state === 'placing' && !this.aiTurn) this.movePlacing(e.clientX, e.clientY);
      if (!this.pointer.down) return;
      if (this.state === 'arrange') {
        if (this.dragBall >= 0) this.moveArranged(e.clientX, e.clientY);
        return;
      }
      if (this.state === 'charge' && !this.chargeKey) {
        this.power = this.pullFromDrag(e.clientX - this.chargeFrom.x, e.clientY - this.chargeFrom.y);
        this.predDirty = true;
        return;
      }
      if (Math.hypot(e.clientX - this.pointer.sx, e.clientY - this.pointer.sy) > 4) this.pointer.dragged = true;
      if (!this.pointer.dragged || this.state !== 'aim' || this.aiTurn) return;
      // turn the aim; slow hand = finer (the camera follows the aim)
      const v = Math.abs(dx) / dtMs;
      const f = THREE.MathUtils.clamp(Math.pow(v / 0.8, 0.9), 0.06, 1.5) * (e.shiftKey ? 0.15 : 1);
      const sens = this.topView ? 0.0022 : 0.0034;
      this.setYaw(this.yaw + dx * sens * f);
      if (!this.topView) this.camPitch = THREE.MathUtils.clamp(this.camPitch + dy * 0.0028, 4 * DEG, 70 * DEG);
      this.hud.fadeHint();
    });
    el.addEventListener('pointerup', (e) => {
      if (!this.pointer.down) return;
      const wasDrag = this.pointer.dragged;
      this.pointer.down = false;
      if (this.state === 'arrange') {
        this.dragBall = -1;
        return;
      }
      if (this.state === 'charge' && !this.chargeKey) {
        this.release();
        return;
      }
      if (wasDrag || e.button !== 0 || this.aiTurn) return;
      if (this.state === 'placing') {
        this.movePlacing(e.clientX, e.clientY);
        if (this.placeValid) this.enterAim();
      }
    });
    el.addEventListener('pointercancel', () => {
      this.pointer.down = false;
      this.dragBall = -1;
      if (this.state === 'charge') {
        this.state = 'aim';
        this.power = 0;
      }
    });
    el.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        // zoom only the aiming view: in the overhead, ball-in-hand and follow cameras the wheel
        // used to change the aim distance invisibly, so the view jumped on the next shot
        if (this.topView || (this.state !== 'aim' && this.state !== 'charge')) return;
        // normalise line / page deltas (Firefox, some mice) and tame trackpad bursts
        let dy = e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1);
        if (e.ctrlKey) dy *= 3; // pinch-zoom on a trackpad arrives as ctrl+wheel with small deltas
        dy = THREE.MathUtils.clamp(dy, -160, 160);
        const [lo, hi] = this.camDistRange();
        this.camDist = THREE.MathUtils.clamp(this.camDist * Math.exp(dy * 0.0012), lo, hi);
      },
      { passive: false },
    );
    window.addEventListener('keydown', (e) => this.onKey(e, true));
    window.addEventListener('keyup', (e) => this.onKey(e, false));
  }

  private onKey(e: KeyboardEvent, down: boolean): void {
    if (e.target instanceof HTMLInputElement) return;
    const k = e.key;
    if (this.state === 'menu') {
      if (down && k === 'Escape' && this.started && this.hud.overlayVisible) this.onAction('resume');
      return;
    }
    if (this.state === 'replay') {
      if (down && (k === 'Escape' || k === 'r' || k === 'R' || k === ' ')) {
        e.preventDefault();
        this.endReplay();
      }
      return;
    }
    if (this.state === 'opening' && (k === 'Enter' || k === ' ')) {
      e.preventDefault();
      if (down && !e.repeat) this.finishOpening();
      return;
    }
    if (k === ' ') {
      e.preventDefault();
      if (down && !e.repeat && this.humanCanAim) {
        this.state = 'charge';
        this.chargeKey = true;
        this.chargeT = 0;
        this.power = 0;
      } else if (!down && this.state === 'charge' && this.chargeKey) {
        this.chargeKey = false;
        this.release();
      }
      return;
    }
    if (!down) return;
    switch (k) {
      case 'ArrowLeft':
      case 'ArrowRight':
        if (this.humanCanAim) this.setYaw(this.yaw + (k === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 0.05 : e.altKey ? 0.01 : 0.4) * DEG);
        e.preventDefault();
        break;
      case 'ArrowUp':
      case 'ArrowDown':
        if (this.humanCanAim && e.altKey) {
          this.setElevation(this.elevUser + (k === 'ArrowUp' ? 2 : -2));
          e.preventDefault();
        }
        break;
      case 'Enter':
        if (this.state === 'placing' && this.placeValid && !this.aiTurn) this.enterAim();
        break;
      case 't':
      case 'T':
        this.onAction('top');
        break;
      case 'm':
      case 'M':
        this.onAction('mute');
        break;
      case 'r':
      case 'R':
        this.onAction('replay');
        break;
      case 'u':
      case 'U':
        if (this.practice) this.onAction('undo');
        break;
      case 'b':
      case 'B':
        if (this.practice) this.onAction('arrange');
        break;
      case 'Escape':
      case 'p':
      case 'P':
        if (this.state === 'charge') {
          this.state = 'aim';
          this.power = 0;
          this.chargeKey = false;
        } else if (this.state === 'arrange') this.onAction('arrange');
        else this.onAction('pause');
        break;
    }
  }

  private ruleOptions(): [string,string][] {
    const options: [string,string][] = [];
    if ((this.state !== 'aim' && this.state !== 'placing') || this.aiTurn) return options;
    const r = this.rules;
    const add = (key: string) => options.push([key,t(key)]);
    if (r instanceof NineBallRules) {
      if (r.canPush) add(r.pushing ? 'n.pushCancel' : 'n.push');
      if (r.passOption) add('rules.return');
    } else if (r instanceof SnookerRules) {
      if (r.mayReturn || r.blackChoice) add('rules.return');
      if (r.replaceOffered && this.previousStroke) add('s.replace');
      if (r.freeBall && r.nominated > 0) add('s.noFree');
      if (r.freeBall || r.phase === 'colour') {
        for (const b of this.sim.balls) {
          if (b.id && b.state === 'table' && (r.freeBall ? !r.on(b.id) : b.id >= 16))
            options.push([String(b.id), t('s.nominate',{ b:ballName(r.balls[b.id]) })]);
        }
      }
      if (r.phase === 'sequence' && r.seqTarget === 21 && r.scores[r.player] - r.scores[1-r.player] > 7) add('s.claim');
    } else if (r instanceof EightBallRules) {
      if (r.weakBreak) { add('e.rebreakSelf'); add('e.rebreakOther'); }
      if (r.breakCuePosition) add('e.acceptPosition');
      for (const id of r.kitchenTargets(this.sim)) options.push([`spot-${id}`, t('e.spotHead', { n: id })]);
    }
    return options;
  }

  private chooseRule(choice: string): void {
    if (!this.ruleOptions().some(([key]) => key === choice)) return;
    const r = this.rules;
    if (r instanceof NineBallRules) {
      if (choice === 'rules.return') {
        r.passBack();
        if (this.practice) r.player = 0;
        this.enterAim();
      }
      else r.pushing = choice === 'n.push';
    } else if (r instanceof SnookerRules) {
      if (choice === 's.claim') {
        r.frames[r.player]++;
        this.finishFrame(r.player);
      } else if (choice === 's.replace' && this.previousStroke) {
        const scores = [...r.scores] as [number,number];
        const high = [...r.highBreak] as [number,number];
        const count = this.fullBallAvailable ? r.repeatedMisses + 1 : 0;
        restoreTable(this.previousStroke,this.sim,r);
        r.scores = scores; r.highBreak = high; r.currentBreak = 0;
        r.repeatedMisses = count;
        r.freeBall = false;
        r.nominated = -1;
        r.mayReturn = r.replaceOffered = false;
        this.resetAI();
        this.enterAim();
        if (count >= 2) this.hud.banner(t('s.twoMisses'),'','foul',4);
      } else if (choice === 'rules.return') {
        r.player = this.practice ? 0 : 1 - r.player;
        r.mayReturn = r.replaceOffered = r.freeBall = r.blackChoice = false;
        r.repeatedMisses = 0; r.nominated = -1;
        this.resetAI();
        if (r.fromHand) this.enterPlacing();
        else this.enterAim();
      } else r.nominated = choice === 's.noFree' ? -1 : Number(choice);
    } else if (r instanceof EightBallRules) {
      if (choice.startsWith('spot-')) {
        r.respot(this.sim, Number(choice.slice(5)));
        r.breakCuePosition = null;
      } else if (choice === 'e.acceptPosition' && r.breakCuePosition) {
        this.sim.place(0, r.breakCuePosition.x, r.breakCuePosition.z);
        r.behindHead = false;
        this.canMoveCue = false;
        r.breakCuePosition = null;
        this.enterAim();
      } else {
        const breaker = choice === 'e.rebreakOther' ? 1 - r.player : r.player;
        this.newFrame();
        r.player = this.practice ? 0 : breaker;
        r.warnedBreak = choice === 'e.rebreakOther';
        if (r.warnedBreak) this.hud.banner(t('e.warnWeak'),'','foul',4);
      }
    }
    this.predDirty = true;
    this.predictor.reset();
    this.guideVersion = -1;
    this.renderer.shadowMap.needsUpdate = true;
  }

  private onAction(a: HudAction): void {
    this.audio.ui();
    switch (a) {
      case 'placeBreak':
        if (this.canMoveCue && this.humanCanAim) this.enterPlacing();
        break;
      case 'top':
        if (this.state === 'opening') this.finishOpening();
        this.topView = !this.topView;
        break;
      case 'mute':
        this.audio.muted = !this.audio.muted;
        break;
      case 'pause':
        if (this.state === 'replay') this.endReplay();
        if (this.state === 'arrange') this.finishArrange();
        if (this.state !== 'menu') this.showMenu(false);
        break;
      case 'resume':
        this.hud.hideOverlay();
        this.state = this.prevState === 'menu' || this.prevState === 'charge' ? 'aim' : this.prevState;
        break;
      case 'center':
        if (this.humanCanAim) this.setSpin(0, 0);
        break;
      case 'startSnooker':
        this.startGame('snooker', false);
        break;
      case 'startSnookerAI':
        this.startGame('snooker', false, true);
        break;
      case 'startPractice':
        this.startGame('snooker', true);
        break;
      case 'startNineball':
        this.startGame('nineball', false);
        break;
      case 'startNineballAI':
        this.startGame('nineball', false, true);
        break;
      case 'startNineballSolo':
        this.startGame('nineball', true);
        break;
      case 'startEightball':
        this.startGame('eightball', false);
        break;
      case 'startEightballAI':
        this.startGame('eightball', false, true);
        break;
      case 'startEightballSolo':
        this.startGame('eightball', true);
        break;
      case 'aiLevel': {
        this.ai.level = AI_LEVELS[(AI_LEVELS.indexOf(this.ai.level) + 1) % AI_LEVELS.length];
        try {
          localStorage.setItem('csa.ai', this.ai.level);
        } catch {
          /* ignore */
        }
        this.rerenderMenu();
        break;
      }
      case 'lang':
        setLang(getLang() === 'zh' ? 'en' : 'zh');
        this.hud.relabel();
        this.setSpin(this.spinSide, this.spinHeight);
        this.rerenderMenu();
        break;
      case 'settings':
        this.showSettings();
        break;
      case 'setGuide':
      case 'setSlowmo':
      case 'setHaptics':
      case 'setMarks':
      case 'setQuality': {
        const s = this.settings;
        if (a === 'setGuide') s.guideLevel = s.guideLevel === 'full' ? 'short' : s.guideLevel === 'short' ? 'off' : 'full';
        if (a === 'setSlowmo') s.slowmo = !s.slowmo;
        if (a === 'setHaptics') s.haptics = !s.haptics;
        if (a === 'setMarks') s.clothMarks = !s.clothMarks;
        if (a === 'setQuality') s.quality = s.quality === 'auto' ? 'high' : s.quality === 'high' ? 'low' : 'auto';
        saveSettings(s);
        if (a === 'setQuality') this.post.setQuality(s.quality, this.mobile);
        this.marks.mesh.visible = s.clothMarks;
        this.guideVersion = -1;
        this.showSettings();
        break;
      }
      case 'back':
        this.rerenderMenu();
        break;
      case 'nextFrame':
        if (this.poolMatchOver) {
          this.startGame(this.mode, this.practice, this.vsAI);
          break;
        }
        this.hud.hideOverlay();
        this.rules.frameNumber++;
        this.newFrame();
        break;
      case 'menu':
        this.showMenu(false);
        break;
      case 'replay':
        if (this.state === 'replay') this.endReplay();
        else this.startReplay();
        break;
      case 'undo':
        this.undo();
        break;
      case 'arrange':
        if (this.state === 'arrange') this.finishArrange();
        else this.startArrange();
        break;
      case 'savePos':
        if (this.practice && this.started) this.hud.toast(t(savePosition(captureTable(this.mode, this.sim, this.rules)) ? 'pr.saved' : 'pr.none'));
        break;
      case 'loadPos': {
        const snap = this.practice ? loadPosition(this.mode) : null;
        if (!snap || !restoreTable(snap, this.sim, this.rules)) {
          this.hud.toast(t('pr.none'));
          break;
        }
        this.hud.hideOverlay();
        this.afterTableChange();
        this.hud.toast(t('pr.loaded'));
        break;
      }
    }
  }

  private pick(cx: number, cy: number): THREE.Vector3 | null {
    const r = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -this.spec.R);
    const out = new THREE.Vector3();
    return this.raycaster.ray.intersectPlane(plane, out) ? out : null;
  }

  private toScreen(x: number, y: number, z: number): { x: number; y: number } {
    const r = this.renderer.domElement.getBoundingClientRect();
    const v = new THREE.Vector3(x, y, z).project(this.camera);
    return { x: r.left + ((v.x + 1) / 2) * r.width, y: r.top + ((1 - v.y) / 2) * r.height };
  }

  /** Is the pointer on (or close to) the cue ball? */
  private onCueBall(cx: number, cy: number): boolean {
    const cb = this.sim.balls[0];
    const c = this.toScreen(cb.x, cb.y, cb.z);
    const edge = this.toScreen(cb.x, cb.y + this.spec.R, cb.z);
    const rPx = Math.abs(edge.y - c.y);
    return Math.hypot(cx - c.x, cy - c.y) < Math.max(42, rPx * 1.9);
  }

  /** Pull distance along the screen-space "backwards" direction of the aim → power 0..1. */
  private pullFromDrag(dx: number, dy: number): number {
    const cb = this.sim.balls[0];
    const d = this.dir;
    const a = this.toScreen(cb.x, cb.y, cb.z);
    const b = this.toScreen(cb.x + d.x * 0.3, cb.y, cb.z + d.z * 0.3);
    let ax = b.x - a.x;
    let ay = b.y - a.y;
    const al = Math.hypot(ax, ay);
    let px: number;
    if (al > 2) {
      ax /= al;
      ay /= al;
      px = -(dx * ax + dy * ay);
    } else px = dy;
    return THREE.MathUtils.clamp(px / PULL_PX, 0, 1);
  }

  // ------------------------------------------------------------------ controls
  private setYaw(y: number): void {
    this.yaw = Math.atan2(Math.sin(y), Math.cos(y));
    this.predDirty = true;
  }

  private setSpin(side: number, height: number): void {
    let x = THREE.MathUtils.clamp(side, -0.75, 0.75);
    let y = THREE.MathUtils.clamp(height, -0.75, 0.75);
    const l = Math.hypot(x, y);
    if (l > 0.75) {
      x *= 0.75 / l;
      y *= 0.75 / l;
    }
    this.spinSide = Math.round(x * 100) / 100;
    this.spinHeight = Math.round(y * 100) / 100;
    const tip = (2 * this.spec.tipRadius) / this.spec.R;
    const n = (v: number) => Math.abs(v / tip).toFixed(1);
    const parts: string[] = [];
    if (Math.abs(this.spinHeight) >= 0.01) parts.push(`${t(this.spinHeight > 0 ? 'spin.top' : 'spin.bottom')} ${n(this.spinHeight)}`);
    if (Math.abs(this.spinSide) >= 0.01) parts.push(`${t(this.spinSide > 0 ? 'spin.right' : 'spin.left')} ${n(this.spinSide)}`);
    this.hud.setSpin(this.spinSide, this.spinHeight, parts.length ? parts.join(' · ') : t('hud.centreBall'));
    this.predDirty = true;
  }

  /** Cue elevation chosen by the player (degrees; the table may force more). */
  private setElevation(deg: number): void {
    this.elevUser = THREE.MathUtils.clamp(Math.round(deg), 0, MAX_ELEV);
    this.predDirty = true;
  }

  /** Effective cue elevation (degrees): the player's choice, never below what the table forces. */
  private get elevation(): number {
    return Math.max(this.aiTurn ? 0 : this.elevUser, this.elevMin);
  }

  private get dir(): { x: number; z: number } {
    return { x: Math.cos(this.yaw), z: Math.sin(this.yaw) };
  }

  private strikeParams(power: number, yaw = this.yaw): StrikeParams {
    const user = this.aiTurn ? 0 : this.elevUser;
    return {
      dirX: Math.cos(yaw),
      dirZ: Math.sin(yaw),
      cueSpeed: cueSpeedFromPower(this.spec, power),
      side: this.spinSide,
      height: this.spinHeight,
      elevation: Math.max(user, this.minElevationFor(this.sim, yaw, this.spinHeight)) * DEG,
    };
  }

  /** Minimum cue elevation (degrees) to clear balls behind the cue ball and the rail. */
  private minElevationFor(sim: Simulator, yaw: number, height: number): number {
    const cb = sim.balls[0];
    const R = this.spec.R;
    const d = { x: Math.cos(yaw), z: Math.sin(yaw) };
    const tipH = R + height * R;
    let need = 0;
    const rc = (s: number) => this.spec.tipRadius + s * 0.0075;
    for (const b of sim.balls) {
      if (b.id === 0 || b.state !== 'table') continue;
      const rx = b.x - cb.x;
      const rz = b.z - cb.z;
      const along = -(rx * d.x + rz * d.z);
      if (along <= 0 || along > this.spec.cueLength) continue;
      const lat = Math.abs(rx * d.z - rz * d.x);
      const rr = R + rc(along);
      if (lat >= rr) continue;
      const top = R + Math.sqrt(rr * rr - lat * lat);
      need = Math.max(need, Math.atan2(top - tipH, Math.max(0.01, along - R)));
    }
    const { HL, HW } = sim.table;
    let tt = Infinity;
    if (d.x > 1e-6) tt = Math.min(tt, (cb.x + HL) / d.x);
    if (d.x < -1e-6) tt = Math.min(tt, (HL - cb.x) / -d.x);
    if (d.z > 1e-6) tt = Math.min(tt, (cb.z + HW) / d.z);
    if (d.z < -1e-6) tt = Math.min(tt, (HW - cb.z) / -d.z);
    if (tt < this.spec.cueLength) {
      const railTop = this.table.railTopY + rc(tt);
      need = Math.max(need, Math.atan2(railTop - tipH, Math.max(0.005, tt - R + 0.006)));
    }
    return need > 0 ? need / DEG + 0.3 : 0;
  }

  // ------------------------------------------------------------------ states
  private enterPlacing(): void {
    this.state = 'placing';
    this.canMoveCue = true;
    this.guide.hide();
    this.hud.setGuideTag(null);
    this.cue.group.visible = false;
    const cue = this.sim.balls[0];
    this.placeValid = this.rules.canPlaceCue(this.sim, cue.x, cue.z);
    if (this.placeValid) {
      this.sim.place(0, cue.x, cue.z);
    } else {
      const R = this.spec.R;
      const { HL } = this.sim.table;
      const zone = this.rules.ballInHandZone();
      const bx = zone === 'D' ? -HL + this.spec.baulkFromBottom - 0.08 : -HL / 2 - 0.05;
      for (let k = 0; k < 400; k++) {
        const z = ((k % 20) - 10) * 2.2 * R;
        const x = bx - Math.floor(k / 20) * 2.2 * R;
        if (this.rules.canPlaceCue(this.sim, x, z)) {
          this.sim.place(0, x, z);
          this.placeValid = true;
          break;
        }
      }
    }
  }

  private movePlacing(cx: number, cy: number): void {
    const p = this.pick(cx, cy);
    if (p) this.placeAt(p.x, p.z);
  }

  private placeAt(px: number, pz: number): void {
    const { HL, HW } = this.sim.table;
    const R = this.spec.R;
    let x = THREE.MathUtils.clamp(px, -HL + R, HL - R);
    let z = THREE.MathUtils.clamp(pz, -HW + R, HW - R);
    if (this.rules.ballInHandZone() === 'D') {
      const bx = -HL + this.spec.baulkFromBottom;
      const dR = this.spec.dRadius - 0.0005;
      if (x > bx) x = bx;
      const dx = x - bx;
      const l = Math.hypot(dx, z);
      if (l > dR) {
        x = bx + (dx / l) * dR;
        z = (z / l) * dR;
      }
    } else if (this.rules.ballInHandZone() === 'head') {
      x = Math.min(x, -HL / 2 - 0.0001);
    }
    this.placeValid = this.rules.canPlaceCue(this.sim, x, z);
    if (this.placeValid) this.sim.place(0, x, z);
  }

  private enterAim(): void {
    this.state = 'aim';
    this.cue.group.visible = true;
    this.cueFade = 1;
    this.power = 0;
    this.predDirty = true;
    this.predictor.reset();
    this.guideView = null;
    this.guideFocus = null;
    // aim at the nearest legal ball
    const cb = this.sim.balls[0];
    let best = -1;
    let bd = Infinity;
    for (const b of this.sim.balls) {
      if (b.id === 0 || b.state !== 'table' || !this.rules.isLegalFirst(b.id)) continue;
      const d = Math.hypot(b.x - cb.x, b.z - cb.z);
      if (d < bd) {
        bd = d;
        best = b.id;
      }
    }
    if (best >= 0) {
      const b = this.sim.balls[best];
      this.yaw = Math.atan2(b.z - cb.z, b.x - cb.x);
    }
  }

  /** Charge released: strike if there is any power, else stand back up. */
  private release(): void {
    if (this.state !== 'charge') return;
    if (this.power > 0.03) this.fire(this.power, false);
    else {
      this.state = 'aim';
      this.power = 0;
    }
  }

  /**
   * Strike: the cue thrusts from its drawn-back position to the ball (human: straight from the
   * pull; computer: a short visible draw first).
   */
  private fire(power: number, withPull: boolean, yaw = this.yaw): void {
    const params = this.strikeParams(power, yaw);
    if (this.rules instanceof SnookerRules && this.rules.phase === 'colour' && this.rules.nominated < 0)
      this.rules.nominated = this.rules.aimedColour(this.sim, params.dirX, params.dirZ);
    // Start the final, exact-power camera prediction during the backswing.
    // Until it arrives the camera uses the cue and the guide subjects.
    const cb = this.sim.balls[0];
    this.shotSubjects = [{ x: cb.x, z: cb.z }, ...(this.guideFocus?.pts ?? [])];
    this.predictor.reset();
    if (this.predictor.usingWorker) this.predictor.request(this.mode, this.sim, params);
    const pulled = 0.012 + power * PULL_M;
    this.stroke = withPull
      ? { t: 0, phase: 'pull', gap: 0.012, from: pulled, params, power }
      : { t: 0, phase: 'thrust', gap: pulled, from: pulled, params, power };
    this.canMoveCue = false;
    this.state = 'stroke';
    this.guide.hide();
    this.hud.setGuideTag(null);
    this.table.pocketMarkers.forEach((m) => ((m.material as THREE.MeshBasicMaterial).opacity = 0));
    this.hud.setPowerVisible(false);
  }

  private executeStrike(params: StrikeParams, power: number): void {
    if (this.practice || this.mode === 'snooker') this.previousStroke = captureTable(this.mode, this.sim, this.rules);
    if (this.practice) this.undoSnap = this.previousStroke;
    if (this.rules instanceof SnookerRules) {
      const rules = this.rules;
      const cue = this.sim.balls[0], diameter = this.spec.R * 2;
      this.fullBallAvailable = this.sim.balls.some(b => {
        if (b.state !== 'table' || !rules.on(b.id)) return false;
        const dx = b.x - cue.x, dz = b.z - cue.z, length = Math.hypot(dx,dz);
        return this.sim.balls.every(o => {
          if (!o.id || o.id === b.id || o.state !== 'table' || (rules.phase === 'red' && rules.on(o.id))) return true;
          const along = ((o.x-cue.x)*dx + (o.z-cue.z)*dz) / length;
          return along <= 0 || along >= length || Math.abs((o.x-cue.x)*dz - (o.z-cue.z)*dx) >= diameter*length;
        });
      });
      if (this.rules.mayReturn) this.rules.repeatedMisses = 0;
    }
    this.shotStartEvent = this.sim.events.length;
    this.recEvent = this.sim.events.length;
    const cb = this.sim.balls[0];
    this.strikeOrigin = { x: cb.x, z: cb.z };
    this.shot.begin(this.sim);
    this.rig.frameShot({ paths: new Map(), firstHit: null }, this.sim.table, this.spec.R, params.dirX, params.dirZ, this.shotSubjects);
    this.recorder.begin(this.sim.time, this.balls.snapshot(this.sim), params.dirX, params.dirZ);
    if (this.settings.clothMarks) this.marks.chalk(cb.x, cb.z, params.dirX, params.dirZ, power);
    const r = this.sim.strike(params, Math.random);
    this.audio.cueTip(params.cueSpeed, Math.hypot(params.side, params.height), r.miscue, this.strikeOrigin.x);
    this.rig.kick(power);
    this.haptic(20 + power * 50);
    if (r.miscue) this.hud.banner(t('b.miscue'), t('b.miscueSub'), 'foul', 2);
    this.state = 'running';
    this.slowBudget = this.settings.slowmo ? 1.1 : 0;
    this.timeScale = 1;
    this.slowFocus = null;
    this.guideView = null;
  }

  private haptic(ms: number): void {
    if (!this.settings.haptics) return;
    try {
      if (navigator.vibrate && matchMedia('(pointer: coarse)').matches) navigator.vibrate(Math.round(ms));
    } catch {
      /* ignore */
    }
  }

  private endShot(): void {
    this.resetAI();
    this.recorder.end();
    if (this.recorder.last) this.recorder.last.frame = this.rig.shotFrame;
    this.marks.settle();
    const events = this.sim.events.slice(this.shotStartEvent);
    const summary = summarise(events);
    const shooter = this.rules.player;
    const breakBefore = this.rules.currentBreak;
    const outcome = this.rules.evaluate(this.sim, summary);
    for (const id of outcome.respot) this.rules.respot(this.sim, id);
    this.rules.sync(this.sim);
    if (this.practice) this.rules.player = 0;
    this.setSpin(0, 0);
    this.elevUser = 0;
    const kind = outcome.foul ? 'foul' : outcome.pointsScored > 0 ? 'good' : 'info';
    this.hud.banner(outcome.message, outcome.detail, kind, 2.4);
    if (outcome.foul) {
      this.potStreak = 0;
      this.audio.foulTone();
    } else if (outcome.pointsScored > 0 && !outcome.frameOver) {
      this.potStreak++;
      this.audio.potChime(this.potStreak);
      if (this.potStreak >= 3) this.hud.streak(this.potStreak);
    }
    // snooker break milestones get the crowd going
    if (this.mode === 'snooker' && !outcome.foul && this.rules.player === shooter) {
      const now = this.rules.currentBreak;
      if (breakBefore < 100 && now >= 100) {
        this.hud.flair(t('fl.century'));
        this.audio.applause(1);
      } else if (breakBefore < 50 && now >= 50) {
        this.hud.flair(t('fl.fifty'));
        this.audio.applause(0.65);
      }
    }
    if (this.rules.player !== shooter || outcome.pointsScored <= 0) this.potStreak = 0;
    if (this.sim.events.length > 5000) this.sim.events = [];
    this.shotStartEvent = this.sim.events.length;
    if (outcome.frameOver) {
      this.finishFrame(outcome.winner);
      return;
    }
    if (this.sim.balls[0].state !== 'table' || outcome.ballInHand !== 'none') {
      this.enterPlacing();
    } else {
      this.enterAim();
    }
  }

  private get poolMatchOver(): boolean {
    return this.mode !== 'snooker' && Math.max(...this.rules.frames) >= 5;
  }

  private finishFrame(w: number): void {
    this.state = 'frameover';
    this.potStreak = 0;
    const lost = this.vsAI && w === 1;
    setTimeout(() => {
      const snooker = this.mode === 'snooker';
      if (!lost) {
        this.audio.fanfare();
        this.audio.applause(0.85);
      } else this.audio.whoosh();
      this.lastVictory = {
        title: t(this.poolMatchOver ? 'over.matchWin' : 'over.wins', { p: this.rules.nameOf(w) }),
        eyebrow: t(lost ? 'v.lost' : 'v.won'),
        lost,
        names: [this.rules.nameOf(0), this.rules.nameOf(1)],
        winner: w,
        big: snooker ? [this.rules.scores[0], this.rules.scores[1]] : [this.rules.frames[0], this.rules.frames[1]],
        bigLabel: t(snooker ? 'v.frameScore' : 'v.match'),
        stats: snooker
          ? [
              [t('v.match'), `${this.rules.frames[0]} – ${this.rules.frames[1]}`],
              [t('v.high'), `${Math.max(this.rules.highBreak[0], this.rules.highBreak[1])}`],
            ]
          : [[t('v.rack'), String(this.rules.frameNumber)]],
        next: t(this.poolMatchOver ? 'over.nextMatch' : snooker ? 'over.next' : 'over.nextRack'),
        menu: t('over.menu'),
        replay: this.recorder.last ? t('over.replay') : undefined,
      };
      if (this.state === 'frameover') this.hud.victory(this.lastVictory);
    }, 1100);
  }

  // ------------------------------------------------------------------ replay
  private startReplay(): void {
    const rec = this.recorder.last;
    const can = this.state === 'aim' || this.state === 'placing' || this.state === 'frameover';
    if (!rec || !can || this.aiTask) return;
    this.replayFrom = this.state;
    if (this.state === 'frameover') this.hud.hideOverlay();
    this.replay = new ReplayPlayer(rec);
    this.replayHold = 0;
    this.rig.shotFrame = rec.frame;
    const cb = rec.frames[0];
    this.rig.beginReplay({ x: cb[0], z: cb[2] });
    this.state = 'replay';
    this.cue.group.visible = false;
    this.guide.hide();
    this.hud.setGuideTag(null);
    this.table.pocketMarkers.forEach((m) => ((m.material as THREE.MeshBasicMaterial).opacity = 0));
    this.hud.setReplay(0);
  }

  private stepReplay(dt: number): void {
    const p = this.replay!;
    const { snap, events } = p.step(dt);
    this.balls.applySnapshot(snap);
    for (const e of events) {
      if (e.type === 'ball') this.audio.ballClick(e.speed, e.x);
      else if (e.type === 'cushion') this.audio.cushion(e.speed, e.x);
      else if (e.type === 'strike') this.audio.cueTip(e.speed / 1.2, 0, false, snap[0]);
      else if (e.type === 'pocket') {
        const pk = this.sim.table.pockets[e.pocket];
        this.audio.pocket(e.speed, this.mode !== 'nineball', pk.x);
        if (e.id !== 0) this.potFX.pot(pk.x, pk.z, pk.r, 0.6);
      }
    }
    this.hud.setReplay(p.progress);
    if (p.done) {
      // hold the final position for a moment before handing back
      this.replayHold += dt;
      if (this.replayHold > 0.8) this.endReplay();
    }
  }

  private endReplay(): void {
    if (this.state !== 'replay') return;
    this.replay = null;
    this.hud.setReplay(null);
    this.balls.sync(this.sim);
    this.state = this.replayFrom;
    if (this.state === 'aim') {
      this.cue.group.visible = true;
      this.predDirty = true;
      this.guideVersion = -1;
    }
    if (this.state === 'frameover' && this.lastVictory) this.hud.victory({ ...this.lastVictory, quiet: true });
  }

  // ------------------------------------------------------------------ practice tools
  private undo(): void {
    if (!this.practice || !(this.state === 'aim' || this.state === 'placing') || !this.undoSnap) {
      this.hud.toast(t('pr.noUndo'));
      return;
    }
    restoreTable(this.undoSnap, this.sim, this.rules);
    this.undoSnap = null;
    this.afterTableChange();
    this.hud.toast(t('pr.undone'));
  }

  /** The table was rearranged (undo, load, free placement): back to aiming from the new position. */
  private afterTableChange(): void {
    this.canMoveCue = false;
    this.rules.player = 0;
    this.previousStroke = null;
    this.balls.sync(this.sim);
    this.resetAI();
    if (this.sim.balls[0].state !== 'table') {
      this.enterPlacing();
    } else this.enterAim();
  }

  private startArrange(): void {
    if (!this.practice || !(this.state === 'aim' || this.state === 'placing')) return;
    this.undoSnap = captureTable(this.mode, this.sim, this.rules);
    this.state = 'arrange';
    this.cue.group.visible = false;
    this.guide.hide();
    this.hud.setGuideTag(null);
    this.table.pocketMarkers.forEach((m) => ((m.material as THREE.MeshBasicMaterial).opacity = 0));
    this.hud.banner(t('pr.arrange'), t('pr.arrangeSub'), 'info', 3);
  }

  private finishArrange(): void {
    if (this.state !== 'arrange') return;
    this.dragBall = -1;
    this.rules.sync(this.sim);
    this.afterTableChange();
  }

  /** The ball on the table under the pointer (−1 if none). */
  private ballAt(cx: number, cy: number): number {
    const p = this.pick(cx, cy);
    if (!p) return -1;
    let best = -1;
    let bd = this.spec.R * 2.2;
    for (const b of this.sim.balls) {
      if (b.state !== 'table') continue;
      const d = Math.hypot(b.x - p.x, b.z - p.z);
      if (d < bd) {
        bd = d;
        best = b.id;
      }
    }
    return best;
  }

  private moveArranged(cx: number, cy: number): void {
    const p = this.pick(cx, cy);
    if (!p) return;
    const { HL, HW } = this.sim.table;
    const R = this.spec.R;
    const x = THREE.MathUtils.clamp(p.x, -HL + R, HL - R);
    const z = THREE.MathUtils.clamp(p.z, -HW + R, HW - R);
    if (this.sim.isFree(x, z, this.dragBall)) this.sim.place(this.dragBall, x, z);
  }

  // ------------------------------------------------------------------ aim guide
  /** Ask for a fresh prediction when the aim changed; draw the guide when one lands. */
  private updateGuide(): void {
    const level = this.settings.guideLevel;
    if (level === 'off' || this.state === 'opening') {
      this.table.pocketMarkers.forEach((m) => ((m.material as THREE.MeshBasicMaterial).opacity = 0));
      this.guide.hide();
      this.hud.setGuideTag(null);
      this.guideFocus = this.guideView = null;
      return;
    }
    const now = performance.now();
    if (this.predDirty && now - this.predTime > 30) {
      const power = this.state === 'charge' ? Math.max(this.power, 0.05) : 0.45;
      this.predictor.request(this.mode, this.sim, this.strikeParams(power), 8);
      this.predTime = now;
      this.predDirty = false;
    }
    const pred = this.predictor.latest;
    if (pred && this.predictor.version !== this.guideVersion) {
      this.guideVersion = this.predictor.version;
      const view = buildGuide(this.sim, this.rules, pred, level);
      if (level === 'full' && view.tag) {
        const result = this.sim.clone();
        for (const [id, b] of pred.final) {
          result.balls[id].x = b.x;
          result.balls[id].z = b.z;
          result.balls[id].state = b.state === 'table' ? 'table' : 'pocketed';
        }
        const rules = this.cloneRules();
        if (rules instanceof SnookerRules && rules.phase === 'colour' && rules.nominated < 0)
          rules.nominated = rules.aimedColour(this.sim, Math.cos(this.yaw), Math.sin(this.yaw));
        const pushing = rules instanceof NineBallRules && rules.pushing;
        const outcome = rules.evaluate(result, summarise(pred.events));
        if (outcome.foul) {
          view.tag = { ...view.tag, kind: 'foul', text: outcome.detail || outcome.message };
          for (const marker of view.pockets) marker[1] = 0xff5a4f;
          for (const line of view.lines) if (line.color === 0x5cf2a0) line.color = 0xff5a4f;
        } else if (pushing || view.tag.kind === 'foul') {
          view.tag = { ...view.tag, kind: 'info', text: pushing ? t('n.push') : outcome.message };
        }
      }
      this.guideView = view;
      this.guideFocus = view.focus;
      this.table.pocketMarkers.forEach((m) => ((m.material as THREE.MeshBasicMaterial).opacity = 0));
      const R = this.spec.R;
      if (view.ghost) this.guide.setGhost(true, view.ghost.x, R, view.ghost.z, view.ghost.color);
      else this.guide.setGhost(false);
      if (view.contact) this.guide.setContact(true, view.contact.x, R, view.contact.z, view.contact.color);
      else this.guide.setContact(false);
      for (const [id, color] of view.pockets) {
        const mat = this.table.pocketMarkers[id]?.material as THREE.MeshBasicMaterial | undefined;
        if (!mat) continue;
        mat.color.setHex(color);
        mat.opacity = 0.9;
      }
      this.guide.setMarkers(view.markers);
      this.guide.setLines(view.lines);
    }
    // the tag follows the camera every frame
    const tag = this.guideView?.tag;
    if (tag) {
      const sp = this.toScreen(tag.x, this.spec.R * 2, tag.z);
      this.hud.setGuideTag({ x: sp.x, y: sp.y, text: tag.text, kind: tag.kind });
    } else this.hud.setGuideTag(null);
  }

  // ------------------------------------------------------------------ loop
  private frame(): void {
    const now = performance.now();
    const elapsed = (now - this.lastFrame) / 1000;
    const dt = Math.min(0.05, elapsed);
    this.lastFrame = now;
    this.hud.tick(dt);
    this.potFX.update(dt);
    if (this.state === 'opening' && !document.hidden) {
      this.openingElapsed += Math.min(elapsed, 0.2);
      if (this.openingElapsed >= 3.2) this.finishOpening();
    }
    if (this.aiTurn) this.tickAI(dt);

    if (this.state === 'opening' || this.state === 'aim' || this.state === 'charge') {
      if (this.state === 'charge' && this.chargeKey) {
        this.chargeT += dt;
        this.power = Math.min(1, this.chargeT / 1.6);
        this.predDirty = true;
      }
      const newMin = this.minElevationFor(this.sim, this.yaw, this.spinHeight);
      if (Math.abs(newMin - this.elevMin) > 0.01) {
        this.elevMin = newMin;
        this.predDirty = true;
      }
      if (!this.aiTask) this.updateGuide();
      else this.hud.setGuideTag(null);
      const cb = this.sim.balls[0];
      const d = this.dir;
      const gap = this.state === 'charge' ? 0.012 + this.power * PULL_M : 0.014 + Math.sin(now / 480) * 0.003;
      this.cue.pose(new THREE.Vector3(cb.x, cb.y, cb.z), this.spec.R, d.x, d.z, this.spinSide, this.spinHeight, this.elevation * DEG, gap);
      this.cue.group.visible = this.state !== 'opening' || this.openingElapsed > 2.1;
      this.hud.setPowerVisible(this.state === 'charge');
      if (this.state === 'charge') this.hud.setPower(this.power, cueSpeedFromPower(this.spec, this.power));
      const e = this.elevation;
      this.hud.setElevation(this.aiTurn ? 0 : this.elevUser, this.elevMin, t(e < 12 ? 'hud.elevFlat' : e >= 35 && Math.abs(this.spinSide) >= 0.12 ? 'hud.masse' : 'hud.raised'));
    } else if (this.state === 'stroke' && this.stroke) {
      this.hud.setGuideTag(null);
      this.updateStroke(dt);
    } else if (this.state === 'running') {
      let roll = 0;
      for (const b of this.sim.balls) if (b.state === 'table' && b.moving) roll += b.speed;
      this.audio.setRoll(roll * this.timeScale);
      if (this.predictor.latest && this.stroke) {
        const { dirX, dirZ } = this.stroke.params;
        this.rig.frameShot(this.predictor.latest, this.sim.table, this.spec.R, dirX, dirZ, this.shotSubjects);
        this.predictor.reset();
      }
      const before = this.sim.events.length;
      this.updateSlowmo(dt);
      this.sim.advance(dt * this.timeScale);
      this.handleEvents(before, dt);
      this.recordFrame();
      if (this.cueFade > 0) {
        this.cueFade -= dt * 2.4;
        this.cue.group.visible = this.cueFade > 0;
      }
      if (this.sim.settled) {
        this.audio.setRoll(0);
        this.balls.sync(this.sim);
        this.endShot();
      }
    } else if (this.state === 'replay' && this.replay) {
      this.stepReplay(dt);
    }
    if (this.state !== 'replay') this.balls.sync(this.sim);
    this.marks.update();
    const cueMat = this.balls.meshes[0].material as THREE.MeshPhysicalMaterial;
    cueMat.emissive.setHex(this.state === 'placing' && !this.placeValid ? 0x550000 : 0);

    this.hud.setScore({
      names: [this.rules.nameOf(0), this.rules.nameOf(1)],
      scores: this.rules.scores,
      frames: this.rules.frames,
      player: this.rules.player,
      target: this.rules.targetLabel(),
      targetColors: this.rules.targetColors(),
      breakPts: this.rules.currentBreak,
      status: this.rules.statusLine(this.sim),
      showScores: this.mode === 'snooker',
      sub: this.mode === 'eightball' ? [(this.rules as EightBallRules).groupText(0), (this.rules as EightBallRules).groupText(1)] : undefined,
    });
    this.hud.setMode(
      t(this.mode === 'snooker' ? 'menu.snookerTitle' : this.mode === 'eightball' ? 'menu.eightball' : 'menu.nineballTitle'),
      `${t(this.mode === 'snooker' ? 'b.frame' : 'b.rack', { n: this.rules.frameNumber })} · ${t(this.practice ? 'practice' : this.vsAI ? 'menu.vsAI' : 'menu.twoP')}`,
    );
    const zone = this.rules.ballInHandZone();
    this.hud.setRuleOptions(this.ruleOptions(), t(zone === 'head' ? 'rules.headHand' : zone === 'D' ? 's.inHandD' : 'hud.bih'));
    this.hud.setFlags({
      muted: this.audio.muted,
      opening: this.state === 'opening',
      placeBreak: this.canMoveCue && this.humanCanAim,
      top: this.topView,
      ballInHand: this.state === 'placing' && !this.aiTurn,
      running: this.state === 'running' || this.state === 'stroke',
      replay: !!this.recorder.last && (this.state === 'aim' || this.state === 'placing' || this.state === 'replay') && !this.aiTask,
      practice: this.practice && this.started,
      arranging: this.state === 'arrange',
      canUndo: !!this.undoSnap && (this.state === 'aim' || this.state === 'placing'),
    });

    const cb = this.sim.balls[0];
    const movingTarget = this.sim.balls[this.shot.firstHit];
    const tilt = this.rig.update(dt, {
      state: this.state,
      topView: this.topView,
      overlayVisible: this.hud.overlayVisible,
      R: this.spec.R,
      cue: { x: cb.x, y: cb.y, z: cb.z, onTable: cb.state === 'table' },
      yaw: this.yaw,
      pitch: this.camPitch,
      dist: this.camDist,
      distRange: this.camDistRange(),
      elevMin: this.elevation * DEG,
      tableOuter: { x: this.table.outerX, z: this.table.outerZ },
      displayBounds: this.arena.displayBounds,
      openingProgress: THREE.MathUtils.smootherstep(this.openingElapsed, 0.85, 3.2),
      placeX: this.mode === 'snooker' ? -this.sim.table.HL + this.spec.baulkFromBottom : -this.sim.table.HL / 2,
      slowFocus: this.slowFocus,
      guideFocus: this.guideFocus,
      movingTarget: movingTarget?.state === 'table' ? movingTarget : undefined,
      replay: this.replay ? { t: this.replay.progress, focus: this.replay.focus() } : undefined,
    });
    this.post.setTiltShift(tilt);
    // The light and cabinet are fixed. Camera motion alone never invalidates the shadow map.
    const shadowMoving = ['running', 'stroke', 'charge', 'placing', 'arrange', 'replay'].includes(this.state);
    if (this.state !== this.shadowState || (now - this.shadowTime >= 32 &&
        (shadowMoving || this.yaw !== this.shadowYaw || this.spinSide !== this.shadowSide ||
         this.elevation !== this.shadowElevation || this.spinHeight !== this.shadowHeight))) {
      this.renderer.shadowMap.needsUpdate = true;
      this.shadowState = this.state;
      this.shadowTime = now;
      this.shadowYaw = this.yaw;
      this.shadowSide = this.spinSide;
      this.shadowHeight = this.spinHeight;
      this.shadowElevation = this.elevation;
    }
    this.post.render();
  }

  /** Running shot: record the frame for the replay and wear the cloth. */
  private recordFrame(): void {
    const evs = this.sim.events;
    this.recorder.add(this.sim.time, this.balls.snapshot(this.sim), evs.slice(this.recEvent));
    this.recEvent = evs.length;
    if (!this.settings.clothMarks) return;
    const R = this.spec.R;
    this.marks.track(
      this.sim.balls.map((b) => ({
        id: b.id,
        x: b.x,
        z: b.z,
        moving: b.moving && b.y <= R + 1e-4,
        onTable: b.state === 'table',
        skid: Math.min(1, Math.hypot(b.vx + R * b.wz, b.vz - R * b.wx) / 1.5),
      })),
    );
  }

  private updateStroke(dt: number): void {
    const s = this.stroke!;
    const cb = this.sim.balls[0];
    const p = s.params;
    s.t += dt;
    if (s.phase === 'pull') {
      const k = Math.min(1, s.t / 0.55);
      s.gap = 0.012 + (s.from - 0.012) * (1 - Math.pow(1 - k, 3));
      if (s.t > 0.75) {
        s.phase = 'thrust';
        s.t = 0;
      }
    } else if (s.phase === 'thrust') {
      // accelerate through the ball
      const k = Math.min(1, s.t / THRUST);
      s.gap = s.from * (1 - k * k);
      if (k >= 1) {
        s.gap = 0;
        s.phase = 'follow';
        s.t = 0;
        this.executeStrike(p, s.power);
        this.cueFade = 1;
        return;
      }
    }
    this.cue.pose(new THREE.Vector3(cb.x, cb.y, cb.z), this.spec.R, p.dirX, p.dirZ, p.side, p.height, p.elevation, s.gap);
  }

  /** Big gold call-out for a special pot: bank, combination, long pot, two in one, jump. */
  private potFlair(id: number, pocket: number): void {
    const pk = this.sim.table.pockets[pocket];
    const kind = this.shot.pot(this.sim, id, pocket);
    const flair = kind ? t(`fl.${kind}`, { n: this.shot.pots }) : this.shot.clearedBeforeContact && this.shot.firstHit === id ? t('fl.jump') : '';
    const strength = flair ? 1 : 0.45;
    const r = this.rules;
    const legal = this.shot.firstHit >= 0 && r.isLegalFirst(this.shot.firstHit) &&
      !(r instanceof EightBallRules && id === 8 && (r.breakShot || !r.isLegalFirst(8))) &&
      !(r instanceof NineBallRules && r.pushing);
    this.potFX.pot(pk.x, pk.z, pk.r, strength, legal ? 0xffe0a0 : 0xff8a7a);
    if (flair && legal) {
      this.hud.flair(flair);
      this.audio.sparkle();
      setTimeout(() => this.audio.applause(0.3), 350);
    }
  }

  private handleEvents(from: number, dt: number): void {
    const evs = this.sim.events;
    for (let i = from; i < evs.length; i++) {
      const e = evs[i];
      this.shot.note(e);
      if (e.type === 'ball') {
        this.audio.ballClick(e.speed, e.x);
      } else if (e.type === 'cushion') {
        this.audio.cushion(e.speed, e.x);
      } else if (e.type === 'pocket') {
        const pk = this.sim.table.pockets[e.pocket];
        this.audio.pocket(e.speed, this.mode !== 'nineball', pk.x);
        if (e.id !== 0) {
          this.haptic(18);
          this.potFlair(e.id, e.pocket);
          const info = this.rules.balls.find((b) => b.id === e.id);
          const sp = this.toScreen(pk.x, this.spec.R * 2, pk.z);
          if (info) this.hud.potPop(sp.x, sp.y, info.color, info.number ?? null, '', !!info.stripe);
        } else {
          const sp = this.toScreen(pk.x, this.spec.R * 2, pk.z);
          this.hud.potPop(sp.x, sp.y, '#f3efe4', null, '', false, true);
        }
      }
    }
    // follow-through of the cue after contact
    if (this.stroke && this.stroke.phase === 'follow') {
      const s = this.stroke;
      s.t += dt;
      const p = s.params;
      const follow = Math.min(0.06 + s.power * 0.06, s.t * p.cueSpeed * 0.6);
      const R = this.spec.R;
      const st = this.strikeOrigin;
      this.cue.pose(new THREE.Vector3(st.x, R, st.z), R, p.dirX, p.dirZ, p.side, p.height, p.elevation, -follow);
    }
  }

  private updateSlowmo(dt: number): void {
    let want = false;
    if (this.slowBudget > 0) {
      const R = this.spec.R;
      for (const b of this.sim.balls) {
        if (b.id === 0 || b.state !== 'table' || !b.moving || b.speed < 0.08) continue;
        for (const pk of this.sim.table.pockets) {
          const dx = pk.x - b.x;
          const dz = pk.z - b.z;
          const d = Math.hypot(dx, dz);
          if (d < pk.r + 3 * R && (dx * b.vx + dz * b.vz) / (d * b.speed) > 0.75) {
            want = true;
            this.slowFocus = { x: pk.x, z: pk.z };
          }
        }
      }
    }
    if (want) this.slowBudget -= dt;
    else if (this.timeScale > 0.95) this.slowFocus = null;
    this.timeScale += ((want ? 0.3 : 1) - this.timeScale) * (1 - Math.exp(-dt * (want ? 14 : 5)));
  }

  // ------------------------------------------------------------------ computer opponent
  private tickAI(dt: number): void {
    if (this.state === 'stroke') return;
    if (!this.aiTask && !this.aiPlan) {
      const placing = this.state === 'placing';
      this.aiTask = this.ai.think({
        sim: this.sim,
        rules: this.rules,
        spec: this.spec,
        placing,
        breakShot: this.poolBreak,
        canPlace: (sim, x, z) => this.rules.canPlaceCue(sim, x, z),
        minElev: (sim, yaw, h) => this.minElevationFor(sim, yaw, h),
        cloneRules: () => this.cloneRules(),
      });
      this.hud.setAIBadge(t(placing ? 'ai.place' : 'ai.thinking'));
      this.guide.hide();
      this.hud.setGuideTag(null);
      return;
    }
    if (this.aiTask) {
      const t0 = performance.now();
      let res = this.aiTask.next();
      while (!res.done && performance.now() - t0 < 4) res = this.aiTask.next();
      if (!res.done) return;
      const plan = res.value;
      this.aiTask = null;
      this.aiPlan = plan;
      if (plan.place) this.sim.place(0, plan.place.x, plan.place.z);
      if (this.state === 'placing') this.enterAim();
      if (this.rules instanceof SnookerRules && this.rules.phase === 'colour' && plan.target >= 16)
        this.rules.nominated = plan.target;
      this.setSpin(plan.side, plan.height);
      this.aiYaw0 = this.yaw;
      this.aiT = 0;
      this.hud.setAIBadge(
        plan.kind === 'pot'
          ? t('ai.pot', { b: ballName(this.rules.balls[plan.target]), p: t(`pocket.${plan.pocket}`) })
          : t(plan.kind === 'break' ? 'ai.break' : 'ai.safety'),
      );
      return;
    }
    if (this.aiPlan && this.state === 'aim') {
      const plan = this.aiPlan;
      this.aiT += dt;
      const k = Math.min(1, this.aiT / 0.9);
      const e = k * k * (3 - 2 * k);
      let dy = plan.yaw - this.aiYaw0;
      dy = Math.atan2(Math.sin(dy), Math.cos(dy));
      this.setYaw(this.aiYaw0 + dy * e);
      if (this.aiT > 1.4) {
        const exec = this.ai.perturb(plan);
        this.aiPlan = null;
        this.fire(exec.power, true, exec.yaw);
      }
    }
  }

  // ------------------------------------------------------------------ camera
  /** QA: pin the camera (pass null to release). */
  debugCamera(pos: number[] | null, target?: number[]): void {
    this.rig.pin(pos, target);
  }

  private resize(): void {
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.post.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.fov = w / h < 1 ? 55 : 40;
    this.camera.updateProjectionMatrix();
    this.rig.syncProjection();
    const pr = this.renderer.getPixelRatio();
    this.guide?.setResolution(w * pr, h * pr);
  }

  // ------------------------------------------------------------------ QA hooks
  debugState(): Record<string, unknown> {
    return {
      mode: this.mode,
      state: this.state,
      yaw: this.yaw,
      power: this.power,
      elev: this.elevation,
      balls: this.sim.balls.map((b) => ({ id: b.id, x: +b.x.toFixed(4), y: +b.y.toFixed(4), z: +b.z.toFixed(4), s: b.state })),
      scores: this.rules.scores,
      player: this.rules.player,
      target: this.rules.targetLabel(),
      vsAI: this.vsAI,
      ai: this.aiTask ? 'thinking' : this.aiPlan ? 'aiming' : null,
      worker: this.predictor.usingWorker,
    };
  }

  debugAim(yawDeg: number, power: number, elevDeg?: number): void {
    this.setYaw(yawDeg * DEG);
    this.power = power;
    if (elevDeg !== undefined) this.setElevation(elevDeg);
  }

  debugShoot(): void {
    if (this.state === 'placing') this.enterAim();
    if (this.state === 'aim') this.fire(this.power || 0.5, false);
  }

  /** QA: screen position of the cue ball (for driving the pull gesture). */
  debugCueScreen(): { x: number; y: number } {
    const cb = this.sim.balls[0];
    return this.toScreen(cb.x, cb.y, cb.z);
  }
}
