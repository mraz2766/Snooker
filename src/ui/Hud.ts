import { t } from '../i18n';

export type HudAction =
  | 'top'
  | 'mute'
  | 'pause'
  | 'resume'
  | 'center'
  | 'menu'
  | 'nextFrame'
  | 'startSnooker'
  | 'startSnookerAI'
  | 'startPractice'
  | 'startNineball'
  | 'startNineballAI'
  | 'startEightball'
  | 'startEightballAI'
  | 'aiLevel'
  | 'lang'
  | 'settings'
  | 'placeBreak'
  | 'setGuide'
  | 'setMarks'
  | 'setSlowmo'
  | 'setHaptics'
  | 'setQuality'
  | 'back'
  | 'replay'
  | 'undo'
  | 'arrange'
  | 'savePos'
  | 'loadPos'
  | 'startEightballSolo'
  | 'startNineballSolo';

export interface HudCallbacks {
  action(a: HudAction): void;
  rule(choice: string): void;
  spin(side: number, height: number): void;
  /** cue elevation chosen on the HUD (degrees) */
  elev(deg: number): void;
}

/** Highest cue elevation the HUD offers (degrees). */
export const MAX_ELEV = 80;

export interface ScoreView {
  names: [string, string];
  scores: [number, number];
  frames: [number, number];
  player: number;
  target: string;
  targetColors: string[];
  breakPts: number;
  status: string;
  showScores: boolean;
  /** extra line under each name (8-ball group) */
  sub?: [string, string];
}

const $ = <T extends HTMLElement>(root: HTMLElement, sel: string) => root.querySelector(sel) as T;

/**
 * Minimal DOM HUD: a slim scoreboard, the spin ball, a power gauge that appears only while the cue
 * is drawn back, three icon buttons, banners and the menu overlay.
 */
export class Hud {
  readonly root: HTMLElement;
  private cb: HudCallbacks;
  private spinCanvas: HTMLCanvasElement;
  private spin = { x: 0, y: 0 };
  private miscueLimit = 0.55;
  private bannerTimer = 0;
  private toastTimer = 0;
  private lastScore = '';
  private prevScores: number[] = [];
  private bannerKind = 'info';
  private overlayTimer = 0;
  private overlayOpen = false;
  private confettiStop: (() => void) | null = null;

  constructor(parent: HTMLElement, cb: HudCallbacks) {
    this.cb = cb;
    const root = document.createElement('div');
    root.id = 'hud';
    root.innerHTML = `
      <div id="modechip"><div class="mt"></div><div class="ms"></div></div>
      <div id="scoreboard">
        <div class="pl" data-p="0"><div class="pname"></div><div class="psub"></div><div class="pscore"></div></div>
        <div class="mid">
          <div class="on"><span class="chips"></span><span class="ontext"></span></div>
          <div class="status"></div>
        </div>
        <div class="pl" data-p="1"><div class="pname"></div><div class="psub"></div><div class="pscore"></div></div>
      </div>
      <div id="side-buttons">
        <button data-a="top" data-it="hud.topBtn"><svg viewBox="0 0 24 24"><rect x="3" y="6" width="18" height="12" rx="2"/><circle cx="3.5" cy="6.5" r="1.6"/><circle cx="20.5" cy="6.5" r="1.6"/><circle cx="3.5" cy="17.5" r="1.6"/><circle cx="20.5" cy="17.5" r="1.6"/></svg></button>
        <button data-a="mute" data-it="btn.mute"><svg viewBox="0 0 24 24"><path d="M4 9h4l5-4v14l-5-4H4z"/><path class="wave" d="M16 8.5a5 5 0 0 1 0 7M18.5 6a8.5 8.5 0 0 1 0 12"/></svg></button>
        <button data-a="replay" data-it="btn.replay" class="dim"><svg viewBox="0 0 24 24"><path d="M4 12a8 8 0 1 0 2.4-5.7"/><path d="M4 4v4.5h4.5"/><path class="fill" d="M10 9l5 3-5 3z"/></svg></button>
        <button data-a="undo" data-it="btn.undo" class="prac"><svg viewBox="0 0 24 24"><path d="M9 7L4 12l5 5"/><path d="M4 12h10a6 6 0 0 1 0 12"/></svg></button>
        <button data-a="arrange" data-it="btn.arrange" class="prac"><svg viewBox="0 0 24 24"><circle cx="8" cy="9" r="3"/><circle cx="16" cy="15" r="3"/><path d="M12 3v4M12 17v4M3 12h4M17 12h4"/></svg></button>
        <button data-a="pause" data-it="btn.pause"><svg viewBox="0 0 24 24"><path d="M5 7h14M5 12h14M5 17h14"/></svg></button>
      </div>
      <div id="spinbox">
        <canvas width="200" height="200"></canvas>
        <div class="spininfo"><span data-i="hud.cueTip"></span><b class="spinlbl"></b><em data-i="hud.spinHint"></em></div>
        <div id="elev"><div class="etrack"><i class="emin"></i><i class="efill"></i><b class="eknob"></b></div><span class="elbl"></span></div>
      </div>
      <div id="power" class="hidden"><span class="plbl" data-i="hud.power"></span><div class="pbar"><div class="pfill"></div></div><div class="pval"></div></div>
      <div id="hint" data-i="hud.hint2"></div>
      <button id="move-break" class="hidden" data-i="hud.placeBreak"></button>
      <select id="rule-options" class="hidden"></select>
      <div id="stack">
        <div id="bih" class="hidden" data-i="hud.bih"></div>
        <div id="ai-badge" class="hidden"></div>
        <div id="streak" class="hidden"><b></b><span></span></div>
      </div>
      <div id="gtag" class="hidden"><i></i><span></span></div>
      <div id="replaytag" class="hidden"><b></b><span data-i="replay.label"></span><em data-i="replay.skip"></em></div>
      <div id="toast" class="hidden"></div>
      <div id="pops"></div>
      <div id="flair" class="hidden"><span></span></div>
      <div id="banner" class="hidden"><div class="bmain"></div><div class="bsub"></div></div>
      <div id="overlay" class="hidden"></div>
    `;
    parent.appendChild(root);
    this.root = root;
    const choices = $<HTMLSelectElement>(root, '#rule-options');
    choices.addEventListener('change', () => {
      this.cb.rule(choices.value);
      choices.selectedIndex = 0;
      choices.blur();
    });
    const moveBreak = $<HTMLButtonElement>(root, '#move-break');
    moveBreak.addEventListener('click', () => {
      moveBreak.blur();
      this.cb.action('placeBreak');
    });
    root.querySelectorAll<HTMLButtonElement>('#side-buttons button[data-a]').forEach((b) => {
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        this.cb.action(b.dataset.a as HudAction);
        b.blur();
      });
    });
    // spin ball: drag the dot; double-click centres it
    this.spinCanvas = $(root, '#spinbox canvas');
    const onSpin = (e: PointerEvent) => {
      const r = this.spinCanvas.getBoundingClientRect();
      let x = (((e.clientX - r.left) / r.width) * 2 - 1) / 0.86;
      let y = -(((e.clientY - r.top) / r.height) * 2 - 1) / 0.86;
      const l = Math.hypot(x, y);
      if (l > 0.75) {
        x *= 0.75 / l;
        y *= 0.75 / l;
      }
      this.cb.spin(Math.round(x * 100) / 100, Math.round(y * 100) / 100);
    };
    this.spinCanvas.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      this.spinCanvas.setPointerCapture(e.pointerId);
      onSpin(e);
    });
    this.spinCanvas.addEventListener('pointermove', (e) => {
      if (this.spinCanvas.hasPointerCapture(e.pointerId)) onSpin(e);
    });
    this.spinCanvas.addEventListener('dblclick', () => this.cb.action('center'));
    // cue elevation: drag along the track (bottom = level, top = steep massé)
    const track = $(root, '#elev .etrack');
    const onElev = (e: PointerEvent) => {
      const r = track.getBoundingClientRect();
      const k = Math.max(0, Math.min(1, 1 - (e.clientY - r.top) / r.height));
      this.cb.elev(Math.round(k * MAX_ELEV));
    };
    track.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      track.setPointerCapture(e.pointerId);
      onElev(e);
    });
    track.addEventListener('pointermove', (e) => {
      if (track.hasPointerCapture(e.pointerId)) onElev(e);
    });
    track.addEventListener('dblclick', () => this.cb.elev(0));
    root.querySelectorAll<HTMLElement>('#spinbox, #side-buttons, #overlay').forEach((el) => {
      el.addEventListener('pointerdown', (e) => e.stopPropagation());
      el.addEventListener('wheel', (e) => e.stopPropagation());
    });
    this.drawSpin();
    this.relabel();
  }

  /** Re-apply all static labels in the current language. */
  relabel(): void {
    this.root.querySelectorAll<HTMLElement>('[data-i]').forEach((el) => (el.innerHTML = t(el.dataset.i!)));
    this.root.querySelectorAll<HTMLElement>('[data-it]').forEach((el) => (el.title = t(el.dataset.it!)));
    this.lastScore = '';
  }

  /** Top-left chip: game mode and frame / rack number. */
  private lastMode = '';
  setMode(title: string, sub: string): void {
    if (this.lastMode === title + sub) return;
    this.lastMode = title + sub;
    $(this.root, '#modechip .mt').textContent = title;
    $(this.root, '#modechip .ms').textContent = sub;
  }

  setMiscueLimit(v: number): void {
    this.miscueLimit = v;
    this.drawSpin();
  }

  setSpin(side: number, height: number, label: string): void {
    this.spin.x = side;
    this.spin.y = height;
    $(this.root, '#spinbox .spinlbl').textContent = label;
    this.drawSpin();
  }

  /** Cue elevation: the chosen angle, the minimum the table forces, and a short label. */
  private lastElev = '';
  setElevation(deg: number, minDeg: number, label: string): void {
    const key = `${deg.toFixed(1)}|${minDeg.toFixed(1)}|${label}`;
    if (key === this.lastElev) return;
    this.lastElev = key;
    const eff = Math.max(deg, minDeg);
    const el = $(this.root, '#elev');
    $(el, '.efill').style.height = `${(eff / MAX_ELEV) * 100}%`;
    $(el, '.emin').style.height = `${(Math.min(minDeg, MAX_ELEV) / MAX_ELEV) * 100}%`;
    $(el, '.eknob').style.bottom = `${(eff / MAX_ELEV) * 100}%`;
    $(el, '.elbl').innerHTML = `<b>${Math.round(eff)}°</b>${label}`;
    el.classList.toggle('raised', eff >= 12);
  }

  setPowerVisible(v: boolean): void {
    $(this.root, '#power').classList.toggle('hidden', !v);
    this.root.classList.toggle('charging', v);
  }

  setPower(p: number, cueSpeed: number): void {
    $(this.root, '#power .pfill').style.width = `${(p * 100).toFixed(1)}%`;
    $(this.root, '#power .pval').innerHTML = `<b>${Math.round(p * 100)}%</b><span>${cueSpeed.toFixed(1)} m/s</span>`;
  }

  private drawSpin(): void {
    const c = this.spinCanvas;
    const ctx = c.getContext('2d')!;
    const W = c.width;
    const r = (W / 2) * 0.86;
    const cx = W / 2;
    ctx.clearRect(0, 0, W, W);
    // soft shadow + ivory ball
    ctx.fillStyle = 'rgba(0,0,0,0.25)';
    ctx.beginPath();
    ctx.ellipse(cx + 4, cx + 8, r, r * 0.96, 0, 0, Math.PI * 2);
    ctx.fill();
    const g = ctx.createRadialGradient(cx - r * 0.35, cx - r * 0.42, r * 0.05, cx, cx, r);
    g.addColorStop(0, '#ffffff');
    g.addColorStop(0.55, '#f1ede2');
    g.addColorStop(1, '#bdb7a6');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(cx, cx, r, 0, Math.PI * 2);
    ctx.fill();
    // safe-zone ring
    ctx.strokeStyle = 'rgba(190, 60, 50, 0.35)';
    ctx.setLineDash([5, 6]);
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(cx, cx, r * this.miscueLimit, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.strokeStyle = 'rgba(0,0,0,0.12)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(cx, cx - r);
    ctx.lineTo(cx, cx + r);
    ctx.moveTo(cx - r, cx);
    ctx.lineTo(cx + r, cx);
    ctx.stroke();
    // tip marker at true size
    const tx = cx + this.spin.x * r;
    const ty = cx - this.spin.y * r;
    const off = Math.hypot(this.spin.x, this.spin.y);
    ctx.fillStyle = off > this.miscueLimit ? '#d23a2e' : '#2f62ad';
    ctx.strokeStyle = 'rgba(255,255,255,0.9)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(tx, ty, r * 0.17, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }

  setScore(v: ScoreView): void {
    const key = JSON.stringify(v);
    if (key === this.lastScore) return;
    this.lastScore = key;
    const sb = $(this.root, '#scoreboard');
    const shown = v.showScores ? v.scores : v.frames;
    sb.querySelectorAll<HTMLElement>('.pl').forEach((el, i) => {
      el.classList.toggle('active', v.player === i);
      $(el, '.pname').textContent = v.names[i];
      const ps = $(el, '.pscore');
      ps.textContent = String(shown[i]);
      if (this.prevScores.length && shown[i] > this.prevScores[i]) Hud.restart(ps, 'bump');
      $(el, '.psub').textContent = v.sub?.[i] || (v.showScores ? `${t('hud.frames')} ${v.frames[i]}` : '');
    });
    $(sb, '.ontext').textContent = v.target + (v.breakPts > 0 && v.showScores ? ` · ${t('hud.break')} ${v.breakPts}` : '');
    $(sb, '.chips').innerHTML = v.targetColors
      .slice(0, 7)
      .map((c) => `<i style="background:${c}"></i>`)
      .join('');
    $(sb, '.status').textContent = v.status;
    this.prevScores = [shown[0], shown[1]];
  }

  /** Re-trigger a CSS animation class. */
  private static restart(el: HTMLElement, cls: string): void {
    el.classList.remove(cls);
    void el.offsetWidth;
    el.classList.add(cls);
  }

  /**
   * A small ball chip that pops out of the pocket a ball just dropped into and floats away,
   * with the points it scored (snooker). A scratch shows the cue ball with a red ring.
   */
  potPop(x: number, y: number, color: string, num: number | null, text: string, stripe: boolean, scratch = false): void {
    const host = $(this.root, '#pops');
    const el = document.createElement('div');
    el.className = 'pop' + (scratch ? ' scratch' : '');
    el.style.left = `${Math.round(x)}px`;
    el.style.top = `${Math.round(y)}px`;
    const bg = stripe
      ? `linear-gradient(180deg, #f3efe4 0 26%, ${color} 26% 74%, #f3efe4 74%)`
      : color;
    el.innerHTML = `<i style="background:${bg}">${num != null ? `<span>${num}</span>` : ''}</i>${text ? `<b>${text}</b>` : ''}`;
    host.appendChild(el);
    el.addEventListener('animationend', (e) => {
      if (e.target === el) el.remove();
    });
    setTimeout(() => el.remove(), 2000);
  }

  /** Large gold call-out for a special pot. */
  flair(text: string): void {
    const el = $(this.root, '#flair');
    $(el, 'span').textContent = text;
    el.classList.remove('hidden');
    Hud.restart(el, 'show');
  }

  /** "×3 in a row" chip under the scoreboard on a run of pots. */
  streak(n: number): void {
    const el = $(this.root, '#streak');
    $(el, 'b').textContent = `×${n}`;
    $(el, 'span').textContent = t('pop.streak');
    el.classList.remove('hidden');
    Hud.restart(el, 'show');
  }

  /** Victory / frame-over screen: count-up score, stats, confetti for a human win. */
  victory(v: {
    title: string;
    eyebrow: string;
    lost: boolean;
    names: [string, string];
    winner: number;
    big: [number, number];
    bigLabel: string;
    stats: [string, string][];
    next: string;
    menu: string;
    /** label of the replay button (omit to hide it) */
    replay?: string;
    /** skip the count-up and confetti (re-showing after a replay) */
    quiet?: boolean;
  }): void {
    const side = (i: number) =>
      `<div class="vp ${v.winner === i ? 'w' : ''}"><div class="vn">${v.names[i]}</div><div class="vs" data-to="${v.big[i]}">0</div></div>`;
    this.showOverlay(`
      <div class="victory ${v.lost ? 'lost' : ''}">
        <canvas class="confetti"></canvas>
        <div class="vcard">
          <div class="trophy">${v.lost ? CUE_ICON : TROPHY}</div>
          <div class="eyebrow">${v.eyebrow}</div>
          <h1>${v.title}</h1>
          <div class="vscore">${side(0)}<div class="vmid">${v.bigLabel}</div>${side(1)}</div>
          <div class="vstats">${v.stats.map(([k, val]) => `<div><span>${k}</span><b>${val}</b></div>`).join('')}</div>
          <div class="vbtns">
            <button data-a="nextFrame" class="primary">${v.next}</button>
            <button data-a="menu">${v.menu}</button>
          </div>
          ${v.replay ? `<button data-a="replay" class="vreplay">${v.replay}</button>` : ''}
        </div>
      </div>`);
    const o = $(this.root, '#overlay');
    // count-up
    const nums = Array.from(o.querySelectorAll<HTMLElement>('.vs'));
    const t0 = performance.now() + (v.quiet ? -2000 : 450);
    const step = () => {
      const k = Math.min(1, Math.max(0, (performance.now() - t0) / 900));
      const e = 1 - Math.pow(1 - k, 3);
      for (const n of nums) n.textContent = String(Math.round(Number(n.dataset.to) * e));
      if (k < 1 && this.overlayOpen) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
    if (!v.lost && !v.quiet) this.confettiStop = startConfetti($(o, 'canvas.confetti'));
  }

  setReport(_rows: null): void {
    /* the detailed report panel was removed for the simplified HUD */
  }

  banner(main: string, sub: string, kind: 'good' | 'foul' | 'info' = 'info', seconds = 2.4): void {
    const b = $(this.root, '#banner');
    b.className = '';
    void b.offsetWidth;
    b.className = `show ${kind}`;
    this.bannerKind = kind;
    $(b, '.bmain').textContent = main;
    $(b, '.bsub').textContent = sub;
    this.bannerTimer = seconds;
  }

  toast(text: string): void {
    const el = $(this.root, '#toast');
    el.textContent = text;
    el.classList.remove('hidden');
    this.toastTimer = 1.4;
  }

  /** Floating shot-preview tag (screen px), or null to hide. */
  setGuideTag(tag: { x: number; y: number; text: string; kind: 'pot' | 'miss' | 'foul' | 'info' } | null): void {
    const el = $(this.root, '#gtag');
    if (!tag) {
      el.classList.add('hidden');
      return;
    }
    el.classList.remove('hidden');
    el.className = tag.kind;
    el.style.transform = `translate(${Math.round(tag.x)}px, ${Math.round(tag.y)}px) translate(-50%, -150%)`;
    const span = $(el, 'span');
    if (span.textContent !== tag.text) span.textContent = tag.text;
  }

  /** Replay badge with a progress bar (0..1), or null to hide. */
  setReplay(progress: number | null): void {
    const el = $(this.root, '#replaytag');
    el.classList.toggle('hidden', progress === null);
    this.root.classList.toggle('replaying', progress !== null);
    if (progress !== null) el.style.setProperty('--p', `${(progress * 100).toFixed(1)}%`);
  }

  setAIBadge(text: string | null): void {
    const el = $(this.root, '#ai-badge');
    el.classList.toggle('hidden', !text);
    if (text) el.textContent = text;
  }

  private lastOptions = '';
  setRuleOptions(options: [string, string][], hand: string): void {
    const key = JSON.stringify([options,hand]);
    if (this.lastOptions === key) return;
    this.lastOptions = key;
    const el = $<HTMLSelectElement>(this.root, '#rule-options');
    el.classList.toggle('hidden', !options.length);
    el.setAttribute('aria-label', t('rules.options'));
    el.replaceChildren(new Option(t('rules.options'), ''), ...options.map(([value,label]) => new Option(label,value)));
    $(this.root, '#bih').textContent = hand;
  }

  setFlags(f: {
    muted: boolean;
    top: boolean;
    ballInHand: boolean;
    opening: boolean;
    placeBreak: boolean;
    running: boolean;
    replay: boolean;
    practice: boolean;
    arranging: boolean;
    canUndo: boolean;
  }): void {
    $(this.root, '[data-a="mute"]').classList.toggle('off', f.muted);
    $(this.root, '[data-a="top"]').classList.toggle('on', f.top);
    $(this.root, '[data-a="replay"]').classList.toggle('dim', !f.replay);
    $(this.root, '[data-a="arrange"]').classList.toggle('on', f.arranging);
    $(this.root, '[data-a="undo"]').classList.toggle('dim', !f.canUndo);
    this.root.classList.toggle('practice', f.practice);
    this.root.classList.toggle('opening', f.opening);
    $(this.root, '#move-break').classList.toggle('hidden', !f.placeBreak);
    $(this.root, '#bih').classList.toggle('hidden', !f.ballInHand);
    this.root.classList.toggle('running', f.running);
  }

  tick(dt: number): void {
    if (this.bannerTimer > 0) {
      this.bannerTimer -= dt;
      if (this.bannerTimer <= 0) {
        const b = $(this.root, '#banner');
        b.className = `out ${this.bannerKind}`;
        setTimeout(() => {
          if (b.classList.contains('out')) b.className = 'hidden';
        }, 320);
      }
    }
    if (this.toastTimer > 0) {
      this.toastTimer -= dt;
      if (this.toastTimer <= 0) $(this.root, '#toast').classList.add('hidden');
    }
  }

  fadeHint(): void {
    $(this.root, '#hint').classList.add('faded');
  }

  showOverlay(html: string): void {
    const o = $(this.root, '#overlay');
    clearTimeout(this.overlayTimer);
    this.confettiStop?.();
    this.confettiStop = null;
    const wasOpen = this.overlayOpen;
    this.overlayOpen = true;
    o.innerHTML = html;
    o.classList.remove('hidden', 'closing');
    if (!wasOpen) Hud.restart(o, 'opening');
    this.root.classList.add('menu-open');
    o.querySelectorAll<HTMLButtonElement>('button[data-a]').forEach((b) =>
      b.addEventListener('click', () => this.cb.action(b.dataset.a as HudAction)),
    );
  }

  hideOverlay(): void {
    const o = $(this.root, '#overlay');
    if (!this.overlayOpen) return;
    this.overlayOpen = false;
    this.root.classList.remove('menu-open');
    o.classList.remove('opening');
    o.classList.add('closing');
    this.overlayTimer = window.setTimeout(() => {
      o.classList.add('hidden');
      o.classList.remove('closing');
      this.confettiStop?.();
      this.confettiStop = null;
    }, 260);
  }

  get overlayVisible(): boolean {
    return this.overlayOpen;
  }
}

const TROPHY = `<svg viewBox="0 0 64 64"><defs><linearGradient id="tg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff1c7"/><stop offset=".45" stop-color="#e0b867"/><stop offset="1" stop-color="#9c7326"/></linearGradient></defs>
<path d="M18 8h28v12c0 9-6 16-14 16S18 29 18 20z" fill="url(#tg)"/>
<path d="M18 12H9c0 8 4 13 10 14M46 12h9c0 8-4 13-10 14" fill="none" stroke="url(#tg)" stroke-width="3.2" stroke-linecap="round"/>
<path d="M28 36h8l1 10h-10z" fill="url(#tg)"/><rect x="20" y="46" width="24" height="6" rx="2" fill="url(#tg)"/><rect x="16" y="52" width="32" height="5" rx="2" fill="#8a6524"/>
<path class="shine" d="M24 11c0 6 1 12 5 17" stroke="#fff" stroke-opacity=".7" stroke-width="2.4" fill="none" stroke-linecap="round"/></svg>`;

const CUE_ICON = `<svg viewBox="0 0 64 64"><circle cx="22" cy="40" r="11" fill="#f3efe4"/><circle cx="42" cy="26" r="11" fill="#c63a30"/><path d="M4 60 18 46" stroke="#c9a46a" stroke-width="4" stroke-linecap="round"/></svg>`;

/** Gold-and-ivory paper confetti with a little air drag and flutter; returns a stop function. */
function startConfetti(canvas: HTMLCanvasElement): () => void {
  const ctx = canvas.getContext('2d')!;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  let W = 0;
  let H = 0;
  const fit = () => {
    W = canvas.clientWidth;
    H = canvas.clientHeight;
    canvas.width = W * dpr;
    canvas.height = H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };
  fit();
  const colors = ['#e0b867', '#f6dfa0', '#c79a3c', '#f3efe4', '#ffffff', '#4fd08a', '#d9534a'];
  type P = { x: number; y: number; vx: number; vy: number; r: number; vr: number; w: number; h: number; c: string; f: number };
  const ps: P[] = [];
  const burst = (n: number, x: number, y: number, spread: number) => {
    for (let i = 0; i < n; i++) {
      const a = -Math.PI / 2 + (Math.random() - 0.5) * spread;
      const sp = 380 + Math.random() * 520;
      ps.push({
        x, y,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp,
        r: Math.random() * Math.PI,
        vr: (Math.random() - 0.5) * 14,
        w: 5 + Math.random() * 6,
        h: 8 + Math.random() * 8,
        c: colors[(Math.random() * colors.length) | 0],
        f: Math.random() * 10,
      });
    }
  };
  burst(110, W * 0.5, H * 0.62, 1.6);
  setTimeout(() => {
    burst(70, W * 0.12, H, 0.7);
    burst(70, W * 0.88, H, 0.7);
  }, 260);
  let raf = 0;
  let last = performance.now();
  let alive = true;
  const loop = (now: number) => {
    if (!alive) return;
    const dt = Math.min(0.033, (now - last) / 1000);
    last = now;
    if (canvas.clientWidth !== W || canvas.clientHeight !== H) fit();
    ctx.clearRect(0, 0, W, H);
    for (let i = ps.length - 1; i >= 0; i--) {
      const p = ps[i];
      p.vy += 900 * dt;
      p.vx *= 1 - 2.4 * dt;
      p.vy *= 1 - 2.4 * dt;
      p.f += dt * 9;
      p.x += (p.vx + Math.sin(p.f) * 40) * dt;
      p.y += p.vy * dt;
      p.r += p.vr * dt;
      if (p.y > H + 30) {
        ps.splice(i, 1);
        continue;
      }
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.r);
      ctx.scale(1, Math.cos(p.f));
      ctx.fillStyle = p.c;
      ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
      ctx.restore();
    }
    if (ps.length) raf = requestAnimationFrame(loop);
  };
  raf = requestAnimationFrame(loop);
  return () => {
    alive = false;
    cancelAnimationFrame(raf);
  };
}
