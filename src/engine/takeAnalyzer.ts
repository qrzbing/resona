import type {
  AnalyzedNoteMatch,
  ExpectedScoreNote,
  ExtraNoteIssue,
  HandDynamicsStats,
  MeasureDiagnosis,
  MidiRecordEvent,
  PedalAnalysis,
  PerformedNoteEvent,
  PracticeTake,
  RecordingClockContext,
  RecordingHandTarget,
  TakeAnalysisResult,
  TakeQuickSummary,
  TempoSegment,
  TimeSigSegment,
} from '../recordingTypes';
import type { BeatSyncEntry, SyncIndex } from '../types';
import { midiToScientific } from './musicTheory';

const DEFAULT_US_PER_QUARTER = 500_000;
const PASS1_MATCH_WINDOW_MS = 450;
const WRONG_PITCH_WINDOW_MS = 190;
const WRONG_PITCH_MAX_SEMITONES = 12;
const WRONG_PITCH_SEMITONE_PENALTY_MS = 25;
const SEVERE_TIMING_OUTLIER_MS = 55;
const PEDAL_DOWN_THRESHOLD = 40;
const PEDAL_CLEAR_THRESHOLD = 35;
const PEDAL_ACTIVE_THRESHOLD = 64;
const PEDAL_BAR_PRE_MS = 150;
const PEDAL_BAR_POST_MS = 200;

function round1(v: number): number {
  const r = Math.round(v * 10) / 10;
  return Object.is(r, -0) ? 0 : r;
}

function round2(v: number): number {
  const r = Math.round(v * 100) / 100;
  return Object.is(r, -0) ? 0 : r;
}

function round3(v: number): number {
  const r = Math.round(v * 1000) / 1000;
  return Object.is(r, -0) ? 0 : r;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function mean(values: readonly number[]): number {
  if (values.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < values.length; i++) sum += values[i];
  return sum / values.length;
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

function stdDev(values: readonly number[]): number {
  if (values.length <= 1) return 0;
  const avg = mean(values);
  let sumSq = 0;
  for (let i = 0; i < values.length; i++) {
    const d = values[i] - avg;
    sumSq += d * d;
  }
  return Math.sqrt(sumSq / values.length);
}

/**
 * Normalizes tempo segments so there is always a valid segment starting at tick 0,
 * sorted ascending by tick with duplicate ticks collapsed to the latest change.
 */
export function normalizeTempoChanges(segments: readonly TempoSegment[]): TempoSegment[] {
  const valid = segments
    .filter((s) => Number.isFinite(s.tick) && Number.isFinite(s.usPerQuarter) && s.usPerQuarter > 0)
    .sort((a, b) => a.tick - b.tick);

  const deduped: TempoSegment[] = [];
  for (const seg of valid) {
    if (deduped.length > 0 && deduped[deduped.length - 1].tick === seg.tick) {
      deduped[deduped.length - 1] = { tick: seg.tick, usPerQuarter: seg.usPerQuarter };
    } else {
      deduped.push({ tick: seg.tick, usPerQuarter: seg.usPerQuarter });
    }
  }
  if (deduped.length === 0 || deduped[0].tick > 0) {
    deduped.unshift({ tick: 0, usPerQuarter: DEFAULT_US_PER_QUARTER });
  }
  return deduped;
}

/**
 * Normalizes time signature segments so there is always a valid segment starting at tick 0.
 */
export function normalizeTimeSignatures(segments: readonly TimeSigSegment[]): TimeSigSegment[] {
  const valid = segments
    .filter(
      (s) =>
        Number.isFinite(s.tick) &&
        Number.isFinite(s.numerator) &&
        s.numerator > 0 &&
        Number.isFinite(s.denominator) &&
        s.denominator > 0,
    )
    .sort((a, b) => a.tick - b.tick);

  const deduped: TimeSigSegment[] = [];
  for (const seg of valid) {
    if (deduped.length > 0 && deduped[deduped.length - 1].tick === seg.tick) {
      deduped[deduped.length - 1] = {
        tick: seg.tick,
        numerator: Math.round(seg.numerator),
        denominator: Math.round(seg.denominator),
      };
    } else {
      deduped.push({
        tick: seg.tick,
        numerator: Math.round(seg.numerator),
        denominator: Math.round(seg.denominator),
      });
    }
  }
  if (deduped.length === 0 || deduped[0].tick > 0) {
    deduped.unshift({ tick: 0, numerator: 4, denominator: 4 });
  }
  return deduped;
}

export function getTempoUsAtTick(tick: number, tempoChanges: readonly TempoSegment[]): number {
  let us = tempoChanges[0]?.usPerQuarter ?? DEFAULT_US_PER_QUARTER;
  for (let i = 1; i < tempoChanges.length; i++) {
    if (tempoChanges[i].tick <= tick) {
      us = tempoChanges[i].usPerQuarter;
    } else {
      break;
    }
  }
  return us;
}

export function getTimeSigAtTick(tick: number, timeSignatures: readonly TimeSigSegment[]): TimeSigSegment {
  let ts = timeSignatures[0] ?? { tick: 0, numerator: 4, denominator: 4 };
  for (let i = 1; i < timeSignatures.length; i++) {
    if (timeSignatures[i].tick <= tick) {
      ts = timeSignatures[i];
    } else {
      break;
    }
  }
  return ts;
}

interface NormalizedClock {
  division: number;
  tempoRate: number;
  rangeStartTick: number;
  rangeEndTick: number;
  rangeStartAbsMs: number;
  tempoChanges: TempoSegment[];
  timeSignatures: TimeSigSegment[];
}

function normalizeClock(clock: RecordingClockContext): NormalizedClock {
  const division = Math.max(1, clock.division || 960);
  const tempoRate = clamp(clock.tempoRate || 1, 0.1, 4);
  const tempoChanges = normalizeTempoChanges(clock.tempoChanges);
  const timeSignatures = normalizeTimeSignatures(clock.timeSignatures);
  const rangeStartAbsMs = integrateTickToAbsMs(clock.rangeStartTick, division, tempoRate, tempoChanges);
  return {
    division,
    tempoRate,
    rangeStartTick: clock.rangeStartTick,
    rangeEndTick: clock.rangeEndTick,
    rangeStartAbsMs,
    tempoChanges,
    timeSignatures,
  };
}

function integrateTickToAbsMs(
  targetTick: number,
  division: number,
  tempoRate: number,
  tempoChanges: readonly TempoSegment[],
): number {
  const firstUs = tempoChanges[0]?.usPerQuarter ?? DEFAULT_US_PER_QUARTER;
  if (targetTick <= 0) {
    return targetTick * (firstUs / 1000 / division / tempoRate);
  }
  let ms = 0;
  for (let i = 0; i < tempoChanges.length; i++) {
    const segStart = Math.max(0, tempoChanges[i].tick);
    if (segStart >= targetTick) break;
    const nextTick = i + 1 < tempoChanges.length ? tempoChanges[i + 1].tick : Infinity;
    const segEnd = Math.min(targetTick, nextTick);
    if (segEnd > segStart) {
      const msPerTick = tempoChanges[i].usPerQuarter / 1000 / division / tempoRate;
      ms += (segEnd - segStart) * msPerTick;
    }
  }
  return ms;
}

function integrateAbsMsToTick(
  targetAbsMs: number,
  division: number,
  tempoRate: number,
  tempoChanges: readonly TempoSegment[],
): number {
  const firstUs = tempoChanges[0]?.usPerQuarter ?? DEFAULT_US_PER_QUARTER;
  if (targetAbsMs <= 0) {
    const msPerTick = firstUs / 1000 / division / tempoRate;
    return targetAbsMs / msPerTick;
  }
  let elapsedMs = 0;
  for (let i = 0; i < tempoChanges.length; i++) {
    const segStart = Math.max(0, tempoChanges[i].tick);
    const msPerTick = tempoChanges[i].usPerQuarter / 1000 / division / tempoRate;
    const nextTick = i + 1 < tempoChanges.length ? tempoChanges[i + 1].tick : Infinity;
    if (!Number.isFinite(nextTick)) {
      return segStart + (targetAbsMs - elapsedMs) / msPerTick;
    }
    const segMs = (nextTick - segStart) * msPerTick;
    if (targetAbsMs <= elapsedMs + segMs) {
      return segStart + (targetAbsMs - elapsedMs) / msPerTick;
    }
    elapsedMs += segMs;
  }
  return 0;
}

/**
 * Converts an absolute score tick into take-relative milliseconds (0 at rangeStartTick).
 */
export function tickToTakeMs(tick: number, clock: RecordingClockContext): number {
  const norm = normalizeClock(clock);
  return integrateTickToAbsMs(tick, norm.division, norm.tempoRate, norm.tempoChanges) - norm.rangeStartAbsMs;
}

/**
 * Converts take-relative milliseconds (0 at rangeStartTick) into an absolute score tick.
 */
export function takeMsToTick(takeMs: number, clock: RecordingClockContext): number {
  const norm = normalizeClock(clock);
  return integrateAbsMsToTick(norm.rangeStartAbsMs + takeMs, norm.division, norm.tempoRate, norm.tempoChanges);
}

function resolveHandForStaff(staffIndex: number, handTarget: RecordingHandTarget): 'rh' | 'lh' | null {
  if (handTarget === 'rh' || handTarget === 'single') {
    return staffIndex === 0 ? 'rh' : null;
  }
  if (handTarget === 'lh') {
    return staffIndex === 1 ? 'lh' : null;
  }
  // handTarget === 'both'
  if (staffIndex === 0) return 'rh';
  if (staffIndex === 1) return 'lh';
  return null;
}

function getBarStartTick(barIndex: number, syncIndex: SyncIndex, norm: NormalizedClock): number {
  if (barIndex >= 0 && barIndex < syncIndex.barStartTicks.length) {
    return syncIndex.barStartTicks[barIndex];
  }
  return norm.rangeStartTick;
}

function getBarEndTick(barIndex: number, syncIndex: SyncIndex, norm: NormalizedClock): number {
  if (barIndex >= 0 && barIndex < syncIndex.barEndTicks.length) {
    return syncIndex.barEndTicks[barIndex];
  }
  const start = getBarStartTick(barIndex, syncIndex, norm);
  const ts = getTimeSigAtTick(start, norm.timeSignatures);
  return start + norm.division * (4 / Math.max(1, ts.denominator)) * ts.numerator;
}

function computeBeatInBar(tickInBar: number, barStartTick: number, norm: NormalizedClock): number {
  const ts = getTimeSigAtTick(barStartTick, norm.timeSignatures);
  const beatTicks = norm.division * (4 / Math.max(1, ts.denominator));
  return round2(1 + Math.max(0, tickInBar) / Math.max(1, beatTicks));
}

/**
 * Extracts chronological expected score notes for the take's track, hand target, and tick range,
 * extending written duration across tie chains while skipping rests, grace notes, and tie destinations.
 */
export function extractExpectedNotes(syncIndex: SyncIndex, take: PracticeTake): ExpectedScoreNote[] {
  const norm = normalizeClock(take.clock);
  const { rangeStartTick, rangeEndTick } = norm;

  // Group all non-grace beats of target track & target hand(s) by (staffIndex, voiceIndex)
  // so tie chains spanning beats or barlines can be traced sequentially in each voice.
  const voiceStreams = new Map<string, BeatSyncEntry[]>();
  for (const beat of syncIndex.beatByKey.values()) {
    if (beat.trackIndex !== take.trackIndex) continue;
    if (beat.isGrace) continue;
    if (resolveHandForStaff(beat.staffIndex, take.handTarget) === null) continue;
    const key = `${beat.staffIndex}:${beat.voiceIndex}`;
    let list = voiceStreams.get(key);
    if (!list) {
      list = [];
      voiceStreams.set(key, list);
    }
    list.push(beat);
  }

  // Deduplicate simultaneous identical (tick, staffIndex, midi) across voices, keeping the longest duration
  const dedupedByPitchSlot = new Map<string, ExpectedScoreNote>();

  for (const voiceBeats of voiceStreams.values()) {
    voiceBeats.sort(
      (a, b) => a.absoluteTick - b.absoluteTick || a.barIndex - b.barIndex || a.beatIndex - b.beatIndex,
    );

    for (let idx = 0; idx < voiceBeats.length; idx++) {
      const beat = voiceBeats[idx];
      if (beat.absoluteTick < rangeStartTick || beat.absoluteTick >= rangeEndTick) continue;
      if (beat.isRest || beat.notes.length === 0) continue;

      const hand = resolveHandForStaff(beat.staffIndex, take.handTarget);
      if (!hand) continue;

      const beatStartAbsMs = integrateTickToAbsMs(
        beat.absoluteTick,
        norm.division,
        norm.tempoRate,
        norm.tempoChanges,
      );
      const expectedTimeMs = round1(beatStartAbsMs - norm.rangeStartAbsMs);
      const beatInBar = computeBeatInBar(beat.tickInBar, beat.barStartTick, norm);

      for (const note of beat.notes) {
        if (note.isTieDestination || !Number.isFinite(note.midi)) continue;

        // Extend duration across consecutive tie-destination notes on the same voice and pitch
        let endTick = beat.absoluteTick + Math.max(0, beat.playbackDuration);
        for (let nextIdx = idx + 1; nextIdx < voiceBeats.length; nextIdx++) {
          const nextBeat = voiceBeats[nextIdx];
          if (nextBeat.absoluteTick >= rangeEndTick) break;
          if (nextBeat.isRest) break;
          const tiedNext = nextBeat.notes.find((n) => n.midi === note.midi && n.isTieDestination);
          if (!tiedNext) break;
          endTick = Math.max(
            endTick + Math.max(0, nextBeat.playbackDuration),
            nextBeat.absoluteTick + Math.max(0, nextBeat.playbackDuration),
          );
        }

        const durationTicks = Math.max(1, endTick - beat.absoluteTick);
        const noteEndAbsMs = integrateTickToAbsMs(
          beat.absoluteTick + durationTicks,
          norm.division,
          norm.tempoRate,
          norm.tempoChanges,
        );
        const expectedDurationMs = round1(Math.max(1, noteEndAbsMs - beatStartAbsMs));

        const candidate: ExpectedScoreNote = {
          noteKey: note.key,
          beatKey: beat.key,
          barIndex: beat.barIndex,
          staffIndex: beat.staffIndex,
          hand,
          midi: note.midi,
          tick: beat.absoluteTick,
          durationTicks,
          expectedTimeMs,
          expectedDurationMs,
          beatInBar,
          noteName: midiToScientific(note.midi, beat.keySignature),
        };

        const slotKey = `${candidate.tick}:${candidate.staffIndex}:${candidate.midi}`;
        const existing = dedupedByPitchSlot.get(slotKey);
        if (!existing || candidate.durationTicks > existing.durationTicks) {
          dedupedByPitchSlot.set(slotKey, candidate);
        }
      }
    }
  }

  return Array.from(dedupedByPitchSlot.values()).sort(
    (a, b) =>
      a.tick - b.tick ||
      a.staffIndex - b.staffIndex ||
      a.midi - b.midi ||
      a.noteKey.localeCompare(b.noteKey),
  );
}

/**
 * Reconstructs chronological note events (onset, offset, duration, velocity) from raw MIDI events.
 */
export function reconstructPerformedNotes(
  events: MidiRecordEvent[],
  takeDurationMs: number,
  keySignature = 0,
): PerformedNoteEvent[] {
  const ordered = events
    .map((ev, order) => ({ ev, order }))
    .sort((a, b) => a.ev.t - b.ev.t || a.order - b.order);

  interface ActiveNote {
    midi: number;
    onsetMs: number;
    velocity: number;
    ch: number;
    order: number;
  }

  const activeByPitch = new Map<number, ActiveNote>();
  const finished: Array<Omit<PerformedNoteEvent, 'index'> & { order: number }> = [];

  const closeActive = (midi: number, offsetMsRaw: number) => {
    const active = activeByPitch.get(midi);
    if (!active) return;
    activeByPitch.delete(midi);
    const offsetMs = Math.max(active.onsetMs, offsetMsRaw);
    finished.push({
      midi: active.midi,
      noteName: midiToScientific(active.midi, keySignature),
      onsetMs: round1(active.onsetMs),
      offsetMs: round1(offsetMs),
      durationMs: round1(Math.max(0, offsetMs - active.onsetMs)),
      velocity: active.velocity,
      ch: active.ch,
      order: active.order,
    });
  };

  for (const { ev, order } of ordered) {
    if (ev.type !== 'noteOn' && ev.type !== 'noteOff') continue;
    if (!Number.isFinite(ev.d1) || ev.d1 < 0 || ev.d1 > 127) continue;
    const midi = Math.round(ev.d1);

    if (ev.type === 'noteOn' && ev.d2 > 0) {
      if (activeByPitch.has(midi)) {
        closeActive(midi, ev.t);
      }
      activeByPitch.set(midi, {
        midi,
        onsetMs: ev.t,
        velocity: clamp(Math.round(ev.d2), 1, 127),
        ch: clamp(Math.round(ev.ch), 0, 15),
        order,
      });
    } else {
      closeActive(midi, ev.t);
    }
  }

  const safeDurationMs = Number.isFinite(takeDurationMs) ? takeDurationMs : 0;
  for (const [midi, active] of Array.from(activeByPitch.entries())) {
    closeActive(midi, Math.max(active.onsetMs + 50, safeDurationMs));
  }

  finished.sort((a, b) => a.onsetMs - b.onsetMs || a.order - b.order || a.midi - b.midi);

  return finished.map((n, index) => ({
    index,
    midi: n.midi,
    noteName: n.noteName,
    onsetMs: n.onsetMs,
    offsetMs: n.offsetMs,
    durationMs: n.durationMs,
    velocity: n.velocity,
    ch: n.ch,
  }));
}

interface ExactPitchMatchPair {
  expectedIdx: number;
  performedIdx: number;
  dt: number;
}

/**
 * Greedy smallest-|dt| unique 1-to-1 exact-pitch matcher enforcing monotonic chronological order
 * for repeated occurrences of the same MIDI pitch.
 */
function matchExactPitchMonotonic(
  expectedNotes: readonly ExpectedScoreNote[],
  performedNotes: readonly PerformedNoteEvent[],
  getPerformedTimeMs: (p: PerformedNoteEvent) => number,
  getWindowMs: (e: ExpectedScoreNote) => number,
): ExactPitchMatchPair[] {
  const expByPitch = new Map<number, number[]>();
  for (let i = 0; i < expectedNotes.length; i++) {
    const midi = expectedNotes[i].midi;
    let list = expByPitch.get(midi);
    if (!list) {
      list = [];
      expByPitch.set(midi, list);
    }
    list.push(i);
  }

  const perfByPitch = new Map<number, number[]>();
  for (let j = 0; j < performedNotes.length; j++) {
    const midi = performedNotes[j].midi;
    let list = perfByPitch.get(midi);
    if (!list) {
      list = [];
      perfByPitch.set(midi, list);
    }
    list.push(j);
  }

  const results: ExactPitchMatchPair[] = [];

  for (const [midi, expIndices] of expByPitch.entries()) {
    const perfIndices = perfByPitch.get(midi);
    if (!perfIndices || perfIndices.length === 0) continue;

    interface Candidate {
      localE: number;
      localP: number;
      expectedIdx: number;
      performedIdx: number;
      dt: number;
      absDt: number;
    }

    const candidates: Candidate[] = [];
    for (let localE = 0; localE < expIndices.length; localE++) {
      const eIdx = expIndices[localE];
      const exp = expectedNotes[eIdx];
      const windowMs = getWindowMs(exp);
      for (let localP = 0; localP < perfIndices.length; localP++) {
        const pIdx = perfIndices[localP];
        const perfTime = getPerformedTimeMs(performedNotes[pIdx]);
        const dt = perfTime - exp.expectedTimeMs;
        const absDt = Math.abs(dt);
        if (absDt <= windowMs) {
          candidates.push({
            localE,
            localP,
            expectedIdx: eIdx,
            performedIdx: pIdx,
            dt,
            absDt,
          });
        }
      }
    }

    candidates.sort(
      (a, b) => a.absDt - b.absDt || a.localE - b.localE || a.localP - b.localP,
    );

    const usedE = new Set<number>();
    const usedP = new Set<number>();
    const chosen: Array<{ localE: number; localP: number }> = [];

    for (const c of candidates) {
      if (usedE.has(c.localE) || usedP.has(c.localP)) continue;
      // Preserve chronological order: no pair may cross an already-accepted pair for the same pitch
      let crosses = false;
      for (let k = 0; k < chosen.length; k++) {
        const prev = chosen[k];
        if ((c.localE < prev.localE && c.localP > prev.localP) || (c.localE > prev.localE && c.localP < prev.localP)) {
          crosses = true;
          break;
        }
      }
      if (crosses) continue;

      usedE.add(c.localE);
      usedP.add(c.localP);
      chosen.push({ localE: c.localE, localP: c.localP });
      results.push({
        expectedIdx: c.expectedIdx,
        performedIdx: c.performedIdx,
        dt: c.dt,
      });
    }
  }

  return results;
}

function computeHandDynamics(velocities: readonly number[]): HandDynamicsStats | null {
  if (velocities.length === 0) return null;
  let minV = velocities[0];
  let maxV = velocities[0];
  for (let i = 1; i < velocities.length; i++) {
    if (velocities[i] < minV) minV = velocities[i];
    if (velocities[i] > maxV) maxV = velocities[i];
  }
  return {
    noteCount: velocities.length,
    avgVelocity: round1(mean(velocities)),
    minVelocity: minV,
    maxVelocity: maxV,
    stdVelocity: round1(stdDev(velocities)),
  };
}

function computeChordSpreadMs(matches: readonly AnalyzedNoteMatch[]): number | null {
  const byTick = new Map<number, number[]>();
  for (const m of matches) {
    if (m.status !== 'matched' || !m.performed) continue;
    let list = byTick.get(m.expected.tick);
    if (!list) {
      list = [];
      byTick.set(m.expected.tick, list);
    }
    list.push(m.performed.onsetMs);
  }
  const spreads: number[] = [];
  for (const onsets of byTick.values()) {
    if (onsets.length < 2) continue;
    let minT = onsets[0];
    let maxT = onsets[0];
    for (let i = 1; i < onsets.length; i++) {
      if (onsets[i] < minT) minT = onsets[i];
      if (onsets[i] > maxT) maxT = onsets[i];
    }
    spreads.push(maxT - minT);
  }
  return spreads.length > 0 ? round1(mean(spreads)) : null;
}

function analyzePedal(
  events: readonly MidiRecordEvent[],
  takeDurationMs: number,
  latencyBiasMs: number,
  clock: RecordingClockContext,
  norm: NormalizedClock,
  syncIndex: SyncIndex,
): PedalAnalysis {
  const cc64 = events
    .filter((ev) => ev.type === 'cc' && ev.d1 === 64 && Number.isFinite(ev.d2))
    .map((ev, order) => ({
      t: ev.t,
      adjT: ev.t - latencyBiasMs,
      val: clamp(Math.round(ev.d2), 0, 127),
      order,
    }))
    .sort((a, b) => a.t - b.t || a.order - b.order);

  const used = cc64.some((e) => e.val >= 20);
  if (!used) {
    return {
      used: false,
      activeRatio: 0,
      changeCount: 0,
      halfPedalDetected: false,
      unclearedBarTransitions: [],
      longHoldBars: [],
    };
  }

  const rangeDurationMs = Math.max(
    1,
    integrateTickToAbsMs(norm.rangeEndTick, norm.division, norm.tempoRate, norm.tempoChanges) -
      norm.rangeStartAbsMs,
  );
  const effectiveDurationMs = Math.max(1, takeDurationMs > 0 ? takeDurationMs : rangeDurationMs);
  const halfPedalDetected = cc64.some((e) => e.val >= 1 && e.val <= 126);

  // Active ratio (CC64 >= 64) over [0, effectiveDurationMs]
  let currentVal = 0;
  let activeMs = 0;
  let prevT = 0;
  for (const e of cc64) {
    if (e.t <= 0) {
      currentVal = e.val;
      continue;
    }
    const tClamped = Math.min(e.t, effectiveDurationMs);
    if (currentVal >= PEDAL_ACTIVE_THRESHOLD && tClamped > prevT) {
      activeMs += tClamped - prevT;
    }
    currentVal = e.val;
    prevT = tClamped;
    if (e.t >= effectiveDurationMs) break;
  }
  if (currentVal >= PEDAL_ACTIVE_THRESHOLD && prevT < effectiveDurationMs) {
    activeMs += effectiveDurationMs - prevT;
  }
  const activeRatio = round3(clamp(activeMs / effectiveDurationMs, 0, 1));

  // Press cycles & continuous hold intervals (hysteresis: down >= 40, clear < 35)
  let changeCount = 0;
  let isDown = false;
  let holdStartAdjMs = 0;
  const holdIntervals: Array<{ startMs: number; endMs: number }> = [];

  for (const e of cc64) {
    if (!isDown && e.val >= PEDAL_DOWN_THRESHOLD) {
      isDown = true;
      changeCount += 1;
      holdStartAdjMs = e.adjT;
    } else if (isDown && e.val < PEDAL_CLEAR_THRESHOLD) {
      isDown = false;
      holdIntervals.push({ startMs: holdStartAdjMs, endMs: e.adjT });
    }
  }
  if (isDown) {
    holdIntervals.push({ startMs: holdStartAdjMs, endMs: effectiveDurationMs - latencyBiasMs });
  }

  // Bar bounds in take-relative ms
  const startBar = clock.startBar;
  const endBar = Math.max(startBar, clock.endBar);
  const barBounds: Array<{ barIndex: number; startMs: number; endMs: number }> = [];
  for (let b = startBar; b <= endBar; b++) {
    const bStart = getBarStartTick(b, syncIndex, norm);
    const bEnd = getBarEndTick(b, syncIndex, norm);
    const startMs =
      integrateTickToAbsMs(bStart, norm.division, norm.tempoRate, norm.tempoChanges) - norm.rangeStartAbsMs;
    const endMs =
      integrateTickToAbsMs(bEnd, norm.division, norm.tempoRate, norm.tempoChanges) - norm.rangeStartAbsMs;
    barBounds.push({ barIndex: b, startMs, endMs: Math.max(startMs + 1, endMs) });
  }

  const valueAtAdjTime = (timeMs: number): number => {
    let val = 0;
    for (let i = 0; i < cc64.length; i++) {
      if (cc64[i].adjT <= timeMs) {
        val = cc64[i].val;
      } else {
        break;
      }
    }
    return val;
  };

  // Uncleared bar transitions: CC64 stayed >= 40 across [barStartMs - 150, barStartMs + 200] without dipping < 35
  const unclearedBarTransitions: number[] = [];
  for (let i = 1; i < barBounds.length; i++) {
    const bar = barBounds[i];
    const winStart = bar.startMs - PEDAL_BAR_PRE_MS;
    const winEnd = bar.startMs + PEDAL_BAR_POST_MS;
    const startVal = valueAtAdjTime(winStart);
    if (startVal < PEDAL_DOWN_THRESHOLD) continue;
    let dipped = false;
    let endVal = startVal;
    for (let k = 0; k < cc64.length; k++) {
      const ev = cc64[k];
      if (ev.adjT <= winStart) continue;
      if (ev.adjT > winEnd) break;
      endVal = ev.val;
      if (ev.val < PEDAL_CLEAR_THRESHOLD) {
        dipped = true;
        break;
      }
    }
    if (!dipped && endVal >= PEDAL_DOWN_THRESHOLD) {
      unclearedBarTransitions.push(bar.barIndex);
    }
  }

  // Prolonged holds spanning > 2 bars without clearing
  const longHoldSet = new Set<number>();
  for (const hold of holdIntervals) {
    let spannedBars = 0;
    const covered: number[] = [];
    for (const bar of barBounds) {
      const overlap = Math.min(hold.endMs, bar.endMs) - Math.max(hold.startMs, bar.startMs);
      if (overlap > 0) {
        const frac = overlap / (bar.endMs - bar.startMs);
        spannedBars += frac;
        if (frac >= 0.25) covered.push(bar.barIndex);
      }
    }
    if (spannedBars > 2) {
      for (const b of covered) longHoldSet.add(b);
    }
  }

  return {
    used: true,
    activeRatio,
    changeCount,
    halfPedalDetected,
    unclearedBarTransitions,
    longHoldBars: Array.from(longHoldSet).sort((a, b) => a - b),
  };
}

function mapTickToBarAndBeat(
  tick: number,
  clock: RecordingClockContext,
  norm: NormalizedClock,
  syncIndex: SyncIndex,
): { barIndex: number; beatInBar: number } {
  const startBar = clock.startBar;
  const endBar = Math.max(startBar, clock.endBar);
  let barIndex = startBar;
  for (let b = startBar; b <= endBar; b++) {
    const bStart = getBarStartTick(b, syncIndex, norm);
    const bEnd = getBarEndTick(b, syncIndex, norm);
    if (tick >= bStart && tick < bEnd) {
      barIndex = b;
      break;
    }
    if (tick >= bStart) {
      barIndex = b;
    }
  }
  const barStartTick = getBarStartTick(barIndex, syncIndex, norm);
  const beatInBar = computeBeatInBar(Math.max(0, tick - barStartTick), barStartTick, norm);
  return { barIndex, beatInBar };
}

function findNearestExpectedMs(
  targetMs: number,
  expectedNotes: readonly ExpectedScoreNote[],
): number | null {
  if (expectedNotes.length === 0) return null;
  let lo = 0;
  let hi = expectedNotes.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (expectedNotes[mid].expectedTimeMs < targetMs) lo = mid + 1;
    else hi = mid;
  }
  let best = expectedNotes[lo].expectedTimeMs;
  if (lo > 0) {
    const prev = expectedNotes[lo - 1].expectedTimeMs;
    if (Math.abs(prev - targetMs) < Math.abs(best - targetMs)) {
      best = prev;
    }
  }
  return round1(best);
}

/**
 * Runs Phase 1 two-pass fixed-tempo performance analysis on a recorded PracticeTake.
 */
export function analyzeTake(take: PracticeTake, syncIndex: SyncIndex): TakeAnalysisResult {
  const norm = normalizeClock(take.clock);
  const expectedNotes = extractExpectedNotes(syncIndex, take);

  // Use the piece's primary key signature in the recorded range so performed notes use matching accidentals
  let primaryKeySignature = 0;
  if (expectedNotes.length > 0) {
    primaryKeySignature = syncIndex.beatByKey.get(expectedNotes[0].beatKey)?.keySignature ?? 0;
  } else {
    for (const beat of syncIndex.beatByKey.values()) {
      if (beat.barIndex >= take.clock.startBar && beat.barIndex <= take.clock.endBar) {
        primaryKeySignature = beat.keySignature;
        break;
      }
    }
  }

  const performedNotes = reconstructPerformedNotes(take.events, take.durationMs, primaryKeySignature);

  // --- Pass 1: Global hardware/listening latency bias estimation ---
  const pass1Matches = matchExactPitchMonotonic(
    expectedNotes,
    performedNotes,
    (p) => p.onsetMs,
    () => PASS1_MATCH_WINDOW_MS,
  );
  const pass1Deltas = pass1Matches.map((m) => m.dt);
  const latencyBiasMs =
    pass1Deltas.length >= 3 ? round1(clamp(median(pass1Deltas), -300, 300)) : 0;

  // --- Pass 2a: Bias-compensated exact-pitch matching ---
  const getPass2WindowMs = (exp: ExpectedScoreNote): number => {
    const usPerQuarter = getTempoUsAtTick(exp.tick, norm.tempoChanges);
    const ts = getTimeSigAtTick(exp.tick, norm.timeSignatures);
    const beatMs = (usPerQuarter / 1000 / norm.tempoRate) * (4 / Math.max(1, ts.denominator));
    return Math.min(420, Math.max(240, beatMs * 0.45));
  };

  const pass2Exact = matchExactPitchMonotonic(
    expectedNotes,
    performedNotes,
    (p) => p.onsetMs - latencyBiasMs,
    getPass2WindowMs,
  );

  const exactByExpected = new Map<number, number>();
  const matchedPerformed = new Set<number>();
  for (const m of pass2Exact) {
    exactByExpected.set(m.expectedIdx, m.performedIdx);
    matchedPerformed.add(m.performedIdx);
  }

  // --- Pass 2b: Wrong-pitch substitution matching among remaining notes ---
  const wrongByExpected = new Map<number, number>();
  const wrongCandidates: Array<{
    expectedIdx: number;
    performedIdx: number;
    absDt: number;
    cost: number;
  }> = [];

  for (let eIdx = 0; eIdx < expectedNotes.length; eIdx++) {
    if (exactByExpected.has(eIdx)) continue;
    const exp = expectedNotes[eIdx];
    for (let pIdx = 0; pIdx < performedNotes.length; pIdx++) {
      if (matchedPerformed.has(pIdx)) continue;
      const perf = performedNotes[pIdx];
      const absDt = Math.abs(perf.onsetMs - latencyBiasMs - exp.expectedTimeMs);
      if (absDt > WRONG_PITCH_WINDOW_MS) continue;
      const semitoneDiff = Math.abs(perf.midi - exp.midi);
      if (semitoneDiff === 0 || semitoneDiff > WRONG_PITCH_MAX_SEMITONES) continue;
      wrongCandidates.push({
        expectedIdx: eIdx,
        performedIdx: pIdx,
        absDt,
        cost: absDt + semitoneDiff * WRONG_PITCH_SEMITONE_PENALTY_MS,
      });
    }
  }

  wrongCandidates.sort(
    (a, b) =>
      a.cost - b.cost ||
      a.absDt - b.absDt ||
      a.expectedIdx - b.expectedIdx ||
      a.performedIdx - b.performedIdx,
  );

  for (const c of wrongCandidates) {
    if (wrongByExpected.has(c.expectedIdx) || matchedPerformed.has(c.performedIdx)) continue;
    wrongByExpected.set(c.expectedIdx, c.performedIdx);
    matchedPerformed.add(c.performedIdx);
  }

  // --- Pass 2c: Build AnalyzedNoteMatch[] and ExtraNoteIssue[] ---
  const noteMatches: AnalyzedNoteMatch[] = expectedNotes.map((expected, eIdx) => {
    const exactPIdx = exactByExpected.get(eIdx);
    if (exactPIdx !== undefined) {
      const performed = performedNotes[exactPIdx];
      const rawDt = performed.onsetMs - expected.expectedTimeMs;
      const relDt = performed.onsetMs - latencyBiasMs - expected.expectedTimeMs;
      const holdRatio = round2(performed.durationMs / Math.max(40, expected.expectedDurationMs));
      return {
        expected,
        status: 'matched',
        performed,
        rawTimingErrorMs: round1(rawDt),
        relativeTimingErrorMs: round1(relDt),
        holdRatio,
        pitchDiffSemitones: null,
      };
    }

    const wrongPIdx = wrongByExpected.get(eIdx);
    if (wrongPIdx !== undefined) {
      const performed = performedNotes[wrongPIdx];
      const rawDt = performed.onsetMs - expected.expectedTimeMs;
      const relDt = performed.onsetMs - latencyBiasMs - expected.expectedTimeMs;
      const holdRatio = round2(performed.durationMs / Math.max(40, expected.expectedDurationMs));
      return {
        expected,
        status: 'wrong-pitch',
        performed,
        rawTimingErrorMs: round1(rawDt),
        relativeTimingErrorMs: round1(relDt),
        holdRatio,
        pitchDiffSemitones: performed.midi - expected.midi,
      };
    }

    return {
      expected,
      status: 'missed',
      performed: null,
      rawTimingErrorMs: null,
      relativeTimingErrorMs: null,
      holdRatio: null,
      pitchDiffSemitones: null,
    };
  });

  const extraNotes: ExtraNoteIssue[] = [];
  for (let pIdx = 0; pIdx < performedNotes.length; pIdx++) {
    if (matchedPerformed.has(pIdx)) continue;
    const performed = performedNotes[pIdx];
    const adjOnset = performed.onsetMs - latencyBiasMs;
    const tick = integrateAbsMsToTick(
      norm.rangeStartAbsMs + adjOnset,
      norm.division,
      norm.tempoRate,
      norm.tempoChanges,
    );
    const { barIndex, beatInBar } = mapTickToBarAndBeat(tick, take.clock, norm, syncIndex);
    extraNotes.push({
      performed,
      barIndex,
      beatInBar,
      nearestExpectedMs: findNearestExpectedMs(adjOnset, expectedNotes),
    });
  }

  // --- Global Quantitative Metrics ---
  const expectedNoteCount = noteMatches.length;
  const matchedList = noteMatches.filter((m) => m.status === 'matched');
  const matchedNoteCount = matchedList.length;
  const wrongPitchCount = noteMatches.filter((m) => m.status === 'wrong-pitch').length;
  const missedNoteCount = noteMatches.filter((m) => m.status === 'missed').length;
  const extraNoteCount = extraNotes.length;
  const pitchAccuracy =
    expectedNoteCount > 0 ? matchedNoteCount / expectedNoteCount : extraNoteCount === 0 ? 1 : 0;

  const matchedRelErrors = matchedList
    .map((m) => m.relativeTimingErrorMs)
    .filter((v): v is number => v !== null);
  const rhythmJitterMs = round1(stdDev(matchedRelErrors));
  const meanAbsRelativeTimingMs = round1(
    mean(matchedRelErrors.map((v) => Math.abs(v))),
  );

  let tempoDriftMs = 0;
  if (matchedRelErrors.length >= 6) {
    const split = Math.floor(matchedRelErrors.length / 2);
    const firstHalf = matchedRelErrors.slice(0, split);
    const secondHalf = matchedRelErrors.slice(split);
    tempoDriftMs = round1(mean(secondHalf) - mean(firstHalf));
  }

  const avgChordSpreadMs = computeChordSpreadMs(noteMatches);

  const clampedHoldRatios = matchedList
    .filter((m) => m.performed !== null)
    .map((m) => Math.min(2.5, m.performed!.durationMs / Math.max(40, m.expected.expectedDurationMs)));
  const avgHoldRatio = clampedHoldRatios.length > 0 ? round2(mean(clampedHoldRatios)) : null;

  const rhVelocities: number[] = [];
  const lhVelocities: number[] = [];
  for (const m of noteMatches) {
    if (!m.performed) continue;
    if (m.expected.hand === 'rh') rhVelocities.push(m.performed.velocity);
    else lhVelocities.push(m.performed.velocity);
  }
  const rhDynamics = computeHandDynamics(rhVelocities);
  const lhDynamics = computeHandDynamics(lhVelocities);
  const handVelocityDiff =
    rhDynamics && lhDynamics ? round1(rhDynamics.avgVelocity - lhDynamics.avgVelocity) : null;

  const pedal = analyzePedal(
    take.events,
    take.durationMs,
    latencyBiasMs,
    take.clock,
    norm,
    syncIndex,
  );
  const unclearedBarSet = new Set(pedal.unclearedBarTransitions);

  // --- Per-Measure Diagnosis ---
  const matchesByBar = new Map<number, AnalyzedNoteMatch[]>();
  for (const m of noteMatches) {
    let list = matchesByBar.get(m.expected.barIndex);
    if (!list) {
      list = [];
      matchesByBar.set(m.expected.barIndex, list);
    }
    list.push(m);
  }

  const extrasByBar = new Map<number, ExtraNoteIssue[]>();
  for (const ex of extraNotes) {
    let list = extrasByBar.get(ex.barIndex);
    if (!list) {
      list = [];
      extrasByBar.set(ex.barIndex, list);
    }
    list.push(ex);
  }

  const measures: MeasureDiagnosis[] = [];
  const startBar = take.clock.startBar;
  const endBar = Math.max(startBar, take.clock.endBar);

  for (let barIndex = startBar; barIndex <= endBar; barIndex++) {
    const barMatches = matchesByBar.get(barIndex) ?? [];
    const barExtras = extrasByBar.get(barIndex) ?? [];

    const bExpected = barMatches.length;
    const bMatchedList = barMatches.filter((m) => m.status === 'matched');
    const bMatched = bMatchedList.length;
    const bWrong = barMatches.filter((m) => m.status === 'wrong-pitch').length;
    const bMissed = barMatches.filter((m) => m.status === 'missed').length;
    const bExtra = barExtras.length;
    const bPitchAcc = bExpected > 0 ? bMatched / bExpected : bExtra === 0 ? 1 : 0;

    const bRelErrors = bMatchedList
      .map((m) => m.relativeTimingErrorMs)
      .filter((v): v is number => v !== null);
    const meanRelTiming = bRelErrors.length > 0 ? round1(mean(bRelErrors)) : null;
    const barJitter = bRelErrors.length >= 2 ? round1(stdDev(bRelErrors)) : null;

    const bHoldRatios = bMatchedList
      .filter((m) => m.performed !== null)
      .map((m) => Math.min(2.5, m.performed!.durationMs / Math.max(40, m.expected.expectedDurationMs)));
    const bAvgHold = bHoldRatios.length > 0 ? round2(mean(bHoldRatios)) : null;
    const hasLongExpectedNote = bMatchedList.some((m) => m.expected.expectedDurationMs >= 150);

    const bRhVel: number[] = [];
    const bLhVel: number[] = [];
    for (const m of barMatches) {
      if (!m.performed) continue;
      if (m.expected.hand === 'rh') bRhVel.push(m.performed.velocity);
      else bLhVel.push(m.performed.velocity);
    }
    const rhAvgVelocity = bRhVel.length > 0 ? round1(mean(bRhVel)) : null;
    const lhAvgVelocity = bLhVel.length > 0 ? round1(mean(bLhVel)) : null;
    const chordSpreadMs = computeChordSpreadMs(barMatches);
    const pedalUnclearedAtEntry = unclearedBarSet.has(barIndex);

    const issueTags: string[] = [];
    if (bWrong > 0) issueTags.push(`错${bWrong}音`);
    if (bMissed > 0) issueTags.push(`漏${bMissed}音`);
    if (bExtra > 0) issueTags.push(`多${bExtra}音`);
    if (meanRelTiming !== null && meanRelTiming <= -30) {
      issueTags.push(`抢拍-${Math.round(Math.abs(meanRelTiming))}ms`);
    } else if (meanRelTiming !== null && meanRelTiming >= 30) {
      issueTags.push(`拖拍+${Math.round(meanRelTiming)}ms`);
    }
    if (barJitter !== null && barJitter >= 35) {
      issueTags.push(`节奏不稳(±${Math.round(barJitter)}ms)`);
    }
    if (rhAvgVelocity !== null && lhAvgVelocity !== null && lhAvgVelocity - rhAvgVelocity >= 8) {
      issueTags.push('左手偏重');
    }
    if (bAvgHold !== null && bAvgHold < 0.55 && hasLongExpectedNote) {
      issueTags.push('时值偏短');
    }
    if (pedalUnclearedAtEntry) {
      issueTags.push('踏板未换清');
    }

    const noteIssues: MeasureDiagnosis['noteIssues'] = [];
    let timingOutlierCount = 0;

    for (const m of barMatches) {
      if (m.status === 'missed') {
        noteIssues.push({
          kind: 'missed',
          beatInBar: m.expected.beatInBar,
          hand: m.expected.hand,
          expectedNote: m.expected.noteName,
        });
      } else if (m.status === 'wrong-pitch' && m.performed) {
        noteIssues.push({
          kind: 'wrong-pitch',
          beatInBar: m.expected.beatInBar,
          hand: m.expected.hand,
          expectedNote: m.expected.noteName,
          actualNote: m.performed.noteName,
          timingDeltaMs: m.relativeTimingErrorMs ?? undefined,
        });
      } else if (
        m.status === 'matched' &&
        m.performed &&
        m.relativeTimingErrorMs !== null &&
        Math.abs(m.relativeTimingErrorMs) >= SEVERE_TIMING_OUTLIER_MS
      ) {
        timingOutlierCount += 1;
        noteIssues.push({
          kind: 'timing',
          beatInBar: m.expected.beatInBar,
          hand: m.expected.hand,
          expectedNote: m.expected.noteName,
          actualNote: m.performed.noteName,
          timingDeltaMs: m.relativeTimingErrorMs,
        });
      }
    }

    for (const ex of barExtras) {
      noteIssues.push({
        kind: 'extra',
        beatInBar: ex.beatInBar,
        actualNote: ex.performed.noteName,
      });
    }

    noteIssues.sort((a, b) => a.beatInBar - b.beatInBar);

    let severity = 0;
    if (bWrong > 0 || bMissed > 0) {
      severity += bWrong * 16 + bMissed * 14 + (1 - bPitchAcc) * 30;
    }
    severity += bExtra * 8;
    if (meanRelTiming !== null && Math.abs(meanRelTiming) >= 30) {
      severity += Math.min(20, (Math.abs(meanRelTiming) - 25) * 0.4);
    }
    if (barJitter !== null && barJitter >= 35) {
      severity += Math.min(22, (barJitter - 30) * 0.5);
    }
    severity += Math.min(12, timingOutlierCount * 4);
    if (rhAvgVelocity !== null && lhAvgVelocity !== null && lhAvgVelocity - rhAvgVelocity >= 8) {
      severity += Math.min(12, (lhAvgVelocity - rhAvgVelocity) * 0.5);
    }
    if (bAvgHold !== null && bAvgHold < 0.55 && hasLongExpectedNote) {
      severity += 6;
    }
    if (pedalUnclearedAtEntry) {
      severity += 10;
    }

    const hasAnyIssue = issueTags.length > 0 || noteIssues.length > 0;
    const issueSeverity = hasAnyIssue ? clamp(Math.round(Math.max(1, severity)), 1, 100) : 0;

    measures.push({
      barIndex,
      expectedCount: bExpected,
      matchedCount: bMatched,
      missedCount: bMissed,
      wrongPitchCount: bWrong,
      extraCount: bExtra,
      pitchAccuracy: bPitchAcc,
      meanRelativeTimingMs: meanRelTiming,
      timingJitterMs: barJitter,
      avgHoldRatio: bAvgHold,
      rhAvgVelocity,
      lhAvgVelocity,
      chordSpreadMs,
      pedalUnclearedAtEntry,
      issueSeverity,
      issueTags,
      noteIssues,
    });
  }

  const weakestMeasures = measures
    .filter((m) => m.issueSeverity > 0)
    .sort((a, b) => b.issueSeverity - a.issueSeverity || a.barIndex - b.barIndex)
    .slice(0, 3);

  // --- Fair, Beginner-Encouraging Composite Scores (0..100) ---
  const coverageFactor =
    expectedNoteCount > 0 ? Math.min(1, matchedNoteCount / Math.max(1, expectedNoteCount * 0.5)) : 1;

  const extraPenalty =
    expectedNoteCount > 0
      ? Math.min(20, (extraNoteCount / expectedNoteCount) * 40)
      : Math.min(40, extraNoteCount * 10);
  const pitchScore = clamp(Math.round(pitchAccuracy * 100 - extraPenalty), 0, 100);

  let rhythmScore = 100;
  if (expectedNoteCount > 0 && matchedNoteCount === 0) {
    rhythmScore = 0;
  } else if (expectedNoteCount > 0) {
    const jitterPenalty = Math.max(0, rhythmJitterMs - 12) * 0.9;
    const maePenalty = Math.max(0, meanAbsRelativeTimingMs - 10) * 0.45;
    const driftPenalty = Math.max(0, Math.abs(tempoDriftMs) - 25) * 0.2;
    rhythmScore = clamp(
      Math.round((100 - jitterPenalty - maePenalty - driftPenalty) * coverageFactor),
      0,
      100,
    );
  }

  let expressionScore = 100;
  if (expectedNoteCount > 0 && matchedNoteCount === 0) {
    expressionScore = 0;
  } else if (expectedNoteCount > 0) {
    let expr = 92;
    if (avgHoldRatio !== null) {
      if (avgHoldRatio >= 0.75 && avgHoldRatio <= 1.2) {
        expr += 4;
      } else if (avgHoldRatio < 0.65) {
        expr -= Math.min(25, (0.65 - avgHoldRatio) * 55);
      } else if (avgHoldRatio > 1.6) {
        expr -= Math.min(10, (avgHoldRatio - 1.6) * 10);
      }
    }
    if (handVelocityDiff !== null) {
      if (handVelocityDiff >= 4) {
        expr += 3;
      } else if (handVelocityDiff < -4) {
        expr -= Math.min(22, (-handVelocityDiff - 4) * 1.1);
      }
    }
    if (avgChordSpreadMs !== null) {
      if (avgChordSpreadMs <= 25) {
        expr += 2;
      } else if (avgChordSpreadMs > 35) {
        expr -= Math.min(18, (avgChordSpreadMs - 35) * 0.3);
      }
    }
    if (pedal.used) {
      expr -= Math.min(24, pedal.unclearedBarTransitions.length * 6);
      expr -= Math.min(10, pedal.longHoldBars.length * 2);
    }
    const allVels = [...rhVelocities, ...lhVelocities];
    if (allVels.length >= 6 && stdDev(allVels) >= 4) {
      expr += 2;
    }
    expressionScore = clamp(Math.round(expr * coverageFactor), 0, 100);
  }

  const overallScore = clamp(
    Math.round(pitchScore * 0.5 + rhythmScore * 0.35 + expressionScore * 0.15),
    0,
    100,
  );

  const quickSummary: TakeQuickSummary = {
    overallScore,
    pitchAccuracy,
    rhythmJitterMs,
    latencyBiasMs,
    expectedNoteCount,
    matchedNoteCount,
    wrongNoteCount: wrongPitchCount,
    missedNoteCount,
    extraNoteCount,
    weakestBars: weakestMeasures.map((m) => m.barIndex),
  };

  return {
    takeId: take.id,
    analyzedAt: Date.now(),
    overallScore,
    pitchScore,
    rhythmScore,
    expressionScore,
    expectedNoteCount,
    matchedNoteCount,
    wrongPitchCount,
    missedNoteCount,
    extraNoteCount,
    pitchAccuracy,
    latencyBiasMs,
    rhythmJitterMs,
    meanAbsRelativeTimingMs,
    tempoDriftMs,
    avgChordSpreadMs,
    avgHoldRatio,
    rhDynamics,
    lhDynamics,
    handVelocityDiff,
    pedal,
    measures,
    weakestMeasures,
    noteMatches,
    extraNotes,
    performedNotes,
    quickSummary,
  };
}
