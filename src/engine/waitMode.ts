import * as alphaTab from '@coderline/alphatab';
import type { LoopRange, ScoreTrackInfo, SyncIndex, TimelineStep, TrackMixState, WaitHandMode } from '../types';
import { getEffectiveTrackMix } from './handAudio';

export type EffectiveWaitHand = 'rh' | 'lh' | 'both';
export type WaitModePhase = 'idle' | 'count-in' | 'playing' | 'waiting' | 'finished';

export interface WaitModeSnapshot {
  active: boolean;
  phase: WaitModePhase;
  countInBeat: number | null;
  targetTick: number | null;
  targetBarIndex: number | null;
  expectedMidis: number[];
  expectedRhMidis: number[];
  expectedLhMidis: number[];
  matchedMidis: number[];
  wrongMidis: number[];
  wrongRhMidis: number[];
  wrongLhMidis: number[];
  justMatchedMidis: number[];
  effectiveHand: EffectiveWaitHand;
  hitsCount: number;
  mistakesCount: number;
  streak: number;
  maxStreak: number;
  totalCheckpoints: number;
  completedCheckpoints: number;
}

export const IDLE_WAIT_SNAPSHOT: WaitModeSnapshot = {
  active: false,
  phase: 'idle',
  countInBeat: null,
  targetTick: null,
  targetBarIndex: null,
  expectedMidis: [],
  expectedRhMidis: [],
  expectedLhMidis: [],
  matchedMidis: [],
  wrongMidis: [],
  wrongRhMidis: [],
  wrongLhMidis: [],
  justMatchedMidis: [],
  effectiveHand: 'rh',
  hitsCount: 0,
  mistakesCount: 0,
  streak: 0,
  maxStreak: 0,
  totalCheckpoints: 0,
  completedCheckpoints: 0,
};

export interface WaitModeConfig {
  targetTrackIndex: number;
  targetTrackIsTwoHand: boolean;
  effectiveHand: EffectiveWaitHand;
  accompanimentChannels: number[];
  tempoRate: number;
  countInEnabled: boolean;
  metronomeEnabled: boolean;
  loopRange: LoopRange | null;
}

export interface WaitModeCallbacks {
  onStateChange: (snapshot: WaitModeSnapshot) => void;
  onStepChange: (step: TimelineStep, currentTick: number) => void;
  onProgress: (currentTick: number, endTick: number) => void;
  onAccompanimentEvents: (events: alphaTab.midi.MidiEvent[]) => void;
  onMetronomeClick: (beatIndex: number, isCountIn: boolean) => void;
  onReleaseAccompaniment: () => void;
  onFinished?: () => void;
}

interface WaitCheckpoint {
  step: TimelineStep;
  tick: number;
  barIndex: number;
  expectedMidis: number[];
  expectedRhMidis: number[];
  expectedLhMidis: number[];
}

interface TempoChangePoint {
  tick: number;
  usPerQuarter: number;
}

interface TimeSigPoint {
  tick: number;
  numerator: number;
  denominator: number;
}

interface MetronomePoint {
  tick: number;
  beatIndex: number;
}

const WRONG_FLASH_MS = 520;
const JUST_MATCHED_FLASH_MS = 240;
const BOUNCE_GUARD_MS = 38;

/**
 * Resolves which hand(s) Wait Mode waits for on the active track, cleanly coupling
 * with the track/hand mute controls when set to `'auto'`.
 */
export function resolveEffectiveWaitHand(
  mode: WaitHandMode,
  isTwoHandTrack: boolean,
  muteRh: boolean,
  muteLh: boolean,
  trackMuted = false,
): EffectiveWaitHand {
  if (!isTwoHandTrack) return 'rh';
  if (mode !== 'auto') return mode;
  if (trackMuted) return 'both';
  if (muteRh && !muteLh) return 'rh';
  if (muteLh && !muteRh) return 'lh';
  if (muteRh && muteLh) return 'both';
  return 'rh';
}

/**
 * Human-readable Chinese badges summarizing what the pianist plays vs what Resona accompanies
 * (supports both single-piano scores and multi-piano / multi-part ensemble scores).
 */
export function describeWaitModePlan(
  effectiveHand: EffectiveWaitHand,
  tracks: ScoreTrackInfo[],
  targetTrackIndex: number,
  trackMixes: Record<number, TrackMixState>,
): { handLabel: string; accompanimentLabel: string; compactLabel: string } {
  const isMultiTrack = tracks.length > 1;
  const target = tracks[targetTrackIndex] ?? tracks[0];
  if (target?.isPercussion) {
    return {
      handLabel: '鼓组暂不支持琴键等待',
      accompanimentLabel: '请切换旋律/钢琴声部',
      compactLabel: '需选旋律轨',
    };
  }
  const isTwoHand = Boolean(target?.isTwoHandPiano);
  const targetMix = getEffectiveTrackMix(trackMixes, targetTrackIndex);

  if (!isMultiTrack) {
    if (!isTwoHand) {
      return { handLabel: '练单谱', accompanimentLabel: '无伴奏', compactLabel: '练单谱' };
    }
    if (effectiveHand === 'rh') {
      const acc = targetMix.muted || targetMix.muteLh ? '静音伴奏' : '左手伴奏';
      return { handLabel: '练右手', accompanimentLabel: acc, compactLabel: '练右手' };
    }
    if (effectiveHand === 'lh') {
      const acc = targetMix.muted || targetMix.muteRh ? '静音伴奏' : '右手伴奏';
      return { handLabel: '练左手', accompanimentLabel: acc, compactLabel: '练左手' };
    }
    return { handLabel: '练双手', accompanimentLabel: '纯互动跟弹', compactLabel: '练双手' };
  }

  const targetName = target?.shortName || target?.name || `声部 ${targetTrackIndex + 1}`;
  const handPart = !isTwoHand
    ? ''
    : effectiveHand === 'rh'
      ? '·右'
      : effectiveHand === 'lh'
        ? '·左'
        : '·双手';
  const handLabel = `练 ${targetName}${handPart}`;
  const compactLabel = `${targetName}${handPart}`;

  const accParts: string[] = [];
  if (isTwoHand && !targetMix.muted) {
    if (effectiveHand === 'rh' && !targetMix.muteLh) accParts.push('本轨左手');
    if (effectiveHand === 'lh' && !targetMix.muteRh) accParts.push('本轨右手');
  }
  for (const t of tracks) {
    if (t.index === targetTrackIndex) continue;
    const m = getEffectiveTrackMix(trackMixes, t.index);
    if (m.muted) continue;
    if (t.isTwoHandPiano && m.muteRh && m.muteLh) continue;
    accParts.push(t.shortName || t.name);
  }

  const accompanimentLabel =
    accParts.length > 0 ? `${accParts.slice(0, 2).join(' + ')}${accParts.length > 2 ? ' 等' : ''} 伴奏` : '无伴奏';

  return { handLabel, accompanimentLabel, compactLabel };
}

/**
 * Extracts ordered target checkpoints (written non-tied onsets) for the chosen track + hand(s)
 * within `[rangeStartTick, rangeEndTick)`.
 */
export function extractWaitCheckpoints(
  syncIndex: SyncIndex,
  targetTrackIndex: number,
  targetTrackIsTwoHand: boolean,
  effectiveHand: EffectiveWaitHand,
  rangeStartTick: number,
  rangeEndTick: number,
): WaitCheckpoint[] {
  if (syncIndex.tracks[targetTrackIndex]?.isPercussion) {
    return [];
  }
  const checkpoints: WaitCheckpoint[] = [];
  for (const step of syncIndex.timeline) {
    if (step.absoluteTick < rangeStartTick || step.absoluteTick >= rangeEndTick) continue;
    const expectedRh = new Set<number>();
    const expectedLh = new Set<number>();
    for (const beat of step.beats) {
      if (beat.trackIndex !== targetTrackIndex) continue;
      if (beat.isRest || beat.isGrace || beat.notes.length === 0) continue;
      if (!targetTrackIsTwoHand) {
        if (beat.staffIndex !== 0) continue;
        for (const note of beat.notes) {
          if (!note.isTieDestination && Number.isFinite(note.midi)) {
            expectedRh.add(note.midi);
          }
        }
      } else {
        const wantRh = effectiveHand === 'both' || effectiveHand === 'rh';
        const wantLh = effectiveHand === 'both' || effectiveHand === 'lh';
        if (beat.staffIndex === 0 && wantRh) {
          for (const note of beat.notes) {
            if (!note.isTieDestination && Number.isFinite(note.midi)) {
              expectedRh.add(note.midi);
            }
          }
        } else if (beat.staffIndex === 1 && wantLh) {
          for (const note of beat.notes) {
            if (!note.isTieDestination && Number.isFinite(note.midi)) {
              expectedLh.add(note.midi);
            }
          }
        }
      }
    }
    const expectedAll = new Set<number>([...expectedRh, ...expectedLh]);
    if (expectedAll.size > 0) {
      checkpoints.push({
        step,
        tick: step.absoluteTick,
        barIndex: step.barIndex,
        expectedMidis: Array.from(expectedAll).sort((a, b) => a - b),
        expectedRhMidis: Array.from(expectedRh).sort((a, b) => a - b),
        expectedLhMidis: Array.from(expectedLh).sort((a, b) => a - b),
      });
    }
  }
  return checkpoints;
}

/**
 * Dedicated low-latency Wait Mode sequencer.
 *
 * Unlike repeatedly pausing/resuming alphaTab's AudioWorklet (which tears down audio nodes,
 * re-triggers count-in, and abruptly cuts off sustaining accompaniment notes), this engine
 * drives accompaniment playback directly from the dual-channel MidiFile + SyncIndex:
 * - Zero-latency (<2ms) resume the instant the pianist completes a note or chord
 * - Keeps earlier accompaniment harmonies naturally ringing while waiting at a checkpoint
 * - Fires simultaneous accompaniment notes AT the checkpoint together with the player's strike
 * - Supports early-hit grace window so playing smoothly in-tempo never stutters
 * - Supports A-B bar loops, tempo changes, live tempoRate scaling, count-in, and metronome
 */
export class WaitModeController {
  private syncIndex: SyncIndex | null = null;
  private division = 960;
  private scoreEndTick = 1;
  private tempoChanges: TempoChangePoint[] = [{ tick: 0, usPerQuarter: 500000 }];
  private timeSignatures: TimeSigPoint[] = [{ tick: 0, numerator: 4, denominator: 4 }];
  private metronomePoints: MetronomePoint[] = [];
  private playableEvents: alphaTab.midi.MidiEvent[] = [];

  private config: WaitModeConfig = {
    targetTrackIndex: 0,
    targetTrackIsTwoHand: false,
    effectiveHand: 'rh',
    accompanimentChannels: [],
    tempoRate: 1,
    countInEnabled: false,
    metronomeEnabled: false,
    loopRange: null,
  };
  private accompanimentChannelSet = new Set<number>();

  private callbacks: WaitModeCallbacks;

  private active = false;
  private phase: WaitModePhase = 'idle';
  private rafId: number | null = null;
  private lastFrameMs = 0;

  private rangeStartTick = 0;
  private rangeEndTick = 1;
  private currentTick = 0;

  private checkpoints: WaitCheckpoint[] = [];
  private nextCheckpointIdx = 0;
  private timelineSteps: TimelineStep[] = [];
  private nextTimelineIdx = 0;
  private nextEventIdx = 0;
  private nextMetroIdx = 0;

  // Count-in state
  private countInBeat: number | null = null;
  private countInTotalBeats = 4;
  private countInBeatDurMs = 500;
  private countInStartedAtMs = 0;
  private countInNextBeatIdx = 0;

  // Player matching state
  private heldPlayerMidis = new Set<number>();
  private matchedMidis = new Set<number>();
  private earlySatisfiedIdx: number | null = null;
  private wrongExpiryByMidi = new Map<number, number>();
  private justMatchedMidis: number[] = [];
  private justMatchedTimer: number | null = null;
  private wrongCleanupTimer: number | null = null;
  private finishDelayTimer: number | null = null;
  private lastCompletedAtMs = 0;
  private lastCompletedMidis = new Set<number>();
  private lastEmittedEarlyIdx: number | null = null;
  private lastProgressEmitMs = 0;

  // Session counters
  private hitsCount = 0;
  private mistakesCount = 0;
  private streak = 0;
  private maxStreak = 0;
  private completedCheckpoints = 0;

  constructor(callbacks: WaitModeCallbacks) {
    this.callbacks = callbacks;
  }

  setCallbacks(callbacks: WaitModeCallbacks): void {
    this.callbacks = callbacks;
  }

  loadScore(syncIndex: SyncIndex | null, midiFile: alphaTab.midi.MidiFile | null): void {
    this.stop(false);
    this.syncIndex = syncIndex;
    this.division = midiFile?.division && midiFile.division > 0 ? midiFile.division : 960;

    const lastBarEnd = syncIndex?.barEndTicks[syncIndex.barEndTicks.length - 1] ?? 1;
    this.scoreEndTick = Math.max(1, lastBarEnd);

    const tempos: TempoChangePoint[] = [];
    const timeSigs: TimeSigPoint[] = [];
    const metros: MetronomePoint[] = [];
    const playable: alphaTab.midi.MidiEvent[] = [];

    const NOTE_ON = alphaTab.midi.MidiEventType.NoteOn;
    const NOTE_OFF = alphaTab.midi.MidiEventType.NoteOff;
    const CC = alphaTab.midi.MidiEventType.ControlChange;
    const TEMPO = alphaTab.midi.MidiEventType.TempoChange;
    const TS = alphaTab.midi.MidiEventType.TimeSignature;
    const METRO = alphaTab.midi.MidiEventType.AlphaTabMetronome;

    if (midiFile?.events) {
      for (const ev of midiFile.events) {
        if (ev.type === TEMPO) {
          const tEv = ev as alphaTab.midi.TempoChangeEvent;
          if (tEv.microSecondsPerQuarterNote > 0) {
            tempos.push({ tick: tEv.tick, usPerQuarter: tEv.microSecondsPerQuarterNote });
          }
        } else if (ev.type === TS) {
          const tsEv = ev as alphaTab.midi.TimeSignatureEvent;
          const denom = 1 << Math.max(0, Math.min(5, tsEv.denominatorIndex ?? 2));
          timeSigs.push({
            tick: tsEv.tick,
            numerator: Math.max(1, tsEv.numerator || 4),
            denominator: denom,
          });
        } else if (ev.type === METRO) {
          const mEv = ev as alphaTab.midi.AlphaTabMetronomeEvent;
          metros.push({
            tick: mEv.tick,
            beatIndex: typeof mEv.metronomeNumerator === 'number' ? mEv.metronomeNumerator : 0,
          });
        } else if (ev.type === NOTE_ON || ev.type === NOTE_OFF) {
          playable.push(ev);
        } else if (ev.type === CC) {
          const ccEv = ev as alphaTab.midi.ControlChangeEvent;
          if (ccEv.controller === 64) playable.push(ev);
        }
      }
    }

    tempos.sort((a, b) => a.tick - b.tick);
    if (tempos.length === 0 || tempos[0].tick > 0) {
      tempos.unshift({ tick: 0, usPerQuarter: 500000 });
    }
    this.tempoChanges = tempos;

    timeSigs.sort((a, b) => a.tick - b.tick);
    if (timeSigs.length === 0 || timeSigs[0].tick > 0) {
      timeSigs.unshift({ tick: 0, numerator: 4, denominator: 4 });
    }
    this.timeSignatures = timeSigs;

    metros.sort((a, b) => a.tick - b.tick);
    this.metronomePoints = metros;

    // Ensure stable ordering at equal ticks: NoteOff -> CC -> NoteOn
    const orderWeight = (type: alphaTab.midi.MidiEventType): number => {
      if (type === NOTE_OFF) return 10;
      if (type === CC) return 20;
      return 30;
    };
    playable.sort((a, b) => a.tick - b.tick || orderWeight(a.type) - orderWeight(b.type));
    this.playableEvents = playable;
  }

  updateConfig(next: WaitModeConfig): void {
    const prev = this.config;
    const trackChanged =
      prev.targetTrackIndex !== next.targetTrackIndex ||
      prev.targetTrackIsTwoHand !== next.targetTrackIsTwoHand;
    const handChanged = prev.effectiveHand !== next.effectiveHand;
    const accChanged =
      prev.accompanimentChannels.length !== next.accompanimentChannels.length ||
      prev.accompanimentChannels.some((ch, idx) => ch !== next.accompanimentChannels[idx]);
    const loopChanged =
      prev.loopRange?.startBar !== next.loopRange?.startBar ||
      prev.loopRange?.endBar !== next.loopRange?.endBar;

    this.config = { ...next };
    this.accompanimentChannelSet = new Set(next.accompanimentChannels);

    if (!this.active) {
      this.emitState();
      return;
    }

    if (accChanged || handChanged || trackChanged) {
      this.callbacks.onReleaseAccompaniment();
    }

    if (handChanged || trackChanged || loopChanged) {
      this.rebuildActivePlan(this.currentTick);
      this.emitState();
    }
  }

  isActive(): boolean {
    return this.active;
  }

  getSnapshot(): WaitModeSnapshot {
    const target = this.checkpoints[this.nextCheckpointIdx] ?? null;
    const showTarget =
      this.active &&
      target !== null &&
      (this.phase === 'waiting' ||
        this.phase === 'count-in' ||
        this.isWithinEarlyWindow(target) ||
        !this.hasActiveAccompaniment());

    const expectedMidis = showTarget && target ? target.expectedMidis : [];
    const expectedRhMidis = showTarget && target ? target.expectedRhMidis : [];
    const expectedLhMidis = showTarget && target ? target.expectedLhMidis : [];
    const wrongMidis = Array.from(this.wrongExpiryByMidi.keys()).sort((a, b) => a - b);

    // Attribute wrong keys to RH / LH cleanly for per-staff sheet feedback
    const wrongRhMidis: number[] = [];
    const wrongLhMidis: number[] = [];
    if (wrongMidis.length > 0) {
      const remRh = expectedRhMidis.filter((p) => !this.matchedMidis.has(p));
      const remLh = expectedLhMidis.filter((p) => !this.matchedMidis.has(p));

      for (const w of wrongMidis) {
        if (this.config.effectiveHand === 'rh' || (expectedRhMidis.length > 0 && expectedLhMidis.length === 0)) {
          wrongRhMidis.push(w);
        } else if (
          this.config.effectiveHand === 'lh' ||
          (expectedLhMidis.length > 0 && expectedRhMidis.length === 0)
        ) {
          wrongLhMidis.push(w);
        } else if (remRh.length === 0 && remLh.length > 0) {
          wrongLhMidis.push(w);
        } else if (remLh.length === 0 && remRh.length > 0) {
          wrongRhMidis.push(w);
        } else if (remRh.length > 0 && remLh.length > 0) {
          const distRh = Math.min(...remRh.map((p) => Math.abs(w - p)));
          const distLh = Math.min(...remLh.map((p) => Math.abs(w - p)));
          if (distLh < distRh) wrongLhMidis.push(w);
          else if (distRh < distLh) wrongRhMidis.push(w);
          else {
            wrongRhMidis.push(w);
            wrongLhMidis.push(w);
          }
        } else {
          wrongRhMidis.push(w);
          wrongLhMidis.push(w);
        }
      }
    }

    return {
      active: this.active,
      phase: this.phase,
      countInBeat: this.countInBeat,
      targetTick: target ? target.tick : null,
      targetBarIndex: target ? target.barIndex : null,
      expectedMidis,
      expectedRhMidis,
      expectedLhMidis,
      matchedMidis: showTarget ? Array.from(this.matchedMidis).sort((a, b) => a - b) : [],
      wrongMidis,
      wrongRhMidis,
      wrongLhMidis,
      justMatchedMidis: [...this.justMatchedMidis],
      effectiveHand: this.config.effectiveHand,
      hitsCount: this.hitsCount,
      mistakesCount: this.mistakesCount,
      streak: this.streak,
      maxStreak: this.maxStreak,
      totalCheckpoints: this.checkpoints.length,
      completedCheckpoints: this.completedCheckpoints,
    };
  }

  start(fromTick?: number): boolean {
    if (!this.syncIndex || this.syncIndex.timeline.length === 0) return false;

    this.clearTimers();
    this.callbacks.onReleaseAccompaniment();

    this.hitsCount = 0;
    this.mistakesCount = 0;
    this.streak = 0;
    this.maxStreak = 0;
    this.completedCheckpoints = 0;
    this.matchedMidis.clear();
    this.wrongExpiryByMidi.clear();
    this.justMatchedMidis = [];
    this.earlySatisfiedIdx = null;
    this.lastEmittedEarlyIdx = null;
    this.lastProgressEmitMs = 0;
    this.lastCompletedAtMs = 0;
    this.lastCompletedMidis.clear();

    const { startTick, endTick } = this.computeRangeBounds();
    this.rangeStartTick = startTick;
    this.rangeEndTick = endTick;

    let initialTick = typeof fromTick === 'number' && Number.isFinite(fromTick) ? fromTick : startTick;
    if (initialTick < startTick || initialTick >= endTick) {
      initialTick = startTick;
    }

    this.rebuildActivePlan(initialTick);

    // If starting right at the tail where no checkpoints remain, restart from range start
    if (this.nextCheckpointIdx >= this.checkpoints.length && initialTick > startTick) {
      initialTick = startTick;
      this.rebuildActivePlan(initialTick);
    }

    this.currentTick = initialTick;
    this.active = true;

    // Position score & virtual keyboard immediately onto the starting musical step
    this.emitStepForTick(initialTick);
    this.callbacks.onProgress(initialTick, this.scoreEndTick);

    if (this.config.countInEnabled) {
      this.beginCountIn(initialTick);
    } else {
      this.enterMainFlow();
    }

    this.startLoop();
    this.emitState();
    return true;
  }

  pause(): void {
    if (!this.active) return;
    this.stop(true);
  }

  stop(keepFinishedState = false): void {
    this.clearTimers();
    this.stopLoop();
    const wasActive = this.active;
    this.active = false;
    this.countInBeat = null;
    this.matchedMidis.clear();
    this.wrongExpiryByMidi.clear();
    this.justMatchedMidis = [];
    this.earlySatisfiedIdx = null;
    this.lastEmittedEarlyIdx = null;
    if (!keepFinishedState || this.phase !== 'finished') {
      this.phase = 'idle';
    }
    if (wasActive) {
      this.callbacks.onReleaseAccompaniment();
    }
    this.emitState();
  }

  /**
   * Seeks an active Wait Mode session cleanly to a new score tick (e.g., user tapped a measure).
   */
  seekToTick(tick: number): void {
    if (!this.active || !this.syncIndex) return;
    this.clearTimers();
    this.callbacks.onReleaseAccompaniment();
    this.matchedMidis.clear();
    this.wrongExpiryByMidi.clear();
    this.justMatchedMidis = [];
    this.earlySatisfiedIdx = null;
    this.countInBeat = null;

    const clamped = Math.max(this.rangeStartTick, Math.min(this.rangeEndTick - 1, tick));
    this.currentTick = clamped;
    this.rebuildActivePlan(clamped);
    this.emitStepForTick(clamped);
    this.callbacks.onProgress(clamped, this.scoreEndTick);
    this.enterMainFlow();
    this.emitState();
  }

  /**
   * Skips the currently waiting checkpoint if the pianist gets stuck on a hard chord.
   */
  skipCurrentCheckpoint(): boolean {
    if (!this.active || this.phase !== 'waiting') return false;
    const target = this.checkpoints[this.nextCheckpointIdx];
    if (!target) return false;

    this.matchedMidis.clear();
    this.wrongExpiryByMidi.clear();
    this.earlySatisfiedIdx = null;
    this.lastEmittedEarlyIdx = null;
    this.streak = 0;

    // Fire simultaneous accompaniment at the skipped beat and advance smoothly
    this.dispatchAccompanimentUpTo(target.tick, true);
    this.dispatchMetronomeUpTo(target.tick, true);
    this.nextCheckpointIdx += 1;
    this.phase = 'playing';
    this.lastFrameMs = performance.now();

    if (this.nextCheckpointIdx >= this.checkpoints.length && !this.hasActiveAccompaniment()) {
      this.scheduleCompletionCheck();
    } else if (!this.hasActiveAccompaniment() && this.checkpoints[this.nextCheckpointIdx]) {
      // In solo wait mode, immediately step visually to the next target chord
      const nextCp = this.checkpoints[this.nextCheckpointIdx];
      this.currentTick = nextCp.tick;
      this.emitStepForTick(nextCp.tick);
      this.callbacks.onProgress(nextCp.tick, this.scoreEndTick);
      this.phase = 'waiting';
    }

    this.emitState();
    return true;
  }

  handlePlayerNoteOn(midi: number): void {
    if (!Number.isFinite(midi)) return;
    this.heldPlayerMidis.add(midi);

    if (!this.active || this.phase === 'idle' || this.phase === 'finished') return;

    const target = this.checkpoints[this.nextCheckpointIdx];
    if (!target) return;

    const now = performance.now();

    // Mechanical key-bounce guard right after completing the previous beat
    if (now - this.lastCompletedAtMs < BOUNCE_GUARD_MS && this.lastCompletedMidis.has(midi)) {
      return;
    }

    const soloNoAcc = !this.hasActiveAccompaniment();
    const canEvaluate =
      this.phase === 'waiting' ||
      (this.phase === 'count-in' && this.isCountInNearEnd(target)) ||
      (this.phase === 'playing' && (soloNoAcc || this.isWithinEarlyWindow(target)));

    if (!canEvaluate) return;

    // Already completed early while gliding to this checkpoint
    if (this.earlySatisfiedIdx === this.nextCheckpointIdx) return;

    if (target.expectedMidis.includes(midi)) {
      this.matchedMidis.add(midi);
      this.wrongExpiryByMidi.delete(midi);

      const allMatched = target.expectedMidis.every((p) => this.matchedMidis.has(p));
      if (allMatched) {
        this.completeCheckpoint(target, now);
      } else {
        this.emitState();
      }
      return;
    }

    // Wrong note feedback
    this.mistakesCount += 1;
    this.streak = 0;
    this.wrongExpiryByMidi.set(midi, now + WRONG_FLASH_MS);
    this.scheduleWrongCleanup();
    this.emitState();
  }

  handlePlayerNoteOff(midi: number): void {
    this.heldPlayerMidis.delete(midi);
    const expiry = this.wrongExpiryByMidi.get(midi);
    if (expiry !== undefined && performance.now() >= expiry) {
      this.wrongExpiryByMidi.delete(midi);
      this.emitState();
    }
  }

  dispose(): void {
    this.stop(false);
    this.heldPlayerMidis.clear();
  }

  private computeRangeBounds(): { startTick: number; endTick: number } {
    if (!this.syncIndex || this.syncIndex.barCount === 0) {
      return { startTick: 0, endTick: this.scoreEndTick };
    }
    const loop = this.config.loopRange;
    if (!loop) {
      return { startTick: 0, endTick: this.scoreEndTick };
    }
    const s = Math.max(0, Math.min(loop.startBar, this.syncIndex.barCount - 1));
    const e = Math.max(s, Math.min(loop.endBar, this.syncIndex.barCount - 1));
    const startTick = this.syncIndex.barStartTicks[s] ?? 0;
    const endTick = this.syncIndex.barEndTicks[e] ?? this.scoreEndTick;
    return endTick > startTick ? { startTick, endTick } : { startTick: 0, endTick: this.scoreEndTick };
  }

  private rebuildActivePlan(fromTick: number): void {
    if (!this.syncIndex) {
      this.checkpoints = [];
      this.timelineSteps = [];
      this.nextCheckpointIdx = 0;
      this.nextTimelineIdx = 0;
      this.nextEventIdx = 0;
      this.nextMetroIdx = 0;
      return;
    }

    const { startTick, endTick } = this.computeRangeBounds();
    this.rangeStartTick = startTick;
    this.rangeEndTick = endTick;

    this.checkpoints = extractWaitCheckpoints(
      this.syncIndex,
      this.config.targetTrackIndex,
      this.config.targetTrackIsTwoHand,
      this.config.effectiveHand,
      startTick,
      endTick,
    );
    this.timelineSteps = this.syncIndex.timeline.filter(
      (s) =>
        s.absoluteTick >= startTick &&
        s.absoluteTick < endTick &&
        s.beats.some((b) => !b.isGrace),
    );

    this.nextCheckpointIdx = this.checkpoints.findIndex((cp) => cp.tick >= fromTick);
    if (this.nextCheckpointIdx === -1) this.nextCheckpointIdx = this.checkpoints.length;

    this.nextTimelineIdx = this.timelineSteps.findIndex((s) => s.absoluteTick >= fromTick);
    if (this.nextTimelineIdx === -1) this.nextTimelineIdx = this.timelineSteps.length;

    this.nextEventIdx = this.playableEvents.findIndex((e) => e.tick >= fromTick);
    if (this.nextEventIdx === -1) this.nextEventIdx = this.playableEvents.length;

    this.nextMetroIdx = this.metronomePoints.findIndex((m) => m.tick >= fromTick);
    if (this.nextMetroIdx === -1) this.nextMetroIdx = this.metronomePoints.length;

    this.matchedMidis.clear();
    this.earlySatisfiedIdx = null;
    this.lastEmittedEarlyIdx = null;
  }

  private beginCountIn(atTick: number): void {
    const ts = this.getTimeSigAt(atTick);
    const usPerQuarter = this.getTempoUsAt(atTick);
    const rate = Math.max(0.25, Math.min(2, this.config.tempoRate || 1));
    const quarterMs = usPerQuarter / 1000 / rate;
    this.countInTotalBeats = Math.max(1, ts.numerator);
    this.countInBeatDurMs = Math.max(180, quarterMs * (4 / Math.max(1, ts.denominator)));
    this.countInStartedAtMs = performance.now();
    this.countInNextBeatIdx = 0;
    this.countInBeat = 1;
    this.phase = 'count-in';

    // Trigger beat 1 immediately
    this.callbacks.onMetronomeClick(0, true);
    this.countInNextBeatIdx = 1;
  }

  private isCountInNearEnd(target: WaitCheckpoint): boolean {
    if (this.phase !== 'count-in') return false;
    if (target.tick > this.currentTick + 24) return false;
    const totalMs = this.countInTotalBeats * this.countInBeatDurMs;
    const elapsed = performance.now() - this.countInStartedAtMs;
    const remaining = totalMs - elapsed;
    return remaining <= Math.min(220, this.countInBeatDurMs * 0.45);
  }

  private enterMainFlow(): void {
    this.countInBeat = null;
    const target = this.checkpoints[this.nextCheckpointIdx];
    if (target && target.tick <= this.currentTick) {
      if (this.earlySatisfiedIdx === this.nextCheckpointIdx) {
        // Pianist already nailed beat 1 during the final instant of count-in!
        this.earlySatisfiedIdx = null;
        this.matchedMidis.clear();
        this.dispatchAccompanimentUpTo(target.tick, true);
        this.dispatchMetronomeUpTo(target.tick, true);
        this.emitStepForTick(target.tick);
        this.nextCheckpointIdx += 1;
        this.phase = 'playing';
      } else {
        this.emitStepForTick(target.tick);
        this.phase = 'waiting';
      }
    } else {
      this.phase = 'playing';
    }
    this.lastFrameMs = performance.now();
  }

  private completeCheckpoint(target: WaitCheckpoint, now: number): void {
    this.hitsCount += 1;
    this.streak += 1;
    if (this.streak > this.maxStreak) this.maxStreak = this.streak;
    this.completedCheckpoints += 1;

    this.lastCompletedAtMs = now;
    this.lastCompletedMidis = new Set(target.expectedMidis);
    this.wrongExpiryByMidi.clear();

    // Trigger crisp emerald green confirmation flash on the piano keyboard
    this.justMatchedMidis = [...target.expectedMidis];
    if (this.justMatchedTimer !== null) window.clearTimeout(this.justMatchedTimer);
    this.justMatchedTimer = window.setTimeout(() => {
      this.justMatchedTimer = null;
      this.justMatchedMidis = [];
      this.emitState();
    }, JUST_MATCHED_FLASH_MS);

    const soloNoAcc = !this.hasActiveAccompaniment();

    if (this.phase === 'waiting') {
      // Zero-latency simultaneous accompaniment strike right with the player's hand!
      this.dispatchAccompanimentUpTo(target.tick, true);
      this.dispatchMetronomeUpTo(target.tick, true);
      this.matchedMidis.clear();
      this.earlySatisfiedIdx = null;
      this.lastEmittedEarlyIdx = null;
      this.nextCheckpointIdx += 1;
      this.lastFrameMs = now;

      if (this.nextCheckpointIdx >= this.checkpoints.length) {
        this.phase = 'playing';
        if (soloNoAcc) {
          this.scheduleCompletionCheck();
        }
      } else if (soloNoAcc && !this.config.metronomeEnabled) {
        // Pure sight-reading (no accompaniment, no metronome): snap smoothly to next target chord
        const nextCp = this.checkpoints[this.nextCheckpointIdx];
        this.currentTick = nextCp.tick;
        this.emitStepForTick(nextCp.tick);
        this.callbacks.onProgress(nextCp.tick, this.scoreEndTick);
        this.phase = 'waiting';
      } else {
        this.phase = 'playing';
      }
      this.emitState();
      return;
    }

    // Early hit during 'playing' or final instant of 'count-in'
    if (soloNoAcc && this.phase === 'playing') {
      this.currentTick = target.tick;
      this.dispatchAccompanimentUpTo(target.tick, true);
      this.dispatchMetronomeUpTo(target.tick, true);
      this.emitStepForTick(target.tick);
      this.callbacks.onProgress(target.tick, this.scoreEndTick);
      this.matchedMidis.clear();
      this.earlySatisfiedIdx = null;
      this.lastEmittedEarlyIdx = null;
      this.nextCheckpointIdx += 1;
      this.lastFrameMs = now;

      if (this.nextCheckpointIdx >= this.checkpoints.length) {
        this.scheduleCompletionCheck();
      } else if (!this.config.metronomeEnabled) {
        const nextCp = this.checkpoints[this.nextCheckpointIdx];
        this.currentTick = nextCp.tick;
        this.emitStepForTick(nextCp.tick);
        this.callbacks.onProgress(nextCp.tick, this.scoreEndTick);
        this.phase = 'waiting';
      }
      this.emitState();
      return;
    }

    // Playing with accompaniment: latch early pass so accompaniment stays rock-steady on beat
    this.earlySatisfiedIdx = this.nextCheckpointIdx;
    this.emitState();
  }

  private scheduleCompletionCheck(): void {
    if (this.finishDelayTimer !== null) window.clearTimeout(this.finishDelayTimer);
    this.finishDelayTimer = window.setTimeout(() => {
      this.finishDelayTimer = null;
      if (!this.active) return;
      if (this.nextCheckpointIdx >= this.checkpoints.length) {
        this.handleRangeEndReached();
      }
    }, 320);
  }

  private handleRangeEndReached(): void {
    if (this.config.loopRange) {
      this.callbacks.onReleaseAccompaniment();
      this.currentTick = this.rangeStartTick;
      this.rebuildActivePlan(this.rangeStartTick);
      this.emitStepForTick(this.rangeStartTick);
      this.callbacks.onProgress(this.rangeStartTick, this.scoreEndTick);
      this.enterMainFlow();
      this.emitState();
      return;
    }

    this.callbacks.onReleaseAccompaniment();
    this.callbacks.onProgress(this.rangeEndTick, this.scoreEndTick);
    this.stopLoop();
    this.active = false;
    this.phase = 'finished';
    this.countInBeat = null;
    this.matchedMidis.clear();
    this.wrongExpiryByMidi.clear();
    this.earlySatisfiedIdx = null;
    this.emitState();
    this.callbacks.onFinished?.();
  }

  private startLoop(): void {
    if (this.rafId !== null) return;
    this.lastFrameMs = performance.now();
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
    const dtMs = Math.max(0, Math.min(50, now - this.lastFrameMs));
    this.lastFrameMs = now;

    if (this.phase === 'count-in') {
      const elapsed = now - this.countInStartedAtMs;
      const totalMs = this.countInTotalBeats * this.countInBeatDurMs;
      while (
        this.countInNextBeatIdx < this.countInTotalBeats &&
        elapsed >= this.countInNextBeatIdx * this.countInBeatDurMs
      ) {
        this.countInBeat = this.countInNextBeatIdx + 1;
        this.callbacks.onMetronomeClick(this.countInNextBeatIdx, true);
        this.countInNextBeatIdx += 1;
        this.emitState();
      }
      if (elapsed >= totalMs) {
        this.enterMainFlow();
        this.emitState();
      }
      return;
    }

    if (this.phase !== 'playing') return;

    const rate = Math.max(0.25, Math.min(2, this.config.tempoRate || 1));
    const usPerQuarter = this.getTempoUsAt(this.currentTick);
    const ticksPerMs = (this.division / (usPerQuarter / 1000)) * rate;
    const targetTick = this.currentTick + dtMs * ticksPerMs;

    // Step across any checkpoints crossed during this frame
    while (this.nextCheckpointIdx < this.checkpoints.length) {
      const cp = this.checkpoints[this.nextCheckpointIdx];
      if (targetTick < cp.tick) break;

      if (this.earlySatisfiedIdx === this.nextCheckpointIdx) {
        // Smooth seamless pass-through (no pause!)
        this.currentTick = cp.tick;
        this.dispatchAccompanimentUpTo(cp.tick, true);
        this.dispatchMetronomeUpTo(cp.tick, true);
        this.advanceTimelineUpTo(cp.tick);
        this.matchedMidis.clear();
        this.earlySatisfiedIdx = null;
        this.lastEmittedEarlyIdx = null;
        this.nextCheckpointIdx += 1;
        this.emitState();
        continue;
      }

      // Pause cleanly RIGHT AT cp.tick (leaving simultaneous accompaniment ready for key press!)
      this.currentTick = cp.tick;
      this.dispatchAccompanimentUpTo(cp.tick, false);
      this.dispatchMetronomeUpTo(cp.tick, false);
      this.advanceTimelineUpTo(cp.tick);
      this.callbacks.onProgress(cp.tick, this.scoreEndTick);
      this.phase = 'waiting';
      this.emitState();
      return;
    }

    // No unpassed checkpoint reached in this frame -> advance clock smoothly
    if (targetTick >= this.rangeEndTick) {
      this.currentTick = this.rangeEndTick;
      this.dispatchAccompanimentUpTo(this.rangeEndTick, false);
      this.handleRangeEndReached();
      return;
    }

    this.currentTick = targetTick;
    this.dispatchAccompanimentUpTo(targetTick, true);
    this.dispatchMetronomeUpTo(targetTick, true);
    this.advanceTimelineUpTo(targetTick);
    if (now - this.lastProgressEmitMs >= 65) {
      this.lastProgressEmitMs = now;
      this.callbacks.onProgress(targetTick, this.scoreEndTick);
    }

    // Emit once right as we enter the early-acceptance window of the next checkpoint
    const upcoming = this.checkpoints[this.nextCheckpointIdx];
    if (
      upcoming &&
      this.lastEmittedEarlyIdx !== this.nextCheckpointIdx &&
      this.isWithinEarlyWindow(upcoming)
    ) {
      this.lastEmittedEarlyIdx = this.nextCheckpointIdx;
      this.emitState();
    }
  }

  private hasActiveAccompaniment(): boolean {
    return this.accompanimentChannelSet.size > 0;
  }

  private isAccompanimentChannel(channel: number): boolean {
    return this.accompanimentChannelSet.has(channel);
  }

  private dispatchAccompanimentUpTo(tickLimit: number, inclusive: boolean): void {
    const batch: alphaTab.midi.MidiEvent[] = [];
    const allowAcc = this.hasActiveAccompaniment();

    while (this.nextEventIdx < this.playableEvents.length) {
      const ev = this.playableEvents[this.nextEventIdx];
      if (inclusive ? ev.tick > tickLimit : ev.tick >= tickLimit) break;
      this.nextEventIdx += 1;

      if (!allowAcc) continue;
      const ch = (ev as { channel?: number }).channel;
      if (typeof ch === 'number' && this.isAccompanimentChannel(ch)) {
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
    for (let i = 0; i < this.timelineSteps.length; i++) {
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

  private isWithinEarlyWindow(cp: WaitCheckpoint): boolean {
    const ticksUntil = cp.tick - this.currentTick;
    if (ticksUntil <= 0) return true;
    const rate = Math.max(0.25, Math.min(2, this.config.tempoRate || 1));
    const usPerQuarter = this.getTempoUsAt(this.currentTick);
    const msPerTick = usPerQuarter / 1000 / this.division / rate;
    const msUntil = ticksUntil * msPerTick;

    const prevCp = this.nextCheckpointIdx > 0 ? this.checkpoints[this.nextCheckpointIdx - 1] : null;
    const gapTicks = prevCp ? Math.max(120, cp.tick - prevCp.tick) : this.division;
    const gapMs = gapTicks * msPerTick;
    const windowMs = Math.min(260, Math.max(115, gapMs * 0.45));
    return msUntil <= windowMs;
  }

  private getTempoUsAt(tick: number): number {
    let us = this.tempoChanges[0]?.usPerQuarter ?? 500000;
    for (let i = 1; i < this.tempoChanges.length; i++) {
      if (this.tempoChanges[i].tick <= tick) {
        us = this.tempoChanges[i].usPerQuarter;
      } else {
        break;
      }
    }
    return us;
  }

  private getTimeSigAt(tick: number): TimeSigPoint {
    let ts = this.timeSignatures[0] ?? { tick: 0, numerator: 4, denominator: 4 };
    for (let i = 1; i < this.timeSignatures.length; i++) {
      if (this.timeSignatures[i].tick <= tick) {
        ts = this.timeSignatures[i];
      } else {
        break;
      }
    }
    return ts;
  }

  private scheduleWrongCleanup(): void {
    if (this.wrongCleanupTimer !== null) window.clearTimeout(this.wrongCleanupTimer);
    this.wrongCleanupTimer = window.setTimeout(() => {
      this.wrongCleanupTimer = null;
      const now = performance.now();
      let changed = false;
      let nextDelay = Infinity;

      for (const [midi, expiry] of this.wrongExpiryByMidi.entries()) {
        if (now >= expiry && !this.heldPlayerMidis.has(midi)) {
          this.wrongExpiryByMidi.delete(midi);
          changed = true;
        } else if (expiry > now) {
          nextDelay = Math.min(nextDelay, expiry - now);
        }
      }

      if (changed) {
        this.emitState();
      }
      if (Number.isFinite(nextDelay)) {
        this.scheduleWrongCleanup();
      }
    }, 90);
  }

  private clearTimers(): void {
    if (this.justMatchedTimer !== null) {
      window.clearTimeout(this.justMatchedTimer);
      this.justMatchedTimer = null;
    }
    if (this.wrongCleanupTimer !== null) {
      window.clearTimeout(this.wrongCleanupTimer);
      this.wrongCleanupTimer = null;
    }
    if (this.finishDelayTimer !== null) {
      window.clearTimeout(this.finishDelayTimer);
      this.finishDelayTimer = null;
    }
  }

  private emitState(): void {
    this.callbacks.onStateChange(this.getSnapshot());
  }
}
