/* ==========================================================================
   UNDER REVIEW
   A mobile-first, portrait Canvas 2D officiating game.
   Vanilla JS only. No external libraries, fonts, images or audio assets.
   ========================================================================== */
(() => {
  'use strict';

  // ---------------------------------------------------------------------------
  // DOM shortcuts and small math helpers
  // ---------------------------------------------------------------------------
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const TAU = Math.PI * 2;
  const clamp = (v, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const invLerp = (a, b, v) => (b === a ? 0 : (v - a) / (b - a));
  const smooth = (t) => { t = clamp(t); return t * t * (3 - 2 * t); };
  const easeInOut = (t) => { t = clamp(t); return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2; };
  const easeOutCubic = (t) => 1 - Math.pow(1 - clamp(t), 3);
  const easeOutBack = (t) => { t = clamp(t); const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2); };
  const easeInQuad = (t) => { t = clamp(t); return t * t; };
  const lerpAngle = (a, b, t) => {
    let d = ((b - a + Math.PI) % TAU + TAU) % TAU - Math.PI;
    return a + d * t;
  };
  const formatScore = (n) => (n < 0 ? '−' : '') + Math.abs(n).toLocaleString('en-US');
  const formatSigned = (n) => (n > 0 ? '+' : n < 0 ? '−' : '') + Math.abs(n).toLocaleString('en-US');
  const escapeHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const formatClock = (seconds) => {
    const s = Math.max(0, Math.floor(seconds));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  };

  // Deterministic RNG for repeatable particles and debris shapes.
  function seeded(seed) {
    let a = seed >>> 0;
    return () => {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function shuffled(list) {
    const arr = list.slice();
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }

  // ---------------------------------------------------------------------------
  // World constants
  // ---------------------------------------------------------------------------
  const FIELD = { goalX: 100, endX: 110, sidelineY: 53.33, hashA: 23.58, hashB: 35.42 };
  const SIDE_VIEW_YARDS = 17.5;          // world yards across the target plane at zoom 1
  const EYE_Y = FIELD.sidelineY + 2.4;   // sideline camera sits just outside the white line
  const EYE_Z = 1.9;                     // referee eye height in yards
  const AIM_Z = 1.05;                    // camera aims at chest height
  const SHOE_LEN = 0.46;              // used by scenarios for boundary foot math
  const BALL_RX = 0.42;               // ball half-length in yards (nose offset)
  const LOOSE_DT = 1 / 240;
  const LOOSE_R = 0.24;

  const TEAM = {
    home: {
      name: 'HOME',
      jersey: '#FFFFFF', jerseyLight: '#FFFFFF', jerseyDark: '#DCE3EE',
      accent: '#F59E0B', accentDark: '#C2410C', number: '#0A0B0D',
      pants: '#0F131A', socks: '#EA580C', socksDark: '#9A3412',
      helmet: ['#FFFFFF', '#F8FAFC', '#CBD5E1', '#64748B']
    },
    away: {
      name: 'AWAY',
      jersey: '#DC2626', jerseyLight: '#F87171', jerseyDark: '#991B1B',
      accent: '#FACC15', accentDark: '#CA8A04', number: '#FFFFFF',
      pants: '#111318', socks: '#FFFFFF', socksDark: '#CBD5E1',
      helmet: ['#FCA5A5', '#DC2626', '#991B1B', '#450A0A']
    }
  };

  // Haptic helper: safe on devices without navigator.vibrate.
  const Haptics = {
    pulse(pattern) {
      try {
        if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') navigator.vibrate(pattern);
      } catch (err) { /* haptics are optional */ }
    }
  };

  // ---------------------------------------------------------------------------
  // Web Audio synth engine (zero assets)
  // ---------------------------------------------------------------------------
  const Sound = {
    ctx: null,
    master: null,
    noiseBuf: null,
    crowd: null,
    currentCrowd: { heat: 0, mode: 'intro' },

    init() {
      if (this.ctx) return;
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      try { this.ctx = new AC(); } catch (err) { this.ctx = null; return; }
      const ctx = this.ctx;
      this.master = ctx.createGain();
      this.master.gain.value = 0.82;
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -15; comp.knee.value = 20; comp.ratio.value = 5;
      comp.attack.value = 0.004; comp.release.value = 0.2;
      this.master.connect(comp); comp.connect(ctx.destination);

      const len = Math.floor(ctx.sampleRate * 3);
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
      this.noiseBuf = buf;
      this._buildCrowd();
      if (this.muted) this.master.gain.value = 0;
    },

    muted: false,
    _lastScrubTick: 0,

    toggleMute() {
      this.init();
      this.muted = !this.muted;
      if (this.master && this.ctx) {
        this.master.gain.setTargetAtTime(this.muted ? 0 : 0.82, this.ctx.currentTime, 0.02);
      }
      return this.muted;
    },

    // Rising low-pass crowd swell heading into the final 30% of the play
    crowdSwell() {
      if (this.muted || !this.ctx || !this.noiseBuf) return;
      const ctx = this.ctx, t = ctx.currentTime;
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuf;
      const filt = ctx.createBiquadFilter();
      filt.type = 'lowpass';
      filt.frequency.setValueAtTime(240, t);
      filt.frequency.exponentialRampToValueAtTime(980, t + 0.55);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.001, t);
      g.gain.linearRampToValueAtTime(0.11, t + 0.42);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.68);
      src.connect(filt); filt.connect(g); g.connect(this.master);
      src.start(t); src.stop(t + 0.7);
    },

    // Subtle tape-stop / scrub tick when dragging the Replay Assist scrubber
    scrubTick() {
      if (this.muted || !this.ctx) return;
      const now = performance.now();
      if (now - this._lastScrubTick < 32) return;
      this._lastScrubTick = now;
      const ctx = this.ctx, t = ctx.currentTime;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(1180, t);
      osc.frequency.exponentialRampToValueAtTime(520, t + 0.018);
      g.gain.setValueAtTime(0.045, t);
      g.gain.exponentialRampToValueAtTime(0.0008, t + 0.02);
      osc.connect(g); g.connect(this.master);
      osc.start(t); osc.stop(t + 0.022);
    },

    resume() {
      if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
    },

    _buildCrowd() {
      const ctx = this.ctx;
      const lowSrc = ctx.createBufferSource(); lowSrc.buffer = this.noiseBuf; lowSrc.loop = true;
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 320; lp.Q.value = 0.45;
      const g1 = ctx.createGain(); g1.gain.value = 0.0001;
      lowSrc.connect(lp); lp.connect(g1); g1.connect(this.master); lowSrc.start();

      const hissSrc = ctx.createBufferSource(); hissSrc.buffer = this.noiseBuf; hissSrc.loop = true; hissSrc.playbackRate.value = 1.17;
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 850; bp.Q.value = 0.55;
      const g2 = ctx.createGain(); g2.gain.value = 0.0001;
      hissSrc.connect(bp); bp.connect(g2); g2.connect(this.master); hissSrc.start(0, 1.1);

      const lfo = ctx.createOscillator(); lfo.type = 'sine'; lfo.frequency.value = 0.3;
      const lfoGain = ctx.createGain(); lfoGain.gain.value = 0.001;
      lfo.connect(lfoGain); lfoGain.connect(g2.gain); lfo.start();
      const lfo2 = ctx.createOscillator(); lfo2.type = 'sine'; lfo2.frequency.value = 0.21;
      const lfo2Gain = ctx.createGain(); lfo2Gain.gain.value = 0.001;
      lfo2.connect(lfo2Gain); lfo2Gain.connect(g1.gain); lfo2.start();

      this.crowd = { lp, bp, g1, g2, lfo, lfoGain, lfo2Gain };
    },

    setCrowd(heat, mode = 'live') {
      this.currentCrowd = { heat, mode };
      if (!this.ctx || !this.crowd) return;
      const ctx = this.ctx, c = this.crowd;
      const h = clamp(heat / 100);
      let scale = 1, quiet = 1;
      if (mode === 'replay') scale = 0.78;
      else if (mode === 'resolved') scale = 0.9;
      else if (mode === 'riot') scale = 1.7;
      else if (mode === 'summary') { scale = 0.3; quiet = 0.25; }
      else if (mode === 'intro') { scale = 0.45; quiet = 0.4; }
      const t = ctx.currentTime, ramp = 0.3;
      const lowBase = (0.006 + 0.118 * Math.pow(h, 1.5)) * scale * quiet;
      const hiBase = (0.003 + 0.06 * Math.pow(h, 1.35)) * scale * quiet;
      c.g1.gain.setTargetAtTime(lowBase, t, ramp);
      c.g2.gain.setTargetAtTime(hiBase, t, ramp);
      c.lp.frequency.setTargetAtTime(260 + 1250 * Math.pow(h, 1.4), t, ramp);
      c.bp.frequency.setTargetAtTime(560 + 1200 * Math.pow(h, 1.2), t, ramp);
      c.lfo.frequency.setTargetAtTime(0.22 + 1.9 * h, t, ramp);
      c.lfoGain.gain.setTargetAtTime(hiBase * 0.38, t, ramp);
      c.lfo2Gain.gain.setTargetAtTime(lowBase * 0.34, t, ramp);
    },

    // Crisp referee whistle: three FM-bent partials + breath noise, two-peep dip.
    whistle(delay = 0, gain = 0.22) {
      if (!this.ctx) return;
      const ctx = this.ctx, t0 = ctx.currentTime + delay, stop = t0 + 0.46;
      const out = ctx.createGain(); out.gain.value = 0; out.connect(this.master);
      const band = ctx.createBiquadFilter(); band.type = 'bandpass'; band.frequency.value = 3000; band.Q.value = 2.1;
      band.connect(out);
      const voice = (type, freq, level) => {
        const o = ctx.createOscillator(); o.type = type; o.frequency.value = freq;
        const g = ctx.createGain(); g.gain.value = level; o.connect(g); g.connect(band);
        const lfo = ctx.createOscillator(); lfo.type = 'sine'; lfo.frequency.value = 38;
        const lg = ctx.createGain(); lg.gain.value = 170 + level * 260; lfo.connect(lg); lg.connect(o.frequency);
        lfo.start(t0); lfo.stop(stop); o.start(t0); o.stop(stop);
      };
      voice('sine', 2820, 0.55); voice('triangle', 3235, 0.3); voice('sine', 4210, 0.13);
      const n = ctx.createBufferSource(); n.buffer = this.noiseBuf;
      const nf = ctx.createBiquadFilter(); nf.type = 'bandpass'; nf.frequency.value = 3300; nf.Q.value = 1.1;
      const ng = ctx.createGain(); ng.gain.value = 0.15;
      n.connect(nf); nf.connect(ng); ng.connect(out); n.start(t0, Math.random() * 2); n.stop(stop);
      out.gain.setValueAtTime(0.0001, t0);
      out.gain.linearRampToValueAtTime(gain, t0 + 0.012);
      out.gain.linearRampToValueAtTime(gain * 0.86, t0 + 0.15);
      out.gain.linearRampToValueAtTime(gain * 0.62, t0 + 0.2);
      out.gain.linearRampToValueAtTime(gain * 0.9, t0 + 0.24);
      out.gain.linearRampToValueAtTime(gain * 0.8, t0 + 0.31);
      out.gain.exponentialRampToValueAtTime(0.0006, stop);
    },

    confirm(delay = 0.11) {
      if (!this.ctx) return;
      const ctx = this.ctx, t0 = ctx.currentTime + delay;
      const notes = [
        { f: 1318.51, dt: 0, dur: 0.34, g: 0.13, type: 'sine' },
        { f: 1975.53, dt: 0.075, dur: 0.42, g: 0.115, type: 'sine' },
        { f: 2637.02, dt: 0.075, dur: 0.26, g: 0.035, type: 'triangle' }
      ];
      for (const note of notes) {
        const o = ctx.createOscillator(); o.type = note.type; o.frequency.value = note.f;
        const g = ctx.createGain(); const st = t0 + note.dt;
        g.gain.setValueAtTime(0.0001, st);
        g.gain.exponentialRampToValueAtTime(note.g, st + 0.012);
        g.gain.exponentialRampToValueAtTime(0.0001, st + note.dur);
        o.connect(g); g.connect(this.master); o.start(st); o.stop(st + note.dur + 0.03);
      }
    },

    buzz(delay = 0.06, gain = 0.17) {
      if (!this.ctx) return;
      const ctx = this.ctx, t0 = ctx.currentTime + delay, stop = t0 + 0.48;
      const out = ctx.createGain(); out.gain.value = 0;
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 760; lp.Q.value = 1.4;
      lp.connect(out); out.connect(this.master);
      for (const freq of [92, 137, 68]) {
        const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.setValueAtTime(freq, t0);
        o.frequency.linearRampToValueAtTime(freq * 0.87, stop);
        const g = ctx.createGain(); g.gain.value = freq === 137 ? 0.4 : 0.55;
        o.connect(g); g.connect(lp); o.start(t0); o.stop(stop);
      }
      out.gain.setValueAtTime(0.0001, t0);
      out.gain.exponentialRampToValueAtTime(gain, t0 + 0.014);
      out.gain.setValueAtTime(gain, t0 + 0.24);
      out.gain.exponentialRampToValueAtTime(0.0001, stop);
    },

    // Shutter click + rising zoom whoosh for entering Replay Assist.
    shutter(delay = 0) {
      if (!this.ctx) return;
      const ctx = this.ctx, t0 = ctx.currentTime + delay;
      const n = ctx.createBufferSource(); n.buffer = this.noiseBuf;
      const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 1.15;
      f.frequency.setValueAtTime(340, t0);
      f.frequency.exponentialRampToValueAtTime(2500, t0 + 0.18);
      f.frequency.exponentialRampToValueAtTime(640, t0 + 0.44);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(0.2, t0 + 0.055);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.47);
      n.connect(f); f.connect(g); g.connect(this.master); n.start(t0, Math.random() * 1.5); n.stop(t0 + 0.52);

      for (const [dt, vol] of [[0, 0.13], [0.055, 0.085]]) {
        const cn = ctx.createBufferSource(); cn.buffer = this.noiseBuf;
        const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 2300;
        const cg = ctx.createGain();
        cg.gain.setValueAtTime(vol, t0 + dt);
        cg.gain.exponentialRampToValueAtTime(0.0001, t0 + dt + 0.03);
        cn.connect(hp); hp.connect(cg); cg.connect(this.master); cn.start(t0 + dt, Math.random()); cn.stop(t0 + dt + 0.045);
      }
      const o = ctx.createOscillator(); o.type = 'sine';
      o.frequency.setValueAtTime(170, t0);
      o.frequency.exponentialRampToValueAtTime(530, t0 + 0.2);
      o.frequency.exponentialRampToValueAtTime(260, t0 + 0.44);
      const og = ctx.createGain();
      og.gain.setValueAtTime(0.0001, t0);
      og.gain.exponentialRampToValueAtTime(0.06, t0 + 0.07);
      og.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.46);
      o.connect(og); og.connect(this.master); o.start(t0); o.stop(t0 + 0.5);
    },

    camClick(up = false) {
      if (!this.ctx) return;
      const ctx = this.ctx, t0 = ctx.currentTime;
      const o = ctx.createOscillator(); o.type = 'triangle';
      o.frequency.setValueAtTime(up ? 520 : 760, t0);
      o.frequency.exponentialRampToValueAtTime(up ? 940 : 420, t0 + 0.07);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.045, t0); g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.085);
      o.connect(g); g.connect(this.master); o.start(t0); o.stop(t0 + 0.1);
    },

    thud(vol = 0.12, delay = 0) {
      if (!this.ctx) return;
      const ctx = this.ctx, t0 = ctx.currentTime + delay;
      const o = ctx.createOscillator(); o.type = 'sine';
      o.frequency.setValueAtTime(96, t0); o.frequency.exponentialRampToValueAtTime(42, t0 + 0.16);
      const g = ctx.createGain(); g.gain.setValueAtTime(vol, t0); g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.2);
      o.connect(g); g.connect(this.master); o.start(t0); o.stop(t0 + 0.22);
      const n = ctx.createBufferSource(); n.buffer = this.noiseBuf;
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 300;
      const ng = ctx.createGain(); ng.gain.setValueAtTime(vol * 0.8, t0); ng.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.11);
      n.connect(lp); lp.connect(ng); ng.connect(this.master); n.start(t0, Math.random()); n.stop(t0 + 0.13);
    },

    riotSurge() {
      if (!this.ctx) return;
      const ctx = this.ctx, t0 = ctx.currentTime;
      const n = ctx.createBufferSource(); n.buffer = this.noiseBuf; n.loop = true;
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass';
      lp.frequency.setValueAtTime(260, t0); lp.frequency.exponentialRampToValueAtTime(1100, t0 + 0.5); lp.frequency.exponentialRampToValueAtTime(420, t0 + 2.2);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(0.22, t0 + 0.25); g.gain.exponentialRampToValueAtTime(0.0001, t0 + 2.3);
      n.connect(lp); lp.connect(g); g.connect(this.master); n.start(t0, Math.random()); n.stop(t0 + 2.4);
      this.thud(0.36, 0.02); this.thud(0.26, 0.3); this.thud(0.2, 0.62);
      this.whistle(0.08, 0.2); this.whistle(0.42, 0.14);
    }
  };

  // ---------------------------------------------------------------------------
  // Scenario helpers: bursts, loose-ball trajectories, camera keyframes
  // ---------------------------------------------------------------------------
  const TURF_COLORS = ['#2B7A50', '#1B5D3C', '#3A8E5F', '#A8CF9C', '#DCD7C8'];
  const CHALK_COLORS = ['#F5F2E8', '#F5F2E8', '#E5E0D2', '#CFC9B8', '#7FC493', '#2C7E52'];

  function localToWorld(body, facing, lx, ly) {
    const c = Math.cos(facing), s = Math.sin(facing);
    return { x: body.x + lx * c - ly * s, y: body.y + lx * s + ly * c };
  }

  function makeBurst(seed, count, x, y, opts = {}) {
    const rnd = seeded(seed);
    const speed = opts.speed ?? 2.8, up = opts.up ?? 2.0, life = opts.life ?? 0.5;
    const colors = opts.colors ?? TURF_COLORS;
    const biasX = opts.biasX ?? 0, biasY = opts.biasY ?? 0;
    const arr = [];
    for (let i = 0; i < count; i++) {
      const a = rnd() * TAU, sp = speed * (0.2 + rnd() * 0.95);
      arr.push({
        vx: Math.cos(a) * sp + biasX, vy: Math.sin(a) * sp + biasY,
        vz: up * (0.35 + rnd() * 0.9), z0: 0.04 + rnd() * 0.08,
        life: life * (0.55 + rnd() * 0.65), size: (opts.size ?? 0.045) * (0.6 + rnd() * 0.9),
        color: colors[Math.floor(rnd() * colors.length)]
      });
    }
    return arr;
  }

  function burstAt(burst, age, ox, oy, gravity = 8.5) {
    if (!burst || age < 0) return [];
    const out = [];
    for (const p of burst) {
      if (age >= p.life) continue;
      const z = Math.max(0, p.z0 + p.vz * age - 0.5 * gravity * age * age);
      const a = clamp(1 - age / p.life);
      out.push({ x: ox + p.vx * age, y: oy + p.vy * age, z, size: p.size, color: p.color, alpha: a * a });
    }
    return out;
  }

  // Precompute a small physics trajectory for a loose football (bounces included).
  function buildLooseBall(t0, start, vel, maxT = 3.5) {
    const pts = [];
    let x = start.x, y = start.y, z = start.z ?? 0.55, vx = vel.x, vy = vel.y, vz = vel.z, rot = start.rot ?? 0.4;
    const r = LOOSE_R, g = 9.6, rest = 0.44;
    const steps = Math.ceil(maxT / LOOSE_DT) + 2;
    for (let i = 0; i < steps; i++) {
      pts.push({ x, y, z, rot });
      x += vx * LOOSE_DT; y += vy * LOOSE_DT; z += vz * LOOSE_DT; vz -= g * LOOSE_DT;
      rot += (Math.abs(vx) + Math.abs(vy) + 0.5) * 3.0 * LOOSE_DT;
      if (z < r) {
        z = r;
        if (vz < -0.55) { vz = -vz * rest; vx *= 0.78; vy *= 0.78; }
        else vz = 0;
      }
      if (z <= r + 0.002) {
        const fr = Math.exp(-2.1 * LOOSE_DT);
        vx *= fr; vy *= fr;
        if (Math.abs(vx) < 0.04) vx = 0;
        if (Math.abs(vy) < 0.04) vy = 0;
      }
    }
    return pts;
  }

  function sampleLoose(traj, t0, t) {
    const idx = clamp(Math.floor((t - t0) / LOOSE_DT), 0, traj.length - 1);
    return traj[idx];
  }

  function firstLanding(traj, t0) {
    for (let i = 2; i < traj.length; i++) {
      if (traj[i].z <= LOOSE_R + 0.0005 && traj[i - 1].z > LOOSE_R + 0.0005 && traj[i - 1].z > traj[i].z - 1) {
        return { t: t0 + i * LOOSE_DT, x: traj[i].x, y: traj[i].y };
      }
    }
    return null;
  }

  function sampleCameraKeys(t, keys) {
    if (t <= keys[0].at) return { x: keys[0].x, y: keys[0].y, zoom: keys[0].zoom };
    for (let i = 1; i < keys.length; i++) {
      if (t <= keys[i].at) {
        const a = keys[i - 1], b = keys[i];
        const k = smooth(invLerp(a.at, b.at, t));
        return { x: lerp(a.x, b.x, k), y: lerp(a.y, b.y, k), zoom: lerp(a.zoom, b.zoom, k) };
      }
    }
    const last = keys[keys.length - 1];
    return { x: last.x, y: last.y, zoom: last.zoom };
  }

  function windowAround(keyTime, duration, length = 1.8) {
    const win = clamp(length, 1.5, 2.0);
    const maxStart = Math.max(0, duration - win);
    let start = clamp(keyTime - win * 0.54, 0, maxStart);
    return [start, Math.min(duration, start + win)];
  }

  const SCENARIOS = {};

  // ===========================================================================
  // SCENARIO 1 — SIDELINE / END-ZONE CATCH
  // A receiver taps both toes near the white sideline at the back of the end zone.
  // Boundary evidence is the rear-most point (heel) of the trailing shoe.
  // ===========================================================================
  SCENARIOS.sidelineCatch = {
    build(def) {
      const dur = def.duration, key = def.keyMomentTime * dur;
      const isCatch = def.correctVerdict === 0;
      const margin = def.params?.margin ?? 0.12;
      const seed = def.params?.seed ?? 7;
      const catchT = key - 0.105 * dur;
      const foot1T = key - 0.045 * dur;
      const rel = 0.09 * dur;

      // QB drop-back and release point
      const qbBody = (t) => {
        const u = easeInOut(clamp(t / (rel + 0.28)));
        return { x: lerp(95.8, 95.15, u), y: lerp(45.0, 45.35, u) };
      };
      const qbFacing = 0.02;
      const qbHand = (t) => localToWorld(qbBody(t), qbFacing, 0.58, 0.13);
      const relPos = qbHand(rel);

      // Receiver route, catch body and boundary tap bodies.
      const Rstart = { x: 102.9, y: 45.55 };
      const Rcatch = { x: 106.95, y: 51.2 };
      const Rtap = { x: 107.05, y: 52.28 };
      const RrouteFace = 0.94;
      const RcatchFace = 0.94;
      const RtapFace = -2.25;
      const catchLocal = { x: 0.63, y: 0.14 };
      const T = localToWorld(Rcatch, RcatchFace, catchLocal.x, catchLocal.y);

      const footAngA = -1.95, footAngB = -2.25;
      // The white line (half-width 0.12 yd) is out of bounds. A tight catch has the
      // trailing heel 0.06 yd inside its inner edge; a tight incompletion has the
      // heel 0.14 yd onto the white stripe. Obvious plays leave a wide gap.
      const lineInner = FIELD.sidelineY - 0.12;
      const rearB = def.isObvious
        ? lineInner + (isCatch ? -margin : margin)
        : lineInner + (isCatch ? -0.06 : 0.14);
      const footB = { x: 107.34, y: rearB + Math.sin(footAngB) * SHOE_LEN / 2, angle: footAngB };
      const rearA = FIELD.sidelineY - 0.5;
      const footA = { x: 106.42, y: rearA + Math.sin(footAngA) * SHOE_LEN / 2, angle: footAngA };

      const recvBody = (t) => {
        if (t <= catchT) {
          const u = clamp(t / catchT);
          const e = u * 0.55 + smooth(u) * 0.45;
          return { x: lerp(Rstart.x, Rcatch.x, e), y: lerp(Rstart.y, Rcatch.y, e), facing: RrouteFace + 0.05 * Math.sin(u * Math.PI) };
        }
        const u = easeInOut(clamp((t - catchT) / (key - catchT)));
        return {
          x: lerp(Rcatch.x, Rtap.x, u), y: lerp(Rcatch.y, Rtap.y, u),
          facing: lerpAngle(RcatchFace, RtapFace, smooth(clamp((t - catchT + 0.08) / (key - catchT + 0.08))))
        };
      };
      const jumpStart = catchT - 0.38, jumpEnd = foot1T + 0.02;
      const recvHop = (t) => {
        if (t <= jumpStart || t >= jumpEnd) return 0;
        return 0.52 * Math.sin(Math.PI * clamp((t - jumpStart) / (jumpEnd - jumpStart)));
      };

      // Trailing defender
      const Dstart = { x: 101.9, y: 44.8 };
      const Dkey = { x: 105.45, y: 49.72 };
      const defBody = (t) => {
        const u = easeOutCubic(clamp(t / (key * 1.04)));
        return { x: lerp(Dstart.x, Dkey.x, u), y: lerp(Dstart.y, Dkey.y, u), facing: lerp(0.95, 1.02, u) };
      };
      const defHop = (t) => 0.2 * Math.sin(Math.PI * clamp((t - (catchT - 0.3)) / 0.46)) * (t > catchT - 0.3 && t < catchT + 0.16 ? 1 : 0);

      const chalk = makeBurst(seed * 5 + 3, 12, footB.x, footB.y - 0.08, {
        speed: 1.5, up: 1.15, life: 0.42, size: 0.04, colors: CHALK_COLORS, biasX: 0.5, biasY: 0.9
      });

      const hitTimes = [catchT, key];
      const [replayStart, replayEnd] = windowAround(key, dur, def.replayLength ?? 1.8);

      const cameraKeys = [
        { at: 0, x: 97.3, y: 47.2, zoom: 1.07 },
        { at: dur * 0.42, x: 101.5, y: 49.15, zoom: 1.18 },
        { at: catchT, x: 104.55, y: 50.4, zoom: 1.38 },
        { at: dur, x: 105.55, y: 51.1, zoom: 1.47 }
      ];

      function sample(t) {
        t = clamp(t, 0, dur);
        const rb = recvBody(t), hop = recvHop(t);
        const recvFacing = rb.facing;
        const holding = t >= catchT;
        const hasFeet = t >= foot1T;
        const recv = {
          id: 'wr', number: '88', team: 'home', x: rb.x, y: rb.y, facing: recvFacing, hop,
          stride: t * 13.2 + 0.9, armPose: holding ? 'carry' : 'reach', reachBall: true, feet: null
        };
        if (hasFeet) recv.feet = [footA, footB];

        const db = defBody(t), dhop = defHop(t);
        const defender = {
          id: 'db', number: '24', team: 'away', x: db.x, y: db.y, facing: db.facing, hop: dhop,
          stride: t * 12.6 + 2.2, armPose: t > catchT - 0.26 ? 'reach' : 'run',
          reachBall: t > catchT - 0.26, feet: null
        };

        const qbp = qbBody(t);
        const qb = {
          id: 'qb', number: '12', team: 'home', x: qbp.x, y: qbp.y, facing: qbFacing, hop: 0,
          stride: t * 7 + 0.4, armPose: t < rel + 0.1 ? 'reach' : 'run', reachBall: t < rel + 0.1, feet: null
        };

        // Ball
        let ball;
        if (t < rel) {
          const h = qbHand(t);
          ball = { x: h.x, y: h.y, z: 0.55, rot: 0.15 };
        } else if (t < catchT) {
          const s = clamp((t - rel) / (catchT - rel));
          ball = {
            x: lerp(relPos.x, T.x, s), y: lerp(relPos.y, T.y, s),
            z: lerp(0.55, 0.68, s) + 4 * 2.5 * s * (1 - s),
            rot: 0.9 + s * 8.0
          };
        } else {
          const hp = localToWorld({ x: rb.x, y: rb.y }, recvFacing, catchLocal.x, catchLocal.y);
          ball = {
            x: hp.x, y: hp.y, z: 0.58 + hop * 0.55,
            rot: lerpAngle(8.9, 0.45, easeInOut(clamp((t - catchT) / 0.18)))
          };
        }

        const particles = burstAt(chalk, t - key, footB.x, footB.y - 0.08);
        return { players: [qb, recv, defender], ball, particles, marks: [] };
      }

      return {
        def, keyTime: key, replayStart, replayEnd, hitTimes,
        cameras: [
          { name: 'WIDE', x: 105.35, y: 50.15, zoom: 1.52 },
          { name: 'TOE-TAP', x: 107.0, y: 51.75, zoom: 2.82 }
        ],
        liveCamera: (t) => sampleCameraKeys(clamp(t, 0, dur), cameraKeys),
        sample
      };
    }
  };

  // ===========================================================================
  // SCENARIO 2 — GOAL-LINE REACH
  // The runner extends the ball toward the pylon plane at the goal line while
  // the knee comes down. Correct call depends on the ball nose vs. x = 100.
  // ===========================================================================
  SCENARIOS.goalLineReach = {
    build(def) {
      const dur = def.duration, key = def.keyMomentTime * dur;
      const isTD = def.correctVerdict === 0;
      const margin = def.params?.margin ?? (def.isObvious ? 0.44 : 0.15);
      const seed = def.params?.seed ?? 13;
      const Pknee = { x: 98.9, y: 51.22 };
      const PballY = 51.58;
      const noseKnee = FIELD.goalX + (isTD ? margin : -margin);
      const startNose = 97.05;
      const startBody = { x: 96.0, y: 49.3 };
      const drift = isTD ? 0.12 : 0.05;

      const runU = (t) => clamp(t / key);
      const runE = (t) => { const u = runU(t); return u * 0.72 + smooth(u) * 0.28; };
      const carrierBody = (t) => {
        if (t <= key) {
          const e = runE(t);
          return {
            x: lerp(startBody.x, Pknee.x, e), y: lerp(startBody.y, Pknee.y, e),
            facing: lerp(0.74, 0.32, smooth(clamp(t / (key * 0.88))))
          };
        }
        const u = easeOutCubic(clamp((t - key) / (dur - key)));
        return { x: Pknee.x + 0.05 * u, y: Pknee.y + 0.02 * u, facing: lerp(0.32, 0.43, u) };
      };
      const ballAt = (t) => {
        let nose;
        if (t <= key) nose = lerp(startNose, noseKnee, runE(t));
        else nose = noseKnee + drift * easeOutCubic(clamp((t - key) / (dur - key)));
        return {
          x: nose - BALL_RX,
          y: t <= key ? lerp(49.95, PballY, runE(t)) : PballY + 0.03 * easeOutCubic(clamp((t - key) / (dur - key))),
          z: 0.58, rot: 0
        };
      };

      const feetDown = [
        { x: Pknee.x - 0.54, y: Pknee.y - 0.08, angle: 0.2 },
        { x: Pknee.x - 0.68, y: Pknee.y + 0.28, angle: 0.62 }
      ];
      const grass = makeBurst(seed * 3 + 5, 15, Pknee.x + 0.02, Pknee.y + 0.2, {
        speed: 2.5, up: 1.8, life: 0.48, biasX: 0.8, biasY: 0.4, colors: TURF_COLORS.concat(['#E8E3D4'])
      });

      const lbStart = { x: 95.05, y: 48.55 }, lbKey = { x: 97.72, y: 50.72 };
      const safetyStart = { x: 94.55, y: 47.4 }, safetyKey = { x: 96.75, y: 49.15 };
      const hitTimes = [key];
      const [replayStart, replayEnd] = windowAround(key, dur, def.replayLength ?? 1.8);
      const cameraKeys = [
        { at: 0, x: 96.65, y: 48.95, zoom: 1.17 },
        { at: dur * 0.45, x: 98.35, y: 50.25, zoom: 1.32 },
        { at: key, x: 99.12, y: 51.15, zoom: 1.54 },
        { at: dur, x: 99.28, y: 51.24, zoom: 1.6 }
      ];

      function sample(t) {
        t = clamp(t, 0, dur);
        const cb = carrierBody(t), ball = ballAt(t);
        const down = t >= key;
        const carrier = {
          id: 'rb', number: '21', team: 'home', x: cb.x, y: cb.y, facing: cb.facing, hop: 0,
          stride: t * 13.8 + 0.3, armPose: 'reach', reachBall: true,
          feet: down ? feetDown : null, kneeDown: down
        };

        const lu = easeOutCubic(clamp(t / (key * 1.03)));
        const lb = { x: lerp(lbStart.x, lbKey.x, lu), y: lerp(lbStart.y, lbKey.y, lu) };
        const lbFacing = Math.atan2(ball.y - lb.y, ball.x - lb.x);
        const lbHop = 0.16 * Math.sin(Math.PI * clamp((t - (key - 0.28)) / 0.46)) * (t > key - 0.28 && t < key + 0.18 ? 1 : 0);
        const defender = {
          id: 'lb', number: '56', team: 'away', x: lb.x, y: lb.y, facing: lbFacing, hop: lbHop,
          stride: t * 13.2 + 2.0, armPose: t > key - 0.36 ? 'reach' : 'run', reachBall: t > key - 0.36, feet: null
        };

        const su = easeInOut(clamp(t / dur));
        const safe = { x: lerp(safetyStart.x, safetyKey.x, su), y: lerp(safetyStart.y, safetyKey.y, su) };
        const safety = {
          id: 's', number: '31', team: 'away', x: safe.x, y: safe.y,
          facing: Math.atan2(ball.y - safe.y, ball.x - safe.x), hop: 0,
          stride: t * 12.8 + 3.4, armPose: 'run', reachBall: false, feet: null
        };

        const particles = burstAt(grass, t - key, Pknee.x + 0.02, Pknee.y + 0.2);
        const marks = [];
        if (t >= key) {
          marks.push({ x: Pknee.x + 0.02, y: Pknee.y + 0.33, rx: 0.5, ry: 0.3, rot: 0.42, strength: 1 });
          marks.push({ x: Pknee.x - 0.42, y: Pknee.y + 0.2, rx: 0.21, ry: 0.36, rot: 0.1, strength: 0.8 });
        }
        return { players: [safety, defender, carrier], ball, particles, marks };
      }

      return {
        def, keyTime: key, replayStart, replayEnd, hitTimes,
        cameras: [
          { name: 'WIDE', x: 98.55, y: 49.85, zoom: 1.6 },
          { name: 'PYLON', x: 100.0, y: 51.72, zoom: 2.95 }
        ],
        liveCamera: (t) => sampleCameraKeys(clamp(t, 0, dur), cameraKeys),
        sample
      };
    }
  };

  // ===========================================================================
  // SCENARIO 3 — FUMBLE vs DOWN BY CONTACT
  // The defender punches at the ball. A negative jarOffset puts the fumble
  // before the knee touches turf; a positive one puts the knee down first.
  // ===========================================================================
  SCENARIOS.fumble = {
    build(def) {
      const dur = def.duration, key = def.keyMomentTime * dur;
      const isFumble = def.correctVerdict === 0;
      const jarOffset = def.params?.jarOffset ?? (isFumble ? -0.16 : 0.62);
      const jarTime = clamp(key + jarOffset, 0.3, dur - 0.06);
      const seed = def.params?.seed ?? 17;
      const K = { x: 98.05, y: 50.05 };
      const start = { x: 94.35, y: 48.15 };
      const runFace = Math.atan2(K.y - start.y, K.x - start.x);
      const ballLocal = { x: 0.64, y: 0.18 };

      const carrierBody = (t) => {
        if (t <= key) {
          const u = clamp(t / key);
          const e = u * 0.7 + smooth(u) * 0.3;
          return { x: lerp(start.x, K.x, e), y: lerp(start.y, K.y, e), facing: runFace + 0.07 * Math.sin(u * Math.PI) };
        }
        const u = easeOutCubic(clamp((t - key) / (dur - key)));
        return { x: K.x + 0.08 * u, y: K.y + 0.03 * u, facing: lerp(runFace, runFace + 0.52, u) };
      };
      const carrierBallAt = (t) => {
        const body = carrierBody(t);
        const p = localToWorld(body, body.facing, ballLocal.x, ballLocal.y);
        return { x: p.x, y: p.y, z: 0.56, rot: body.facing - 0.25 };
      };

      const ballAtJar = carrierBallAt(jarTime);
      const looseStart = { x: ballAtJar.x, y: ballAtJar.y, z: 0.56, rot: ballAtJar.rot };
      const looseVel = { x: 4.6, y: -2.1, z: 2.55 };
      const traj = buildLooseBall(jarTime, looseStart, looseVel, dur - jarTime + 0.2);
      const landing = firstLanding(traj, jarTime);

      const kneeGrass = makeBurst(seed * 7 + 1, 15, K.x, K.y + 0.16, {
        speed: 2.5, up: 1.7, life: 0.48, biasX: 0.9, biasY: 0.5, colors: TURF_COLORS.concat(['#E8E3D4', '#E8E3D4'])
      });
      const landBurst = landing ? makeBurst(seed * 7 + 2, 8, landing.x, landing.y, {
        speed: 1.7, up: 1.25, life: 0.4, colors: TURF_COLORS, biasX: 0.6, biasY: -0.2
      }) : [];

      const dStart = { x: 93.45, y: 47.35 };
      const dAtJar = { x: ballAtJar.x - 1.05, y: ballAtJar.y - 0.32 };
      const settle = sampleLoose(traj, jarTime, Math.min(dur, jarTime + 0.5));
      const pounce = { x: settle.x - 0.56, y: settle.y + 0.26 };

      const feetDownBase = [
        { x: K.x - 0.42, y: K.y - 0.02, angle: 0.12 },
        { x: K.x - 0.56, y: K.y + 0.3, angle: 0.5 }
      ];

      const mikeStart = { x: 92.9, y: 50.6 }, mikeEnd = { x: 96.25, y: 51.15 };
      const hitTimes = [key, jarTime];
      const [replayStart, replayEnd] = windowAround(key, dur, def.replayLength ?? 1.8);
      const cameraKeys = [
        { at: 0, x: 95.25, y: 48.4, zoom: 1.17 },
        { at: dur * 0.44, x: 96.85, y: 49.4, zoom: 1.3 },
        { at: key, x: 98.15, y: 50.1, zoom: 1.5 },
        { at: dur, x: 98.28, y: 50.2, zoom: 1.54 }
      ];

      function ballAt(t) {
        if (t < jarTime) return carrierBallAt(t);
        const s = sampleLoose(traj, jarTime, t);
        return { x: s.x, y: s.y, z: s.z, rot: s.rot };
      }

      function sample(t) {
        t = clamp(t, 0, dur);
        const ball = ballAt(t);
        const cb = carrierBody(t);
        const down = t >= key;
        const jarred = t >= jarTime;
        const slide = down ? 0.08 * easeOutCubic(clamp((t - key) / (dur - key))) : 0;
        const carrier = {
          id: 'rb', number: '22', team: 'home', x: cb.x, y: cb.y, facing: cb.facing, hop: 0,
          stride: down ? 0 : t * 13.6 + 0.8,
          armPose: jarred ? 'brace' : 'carry', reachBall: !jarred,
          feet: down ? feetDownBase.map(f => ({ x: f.x + slide * 0.6, y: f.y, angle: f.angle })) : null,
          kneeDown: down
        };

        let dp;
        if (t <= jarTime) {
          const u = clamp(t / jarTime);
          const e = u * 0.68 + smooth(u) * 0.32;
          dp = { x: lerp(dStart.x, dAtJar.x, e), y: lerp(dStart.y, dAtJar.y, e) };
        } else {
          const e = easeOutCubic(clamp((t - jarTime) / 0.5));
          dp = { x: lerp(dAtJar.x, pounce.x, e), y: lerp(dAtJar.y, pounce.y, e) };
        }
        const dFacing = Math.atan2(ball.y - dp.y, ball.x - dp.x);
        const dHop = 0.24 * Math.sin(Math.PI * clamp((t - (jarTime - 0.36)) / 0.44)) * (t > jarTime - 0.36 && t < jarTime + 0.08 ? 1 : 0);
        const edge = {
          id: 'edge', number: '55', team: 'away', x: dp.x, y: dp.y, facing: dFacing, hop: dHop,
          stride: t * 14 + 2.0, armPose: t > jarTime - 0.42 ? 'reach' : 'run', reachBall: t > jarTime - 0.42, feet: null
        };

        const mu = clamp(t / dur);
        const mp = { x: lerp(mikeStart.x, mikeEnd.x, smooth(mu)), y: lerp(mikeStart.y, mikeEnd.y, smooth(mu)) };
        const mike = {
          id: 'mike', number: '56', team: 'away', x: mp.x, y: mp.y,
          facing: Math.atan2(ball.y - mp.y, ball.x - mp.x), hop: 0,
          stride: t * 13.1 + 3.2, armPose: 'run', reachBall: false, feet: null
        };

        const particles = [].concat(
          burstAt(kneeGrass, t - key, K.x, K.y + 0.16),
          landing ? burstAt(landBurst, t - landing.t, landing.x, landing.y) : []
        );
        const marks = [];
        if (down) {
          marks.push({ x: K.x + 0.03, y: K.y + 0.32, rx: 0.46, ry: 0.28, rot: 0.45, strength: 1 });
          marks.push({ x: K.x - 0.42, y: K.y + 0.34, rx: 0.2, ry: 0.34, rot: 0.2, strength: 0.8 });
        }
        return { players: [edge, carrier], ball, particles, marks };
      }

      return {
        def, keyTime: key, replayStart, replayEnd, hitTimes,
        cameras: [
          { name: 'WIDE', x: 97.35, y: 49.6, zoom: 1.65 },
          { name: 'LOW TURF', x: 98.9, y: 50.22, zoom: 2.95 }
        ],
        liveCamera: (t) => sampleCameraKeys(clamp(t, 0, dur), cameraKeys),
        sample
      };
    }
  };

  // ===========================================================================
  // SCENARIO 4 — CONTESTED INTERCEPTION
  // pick : defender dives and cradles the ball just above the turf (borderline)
  // catch: receiver wins the ball cleanly; defender arrives late (obvious)
  // ===========================================================================
  SCENARIOS.interception = {
    build(def) {
      const dur = def.duration, key = def.keyMomentTime * dur;
      const mode = def.params?.mode || (def.correctVerdict === 0 ? 'pick' : 'catch');
      const seed = def.params?.seed ?? 19;
      const rel = 0.09 * dur;
      // Contact happens slightly before the replay marker. At keyTime the ball is
      // already secured, so the marker frame clearly shows who owns it.
      const arrive = key - 0.12;

      const Rarr = { x: 100.68, y: 50.94 }, RarrFace = 2.72;
      const Rheld = { x: 0.60, y: 0.12 };
      const T = localToWorld(Rarr, RarrFace, Rheld.x, Rheld.y);
      const DarrFace = 0.60, Dheld = { x: 0.62, y: 0.05 };
      const dOff = localToWorld({ x: 0, y: 0 }, DarrFace, Dheld.x, Dheld.y);
      const Darr = { x: T.x - dOff.x, y: T.y - dOff.y };

      // QB throw
      const qbFacing = 0.95;
      const qbBody = (t) => {
        const u = easeInOut(clamp(t / (rel + 0.28)));
        return { x: lerp(95.8, 95.35, u), y: lerp(45.1, 45.25, u) };
      };
      const qbHand = (t) => localToWorld(qbBody(t), qbFacing, 0.58, 0.13);
      const relPos = qbHand(rel);

      // Receiver route and aftermath
      const Rstart = { x: 102.75, y: 46.9 };
      const RrouteFace = Math.atan2(Rarr.y - Rstart.y, Rarr.x - Rstart.x);
      const RpostPick = { x: 100.95, y: 51.55 };
      const RpostCatch = { x: 101.65, y: 50.15 };

      // Defender routes
      const DstartPick = { x: 97.95, y: 47.35 };
      const DrouteFace = Math.atan2(Darr.y - DstartPick.y, Darr.x - DstartPick.x);
      const DpostPick = { x: 99.25, y: 50.7 };
      const DstartLate = def.params?.dStartLate || { x: 96.7, y: 45.8 };
      const Dlate = def.params?.dLate || { x: 99.55, y: 51.15 };
      const lateReach = def.params?.lateReach ?? 0.28;

      const turfPop = makeBurst(seed * 5 + 9, 10, T.x - 0.08, T.y + 0.38, {
        speed: 1.8, up: 1.35, life: 0.4, colors: TURF_COLORS.concat(['#E8E3D4']), biasX: -0.3, biasY: 0.6
      });

      const hitTimes = [arrive];
      const [replayStart, replayEnd] = windowAround(key, dur, def.replayLength ?? 1.8);
      const cameraKeys = [
        { at: 0, x: 96.3, y: 46.6, zoom: 1.15 },
        { at: dur * 0.4, x: 98.2, y: 48.5, zoom: 1.28 },
        { at: key, x: 99.7, y: 50.3, zoom: 1.48 },
        { at: dur, x: 100.15, y: 50.75, zoom: 1.56 }
      ];

      function recvAt(t) {
        if (t <= arrive) {
          const u = clamp(t / arrive);
          const e = u * 0.7 + smooth(u) * 0.3;
          return {
            x: lerp(Rstart.x, Rarr.x, e), y: lerp(Rstart.y, Rarr.y, e),
            facing: lerpAngle(RrouteFace, RarrFace, smooth(clamp((u - 0.62) / 0.38)))
          };
        }
        const u = clamp((t - arrive) / (dur - arrive));
        if (mode === 'pick') {
          const e = easeOutCubic(u);
          return { x: lerp(Rarr.x, RpostPick.x, e), y: lerp(Rarr.y, RpostPick.y, e), facing: lerpAngle(RarrFace, 2.5, e) };
        }
        const e = easeInOut(u);
        return { x: lerp(Rarr.x, RpostCatch.x, e), y: lerp(Rarr.y, RpostCatch.y, e), facing: lerpAngle(RarrFace, -0.55, e) };
      }

      function defAt(t) {
        if (mode === 'pick') {
          if (t <= arrive) {
            const u = clamp(t / arrive);
            const e = Math.pow(u, 1.55);
            return {
              x: lerp(DstartPick.x, Darr.x, e), y: lerp(DstartPick.y, Darr.y, e),
              facing: lerpAngle(DrouteFace, DarrFace, smooth(clamp((u - 0.55) / 0.45)))
            };
          }
          const e = easeOutCubic(clamp((t - arrive) / (dur - arrive)));
          return { x: lerp(Darr.x, DpostPick.x, e), y: lerp(Darr.y, DpostPick.y, e), facing: lerpAngle(DarrFace, 0.25, e) };
        }
        const u = clamp(t / dur);
        const e = u * 0.8 + smooth(u) * 0.2;
        const p = { x: lerp(DstartLate.x, Dlate.x, e), y: lerp(DstartLate.y, Dlate.y, e) };
        return { ...p, facing: Math.atan2(T.y - p.y, T.x - p.x) };
      }

      function sample(t) {
        t = clamp(t, 0, dur);
        const rb = recvAt(t), db = defAt(t), qbp = qbBody(t);
        const rHop = 0.2 * Math.sin(Math.PI * clamp((t - (arrive - 0.3)) / 0.42)) * (t > arrive - 0.3 && t < arrive + 0.12 ? 1 : 0);
        const after = t >= arrive;

        const receiver = {
          id: 'wr', number: '81', team: 'home', x: rb.x, y: rb.y, facing: rb.facing, hop: rHop,
          stride: t * 12.9 + 0.8,
          armPose: after ? (mode === 'pick' ? 'down' : 'carry') : 'reach',
          reachBall: after ? mode !== 'pick' : true, feet: null
        };
        let defender;
        if (mode === 'pick') {
          const dHop = 0.25 * Math.sin(Math.PI * clamp((t - (arrive - 0.36)) / 0.46)) * (t > arrive - 0.36 && t < arrive + 0.1 ? 1 : 0);
          defender = {
            id: 'db', number: '23', team: 'away', x: db.x, y: db.y, facing: db.facing, hop: dHop,
            stride: t * 13.7 + 1.7, armPose: after ? 'carry' : 'reach', reachBall: true, feet: null
          };
        } else {
          const dHop = 0.16 * Math.sin(Math.PI * clamp((t - (arrive + 0.14)) / 0.5)) * (t > arrive + 0.14 && t < arrive + 0.64 ? 1 : 0);
          defender = {
            id: 'db', number: '23', team: 'away', x: db.x, y: db.y, facing: db.facing, hop: dHop,
            stride: t * 13.1 + 2.6, armPose: t > arrive + lateReach ? 'reach' : 'run', reachBall: t > arrive + lateReach, feet: null
          };
        }
        const qb = {
          id: 'qb', number: '7', team: 'home', x: qbp.x, y: qbp.y, facing: qbFacing, hop: 0,
          stride: t * 7 + 0.4, armPose: t < rel + 0.1 ? 'reach' : 'run', reachBall: t < rel + 0.1, feet: null
        };

        let ball;
        const flightEndRot = 0.95 + 8.5;
        if (t < rel) {
          const h = qbHand(t);
          ball = { x: h.x, y: h.y, z: 0.55, rot: 0.2 };
        } else if (t < arrive) {
          const s = clamp((t - rel) / (arrive - rel));
          ball = {
            x: lerp(relPos.x, T.x, s), y: lerp(relPos.y, T.y, s),
            z: lerp(0.55, 0.48, s) + 4 * 2.35 * s * (1 - s),
            rot: 0.95 + s * 8.5
          };
        } else if (mode === 'pick') {
          const hp = localToWorld(db, db.facing, Dheld.x, Dheld.y);
          ball = {
            x: hp.x, y: hp.y, z: lerp(0.48, 0.64, easeOutCubic(clamp((t - arrive) / 0.22))),
            rot: lerpAngle(flightEndRot, db.facing - 0.22, easeInOut(clamp((t - arrive) / 0.2)))
          };
        } else {
          const hp = localToWorld(rb, rb.facing, Rheld.x, Rheld.y);
          ball = {
            x: hp.x, y: hp.y, z: lerp(0.48, 0.62, easeOutCubic(clamp((t - arrive) / 0.22))),
            rot: lerpAngle(flightEndRot, rb.facing - 0.22, easeInOut(clamp((t - arrive) / 0.2)))
          };
        }

        const particles = mode === 'pick' ? burstAt(turfPop, t - (arrive + 0.08), T.x - 0.08, T.y + 0.38) : [];
        const marks = [];
        if (mode === 'pick' && t > arrive + 0.05) {
          marks.push({ x: T.x - 0.04, y: T.y + 0.43, rx: 0.42, ry: 0.22, rot: 0.2, strength: 0.9 });
        }
        return { players: [qb, receiver, defender], ball, particles, marks };
      }

      return {
        def, keyTime: key, replayStart, replayEnd, hitTimes,
        cameras: [
          { name: 'WIDE', x: 99.45, y: 49.6, zoom: 1.66 },
          { name: 'SCOOP', x: 100.15, y: 51.0, zoom: 2.9 }
        ],
        liveCamera: (t) => sampleCameraKeys(clamp(t, 0, dur), cameraKeys),
        sample
      };
    }
  };

  // ===========================================================================
  // SCENARIO 5 — PASS INTERFERENCE (DPI)
  // legal : CB turns for the ball, hands inside the frame, ball arriving
  // early : CB grabs the WR's hip a beat before the ball arrives
  // obvious: CB runs through the WR with his back to a badly underthrown ball
  // ===========================================================================
  SCENARIOS.passInterference = {
    build(def) {
      const dur = def.duration, key = def.keyMomentTime * dur;
      const mode = def.params?.mode || (def.correctVerdict === 0 ? 'early' : 'legal');
      const seed = def.params?.seed ?? 101;
      const rel = 0.36;
      const gap = mode === 'legal' ? 0.03 : mode === 'early' ? 0.30 : 0.62;
      const arrive = key + gap;
      const T = { x: 106.2, y: 47.05 };
      const RcatchFace = -2.25;
      const rc = localToWorld({ x: 0, y: 0 }, RcatchFace, 0.66, 0.12);
      const Rcatch = { x: T.x - rc.x, y: T.y - rc.y };
      const Rcontact = mode === 'legal' ? Rcatch : { x: 105.35, y: 46.82 };
      const Rstart = { x: 101.55, y: 43.45 };
      const routeFace = Math.atan2(Rcontact.y - Rstart.y, Rcontact.x - Rstart.x);
      const cbStart = mode === 'legal' ? { x: 101.15, y: 42.9 } : { x: 100.95, y: 42.55 };
      const cbKey = mode === 'legal' ? { x: 105.12, y: 46.28 } : mode === 'early' ? { x: 104.56, y: 46.20 } : { x: 104.40, y: 46.16 };

      const qbFace = Math.atan2(T.y - 45.75, T.x - 94.0);
      const qbBody = (t) => { const u = easeInOut(clamp(t / 0.75)); return { x: lerp(94.25, 93.82, u), y: lerp(45.5, 45.98, u) }; };
      const qbHand = (t) => localToWorld(qbBody(t), qbFace, 0.58, 0.13);
      const relPos = qbHand(rel);

      const dropTraj = mode !== 'legal'
        ? buildLooseBall(arrive, { x: T.x, y: T.y, z: 0.55, rot: 0.4 }, { x: 3.1, y: 1.2, z: -1.6 }, dur - arrive + 0.4)
        : null;
      const fightPoint = { x: 105.84, y: 46.88 };
      const dropBurst = mode !== 'legal' ? makeBurst(seed * 5 + 1, 8, T.x, T.y, { speed: 1.6, up: 1.2, life: 0.36, colors: TURF_COLORS.concat(['#E8E3D4']) }) : [];

      function recvAt(t) {
        if (mode === 'legal') {
          const turnT = arrive - 0.42;
          if (t < arrive - 0.06) {
            const u = clamp(t / (arrive - 0.06));
            const e = u * 0.62 + smooth(u) * 0.38;
            const p = { x: lerp(Rstart.x, Rcatch.x, e), y: lerp(Rstart.y, Rcatch.y, e) };
            const turn = smooth(clamp((t - turnT) / 0.38));
            return { x: p.x, y: p.y, facing: lerpAngle(routeFace, RcatchFace, turn) };
          }
          const drift = easeOutCubic(clamp((t - arrive) / (dur - arrive)));
          return { x: Rcatch.x + 0.20 * drift, y: Rcatch.y - 0.14 * drift, facing: RcatchFace };
        }
        if (t <= key) {
          const u = clamp(t / key);
          const e = u * 0.66 + smooth(u) * 0.34;
          return { x: lerp(Rstart.x, Rcontact.x, e), y: lerp(Rstart.y, Rcontact.y, e), facing: lerpAngle(routeFace, routeFace - 0.26, smooth(clamp((u - 0.7) / 0.3))) };
        }
        const u = easeOutCubic(clamp((t - key) / (dur - key)));
        const kx = mode === 'obvious' ? 0.52 : 0.24, ky = mode === 'obvious' ? 0.24 : 0.12;
        const stumble = Math.sin(u * Math.PI) * (mode === 'obvious' ? 0.10 : 0.04);
        return { x: Rcontact.x + kx * u, y: Rcontact.y + ky * u + stumble, facing: routeFace - 0.26 + (mode === 'obvious' ? 0.7 : 0.35) * u };
      }
      function cbAt(t) {
        if (t <= key) {
          const u = clamp(t / key);
          const e = mode === 'legal' ? (u * 0.7 + smooth(u) * 0.3) : Math.pow(u, 1.28);
          return { x: lerp(cbStart.x, cbKey.x, e), y: lerp(cbStart.y, cbKey.y, e) };
        }
        const u = easeOutCubic(clamp((t - key) / (dur - key)));
        if (mode === 'legal') return { x: cbKey.x + 0.22 * u, y: cbKey.y + 0.12 * u };
        if (mode === 'early') return { x: cbKey.x + 0.16 * u, y: cbKey.y + 0.10 * u };
        return { x: cbKey.x + 0.34 * u, y: cbKey.y + 0.16 * u };
      }

      const hitTimes = mode === 'legal' ? [] : [key];
      const [replayStart, replayEnd] = windowAround(key, dur, def.replayLength ?? 1.8);
      const cameraKeys = [
        { at: 0, x: 99.0, y: 44.5, zoom: 1.04 },
        { at: dur * 0.45, x: 102.4, y: 45.6, zoom: 1.2 },
        { at: key, x: 104.75, y: 46.55, zoom: 1.48 },
        { at: dur, x: 105.3, y: 46.95, zoom: 1.54 }
      ];

      function sample(t) {
        t = clamp(t, 0, dur);
        const rb = recvAt(t), cb = cbAt(t), qbp = qbBody(t);
        const rHop = mode === 'legal' ? 0.16 * Math.sin(Math.PI * clamp((t - (arrive - 0.4)) / 0.46)) * (t > arrive - 0.4 && t < arrive + 0.06 ? 1 : 0) : 0;
        const receiver = {
          id: 'wr', number: '88', team: 'home', x: rb.x, y: rb.y, facing: rb.facing, hop: rHop,
          stride: t * 13 + 0.8, armPose: mode === 'legal' ? (t > arrive - 0.36 ? 'reach' : 'run') : (t > key - 0.3 ? 'reach' : 'run'),
          reachBall: mode === 'legal' && t > arrive - 0.36, feet: null
        };
        let handTarget, defender;
        if (mode === 'legal') {
          handTarget = { x: fightPoint.x, y: fightPoint.y + 0.035 * Math.sin(t * 8.5) };
          defender = {
            id: 'cb', number: '24', team: 'away', x: cb.x, y: cb.y, facing: Math.atan2(T.y - cb.y, T.x - cb.x),
            hop: 0.14 * Math.sin(Math.PI * clamp((t - (key - 0.35)) / 0.5)) * (t > key - 0.35 && t < key + 0.15 ? 1 : 0),
            stride: t * 12.6 + 2.1, armPose: 'reach', reachBall: false, handTarget, feet: null
          };
        } else {
          handTarget = mode === 'obvious'
            ? localToWorld(rb, rb.facing, 0.08, 0.02)
            : localToWorld(rb, rb.facing, -0.18, 0.30);
          defender = {
            id: 'cb', number: '24', team: 'away', x: cb.x, y: cb.y, facing: Math.atan2(handTarget.y - cb.y, handTarget.x - cb.x),
            hop: mode === 'obvious' ? 0.12 : 0.05, stride: t * 13 + 2.0, armPose: 'reach', reachBall: false, handTarget, feet: null
          };
        }
        const qb = {
          id: 'qb', number: '12', team: 'home', x: qbp.x, y: qbp.y, facing: qbFace, hop: 0,
          stride: t * 7 + 0.4, armPose: 'reach', reachBall: t < rel + 0.1, feet: null
        };

        let ball;
        if (t < rel) {
          const h = qbHand(t);
          ball = { x: h.x, y: h.y, z: 0.55, rot: 0.2 };
        } else if (t < arrive) {
          const s = clamp((t - rel) / (arrive - rel));
          ball = {
            x: lerp(relPos.x, T.x, s), y: lerp(relPos.y, T.y, s) + Math.sin(Math.PI * s) * 0.28,
            z: lerp(0.55, 0.6, s) + 4 * 4.1 * s * (1 - s), rot: 0.4 + s * 10.5
          };
        } else if (mode === 'legal') {
          const hp = localToWorld(rb, rb.facing, 0.66, 0.12);
          ball = {
            x: hp.x, y: hp.y, z: lerp(0.58, 0.50, easeOutCubic(clamp((t - arrive) / 0.16))),
            rot: lerpAngle(10.9, rb.facing - 0.2, easeInOut(clamp((t - arrive) / 0.18)))
          };
        } else {
          const s = sampleLoose(dropTraj, arrive, t);
          ball = { x: s.x, y: s.y, z: s.z, rot: s.rot };
        }

        const fx = [];
        if (t < arrive) {
          const pulse = 0.5 + 0.5 * Math.sin(t * 7.5);
          fx.push({ type: 'ring', x: T.x, y: T.y, rx: 0.46 + 0.07 * pulse, ry: 0.31 + 0.05 * pulse, color: 'rgba(245,242,232,.62)', width: 0.045, alpha: 0.75 });
          fx.push({ type: 'dot', x: T.x, y: T.y, r: 0.055, color: 'rgba(245,242,232,.75)', alpha: 0.8 });
        }
        if (mode === 'legal') {
          if (t > key - 0.38) {
            const aa = clamp((t - (key - 0.38)) / 0.18);
            const pulse = 0.5 + 0.5 * Math.sin(t * 8.5);
            fx.push({ type: 'ring', x: handTarget.x, y: handTarget.y, z: 1.05, rx: 0.40 + 0.05 * pulse, ry: 0.40 + 0.05 * pulse, color: 'rgba(245,242,232,.95)', width: 0.075, alpha: 0.95 * aa });
            fx.push({ type: 'ring', x: handTarget.x, y: handTarget.y, z: 1.05, rx: 0.62 + 0.08 * pulse, ry: 0.62 + 0.08 * pulse, color: 'rgba(245,242,232,.55)', width: 0.045, alpha: 0.65 * aa });
          }
        } else {
          if (t > key - 0.34) {
            const aa = clamp((t - (key - 0.34)) / 0.16);
            const col = '#FFE04D';
            const pulse = 0.5 + 0.5 * Math.sin(t * 9);
            const r1x = (mode === 'obvious' ? 0.50 : 0.40) + 0.06 * pulse, r1y = (mode === 'obvious' ? 0.42 : 0.34) + 0.05 * pulse;
            const r2x = (mode === 'obvious' ? 0.76 : 0.62) + 0.08 * pulse, r2y = (mode === 'obvious' ? 0.64 : 0.52) + 0.06 * pulse;
            fx.push({ type: 'ring', x: handTarget.x, y: handTarget.y, z: 1.06, rx: r1x, ry: r1y, rot: rb.facing, color: 'rgba(6,10,8,.6)', width: 0.15, alpha: 0.9 * aa });
            fx.push({ type: 'ring', x: handTarget.x, y: handTarget.y, z: 1.06, rx: r1x, ry: r1y, rot: rb.facing, color: col, width: 0.085, alpha: 0.98 * aa });
            fx.push({ type: 'ring', x: handTarget.x, y: handTarget.y, z: 1.06, rx: r2x, ry: r2y, rot: rb.facing, color: col, width: 0.05, alpha: 0.7 * aa });
            const b = localToWorld(rb, rb.facing, -0.05, 0.08);
            fx.push({ type: 'line', x1: handTarget.x, y1: handTarget.y, x2: b.x, y2: b.y, z: 1.06, color: 'rgba(244,240,229,.95)', width: 0.07, alpha: 0.9 * aa });
            if (mode === 'obvious') fx.push({ type: 'arrow', x1: cb.x, y1: cb.y, x2: lerp(cb.x, rb.x, 0.85), y2: lerp(cb.y, rb.y, 0.85), z: 1.02, color: 'rgba(255,120,40,.95)', width: 0.085, alpha: 0.95 * aa, head: 0.24 });
          }
        }

        const particles = mode !== 'legal' && t >= arrive ? burstAt(dropBurst, t - arrive, T.x, T.y) : [];
        return { players: [qb, receiver, defender], ball, particles, marks: [], fx };
      }

      return {
        def, keyTime: key, replayStart, replayEnd, hitTimes,
        flagSpot: { x: 105.3, y: 47.25 },
        cameras: [
          { name: 'WIDE', x: 104.25, y: 46.5, zoom: 1.6 },
          { name: 'TIGHT', x: 104.9, y: 46.95, zoom: 2.55 }
        ],
        liveCamera: (t) => sampleCameraKeys(clamp(t, 0, dur), cameraKeys),
        sample
      };
    }
  };

  // ===========================================================================
  // SCENARIO 6 — HOLDING / BLINDSIDE BLOCK
  // legal : hands stay inside the defender's shoulder frame, then release
  // hold  : hands hook the jersey outside the frame as the defender disengages
  // ===========================================================================
  SCENARIOS.holding = {
    build(def) {
      const dur = def.duration, key = def.keyMomentTime * dur;
      const mode = def.params?.mode || (def.correctVerdict === 0 ? 'hold' : 'legal');
      const seed = def.params?.seed ?? 131;
      const handoffT = key - 1.05, engageT = key - 0.62, releaseT = key - 0.05;
      const rbStart = { x: 92.6, y: 50.05 }, rbMid = { x: 93.85, y: 50.2 }, rbKey = { x: 96.55, y: 50.76 }, rbEnd = { x: 98.6, y: 51.02 };
      const rbAt = (t) => {
        if (t <= handoffT) { const u = clamp(t / handoffT); return { x: lerp(rbStart.x, rbMid.x, u), y: lerp(rbStart.y, rbMid.y, u), facing: 0.18 }; }
        if (t <= key) { const u = clamp((t - handoffT) / (key - handoffT)); const e = u * 0.72 + smooth(u) * 0.28; return { x: lerp(rbMid.x, rbKey.x, e), y: lerp(rbMid.y, rbKey.y, e), facing: 0.26 }; }
        const u = easeOutCubic(clamp((t - key) / (dur - key)));
        return { x: lerp(rbKey.x, rbEnd.x, u), y: lerp(rbKey.y, rbEnd.y, u), facing: 0.26 };
      };
      const qbStart = { x: 92.15, y: 48.95 }, qbMesh = { x: 93.25, y: 49.48 };
      const qbAt = (t) => {
        if (t <= handoffT) { const u = easeInOut(clamp(t / handoffT)); return { x: lerp(qbStart.x, qbMesh.x, u), y: lerp(qbStart.y, qbMesh.y, u), facing: 0.38 }; }
        const u = easeInOut(clamp((t - handoffT) / (key - handoffT)));
        return { x: lerp(qbMesh.x, 92.65, u), y: lerp(qbMesh.y, 48.95, u), facing: 0.25 };
      };

      const dStart = { x: 98.35, y: 49.1 };
      const dKey = mode === 'obvious' ? { x: 97.18, y: 49.66 } : { x: 97.02, y: 49.62 };
      const dFaceKey = mode === 'obvious' ? 1.05 : 1.32;
      const handKey = mode === 'legal' ? { x: 96.55, y: 49.66 } : mode === 'obvious' ? { x: 96.42, y: 48.66 } : { x: 96.46, y: 48.95 };
      const handEngage = mode === 'legal' ? { x: 96.78, y: 49.62 } : { x: 96.62, y: 49.45 };
      const blockerKey = { x: handKey.x - 0.62, y: handKey.y - 0.05 };
      const blockerStart = { x: 94.35, y: 49.2 };

      const blockAt = (t) => {
        if (t <= engageT) { const u = clamp(t / engageT); const e = u * 0.6 + smooth(u) * 0.4; const uu = easeOutCubic(clamp((t - (engageT - 0.12)) / 0.12)); return { x: lerp(blockerStart.x, blockerKey.x, e) - 0.05 * uu, y: lerp(blockerStart.y, blockerKey.y, e) }; }
        return { x: blockerKey.x, y: blockerKey.y };
      };
      const handAt = (t) => {
        if (t < engageT) return null;
        const u = smooth(clamp((t - engageT) / (key - engageT)));
        return { x: lerp(handEngage.x, handKey.x, u), y: lerp(handEngage.y, handKey.y, u) };
      };
      const defAt = (t) => {
        if (t <= engageT) { const u = clamp(t / engageT); const e = u * 0.65 + smooth(u) * 0.35; return { x: lerp(dStart.x, dKey.x, e), y: lerp(dStart.y, dKey.y, e) }; }
        const u = smooth(clamp((t - engageT) / (key - engageT)));
        const dis = mode === 'obvious' ? 1.15 : 1;
        return { x: dKey.x + 0.06 * u * dis, y: dKey.y + 0.05 * u * dis };
      };
      const defFace = (t) => {
        const base = Math.PI - 0.05;
        if (mode === 'legal') return lerpAngle(base, 1.2, smooth(clamp((t - releaseT) / 0.16)));
        return lerpAngle(base, dFaceKey, smooth(clamp((t - engageT) / (key - engageT))));
      };

      const [replayStart, replayEnd] = windowAround(key, dur, def.replayLength ?? 1.8);
      const cameraKeys = [
        { at: 0, x: 93.7, y: 49.15, zoom: 1.12 },
        { at: dur * 0.45, x: 95.25, y: 49.7, zoom: 1.32 },
        { at: key, x: 96.1, y: 50.0, zoom: 1.55 },
        { at: dur, x: 97.2, y: 50.2, zoom: 1.62 }
      ];
      const scuff = makeBurst(seed * 3 + 2, 10, rbKey.x, rbKey.y + 0.2, { speed: 2.0, up: 1.4, life: 0.4, biasX: 0.8, biasY: 0.3, colors: TURF_COLORS });
      const pop = makeBurst(seed * 3 + 3, 7, handKey.x, handKey.y + 0.1, { speed: 1.5, up: 1.1, life: 0.32, size: 0.035, colors: CHALK_COLORS });

      function sample(t) {
        t = clamp(t, 0, dur);
        const rb = rbAt(t), qbp = qbAt(t);
        const ballW = localToWorld(rb, rb.facing, 0.62, 0.22);
        const ball = { x: ballW.x, y: ballW.y, z: 0.56, rot: rb.facing - 0.25 };
        const runner = {
          id: 'rb', number: '22', team: 'home', x: rb.x, y: rb.y, facing: rb.facing, hop: 0, stride: t * 14.2 + 0.3,
          armPose: 'run', reachBall: true, feet: null
        };
        const qb = {
          id: 'qb', number: '12', team: 'home', x: qbp.x, y: qbp.y, facing: qbp.facing, hop: 0, stride: t * 7 + 0.5,
          armPose: t < handoffT + 0.08 ? 'reach' : 'run', reachBall: t < handoffT + 0.08, feet: null
        };
        const bb = blockAt(t), db = defAt(t), dF = defFace(t), hnd = handAt(t);
        const blockerFace = Math.atan2(handKey.y - bb.y, handKey.x - bb.x);
        let blockerHand = null, blockerPose = 'reach';
        if (hnd) {
          if (mode === 'legal' && t > releaseT) { blockerHand = null; blockerPose = 'brace'; }
          else { blockerHand = hnd; blockerPose = 'reach'; }
        }
        const blocker = {
          id: 'ol', number: '68', team: 'home', x: bb.x, y: bb.y, facing: blockerFace, hop: 0, stride: t * 5.5 + 1.1,
          armPose: blockerPose, reachBall: false, handTarget: blockerHand, feet: null
        };
        let defHand = null;
        if (t >= engageT - 0.15) {
          if (mode === 'legal' && t > releaseT + 0.03) defHand = { x: rb.x - 0.42, y: rb.y - 0.04 };
          else defHand = hnd || handEngage;
        }
        const defender = {
          id: 'lb', number: '54', team: 'away', x: db.x, y: db.y, facing: dF, hop: mode === 'hold' ? 0.05 * Math.sin(Math.PI * clamp((t - engageT) / 0.35)) * (t > engageT && t < engageT + 0.35 ? 1 : 0) : 0,
          stride: t * 12 + 2.2, armPose: defHand ? 'reach' : 'run', reachBall: false, handTarget: defHand, feet: null
        };

        const fx = [];
        if (t > engageT - 0.25) {
          const aa = clamp((t - (engageT - 0.25)) / 0.2);
          fx.push({ type: 'ring', x: db.x, y: db.y, rx: 0.68, ry: 0.5, rot: dF, color: 'rgba(245,242,232,.55)', width: 0.035, dash: [0.14, 0.11], alpha: 0.85 * aa });
        }
        if (hnd && mode === 'legal' && t < releaseT) {
          fx.push({ type: 'ring', x: hnd.x, y: hnd.y, rx: 0.15, ry: 0.15, color: 'rgba(245,242,232,.68)', width: 0.04, alpha: 0.8 });
        }
        if (hnd && mode !== 'legal') {
          const aa = clamp((t - (engageT + 0.05)) / 0.3);
          const col = mode === 'obvious' ? '#FF6A1A' : '#FFD23F';
          fx.push({ type: 'ring', x: hnd.x, y: hnd.y, rx: mode === 'obvious' ? 0.30 : 0.23, ry: mode === 'obvious' ? 0.25 : 0.20, color: col, width: 0.06, alpha: 0.95 * aa });
          fx.push({ type: 'line', x1: hnd.x, y1: hnd.y, x2: db.x - 0.12, y2: db.y - 0.34, color: 'rgba(244,240,229,.85)', width: 0.04, alpha: 0.8 * aa });
          fx.push({ type: 'line', x1: hnd.x, y1: hnd.y, x2: db.x + 0.16, y2: db.y - 0.22, color: 'rgba(244,240,229,.85)', width: 0.04, alpha: 0.8 * aa });
          fx.push({ type: 'arrow', x1: db.x + 0.1, y1: db.y + 0.05, x2: db.x + 0.62, y2: db.y + 0.22, color: 'rgba(245,242,232,.45)', width: 0.04, alpha: 0.75 * aa, head: 0.18 });
        }

        const particles = [].concat(
          burstAt(pop, t - engageT, handKey.x, handKey.y + 0.1),
          burstAt(scuff, t - key, rbKey.x, rbKey.y + 0.2)
        );
        const marks = t >= key ? [{ x: rbKey.x - 0.18, y: rbKey.y + 0.3, rx: 0.34, ry: 0.2, rot: 0.25, strength: 0.8 }] : [];
        return { players: [qb, runner, blocker, defender], ball, particles, marks, fx };
      }

      return {
        def, keyTime: key, replayStart, replayEnd, hitTimes: [engageT],
        flagSpot: { x: handKey.x + 0.98, y: handKey.y + 0.42 },
        cameras: [
          { name: 'WIDE', x: 96.0, y: 49.25, zoom: 1.65 },
          { name: 'TRENCH', x: 96.45, y: 49.65, zoom: 3.45 }
        ],
        liveCamera: (t) => sampleCameraKeys(clamp(t, 0, dur), cameraKeys),
        sample
      };
    }
  };

  // ===========================================================================
  // SCENARIO 7 — TUCK / FORWARD PASS vs. STRIP-SACK
  // incomplete: arm is driving forward with control when the ball comes out
  // fumble    : arm is still cocked back when the ball is knocked loose
  // ===========================================================================
  SCENARIOS.stripSack = {
    build(def) {
      const dur = def.duration, key = def.keyMomentTime * dur;
      const mode = def.params?.mode || (def.correctVerdict === 0 ? 'incomplete' : 'fumble');
      const seed = def.params?.seed ?? 151;
      const isIncomplete = mode === 'incomplete';
      const sepT = key - (mode === 'obvious' ? 0.20 : 0.075);
      const contactT = key;
      const qbFace = 0.05;
      const qbAt = (t) => {
        const recoil = isIncomplete ? 0 : (mode === 'obvious' ? 0.11 : 0.06) * easeOutCubic(clamp((t - (key - 0.04)) / 0.22));
        return {
          x: 96.15 - recoil + (isIncomplete ? 0.08 * smooth(clamp(t / key)) : 0),
          y: 47.1 + (isIncomplete ? 0.04 * smooth(clamp(t / key)) : 0),
          facing: qbFace - recoil * 1.3
        };
      };
      const chestH = { x: 0.30, y: 0.40 };
      function armAt(t) {
        if (t < key - 0.55) return chestH;
        if (t < key - 0.30) { const u = smooth(clamp((t - (key - 0.55)) / 0.25)); return { x: lerp(0.30, -0.16, u), y: lerp(0.40, 0.64, u) }; }
        if (isIncomplete) {
          if (t < sepT) { const u = easeInQuad(clamp((t - (key - 0.30)) / (sepT - (key - 0.30)))); return { x: lerp(-0.16, 0.92, u), y: lerp(0.64, 0.20, u) }; }
          const u = easeOutCubic(clamp((t - sepT) / 0.13));
          return { x: lerp(0.92, 1.04, u), y: lerp(0.20, 0.24, u) };
        }
        const u = easeOutCubic(clamp((t - (key - 0.30)) / 0.30));
        return { x: lerp(-0.16, -0.22, u), y: lerp(0.64, 0.74, u) };
      }
      const offAt = () => isIncomplete ? { x: 0.34, y: -0.42 } : { x: 0.42, y: -0.46 };
      const handWorld = (t) => { const b = qbAt(t); const a = armAt(t); return localToWorld(b, b.facing, a.x, a.y); };
      const sepBody = qbAt(sepT);
      const sepHand = localToWorld(sepBody, sepBody.facing, armAt(sepT).x, armAt(sepT).y);
      const looseVel = isIncomplete ? { x: 5.2, y: 0.3, z: 1.15 } : mode === 'obvious' ? { x: -4.4, y: 1.9, z: 2.8 } : { x: -3.9, y: 1.6, z: 2.55 };
      const traj = buildLooseBall(sepT, { x: sepHand.x, y: sepHand.y, z: 0.57, rot: sepBody.facing + 0.15 }, looseVel, dur - sepT + 0.25);

      const hit = localToWorld(qbAt(key), qbAt(key).facing, 0.54, 0.42);
      const rKey = { x: hit.x + 0.52, y: hit.y - 0.52 };
      const rStart = { x: 100.35, y: 44.65 };
      const rAt = (t) => {
        if (t <= key) { const u = clamp(t / key); const e = u * 0.6 + smooth(u) * 0.4; return { x: lerp(rStart.x, rKey.x, e), y: lerp(rStart.y, rKey.y, e) }; }
        const u = easeOutCubic(clamp((t - key) / 0.55));
        return { x: rKey.x + (isIncomplete ? 0.36 : 0.14) * u, y: rKey.y + (isIncomplete ? 0.05 : -0.04) * u };
      };
      const rusherTarget = (t) => {
        if (t < key - 0.34) return null;
        if (t <= key + 0.22) return hit;
        const u = clamp((t - (key + 0.22)) / 0.3);
        const q = qbAt(t);
        return { x: lerp(hit.x, q.x + 0.3, u), y: lerp(hit.y, q.y + 0.2, u) };
      };
      const pop = makeBurst(seed * 5 + 2, 6, hit.x, hit.y, { speed: 1.2, up: 1.0, life: 0.26, size: 0.035, colors: CHALK_COLORS });

      const [replayStart, replayEnd] = windowAround(key, dur, def.replayLength ?? 1.8);
      const cameraKeys = [
        { at: 0, x: 96.2, y: 46.8, zoom: 1.18 },
        { at: dur * 0.45, x: 96.35, y: 46.95, zoom: 1.42 },
        { at: key, x: 96.65, y: 47.05, zoom: 1.72 },
        { at: dur, x: 96.7, y: 47.08, zoom: 1.78 }
      ];

      function sample(t) {
        t = clamp(t, 0, dur);
        const q = qbAt(t);
        const qb = {
          id: 'qb', number: '12', team: 'home', x: q.x, y: q.y, facing: q.facing, hop: 0, stride: t * 6 + 0.6,
          armPose: 'run', reachBall: false, armOverride: { right: armAt(t), left: offAt() }, feet: null
        };
        let ball;
        if (t < sepT) {
          const h = handWorld(t);
          ball = { x: h.x, y: h.y, z: 0.56, rot: q.facing + 0.52 };
        } else {
          const s = sampleLoose(traj, sepT, t);
          ball = { x: s.x, y: s.y, z: s.z, rot: s.rot };
        }
        const rp = rAt(t), rt = rusherTarget(t);
        const rHop = mode === 'obvious' ? 0.16 * Math.sin(Math.PI * clamp((t - (key - 0.32)) / 0.4)) * (t > key - 0.32 && t < key + 0.08 ? 1 : 0) : 0;
        const edge = {
          id: 'edge', number: '55', team: 'away', x: rp.x, y: rp.y, facing: Math.atan2(hit.y - rp.y, hit.x - rp.x), hop: rHop,
          stride: t * 13.6 + 1.8, armPose: t > key - 0.34 ? 'reach' : 'run', reachBall: false, handTarget: rt, feet: null
        };
        const ol = {
          id: 'ol', number: '70', team: 'home', x: 95.42 + 0.03 * Math.sin(t * 2.2), y: 48.5, facing: 0.22, hop: 0, stride: t * 5 + 1.2,
          armPose: 'run', reachBall: false, feet: null
        };
        const d2 = easeInOut(clamp(t / dur));
        const edge2 = {
          id: 'e2', number: '91', team: 'away', x: lerp(99.15, 97.55, d2), y: lerp(44.05, 45.62, d2),
          facing: Math.atan2(46.9 - 45.62, 96.2 - 97.55), hop: 0, stride: t * 12 + 1.0, armPose: 'run', reachBall: false, feet: null
        };

        const fx = [];
        if (t >= sepT) {
          const aa = clamp((t - sepT) / 0.1) * clamp(1 - (t - (key + 0.6)) / 0.4);
          if (isIncomplete) {
            fx.push({ type: 'arrow', x1: sepHand.x, y1: sepHand.y, x2: ball.x + 0.28, y2: ball.y, color: 'rgba(245,242,232,.85)', width: 0.055, alpha: clamp(aa, 0, 1), head: 0.22 });
            fx.push({ type: 'ring', x: sepHand.x, y: sepHand.y, rx: 0.2, ry: 0.2, color: 'rgba(245,242,232,.6)', width: 0.04, alpha: 0.7 * clamp(aa, 0, 1) });
          } else {
            fx.push({ type: 'ring', x: ball.x, y: ball.y, rx: 0.24, ry: 0.24, color: mode === 'obvious' ? '#FF6A1A' : '#FFD23F', width: 0.055, alpha: 0.9 * clamp(aa, 0, 1) });
            fx.push({ type: 'arrow', x1: sepHand.x, y1: sepHand.y, x2: ball.x, y2: ball.y, color: 'rgba(255,106,26,.8)', width: 0.05, alpha: 0.85 * clamp(aa, 0, 1), head: 0.2 });
          }
        }
        if (t > key - 0.3) {
          const aa = clamp((t - (key - 0.3)) / 0.14);
          fx.push({ type: 'ring', x: hit.x, y: hit.y, rx: mode === 'obvious' ? 0.3 : 0.24, ry: mode === 'obvious' ? 0.26 : 0.21, color: isIncomplete ? 'rgba(245,242,232,.65)' : '#FFD23F', width: 0.05, alpha: 0.85 * aa });
        }
        const particles = burstAt(pop, t - (key - 0.02), hit.x, hit.y);
        return { players: [qb, ol, edge2, edge], ball, particles, marks: [], fx };
      }

      return {
        def, keyTime: key, replayStart, replayEnd, hitTimes: [contactT],
        cameras: [
          { name: 'WIDE', x: 96.75, y: 46.95, zoom: 1.72 },
          { name: 'SIDE QB', x: 96.7, y: 47.05, zoom: 3.3 }
        ],
        liveCamera: (t) => sampleCameraKeys(clamp(t, 0, dur), cameraKeys),
        sample
      };
    }
  };

  // ===========================================================================
  // SCENARIO 8 — PUNT AT THE 1 (DOWNED vs. TOUCHBACK)
  // touchback: a trailing heel grazes the white goal line while batting the ball
  // downed   : cleats and hands stay strictly in the field of play
  // ===========================================================================
  SCENARIOS.puntAtOne = {
    build(def) {
      const dur = def.duration, key = def.keyMomentTime * dur;
      const mode = def.params?.mode || (def.correctVerdict === 1 ? 'touchback' : 'downed');
      const seed = def.params?.seed ?? 171;
      const lineInnerX = FIELD.goalX - 0.12;
      const edgeDelta = mode === 'touchback' ? 0.06 : mode === 'downed' ? -0.12 : -0.55;
      const shoeAngLow = Math.PI + 0.12, shoeAngHigh = Math.PI - 0.1;
      const heelLow = (SHOE_LEN / 2) * Math.abs(Math.cos(shoeAngLow));
      const footLowX = lineInnerX + edgeDelta - heelLow;
      const footHighX = footLowX - 0.14;
      const footLowY = 52.24, footHighY = 50.86;
      const bodyKey = { x: 99.33, y: 51.55 };
      const gunFace = 2.86;
      const diveT = key - 0.5;
      const gStart = { x: 100.95, y: 49.85 }, gReady = { x: 99.65, y: 51.22 };
      const gunAt = (t) => {
        if (t < diveT) { const u = clamp(t / diveT); const e = u * 0.7 + smooth(u) * 0.3; return { x: lerp(gStart.x, gReady.x, e), y: lerp(gStart.y, gReady.y, e), facing: 2.35 }; }
        const u = smooth(clamp((t - diveT) / (key - diveT)));
        const after = easeOutCubic(clamp((t - key) / (dur - key)));
        return { x: lerp(gReady.x, bodyKey.x, u) + 0.06 * after, y: lerp(gReady.y, bodyKey.y, u) + 0.03 * after, facing: lerpAngle(2.35, gunFace, u) };
      };
      const gunFeet = (t) => {
        if (t < diveT) return null;
        const k = smooth(clamp((t - diveT) / (key - diveT)));
        return [
          { x: lerp(gReady.x - 0.02, footHighX, k), y: lerp(gReady.y - 0.38, footHighY, k), angle: lerpAngle(2.35, shoeAngHigh, k) },
          { x: lerp(gReady.x + 0.10, footLowX, k), y: lerp(gReady.y + 0.28, footLowY, k), angle: lerpAngle(2.6, shoeAngLow, k) }
        ];
      };

      const t1 = key - 0.85, t2 = key - 0.02;
      const S = { x: 92.2, y: 48.2 }, L1 = { x: 98.28, y: 51.52 }, L2 = { x: 98.74, y: 51.82 }, L3 = { x: 99.5, y: 51.98 };
      function ballPre(t) {
        if (t < t1) {
          const s = clamp(t / t1);
          return { x: lerp(S.x, L1.x, s), y: lerp(S.y, L1.y, s), z: lerp(6.4, 0.28, s) + 4 * 1.0 * s * (1 - s), rot: 0.4 + s * 5.5 };
        }
        if (t < t2) {
          const p = clamp((t - t1) / (t2 - t1));
          return { x: lerp(L1.x, L2.x, p), y: lerp(L1.y, L2.y, p), z: 0.28 + 4 * 1.15 * p * (1 - p), rot: 6 + p * 5.2 };
        }
        const p = clamp((t - t2) / 0.55);
        return { x: lerp(L2.x, L3.x, p), y: lerp(L2.y, L3.y, p), z: 0.28 + 4 * 0.42 * p * (1 - p), rot: 11.2 + p * 2.2 };
      }
      const keyBall = ballPre(key);
      const batTraj = buildLooseBall(key, { x: keyBall.x, y: keyBall.y, z: keyBall.z, rot: keyBall.rot }, { x: -4.4, y: -1.2, z: 2.5 }, dur - key + 0.3);
      const batPoint = { x: keyBall.x, y: keyBall.y - keyBall.z * 0.55 };
      const handTargetAt = (t) => {
        if (t < diveT - 0.08 || t > key + 0.36) return null;
        if (t <= key) { const b = ballPre(t); return { x: b.x, y: b.y - b.z * 0.55 }; }
        const u = easeOutCubic(clamp((t - key) / 0.36));
        return { x: lerp(batPoint.x, bodyKey.x - 0.2, u), y: lerp(batPoint.y, bodyKey.y - 0.1, u) };
      };
      const landBurst = makeBurst(seed * 3 + 6, 8, L1.x, L1.y, { speed: 1.5, up: 1.1, life: 0.34, colors: TURF_COLORS, biasX: 0.6, biasY: 0.3 });
      const batBurst = makeBurst(seed * 3 + 5, 9, L2.x, L2.y, { speed: 1.8, up: 1.3, life: 0.36, colors: CHALK_COLORS.concat(['#E8E3D4']), biasX: -0.5, biasY: -0.2 });
      const mateAt = (t) => { const u = clamp(t / dur); const e = u * 0.75 + smooth(u) * 0.25; return { x: lerp(96.6, 97.85, e), y: lerp(48.95, 50.15, e), facing: 0.5 }; };

      const [replayStart, replayEnd] = windowAround(key, dur, def.replayLength ?? 1.8);
      const cameraKeys = [
        { at: 0, x: 96.2, y: 47.9, zoom: 1.08 },
        { at: dur * 0.32, x: 97.35, y: 49.2, zoom: 1.22 },
        { at: dur * 0.62, x: 98.55, y: 50.3, zoom: 1.46 },
        { at: key, x: 99.05, y: 50.65, zoom: 1.68 },
        { at: dur, x: 99.15, y: 50.72, zoom: 1.72 }
      ];

      function sample(t) {
        t = clamp(t, 0, dur);
        const gp = gunAt(t), ht = handTargetAt(t), mp = mateAt(t);
        const ball = t < key ? ballPre(t) : (() => { const s = sampleLoose(batTraj, key, t); return { x: s.x, y: s.y, z: s.z, rot: s.rot }; })();
        const gunner = {
          id: 'gun', number: '28', team: 'home', x: gp.x, y: gp.y, facing: gp.facing,
          hop: t >= diveT ? 0.10 * Math.sin(Math.PI * clamp((t - diveT) / (key - diveT))) : 0,
          stride: t * 13.5 + 1.0, armPose: ht ? 'reach' : (t > key + 0.32 ? 'brace' : 'run'), reachBall: false, handTarget: ht, feet: gunFeet(t)
        };
        const mate = { id: 'cov', number: '24', team: 'home', x: mp.x, y: mp.y, facing: mp.facing, hop: 0, stride: t * 12.8 + 2.4, armPose: 'run', reachBall: false, feet: null };

        const fx = [];
        const aa = clamp((t - (key - 0.45)) / 0.25);
        if (aa > 0) {
          const col = mode === 'touchback' ? '#FF6A1A' : 'rgba(245,242,232,.85)';
          fx.push({ type: 'ring', x: footLowX + 0.02, y: footLowY + 0.02, rx: 0.27, ry: 0.23, rot: shoeAngLow, color: col, width: 0.055, alpha: 0.95 * aa });
          fx.push({ type: 'ring', x: lineInnerX + edgeDelta, y: footLowY, rx: 0.11, ry: 0.11, color: col, width: 0.05, alpha: 0.95 * aa });
          fx.push({ type: 'dot', x: lineInnerX + edgeDelta, y: footLowY, r: 0.045, color: col, alpha: 0.95 * aa });
        }
        const particles = [].concat(
          burstAt(landBurst, t - t1, L1.x, L1.y),
          burstAt(batBurst, t - key, L2.x, L2.y)
        );
        const marks = t >= key ? [{ x: L2.x - 0.06, y: L2.y + 0.08, rx: 0.3, ry: 0.18, rot: 0.3, strength: 0.8 }] : [];
        return { players: [mate, gunner], ball, particles, marks, fx };
      }

      return {
        def, keyTime: key, replayStart, replayEnd, hitTimes: [key],
        cameras: [
          { name: 'WIDE', x: 98.5, y: 49.95, zoom: 1.7 },
          { name: 'PYLON', x: 100.0, y: 51.72, zoom: 2.95 }
        ],
        liveCamera: (t) => sampleCameraKeys(clamp(t, 0, dur), cameraKeys),
        sample
      };
    }
  };

  // ===========================================================================
  // SCENARIO 9 — ROUGHING THE PASSER
  // legal: clean simultaneous hit driven by momentum as the ball comes out
  // late : clear gap after release before the shove arrives
  // obvious: late helmet-to-helmet hit with a full bodyweight drive
  // ===========================================================================
  SCENARIOS.roughingPasser = {
    build(def) {
      const dur = def.duration, key = def.keyMomentTime * dur;
      const mode = def.params?.mode || (def.correctVerdict === 0 ? 'late' : 'legal');
      const seed = def.params?.seed ?? 191;
      const lead = mode === 'legal' ? 0.035 : mode === 'late' ? 0.24 : 0.46;
      const releaseT = key - lead;
      const contactT = key;
      const arriveT = key + 0.55;
      const T = { x: 103.25, y: 49.15 };
      const RcatchFace = -2.2;
      const rc = localToWorld({ x: 0, y: 0 }, RcatchFace, 0.66, 0.1);
      const Rcatch = { x: T.x - rc.x, y: T.y - rc.y };
      const Rstart = { x: 100.25, y: 47.05 };
      const routeFace = Math.atan2(Rcatch.y - Rstart.y, Rcatch.x - Rstart.x);
      const qbBase = { x: 96.12, y: 46.55 };
      const qbFace = 0.36;
      const qbAt = (t) => {
        const hit = clamp((t - (key - 0.03)) / 0.28);
        const shove = mode === 'legal' ? 0 : (mode === 'late' ? 0.16 : 0.30) * easeOutCubic(hit);
        return { x: qbBase.x - shove + 0.05 * smooth(clamp(t / key)), y: qbBase.y - shove * 0.45 + 0.02 * Math.sin(t * 2), facing: qbFace - shove * 0.5 };
      };
      const handAt = (t) => {
        const cockT = releaseT - 0.22;
        if (t < cockT - 0.2) return { x: 0.32, y: 0.38 };
        if (t < cockT) { const u = smooth(clamp((t - (cockT - 0.2)) / 0.2)); return { x: lerp(0.32, -0.12, u), y: lerp(0.38, 0.62, u) }; }
        if (t < releaseT) { const u = easeInOut(clamp((t - cockT) / (releaseT - cockT))); return { x: lerp(-0.12, 0.86, u), y: lerp(0.62, 0.22, u) }; }
        const u = easeOutCubic(clamp((t - releaseT) / 0.14));
        return { x: lerp(0.86, 0.99, u), y: lerp(0.22, 0.28, u) };
      };
      const handW = (t) => { const b = qbAt(t); const h = handAt(t); return localToWorld(b, b.facing, h.x, h.y); };
      const relBody = qbAt(releaseT);
      const relPos = localToWorld(relBody, relBody.facing, handAt(releaseT).x, handAt(releaseT).y);

      function ballAt(t) {
        if (t < releaseT) { const h = handW(t); return { x: h.x, y: h.y, z: 0.56, rot: qbAt(t).facing + 0.35 }; }
        if (t < arriveT) {
          const s = clamp((t - releaseT) / (arriveT - releaseT));
          return { x: lerp(relPos.x, T.x, s), y: lerp(relPos.y, T.y, s) + Math.sin(Math.PI * s) * 0.24, z: lerp(0.56, 0.62, s) + 4 * 2.6 * s * (1 - s), rot: 0.5 + s * 9.5 };
        }
        const hp = localToWorld(Rcatch, RcatchFace, 0.66, 0.1);
        const u = easeOutCubic(clamp((t - arriveT) / 0.16));
        return { x: hp.x + 0.10 * u, y: hp.y - 0.05 * u, z: lerp(0.60, 0.52, u), rot: lerpAngle(10, RcatchFace - 0.2, easeInOut(clamp((t - arriveT) / 0.18))) };
      }
      const recvAt = (t) => {
        if (t < arriveT - 0.14) {
          const u = clamp(t / (arriveT - 0.14));
          const e = u * 0.68 + smooth(u) * 0.32;
          const p = { x: lerp(Rstart.x, Rcatch.x, e), y: lerp(Rstart.y, Rcatch.y, e) };
          const turn = smooth(clamp((t - (arriveT - 0.62)) / 0.44));
          return { x: p.x, y: p.y, facing: lerpAngle(routeFace, RcatchFace, turn) };
        }
        const drift = easeOutCubic(clamp((t - arriveT) / (dur - arriveT)));
        return { x: Rcatch.x + 0.18 * drift, y: Rcatch.y - 0.10 * drift, facing: RcatchFace };
      };

      const qbk = qbAt(key);
      const hitPoint = localToWorld(qbk, qbk.facing, mode === 'legal' ? 0.38 : mode === 'obvious' ? 0.56 : 0.44, mode === 'legal' ? 0.12 : mode === 'obvious' ? 0.34 : 0.24);
      const dKey = { x: hitPoint.x + 0.56, y: hitPoint.y - 0.40 };
      const dStart = { x: 100.3, y: 43.55 };
      const dAt = (t) => {
        if (t <= key) { const u = clamp(t / key); const e = u * 0.58 + smooth(u) * 0.42; return { x: lerp(dStart.x, dKey.x, e), y: lerp(dStart.y, dKey.y, e) }; }
        const u = easeOutCubic(clamp((t - key) / (dur - key)));
        if (mode === 'legal') { const q = qbAt(t); return { x: q.x + (dKey.x - qbBase.x) * 0.9, y: q.y + (dKey.y - qbBase.y) * 0.9 }; }
        return { x: dKey.x + 0.20 * u, y: dKey.y + 0.08 * u };
      };
      const hitBurst = makeBurst(seed * 4 + 1, 10, hitPoint.x, hitPoint.y, { speed: 2.2, up: 1.5, life: 0.34, size: 0.035, colors: CHALK_COLORS.concat(['#FFD23F']) });

      const [replayStart, replayEnd] = windowAround(key, dur, def.replayLength ?? 1.8);
      const cameraKeys = [
        { at: 0, x: 95.3, y: 46.1, zoom: 1.08 },
        { at: dur * 0.4, x: 95.9, y: 46.5, zoom: 1.25 },
        { at: key, x: 96.6, y: 46.85, zoom: 1.55 },
        { at: dur, x: 96.9, y: 47.0, zoom: 1.62 }
      ];

      function sample(t) {
        t = clamp(t, 0, dur);
        const q = qbAt(t), ball = ballAt(t), rb = recvAt(t);
        const qb = {
          id: 'qb', number: '12', team: 'home', x: q.x, y: q.y, facing: q.facing, hop: 0, stride: t * 6 + 0.6,
          armPose: 'run', reachBall: false, armOverride: { right: handAt(t), left: { x: 0.32, y: -0.42 } }, feet: null
        };
        const receiver = {
          id: 'wr', number: '88', team: 'home', x: rb.x, y: rb.y, facing: rb.facing, hop: 0.08 * Math.sin(Math.PI * clamp((t - (arriveT - 0.34)) / 0.42)) * (t > arriveT - 0.34 && t < arriveT + 0.08 ? 1 : 0),
          stride: t * 12.8 + 0.9, armPose: t > arriveT - 0.36 ? 'reach' : 'run', reachBall: t > arriveT - 0.36, feet: null
        };
        const dp = dAt(t);
        const defender = {
          id: 'edge', number: '55', team: 'away', x: dp.x, y: dp.y, facing: Math.atan2(hitPoint.y - dp.y, hitPoint.x - dp.x),
          hop: mode === 'obvious' ? 0.26 * Math.sin(Math.PI * clamp((t - (key - 0.4)) / 0.5)) * (t > key - 0.4 && t < key + 0.1 ? 1 : 0) : mode === 'legal' ? 0.07 * Math.sin(Math.PI * clamp((t - (key - 0.2)) / 0.3)) * (t > key - 0.2 && t < key + 0.1 ? 1 : 0) : 0,
          stride: t * 13.4 + 1.6, armPose: t > key - 0.32 ? 'reach' : 'run', reachBall: false,
          handTarget: t > key - 0.3 ? hitPoint : null, feet: null
        };
        const ol = {
          id: 'ol', number: '70', team: 'home', x: 95.25, y: 48.05, facing: 0.4, hop: 0, stride: t * 5.2 + 1.1,
          armPose: 'run', reachBall: false, feet: null
        };

        const fx = [];
        if (t > releaseT + 0.01) {
          const tr = clamp((t - releaseT) / 0.06);
          fx.push({ type: 'line', x1: relPos.x, y1: relPos.y, x2: ball.x, y2: ball.y, color: 'rgba(245,242,232,.4)', width: 0.04, dash: [0.13, 0.13], alpha: 0.8 * tr });
        }
        const aa = clamp((t - (key - 0.3)) / 0.15);
        if (aa > 0) {
          const col = mode === 'legal' ? 'rgba(245,242,232,.72)' : mode === 'late' ? '#FFD23F' : '#FF6A1A';
          fx.push({ type: 'ring', x: hitPoint.x, y: hitPoint.y, rx: mode === 'obvious' ? 0.34 : 0.25, ry: mode === 'obvious' ? 0.29 : 0.22, color: col, width: 0.055, alpha: 0.92 * aa });
          if (mode === 'obvious') {
            fx.push({ type: 'ring', x: hitPoint.x, y: hitPoint.y, rx: 0.48, ry: 0.4, color: '#FF6A1A', width: 0.045, alpha: 0.62 * aa });
            for (let i = 0; i < 6; i++) {
              const an = i * Math.PI / 3 + 0.25;
              fx.push({ type: 'line', x1: hitPoint.x + Math.cos(an) * 0.52, y1: hitPoint.y + Math.sin(an) * 0.44, x2: hitPoint.x + Math.cos(an) * 0.7, y2: hitPoint.y + Math.sin(an) * 0.6, color: '#FF6A1A', width: 0.05, alpha: 0.8 * aa });
            }
          }
          if (mode !== 'legal') fx.push({ type: 'arrow', x1: dp.x, y1: dp.y, x2: lerp(dp.x, hitPoint.x, 0.92), y2: lerp(dp.y, hitPoint.y, 0.92), color: mode === 'obvious' ? 'rgba(255,106,26,.8)' : 'rgba(255,210,63,.8)', width: 0.055, alpha: 0.82 * aa, head: 0.2 });
        }
        const particles = burstAt(hitBurst, t - key, hitPoint.x, hitPoint.y);
        return { players: [qb, ol, receiver, defender], ball, particles, marks: [], fx };
      }

      return {
        def, keyTime: key, replayStart, replayEnd, hitTimes: [contactT],
        flagSpot: { x: hitPoint.x + 0.68, y: hitPoint.y + 0.62 },
        cameras: [
          { name: 'WIDE', x: 96.7, y: 47.15, zoom: 1.66 },
          { name: 'POCKET', x: 97.25, y: 47.25, zoom: 2.3 }
        ],
        liveCamera: (t) => sampleCameraKeys(clamp(t, 0, dur), cameraKeys),
        sample
      };
    }
  };

  // ===========================================================================
  // SCENARIO 10 — SIDELINE RECOVERY (LOOSE BALL)
  // turnover: recovering defender secures control while fully in bounds
  // oob     : a trailing toe/knee touches the white sideline before control
  // ===========================================================================
  SCENARIOS.sidelineRecovery = {
    build(def) {
      const dur = def.duration, key = def.keyMomentTime * dur;
      const mode = def.params?.mode || (def.correctVerdict === 0 ? 'turnover' : 'obvious');
      const seed = def.params?.seed ?? 211;
      const lineInner = FIELD.sidelineY - 0.12;
      const edgeTarget = mode === 'turnover' ? lineInner - 0.14 : mode === 'oob' ? lineInner + 0.06 : lineInner + 0.42;
      const bodyBaseY = mode === 'obvious' ? 52.58 : 52.35;
      const homeKey = { x: mode === 'obvious' ? 105.78 : 105.85, y: bodyBaseY };
      const awayKey = { x: 107.02, y: bodyBaseY - 0.12 };
      const ballKey = { x: 106.42, y: bodyBaseY + 0.38 };
      const homeFace = 0.72, shoeAngOut = 1.12;
      const heelHalfY = (SHOE_LEN / 2) * Math.abs(Math.sin(shoeAngOut));
      const footOut = { x: homeKey.x + 0.31, y: edgeTarget - heelHalfY, angle: shoeAngOut };
      const footIn = { x: homeKey.x + 0.06, y: edgeTarget - heelHalfY - 0.36, angle: shoeAngOut - 0.12 };

      const hStart = { x: 103.95, y: 50.85 }, hCrouch = { x: 105.15, y: 51.55 };
      const homeAt = (t) => {
        if (t <= key - 0.42) { const u = clamp(t / (key - 0.42)); const e = u * 0.68 + smooth(u) * 0.32; return { x: lerp(hStart.x, hCrouch.x, e), y: lerp(hStart.y, hCrouch.y, e), facing: 0.66 }; }
        const u = smooth(clamp((t - (key - 0.42)) / 0.42));
        const after = easeOutCubic(clamp((t - key) / (dur - key)));
        return { x: lerp(hCrouch.x, homeKey.x, u) + 0.05 * after, y: lerp(hCrouch.y, homeKey.y, u) + 0.02 * after, facing: lerpAngle(0.66, homeFace, u) };
      };
      const homeHop = (t) => { const t0 = key - 0.42, t1 = key + 0.02; if (t <= t0 || t >= t1) return 0; return 0.20 * Math.sin(Math.PI * clamp((t - t0) / (t1 - t0))); };
      const homeFeet = (t) => {
        if (t < key - 0.42) return null;
        const k = smooth(clamp((t - (key - 0.42)) / 0.42));
        return [
          { x: lerp(hCrouch.x - 0.18, footIn.x, k), y: lerp(hCrouch.y - 0.16, footIn.y, k), angle: lerpAngle(0.7, footIn.angle, k) },
          { x: lerp(hCrouch.x + 0.02, footOut.x, k), y: lerp(hCrouch.y + 0.12, footOut.y, k), angle: lerpAngle(0.9, footOut.angle, k) }
        ];
      };
      const aStart = { x: 107.95, y: 50.75 }, aCrouch = { x: 107.38, y: 51.62 };
      const aFaceKey = Math.atan2(ballKey.y - awayKey.y, ballKey.x - awayKey.x);
      const awayAt = (t) => {
        if (t <= key - 0.38) { const u = clamp(t / (key - 0.38)); const e = u * 0.66 + smooth(u) * 0.34; return { x: lerp(aStart.x, aCrouch.x, e), y: lerp(aStart.y, aCrouch.y, e), facing: 2.45 }; }
        const u = smooth(clamp((t - (key - 0.38)) / 0.38));
        const after = easeOutCubic(clamp((t - key) / (dur - key)));
        return { x: lerp(aCrouch.x, awayKey.x, u) - 0.05 * after, y: lerp(aCrouch.y, awayKey.y, u) + 0.02 * after, facing: lerpAngle(2.45, aFaceKey, u) };
      };
      const awayHop = (t) => { const t0 = key - 0.38, t1 = key + 0.03; if (t <= t0 || t >= t1) return 0; return 0.17 * Math.sin(Math.PI * clamp((t - t0) / (t1 - t0))); };

      const rollStart = { x: 104.35, y: 49.55 };
      function ballRoll(t) {
        const u = clamp(t / key);
        const e = u * 0.82 + smooth(u) * 0.18;
        return { x: lerp(rollStart.x, ballKey.x, e), y: lerp(rollStart.y, ballKey.y, e), z: 0.28 + Math.abs(Math.sin(u * Math.PI * 3.2)) * 0.62 * (1 - u * 0.72), rot: 0.4 + u * 15 };
      }
      const secureT = key - 0.04;
      const outTraj = buildLooseBall(key, { x: ballKey.x, y: ballKey.y, z: 0.30, rot: 4.2 }, { x: 0.9, y: 2.4, z: 1.15 }, dur - key + 0.2);
      function ballAt(t) {
        if (mode === 'turnover') {
          if (t < secureT) return ballRoll(Math.min(t, key));
          const rb = homeAt(t);
          const hp = localToWorld(rb, rb.facing, 0.66, 0.16);
          const u = easeOutCubic(clamp((t - secureT) / 0.14));
          const r0 = ballRoll(secureT);
          return { x: lerp(r0.x, hp.x, u), y: lerp(r0.y, hp.y, u), z: lerp(r0.z, 0.42, u), rot: lerpAngle(r0.rot, rb.facing - 0.2, u) };
        }
        if (t < key) return ballRoll(t);
        const s = sampleLoose(outTraj, key, t);
        return { x: s.x, y: s.y, z: s.z, rot: s.rot };
      }
      const chaserAt = (t) => { const u = clamp(t / dur); const e = u * 0.7 + smooth(u) * 0.3; return { x: lerp(103.2, 104.8, e), y: lerp(49.0, 50.6, e), facing: 0.62 }; };
      const chalk = makeBurst(seed * 3 + 1, 14, footOut.x, footOut.y, { speed: 1.9, up: 1.3, life: 0.42, colors: CHALK_COLORS.concat(['#E8E3D4', '#E8E3D4']), biasX: 0.3, biasY: 0.8 });
      const rollPop = makeBurst(seed * 3 + 2, 8, ballKey.x, ballKey.y, { speed: 1.5, up: 1.1, life: 0.34, colors: TURF_COLORS });

      const [replayStart, replayEnd] = windowAround(key, dur, def.replayLength ?? 1.8);
      const cameraKeys = [
        { at: 0, x: 104.4, y: 49.8, zoom: 1.2 },
        { at: dur * 0.4, x: 105.2, y: 50.7, zoom: 1.36 },
        { at: key, x: 105.9, y: 51.4, zoom: 1.6 },
        { at: dur, x: 106.05, y: 51.55, zoom: 1.66 }
      ];

      function sample(t) {
        t = clamp(t, 0, dur);
        const ball = ballAt(t), hp = homeAt(t), ap = awayAt(t), cp = chaserAt(t);
        const hTarget = t >= key - 0.36 ? { x: ball.x, y: ball.y - (ball.z || 0) * 0.55 } : null;
        const aTarget = t >= key - 0.34 ? { x: ball.x, y: ball.y - (ball.z || 0) * 0.55 } : null;
        const home = {
          id: 'db', number: '27', team: 'home', x: hp.x, y: hp.y, facing: hp.facing, hop: homeHop(t), stride: t * 13 + 1.2,
          armPose: hTarget ? 'reach' : 'run', reachBall: false, handTarget: hTarget, feet: homeFeet(t)
        };
        const away = {
          id: 'wr', number: '85', team: 'away', x: ap.x, y: ap.y, facing: ap.facing, hop: awayHop(t), stride: t * 13.2 + 2.4,
          armPose: aTarget ? 'reach' : 'run', reachBall: false, handTarget: aTarget, feet: null
        };
        const chaser = { id: 'wr2', number: '83', team: 'away', x: cp.x, y: cp.y, facing: cp.facing, hop: 0, stride: t * 12.6 + 0.6, armPose: 'run', reachBall: false, feet: null };

        const fx = [];
        const aa = clamp((t - (key - 0.42)) / 0.2);
        if (aa > 0) {
          const col = mode === 'turnover' ? 'rgba(245,242,232,.85)' : mode === 'obvious' ? '#FF6A1A' : '#FFD23F';
          fx.push({ type: 'ring', x: footOut.x + 0.02, y: footOut.y + 0.02, rx: 0.27, ry: 0.23, rot: shoeAngOut, color: col, width: 0.055, alpha: 0.95 * aa });
          fx.push({ type: 'dot', x: footOut.x, y: edgeTarget, r: 0.055, color: col, alpha: 0.9 * aa });
          if (mode === 'obvious') fx.push({ type: 'ring', x: 106.05, y: lineInner + 0.16, rx: 0.34, ry: 0.22, color: '#FF6A1A', width: 0.06, alpha: 0.85 * aa });
          if (mode === 'turnover' && t >= secureT) fx.push({ type: 'ring', x: ball.x, y: ball.y - 0.1, rx: 0.22, ry: 0.22, color: 'rgba(245,242,232,.65)', width: 0.04, alpha: 0.75 * aa });
        }
        const particles = [].concat(burstAt(chalk, t - key, footOut.x, footOut.y), burstAt(rollPop, t - (key - 0.1), ballKey.x, ballKey.y));
        const marks = t >= key ? [{ x: homeKey.x + 0.15, y: homeKey.y + 0.25, rx: 0.4, ry: 0.24, rot: 0.3, strength: 0.9 }] : [];
        return { players: [chaser, home, away], ball, particles, marks, fx };
      }

      return {
        def, keyTime: key, replayStart, replayEnd, hitTimes: [key],
        cameras: [
          { name: 'WIDE', x: 106.0, y: 51.75, zoom: 1.72 },
          { name: 'BOUNDARY', x: 106.25, y: 52.2, zoom: 3.1 }
        ],
        liveCamera: (t) => sampleCameraKeys(clamp(t, 0, dur), cameraKeys),
        sample
      };
    }
  };

  // ===========================================================================
  // PLAY DEFINITIONS — the 10-play shift pool
  // homeTeamFavored = TRUE when the CORRECT verdict benefits the home team.
  // An incorrect call is "against the home team" whenever homeTeamFavored is true.
  // Each scenario type can be reused with different params; add new entries here.
  // ===========================================================================
  // Every play type has three variants: one tight borderline call, one standard
  // borderline call (the other verdict is correct), and one obvious trap.
  // tier is used only by the shift generator; tight and standard both remain
  // non-obvious, so Replay Assist pays +150 on either.
  const PLAY_POOL = [
    // 1. Sideline / end-zone catch
    {
      id: 'catch-tight-catch', type: 'sidelineCatch', label: 'SIDELINE CATCH', tier: 'tight',
      verdictOptions: ['CATCH / TD', 'INCOMPLETE'], correctVerdict: 0,
      isObvious: false, homeTeamFavored: true, duration: 3.4, keyMomentTime: 0.72,
      replayLength: 1.8, params: { seed: 11, margin: 0.12 }
    },
    {
      id: 'catch-standard-incomplete', type: 'sidelineCatch', label: 'SIDELINE CATCH', tier: 'standard',
      verdictOptions: ['CATCH / TD', 'INCOMPLETE'], correctVerdict: 1,
      isObvious: false, homeTeamFavored: false, duration: 3.4, keyMomentTime: 0.72,
      replayLength: 1.8, params: { seed: 23, margin: 0.30 }
    },
    {
      id: 'catch-obvious-catch', type: 'sidelineCatch', label: 'SIDELINE CATCH', tier: 'obvious',
      verdictOptions: ['CATCH / TD', 'INCOMPLETE'], correctVerdict: 0,
      isObvious: true, homeTeamFavored: true, duration: 3.4, keyMomentTime: 0.72,
      replayLength: 1.8, params: { seed: 37, margin: 0.72 }
    },
    // 2. Goal-line reach
    {
      id: 'goal-tight-td', type: 'goalLineReach', label: 'GOAL-LINE REACH', tier: 'tight',
      verdictOptions: ['TOUCHDOWN', 'SHORT'], correctVerdict: 0,
      isObvious: false, homeTeamFavored: true, duration: 3.2, keyMomentTime: 0.68,
      replayLength: 1.8, params: { seed: 41, margin: 0.15 }
    },
    {
      id: 'goal-standard-short', type: 'goalLineReach', label: 'GOAL-LINE REACH', tier: 'standard',
      verdictOptions: ['TOUCHDOWN', 'SHORT'], correctVerdict: 1,
      isObvious: false, homeTeamFavored: false, duration: 3.2, keyMomentTime: 0.68,
      replayLength: 1.8, params: { seed: 53, margin: 0.34 }
    },
    {
      id: 'goal-obvious-short', type: 'goalLineReach', label: 'GOAL-LINE REACH', tier: 'obvious',
      verdictOptions: ['TOUCHDOWN', 'SHORT'], correctVerdict: 1,
      isObvious: true, homeTeamFavored: false, duration: 3.2, keyMomentTime: 0.68,
      replayLength: 1.8, params: { seed: 67, margin: 0.44 }
    },
    // 3. Fumble vs. down by contact
    {
      id: 'fumble-tight-fumble', type: 'fumble', label: 'FUMBLE AT THE PYLON', tier: 'tight',
      verdictOptions: ['FUMBLE', 'DOWN BY CONTACT'], correctVerdict: 0,
      isObvious: false, homeTeamFavored: false, duration: 3.5, keyMomentTime: 0.64,
      replayLength: 1.8, params: { seed: 71, jarOffset: -0.16 }
    },
    {
      id: 'fumble-standard-down', type: 'fumble', label: 'FUMBLE AT THE PYLON', tier: 'standard',
      verdictOptions: ['FUMBLE', 'DOWN BY CONTACT'], correctVerdict: 1,
      isObvious: false, homeTeamFavored: true, duration: 3.5, keyMomentTime: 0.64,
      replayLength: 1.8, params: { seed: 75, jarOffset: 0.22 }
    },
    {
      id: 'fumble-obvious-down', type: 'fumble', label: 'FUMBLE AT THE PYLON', tier: 'obvious',
      verdictOptions: ['FUMBLE', 'DOWN BY CONTACT'], correctVerdict: 1,
      isObvious: true, homeTeamFavored: true, duration: 3.5, keyMomentTime: 0.64,
      replayLength: 1.8, params: { seed: 79, jarOffset: 0.62 }
    },
    // 4. Contested interception
    {
      id: 'int-tight-pick', type: 'interception', label: 'CONTESTED INTERCEPTION', tier: 'tight',
      verdictOptions: ['INTERCEPTION', 'CATCH / INCOMPLETE'], correctVerdict: 0,
      isObvious: false, homeTeamFavored: false, duration: 3.2, keyMomentTime: 0.66,
      replayLength: 1.8, params: { seed: 83, mode: 'pick' }
    },
    {
      id: 'int-standard-catch', type: 'interception', label: 'CONTESTED INTERCEPTION', tier: 'standard',
      verdictOptions: ['INTERCEPTION', 'CATCH / INCOMPLETE'], correctVerdict: 1,
      isObvious: false, homeTeamFavored: true, duration: 3.2, keyMomentTime: 0.66,
      replayLength: 1.8, params: { seed: 89, mode: 'catch', dStartLate: { x: 98.55, y: 47.85 }, dLate: { x: 100.25, y: 50.9 }, lateReach: 0.21 }
    },
    {
      id: 'int-obvious-catch', type: 'interception', label: 'CONTESTED INTERCEPTION', tier: 'obvious',
      verdictOptions: ['INTERCEPTION', 'CATCH / INCOMPLETE'], correctVerdict: 1,
      isObvious: true, homeTeamFavored: true, duration: 3.2, keyMomentTime: 0.66,
      replayLength: 1.8, params: { seed: 97, mode: 'catch' }
    },
    // 5. Pass interference (DPI)
    {
      id: 'dpi-tight-noflag', type: 'passInterference', label: 'PASS INTERFERENCE', tier: 'tight',
      verdictOptions: ['FLAG: DPI', 'NO FLAG'], correctVerdict: 1,
      isObvious: false, homeTeamFavored: false, duration: 3.6, keyMomentTime: 0.68,
      replayLength: 1.8, params: { seed: 101, mode: 'legal' }
    },
    {
      id: 'dpi-standard-flag', type: 'passInterference', label: 'PASS INTERFERENCE', tier: 'standard',
      verdictOptions: ['FLAG: DPI', 'NO FLAG'], correctVerdict: 0,
      isObvious: false, homeTeamFavored: true, duration: 3.6, keyMomentTime: 0.68,
      replayLength: 1.8, params: { seed: 103, mode: 'early' }
    },
    {
      id: 'dpi-obvious-flag', type: 'passInterference', label: 'PASS INTERFERENCE', tier: 'obvious',
      verdictOptions: ['FLAG: DPI', 'NO FLAG'], correctVerdict: 0,
      isObvious: true, homeTeamFavored: true, duration: 3.6, keyMomentTime: 0.68,
      replayLength: 1.8, params: { seed: 107, mode: 'obvious' }
    },
    // 6. Holding / blindside block
    {
      id: 'hold-tight-noflag', type: 'holding', label: 'HOLDING / BLOCK', tier: 'tight',
      verdictOptions: ['FLAG: HOLDING', 'NO FLAG'], correctVerdict: 1,
      isObvious: false, homeTeamFavored: false, duration: 3.6, keyMomentTime: 0.66,
      replayLength: 1.8, params: { seed: 131, mode: 'legal' }
    },
    {
      id: 'hold-standard-flag', type: 'holding', label: 'HOLDING / BLOCK', tier: 'standard',
      verdictOptions: ['FLAG: HOLDING', 'NO FLAG'], correctVerdict: 0,
      isObvious: false, homeTeamFavored: true, duration: 3.6, keyMomentTime: 0.66,
      replayLength: 1.8, params: { seed: 137, mode: 'hold' }
    },
    {
      id: 'hold-obvious-flag', type: 'holding', label: 'HOLDING / BLOCK', tier: 'obvious',
      verdictOptions: ['FLAG: HOLDING', 'NO FLAG'], correctVerdict: 0,
      isObvious: true, homeTeamFavored: true, duration: 3.6, keyMomentTime: 0.66,
      replayLength: 1.8, params: { seed: 139, mode: 'obvious' }
    },
    // 7. Tuck / forward pass vs. strip-sack
    {
      id: 'strip-tight-incomplete', type: 'stripSack', label: 'STRIP-SACK / PASS', tier: 'tight',
      verdictOptions: ['INCOMPLETE', 'FUMBLE'], correctVerdict: 0,
      isObvious: false, homeTeamFavored: true, duration: 3.5, keyMomentTime: 0.67,
      replayLength: 1.8, params: { seed: 151, mode: 'incomplete' }
    },
    {
      id: 'strip-standard-fumble', type: 'stripSack', label: 'STRIP-SACK / PASS', tier: 'standard',
      verdictOptions: ['INCOMPLETE', 'FUMBLE'], correctVerdict: 1,
      isObvious: false, homeTeamFavored: false, duration: 3.5, keyMomentTime: 0.67,
      replayLength: 1.8, params: { seed: 157, mode: 'fumble' }
    },
    {
      id: 'strip-obvious-fumble', type: 'stripSack', label: 'STRIP-SACK / PASS', tier: 'obvious',
      verdictOptions: ['INCOMPLETE', 'FUMBLE'], correctVerdict: 1,
      isObvious: true, homeTeamFavored: false, duration: 3.5, keyMomentTime: 0.67,
      replayLength: 1.8, params: { seed: 163, mode: 'obvious' }
    },
    // 8. Punt at the 1
    {
      id: 'punt-tight-touchback', type: 'puntAtOne', label: 'PUNT AT THE 1', tier: 'tight',
      verdictOptions: ['DOWNED AT 1', 'TOUCHBACK'], correctVerdict: 1,
      isObvious: false, homeTeamFavored: false, duration: 3.7, keyMomentTime: 0.67,
      replayLength: 1.8, params: { seed: 171, mode: 'touchback' }
    },
    {
      id: 'punt-standard-downed', type: 'puntAtOne', label: 'PUNT AT THE 1', tier: 'standard',
      verdictOptions: ['DOWNED AT 1', 'TOUCHBACK'], correctVerdict: 0,
      isObvious: false, homeTeamFavored: true, duration: 3.7, keyMomentTime: 0.67,
      replayLength: 1.8, params: { seed: 173, mode: 'downed' }
    },
    {
      id: 'punt-obvious-downed', type: 'puntAtOne', label: 'PUNT AT THE 1', tier: 'obvious',
      verdictOptions: ['DOWNED AT 1', 'TOUCHBACK'], correctVerdict: 0,
      isObvious: true, homeTeamFavored: true, duration: 3.7, keyMomentTime: 0.67,
      replayLength: 1.8, params: { seed: 179, mode: 'obvious' }
    },
    // 9. Roughing the passer
    {
      id: 'rough-tight-noflag', type: 'roughingPasser', label: 'ROUGHING PASSER', tier: 'tight',
      verdictOptions: ['FLAG: ROUGHING', 'NO FLAG'], correctVerdict: 1,
      isObvious: false, homeTeamFavored: false, duration: 3.5, keyMomentTime: 0.68,
      replayLength: 1.8, params: { seed: 191, mode: 'legal' }
    },
    {
      id: 'rough-standard-flag', type: 'roughingPasser', label: 'ROUGHING PASSER', tier: 'standard',
      verdictOptions: ['FLAG: ROUGHING', 'NO FLAG'], correctVerdict: 0,
      isObvious: false, homeTeamFavored: true, duration: 3.5, keyMomentTime: 0.68,
      replayLength: 1.8, params: { seed: 193, mode: 'late' }
    },
    {
      id: 'rough-obvious-flag', type: 'roughingPasser', label: 'ROUGHING PASSER', tier: 'obvious',
      verdictOptions: ['FLAG: ROUGHING', 'NO FLAG'], correctVerdict: 0,
      isObvious: true, homeTeamFavored: true, duration: 3.5, keyMomentTime: 0.68,
      replayLength: 1.8, params: { seed: 197, mode: 'obvious' }
    },
    // 10. Sideline recovery (loose ball)
    {
      id: 'recover-tight-oob', type: 'sidelineRecovery', label: 'SIDELINE RECOVERY', tier: 'tight',
      verdictOptions: ['TURNOVER', 'OUT OF BOUNDS'], correctVerdict: 1,
      isObvious: false, homeTeamFavored: false, duration: 3.5, keyMomentTime: 0.7,
      replayLength: 1.8, params: { seed: 211, mode: 'oob' }
    },
    {
      id: 'recover-standard-turnover', type: 'sidelineRecovery', label: 'SIDELINE RECOVERY', tier: 'standard',
      verdictOptions: ['TURNOVER', 'OUT OF BOUNDS'], correctVerdict: 0,
      isObvious: false, homeTeamFavored: true, duration: 3.5, keyMomentTime: 0.7,
      replayLength: 1.8, params: { seed: 223, mode: 'turnover' }
    },
    {
      id: 'recover-obvious-oob', type: 'sidelineRecovery', label: 'SIDELINE RECOVERY', tier: 'obvious',
      verdictOptions: ['TURNOVER', 'OUT OF BOUNDS'], correctVerdict: 1,
      isObvious: true, homeTeamFavored: false, duration: 3.5, keyMomentTime: 0.7,
      replayLength: 1.8, params: { seed: 227, mode: 'obvious' }
    }
  ];

  // Group the pool by play type. Every shift plays all 10 types exactly once, so
  // no type can repeat back-to-back.
  const PLAY_TYPES = [];
  for (const p of PLAY_POOL) {
    let t = PLAY_TYPES.find(x => x.type === p.type);
    if (!t) { t = { type: p.type, label: p.label, verdictOptions: p.verdictOptions, variants: {} }; PLAY_TYPES.push(t); }
    t.variants[p.tier] = p;
  }

  function buildCareerShift(tierIndex) {
    const cfg = TIER_CONFIGS[clamp(Number(tierIndex) || 0, 0, TIERS.length - 1)];
    const variantSlots = shuffled([
      ...Array(cfg.mix.borderline).fill('tight'),
      ...Array(cfg.mix.obvious).fill('obvious'),
      ...Array(cfg.mix.standard).fill('standard')
    ]);
    // Each play type appears once, so back-to-back repeats cannot occur.
    const arr = shuffled(PLAY_TYPES).map((t, i) => t.variants[variantSlots[i]]);
    // Never open a fresh shift on a trap play.
    if (arr[0].isObvious) {
      const j = arr.findIndex(p => !p.isObvious);
      if (j > 0) { const tmp = arr[0]; arr[0] = arr[j]; arr[j] = tmp; }
    }
    return arr;
  }

  function buildQuickShift() {
    // Quick Shift quotas: 3–4 tight borderline, 2–3 obvious traps, 3–5 standard
    // borderline. Home-favored calls are balanced 4–6 against 4–6 away calls.
    let chosen = null;
    for (let attempt = 0; attempt < 1200 && !chosen; attempt++) {
      const tightCount = 3 + Math.floor(Math.random() * 2);
      const trapCount = 2 + Math.floor(Math.random() * 2);
      const indices = shuffled(PLAY_TYPES.map((_, i) => i));
      const tiers = new Array(PLAY_TYPES.length).fill('standard');
      for (let i = 0; i < tightCount; i++) tiers[indices[i]] = 'tight';
      for (let i = tightCount; i < tightCount + trapCount; i++) tiers[indices[i]] = 'obvious';
      const picks = PLAY_TYPES.map((t, i) => t.variants[tiers[i]]);
      const homeCount = picks.filter(p => p.homeTeamFavored).length;
      if (homeCount < 4 || homeCount > 6) continue;
      const arr = shuffled(picks);
      // Never open a fresh shift on a trap play.
      if (arr[0].isObvious) {
        const j = arr.findIndex(p => !p.isObvious);
        if (j > 0) { const tmp = arr[0]; arr[0] = arr[j]; arr[j] = tmp; }
      }
      let ok = true;
      for (let i = 1; i < arr.length; i++) if (arr[i].type === arr[i - 1].type) { ok = false; break; }
      if (ok) chosen = arr;
    }
    if (chosen) return chosen;
    // Deterministic safe fallback: 4 tight, 2 obvious, 4 standard, 6 home / 4 away.
    const fallbackTiers = {
      sidelineCatch: 'tight', goalLineReach: 'tight', interception: 'tight', passInterference: 'tight',
      fumble: 'obvious', sidelineRecovery: 'obvious',
      holding: 'standard', stripSack: 'standard', puntAtOne: 'standard', roughingPasser: 'standard'
    };
    return PLAY_TYPES.map(t => t.variants[fallbackTiers[t.type]]);
  }

  // ===========================================================================
  // Daily Game: one real NFL game per day. Each call uses an existing scenario
  // as a stylized recreation, and the verdict is what the officials really ruled.
  // ===========================================================================
  const DAILY_GAMES = [
    {
      id: 'hail-mary-1975', date: '1975-12-28', short: '1975 NFC Divisional',
      matchup: 'Dallas Cowboys at Minnesota Vikings', nickname: 'The Hail Mary Game',
      calls: [
        { id: 'sideline', variant: 'catch-tight-catch', title: '4TH-AND-16 SIDELINE CATCH', options: ['CATCH', 'INCOMPLETE'], irl: 0,
          why: 'Head linesman Jerry Bergman ruled Pearson would have landed in bounds if Nate Wright had not pushed him out; the catch stood.' },
        { id: 'hail-mary', variant: 'catch-obvious-catch', title: 'HAIL MARY TOUCHDOWN', options: ['TOUCHDOWN', 'NO TOUCHDOWN'], irl: 0,
          why: 'No offensive pass interference was called; the 50-yard touchdown stood.' }
      ]
    },
    {
      id: 'the-catch-1982', date: '1982-01-10', short: '1981 NFC Championship',
      matchup: 'Dallas Cowboys at San Francisco 49ers', nickname: 'The Catch',
      calls: [
        { id: 'lott-dpi', variant: 'dpi-standard-flag', title: 'LOTT PASS INTERFERENCE', options: ['FLAG: DPI', 'NO FLAG'], irl: 0,
          why: 'Ronnie Lott was flagged for pass interference, erasing his interception.' },
        { id: 'clark-td', variant: 'catch-tight-catch', title: 'THE CATCH', options: ['CATCH / TD', 'INCOMPLETE'], irl: 0,
          why: 'Dwight Clark was ruled in bounds for a touchdown in the back of the end zone.' }
      ]
    },
    {
      id: 'emanuel-2000', date: '2000-01-23', short: '1999 NFC Championship',
      matchup: 'Tampa Bay Buccaneers at St. Louis Rams', nickname: 'The Bert Emanuel Game',
      calls: [
        { id: 'emanuel-catch', variant: 'catch-tight-catch', title: 'EMANUEL CATCH REVERSED', options: ['CATCH', 'INCOMPLETE'], irl: 1,
          why: 'The catch was overturned because the ball touched the ground; the NFL changed the catch rule after.' }
      ]
    },
    {
      id: 'giants-49ers-2003', date: '2003-01-05', short: '2002 NFC Wild Card',
      matchup: 'New York Giants at San Francisco 49ers', nickname: 'The Comeback Game',
      calls: [
        { id: 'final-dpi', variant: 'dpi-standard-flag', title: 'FINAL-PLAY PASS INTERFERENCE', options: ['FLAG: DPI', 'NO FLAG'], irl: 1,
          why: 'No pass interference was called on the final play; the NFL later said it should have been flagged.' },
        { id: 'ineligible', variant: 'hold-obvious-flag', title: 'INELIGIBLE RECEIVER DOWNFIELD', options: ['FLAG: INELIGIBLE DOWNFIELD', 'NO FLAG'], irl: 0,
          why: 'Officials flagged Tam Hopkins for ineligible receiver downfield; the penalty ended the game.' }
      ]
    },
    {
      id: 'super-bowl-xl', date: '2006-02-05', short: 'Super Bowl XL',
      matchup: 'Seattle Seahawks vs Pittsburgh Steelers', nickname: 'Super Bowl XL',
      calls: [
        { id: 'jackson-opi', variant: 'dpi-standard-flag', title: 'JACKSON TOUCHDOWN WIPED OUT', options: ['OFFENSIVE PI', 'TOUCHDOWN STANDS'], irl: 0,
          why: 'Darrell Jackson was flagged for offensive pass interference; the touchdown came off.' },
        { id: 'ben-td', variant: 'goal-tight-td', title: 'ROETHLISBERGER 1-YARD TD', options: ['TOUCHDOWN', 'SHORT OF THE GOAL LINE'], irl: 0,
          why: 'Replay upheld the 1-yard touchdown plunge.' },
        { id: 'locklear-hold', variant: 'hold-standard-flag', title: 'LOCKLEAR HOLDING CALL', options: ['FLAG: HOLDING', 'NO FLAG'], irl: 0,
          why: 'Holding on Sean Locklear wiped out a pass to the Steelers 1.' }
      ]
    },
    {
      id: 'hochuli-2008', date: '2008-09-14', short: '2008 Week 2',
      matchup: 'San Diego Chargers at Denver Broncos', nickname: 'The Hochuli Game',
      calls: [
        { id: 'cutler-fumble', variant: 'strip-tight-incomplete', title: 'CUTLER FUMBLE / INCOMPLETE', options: ['FUMBLE', 'INCOMPLETE PASS'], irl: 1,
          why: 'The play was ruled an incomplete pass and blown dead; Denver kept the ball, though the league admitted the call was wrong.' },
        { id: 'bailey-pick', variant: 'int-tight-pick', title: 'BAILEY INTERCEPTION', options: ['INTERCEPTION', 'CATCH AND DOWN'], irl: 0,
          why: 'Officials ruled Champ Bailey intercepted the pass and was down at the 29; replay review upheld the call.' }
      ]
    },
    {
      id: 'saints-vikings-2010', date: '2010-01-24', short: '2009 NFC Championship',
      matchup: 'Minnesota Vikings at New Orleans Saints', nickname: 'The 2009 NFC Title Game',
      calls: [
        { id: 'favre-hit', variant: 'rough-standard-flag', title: 'LOW HIT ON FAVRE', options: ['FLAG: ROUGHING', 'NO FLAG'], irl: 1,
          why: 'No penalty was called on the low hit; the interception stood, though the NFL later said a flag was warranted.' },
        { id: 'meachem-catch', variant: 'catch-tight-catch', title: 'MEACHEM OVERTIME CATCH', options: ['CATCH', 'INCOMPLETE'], irl: 0,
          why: 'The replay assistant challenged the overtime catch, and the play was upheld; New Orleans kicked the winning field goal.' }
      ]
    },
    {
      id: 'fail-mary-2012', date: '2012-09-24', short: '2012 Week 3',
      matchup: 'Green Bay Packers at Seattle Seahawks', nickname: 'The Fail Mary',
      calls: [
        { id: 'tate-shove', variant: 'dpi-standard-flag', title: 'TATE SHOVE ON FINAL PLAY', options: ['OFFENSIVE PI', 'NO PENALTY'], irl: 1,
          why: 'No offensive pass interference was called; the NFL later said it should have been flagged.' },
        { id: 'simultaneous', variant: 'catch-tight-catch', title: 'SIMULTANEOUS CATCH', options: ['TOUCHDOWN', 'INTERCEPTION'], irl: 0,
          why: 'Officials ruled a simultaneous catch for a Seahawks touchdown; replay upheld it.' }
      ]
    },
    {
      id: 'bowman-2014', date: '2014-01-19', short: '2013 NFC Championship',
      matchup: 'San Francisco 49ers at Seattle Seahawks', nickname: 'The Bowman Fumble Game',
      calls: [
        { id: 'bowman-recovery', variant: 'strip-standard-fumble', title: 'BOWMAN FUMBLE RECOVERY', options: ['SEAHAWKS BALL', '49ERS BALL'], irl: 0,
          why: 'Seattle was awarded the ball on the fumble recovery; the NFL later said the call was wrong.' },
        { id: 'whitner-hit', variant: 'rough-obvious-flag', title: 'WHITNER HIT TO HEAD', options: ['FLAG: PERSONAL FOUL', 'NO FLAG'], irl: 0,
          why: 'Donte Whitner was flagged for a personal foul for a hit to the head and neck area.' }
      ]
    },
    {
      id: 'nola-no-call-2019', date: '2019-01-20', short: '2018 NFC Championship',
      matchup: 'Los Angeles Rams at New Orleans Saints', nickname: 'The NOLA No-Call',
      calls: [
        { id: 'robey-coleman', variant: 'dpi-standard-flag', title: 'ROBEY-COLEMAN NO-CALL', options: ['FLAG: DPI', 'NO FLAG'], irl: 1,
          why: 'No penalty was called; the NFL later admitted pass interference and helmet contact should have been flagged.' },
        { id: 'klein-facemask', variant: 'rough-standard-flag', title: 'KLEIN FACEMASK NO-CALL', options: ['FLAG: FACEMASK', 'NO FLAG'], irl: 1,
          why: 'No facemask penalty was called when A.J. Klein grabbed Jared Goff\'s facemask.' }
      ]
    },
    {
      id: 'bengals-chiefs-2023', date: '2023-01-29', short: '2022 AFC Championship',
      matchup: 'Cincinnati Bengals at Kansas City Chiefs', nickname: 'The 2022 AFC Title Game',
      calls: [
        { id: 'moore-return', variant: 'hold-standard-flag', title: 'MOORE PUNT RETURN BLOCK', options: ['FLAG: BLOCK IN THE BACK', 'NO FLAG'], irl: 1,
          why: 'No penalty was called on the punt return; the return helped set up the winning field goal.' },
        { id: 'hendrickson-hold', variant: 'hold-standard-flag', title: 'HENDRICKSON HOLDING NO-CALL', options: ['FLAG: HOLDING', 'NO FLAG'], irl: 1,
          why: 'No holding flag was called on the rush; the late hit on Patrick Mahomes was enforced alone.' }
      ]
    },
    {
      id: 'lions-cowboys-2023', date: '2023-12-30', short: '2023 Week 17',
      matchup: 'Detroit Lions at Dallas Cowboys', nickname: 'The Decker Report Game',
      calls: [
        { id: 'tripping', variant: 'hold-standard-flag', title: 'TRIPPING CALL', options: ['FLAG: TRIPPING', 'NO FLAG'], irl: 0,
          why: 'Peyton Hendershot was flagged for tripping Aidan Hutchinson, though video review showed Hutchinson should have been flagged instead.' },
        { id: 'decker-catch', variant: 'catch-tight-catch', title: 'DECKER TWO-POINT CATCH', options: ['CATCH / GOOD', 'ILLEGAL TOUCHING'], irl: 1,
          why: 'Officials ruled Taylor Decker did not report as eligible; the catch was illegal touching, and the later attempts failed.' }
      ]
    },
    {
      id: 'patriots-broncos-2006', date: '2006-01-14', short: '2005 AFC Divisional',
      matchup: 'New England Patriots at Denver Broncos', nickname: '',
      calls: [
        { id: 'samuel-dpi', variant: 'dpi-standard-flag', title: 'SAMUEL PASS INTERFERENCE', options: ['FLAG: DPI', 'NO FLAG'], irl: 0,
          why: 'Asante Samuel was flagged for pass interference, giving Denver first-and-goal at the 1.' },
        { id: 'bailey-spot', variant: 'fumble-tight-fumble', title: 'BAILEY FUMBLE SPOT', options: ['DOWN AT THE 1', 'TOUCHBACK'], irl: 0,
          why: 'The replay challenge did not overturn the spot; Denver kept the ball at the 1.' }
      ]
    },
    {
      id: 'panthers-bears-2006', date: '2006-01-15', short: '2005 NFC Divisional',
      matchup: 'Carolina Panthers at Chicago Bears', nickname: '',
      calls: [
        { id: 'peppers-td', variant: 'strip-standard-fumble', title: 'PEPPERS RETURN TD REVERSED', options: ['FUMBLE RETURN TD', 'COMPLETION · NO FUMBLE'], irl: 1,
          why: 'Replay reversed the fumble and 37-yard return touchdown, ruling the play a 1-yard completion and leaving Chicago 3rd-and-11.' },
        { id: 'jones-td', variant: 'goal-tight-td', title: 'JONES TOUCHDOWN REVERSED', options: ['TOUCHDOWN', 'FUMBLE · TOUCHBACK'], irl: 1,
          why: 'Replay reversed the Thomas Jones touchdown to a fumble through the end zone for a touchback; Chicago then accepted a face-mask penalty and scored from the 3.' }
      ]
    },
    {
      id: 'patriots-jets-2013', date: '2013-10-20', short: '2013 Week 7',
      matchup: 'New England Patriots at New York Jets', nickname: '',
      calls: [
        { id: 'jones-push', variant: 'hold-standard-flag', title: 'JONES PUSH PENALTY', options: ['FLAG: PUSH PENALTY', 'NO PENALTY'], irl: 0,
          why: 'Chris Jones was flagged for pushing a teammate on the field goal, giving the Jets a second chance.' },
        { id: 'coples-no-call', variant: 'hold-tight-noflag', title: 'NO CALL ON JETS PUSH', options: ['FLAG: PUSH PENALTY', 'NO FLAG'], irl: 1,
          why: 'No flag was thrown when the Jets used the same push on the late New England field goal.' }
      ]
    },
    {
      id: 'steelers-bengals-2016', date: '2016-01-09', short: '2015 AFC Wild Card',
      matchup: 'Pittsburgh Steelers at Cincinnati Bengals', nickname: 'The Burfict Meltdown',
      calls: [
        { id: 'shazier-hit', variant: 'fumble-tight-fumble', title: 'SHAZIER HIT ON BERNARD', options: ['FLAG: HEAD HIT', 'NO FLAG · FUMBLE'], irl: 1,
          why: 'No flag was thrown for the helmet hit; replay then reversed the down-by-contact call to a Steelers fumble recovery.' },
        { id: 'burfict-hit', variant: 'rough-obvious-flag', title: 'BURFICT HIT ON BROWN', options: ['FLAG: UNNECESSARY ROUGHNESS', 'NO FLAG'], irl: 0,
          why: 'Vontaze Burfict was flagged 15 yards for the high hit on Antonio Brown, setting up the winning field goal.' }
      ]
    },
    {
      id: 'super-bowl-lii', date: '2018-02-04', short: 'Super Bowl LII',
      matchup: 'Philadelphia Eagles vs New England Patriots', nickname: 'Super Bowl LII',
      calls: [
        { id: 'clement-td', variant: 'catch-tight-catch', title: 'CLEMENT 22-YARD TOUCHDOWN', options: ['TOUCHDOWN', 'INCOMPLETE'], irl: 0,
          why: 'The replay official reviewed the 22-yard score and upheld the catch; the ruling on the field stood.' },
        { id: 'ertz-td', variant: 'catch-obvious-catch', title: 'ERTZ GO-AHEAD TOUCHDOWN', options: ['TOUCHDOWN', 'INCOMPLETE'], irl: 0,
          why: 'Replay upheld the touchdown because Zach Ertz had taken two steps and became a runner before going to the ground.' }
      ]
    },
    {
      id: 'lions-packers-2019', date: '2019-10-14', short: '2019 Week 6',
      matchup: 'Detroit Lions at Green Bay Packers', nickname: '',
      calls: [
        { id: 'flowers-flag-1', variant: 'hold-standard-flag', title: 'FLOWERS HANDS TO THE FACE', options: ['FLAG: HANDS TO THE FACE', 'NO FLAG'], irl: 0,
          why: 'Trey Flowers was flagged for hands to the face on third down, giving Green Bay a first down instead of ending the drive.' },
        { id: 'flowers-flag-2', variant: 'hold-obvious-flag', title: 'SECOND FLOWERS FLAG', options: ['FLAG: HANDS TO THE FACE', 'NO FLAG'], irl: 0,
          why: 'Flowers was flagged again to give Green Bay a first down; the NFL later admitted the call was wrong.' }
      ]
    },
    {
      id: 'bucs-packers-2021', date: '2021-01-24', short: '2020 NFC Championship',
      matchup: 'Tampa Bay Buccaneers at Green Bay Packers', nickname: '',
      calls: [
        { id: 'king-dpi', variant: 'dpi-standard-flag', title: 'KING PASS INTERFERENCE', options: ['FLAG: DPI', 'NO FLAG'], irl: 0,
          why: 'Kevin King was flagged for pass interference on third down, letting Tampa Bay run out the clock.' },
        { id: 'lazard-no-hold', variant: 'dpi-tight-noflag', title: 'NO HOLDING ON MURPHY-BUNTING', options: ['FLAG: DEFENSIVE HOLDING', 'NO FLAG'], irl: 1,
          why: 'No flag was thrown when Sean Murphy-Bunting grabbed Allen Lazard on third down.' }
      ]
    },
    {
      id: 'falcons-bucs-2022', date: '2022-10-09', short: '2022 Week 5',
      matchup: 'Atlanta Falcons at Tampa Bay Buccaneers', nickname: '',
      calls: [
        { id: 'jarrett-rtp', variant: 'rough-obvious-flag', title: 'ROUGHING GRADY JARRETT', options: ['FLAG: ROUGHING', 'NO FLAG'], irl: 0,
          why: 'Grady Jarrett was flagged for unnecessarily throwing Tom Brady to the ground, wiping out a third-down sack that would have forced a punt.' },
        { id: 'alford-no-dpi', variant: 'dpi-tight-noflag', title: 'NO DPI ON ALFORD', options: ['FLAG: DPI', 'NO FLAG'], irl: 1,
          why: 'No flag was thrown when Dee Alford interfered with Scotty Miller on a fade one play before the roughing call.' }
      ]
    },
    {
      id: 'bills-chiefs-2023', date: '2023-12-10', short: '2023 Week 14',
      matchup: 'Buffalo Bills at Kansas City Chiefs', nickname: '',
      calls: [
        { id: 'toney-offside', variant: 'hold-standard-flag', title: 'TONEY OFFENSIVE OFFSIDE', options: ['FLAG: OFFENSIVE OFFSIDE', 'TOUCHDOWN STANDS'], irl: 0,
          why: 'Kadarius Toney was ruled offside, wiping out the go-ahead touchdown on the lateral play.' },
        { id: 'miller-no-offside', variant: 'hold-tight-noflag', title: 'NO OFFSIDE ON VON MILLER', options: ['FLAG: DEFENSIVE OFFSIDE', 'NO CALL'], irl: 1,
          why: 'No flag was thrown when Von Miller appeared to jump into the neutral zone before the snap.' }
      ]
    },
    {
      id: 'immaculate-reception-1972', date: '1972-12-23', short: '1972 AFC Divisional',
      matchup: 'Oakland Raiders at Pittsburgh Steelers', nickname: 'The Immaculate Reception',
      calls: [
        { id: 'tatum-touch', variant: 'catch-tight-catch', title: 'TATUM TOUCHED THE PASS?', options: ['TATUM TOUCHED IT', 'ONLY FUQUA TOUCHED IT'], irl: 0,
          why: 'Referee Fred Swearingen ruled the ricochet touched Jack Tatum, making Franco Harris eligible to catch it.' },
        { id: 'harris-catch', variant: 'catch-obvious-catch', title: 'IMMACULATE RECEPTION CATCH', options: ['TOUCHDOWN', 'INCOMPLETE'], irl: 0,
          why: 'After a long crew huddle, officials ruled Franco Harris made the catch for a touchdown.' }
      ]
    },
    {
      id: 'broncos-raiders-1978', date: '1978-01-01', short: '1977 AFC Championship',
      matchup: 'Oakland Raiders at Denver Broncos', nickname: '',
      calls: [
        { id: 'lytle-progress', variant: 'fumble-standard-down', title: 'LYTLE FUMBLE OR PROGRESS?', options: ['FUMBLE · RAIDERS BALL', 'NO FUMBLE · BRONCOS BALL'], irl: 1,
          why: 'Officials ruled Rob Lytle had his forward progress stopped; the loose ball was not a fumble.' },
        { id: 'moses-catch', variant: 'catch-tight-catch', title: 'MOSES 25-YARD CATCH', options: ['CATCH IN BOUNDS', 'INCOMPLETE'], irl: 0,
          why: 'The 25-yard catch by Haven Moses on third-and-22 was ruled in bounds.' }
      ]
    },
    {
      id: 'steelers-oilers-1980', date: '1980-01-06', short: '1979 AFC Championship',
      matchup: 'Houston Oilers at Pittsburgh Steelers', nickname: 'The Mike Renfro Game',
      calls: [
        { id: 'renfro-td', variant: 'catch-tight-catch', title: 'RENFRO END-ZONE CATCH', options: ['TOUCHDOWN', 'INCOMPLETE'], irl: 1,
          why: 'Side judge Donald Orr ruled Mike Renfro never had possession of the ball; the play was ruled incomplete.' },
        { id: 'blount-pi', variant: 'dpi-standard-flag', title: 'BLOUNT PASS INTERFERENCE', options: ['FLAG: DPI', 'NO FLAG'], irl: 0,
          why: 'Mel Blount was flagged for pass interference, giving Houston first-and-goal at the 4.' }
      ]
    },
    {
      id: 'redskins-49ers-1984', date: '1984-01-08', short: '1983 NFC Championship',
      matchup: 'San Francisco 49ers at Washington Redskins', nickname: '',
      calls: [
        { id: 'wright-pi', variant: 'dpi-standard-flag', title: 'ERIC WRIGHT PASS INTERFERENCE', options: ['FLAG: DPI', 'NO FLAG'], irl: 0,
          why: 'Eric Wright was flagged for interference at the 18; the 49ers argued the pass was uncatchable.' },
        { id: 'lott-hold', variant: 'hold-standard-flag', title: 'LOTT HOLDING CALL', options: ['FLAG: HOLDING', 'NO FLAG'], irl: 0,
          why: 'Ronnie Lott was flagged for holding on third down during the Washington game-winning drive.' }
      ]
    },
    {
      id: '49ers-redskins-1991', date: '1991-01-12', short: '1990 NFC Divisional',
      matchup: 'Washington Redskins at San Francisco 49ers', nickname: '',
      calls: [
        { id: 'davis-no-pi', variant: 'dpi-tight-noflag', title: 'NO DPI ON ERIC DAVIS', options: ['FLAG: DPI', 'NO FLAG'], irl: 1,
          why: 'No flag was thrown when Eric Davis hit Gary Clark in the back of the end zone on fourth down.' },
        { id: 'green-penalty', variant: 'rough-standard-flag', title: 'GREEN SLAM ON RICE', options: ['FLAG: UNNECESSARY ROUGHNESS', 'NO FLAG'], irl: 0,
          why: 'Darrell Green was called for roughing Jerry Rice when he slammed him to the ground while tackling him in the first quarter.' }
      ]
    },
    {
      id: 'giants-bengals-1994', date: '1994-12-11', short: '1994 Week 14',
      matchup: 'Cincinnati Bengals at New York Giants', nickname: '',
      calls: [
        { id: 'sparks-pickup', variant: 'dpi-standard-flag', title: 'SPARKS FLAG PICKED UP', options: ['FLAG: DPI', 'NO FLAG'], irl: 1,
          why: 'Officials picked up the pass-interference flag on Phillippi Sparks, and referee Dale Hamer announced there was no flag on the play.' },
        { id: 'sawyer-dpi', variant: 'dpi-standard-flag', title: 'SAWYER PASS INTERFERENCE', options: ['FLAG: DPI', 'NO FLAG'], irl: 0,
          why: 'Corey Sawyer was flagged for interference at the 3, setting up the game-winning touchdown.' }
      ]
    },
    {
      id: 'steelers-colts-1996', date: '1996-01-14', short: '1995 AFC Championship',
      matchup: 'Indianapolis Colts at Pittsburgh Steelers', nickname: '',
      calls: [
        { id: 'belser-no-pi', variant: 'dpi-tight-noflag', title: 'NO DPI ON BELSER', options: ['FLAG: DPI', 'NO FLAG'], irl: 1,
          why: 'No flag was thrown when Jason Belser hit Kordell Stewart too early at the front of the end zone.' },
        { id: 'stewart-td', variant: 'catch-tight-catch', title: 'STEWART END-ZONE CATCH', options: ['TOUCHDOWN', 'ILLEGAL TOUCHING'], irl: 0,
          why: 'No illegal-touching flag was thrown; the Kordell Stewart touchdown stood despite him stepping out of the back of the end zone.' }
      ]
    },
    {
      id: 'broncos-steelers-1998', date: '1998-01-11', short: '1997 AFC Championship',
      matchup: 'Denver Broncos at Pittsburgh Steelers', nickname: '',
      calls: [
        { id: 'scott-dpi', variant: 'dpi-standard-flag', title: 'CHAD SCOTT PASS INTERFERENCE', options: ['FLAG: DPI', 'NO FLAG'], irl: 0,
          why: 'Chad Scott was flagged for 22-yard pass interference, putting Denver at the Steelers 15.' },
        { id: 'lake-dpi', variant: 'dpi-standard-flag', title: 'CARNELL LAKE PASS INTERFERENCE', options: ['FLAG: DPI', 'NO FLAG'], irl: 0,
          why: 'Carnell Lake was flagged for 34-yard interference on Rod Smith before halftime.' }
      ]
    },
    {
      id: '49ers-colts-1998', date: '1998-10-18', short: '1998 Week 7',
      matchup: 'Indianapolis Colts at San Francisco 49ers', nickname: '',
      calls: [
        { id: 'burris-hold', variant: 'hold-standard-flag', title: 'BURRIS HOLDING CALL', options: ['FLAG: HOLDING', 'NO PENALTY · INTERCEPTION'], irl: 0,
          why: 'Defensive holding on Jeff Burris erased his goal-line interception and long return.' },
        { id: 'stokes-td', variant: 'catch-tight-catch', title: 'STOKES END-ZONE CATCH', options: ['TOUCHDOWN', 'INCOMPLETE'], irl: 0,
          why: 'After conferring, officials ruled J.J. Stokes had possession before being pushed out for a touchdown.' }
      ]
    }
  ];
  const DAILY_SOURCES = {
    'hail-mary-1975::sideline': { label: 'Football Zebras', url: 'https://www.footballzebras.com/2010/12/35-years-ago-no-opi-on-hail-mary-pass-official-knocked-out-cold-by-flying-bottle' },
    'hail-mary-1975::hail-mary': { label: 'Football Zebras', url: 'https://www.footballzebras.com/2010/12/35-years-ago-no-opi-on-hail-mary-pass-official-knocked-out-cold-by-flying-bottle' },
    'the-catch-1982::lott-dpi': { label: 'Sporting News', url: 'https://www.sportingnews.com/us/nfl/news/1981-nfc-championship-swing-right-option-dooms-dallas-tsn-archives/jowe3oh7koe91njko447b0l2g' },
    'the-catch-1982::clark-td': { label: '49ers.com', url: 'https://www.49ers.com/news/faithful-time-machine-relieving-the-1981-nfc-championship-game' },
    'emanuel-2000::emanuel-catch': { label: 'Buccaneers.com', url: 'https://www.buccaneers.com/news/8-controversial-buccaneers-game-moments-14835339' },
    'giants-49ers-2003::final-dpi': { label: 'The New York Times', url: 'https://www.nytimes.com/2003/01/06/sports/football/nfl-says-giants-game-ended-with-referee-error.html', backup: { label: 'Los Angeles Times', url: 'https://www.latimes.com/archives/la-xpm-2003-jan-07-sp-nfl7-story.html' } },
    'giants-49ers-2003::ineligible': { label: 'The New York Times', url: 'https://www.nytimes.com/2003/01/06/sports/football/nfl-says-giants-game-ended-with-referee-error.html', backup: { label: 'Los Angeles Times', url: 'https://www.latimes.com/archives/la-xpm-2003-jan-07-sp-nfl7-story.html' } },
    'super-bowl-xl::jackson-opi': { label: 'The Seattle Times', url: 'https://www.seattletimes.com/sports/seahawks/super-bowl-ref-tells-hawks-he-blew-calls' },
    'super-bowl-xl::ben-td': { label: 'The Seattle Times', url: 'https://www.seattletimes.com/sports/seahawks/super-bowl-ref-tells-hawks-he-blew-calls' },
    'super-bowl-xl::locklear-hold': { label: 'The Seattle Times', url: 'https://www.seattletimes.com/sports/seahawks/super-bowl-ref-tells-hawks-he-blew-calls' },
    'hochuli-2008::cutler-fumble': { label: 'NFL.com', url: 'https://www.nfl.com/news/turner-that-game-is-going-to-be-39-38-forever-09000d5d80ad89be' },
    'hochuli-2008::bailey-pick': { label: 'Los Angeles Times', url: 'https://www.latimes.com/archives/la-xpm-2008-sep-16-sp-farmer16-story.html' },
    'saints-vikings-2010::favre-hit': { label: 'NBC Sports', url: 'https://www.nbcsports.com/nfl/profootballtalk/rumor-mill/news/pereira-talks-about-controversial-calls-in-saints-vikings-overtime' },
    'saints-vikings-2010::meachem-catch': { label: 'NFL Gamebook', url: 'https://static.www.nfl.com/image/upload/v1677631451/gamecenter/10012010-0124-01e0-9d1d-515dcb90f8ac.pdf' },
    'fail-mary-2012::tate-shove': { label: 'NFL.com', url: 'https://www.nfl.com/news/nfl-game-should-have-ended-on-golden-tate-penalty-0ap1000000066172' },
    'fail-mary-2012::simultaneous': { label: 'NFL.com', url: 'https://www.nfl.com/news/nfl-supports-decision-to-not-overturn-seahawks-touchdown-0ap1000000066164' },
    'bowman-2014::bowman-recovery': { label: 'NFL.com', url: 'https://www.nfl.com/news/nfl-wrong-call-on-navorro-bowman-s-fumble-recovery-0ap2000000316738' },
    'bowman-2014::whitner-hit': { label: 'NBC Sports Bay Area', url: 'https://www.nbcsportsbayarea.com/nfl/a-detailed-look-at-49ers-seahawks-conspiracy-video/1258704' },
    'nola-no-call-2019::robey-coleman': { label: 'NFL.com', url: 'https://www.nfl.com/news/saints-crushed-after-controversial-no-call-helps-end-playoff-ru-0ap3000001012303' },
    'nola-no-call-2019::klein-facemask': { label: 'Sports Illustrated', url: 'https://www.si.com/nfl/2019/01/21/officiating-conference-championship-controversial-calls-referees-nfc-afc' },
    'bengals-chiefs-2023::moore-return': { label: 'Sporting News', url: 'https://www.sportingnews.com/us/nfl/news/controversial-calls-ending-bengals-chiefs/brdnl2nkju2jj4qg2uv6gen8' },
    'bengals-chiefs-2023::hendrickson-hold': { label: 'TribLive', url: 'https://naviga.triblive.com/sports/nfl-rules-analyst-gene-steratore-breaks-down-officiating-issues-from-afc-nfc-title-games' },
    'lions-cowboys-2023::tripping': { label: 'CBS Sports', url: 'https://www.cbssports.com/nfl/news/nfl-expected-to-downgrade-brad-allen-ref-crew-for-playoffs-after-lions-cowboys-questionable-calls-per-report/' },
    'lions-cowboys-2023::decker-catch': { label: 'ESPN', url: 'https://www.espn.com/nfl/story/_/id/39213838/cowboys-hang-penalty-nixes-lions-2-point-conversion' },
    'patriots-broncos-2006::samuel-dpi': { label: 'Los Angeles Times', url: 'https://www.latimes.com/archives/la-xpm-2006-jan-17-sp-nfl17-story.html' },
    'patriots-broncos-2006::bailey-spot': { label: 'NFL Gamebook', url: 'https://static.www.nfl.com/image/upload/v1677632162/gamecenter/10012006-0114-01bc-ed07-5d8c2395f7a3.pdf' },
    'panthers-bears-2006::peppers-td': { label: 'NFL Gamebook', url: 'https://static.www.nfl.com/image/upload/v1677632182/gamecenter/10012006-0115-0173-4d91-18d529f3395e.pdf' },
    'panthers-bears-2006::jones-td': { label: 'NFL Gamebook', url: 'https://static.www.nfl.com/image/upload/v1677632182/gamecenter/10012006-0115-0173-4d91-18d529f3395e.pdf' },
    'patriots-jets-2013::jones-push': { label: 'Football Zebras', url: 'https://www.footballzebras.com/2013/10/patriots-draw-unusual-flag-for-fg-line-push-giving-jets-2nd-shot-in-ot' },
    'patriots-jets-2013::coples-no-call': { label: 'ESPN', url: 'https://www.espn.com/nfl/story/_/id/9888642/nfl-warns-all-32-head-coaches-continue-enforce-push-rule' },
    'steelers-bengals-2016::shazier-hit': { label: 'NFL Gamebook', url: 'https://static.www.nfl.com/image/upload/v1677630332/gamecenter/10012016-0109-011b-b01b-f0cc372d3e51.pdf' },
    'steelers-bengals-2016::burfict-hit': { label: 'ESPN', url: 'https://www.espn.com/nfl/story/_/id/14540553/physicality-crucial-penalties-mark-pittsburgh-steelers-afc-wild-card-win-rival-cincinnati-bengals' },
    'super-bowl-lii::clement-td': { label: 'NFL Gamebook', url: 'https://static.www.nfl.com/gamecenter/10012018-0204-00f8-9eca-052dd7e9e25e.pdf' },
    'super-bowl-lii::ertz-td': { label: 'ESPN', url: 'https://www.espn.com/blog/nflnation/post/_/id/268616/did-officials-get-all-the-calls-right-in-super-bowl-lii' },
    'lions-packers-2019::flowers-flag-1': { label: 'ESPN', url: 'https://www.espn.com/nfl/story/_/id/27852650/nfl-second-flag-lions-de-trey-flowers-was-error' },
    'lions-packers-2019::flowers-flag-2': { label: 'ESPN', url: 'https://www.espn.com/nfl/story/_/id/27852650/nfl-second-flag-lions-de-trey-flowers-was-error' },
    'bucs-packers-2021::king-dpi': { label: 'NFL.com', url: 'https://www.nfl.com/news/aaron-rodgers-on-game-clinching-dpi-call-against-packers-that-was-a-bad-call' },
    'bucs-packers-2021::lazard-no-hold': { label: 'ESPN', url: 'https://www.espn.com/story/_/id/30656411/questionable-nfl-playoff-officiating-decisions-happened-which-were-right' },
    'falcons-bucs-2022::jarrett-rtp': { label: 'ESPN', url: 'https://www.espn.com/nfl/story/_/id/34763681/falcons-lineman-unnecessarily-threw-tom-brady-ground-ref-says' },
    'falcons-bucs-2022::alford-no-dpi': { label: 'Pewter Report', url: 'https://www.pewterreport.com/bucs-film-room-scotty-miller-redemption-game', backup: { label: 'Heavy.com', url: 'https://heavy.com/sports/nfl/tampa-bay-buccaneers/scotty-miller-penalty-falcons-tom-brady' } },
    'bills-chiefs-2023::toney-offside': { label: 'Associated Press', url: 'https://apnews.com/article/kansas-city-chiefs-kadarius-toney-offside-a81e77e06a1fa06490e9d303976148da', backup: { label: 'ESPN', url: 'https://www.espn.com/nfl/story/_/id/39087991/chiefs-patrick-mahomes-andy-reid-criticize-offsides-call-negated-travis-kelce-lateral-td' } },
    'bills-chiefs-2023::miller-no-offside': { label: 'News 4 Buffalo', url: 'https://www.wivb.com/sports/buffalo-bills/refs-had-it-out-for-us-chiefs-lash-out-at-officials-after-losing-to-bills', backup: { label: 'Sports Illustrated', url: 'https://www.si.com/nfl/2023/12/11/chiefs-bills-von-miller-offsides-mitchell-schwartz-video' } },
    'immaculate-reception-1972::tatum-touch': { label: 'The New York Times', url: 'https://www.nytimes.com/packages/html/sports/year_in_sports/12.23.html' },
    'immaculate-reception-1972::harris-catch': { label: 'Steelers.com', url: 'https://www.steelers.com/news/greatest-play-turns-40-today-9168308' },
    'broncos-raiders-1978::lytle-progress': { label: 'The New York Times', url: 'https://www.nytimes.com/1978/01/02/archives/raiders-coach-restrained-on-disputed-call-raiders-coach-restrained.html', backup: { label: 'Wikipedia', url: 'https://en.wikipedia.org/wiki/1977_Denver_Broncos_season' } },
    'broncos-raiders-1978::moses-catch': { label: 'The New York Times', url: 'https://www.nytimes.com/1978/01/02/archives/raiders-coach-restrained-on-disputed-call-raiders-coach-restrained.html', backup: { label: 'Wikipedia', url: 'https://en.wikipedia.org/wiki/1977_Denver_Broncos_season' } },
    'steelers-oilers-1980::renfro-td': { label: 'The New York Times', url: 'https://www.nytimes.com/1980/01/07/archives/oilers-stifled-steelers-thwart-oilers-2713-and-capture-afc-title.html', backup: { label: 'Steelers.com', url: 'https://www.steelers.com/news/steelers-win-4th-afc-title-5130349' } },
    'steelers-oilers-1980::blount-pi': { label: 'Behind the Steel Curtain', url: 'https://www.behindthesteelcurtain.com/2023/1/27/23379068/the-btsc-delorean-the-complete-catalog-of-steelers-afc-championship-games-1970s-edition-nfl-news' },
    'redskins-49ers-1984::wright-pi': { label: 'ESPN', url: 'https://www.espn.com/nfl/story/_/id/28397300/we-were-robbed-most-memorable-officiating-controversies-all-32-nfl-teams' },
    'redskins-49ers-1984::lott-hold': { label: 'ESPN', url: 'https://www.espn.com/nfl/story/_/id/28397300/we-were-robbed-most-memorable-officiating-controversies-all-32-nfl-teams' },
    '49ers-redskins-1991::davis-no-pi': { label: 'The Baltimore Sun', url: 'https://www.baltimoresun.com/1991/01/13/montana-picks-redskins-apart-in-28-10-victory-49ers-interceptions-thwart-two-drives/' },
    '49ers-redskins-1991::green-penalty': { label: 'The Baltimore Sun', url: 'https://www.baltimoresun.com/1991/01/13/montana-picks-redskins-apart-in-28-10-victory-49ers-interceptions-thwart-two-drives/' },
    'giants-bengals-1994::sparks-pickup': { label: 'The New York Times', url: 'https://www.nytimes.com/1994/12/12/sports/pro-football-bengals-and-shula-don-t-like-the-calls.html', backup: { label: 'Los Angeles Times', url: 'https://www.latimes.com/archives/la-xpm-1994-12-12-sp-7968-story.html' } },
    'giants-bengals-1994::sawyer-dpi': { label: 'The New York Times', url: 'https://www.nytimes.com/1994/12/12/sports/pro-football-bengals-and-shula-don-t-like-the-calls.html', backup: { label: 'Los Angeles Times', url: 'https://www.latimes.com/archives/la-xpm-1994-12-12-sp-7968-story.html' } },
    'steelers-colts-1996::belser-no-pi': { label: 'Behind the Steel Curtain', url: 'https://www.behindthesteelcurtain.com/2022/11/28/23200693/looking-back-at-memorable-pittburgh-steelers-vs-indianapolis-colts-contests-nfl-news-week-12-preview' },
    'steelers-colts-1996::stewart-td': { label: 'Los Angeles Times', url: 'https://www.latimes.com/archives/la-xpm-1996-01-15-sp-24919-story.html' },
    'broncos-steelers-1998::scott-dpi': { label: 'The New York Times', url: 'https://www.nytimes.com/1998/01/12/sports/pro-football-two-penalties-sting-steelers.html', backup: { label: 'Steelers.com', url: 'https://www.steelers.com/news/1997-afc-championship-game-957121' } },
    'broncos-steelers-1998::lake-dpi': { label: 'The New York Times', url: 'https://www.nytimes.com/1998/01/12/sports/pro-football-two-penalties-sting-steelers.html', backup: { label: 'Steelers.com', url: 'https://www.steelers.com/news/1997-afc-championship-game-957121' } },
    '49ers-colts-1998::burris-hold': { label: 'CBS News', url: 'https://www.cbsnews.com/news/young-49ers-top-manning-colts/' },
    '49ers-colts-1998::stokes-td': { label: 'CBS News', url: 'https://www.cbsnews.com/news/young-49ers-top-manning-colts/' }
  };
  const DAILY_KEY = 'underReviewDailyV1';

  function localDateKey(d = new Date()) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }
  function dailyGameForDate(d = new Date()) {
    const dayNumber = Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000);
    const idx = ((dayNumber % DAILY_GAMES.length) + DAILY_GAMES.length) % DAILY_GAMES.length;
    return DAILY_GAMES[idx];
  }
  function loadDailyRecord() {
    try {
      const data = JSON.parse(localStorage.getItem(DAILY_KEY) || 'null');
      if (data && data.date === localDateKey() && typeof data.gameId === 'string') return data;
    } catch (err) { /* storage may be unavailable */ }
    return null;
  }
  function saveDailyRecord(record) {
    try { localStorage.setItem(DAILY_KEY, JSON.stringify(record)); } catch (err) { /* storage may be unavailable */ }
  }
  function formatDailyDate(iso) {
    const parts = iso.split('-').map(Number);
    const d = new Date(parts[0], parts[1] - 1, parts[2]);
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }).toUpperCase();
  }
  function buildDailyPlays(game) {
    return game.calls.map(call => {
      const base = PLAY_POOL.find(p => p.id === call.variant);
      const options = call.options || base.verdictOptions;
      const irl = clamp(Number(call.irl) || 0, 0, options.length - 1);
      const source = call.source || DAILY_SOURCES[`${game.id}::${call.id}`] || null;
      return {
        ...base,
        id: `${game.id}::${call.id}`,
        label: call.title || base.label,
        verdictOptions: options,
        correctVerdict: irl,
        isObvious: false,
        daily: {
          gameId: game.id, date: game.date, matchup: game.matchup, gameName: game.nickname || game.short || '',
          callTitle: call.title || base.label, callId: call.id, irlLabel: options[irl], why: call.why || '', source
        }
      };
    });
  }
  function updateDailyCard() {
    if (!el.dailyMatchup) return;
    const game = dailyGameForDate();
    const rec = loadDailyRecord();
    const n = game.calls.length;
    el.dailyMatchup.textContent = game.matchup;
    el.dailyBtn.dataset.done = 'false';
    if (rec && rec.gameId === game.id) {
      el.dailyStatus.textContent = `${rec.matched}/${rec.total} MATCHED`;
      el.dailyStatus.classList.add('is-done');
      el.dailyMeta.textContent = `${formatDailyDate(game.date)} · Play again`;
      el.dailyBtn.dataset.done = 'true';
    } else {
      el.dailyStatus.textContent = 'TODAY';
      el.dailyStatus.classList.remove('is-done');
      const nick = game.nickname ? `${game.nickname} · ` : '';
      el.dailyMeta.textContent = `${formatDailyDate(game.date)} · ${nick}${n} real ${n === 1 ? 'call' : 'calls'}`;
    }
  }

  // ===========================================================================
  // DOM cache + game state
  // ===========================================================================
  const app = $('#app');
  const stage = $('#stage');
  const canvas = $('#gameCanvas');
  const ctx = canvas.getContext('2d');
  const el = {
    app, stage, canvas,
    score: $('#score'), streakBadge: $('#streakBadge'), contextPill: $('#contextPill'),
    heatMeter: $('#heatMeter'), heatFill: $('#heatFill'), heatPct: $('#heatPct'),
    playLabel: $('#playLabel'), camPill: $('#camPill'), camLabel: $('#camLabel'), frameBadge: $('#frameBadge'), zoomChip: $('#zoomChip'),
    feedback: $('#feedback'), feedbackKicker: $('#feedbackKicker'), feedbackTitle: $('#feedbackTitle'),
    feedbackSub: $('#feedbackSub'), feedbackSource: $('#feedbackSource'), feedbackBackup: $('#feedbackBackup'), feedbackPts: $('#feedbackPts'),
    clockFill: $('#clockFill'), liveDeck: $('#liveDeck'), replayDeck: $('#replayDeck'),
    replayBtn: $('#replayBtn'), scrubber: $('#scrubber'), scrubFill: $('#scrubFill'),
    scrubKey: $('#scrubKey'), scrubPlayhead: $('#scrubPlayhead'), scrubThumb: $('#scrubThumb'), scrubReadout: $('#scrubReadout'),
    scoreLabel: $('#scoreLabel'), dailyBtn: $('#dailyBtn'), dailyStatus: $('#dailyStatus'), dailyMatchup: $('#dailyMatchup'), dailyMeta: $('#dailyMeta'), ratingCard: $('.rating-card'),
    careerBtn: $('#careerBtn'), nextShiftBtn: $('#nextShiftBtn'),
    introOverlay: $('#introOverlay'), riotOverlay: $('#riotOverlay'), riotFlash: $('#riotFlash'), summaryOverlay: $('#summaryOverlay'),
    newsCard: $('#newsCard'), newsKicker: $('#newsKicker'), summaryHeadline: $('#summaryHeadline'), summarySub: $('#summarySub'),
    newsStamp: $('#newsStamp'), summaryScore: $('#summaryScore'), summaryAccuracy: $('#summaryAccuracy'),
    summaryPace: $('#summaryPace'), summaryNote: $('#summaryNote'), ratingRing: $('#ratingRing'),
    summaryGrade: $('#summaryGrade'), summaryRating: $('#summaryRating'),
    careerWeek: $('#careerWeek'), careerTier: $('#careerTier'), careerPromoTarget: $('#careerPromoTarget'), careerSteps: $$('.career-step'),
    careerRating: $('#careerRating'), careerAccuracy: $('#careerAccuracy'), careerHeadlines: $('#careerHeadlines'),
    careerResult: $('#careerResult'), careerResultKicker: $('#careerResultKicker'),
    careerResultTitle: $('#careerResultTitle'), careerResultTarget: $('#careerResultTarget'), careerResultSub: $('#careerResultSub'),
    callLog: $('#callLog'), callLogCount: $('#callLogCount'), callLogList: $('#callLogList')
  };
  const verdictButtons = $$('.verdict-btn');

  // ---------------------------------------------------------------------------
  // Career ladder state (localStorage persistent)
  // ---------------------------------------------------------------------------
  const CAREER_KEY = 'underReviewCareerV1';
  const TIERS = ['PRESEASON', 'REGIONAL', 'PRIMETIME', 'PLAYOFFS', 'SUPER BOWL'];
  const TIER_CONFIGS = {
    0: { clockSec: 6.0, speed: 0.90, occlusion: 'none', mix: { borderline: 3, obvious: 3, standard: 4 }, replayPenaltyPts: -75, replayHeatDelta: 10, heatMult: 0.75, startHeat: 0, promoTarget: 75 },
    1: { clockSec: 5.0, speed: 1.00, occlusion: 'pan', mix: { borderline: 4, obvious: 3, standard: 3 }, replayPenaltyPts: -100, replayHeatDelta: 15, heatMult: 1.00, startHeat: 0, promoTarget: 80 },
    2: { clockSec: 4.5, speed: 1.05, occlusion: 'sightline', mix: { borderline: 6, obvious: 2, standard: 2 }, replayPenaltyPts: -150, replayHeatDelta: 20, heatMult: 1.25, startHeat: 15, promoTarget: 85 },
    3: { clockSec: 4.0, speed: 1.10, occlusion: 'tight-cut', mix: { borderline: 7, obvious: 2, standard: 1 }, replayPenaltyPts: -200, replayHeatDelta: 25, heatMult: 1.50, startHeat: 25, promoTarget: 88 },
    4: { clockSec: 3.5, speed: 1.15, occlusion: 'broadcast-block', mix: { borderline: 8, obvious: 2, standard: 0 }, replayPenaltyPts: -250, replayHeatDelta: 30, heatMult: 1.75, startHeat: 30, promoTarget: 90 }
  };
  const DAILY_CONFIG = {
    clockSec: 6.0, speed: 1.0, occlusion: 'none',
    replayPenaltyPts: 0, replayHeatDelta: 0, heatMult: 1.0, startHeat: 20
  };
  const HEADLINE_BANK = {
    masterclass: [
      { kicker: "PERFECT STRIPE", headline: "Crew Calls Flawless Game Under the Lights" },
      { kicker: "ICE IN THE WHISTLE", headline: "Ref Nails Every Bang-Bang Call, Zero Delays" },
      { kicker: "BOOTH UNUSED", headline: "Unstoppable Pace, Unquestioned Accuracy" },
      { kicker: "PLAYOFF READY", headline: "League Office Praises Textbook Officiating" },
      { kicker: "NOTHING TO REVIEW", headline: "Stripes Steal the Show Without Throwing a Fit" }
    ],
    solid: [
      { kicker: "CLEAN & QUICK", headline: "Crew Keeps Game Moving, Survives Late Scare" },
      { kicker: "REPLAY SAVES THE DAY", headline: "Tight Finish Handled Properly by the Booth" },
      { kicker: "BY THE BOOK", headline: "Solid Work on the Sideline and Goal Line" },
      { kicker: "NO EXCUSES", headline: "Coaches Grumble, Tape Backs the Crew" }
    ],
    blown: [
      { kicker: "BLIND JUSTICE", headline: "Missed Call Stains Fourth-Quarter Finish" },
      { kicker: "LEFT IT ON THE TURF", headline: "Costly Late Blunder Decides the Outcome" },
      { kicker: "UNDER FIRE", headline: "League Office Promises 'Full Review' of Crew" },
      { kicker: "SLOW & SLOPPY", headline: "Unnecessary Replays Stall Out Primetime Clash" },
      { kicker: "PHANTOM WHISTLE", headline: "Fans Fume After Brutal Missed Turnaround" }
    ],
    bottlegate: [
      { kicker: "BOTTLEGATE", headline: "Cups Rain Down as Crowd Snaps at Crew" },
      { kicker: "DELAYED IN CHAOS", headline: "15-Minute Halts Follow Meltdown Over Blown Call" },
      { kicker: "GARBAGE TIME", headline: "Turf Buried in Debris After Controversial Whistle" },
      { kicker: "STADIUM BOILS OVER", headline: "Security Shields Stripes From Flying Bottles" }
    ],
    fieldStorm: [
      { kicker: "CREW ESCORTED OFF", headline: "Fans Storm Turf After Disastrous Call" },
      { kicker: "GAME SUSPENDED", headline: "Security Steps In as Officiating Collapses" },
      { kicker: "TOTAL MUTINY", headline: "Home Crowd Takes Over Field Following Goal-Line Rob" },
      { kicker: "DEMOTED ON SIGHT", headline: "League Yanks Crew After Full-Blown Riot" }
    ]
  };

  function defaultCareer() {
    return { week: 1, tier: 0, ratingSum: 0, ratingShifts: 0, correct: 0, calls: 0, headlines: [] };
  }
  function loadCareer() {
    const base = defaultCareer();
    try {
      const raw = localStorage.getItem(CAREER_KEY);
      if (!raw) return base;
      const data = JSON.parse(raw);
      if (!data || typeof data !== 'object') return base;
      base.week = Math.max(1, Math.floor(Number(data.week) || 1));
      base.tier = clamp(Math.floor(Number(data.tier) || 0), 0, TIERS.length - 1);
      base.ratingSum = Math.max(0, Number(data.ratingSum) || 0);
      base.ratingShifts = Math.max(0, Math.floor(Number(data.ratingShifts) || 0));
      base.correct = Math.max(0, Math.floor(Number(data.correct) || 0));
      base.calls = Math.max(0, Math.floor(Number(data.calls) || 0));
      base.headlines = Array.isArray(data.headlines) ? data.headlines.map(h => {
        if (typeof h === 'string') return { kicker: '', headline: h };
        if (h && typeof h === 'object' && typeof h.headline === 'string') {
          return { kicker: typeof h.kicker === 'string' ? h.kicker : '', headline: h.headline };
        }
        return null;
      }).filter(Boolean).slice(0, 3) : [];
      return base;
    } catch (err) { return base; }
  }
  function saveCareer() {
    try { localStorage.setItem(CAREER_KEY, JSON.stringify(career)); } catch (err) { /* storage may be unavailable */ }
  }
  let career = loadCareer();
  function careerCumulativeRating() {
    return career.ratingShifts ? Math.round(clamp(career.ratingSum / career.ratingShifts, 0, 100)) : 0;
  }
  function careerAccuracy() {
    return career.calls ? Math.round(100 * career.correct / career.calls) : 0;
  }
  function updateCareerUI() {
    el.careerWeek.textContent = career.tier === TIERS.length - 1 ? 'SUPER BOWL' : `WEEK ${career.week}`;
    el.careerTier.textContent = TIERS[career.tier];
    const cfg = TIER_CONFIGS[career.tier];
    el.careerPromoTarget.textContent = career.tier < TIERS.length - 1
      ? `NEXT LEVEL TARGET ${cfg.promoTarget}`
      : `TOP LEVEL TARGET ${cfg.promoTarget}`;
    for (const step of el.careerSteps) {
      const idx = Number(step.dataset.tier);
      step.classList.toggle('on', idx === career.tier);
      step.classList.toggle('done', idx < career.tier);
      step.classList.toggle('locked', idx > career.tier);
    }
    el.careerRating.innerHTML = `${careerCumulativeRating()}<span>/100</span>`;
    el.careerAccuracy.innerHTML = `${careerAccuracy()}<span>%</span>`;
    if (career.headlines.length) {
      el.careerHeadlines.innerHTML = career.headlines.map(h => {
        const kicker = h.kicker ? `<span class="career-headline-kicker">${escapeHtml(h.kicker)}</span> · ` : '';
        const label = h.kicker ? `${h.kicker} · ${h.headline}` : h.headline;
        return `<div class="career-headline" title="${escapeHtml(label)}">${kicker}${escapeHtml(h.headline)}</div>`;
      }).join('');
    } else {
      el.careerHeadlines.innerHTML = '<span class="career-empty">No games yet. Start your first week.</span>';
    }
  }
  function applyCareerResult(info) {
    const prevTier = info.playedTier;
    const promoTarget = TIER_CONFIGS[prevTier].promoTarget;
    let newTier = prevTier;
    let status = 'held';
    if (info.isRiot) {
      newTier = Math.max(0, prevTier - 1);
      status = 'suspended';
    } else if (info.composite >= promoTarget) {
      if (prevTier < TIERS.length - 1) { newTier = prevTier + 1; status = 'promoted'; }
      else { newTier = TIERS.length - 1; status = 'top'; }
    } else if (info.composite >= promoTarget - 5) {
      newTier = prevTier;
      status = 'held';
    } else if (prevTier > 0) {
      newTier = prevTier - 1;
      status = 'demoted';
    } else {
      newTier = 0;
      status = 'warning';
    }
    career.tier = newTier;
    career.week = info.playedWeek + 1;
    career.ratingSum += clamp(info.composite, 0, 100);
    career.ratingShifts += 1;
    career.correct += info.correctCount;
    career.calls += info.calls;
    saveCareer();
    updateCareerUI();
    return {
      status, fromTier: prevTier, toTier: newTier, rating: info.composite,
      careerAccuracy: careerAccuracy(),
      weekTag: info.weekTag, composite: careerCumulativeRating(),
      promoTarget, nextTarget: TIER_CONFIGS[newTier].promoTarget
    };
  }
  function addRecentHeadline(entry) {
    career.headlines.unshift({ kicker: String(entry.kicker || ''), headline: String(entry.headline || '') });
    career.headlines = career.headlines.slice(0, 3);
  }
  function renderCareerResult(upd) {
    const titles = {
      suspended: 'SUSPENDED / DEMOTED',
      promoted: `PROMOTED TO ${TIERS[upd.toTier]}`,
      top: 'SUPER BOWL FORM',
      held: `SPOT HELD · ${TIERS[upd.toTier]}`,
      demoted: `DEMOTED TO ${TIERS[upd.toTier]}`,
      warning: `ON NOTICE · ${TIERS[upd.toTier]}`
    };
    const target = upd.promoTarget;
    const holdFloor = target - 5;
    const notes = {
      suspended: upd.toTier < upd.fromTier ? 'Bottlegate ends the week · final rating includes the −25 penalty' : 'Bottlegate ends the week · final rating includes the −25 penalty · bottom level',
      promoted: `${target}+ rating promotes to ${TIERS[upd.toTier]}`,
      top: `${target}+ rating at the top tier`,
      held: `${holdFloor}–${target - 1} rating keeps your ${TIERS[upd.toTier]} spot`,
      demoted: `Under ${holdFloor} rating drops to ${TIERS[upd.toTier]}`,
      warning: `Under ${holdFloor} rating · already at the bottom tier`
    };
    el.careerResult.hidden = false;
    el.careerResult.dataset.status = upd.status;
    el.careerResultKicker.textContent = `CAREER · ${upd.weekTag}`;
    el.careerResultTitle.textContent = titles[upd.status] || titles.held;
    el.careerResultTarget.textContent = upd.toTier === TIERS.length - 1
      ? `NEXT LEVEL TARGET: ${upd.nextTarget} · TOP LEVEL`
      : `NEXT LEVEL TARGET: ${upd.nextTarget}`;
    el.careerResultSub.textContent = `Final rating ${upd.rating} · ${notes[upd.status]} · Reputation ${upd.composite}/100 · ${upd.careerAccuracy}% accuracy`;
  }
  updateCareerUI();
  updateDailyCard();

  const state = {
    phase: 'intro',
    plays: [], playIndex: 0, current: null, scenario: null,
    score: 0, streak: 0,     heat: 12, quarterSeconds: 42,
    mode: 'career', dailyGame: null, careerRecorded: false, headlineSaved: false, careerUpdate: null,
    clockMax: 5, clock: 5, liveTime: 0, hitStop: 0, hitShake: 0, hitShakeDir: { x: 1, y: 0.35 }, shake: 0,
    replayProgress: 0, cameraMode: 0, zoom2x: false, zoomFocus: null,
    results: [], lastOutcome: null, resolvedTimer: 0, resolvedKind: null, pendingRiot: false,
    ambientDebris: [], debrisTimer: 1.2, debrisSeq: 1,
    flagToss: null, refSignal: null, scrubActive: 0, riot: null
  };

  function activeTierConfig() {
    return state.mode === 'career' ? TIER_CONFIGS[clamp(career.tier, 0, TIERS.length - 1)] : DAILY_CONFIG;
  }

  let previewScenario = null;
  let scrubDragId = null;
  const canvasPointer = { id: null, startX: 0, startY: 0, startProgress: 0, moved: false, mode: null, swipeFired: false };
  let lastTap = { t: 0, x: 0, y: 0 };

  // ===========================================================================
  // HUD + controls
  // ===========================================================================
  function streakMultiplier(streak) {
    return streak >= 5 ? 2 : streak >= 3 ? 1.5 : 1;
  }

  function clockMaxFor(heat) {
    const cfg = activeTierConfig();
    const heatDrop = (heat >= 40 ? 0.5 : 0) + (heat >= 70 ? 0.5 : 0);
    return Math.max(2.0, cfg.clockSec - heatDrop);
  }

  function syncCrowd() { Sound.setCrowd(state.heat, state.phase); }

  function setPhase(phase) {
    state.phase = phase;
    app.dataset.phase = phase;
    const replaying = phase === 'replay';
    el.camPill.classList.toggle('is-visible', replaying);
    el.zoomChip.classList.toggle('is-visible', replaying && state.zoom2x);
    if (!replaying) {
      el.frameBadge.classList.remove('is-visible');
      state.scrubActive = 0;
    }
    syncCrowd();
  }

  function updateScoreUI(opts = {}) {
    const { scoreBump = false, streakChange = 0 } = opts;
    el.scoreLabel.textContent = state.mode === 'daily' ? 'IRL Matches' : 'Score';
    if (state.mode === 'daily') {
      const matched = state.results.filter(r => r.isCorrect).length;
      el.score.textContent = `${matched}/${state.plays.length || 0}`;
      if (scoreBump) {
        el.score.classList.remove('bump');
        void el.score.offsetWidth;
        el.score.classList.add('bump');
      }
      return;
    }
    el.score.textContent = formatScore(state.score);
    if (scoreBump) {
      el.score.classList.remove('bump');
      void el.score.offsetWidth;
      el.score.classList.add('bump');
    }
    const mult = streakMultiplier(state.streak);
    el.streakBadge.textContent = `×${mult.toFixed(1)}`;
    el.streakBadge.classList.toggle('tier-1', mult === 1.5);
    el.streakBadge.classList.toggle('tier-2', mult === 2);
    el.streakBadge.title = state.streak >= 3
      ? `Streak ${state.streak} · ${mult.toFixed(1)}× points`
      : 'Streak multiplier: 1.5× at 3, 2.0× at 5';
    if (streakChange !== 0) {
      const cls = streakChange > 0 ? 'bump' : 'drop';
      el.streakBadge.classList.remove('bump', 'drop');
      void el.streakBadge.offsetWidth;
      el.streakBadge.classList.add(cls);
    }
  }

  function updateHeatUI() {
    const shown = Math.round(clamp(state.heat, 0, 100));
    el.heatFill.style.width = `${shown}%`;
    el.heatMeter.dataset.level = shown >= 70 ? 'hot' : shown >= 40 ? 'warm' : 'cool';
    el.heatMeter.classList.toggle('is-hot', shown >= 70);
    el.heatPct.textContent = `${shown}%`;
    const track = el.heatMeter.querySelector('.heat-track');
    if (track) track.setAttribute('aria-valuenow', String(shown));
    const reviewBadge = document.getElementById('reviewBadge');
    if (reviewBadge) {
      const lateClock = state.phase === 'live' && (state.quarterSeconds <= 18 || (state.clockMax > 0 && state.clock / state.clockMax <= 0.35));
      const highHeat = shown >= 70 && (state.phase === 'live' || state.phase === 'replay');
      reviewBadge.classList.toggle('is-tension', !!(lateClock || highHeat));
    }
  }

  function setHeat(value) {
    state.heat = clamp(value, 0, 100);
    updateHeatUI();
    syncCrowd();
  }

  function updateContextPill() {
    if (state.phase === 'intro' && !state.current) { el.contextPill.textContent = 'TWO MODES · MAKE THE CALL'; return; }
    const n = state.plays.length || 0;
    if (state.mode === 'daily') {
      el.contextPill.textContent = `REAL GAME · CALL ${Math.min(state.playIndex + 1, n)}/${n}`;
      return;
    }
    const manifestClock = state.current && state.current.manifest && state.current.manifest.clock;
    const clockText = manifestClock || `Q4 ${formatClock(state.quarterSeconds)}`;
    el.contextPill.textContent = `PLAY ${state.playIndex + 1}/${n || 10} · ${clockText}`;
  }

  function updateVerdictLabels() {
    if (!state.current) return;
    const [a, b] = state.current.verdictOptions;
    for (const btn of verdictButtons) {
      const label = btn.querySelector('.verdict-main');
      if (!label) continue;
      const text = btn.dataset.verdict === '0' ? a : b;
      label.textContent = text;
      const longest = Math.max(...text.split(/\s+/).map(w => w.length));
      label.classList.toggle('len-8', longest >= 8 && longest < 10);
      label.classList.toggle('len-10', longest >= 10 && longest < 12);
      label.classList.toggle('len-12', longest >= 12);
    }
  }

  function setDeck(name) {
    el.liveDeck.hidden = name !== 'live';
    el.replayDeck.hidden = name !== 'replay';
  }

  function flashPlayLabel(text) {
    el.playLabel.textContent = text;
    el.playLabel.classList.remove('show');
    void el.playLabel.offsetWidth;
    el.playLabel.classList.add('show');
  }

  function updateClockUI() {
    const ratio = clamp(state.clock / state.clockMax, 0, 1);
    el.clockFill.style.transform = `scaleX(${ratio})`;
    el.clockFill.classList.toggle('is-low', ratio <= 0.46 && ratio > 0.22);
    el.clockFill.classList.toggle('is-critical', ratio <= 0.22);
  }

  function updateCamPill() {
    const m = state.current && state.current.manifest;
    if (m && m.camera && Array.isArray(m.camera.availableAngles) && m.camera.availableAngles.length) {
      const idx = state.cameraMode % m.camera.availableAngles.length;
      el.camLabel.textContent = `CAM ${idx + 1} · ${m.camera.availableAngles[idx]}`;
      return;
    }
    if (!state.scenario) { el.camLabel.textContent = 'CAM 1 · WIDE'; return; }
    const cam = state.scenario.cameras[state.cameraMode];
    el.camLabel.textContent = `CAM ${state.cameraMode + 1} · ${cam.name}`;
  }

  function updateZoomChip() {
    el.zoomChip.classList.toggle('is-visible', state.phase === 'replay' && state.zoom2x);
  }

  function hideFeedback() {
    el.feedback.classList.remove('show');
    if (el.feedbackSource) el.feedbackSource.hidden = true;
  }

  // Penalty flag toss: flies from the official's side onto the turf near the
  // decisive spot, then shows brief confirmation and pick-up feedback.
  function triggerFlagToss(sc) {
    const ks = sc.sample(sc.keyTime);
    let tx, ty;
    if (sc.flagSpot) { tx = sc.flagSpot.x; ty = sc.flagSpot.y; }
    else if (ks.ball && (ks.ball.z || 0) < 1.4) { tx = ks.ball.x; ty = ks.ball.y + 0.5; }
    else { const p = ks.players[0]; tx = p.x; ty = p.y + 0.6; }
    state.flagToss = { t: 0, tx, ty };
  }

  // On-field referee signals for non-flag verdicts. They render for ~0.95s
  // directly over the stage during the resolved beat.
  function signalKindForLabel(label) {
    if (/^FLAG:/.test(label)) return 'flag';
    if (label === 'TOUCHDOWN' || label === 'CATCH / TD') return 'touchdown';
    if (label === 'INCOMPLETE' || label === 'NO FLAG' || label === 'CATCH / INCOMPLETE') return 'incomplete';
    if (label === 'FUMBLE' || label === 'TURNOVER' || label === 'INTERCEPTION') return 'turnover';
    return 'whistle';
  }

  function signalCaptionFor(kind, label) {
    if (kind === 'touchdown') return 'TOUCHDOWN';
    if (kind === 'whistle') return `WHISTLE · ${label}`;
    return label;
  }

  function triggerRefSignal(label, sc, play) {
    const kind = signalKindForLabel(label);
    const ks = sc.sample(sc.keyTime);
    const ball = ks.ball;
    const players = ks.players || [];
    const nearestTo = (list, pt) => {
      let best = null, bestD = Infinity;
      for (const pl of list) {
        const d = Math.hypot(pl.x - pt.x, pl.y - pt.y);
        if (d < bestD) { bestD = d; best = pl; }
      }
      return best;
    };
    const carrier = nearestTo(players, ball) || players[0] || { x: ball.x, y: ball.y, team: 'home' };
    let target = { x: ball.x, y: ball.y };
    let team = null;
    if (kind === 'turnover') {
      team = label === 'TURNOVER' ? 'home' : 'away';
      const recover = nearestTo(players.filter(pl => pl.team === team), ball);
      if (recover) target = { x: recover.x, y: recover.y };
    }
    state.refSignal = {
      kind, label,
      caption: signalCaptionFor(kind, label),
      ball: { x: ball.x, y: ball.y },
      carrier: { x: carrier.x, y: carrier.y },
      target,
      team, t: 0
    };
  }

  function showFeedback(o) {
    el.feedback.dataset.kind = o.kind;
    el.feedbackKicker.textContent = o.kicker;
    el.feedbackTitle.textContent = o.title;
    el.feedbackSub.textContent = o.sub;
    el.feedbackPts.textContent = state.mode === 'daily' ? (o.points > 0 ? '+1' : '—') : formatSigned(o.points);
    el.feedbackPts.className = `feedback-pts ${o.points > 0 ? 'pos' : o.points < 0 ? 'neg' : ''}`;
    if (el.feedbackSource) {
      const source = state.mode === 'daily' && o.source && o.source.url ? o.source : null;
      if (source) {
        el.feedbackSource.hidden = false;
        el.feedbackSource.href = source.url;
        el.feedbackSource.textContent = `SOURCE: ${source.label || 'Link'} ↗`;
        if (el.feedbackBackup) {
          const backup = source.backup && source.backup.url ? source.backup : null;
          if (backup) {
            el.feedbackBackup.hidden = false;
            el.feedbackBackup.href = backup.url;
            el.feedbackBackup.textContent = `FREE BACKUP: ${backup.label || 'Link'} ↗`;
          } else {
            el.feedbackBackup.hidden = true;
            el.feedbackBackup.removeAttribute('href');
            el.feedbackBackup.textContent = '';
          }
        }
      } else {
        el.feedbackSource.hidden = true;
        el.feedbackSource.removeAttribute('href');
        el.feedbackSource.textContent = '';
        if (el.feedbackBackup) {
          el.feedbackBackup.hidden = true;
          el.feedbackBackup.removeAttribute('href');
          el.feedbackBackup.textContent = '';
        }
      }
    }
    el.feedback.classList.add('show');
  }

  // ===========================================================================
  // Replay UI + camera controls
  // ===========================================================================
  function updateReplayUI() {
    if (!state.scenario) return;
    const sc = state.scenario;
    const p = clamp(state.replayProgress, 0, 1);
    el.scrubFill.style.width = `${p * 100}%`;
    const w = el.scrubber.clientWidth;
    const usable = Math.max(0, w - 22);
    el.scrubThumb.style.left = `${11 + p * usable}px`;
    const t = sc.replayStart + p * (sc.replayEnd - sc.replayStart);
    el.scrubReadout.textContent = `${t.toFixed(2)}s`;
    el.scrubber.setAttribute('aria-valuenow', String(Math.round(p * 100)));
    // Neutral 0.8-second decision window band + tick cluster (no exact answer tick).
    const span = Math.max(0.2, sc.replayEnd - sc.replayStart);
    const kp = clamp((sc.keyTime - sc.replayStart) / span, 0, 1);
    const winW = clamp(0.8 / span, 0.14, 0.58);
    const winL = clamp(kp - winW / 2, 0, 1 - winW);
    el.scrubKey.style.left = `${winL * 100}%`;
    el.scrubKey.style.width = `${winW * 100}%`;
    el.scrubPlayhead.style.left = `${p * 100}%`;
  }

  function markScrubbing(hold = 0.55) {
    if (state.phase !== 'replay') return;
    state.scrubActive = Math.max(state.scrubActive, hold);
    el.frameBadge.classList.add('is-visible');
  }

  function setReplayProgress(p) {
    if (!state.scenario) return;
    state.replayProgress = clamp(p, 0, 1);
    const sc = state.scenario;
    state.liveTime = sc.replayStart + state.replayProgress * (sc.replayEnd - sc.replayStart);
    updateReplayUI();
  }

  function scrubProgressFromClientX(clientX) {
    const rect = el.scrubber.getBoundingClientRect();
    return clamp((clientX - rect.left - 11) / Math.max(1, rect.width - 22), 0, 1);
  }

  function enterReplay() {
    if (state.phase !== 'live' || !state.scenario) return;
    state.replayProgress = 0;
    state.cameraMode = 0;
    state.zoom2x = false;
    state.zoomFocus = null;
    state.hitStop = 0;
    state.hitShake = 0;
    state.shake = 0;
    state.flagToss = null;
    state.refSignal = null;
    state.scrubActive = 0;
    el.frameBadge.classList.remove('is-visible');
    state.liveTime = state.scenario.replayStart;
    el.liveDeck.hidden = true;
    el.replayDeck.hidden = false;
    hideFeedback();
    updateCamPill();
    setPhase('replay');
    updateReplayUI();
    Sound.shutter();
    Haptics.pulse(26);
  }

  function toggleCamera() {
    if (state.phase !== 'replay' || !state.scenario) return;
    state.cameraMode = 1 - state.cameraMode;
    state.zoom2x = false;
    state.zoomFocus = null;
    updateCamPill();
    updateZoomChip();
    Sound.camClick(state.cameraMode === 1);
  }

  // Cast a screen point back into the world and pick where it meets chest height.
  // That keeps a double-tap zoom centered on the players, not on the grass behind them.
  function screenToBaseWorld(sx, sy) {
    const sc = state.scenario;
    const base0 = sc.cameras[state.cameraMode];
    // Use the same ball follow as buildFrame so the tap focus lands on the player.
    const tNow = sc.replayStart + clamp(state.replayProgress, 0, 1) * (sc.replayEnd - sc.replayStart);
    const base = followBall(base0, sc.sample(tNow).ball);
    const cam = makeSideCam({ cam: base, shakeX: 0, shakeY: 0 }, view.w, view.h);
    const nx = (sx - cam.W / 2) / cam.focal;
    const ny = -(sy - (cam.centerY ?? cam.H / 2)) / cam.focal;
    const dx = cam.fx + cam.rx * nx + cam.ux * ny;
    const dy = cam.fy + cam.ry * nx + cam.uy * ny;
    const dz = cam.fz + cam.rz * nx + cam.uz * ny;
    if (dz >= -0.0001) return null;
    const t = (1.0 - cam.ez) / dz;
    if (t <= 0) return null;
    return {
      x: clamp(cam.ex + dx * t, 86, 112),
      y: clamp(cam.ey + dy * t, 32, 52.8)
    };
  }

  function toggleZoomAt(sx, sy) {
    if (state.phase !== 'replay' || !state.scenario) return;
    if (state.zoom2x) {
      state.zoom2x = false;
      state.zoomFocus = null;
      Sound.camClick(false);
    } else {
      const focus = screenToBaseWorld(sx, sy);
      if (!focus) return;
      state.zoomFocus = focus;
      state.zoom2x = true;
      Sound.camClick(true);
    }
    updateZoomChip();
  }

  // ===========================================================================
  // Play flow
  // ===========================================================================
  // ---------------------------------------------------------------------------
  // Data-driven JSON Play Manifest Loader (plays.json)
  // Fetches plays.json once at startup, preloads active play WebP frames, and
  // binds rulings, clock, playType, and camera metadata while preserving
  // fallback support for un-migrated plays.
  // ---------------------------------------------------------------------------
  const PlayManifestLoader = (() => {
    let manifests = [];
    const byId = Object.create(null);
    const byPlayType = Object.create(null);
    const imageCache = Object.create(null);
    let loaded = false;

    function normType(str) {
      return String(str || '').trim().toUpperCase();
    }

    function indexAll(list) {
      manifests = Array.isArray(list) ? list : [];
      for (const m of manifests) {
        if (!m || !m.id) continue;
        byId[m.id] = m;
        if (m.playType) byPlayType[normType(m.playType)] = m;
      }
      loaded = true;
    }

    function preloadFrames(manifest) {
      if (!manifest || !Array.isArray(manifest.frames) || typeof Image === 'undefined') return;
      for (const f of manifest.frames) {
        if (!f || !f.src || imageCache[f.src]) continue;
        const img = new Image();
        img.decoding = 'async';
        img.src = f.src;
        imageCache[f.src] = img;
      }
    }

    function getFrameImage(src) {
      if (!src) return null;
      if (!imageCache[src] && typeof Image !== 'undefined') {
        const img = new Image();
        img.decoding = 'async';
        img.src = src;
        imageCache[src] = img;
      }
      return imageCache[src] || null;
    }

    function findForPlay(play) {
      if (!play) return null;
      if (play.manifestId && byId[play.manifestId]) return byId[play.manifestId];
      if (play.id && byId[play.id]) return byId[play.id];
      if (play.label && byPlayType[normType(play.label)]) return byPlayType[normType(play.label)];
      return null;
    }

    function bindPlay(play) {
      const m = findForPlay(play);
      if (!m) return null;
      play.manifest = m;
      if (m.playType) play.label = m.playType;
      if (m.rulings && m.rulings.a && m.rulings.b) {
        play.verdictOptions = [m.rulings.a.label, m.rulings.b.label];
        if (m.rulings.correctId) {
          play.correct = m.rulings.correctId === m.rulings.a.id ? 0 : 1;
        }
        if (m.rulings.proofNote) {
          play.why = m.rulings.proofNote;
        }
      }
      preloadFrames(m);
      return m;
    }

    function init() {
      if (typeof fetch !== 'function') return Promise.resolve([]);
      return fetch('plays.json', { cache: 'no-cache' })
        .then(r => (r.ok ? r.json() : []))
        .then(list => {
          indexAll(list);
          if (state.current && !state.current.manifest) {
            if (bindPlay(state.current)) {
              updateContextPill();
              updateVerdictLabels();
              updateCamPill();
            }
          }
          return manifests;
        })
        .catch(() => []);
    }

    const api = {
      init,
      bindPlay,
      preloadFrames,
      getFrameImage,
      get loaded() { return loaded; },
      list() { return manifests.slice(); },
      getById(id) { return byId[id] || null; }
    };
    if (typeof window !== 'undefined') window.UnderReviewManifests = api;
    return api;
  })();

  // Fetch plays.json once at startup
  PlayManifestLoader.init();

  function loadPlay(index) {
    state.playIndex = index;
    state.current = state.plays[index];
    PlayManifestLoader.bindPlay(state.current);
    state.scenario = SCENARIOS[state.current.type].build(state.current);
    const Q4_CLOCKS = [42, 35, 24, 18, 12, 9, 6, 4, 2, 1];
    state.quarterSeconds = Q4_CLOCKS[index % Q4_CLOCKS.length];
    state.clockMax = clockMaxFor(state.heat);
    state.clock = state.clockMax;
    state.liveTime = 0;
    state.hitStop = 0;
    state.hitShake = 0;
    state.shake = 0;
    state.flagToss = null;
    state.refSignal = null;
    state.scrubActive = 0;
    el.frameBadge.classList.remove('is-visible');
    state.replayProgress = 0;
    state.cameraMode = 0;
    state.zoom2x = false;
    state.zoomFocus = null;
    state.resolvedTimer = 0;
    state.resolvedKind = null;
    state.pendingRiot = false;
    state.lastOutcome = null;
    state.ambientDebris = [];
    state.debrisTimer = 1.2;

    hideFeedback();
    updateContextPill();
    updateVerdictLabels();
    updateCamPill();
    updateClockUI();
    updateReplayUI();
    setDeck('live');
    setPhase('live');
    const title = state.current.daily
      ? state.current.daily.callTitle
      : (state.current.manifest ? state.current.manifest.playType : state.current.label);
    flashPlayLabel(title);
  }

  function startShift(mode = 'daily') {
    Sound.init();
    Sound.resume();
    state.mode = mode === 'career' ? 'career' : 'daily';
    state.dailyGame = state.mode === 'daily' ? dailyGameForDate() : null;
    state.careerRecorded = false;
    state.headlineSaved = false;
    state.careerUpdate = null;
    app.classList.toggle('is-daily', state.mode === 'daily');
    el.summaryOverlay.classList.remove('is-daily');
    el.careerResult.hidden = true;
    state.plays = state.mode === 'career' ? buildCareerShift(career.tier) : buildDailyPlays(state.dailyGame);
    state.playIndex = 0;
    state.score = 0;
    state.streak = 0;
    state.heat = activeTierConfig().startHeat;
    state.results = [];
    state.lastOutcome = null;
    state.pendingRiot = false;
    state.ambientDebris = [];
    state.debrisTimer = 1.2;
    state.riot = null;
    state.flagToss = null;
    state.refSignal = null;
    state.hitShake = 0;
    state.hitStop = 0;
    state.scrubActive = 0;
    el.frameBadge.classList.remove('is-visible');
    state.shake = 0;
    state.zoom2x = false;
    state.zoomFocus = null;
    el.introOverlay.hidden = true;
    el.summaryOverlay.hidden = true;
    el.riotOverlay.hidden = true;
    hideFeedback();
    updateScoreUI();
    updateHeatUI();
    loadPlay(0);
  }

  function returnToIntro() {
    Sound.init();
    Sound.resume();
    state.mode = 'career';
    state.heat = 12;
    state.score = 0;
    state.streak = 0;
    state.plays = [];
    state.playIndex = 0;
    state.current = null;
    state.scenario = null;
    state.dailyGame = null;
    state.results = [];
    state.lastOutcome = null;
    state.pendingRiot = false;
    state.riot = null;
    state.flagToss = null;
    state.refSignal = null;
    state.ambientDebris = [];
    state.zoom2x = false;
    state.zoomFocus = null;
    state.resolvedTimer = 0;
    state.resolvedKind = null;
    app.classList.remove('is-daily');
    el.summaryOverlay.hidden = true;
    el.summaryOverlay.classList.remove('is-daily');
    el.riotOverlay.hidden = true;
    el.introOverlay.hidden = false;
    el.liveDeck.hidden = true;
    el.replayDeck.hidden = true;
    el.careerResult.hidden = true;
    hideFeedback();
    setPhase('intro');
    updateScoreUI();
    updateHeatUI();
    updateContextPill();
    updateCareerUI();
    updateDailyCard();
  }

  // ===========================================================================
  // Scoring + outcome rules
  //   Live correct ............ +300 × streak, Heat −10
  //   Replay correct .......... +150 × streak, Heat −5   (borderline only)
  //   Replay on obvious ....... tier.replayPenaltyPts, pace break, Heat +replayHeatDelta
  //   Live wrong / no call .... −250, streak reset, Heat +30 against home / +15 for home
  //   Replay wrong ............ −400, streak reset, Heat +40
  //   Career tiers multiply every positive Heat gain by tier.heatMult (cap 100%).
  // ===========================================================================
  function resolveCall(choice, opts = {}) {
    if (state.phase !== 'live' && state.phase !== 'replay') return;
    if (!state.current || !state.scenario) return;
    const timedOut = !!opts.timedOut;
    const phaseAtCall = state.phase;
    const mode = phaseAtCall === 'replay' ? 'replay' : 'live';
    const play = state.current;
    const chosen = timedOut ? null : choice;
    const correct = !timedOut && chosen === play.correctVerdict;
    const prevStreak = state.streak, prevHeat = state.heat;
    const elapsed = state.clockMax - state.clock;
    const speedScore = clamp(100 - 30 * clamp(elapsed / state.clockMax, 0, 1), 0, 100);

    const tierCfg = activeTierConfig();
    let kind, scoreDelta = 0, baseHeatDelta = 0, heatDelta = 0, pace = 0;
    let newStreak = prevStreak;

    if (mode === 'replay' && play.isObvious) {
      kind = 'unnecessary';
      scoreDelta = tierCfg.replayPenaltyPts; baseHeatDelta = tierCfg.replayHeatDelta; newStreak = 0; pace = 10;
    } else if (mode === 'replay') {
      if (correct) {
        kind = 'correct';
        newStreak = prevStreak + 1;
        scoreDelta = Math.round(150 * streakMultiplier(newStreak));
        baseHeatDelta = -5; pace = 64;
      } else {
        kind = 'wrong';
        newStreak = 0; scoreDelta = -400; baseHeatDelta = 40; pace = 54;
      }
    } else if (correct) {
      kind = 'correct';
      newStreak = prevStreak + 1;
      scoreDelta = Math.round(300 * streakMultiplier(newStreak));
      baseHeatDelta = -10; pace = speedScore;
    } else {
      kind = timedOut ? 'timeout' : 'wrong';
      newStreak = 0; scoreDelta = -250; pace = timedOut ? 0 : speedScore;
      baseHeatDelta = play.homeTeamFavored ? 30 : 15;
    }

    if (state.mode === 'daily') {
      kind = correct ? 'correct' : (timedOut ? 'timeout' : 'wrong');
      newStreak = 0;
      scoreDelta = correct ? 1 : 0;
      pace = correct ? 100 : 0;
      heatDelta = correct ? -8 : 12;
    } else {
      heatDelta = baseHeatDelta > 0 ? baseHeatDelta * tierCfg.heatMult : baseHeatDelta;
    }
    const newHeat = clamp(prevHeat + heatDelta, 0, 100);
    state.score += scoreDelta;
    state.streak = newStreak;
    const outcome = {
      playId: play.id, type: play.type, mode, kind, timedOut,
      choice: chosen, correctVerdict: play.correctVerdict, isCorrect: correct,
      scoreDelta, heatDelta, pace, streakAfter: newStreak, homeTeamFavored: play.homeTeamFavored,
      note: play.daily ? play.daily.why : '', callTitle: play.daily ? play.daily.callTitle : '',
      source: play.daily ? play.daily.source : null
    };
    state.results.push(outcome);
    state.lastOutcome = outcome;

    setHeat(newHeat);
    updateScoreUI({ scoreBump: true, streakChange: newStreak - prevStreak });

    const correctLabel = play.verdictOptions[play.correctVerdict];
    const chosenLabel = chosen == null ? 'NO CALL' : play.verdictOptions[chosen];
    const mult = streakMultiplier(newStreak);
    let kicker = '', title = '', sub = '';
    const heatAbs = Math.abs(heatDelta);
    const heatAbsText = Number.isInteger(heatAbs) ? String(heatAbs) : heatAbs.toFixed(1);
    const heatText = `Heat ${heatDelta >= 0 ? '+' : '−'}${heatAbsText}%`;
    if (kind === 'correct') {
      if (mode === 'replay') {
        kicker = 'REPLAY CONFIRMED';
        sub = `${heatText} · Streak ${newStreak}`;
      } else {
        kicker = newStreak >= 3 ? `INSTANT CALL · STREAK ×${mult.toFixed(1)}` : 'INSTANT CALL';
        sub = `${heatText} · Streak ${newStreak}`;
      }
      title = chosenLabel;
    } else if (kind === 'unnecessary') {
      kicker = 'OBVIOUS PLAY · REPLAY';
      title = 'UNNECESSARY REPLAY';
      sub = `Correct ruling: ${correctLabel} · ${heatText}`;
    } else if (kind === 'timeout') {
      kicker = 'CLOCK EXPIRED · NO CALL';
      title = 'TOO LATE';
      sub = `Correct ruling: ${correctLabel} · ${heatText}`;
    } else {
      kicker = mode === 'replay' ? 'REPLAY REVIEW · MISSED' : 'INSTANT CALL · MISSED';
      title = 'WRONG CALL';
      sub = `Correct ruling: ${correctLabel} · ${heatText}`;
    }

    if (play.daily) {
      if (correct) { kicker = 'IRL CALL · YOU MATCHED'; title = correctLabel; sub = play.daily.why; }
      else if (timedOut) { kicker = 'IRL CALL · NO PICK'; title = correctLabel; sub = play.daily.why; }
      else { kicker = `IRL CALL · YOU PICKED ${chosenLabel}`; title = correctLabel; sub = play.daily.why; }
    }

    state.hitStop = 0;
    state.hitShake = 0;
    state.shake = newHeat >= 100 ? 1.35 : 0.95;
    state.flagToss = null;
    state.refSignal = null;
    if (chosen != null) {
      const selectedLabel = play.verdictOptions[chosen];
      if (/^FLAG:/.test(selectedLabel)) triggerFlagToss(state.scenario);
      else triggerRefSignal(selectedLabel, state.scenario, play);
    }
    setDeck(mode === 'replay' ? 'replay' : 'live');
    setPhase('resolved');
    showFeedback({ kind, kicker, title, sub, points: scoreDelta, source: play.daily ? play.daily.source : null });

    const allowRiot = state.mode !== 'daily';
    if (newHeat >= 100 && allowRiot) state.resolvedTimer = 1.05;
    else state.resolvedTimer = kind === 'correct' ? 1.55 : 1.8;
    state.resolvedKind = kind;
    state.pendingRiot = allowRiot && newHeat >= 100;

    Sound.whistle();
    Haptics.pulse(32);
    if (kind === 'correct') Sound.confirm(0.11);
    else {
      Sound.buzz(0.05);
      Haptics.pulse([55, 35, 80]);
    }
  }

  // ===========================================================================
  // Crowd trouble: ambient debris and the 100% Bottlegate field storm
  // ===========================================================================
  function spawnAmbientDebris() {
    const fromLeft = Math.random() < 0.5;
    const dur = 0.72 + Math.random() * 0.3;
    const d = {
      id: state.debrisSeq++,
      kind: Math.random() < 0.58 ? 'bottle' : 'cup',
      nx0: fromLeft ? -0.10 : 1.10,
      ny0: 0.97 + Math.random() * 0.05,
      nx1: fromLeft ? 0.06 + Math.random() * 0.18 : 0.76 + Math.random() * 0.18,
      ny1: 0.56 + Math.random() * 0.24,
      age: 0, dur, peak: 80 + Math.random() * 95,
      rot: Math.random() * TAU, spin: (Math.random() < 0.5 ? -1 : 1) * (4.5 + Math.random() * 5),
      scale: 0.82 + Math.random() * 0.38, bounceH: 10 + Math.random() * 16, life: dur + 2.3
    };
    state.ambientDebris.push(d);
    if (state.ambientDebris.length > 4) state.ambientDebris.shift();
  }

  function updateAmbientDebris(dt, allowSpawn) {
    const liveish = state.phase === 'live' || state.phase === 'resolved';
    if (allowSpawn && liveish && state.heat >= 75) {
      state.debrisTimer -= dt;
      if (state.debrisTimer <= 0) {
        spawnAmbientDebris();
        const h = clamp((state.heat - 75) / 25, 0, 1);
        state.debrisTimer = lerp(2.0, 0.9, h) + Math.random() * 0.5;
      }
    }
    for (let i = state.ambientDebris.length - 1; i >= 0; i--) {
      const d = state.ambientDebris[i];
      const prev = d.age;
      d.age += dt;
      if (prev < d.dur && d.age >= d.dur) {
        Sound.thud(0.055);
        state.shake = Math.max(state.shake, 0.45);
      }
      if (d.age > d.life) state.ambientDebris.splice(i, 1);
    }
  }

  function createRiotStorm() {
    const rnd = seeded(9001);
    const debris = [];
    const total = 30;
    for (let i = 0; i < total; i++) {
      const fromLeft = i % 2 === 0;
      const delay = (i < 14 ? i * 0.045 : 0.5 + (i - 14) * 0.06) + rnd() * 0.07;
      const dur = 0.52 + rnd() * 0.52;
      debris.push({
        kind: i % 3 === 0 ? 'bottle' : i % 3 === 1 ? 'cup' : 'foam',
        nx0: fromLeft ? -0.12 - rnd() * 0.1 : 1.12 + rnd() * 0.1,
        ny0: 0.06 + rnd() * 0.5,
        nx1: 0.07 + rnd() * 0.86,
        ny1: 0.4 + rnd() * 0.44,
        delay, dur, peak: 95 + rnd() * 170,
        rot: rnd() * TAU, spin: (rnd() < 0.5 ? -1 : 1) * (5 + rnd() * 7),
        scale: 0.95 + rnd() * 0.62, bounceH: 14 + rnd() * 34, life: dur + 4.5
      });
    }
    const rushers = [];
    for (let i = 0; i < 8; i++) {
      const fromBottom = i % 3 === 0;
      let nx0, ny0, nx1, ny1, dir;
      if (fromBottom) {
        // Rush up from the bottom edge, then fan out on the turf.
        nx0 = 0.16 + rnd() * 0.68;
        ny0 = 1.14 + rnd() * 0.08;
        nx1 = clamp(nx0 + (rnd() - 0.5) * 0.16, 0.08, 0.92);
        ny1 = 0.58 + rnd() * 0.22;
        dir = nx1 >= nx0 ? 1 : -1;
      } else {
        // Spill in from the lower left and right sideline edges.
        const fromLeft = i % 2 === 1;
        nx0 = fromLeft ? -0.18 - rnd() * 0.14 : 1.18 + rnd() * 0.14;
        ny0 = 0.76 + rnd() * 0.22;
        nx1 = clamp(fromLeft ? 0.12 + rnd() * 0.36 : 0.88 - rnd() * 0.36, 0.08, 0.92);
        ny1 = 0.58 + rnd() * 0.22;
        dir = fromLeft ? 1 : -1;
      }
      rushers.push({
        nx0, ny0, nx1, ny1, dir,
        delay: 0.04 + rnd() * 0.46,
        dur: 0.95 + rnd() * 0.5, scale: 0.72 + rnd() * 0.6, phase: rnd() * TAU
      });
    }
    return { t: 0, debris, rushers };
  }

  function startRiot() {
    state.pendingRiot = false;
    hideFeedback();
    state.ambientDebris = [];
    state.flagToss = null;
    state.refSignal = null;
    state.hitShake = 0;
    state.riot = createRiotStorm();
    el.liveDeck.hidden = true;
    el.replayDeck.hidden = true;
    el.riotFlash.textContent = 'DELAY: FANS STORMING FIELD';
    el.riotOverlay.hidden = true;
    void el.riotOverlay.offsetWidth;
    el.riotOverlay.hidden = false;
    state.heat = 100;
    updateHeatUI();
    setPhase('riot');
    state.shake = 0;
    Sound.riotSurge();
    Haptics.pulse([110, 60, 90, 55, 140, 60, 220]);
  }

  function updateRiot(dt) {
    const r = state.riot;
    if (!r) return;
    const prev = r.t;
    r.t += dt;
    let landed = 0;
    for (const d of r.debris) {
      const lt = d.delay + d.dur;
      if (prev < lt && r.t >= lt) landed++;
    }
    if (landed > 0) Sound.thud(0.08);
    const flashText = Math.floor(r.t / 0.46) % 2 === 0
      ? 'DELAY: FANS STORMING FIELD'
      : 'BOTTLEGATE — CREW ESCORTED OUT';
    if (el.riotFlash.textContent !== flashText) el.riotFlash.textContent = flashText;
    if (r.t >= 3.1) {
      el.riotOverlay.hidden = true;
      showSummary(true);
    }
  }

  // ===========================================================================
  // End-of-shift summary
  // ===========================================================================
  function pickShiftHeadline(composite, heat, isRiot) {
    let bucket;
    if (isRiot || heat >= 100) bucket = Math.random() < 0.5 ? 'fieldStorm' : 'bottlegate';
    else if (composite >= 95) bucket = 'masterclass';
    else if (composite >= 80) bucket = 'solid';
    else bucket = 'blown';
    const list = HEADLINE_BANK[bucket];
    return { bucket, ...list[Math.floor(Math.random() * list.length)] };
  }

  function buildCallLog(results) {
    const isDaily = state.mode === 'daily';
    el.callLogList.innerHTML = results.map(o => {
      const def = PLAY_POOL.find(p => p.id === o.playId) || state.plays.find(p => p.id === o.playId);
      const typeLabel = def ? def.label : String(o.type || '').toUpperCase();
      const yours = o.choice == null ? 'NO CALL' : (def ? def.verdictOptions[o.choice] : '—');
      const actual = def ? def.verdictOptions[o.correctVerdict] : '—';
      const ptsCls = isDaily ? (o.isCorrect ? 'pos' : 'neg') : (o.scoreDelta > 0 ? 'pos' : o.scoreDelta < 0 ? 'neg' : 'zero');
      const ptsText = isDaily ? (o.isCorrect ? 'MATCH' : 'MISS') : formatSigned(o.scoreDelta);
      const trap = o.kind === 'unnecessary' ? '<span class="call-log-flag">REPLAY TRAP</span>' : '';
      const actualTag = isDaily ? 'IRL CALL' : 'ACTUAL';
      const note = isDaily && o.note ? `<div class="call-log-note">${escapeHtml(o.note)}</div>` : '';
      const source = isDaily && o.source && o.source.url
        ? `<div class="call-log-source">SOURCE: <a href="${escapeHtml(o.source.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(o.source.label || 'Source')} ↗</a>${o.source.backup && o.source.backup.url ? ` · FREE BACKUP: <a href="${escapeHtml(o.source.backup.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(o.source.backup.label || 'Backup')} ↗</a>` : ''}</div>`
        : '';
      return `<div class="call-log-row" data-delta="${ptsCls}">` +
        `<div class="call-log-top"><span class="call-log-type">${escapeHtml(typeLabel)}</span>` +
        `<b class="call-log-pts ${ptsCls}">${ptsText}</b></div>` +
        `<div class="call-log-detail">YOU: <b>${escapeHtml(yours)}</b> · ${actualTag}: <b>${escapeHtml(actual)}</b>${trap}</div>${note}${source}` +
        `</div>`;
    }).join('');
    el.callLogCount.textContent = `${results.length} ${results.length === 1 ? 'CALL' : 'CALLS'}`;
    el.callLog.open = false;
  }

  function showSummary(isRiot) {
    hideFeedback();
    el.riotOverlay.hidden = true;
    state.ambientDebris = [];
    state.riot = null;
    state.refSignal = null;
    state.flagToss = null;

    const results = state.results;
    const n = results.length;
    const correctCount = results.filter(r => r.isCorrect).length;
    const accuracy = n ? (correctCount / n) * 100 : 0;
    const pace = n ? results.reduce((sum, r) => sum + r.pace, 0) / n : 0;
    const riotPenalty = isRiot ? 25 : 0;
    const composite = Math.round(clamp(accuracy * 0.7 + pace * 0.3 - riotPenalty, 0, 100));
    const letter = composite >= 95 ? 'A+' : composite >= 88 ? 'A' : composite >= 80 ? 'B' : composite >= 70 ? 'C' : composite >= 60 ? 'D' : 'F';
    const playedWeek = career.week;
    const playedTier = career.tier;
    const weekTag = playedTier === TIERS.length - 1 ? 'SUPER BOWL' : `WEEK ${playedWeek}`;
    const heat = Math.round(clamp(state.heat, 0, 100));
    const replayPenalties = results.filter(r => r.kind === 'unnecessary').length;
    const isDaily = state.mode === 'daily';
    const selected = isDaily ? null : pickShiftHeadline(composite, heat, !!isRiot);

    el.summaryOverlay.classList.toggle('is-daily', isDaily);
    if (isDaily) {
      const game = state.dailyGame || dailyGameForDate();
      const allMatched = n > 0 && correctCount === n;
      const nick = game.nickname ? ` · ${game.nickname}` : '';
      el.newsCard.dataset.bucket = allMatched ? 'masterclass' : correctCount > 0 ? 'solid' : 'blown';
      el.newsKicker.textContent = `DAILY GAME · ${formatDailyDate(game.date)}`;
      el.summaryHeadline.textContent = n === 1
        ? (correctCount === 1 ? 'You matched the real call' : 'You missed the real call')
        : `You matched ${correctCount} of ${n} real calls`;
      el.summarySub.textContent = `${game.matchup}${nick}`;
      el.newsStamp.hidden = true;
    } else {
      el.newsCard.dataset.bucket = selected.bucket;
      el.newsKicker.textContent = selected.kicker;
      el.summaryHeadline.textContent = selected.headline;
      el.summarySub.textContent = `ACC: ${Math.round(accuracy)}% | HEAT: ${heat}% | REPLAY PENALTIES: ${replayPenalties}`;
      el.summaryNote.textContent = isRiot
        ? 'Shift ended early · Composite = accuracy × 70% + pace × 30% − 25.'
        : 'Composite = accuracy × 70% + pace × 30%.';
      el.newsStamp.hidden = !isRiot;
      el.summaryScore.textContent = formatScore(state.score);
      el.summaryScore.classList.toggle('neg', state.score < 0);
      el.summaryAccuracy.textContent = `${Math.round(accuracy)}%`;
      el.summaryPace.textContent = String(Math.round(pace));
      el.summaryRating.textContent = String(composite);
      el.summaryGrade.textContent = letter;
      el.ratingRing.style.setProperty('--rating', String(composite));
    }

    buildCallLog(results);

    if (state.mode === 'career') {
      if (!state.headlineSaved) {
        state.headlineSaved = true;
        addRecentHeadline(selected);
      }
      if (!state.careerRecorded) {
        state.careerUpdate = applyCareerResult({
          composite, correctCount, calls: n, isRiot: !!isRiot,
          weekTag, playedWeek, playedTier
        });
        state.careerRecorded = true;
      }
      renderCareerResult(state.careerUpdate);
      el.nextShiftBtn.textContent = career.tier === TIERS.length - 1 ? 'PLAY SUPER BOWL' : 'PLAY NEXT WEEK';
    } else {
      const game = state.dailyGame || dailyGameForDate();
      saveDailyRecord({ date: localDateKey(), gameId: game.id, matched: correctCount, total: n });
      updateDailyCard();
      el.careerResult.hidden = true;
      el.nextShiftBtn.textContent = 'BACK TO MENU';
      el.callLog.open = true;
    }

    el.liveDeck.hidden = true;
    el.replayDeck.hidden = true;
    el.summaryOverlay.hidden = false;
    setPhase('summary');
  }

  // ===========================================================================
  // Frame update
  // ===========================================================================
  function computeHitDirection(sc, play, hit) {
    try {
      const ks = sc.sample(hit);
      const ball = ks.ball;
      const players = ks.players || [];
      let carrier = null, cd = Infinity;
      for (const pl of players) {
        const d = Math.hypot(pl.x - ball.x, pl.y - ball.y);
        if (d < cd) { cd = d; carrier = pl; }
      }
      if (carrier) {
        let opp = null, od = Infinity;
        for (const pl of players) {
          if (pl.team === carrier.team) continue;
          const d = Math.hypot(pl.x - carrier.x, pl.y - carrier.y);
          if (d < od) { od = d; opp = pl; }
        }
        if (opp && od > 0.05) {
          const dx = carrier.x - opp.x, dy = carrier.y - opp.y;
          const len = Math.hypot(dx, dy);
          return { x: dx / len, y: clamp((dy / len) * 0.7, -0.85, 0.85) };
        }
      }
    } catch (err) { /* fall through to a play-based direction */ }
    const forward = play && (play.type === 'roughingPasser' || play.type === 'stripSack');
    return { x: forward ? 1 : -1, y: 0.32 };
  }

  function updateLive(dt) {
    const sc = state.scenario, dur = state.current.duration;
    const cfg = activeTierConfig();
    state.clock -= dt;
    if (state.clock <= 0) {
      state.clock = 0;
      updateClockUI();
      resolveCall(null, { timedOut: true });
      return;
    }
    const prevT = state.liveTime;
    const prevProgress = dur > 0 ? prevT / dur : 0;
    if (state.hitStop > 0) {
      state.hitStop = Math.max(0, state.hitStop - dt);
    } else {
      // 2-beat broadcast rhythm: brisk 0-70% flow, deliberate tension into impact
      const paceMult = prevProgress < 0.70 ? 1.10 : (prevProgress < 0.86 ? 0.92 : 1.0);
      const nextT = Math.min(dur, prevT + dt * cfg.speed * paceMult);
      const nextProgress = dur > 0 ? nextT / dur : 0;

      // Rising low-pass crowd swell heading into the final 30% of the play
      if (prevProgress < 0.70 && nextProgress >= 0.70) {
        Sound.crowdSwell();
      }

      const hit = sc.hitTimes.find(h => h > prevT + 1e-5 && h <= nextT + 1e-5);
      if (hit !== undefined && prevT < dur) {
        state.liveTime = hit;
        state.hitStop = 0.08; // 80ms broadcast hit-stop
        state.hitShake = 1;
        state.hitShakeDir = computeHitDirection(sc, state.current, hit);
        Sound.thud(0.11);
      } else {
        state.liveTime = nextT;
      }
    }
    state.hitShake = Math.max(0, state.hitShake - dt / 0.22);
    state.shake = Math.max(0, state.shake - dt * 3.4);
    updateClockUI();
    updateHeatUI();
  }

  function update(dt) {
    if (state.phase === 'live') {
      updateAmbientDebris(dt, true);
      updateLive(dt);
    } else if (state.phase === 'replay') {
      updateAmbientDebris(dt, false);
      // Cancel any lingering shake in Replay Assist so frame-by-frame judging stays readable
      state.hitShake = 0;
      state.shake = 0;
      if (state.scrubActive > 0) {
        state.scrubActive = Math.max(0, state.scrubActive - dt);
        if (state.scrubActive === 0) el.frameBadge.classList.remove('is-visible');
      }
    } else if (state.phase === 'resolved') {
      updateAmbientDebris(dt, true);
      state.shake = Math.max(0, state.shake - dt * 2.5);
      if (state.flagToss) state.flagToss.t += dt;
      if (state.refSignal) state.refSignal.t += dt;
      state.resolvedTimer -= dt;
      if (state.resolvedTimer <= 0) {
        if (!state.pendingRiot && state.playIndex >= state.plays.length - 1) {
          showSummary(false);
        } else if (!state.pendingRiot) {
          loadPlay(state.playIndex + 1);
        } else {
          startRiot();
        }
      }
    } else if (state.phase === 'riot') {
      updateRiot(dt);
    }
  }

  // ===========================================================================
  // Input bindings
  // ===========================================================================
  el.careerBtn.addEventListener('click', () => { Sound.init(); Sound.resume(); startShift('career'); });
  el.dailyBtn.addEventListener('click', () => { Sound.init(); Sound.resume(); startShift('daily'); });
  el.nextShiftBtn.addEventListener('click', () => {
    Sound.init(); Sound.resume();
    if (state.mode === 'daily') returnToIntro();
    else startShift('career');
  });
  el.replayBtn.addEventListener('click', enterReplay);
  el.camPill.addEventListener('click', toggleCamera);

  for (const btn of verdictButtons) {
    btn.addEventListener('click', () => {
      if (state.phase !== 'live' && state.phase !== 'replay') return;
      resolveCall(Number(btn.dataset.verdict));
    });
  }

  // Scrubber drag (click + drag anywhere along the bar).
  el.scrubber.addEventListener('pointerdown', (e) => {
    if (state.phase !== 'replay') return;
    e.preventDefault();
    scrubDragId = e.pointerId;
    try { el.scrubber.setPointerCapture(e.pointerId); } catch (err) { /* noop */ }
    el.scrubber.classList.add('is-dragging');
    markScrubbing();
    setReplayProgress(scrubProgressFromClientX(e.clientX));
  });
  el.scrubber.addEventListener('pointermove', (e) => {
    if (scrubDragId !== e.pointerId) return;
    markScrubbing();
    setReplayProgress(scrubProgressFromClientX(e.clientX));
  });
  const endScrubDrag = (e) => {
    if (scrubDragId !== e.pointerId) return;
    scrubDragId = null;
    el.scrubber.classList.remove('is-dragging');
  };
  el.scrubber.addEventListener('pointerup', endScrubDrag);
  el.scrubber.addEventListener('pointercancel', endScrubDrag);
  el.scrubber.addEventListener('lostpointercapture', () => { scrubDragId = null; el.scrubber.classList.remove('is-dragging'); });

  // Canvas gestures: swipe up for replay, drag to scrub, double-tap for 2× zoom.
  canvas.addEventListener('pointerdown', (e) => {
    if (state.phase !== 'live' && state.phase !== 'replay') return;
    if (e.button !== undefined && e.button !== 0) return;
    canvasPointer.id = e.pointerId;
    canvasPointer.startX = e.clientX;
    canvasPointer.startY = e.clientY;
    canvasPointer.startProgress = state.replayProgress;
    canvasPointer.moved = false;
    canvasPointer.mode = state.phase;
    canvasPointer.swipeFired = false;
    try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* noop */ }
    e.preventDefault();
  });
  canvas.addEventListener('pointermove', (e) => {
    if (canvasPointer.id !== e.pointerId) return;
    const dx = e.clientX - canvasPointer.startX;
    const dy = e.clientY - canvasPointer.startY;
    if (!canvasPointer.moved && Math.hypot(dx, dy) > 7) canvasPointer.moved = true;
    if (canvasPointer.mode === 'live') {
      if (!canvasPointer.swipeFired && dy < -38 && Math.abs(dy) > Math.abs(dx) * 1.15) {
        canvasPointer.swipeFired = true;
        enterReplay();
      }
    } else if (canvasPointer.mode === 'replay' && state.phase === 'replay' && canvasPointer.moved) {
      const rect = canvas.getBoundingClientRect();
      markScrubbing();
      setReplayProgress(canvasPointer.startProgress + dx / Math.max(1, rect.width * 0.82));
    }
  });
  function endCanvasPointer(e) {
    if (canvasPointer.id !== e.pointerId) return;
    const wasMoved = canvasPointer.moved;
    const modeAtDown = canvasPointer.mode;
    const swipeFired = canvasPointer.swipeFired;
    canvasPointer.id = null;
    if (modeAtDown === 'replay' && !wasMoved && !swipeFired && state.phase === 'replay') {
      const rect = canvas.getBoundingClientRect();
      const x = e.clientX - rect.left, y = e.clientY - rect.top;
      const now = performance.now();
      if (now - lastTap.t < 330 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 32) {
        lastTap = { t: 0, x: 0, y: 0 };
        toggleZoomAt(x, y);
      } else {
        lastTap = { t: now, x: e.clientX, y: e.clientY };
      }
    } else if (modeAtDown === 'live') {
      lastTap = { t: 0, x: 0, y: 0 };
    }
  }
  canvas.addEventListener('pointerup', endCanvasPointer);
  canvas.addEventListener('pointercancel', (e) => {
    if (canvasPointer.id === e.pointerId) canvasPointer.id = null;
  });

  window.addEventListener('keydown', (e) => {
    if (e.repeat) return;
    if (state.phase === 'live') {
      if (e.key === '1') resolveCall(0);
      else if (e.key === '2') resolveCall(1);
      else if (e.key === 'r' || e.key === 'R' || e.key === 'ArrowUp') {
        if (e.key === 'ArrowUp') e.preventDefault();
        enterReplay();
      }
    } else if (state.phase === 'replay') {
      if (e.key === '1') resolveCall(0);
      else if (e.key === '2') resolveCall(1);
      else if (e.key === 'c' || e.key === 'C') toggleCamera();
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        markScrubbing();
        setReplayProgress(state.replayProgress + (e.key === 'ArrowRight' ? 0.01 : -0.01));
      }
    }
  });

  // ===========================================================================
  // Canvas renderer — world, field, players, ball
  // ===========================================================================
  const view = { w: 0, h: 0, dpr: 1 };

  function resizeCanvas() {
    const rect = stage.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    const pixelBudget = Math.max(1, Math.sqrt(3400000 / (w * h)));
    const dpr = Math.min(window.devicePixelRatio || 1, 3, pixelBudget);
    view.w = w; view.h = h; view.dpr = dpr;
    const pw = Math.max(1, Math.round(w * dpr));
    const ph = Math.max(1, Math.round(h * dpr));
    if (canvas.width !== pw || canvas.height !== ph) { canvas.width = pw; canvas.height = ph; }
    if (state.phase === 'replay') updateReplayUI();
  }

  function rr(c, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    c.beginPath();
    c.moveTo(x + r, y);
    c.arcTo(x + w, y, x + w, y + h, r);
    c.arcTo(x + w, y + h, x, y + h, r);
    c.arcTo(x, y + h, x, y, r);
    c.arcTo(x, y, x + w, y, r);
    c.closePath();
  }

  // ---------------------------------------------------------------------------
  // Sideline camera. World x runs downfield, y across the field, z is height
  // above the turf. The camera sits just outside the near sideline at eye
  // height and looks across the field, like a referee on the boundary.
  // ---------------------------------------------------------------------------
  let sideCam = null;

  function makeSideCam(frame, W, H) {
    const zoom = Math.max(0.2, frame.cam.zoom || 1);
    const ex = frame.cam.x, ey = EYE_Y, ez = EYE_Z;
    let fx = 0, fy = frame.cam.y - ey, fz = AIM_Z - ez;
    const fl = Math.hypot(fx, fy, fz) || 1;
    fx /= fl; fy /= fl; fz /= fl;
    // Right vector stays level: forward crossed with world up.
    let rx = -fy, ry = fx;
    const rl = Math.hypot(rx, ry) || 1;
    rx /= rl; ry /= rl;
    // Camera up = forward x right.
    const ux = -fz * ry;
    const uy = fz * rx;
    const uz = fx * ry - fy * rx;
    const focal = fl * W * zoom * 1.08 / SIDE_VIEW_YARDS;
    const centerY = H * 0.59;
    const shakeX = frame.shakeX || 0, shakeY = frame.shakeY || 0;
    const horizonY = centerY - focal * (uy / fy) + shakeY;
    return { ex, ey, ez, fx, fy, fz, rx, ry, rz: 0, ux, uy, uz, focal, W, H, centerY, shakeX, shakeY, horizonY };
  }

  function projCam(cam, x, y, z) {
    const vx = x - cam.ex, vy = y - cam.ey, vz = z - cam.ez;
    const depth = vx * cam.fx + vy * cam.fy + vz * cam.fz;
    if (depth < 0.05) return null;
    const k = cam.focal / depth;
    return {
      x: cam.W / 2 + (vx * cam.rx + vy * cam.ry) * k + cam.shakeX,
      y: cam.centerY - (vx * cam.ux + vy * cam.uy + vz * cam.uz) * k + cam.shakeY,
      s: k,
      depth
    };
  }

  function proj(x, y, z = 0) {
    return projCam(sideCam, x, y, z);
  }

  // Trace an ellipse that lies on a horizontal plane (turf, or air at height z)
  // into a canvas path. Used for turf marks and ground-plane rings.
  function groundPath(c, x, y, z, rx, ry, rot = 0, steps = 26) {
    let started = false;
    const cr = Math.cos(rot), sr = Math.sin(rot);
    for (let i = 0; i < steps; i++) {
      const a = (i / steps) * TAU;
      const lx = Math.cos(a) * rx, ly = Math.sin(a) * ry;
      const p = proj(x + lx * cr - ly * sr, y + lx * sr + ly * cr, z);
      if (!p) continue;
      if (!started) { c.moveTo(p.x, p.y); started = true; }
      else c.lineTo(p.x, p.y);
    }
    if (started) c.closePath();
    return started;
  }

  // Far stand, floodlights and night sky behind the field.
  const CROWD_DOTS = (() => {
    const rnd = seeded(7719);
    const palette = ['rgba(244,240,229,.34)', 'rgba(244,240,229,.18)', 'rgba(255,106,26,.36)', 'rgba(255,106,26,.18)', 'rgba(150,170,185,.26)', 'rgba(255,210,63,.22)'];
    const arr = [];
    for (let i = 0; i < 190; i++) {
      arr.push({ x: rnd(), y: 0.24 + rnd() * 0.72, r: 0.7 + rnd() * 1.3, c: palette[Math.floor(rnd() * palette.length)], a: 0.5 + rnd() * 0.5 });
    }
    return arr;
  })();

  function drawStadium(c, W, H, cam) {
    const u = clamp(W / 390, 0.82, 1.4);
    const hz = cam.horizonY;
    const sky = c.createLinearGradient(0, 0, 0, Math.max(1, hz + 2));
    sky.addColorStop(0, '#05070B'); sky.addColorStop(0.6, '#0A1017'); sky.addColorStop(1, '#111C22');
    c.fillStyle = sky; c.fillRect(0, 0, W, Math.max(0, hz + 2));
    for (const gx of [0.16, 0.84]) {
      const gy = Math.max(10, hz - 128 * u);
      const gl = c.createRadialGradient(W * gx, gy, 4, W * gx, gy, 150 * u);
      gl.addColorStop(0, 'rgba(255,240,205,.2)'); gl.addColorStop(1, 'rgba(255,240,205,0)');
      c.fillStyle = gl; c.fillRect(W * gx - 150 * u, 0, 300 * u, Math.max(0, hz));
    }
    const standTop = Math.max(0, hz - 146 * u), standBottom = hz + 6;
    const standH = Math.max(1, standBottom - standTop);
    const stands = c.createLinearGradient(0, standTop, 0, standBottom);
    stands.addColorStop(0, '#0A0F15'); stands.addColorStop(0.5, '#0E161D'); stands.addColorStop(1, '#070C10');
    c.fillStyle = stands; c.fillRect(0, standTop, W, standH);
    for (const d of CROWD_DOTS) {
      c.globalAlpha = d.a;
      c.fillStyle = d.c;
      c.beginPath(); c.arc(d.x * W, standTop + d.y * standH, d.r * u * 0.85, 0, TAU); c.fill();
    }
    c.globalAlpha = 1;
    c.fillStyle = 'rgba(0,0,0,.34)';
    for (let i = 1; i <= 2; i++) c.fillRect(0, standTop + standH * (i * 0.27), W, Math.max(1, 2 * u));
    for (const gx of [0.16, 0.84]) {
      const lx = W * gx, ly = standTop + 12 * u;
      c.fillStyle = 'rgba(5,8,11,.95)';
      c.fillRect(lx - 2.4 * u, ly, 4.8 * u, 110 * u);
      c.fillStyle = '#0D141A';
      rr(c, lx - 27 * u, ly - 18 * u, 54 * u, 17 * u, 4 * u); c.fill();
      c.lineWidth = Math.max(1, 1.6 * u); c.strokeStyle = 'rgba(0,0,0,.6)'; c.stroke();
      c.fillStyle = 'rgba(255,246,220,.95)';
      for (let i = 0; i < 5; i++) {
        c.beginPath(); c.arc(lx - 20 * u + i * 10 * u, ly - 9.5 * u, 2.6 * u, 0, TAU); c.fill();
      }
    }
    const wallY = hz - 24 * u;
    c.fillStyle = '#05080B'; c.fillRect(0, wallY, W, 26 * u);
    c.fillStyle = 'rgba(255,106,26,.55)';
    for (let x = -10 * u; x < W; x += 58 * u) c.fillRect(x, wallY + 9 * u, 24 * u, 3.2 * u);
    c.fillStyle = 'rgba(244,240,229,.38)';
    for (let x = 24 * u; x < W; x += 58 * u) c.fillRect(x, wallY + 9 * u, 16 * u, 3.2 * u);
    const haze = c.createLinearGradient(0, standBottom - 30 * u, 0, standBottom + 4);
    haze.addColorStop(0, 'rgba(8,14,12,0)'); haze.addColorStop(1, 'rgba(8,14,12,.55)');
    c.fillStyle = haze; c.fillRect(0, Math.max(0, standBottom - 30 * u), W, 36 * u);
  }

  const FIELD_X0 = 40;

  function drawField(c, W, H) {
    const hz = Math.max(0, Math.ceil(sideCam.horizonY) - 1);
    c.fillStyle = '#08140E';
    c.fillRect(0, hz, W, H - hz + 1);
    const quad = (pts, fill) => {
      c.beginPath();
      let started = false;
      for (const [x, y] of pts) {
        const p = proj(x, y, 0);
        if (!p) continue;
        if (!started) { c.moveTo(p.x, p.y); started = true; } else c.lineTo(p.x, p.y);
      }
      if (!started) return;
      c.closePath(); c.fillStyle = fill; c.fill();
    };
    const line = (x1, y1, x2, y2, color, widthYd) => {
      const a = proj(x1, y1, 0), b = proj(x2, y2, 0);
      if (!a || !b) return;
      c.beginPath(); c.moveTo(a.x, a.y); c.lineTo(b.x, b.y);
      c.strokeStyle = color; c.lineWidth = Math.max(1, widthYd * (a.s + b.s) * 0.5); c.lineCap = 'butt'; c.stroke();
    };
    const yFar = 0, yNear = FIELD.sidelineY;
    // Turf with five-yard mowing bands.
    for (let x = FIELD_X0; x < FIELD.goalX; x += 5) {
      quad([[x, yFar], [Math.min(x + 5, FIELD.goalX), yFar], [Math.min(x + 5, FIELD.goalX), yNear], [x, yNear]], ((x / 5) % 2 === 0) ? '#1C6C46' : '#17603D');
    }
    // Darker end zone with subtle mowing bands.
    for (let x = FIELD.goalX; x < FIELD.endX; x += 5) {
      quad([[x, yFar], [Math.min(x + 5, FIELD.endX), yFar], [Math.min(x + 5, FIELD.endX), yNear], [x, yNear]], ((x / 5) % 2 === 0) ? '#0D3A28' : '#0A3222');
    }

    // Soft light falling across the turf near the camera.
    const l0 = proj(96, yFar, 0), l1 = proj(96, yNear, 0);
    if (l0 && l1) {
      const g = c.createLinearGradient(0, Math.max(hz, l0.y), 0, Math.min(H, l1.y));
      g.addColorStop(0, 'rgba(6,12,9,.42)'); g.addColorStop(0.42, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(0,0,0,.16)');
      c.fillStyle = g; c.fillRect(0, hz, W, H - hz);
    }
    // Yard lines every five yards, majors brighter.
    for (let x = 5; x < FIELD.goalX; x += 5) {
      const major = x % 10 === 0;
      line(x, yFar, x, yNear, major ? 'rgba(255,255,255,.4)' : 'rgba(255,255,255,.2)', major ? 0.1 : 0.065);
    }
    // Inbound hash ticks.
    for (let x = 80; x < FIELD.goalX; x++) {
      if (x % 5 === 0) continue;
      for (const hy of [FIELD.hashA, FIELD.hashB]) line(x, hy - 0.38, x, hy + 0.38, 'rgba(255,255,255,.34)', 0.055);
    }
    // Painted yard number "10" on the turf.
    drawFieldNumber(c, '10', 90.0, 42.6);
    // End line ticks along the back of the end zone.
    for (let y = 3; y < yNear; y += 5) line(FIELD.endX, y - 0.4, FIELD.endX, y + 0.4, 'rgba(255,255,255,.45)', 0.06);

    // Out-of-bounds apron just outside the near sideline, then boundaries.
    quad([[FIELD_X0, yNear], [FIELD.endX, yNear], [FIELD.endX, yNear + 1.1], [FIELD_X0, yNear + 1.1]], '#0A1D14');
    quad([[FIELD_X0, yNear + 1.1], [FIELD.endX, yNear + 1.1], [FIELD.endX, yNear + 2.2], [FIELD_X0, yNear + 2.2]], '#07160F');
    line(FIELD.goalX, yFar, FIELD.goalX, yNear, 'rgba(255,255,255,.95)', 0.13);
    line(FIELD.endX, yFar, FIELD.endX, yNear, 'rgba(255,255,255,.9)', 0.11);
    line(FIELD_X0, yFar, FIELD.endX, yFar, 'rgba(255,255,255,.5)', 0.08);
    line(FIELD_X0, yNear, FIELD.endX, yNear, 'rgba(255,255,255,.97)', 0.13);

    // Pylon marks the goal-line / sideline corner.
    drawPylon3D(c, FIELD.goalX + 0.26, FIELD.sidelineY + 0.2);
  }

  function drawFieldNumber(c, text, x, y) {
    const p0 = proj(x, y, 0), px = proj(x + 1, y, 0), py = proj(x, y + 1, 0);
    if (!p0 || !px || !py) return;
    c.save();
    c.transform(px.x - p0.x, px.y - p0.y, py.x - p0.x, py.y - p0.y, p0.x, p0.y);
    c.rotate(Math.PI / 2);
    c.font = '900 2.4px "Arial Narrow", Arial, sans-serif';
    c.textAlign = 'center'; c.textBaseline = 'middle';
    c.fillStyle = 'rgba(255,255,255,.32)';
    c.fillText(text, 0, 0);
    c.restore();
  }

  function drawPylon3D(c, x, y) {
    const base = proj(x, y, 0);
    if (!base) return;
    // Cap the apparent size: the pylon sits close to the camera, so true
    // perspective would make it loom over the players.
    const ps = Math.min(base.s, 24);
    const w = Math.max(2, 0.22 * ps);
    const h = 0.72 * ps;
    const topY = base.y - h;
    c.save();
    c.fillStyle = 'rgba(0,0,0,.35)';
    c.beginPath(); c.ellipse(base.x + w * 0.15, base.y, w * 0.75, Math.max(1.4, w * 0.22), 0, 0, TAU); c.fill();
    rr(c, base.x - w / 2, topY, w, h, w * 0.18);
    c.fillStyle = '#FF6A1A'; c.fill();
    rr(c, base.x - w / 2, topY + h * 0.24, w, h * 0.28, 0);
    c.fillStyle = '#F5F2E8'; c.fill();
    rr(c, base.x - w / 2, topY, w, h, w * 0.18);
    c.lineWidth = Math.max(1, w * 0.16); c.strokeStyle = 'rgba(8,10,9,.7)'; c.stroke();
    c.restore();
  }

  function drawMarks(c, marks) {
    if (!marks || !marks.length) return;
    for (const m of marks) {
      const g = proj(m.x, m.y, 0);
      if (!g) continue;
      c.save();
      c.globalAlpha = m.strength ?? 1;
      if (groundPath(c, m.x, m.y, 0.01, m.rx, m.ry, m.rot || 0, 18)) {
        c.fillStyle = 'rgba(3,14,8,.6)'; c.fill();
        c.strokeStyle = 'rgba(10,35,21,.7)'; c.lineWidth = Math.max(1, 0.05 * g.s); c.stroke();
      }
      if (groundPath(c, m.x - m.rx * 0.12, m.y - m.ry * 0.08, 0.02, m.rx * 0.62, m.ry * 0.5, m.rot || 0, 14)) {
        c.fillStyle = 'rgba(134,165,108,.42)'; c.fill();
      }
      c.restore();
    }
  }

  function drawPlayerShadow(c, p) {
    const g = proj(p.x, p.y, 0);
    if (!g) return;
    const hop = p.hop || 0;
    c.save();
    c.globalAlpha = clamp(0.34 - hop * 0.07, 0.12, 0.34);
    c.fillStyle = '#000';
    c.beginPath();
    c.ellipse(g.x + 0.05 * g.s, g.y, (0.48 + hop * 0.14) * g.s, Math.max(1.8, (0.15 + hop * 0.04) * g.s), 0, 0, TAU);
    c.fill();
    c.restore();
  }

  function drawBallShadow(c, ball) {
    const h = ball.z || 0;
    const g = proj(ball.x, ball.y, 0);
    if (!g) return;
    c.save();
    c.globalAlpha = clamp(0.42 - h * 0.055, 0.12, 0.42);
    c.fillStyle = '#000';
    c.beginPath();
    c.ellipse(g.x, g.y, (0.30 + h * 0.02) * g.s, Math.max(1.4, 0.095 * g.s), 0, 0, TAU);
    c.fill();
    c.restore();
  }

  const PLAYER_SKIN = ['#F2C6A0', '#DFA97C', '#C58A5E', '#A76C45', '#855334', '#633D24'];

  function playerLook(p) {
    const num = parseInt(p.number, 10) || 0;
    const isLine = num >= 50 && num <= 79;
    const isQb = p.id === 'qb' || num === 7 || num === 12;
    const seed = (num * 7 + String(p.id || '').length * 3) % 5;
    return {
      kind: isLine ? 'line' : isQb ? 'qb' : 'skill',
      bulk: isLine ? 1.14 : isQb ? 1.0 : 0.95,
      length: isLine ? 0.93 : isQb ? 1.0 : 1.03,
      helmetR: isLine ? 0.31 : isQb ? 0.30 : 0.288,
      armW: isLine ? 0.17 : isQb ? 0.155 : 0.145,
      longSleeves: isLine || seed === 0,
      wristTape: isQb || seed % 2 === 0,
      towel: isQb || num === 21 || num === 22,
      visor: isQb || seed === 1,
      skin: PLAYER_SKIN[(num + (p.team === 'away' ? 2 : 0)) % PLAYER_SKIN.length]
    };
  }



  // Eight run frames per full stride (two steps). Each frame gives the foot
  // position for one leg: fx is forward or back in yards, fy is height above
  // the turf.
  const RUN_FEET = [
    { fx: 0.34, fy: 0.02 },  // contact: front foot lands
    { fx: 0.20, fy: 0.00 },  // load: knee bends under weight
    { fx: 0.02, fy: 0.00 },  // passing: foot under the hip
    { fx: -0.22, fy: 0.02 }, // push-off: leg drives back
    { fx: -0.38, fy: 0.14 }, // toe-off: leg trails, heel lifts
    { fx: -0.34, fy: 0.34 }, // kick-back: heel rises behind
    { fx: -0.06, fy: 0.36 }, // swing-through: knee comes forward
    { fx: 0.26, fy: 0.28 }   // knee drive: foot high in front
  ];

  function runFoot(u) {
    const x = (u - Math.floor(u)) * RUN_FEET.length;
    const i = Math.floor(x), j = (i + 1) % RUN_FEET.length, k = x - i;
    const a = RUN_FEET[i], b = RUN_FEET[j];
    return { fx: a.fx + (b.fx - a.fx) * k, fy: a.fy + (b.fy - a.fy) * k };
  }

  // Body rises in flight and dips just after each foot lands.
  function runBob(u) {
    const w = u - Math.floor(u);
    return 0.02 - 0.045 * Math.cos(TAU * 2 * (w - 0.12));
  }

  // ---------------------------------------------------------------------------
  // Modular Character & Sprite-Sheet Layer (window.UnderReviewSprites)
  // Completely replaces jointed stick-limb rigs with a single swappable
  // character renderer supporting pre-rendered sprite sheets or unified
  // comic-inked athletic silhouettes.
  // ---------------------------------------------------------------------------
  const SpriteRenderer = (() => {
    const sheets = Object.create(null);
    let activeName = 'comic-portrait';
    let halftonePattern = null;

    function getHalftonePattern(c) {
      if (halftonePattern !== null) return halftonePattern;
      try {
        const tile = document.createElement('canvas');
        tile.width = 6;
        tile.height = 6;
        const tctx = tile.getContext('2d');
        tctx.fillStyle = 'rgba(6, 9, 14, 0.24)';
        tctx.beginPath();
        tctx.arc(2, 2, 1.05, 0, TAU);
        tctx.arc(5, 5, 1.05, 0, TAU);
        tctx.fill();
        halftonePattern = c.createPattern(tile, 'repeat') || false;
      } catch (err) {
        halftonePattern = false;
      }
      return halftonePattern;
    }

    // Unified comic-inked athletic football silhouette (no stick-limb rig).
    function drawComicPortraitPlayer(c, p, sample, h) {
      const team = h.TEAM[p.team] || h.TEAM.home;
      const look = h.playerLook(p);
      const anchor = h.proj(p.x, p.y, 0);
      if (!anchor) return;
      const s = anchor.s;
      const hop = p.hop || 0;
      const phase = p.stride ?? 0;
      const u = ((phase / TAU) % 1 + 1) % 1;
      const facing = p.facing || 0;
      const dir = Math.cos(facing) < -0.18 ? -1 : 1;
      const fx = anchor.x;
      const fy = anchor.y - hop * s;
      const planted = !!(p.feet && p.feet.length) || !!p.kneeDown;
      const bob = planted ? 0 : h.runBob(u);
      const bulk = look.bulk;
      const ink = '#06080B';
      const pose = p.armPose || 'run';

      // Forward-lean drive angle for cuts, catches, and dives.
      let tilt = planted ? 0.06 : 0.17;
      if (pose === 'reach' || p.reachBall) tilt = 0.24;
      else if (pose === 'down') tilt = 0.30;
      else if (pose === 'carry') tilt = planted ? 0.10 : 0.21;
      if (hop > 0.12) tilt += 0.06;

      const stride = planted ? 0 : Math.sin(TAU * u);

      c.save();
      c.translate(fx, fy);
      c.scale(s * dir, -s);
      c.lineCap = 'round';
      c.lineJoin = 'round';

      // 1. Grounded cleat contact shadows on the turf (stays on ground even on hop)
      c.save();
      c.translate(0, -hop);
      const shadowAlpha = h.clamp(0.46 - hop * 0.22, 0.14, 0.46);
      c.fillStyle = `rgba(4, 7, 10, ${shadowAlpha})`;
      const f1x = planted ? 0.20 : 0.24 * stride + 0.06;
      const f2x = planted ? -0.16 : -0.24 * stride - 0.04;
      c.beginPath(); c.ellipse(f1x, 0.015, 0.22, 0.055, 0, 0, TAU); c.fill();
      c.beginPath(); c.ellipse(f2x, 0.015, 0.20, 0.050, 0, 0, TAU); c.fill();
      c.restore();

      // 2. Unified athletic lower-body stride block & grounded cleats (no stick lines)
      const drawStrideBoot = (footX, footY, isBack) => {
        c.save();
        // Solid athletic thigh/calf wedge anchored to hip
        const hipX = isBack ? -0.05 : 0.06;
        const hipY = 0.94 + bob;
        c.beginPath();
        c.moveTo(hipX - 0.15 * bulk, hipY);
        c.quadraticCurveTo(h.lerp(hipX, footX, 0.45) - 0.16 * bulk, h.lerp(hipY, footY, 0.45), footX - 0.09, footY + 0.10);
        c.lineTo(footX + 0.11, footY + 0.10);
        c.quadraticCurveTo(h.lerp(hipX, footX, 0.45) + 0.14 * bulk, h.lerp(hipY, footY, 0.45), hipX + 0.15 * bulk, hipY);
        c.closePath();
        c.fillStyle = isBack ? '#090B0E' : team.pants;
        c.fill();
        // Lower sock band clipped inside leg block
        c.save();
        c.clip();
        c.fillStyle = isBack ? team.socksDark : team.socks;
        c.fillRect(footX - 0.24, footY, 0.48, 0.42);
        c.fillStyle = isBack ? 'rgba(255,255,255,0.38)' : '#FFFFFF';
        c.fillRect(footX - 0.24, footY + 0.34, 0.48, 0.055);
        c.fillStyle = isBack ? team.accentDark : team.accent;
        c.fillRect(hipX - 0.05, footY + 0.42, 0.06, 0.56);
        c.restore();
        c.lineWidth = 0.054;
        c.strokeStyle = ink;
        c.stroke();

        // Grounded athletic cleat with white midsole & studs
        c.save();
        c.translate(footX, footY + 0.055);
        c.beginPath();
        c.moveTo(-0.16, -0.055);
        c.lineTo(0.24, -0.055);
        c.quadraticCurveTo(0.27, -0.03, 0.24, 0.025);
        c.quadraticCurveTo(0.14, 0.072, -0.05, 0.074);
        c.lineTo(-0.15, 0.058);
        c.closePath();
        c.fillStyle = '#0A0D12';
        c.fill();
        c.lineWidth = 0.042;
        c.strokeStyle = ink;
        c.stroke();
        c.fillStyle = '#FFFFFF';
        c.fillRect(-0.14, -0.06, 0.36, 0.025);
        c.fillStyle = isBack ? team.accentDark : team.accent;
        c.fillRect(0.02, -0.015, 0.11, 0.042);
        c.restore();
        c.restore();
      };

      const backLift = planted ? 0 : Math.max(0, -stride) * 0.14;
      const frontLift = planted ? 0 : Math.max(0, stride) * 0.14;
      drawStrideBoot(f2x, backLift, true);
      drawStrideBoot(f1x, frontLift, false);

      // 3. Upper-body heroic portrait silhouette (broad shoulder pads + seated helmet)
      c.save();
      c.translate(0, bob);
      c.translate(0, 0.92);
      c.rotate(-tilt);
      c.translate(0, -0.92);

      const padW = (look.kind === 'line' ? 1.24 : 1.14) * bulk;

      // Broad shoulder-pad mantle + V-taper torso
      c.beginPath();
      c.moveTo(-0.19 * bulk, 0.90);
      c.quadraticCurveTo(-0.29 * padW, 1.16, -0.34 * padW, 1.48);
      c.quadraticCurveTo(-0.28 * padW, 1.69, 0.02, 1.71);
      c.quadraticCurveTo(0.32 * padW, 1.69, 0.36 * padW, 1.46);
      c.quadraticCurveTo(0.30 * padW, 1.16, 0.18 * bulk, 0.90);
      c.closePath();
      c.fillStyle = team.jersey;
      c.fill();

      // Cel-shaded shadow plane + comic halftone + shoulder yoke stripes
      c.save();
      c.clip();
      c.fillStyle = team.jerseyDark;
      c.beginPath();
      c.moveTo(-0.42 * padW, 1.74);
      c.lineTo(-0.02, 1.74);
      c.quadraticCurveTo(-0.10, 1.28, -0.05, 0.88);
      c.lineTo(-0.42 * padW, 0.88);
      c.closePath();
      c.fill();

      const ht = getHalftonePattern(c);
      if (ht) {
        c.save();
        c.scale(1 / (s * dir), -1 / s);
        c.fillStyle = ht;
        c.fillRect(-s * 0.45, -s * 1.78, s * 0.42, s * 0.92);
        c.restore();
      }

      // Bold shoulder-pad yoke stripe
      c.beginPath();
      c.moveTo(-0.34 * padW, 1.50);
      c.quadraticCurveTo(0.02, 1.68, 0.36 * padW, 1.50);
      c.strokeStyle = team.accent;
      c.lineWidth = 0.088;
      c.stroke();

      // Belt / waistband
      c.fillStyle = '#0A0D12';
      c.fillRect(-0.28 * padW, 0.90, 0.56 * padW, 0.072);
      c.restore();

      c.lineWidth = 0.068;
      c.strokeStyle = ink;
      c.stroke();

      // Bold comic block jersey number
      c.save();
      c.translate(0.03, 1.26);
      c.scale(dir, -1);
      c.font = '900 0.42px "Arial Black", "Arial Narrow", Arial, sans-serif';
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.lineJoin = 'round';
      c.lineWidth = 0.09;
      c.strokeStyle = ink;
      c.strokeText(String(p.number || ''), 0, 0);
      c.fillStyle = team.number;
      c.fillText(String(p.number || ''), 0, 0);
      c.restore();

      // Integrated athletic forearm/gauntlet silhouette (tucked or reaching, never a stick)
      const isReaching = pose === 'reach' || !!p.reachBall || !!p.handTarget;
      const armReachX = isReaching ? 0.52 : (pose === 'carry' ? 0.34 : 0.30 + 0.08 * stride);
      const armReachY = isReaching ? 1.44 : (pose === 'down' ? 1.02 : 1.20);
      c.beginPath();
      c.moveTo(0.16 * padW, 1.44);
      c.quadraticCurveTo(0.32 * padW, 1.30, armReachX, armReachY);
      c.lineTo(armReachX - 0.04, armReachY - 0.13);
      c.quadraticCurveTo(0.24 * padW, 1.16, 0.10 * padW, 1.24);
      c.closePath();
      c.fillStyle = look.longSleeves ? team.jersey : look.skin;
      c.fill();
      c.lineWidth = 0.05;
      c.strokeStyle = ink;
      c.stroke();

      // Bold gloved hand
      c.beginPath();
      c.arc(armReachX, armReachY - 0.05, 0.095 * bulk, 0, TAU);
      c.fillStyle = team.accent;
      c.fill();
      c.lineWidth = 0.046;
      c.strokeStyle = ink;
      c.stroke();

      // Solid heroic helmet firmly seated into the shoulder-pad collar
      const hx = 0.06;
      const hy = 1.84;
      const hr = 0.245 * (look.kind === 'line' ? 1.06 : 1.0);

      // Seated collar roll
      c.beginPath();
      c.ellipse(0.02, 1.66, 0.25, 0.09, 0, 0, TAU);
      c.fillStyle = '#0A0D12';
      c.fill();
      c.lineWidth = 0.048;
      c.strokeStyle = ink;
      c.stroke();

      // Solid helmet shell
      c.beginPath();
      c.arc(hx, hy, hr, 0, TAU);
      c.fillStyle = team.helmet[1];
      c.fill();

      c.save();
      c.beginPath();
      c.arc(hx, hy, hr - 0.01, 0, TAU);
      c.clip();
      // Hard cel shadow on rear/bottom
      c.fillStyle = team.helmet[2];
      c.beginPath();
      c.arc(hx - hr * 0.28, hy - hr * 0.28, hr * 1.02, 0, TAU);
      c.fill();
      // Crown stripe
      c.fillStyle = team.accent;
      c.fillRect(hx - hr, hy + hr * 0.42, hr * 2, hr * 0.36);
      c.fillStyle = ink;
      c.fillRect(hx - hr, hy + hr * 0.40, hr * 2, hr * 0.055);
      // Gloss crescent
      c.strokeStyle = 'rgba(255,255,255,0.82)';
      c.lineWidth = hr * 0.18;
      c.lineCap = 'round';
      c.beginPath();
      c.arc(hx, hy, hr * 0.72, Math.PI * 0.68, Math.PI * 1.04);
      c.stroke();
      c.restore();

      c.beginPath();
      c.arc(hx, hy, hr, 0, TAU);
      c.lineWidth = 0.06;
      c.strokeStyle = ink;
      c.stroke();

      // Dark tinted visor + comic glare slash
      c.save();
      c.beginPath();
      c.moveTo(hx + hr * 0.46, hy + hr * 0.34);
      c.quadraticCurveTo(hx + hr * 1.02, hy + hr * 0.04, hx + hr * 0.56, hy - hr * 0.28);
      c.strokeStyle = '#090E16';
      c.lineWidth = hr * 0.26;
      c.lineCap = 'round';
      c.stroke();
      c.beginPath();
      c.moveTo(hx + hr * 0.60, hy + hr * 0.22);
      c.lineTo(hx + hr * 0.80, hy + hr * 0.02);
      c.strokeStyle = 'rgba(255,255,255,0.82)';
      c.lineWidth = hr * 0.08;
      c.stroke();
      c.restore();

      // Thick integrated cage facemask
      const cage = () => {
        c.beginPath();
        c.moveTo(hx + hr * 0.48, hy + hr * 0.58);
        c.quadraticCurveTo(hx + hr * 1.56, hy + hr * 0.42, hx + hr * 1.44, hy - hr * 0.16);
        c.quadraticCurveTo(hx + hr * 1.34, hy - hr * 0.64, hx + hr * 0.50, hy - hr * 0.56);
        c.moveTo(hx + hr * 0.66, hy + hr * 0.16); c.lineTo(hx + hr * 1.48, hy + hr * 0.16);
        c.moveTo(hx + hr * 0.76, hy - hr * 0.18); c.lineTo(hx + hr * 1.42, hy - hr * 0.18);
        c.moveTo(hx + hr * 1.08, hy + hr * 0.44); c.lineTo(hx + hr * 1.04, hy - hr * 0.50);
      };
      cage(); c.strokeStyle = ink; c.lineWidth = 0.092; c.stroke();
      cage(); c.strokeStyle = '#E2E8F0'; c.lineWidth = 0.038; c.stroke();

      c.restore();
      c.restore();
    }

    function drawComicBall(c, ball, h, sample) {
      const z = ball.z || 0;
      const p = h.proj(ball.x, ball.y, z);
      if (!p) return;
      const s = p.s;
      const rx = 0.27 * s, ry = 0.17 * s;

      // Detect proximity to sideline, goal line, or defender for phone-zoom readability
      const nearSideline = ball.y >= 51.0 || ball.y <= 2.3;
      const nearGoalLine = Math.abs(ball.x - 100) <= 1.8;
      let nearDefender = false;
      if (sample && Array.isArray(sample.players)) {
        for (let i = 0; i < sample.players.length; i++) {
          const pl = sample.players[i];
          if (pl.team === 'away' && Math.hypot(pl.x - ball.x, pl.y - ball.y) <= 1.45) {
            nearDefender = true;
            break;
          }
        }
      }
      const boostRim = nearSideline || nearGoalLine || nearDefender;

      c.save();
      c.translate(p.x, p.y);
      c.rotate(ball.rot || 0);

      // Subtle highlight pass when close to sideline, goal line, or defender
      if (boostRim) {
        const glowPad = Math.max(3.6, 0.105 * s);
        c.beginPath();
        c.ellipse(0, 0, rx + glowPad, ry + glowPad, 0, 0, TAU);
        c.fillStyle = 'rgba(250, 204, 21, 0.34)';
        c.fill();
      }

      // Crisp dark ink rim/halo so possession and tip/catch moments pop unmistakably
      const halo = Math.max(boostRim ? 2.6 : 2.1, (boostRim ? 0.082 : 0.068) * s);
      c.beginPath();
      c.ellipse(0, 0, rx + halo, ry + halo, 0, 0, TAU);
      c.fillStyle = '#06080B';
      c.fill();

      // Rich pro-leather body with cel-shaded bottom crescent
      c.beginPath();
      c.ellipse(0, 0, rx, ry, 0, 0, TAU);
      c.fillStyle = '#C86422';
      c.fill();

      c.save();
      c.beginPath();
      c.ellipse(0, 0, Math.max(1, rx - 0.8), Math.max(1, ry - 0.8), 0, 0, TAU);
      c.clip();
      c.fillStyle = '#8A380C';
      c.beginPath();
      c.ellipse(rx * 0.08, ry * 0.42, rx * 1.05, ry * 0.88, 0, 0, TAU);
      c.fill();
      c.strokeStyle = '#FFFFFF';
      c.lineWidth = Math.max(1.8, 0.075 * s);
      c.lineCap = 'round';
      c.beginPath();
      c.moveTo(-rx * 0.58, -ry * 1.2); c.quadraticCurveTo(-rx * 0.46, 0, -rx * 0.58, ry * 1.2);
      c.moveTo(rx * 0.58, -ry * 1.2); c.quadraticCurveTo(rx * 0.46, 0, rx * 0.58, ry * 1.2);
      c.stroke();
      c.restore();

      c.beginPath();
      c.ellipse(0, 0, rx, ry, 0, 0, TAU);
      c.lineWidth = Math.max(1.5, 0.055 * s);
      c.strokeStyle = '#06080B';
      c.stroke();

      c.strokeStyle = '#FFFFFF';
      c.lineCap = 'round';
      c.lineWidth = Math.max(1.4, 0.046 * s);
      c.beginPath();
      c.moveTo(-rx * 0.27, 0); c.lineTo(rx * 0.27, 0);
      for (const lx of [-0.14, 0, 0.14]) {
        c.moveTo(rx * lx, -ry * 0.38); c.lineTo(rx * lx, ry * 0.38);
      }
      c.stroke();

      c.strokeStyle = boostRim ? 'rgba(255,255,255,0.78)' : 'rgba(255,255,255,0.58)';
      c.lineWidth = Math.max(1.2, 0.045 * s);
      c.beginPath();
      c.ellipse(0, 0, rx * 0.72, ry * 0.64, 0, Math.PI * 1.08, Math.PI * 1.54);
      c.stroke();
      c.restore();
    }

    // -------------------------------------------------------------------------
    // Pre-cut transparent PNG sprite frame cache & deterministic pose mapper
    // -------------------------------------------------------------------------
    const POSE_KEYS = ['run', 'cut', 'dive', 'reach', 'tackle', 'recovery', 'pass'];
    const spriteCache = Object.create(null);

    function preloadPrecutSprites() {
      if (typeof Image === 'undefined') return;
      for (const team of ['home', 'away']) {
        for (const poseKey of POSE_KEYS) {
          if (team === 'away' && poseKey === 'pass') continue;
          const key = `${team}-${poseKey}`;
          const img = new Image();
          img.decoding = 'async';
          img.src = `assets/sprites/${key}.png`;
          spriteCache[key] = img;
        }
      }
    }
    preloadPrecutSprites();

    // Deterministic mapping from play timeline/scrub state -> poseKey
    function resolvePoseKey(p, sample) {
      if (p.poseKey && POSE_KEYS.includes(p.poseKey)) return p.poseKey;
      const armPose = p.armPose || 'run';
      const isDefense = p.team === 'away';
      const hop = p.hop || 0;
      const planted = !!(p.feet && p.feet.length) || !!p.kneeDown;
      const playType = state.current && state.current.type;

      // Distinct QB pass / arm-forward vs. strip-contact state for Play 4
      if (!isDefense && (playType === 'stripSack' || playType === 'roughingPasser')) {
        if (p.kneeDown || armPose === 'down' || armPose === 'brace') return 'cut';
        return 'pass';
      }

      if (p.kneeDown || armPose === 'down') {
        return isDefense ? 'tackle' : 'dive';
      }
      if (armPose === 'reach' || p.reachBall || p.handTarget) {
        if (sample && sample.ball && (sample.ball.z || 0) < 0.35) return 'recovery';
        return 'reach';
      }
      if (armPose === 'brace') {
        return isDefense ? 'tackle' : 'cut';
      }
      if (hop > 0.22) {
        return 'dive';
      }
      if (planted) {
        return 'recovery';
      }
      if (armPose === 'carry') {
        const u = (((p.stride ?? 0) / TAU) % 1 + 1) % 1;
        return u > 0.48 ? 'cut' : 'run';
      }
      return 'run';
    }

    // Per-player pose crossfade state (smooth ~110ms blend between pose swaps)
    const poseBlend = Object.create(null);

    function drawSinglePose(c, img, poseKey, x, y, scale, flipX, alpha) {
      if (!img || !img.complete || !img.naturalWidth) return false;
      const targetH = (poseKey === 'dive' ? 1.48 : 2.18) * scale;
      const aspect = img.naturalWidth / img.naturalHeight;
      const drawW = targetH * aspect;
      const drawH = targetH;

      c.save();
      if (alpha < 0.999) c.globalAlpha *= alpha;
      c.translate(x, y);
      if (flipX) c.scale(-1, 1);
      c.drawImage(img, -drawW * 0.5, -drawH, drawW, drawH);
      c.restore();
      return true;
    }

    // Clean sprite-based player renderer hook:
    // accepts { team, poseKey, flipX, x, y, groundY, scale, shadowAlpha, id }
    function drawSpritePlayer(c, opts) {
      const team = opts.team === 'away' ? 'away' : 'home';
      const poseKey = POSE_KEYS.includes(opts.poseKey) ? opts.poseKey : 'run';
      const img = spriteCache[`${team}-${poseKey}`] || spriteCache[`${team}-run`];
      const scale = opts.scale || 1;
      const x = opts.x;
      const y = opts.y;
      const groundY = opts.groundY ?? y;
      const shadowAlpha = opts.shadowAlpha ?? 0.42;

      // Grounded contact shadow tightly anchored beneath cleats / knee / diving torso
      c.save();
      c.fillStyle = `rgba(4, 7, 10, ${shadowAlpha})`;
      const shRx = (poseKey === 'dive' ? 0.56 : 0.34) * scale;
      const shRy = (poseKey === 'dive' ? 0.11 : 0.088) * scale;
      c.beginPath();
      c.ellipse(x, groundY - 0.03 * scale, shRx, shRy, 0, 0, TAU);
      c.fill();
      c.restore();

      if (!img || !img.complete || !img.naturalWidth) {
        return false;
      }

      // Smooth 110ms crossfade between poses
      const pid = opts.id || `${team}-${opts.flipX ? 'L' : 'R'}`;
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      let st = poseBlend[pid];
      if (!st) {
        st = { cur: poseKey, prev: null, changedAt: now };
        poseBlend[pid] = st;
      } else if (st.cur !== poseKey) {
        st.prev = st.cur;
        st.cur = poseKey;
        st.changedAt = now;
      }

      const blendT = Math.min(1, (now - st.changedAt) / 110);
      if (st.prev && blendT < 1) {
        const prevImg = spriteCache[`${team}-${st.prev}`];
        drawSinglePose(c, prevImg, st.prev, x, y, scale, opts.flipX, 1 - blendT);
      }
      drawSinglePose(c, img, poseKey, x, y, scale, opts.flipX, blendT);
      return true;
    }

    // Drop-in pre-rendered sprite-sheet adapter:
    // window.UnderReviewSprites.registerSpriteSheet('retro-png', { image, cols: 8, rows: 2, heightYards: 2.15 })
    function registerSpriteSheet(name, cfg) {
      if (!name || !cfg || !cfg.image) return;
      const cols = Math.max(1, cfg.cols || 1);
      const rows = Math.max(1, cfg.rows || 1);
      const heightYards = cfg.heightYards || 2.15;
      sheets[name] = {
        drawPlayer(c, p, sample, h) {
          const img = cfg.image;
          if (!img || !img.complete || !img.naturalWidth) {
            drawComicPortraitPlayer(c, p, sample, h);
            return;
          }
          const anchor = h.proj(p.x, p.y, 0);
          if (!anchor) return;
          const s = anchor.s;
          const dir = Math.cos(p.facing || 0) < -0.18 ? -1 : 1;
          const u = (((p.stride ?? 0) / TAU) % 1 + 1) % 1;
          const col = Math.floor(u * cols) % cols;
          const row = p.team === 'away' && rows > 1 ? 1 : 0;
          const fw = img.naturalWidth / cols;
          const fh = img.naturalHeight / rows;
          const drawH = heightYards * s;
          const drawW = drawH * (fw / fh);
          c.save();
          c.translate(anchor.x, anchor.y - (p.hop || 0) * s);
          c.scale(dir, 1);
          c.drawImage(img, col * fw, row * fh, fw, fh, -drawW / 2, -drawH, drawW, drawH);
          c.restore();
        },
        drawBall: drawComicBall
      };
    }

    sheets['precut-sprites'] = {
      drawPlayer(c, p, sample, h) {
        const anchor = h.proj(p.x, p.y, 0);
        if (!anchor) return;
        const s = anchor.s;
        const hop = p.hop || 0;
        const flipX = Math.cos(p.facing || 0) < -0.18;
        const poseKey = resolvePoseKey(p, sample);
        const shadowAlpha = h.clamp(0.46 - hop * 0.20, 0.16, 0.46);
        const drawn = drawSpritePlayer(c, {
          id: p.id || `${p.team}-${p.number || ''}`,
          team: p.team === 'away' ? 'away' : 'home',
          poseKey,
          flipX,
          x: anchor.x,
          y: anchor.y - hop * s,
          groundY: anchor.y,
          scale: s,
          shadowAlpha
        });
        if (!drawn) {
          drawComicPortraitPlayer(c, p, sample, h);
        }
      },
      drawBall: drawComicBall
    };

    sheets['comic-portrait'] = {
      drawPlayer: drawComicPortraitPlayer,
      drawBall: drawComicBall
    };

    activeName = 'precut-sprites';

    const api = {
      register(name, sheet) {
        if (!name || !sheet) return;
        sheets[name] = sheet;
      },
      registerSpriteSheet,
      drawSpritePlayer,
      resolvePoseKey,
      use(name) {
        if (sheets[name]) activeName = name;
        return activeName;
      },
      get active() {
        return activeName;
      },
      list() {
        return Object.keys(sheets);
      },
      drawPlayer(c, p, sample, helpers) {
        const sheet = sheets[activeName] || sheets['precut-sprites'];
        if (sheet && typeof sheet.drawPlayer === 'function') {
          sheet.drawPlayer(c, p, sample, helpers);
        }
      },
      drawBall(c, ball, helpers, sample) {
        const sheet = sheets[activeName] || sheets['precut-sprites'];
        if (sheet && typeof sheet.drawBall === 'function') {
          sheet.drawBall(c, ball, helpers, sample);
        }
      }
    };

    if (typeof window !== 'undefined') {
      window.UnderReviewSprites = api;
    }
    return api;
  })();

  const spriteHelpers = { proj, playerLook, runBob, runFoot, lerp, clamp, rr, TEAM };

  // All on-field players route through the single swappable character renderer.
  function drawPlayer(c, p, sample) {
    SpriteRenderer.drawPlayer(c, p, sample, spriteHelpers);
  }

  function drawBall(c, ball, sample) {
    SpriteRenderer.drawBall(c, ball, spriteHelpers, sample);
  }

  // Dashed drop line from the ball to its spot on the turf, so the air under
  // an airborne ball is obvious from the sideline.
  function drawBallHeightLine(c, ball) {
    const h = ball.z || 0;
    if (h < 0.22) return;
    const g = proj(ball.x, ball.y, 0), p = proj(ball.x, ball.y, h);
    if (!g || !p) return;
    const s = (g.s + p.s) * 0.5;
    if (Math.abs(p.y - g.y) < 3) return;
    c.save();
    c.strokeStyle = 'rgba(245,242,232,.42)';
    c.lineWidth = Math.max(1, 0.04 * s);
    c.setLineDash([Math.max(2, 0.08 * s), Math.max(3, 0.14 * s)]);
    c.beginPath(); c.moveTo(g.x, g.y); c.lineTo(p.x, p.y); c.stroke();
    c.lineCap = 'round';
    c.setLineDash([]);
    c.beginPath(); c.arc(g.x, g.y, Math.max(1.6, 0.075 * s), 0, TAU);
    c.fillStyle = 'rgba(245,242,232,.45)'; c.fill();
    c.restore();
  }

  function drawFx(c, fx) {
    if (!fx || !fx.length) return;
    for (const f of fx) {
      const a = f.alpha === undefined ? 1 : f.alpha;
      if (a <= 0.01) continue;
      const z = f.z || 0;
      c.save();
      c.globalAlpha = clamp(a, 0, 1);
      c.lineCap = 'round'; c.lineJoin = 'round';
      const rx = Math.max(0.02, f.rx ?? f.r ?? 0.2);
      const ry = Math.max(0.02, f.ry ?? f.r ?? 0.2);
      if (f.type === 'ring') {
        const g = proj(f.x, f.y, z);
        if (g) {
          if (z >= 0.1) {
            // Elevated contact rings face the sideline camera.
            c.beginPath(); c.ellipse(g.x, g.y, Math.max(2, rx * g.s), Math.max(2, ry * g.s * 0.86), 0, 0, TAU);
          } else if (!groundPath(c, f.x, f.y, z, rx, ry, f.rot || 0, 26)) {
            c.restore(); continue;
          }
          if (f.fill) { c.fillStyle = f.color; c.fill(); }
          if (f.width !== 0) {
            c.lineWidth = Math.max(1, (f.width ?? 0.05) * g.s);
            c.strokeStyle = f.color;
            c.setLineDash((f.dash || []).map(v => v * g.s));
            c.stroke();
          }
        }
      } else if (f.type === 'line') {
        const p1 = proj(f.x1, f.y1, z), p2 = proj(f.x2, f.y2, z);
        if (p1 && p2) {
          const s = (p1.s + p2.s) * 0.5;
          c.beginPath(); c.moveTo(p1.x, p1.y); c.lineTo(p2.x, p2.y);
          c.lineWidth = Math.max(1, (f.width ?? 0.05) * s); c.strokeStyle = f.color;
          c.setLineDash((f.dash || []).map(v => v * s)); c.stroke();
        }
      } else if (f.type === 'arrow') {
        const p1 = proj(f.x1, f.y1, z), p2 = proj(f.x2, f.y2, z);
        if (p1 && p2) {
          const s = (p1.s + p2.s) * 0.5;
          const ang = Math.atan2(p2.y - p1.y, p2.x - p1.x);
          const hl = Math.max(5, (f.head ?? 0.26) * s);
          c.beginPath(); c.moveTo(p1.x, p1.y); c.lineTo(p2.x, p2.y);
          c.lineWidth = Math.max(1.2, (f.width ?? 0.055) * s); c.strokeStyle = f.color;
          c.setLineDash((f.dash || []).map(v => v * s)); c.stroke();
          c.setLineDash([]);
          c.beginPath();
          c.moveTo(p2.x, p2.y);
          c.lineTo(p2.x - Math.cos(ang - 0.48) * hl, p2.y - Math.sin(ang - 0.48) * hl);
          c.moveTo(p2.x, p2.y);
          c.lineTo(p2.x - Math.cos(ang + 0.48) * hl, p2.y - Math.sin(ang + 0.48) * hl);
          c.stroke();
        }
      } else if (f.type === 'dot') {
        const p = proj(f.x, f.y, z);
        if (p) {
          c.beginPath(); c.arc(p.x, p.y, Math.max(1.5, (f.r ?? 0.09) * p.s), 0, TAU);
          c.fillStyle = f.color; c.fill();
        }
      }
      c.restore();
    }
  }

  function drawParticles(c, particles) {
    if (!particles || !particles.length) return;
    for (const p of particles) {
      const g = proj(p.x, p.y, p.z || 0);
      if (!g) continue;
      c.globalAlpha = clamp(p.alpha, 0, 1);
      c.fillStyle = p.color;
      c.beginPath(); c.arc(g.x, g.y, Math.max(1, (p.size || 0.03) * g.s), 0, TAU); c.fill();
    }
    c.globalAlpha = 1;
  }

  // Dotted arc of where the ball has been so far in the replay.
  function drawBallPath(c, frame) {
    if (frame.mode !== 'replay' || !frame.sc) return;
    const sc = frame.sc;
    const t0 = sc.replayStart, t1 = frame.t;
    if (t1 - t0 < 0.06) return;
    const steps = 34;
    c.save();
    let lx = 0, ly = 0, hasLast = false;
    for (let i = 0; i <= steps; i++) {
      const k = i / steps;
      const b = sc.sample(t0 + (t1 - t0) * k).ball;
      if (!b) continue;
      const p = proj(b.x, b.y, b.z || 0);
      if (!p) continue;
      if (hasLast && Math.hypot(p.x - lx, p.y - ly) < 4.5) continue;
      const r = Math.max(1.3, 0.05 * p.s) * (0.72 + 0.4 * k);
      c.globalAlpha = 0.14 + 0.62 * k * k;
      c.beginPath(); c.arc(p.x, p.y, r, 0, TAU);
      c.fillStyle = '#F5F2E8'; c.fill();
      c.lineWidth = 1; c.strokeStyle = 'rgba(8,10,12,.6)'; c.stroke();
      lx = p.x; ly = p.y; hasLast = true;
    }
    c.restore();
  }

  // View-space depth from the sideline camera. Bigger depth is farther away.
  function viewDepth(cam, p) {
    return (p.x - cam.ex) * cam.fx + (p.y - cam.ey) * cam.fy - cam.ez * cam.fz;
  }

  function drawManifestFrames(c, W, H, frame) {
    const m = state.current && state.current.manifest;
    if (!m || !Array.isArray(m.frames) || !m.frames.length) return false;

    // Deterministic scrubber progress (0.0 -> 1.0)
    const dur = (state.scenario && state.scenario.duration) || 2.6;
    const progress = state.phase === 'replay'
      ? clamp(state.replayProgress || 0, 0, 1)
      : clamp((frame.t || 0) / dur, 0, 1);

    // Pick deterministic frame closest to progress
    let best = m.frames[0];
    let bestDist = Math.abs((best.t ?? 0) - progress);
    for (let i = 1; i < m.frames.length; i++) {
      const f = m.frames[i];
      const d = Math.abs((f.t ?? (i / Math.max(1, m.frames.length - 1))) - progress);
      if (d < bestDist) {
        best = f;
        bestDist = d;
      }
    }

    const img = PlayManifestLoader.getFrameImage(best.src);
    if (!img || !img.complete || !img.naturalWidth) return false;

    // Cover-fit WebP frame into viewport, honoring Replay Assist 2x zoom & zoomHotspot
    const iw = img.naturalWidth;
    const ih = img.naturalHeight;
    const coverScale = Math.max(W / iw, H / ih);
    const zoom = (state.phase === 'replay' && state.zoom2x) ? 1.85 : 1.0;
    const drawW = iw * coverScale * zoom;
    const drawH = ih * coverScale * zoom;

    let focusX = 0.5, focusY = 0.5;
    if (zoom > 1 && m.camera && m.camera.zoomHotspot) {
      focusX = clamp(m.camera.zoomHotspot.x, 0.15, 0.85);
      focusY = clamp(m.camera.zoomHotspot.y, 0.15, 0.85);
    }

    const dx = W * 0.5 - drawW * focusX + (frame.shakeX || 0);
    const dy = H * 0.5 - drawH * focusY + (frame.shakeY || 0);

    c.save();
    c.fillStyle = '#0A0B0D';
    c.fillRect(0, 0, W, H);
    c.drawImage(img, dx, dy, drawW, drawH);

    // Subtle broadcast frame-caption pill (e.g. THE FUMBLE / THE SCRAMBLE / SIDELINE PROOF)
    if (best.label) {
      c.font = '800 11px ui-monospace, "SFMono-Regular", Menlo, monospace';
      const labelText = best.label.toUpperCase();
      const tw = c.measureText(labelText).width;
      const px = 12, py = H - 34;
      c.fillStyle = 'rgba(10, 11, 13, 0.82)';
      rr(c, px, py, tw + 18, 22, 5);
      c.fill();
      c.strokeStyle = 'rgba(250, 204, 21, 0.45)';
      c.lineWidth = 1;
      c.stroke();
      c.fillStyle = '#FACC15';
      c.textBaseline = 'middle';
      c.fillText(labelText, px + 9, py + 11.5);
    }
    c.restore();
    return true;
  }

  function spriteAlreadyHoldsBall(sample) {
    if (SpriteRenderer.active !== 'precut-sprites' || !sample || !sample.ball) return false;
    const b = sample.ball;
    const playType = state.current && state.current.type;
    // On strip-sack / pass plays, show the ball as soon as it separates or is released
    const maxHoldDist = playType === 'stripSack' ? 0.92 : 1.75;
    const players = sample.players || [];
    for (let i = 0; i < players.length; i++) {
      const p = players[i];
      if (p.team === 'home') {
        const dist = Math.hypot((p.x || 0) - (b.x || 0), (p.y || 0) - (b.y || 0));
        if (dist <= maxHoldDist) return true;
      }
    }
    return false;
  }

  function drawWorld(c, W, H, frame, time) {
    // Swap renderer for manifest-backed plays with loaded WebP frames
    if (drawManifestFrames(c, W, H, frame)) return;

    const sample = frame.sample;
    const hideProceduralBall = spriteAlreadyHoldsBall(sample);
    const showContactRings = state.phase === 'replay' || state.phase === 'resolved';
    const usePrecutShadows = SpriteRenderer.active === 'precut-sprites';

    drawField(c, W, H);
    const cam = sideCam;
    const players = sample.players.slice();
    if (cam) players.sort((a, b) => viewDepth(cam, b) - viewDepth(cam, a));
    else players.sort((a, b) => a.y - b.y);
    if (!usePrecutShadows) {
      for (const p of players) drawPlayerShadow(c, p);
    }
    if (!hideProceduralBall) drawBallShadow(c, sample.ball);
    if (showContactRings) drawMarks(c, sample.marks);
    for (const p of players) drawPlayer(c, p, sample);
    drawFx(c, sample.fx);
    if (!hideProceduralBall) {
      drawBallPath(c, frame);
      drawBallHeightLine(c, sample.ball);
    }
    drawParticles(c, sample.particles);
    if (!hideProceduralBall) drawBall(c, sample.ball, sample);
  }

  // ===========================================================================
  // Screen-space crowd debris, field rushers, atmosphere and main render
  // ===========================================================================
  function getPreviewScenario() {
    if (!previewScenario) {
      const def = PLAY_POOL.find(p => p.id === 'goal-tight-td') || PLAY_POOL[0];
      previewScenario = SCENARIOS[def.type].build(def);
    }
    return previewScenario;
  }

  // Gentle camera pan toward the ball so deep passes stay in the frame.
  function followBall(base, ball) {
    if (!ball || !base) return base;
    return {
      x: base.x + clamp((ball.x - base.x) * 0.36, -2.0, 2.0),
      y: base.y + clamp((ball.y - base.y) * 0.24, -1.0, 1.0),
      zoom: base.zoom
    };
  }

  function buildFrame(time) {
    let mode = 'idle', cam, t = 0, sample, sc = null;
    if (state.phase === 'intro' || state.phase === 'summary' || !state.current || !state.scenario) {
      sc = getPreviewScenario();
      const span = sc.replayEnd - sc.replayStart;
      t = sc.replayStart + ((time * 0.14) % 1) * span;
      sample = sc.sample(t);
      const c = sc.cameras[0];
      cam = { x: c.x + Math.sin(time * 0.2) * 0.28, y: c.y, zoom: c.zoom * 0.96 };
      mode = state.phase === 'summary' ? 'summary' : 'idle';
      if (state.phase === 'summary' && state.scenario) {
        sc = state.scenario; t = sc.keyTime; sample = sc.sample(t);
        const c2 = sc.cameras[0]; cam = { x: c2.x, y: c2.y, zoom: c2.zoom };
      }
    } else {
      sc = state.scenario;
      if (state.phase === 'live') {
        t = clamp(state.liveTime, 0, state.current.duration);
        sample = sc.sample(t);
        cam = sc.liveCamera(t);
        // 70-85% progress: ease-out snap-zoom (18% push-in) toward ball / pylon focal point
        const dur = state.current.duration || 2.6;
        const p = clamp(t / dur, 0, 1);
        const snapRaw = clamp((p - 0.70) / 0.15, 0, 1);
        const snapEase = 1 - Math.pow(1 - snapRaw, 3);
        const focalX = sample.ball ? sample.ball.x : cam.x;
        const focalY = sample.ball ? sample.ball.y : cam.y;
        cam = {
          x: lerp(cam.x, focalX, 0.28 * snapEase) + Math.sin(time * 0.86) * 0.026,
          y: lerp(cam.y, focalY, 0.28 * snapEase) + Math.cos(time * 0.68) * 0.022,
          zoom: cam.zoom * (1 + 0.18 * snapEase)
        };
        mode = 'live';
      } else if (state.phase === 'replay') {
        t = sc.replayStart + clamp(state.replayProgress, 0, 1) * (sc.replayEnd - sc.replayStart);
        sample = sc.sample(t);
        const base = sc.cameras[state.cameraMode] || sc.cameras[0];
        if (state.zoom2x && state.zoomFocus) {
          cam = { x: state.zoomFocus.x, y: state.zoomFocus.y, zoom: base.zoom * 2 };
        } else {
          // Real Replay Assist punch-in crop centered on ball nose / goal-line chalk / pylon near proof frame
          const proofProx = smooth(clamp(1 - Math.abs(t - sc.keyTime) / 0.45, 0, 1));
          const closeRef = sc.cameras[1] || base;
          const focusX = sample.ball ? lerp(closeRef.x, sample.ball.x, 0.48) : closeRef.x;
          const focusY = sample.ball ? lerp(closeRef.y, sample.ball.y, 0.48) : closeRef.y;
          cam = {
            x: lerp(base.x, focusX, 0.42 * proofProx),
            y: lerp(base.y, focusY, 0.42 * proofProx),
            zoom: base.zoom * (1.14 + 0.36 * proofProx)
          };
        }
        mode = 'replay';
      } else if (state.phase === 'resolved') {
        t = sc.keyTime; sample = sc.sample(t);
        const c = sc.cameras[1]; cam = { x: c.x, y: c.y, zoom: c.zoom };
        mode = 'resolved';
      } else if (state.phase === 'riot') {
        t = sc.keyTime; sample = sc.sample(t);
        const c = sc.cameras[0]; cam = { x: c.x, y: c.y, zoom: c.zoom * 1.02 };
        mode = 'riot';
      } else {
        t = sc.keyTime; sample = sc.sample(t);
        const c = sc.cameras[0]; cam = { x: c.x, y: c.y, zoom: c.zoom };
        mode = 'summary';
      }
    }

    // Live shots sit a little tighter than the replay wide shot for readability.
    // Career tiers add live-only broadcast occlusion; Replay Assist stays clean.
    if (mode === 'live') {
      const occ = activeTierConfig().occlusion;
      cam.zoom *= 1.12;
      if (occ === 'pan') {
        // Loose broadcast pan: the action drifts across the live frame.
        cam.x += Math.sin(t * 1.55 + 0.45) * 0.85;
        cam.y += Math.sin(t * 0.9 + 0.2) * 0.16;
        cam.zoom *= 0.96;
      } else if (occ === 'sightline') {
        cam.zoom *= 1.04;
      } else if (occ === 'tight-cut') {
        cam.zoom *= 1.07;
        if (t >= sc.keyTime - 0.5 && t <= sc.keyTime + 0.12) {
          const closeCam = sc.cameras[1];
          cam = { x: closeCam.x, y: closeCam.y, zoom: closeCam.zoom * 0.92 };
        }
      } else if (occ === 'broadcast-block') {
        cam.zoom *= 1.06;
      }
    }

    // Follow the ball in live and replay. Skip during 2x tap zoom, which uses a fixed focus.
    if ((mode === 'live' || mode === 'replay') && !(mode === 'replay' && state.zoom2x && state.zoomFocus)) {
      cam = followBall(cam, sample.ball);
    }

    let shakeX = 0, shakeY = 0;
    const n1 = Math.sin(time * 71.3) + Math.sin(time * 29.7) * 0.45;
    const n2 = Math.cos(time * 63.1) * 0.85 + Math.sin(time * 37.9) * 0.4;
    if (mode === 'live') {
      const amp = state.shake * 13;
      shakeX = n1 * amp; shakeY = n2 * amp;
      if (state.hitShake > 0) {
        const hs = Math.pow(state.hitShake, 1.35) * 5.4;
        shakeX += (state.hitShakeDir.x || 0.8) * hs * Math.sin(time * 97);
        shakeY += (state.hitShakeDir.y || 0.35) * hs * Math.sin(time * 88 + 0.7);
      }
    } else if (mode === 'resolved') {
      const amp = state.shake * 9;
      shakeX = n1 * amp; shakeY = n2 * amp;
    } else if (mode === 'riot') {
      const rt = state.riot ? state.riot.t : 0;
      let amp = 15 + 13 * Math.exp(-rt * 1.5) + 3.2 * Math.abs(Math.sin(rt * 9.5));
      if (rt > 2.62) amp *= clamp((3.1 - rt) / 0.48, 0, 1);
      shakeX = Math.sin(time * 73.1) * amp + Math.sin(time * 31.7) * amp * 0.35;
      shakeY = Math.cos(time * 61.7) * amp * 0.85 + Math.sin(time * 41.3) * amp * 0.35;
      cam.x += Math.sin(time * 2.3) * 0.18;
      cam.y += Math.cos(time * 1.9) * 0.12;
    }
    return { mode, cam, shakeX, shakeY, t, sample, sc };
  }

  function arcState(d, age, W, H) {
    const delay = d.delay || 0;
    if (age < delay) return null;
    const local = age - delay;
    let nx, ny, z, rot, alpha = 1;
    if (local < d.dur) {
      const p = local / d.dur;
      nx = lerp(d.nx0, d.nx1, p); ny = lerp(d.ny0, d.ny1, p);
      z = 4 * d.peak * p * (1 - p);
      rot = d.rot + d.spin * local;
    } else {
      const q = local - d.dur;
      nx = d.nx1; ny = d.ny1;
      rot = d.rot + d.spin * d.dur + d.spin * 0.35 * Math.min(q, 0.35);
      if (q < 0.34) { const b = q / 0.34; z = d.bounceH * 4 * b * (1 - b); } else z = 0;
      alpha = clamp((d.life - local) / 0.55, 0, 1);
    }
    if (alpha <= 0) return null;
    return { x: nx * W, y: ny * H, z, rot, alpha };
  }

  function drawBottleShape(c) {
    c.lineJoin = 'round'; c.lineWidth = 1.6; c.strokeStyle = 'rgba(6,10,12,.82)';
    rr(c, -6.5, -10, 13, 29, 4.5);
    c.fillStyle = 'rgba(204,236,245,.95)'; c.fill(); c.stroke();
    c.beginPath(); c.moveTo(-5.6, -10); c.quadraticCurveTo(-3, -14, -2.8, -18.5); c.lineTo(2.8, -18.5); c.quadraticCurveTo(3, -14, 5.6, -10); c.closePath();
    c.fillStyle = 'rgba(216,241,248,.96)'; c.fill(); c.stroke();
    rr(c, -3.5, -23, 7, 4.8, 1.3);
    c.fillStyle = '#F4F1E8'; c.fill(); c.stroke();
    rr(c, -6.5, -1, 13, 10.5, 1);
    c.fillStyle = '#1B4E8A'; c.fill();
    c.lineWidth = 1; c.strokeStyle = 'rgba(6,10,12,.55)'; c.stroke();
    c.fillStyle = '#FFFFFF'; c.fillRect(-3.3, 2.4, 6.6, 1.3); c.fillRect(-1.2, 4.6, 2.4, 1.0);
    c.strokeStyle = 'rgba(255,255,255,.78)'; c.lineWidth = 1.3; c.lineCap = 'round';
    c.beginPath(); c.moveTo(-4.2, -7); c.lineTo(-4.2, 14.5); c.stroke();
  }

  function drawCupShape(c) {
    c.lineJoin = 'round'; c.lineWidth = 1.5; c.strokeStyle = 'rgba(6,10,12,.8)';
    c.beginPath(); c.moveTo(-8, -12); c.lineTo(8, -12); c.lineTo(6.4, 14); c.quadraticCurveTo(0, 16.5, -6.4, 14); c.closePath();
    c.fillStyle = '#F3EFE6'; c.fill(); c.stroke();
    c.save(); c.clip();
    c.fillStyle = '#D7392C'; c.fillRect(-10, -6.5, 20, 5.5);
    c.fillStyle = 'rgba(0,0,0,.08)'; c.fillRect(-10, 7, 20, 9);
    c.restore();
    c.strokeStyle = 'rgba(6,10,12,.8)'; c.lineWidth = 1.5;
    rr(c, -9, -16, 18, 5.2, 2.2); c.fillStyle = '#E6E1D6'; c.fill(); c.stroke();
    c.strokeStyle = '#D7392C'; c.lineWidth = 2.1; c.lineCap = 'round';
    c.beginPath(); c.moveTo(2, -15); c.lineTo(5.6, -25); c.stroke();
  }

  function drawFoamShape(c) {
    c.lineJoin = 'round'; c.lineCap = 'round';
    c.lineWidth = 1.6; c.strokeStyle = 'rgba(6,10,12,.82)';
    c.beginPath();
    c.moveTo(-9, 14);
    c.quadraticCurveTo(-12, 2, -10, -4);
    c.lineTo(-6, -14);
    c.quadraticCurveTo(-5, -18, -2, -16);
    c.lineTo(-1, -8);
    c.lineTo(1, -22);
    c.quadraticCurveTo(2, -27, 6, -25);
    c.quadraticCurveTo(8, -22, 7, -8);
    c.lineTo(11, -11);
    c.quadraticCurveTo(15, -12, 14, -7);
    c.lineTo(12, 12);
    c.quadraticCurveTo(2, 18, -9, 14);
    c.closePath();
    c.fillStyle = '#F4F0E5'; c.fill(); c.stroke();
    rr(c, -10, 4, 22, 8, 2.5);
    c.fillStyle = '#FF6A1A'; c.fill(); c.stroke();
    c.save();
    c.fillStyle = '#0A0B0D';
    c.font = '900 6.5px Arial, sans-serif';
    c.textAlign = 'center'; c.textBaseline = 'middle';
    c.fillText('WE', 1, -2);
    c.restore();
  }

  function drawDebris(c, kind, x, y, z, rot, scale, alpha) {
    c.save();
    c.globalAlpha = alpha * 0.3; c.fillStyle = '#000';
    c.beginPath(); c.ellipse(x + 7 * scale, y + 8 * scale, 15 * scale, 5 * scale, 0, 0, TAU); c.fill();
    c.restore();
    c.save();
    c.translate(x, y - z); c.rotate(rot); c.scale(scale, scale); c.globalAlpha = alpha;
    if (kind === 'cup') drawCupShape(c); else if (kind === 'foam') drawFoamShape(c); else drawBottleShape(c);
    c.restore();
  }

  function drawAmbientDebris(c, W, H) {
    for (const d of state.ambientDebris) {
      const s = arcState(d, d.age, W, H);
      if (s) drawDebris(c, d.kind, s.x, s.y, s.z, s.rot, d.scale, s.alpha);
    }
  }

  function drawRusher(c, x, y, scale, phase, dir, alpha) {
    const run = Math.sin(phase);
    const bob = Math.abs(Math.cos(phase)) * 4;
    c.save();
    c.translate(x, y); c.scale(scale * dir, scale); c.globalAlpha = alpha;
    c.fillStyle = 'rgba(0,0,0,.34)';
    c.beginPath(); c.ellipse(0, 4, 34, 9, 0, 0, TAU); c.fill();
    c.translate(0, -bob);
    c.fillStyle = '#07080A'; c.strokeStyle = '#07080A';
    c.lineCap = 'round'; c.lineJoin = 'round';
    const stride = run * 17;
    c.lineWidth = 14;
    c.beginPath(); c.moveTo(-6, -56); c.lineTo(-10 - stride * 0.45, -28); c.lineTo(-12 - stride, -2); c.stroke();
    c.beginPath(); c.moveTo(6, -56); c.lineTo(10 + stride * 0.45, -28); c.lineTo(12 + stride, -2); c.stroke();
    c.beginPath(); c.ellipse(-12 - stride, -2, 11, 5, 0, 0, TAU); c.fill();
    c.beginPath(); c.ellipse(12 + stride, -2, 11, 5, 0, 0, TAU); c.fill();
    c.beginPath(); c.moveTo(-18, -112); c.quadraticCurveTo(-24, -82, -14, -54); c.lineTo(15, -54); c.quadraticCurveTo(22, -84, 17, -112); c.quadraticCurveTo(0, -122, -18, -112); c.fill();
    c.lineWidth = 10.5;
    const arm = run * 18;
    c.beginPath(); c.moveTo(-15, -105); c.lineTo(-28, -84 + arm * 0.2); c.lineTo(-20 - arm * 0.55, -62 - arm * 0.15); c.stroke();
    c.beginPath(); c.moveTo(15, -105); c.lineTo(28, -84 - arm * 0.2); c.lineTo(20 + arm * 0.55, -64 + arm * 0.15); c.stroke();
    c.beginPath(); c.ellipse(0, -129, 12.5, 14.5, 0, 0, TAU); c.fill();
    c.strokeStyle = 'rgba(255,255,255,.13)'; c.lineWidth = 2;
    c.beginPath(); c.arc(0, -129, 13.5, Math.PI * 1.1, Math.PI * 1.75); c.stroke();
    c.strokeStyle = 'rgba(255,106,26,.4)'; c.lineWidth = 2.1;
    c.beginPath(); c.moveTo(17, -108); c.quadraticCurveTo(22, -82, 15, -56); c.stroke();
    c.restore();
  }

  function drawRiotScene(c, W, H, time) {
    const r = state.riot;
    if (!r) return;
    const sorted = r.rushers.slice().sort((a, b) => a.scale - b.scale);
    for (const rs of sorted) {
      const local = r.t - rs.delay;
      if (local < 0) continue;
      const p = clamp(local / rs.dur, 0, 1);
      const e = 1 - Math.pow(1 - p, 2.2);
      let nx = lerp(rs.nx0, rs.nx1, e);
      const ny = lerp(rs.ny0, rs.ny1, e);
      if (p >= 1) nx += Math.sin((local - rs.dur) * 1.8 + rs.phase) * 0.004;
      drawRusher(c, nx * W, ny * H, rs.scale, rs.phase + local * 8.5, rs.dir, clamp(local * 2.2, 0, 1) * 0.96);
    }
    for (const d of r.debris) {
      const s = arcState(d, r.t, W, H);
      if (s) drawDebris(c, d.kind, s.x, s.y, s.z, s.rot, d.scale, s.alpha);
    }
  }

  function drawAtmosphere(c, W, H, time, frame) {
    if (frame.mode === 'summary' || frame.mode === 'idle') return;
    const heat = state.heat;
    if (heat >= 75) {
      const h = clamp((heat - 75) / 25, 0, 1);
      let alpha;
      if (frame.mode === 'riot') alpha = Math.min(0.82, 0.44 + 0.28 * Math.abs(Math.sin(time * 7.5)));
      else {
        const pulseSpeed = 3.2 + 7.8 * h;
        const pulse = 0.5 + 0.5 * Math.sin(time * pulseSpeed);
        alpha = (0.16 + 0.23 * h) * (0.68 + 0.32 * pulse);
      }
      const g = c.createRadialGradient(W / 2, H * 0.48, Math.min(W, H) * 0.22, W / 2, H * 0.5, Math.max(W, H) * 0.72);
      g.addColorStop(0, 'rgba(180,10,14,0)');
      g.addColorStop(0.62, `rgba(170,8,12,${alpha * 0.35})`);
      g.addColorStop(1, `rgba(170,8,12,${alpha})`);
      c.fillStyle = g; c.fillRect(0, 0, W, H);
      // Stronger edge vignette on both sides; it pulses faster as Heat rises.
      const edgeW = W * 0.26;
      const edgeA = alpha * 0.74;
      const lg = c.createLinearGradient(0, 0, edgeW, 0);
      lg.addColorStop(0, `rgba(170,8,12,${edgeA})`); lg.addColorStop(1, 'rgba(170,8,12,0)');
      c.fillStyle = lg; c.fillRect(0, 0, edgeW, H);
      const rg2 = c.createLinearGradient(W, 0, W - edgeW, 0);
      rg2.addColorStop(0, `rgba(170,8,12,${edgeA})`); rg2.addColorStop(1, 'rgba(170,8,12,0)');
      c.fillStyle = rg2; c.fillRect(W - edgeW, 0, edgeW, H);
      if (frame.mode === 'riot') {
        const fl = clamp(0.18 + 0.14 * Math.sin(time * 13.0), 0, 0.35);
        const rg = c.createLinearGradient(0, 0, 0, H * 0.55);
        rg.addColorStop(0, `rgba(255,80,30,${fl})`); rg.addColorStop(1, 'rgba(255,80,30,0)');
        c.fillStyle = rg; c.fillRect(0, 0, W, H * 0.55);
      }
    } else {
      // Gentle permanent studio vignette for depth
      const g = c.createRadialGradient(W / 2, H * 0.5, Math.min(W, H) * 0.4, W / 2, H * 0.5, Math.max(W, H) * 0.72);
      g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(0,0,0,.3)');
      c.fillStyle = g; c.fillRect(0, 0, W, H);
    }
  }

  function drawPenaltyFlag(c, x, y, rot, sc, alpha, wave) {
    c.save();
    c.globalAlpha = alpha; c.translate(x, y); c.rotate(rot); c.scale(sc, sc);
    rr(c, -3, -5, 7, 10, 2);
    c.fillStyle = '#23262A'; c.fill(); c.lineWidth = 1; c.strokeStyle = 'rgba(5,7,9,.9)'; c.stroke();
    c.beginPath();
    c.moveTo(3, -3); c.quadraticCurveTo(15, -9 + wave * 3, 27, -4 + wave * 4);
    c.lineTo(31, 10 + wave * 4); c.quadraticCurveTo(17, 5 + wave * 3, 3, 11); c.closePath();
    c.fillStyle = '#FFD23F'; c.fill(); c.lineWidth = 1.6; c.lineJoin = 'round'; c.strokeStyle = 'rgba(24,20,6,.9)'; c.stroke();
    c.strokeStyle = 'rgba(255,255,255,.42)'; c.lineWidth = 1.2; c.beginPath(); c.moveTo(7, 0); c.lineTo(26, 5 + wave * 4); c.stroke();
    c.restore();
  }

  function drawFlagToss(c, W, H, time, frame) {
    const f = state.flagToss;
    if (!f) return;
    const t = f.t;
    if (t > 1.34) return;
    const u = clamp(W / 390, 0.82, 1.4);
    const fp = worldToStage({ x: f.tx, y: f.ty }, frame, W, H);
    let tx = fp.x;
    let ty = fp.y;
    tx = clamp(tx, 44 * u, W - 52 * u);
    ty = clamp(ty, H * 0.28, H * 0.65);
    const fly = 0.40;
    if (t < fly) {
      const p = clamp(t / fly);
      const e = easeOutCubic(p);
      const sx = lerp(W * 0.14, tx, e);
      const sy = lerp(H * 0.97, ty, e) - Math.sin(Math.PI * p) * H * 0.22;
      const rot = lerp(-2.6, 0.24, e) + Math.sin(p * 10) * 0.14;
      drawPenaltyFlag(c, sx, sy, rot, u * 0.95, 1, Math.sin(time * 26));
      return;
    }
    const q = t - fly;
    const bounceDur = 0.16;
    const bounceP = clamp(q / bounceDur);
    const inBounce = q < bounceDur;
    const bounceUp = inBounce ? Math.sin(Math.PI * bounceP) * 15 * u : 0;
    const rollX = inBounce ? Math.sin(Math.PI * bounceP) * 5 * u : 5 * u;
    const settledX = tx + 5 * u;
    const fade = clamp((1.34 - t) / 0.24);
    // Landing pulse, plus a small second pulse when the single bounce ends.
    const ring = clamp(q / 0.44);
    c.save();
    c.globalAlpha = (1 - ring) * 0.8; c.strokeStyle = '#FFD23F'; c.lineWidth = Math.max(1, 2.2 * u * (1 - ring * 0.6));
    c.beginPath(); c.ellipse(tx, ty + 10 * u, (14 + 34 * ring) * u, (7 + 17 * ring) * u, 0, 0, TAU); c.stroke();
    if (q >= bounceDur) {
      const ring2 = clamp((q - bounceDur) / 0.38);
      c.globalAlpha = (1 - ring2) * 0.55;
      c.beginPath(); c.ellipse(settledX, ty + 10 * u, (12 + 26 * ring2) * u, (6 + 13 * ring2) * u, 0, 0, TAU); c.stroke();
    }
    c.restore();
    // Ground shadow once the flag is down.
    c.save(); c.globalAlpha = 0.32 * fade * (inBounce ? 0.55 : 1); c.fillStyle = '#000';
    c.beginPath(); c.ellipse(settledX + 12 * u, ty + 9 * u + bounceUp * 0.15, 19 * u, 5.5 * u, 0, 0, TAU); c.fill(); c.restore();
    // The flag arcs in, bounces once, settles, then lifts briefly for pick-up.
    const lift = easeOutCubic(clamp((q - 0.62) / 0.30));
    const flagX = (inBounce ? tx + rollX : settledX) + lift * 10 * u;
    const flagY = (inBounce ? ty - bounceUp : ty) - lift * 28 * u;
    const flagRot = inBounce ? 0.24 - Math.sin(Math.PI * bounceP) * 0.75 : 0.24 - lift * 0.26 + Math.sin(time * 4) * 0.04;
    drawPenaltyFlag(c, flagX, flagY, flagRot, u * (1 - lift * 0.12), fade, Math.sin(time * 18) * 0.6);
    // Confirmation / pick-up chip.
    const chipA = clamp(q / 0.12) * clamp((1.2 - t) / 0.22);
    if (chipA > 0.01) {
      const label = q < 0.62 ? 'FLAG CONFIRMED' : 'FLAG PICKED UP';
      c.save();
      c.globalAlpha = chipA;
      c.font = `900 ${Math.round(11 * u)}px "Arial Narrow", Arial, sans-serif`;
      const tw = c.measureText(label).width;
      const padL = 10 * u, dotR = 2.7 * u, gap = 6 * u, padR = 9 * u, chH = 22 * u;
      const boxW = padL + dotR * 2 + gap + tw + padR;
      const left = clamp(settledX - boxW / 2, 10 * u, W - boxW - 10 * u);
      const cy = clamp(ty - 42 * u - lift * 14 * u, 22 * u, H * 0.72);
      rr(c, left, cy - chH / 2, boxW, chH, 6 * u);
      c.fillStyle = 'rgba(10,11,13,.92)'; c.fill(); c.lineWidth = 1.2 * u; c.strokeStyle = 'rgba(255,210,63,.8)'; c.stroke();
      c.beginPath(); c.arc(left + padL + dotR, cy, dotR, 0, TAU); c.fillStyle = '#FFD23F'; c.fill();
      c.fillStyle = '#F5F2E8'; c.textBaseline = 'middle'; c.textAlign = 'left';
      c.fillText(label, left + padL + dotR * 2 + gap, cy + 0.5 * u);
      c.restore();
    }
  }

  // ---------------------------------------------------------------------------
  // Referee signal icons (resolved beat, ~0.95s screen-space pop)
  // ---------------------------------------------------------------------------
  function worldToStage(w, frame, W, H) {
    const cam = frame.cam3d || (frame.cam3d = makeSideCam(frame, W, H));
    const p = projCam(cam, w.x, w.y, w.z || 0);
    if (!p) return { x: W / 2, y: H / 2 };
    return { x: p.x, y: p.y };
  }

  function signalEnvelope(t) {
    if (t < 0 || t > 0.95) return null;
    let scale = 1, alpha = 1;
    if (t < 0.16) scale = 0.5 + 0.5 * easeOutBack(clamp(t / 0.16));
    if (t > 0.7) {
      const q = clamp((t - 0.7) / 0.25);
      alpha = 1 - q;
      scale *= 1 - q * 0.14;
    }
    return { scale, alpha };
  }

  function drawSigTorso(c) {
    c.fillStyle = '#F5F2E8';
    rr(c, -8, 3, 16, 20, 4.5); c.fill();
    c.fillStyle = '#0A0B0D';
    for (const sx of [-4.5, -1.5, 1.5, 4.5]) c.fillRect(sx - 1, 3, 2, 20);
    c.beginPath(); c.arc(0, -5, 6.6, 0, TAU); c.fillStyle = '#F5F2E8'; c.fill();
    c.fillStyle = '#0A0B0D'; c.fillRect(-0.9, -11.6, 1.8, 5.4);
  }

  function drawRefSignalIcon(c, kind, color, angle) {
    c.save();
    c.lineCap = 'round'; c.lineJoin = 'round';
    if (kind === 'touchdown') {
      drawSigTorso(c);
      c.strokeStyle = '#F5F2E8'; c.lineWidth = 5.4;
      c.beginPath(); c.moveTo(-7, 8); c.lineTo(-14, -12); c.stroke();
      c.beginPath(); c.moveTo(7, 8); c.lineTo(14, -12); c.stroke();
      c.fillStyle = '#FFD23F';
      c.beginPath(); c.arc(-14, -14, 3.4, 0, TAU); c.fill();
      c.beginPath(); c.arc(14, -14, 3.4, 0, TAU); c.fill();
    } else if (kind === 'incomplete') {
      drawSigTorso(c);
      c.strokeStyle = '#F5F2E8'; c.lineWidth = 5.4;
      c.beginPath(); c.moveTo(-7, 9); c.quadraticCurveTo(-15, 7, -21, -2); c.stroke();
      c.beginPath(); c.moveTo(7, 9); c.quadraticCurveTo(15, 7, 21, -2); c.stroke();
      c.lineWidth = 4.2;
      const arrow = (x, y, dir) => {
        c.beginPath(); c.moveTo(x, y); c.lineTo(x - dir * 5.5, y + 4); c.moveTo(x, y); c.lineTo(x - dir * 6.5, y - 4); c.stroke();
      };
      arrow(-21, -2, -1); arrow(21, -2, 1);
    } else if (kind === 'turnover') {
      c.rotate(angle || 0);
      c.strokeStyle = color || '#FF6A1A'; c.lineWidth = 6;
      c.beginPath(); c.moveTo(-12, 5); c.lineTo(10, -3); c.stroke();
      c.fillStyle = '#F5F2E8'; c.beginPath(); c.arc(-14, 6, 5.4, 0, TAU); c.fill();
      c.fillStyle = '#0A0B0D'; c.beginPath(); c.arc(-15, 6.5, 2.2, 0, TAU); c.fill();
      c.strokeStyle = color || '#FF6A1A'; c.lineWidth = 6;
      c.beginPath(); c.moveTo(19, -5); c.lineTo(8, -11); c.moveTo(19, -5); c.lineTo(11, 5); c.stroke();
    } else {
      c.fillStyle = '#FFD23F'; c.strokeStyle = '#0A0B0D'; c.lineWidth = 2;
      c.beginPath(); c.ellipse(3, 3, 11.5, 10, 0, 0, TAU); c.fill(); c.stroke();
      rr(c, -18, -4, 15, 8.5, 3); c.fill(); c.stroke();
      c.strokeStyle = '#F5F2E8'; c.lineWidth = 3;
      c.beginPath(); c.arc(12, -8, 5.5, 0, TAU); c.stroke();
      c.fillStyle = '#0A0B0D'; c.beginPath(); c.arc(6, 3, 2.8, 0, TAU); c.fill();
      c.strokeStyle = '#F5F2E8'; c.lineWidth = 2.4;
      c.beginPath(); c.arc(20, -8, 5, -0.7, 0.7); c.stroke();
      c.beginPath(); c.arc(23.5, -11, 7.5, -0.7, 0.7); c.stroke();
    }
    c.restore();
  }

  function drawSignalBadge(c, cx, cy, u, t, sig, accent, angle, W, H) {
    const env = signalEnvelope(t);
    if (!env) return;
    const caption = sig.caption || '';
    const fontPx = Math.max(8, Math.round(10 * u));
    c.save();
    c.font = `900 ${fontPx}px "Arial Narrow", Arial, sans-serif`;
    const pillW = c.measureText(caption).width + 18 * u;
    c.restore();
    const edge = Math.min(Math.max(48 * u, pillW / 2 + 8 * u), W / 2);
    cx = clamp(cx, edge, W - edge);
    cy = clamp(cy, 78 * u, H * 0.56);
    c.save();
    c.globalAlpha = env.alpha;
    c.translate(cx, cy);
    c.scale(env.scale, env.scale);
    // soft shadow
    c.save(); c.globalAlpha = env.alpha * 0.35; c.fillStyle = '#000';
    c.beginPath(); c.ellipse(0, 37 * u, 30 * u, 9 * u, 0, 0, TAU); c.fill(); c.restore();
    // dark plate + colored ring
    c.beginPath(); c.arc(0, 0, 31 * u, 0, TAU);
    c.fillStyle = 'rgba(10,11,13,.93)'; c.fill();
    c.lineWidth = 2.6 * u; c.strokeStyle = accent; c.stroke();
    c.beginPath(); c.arc(0, 0, 25.5 * u, 0, TAU);
    c.lineWidth = 1 * u; c.strokeStyle = 'rgba(255,255,255,.16)'; c.stroke();
    // icon
    c.save(); c.scale(u, u); drawRefSignalIcon(c, sig.kind, accent, angle); c.restore();
    // caption pill
    c.font = `900 ${fontPx}px "Arial Narrow", Arial, sans-serif`;
    const pillH = 20 * u;
    const px = -pillW / 2;
    const py = 39 * u;
    rr(c, px, py, pillW, pillH, 6 * u);
    c.fillStyle = 'rgba(10,11,13,.92)'; c.fill();
    c.lineWidth = 1.2 * u; c.strokeStyle = 'rgba(255,255,255,.26)'; c.stroke();
    c.fillStyle = '#F5F2E8'; c.textAlign = 'left'; c.textBaseline = 'middle';
    c.fillText(caption, px + 9 * u, py + pillH / 2 + 0.5 * u);
    c.restore();
  }

  function drawTurnoverArrow(c, W, H, u, frame, sig, t, accent) {
    const b = worldToStage(sig.ball, frame, W, H);
    const tg = worldToStage(sig.target, frame, W, H);
    let dx = tg.x - b.x, dy = tg.y - b.y;
    const d = Math.hypot(dx, dy);
    if (d < 22 * u) {
      if (sig.team === 'away') { dx = -1; dy = -0.14; } else { dx = 1; dy = -0.14; }
    } else { dx /= d; dy /= d; }
    const fade = clamp((0.95 - t) / 0.22, 0, 1);
    const grow = easeOutCubic(clamp(t / 0.2));
    if (fade <= 0 || grow <= 0) return;
    const startX = b.x + dx * 19 * u, startY = b.y + dy * 19 * u;
    // Stop near the recovering player instead of overshooting past them.
    const rawDist = Math.hypot(tg.x - b.x, tg.y - b.y);
    const maxLen = rawDist >= 22 * u
      ? clamp(rawDist - 10 * u, 38 * u, 96 * u)
      : (78 + 10 * easeOutCubic(clamp(t / 0.25))) * u;
    const len = maxLen * grow;
    const ex = startX + dx * len, ey = startY + dy * len;
    const ang = Math.atan2(dy, dx);
    c.save();
    c.globalAlpha = fade;
    c.lineCap = 'round'; c.lineJoin = 'round';
    c.strokeStyle = 'rgba(8,10,12,.72)'; c.lineWidth = 9 * u;
    c.beginPath(); c.moveTo(startX, startY); c.lineTo(ex, ey); c.stroke();
    c.strokeStyle = accent; c.lineWidth = 4.6 * u;
    c.beginPath(); c.moveTo(startX, startY); c.lineTo(ex, ey); c.stroke();
    const head = 17 * u;
    c.beginPath();
    c.moveTo(ex + Math.cos(ang) * head * 0.35, ey + Math.sin(ang) * head * 0.35);
    c.lineTo(ex - Math.cos(ang - 0.52) * head, ey - Math.sin(ang - 0.52) * head);
    c.moveTo(ex + Math.cos(ang) * head * 0.35, ey + Math.sin(ang) * head * 0.35);
    c.lineTo(ex - Math.cos(ang + 0.52) * head, ey - Math.sin(ang + 0.52) * head);
    c.stroke();
    for (let i = 0; i < 2; i++) {
      const cp = ((t * 1.7 + i * 0.5) % 1);
      const px = startX + dx * len * (0.25 + cp * 0.62);
      const py = startY + dy * len * (0.25 + cp * 0.62);
      c.globalAlpha = fade * (1 - cp) * 0.8;
      c.lineWidth = 2.6 * u;
      c.beginPath();
      c.moveTo(px - Math.cos(ang - 0.6) * 8 * u, py - Math.sin(ang - 0.6) * 8 * u);
      c.lineTo(px, py);
      c.lineTo(px - Math.cos(ang + 0.6) * 8 * u, py - Math.sin(ang + 0.6) * 8 * u);
      c.stroke();
    }
    c.restore();
  }

  function drawWhistleRings(c, W, H, u, frame, sig, t) {
    const p = worldToStage(sig.carrier, frame, W, H);
    const fade = clamp((0.95 - t) / 0.22, 0, 1);
    c.save();
    for (let i = 0; i < 3; i++) {
      const ph = ((t * 1.85 + i * 0.33) % 1);
      const rad = (24 + ph * 42) * u;
      c.globalAlpha = (1 - ph) * 0.9 * fade;
      c.strokeStyle = i === 1 ? '#F5F2E8' : '#FFD23F';
      c.lineWidth = (3.4 - ph * 1.6) * u;
      c.beginPath(); c.ellipse(p.x, p.y + 4 * u, rad, rad * 0.82, 0, 0, TAU); c.stroke();
    }
    c.restore();
  }

  function drawRefSignal(c, W, H, time, frame) {
    const sig = state.refSignal;
    if (!sig || frame.mode !== 'resolved') return;
    const t = sig.t;
    if (t > 0.95) return;
    const u = clamp(W / 390, 0.82, 1.4);
    const accent = (sig.kind === 'turnover' || sig.kind === 'whistle') ? '#FFD23F' : '#F5F2E8';
    const anchorWorld = sig.kind === 'whistle' ? sig.carrier : sig.ball;
    const anchor = worldToStage(anchorWorld, frame, W, H);
    let angle = 0;
    if (sig.kind === 'turnover') {
      const b = worldToStage(sig.ball, frame, W, H);
      const tg = worldToStage(sig.target, frame, W, H);
      let dx = tg.x - b.x, dy = tg.y - b.y;
      const d = Math.hypot(dx, dy);
      if (d < 22 * u) { dx = sig.team === 'away' ? -1 : 1; dy = -0.14; }
      angle = Math.atan2(dy, dx);
      drawTurnoverArrow(c, W, H, u, frame, sig, t, accent);
    } else if (sig.kind === 'whistle') {
      drawWhistleRings(c, W, H, u, frame, sig, t);
    }
    drawSignalBadge(c, anchor.x, anchor.y - 94 * u, u, t, sig, accent, angle, W, H);
  }

  // ---------------------------------------------------------------------------
  // Career tier live-feed occlusion. Replay Assist always shows the clean feed.
  // ---------------------------------------------------------------------------
  function drawForegroundDefender(c, x, y, s, alpha, number, tilt = 0) {
    c.save();
    c.translate(x, y);
    c.rotate(tilt);
    c.scale(s, s);
    c.globalAlpha = alpha;
    // Shoulder pads and back silhouette.
    c.fillStyle = '#090C11';
    c.beginPath();
    c.moveTo(-76, 86);
    c.bezierCurveTo(-100, 32, -98, -38, -62, -68);
    c.quadraticCurveTo(-34, -86, 0, -86);
    c.quadraticCurveTo(34, -86, 62, -68);
    c.bezierCurveTo(98, -38, 100, 32, 76, 86);
    c.closePath();
    c.fill();
    // Helmet.
    c.beginPath();
    c.ellipse(0, -132, 51, 57, 0, 0, TAU);
    c.fill();
    // Rim light and collar trim.
    c.lineCap = 'round';
    c.strokeStyle = 'rgba(255,255,255,.11)';
    c.lineWidth = 4;
    c.beginPath();
    c.arc(0, -132, 45, Math.PI * 1.06, Math.PI * 1.72);
    c.stroke();
    c.strokeStyle = 'rgba(255,106,26,.34)';
    c.lineWidth = 5;
    c.beginPath();
    c.moveTo(-60, -65);
    c.quadraticCurveTo(0, -91, 60, -65);
    c.stroke();
    // Jersey number.
    c.fillStyle = 'rgba(255,255,255,.2)';
    c.font = '900 66px "Arial Narrow", Arial, sans-serif';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(number, 0, -18);
    c.restore();
  }

  function drawBroadcastBlock(c, W, H, u, time, alpha) {
    const pw = Math.min(W * 0.82, 322 * u);
    const ph = 62 * u;
    const slide = (1 - easeOutCubic(alpha)) * 24 * u;
    const x = (W - pw) / 2;
    const y = H * 0.36 + slide;
    c.save();
    c.globalAlpha = alpha;
    c.fillStyle = 'rgba(0,0,0,.5)';
    rr(c, x + 3 * u, y + 5 * u, pw, ph, 9 * u); c.fill();
    c.fillStyle = 'rgba(8,10,13,.95)';
    rr(c, x, y, pw, ph, 9 * u); c.fill();
    c.lineWidth = 1.4 * u; c.strokeStyle = 'rgba(255,106,26,.78)'; c.stroke();
    c.fillStyle = '#FF6A1A';
    rr(c, x, y, 5 * u, ph, 2.5 * u); c.fill();
    // Moving scan stripe.
    const scan = ((time * 0.42) % 1) * Math.max(1, pw - 30 * u);
    c.fillStyle = 'rgba(255,255,255,.055)';
    c.fillRect(x + 9 * u + scan, y + 9 * u, 15 * u, ph - 18 * u);
    // Live dot and network line.
    c.fillStyle = '#FF6A1A';
    c.beginPath(); c.arc(x + 21 * u, y + 22 * u, 3.4 * u, 0, TAU); c.fill();
    c.fillStyle = '#FFFFFF';
    c.font = `900 ${Math.max(9, Math.round(10 * u))}px "Arial Narrow", Arial, sans-serif`;
    c.textAlign = 'left'; c.textBaseline = 'middle';
    c.fillText('SUPER BOWL BROADCAST', x + 31 * u, y + 22 * u);
    c.fillStyle = 'rgba(255,255,255,.58)';
    c.font = `700 ${Math.max(7, Math.round(8 * u))}px Arial, sans-serif`;
    c.fillText('LIVE LOOK-IN · SIGNAL DELAY', x + 21 * u, y + 43 * u);
    c.restore();
  }

  function drawLiveOcclusion(c, W, H, time, frame) {
    if (!frame || frame.mode !== 'live' || !frame.sc) return;
    const occ = activeTierConfig().occlusion;
    if (occ !== 'sightline' && occ !== 'broadcast-block') return;
    const u = clamp(W / 390, 0.82, 1.4);
    if (occ === 'sightline') {
      const sway = Math.sin(time * 1.8) * 4 * u;
      const g = c.createLinearGradient(W * 0.56, 0, W, 0);
      g.addColorStop(0, 'rgba(4,6,9,0)');
      g.addColorStop(1, 'rgba(4,6,9,.36)');
      c.fillStyle = g; c.fillRect(W * 0.56, 0, W * 0.44, H);
      drawForegroundDefender(c, W + 22 * u + sway, H + 46 * u, 1.54 * u, 0.95, '24', -0.03);
      return;
    }
    const sway = Math.sin(time * 2.1) * 3 * u;
    drawForegroundDefender(c, -18 * u - sway, H + 52 * u, 1.6 * u, 0.96, '56', 0.035);
    drawForegroundDefender(c, W + 18 * u + sway, H + 55 * u, 1.56 * u, 0.96, '31', -0.03);
    const t = frame.t, keyT = frame.sc.keyTime;
    const aIn = clamp((t - (keyT - 0.92)) / 0.18, 0, 1);
    const aOut = clamp(((keyT + 0.2) - t) / 0.2, 0, 1);
    const gate = easeInOut(Math.min(aIn, aOut));
    if (gate > 0.01) drawBroadcastBlock(c, W, H, u, time, gate);
  }

  function render(time) {
    const W = view.w, H = view.h;
    if (W < 2 || H < 2) return;
    const dpr = view.dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = '#07090B'; ctx.fillRect(0, 0, W, H);

    const frame = buildFrame(time);
    const cam = makeSideCam(frame, W, H);
    frame.cam3d = cam;
    sideCam = cam;
    drawStadium(ctx, W, H, cam);
    drawWorld(ctx, W, H, frame, time);

    drawAtmosphere(ctx, W, H, time, frame);
    if (frame.mode === 'riot') {
      drawRiotScene(ctx, W, H, time);
    } else if (frame.mode !== 'idle' && frame.mode !== 'summary') {
      drawAmbientDebris(ctx, W, H);
    }
    if (frame.mode === 'live') drawLiveOcclusion(ctx, W, H, time, frame);
    if (frame.mode === 'resolved') {
      drawFlagToss(ctx, W, H, time, frame);
      drawRefSignal(ctx, W, H, time, frame);
    }
  }

  // ===========================================================================
  // Boot
  // ===========================================================================
  let lastTs = 0;
  function loop(ts) {
    const now = ts / 1000;
    const dt = lastTs ? Math.min(0.05, Math.max(0, (ts - lastTs) / 1000)) : 0;
    lastTs = ts;
    update(dt);
    render(now);
    requestAnimationFrame(loop);
  }

  window.addEventListener('resize', resizeCanvas);
  if (window.ResizeObserver) {
    try { new ResizeObserver(resizeCanvas).observe(stage); } catch (err) { /* noop */ }
  }
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  window.addEventListener('pointerdown', () => { Sound.init(); Sound.resume(); }, { passive: true });
  const muteBtn = document.getElementById('muteBtn');
  const muteIcon = document.getElementById('muteIcon');
  if (muteBtn) {
    muteBtn.addEventListener('click', () => {
      const muted = Sound.toggleMute();
      muteBtn.setAttribute('aria-pressed', String(muted));
      if (muteIcon) {
        muteIcon.innerHTML = muted
          ? '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><line x1="23" y1="9" x2="17" y2="15"></line><line x1="17" y1="9" x2="23" y2="15"></line>'
          : '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path>';
      }
    });
  }
  const scrubInput = document.getElementById('scrubber');
  if (scrubInput) {
    scrubInput.addEventListener('input', () => Sound.scrubTick());
  }

  resizeCanvas();
  updateScoreUI();
  updateHeatUI();
  updateContextPill();
  updateReplayUI();
  requestAnimationFrame(loop);
})();
