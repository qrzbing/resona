import { toNumber } from './fraction';
import {
  gmProgramToAlphaTex,
  keyFifthsToAlphaTex,
  midiToDrumArticulation,
  normalizeDynamic,
  pitchAndTpcToAlphaTex,
  resolveTabStringAndFret,
} from './pitch';
import type {
  MsczBeatIR,
  MsczClef,
  MsczJumpKind,
  MsczMasterBarIR,
  MsczNoteIR,
  MsczPartIR,
  MsczPedalMarkerIR,
  MsczScoreIR,
  MsczStaffIR,
  MsczStaffMeasureIR,
  MsczVoiceIR,
  Rational,
} from './types';

export interface EmitMsczOptions {
  selectedTrackIndices?: number[];
  unrollRepeats?: boolean;
}

export interface EmitMsczResult {
  alphaTex: string;
  warnings: string[];
  stats: {
    trackCount: number;
    barCount: number;
    originalBarCount: number;
    unrolledRepeats: boolean;
    noteCount: number;
    pedalCount: number;
  };
}

const MAX_UNROLLED_BARS = 800;
const MAX_MELODIC_CHANNELS = 15;
const VALID_DURATIONS = [1, 2, 4, 8, 16, 32, 64] as const;
const VALID_TS_DENOMS = [1, 2, 4, 8, 16, 32] as const;
const DEFAULT_GUITAR_TUNING = [64, 59, 55, 50, 45, 40] as const;
const DEFAULT_BASS_TUNING = [43, 38, 33, 28] as const;

const STANDARD_TUPLET_NORMAL: Readonly<Record<number, number>> = {
  3: 2,
  5: 4,
  6: 4,
  7: 4,
  9: 8,
  10: 8,
  12: 8,
};

interface EffectiveTimeSig {
  num: number;
  den: number;
  common: boolean;
}

// ---------------------------------------------------------------------------
// IR-level repeat / volta / jump linear unroller
// ---------------------------------------------------------------------------

interface JumpDefinition {
  jump: MsczJumpKind;
  target: MsczJumpKind | null;
  playUntil: MsczJumpKind | null;
  continueAt: MsczJumpKind | null;
}

const JUMP_DEFINITIONS: readonly JumpDefinition[] = [
  { jump: 'dacapo', target: null, playUntil: null, continueAt: null },
  { jump: 'dacapoalcoda', target: null, playUntil: 'dacoda', continueAt: 'coda' },
  { jump: 'dacapoalfine', target: null, playUntil: 'fine', continueAt: null },
  { jump: 'dalsegno', target: 'segno', playUntil: null, continueAt: null },
  { jump: 'dalsegnoalcoda', target: 'segno', playUntil: 'dacoda', continueAt: 'coda' },
  { jump: 'dalsegnoalfine', target: 'segno', playUntil: 'fine', continueAt: null },
];

interface RepeatGroupIR {
  openingIdx: number;
  closingIndices: number[];
  closingRequiredPasses: number[];
  barIndices: number[];
  isClosed: boolean;
  hasAlternateEndings: boolean;
}

function voltaMask(endings?: readonly number[]): number {
  if (!endings || endings.length === 0) return 0;
  let mask = 0;
  for (const n of endings) {
    if (Number.isInteger(n) && n >= 1 && n <= 31) {
      mask |= 1 << (n - 1);
    }
  }
  return mask;
}

function maxVoltaEnding(mask: number): number {
  let highest = 0;
  let bit = 1;
  for (let n = 1; n <= 31; n++) {
    if ((mask & bit) !== 0) highest = n;
    bit <<= 1;
  }
  return highest;
}

function buildRepeatGroups(masterBars: readonly MsczMasterBarIR[]): (RepeatGroupIR | null)[] {
  const barGroups: (RepeatGroupIR | null)[] = new Array(masterBars.length).fill(null);
  const openedGroups: RepeatGroupIR[] = [];
  let current: RepeatGroupIR | null = null;
  let properlyOpened = 0;

  const makeGroup = (openingIdx: number): RepeatGroupIR => ({
    openingIdx,
    closingIndices: [],
    closingRequiredPasses: [],
    barIndices: [],
    isClosed: false,
    hasAlternateEndings: false,
  });

  for (let i = 0; i < masterBars.length; i++) {
    const mb = masterBars[i];
    if (mb.isRepeatStart) {
      if (current?.isClosed) {
        openedGroups.pop();
        properlyOpened = Math.max(0, properlyOpened - 1);
      }
      current = makeGroup(i);
      openedGroups.push(current);
      properlyOpened += 1;
    } else if (!current) {
      current = makeGroup(i);
      openedGroups.push(current);
    }

    current.barIndices.push(i);
    barGroups[i] = current;
    if (voltaMask(mb.voltaEndings) !== 0) {
      current.hasAlternateEndings = true;
    }

    if ((mb.repeatCount ?? 0) >= 2) {
      current.closingIndices.push(i);
      current.isClosed = true;
      if (properlyOpened > 1) {
        openedGroups.pop();
        properlyOpened -= 1;
        current = openedGroups.length > 0 ? openedGroups[openedGroups.length - 1] : null;
      }
    }
  }

  // Precompute required passes per closing bar (handles MuseScore multi-volta where each closing has repeatCount=2)
  const seenGroups = new Set<RepeatGroupIR>();
  for (const g of barGroups) {
    if (!g || seenGroups.has(g)) continue;
    seenGroups.add(g);

    let runningMask = 0;
    const maskByBar = new Map<number, number>();
    for (const barIdx of g.barIndices) {
      const m = voltaMask(masterBars[barIdx].voltaEndings);
      if (m !== 0) runningMask = m;
      maskByBar.set(barIdx, runningMask);
    }

    g.closingRequiredPasses = g.closingIndices.map((closingIdx) => {
      const rc = Math.max(2, Math.round(masterBars[closingIdx].repeatCount ?? 2));
      const endingMax = g.hasAlternateEndings ? maxVoltaEnding(maskByBar.get(closingIdx) ?? 0) : 0;
      return Math.max(rc - 1, endingMax);
    });
  }

  return barGroups;
}

class RepeatFrame {
  readonly group: RepeatGroupIR;
  private pass = 0;
  private readonly iterations: number[];
  private currentEndings = 0;

  constructor(group: RepeatGroupIR, finalPass: boolean) {
    this.group = group;
    this.iterations = group.closingRequiredPasses.map((req) => (finalPass ? req : 0));
    if (finalPass) {
      for (const req of group.closingRequiredPasses) {
        if (req > this.pass) this.pass = req;
      }
    }
  }

  isPlayed(mb: MsczMasterBarIR): boolean {
    let mask = voltaMask(mb.voltaEndings);
    if (mask === 0) mask = this.currentEndings;
    else this.currentEndings = mask;
    return mask === 0 || (mask & (1 << this.pass)) !== 0;
  }

  onClosing(closingIdx: number, played: boolean): 0 | 1 | 2 {
    const closings = this.group.closingIndices;
    const pos = closings.indexOf(closingIdx);
    if (pos === -1) return 0;
    const isLastClosing = pos === closings.length - 1;
    const requiredPasses = this.group.closingRequiredPasses[pos];

    if (this.group.hasAlternateEndings) {
      if (!played && !isLastClosing) return 0;
      if (this.pass < requiredPasses) {
        this.pass += 1;
        this.currentEndings = 0;
        return 1;
      }
      return isLastClosing ? 2 : 0;
    }

    if (this.iterations[pos] < requiredPasses) {
      this.iterations[pos] += 1;
      for (let i = 0; i < pos; i++) this.iterations[i] = 0;
      this.currentEndings = 0;
      return 1;
    }
    return isLastClosing ? 2 : 0;
  }

  willRepeat(barIdx: number): boolean {
    const closings = this.group.closingIndices;
    for (let i = 0; i < closings.length; i++) {
      if (closings[i] >= barIdx) {
        const done = this.group.hasAlternateEndings ? this.pass : this.iterations[i];
        if (done < this.group.closingRequiredPasses[i]) return true;
      }
    }
    return false;
  }
}

function computeUnrolledBarIndices(
  masterBars: readonly MsczMasterBarIR[],
  maxBars = MAX_UNROLLED_BARS,
): { indices: number[]; truncated: boolean } {
  const barCount = masterBars.length;
  if (barCount === 0) return { indices: [], truncated: false };

  const barGroups = buildRepeatGroups(masterBars);
  const indices: number[] = [];
  let repeatStack: RepeatFrame[] = [];
  let activeJump: JumpDefinition | null = null;
  const takenJumps = new Set<number>();

  const hasJump = (barIdx: number, kind: MsczJumpKind): boolean => {
    const jumps = masterBars[barIdx].jumps;
    return jumps !== undefined && jumps.includes(kind);
  };

  const findJumpDir = (fromIdx: number, target: MsczJumpKind, step: number): number => {
    for (let i = fromIdx; i >= 0 && i < barCount; i += step) {
      if (hasJump(i, target)) return i;
    }
    return -1;
  };

  const findJumpTarget = (
    fromIdx: number,
    target: MsczJumpKind,
    backwardsFirst: boolean,
  ): number => {
    const step = backwardsFirst ? -1 : 1;
    const hit = findJumpDir(fromIdx, target, step);
    return hit !== -1 ? hit : findJumpDir(fromIdx, target, -step);
  };

  let index = 0;
  let steps = 0;
  const maxSteps = Math.max(maxBars * 8, barCount * 16);
  let truncated = false;

  while (index < barCount) {
    if (indices.length >= maxBars || steps >= maxSteps) {
      truncated = true;
      break;
    }
    steps += 1;

    const mb = masterBars[index];
    const group = barGroups[index];
    if (
      group &&
      group.isClosed &&
      group.closingIndices.length > 0 &&
      !repeatStack.some((r) => r.group === group)
    ) {
      const lastClosingIdx = group.closingIndices[group.closingIndices.length - 1];
      const isWithinRepeat = index <= lastClosingIdx;
      if (index === group.openingIdx || (activeJump !== null && isWithinRepeat)) {
        repeatStack.push(new RepeatFrame(group, activeJump !== null));
      }
    }

    const activeRepeat = repeatStack.length > 0 ? repeatStack[repeatStack.length - 1] : null;
    const shouldPlay = activeRepeat === null || activeRepeat.isPlayed(mb);
    if (shouldPlay) {
      indices.push(index);
    }

    // Check D.C. / D.S. / Coda / Fine jumps
    let jumpedByDirection = false;
    if (shouldPlay && mb.jumps && mb.jumps.length > 0) {
      if (activeJump === null) {
        if (!takenJumps.has(index) && !repeatStack.some((r) => r.willRepeat(index))) {
          for (const def of JUMP_DEFINITIONS) {
            if (!mb.jumps.includes(def.jump)) continue;
            const targetIdx =
              def.target === null ? 0 : findJumpTarget(index, def.target, true);
            if (targetIdx === -1) continue;
            takenJumps.add(index);
            activeJump = def;
            repeatStack = [];
            index = targetIdx;
            jumpedByDirection = true;
            break;
          }
        }
      } else if (activeJump.playUntil !== null && mb.jumps.includes(activeJump.playUntil)) {
        if (activeJump.continueAt === null) {
          index = barCount;
          jumpedByDirection = true;
        } else {
          const codaIdx = findJumpTarget(index, activeJump.continueAt, false);
          if (codaIdx !== -1) {
            activeJump = null;
            repeatStack = [];
            index = codaIdx;
            jumpedByDirection = true;
          }
        }
      }
    }
    if (jumpedByDirection) continue;

    if (repeatStack.length > 0 && (mb.repeatCount ?? 0) >= 2) {
      const top = repeatStack[repeatStack.length - 1];
      const action = top.onClosing(index, shouldPlay);
      if (action === 1) {
        index = top.group.openingIdx;
        continue;
      }
      if (action === 2) {
        repeatStack.pop();
      }
    }

    index += 1;
  }

  return { indices, truncated };
}

// ---------------------------------------------------------------------------
// Formatting helpers
// ---------------------------------------------------------------------------

function normalizeText(raw?: string): string {
  if (!raw) return '';
  return raw.replace(/\r\n?|\n/g, ' ').replace(/\s+/g, ' ').trim();
}

function escapeString(raw: string): string {
  return normalizeText(raw).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function stripScoreExtension(fileName: string): string {
  return fileName.replace(/\.(mscz|mscx)$/i, '').trim();
}

function sanitizeBpm(bpm: number): number {
  if (!Number.isFinite(bpm) || bpm <= 0) return 120;
  return Math.max(1, Math.min(999, Math.round(bpm * 100) / 100));
}

function formatNumber(n: number, decimals = 4): string {
  const factor = 10 ** decimals;
  const rounded = Math.round(n * factor) / factor;
  if (Object.is(rounded, -0) || rounded === 0) return '0';
  return String(rounded);
}

function snapDurationDenom(denom: number): number {
  if (!Number.isFinite(denom) || denom <= 0) return 4;
  let best: number = VALID_DURATIONS[0];
  let bestDist = Infinity;
  for (const d of VALID_DURATIONS) {
    const dist = Math.abs(Math.log2(denom) - Math.log2(d));
    if (dist < bestDist) {
      bestDist = dist;
      best = d;
    }
  }
  return best;
}

function sanitizeTimeSig(
  ts?: MsczMasterBarIR['timeSig'],
  fallback: EffectiveTimeSig = { num: 4, den: 4, common: false },
): EffectiveTimeSig {
  if (!ts) return fallback;
  const num = Number.isFinite(ts.num) ? Math.max(1, Math.min(32, Math.round(ts.num))) : 4;
  let den: number = 4;
  if (Number.isFinite(ts.den) && ts.den > 0) {
    let bestDist = Infinity;
    for (const d of VALID_TS_DENOMS) {
      const dist = Math.abs(Math.log2(ts.den) - Math.log2(d));
      if (dist < bestDist) {
        bestDist = dist;
        den = d;
      }
    }
  }
  // alphaTab 1.9.0 accepts `\ts common` for 4/4 common time, and `\ts (N D)` otherwise (`\ts cut` is invalid)
  const common = Boolean(ts.common) && num === 4 && den === 4;
  return { num, den, common };
}

function sameTimeSig(a: EffectiveTimeSig, b: EffectiveTimeSig): boolean {
  return a.num === b.num && a.den === b.den && a.common === b.common;
}

function formatTimeSig(ts: EffectiveTimeSig): string {
  return ts.common ? '\\ts common' : `\\ts (${ts.num} ${ts.den})`;
}

function formatTuplet(tuplet?: { actual: number; normal: number }): string | null {
  if (!tuplet) return null;
  const actual = Math.round(tuplet.actual);
  const normal = Math.round(tuplet.normal);
  if (!Number.isFinite(actual) || !Number.isFinite(normal) || actual <= 1 || normal < 1) {
    return null;
  }
  if (actual === normal) return null;
  if (STANDARD_TUPLET_NORMAL[actual] === normal) {
    return `tu ${actual}`;
  }
  return `tu (${actual} ${normal})`;
}

function fallbackRestForLength(actualLength: Rational): { denom: number; dots: number } {
  const val = toNumber(actualLength);
  if (!Number.isFinite(val) || val <= 0) return { denom: 1, dots: 0 };
  const candidates: readonly { denom: number; dots: number; len: number }[] = [
    { denom: 1, dots: 0, len: 1 },
    { denom: 2, dots: 1, len: 0.75 },
    { denom: 2, dots: 0, len: 0.5 },
    { denom: 4, dots: 1, len: 0.375 },
    { denom: 4, dots: 0, len: 0.25 },
    { denom: 8, dots: 1, len: 0.1875 },
    { denom: 8, dots: 0, len: 0.125 },
    { denom: 16, dots: 0, len: 0.0625 },
  ];
  let best = candidates[0];
  let bestDist = Infinity;
  for (const c of candidates) {
    const dist = Math.abs(c.len - val);
    if (dist < bestDist) {
      bestDist = dist;
      best = c;
    }
  }
  return { denom: best.denom, dots: best.dots };
}

// ---------------------------------------------------------------------------
// Precomputation: effective state, tie healing, slurs, hybrid pedals
// ---------------------------------------------------------------------------

interface PrecomputedMasterState {
  effTimeSigs: EffectiveTimeSig[];
  effTempoBpms: number[];
}

function precomputeMasterState(ir: MsczScoreIR): PrecomputedMasterState {
  const effTimeSigs: EffectiveTimeSig[] = [];
  const effTempoBpms: number[] = [];
  let curTs: EffectiveTimeSig = { num: 4, den: 4, common: false };
  let curBpm = sanitizeBpm(ir.initialTempoBpm);

  for (const mb of ir.masterBars) {
    if (mb.timeSig) curTs = sanitizeTimeSig(mb.timeSig, curTs);
    if (mb.tempoBpm !== undefined && Number.isFinite(mb.tempoBpm) && mb.tempoBpm > 0) {
      curBpm = sanitizeBpm(mb.tempoBpm);
    }
    effTimeSigs.push(curTs);
    effTempoBpms.push(curBpm);
  }
  return { effTimeSigs, effTempoBpms };
}

interface PrecomputedStaffState {
  effClefs: MsczClef[];
  effKeyFifths: number[];
  measureByBar: Map<number, MsczStaffMeasureIR>;
}

function precomputeStaffState(
  staff: MsczStaffIR,
  barCount: number,
): PrecomputedStaffState {
  const measureByBar = new Map<number, MsczStaffMeasureIR>();
  for (let i = 0; i < staff.measures.length; i++) {
    const m = staff.measures[i];
    measureByBar.set(m.barIndex ?? i, m);
  }

  const effClefs: MsczClef[] = [];
  const effKeyFifths: number[] = [];
  let curClef: MsczClef = staff.defaultClef ?? (staff.kind === 'percussion' ? 'neutral' : 'G2');
  let curKey = 0;

  for (let i = 0; i < barCount; i++) {
    const m = measureByBar.get(i) ?? staff.measures[i];
    if (m?.clef) curClef = m.clef;
    if (m?.keyFifths !== undefined && Number.isFinite(m.keyFifths)) {
      curKey = Math.max(-7, Math.min(7, Math.trunc(m.keyFifths)));
    }
    effClefs.push(curClef);
    effKeyFifths.push(curKey);
  }

  return { effClefs, effKeyFifths, measureByBar };
}

function getVoiceBeats(measure: MsczStaffMeasureIR | undefined, voiceIndex: number): MsczBeatIR[] {
  if (!measure) return [];
  const voice: MsczVoiceIR | undefined = measure.voices.find((v) => v.voiceIndex === voiceIndex);
  return voice?.beats ?? [];
}

function computeActiveVoiceIndices(
  staff: MsczStaffIR,
  measureByBar: Map<number, MsczStaffMeasureIR>,
  unrolledIndices: readonly number[],
): number[] {
  const active = new Set<number>([0]);
  for (const origIdx of unrolledIndices) {
    const m = measureByBar.get(origIdx) ?? staff.measures[origIdx];
    if (!m) continue;
    for (const v of m.voices) {
      if (v.voiceIndex === 0) continue;
      if (v.beats.some((b) => !b.isRest && b.notes.length > 0)) {
        active.add(v.voiceIndex);
      }
    }
  }
  return Array.from(active).sort((a, b) => a - b);
}

function precomputeVoiceEntryDynamics(
  staff: MsczStaffIR,
  measureByBar: Map<number, MsczStaffMeasureIR>,
  barCount: number,
  voiceIndex: number,
): (string | undefined)[] {
  const entry: (string | undefined)[] = [];
  let curDyn: string | undefined = undefined;
  for (let i = 0; i < barCount; i++) {
    entry.push(curDyn);
    const beats = getVoiceBeats(measureByBar.get(i) ?? staff.measures[i], voiceIndex);
    for (const b of beats) {
      const norm = normalizeDynamic(b.dynamic);
      if (norm) curDyn = norm;
    }
  }
  return entry;
}

interface EmittedNotePlan {
  note: MsczNoteIR;
  healedTie: boolean;
  slurIds: string[];
}

interface EmittedBeatPlan {
  beat: MsczBeatIR;
  notes: EmittedNotePlan[];
  pedalUp: boolean;
  pedalDown: boolean;
  pedalEnd: boolean;
  restoredDynamic?: string;
}

interface EmittedBarVoicePlan {
  beats: EmittedBeatPlan[];
  barPedals: MsczPedalMarkerIR[];
  isEmptySecondary: boolean;
}

function sortAndDedupPedals(pedals: readonly MsczPedalMarkerIR[]): MsczPedalMarkerIR[] {
  const sorted = pedals
    .filter((p) => Number.isFinite(p.ratio))
    .map((p) => ({
      ratio: Math.max(0, Math.min(1, p.ratio)),
      type: p.type,
    }))
    .sort((a, b) => {
      if (Math.abs(a.ratio - b.ratio) <= 1e-4) {
        if (a.type === b.type) return 0;
        return a.type === 'up' ? -1 : 1;
      }
      return a.ratio - b.ratio;
    });

  const deduped: MsczPedalMarkerIR[] = [];
  for (const p of sorted) {
    const prev = deduped[deduped.length - 1];
    if (prev && prev.type === p.type && Math.abs(prev.ratio - p.ratio) <= 1e-4) {
      continue;
    }
    deduped.push(p);
  }
  return deduped;
}

function attachHybridPedals(
  rawPedals: readonly MsczPedalMarkerIR[],
  beatPlans: EmittedBeatPlan[],
  actualLength: Rational,
  fallbackTs: EffectiveTimeSig,
): MsczPedalMarkerIR[] {
  if (rawPedals.length === 0) return [];
  const sorted = sortAndDedupPedals(rawPedals);

  const rawBarLen = toNumber(actualLength);
  const barLen =
    Number.isFinite(rawBarLen) && rawBarLen > 0 ? rawBarLen : fallbackTs.num / fallbackTs.den;

  const nonGrace: { plan: EmittedBeatPlan; ratio: number }[] = [];
  for (const plan of beatPlans) {
    if (plan.beat.grace) continue;
    nonGrace.push({
      plan,
      ratio: toNumber(plan.beat.offset) / barLen,
    });
  }

  // Try to align EVERY pedal event in this bar to Voice 0 beat onsets / bar end.
  // Important: alphaTab 1.9's Bar.finish() runs before beat-level pedal ratios are resolved
  // (using 0.001*idx placeholders), so mixing bar-level `\spd`/`\spu` and beat-level `{spd}`/`{spu}`
  // in the same bar causes alphaTab to drop beat-level markers whose placeholder <= bar-level ratio.
  // Therefore, per bar: either all events attach cleanly to Voice 0 beats, or the bar emits all
  // events chronologically as bar-level `\spu`/`\spd` metadata.
  const assignments: { plan: EmittedBeatPlan; kind: 'up' | 'down' | 'end' }[] = [];
  let allAligned = true;

  for (const ev of sorted) {
    if (ev.type === 'up' && ev.ratio >= 0.999) {
      if (nonGrace.length > 0) {
        assignments.push({ plan: nonGrace[nonGrace.length - 1].plan, kind: 'end' });
      } else {
        allAligned = false;
        break;
      }
      continue;
    }

    let bestMatch: EmittedBeatPlan | null = null;
    let bestDist = Infinity;
    for (const candidate of nonGrace) {
      const dist = Math.abs(candidate.ratio - ev.ratio);
      if (dist <= 1e-3 && dist < bestDist) {
        bestDist = dist;
        bestMatch = candidate.plan;
      }
    }

    if (bestMatch) {
      assignments.push({ plan: bestMatch, kind: ev.type });
    } else {
      allAligned = false;
      break;
    }
  }

  if (allAligned) {
    for (const a of assignments) {
      if (a.kind === 'down') a.plan.pedalDown = true;
      else if (a.kind === 'up') a.plan.pedalUp = true;
      else a.plan.pedalEnd = true;
    }
    return [];
  }

  // Fallback to chronological bar-level metadata for this bar (absorbing any pre-set beat flags)
  const combined: MsczPedalMarkerIR[] = [...sorted];
  for (const entry of nonGrace) {
    if (entry.plan.pedalUp) {
      combined.push({ ratio: entry.ratio, type: 'up' });
      entry.plan.pedalUp = false;
    }
    if (entry.plan.pedalDown) {
      combined.push({ ratio: entry.ratio, type: 'down' });
      entry.plan.pedalDown = false;
    }
    if (entry.plan.pedalEnd) {
      combined.push({ ratio: 1, type: 'up' });
      entry.plan.pedalEnd = false;
    }
  }
  return sortAndDedupPedals(combined);
}

function lastSoundingMidisOfBar(
  barPlan: EmittedBarVoicePlan | undefined,
): Set<number> | null {
  if (!barPlan || barPlan.beats.length === 0) return null;
  for (let i = barPlan.beats.length - 1; i >= 0; i--) {
    const b = barPlan.beats[i].beat;
    if (b.grace) continue;
    if (b.isRest || b.notes.length === 0) return null;
    return new Set(b.notes.map((n) => n.midi));
  }
  return null;
}

function buildVoicePlans(
  staff: MsczStaffIR,
  measureByBar: Map<number, MsczStaffMeasureIR>,
  masterBars: readonly MsczMasterBarIR[],
  effTimeSigs: readonly EffectiveTimeSig[],
  unrolledIndices: readonly number[],
  voiceIndex: number,
  isSecondaryVoice: boolean,
  slurCounter: { next: number },
): EmittedBarVoicePlan[] {
  const entryDynamics = precomputeVoiceEntryDynamics(
    staff,
    measureByBar,
    masterBars.length,
    voiceIndex,
  );
  const plans: EmittedBarVoicePlan[] = [];
  const openSlurs = new Map<string, EmittedNotePlan>();

  for (let k = 0; k < unrolledIndices.length; k++) {
    const origIdx = unrolledIndices[k];
    const measure = measureByBar.get(origIdx) ?? staff.measures[origIdx];
    const rawBeats = getVoiceBeats(measure, voiceIndex);
    const hasSounding = rawBeats.some((b) => !b.isRest && b.notes.length > 0);

    if (isSecondaryVoice && !hasSounding) {
      plans.push({ beats: [], barPedals: [], isEmptySecondary: true });
      continue;
    }

    const isBoundary = k === 0 || origIdx !== unrolledIndices[k - 1] + 1;
    const prevMidis = isBoundary ? lastSoundingMidisOfBar(plans[k - 1]) : null;
    const beatPlans: EmittedBeatPlan[] = [];
    let seenNonGrace = false;

    for (const beat of rawBeats) {
      const checkTieBoundary = isBoundary && !seenNonGrace;
      if (!beat.grace) seenNonGrace = true;

      const notePlans: EmittedNotePlan[] = [];
      for (const note of beat.notes) {
        const healedTie = Boolean(
          note.isTieDestination &&
            checkTieBoundary &&
            (!prevMidis || !prevMidis.has(note.midi)),
        );
        const notePlan: EmittedNotePlan = { note, healedTie, slurIds: [] };

        if (note.slurDestIds) {
          for (const rawId of note.slurDestIds) {
            const origin = openSlurs.get(rawId);
            if (origin) {
              openSlurs.delete(rawId);
              const freshId = `s${slurCounter.next++}`;
              origin.slurIds.push(freshId);
              notePlan.slurIds.push(freshId);
            }
          }
        }
        if (note.slurOriginIds) {
          for (const rawId of note.slurOriginIds) {
            openSlurs.set(rawId, notePlan);
          }
        }

        notePlans.push(notePlan);
      }

      beatPlans.push({
        beat,
        notes: notePlans,
        pedalUp: Boolean(beat.pedalUp),
        pedalDown: Boolean(beat.pedalDown),
        pedalEnd: Boolean(beat.pedalEnd),
      });
    }

    // Restore effective dynamic across backward/non-sequential jumps if first beat has no explicit dynamic
    if (isBoundary && k > 0 && beatPlans.length > 0 && !normalizeDynamic(beatPlans[0].beat.dynamic)) {
      beatPlans[0].restoredDynamic = entryDynamics[origIdx];
    }

    // Hybrid sustain pedal placement on Voice 0 only
    let barPedals: MsczPedalMarkerIR[] = [];
    if (!isSecondaryVoice && measure && measure.pedals.length > 0) {
      barPedals = attachHybridPedals(
        measure.pedals,
        beatPlans,
        masterBars[origIdx].actualLength,
        effTimeSigs[origIdx],
      );
    }

    plans.push({
      beats: beatPlans,
      barPedals,
      isEmptySecondary: false,
    });
  }

  return plans;
}

// ---------------------------------------------------------------------------
// Note & Beat alphaTex emission
// ---------------------------------------------------------------------------

function resolveTabTuning(staff: MsczStaffIR, part: MsczPartIR): readonly number[] {
  if (staff.tuningHighToLow && staff.tuningHighToLow.length > 0) {
    return staff.tuningHighToLow;
  }
  return part.instrumentFamily === 'bass' ? DEFAULT_BASS_TUNING : DEFAULT_GUITAR_TUNING;
}

function emitNoteToken(
  notePlan: EmittedNotePlan,
  staff: MsczStaffIR,
  tuningHighToLow: readonly number[],
): string {
  const { note, healedTie, slurIds } = notePlan;
  const capo = staff.capo && staff.capo > 0 ? Math.round(staff.capo) : 0;

  let head: string;
  let resolvedFret = 0;

  if (staff.kind === 'percussion') {
    const rawArtic = (note.drumArticulation ?? '').trim();
    head = rawArtic || midiToDrumArticulation(note.midi).name;
  } else if (staff.kind === 'tablature') {
    let stringNumber = note.stringNumber;
    let fret = note.fret;
    if (
      stringNumber === undefined ||
      fret === undefined ||
      !Number.isFinite(stringNumber) ||
      !Number.isFinite(fret) ||
      stringNumber < 1 ||
      fret < 0
    ) {
      const resolved = resolveTabStringAndFret(note.midi, tuningHighToLow, capo);
      stringNumber = resolved.stringNumber;
      fret = resolved.fret;
    } else {
      stringNumber = Math.max(1, Math.min(tuningHighToLow.length, Math.round(stringNumber)));
      fret = Math.max(0, Math.round(fret));
    }
    resolvedFret = fret;
    head = `${fret}.${stringNumber}`;
  } else {
    const pitch = (note.pitchName ?? '').trim();
    head = pitch || pitchAndTpcToAlphaTex(note.midi, note.tpc);
  }

  const fx: string[] = [];
  if (note.isTieDestination && !healedTie) fx.push('t');
  if (note.staccato) fx.push('st');
  if (note.tenuto) fx.push('ten');
  if (note.accent) fx.push('ac');
  if (note.heavyAccent) fx.push('hac');
  if (note.ghost) fx.push('g');
  if (note.dead) fx.push('x');
  if (note.palmMute && staff.kind !== 'percussion') fx.push('pm');
  if (note.hammerPull && staff.kind !== 'percussion') fx.push('h');
  if (note.slideOut === 'shift' && staff.kind !== 'percussion') fx.push('ss');
  else if (note.slideOut === 'legato' && staff.kind !== 'percussion') fx.push('sl');

  for (const slurId of slurIds) {
    fx.push(`slur ${slurId}`);
  }

  if (note.ornament && staff.kind !== 'percussion') {
    if (note.ornament === 'trill') {
      const targetMidi =
        note.trillTargetMidi !== undefined && Number.isFinite(note.trillTargetMidi)
          ? Math.max(0, Math.min(127, Math.round(note.trillTargetMidi)))
          : Math.min(127, Math.round(note.midi) + 2);
      if (staff.kind === 'tablature') {
        const trillFret = Math.max(0, resolvedFret + (targetMidi - Math.round(note.midi)));
        fx.push(`tr (${trillFret} 32)`);
      } else {
        fx.push(`tr (${targetMidi} 32)`);
      }
    } else {
      fx.push(note.ornament);
    }
  }

  return fx.length > 0 ? `${head}{${fx.join(' ')}}` : head;
}

function emitBeatToken(
  beatPlan: EmittedBeatPlan,
  staff: MsczStaffIR,
  tuningHighToLow: readonly number[],
  voiceState: { lastDynamic?: string },
  counters: { notes: number; pedals: number; hasGrace: boolean },
): string {
  const { beat, notes } = beatPlan;
  const isRest = beat.isRest || notes.length === 0;
  const dur = snapDurationDenom(beat.durationDenom);

  let body: string;
  if (isRest) {
    body = `r.${dur}`;
  } else {
    counters.notes += notes.length;
    if (notes.length === 1) {
      body = `${emitNoteToken(notes[0], staff, tuningHighToLow)}.${dur}`;
    } else {
      const tokens = notes.map((np) => emitNoteToken(np, staff, tuningHighToLow));
      body = `(${tokens.join(' ')}).${dur}`;
    }
  }

  const fx: string[] = [];
  if (beat.dots === 1) fx.push('d');
  else if (beat.dots >= 2) fx.push('dd');

  const tupletText = formatTuplet(beat.tuplet);
  if (tupletText) fx.push(tupletText);

  if (beat.grace && !isRest) {
    fx.push(beat.grace === 'acciaccatura' ? 'gr bb' : 'gr ob');
    counters.hasGrace = true;
  }

  const dyn = normalizeDynamic(beat.dynamic) ?? beatPlan.restoredDynamic;
  if (dyn && dyn !== voiceState.lastDynamic) {
    fx.push(`dy ${dyn}`);
    voiceState.lastDynamic = dyn;
  }

  if (beat.hairpin === 'crescendo') fx.push('cre');
  else if (beat.hairpin === 'decrescendo') fx.push('dec');

  if (beat.ottava && staff.kind !== 'percussion') {
    fx.push(`ot ${beat.ottava}`);
  }

  if (!isRest) {
    if (beat.arpeggio === 'up') fx.push('au');
    else if (beat.arpeggio === 'down') fx.push('ad');
  }

  if (beat.fermata) {
    fx.push(`fermata ${beat.fermata}`);
  }

  if (
    !isRest &&
    (beat.tremoloMarks === 1 || beat.tremoloMarks === 2 || beat.tremoloMarks === 3)
  ) {
    fx.push(`tp ${beat.tremoloMarks}`);
  }

  const chord = normalizeText(beat.chordName);
  if (chord) fx.push(`ch "${escapeString(chord)}"`);

  const text = normalizeText(beat.text);
  if (text) fx.push(`txt "${escapeString(text)}"`);

  // Order matters for re-pedaling: spu before spd, spe last
  if (beatPlan.pedalUp) {
    fx.push('spu');
    counters.pedals += 1;
  }
  if (beatPlan.pedalDown) {
    fx.push('spd');
    counters.pedals += 1;
  }
  if (beatPlan.pedalEnd) {
    fx.push('spe');
    counters.pedals += 1;
  }

  return fx.length > 0 ? `${body}{${fx.join(' ')}}` : body;
}

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

export function emitMsczToAlphaTex(
  ir: MsczScoreIR,
  options?: EmitMsczOptions,
): EmitMsczResult {
  const originalBarCount = ir.masterBars.length;

  // 1. Track selection (always keep >= 1 if ir.parts is non-empty)
  let selectedParts: MsczPartIR[];
  if (options?.selectedTrackIndices && options.selectedTrackIndices.length > 0) {
    const requested = new Set(options.selectedTrackIndices);
    selectedParts = ir.parts.filter((part, idx) => requested.has(part.index) || requested.has(idx));
    if (selectedParts.length === 0 && ir.parts.length > 0) {
      selectedParts = [ir.parts[0]];
    }
  } else {
    selectedParts = [...ir.parts];
  }

  // 2. IR-level repeat/volta/jump linear unrolling
  const shouldUnroll = options?.unrollRepeats ?? ir.hasRepeats;
  let unrolledIndices: number[];
  let didUnrollRepeats = false;
  let truncatedByCap = false;

  if (shouldUnroll && ir.hasRepeats && originalBarCount > 0) {
    const unrolled = computeUnrolledBarIndices(ir.masterBars, MAX_UNROLLED_BARS);
    if (unrolled.indices.length > 0) {
      unrolledIndices = unrolled.indices;
      didUnrollRepeats = true;
      truncatedByCap = unrolled.truncated;
    } else {
      unrolledIndices = ir.masterBars.map((_, i) => i);
    }
  } else {
    unrolledIndices = ir.masterBars.map((_, i) => i);
  }

  const barCount = unrolledIndices.length;
  const { effTimeSigs, effTempoBpms } = precomputeMasterState(ir);
  const initialTempo =
    barCount > 0 ? effTempoBpms[unrolledIndices[0]] : sanitizeBpm(ir.initialTempoBpm);

  // 3. Score header
  const lines: string[] = [];
  const title =
    normalizeText(ir.title) || stripScoreExtension(ir.sourceFileName) || 'Untitled';
  const subtitle = normalizeText(ir.subtitle);
  const artist = normalizeText(ir.artist);

  lines.push(`\\title "${escapeString(title)}"`);
  if (subtitle) lines.push(`\\subtitle "${escapeString(subtitle)}"`);
  if (artist) lines.push(`\\artist "${escapeString(artist)}"`);
  lines.push(`\\tempo ${formatNumber(initialTempo, 2)}`);

  const counters = { notes: 0, pedals: 0, hasGrace: ir.hasGraceNotes };
  const slurCounter = { next: 1 };

  // 4. Emit tracks -> staves -> voices -> bars
  for (let pIdx = 0; pIdx < selectedParts.length; pIdx++) {
    const part = selectedParts[pIdx];
    const partName =
      normalizeText(part.name) ||
      normalizeText(part.shortName) ||
      (selectedParts.length > 1 ? `Part ${part.index + 1}` : 'Piano');
    const partShort = normalizeText(part.shortName) || partName;

    lines.push(`\\track ("${escapeString(partName)}" "${escapeString(partShort)}")`);
    lines.push(
      part.isPercussion
        ? '  \\instrument percussion'
        : `  \\instrument ${gmProgramToAlphaTex(part.program)}`,
    );

    for (let sIdx = 0; sIdx < part.staves.length; sIdx++) {
      const staff = part.staves[sIdx];
      const isPrimaryStaff = pIdx === 0 && sIdx === 0;
      const isPerc = part.isPercussion || staff.kind === 'percussion';
      const tuningHighToLow =
        staff.kind === 'tablature' ? resolveTabTuning(staff, part) : [];

      const staffState = precomputeStaffState(staff, originalBarCount);
      const initialOrig = barCount > 0 ? unrolledIndices[0] : 0;
      const initialClef: MsczClef = isPerc
        ? 'neutral'
        : (staffState.effClefs[initialOrig] ?? staff.defaultClef ?? 'G2');
      const initialKeyFifths = staffState.effKeyFifths[initialOrig] ?? 0;
      const initialTs: EffectiveTimeSig = effTimeSigs[initialOrig] ?? {
        num: 4,
        den: 4,
        common: false,
      };

      // Staff header
      if (isPerc) {
        lines.push('  \\staff {score}');
        lines.push('  \\clef neutral');
        lines.push('  \\articulation defaults');
      } else if (staff.kind === 'tablature') {
        lines.push(staff.showStandardNotation ? '  \\staff {score tabs}' : '  \\staff {tabs}');
        const tuningNames = tuningHighToLow.map((midi) => pitchAndTpcToAlphaTex(midi));
        lines.push(`  \\tuning (${tuningNames.join(' ')})`);
        if (staff.capo && staff.capo > 0) {
          lines.push(`  \\capo ${Math.round(staff.capo)}`);
        }
        lines.push(`  \\clef ${initialClef}`);
        lines.push(`  \\ks ${keyFifthsToAlphaTex(initialKeyFifths)}`);
      } else {
        lines.push('  \\staff {score}');
        lines.push('  \\tuning piano');
        lines.push(`  \\clef ${initialClef}`);
        lines.push(`  \\ks ${keyFifthsToAlphaTex(initialKeyFifths)}`);
      }

      if (isPrimaryStaff && barCount > 0) {
        lines.push(`  ${formatTimeSig(initialTs)}`);
      }

      if (barCount === 0) continue;

      const activeVoices = computeActiveVoiceIndices(
        staff,
        staffState.measureByBar,
        unrolledIndices,
      );
      const multiVoice = activeVoices.length > 1;

      for (let vi = 0; vi < activeVoices.length; vi++) {
        const voiceIndex = activeVoices[vi];
        const isSecondaryVoice = vi > 0;
        if (multiVoice) {
          lines.push('  \\voice');
        }

        const voicePlans = buildVoicePlans(
          staff,
          staffState.measureByBar,
          ir.masterBars,
          effTimeSigs,
          unrolledIndices,
          voiceIndex,
          isSecondaryVoice,
          slurCounter,
        );

        const voiceState: { lastDynamic?: string } = {};
        let lastTs = initialTs;
        let lastTempo = initialTempo;
        let lastTempoText =
          barCount > 0 ? normalizeText(ir.masterBars[unrolledIndices[0]].tempoText) : '';
        let lastClef = initialClef;
        let lastKeyFifths = initialKeyFifths;
        let pendingEmptyBars = 0;

        const flushEmptyBars = () => {
          while (pendingEmptyBars > 0) {
            const count = Math.min(8, pendingEmptyBars);
            lines.push(`  ${Array(count).fill('|').join(' ')}`);
            pendingEmptyBars -= count;
          }
        };

        for (let k = 0; k < barCount; k++) {
          const plan = voicePlans[k];
          if (plan.isEmptySecondary) {
            pendingEmptyBars += 1;
            continue;
          }
          flushEmptyBars();

          const origIdx = unrolledIndices[k];
          const origMb = ir.masterBars[origIdx];
          const metaTokens: string[] = [];

          // MasterBar metadata (first track, first staff, Voice 0 only)
          if (isPrimaryStaff && !isSecondaryVoice) {
            if (origMb.isAnacrusis && (k === 0 || origIdx === 0)) {
              metaTokens.push('\\ac');
            }

            if (k > 0) {
              const curTs = effTimeSigs[origIdx];
              if (!sameTimeSig(curTs, lastTs)) {
                metaTokens.push(formatTimeSig(curTs));
                lastTs = curTs;
              }
            }

            const curTempo = effTempoBpms[origIdx];
            const tempoText = normalizeText(origMb.tempoText);
            if (k === 0) {
              if (tempoText) {
                metaTokens.push(
                  `\\tempo (${formatNumber(curTempo, 2)} "${escapeString(tempoText)}")`,
                );
              }
            } else if (
              Math.abs(curTempo - lastTempo) > 0.01 ||
              (tempoText !== '' && tempoText !== lastTempoText)
            ) {
              metaTokens.push(
                tempoText
                  ? `\\tempo (${formatNumber(curTempo, 2)} "${escapeString(tempoText)}")`
                  : `\\tempo ${formatNumber(curTempo, 2)}`,
              );
              lastTempo = curTempo;
              lastTempoText = tempoText;
            }

            const secMarker = normalizeText(origMb.sectionMarker);
            const secText = normalizeText(origMb.sectionText);
            if (secMarker && secText) {
              metaTokens.push(
                `\\section ("${escapeString(secMarker)}" "${escapeString(secText)}")`,
              );
            } else if (secText) {
              metaTokens.push(`\\section ("${escapeString(secText)}")`);
            } else if (secMarker) {
              metaTokens.push(`\\section ("${escapeString(secMarker)}" "")`);
            }

            if (!didUnrollRepeats) {
              if (origMb.isRepeatStart) metaTokens.push('\\ro');
              if (origMb.voltaEndings && origMb.voltaEndings.length > 0) {
                const validEndings = origMb.voltaEndings.filter(
                  (n) => Number.isInteger(n) && n >= 1 && n <= 31,
                );
                if (validEndings.length > 0) {
                  metaTokens.push(`\\ae (${validEndings.join(' ')})`);
                }
              }
              if (origMb.repeatCount !== undefined && origMb.repeatCount >= 2) {
                metaTokens.push(`\\rc ${Math.round(origMb.repeatCount)}`);
              }
              if (origMb.jumps && origMb.jumps.length > 0) {
                for (const jump of origMb.jumps) {
                  metaTokens.push(`\\jump ${jump}`);
                }
              }
            }

            if (origMb.isDoubleBar) {
              metaTokens.push('\\db');
            }
          }

          // Staff/Bar metadata (Voice 0 of every staff)
          if (!isSecondaryVoice) {
            if (!isPerc && k > 0) {
              const curClef = staffState.effClefs[origIdx];
              if (curClef !== lastClef) {
                metaTokens.push(`\\clef ${curClef}`);
                lastClef = curClef;
              }
              const curKey = staffState.effKeyFifths[origIdx];
              if (curKey !== lastKeyFifths) {
                metaTokens.push(`\\ks ${keyFifthsToAlphaTex(curKey)}`);
                lastKeyFifths = curKey;
              }
            }

            for (const bp of plan.barPedals) {
              const tag = bp.type === 'up' ? '\\spu' : '\\spd';
              metaTokens.push(`${tag} ${formatNumber(bp.ratio, 4)}`);
              counters.pedals += 1;
            }
          }

          // Beats
          const beatTokens: string[] = [];
          if (plan.beats.length === 0) {
            const fb = fallbackRestForLength(origMb.actualLength);
            beatTokens.push(fb.dots === 1 ? `r.${fb.denom}{d}` : `r.${fb.denom}`);
          } else {
            for (const bp of plan.beats) {
              beatTokens.push(emitBeatToken(bp, staff, tuningHighToLow, voiceState, counters));
            }
          }

          const content = [...metaTokens, ...beatTokens].join(' ');
          lines.push(`  ${content} |`);
        }

        flushEmptyBars();
      }
    }
  }

  // 5. Warnings
  const warnings: string[] = [];
  const pushWarning = (msg: string) => {
    const clean = msg.trim();
    if (clean && !warnings.includes(clean)) warnings.push(clean);
  };

  for (const w of ir.parseWarnings) pushWarning(w);

  if (didUnrollRepeats) {
    if (truncatedByCap) {
      pushWarning(
        `反复记号展开超过上限（${MAX_UNROLLED_BARS} 小节），已自动截断以防止异常循环`,
      );
    } else if (barCount !== originalBarCount) {
      pushWarning(
        `已将反复记号展开为线性小节（${originalBarCount} → ${barCount} 小节），确保等待模式与伴奏同步`,
      );
    } else {
      pushWarning('已清理反复记号为线性小节，确保等待模式与伴奏同步');
    }
  } else if (ir.hasRepeats) {
    pushWarning('曲谱包含反复或跳房子记号且未展开，等待模式将按谱面顺序线性推进');
  }

  const selectedMelodicChannels = selectedParts.reduce(
    (sum, part) => sum + (part.isPercussion ? 0 : part.estimatedChannels),
    0,
  );
  if (selectedMelodicChannels > MAX_MELODIC_CHANNELS) {
    pushWarning(
      `已选声部预计占用 ${selectedMelodicChannels} 个旋律 MIDI 通道（超过 ${MAX_MELODIC_CHANNELS} 通道上限），外接 MIDI 输出可能串音，建议减少声部`,
    );
  }

  if (counters.hasGrace) {
    pushWarning('曲谱包含装饰音（倚音），等待模式将自动跳过倚音、仅判定主音');
  }

  return {
    alphaTex: `${lines.join('\n')}\n`,
    warnings,
    stats: {
      trackCount: selectedParts.length,
      barCount,
      originalBarCount,
      unrolledRepeats: didUnrollRepeats,
      noteCount: counters.notes,
      pedalCount: counters.pedals,
    },
  };
}
