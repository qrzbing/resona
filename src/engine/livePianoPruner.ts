/**
 * Pure SoundFont 2 / 3 pre-pruner & zone metadata extractor for the live polyphonic keyboard.
 *
 * Full piano SoundFonts like MuseScore_General.sf3 store 4 velocity layers × 40+ stereo
 * sample pairs (~191 MB of decoded Float32 PCM). Pruning to a single representative velocity
 * layer (up to ~24 pitch clusters across the 88-key range) cuts memory & decode time by ~80%
 * while keeping authentic timbre, true stereo imaging, loops, and ADSR envelopes.
 */

const OP_START_ADDRS_OFFSET = 0;
const OP_END_ADDRS_OFFSET = 1;
const OP_STARTLOOP_ADDRS_OFFSET = 2;
const OP_ENDLOOP_ADDRS_OFFSET = 3;
const OP_START_ADDRS_COARSE = 4;
const OP_END_ADDRS_COARSE = 12;
const OP_PAN = 17;
const OP_ATTACK_VOL_ENV = 34;
const OP_HOLD_VOL_ENV = 35;
const OP_DECAY_VOL_ENV = 36;
const OP_SUSTAIN_VOL_ENV = 37;
const OP_RELEASE_VOL_ENV = 38;
const OP_INSTRUMENT = 41;
const OP_KEY_RANGE = 43;
const OP_VEL_RANGE = 44;
const OP_STARTLOOP_ADDRS_COARSE = 45;
const OP_ATTENUATION = 48;
const OP_ENDLOOP_ADDRS_COARSE = 50;
const OP_COARSE_TUNE = 51;
const OP_FINE_TUNE = 52;
const OP_SAMPLE_ID = 53;
const OP_SAMPLE_MODES = 54;
const OP_SCALE_TUNING = 56;
const OP_OVERRIDING_ROOT_KEY = 58;
const OP_NOOP = 60; // SoundFont endOper — ignored by alphaTab Region.operator()

function readTag(bytes: Uint8Array, pos: number): string {
  return String.fromCharCode(bytes[pos], bytes[pos + 1], bytes[pos + 2], bytes[pos + 3]);
}

export function findSfChunk(
  bytes: Uint8Array,
  view: DataView,
  tag: string,
  start = 0,
  end = bytes.length,
): [number, number] | null {
  let pos = start;
  while (pos + 8 <= end) {
    const cid = readTag(bytes, pos);
    const sz = view.getUint32(pos + 4, true);
    if (cid === tag) {
      return [pos + 8, Math.min(sz, end - (pos + 8))];
    }
    if (cid === 'RIFF' || cid === 'LIST') {
      if (pos + 12 <= end) {
        const listType = readTag(bytes, pos + 8);
        if (listType === tag) {
          return [pos + 12, Math.min(Math.max(0, sz - 4), end - (pos + 12))];
        }
        const childEnd = Math.min(end, pos + 8 + sz);
        const found = findSfChunk(bytes, view, tag, pos + 12, childEnd);
        if (found) return found;
      }
    }
    const step = 8 + sz + (sz & 1);
    if (step <= 8) break;
    pos += step;
  }
  return null;
}

function timecentsToSecs(tc: number): number {
  return tc < -11950 ? 0 : Math.pow(2, tc / 1200);
}

interface RawGenState {
  loKey: number;
  hiKey: number;
  loVel: number;
  hiVel: number;
  offset: number;
  end: number;
  loopStart: number;
  loopEnd: number;
  pan: number; // tenths of percent (-500..+500)
  attenuation: number; // centibels (0.1 dB)
  transpose: number; // semitones
  tune: number; // cents
  pitchKeyTrack: number;
  pitchKeyCenter: number;
  loopMode: number; // 0 = none, 1 = continuous, 2 = loop until release
  attackTc: number;
  holdTc: number;
  decayTc: number;
  sustainCb: number;
  releaseTc: number;
}

function defaultInstGenState(): RawGenState {
  return {
    loKey: 0,
    hiKey: 127,
    loVel: 0,
    hiVel: 127,
    offset: 0,
    end: 0,
    loopStart: 0,
    loopEnd: 0,
    pan: 0,
    attenuation: 0,
    transpose: 0,
    tune: 0,
    pitchKeyTrack: 100,
    pitchKeyCenter: -1,
    loopMode: 0,
    attackTc: -12000,
    holdTc: -12000,
    decayTc: -12000,
    sustainCb: 0,
    releaseTc: -12000,
  };
}

function defaultPresetGenState(): RawGenState {
  return {
    loKey: 0,
    hiKey: 127,
    loVel: 0,
    hiVel: 127,
    offset: 0,
    end: 0,
    loopStart: 0,
    loopEnd: 0,
    pan: 0,
    attenuation: 0,
    transpose: 0,
    tune: 0,
    pitchKeyTrack: 0,
    pitchKeyCenter: -1,
    loopMode: 0,
    attackTc: 0,
    holdTc: 0,
    decayTc: 0,
    sustainCb: 0,
    releaseTc: 0,
  };
}

function applyGen(state: RawGenState, op: number, amtU16: number, amtI16: number): void {
  switch (op) {
    case OP_START_ADDRS_OFFSET:
      state.offset += amtI16;
      break;
    case OP_END_ADDRS_OFFSET:
      state.end += amtI16;
      break;
    case OP_STARTLOOP_ADDRS_OFFSET:
      state.loopStart += amtI16;
      break;
    case OP_ENDLOOP_ADDRS_OFFSET:
      state.loopEnd += amtI16;
      break;
    case OP_START_ADDRS_COARSE:
      state.offset += amtI16 * 32768;
      break;
    case OP_END_ADDRS_COARSE:
      state.end += amtI16 * 32768;
      break;
    case OP_STARTLOOP_ADDRS_COARSE:
      state.loopStart += amtI16 * 32768;
      break;
    case OP_ENDLOOP_ADDRS_COARSE:
      state.loopEnd += amtI16 * 32768;
      break;
    case OP_PAN:
      state.pan = amtI16;
      break;
    case OP_ATTENUATION:
      state.attenuation = amtI16;
      break;
    case OP_COARSE_TUNE:
      state.transpose += amtI16;
      break;
    case OP_FINE_TUNE:
      state.tune += amtI16;
      break;
    case OP_SCALE_TUNING:
      state.pitchKeyTrack = amtI16;
      break;
    case OP_OVERRIDING_ROOT_KEY:
      state.pitchKeyCenter = amtI16;
      break;
    case OP_SAMPLE_MODES:
      state.loopMode = (amtU16 & 3) === 3 ? 2 : (amtU16 & 3) === 1 ? 1 : 0;
      break;
    case OP_KEY_RANGE:
      state.loKey = amtU16 & 0xff;
      state.hiKey = (amtU16 >> 8) & 0xff;
      break;
    case OP_VEL_RANGE:
      state.loVel = amtU16 & 0xff;
      state.hiVel = (amtU16 >> 8) & 0xff;
      break;
    case OP_ATTACK_VOL_ENV:
      state.attackTc = amtI16;
      break;
    case OP_HOLD_VOL_ENV:
      state.holdTc = amtI16;
      break;
    case OP_DECAY_VOL_ENV:
      state.decayTc = amtI16;
      break;
    case OP_SUSTAIN_VOL_ENV:
      state.sustainCb = amtI16;
      break;
    case OP_RELEASE_VOL_ENV:
      state.releaseTc = amtI16;
      break;
    default:
      break;
  }
}

export interface LiveZoneSpec {
  loKey: number;
  hiKey: number;
  pitchKeyCenter: number;
  pitchKeyTrack: number;
  transpose: number;
  tune: number;
  sampleRate: number;
  loopMode: number;
  loopStart: number; // frames relative to sample start
  loopEnd: number; // frames relative to sample start
  attenuationDb: number;
  pan: number; // -0.5 .. +0.5
  attackSec: number;
  holdSec: number;
  decaySec: number;
  sustainLevel: number; // 0..1 linear
  releaseSec: number;
  isVorbis: boolean;
  sampleId: number;
  // Byte offsets inside the `smpl` chunk payload
  sampleByteStart: number;
  sampleByteEnd: number;
}

interface CandidateZone {
  pbagIdx: number;
  instId: number;
  ibagIdx: number;
  ibagFirstInInst: number;
  ig0: number;
  ig1: number;
  sampleIdGenIdx: number;
  sampleId: number;
  loKey: number;
  hiKey: number;
  loVel: number;
  hiVel: number;
  panSide: 'L' | 'R' | 'C';
  attenuation: number;
  spec: LiveZoneSpec;
}

interface PitchCluster {
  key: string;
  loKey: number;
  hiKey: number;
  center: number;
  zones: CandidateZone[];
}

interface AnalyzedPreset0 {
  phOff: number;
  pbOff: number;
  pgOff: number;
  igOff: number;
  pb0: number;
  pb1: number;
  smplOff: number;
  smplSz: number;
  candidates: CandidateZone[];
  keptClusters: PitchCluster[];
  selectedVelocity: number;
}

function analyzePreset0(
  bytes: Uint8Array,
  view: DataView,
  targetVelocity: number,
  maxPitchClusters: number,
): AnalyzedPreset0 | null {
  const phdr = findSfChunk(bytes, view, 'phdr');
  const pbag = findSfChunk(bytes, view, 'pbag');
  const pgen = findSfChunk(bytes, view, 'pgen');
  const inst = findSfChunk(bytes, view, 'inst');
  const ibag = findSfChunk(bytes, view, 'ibag');
  const igen = findSfChunk(bytes, view, 'igen');
  const shdr = findSfChunk(bytes, view, 'shdr');
  const smpl = findSfChunk(bytes, view, 'smpl');

  if (!phdr || !pbag || !pgen || !inst || !ibag || !igen || !shdr || !smpl) {
    return null;
  }

  const [phOff, phSz] = phdr;
  const [pbOff] = pbag;
  const [pgOff] = pgen;
  const [inOff] = inst;
  const [ibOff] = ibag;
  const [igOff] = igen;
  const [shOff, shSz] = shdr;
  const [smplOff, smplSz] = smpl;

  const nPh = Math.max(0, Math.floor(phSz / 38) - 1);
  const nSh = Math.max(0, Math.floor(shSz / 46) - 1);
  let p0Idx = -1;
  for (let i = 0; i < nPh; i += 1) {
    const o = phOff + i * 38;
    if (view.getUint16(o + 22, true) === 0 && view.getUint16(o + 20, true) === 0) {
      p0Idx = i;
      break;
    }
  }
  if (p0Idx === -1) return null;

  const pb0 = view.getUint16(phOff + p0Idx * 38 + 24, true);
  const pb1 = view.getUint16(phOff + (p0Idx + 1) * 38 + 24, true);

  let globalP = defaultPresetGenState();
  const candidates: CandidateZone[] = [];

  for (let b = pb0; b < pb1; b += 1) {
    const pg0 = view.getUint16(pbOff + b * 4, true);
    const pg1 = view.getUint16(pbOff + (b + 1) * 4, true);

    const pState: RawGenState = { ...globalP };
    let instId = -1;

    for (let g = pg0; g < pg1; g += 1) {
      const op = view.getUint16(pgOff + g * 4, true);
      const amtU16 = view.getUint16(pgOff + g * 4 + 2, true);
      const amtI16 = view.getInt16(pgOff + g * 4 + 2, true);
      if (op === OP_INSTRUMENT) {
        instId = amtU16;
      } else {
        applyGen(pState, op, amtU16, amtI16);
      }
    }

    if (instId === -1) {
      if (b === pb0) globalP = pState;
      continue;
    }

    const ib0 = view.getUint16(inOff + instId * 22 + 20, true);
    const ib1 = view.getUint16(inOff + (instId + 1) * 22 + 20, true);
    let globalI = defaultInstGenState();

    for (let ib = ib0; ib < ib1; ib += 1) {
      const ig0 = view.getUint16(ibOff + ib * 4, true);
      const ig1 = view.getUint16(ibOff + (ib + 1) * 4, true);

      const iState: RawGenState = { ...globalI };
      let sampleIdGenIdx = -1;
      let sampleId = -1;

      for (let g = ig0; g < ig1; g += 1) {
        const op = view.getUint16(igOff + g * 4, true);
        const amtU16 = view.getUint16(igOff + g * 4 + 2, true);
        const amtI16 = view.getInt16(igOff + g * 4 + 2, true);
        if (op === OP_SAMPLE_ID) {
          sampleIdGenIdx = g;
          sampleId = amtU16;
        } else {
          applyGen(iState, op, amtU16, amtI16);
        }
      }

      if (sampleIdGenIdx === -1) {
        if (ib === ib0) globalI = iState;
        continue;
      }
      if (sampleId < 0 || sampleId >= nSh) continue;

      const loKey = Math.max(pState.loKey, iState.loKey);
      const hiKey = Math.min(pState.hiKey, iState.hiKey);
      const loVel = Math.max(pState.loVel, iState.loVel);
      const hiVel = Math.min(pState.hiVel, iState.hiVel);
      if (loKey > hiKey || loVel > hiVel) continue;

      const sOff = shOff + sampleId * 46;
      const shStart = view.getUint32(sOff + 20, true);
      const shEnd = view.getUint32(sOff + 24, true);
      const shLoopStart = view.getUint32(sOff + 28, true);
      const shLoopEnd = view.getUint32(sOff + 32, true);
      const shRate = view.getUint32(sOff + 36, true);
      const shOrigPitch = bytes[sOff + 40];
      const shPitchCorr = view.getInt8(sOff + 41);
      const shType = view.getUint16(sOff + 44, true);
      if ((shType & 1) === 0 || shRate === 0) continue;

      const isVorbis = (shType & 0x10) !== 0;
      const totalPanRaw = Math.max(-500, Math.min(500, iState.pan + pState.pan));
      const pan = totalPanRaw / 1000;
      const panSide: 'L' | 'R' | 'C' = totalPanRaw <= -150 ? 'L' : totalPanRaw >= 150 ? 'R' : 'C';

      const totalAtt = iState.attenuation + pState.attenuation;
      const sustainCb = Math.max(0, iState.sustainCb + pState.sustainCb);
      const sustainLevel = sustainCb <= 0 ? 1 : Math.pow(10, (-sustainCb / 10) * 0.05);

      let sampleByteStart: number;
      let sampleByteEnd: number;
      let loopStart = iState.loopStart + pState.loopStart + shLoopStart;
      let loopEnd = iState.loopEnd + pState.loopEnd + shLoopEnd;
      if (shLoopEnd > 0) loopEnd -= 1;

      if (isVorbis) {
        sampleByteStart = shStart;
        sampleByteEnd = shEnd;
      } else {
        const frameStart = shStart + iState.offset + pState.offset;
        const frameEnd = shEnd + iState.end + pState.end;
        sampleByteStart = frameStart * 2;
        sampleByteEnd = frameEnd * 2;
        if (loopStart > 0) loopStart = Math.max(0, loopStart - frameStart);
        if (loopEnd > 0) loopEnd = Math.max(0, loopEnd - frameStart);
      }

      if (sampleByteEnd <= sampleByteStart || sampleByteEnd > smplSz) continue;

      const spec: LiveZoneSpec = {
        loKey,
        hiKey,
        pitchKeyCenter: iState.pitchKeyCenter === -1 ? shOrigPitch : iState.pitchKeyCenter,
        pitchKeyTrack: iState.pitchKeyTrack + pState.pitchKeyTrack || 100,
        transpose: iState.transpose + pState.transpose,
        tune: iState.tune + pState.tune + shPitchCorr,
        sampleRate: shRate,
        loopMode: iState.loopMode,
        loopStart: Math.max(0, loopStart),
        loopEnd: Math.max(0, loopEnd),
        attenuationDb: totalAtt * 0.1,
        pan,
        attackSec: timecentsToSecs(iState.attackTc + pState.attackTc),
        holdSec: timecentsToSecs(iState.holdTc + pState.holdTc),
        decaySec: Math.max(0.05, timecentsToSecs(iState.decayTc + pState.decayTc)),
        sustainLevel,
        releaseSec: Math.max(0.08, timecentsToSecs(iState.releaseTc + pState.releaseTc)),
        isVorbis,
        sampleId,
        sampleByteStart,
        sampleByteEnd,
      };

      candidates.push({
        pbagIdx: b,
        instId,
        ibagIdx: ib,
        ibagFirstInInst: ib0,
        ig0,
        ig1,
        sampleIdGenIdx,
        sampleId,
        loKey,
        hiKey,
        loVel,
        hiVel,
        panSide,
        attenuation: totalAtt,
        spec,
      });
    }
  }

  if (candidates.length === 0) return null;

  const coverageForVel = (vel: number): number => {
    let covered = 0;
    for (let k = 21; k <= 108; k += 1) {
      if (candidates.some((z) => k >= z.loKey && k <= z.hiKey && vel >= z.loVel && vel <= z.hiVel)) {
        covered += 1;
      }
    }
    return covered;
  };

  let chosenVel = targetVelocity;
  let bestCov = coverageForVel(targetVelocity);
  if (bestCov < 60) {
    for (const v of [100, 90, 80, 110, 64, 127, 48]) {
      const cov = coverageForVel(v);
      if (cov > bestCov) {
        bestCov = cov;
        chosenVel = v;
      }
    }
  }

  const velMatched = candidates.filter(
    (z) => chosenVel >= z.loVel && chosenVel <= z.hiVel && z.hiKey >= 18 && z.loKey <= 112,
  );
  const working = velMatched.length > 0 ? velMatched : candidates;

  // Deduplicate overlapping crossfade layers at the same (loKey, hiKey, panSide)
  const bestByKeyAndSide = new Map<string, CandidateZone>();
  for (const z of working) {
    const k = `${z.loKey}:${z.hiKey}:${z.panSide}`;
    const prev = bestByKeyAndSide.get(k);
    if (!prev || z.attenuation < prev.attenuation) {
      bestByKeyAndSide.set(k, z);
    }
  }

  const clusterMap = new Map<string, PitchCluster>();
  for (const z of bestByKeyAndSide.values()) {
    const k = `${z.loKey}:${z.hiKey}`;
    let cl = clusterMap.get(k);
    if (!cl) {
      cl = {
        key: k,
        loKey: z.loKey,
        hiKey: z.hiKey,
        center: (z.loKey + z.hiKey) / 2,
        zones: [],
      };
      clusterMap.set(k, cl);
    }
    cl.zones.push(z);
  }

  const sortedClusters = Array.from(clusterMap.values()).sort(
    (a, b) => a.center - b.center || a.loKey - b.loKey,
  );

  let keptClusters: PitchCluster[];
  if (sortedClusters.length <= maxPitchClusters) {
    keptClusters = sortedClusters;
  } else {
    keptClusters = [];
    const lastIdx = sortedClusters.length - 1;
    const picked = new Set<number>();
    for (let i = 0; i < maxPitchClusters; i += 1) {
      const idx = Math.round((i * lastIdx) / (maxPitchClusters - 1));
      if (!picked.has(idx)) {
        picked.add(idx);
        keptClusters.push(sortedClusters[idx]);
      }
    }
  }

  return {
    phOff,
    pbOff,
    pgOff,
    igOff,
    pb0,
    pb1,
    smplOff,
    smplSz,
    candidates,
    keptClusters,
    selectedVelocity: chosenVel,
  };
}

function disableIbag(
  view: DataView,
  igOff: number,
  ig0: number,
  ig1: number,
  sampleIdGenIdx: number,
  isFirstBagOfInst: boolean,
): void {
  if (isFirstBagOfInst) {
    for (let g = ig0; g < ig1; g += 1) {
      view.setUint16(igOff + g * 4, OP_NOOP, true);
      view.setUint16(igOff + g * 4 + 2, 0, true);
    }
  } else {
    view.setUint16(igOff + sampleIdGenIdx * 4, OP_NOOP, true);
    view.setUint16(igOff + sampleIdGenIdx * 4 + 2, 0, true);
  }
}

export interface ExtractedLiveSpecs {
  smplOffset: number;
  clusters: LiveZoneSpec[][];
  hasVorbis: boolean;
  selectedVelocity: number;
}

/**
 * Extracts resolved single-velocity-layer zone specs without decoding sample audio yet.
 */
export function extractLiveZoneSpecs(
  preparedBytes: Uint8Array,
  targetVelocity = 96,
  maxPitchClusters = 24,
): ExtractedLiveSpecs | null {
  const view = new DataView(
    preparedBytes.buffer,
    preparedBytes.byteOffset,
    preparedBytes.byteLength,
  );
  const info = analyzePreset0(preparedBytes, view, targetVelocity, maxPitchClusters);
  if (!info) return null;

  const clusters = info.keptClusters.map((cl) => cl.zones.map((z) => z.spec));
  const hasVorbis = clusters.some((cl) => cl.some((s) => s.isVorbis));

  return {
    smplOffset: info.smplOff,
    clusters,
    hasVorbis,
    selectedVelocity: info.selectedVelocity,
  };
}

export interface PruneLiveSummary {
  bytes: Uint8Array;
  totalZones: number;
  keptZones: number;
  keptClusters: number;
  totalClusters: number;
  selectedVelocity: number;
}

/**
 * Returns a copy of `preparedBytes` pruned so Preset 0:0 only decodes the selected
 * single-velocity-layer clusters (optionally restricted to `clusterSlice = [start, end)`
 * for incremental chunked decoding on browsers without native Ogg Vorbis decodeAudioData).
 */
export function pruneSoundFontForLiveKeyboard(
  preparedBytes: Uint8Array,
  targetVelocity = 96,
  maxPitchClusters = 24,
  clusterSlice?: [number, number],
): PruneLiveSummary {
  const out = new Uint8Array(preparedBytes);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  const info = analyzePreset0(out, view, targetVelocity, maxPitchClusters);

  if (!info) {
    return {
      bytes: out,
      totalZones: 0,
      keptZones: 0,
      keptClusters: 0,
      totalClusters: 0,
      selectedVelocity: targetVelocity,
    };
  }

  const targetClusters = clusterSlice
    ? info.keptClusters.slice(clusterSlice[0], clusterSlice[1])
    : info.keptClusters;

  const keptInstBags = new Set<string>();
  const keptPbags = new Set<number>();
  for (const cl of targetClusters) {
    for (const z of cl.zones) {
      keptInstBags.add(`${z.instId}:${z.ibagIdx}`);
      keptPbags.add(z.pbagIdx);
    }
  }

  for (let b = info.pb0; b < info.pb1; b += 1) {
    if (keptPbags.has(b)) continue;
    const pg0 = view.getUint16(info.pbOff + b * 4, true);
    const pg1 = view.getUint16(info.pbOff + (b + 1) * 4, true);
    let instGenIdx = -1;
    for (let g = pg0; g < pg1; g += 1) {
      if (view.getUint16(info.pgOff + g * 4, true) === OP_INSTRUMENT) {
        instGenIdx = g;
        break;
      }
    }
    if (instGenIdx === -1) continue;
    if (b === info.pb0) {
      for (let g = pg0; g < pg1; g += 1) {
        view.setUint16(info.pgOff + g * 4, OP_NOOP, true);
        view.setUint16(info.pgOff + g * 4 + 2, 0, true);
      }
    } else {
      view.setUint16(info.pgOff + instGenIdx * 4, OP_NOOP, true);
      view.setUint16(info.pgOff + instGenIdx * 4 + 2, 0, true);
    }
  }

  const disabledInstBags = new Set<string>();
  for (const z of info.candidates) {
    const ibKey = `${z.instId}:${z.ibagIdx}`;
    if (keptInstBags.has(ibKey) || disabledInstBags.has(ibKey)) continue;
    disabledInstBags.add(ibKey);
    disableIbag(
      view,
      info.igOff,
      z.ig0,
      z.ig1,
      z.sampleIdGenIdx,
      z.ibagIdx === z.ibagFirstInInst,
    );
  }

  return {
    bytes: out,
    totalZones: info.candidates.length,
    keptZones: keptInstBags.size,
    keptClusters: targetClusters.length,
    totalClusters: info.keptClusters.length,
    selectedVelocity: info.selectedVelocity,
  };
}
