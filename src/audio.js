/**
 * Procedural Web Audio synthesizer for BULWARK.
 * Zero external audio assets; safely no-ops when AudioContext is unavailable.
 */

export function createAudio() {
  let ctx = null;
  let master = null;
  let noiseBuf = null;
  let muted = false;

  // Continuous laser hum nodes
  let laserOscSaw = null;
  let laserOscSine = null;
  let laserOscSub = null;
  let laserSubGain = null;
  let laserFilter = null;
  let laserGain = null;
  let laserActive = false;
  let lastLaserRefundAt = -1;
  let lastBlasterRefundAt = -1;
  let lastSwordBuffAt = -1;
  let lastGlaiveIgniteAt = -1;

  function ensureContext() {
    if (ctx) return ctx;
    if (typeof window === 'undefined') return null;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    try {
      ctx = new AudioCtx();
      master = ctx.createGain();
      master.gain.value = muted ? 0 : 0.72;
      master.connect(ctx.destination);
      noiseBuf = buildNoiseBuffer(ctx, 1.0);
    } catch {
      ctx = null;
      master = null;
    }
    return ctx;
  }

  function buildNoiseBuffer(audioCtx, durationSec) {
    const length = Math.max(1, Math.floor(audioCtx.sampleRate * durationSec));
    const buffer = audioCtx.createBuffer(1, length, audioCtx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }

  function ensureLaserNodes() {
    if (laserGain || !ctx || !master) return;
    laserOscSaw = ctx.createOscillator();
    laserOscSaw.type = 'sawtooth';
    laserOscSaw.frequency.value = 110;

    laserOscSine = ctx.createOscillator();
    laserOscSine.type = 'sine';
    laserOscSine.frequency.value = 220;

    laserOscSub = ctx.createOscillator();
    laserOscSub.type = 'triangle';
    laserOscSub.frequency.value = 55;

    laserFilter = ctx.createBiquadFilter();
    laserFilter.type = 'bandpass';
    laserFilter.frequency.value = 480;
    laserFilter.Q.value = 2.4;

    const overtoneGain = ctx.createGain();
    overtoneGain.gain.value = 0.26;

    laserSubGain = ctx.createGain();
    laserSubGain.gain.value = 0.08;

    laserGain = ctx.createGain();
    laserGain.gain.value = 0;

    laserOscSaw.connect(laserFilter);
    laserFilter.connect(laserGain);
    laserOscSine.connect(overtoneGain);
    overtoneGain.connect(laserGain);
    laserOscSub.connect(laserSubGain);
    laserSubGain.connect(laserGain);
    laserGain.connect(master);

    laserOscSaw.start();
    laserOscSine.start();
    laserOscSub.start();
  }

  function isReady() {
    return Boolean(ctx && master && ctx.state === 'running' && !muted);
  }

  function unlock() {
    const audioCtx = ensureContext();
    if (!audioCtx) return;
    if (audioCtx.state === 'suspended') {
      audioCtx.resume().catch(() => {});
    }
    ensureLaserNodes();
  }

  function setMuted(flag) {
    muted = Boolean(flag);
    if (master && ctx) {
      const now = ctx.currentTime;
      master.gain.cancelScheduledValues(now);
      master.gain.setTargetAtTime(muted ? 0 : 0.72, now, 0.02);
    }
    if (muted) {
      updateLaser(false, 0, 0, 0);
    }
  }

  function isMuted() {
    return muted;
  }

  function updateLaser(firing, chargeRatio = 1, lenRatio = 0, widthRatio = lenRatio) {
    if (!ctx || !laserGain || !laserFilter || !laserOscSaw || !laserOscSine || !laserOscSub || !laserSubGain) return;
    const now = ctx.currentTime;
    const cR = Math.max(0, Math.min(1, chargeRatio));
    const lR = Math.max(0, Math.min(1, lenRatio));
    const wR = Math.max(0, Math.min(1, widthRatio));

    if (firing && !muted && ctx.state === 'running') {
      laserActive = true;
      const baseFreq = 98 + lR * 84 - wR * 16 + (1 - cR) * 18;
      const filtFreq = 360 + (lR * 680 + wR * 780) * (0.55 + 0.45 * cR);
      const filtQ = 2.6 - wR * 0.9;
      laserOscSaw.frequency.setTargetAtTime(baseFreq, now, 0.035);
      laserOscSine.frequency.setTargetAtTime(baseFreq * (2.01 + wR * 0.04), now, 0.035);
      laserOscSub.frequency.setTargetAtTime(baseFreq * 0.5, now, 0.04);
      laserSubGain.gain.setTargetAtTime(0.08 + wR * 0.36, now, 0.04);
      laserFilter.frequency.setTargetAtTime(filtFreq, now, 0.04);
      laserFilter.Q.setTargetAtTime(filtQ, now, 0.04);
      laserGain.gain.setTargetAtTime(0.10 + lR * 0.04 + wR * 0.08, now, 0.03);
    } else if (laserActive || !firing) {
      laserActive = false;
      laserGain.gain.setTargetAtTime(0, now, 0.03);
    }
  }

  function playNoiseBurst({ duration, freqStart, freqEnd, filterType = 'bandpass', q = 1.6, gain = 0.2, delay = 0 }) {
    if (!isReady() || !noiseBuf) return;
    const now = ctx.currentTime + delay;
    const src = ctx.createBufferSource();
    src.buffer = noiseBuf;

    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.setValueAtTime(freqStart, now);
    if (freqEnd !== undefined) {
      filter.frequency.exponentialRampToValueAtTime(Math.max(40, freqEnd), now + duration);
    }
    filter.Q.value = q;

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(gain, now + 0.008);
    env.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    src.connect(filter);
    filter.connect(env);
    env.connect(master);

    src.start(now, Math.random() * 0.45);
    src.stop(now + duration + 0.02);
  }

  function playTone({ type = 'triangle', f0, f1, duration, gain = 0.16, attack = 0.006, delay = 0 }) {
    if (!isReady()) return;
    const now = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(20, f0), now);
    if (f1 !== undefined) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, f1), now + duration);
    }

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(gain, now + attack);
    env.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    osc.connect(env);
    env.connect(master);

    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  function playBrassHorn(notes, duration, gain = 0.14) {
    if (!isReady()) return;
    const now = ctx.currentTime;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(420, now);
    filter.frequency.linearRampToValueAtTime(1180, now + duration * 0.28);
    filter.frequency.exponentialRampToValueAtTime(360, now + duration);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(gain, now + 0.08);
    env.gain.setValueAtTime(gain * 0.85, now + duration * 0.55);
    env.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    filter.connect(env);
    env.connect(master);

    for (let i = 0; i < notes.length; i++) {
      const osc = ctx.createOscillator();
      osc.type = i === 0 ? 'sawtooth' : 'triangle';
      osc.frequency.setValueAtTime(notes[i], now);
      osc.detune.value = i === 1 ? 6 : i === 2 ? -5 : 0;
      osc.connect(filter);
      osc.start(now);
      osc.stop(now + duration + 0.04);
    }
  }

  function playLaserRefund(isMinion = false) {
    if (!isReady()) return;
    const now = ctx.currentTime;
    if (lastLaserRefundAt >= 0 && now - lastLaserRefundAt < 0.12) return;
    lastLaserRefundAt = now;
    const base = isMinion ? 740 : 880;
    playTone({ type: 'sine', f0: base, f1: base * 1.18, duration: 0.11, gain: 0.055, attack: 0.004 });
    playTone({ type: 'sine', f0: base * 1.5, f1: base * 1.75, duration: 0.14, gain: 0.032, attack: 0.005, delay: 0.02 });
  }

  function playBlasterRefund() {
    if (!isReady()) return;
    const now = ctx.currentTime;
    if (lastBlasterRefundAt >= 0 && now - lastBlasterRefundAt < 0.09) return;
    lastBlasterRefundAt = now;
    playTone({ type: 'triangle', f0: 1720, f1: 2280, duration: 0.04, gain: 0.04, attack: 0.002 });
    playNoiseBurst({ duration: 0.024, freqStart: 3600, freqEnd: 1800, filterType: 'bandpass', q: 3.4, gain: 0.026 });
  }

  function playSwordBuff() {
    if (!isReady()) return;
    const now = ctx.currentTime;
    if (lastSwordBuffAt >= 0 && now - lastSwordBuffAt < 0.25) return;
    lastSwordBuffAt = now;
    playTone({ type: 'triangle', f0: 293.66, f1: 587.33, duration: 0.28, gain: 0.18, attack: 0.01 });
    playTone({ type: 'sawtooth', f0: 440, f1: 880, duration: 0.22, gain: 0.075, attack: 0.012, delay: 0.03 });
    playTone({ type: 'sine', f0: 880, f1: 1174.66, duration: 0.24, gain: 0.08, attack: 0.008, delay: 0.06 });
    playNoiseBurst({ duration: 0.2, freqStart: 1200, freqEnd: 3400, filterType: 'bandpass', q: 2.2, gain: 0.13 });
  }

  function playGlaiveIgnite() {
    if (!isReady()) return;
    const now = ctx.currentTime;
    if (lastGlaiveIgniteAt >= 0 && now - lastGlaiveIgniteAt < 0.25) return;
    lastGlaiveIgniteAt = now;
    playNoiseBurst({ duration: 0.26, freqStart: 680, freqEnd: 2400, filterType: 'bandpass', q: 1.4, gain: 0.22 });
    playNoiseBurst({ duration: 0.18, freqStart: 3200, freqEnd: 920, filterType: 'bandpass', q: 2.4, gain: 0.1, delay: 0.05 });
    playTone({ type: 'triangle', f0: 220, f1: 132, duration: 0.22, gain: 0.15, attack: 0.006 });
    playTone({ type: 'sine', f0: 520, f1: 780, duration: 0.14, gain: 0.06, attack: 0.004, delay: 0.04 });
  }

  function handleEvents(events) {
    if (!events || !events.length || !isReady()) return;

    let wallHits = 0;
    let ricochets = 0;
    let swordHits = 0;
    let kills = 0;
    let mortarExplodes = 0;
    let shatters = 0;
    let arcs = 0;
    let glaiveHits = 0;
    let turretShots = 0;
    let despawns = 0;
    let zaps = 0;
    let sizzles = 0;

    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      if (!ev || !ev.type) continue;

      switch (ev.type) {
        case 'player_dash': {
          playNoiseBurst({ duration: 0.14, freqStart: 2600, freqEnd: 520, filterType: 'bandpass', q: 1.9, gain: 0.2 });
          playTone({ type: 'triangle', f0: 360, f1: 110, duration: 0.1, gain: 0.1, attack: 0.003 });
          break;
        }
        case 'laser_repulse': {
          playTone({ type: 'sine', f0: 210, f1: 42, duration: 0.32, gain: 0.26, attack: 0.006 });
          playTone({ type: 'triangle', f0: 520, f1: 115, duration: 0.22, gain: 0.14, attack: 0.004 });
          playNoiseBurst({ duration: 0.24, freqStart: 2200, freqEnd: 260, filterType: 'lowpass', q: 1.8, gain: 0.24 });
          break;
        }
        case 'sword_phase_dash': {
          playNoiseBurst({ duration: 0.22, freqStart: 3200, freqEnd: 620, filterType: 'bandpass', q: 2.8, gain: 0.22 });
          playTone({ type: 'sawtooth', f0: 440, f1: 1180, duration: 0.09, gain: 0.09, attack: 0.004 });
          playTone({ type: 'triangle', f0: 980, f1: 180, duration: 0.18, gain: 0.12, attack: 0.005, delay: 0.05 });
          break;
        }
        case 'sword_buff': {
          playSwordBuff();
          break;
        }
        case 'bolt_ricochet': {
          if (ricochets < 3) {
            ricochets += 1;
            const pitch = 0.88 + Math.random() * 0.28;
            playTone({ type: 'sine', f0: 1580 * pitch, f1: 2480 * pitch, duration: 0.065, gain: 0.07, attack: 0.002 });
            playTone({ type: 'triangle', f0: 920 * pitch, f1: 420 * pitch, duration: 0.045, gain: 0.05, attack: 0.002 });
          }
          break;
        }
        case 'blaster_barrage': {
          for (let v = 0; v < 2; v++) {
            playTone({ type: 'triangle', f0: 760 - v * 90, f1: 135, duration: 0.075, gain: 0.13, attack: 0.002, delay: v * 0.035 });
          }
          playNoiseBurst({ duration: 0.08, freqStart: 2400, freqEnd: 620, filterType: 'bandpass', q: 2.0, gain: 0.12 });
          break;
        }
        case 'player_mortar_fire': {
          playTone({ type: 'sine', f0: 165, f1: 68, duration: 0.17, gain: 0.22, attack: 0.008 });
          playNoiseBurst({ duration: 0.12, freqStart: 680, freqEnd: 180, filterType: 'lowpass', q: 1.8, gain: 0.14 });
          break;
        }
        case 'player_mortar_explode': {
          if (mortarExplodes < 2) {
            mortarExplodes += 1;
            playTone({ type: 'sawtooth', f0: 124, f1: 32, duration: 0.32, gain: 0.22, attack: 0.004 });
            playTone({ type: 'sine', f0: 88, f1: 28, duration: 0.36, gain: 0.24, attack: 0.004 });
            playNoiseBurst({ duration: 0.28, freqStart: 1200, freqEnd: 140, filterType: 'lowpass', q: 0.9, gain: 0.26 });
          }
          break;
        }
        case 'tesla_arc': {
          if (arcs < 2) {
            arcs += 1;
            const pitch = 0.9 + Math.random() * 0.22;
            playNoiseBurst({ duration: 0.08, freqStart: 3600 * pitch, freqEnd: 920, filterType: 'bandpass', q: 3.2, gain: 0.15 });
            playTone({ type: 'sawtooth', f0: 880 * pitch, f1: 180 * pitch, duration: 0.07, gain: 0.08, attack: 0.002 });
          }
          break;
        }
        case 'tesla_storm': {
          playNoiseBurst({ duration: 0.2, freqStart: 4200, freqEnd: 260, filterType: 'lowpass', q: 1.4, gain: 0.25 });
          playTone({ type: 'sawtooth', f0: 1280, f1: 68, duration: 0.18, gain: 0.18, attack: 0.002 });
          break;
        }
        case 'cryo_freeze': {
          playTone({ type: 'sine', f0: 1320, f1: 1760, duration: 0.1, gain: 0.09, attack: 0.003 });
          playNoiseBurst({ duration: 0.07, freqStart: 4200, freqEnd: 1900, filterType: 'highpass', q: 1.5, gain: 0.07 });
          break;
        }
        case 'cryo_shatter': {
          if (shatters < 2) {
            shatters += 1;
            playTone({ type: 'sine', f0: 1960, f1: 1480, duration: 0.08, gain: 0.1, delay: 0 });
            playTone({ type: 'sine', f0: 2540, f1: 1820, duration: 0.07, gain: 0.08, delay: 0.025 });
            playTone({ type: 'sine', f0: 1620, f1: 980, duration: 0.1, gain: 0.08, delay: 0.05 });
            playNoiseBurst({ duration: 0.12, freqStart: 4800, freqEnd: 1200, filterType: 'highpass', q: 1.2, gain: 0.12 });
          }
          break;
        }
        case 'cryo_snap': {
          playNoiseBurst({ duration: 0.22, freqStart: 4400, freqEnd: 620, filterType: 'bandpass', q: 2.1, gain: 0.2 });
          playTone({ type: 'sine', f0: 1568, f1: 620, duration: 0.18, gain: 0.14, attack: 0.003 });
          playTone({ type: 'triangle', f0: 2093, f1: 1046, duration: 0.16, gain: 0.1, delay: 0.02 });
          break;
        }
        case 'mine_toss': {
          playTone({ type: 'triangle', f0: 320, f1: 140, duration: 0.09, gain: 0.12, attack: 0.003 });
          playNoiseBurst({ duration: 0.06, freqStart: 1400, freqEnd: 460, filterType: 'bandpass', q: 2.0, gain: 0.09 });
          break;
        }
        case 'mine_explode': {
          playTone({ type: 'sawtooth', f0: 138, f1: 30, duration: 0.28, gain: 0.23, attack: 0.003 });
          playNoiseBurst({ duration: 0.24, freqStart: 1450, freqEnd: 160, filterType: 'lowpass', q: 1.0, gain: 0.25 });
          break;
        }
        case 'turret_deploy': {
          playNoiseBurst({ duration: 0.06, freqStart: 1200, freqEnd: 460, filterType: 'bandpass', q: 2.2, gain: 0.15 });
          playTone({ type: 'square', f0: 210, f1: 165, duration: 0.08, gain: 0.1, attack: 0.003 });
          playTone({ type: 'triangle', f0: 520, f1: 780, duration: 0.11, gain: 0.1, delay: 0.06 });
          break;
        }
        case 'turret_fire': {
          if (turretShots < 2) {
            turretShots += 1;
            const pitch = 0.94 + Math.random() * 0.14;
            playTone({ type: 'triangle', f0: 540 * pitch, f1: 190, duration: 0.05, gain: 0.075, attack: 0.002 });
          }
          break;
        }
        case 'turret_scrap': {
          playTone({ type: 'sawtooth', f0: 145, f1: 38, duration: 0.24, gain: 0.2 });
          playNoiseBurst({ duration: 0.2, freqStart: 1400, freqEnd: 220, filterType: 'lowpass', q: 1.1, gain: 0.22 });
          break;
        }
        case 'glaive_throw': {
          playNoiseBurst({ duration: 0.14, freqStart: 2800, freqEnd: 880, filterType: 'bandpass', q: 3.0, gain: 0.16 });
          playTone({ type: 'triangle', f0: 620, f1: 360, duration: 0.12, gain: 0.09, attack: 0.003 });
          break;
        }
        case 'glaive_recall': {
          playNoiseBurst({ duration: 0.12, freqStart: 920, freqEnd: 2900, filterType: 'bandpass', q: 2.8, gain: 0.14 });
          playTone({ type: 'sine', f0: 420, f1: 920, duration: 0.1, gain: 0.08, attack: 0.003 });
          break;
        }
        case 'glaive_ignite': {
          playGlaiveIgnite();
          break;
        }
        case 'glaive_storm': {
          playNoiseBurst({ duration: 0.24, freqStart: 2600, freqEnd: 940, filterType: 'bandpass', q: 2.4, gain: 0.2 });
          playTone({ type: 'sawtooth', f0: 320, f1: 680, duration: 0.18, gain: 0.11, attack: 0.005 });
          break;
        }
        case 'glaive_parry': {
          playTone({ type: 'sine', f0: 1920, f1: 2760, duration: 0.075, gain: 0.09, attack: 0.002 });
          break;
        }
        case 'glaive_hit': {
          if (glaiveHits < 2) {
            glaiveHits += 1;
            playNoiseBurst({ duration: 0.06, freqStart: 2200, freqEnd: 640, filterType: 'bandpass', q: 2.2, gain: 0.12 });
            playTone({ type: 'triangle', f0: 780, f1: 340, duration: 0.05, gain: 0.06, attack: 0.002 });
          }
          break;
        }
        case 'sword_swing': {
          const shift = ev.dir < 0 ? 1.12 : 0.94;
          playNoiseBurst({ duration: 0.16, freqStart: 2200 * shift, freqEnd: 460 * shift, filterType: 'bandpass', q: 2.2, gain: 0.18 });
          playTone({ type: 'triangle', f0: 260 * shift, f1: 95 * shift, duration: 0.11, gain: 0.08 });
          break;
        }
        case 'sword_hit': {
          if (swordHits < 2) {
            swordHits += 1;
            playNoiseBurst({ duration: 0.09, freqStart: 1350, freqEnd: 220, filterType: 'lowpass', q: 1.0, gain: 0.24 });
            playTone({ type: 'sawtooth', f0: 165, f1: 52, duration: 0.12, gain: 0.16 });
            playTone({ type: 'sine', f0: 980, f1: 620, duration: 0.08, gain: 0.07 });
          }
          break;
        }
        case 'blaster_fire': {
          const jitter = 0.94 + Math.random() * 0.12;
          playTone({ type: 'triangle', f0: 660 * jitter, f1: 118, duration: 0.095, gain: 0.16, attack: 0.003 });
          playTone({ type: 'square', f0: 280 * jitter, f1: 82, duration: 0.06, gain: 0.06, attack: 0.002 });
          break;
        }
        case 'blaster_reload_start': {
          playNoiseBurst({ duration: 0.045, freqStart: 2400, freqEnd: 920, filterType: 'bandpass', q: 2.8, gain: 0.14, delay: 0 });
          playTone({ type: 'triangle', f0: 410, f1: 190, duration: 0.075, gain: 0.09, attack: 0.002, delay: 0.04 });
          playNoiseBurst({ duration: 0.05, freqStart: 1500, freqEnd: 540, filterType: 'bandpass', q: 2.2, gain: 0.1, delay: 0.09 });
          break;
        }
        case 'blaster_reload_done': {
          playNoiseBurst({ duration: 0.04, freqStart: 1850, freqEnd: 680, filterType: 'bandpass', q: 2.6, gain: 0.16, delay: 0 });
          playTone({ type: 'square', f0: 220, f1: 420, duration: 0.045, gain: 0.09, attack: 0.002, delay: 0.035 });
          playTone({ type: 'sine', f0: 820, f1: 1080, duration: 0.065, gain: 0.08, attack: 0.002, delay: 0.055 });
          break;
        }
        case 'mortar_fire': {
          playTone({ type: 'sine', f0: 145, f1: 58, duration: 0.19, gain: 0.22, attack: 0.01 });
          playNoiseBurst({ duration: 0.14, freqStart: 560, freqEnd: 160, filterType: 'lowpass', q: 1.8, gain: 0.13 });
          break;
        }
        case 'mortar_explode': {
          if (mortarExplodes < 2) {
            mortarExplodes += 1;
            playTone({ type: 'sawtooth', f0: 108, f1: 28, duration: 0.42, gain: 0.24, attack: 0.005 });
            playTone({ type: 'sine', f0: 76, f1: 26, duration: 0.48, gain: 0.26, attack: 0.004 });
            playNoiseBurst({ duration: 0.36, freqStart: 980, freqEnd: 110, filterType: 'lowpass', q: 0.9, gain: 0.28 });
            playNoiseBurst({ duration: 0.22, freqStart: 2200, freqEnd: 640, filterType: 'bandpass', q: 1.6, gain: 0.11, delay: 0.04 });
          }
          break;
        }
        case 'spitter_fire': {
          playTone({ type: 'sine', f0: 260, f1: 130, duration: 0.11, gain: 0.09 });
          playNoiseBurst({ duration: 0.06, freqStart: 700, freqEnd: 260, filterType: 'bandpass', q: 2.0, gain: 0.07 });
          break;
        }
        case 'wall_hit': {
          if (wallHits < 2) {
            wallHits += 1;
            const pitch = 0.88 + Math.random() * 0.26;
            playNoiseBurst({ duration: 0.065, freqStart: 1900 * pitch, freqEnd: 380, filterType: 'bandpass', q: 1.5, gain: ev.kind === 'slag' ? 0.11 : 0.14 });
            playTone({ type: 'triangle', f0: 320 * pitch, f1: 95, duration: 0.05, gain: 0.07 });
          }
          break;
        }
        case 'enemy_kill': {
          if (kills < 3) {
            kills += 1;
            const isBrute = ev.enemyType === 'brute' || ev.enemyType === 'mortar';
            playTone({ type: 'sawtooth', f0: isBrute ? 120 : 195, f1: isBrute ? 38 : 58, duration: isBrute ? 0.24 : 0.13, gain: isBrute ? 0.18 : 0.12 });
            playNoiseBurst({ duration: isBrute ? 0.18 : 0.09, freqStart: 920, freqEnd: 180, filterType: 'lowpass', q: 1.2, gain: isBrute ? 0.18 : 0.12 });
          }
          break;
        }
        case 'laser_empty': {
          playTone({ type: 'sine', f0: 520, f1: 390, duration: 0.09, gain: 0.11, delay: 0 });
          playTone({ type: 'sine', f0: 370, f1: 240, duration: 0.12, gain: 0.11, delay: 0.1 });
          break;
        }
        case 'laser_ready': {
          playTone({ type: 'triangle', f0: 440, f1: 680, duration: 0.09, gain: 0.08 });
          break;
        }
        case 'player_hurt': {
          playTone({ type: 'sawtooth', f0: 140, f1: 42, duration: 0.2, gain: 0.22 });
          playNoiseBurst({ duration: 0.14, freqStart: 640, freqEnd: 120, filterType: 'lowpass', q: 1.0, gain: 0.22 });
          break;
        }
        case 'wave_start': {
          playBrassHorn([110, 165], 0.95, 0.14);
          break;
        }
        case 'wave_clear': {
          playBrassHorn([146.83, 220, 293.66], 1.1, 0.13);
          break;
        }
        case 'game_over': {
          playBrassHorn([98, 116.54], 1.25, 0.16);
          playTone({ type: 'sine', f0: 82, f1: 36, duration: 0.85, gain: 0.2 });
          break;
        }
        case 'spawner_spawn': {
          // Organic-metallic hatch pulse
          playTone({ type: 'sine', f0: 155, f1: 350, duration: 0.13, gain: 0.12, attack: 0.008 });
          playNoiseBurst({ duration: 0.09, freqStart: 980, freqEnd: 340, filterType: 'bandpass', q: 2.2, gain: 0.11, delay: 0.02 });
          break;
        }
        case 'spawner_die': {
          // Heavy hive rupture boom
          playTone({ type: 'sawtooth', f0: 135, f1: 30, duration: 0.42, gain: 0.25, attack: 0.005 });
          playTone({ type: 'sine', f0: 88, f1: 24, duration: 0.48, gain: 0.26, attack: 0.004 });
          playNoiseBurst({ duration: 0.34, freqStart: 1200, freqEnd: 120, filterType: 'lowpass', q: 1.0, gain: 0.27 });
          break;
        }
        case 'minion_despawn': {
          if (despawns < 3) {
            despawns += 1;
            const pitch = 0.9 + Math.random() * 0.26;
            const delay = despawns * 0.025;
            playTone({ type: 'triangle', f0: 640 * pitch, f1: 180 * pitch, duration: 0.08, gain: 0.11, attack: 0.002, delay });
            playNoiseBurst({ duration: 0.06, freqStart: 2200 * pitch, freqEnd: 620, filterType: 'bandpass', q: 2.0, gain: 0.08, delay });
          }
          break;
        }
        case 'tesla_zap': {
          if (zaps < 2) {
            zaps += 1;
            const pitch = 0.92 + Math.random() * 0.24;
            playTone({ type: 'square', f0: 680 * pitch, f1: 210 * pitch, duration: 0.055, gain: 0.075, attack: 0.002 });
            playNoiseBurst({ duration: 0.05, freqStart: 3200 * pitch, freqEnd: 1100, filterType: 'bandpass', q: 3.0, gain: 0.08 });
          }
          break;
        }
        case 'fire_sizzle': {
          if (sizzles < 2) {
            sizzles += 1;
            playNoiseBurst({ duration: 0.09, freqStart: 2800, freqEnd: 920, filterType: 'bandpass', q: 1.8, gain: 0.065 });
          }
          break;
        }
        case 'laser_refund': {
          playLaserRefund(Boolean(ev.isMinion));
          break;
        }
        case 'blaster_refund': {
          playBlasterRefund();
          break;
        }
        default:
          break;
      }
    }
  }

  function stopAll() {
    updateLaser(false, 0, 0, 0);
  }

  return {
    unlock,
    setMuted,
    isMuted,
    updateLaser,
    playLaserRefund,
    playBlasterRefund,
    playSwordBuff,
    playGlaiveIgnite,
    handleEvents,
    stopAll,
  };
}
