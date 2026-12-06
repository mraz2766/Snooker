/**
 * Procedural, physically scaled sound. Every impact's loudness, brightness and length follow the
 * collision speed the physics reports, and every sound is placed in stereo by where it happens on
 * the table. Impacts use modal synthesis (a short noise excitation ringing a few resonant bands,
 * like a real phenolic ball), everything passes through a small-room reverb, and a continuous
 * rolling bed follows how much the balls are moving.
 *
 *   ball–ball   bright inharmonic "clack" (3–7 kHz modes) + body knock
 *   cushion     rubber thud + rail knock on firm hits
 *   cue tip     leather "tock" + ball ring + a sub "punch" that grows with power
 *   pot         jaw rattle (fast pots) → drop thump → net swish or leather gully roll
 *   music       soft bell on a pot (rises with the break), low tone on a foul, win fanfare
 */
export class Audio {
  private ctx: AudioContext | null = null;
  private dry: GainNode | null = null;
  private wet: GainNode | null = null;
  private musicBus: GainNode | null = null;
  private noise: AudioBuffer | null = null;
  private pink: AudioBuffer | null = null;
  private roll: { src: AudioBufferSourceNode; lp: BiquadFilterNode; g: GainNode } | null = null;
  muted = false;
  private sfxVol = 1;
  private musicVol = 1;
  private applauseBuf: AudioBuffer | null = null;
  private lastClick = 0;
  private lastCushion = 0;
  /** half-length of the table, for stereo placement */
  halfLength = 1.8;

  private ensure(): AudioContext | null {
    if (this.ctx) return this.ctx;
    try {
      const ctx = new AudioContext();
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -16;
      comp.knee.value = 8;
      comp.ratio.value = 5;
      comp.attack.value = 0.002;
      comp.release.value = 0.12;
      const master = ctx.createGain();
      master.gain.value = 0.85;
      master.connect(comp).connect(ctx.destination);
      // reverb send: a short, dark small-room impulse
      const conv = ctx.createConvolver();
      conv.buffer = this.makeImpulse(ctx, 0.75, 2.6);
      const wet = ctx.createGain();
      wet.gain.value = 0.22;
      const wetLp = ctx.createBiquadFilter();
      wetLp.type = 'lowpass';
      wetLp.frequency.value = 5200;
      wet.connect(conv).connect(wetLp).connect(master);
      const dry = ctx.createGain();
      dry.connect(master);
      const musicBus = ctx.createGain();
      musicBus.gain.value = 0.55 * this.musicVol;
      musicBus.connect(master);
      musicBus.connect(wet);
      // white + pink noise buffers
      const len = ctx.sampleRate * 2;
      const w = ctx.createBuffer(1, len, ctx.sampleRate);
      const p = ctx.createBuffer(1, len, ctx.sampleRate);
      const wd = w.getChannelData(0);
      const pd = p.getChannelData(0);
      let b0 = 0;
      let b1 = 0;
      let b2 = 0;
      for (let i = 0; i < len; i++) {
        const x = Math.random() * 2 - 1;
        wd[i] = x;
        b0 = 0.99765 * b0 + x * 0.099046;
        b1 = 0.963 * b1 + x * 0.2965164;
        b2 = 0.57 * b2 + x * 1.0526913;
        pd[i] = (b0 + b1 + b2 + x * 0.1848) * 0.18;
      }
      this.ctx = ctx;
      this.dry = dry;
      this.wet = wet;
      this.musicBus = musicBus;
      this.noise = w;
      this.pink = p;
    } catch {
      return null;
    }
    return this.ctx;
  }

  private makeImpulse(ctx: AudioContext, seconds: number, decay: number): AudioBuffer {
    const len = Math.floor(ctx.sampleRate * seconds);
    const buf = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = buf.getChannelData(c);
      for (let i = 0; i < len; i++) {
        const t = i / len;
        // a few early reflections, then a smooth tail
        const early = i < ctx.sampleRate * 0.03 && Math.random() < 0.004 ? 0.8 : 0;
        d[i] = ((Math.random() * 2 - 1) * Math.pow(1 - t, decay) + early) * 0.6;
      }
    }
    return buf;
  }

  unlock(): void {
    const c = this.ensure();
    if (c && c.state === 'suspended') void c.resume();
  }

  /** A voice routed dry + to the reverb, panned by table x. */
  private voice(x = 0, send = 1): { ctx: AudioContext; out: GainNode; now: number } | null {
    if (this.muted) return null;
    const ctx = this.ensure();
    if (!ctx || !this.dry || !this.wet) return null;
    const out = ctx.createGain();
    const pan = ctx.createStereoPanner();
    pan.pan.value = Math.max(-0.75, Math.min(0.75, (x / this.halfLength) * 0.7));
    const vol = ctx.createGain();
    vol.gain.value = this.sfxVol;
    out.connect(pan).connect(vol);
    vol.connect(this.dry);
    if (send > 0) {
      const s = ctx.createGain();
      s.gain.value = send;
      vol.connect(s).connect(this.wet);
    }
    return { ctx, out, now: ctx.currentTime };
  }

  /** Noise burst through a filter into `dest` with an exponential envelope. */
  private burst(
    ctx: AudioContext,
    dest: AudioNode,
    t: number,
    type: BiquadFilterType,
    freq: number,
    q: number,
    gain: number,
    dur: number,
    attack = 0.0008,
    pink = false,
  ): void {
    const n = ctx.createBufferSource();
    n.buffer = pink ? this.pink : this.noise;
    n.playbackRate.value = 0.9 + Math.random() * 0.2;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(gain, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + attack + dur);
    n.connect(f).connect(g).connect(dest);
    const off = Math.random() * 1.5;
    n.start(t, off);
    n.stop(t + attack + dur + 0.02);
  }

  /** Resonant mode: a decaying sine. */
  private mode(ctx: AudioContext, dest: AudioNode, t: number, freq: number, gain: number, dur: number, glideTo?: number): void {
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(freq, t);
    if (glideTo) o.frequency.exponentialRampToValueAtTime(glideTo, t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(dest);
    o.start(t);
    o.stop(t + dur + 0.02);
  }

  /** Ball–ball "clack". speed = normal approach speed (m/s). */
  ballClick(speed: number, x = 0): void {
    const v = this.voice(x, 0.8);
    if (!v) return;
    const { ctx, out, now } = v;
    if (now - this.lastClick < 0.006) return;
    this.lastClick = now;
    const k = Math.min(1, speed / 5);
    const amp = Math.min(1, Math.pow(speed / 4, 0.7)) * 0.95 + 0.015;
    out.gain.value = amp;
    const j = 0.96 + Math.random() * 0.08;
    // excitation: very short broadband tick
    this.burst(ctx, out, now, 'highpass', 1800, 0.7, 0.9, 0.006 + 0.004 * k);
    // phenolic modes (inharmonic), brighter and longer on firm contacts
    const base = (3300 + 1300 * k) * j;
    this.burst(ctx, out, now, 'bandpass', base, 18, 1.4, 0.035 + 0.03 * k);
    this.burst(ctx, out, now, 'bandpass', base * 1.47, 22, 0.8, 0.028 + 0.02 * k);
    this.burst(ctx, out, now, 'bandpass', base * 2.09, 26, 0.45, 0.02 + 0.012 * k);
    this.mode(ctx, out, now, base * 0.995, 0.1 + 0.08 * k, 0.04 + 0.03 * k);
    // body knock
    this.burst(ctx, out, now, 'bandpass', 1100 * j, 3, 0.35 * (0.4 + k), 0.02);
  }

  cushion(speed: number, x = 0): void {
    const amp = Math.min(1, Math.pow(speed / 3, 0.85)) * 0.8;
    if (amp < 0.012) return;
    const v = this.voice(x, 0.9);
    if (!v) return;
    const { ctx, out, now } = v;
    if (now - this.lastCushion < 0.01) return;
    this.lastCushion = now;
    out.gain.value = amp;
    const k = Math.min(1, speed / 4);
    // rubber thud
    this.mode(ctx, out, now, 120 + 60 * k, 0.9, 0.16, 62);
    this.burst(ctx, out, now, 'lowpass', 700 + 500 * k, 0.8, 0.7, 0.05, 0.002, true);
    // wooden rail knock on firm hits
    if (k > 0.25) {
      this.burst(ctx, out, now + 0.002, 'bandpass', 420, 6, 0.5 * k, 0.05);
      this.mode(ctx, out, now + 0.002, 380, 0.18 * k, 0.07);
    }
    // cloth brush
    this.burst(ctx, out, now, 'bandpass', 2400, 0.8, 0.12 * k, 0.03);
  }

  /**
   * Cue tip on ball: the leather "tock", the ball ringing, and a sub "punch" that grows with
   * power — the weight you feel in a hard break. Off-centre is thinner; a miscue scrapes.
   */
  cueTip(speed: number, offset = 0, miscue = false, x = 0): void {
    const v = this.voice(x, 0.7);
    if (!v) return;
    const { ctx, out, now } = v;
    const k = Math.min(1, speed / 7);
    out.gain.value = 0.12 + k * 0.75;
    // leather tock
    this.burst(ctx, out, now, 'bandpass', 900 + 500 * k, 2.2, 1.1 * (1 - offset * 0.35), 0.03 + 0.015 * k, 0.001, true);
    this.mode(ctx, out, now, 560 + 300 * k, 0.5, 0.045, 260);
    // ball body ring
    const ring = (1700 + 500 * k) * (1 + offset * 0.06);
    this.burst(ctx, out, now + 0.001, 'bandpass', ring, 16, 0.6, 0.05 + 0.03 * k);
    this.burst(ctx, out, now + 0.001, 'bandpass', ring * 1.52, 20, 0.3, 0.035);
    // chalk grit
    this.burst(ctx, out, now, 'highpass', 4200, 0.7, 0.25 + offset * 0.35, 0.01);
    // power punch
    if (k > 0.3) this.mode(ctx, out, now, 95, 0.55 * (k - 0.3) * 1.4, 0.09, 48);
    if (miscue) {
      this.burst(ctx, out, now + 0.004, 'highpass', 3800, 0.8, 0.8, 0.14, 0.01);
      this.mode(ctx, out, now, 2900, 0.25, 0.08, 1700);
    }
  }

  /**
   * Pot: a fast ball rattles the jaws, then drops with a thump; into a net there is a soft swish
   * and a muffled settle, into a leather pocket a deeper thump and the roll along the gully.
   */
  pocket(speed: number, net: boolean, x = 0): void {
    const v = this.voice(x, 1.1);
    if (!v) return;
    const { ctx, out, now } = v;
    const k = Math.min(1, speed / 4);
    out.gain.value = 0.55 + 0.4 * k;
    let t = now;
    // jaw rattle on firm pots
    if (k > 0.45) {
      const hits = 1 + Math.round(k * 2);
      for (let i = 0; i < hits; i++) {
        this.burst(ctx, out, t, 'bandpass', 2600 + Math.random() * 900, 10, 0.35 * (1 - i * 0.25), 0.02);
        this.mode(ctx, out, t, 150, 0.25, 0.06, 90);
        t += 0.028 + Math.random() * 0.02;
      }
    }
    // the drop
    const drop = t + 0.03;
    this.mode(ctx, out, drop, net ? 105 : 140, 0.85, net ? 0.22 : 0.3, net ? 52 : 60);
    this.burst(ctx, out, drop, 'lowpass', 500, 0.7, 0.6, 0.08, 0.002, true);
    if (net) {
      // net swish and the ball settling against other balls in the bag
      this.burst(ctx, out, drop + 0.02, 'bandpass', 1700, 1.2, 0.22, 0.26, 0.05);
      this.burst(ctx, out, drop + 0.2, 'bandpass', 2800, 12, 0.18, 0.03);
    } else {
      // leather thump, then the roll down the gully
      this.burst(ctx, out, drop + 0.01, 'bandpass', 320, 2, 0.5, 0.1);
      const n = ctx.createBufferSource();
      n.buffer = this.pink;
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 380;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, drop + 0.1);
      g.gain.linearRampToValueAtTime(0.5, drop + 0.25);
      g.gain.exponentialRampToValueAtTime(0.0001, drop + 1.0);
      n.connect(lp).connect(g).connect(out);
      n.start(drop + 0.1);
      n.stop(drop + 1.05);
    }
  }

  /** Continuous rolling bed: `level` ≈ summed ball speed (m/s). Call every frame. */
  setRoll(level: number): void {
    if (this.muted || !this.ctx || !this.dry) {
      if (this.roll) this.roll.g.gain.value = 0;
      return;
    }
    const ctx = this.ctx;
    if (!this.roll) {
      const src = ctx.createBufferSource();
      src.buffer = this.pink;
      src.loop = true;
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 260;
      lp.Q.value = 0.8;
      const g = ctx.createGain();
      g.gain.value = 0;
      src.connect(lp).connect(g).connect(this.dry);
      src.start();
      this.roll = { src, lp, g };
    }
    const l = Math.min(1, level / 4);
    const now = ctx.currentTime;
    this.roll.g.gain.setTargetAtTime(Math.pow(l, 0.8) * 0.5 * this.sfxVol, now, 0.06);
    this.roll.lp.frequency.setTargetAtTime(180 + 340 * l, now, 0.08);
  }

  // ---------------------------------------------------------------- music / UI
  private note(freq: number, t: number, dur: number, gain: number, type: OscillatorType = 'sine'): void {
    const ctx = this.ctx;
    if (!ctx || !this.musicBus || this.muted) return;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.value = freq;
    const o2 = ctx.createOscillator();
    o2.type = 'sine';
    o2.frequency.value = freq * 2.01;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    const g2 = ctx.createGain();
    g2.gain.value = 0.25;
    o.connect(g);
    o2.connect(g2).connect(g);
    g.connect(this.musicBus);
    o.start(t);
    o2.start(t);
    o.stop(t + dur + 0.05);
    o2.stop(t + dur + 0.05);
  }

  /** Soft bell on a legal pot; the pitch climbs with the break. */
  potChime(streak: number): void {
    const ctx = this.ensure();
    if (!ctx || this.muted) return;
    const scale = [0, 2, 4, 7, 9, 12, 14, 16, 19, 21, 24];
    const s = scale[Math.min(scale.length - 1, Math.max(0, streak - 1))];
    const f = 523.25 * Math.pow(2, s / 12);
    const t = ctx.currentTime + 0.12;
    this.note(f, t, 0.9, 0.16);
    this.note(f * 1.5, t + 0.07, 0.8, 0.09);
  }

  /** Bright rising arpeggio for a special pot (bank, combination, long pot, two in one). */
  sparkle(): void {
    const ctx = this.ensure();
    if (!ctx || this.muted) return;
    const t = ctx.currentTime + 0.18;
    [1046.5, 1318.5, 1568, 2093].forEach((f, i) => this.note(f, t + i * 0.055, 0.6, 0.07));
  }

    /** Low, muted two-note on a foul. */
  foulTone(): void {
    const ctx = this.ensure();
    if (!ctx || this.muted) return;
    const t = ctx.currentTime + 0.05;
    this.note(196, t, 0.35, 0.14, 'triangle');
    this.note(174.6, t + 0.16, 0.5, 0.12, 'triangle');
  }

  /** Short bright fanfare for winning a frame. */
  fanfare(): void {
    const ctx = this.ensure();
    if (!ctx || this.muted) return;
    const t = ctx.currentTime + 0.05;
    const seq: [number, number, number][] = [
      [523.25, 0, 0.35],
      [659.25, 0.12, 0.35],
      [783.99, 0.24, 0.35],
      [1046.5, 0.38, 1.4],
    ];
    for (const [f, dt, d] of seq) {
      this.note(f, t + dt, d, 0.18, 'triangle');
      this.note(f * 0.5, t + dt, d, 0.08);
    }
    // shimmering chord tail
    for (const f of [523.25, 659.25, 783.99]) this.note(f * 2, t + 0.42, 1.8, 0.05);
  }

  /** Banner swoosh. */
  whoosh(): void {
    const v = this.voice(0, 0.6);
    if (!v) return;
    const { ctx, out, now } = v;
    out.gain.value = 0.18;
    const n = ctx.createBufferSource();
    n.buffer = this.noise;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = 1.2;
    bp.frequency.setValueAtTime(600, now);
    bp.frequency.exponentialRampToValueAtTime(3200, now + 0.22);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.8, now + 0.08);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.28);
    n.connect(bp).connect(g).connect(out);
    n.start(now);
    n.stop(now + 0.3);
  }

  /** Volumes 0..1 for sound effects (balls, cushions, crowd) and for the music cues. */
  setVolumes(sfx: number, music: number): void {
    this.sfxVol = Math.max(0, Math.min(1, sfx));
    this.musicVol = Math.max(0, Math.min(1, music));
    if (this.musicBus && this.ctx) this.musicBus.gain.setTargetAtTime(0.55 * this.musicVol, this.ctx.currentTime, 0.05);
    if (this.roll && this.sfxVol === 0) this.roll.g.gain.value = 0;
  }

  /**
   * A crowd of ~60 clapping hands with a murmur underneath, rendered once into a buffer (clap
   * timing per person, a short filtered noise per clap) and replayed with an envelope.
   */
  private applauseBuffer(ctx: AudioContext): AudioBuffer {
    if (this.applauseBuf) return this.applauseBuf;
    const sr = ctx.sampleRate;
    const dur = 4.6;
    const len = Math.floor(sr * dur);
    const buf = ctx.createBuffer(2, len, sr);
    const L = buf.getChannelData(0);
    const Rr = buf.getChannelData(1);
    const crowd = (t: number) => Math.min(1, t / 0.35) * (t < 2.2 ? 1 : Math.max(0, 1 - (t - 2.2) / 2.3));
    for (let p = 0; p < 60; p++) {
      const rate = 3.2 + Math.random() * 2.2;
      const pan = Math.random();
      const loud = 0.4 + Math.random() * 0.6;
      const tone = 0.25 + Math.random() * 0.5; // low-pass coefficient: palm size
      // each person starts a little late and stops at their own moment
      let t = Math.random() * 0.3;
      const stop = 2.4 + Math.random() * 1.9;
      while (t < stop) {
        const i0 = Math.floor(t * sr);
        const n = Math.floor(sr * 0.014);
        const a = loud * crowd(t) * (0.7 + Math.random() * 0.3);
        let lp = 0;
        let prev = 0;
        for (let i = 0; i < n && i0 + i < len; i++) {
          const x = Math.random() * 2 - 1;
          lp += (x - lp) * tone;
          const hp = lp - prev;
          prev = lp;
          const v = hp * a * Math.exp(-i / (sr * 0.0035));
          L[i0 + i] += v * (1 - pan);
          Rr[i0 + i] += v * pan;
        }
        t += (1 / rate) * (0.85 + Math.random() * 0.3);
      }
    }
    // murmur: slow low-passed noise under the claps
    let m1 = 0;
    let m2 = 0;
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      m1 += (Math.random() * 2 - 1 - m1) * 0.02;
      m2 += (Math.random() * 2 - 1 - m2) * 0.02;
      L[i] += m1 * 0.5 * crowd(t);
      Rr[i] += m2 * 0.5 * crowd(t);
    }
    let peak = 0;
    for (let i = 0; i < len; i++) peak = Math.max(peak, Math.abs(L[i]), Math.abs(Rr[i]));
    const k = peak > 0 ? 0.9 / peak : 1;
    for (let i = 0; i < len; i++) {
      L[i] *= k;
      Rr[i] *= k;
    }
    this.applauseBuf = buf;
    return buf;
  }

  /** Audience applause; `strength` 0..1 (a polite ripple for a good shot, a roar for a century). */
  applause(strength = 0.6): void {
    const v = this.voice(0, 0.8);
    if (!v) return;
    const { ctx, out, now } = v;
    out.gain.value = 0.12 + strength * 0.38;
    const src = ctx.createBufferSource();
    src.buffer = this.applauseBuffer(ctx);
    src.playbackRate.value = 0.95 + Math.random() * 0.1;
    const g = ctx.createGain();
    const len = 1.6 + strength * 3;
    g.gain.setValueAtTime(1, now);
    g.gain.setValueAtTime(1, now + len * 0.55);
    g.gain.exponentialRampToValueAtTime(0.0001, now + len);
    src.connect(g).connect(out);
    src.start(now);
    src.stop(now + len + 0.05);
  }

  ui(): void {
    const v = this.voice(0, 0.3);
    if (!v) return;
    const { ctx, out, now } = v;
    out.gain.value = 0.16;
    this.mode(ctx, out, now, 1400, 0.5, 0.05, 1100);
    this.burst(ctx, out, now, 'highpass', 3000, 0.7, 0.3, 0.008);
  }
}
