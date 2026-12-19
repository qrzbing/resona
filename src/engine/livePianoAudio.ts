import {
  decodeLivePianoBankAsync,
  type DecodedPianoBank,
  type DecodedPianoZone,
} from './livePianoDecoder';

interface LoadedZone {
  zone: DecodedPianoZone;
  buffer: AudioBuffer;
  bufferSampleRate: number;
  isStereo: boolean;
}

interface ActiveVoice {
  id: number;
  midi: number;
  startedAt: number;
  releasing: boolean;
  sustained: boolean;
  releaseTimer: number | null;
  stop: (fadeSec: number) => void;
}

const MAX_POLYPHONY = 32;
const MIN_BUFFER_SR = 8000;
const MAX_BUFFER_SR = 96000;

function getAudioContextCtor(): typeof AudioContext | null {
  if (typeof window === 'undefined') return null;
  const w = window as Window & { webkitAudioContext?: typeof AudioContext };
  return window.AudioContext || w.webkitAudioContext || null;
}

function getOfflineDecodeContext(): BaseAudioContext | null {
  if (typeof window === 'undefined') return null;
  const w = window as Window & { webkitOfflineAudioContext?: typeof OfflineAudioContext };
  const OfflineCtor = window.OfflineAudioContext || w.webkitOfflineAudioContext;
  if (OfflineCtor) {
    try {
      return new OfflineCtor(1, 1, 44100);
    } catch {
      // fall through
    }
  }
  return null;
}

/**
 * Low-latency, true-polyphonic Web Audio piano synthesizer for the virtual keyboard.
 *
 * - Unlimited simultaneous multi-touch chords, independent per-key NoteOn/NoteOff,
 *   sustain pedal, and natural piano damper release — never interrupts alphaTab score playback.
 * - Reuses the active SoundFont (.sf2 or .sf3, including MuseScore 3 / Steinway / local imports)
 *   as a compact single-velocity-layer bank (~34 MB for MuseScore SF3, ~0.2 MB for SONiVOX),
 *   decoded via native off-thread `decodeAudioData` with automatic chunked JS Vorbis fallback for iOS Safari.
 * - Releases decoded PCM buffers immediately when the virtual keyboard is closed.
 */
export class LivePianoEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private limiter: DynamicsCompressorNode | null = null;

  private jobSeq = 0;
  private activeSfId: string | null = null;
  private loadingSfId: string | null = null;
  private pendingBank: DecodedPianoBank | null = null;
  private loadedZones: LoadedZone[] = [];
  private zoneByMidi: Array<LoadedZone | null> = new Array(128).fill(null);

  private voices: ActiveVoice[] = [];
  private voiceSeq = 0;
  private sustainOn = false;
  private volume = 1.0;

  private ensureAudioGraph(): AudioContext | null {
    if (this.ctx) return this.ctx;
    const Ctor = getAudioContextCtor();
    if (!Ctor) return null;

    try {
      this.ctx = new Ctor({ latencyHint: 'interactive' });
    } catch {
      this.ctx = new Ctor();
    }

    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = this.volume;

    // Gentle chord limiter prevents digital clipping when pressing 6–10 keys simultaneously
    this.limiter = this.ctx.createDynamicsCompressor();
    this.limiter.threshold.value = -6;
    this.limiter.knee.value = 12;
    this.limiter.ratio.value = 4;
    this.limiter.attack.value = 0.003;
    this.limiter.release.value = 0.14;

    this.masterGain.connect(this.limiter);
    this.limiter.connect(this.ctx.destination);

    if (this.pendingBank) {
      this.hydrateBuffers(this.pendingBank);
      this.pendingBank = null;
    }

    return this.ctx;
  }

  /**
   * Must be called synchronously inside a user pointerdown / keydown handler (iOS Safari requirement).
   */
  public unlock(): void {
    const ctx = this.ensureAudioGraph();
    if (ctx && ctx.state === 'suspended') {
      void ctx.resume().catch(() => undefined);
    }
  }

  public setVolume(vol: number): void {
    const clamped = Math.max(0, Math.min(1.5, Number.isFinite(vol) ? vol : 1));
    this.volume = clamped;
    if (this.ctx && this.masterGain) {
      this.masterGain.gain.setTargetAtTime(clamped, this.ctx.currentTime, 0.015);
    }
  }

  public get loadedSoundFontId(): string | null {
    return this.activeSfId;
  }

  public get isBankReady(): boolean {
    return this.loadedZones.length > 0 || this.pendingBank !== null;
  }

  public async loadSoundFont(
    sfId: string,
    rawBytes: Uint8Array,
    alreadyPrepared = false,
  ): Promise<void> {
    if (this.activeSfId === sfId && (this.loadedZones.length > 0 || this.pendingBank !== null)) {
      return;
    }
    if (this.loadingSfId === sfId) return;

    const myJobId = ++this.jobSeq;
    this.loadingSfId = sfId;

    try {
      const decodeCtx = this.ctx ?? getOfflineDecodeContext();
      const bank = await decodeLivePianoBankAsync(
        rawBytes,
        alreadyPrepared,
        decodeCtx,
        () => myJobId !== this.jobSeq,
      );
      if (myJobId !== this.jobSeq) return;

      this.loadingSfId = null;
      if (!bank || bank.zones.length === 0) return;

      this.activeSfId = sfId;

      if (this.ctx) {
        this.hydrateBuffers(bank);
        this.pendingBank = null;
      } else {
        this.pendingBank = bank;
        this.loadedZones = [];
        this.zoneByMidi.fill(null);
      }
    } catch (err) {
      if (myJobId === this.jobSeq) {
        this.loadingSfId = null;
      }
      console.warn('[LivePianoEngine] Failed to decode SoundFont for live keyboard:', err);
    }
  }

  private hydrateBuffers(bank: DecodedPianoBank): void {
    const ctx = this.ctx;
    if (!ctx) return;

    const loaded: LoadedZone[] = [];
    for (const z of bank.zones) {
      if (z.left.length === 0) continue;
      const bufSr = Math.max(
        MIN_BUFFER_SR,
        Math.min(MAX_BUFFER_SR, Math.round(z.sampleRate || 44100)),
      );
      const isStereo = Boolean(z.right && z.right.length > 0);
      const frames = isStereo ? Math.min(z.left.length, z.right!.length) : z.left.length;
      if (frames <= 0) continue;

      const buffer = ctx.createBuffer(isStereo ? 2 : 1, frames, bufSr);
      buffer.getChannelData(0).set(z.left.subarray(0, frames));
      if (isStereo && z.right) {
        buffer.getChannelData(1).set(z.right.subarray(0, frames));
      }
      loaded.push({ zone: z, buffer, bufferSampleRate: bufSr, isStereo });
    }

    this.loadedZones = loaded;
    this.buildMidiLookup(loaded);
  }

  private buildMidiLookup(loaded: LoadedZone[]): void {
    this.zoneByMidi.fill(null);
    if (loaded.length === 0) return;

    for (let midi = 0; midi < 128; midi += 1) {
      let bestExact: LoadedZone | null = null;
      let bestExactDist = Infinity;
      for (const lz of loaded) {
        if (midi >= lz.zone.loKey && midi <= lz.zone.hiKey) {
          const d = Math.abs(midi - lz.zone.pitchKeyCenter);
          if (d < bestExactDist) {
            bestExactDist = d;
            bestExact = lz;
          }
        }
      }
      if (bestExact) {
        this.zoneByMidi[midi] = bestExact;
        continue;
      }

      let nearest: LoadedZone | null = null;
      let nearestDist = Infinity;
      for (const lz of loaded) {
        const rangeDist =
          midi < lz.zone.loKey
            ? lz.zone.loKey - midi
            : midi > lz.zone.hiKey
              ? midi - lz.zone.hiKey
              : 0;
        const centerDist = Math.abs(midi - lz.zone.pitchKeyCenter);
        const score = rangeDist * 10 + centerDist;
        if (score < nearestDist) {
          nearestDist = score;
          nearest = lz;
        }
      }
      this.zoneByMidi[midi] = nearest;
    }
  }

  public noteOn(midi: number, velocity = 0.78): void {
    if (!Number.isFinite(midi) || midi < 21 || midi > 108) return;
    const ctx = this.ensureAudioGraph();
    if (!ctx || !this.masterGain) return;

    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => undefined);
    }

    // Re-striking the exact same pitch gently damps the previous voice on that string
    for (const v of this.voices) {
      if (v.midi === midi && !v.releasing) {
        v.releasing = true;
        v.sustained = false;
        v.stop(0.035);
      }
    }

    while (this.voices.length >= MAX_POLYPHONY) {
      const victim =
        this.voices.find((v) => v.releasing) ??
        this.voices.find((v) => v.sustained) ??
        this.voices[0];
      if (!victim) break;
      victim.releasing = true;
      victim.sustained = false;
      victim.stop(0.025);
      this.removeVoice(victim.id);
    }

    const lz = this.zoneByMidi[midi];
    if (lz) {
      this.spawnSampleVoice(ctx, midi, velocity, lz);
    } else {
      this.spawnFallbackVoice(ctx, midi, velocity);
    }
  }

  public noteOff(midi: number): void {
    for (const v of this.voices) {
      if (v.midi !== midi || v.releasing) continue;
      if (this.sustainOn) {
        v.sustained = true;
      } else {
        v.releasing = true;
        v.stop(0.28);
      }
    }
  }

  public setSustain(enabled: boolean): void {
    this.sustainOn = enabled;
    if (!enabled) {
      for (const v of [...this.voices]) {
        if (v.sustained && !v.releasing) {
          v.sustained = false;
          v.releasing = true;
          v.stop(0.32);
        }
      }
    }
  }

  public releaseAll(): void {
    this.sustainOn = false;
    for (const v of [...this.voices]) {
      v.sustained = false;
      v.releasing = true;
      v.stop(0.08);
    }
    this.voices = [];
  }

  public unload(): void {
    this.jobSeq += 1;
    this.loadingSfId = null;
    this.activeSfId = null;
    this.pendingBank = null;
    this.releaseAll();
    this.loadedZones = [];
    this.zoneByMidi.fill(null);
  }

  public dispose(): void {
    this.unload();
    if (this.ctx) {
      void this.ctx.close().catch(() => undefined);
      this.ctx = null;
      this.masterGain = null;
      this.limiter = null;
    }
  }

  private removeVoice(id: number): void {
    const idx = this.voices.findIndex((v) => v.id === id);
    if (idx !== -1) this.voices.splice(idx, 1);
  }

  private spawnSampleVoice(
    ctx: AudioContext,
    midi: number,
    velocity: number,
    lz: LoadedZone,
  ): void {
    const { zone, buffer, bufferSampleRate, isStereo } = lz;
    const now = ctx.currentTime;
    const voiceId = ++this.voiceSeq;

    const source = ctx.createBufferSource();
    source.buffer = buffer;

    const note = midi + zone.transpose + zone.tune / 100;
    const adjustedPitch =
      zone.pitchKeyCenter + (note - zone.pitchKeyCenter) * (zone.pitchKeyTrack / 100);
    const semitoneDelta = adjustedPitch - zone.pitchKeyCenter;
    const srComp = (zone.sampleRate || bufferSampleRate) / bufferSampleRate;
    const rate = Math.max(0.125, Math.min(8, Math.pow(2, semitoneDelta / 12) * srComp));
    source.playbackRate.setValueAtTime(rate, now);

    const hasLoop =
      (zone.loopMode === 1 || zone.loopMode === 2) &&
      zone.loopEnd > zone.loopStart + 8 &&
      zone.loopEnd < buffer.length;
    if (hasLoop) {
      source.loop = true;
      source.loopStart = zone.loopStart / bufferSampleRate;
      source.loopEnd = zone.loopEnd / bufferSampleRate;
    }

    const attGain = zone.attenuationDb > 100 ? 0 : Math.pow(10, -zone.attenuationDb * 0.05);
    const monoComp = isStereo ? 1.0 : Math.SQRT1_2;
    const vel = Math.max(0.05, Math.min(1, velocity));
    const peakGain = Math.max(0.001, Math.min(1.6, attGain * vel * monoComp));

    const envGain = ctx.createGain();
    const attack = Math.min(0.04, Math.max(0.002, zone.attackSec));
    envGain.gain.setValueAtTime(0.0001, now);
    envGain.gain.linearRampToValueAtTime(peakGain, now + attack);

    const holdEnd = now + attack + Math.min(10, zone.holdSec);
    const decayDur = Math.max(0.4, Math.min(24, zone.decaySec));
    const sustainTarget = Math.max(0.0008, peakGain * zone.sustainLevel);
    if (sustainTarget < peakGain * 0.99) {
      envGain.gain.setValueAtTime(peakGain, holdEnd);
      envGain.gain.exponentialRampToValueAtTime(sustainTarget, holdEnd + decayDur);
    }

    let tailNode: AudioNode = envGain;
    let panner: StereoPannerNode | null = null;
    if (!isStereo && Math.abs(zone.pan) > 0.02 && typeof ctx.createStereoPanner === 'function') {
      panner = ctx.createStereoPanner();
      panner.pan.setValueAtTime(Math.max(-1, Math.min(1, zone.pan * 2)), now);
      envGain.connect(panner);
      tailNode = panner;
    }

    source.connect(envGain);
    tailNode.connect(this.masterGain!);

    let stopped = false;
    const cleanup = () => {
      if (stopped) return;
      stopped = true;
      if (voice.releaseTimer !== null) {
        window.clearTimeout(voice.releaseTimer);
        voice.releaseTimer = null;
      }
      try {
        source.disconnect();
        envGain.disconnect();
        panner?.disconnect();
      } catch {
        // ignore already disconnected nodes
      }
      this.removeVoice(voiceId);
    };

    source.onended = cleanup;

    const naturalRelease = Math.max(0.14, Math.min(0.65, zone.releaseSec || 0.35));
    const voice: ActiveVoice = {
      id: voiceId,
      midi,
      startedAt: now,
      releasing: false,
      sustained: false,
      releaseTimer: null,
      stop: (overrideFadeSec: number) => {
        if (stopped) return;
        const t = ctx.currentTime;
        const rel = overrideFadeSec < 0.1 ? overrideFadeSec : naturalRelease;
        try {
          if (zone.loopMode === 2) {
            source.loop = false;
          }
          envGain.gain.cancelScheduledValues(t);
          const curVal = Math.max(0.0005, envGain.gain.value);
          envGain.gain.setValueAtTime(curVal, t);
          envGain.gain.exponentialRampToValueAtTime(0.0001, t + rel);
          source.stop(t + rel + 0.025);
        } catch {
          cleanup();
          return;
        }
        voice.releaseTimer = window.setTimeout(cleanup, Math.ceil((rel + 0.08) * 1000));
      },
    };

    if (hasLoop && zone.sustainLevel < 0.01) {
      const autoStopSec = Math.min(18, attack + Math.min(10, zone.holdSec) + decayDur + 0.5);
      try {
        source.stop(now + autoStopSec);
      } catch {
        // ignore
      }
    }

    this.voices.push(voice);
    source.start(now);
  }

  private spawnFallbackVoice(ctx: AudioContext, midi: number, velocity: number): void {
    const now = ctx.currentTime;
    const voiceId = ++this.voiceSeq;
    const freq = 440 * Math.pow(2, (midi - 69) / 12);
    const vel = Math.max(0.05, Math.min(1, velocity));

    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    osc1.type = 'triangle';
    osc2.type = 'sine';
    osc1.frequency.setValueAtTime(freq, now);
    osc2.frequency.setValueAtTime(freq * 2, now);

    const osc2Gain = ctx.createGain();
    osc2Gain.gain.setValueAtTime(0.22, now);
    osc2Gain.gain.exponentialRampToValueAtTime(0.01, now + 0.55);

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(Math.min(7200, freq * 6), now);
    filter.frequency.exponentialRampToValueAtTime(Math.max(400, freq * 1.8), now + 1.4);

    const envGain = ctx.createGain();
    const peak = 0.24 * vel;
    envGain.gain.setValueAtTime(0.0001, now);
    envGain.gain.linearRampToValueAtTime(peak, now + 0.006);
    envGain.gain.exponentialRampToValueAtTime(0.0004, now + 2.6);

    osc1.connect(filter);
    osc2.connect(osc2Gain);
    osc2Gain.connect(filter);
    filter.connect(envGain);
    envGain.connect(this.masterGain!);

    let stopped = false;
    const cleanup = () => {
      if (stopped) return;
      stopped = true;
      if (voice.releaseTimer !== null) {
        window.clearTimeout(voice.releaseTimer);
        voice.releaseTimer = null;
      }
      try {
        osc1.disconnect();
        osc2.disconnect();
        osc2Gain.disconnect();
        filter.disconnect();
        envGain.disconnect();
      } catch {
        // ignore
      }
      this.removeVoice(voiceId);
    };

    osc1.onended = cleanup;

    const voice: ActiveVoice = {
      id: voiceId,
      midi,
      startedAt: now,
      releasing: false,
      sustained: false,
      releaseTimer: null,
      stop: (fadeSec: number) => {
        if (stopped) return;
        const t = ctx.currentTime;
        const rel = Math.max(0.04, Math.min(0.35, fadeSec));
        try {
          envGain.gain.cancelScheduledValues(t);
          envGain.gain.setValueAtTime(Math.max(0.0004, envGain.gain.value), t);
          envGain.gain.exponentialRampToValueAtTime(0.0001, t + rel);
          osc1.stop(t + rel + 0.02);
          osc2.stop(t + rel + 0.02);
        } catch {
          cleanup();
          return;
        }
        voice.releaseTimer = window.setTimeout(cleanup, Math.ceil((rel + 0.06) * 1000));
      },
    };

    this.voices.push(voice);
    osc1.start(now);
    osc2.start(now);
    osc1.stop(now + 2.8);
    osc2.stop(now + 2.8);
  }
}
