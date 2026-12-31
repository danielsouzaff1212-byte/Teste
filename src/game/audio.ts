// Realistic Procedural Web Audio API Rally Engine Synthesizer
// Built around a custom PeriodicWave boxer/inline-4 combustion model (zero sawtooth "bee" buzz),
// sub-bass cylinder pulse, soft-clipped muffler resonance, filtered air turbo spool,
// blow-off flutter ("sutututu"), exhaust lift-off crackles, and pink-noise surface audio.

export type AudioSurface = 'packed' | 'ice' | 'deep_snow' | 'water';

function createSoftClipCurve(drive = 2.4): Float32Array<ArrayBuffer> {
  const samples = 512;
  const buf = new ArrayBuffer(samples * 4);
  const curve = new Float32Array(buf);
  const norm = Math.tanh(drive);
  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / (samples - 1) - 1;
    // Slight asymmetry gives realistic exhaust even-harmonic warmth
    curve[i] = Math.tanh(x * drive + 0.14 * x * x) / norm;
  }
  return curve;
}

/** Smooth warm pink noise buffer (Voss-McCartney inspired 7-tap filter) */
function createPinkNoiseBuffer(ctx: AudioContext, seconds = 2.5): AudioBuffer {
  const length = Math.floor(ctx.sampleRate * seconds);
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  for (let i = 0; i < length; i++) {
    const white = Math.random() * 2 - 1;
    b0 = 0.99886 * b0 + white * 0.0555179;
    b1 = 0.99332 * b1 + white * 0.0750759;
    b2 = 0.96900 * b2 + white * 0.1538520;
    b3 = 0.86650 * b3 + white * 0.3104856;
    b4 = 0.55000 * b4 + white * 0.5329522;
    b5 = -0.7616 * b5 - white * 0.0168980;
    data[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.095;
    b6 = white * 0.115926;
  }
  return buffer;
}

/** Deep, throaty 4-cylinder rally exhaust PeriodicWave (rich low harmonics, smooth roll-off) */
function createRallyExhaustWave(ctx: AudioContext): PeriodicWave {
  const real = new Float32Array(12);
  const imag = new Float32Array(12);
  // Harmonic profile modeled after an unequal-length header WRC exhaust pulse
  imag[1] = 1.00; // Fundamental combustion pulse
  imag[2] = 0.68; // Warm octave chestiness
  imag[3] = 0.42; // Growl
  imag[4] = 0.24; // Punch
  imag[5] = 0.13; // Grit
  imag[6] = 0.08;
  imag[7] = 0.045;
  imag[8] = 0.025;
  imag[9] = 0.014;
  real[2] = 0.18;
  real[3] = -0.10;
  return ctx.createPeriodicWave(real, imag, { disableNormalization: false });
}

export class RallyAudio {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private pinkBuffer: AudioBuffer | null = null;
  private whiteBuffer: AudioBuffer | null = null;

  // Multi-layer rally engine
  private subOsc: OscillatorNode | null = null;
  private subGain: GainNode | null = null;
  private cylOsc1: OscillatorNode | null = null;
  private cylOsc2: OscillatorNode | null = null;
  private cylOsc3: OscillatorNode | null = null;
  private cylMixGain: GainNode | null = null;
  private camLfo: OscillatorNode | null = null;
  private camLfoGain: GainNode | null = null;
  private shaper: WaveShaperNode | null = null;
  private mufflerEQ: BiquadFilterNode | null = null;
  private exhaustLP: BiquadFilterNode | null = null;
  private intakeBP: BiquadFilterNode | null = null;
  private intakeGain: GainNode | null = null;
  private engineGain: GainNode | null = null;
  private shiftCutGain: GainNode | null = null;

  // Subtle rally straight-cut gearbox whine
  private gearOsc: OscillatorNode | null = null;
  private gearGain: GainNode | null = null;

  // Realistic filtered-air turbo spool
  private turboFilter: BiquadFilterNode | null = null;
  private turboGain: GainNode | null = null;
  private turboWhistle: OscillatorNode | null = null;
  private turboWhistleGain: GainNode | null = null;

  // Surface-aware rolling/drift/water audio
  private tireFilter: BiquadFilterNode | null = null;
  private tireGain: GainNode | null = null;
  private waterFilter: BiquadFilterNode | null = null;
  private waterGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private windGain: GainNode | null = null;

  private muted = false;
  private initialized = false;
  private lastGear = 1;
  private prevThrottle = 0;
  private prevBoost = false;
  private popCooldown = 0;
  private smoothRpm = 0.15;
  private lastUpdateTime = 0;
  private boostSpool = 0;

  public unlock(): void {
    if (this.initialized) {
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      return;
    }
    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      this.ctx = ctx;

      // Broadcast glue compressor prevents clipping & makes exhaust pops feel punchy
      this.compressor = ctx.createDynamicsCompressor();
      this.compressor.threshold.value = -14;
      this.compressor.knee.value = 18;
      this.compressor.ratio.value = 4;
      this.compressor.attack.value = 0.004;
      this.compressor.release.value = 0.12;

      this.masterGain = ctx.createGain();
      this.masterGain.gain.value = this.muted ? 0 : 0.48;
      this.masterGain.connect(this.compressor);
      this.compressor.connect(ctx.destination);

      // Noise buffers
      this.pinkBuffer = createPinkNoiseBuffer(ctx, 2.5);
      const wLen = Math.floor(ctx.sampleRate * 1.5);
      this.whiteBuffer = ctx.createBuffer(1, wLen, ctx.sampleRate);
      const wData = this.whiteBuffer.getChannelData(0);
      for (let i = 0; i < wLen; i++) wData[i] = Math.random() * 2 - 1;

      // --- Engine Core: Sub-bass piston thump + Custom PeriodicWave Boxer/I4 growl ---
      const exhaustWave = createRallyExhaustWave(ctx);

      this.engineGain = ctx.createGain();
      this.engineGain.gain.value = 0;

      this.shiftCutGain = ctx.createGain();
      this.shiftCutGain.gain.value = 1.0;

      this.cylMixGain = ctx.createGain();
      this.cylMixGain.gain.value = 0.65;

      // Three layered oscillators for authentic boxer/rally thickness (no thin single sawtooth!)
      this.cylOsc1 = ctx.createOscillator();
      this.cylOsc1.setPeriodicWave(exhaustWave);
      this.cylOsc1.frequency.value = 42;

      this.cylOsc2 = ctx.createOscillator();
      this.cylOsc2.setPeriodicWave(exhaustWave);
      this.cylOsc2.frequency.value = 42.3; // Subtle detuned thickness

      const osc3Gain = ctx.createGain();
      osc3Gain.gain.value = 0.28; // Unequal-length header 1.5x rumble (boxer burble!)
      this.cylOsc3 = ctx.createOscillator();
      this.cylOsc3.type = 'triangle';
      this.cylOsc3.frequency.value = 63;

      // Deep chesty sub-bass piston fundamental (0.5x firing frequency)
      this.subOsc = ctx.createOscillator();
      this.subOsc.type = 'sine';
      this.subOsc.frequency.value = 28;
      this.subGain = ctx.createGain();
      this.subGain.gain.value = 0.58;

      // Subtle lumpy camshaft firing pulse modulation
      this.camLfo = ctx.createOscillator();
      this.camLfo.type = 'sine';
      this.camLfo.frequency.value = 16;
      this.camLfoGain = ctx.createGain();
      this.camLfoGain.gain.value = 0.14;
      this.camLfo.connect(this.camLfoGain);
      this.camLfoGain.connect(this.cylMixGain.gain);

      // Soft-clipping analog exhaust warmth
      this.shaper = ctx.createWaveShaper();
      this.shaper.curve = createSoftClipCurve(2.2);
      this.shaper.oversample = '2x';

      // Resonant hollow rally exhaust pipe body (~165 Hz boost)
      this.mufflerEQ = ctx.createBiquadFilter();
      this.mufflerEQ.type = 'peaking';
      this.mufflerEQ.frequency.value = 165;
      this.mufflerEQ.Q.value = 1.65;
      this.mufflerEQ.gain.value = 7.5;

      // Warm lowpass smoothing — completely eliminates harsh "bee" upper harmonics!
      this.exhaustLP = ctx.createBiquadFilter();
      this.exhaustLP.type = 'lowpass';
      this.exhaustLP.frequency.value = 340;
      this.exhaustLP.Q.value = 0.95;

      // Intake induction snarl layer (opens smoothly under heavy throttle)
      const intakeNoise = ctx.createBufferSource();
      intakeNoise.buffer = this.pinkBuffer;
      intakeNoise.loop = true;
      this.intakeBP = ctx.createBiquadFilter();
      this.intakeBP.type = 'bandpass';
      this.intakeBP.frequency.value = 420;
      this.intakeBP.Q.value = 1.4;
      this.intakeGain = ctx.createGain();
      this.intakeGain.gain.value = 0;
      intakeNoise.connect(this.intakeBP);
      this.intakeBP.connect(this.intakeGain);
      this.intakeGain.connect(this.shiftCutGain);

      // Wire engine graph
      this.cylOsc1.connect(this.cylMixGain);
      this.cylOsc2.connect(this.cylMixGain);
      this.cylOsc3.connect(osc3Gain);
      osc3Gain.connect(this.cylMixGain);
      this.cylMixGain.connect(this.shaper);
      this.shaper.connect(this.mufflerEQ);
      this.mufflerEQ.connect(this.exhaustLP);
      this.exhaustLP.connect(this.shiftCutGain);

      this.subOsc.connect(this.subGain);
      this.subGain.connect(this.shiftCutGain);

      this.shiftCutGain.connect(this.engineGain);
      this.engineGain.connect(this.masterGain);

      // --- Subtle straight-cut rally gearbox whine ---
      this.gearOsc = ctx.createOscillator();
      this.gearOsc.type = 'triangle';
      this.gearOsc.frequency.value = 420;
      const gearLP = ctx.createBiquadFilter();
      gearLP.type = 'bandpass';
      gearLP.frequency.value = 780;
      gearLP.Q.value = 2.0;
      this.gearGain = ctx.createGain();
      this.gearGain.gain.value = 0;
      this.gearOsc.connect(gearLP);
      gearLP.connect(this.gearGain);
      this.gearGain.connect(this.masterGain);

      // --- Realistic Turbocharger Air Spool (filtered air rush + very subtle turbine whine) ---
      const turboNoise = ctx.createBufferSource();
      turboNoise.buffer = this.pinkBuffer;
      turboNoise.loop = true;
      this.turboFilter = ctx.createBiquadFilter();
      this.turboFilter.type = 'bandpass';
      this.turboFilter.frequency.value = 1800;
      this.turboFilter.Q.value = 5.5;
      this.turboGain = ctx.createGain();
      this.turboGain.gain.value = 0;
      turboNoise.connect(this.turboFilter);
      this.turboFilter.connect(this.turboGain);
      this.turboGain.connect(this.masterGain);

      this.turboWhistle = ctx.createOscillator();
      this.turboWhistle.type = 'sine';
      this.turboWhistle.frequency.value = 1900;
      this.turboWhistleGain = ctx.createGain();
      this.turboWhistleGain.gain.value = 0;
      this.turboWhistle.connect(this.turboWhistleGain);
      this.turboWhistleGain.connect(this.masterGain);

      // --- Surface-aware pink-noise tire/gravel/snow scrub ---
      const tireNoise = ctx.createBufferSource();
      tireNoise.buffer = this.pinkBuffer;
      tireNoise.loop = true;
      this.tireFilter = ctx.createBiquadFilter();
      this.tireFilter.type = 'bandpass';
      this.tireFilter.frequency.value = 720;
      this.tireFilter.Q.value = 0.85;
      this.tireGain = ctx.createGain();
      this.tireGain.gain.value = 0;
      tireNoise.connect(this.tireFilter);
      this.tireFilter.connect(this.tireGain);
      this.tireGain.connect(this.masterGain);

      // --- Water splash layer for unfrozen river crossings ---
      const waterNoise = ctx.createBufferSource();
      waterNoise.buffer = this.pinkBuffer;
      waterNoise.loop = true;
      this.waterFilter = ctx.createBiquadFilter();
      this.waterFilter.type = 'bandpass';
      this.waterFilter.frequency.value = 1150;
      this.waterFilter.Q.value = 0.7;
      this.waterGain = ctx.createGain();
      this.waterGain.gain.value = 0;
      waterNoise.connect(this.waterFilter);
      this.waterFilter.connect(this.waterGain);
      this.waterGain.connect(this.masterGain);

      // --- Smooth alpine wind rush ---
      const windNoise = ctx.createBufferSource();
      windNoise.buffer = this.pinkBuffer;
      windNoise.loop = true;
      this.windFilter = ctx.createBiquadFilter();
      this.windFilter.type = 'lowpass';
      this.windFilter.frequency.value = 210;
      this.windGain = ctx.createGain();
      this.windGain.gain.value = 0.05;
      windNoise.connect(this.windFilter);
      this.windFilter.connect(this.windGain);
      this.windGain.connect(this.masterGain);

      this.cylOsc1.start();
      this.cylOsc2.start();
      this.cylOsc3.start();
      this.subOsc.start();
      this.camLfo.start();
      this.gearOsc.start();
      this.turboWhistle.start();
      intakeNoise.start();
      turboNoise.start();
      tireNoise.start();
      waterNoise.start();
      windNoise.start();

      this.lastUpdateTime = ctx.currentTime;
      this.initialized = true;
    } catch {
      // Audio unavailable
    }
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(muted ? 0 : 0.48, this.ctx.currentTime, 0.04);
    }
  }

  public update(
    rpm: number,
    speedNorm: number,
    driftIntensity: number,
    gear: number,
    throttle: number,
    boosting: boolean,
    isRacing: boolean,
    surface: AudioSurface = 'packed',
    isSummer = false
  ): void {
    if (
      !this.initialized ||
      !this.ctx ||
      !this.cylOsc1 ||
      !this.cylOsc2 ||
      !this.cylOsc3 ||
      !this.subOsc ||
      !this.exhaustLP ||
      !this.engineGain
    ) {
      return;
    }

    const now = this.ctx.currentTime;
    const dt = Math.min(0.1, Math.max(0.001, now - this.lastUpdateTime));
    this.lastUpdateTime = now;

    // Smooth RPM glide so pitch transitions feel heavy & mechanical (zero jitter)
    const targetRpm = Math.max(0.05, Math.min(1.05, rpm + (boosting ? 0.08 : 0)));
    this.smoothRpm += (targetRpm - this.smoothRpm) * Math.min(1, dt * 11);

    // Real 4-cylinder firing frequency: ~36 Hz lumpy idle -> ~162 Hz redline (deep & throaty!)
    const fFire = 36 + this.smoothRpm * 124;
    this.cylOsc1.frequency.setTargetAtTime(fFire, now, 0.032);
    this.cylOsc2.frequency.setTargetAtTime(fFire * 1.008, now, 0.032);
    this.cylOsc3.frequency.setTargetAtTime(fFire * 1.5, now, 0.032); // Boxer 3rd-order burble
    this.subOsc.frequency.setTargetAtTime(Math.max(24, fFire * 0.5), now, 0.035);
    this.camLfo?.frequency.setTargetAtTime(Math.max(6, fFire * 0.24), now, 0.05);

    // Engine volume & warm tonal opening with throttle load
    const load = Math.max(0.15, throttle);
    const targetEngineGain = isRacing ? 0.19 + throttle * 0.20 + (boosting ? 0.08 : 0) : 0.0;
    this.engineGain.gain.setTargetAtTime(targetEngineGain, now, 0.05);
    this.subGain?.gain.setTargetAtTime(0.55 - this.smoothRpm * 0.12 + throttle * 0.14, now, 0.06);
    this.camLfoGain?.gain.setTargetAtTime(Math.max(0.03, 0.16 * (1 - this.smoothRpm * 0.72)), now, 0.06);

    // Smooth exhaust lowpass — warm throaty roar, never shrill or buzzy
    const cutoff = 185 + this.smoothRpm * 390 + throttle * 270 + (boosting ? 140 : 0);
    this.exhaustLP.frequency.setTargetAtTime(cutoff, now, 0.045);
    this.mufflerEQ?.frequency.setTargetAtTime(135 + this.smoothRpm * 95, now, 0.06);
    this.mufflerEQ?.gain.setTargetAtTime(6.0 + load * 3.5, now, 0.06);

    // Intake induction roar (air sucking into turbo/filter box on gas!)
    if (this.intakeBP && this.intakeGain) {
      this.intakeBP.frequency.setTargetAtTime(280 + this.smoothRpm * 520 + throttle * 220, now, 0.05);
      this.intakeGain.gain.setTargetAtTime(
        isRacing ? (0.04 + this.smoothRpm * 0.14) * throttle + (boosting ? 0.06 : 0) : 0,
        now,
        0.05
      );
    }

    // Subtle straight-cut rally transmission whine (authentic cabin detail)
    if (this.gearOsc && this.gearGain) {
      this.gearOsc.frequency.setTargetAtTime(340 + speedNorm * 720, now, 0.06);
      this.gearGain.gain.setTargetAtTime(
        isRacing && speedNorm > 0.12 ? 0.008 + speedNorm * 0.022 : 0,
        now,
        0.08
      );
    }

    // Turbo spool pressure builds under throttle/RPM and releases on lift-off!
    const spoolTarget = isRacing ? Math.max(0, (this.smoothRpm - 0.30) * throttle + (boosting ? 0.55 : 0)) : 0;
    this.boostSpool += (Math.min(1, spoolTarget) - this.boostSpool) * Math.min(1, dt * (spoolTarget > this.boostSpool ? 2.4 : 4.5));

    if (this.turboFilter && this.turboGain && this.turboWhistle && this.turboWhistleGain) {
      const turboFreq = 1350 + this.boostSpool * 2100 + (boosting ? 600 : 0);
      this.turboFilter.frequency.setTargetAtTime(turboFreq, now, 0.06);
      this.turboGain.gain.setTargetAtTime(isRacing ? this.boostSpool * 0.085 : 0, now, 0.06);
      // Very delicate whistle harmonic tucked underneath the rushing air
      this.turboWhistle.frequency.setTargetAtTime(1250 + this.boostSpool * 1850, now, 0.06);
      this.turboWhistleGain.gain.setTargetAtTime(isRacing ? Math.max(0, this.boostSpool - 0.25) * 0.011 : 0, now, 0.08);
    }

    // Surface-aware rolling & drift noise
    if (this.tireFilter && this.tireGain) {
      const isWater = surface === 'water';
      let f = 680 + speedNorm * 520;
      let q = 0.85;
      let gainScale = 0.32;
      if (surface === 'ice') {
        f = 1120 + speedNorm * 680;
        q = 1.6;
        gainScale = 0.24;
      } else if (surface === 'deep_snow') {
        f = isSummer ? 520 + speedNorm * 420 : 410 + speedNorm * 290;
        q = 0.7;
        gainScale = isSummer ? 0.28 : 0.36;
      } else if (isSummer) {
        // Warm gravel rally road crunch
        f = 560 + speedNorm * 540;
        q = 0.75;
        gainScale = 0.34;
      }
      const tireLevel = isRacing && !isWater
        ? Math.min(0.42, (driftIntensity * gainScale + speedNorm * 0.11) * (0.35 + speedNorm * 0.75))
        : 0;
      this.tireFilter.frequency.setTargetAtTime(f, now, 0.06);
      this.tireFilter.Q.setTargetAtTime(q, now, 0.08);
      this.tireGain.gain.setTargetAtTime(tireLevel, now, 0.05);
    }

    // Realistic flowing water splash rush when splashing across the summer river
    if (this.waterFilter && this.waterGain) {
      const inWater = isRacing && surface === 'water' && speedNorm > 0.05;
      this.waterFilter.frequency.setTargetAtTime(860 + speedNorm * 980, now, 0.05);
      this.waterGain.gain.setTargetAtTime(
        inWater ? Math.min(0.55, 0.18 + speedNorm * 0.42 + driftIntensity * 0.18) : 0,
        now,
        0.04
      );
    }

    // Smooth low wind rush
    if (this.windFilter && this.windGain) {
      this.windFilter.frequency.setTargetAtTime(175 + speedNorm * 280, now, 0.12);
      this.windGain.gain.setTargetAtTime(isRacing ? 0.04 + speedNorm * 0.18 : 0.045, now, 0.12);
    }

    // Upshift torque cut + crisp exhaust bang + turbo flutter ("sutututu!")
    if (isRacing && gear > this.lastGear && gear > 1 && speedNorm > 0.18) {
      this.triggerShiftCut();
      this.playShiftPop();
      if (this.boostSpool > 0.25) {
        this.playBlowOffFlutter(Math.min(1, this.boostSpool * 0.95));
      }
    }

    // Blow-off flutter on sudden throttle lift while spooling high boost
    if (isRacing && this.prevThrottle > 0.65 && throttle < 0.22 && this.boostSpool > 0.42) {
      this.playBlowOffFlutter(this.boostSpool);
    }
    if (isRacing && this.prevBoost && !boosting && this.boostSpool > 0.3) {
      this.playBlowOffFlutter(0.85);
    }

    // Authentic rally overrun exhaust crackles/pops on lift-off at high RPM
    this.popCooldown = Math.max(0, this.popCooldown - dt);
    if (isRacing && throttle < 0.18 && this.smoothRpm > 0.5 && speedNorm > 0.25 && this.popCooldown <= 0) {
      if (Math.random() < dt * 4.5) {
        this.playExhaustPop(0.42 + Math.random() * 0.42);
        this.popCooldown = 0.09 + Math.random() * 0.18;
      }
    }

    this.lastGear = gear;
    this.prevThrottle = throttle;
    this.prevBoost = boosting;
  }

  private triggerShiftCut(): void {
    if (!this.ctx || !this.shiftCutGain) return;
    const now = this.ctx.currentTime;
    this.shiftCutGain.gain.cancelScheduledValues(now);
    this.shiftCutGain.gain.setValueAtTime(1.0, now);
    this.shiftCutGain.gain.linearRampToValueAtTime(0.28, now + 0.028);
    this.shiftCutGain.gain.linearRampToValueAtTime(1.0, now + 0.115);
  }

  public playShiftPop(): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    this.playExhaustPop(0.88);
  }

  /** Deep muffled exhaust backfire / anti-lag pop */
  private playExhaustPop(intensity = 0.7): void {
    if (!this.ctx || !this.masterGain || !this.whiteBuffer || this.muted) return;
    const now = this.ctx.currentTime;

    // Low muffler thump
    const thump = this.ctx.createOscillator();
    const tGain = this.ctx.createGain();
    thump.type = 'sine';
    thump.frequency.setValueAtTime(125 + Math.random() * 35, now);
    thump.frequency.exponentialRampToValueAtTime(34, now + 0.085);
    tGain.gain.setValueAtTime(0.22 * intensity, now);
    tGain.gain.exponentialRampToValueAtTime(0.001, now + 0.095);
    thump.connect(tGain);
    tGain.connect(this.masterGain);
    thump.start(now);
    thump.stop(now + 0.105);

    // Filtered crack burst
    const burst = this.ctx.createBufferSource();
    burst.buffer = this.whiteBuffer;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(480 + Math.random() * 260, now);
    bp.Q.value = 1.1;
    const bGain = this.ctx.createGain();
    bGain.gain.setValueAtTime(0.18 * intensity, now);
    bGain.gain.exponentialRampToValueAtTime(0.001, now + 0.075);
    burst.connect(bp);
    bp.connect(bGain);
    bGain.connect(this.masterGain);
    burst.start(now, Math.random() * 0.5, 0.09);
  }

  /** Authentic WRC turbo wastegate flutter ("sutututu!") */
  private playBlowOffFlutter(strength = 0.75): void {
    if (!this.ctx || !this.masterGain || !this.pinkBuffer || this.muted) return;
    const now = this.ctx.currentTime;
    const puffs = 4;
    for (let i = 0; i < puffs; i++) {
      const t = now + i * 0.068;
      const amp = strength * 0.16 * Math.pow(0.66, i);
      const src = this.ctx.createBufferSource();
      src.buffer = this.pinkBuffer;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(2200 - i * 240, t);
      bp.Q.value = 3.2;
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.001, t);
      g.gain.linearRampToValueAtTime(amp, t + 0.012);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.062);
      src.connect(bp);
      bp.connect(g);
      g.connect(this.masterGain);
      src.start(t, Math.random() * 0.8, 0.07);
    }
  }

  public playCountdownBeep(go: boolean): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(go ? 784 : 392, now);
    g.gain.setValueAtTime(0.22, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + (go ? 0.42 : 0.18));
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + (go ? 0.45 : 0.2));
  }

  public playCheckpoint(): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(660, now);
    osc.frequency.setValueAtTime(880, now + 0.075);
    g.gain.setValueAtTime(0.14, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.26);
  }

  public playLapComplete(isNewRecord = false): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const notes = isNewRecord ? [523.25, 659.25, 783.99, 1046.5] : [523.25, 659.25, 783.99];
    notes.forEach((freq, i) => {
      if (!this.ctx || !this.masterGain) return;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      const t = now + i * 0.065;
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, t);
      g.gain.setValueAtTime(0.001, t);
      g.gain.linearRampToValueAtTime(0.14, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.34);
      osc.connect(g);
      g.connect(this.masterGain);
      osc.start(t);
      osc.stop(t + 0.36);
    });
  }

  /** Heavy realistic chassis thud + crunch noise (replaces harsh sawtooth blip) */
  public playImpact(strength = 0.5): void {
    if (!this.ctx || !this.masterGain || !this.pinkBuffer || this.muted) return;
    const now = this.ctx.currentTime;
    const s = Math.max(0.12, Math.min(1, strength));

    // Heavy low body thud
    const sub = this.ctx.createOscillator();
    const sGain = this.ctx.createGain();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(98, now);
    sub.frequency.exponentialRampToValueAtTime(26, now + 0.19);
    sGain.gain.setValueAtTime(0.32 * s, now);
    sGain.gain.exponentialRampToValueAtTime(0.001, now + 0.21);
    sub.connect(sGain);
    sGain.connect(this.masterGain);
    sub.start(now);
    sub.stop(now + 0.22);

    // Low-pass crunch / snowbank / suspension rattle
    const crunch = this.ctx.createBufferSource();
    crunch.buffer = this.pinkBuffer;
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(260 + s * 360, now);
    lp.frequency.exponentialRampToValueAtTime(95, now + 0.22);
    const cGain = this.ctx.createGain();
    cGain.gain.setValueAtTime(0.38 * s, now);
    cGain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
    crunch.connect(lp);
    lp.connect(cGain);
    cGain.connect(this.masterGain);
    crunch.start(now, Math.random() * 0.6, 0.25);
  }

  public dispose(): void {
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
    this.initialized = false;
  }
}
