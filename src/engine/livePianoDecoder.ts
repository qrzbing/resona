import * as alphaTab from '@coderline/alphatab';
import { prepareSoundFontForAlphaTab } from './soundfontCompat';
import {
  extractLiveZoneSpecs,
  pruneSoundFontForLiveKeyboard,
  type LiveZoneSpec,
} from './livePianoPruner';

export interface DecodedPianoZone {
  loKey: number;
  hiKey: number;
  pitchKeyCenter: number;
  pitchKeyTrack: number;
  transpose: number;
  tune: number; // cents
  sampleRate: number;
  loopMode: number; // 0 = none, 1 = continuous, 2 = loop until release
  loopStart: number; // sample frames
  loopEnd: number; // sample frames
  attenuationDb: number;
  pan: number; // -0.5 .. +0.5 (0 for paired stereo)
  attackSec: number;
  holdSec: number;
  decaySec: number;
  sustainLevel: number; // 0..1 linear
  releaseSec: number;
  left: Float32Array;
  right: Float32Array | null;
}

export interface DecodedPianoBank {
  zones: DecodedPianoZone[];
  totalSampleBytes: number;
  decodeMs: number;
}

interface RawAlphaRegion {
  loopMode: number;
  samples: Float32Array;
  sampleRate: number;
  loKey: number;
  hiKey: number;
  loopStart: number;
  loopEnd: number;
  transpose: number;
  tune: number;
  pitchKeyCenter: number;
  pitchKeyTrack: number;
  attenuation: number;
  pan: number;
  ampEnv: {
    attack: number;
    hold: number;
    decay: number;
    sustain: number;
    release: number;
  };
}

interface RawAlphaPreset {
  bank: number;
  presetNumber: number;
  regions: RawAlphaRegion[] | null;
}

const MAX_LONG_SAMPLE_SEC = 5.0;
const LONG_SAMPLE_THRESHOLD_SEC = 5.4;
const TAIL_FADE_SEC = 0.65;

function trimLongSample(
  samples: Float32Array,
  sampleRate: number,
): { data: Float32Array; trimmed: boolean } {
  const sr = Math.max(8000, sampleRate || 44100);
  const maxFrames = Math.round(MAX_LONG_SAMPLE_SEC * sr);
  const thresholdFrames = Math.round(LONG_SAMPLE_THRESHOLD_SEC * sr);

  if (samples.length <= thresholdFrames) {
    return { data: samples, trimmed: false };
  }

  const out = new Float32Array(maxFrames);
  out.set(samples.subarray(0, maxFrames));

  const fadeFrames = Math.min(maxFrames, Math.round(TAIL_FADE_SEC * sr));
  const fadeStart = maxFrames - fadeFrames;
  for (let i = 0; i < fadeFrames; i += 1) {
    const t = i / fadeFrames;
    const w = 0.5 * (1 + Math.cos(Math.PI * t));
    out[fadeStart + i] *= w;
  }

  return { data: out, trimmed: true };
}

function decodePcm16Slice(bytes: Uint8Array, absStart: number, absEnd: number): Float32Array {
  const byteLen = Math.max(0, absEnd - absStart);
  const frameCount = Math.floor(byteLen / 2);
  const out = new Float32Array(frameCount);
  const view = new DataView(bytes.buffer, bytes.byteOffset + absStart, frameCount * 2);
  for (let i = 0; i < frameCount; i += 1) {
    out[i] = view.getInt16(i * 2, true) / 32768;
  }
  return out;
}

function yieldTick(): Promise<void> {
  return new Promise((resolve) => globalThis.setTimeout(resolve, 0));
}

function pairRegionsToZones(
  items: Array<{
    loKey: number;
    hiKey: number;
    pitchKeyCenter: number;
    pitchKeyTrack: number;
    transpose: number;
    tune: number;
    sampleRate: number;
    loopMode: number;
    loopStart: number;
    loopEnd: number;
    attenuationDb: number;
    pan: number;
    attackSec: number;
    holdSec: number;
    decaySec: number;
    sustainLevel: number;
    releaseSec: number;
    samples: Float32Array;
  }>,
): { zones: DecodedPianoZone[]; totalSampleBytes: number } {
  const grouped = new Map<string, typeof items>();
  for (const r of items) {
    if (r.samples.length === 0 || r.sampleRate <= 0) continue;
    const key = `${r.loKey}:${r.hiKey}:${r.pitchKeyCenter}:${r.sampleRate}`;
    let list = grouped.get(key);
    if (!list) {
      list = [];
      grouped.set(key, list);
    }
    list.push(r);
  }

  const zones: DecodedPianoZone[] = [];
  let totalSampleBytes = 0;

  for (const group of grouped.values()) {
    const leftCand = group.find((r) => r.pan <= -0.15);
    const rightCand = group.find((r) => r.pan >= 0.15);

    if (leftCand && rightCand) {
      const trimL = trimLongSample(leftCand.samples, leftCand.sampleRate);
      const trimR = trimLongSample(rightCand.samples, rightCand.sampleRate);
      const minLen = Math.min(trimL.data.length, trimR.data.length);
      const left = trimL.data.length === minLen ? trimL.data : trimL.data.subarray(0, minLen);
      const right = trimR.data.length === minLen ? trimR.data : trimR.data.subarray(0, minLen);
      const trimmed = trimL.trimmed || trimR.trimmed;

      totalSampleBytes += left.byteLength + right.byteLength;
      zones.push({
        loKey: leftCand.loKey,
        hiKey: leftCand.hiKey,
        pitchKeyCenter: leftCand.pitchKeyCenter,
        pitchKeyTrack: leftCand.pitchKeyTrack || 100,
        transpose: leftCand.transpose,
        tune: leftCand.tune,
        sampleRate: leftCand.sampleRate,
        loopMode: trimmed ? 0 : leftCand.loopMode,
        loopStart: trimmed ? 0 : Math.min(leftCand.loopStart, minLen - 1),
        loopEnd: trimmed ? 0 : Math.min(leftCand.loopEnd, minLen - 1),
        attenuationDb: Math.min(leftCand.attenuationDb, rightCand.attenuationDb),
        pan: 0,
        attackSec: leftCand.attackSec,
        holdSec: leftCand.holdSec,
        decaySec: leftCand.decaySec,
        sustainLevel: leftCand.sustainLevel,
        releaseSec: leftCand.releaseSec,
        left,
        right,
      });
    } else {
      const primary = group.reduce((best, cur) =>
        cur.attenuationDb < best.attenuationDb ? cur : best,
      );
      const trimmed = trimLongSample(primary.samples, primary.sampleRate);
      totalSampleBytes += trimmed.data.byteLength;
      zones.push({
        loKey: primary.loKey,
        hiKey: primary.hiKey,
        pitchKeyCenter: primary.pitchKeyCenter,
        pitchKeyTrack: primary.pitchKeyTrack || 100,
        transpose: primary.transpose,
        tune: primary.tune,
        sampleRate: primary.sampleRate,
        loopMode: trimmed.trimmed ? 0 : primary.loopMode,
        loopStart: trimmed.trimmed ? 0 : Math.min(primary.loopStart, trimmed.data.length - 1),
        loopEnd: trimmed.trimmed ? 0 : Math.min(primary.loopEnd, trimmed.data.length - 1),
        attenuationDb: primary.attenuationDb,
        pan: Math.abs(primary.pan) >= 0.45 ? 0 : primary.pan,
        attackSec: primary.attackSec,
        holdSec: primary.holdSec,
        decaySec: primary.decaySec,
        sustainLevel: primary.sustainLevel,
        releaseSec: primary.releaseSec,
        left: trimmed.data,
        right: null,
      });
    }
  }

  zones.sort((a, b) => a.loKey - b.loKey || a.pitchKeyCenter - b.pitchKeyCenter);
  return { zones, totalSampleBytes };
}

function decodeChunkViaAlphaTab(prunedBytes: Uint8Array): DecodedPianoZone[] {
  let readyCb: (() => void) | null = null;
  const dummyOutput = {
    sampleRate: 44100,
    ready: {
      on(cb: () => void) {
        readyCb = cb;
      },
    },
    samplesPlayed: { on() {} },
    sampleRequest: { on() {} },
    open() {
      readyCb?.();
    },
    play() {},
    pause() {},
    destroy() {},
    addSamples() {},
    resetSamples() {},
    activate() {},
  };

  const synth = new alphaTab.synth.AlphaSynth(
    dummyOutput as unknown as ConstructorParameters<typeof alphaTab.synth.AlphaSynth>[0],
    100,
  );
  synth.loadSoundFont(prunedBytes, false);

  const midi = new alphaTab.midi.MidiFile();
  const handler = new alphaTab.midi.AlphaSynthMidiFileHandler(midi);
  handler.addTempo(0, 120);
  handler.addProgramChange(0, 0, 0, 0);
  handler.addNote(0, 0, 480, 60, 96, 0);
  handler.finishTrack(0, 480);
  synth.loadMidiFile(midi);

  const internalSynth = synth as unknown as {
    synthesizer?: { presets?: RawAlphaPreset[] };
  };
  const presets = internalSynth.synthesizer?.presets ?? [];
  const p0 =
    presets.find((p) => p.bank === 0 && p.presetNumber === 0) ??
    presets.find((p) => p.bank !== 128 && p.regions && p.regions.length > 0);

  const rawRegions = (p0?.regions ?? []).filter(
    (r) => r && r.samples && r.samples.length > 0 && r.sampleRate > 0,
  );

  return pairRegionsToZones(
    rawRegions.map((r) => ({
      loKey: r.loKey,
      hiKey: r.hiKey,
      pitchKeyCenter: r.pitchKeyCenter,
      pitchKeyTrack: r.pitchKeyTrack || 100,
      transpose: r.transpose,
      tune: r.tune,
      sampleRate: r.sampleRate,
      loopMode: r.loopMode,
      loopStart: r.loopStart,
      loopEnd: r.loopEnd,
      attenuationDb: r.attenuation,
      pan: r.pan,
      attackSec: Math.max(0, r.ampEnv?.attack ?? 0),
      holdSec: Math.max(0, r.ampEnv?.hold ?? 0),
      decaySec: Math.max(0.05, r.ampEnv?.decay ?? 8),
      sustainLevel: Math.max(0, Math.min(1, r.ampEnv?.sustain ?? 0)),
      releaseSec: Math.max(0.08, r.ampEnv?.release ?? 0.35),
      samples: r.samples,
    })),
  ).zones;
}

/**
 * Decodes a compact single-velocity-layer live piano bank asynchronously with zero bundle bloat:
 * 1. For SF2 (uncompressed Int16 PCM): direct instant decode (< 5 ms).
 * 2. For SF3 (Ogg Vorbis): tries native off-thread `decodeAudioData` first (Chrome/Firefox/Edge/Android:
 *    ~40–60 ms total on C++ audio threads, 0 ms main-thread jank).
 * 3. On browsers whose `decodeAudioData` lacks Ogg Vorbis support (iOS Safari): falls back cleanly
 *    to alphaTab's built-in pure-JS Vorbis decoder in small yielded batches of 4 pitch clusters.
 */
export async function decodeLivePianoBankAsync(
  rawOrPreparedBytes: Uint8Array,
  alreadyPrepared = false,
  decodeCtx: BaseAudioContext | null = null,
  isCancelled: () => boolean = () => false,
): Promise<DecodedPianoBank | null> {
  const t0 = performance.now();
  const prepared = alreadyPrepared
    ? rawOrPreparedBytes
    : prepareSoundFontForAlphaTab(rawOrPreparedBytes).bytes;

  const extracted = extractLiveZoneSpecs(prepared, 96, 24);
  if (!extracted || extracted.clusters.length === 0) {
    return null;
  }
  if (isCancelled()) return null;

  const flatSpecs: LiveZoneSpec[] = extracted.clusters.flat();

  // Path 1: Pure SF2 (no Ogg Vorbis) OR native browser decodeAudioData for SF3 Ogg Vorbis
  let useNativePath = !extracted.hasVorbis;
  const decodedCache = new Map<string, { samples: Float32Array; sampleRate: number }>();

  if (extracted.hasVorbis && decodeCtx) {
    const firstVorbis = flatSpecs.find((s) => s.isVorbis);
    if (firstVorbis) {
      try {
        const absStart = extracted.smplOffset + firstVorbis.sampleByteStart;
        const absEnd = extracted.smplOffset + firstVorbis.sampleByteEnd;
        const oggCopy = prepared.slice(absStart, absEnd);
        const audioBuf = await decodeCtx.decodeAudioData(oggCopy.buffer);
        if (isCancelled()) return null;
        const key = `${firstVorbis.sampleByteStart}:${firstVorbis.sampleByteEnd}:1`;
        decodedCache.set(key, {
          samples: audioBuf.getChannelData(0),
          sampleRate: audioBuf.sampleRate,
        });
        useNativePath = true;
      } catch {
        // Expected on iOS Safari (no native Ogg Vorbis in Web Audio) -> fall back to Path 2
        useNativePath = false;
      }
    }
  }

  if (useNativePath) {
    // Decode unique samples (PCM synchronously, Ogg in parallel native batches of 6)
    const uniqueSpecs = new Map<string, LiveZoneSpec>();
    for (const s of flatSpecs) {
      const key = `${s.sampleByteStart}:${s.sampleByteEnd}:${s.isVorbis ? 1 : 0}`;
      if (!uniqueSpecs.has(key) && !decodedCache.has(key)) {
        uniqueSpecs.set(key, s);
      }
    }

    const pendingVorbis: Array<[string, LiveZoneSpec]> = [];
    for (const [key, s] of uniqueSpecs.entries()) {
      if (!s.isVorbis) {
        const absStart = extracted.smplOffset + s.sampleByteStart;
        const absEnd = extracted.smplOffset + s.sampleByteEnd;
        decodedCache.set(key, {
          samples: decodePcm16Slice(prepared, absStart, absEnd),
          sampleRate: s.sampleRate,
        });
      } else {
        pendingVorbis.push([key, s]);
      }
    }

    if (pendingVorbis.length > 0 && decodeCtx) {
      const BATCH = 6;
      for (let i = 0; i < pendingVorbis.length; i += BATCH) {
        if (isCancelled()) return null;
        const slice = pendingVorbis.slice(i, i + BATCH);
        const results = await Promise.all(
          slice.map(async ([key, s]) => {
            const absStart = extracted.smplOffset + s.sampleByteStart;
            const absEnd = extracted.smplOffset + s.sampleByteEnd;
            const oggCopy = prepared.slice(absStart, absEnd);
            const buf = await decodeCtx.decodeAudioData(oggCopy.buffer);
            return [key, { samples: buf.getChannelData(0), sampleRate: buf.sampleRate }] as const;
          }),
        );
        for (const [key, val] of results) {
          decodedCache.set(key, val);
        }
      }
    }

    if (isCancelled()) return null;

    const resolvedItems = flatSpecs
      .map((s) => {
        const key = `${s.sampleByteStart}:${s.sampleByteEnd}:${s.isVorbis ? 1 : 0}`;
        const dec = decodedCache.get(key);
        if (!dec || dec.samples.length === 0) return null;

        // If native decodeAudioData resampled from e.g. 44.1kHz -> 48kHz, keep pitch & loop frames accurate
        const srRatio = dec.sampleRate / (s.sampleRate || dec.sampleRate);
        return {
          loKey: s.loKey,
          hiKey: s.hiKey,
          pitchKeyCenter: s.pitchKeyCenter,
          pitchKeyTrack: s.pitchKeyTrack,
          transpose: s.transpose,
          tune: s.tune,
          sampleRate: dec.sampleRate,
          loopMode: s.loopMode,
          loopStart: Math.round(s.loopStart * srRatio),
          loopEnd: Math.round(s.loopEnd * srRatio),
          attenuationDb: s.attenuationDb,
          pan: s.pan,
          attackSec: s.attackSec,
          holdSec: s.holdSec,
          decaySec: s.decaySec,
          sustainLevel: s.sustainLevel,
          releaseSec: s.releaseSec,
          samples: dec.samples,
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    const paired = pairRegionsToZones(resolvedItems);
    return {
      zones: paired.zones,
      totalSampleBytes: paired.totalSampleBytes,
      decodeMs: Math.round(performance.now() - t0),
    };
  }

  // Path 2: iOS Safari SF3 fallback using alphaTab's built-in pure-JS Vorbis decoder
  // in yielded 4-cluster chunks so UI animations and touch responsiveness stay smooth.
  const allZones: DecodedPianoZone[] = [];
  const totalClusters = extracted.clusters.length;
  const CLUSTER_BATCH = 4;

  for (let start = 0; start < totalClusters; start += CLUSTER_BATCH) {
    if (isCancelled()) return null;
    const pruned = pruneSoundFontForLiveKeyboard(prepared, 96, 24, [
      start,
      Math.min(totalClusters, start + CLUSTER_BATCH),
    ]);
    const chunkZones = decodeChunkViaAlphaTab(pruned.bytes);
    allZones.push(...chunkZones);
    if (start + CLUSTER_BATCH < totalClusters) {
      await yieldTick();
    }
  }

  if (isCancelled()) return null;
  allZones.sort((a, b) => a.loKey - b.loKey || a.pitchKeyCenter - b.pitchKeyCenter);
  let totalSampleBytes = 0;
  for (const z of allZones) {
    totalSampleBytes += z.left.byteLength + (z.right ? z.right.byteLength : 0);
  }

  return {
    zones: allZones,
    totalSampleBytes,
    decodeMs: Math.round(performance.now() - t0),
  };
}
