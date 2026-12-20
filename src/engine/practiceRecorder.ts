import * as alphaTab from '@coderline/alphatab';
import { generateTakeId } from '../data/db';
import type {
  MidiRecordEvent,
  MidiRecordEventType,
  PracticeTake,
  RecorderLiveSnapshot,
  RecorderPhase,
  RecordingClockContext,
  RecordingHandTarget,
  ReplayOutputTarget,
  ReplaySnapshot,
  TempoSegment,
  TimeSigSegment,
} from '../recordingTypes';
import type { InstrumentFamily, LoopRange, SyncIndex, TimelineStep } from '../types';

export interface PracticeRecorderConfig {
  scoreId: string;
  scoreTitle: string;
  scoreHash: string;
  targetTrackIndex: number;
  trackName: string;
  instrumentFamily: InstrumentFamily;
  handTarget: RecordingHandTarget;
  accompanimentChannels: number[];
  tempoRate: number;
  countInEnabled: boolean;
  metronomeEnabled: boolean;
  loopRange: LoopRange | null;
  inputDeviceName: string | null;
}

export interface PracticeRecorderCallbacks {
  onStateChange: (snapshot: RecorderLiveSnapshot) => void;
  onStepChange: (step: TimelineStep, currentTick: number) => void;
  onProgress: (currentTick: number, endTick: number) => void;
  onAccompanimentEvents: (events: alphaTab.midi.MidiEvent[]) => void;
  onMetronomeClick: (beatIndex: number, isCountIn: boolean) => void;
  onReleaseAccompaniment: () => void;
  onTakeCompleted: (take: PracticeTake) => void;
  onSessionEnded?: (completedCount: number, wasCancelledBeforeStart?: boolean) => void;
}

export interface RawMidiRecorderInput {
  timeStamp: number;
  type: MidiRecordEventType;
  ch: number;
  d1: number;
  d2: number;
  portName?: string;
  source?: 'midi' | 'virtual';
}

export interface RecordingPlaybackCallbacks {
  onStateChange: (snapshot: ReplaySnapshot) => void;
  onReplayNoteOn: (midi: number, rawVelocity127: number, outputTarget: ReplayOutputTarget) => void;
  onReplayNoteOff: (midi: number, outputTarget: ReplayOutputTarget) => void;
  onReplayCC: (controller: number, value: number, outputTarget: ReplayOutputTarget) => void;
  onAccompanimentEvents: (events: alphaTab.midi.MidiEvent[]) => void;
  onReleaseAll: () => void;
  onCursorTick?: (tick: number) => void;
}

interface MetronomePoint {
  tick: number;
  beatIndex: number;
}

interface HeldKeyEntry {
  ch: number;
  pitch: number;
  source: 'midi' | 'virtual';
}

interface SustainStateEntry {
  value: number;
  source: 'midi' | 'virtual';
}

const DEFAULT_DIVISION = 960;
const DEFAULT_US_PER_QUARTER = 500000;
const PRE_ROLL_MS = 350;
const FULL_PIECE_TAIL_GRACE_MS = 250;
const PROGRESS_EMIT_INTERVAL_MS = 65;
const LIVE_STATE_EMIT_INTERVAL_MS = 100;
const REPLAY_STATE_EMIT_INTERVAL_MS = 60;

function clampMidiByte(v: number): number {
  return Math.max(0, Math.min(127, Math.round(v)));
}

function clampChannel(ch: number): number {
  return Math.max(0, Math.min(15, Math.round(ch)));
}

function clampTempoRate(rate: number): number {
  if (!Number.isFinite(rate) || rate <= 0) return 1;
  return Math.max(0.25, Math.min(2, rate));
}

function roundMs(ms: number): number {
  return Math.round(ms * 100) / 100;
}

function generateSessionId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `sess-${crypto.randomUUID()}`;
  }
  return `sess-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function normalizeTempoSegments(segments: readonly TempoSegment[]): TempoSegment[] {
  const valid = segments
    .filter((s) => Number.isFinite(s.tick) && Number.isFinite(s.usPerQuarter) && s.usPerQuarter > 0)
    .map((s) => ({ tick: Math.max(0, s.tick), usPerQuarter: s.usPerQuarter }));
  valid.sort((a, b) => a.tick - b.tick);

  // Deduplicate identical ticks keeping the latest tempo event at that tick
  const deduped: TempoSegment[] = [];
  for (const seg of valid) {
    if (deduped.length > 0 && deduped[deduped.length - 1].tick === seg.tick) {
      deduped[deduped.length - 1] = seg;
    } else {
      deduped.push(seg);
    }
  }

  if (deduped.length === 0 || deduped[0].tick > 0) {
    deduped.unshift({ tick: 0, usPerQuarter: DEFAULT_US_PER_QUARTER });
  }
  return deduped;
}

function normalizeTimeSigSegments(segments: readonly TimeSigSegment[]): TimeSigSegment[] {
  const valid = segments
    .filter(
      (s) =>
        Number.isFinite(s.tick) &&
        Number.isFinite(s.numerator) &&
        s.numerator > 0 &&
        Number.isFinite(s.denominator) &&
        s.denominator > 0,
    )
    .map((s) => ({
      tick: Math.max(0, s.tick),
      numerator: Math.max(1, Math.round(s.numerator)),
      denominator: Math.max(1, Math.round(s.denominator)),
    }));
  valid.sort((a, b) => a.tick - b.tick);

  const deduped: TimeSigSegment[] = [];
  for (const seg of valid) {
    if (deduped.length > 0 && deduped[deduped.length - 1].tick === seg.tick) {
      deduped[deduped.length - 1] = seg;
    } else {
      deduped.push(seg);
    }
  }

  if (deduped.length === 0 || deduped[0].tick > 0) {
    deduped.unshift({ tick: 0, numerator: 4, denominator: 4 });
  }
  return deduped;
}

function getTempoUsAt(tick: number, tempoChanges: readonly TempoSegment[]): number {
  let us = tempoChanges[0]?.usPerQuarter ?? DEFAULT_US_PER_QUARTER;
  for (let i = 1; i < tempoChanges.length; i += 1) {
    if (tempoChanges[i].tick <= tick) {
      us = tempoChanges[i].usPerQuarter;
    } else {
      break;
    }
  }
  return us > 0 ? us : DEFAULT_US_PER_QUARTER;
}

function getTimeSigAt(tick: number, timeSignatures: readonly TimeSigSegment[]): TimeSigSegment {
  let ts = timeSignatures[0] ?? { tick: 0, numerator: 4, denominator: 4 };
  for (let i = 1; i < timeSignatures.length; i += 1) {
    if (timeSignatures[i].tick <= tick) {
      ts = timeSignatures[i];
    } else {
      break;
    }
  }
  return ts;
}

function absoluteTickToMs(
  tick: number,
  division: number,
  tempoRate: number,
  tempoChanges: readonly TempoSegment[],
): number {
  const safeDiv = division > 0 ? division : DEFAULT_DIVISION;
  const safeRate = tempoRate > 0 ? tempoRate : 1;
  const tempos = tempoChanges.length > 0 ? tempoChanges : [{ tick: 0, usPerQuarter: DEFAULT_US_PER_QUARTER }];

  let currentUs = tempos[0].usPerQuarter > 0 ? tempos[0].usPerQuarter : DEFAULT_US_PER_QUARTER;
  if (tick < 0) {
    return ((tick * (currentUs / 1000)) / safeDiv) / safeRate;
  }

  let cursor = 0;
  let ms = 0;

  for (let i = 0; i < tempos.length; i += 1) {
    const seg = tempos[i];
    if (seg.tick <= 0) {
      if (seg.usPerQuarter > 0) currentUs = seg.usPerQuarter;
      continue;
    }
    if (seg.tick >= tick) {
      break;
    }
    if (seg.tick > cursor) {
      ms += (((seg.tick - cursor) * (currentUs / 1000)) / safeDiv) / safeRate;
      cursor = seg.tick;
    }
    if (seg.usPerQuarter > 0) currentUs = seg.usPerQuarter;
  }

  if (tick > cursor) {
    ms += (((tick - cursor) * (currentUs / 1000)) / safeDiv) / safeRate;
  }
  return ms;
}

function absoluteMsToTick(
  absMs: number,
  division: number,
  tempoRate: number,
  tempoChanges: readonly TempoSegment[],
): number {
  const safeDiv = division > 0 ? division : DEFAULT_DIVISION;
  const safeRate = tempoRate > 0 ? tempoRate : 1;
  const tempos = tempoChanges.length > 0 ? tempoChanges : [{ tick: 0, usPerQuarter: DEFAULT_US_PER_QUARTER }];

  let currentUs = tempos[0].usPerQuarter > 0 ? tempos[0].usPerQuarter : DEFAULT_US_PER_QUARTER;
  if (absMs <= 0) {
    return (absMs * safeDiv * safeRate) / (currentUs / 1000);
  }

  let cursor = 0;
  let accMs = 0;

  for (let i = 0; i < tempos.length; i += 1) {
    const seg = tempos[i];
    if (seg.tick <= 0) {
      if (seg.usPerQuarter > 0) currentUs = seg.usPerQuarter;
      continue;
    }
    if (seg.tick > cursor) {
      const segDurationMs = (((seg.tick - cursor) * (currentUs / 1000)) / safeDiv) / safeRate;
      if (accMs + segDurationMs >= absMs) {
        const remMs = absMs - accMs;
        return cursor + (remMs * safeDiv * safeRate) / (currentUs / 1000);
      }
      accMs += segDurationMs;
      cursor = seg.tick;
    }
    if (seg.usPerQuarter > 0) currentUs = seg.usPerQuarter;
  }

  const remMs = absMs - accMs;
  return cursor + (remMs * safeDiv * safeRate) / (currentUs / 1000);
}

/**
 * Extracts a deterministic musical clock snapshot from SyncIndex + alphaTab MidiFile
 * for the selected bar loop (or full piece) and playback tempoRate.
 */
export function extractClockFromMidiFile(
  syncIndex: SyncIndex,
  midiFile: alphaTab.midi.MidiFile | null,
  loopRange: LoopRange | null,
  tempoRate: number,
): RecordingClockContext {
  const division = midiFile?.division && midiFile.division > 0 ? midiFile.division : DEFAULT_DIVISION;
  const safeRate = clampTempoRate(tempoRate);

  const lastBarEnd = syncIndex.barEndTicks[syncIndex.barEndTicks.length - 1] ?? 1;
  const scoreEndTick = Math.max(1, lastBarEnd);

  let startBar = 0;
  let endBar = Math.max(0, syncIndex.barCount - 1);
  let rangeStartTick = 0;
  let rangeEndTick = scoreEndTick;

  if (syncIndex.barCount > 0 && loopRange) {
    const s = Math.max(0, Math.min(loopRange.startBar, syncIndex.barCount - 1));
    const e = Math.max(s, Math.min(loopRange.endBar, syncIndex.barCount - 1));
    const sTick = syncIndex.barStartTicks[s] ?? 0;
    const eTick = syncIndex.barEndTicks[e] ?? scoreEndTick;
    if (eTick > sTick) {
      startBar = s;
      endBar = e;
      rangeStartTick = sTick;
      rangeEndTick = eTick;
    }
  }

  const rawTempos: TempoSegment[] = [];
  const rawTimeSigs: TimeSigSegment[] = [];

  const TEMPO = alphaTab.midi.MidiEventType.TempoChange;
  const TS = alphaTab.midi.MidiEventType.TimeSignature;

  if (midiFile?.events) {
    for (const ev of midiFile.events) {
      if (ev.type === TEMPO) {
        const tEv = ev as alphaTab.midi.TempoChangeEvent;
        if (tEv.microSecondsPerQuarterNote > 0) {
          rawTempos.push({ tick: tEv.tick, usPerQuarter: tEv.microSecondsPerQuarterNote });
        }
      } else if (ev.type === TS) {
        const tsEv = ev as alphaTab.midi.TimeSignatureEvent;
        const denom = 1 << Math.max(0, Math.min(5, tsEv.denominatorIndex ?? 2));
        rawTimeSigs.push({
          tick: tsEv.tick,
          numerator: Math.max(1, tsEv.numerator || 4),
          denominator: denom,
        });
      }
    }
  }

  return {
    division,
    tempoRate: safeRate,
    rangeStartTick,
    rangeEndTick,
    startBar,
    endBar,
    tempoChanges: normalizeTempoSegments(rawTempos),
    timeSignatures: normalizeTimeSigSegments(rawTimeSigs),
    barStartTicks: [...syncIndex.barStartTicks],
  };
}

/**
 * Converts an absolute MIDI tick into take-relative milliseconds (where `t = 0` at `clock.rangeStartTick`),
 * integrating piecewise across `clock.tempoChanges` scaled by `1 / clock.tempoRate`.
 */
export function tickToRelativeMs(tick: number, clock: RecordingClockContext): number {
  if (!Number.isFinite(tick)) return 0;
  const tempos = normalizeTempoSegments(clock.tempoChanges);
  const absMs = absoluteTickToMs(tick, clock.division, clock.tempoRate, tempos);
  const baseMs = absoluteTickToMs(clock.rangeStartTick, clock.division, clock.tempoRate, tempos);
  return absMs - baseMs;
}

/**
 * Converts take-relative milliseconds (where `t = 0` at `clock.rangeStartTick`) into an absolute MIDI tick,
 * serving as the exact piecewise inverse of `tickToRelativeMs`.
 */
export function relativeMsToTick(relMs: number, clock: RecordingClockContext): number {
  if (!Number.isFinite(relMs)) return clock.rangeStartTick;
  const tempos = normalizeTempoSegments(clock.tempoChanges);
  const baseMs = absoluteTickToMs(clock.rangeStartTick, clock.division, clock.tempoRate, tempos);
  return absoluteMsToTick(baseMs + relMs, clock.division, clock.tempoRate, tempos);
}

function extractPlayableMidiEvents(midiFile: alphaTab.midi.MidiFile | null): alphaTab.midi.MidiEvent[] {
  if (!midiFile?.events || midiFile.events.length === 0) return [];
  const NOTE_ON = alphaTab.midi.MidiEventType.NoteOn;
  const NOTE_OFF = alphaTab.midi.MidiEventType.NoteOff;
  const CC = alphaTab.midi.MidiEventType.ControlChange;

  const playable: alphaTab.midi.MidiEvent[] = [];
  for (const ev of midiFile.events) {
    if (ev.type === NOTE_ON || ev.type === NOTE_OFF) {
      playable.push(ev);
    } else if (ev.type === CC) {
      const ccEv = ev as alphaTab.midi.ControlChangeEvent;
      if (ccEv.controller === 64) playable.push(ev);
    }
  }

  const orderWeight = (type: alphaTab.midi.MidiEventType): number => {
    if (type === NOTE_OFF) return 10;
    if (type === CC) return 20;
    return 30;
  };
  playable.sort((a, b) => a.tick - b.tick || orderWeight(a.type) - orderWeight(b.type));
  return playable;
}

function recordEventOrderWeight(type: MidiRecordEventType): number {
  if (type === 'noteOff') return 10;
  if (type === 'cc') return 20;
  if (type === 'pitchBend' || type === 'aftertouch' || type === 'polyAftertouch') return 25;
  return 30;
}

function sortRecordEventsChronologically(events: readonly MidiRecordEvent[]): MidiRecordEvent[] {
  return events
    .map((ev, idx) => ({ ev, idx }))
    .sort((a, b) => {
      if (a.ev.t !== b.ev.t) return a.ev.t - b.ev.t;
      const wDiff = recordEventOrderWeight(a.ev.type) - recordEventOrderWeight(b.ev.type);
      return wDiff !== 0 ? wDiff : a.idx - b.idx;
    })
    .map((item) => item.ev);
}

/**
 * Fixed-tempo MIDI Practice Recording Engine.
 *
 * Anchors each take to a drift-free DOMHighResTimeStamp (`takeStartMs`) aligned with Web MIDI
 * hardware timestamps, supports 1-bar count-in with 350ms pre-roll capture, continuous held-key
 * and CC64 sustain tracking across boundaries, live accompaniment + metronome driving, and
 * seamless phase-locked multi-take A-B loop auto-splitting.
 */
export class PracticeRecorderController {
  private syncIndex: SyncIndex | null = null;
  private midiFile: alphaTab.midi.MidiFile | null = null;
  private scoreEndTick = 1;
  private metronomePoints: MetronomePoint[] = [];
  private playableEvents: alphaTab.midi.MidiEvent[] = [];

  private config: PracticeRecorderConfig = {
    scoreId: '',
    scoreTitle: '',
    scoreHash: '',
    targetTrackIndex: 0,
    trackName: '',
    instrumentFamily: 'piano',
    handTarget: 'both',
    accompanimentChannels: [],
    tempoRate: 1,
    countInEnabled: false,
    metronomeEnabled: false,
    loopRange: null,
    inputDeviceName: null,
  };
  private accompanimentChannelSet = new Set<number>();

  private callbacks: PracticeRecorderCallbacks;

  private active = false;
  private phase: RecorderPhase = 'idle';
  private rafId: number | null = null;

  private sessionId = '';
  private currentTakeNumber = 1;
  private completedTakesInSession = 0;

  // Active take clock & range state
  private takeClock: RecordingClockContext | null = null;
  private rangeStartTick = 0;
  private rangeEndTick = 1;
  private rangeDurationMs = 1000;
  private armedAnchorTick = 0;
  private armedAnchorMs = 0;
  private takeStartMs = 0;
  private currentTick = 0;
  private lastEmittedBarIndex: number | null = null;
  private lastProgressEmitMs = 0;
  private lastStateEmitMs = 0;
  private fullPieceTailReached = false;

  // Snapshot flags for the active take metadata
  private takeLoopRange: LoopRange | null = null;
  private countInUsedInTake = false;
  private metronomeUsedInTake = false;
  private accompanimentUsedInTake = false;

  // Count-in state
  private countInBeat: number | null = null;
  private countInTotalBeats = 4;
  private countInBeatDurMs = 500;
  private countInStartedAtMs = 0;
  private plannedTakeStartMs = 0;
  private countInNextBeatIdx = 0;

  // Score sequencer pointers
  private timelineSteps: TimelineStep[] = [];
  private nextTimelineIdx = 0;
  private nextEventIdx = 0;
  private nextMetroIdx = 0;

  // Captured events & live key/sustain state
  private currentEvents: MidiRecordEvent[] = [];
  private capturedNoteOnCount = 0;
  private takeHeldKeys = new Map<string, HeldKeyEntry>();
  private takeHasPreRollCc64Channels = new Set<number>();
  private physicalHeldKeys = new Map<string, HeldKeyEntry>();
  private lastCc64ByChannel = new Map<number, SustainStateEntry>();
  private lastObservedPortName: string | null = null;

  constructor(callbacks: PracticeRecorderCallbacks) {
    this.callbacks = callbacks;
  }

  setCallbacks(callbacks: PracticeRecorderCallbacks): void {
    this.callbacks = callbacks;
  }

  loadScore(syncIndex: SyncIndex | null, midiFile: alphaTab.midi.MidiFile | null): void {
    if (this.active) {
      this.stop(false);
    }
    this.syncIndex = syncIndex;
    this.midiFile = midiFile;

    const lastBarEnd = syncIndex?.barEndTicks[syncIndex.barEndTicks.length - 1] ?? 1;
    this.scoreEndTick = Math.max(1, lastBarEnd);
    this.playableEvents = extractPlayableMidiEvents(midiFile);

    const metros: MetronomePoint[] = [];
    const METRO = alphaTab.midi.MidiEventType.AlphaTabMetronome;
    if (midiFile?.events) {
      for (const ev of midiFile.events) {
        if (ev.type === METRO) {
          const mEv = ev as alphaTab.midi.AlphaTabMetronomeEvent;
          metros.push({
            tick: mEv.tick,
            beatIndex: typeof mEv.metronomeNumerator === 'number' ? mEv.metronomeNumerator : 0,
          });
        }
      }
    }
    metros.sort((a, b) => a.tick - b.tick);

    if (metros.length === 0 && syncIndex && syncIndex.barCount > 0) {
      // Fallback synthesized metronome points when MidiFile has no AlphaTabMetronome events
      const clock = extractClockFromMidiFile(syncIndex, midiFile, null, 1);
      for (let b = 0; b < syncIndex.barCount; b += 1) {
        const barStart = syncIndex.barStartTicks[b] ?? 0;
        const barEnd = syncIndex.barEndTicks[b] ?? barStart + clock.division * 4;
        const ts = getTimeSigAt(barStart, clock.timeSignatures);
        const beatTicks = (clock.division * 4) / Math.max(1, ts.denominator);
        for (let beatIdx = 0; beatIdx < ts.numerator; beatIdx += 1) {
          const tick = Math.round(barStart + beatIdx * beatTicks);
          if (tick >= barEnd) break;
          metros.push({ tick, beatIndex: beatIdx });
        }
      }
    }

    this.metronomePoints = metros;
  }

  updateConfig(next: PracticeRecorderConfig): void {
    const prev = this.config;
    const accChanged =
      prev.accompanimentChannels.length !== next.accompanimentChannels.length ||
      prev.accompanimentChannels.some((ch, idx) => ch !== next.accompanimentChannels[idx]);

    this.config = {
      ...next,
      accompanimentChannels: [...next.accompanimentChannels],
      loopRange: next.loopRange ? { ...next.loopRange } : null,
    };
    this.accompanimentChannelSet = new Set(next.accompanimentChannels);

    if (!this.active) {
      this.emitState();
      return;
    }

    if (this.config.metronomeEnabled) {
      this.metronomeUsedInTake = true;
    }
    if (this.accompanimentChannelSet.size > 0) {
      this.accompanimentUsedInTake = true;
    }

    if (accChanged) {
      this.callbacks.onReleaseAccompaniment();
    }
  }

  isActive(): boolean {
    return this.active;
  }

  getSnapshot(): RecorderLiveSnapshot {
    const elapsedMs =
      this.active && this.phase === 'recording'
        ? Math.max(0, Math.round(performance.now() - this.takeStartMs))
        : 0;
    const activeLoop = this.active ? this.takeLoopRange : this.config.loopRange;
    const activeTempoRate = this.active && this.takeClock ? this.takeClock.tempoRate : this.config.tempoRate;

    return {
      active: this.active,
      phase: this.phase,
      countInBeat: this.countInBeat,
      currentBarIndex: this.active ? this.findBarIndexForTick(this.currentTick) : null,
      currentTick: this.active ? this.currentTick : 0,
      elapsedMs,
      currentTakeNumber: this.currentTakeNumber,
      completedTakesInSession: this.completedTakesInSession,
      capturedNoteCount: this.capturedNoteOnCount,
      handTarget: this.config.handTarget,
      loopRange: activeLoop ? { ...activeLoop } : null,
      tempoRate: activeTempoRate,
    };
  }

  start(): boolean {
    if (!this.syncIndex || (this.syncIndex.timeline.length === 0 && this.syncIndex.barCount === 0)) {
      return false;
    }

    if (this.active) {
      this.stop(false);
    }

    this.callbacks.onReleaseAccompaniment();

    this.sessionId = generateSessionId();
    this.currentTakeNumber = 1;
    this.completedTakesInSession = 0;
    this.lastObservedPortName = null;

    this.takeLoopRange = this.config.loopRange ? { ...this.config.loopRange } : null;
    const clock = extractClockFromMidiFile(
      this.syncIndex,
      this.midiFile,
      this.takeLoopRange,
      this.config.tempoRate,
    );
    this.takeClock = clock;
    this.rangeStartTick = clock.rangeStartTick;
    this.rangeEndTick = clock.rangeEndTick;
    this.rangeDurationMs = Math.max(1, tickToRelativeMs(clock.rangeEndTick, clock));

    this.countInUsedInTake = this.config.countInEnabled;
    this.metronomeUsedInTake = this.config.metronomeEnabled;
    this.accompanimentUsedInTake = this.accompanimentChannelSet.size > 0;

    this.resetTakeBuffersAndPointers();
    this.armedAnchorTick = this.rangeStartTick;
    this.armedAnchorMs = 0;
    this.currentTick = this.rangeStartTick;
    this.lastEmittedBarIndex = this.findBarIndexForTick(this.rangeStartTick);
    this.lastProgressEmitMs = 0;
    this.lastStateEmitMs = performance.now();
    this.fullPieceTailReached = false;
    this.active = true;

    if (this.config.countInEnabled) {
      this.emitStepForTick(this.rangeStartTick);
      this.callbacks.onProgress(this.rangeStartTick, this.scoreEndTick);
      this.beginCountIn(clock);
      this.startLoop();
    } else {
      this.beginArmedPhase(clock);
    }

    this.emitState();
    return true;
  }

  /**
   * Immediately transitions an armed recorder into active recording from `rangeStartTick`
   * (useful when the user wants to hear a leading accompaniment intro before playing).
   */
  startNow(): boolean {
    if (!this.active || this.phase !== 'armed' || !this.takeClock) return false;
    this.resetTakeBuffersAndPointers();
    this.armedAnchorTick = this.rangeStartTick;
    this.armedAnchorMs = 0;
    this.emitStepForTick(this.rangeStartTick);
    this.callbacks.onProgress(this.rangeStartTick, this.scoreEndTick);
    this.beginRecordingPhase(performance.now(), false, this.rangeStartTick);
    this.startLoop();
    this.emitState();
    return true;
  }

  stop(savePartial = true): void {
    this.stopLoop();
    const wasActive = this.active;
    if (!wasActive) {
      this.phase = 'idle';
      this.countInBeat = null;
      return;
    }

    const wasArmedOnly = this.phase === 'armed' && this.completedTakesInSession === 0;
    let completedCount = this.completedTakesInSession;
    if (savePartial && this.phase === 'recording' && this.capturedNoteOnCount > 0 && this.takeClock) {
      const now = performance.now();
      const elapsedMs = Math.max(0, now - this.takeStartMs);
      const maxEventT = this.currentEvents.reduce((max, ev) => Math.max(max, ev.t), 0);
      const actualDurationMs = Math.max(1, Math.round(Math.max(elapsedMs, maxEventT)));
      const take = this.buildFinalizedTake(this.currentEvents, this.takeHeldKeys, actualDurationMs);
      this.completedTakesInSession += 1;
      completedCount = this.completedTakesInSession;
      this.callbacks.onTakeCompleted(take);
    }

    this.resetToIdle();
    this.callbacks.onReleaseAccompaniment();
    this.emitState();
    this.callbacks.onSessionEnded?.(completedCount, wasArmedOnly);
  }

  handleRawMidiInput(ev: RawMidiRecorderInput): void {
    const ch = clampChannel(ev.ch);
    const d1 = clampMidiByte(ev.d1);
    const d2 = clampMidiByte(ev.d2);
    const source: 'midi' | 'virtual' = ev.source ?? 'midi';
    const type: MidiRecordEventType = ev.type === 'noteOn' && d2 <= 0 ? 'noteOff' : ev.type;
    const now = performance.now();
    const ts =
      typeof ev.timeStamp === 'number' && Number.isFinite(ev.timeStamp) && Math.abs(ev.timeStamp - now) <= 5000
        ? ev.timeStamp
        : now;

    // Continuously track physical held keys and sustain pedal across idle / count-in / loop boundaries
    const key = `${ch}:${d1}`;
    if (type === 'noteOn') {
      this.physicalHeldKeys.set(key, { ch, pitch: d1, source });
    } else if (type === 'noteOff') {
      this.physicalHeldKeys.delete(key);
    } else if (type === 'cc' && d1 === 64) {
      this.lastCc64ByChannel.set(ch, { value: d2, source });
    }

    if (ev.portName && ev.portName.trim()) {
      this.lastObservedPortName = ev.portName.trim();
    }

    if (!this.active) return;

    if (this.phase === 'armed') {
      // Wait calmly until the pianist strikes their first key (sustain/CC changes are tracked in lastCc64ByChannel)
      if (type !== 'noteOn') return;
      const anchoredStartMs = ts - this.armedAnchorMs;
      this.beginRecordingPhase(anchoredStartMs, false, this.armedAnchorTick);
      this.startLoop();
      // Fall through immediately to capture this very first key with exact hardware timestamp!
    }

    if (this.phase === 'count-in') {
      const relMs = ts - this.plannedTakeStartMs;
      if (relMs < -PRE_ROLL_MS) return;

      const t = roundMs(relMs);
      if (type === 'noteOn') {
        this.currentEvents.push({ t, type: 'noteOn', ch, d1, d2, source });
        this.takeHeldKeys.set(key, { ch, pitch: d1, source });
        this.capturedNoteOnCount += 1;
        this.emitState();
      } else if (type === 'noteOff') {
        if (this.takeHeldKeys.has(key)) {
          this.currentEvents.push({ t, type: 'noteOff', ch, d1, d2: 0, source });
          this.takeHeldKeys.delete(key);
        }
      } else {
        this.currentEvents.push({ t, type, ch, d1, d2, source });
        if (type === 'cc' && d1 === 64) {
          this.takeHasPreRollCc64Channels.add(ch);
        }
      }
      return;
    }

    if (this.phase !== 'recording') return;

    const t = roundMs(ts - this.takeStartMs);
    if (type === 'noteOn') {
      this.currentEvents.push({ t, type: 'noteOn', ch, d1, d2, source });
      this.takeHeldKeys.set(key, { ch, pitch: d1, source });
      this.capturedNoteOnCount += 1;
      this.emitState();
    } else if (type === 'noteOff') {
      if (this.takeHeldKeys.has(key)) {
        this.currentEvents.push({ t, type: 'noteOff', ch, d1, d2: 0, source });
        this.takeHeldKeys.delete(key);
      }
    } else {
      this.currentEvents.push({ t, type, ch, d1, d2, source });
    }
  }

  handleVirtualKeyNoteOn(midi: number, velocity01 = 0.85): void {
    const pitch = clampMidiByte(midi);
    const vel = Math.max(1, clampMidiByte(velocity01 * 127));
    this.handleRawMidiInput({
      timeStamp: performance.now(),
      type: 'noteOn',
      ch: 0,
      d1: pitch,
      d2: vel,
      source: 'virtual',
    });
  }

  handleVirtualKeyNoteOff(midi: number): void {
    const pitch = clampMidiByte(midi);
    this.handleRawMidiInput({
      timeStamp: performance.now(),
      type: 'noteOff',
      ch: 0,
      d1: pitch,
      d2: 0,
      source: 'virtual',
    });
  }

  dispose(): void {
    this.stop(false);
    this.physicalHeldKeys.clear();
    this.lastCc64ByChannel.clear();
  }

  private resetToIdle(): void {
    this.active = false;
    this.phase = 'idle';
    this.countInBeat = null;
    this.currentTick = 0;
    this.armedAnchorTick = 0;
    this.armedAnchorMs = 0;
    this.lastEmittedBarIndex = null;
    this.fullPieceTailReached = false;
    this.takeClock = null;
    this.takeLoopRange = null;
    this.currentEvents = [];
    this.capturedNoteOnCount = 0;
    this.takeHeldKeys.clear();
    this.takeHasPreRollCc64Channels.clear();
    this.currentTakeNumber = 1;
    this.completedTakesInSession = 0;
  }

  private resetTakeBuffersAndPointers(): void {
    this.currentEvents = [];
    this.capturedNoteOnCount = 0;
    this.takeHeldKeys.clear();
    this.takeHasPreRollCc64Channels.clear();

    if (this.syncIndex) {
      this.timelineSteps = this.syncIndex.timeline.filter(
        (s) =>
          s.absoluteTick >= this.rangeStartTick &&
          s.absoluteTick < this.rangeEndTick &&
          s.beats.some((b) => !b.isGrace),
      );
    } else {
      this.timelineSteps = [];
    }

    this.nextTimelineIdx = 0;

    this.nextEventIdx = this.playableEvents.findIndex((e) => e.tick >= this.rangeStartTick);
    if (this.nextEventIdx === -1) this.nextEventIdx = this.playableEvents.length;

    this.nextMetroIdx = this.metronomePoints.findIndex((m) => m.tick >= this.rangeStartTick);
    if (this.nextMetroIdx === -1) this.nextMetroIdx = this.metronomePoints.length;
  }

  private findFirstTargetNoteTick(): number {
    if (!this.syncIndex) return this.rangeStartTick;
    const targetTrack = this.config.targetTrackIndex;
    const hand = this.config.handTarget;

    for (const step of this.syncIndex.timeline) {
      if (step.absoluteTick < this.rangeStartTick || step.absoluteTick >= this.rangeEndTick) continue;
      for (const beat of step.beats) {
        if (beat.trackIndex !== targetTrack) continue;
        if (beat.isRest || beat.isGrace || beat.notes.length === 0) continue;
        const staffOk =
          hand === 'both'
            ? beat.staffIndex === 0 || beat.staffIndex === 1
            : hand === 'lh'
              ? beat.staffIndex === 1
              : beat.staffIndex === 0;
        if (!staffOk) continue;
        if (beat.notes.some((n) => !n.isTieDestination && Number.isFinite(n.midi))) {
          return step.absoluteTick;
        }
      }
    }
    return this.rangeStartTick;
  }

  private beginArmedPhase(clock: RecordingClockContext): void {
    this.phase = 'armed';
    this.countInBeat = null;
    this.armedAnchorTick = this.findFirstTargetNoteTick();
    this.armedAnchorMs = Math.max(0, tickToRelativeMs(this.armedAnchorTick, clock));
    this.currentTick = this.armedAnchorTick;
    this.lastEmittedBarIndex = this.findBarIndexForTick(this.armedAnchorTick);

    this.emitStepForTick(this.armedAnchorTick);
    this.callbacks.onProgress(this.armedAnchorTick, this.scoreEndTick);
  }

  private seedInitialSustainState(anchorMs = 0): void {
    if (this.lastCc64ByChannel.size === 0) return;
    const earliestT = this.currentEvents.reduce((min, ev) => Math.min(min, ev.t), anchorMs);
    const seedT = roundMs(Math.min(anchorMs, earliestT));

    for (const [ch, state] of this.lastCc64ByChannel.entries()) {
      if (state.value > 0 && !this.takeHasPreRollCc64Channels.has(ch)) {
        this.currentEvents.push({
          t: seedT,
          type: 'cc',
          ch,
          d1: 64,
          d2: state.value,
          source: state.source,
        });
      }
    }
  }

  private beginCountIn(clock: RecordingClockContext): void {
    const ts = getTimeSigAt(this.rangeStartTick, clock.timeSignatures);
    const usPerQuarter = getTempoUsAt(this.rangeStartTick, clock.tempoChanges);
    const quarterMs = usPerQuarter / 1000 / clock.tempoRate;

    this.countInTotalBeats = Math.max(1, ts.numerator);
    this.countInBeatDurMs = Math.max(180, quarterMs * (4 / Math.max(1, ts.denominator)));
    this.countInStartedAtMs = performance.now();
    this.plannedTakeStartMs = this.countInStartedAtMs + this.countInTotalBeats * this.countInBeatDurMs;
    this.countInNextBeatIdx = 1;
    this.countInBeat = 1;
    this.phase = 'count-in';

    this.callbacks.onMetronomeClick(0, true);
  }

  private beginRecordingPhase(
    takeStartMs: number,
    fromCountIn: boolean,
    anchorTick = this.rangeStartTick,
  ): void {
    this.phase = 'recording';
    this.countInBeat = null;
    this.takeStartMs = takeStartMs;
    this.currentTick = anchorTick;
    this.fullPieceTailReached = false;

    // If starting at an anchored first-note tick past rangeStartTick, skip preceding intro pointers
    if (anchorTick > this.rangeStartTick) {
      while (
        this.nextTimelineIdx < this.timelineSteps.length &&
        this.timelineSteps[this.nextTimelineIdx].absoluteTick < anchorTick
      ) {
        this.nextTimelineIdx += 1;
      }
      while (
        this.nextEventIdx < this.playableEvents.length &&
        this.playableEvents[this.nextEventIdx].tick < anchorTick
      ) {
        this.nextEventIdx += 1;
      }
      while (
        this.nextMetroIdx < this.metronomePoints.length &&
        this.metronomePoints[this.nextMetroIdx].tick < anchorTick
      ) {
        this.nextMetroIdx += 1;
      }
    }

    const anchorMs = this.takeClock ? Math.max(0, tickToRelativeMs(anchorTick, this.takeClock)) : 0;
    this.seedInitialSustainState(anchorMs);

    // Immediately trigger anchor-tick accompaniment and metronome so Beat 1 hits cleanly
    this.dispatchAccompanimentUpTo(anchorTick, true);
    this.dispatchMetronomeUpTo(anchorTick, true);
    if (!fromCountIn) {
      this.advanceTimelineUpTo(anchorTick);
    }
  }

  private startLoop(): void {
    if (this.rafId !== null) return;
    const tickFrame = (now: number) => {
      this.rafId = null;
      if (!this.active) return;
      this.onAnimationFrame(now);
      if (this.active) {
        this.rafId = window.requestAnimationFrame(tickFrame);
      }
    };
    this.rafId = window.requestAnimationFrame(tickFrame);
  }

  private stopLoop(): void {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  private onAnimationFrame(now: number): void {
    if (!this.takeClock) return;

    if (this.phase === 'count-in') {
      const elapsed = now - this.countInStartedAtMs;
      let beatChanged = false;
      while (
        this.countInNextBeatIdx < this.countInTotalBeats &&
        elapsed >= this.countInNextBeatIdx * this.countInBeatDurMs
      ) {
        this.countInBeat = this.countInNextBeatIdx + 1;
        this.callbacks.onMetronomeClick(this.countInNextBeatIdx, true);
        this.countInNextBeatIdx += 1;
        beatChanged = true;
      }

      if (now >= this.plannedTakeStartMs) {
        this.beginRecordingPhase(this.plannedTakeStartMs, true);
        this.emitState();
        // Fall through immediately so Beat 1 clock update happens on this very frame
      } else {
        if (beatChanged) {
          this.emitState();
        }
        return;
      }
    }

    if (this.phase !== 'recording') return;

    const elapsedMs = Math.max(0, now - this.takeStartMs);

    // Loop mode: seamless phase-locked auto-split into Take N+1
    if (this.takeLoopRange !== null && elapsedMs >= this.rangeDurationMs) {
      this.handleLoopBoundaryReached(now);
      return;
    }

    // Full-piece mode: capture a tiny 250ms tail grace for final-beat releases before stopping
    if (this.takeLoopRange === null && elapsedMs >= this.rangeDurationMs) {
      if (!this.fullPieceTailReached) {
        this.fullPieceTailReached = true;
        this.currentTick = this.rangeEndTick;
        this.dispatchAccompanimentUpTo(this.rangeEndTick, false);
        this.callbacks.onProgress(this.rangeEndTick, this.scoreEndTick);
        this.emitState();
      }
      if (elapsedMs >= this.rangeDurationMs + FULL_PIECE_TAIL_GRACE_MS) {
        this.handleFullPieceCompleted();
      }
      return;
    }

    const nextTick = Math.min(this.rangeEndTick, relativeMsToTick(elapsedMs, this.takeClock));
    this.currentTick = nextTick;
    this.dispatchAccompanimentUpTo(nextTick, true);
    this.dispatchMetronomeUpTo(nextTick, true);
    this.advanceTimelineUpTo(nextTick);

    if (now - this.lastProgressEmitMs >= PROGRESS_EMIT_INTERVAL_MS) {
      this.lastProgressEmitMs = now;
      this.callbacks.onProgress(nextTick, this.scoreEndTick);
    }

    const barIdx = this.findBarIndexForTick(nextTick);
    if (barIdx !== this.lastEmittedBarIndex || now - this.lastStateEmitMs >= LIVE_STATE_EMIT_INTERVAL_MS) {
      this.lastEmittedBarIndex = barIdx;
      this.lastStateEmitMs = now;
      this.emitState();
    }
  }

  private handleLoopBoundaryReached(now: number): void {
    const boundaryMs = this.takeStartMs + this.rangeDurationMs;
    const takeDurMs = Math.max(1, Math.round(this.rangeDurationMs));

    // Finish any remaining accompaniment before boundary (strictly < rangeEndTick)
    this.dispatchAccompanimentUpTo(this.rangeEndTick, false);

    // Partition events: < rangeDurationMs belong to Take N, >= rangeDurationMs carry into Take N+1
    const takeNEvents: MidiRecordEvent[] = [];
    const carryOverEvents: MidiRecordEvent[] = [];
    const takeNHeld = new Map<string, HeldKeyEntry>();
    const takeNEndCc64 = new Map<number, SustainStateEntry>();
    let takeNNoteOns = 0;

    for (const ev of this.currentEvents) {
      if (ev.t < this.rangeDurationMs) {
        takeNEvents.push(ev);
        const key = `${ev.ch}:${ev.d1}`;
        if (ev.type === 'noteOn' && ev.d2 > 0) {
          takeNNoteOns += 1;
          takeNHeld.set(key, { ch: ev.ch, pitch: ev.d1, source: ev.source ?? 'midi' });
        } else if (ev.type === 'noteOff') {
          takeNHeld.delete(key);
        } else if (ev.type === 'cc' && ev.d1 === 64) {
          takeNEndCc64.set(ev.ch, { value: ev.d2, source: ev.source ?? 'midi' });
        }
      } else {
        carryOverEvents.push({ ...ev, t: roundMs(ev.t - this.rangeDurationMs) });
      }
    }

    if (takeNNoteOns > 0) {
      const finalizedTake = this.buildFinalizedTake(takeNEvents, takeNHeld, takeDurMs);
      this.completedTakesInSession += 1;
      this.callbacks.onTakeCompleted(finalizedTake);
    }
    this.currentTakeNumber += 1;

    // Release accompaniment cleanly and roll into Take N+1 preserving groove timing phase
    this.callbacks.onReleaseAccompaniment();

    // Guard against runaway catch-up if tab was suspended for a long duration
    const overshootMs = now - boundaryMs;
    this.takeStartMs = overshootMs >= this.rangeDurationMs ? now : boundaryMs;

    // Reset metadata flags for the new loop take
    this.countInUsedInTake = false;
    this.metronomeUsedInTake = this.config.metronomeEnabled;
    this.accompanimentUsedInTake = this.accompanimentChannelSet.size > 0;

    this.resetTakeBuffersAndPointers();

    // Re-seed initial CC64 from exact state at boundaryMs if sustain pedal is held across the loop barline
    const carryHasCc64AtZero = new Set<number>();
    for (const ev of carryOverEvents) {
      if (ev.type === 'cc' && ev.d1 === 64 && ev.t <= 0) {
        carryHasCc64AtZero.add(ev.ch);
      }
    }
    for (const [ch, state] of takeNEndCc64.entries()) {
      if (state.value > 0 && !carryHasCc64AtZero.has(ch)) {
        this.currentEvents.push({
          t: 0,
          type: 'cc',
          ch,
          d1: 64,
          d2: state.value,
          source: state.source,
        });
      }
    }

    // Apply carry-over events that landed in the tiny rAF overshoot right after Beat 1
    for (const ev of carryOverEvents) {
      const key = `${ev.ch}:${ev.d1}`;
      if (ev.type === 'noteOn' && ev.d2 > 0) {
        this.currentEvents.push(ev);
        this.takeHeldKeys.set(key, { ch: ev.ch, pitch: ev.d1, source: ev.source ?? 'midi' });
        this.capturedNoteOnCount += 1;
      } else if (ev.type === 'noteOff') {
        if (this.takeHeldKeys.has(key)) {
          this.currentEvents.push(ev);
          this.takeHeldKeys.delete(key);
        }
      } else {
        this.currentEvents.push(ev);
      }
    }

    const nextElapsedMs = Math.max(0, now - this.takeStartMs);
    const nextTick = this.takeClock
      ? Math.min(this.rangeEndTick, relativeMsToTick(nextElapsedMs, this.takeClock))
      : this.rangeStartTick;
    this.currentTick = nextTick;
    this.lastEmittedBarIndex = this.findBarIndexForTick(nextTick);
    this.lastProgressEmitMs = now;
    this.lastStateEmitMs = now;

    this.emitStepForTick(nextTick);
    this.callbacks.onProgress(nextTick, this.scoreEndTick);
    this.dispatchAccompanimentUpTo(nextTick, true);
    this.dispatchMetronomeUpTo(nextTick, true);
    this.emitState();
  }

  private handleFullPieceCompleted(): void {
    this.stopLoop();
    let completedCount = this.completedTakesInSession;

    if (this.capturedNoteOnCount > 0 && this.takeClock) {
      const maxEventT = this.currentEvents.reduce((max, ev) => Math.max(max, ev.t), 0);
      const durationMs = Math.max(1, Math.round(Math.max(this.rangeDurationMs, maxEventT)));
      const take = this.buildFinalizedTake(this.currentEvents, this.takeHeldKeys, durationMs);
      this.completedTakesInSession += 1;
      completedCount = this.completedTakesInSession;
      this.callbacks.onTakeCompleted(take);
    }

    this.resetToIdle();
    this.callbacks.onReleaseAccompaniment();
    this.emitState();
    this.callbacks.onSessionEnded?.(completedCount);
  }

  private buildFinalizedTake(
    rawEvents: readonly MidiRecordEvent[],
    danglingHeldKeys: ReadonlyMap<string, HeldKeyEntry>,
    durationMs: number,
  ): PracticeTake {
    const events: MidiRecordEvent[] = rawEvents.map((ev) => ({ ...ev }));
    const closeT = roundMs(Math.max(durationMs, events.reduce((m, e) => Math.max(m, e.t), 0)));

    // Synthesize clean noteOff events at take end for any keys still held so durations never dangle
    for (const held of danglingHeldKeys.values()) {
      events.push({
        t: closeT,
        type: 'noteOff',
        ch: held.ch,
        d1: held.pitch,
        d2: 0,
        source: held.source,
      });
    }

    const sortedEvents = sortRecordEventsChronologically(events);
    const clockSnapshot: RecordingClockContext = this.takeClock
      ? {
          ...this.takeClock,
          tempoChanges: this.takeClock.tempoChanges.map((s) => ({ ...s })),
          timeSignatures: this.takeClock.timeSignatures.map((s) => ({ ...s })),
          barStartTicks: this.takeClock.barStartTicks ? [...this.takeClock.barStartTicks] : undefined,
        }
      : {
          division: DEFAULT_DIVISION,
          tempoRate: clampTempoRate(this.config.tempoRate),
          rangeStartTick: this.rangeStartTick,
          rangeEndTick: this.rangeEndTick,
          startBar: 0,
          endBar: 0,
          tempoChanges: [{ tick: 0, usPerQuarter: DEFAULT_US_PER_QUARTER }],
          timeSignatures: [{ tick: 0, numerator: 4, denominator: 4 }],
        };

    return {
      schemaVersion: 1,
      id: generateTakeId(),
      scoreId: this.config.scoreId,
      scoreTitle: this.config.scoreTitle,
      scoreHash: this.config.scoreHash,
      createdAt: Date.now(),
      durationMs: Math.max(1, Math.round(durationMs)),
      takeNumber: this.currentTakeNumber,
      sessionId: this.sessionId || undefined,
      trackIndex: this.config.targetTrackIndex,
      trackName: this.config.trackName,
      instrumentFamily: this.config.instrumentFamily,
      handTarget: this.config.handTarget,
      mode: 'fixed-tempo',
      loopRange: this.takeLoopRange ? { ...this.takeLoopRange } : null,
      tempoRate: clockSnapshot.tempoRate,
      countInUsed: this.countInUsedInTake,
      metronomeUsed: this.metronomeUsedInTake,
      accompanimentUsed: this.accompanimentUsedInTake,
      inputDeviceName: this.config.inputDeviceName ?? this.lastObservedPortName,
      events: sortedEvents,
      clock: clockSnapshot,
    };
  }

  private dispatchAccompanimentUpTo(tickLimit: number, inclusive: boolean): void {
    const batch: alphaTab.midi.MidiEvent[] = [];
    const allowAcc = this.accompanimentChannelSet.size > 0;

    while (this.nextEventIdx < this.playableEvents.length) {
      const ev = this.playableEvents[this.nextEventIdx];
      if (inclusive ? ev.tick > tickLimit : ev.tick >= tickLimit) break;
      this.nextEventIdx += 1;

      if (!allowAcc) continue;
      const ch = (ev as { channel?: number }).channel;
      if (typeof ch === 'number' && this.accompanimentChannelSet.has(ch)) {
        batch.push(ev);
      }
    }

    if (batch.length > 0) {
      this.callbacks.onAccompanimentEvents(batch);
    }
  }

  private dispatchMetronomeUpTo(tickLimit: number, inclusive: boolean): void {
    while (this.nextMetroIdx < this.metronomePoints.length) {
      const m = this.metronomePoints[this.nextMetroIdx];
      if (inclusive ? m.tick > tickLimit : m.tick >= tickLimit) break;
      this.nextMetroIdx += 1;
      if (this.config.metronomeEnabled) {
        this.callbacks.onMetronomeClick(m.beatIndex, false);
      }
    }
  }

  private advanceTimelineUpTo(tickLimit: number): void {
    let latest: TimelineStep | null = null;
    while (this.nextTimelineIdx < this.timelineSteps.length) {
      const step = this.timelineSteps[this.nextTimelineIdx];
      if (step.absoluteTick > tickLimit) break;
      latest = step;
      this.nextTimelineIdx += 1;
    }
    if (latest) {
      this.callbacks.onStepChange(latest, this.currentTick);
    }
  }

  private emitStepForTick(tick: number): void {
    if (this.timelineSteps.length === 0) return;
    let found: TimelineStep | null = null;
    for (let i = 0; i < this.timelineSteps.length; i += 1) {
      if (this.timelineSteps[i].absoluteTick <= tick) {
        found = this.timelineSteps[i];
        this.nextTimelineIdx = i + 1;
      } else {
        break;
      }
    }
    if (!found) {
      found = this.timelineSteps[0];
      this.nextTimelineIdx = 1;
    }
    if (found) {
      this.callbacks.onStepChange(found, tick);
    }
  }

  private findBarIndexForTick(tick: number): number | null {
    const idx = this.syncIndex;
    if (!idx || idx.barCount <= 0) return null;
    const starts = idx.barStartTicks;
    const ends = idx.barEndTicks;
    let lo = 0;
    let hi = idx.barCount - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const s = starts[mid] ?? 0;
      const e = ends[mid] ?? s;
      if (tick < s) {
        hi = mid - 1;
      } else if (tick >= e && mid < idx.barCount - 1) {
        lo = mid + 1;
      } else {
        return mid;
      }
    }
    return Math.max(0, Math.min(idx.barCount - 1, lo));
  }

  private emitState(): void {
    this.callbacks.onStateChange(this.getSnapshot());
  }
}

/**
 * High-fidelity MIDI Take Replay Controller.
 *
 * Replays recorded `PracticeTake` events with original 1..127 velocities, full CC/half-damper
 * support, negative pre-roll onset handling, live speed scaling, optional score accompaniment
 * lockstep, real-time active key & sustain snapshots, and zero-stuck-note pause/seek/stop cleanup.
 */
export class RecordingPlaybackController {
  private callbacks: RecordingPlaybackCallbacks;

  private allPlayableMidiEvents: alphaTab.midi.MidiEvent[] = [];
  private accompanimentEvents: alphaTab.midi.MidiEvent[] = [];
  private accompanimentChannelSet = new Set<number>();

  private currentTake: PracticeTake | null = null;
  private sortedEvents: MidiRecordEvent[] = [];
  private playing = false;
  private rafId: number | null = null;

  private speedRate = 1;
  private outputTarget: ReplayOutputTarget = 'auto';
  private withAccompaniment = false;

  private minStartMs = 0;
  private currentMs = 0;
  private durationMs = 0;
  private stopAtMs: number | null = null;
  private wallClockAnchorMs = 0;
  private playheadAnchorMs = 0;
  private nextTakeEventIdx = 0;
  private nextAccEventIdx = 0;

  private activeKeys = new Set<string>();
  private sustainPressed = false;
  private lastStateEmitMs = 0;
  private lastCursorTick = -1;

  constructor(callbacks: RecordingPlaybackCallbacks) {
    this.callbacks = callbacks;
  }

  setCallbacks(callbacks: RecordingPlaybackCallbacks): void {
    this.callbacks = callbacks;
  }

  loadScoreMidi(midiFile: alphaTab.midi.MidiFile | null, accompanimentChannels: number[]): void {
    this.allPlayableMidiEvents = extractPlayableMidiEvents(midiFile);
    this.accompanimentChannelSet = new Set(accompanimentChannels);
    this.rebuildAccompanimentEvents();

    if (this.currentTake) {
      const tick = relativeMsToTick(Math.max(0, this.currentMs), this.currentTake.clock);
      this.alignAccompanimentPointer(Math.max(this.currentTake.clock.rangeStartTick, tick));
    }
  }

  play(
    take: PracticeTake,
    options?: Partial<{
      speedRate: number;
      outputTarget: ReplayOutputTarget;
      withAccompaniment: boolean;
      startMs: number;
      endMs: number;
    }>,
  ): boolean {
    const sorted = sortRecordEventsChronologically(take.events);
    const maxEventT = sorted.length > 0 ? Math.max(0, sorted[sorted.length - 1].t) : 0;
    const durationMs = Math.max(0, Math.round(Math.max(take.durationMs, maxEventT)));
    if (sorted.length === 0 && durationMs <= 0) {
      return false;
    }

    // Cleanly stop any prior playback
    this.stopLoop();
    this.stopAtMs = null;
    if (this.playing || this.activeKeys.size > 0 || this.sustainPressed) {
      this.activeKeys.clear();
      this.sustainPressed = false;
      this.callbacks.onReleaseAll();
    }

    if (typeof options?.speedRate === 'number') {
      this.speedRate = clampTempoRate(options.speedRate);
    }
    if (options?.outputTarget) {
      this.outputTarget = options.outputTarget;
    }
    if (typeof options?.withAccompaniment === 'boolean') {
      this.withAccompaniment = options.withAccompaniment;
    }

    const totalDurationMs = Math.max(1, durationMs);
    const minStartMs = sorted.length > 0 ? Math.max(-500, Math.min(0, sorted[0].t)) : 0;
    const requestedStart =
      typeof options?.startMs === 'number' && Number.isFinite(options.startMs) && options.startMs > 0
        ? Math.min(totalDurationMs, options.startMs)
        : minStartMs;

    const hasEndSlice = typeof options?.endMs === 'number' && Number.isFinite(options.endMs);
    if (hasEndSlice && requestedStart >= totalDurationMs) {
      this.playing = false;
      this.currentTake = null;
      this.sortedEvents = [];
      this.minStartMs = 0;
      this.currentMs = 0;
      this.durationMs = 0;
      this.emitState();
      return false;
    }

    this.currentTake = take;
    this.sortedEvents = sorted;
    this.durationMs = totalDurationMs;
    this.minStartMs = minStartMs;
    this.stopAtMs = hasEndSlice
      ? Math.min(totalDurationMs, Math.max(requestedStart + 50, options!.endMs!))
      : null;

    this.currentMs = requestedStart;
    this.alignTakeEventPointer(requestedStart);

    const startTick = Math.max(
      take.clock.rangeStartTick,
      Math.min(take.clock.rangeEndTick, relativeMsToTick(Math.max(0, requestedStart), take.clock)),
    );
    this.alignAccompanimentPointer(startTick);

    this.playing = true;
    const now = performance.now();
    this.wallClockAnchorMs = now;
    this.playheadAnchorMs = this.currentMs;
    this.lastStateEmitMs = now;
    this.lastCursorTick = startTick;

    this.callbacks.onCursorTick?.(startTick);

    // Restore active CC64 sustain state when starting mid-take (e.g. single-bar slice audition)
    if (requestedStart > 0) {
      const lastCc64 = this.findLastCc64Before(requestedStart);
      if (lastCc64 !== null && lastCc64 > 0) {
        this.callbacks.onReplayCC(64, lastCc64, this.outputTarget);
        this.sustainPressed = lastCc64 >= 64;
      }
    }

    // Immediately dispatch events right at the starting timestamp (e.g. t = minStartMs or seeded CC64)
    this.dispatchTakeEventsUpTo(this.currentMs);
    if (this.currentMs >= 0 && this.withAccompaniment) {
      this.dispatchAccompanimentUpTo(startTick);
    }

    this.startLoop();
    this.emitState();
    return true;
  }

  pause(): void {
    if (!this.playing) return;
    const now = performance.now();
    const effectiveEndMs =
      this.stopAtMs !== null ? Math.min(this.durationMs, this.stopAtMs) : this.durationMs;
    this.currentMs = Math.min(
      effectiveEndMs,
      this.playheadAnchorMs + (now - this.wallClockAnchorMs) * this.speedRate,
    );
    this.stopLoop();
    this.playing = false;
    this.activeKeys.clear();
    this.sustainPressed = false;
    this.callbacks.onReleaseAll();
    this.emitState();
  }

  resume(): boolean {
    if (!this.currentTake) return false;
    if (this.playing) return true;

    if (this.currentMs >= this.durationMs) {
      this.currentMs = this.minStartMs;
      this.alignTakeEventPointer(this.minStartMs);
      this.alignAccompanimentPointer(this.currentTake.clock.rangeStartTick);
    }

    this.playing = true;
    const now = performance.now();
    this.wallClockAnchorMs = now;
    this.playheadAnchorMs = this.currentMs;
    this.lastStateEmitMs = now;

    this.startLoop();
    this.emitState();
    return true;
  }

  stop(): void {
    this.stopLoop();
    const hadState =
      this.playing || this.currentTake !== null || this.activeKeys.size > 0 || this.sustainPressed;
    this.playing = false;
    this.currentTake = null;
    this.sortedEvents = [];
    this.minStartMs = 0;
    this.currentMs = 0;
    this.durationMs = 0;
    this.stopAtMs = null;
    this.nextTakeEventIdx = 0;
    this.nextAccEventIdx = 0;
    this.activeKeys.clear();
    this.sustainPressed = false;
    this.lastCursorTick = -1;

    if (hadState) {
      this.callbacks.onReleaseAll();
    }
    this.emitState();
  }

  seek(ms: number): void {
    if (!this.currentTake || !Number.isFinite(ms)) return;

    this.stopAtMs = null;
    this.activeKeys.clear();
    this.sustainPressed = false;
    this.callbacks.onReleaseAll();

    const targetMs = ms <= 0 ? this.minStartMs : Math.min(this.durationMs, ms);
    this.currentMs = targetMs;
    this.alignTakeEventPointer(targetMs);

    const tick = Math.max(
      this.currentTake.clock.rangeStartTick,
      Math.min(
        this.currentTake.clock.rangeEndTick,
        relativeMsToTick(Math.max(0, targetMs), this.currentTake.clock),
      ),
    );
    this.alignAccompanimentPointer(tick);

    const now = performance.now();
    this.wallClockAnchorMs = now;
    this.playheadAnchorMs = this.currentMs;
    this.lastStateEmitMs = now;
    this.lastCursorTick = tick;

    this.callbacks.onCursorTick?.(tick);

    if (this.playing) {
      // Restore CC64 pedal state at seek position when jumping mid-take
      if (targetMs > 0) {
        const lastCc64 = this.findLastCc64Before(targetMs);
        if (lastCc64 !== null && lastCc64 > 0) {
          this.callbacks.onReplayCC(64, lastCc64, this.outputTarget);
          this.sustainPressed = lastCc64 >= 64;
        }
      }
      this.dispatchTakeEventsUpTo(this.currentMs);
    }

    this.emitState();
  }

  setSpeedRate(rate: number): void {
    const nextRate = clampTempoRate(rate);
    if (nextRate === this.speedRate) return;
    if (this.playing) {
      const now = performance.now();
      this.currentMs = Math.min(
        this.durationMs,
        this.playheadAnchorMs + (now - this.wallClockAnchorMs) * this.speedRate,
      );
      this.playheadAnchorMs = this.currentMs;
      this.wallClockAnchorMs = now;
    }
    this.speedRate = nextRate;
    this.emitState();
  }

  setOutputTarget(target: ReplayOutputTarget): void {
    if (target === this.outputTarget) return;
    if (this.playing || this.activeKeys.size > 0 || this.sustainPressed) {
      this.activeKeys.clear();
      this.sustainPressed = false;
      this.callbacks.onReleaseAll();
    }
    this.outputTarget = target;
    this.emitState();
  }

  setWithAccompaniment(enabled: boolean): void {
    if (enabled === this.withAccompaniment) return;
    this.withAccompaniment = enabled;
    if (this.playing && this.currentTake) {
      if (!enabled) {
        // Release cleanly so sustaining accompaniment notes never dangle
        this.activeKeys.clear();
        this.sustainPressed = false;
        this.callbacks.onReleaseAll();
      } else {
        const tick = Math.max(
          this.currentTake.clock.rangeStartTick,
          relativeMsToTick(Math.max(0, this.currentMs), this.currentTake.clock),
        );
        this.alignAccompanimentPointer(tick);
      }
    }
    this.emitState();
  }

  getSnapshot(): ReplaySnapshot {
    const uniqueMidis = new Set<number>();
    for (const key of this.activeKeys) {
      const colonIdx = key.indexOf(':');
      if (colonIdx !== -1) {
        uniqueMidis.add(Number(key.slice(colonIdx + 1)));
      }
    }
    return {
      playing: this.playing,
      takeId: this.currentTake?.id ?? null,
      currentMs: Math.max(0, Math.round(this.currentMs)),
      durationMs: this.durationMs,
      speedRate: this.speedRate,
      outputTarget: this.outputTarget,
      withAccompaniment: this.withAccompaniment,
      activeMidis: Array.from(uniqueMidis).sort((a, b) => a - b),
      sustainPressed: this.sustainPressed,
    };
  }

  dispose(): void {
    this.stop();
  }

  private rebuildAccompanimentEvents(): void {
    if (this.accompanimentChannelSet.size === 0 || this.allPlayableMidiEvents.length === 0) {
      this.accompanimentEvents = [];
      return;
    }
    this.accompanimentEvents = this.allPlayableMidiEvents.filter((ev) => {
      const ch = (ev as { channel?: number }).channel;
      return typeof ch === 'number' && this.accompanimentChannelSet.has(ch);
    });
  }

  private alignTakeEventPointer(targetMs: number): void {
    let idx = 0;
    while (idx < this.sortedEvents.length && this.sortedEvents[idx].t < targetMs) {
      idx += 1;
    }
    this.nextTakeEventIdx = idx;
  }

  private alignAccompanimentPointer(targetTick: number): void {
    let idx = 0;
    while (idx < this.accompanimentEvents.length && this.accompanimentEvents[idx].tick < targetTick) {
      idx += 1;
    }
    this.nextAccEventIdx = idx;
  }

  private findLastCc64Before(targetMs: number): number | null {
    let lastVal: number | null = null;
    for (const ev of this.sortedEvents) {
      if (ev.t >= targetMs) break;
      if (ev.type === 'cc' && ev.d1 === 64) {
        lastVal = ev.d2;
      }
    }
    return lastVal;
  }

  private startLoop(): void {
    if (this.rafId !== null) return;
    const tickFrame = (now: number) => {
      this.rafId = null;
      if (!this.playing) return;
      this.onAnimationFrame(now);
      if (this.playing) {
        this.rafId = window.requestAnimationFrame(tickFrame);
      }
    };
    this.rafId = window.requestAnimationFrame(tickFrame);
  }

  private stopLoop(): void {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  private onAnimationFrame(now: number): void {
    if (!this.currentTake) {
      this.stop();
      return;
    }

    const isSlice = this.stopAtMs !== null;
    const effectiveEndMs =
      this.stopAtMs !== null ? Math.min(this.durationMs, this.stopAtMs) : this.durationMs;
    const nextMs = this.playheadAnchorMs + (now - this.wallClockAnchorMs) * this.speedRate;
    const reachedEnd = nextMs >= effectiveEndMs;
    this.currentMs = reachedEnd ? effectiveEndMs : nextMs;

    const visualChanged =
      reachedEnd && isSlice ? false : this.dispatchTakeEventsUpTo(this.currentMs);

    if (this.currentMs >= 0 && !(reachedEnd && isSlice)) {
      const rawTick = relativeMsToTick(this.currentMs, this.currentTake.clock);
      const clampedTick = Math.max(
        this.currentTake.clock.rangeStartTick,
        Math.min(this.currentTake.clock.rangeEndTick, rawTick),
      );
      if (this.withAccompaniment) {
        this.dispatchAccompanimentUpTo(clampedTick);
      }
      if (Math.abs(clampedTick - this.lastCursorTick) >= 1) {
        this.lastCursorTick = clampedTick;
        this.callbacks.onCursorTick?.(clampedTick);
      }
    }

    if (reachedEnd) {
      this.stopLoop();
      this.playing = false;
      this.stopAtMs = null;
      this.activeKeys.clear();
      this.sustainPressed = false;
      if (isSlice) {
        this.currentTake = null;
        this.sortedEvents = [];
        this.minStartMs = 0;
        this.currentMs = 0;
        this.durationMs = 0;
        this.nextTakeEventIdx = 0;
        this.nextAccEventIdx = 0;
        this.lastCursorTick = -1;
      }
      this.callbacks.onReleaseAll();
      this.emitState();
      return;
    }

    if (visualChanged || now - this.lastStateEmitMs >= REPLAY_STATE_EMIT_INTERVAL_MS) {
      this.lastStateEmitMs = now;
      this.emitState();
    }
  }

  private dispatchTakeEventsUpTo(msLimit: number): boolean {
    let visualChanged = false;

    while (this.nextTakeEventIdx < this.sortedEvents.length) {
      const ev = this.sortedEvents[this.nextTakeEventIdx];
      if (ev.t > msLimit) break;
      this.nextTakeEventIdx += 1;

      const key = `${ev.ch}:${ev.d1}`;
      if (ev.type === 'noteOn') {
        if (ev.d2 > 0) {
          this.activeKeys.add(key);
          this.callbacks.onReplayNoteOn(ev.d1, Math.max(1, Math.min(127, ev.d2)), this.outputTarget);
          visualChanged = true;
        } else {
          if (this.activeKeys.delete(key)) visualChanged = true;
          this.callbacks.onReplayNoteOff(ev.d1, this.outputTarget);
        }
      } else if (ev.type === 'noteOff') {
        if (this.activeKeys.delete(key)) visualChanged = true;
        this.callbacks.onReplayNoteOff(ev.d1, this.outputTarget);
      } else if (ev.type === 'cc') {
        this.callbacks.onReplayCC(ev.d1, ev.d2, this.outputTarget);
        if (ev.d1 === 64) {
          const pressed = ev.d2 >= 64;
          if (pressed !== this.sustainPressed) {
            this.sustainPressed = pressed;
            visualChanged = true;
          }
        }
      }
    }

    return visualChanged;
  }

  private dispatchAccompanimentUpTo(tickLimit: number): void {
    if (!this.currentTake || this.accompanimentEvents.length === 0) return;
    const rangeEndTick = this.currentTake.clock.rangeEndTick;
    const NOTE_ON = alphaTab.midi.MidiEventType.NoteOn;
    const batch: alphaTab.midi.MidiEvent[] = [];

    while (this.nextAccEventIdx < this.accompanimentEvents.length) {
      const ev = this.accompanimentEvents[this.nextAccEventIdx];
      if (ev.tick > tickLimit) break;
      this.nextAccEventIdx += 1;

      if (ev.tick > rangeEndTick) break;
      if (ev.tick === rangeEndTick && ev.type === NOTE_ON) continue;
      batch.push(ev);
    }

    if (batch.length > 0) {
      this.callbacks.onAccompanimentEvents(batch);
    }
  }

  private emitState(): void {
    this.callbacks.onStateChange(this.getSnapshot());
  }
}
