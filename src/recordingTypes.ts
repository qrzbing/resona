import type { InstrumentFamily, LoopRange } from './types';

export type RecordingHandTarget = 'rh' | 'lh' | 'both' | 'single';

export type MidiRecordEventType =
  | 'noteOn'
  | 'noteOff'
  | 'cc'
  | 'pitchBend'
  | 'aftertouch'
  | 'polyAftertouch';

/**
 * Raw hardware-accurate MIDI event captured during a practice take.
 * Uses generic MIDI primitives so non-piano electronic instruments (e-drums, EWI, MIDI guitar)
 * can be stored and analyzed without changing the recording schema.
 */
export interface MidiRecordEvent {
  /** Relative milliseconds since the take's musical start (tick = rangeStartTick). May be slightly negative if pressed just before beat 1 during count-in. */
  t: number;
  type: MidiRecordEventType;
  /** 0-based MIDI channel (0..15) */
  ch: number;
  /** Data byte 1: pitch (0..127) for note/polyAftertouch, controller number for cc, pressure for aftertouch, LSB for pitchBend */
  d1: number;
  /** Data byte 2: raw velocity (0..127) for noteOn/noteOff, controller value (0..127) for cc, MSB for pitchBend */
  d2: number;
  /** Input source tag */
  source?: 'midi' | 'virtual';
}

export interface TempoSegment {
  tick: number;
  usPerQuarter: number;
}

export interface TimeSigSegment {
  tick: number;
  numerator: number;
  denominator: number;
}

/**
 * Snapshot of the musical clock and score context at recording time,
 * ensuring deterministic offline playback & analysis even if the score is later edited.
 */
export interface RecordingClockContext {
  division: number;
  tempoRate: number;
  rangeStartTick: number;
  rangeEndTick: number;
  startBar: number; // 0-based inclusive
  endBar: number; // 0-based inclusive
  tempoChanges: TempoSegment[];
  timeSignatures: TimeSigSegment[];
  /** Optional snapshot of absolute bar start ticks (forward-compatible for Phase 2/3) */
  barStartTicks?: number[];
}

export interface TakeQuickSummary {
  overallScore: number; // 0..100
  pitchAccuracy: number; // 0..1
  rhythmJitterMs: number; // StdDev of relative timing error (after latency bias removal)
  latencyBiasMs: number; // Median timing offset (positive = late, negative = early)
  expectedNoteCount: number;
  matchedNoteCount: number;
  wrongNoteCount: number;
  missedNoteCount: number;
  extraNoteCount: number;
  weakestBars: number[]; // Top 3 0-based bar indices needing work
}

export interface PracticeTake {
  /** Forward-compatible schema version (set to 1 on newly saved takes) */
  schemaVersion?: number;
  id: string;
  scoreId: string;
  scoreTitle: string;
  /** Lightweight fingerprint of alphaTex at recording time so UI can warn if score changed */
  scoreHash: string;
  createdAt: number;
  /** Total duration of the take in milliseconds */
  durationMs: number;
  /** Take index within a multi-loop session (1-based) */
  takeNumber: number;
  /** Optional grouping ID linking multiple takes recorded in one continuous A-B loop session */
  sessionId?: string;
  /** 0-based track index in the score */
  trackIndex: number;
  trackName: string;
  instrumentFamily: InstrumentFamily;
  /** Which hand(s) the pianist was practicing */
  handTarget: RecordingHandTarget;
  /** Whether recording followed fixed tempo clock (Phase 1) vs free-tempo (Phase 3) */
  mode: 'fixed-tempo' | 'free-tempo';
  /** Practiced bar range (0-based inclusive); null means full piece */
  loopRange: LoopRange | null;
  /** Target speed multiplier (e.g. 0.75, 1.0) */
  tempoRate: number;
  countInUsed: boolean;
  metronomeUsed: boolean;
  accompanimentUsed: boolean;
  inputDeviceName: string | null;
  /** Raw chronological MIDI events */
  events: MidiRecordEvent[];
  /** Timing/tempo metadata snapshot */
  clock: RecordingClockContext;
  /** Cached quick summary for fast list rendering */
  quickSummary?: TakeQuickSummary;
  favorite?: boolean;
  userNote?: string;
}

export interface ExpectedScoreNote {
  noteKey: string;
  beatKey: string;
  barIndex: number;
  staffIndex: number; // 0 = RH / treble, 1 = LH / bass
  hand: 'rh' | 'lh';
  midi: number;
  tick: number;
  durationTicks: number;
  /** Expected onset time in take-relative milliseconds (at recorded tempoRate) */
  expectedTimeMs: number;
  /** Expected written duration in milliseconds (at recorded tempoRate) */
  expectedDurationMs: number;
  /** Beat position within bar (1-based float, e.g. 1.0, 2.5) */
  beatInBar: number;
  /** Note name like C4, F#5 */
  noteName: string;
}

export interface PerformedNoteEvent {
  index: number;
  midi: number;
  noteName: string;
  onsetMs: number;
  offsetMs: number;
  durationMs: number;
  velocity: number; // 1..127
  ch: number;
}

export type NoteMatchStatus = 'matched' | 'wrong-pitch' | 'missed';

export interface AnalyzedNoteMatch {
  expected: ExpectedScoreNote;
  status: NoteMatchStatus;
  performed: PerformedNoteEvent | null;
  /** Raw timing delta: performed.onsetMs - expected.expectedTimeMs (positive = late, negative = early) */
  rawTimingErrorMs: number | null;
  /** Relative timing delta after subtracting global median latency bias */
  relativeTimingErrorMs: number | null;
  /** Performed duration / expected duration ratio (null if missed) */
  holdRatio: number | null;
  /** For wrong-pitch matches: semitone difference (performed.midi - expected.midi) */
  pitchDiffSemitones: number | null;
}

export interface ExtraNoteIssue {
  performed: PerformedNoteEvent;
  barIndex: number;
  beatInBar: number;
  nearestExpectedMs: number | null;
}

export interface PedalAnalysis {
  used: boolean;
  /** Fraction of take duration with sustain pedal pressed (CC64 >= 64) */
  activeRatio: number;
  /** Total pedal press cycles */
  changeCount: number;
  /** Whether continuous half-damper values (1..126) were detected */
  halfPedalDetected: boolean;
  /** 0-based bar indices where CC64 stayed >= 40 across bar entry without clearing */
  unclearedBarTransitions: number[];
  /** 0-based bar indices inside prolonged holds (> 2 bars without clearing) */
  longHoldBars: number[];
}

export interface HandDynamicsStats {
  noteCount: number;
  avgVelocity: number;
  minVelocity: number;
  maxVelocity: number;
  stdVelocity: number;
}

export interface MeasureDiagnosis {
  barIndex: number; // 0-based
  expectedCount: number;
  matchedCount: number;
  missedCount: number;
  wrongPitchCount: number;
  extraCount: number;
  pitchAccuracy: number; // 0..1
  /** Mean relative timing error in ms (after latency bias removal; negative = rushing, positive = dragging) */
  meanRelativeTimingMs: number | null;
  /** Timing jitter (StdDev) in ms within this bar */
  timingJitterMs: number | null;
  /** Average hold ratio (performed duration / written duration) */
  avgHoldRatio: number | null;
  rhAvgVelocity: number | null;
  lhAvgVelocity: number | null;
  /** Average max spread (ms) between simultaneous chord notes in this bar */
  chordSpreadMs: number | null;
  pedalUnclearedAtEntry: boolean;
  /** Severity score 0..100 (higher = needs more practice) */
  issueSeverity: number;
  /** Concise human-readable Chinese tags, e.g. ["漏2音", "抢拍-42ms", "左手偏重"] */
  issueTags: string[];
  /** Detailed note issues in this measure */
  noteIssues: Array<{
    kind: 'missed' | 'wrong-pitch' | 'extra' | 'timing';
    beatInBar: number;
    hand?: 'rh' | 'lh';
    expectedNote?: string;
    actualNote?: string;
    timingDeltaMs?: number;
  }>;
}

export interface TakeAnalysisResult {
  takeId: string;
  analyzedAt: number;
  overallScore: number; // 0..100 composite practice score
  pitchScore: number; // 0..100
  rhythmScore: number; // 0..100
  expressionScore: number; // 0..100
  expectedNoteCount: number;
  matchedNoteCount: number;
  wrongPitchCount: number;
  missedNoteCount: number;
  extraNoteCount: number;
  pitchAccuracy: number; // 0..1
  /** Estimated global fixed offset (median raw timing error in ms; captures audio-MIDI hardware latency) */
  latencyBiasMs: number;
  /** Relative timing standard deviation after removing latencyBiasMs */
  rhythmJitterMs: number;
  /** Mean absolute relative timing error (ms) */
  meanAbsRelativeTimingMs: number;
  /** Tempo drift across the take: second half avg timing offset minus first half (positive = slowing down, negative = speeding up) */
  tempoDriftMs: number;
  /** Average chord simultaneity spread in ms (for chords with >=2 notes) */
  avgChordSpreadMs: number | null;
  /** Average note duration hold ratio (performed / expected) */
  avgHoldRatio: number | null;
  rhDynamics: HandDynamicsStats | null;
  lhDynamics: HandDynamicsStats | null;
  /** RH avg velocity minus LH avg velocity (positive = melody brighter than accompaniment) */
  handVelocityDiff: number | null;
  pedal: PedalAnalysis;
  measures: MeasureDiagnosis[];
  /** Top 3 weakest measures sorted by issueSeverity descending */
  weakestMeasures: MeasureDiagnosis[];
  /** Full per-note match details (ready for Phase 2 Piano Roll & Score heatmap) */
  noteMatches: AnalyzedNoteMatch[];
  extraNotes: ExtraNoteIssue[];
  performedNotes: PerformedNoteEvent[];
  quickSummary: TakeQuickSummary;
}

export type RecorderPhase = 'idle' | 'armed' | 'count-in' | 'recording';

export interface RecorderLiveSnapshot {
  active: boolean;
  phase: RecorderPhase;
  countInBeat: number | null;
  currentBarIndex: number | null;
  currentTick: number;
  elapsedMs: number;
  currentTakeNumber: number;
  completedTakesInSession: number;
  capturedNoteCount: number;
  handTarget: RecordingHandTarget;
  loopRange: LoopRange | null;
  tempoRate: number;
}

export const IDLE_RECORDER_SNAPSHOT: RecorderLiveSnapshot = {
  active: false,
  phase: 'idle',
  countInBeat: null,
  currentBarIndex: null,
  currentTick: 0,
  elapsedMs: 0,
  currentTakeNumber: 1,
  completedTakesInSession: 0,
  capturedNoteCount: 0,
  handTarget: 'both',
  loopRange: null,
  tempoRate: 1,
};

export type ReplayOutputTarget = 'auto' | 'midi-out' | 'web-synth';

export interface ReplaySnapshot {
  playing: boolean;
  takeId: string | null;
  currentMs: number;
  durationMs: number;
  speedRate: number;
  outputTarget: ReplayOutputTarget;
  withAccompaniment: boolean;
  activeMidis: number[];
  sustainPressed: boolean;
}

export const IDLE_REPLAY_SNAPSHOT: ReplaySnapshot = {
  playing: false,
  takeId: null,
  currentMs: 0,
  durationMs: 0,
  speedRate: 1,
  outputTarget: 'auto',
  withAccompaniment: false,
  activeMidis: [],
  sustainPressed: false,
};

export function computeScoreHash(alphaTex: string): string {
  // Fast deterministic FNV-1a 32-bit hex hash
  let h = 0x811c9dc5;
  for (let i = 0; i < alphaTex.length; i += 1) {
    h ^= alphaTex.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/* ============================================================================
 * Phase 2A: Score Heatmap, Cross-Take Stubborn Mistake Aggregation & Practice Loop
 * ============================================================================ */

export type HeatmapMode = 'off' | 'single' | 'stubborn';

export type StubbornNoteStatus = 'stubborn' | 'conquered' | 'improving' | 'regression';

export interface StubbornNoteInsight {
  noteKey: string;
  barIndex: number; // 0-based
  beatInBar: number; // 1-based float
  hand: 'rh' | 'lh';
  staffIndex: number; // 0 = RH, 1 = LH
  expectedMidi: number;
  expectedNoteName: string;
  /** Number of comparable takes where this expected note was evaluated */
  attempts: number;
  /** Number of takes where this note was wrong-pitch, missed, or severe timing outlier */
  failCount: number;
  /** failCount / attempts (0..1) */
  failRate: number;
  /** Whether the latest take in the group still failed this note */
  recentFailed: boolean;
  dominantKind: 'missed' | 'wrong-pitch' | 'timing';
  /** Most frequently played wrong note name (e.g. "F4"), null if mostly missed/timing */
  mostCommonWrongNote: string | null;
  mostCommonWrongCount: number;
  avgTimingErrorMs: number | null;
  status: StubbornNoteStatus;
  /** Concise Chinese insight, e.g. "M12 拍3 右手 F♯4：5遍错4遍（常弹成 F4）" */
  summaryText: string;
}

export interface StubbornBarAggregate {
  barIndex: number; // 0-based
  attempts: number;
  avgSeverity: number; // 0..100
  stubbornCount: number;
  conqueredCount: number;
  avgPitchAccuracy: number; // 0..1
  avgMeanRelativeTimingMs: number | null;
  issueTags: string[];
}

export interface TakeDiffSummary {
  baseTakeId: string;
  targetTakeId: string;
  baseTakeNumber: number;
  targetTakeNumber: number;
  scoreDelta: number;
  errorCountDelta: number; // negative means fewer errors (improvement)
  jitterDeltaMs: number; // negative means steadier rhythm (improvement)
  fixedNotes: AnalyzedNoteMatch[];
  persistentNotes: AnalyzedNoteMatch[];
  regressedNotes: AnalyzedNoteMatch[];
}

export interface StubbornProgressSummary {
  groupKey: string;
  /** Chronological (oldest -> newest) comparable take IDs included in aggregation */
  takeIds: string[];
  takeCount: number;
  /** Ordered by severity / failRate descending */
  stubbornNotes: StubbornNoteInsight[];
  /** Notes previously missed/wrong that were nailed in recent attempts */
  conqueredNotes: StubbornNoteInsight[];
  improvingNotes: StubbornNoteInsight[];
  barAggregates: StubbornBarAggregate[];
  /** Recommended 2-4 bar contiguous weakest window for one-click A-B loop */
  suggestedLoop: LoopRange | null;
  /** Diff between earliest (or previous) comparable take and latest take */
  latestDiff: TakeDiffSummary | null;
}

export interface BarHeatmapRect {
  barIndex: number;
  x: number;
  y: number;
  w: number;
  h: number;
  isFirstOfLine: boolean;
  severity: number; // 0..100
  /** Compact Chinese badge label for problem bars (e.g. "2错", "漏1", "-48ms", "顽固2") */
  badgeText: string | null;
  badgeTone: 'err' | 'warn' | 'ok';
  /** Single-take diagnosis (when mode === 'single') */
  diagnosis?: MeasureDiagnosis;
  /** Cross-take stubborn bar aggregate (when mode === 'stubborn') */
  stubbornBar?: StubbornBarAggregate;
  rhRect?: { x: number; y: number; w: number; h: number; errorCount: number };
  lhRect?: { x: number; y: number; w: number; h: number; errorCount: number };
}

export interface NoteHeatmapMarker {
  id: string;
  noteKey: string;
  barIndex: number;
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  kind: 'wrong-pitch' | 'missed' | 'rush' | 'drag' | 'stubborn';
  timingMs: number | null;
  expectedName: string;
  actualName: string | null;
  tooltip: string;
  match?: AnalyzedNoteMatch;
  stubborn?: StubbornNoteInsight;
}

export interface ScoreHeatmapGeometry {
  mode: Exclude<HeatmapMode, 'off'>;
  surfaceWidth: number;
  surfaceHeight: number;
  bars: BarHeatmapRect[];
  notes: NoteHeatmapMarker[];
  staleScoreWarning: boolean;
  trackHiddenWarning: boolean;
}

