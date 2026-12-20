import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import * as alphaTab from '@coderline/alphatab';
import {
  AlertTriangle,
  Columns2,
  Layers,
  LayoutList,
  Minus,
  Play,
  Plus,
  Repeat,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type {
  ActiveSelection,
  LoopRange,
  ScoreLayoutMode,
  ScoreTrackInfo,
  ScoreViewMode,
  SyncIndex,
  TabDisplayMode,
  ThemeMode,
  TrackMixState,
} from '../types';
import type {
  BarHeatmapRect,
  HeatmapMode,
  MeasureDiagnosis,
  PracticeTake,
  ScoreHeatmapGeometry,
  StubbornProgressSummary,
  TakeAnalysisResult,
} from '../recordingTypes';
import { beatKeyFromModel, noteKeyFromModel } from '../engine/alphatexSync';
import { buildScoreHeatmapGeometry } from '../engine/scoreHeatmapGeometry';
import {
  applyTrackMixState,
  auditionMidiNotes,
  auditionPianoPhrase,
  getEffectiveTrackMix,
  patchMidiFileForTracks,
  unlockAudioOutput,
  type MidiChannelLayout,
} from '../engine/handAudio';
import { prepareSoundFontForAlphaTab } from '../engine/soundfontCompat';

export type WaitHandVisualState = 'none' | 'waiting' | 'done' | 'error';

export interface ScorePaneHandle {
  playPause: () => void;
  playFromTick: (tick: number) => void;
  pause: () => void;
  stop: () => void;
  seekToTick: (tick: number) => void;
  syncCursorTick: (tick: number) => void;
  auditionPitches: (
    midiKeys: number[],
    durationMs?: number,
    programOverride?: number,
    isPercussion?: boolean,
  ) => void;
  auditionPiano: () => void;
  loadSoundFont: (bytes: Uint8Array | null) => Promise<void>;
  unlockAudio: () => void;
  remindIosAudio: () => void;
}

interface ScorePaneProps {
  validAlphaTex: string;
  syncIndex: SyncIndex | null;
  selection: ActiveSelection;
  theme: ThemeMode;
  layoutMode: ScoreLayoutMode;
  scoreScale: number;
  tempoRate: number;
  masterVolume: number;
  volumeToast: number | null;
  tracks: ScoreTrackInfo[];
  scoreViewMode: ScoreViewMode;
  tabDisplayMode: TabDisplayMode;
  activeTrackIndex: number;
  trackMixes: Record<number, TrackMixState>;
  muteInternalSynth: boolean;
  countInEnabled: boolean;
  metronomeEnabled: boolean;
  midiOutActiveLabel?: string | null;
  waitModeBadge?: string | null;
  waitSessionActive?: boolean;
  waitRhStatus?: WaitHandVisualState;
  waitLhStatus?: WaitHandVisualState;
  waitWaiting?: boolean;
  waitHasWrong?: boolean;
  externalCountInBeat?: number | null;
  loopRange: LoopRange | null;
  isEditMode: boolean;
  hasSyntaxError: boolean;
  iosMuteHintDismissed?: boolean;
  onDismissIosMuteHint: () => void;
  onLayoutModeChange: (mode: ScoreLayoutMode) => void;
  onScoreScaleChange: (scale: number) => void;
  onScoreViewModeChange: (mode: ScoreViewMode) => void;
  onTabDisplayModeChange: (mode: TabDisplayMode) => void;
  onToggleTrackMute: (trackIndex: number) => void;
  onSelectFromScore: (beatKey: string, noteKey: string | null) => void;
  onDoubleTapFromScore: (beatKey: string, tick: number) => void;
  onPlaybackBeatsChange: (beatKeys: string[]) => void;
  onPlayerStateChange: (playing: boolean) => void;
  onPlayerReadyChange: (ready: boolean) => void;
  onProgressChange: (currentTick: number, endTick: number) => void;
  onChannelLayoutChange?: (layout: MidiChannelLayout) => void;
  onMidiFileLoaded?: (midiFile: alphaTab.midi.MidiFile) => void;
  onMidiEventsPlayed?: (events: alphaTab.midi.MidiEvent[], isCountingIn: boolean) => void;
  onMetronomeClick?: (beatIndex: number, isCountIn: boolean) => void;
  onPlaybackReset?: () => void;
  heatmapMode?: HeatmapMode;
  heatmapTake?: PracticeTake | null;
  heatmapAnalysis?: TakeAnalysisResult | null;
  heatmapStubborn?: StubbornProgressSummary | null;
  heatmapMuted?: boolean;
  onHeatmapModeChange?: (mode: HeatmapMode) => void;
  onAuditionBarOriginal?: (barIndex: number) => void;
  onAuditionBarRecorded?: (barIndex: number) => void;
  onLoopBarRangeFromHeatmap?: (range: LoopRange) => void;
}

interface HighlightBox {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  kind: 'rh' | 'lh' | 'note';
  trackIndex: number;
  isPrimary: boolean;
}

function resolveRenderTrackIndexes(
  trackCount: number,
  mode: ScoreViewMode,
): number[] | 'all' {
  if (trackCount <= 1 || mode === 'all') return 'all';
  const clamped = Math.max(0, Math.min(mode, trackCount - 1));
  return [clamped];
}

function applyTabDisplayModeToScore(
  score: alphaTab.model.Score | null,
  mode: TabDisplayMode,
): boolean {
  if (!score) return false;
  let mutated = false;
  for (const track of score.tracks) {
    if (track.isPercussion) continue;
    for (const staff of track.staves) {
      if (!staff.isStringed) continue;
      const nextScore = mode === 'score-tab' || mode === 'score';
      const nextTab = mode === 'score-tab' || mode === 'tab';
      if (staff.showStandardNotation !== nextScore || staff.showTablature !== nextTab) {
        staff.showStandardNotation = nextScore;
        staff.showTablature = nextTab;
        mutated = true;
      }
    }
  }
  return mutated;
}

const TAB_DISPLAY_LABELS: Record<TabDisplayMode, string> = {
  'score-tab': '谱+六线',
  tab: '仅六线',
  score: '仅五线',
};

const NEXT_TAB_DISPLAY_MODE: Record<TabDisplayMode, TabDisplayMode> = {
  'score-tab': 'tab',
  tab: 'score',
  score: 'score-tab',
};

function applyThemeResources(settings: alphaTab.Settings, theme: ThemeMode): void {
  const res = settings.display.resources;
  const c = (hex: string) => alphaTab.model.Color.fromJson(hex)!;
  if (theme === 'dark') {
    res.mainGlyphColor = c('#F1F5F9');
    res.secondaryGlyphColor = c('#94A3B8');
    res.staffLineColor = c('#475569');
    res.barSeparatorColor = c('#64748B');
    res.barNumberColor = c('#94A3B8');
    res.scoreInfoColor = c('#F8FAFC');
  } else {
    res.mainGlyphColor = c('#1C1917');
    res.secondaryGlyphColor = c('#57534E');
    res.staffLineColor = c('#A8A29E');
    res.barSeparatorColor = c('#78716C');
    res.barNumberColor = c('#78716C');
    res.scoreInfoColor = c('#1C1917');
  }
}

function findModelBeatByKey(
  score: alphaTab.model.Score | null,
  beatKey: string,
): alphaTab.model.Beat | null {
  if (!score) return null;
  const parts = beatKey.split(':').map(Number);
  if (parts.length < 5 || parts.some((n) => Number.isNaN(n))) return null;
  const [t, s, b, v, bt] = parts;
  return score.tracks[t]?.staves[s]?.bars[b]?.voices[v]?.beats[bt] ?? null;
}

function isIosDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  return (
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  );
}

function formatHeatmapBeat(beatInBar: number): string {
  const rounded = Math.round(beatInBar * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}` : rounded.toFixed(1);
}

function formatHeatmapSignedMs(ms: number): string {
  const rounded = Math.round(ms);
  return `${rounded > 0 ? '+' : ''}${rounded}ms`;
}

function formatPopoverNoteIssue(issue: MeasureDiagnosis['noteIssues'][number]): string {
  const beatStr = `拍${formatHeatmapBeat(issue.beatInBar)}`;
  const handStr = issue.hand === 'rh' ? '右手' : issue.hand === 'lh' ? '左手' : '';
  const prefix = handStr ? `${beatStr} ${handStr}` : beatStr;

  switch (issue.kind) {
    case 'missed':
      return `${prefix} 漏弹 ${issue.expectedNote ?? '音符'}`;
    case 'wrong-pitch':
      return `${prefix} 错音 应${issue.expectedNote ?? '?'}→弹${issue.actualNote ?? '?'}`;
    case 'extra':
      return `${prefix} 多弹 ${issue.actualNote ?? '音符'}`;
    case 'timing': {
      const delta = Math.round(issue.timingDeltaMs ?? 0);
      const dir = delta < 0 ? '抢拍' : '拖拍';
      const note = issue.expectedNote ? ` (${issue.expectedNote})` : '';
      return `${prefix} ${dir} ${formatHeatmapSignedMs(delta)}${note}`;
    }
  }
}

function getBarSvgToneClass(
  bar: BarHeatmapRect,
  mode: ScoreHeatmapGeometry['mode'],
): 'is-ok' | 'is-warn' | 'is-err' | 'is-stubborn' {
  if (mode === 'stubborn' && bar.stubbornBar && bar.stubbornBar.stubbornCount > 0) {
    return 'is-stubborn';
  }
  if (bar.badgeTone === 'err') return 'is-err';
  if (bar.badgeTone === 'warn') return 'is-warn';
  return 'is-ok';
}

function getBarBadgeToneClass(
  bar: BarHeatmapRect,
  mode: ScoreHeatmapGeometry['mode'],
): 'is-err' | 'is-warn' | 'is-stubborn' {
  if (mode === 'stubborn' && bar.stubbornBar && bar.stubbornBar.stubbornCount > 0) {
    return 'is-stubborn';
  }
  return bar.badgeTone === 'err' ? 'is-err' : 'is-warn';
}

export const ScorePane = forwardRef<ScorePaneHandle, ScorePaneProps>(function ScorePane(
  {
    validAlphaTex,
    syncIndex,
    selection,
    theme,
    layoutMode,
    scoreScale,
    tempoRate,
    masterVolume,
    volumeToast,
    tracks,
    scoreViewMode,
    tabDisplayMode,
    activeTrackIndex,
    trackMixes,
    muteInternalSynth,
    countInEnabled,
    metronomeEnabled,
    midiOutActiveLabel,
    waitModeBadge,
    waitSessionActive = false,
    waitRhStatus = 'none',
    waitLhStatus = 'none',
    waitWaiting = false,
    waitHasWrong = false,
    externalCountInBeat = null,
    loopRange,
    isEditMode,
    hasSyntaxError,
    iosMuteHintDismissed,
    onDismissIosMuteHint,
    onLayoutModeChange,
    onScoreScaleChange,
    onScoreViewModeChange,
    onTabDisplayModeChange,
    onToggleTrackMute,
    onSelectFromScore,
    onDoubleTapFromScore,
    onPlaybackBeatsChange,
    onPlayerStateChange,
    onPlayerReadyChange,
    onProgressChange,
    onChannelLayoutChange,
    onMidiFileLoaded,
    onMidiEventsPlayed,
    onMetronomeClick,
    onPlaybackReset,
    heatmapMode = 'off',
    heatmapTake = null,
    heatmapAnalysis = null,
    heatmapStubborn = null,
    heatmapMuted = false,
    onHeatmapModeChange,
    onAuditionBarOriginal,
    onAuditionBarRecorded,
    onLoopBarRangeFromHeatmap,
  },
  ref,
) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const apiRef = useRef<alphaTab.AlphaTabApi | null>(null);

  const channelLayoutRef = useRef<MidiChannelLayout | null>(null);
  const mixStateRef = useRef({ trackMixes, muteInternalSynth });
  mixStateRef.current = { trackMixes, muteInternalSynth };

  const scoreViewModeRef = useRef<ScoreViewMode>(scoreViewMode);
  scoreViewModeRef.current = scoreViewMode;
  const tabDisplayModeRef = useRef<TabDisplayMode>(tabDisplayMode);
  tabDisplayModeRef.current = tabDisplayMode;
  const tracksCountRef = useRef<number>(tracks.length);
  tracksCountRef.current = tracks.length;

  const countInEnabledRef = useRef(countInEnabled);
  countInEnabledRef.current = countInEnabled;

  const metronomeEnabledRef = useRef(metronomeEnabled);
  metronomeEnabledRef.current = metronomeEnabled;

  const tempoRateRef = useRef(tempoRate);
  tempoRateRef.current = tempoRate;

  const masterVolumeRef = useRef(masterVolume);
  masterVolumeRef.current = masterVolume;

  const loopRangeRef = useRef(loopRange);
  loopRangeRef.current = loopRange;

  const syncIndexRef = useRef(syncIndex);
  syncIndexRef.current = syncIndex;

  const callbacksRef = useRef({
    onSelectFromScore,
    onDoubleTapFromScore,
    onPlaybackBeatsChange,
    onPlayerStateChange,
    onPlayerReadyChange,
    onProgressChange,
    onChannelLayoutChange,
    onMidiFileLoaded,
    onMidiEventsPlayed,
    onMetronomeClick,
    onPlaybackReset,
  });
  callbacksRef.current = {
    onSelectFromScore,
    onDoubleTapFromScore,
    onPlaybackBeatsChange,
    onPlayerStateChange,
    onPlayerReadyChange,
    onProgressChange,
    onChannelLayoutChange,
    onMidiFileLoaded,
    onMidiEventsPlayed,
    onMetronomeClick,
    onPlaybackReset,
  };

  const lastNoteDownRef = useRef<{ noteKey: string; beatKey: string; time: number } | null>(null);
  const lastTapRef = useRef<{ beatKey: string; time: number } | null>(null);
  const lastLoadedTexRef = useRef<string>('');
  const isPlayingRef = useRef(false);
  const isCountingInRef = useRef(false);
  const lastPlayedTickRef = useRef(0);

  const [sfLoading, setSfLoading] = useState(true);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [renderTick, setRenderTick] = useState(0);
  const [highlightBoxes, setHighlightBoxes] = useState<HighlightBox[]>([]);
  const [showIosTip, setShowIosTip] = useState(false);
  const [countInBeat, setCountInBeat] = useState<number | null>(null);
  const [heatmapLayoutDirty, setHeatmapLayoutDirty] = useState(false);
  const [heatmapGeometry, setHeatmapGeometry] = useState<ScoreHeatmapGeometry | null>(null);
  const [inspectedBarIndex, setInspectedBarIndex] = useState<number | null>(null);

  const prevHeatmapRenderTickRef = useRef(0);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const effectiveHeatmapMuted = Boolean(heatmapMuted || waitSessionActive);

  const maybeShowIosHint = useCallback(() => {
    if (!iosMuteHintDismissed && isIosDevice()) {
      setShowIosTip(true);
    }
  }, [iosMuteHintDismissed]);

  const applyLoopToApi = useCallback(
    (api: alphaTab.AlphaTabApi | null, range: LoopRange | null, idx: SyncIndex | null) => {
      if (!api) return;
      if (!range || !idx || idx.barCount === 0) {
        api.playbackRange = null;
        api.isLooping = false;
        return;
      }
      const s = Math.max(0, Math.min(range.startBar, idx.barCount - 1));
      const e = Math.max(s, Math.min(range.endBar, idx.barCount - 1));
      const startTick = idx.barStartTicks[s] ?? 0;
      const endTick = idx.barEndTicks[e] ?? startTick;
      if (endTick > startTick) {
        api.playbackRange = { startTick, endTick };
        api.isLooping = true;
      }
    },
    [],
  );

  // Initialize AlphaTabApi once
  useEffect(() => {
    const hostEl = hostRef.current;
    const scrollEl = scrollRef.current;
    if (!hostEl || !scrollEl) return;

    const baseUrl = import.meta.env.BASE_URL || './';
    const normalizedBase = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;

    const settings = new alphaTab.Settings();
    settings.core.engine = 'svg';
    settings.core.fontDirectory = `${normalizedBase}font/`;
    settings.core.includeNoteBounds = true;
    settings.core.enableLazyLoading = false;
    settings.display.layoutMode =
      layoutMode === 'horizontal' ? alphaTab.LayoutMode.Horizontal : alphaTab.LayoutMode.Page;
    settings.display.scale = scoreScale;
    settings.display.barsPerRow = -1;
    settings.display.padding = [6, 8, 12, 8];
    settings.notation.elements.set(alphaTab.NotationElement.ScoreTitle, false);
    settings.notation.elements.set(alphaTab.NotationElement.ScoreSubTitle, false);
    settings.notation.elements.set(alphaTab.NotationElement.ScoreArtist, false);
    settings.notation.elements.set(alphaTab.NotationElement.ScoreAlbum, false);
    settings.notation.elements.set(alphaTab.NotationElement.ScoreWords, false);
    settings.notation.elements.set(alphaTab.NotationElement.ScoreMusic, false);
    settings.notation.elements.set(alphaTab.NotationElement.ScoreWordsAndMusic, false);
    settings.notation.elements.set(alphaTab.NotationElement.ScoreCopyright, false);
    settings.notation.elements.set(
      alphaTab.NotationElement.TrackNames,
      tracksCountRef.current > 1 && scoreViewModeRef.current === 'all',
    );
    applyThemeResources(settings, theme);

    settings.player.playerMode = alphaTab.PlayerMode.EnabledSynthesizer;
    const hasAudioWorklet =
      typeof window !== 'undefined' &&
      window.isSecureContext &&
      typeof AudioWorkletNode !== 'undefined';
    settings.player.outputMode = hasAudioWorklet
      ? alphaTab.PlayerOutputMode.WebAudioAudioWorklets
      : alphaTab.PlayerOutputMode.WebAudioScriptProcessor;
    settings.player.soundFont = `${normalizedBase}soundfont/sonivox.sf2`;
    settings.player.enableCursor = true;
    settings.player.enableAnimatedBeatCursor = true;
    settings.player.enableElementHighlighting = true;
    settings.player.enableSeekToClick = false;
    settings.player.enablePlaybackRangeSelection = false;
    settings.player.resetPlaybackRangeOnClick = false;
    settings.player.scrollElement = scrollEl;
    settings.player.scrollMode = alphaTab.ScrollMode.OffScreen;
    settings.player.scrollOffsetY = -24;
    settings.player.scrollOffsetX = -32;

    let api: alphaTab.AlphaTabApi;
    try {
      api = new alphaTab.AlphaTabApi(hostEl, settings);
    } catch (firstErr) {
      console.warn('[ScorePane] Worker init failed, retrying without workers:', firstErr);
      settings.core.useWorkers = false;
      api = new alphaTab.AlphaTabApi(hostEl, settings);
    }
    apiRef.current = api;

    api.error.on((err) => {
      const msg = err instanceof Error ? err.message : String(err);
      console.error('[ScorePane] alphaTab error:', err);
      setRenderError(msg);
      setSfLoading(false);
      setHeatmapLayoutDirty(false);
    });

    const applyPlayerMidiFilterAndCountIn = (targetApi: alphaTab.AlphaTabApi) => {
      targetApi.midiEventsPlayedFilter = [
        alphaTab.midi.MidiEventType.NoteOn,
        alphaTab.midi.MidiEventType.NoteOff,
        alphaTab.midi.MidiEventType.ControlChange,
        alphaTab.midi.MidiEventType.AlphaTabMetronome,
      ];
      // Keep alphaTab's Bank-128 SoundFont metronome silent; use tiny countInVolume so
      // alphaTab runs its exact 1-bar count-in sequencer and emits AlphaTabMetronome events.
      targetApi.metronomeVolume = 0;
      targetApi.countInVolume = countInEnabledRef.current ? 0.0001 : 0;
    };

    api.playerReady.on(() => {
      setSfLoading(false);
      api.playbackSpeed = tempoRateRef.current;
      api.masterVolume = masterVolumeRef.current;
      applyPlayerMidiFilterAndCountIn(api);
      applyTrackMixState(
        api,
        channelLayoutRef.current,
        mixStateRef.current.trackMixes,
        mixStateRef.current.muteInternalSynth,
      );
      queueMicrotask(() => {
        applyTrackMixState(
          api,
          channelLayoutRef.current,
          mixStateRef.current.trackMixes,
          mixStateRef.current.muteInternalSynth,
        );
      });
      callbacksRef.current.onPlayerReadyChange(true);
    });

    api.soundFontLoaded.on(() => {
      setSfLoading(false);
    });

    api.scoreLoaded.on((loadedScore) => {
      applyTabDisplayModeToScore(loadedScore, tabDisplayModeRef.current);
    });

    api.midiLoad.on((midiFile) => {
      if (api.score) {
        const layout = patchMidiFileForTracks(midiFile, api.score, api.settings);
        channelLayoutRef.current = layout;
        callbacksRef.current.onChannelLayoutChange?.(layout);
      } else {
        channelLayoutRef.current = null;
      }
      callbacksRef.current.onMidiFileLoaded?.(midiFile);
    });

    api.midiLoaded.on((args) => {
      api.playbackSpeed = tempoRateRef.current;
      api.masterVolume = masterVolumeRef.current;
      applyPlayerMidiFilterAndCountIn(api);
      applyTrackMixState(
        api,
        channelLayoutRef.current,
        mixStateRef.current.trackMixes,
        mixStateRef.current.muteInternalSynth,
      );
      applyLoopToApi(api, loopRangeRef.current, syncIndexRef.current);
      lastPlayedTickRef.current = args.currentTick;
      callbacksRef.current.onProgressChange(args.currentTick, args.endTick);
    });

    api.renderStarted.on(() => {
      setHeatmapLayoutDirty(true);
    });

    api.postRenderFinished.on(() => {
      setRenderError(null);
      setRenderTick((t) => t + 1);
    });

    api.playerStateChanged.on((args) => {
      const playing = args.state === alphaTab.synth.PlayerState.Playing;
      const wasPlaying = isPlayingRef.current;
      isPlayingRef.current = playing;

      if (playing && !wasPlaying && countInEnabledRef.current) {
        isCountingInRef.current = true;
      } else if (playing && wasPlaying && isCountingInRef.current) {
        // alphaTab fires a second Playing state right as count-in finishes and main playback begins
        isCountingInRef.current = false;
        setCountInBeat(null);
      } else if (!playing) {
        isCountingInRef.current = false;
        setCountInBeat(null);
        callbacksRef.current.onPlaybackReset?.();
      }

      callbacksRef.current.onPlayerStateChange(playing);
    });

    api.playerPositionChanged.on((args) => {
      if (isPlayingRef.current && !args.isSeek) {
        if (isCountingInRef.current) {
          isCountingInRef.current = false;
          setCountInBeat(null);
        }
        // Detect A-B loop wraparound so external MIDI Out releases any trailing loop-end notes
        if (args.currentTick + 240 < lastPlayedTickRef.current) {
          callbacksRef.current.onPlaybackReset?.();
        }
      }
      lastPlayedTickRef.current = args.currentTick;
      callbacksRef.current.onProgressChange(args.currentTick, args.endTick);
    });

    api.midiEventsPlayed.on((args) => {
      if (!isPlayingRef.current || !args.events || args.events.length === 0) return;
      // alphaTab reverses its FIFO queue before emitting, so iterate backwards for exact
      // chronological order (ensuring NoteOff precedes same-pitch re-strike NoteOn!)
      const METRO = alphaTab.midi.MidiEventType.AlphaTabMetronome;
      const NOTE_ON = alphaTab.midi.MidiEventType.NoteOn;
      const forwardable: alphaTab.midi.MidiEvent[] = [];

      for (let i = args.events.length - 1; i >= 0; i--) {
        const ev = args.events[i];
        if (!ev) continue;
        if (ev.type === METRO) {
          const mEv = ev as alphaTab.midi.AlphaTabMetronomeEvent;
          const beatIdx = typeof mEv.metronomeNumerator === 'number' ? mEv.metronomeNumerator : 0;
          if (isCountingInRef.current) {
            setCountInBeat(beatIdx + 1);
            callbacksRef.current.onMetronomeClick?.(beatIdx, true);
          } else if (metronomeEnabledRef.current) {
            callbacksRef.current.onMetronomeClick?.(beatIdx, false);
          }
          continue;
        }
        if (ev.type === NOTE_ON && isCountingInRef.current) {
          isCountingInRef.current = false;
          setCountInBeat(null);
        }
        forwardable.push(ev);
      }

      if (forwardable.length > 0) {
        callbacksRef.current.onMidiEventsPlayed?.(forwardable, isCountingInRef.current);
      }
    });

    api.activeBeatsChanged.on((args) => {
      if (!isPlayingRef.current) return;
      const keys = args.activeBeats.map((b) => beatKeyFromModel(b));
      if (keys.length > 0) {
        callbacksRef.current.onPlaybackBeatsChange(keys);
      }
    });

    api.noteMouseDown.on((note) => {
      const nKey = noteKeyFromModel(note);
      const bKey = beatKeyFromModel(note.beat);
      lastNoteDownRef.current = { noteKey: nKey, beatKey: bKey, time: performance.now() };
    });

    api.beatMouseDown.on((beat) => {
      unlockAudioOutput(api);
      maybeShowIosHint();
      const bKey = beatKeyFromModel(beat);
      const now = performance.now();

      let matchedNoteKey: string | null = null;
      const lastNote = lastNoteDownRef.current;
      if (lastNote && lastNote.beatKey === bKey && now - lastNote.time < 80) {
        matchedNoteKey = lastNote.noteKey;
      }

      const prevTap = lastTapRef.current;
      if (prevTap && prevTap.beatKey === bKey && now - prevTap.time < 340) {
        lastTapRef.current = null;
        callbacksRef.current.onDoubleTapFromScore(bKey, beat.absolutePlaybackStart);
        return;
      }

      lastTapRef.current = { beatKey: bKey, time: now };
      callbacksRef.current.onSelectFromScore(bKey, matchedNoteKey);
    });

    if (validAlphaTex) {
      lastLoadedTexRef.current = validAlphaTex;
      api.tex(validAlphaTex, resolveRenderTrackIndexes(tracksCountRef.current, scoreViewModeRef.current));
    }

    return () => {
      apiRef.current = null;
      lastLoadedTexRef.current = '';
      api.destroy();
    };
    // Mount once; incremental updates handled by dedicated effects below
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Reload alphaTex when validAlphaTex changes
  useEffect(() => {
    const api = apiRef.current;
    if (!api || !validAlphaTex || validAlphaTex === lastLoadedTexRef.current) return;
    lastLoadedTexRef.current = validAlphaTex;
    lastPlayedTickRef.current = 0;
    if (scrollRef.current) {
      scrollRef.current.scrollTop = 0;
      scrollRef.current.scrollLeft = 0;
    }
    const showNames = tracksCountRef.current > 1 && scoreViewModeRef.current === 'all';
    if (api.settings.notation.elements.get(alphaTab.NotationElement.TrackNames) !== showNames) {
      api.settings.notation.elements.set(alphaTab.NotationElement.TrackNames, showNames);
      api.updateSettings();
    }
    api.tex(validAlphaTex, resolveRenderTrackIndexes(tracksCountRef.current, scoreViewModeRef.current));
  }, [validAlphaTex]);

  // Switch between Full Score ('all') and individual Part View without interrupting playback/MIDI
  useEffect(() => {
    const api = apiRef.current;
    if (!api || !api.score) return;
    const trackCount = api.score.tracks.length;
    const showNames = trackCount > 1 && scoreViewMode === 'all';
    if (api.settings.notation.elements.get(alphaTab.NotationElement.TrackNames) !== showNames) {
      api.settings.notation.elements.set(alphaTab.NotationElement.TrackNames, showNames);
      api.updateSettings();
    }
    const targetTracks =
      trackCount <= 1 || scoreViewMode === 'all'
        ? [...api.score.tracks]
        : [api.score.tracks[Math.max(0, Math.min(scoreViewMode, trackCount - 1))]].filter(Boolean);
    if (targetTracks.length > 0) {
      if (!isPlayingRef.current && lastPlayedTickRef.current === 0 && scrollRef.current) {
        scrollRef.current.scrollTop = 0;
      }
      api.renderTracks(targetTracks);
    }
  }, [scoreViewMode, tracks.length]);

  // Apply TAB / standard notation display mode to stringed tracks without reloading MIDI
  useEffect(() => {
    const api = apiRef.current;
    if (!api || !api.score) return;
    if (applyTabDisplayModeToScore(api.score, tabDisplayMode)) {
      api.render();
    }
  }, [tabDisplayMode]);

  // Update display settings (layoutMode, scoreScale, theme)
  useEffect(() => {
    const api = apiRef.current;
    if (!api) return;
    const nextLayout =
      layoutMode === 'horizontal' ? alphaTab.LayoutMode.Horizontal : alphaTab.LayoutMode.Page;
    let changed = false;
    if (api.settings.display.layoutMode !== nextLayout) {
      api.settings.display.layoutMode = nextLayout;
      changed = true;
    }
    if (Math.abs(api.settings.display.scale - scoreScale) > 0.001) {
      api.settings.display.scale = scoreScale;
      changed = true;
    }
    applyThemeResources(api.settings, theme);
    changed = true;
    if (changed && api.score) {
      api.updateSettings();
      api.render();
    }
  }, [layoutMode, scoreScale, theme]);

  // Live tempo rate
  useEffect(() => {
    const api = apiRef.current;
    if (!api) return;
    api.playbackSpeed = tempoRate;
  }, [tempoRate]);

  // Live master volume
  useEffect(() => {
    const api = apiRef.current;
    if (!api) return;
    api.masterVolume = masterVolume;
  }, [masterVolume]);

  // Live multi-track / RH-LH / external MIDI Out mute & volume state
  useEffect(() => {
    applyTrackMixState(
      apiRef.current,
      channelLayoutRef.current,
      trackMixes,
      muteInternalSynth,
    );
  }, [trackMixes, muteInternalSynth]);

  // Live count-in setting (tiny non-zero triggers alphaTab's count-in bar without Bank-128 audio)
  useEffect(() => {
    const api = apiRef.current;
    if (!api) return;
    api.metronomeVolume = 0;
    api.countInVolume = countInEnabled ? 0.0001 : 0;
  }, [countInEnabled]);

  // Live A-B bar loop range
  useEffect(() => {
    applyLoopToApi(apiRef.current, loopRange, syncIndex);
  }, [loopRange, syncIndex, applyLoopToApi]);

  // Recompute custom visual highlight boxes whenever selection or rendered layout changes
  useEffect(() => {
    const api = apiRef.current;
    const hostEl = hostRef.current;
    const scrollEl = scrollRef.current;
    if (!api || !api.score || !api.boundsLookup || !hostEl) {
      setHighlightBoxes([]);
      return;
    }

    const surfaceEl = hostEl.querySelector('.at-surface') as HTMLElement | null;
    const offsetX = surfaceEl ? surfaceEl.offsetLeft : 0;
    const offsetY = surfaceEl ? surfaceEl.offsetTop : 0;

    const boxes: HighlightBox[] = [];
    const seenBeats = new Set<string>();
    const beatKeys =
      selection.activeBeatKeys.length > 0
        ? selection.activeBeatKeys
        : selection.primaryBeatKey
          ? [selection.primaryBeatKey]
          : [];

    let primaryBounds: { x: number; y: number; w: number; h: number } | null = null;

    for (const bKey of beatKeys) {
      if (seenBeats.has(bKey)) continue;
      seenBeats.add(bKey);
      const modelBeat = findModelBeatByKey(api.score, bKey);
      if (!modelBeat) continue;
      const bb = api.boundsLookup.findBeat(modelBeat);
      if (!bb) continue;

      const vb = bb.visualBounds;
      let minX = vb.x;
      let minY = vb.y;
      let maxX = vb.x + vb.w;
      let maxY = vb.y + vb.h;
      if (bb.notes && bb.notes.length > 0) {
        for (const nb of bb.notes) {
          const nh = nb.noteHeadBounds;
          if (!nh) continue;
          minX = Math.min(minX, nh.x);
          minY = Math.min(minY, nh.y);
          maxX = Math.max(maxX, nh.x + nh.w);
          maxY = Math.max(maxY, nh.y + nh.h);
        }
      }
      const isPrimary = bKey === selection.primaryBeatKey;
      const staffIdx = modelBeat.voice.bar.staff.index;
      const trackIdx = modelBeat.voice.bar.staff.track.index;
      const box: HighlightBox = {
        id: `beat-${bKey}`,
        x: offsetX + minX - 4,
        y: offsetY + minY - 4,
        w: Math.max(22, maxX - minX + 8),
        h: Math.max(26, maxY - minY + 8),
        kind: staffIdx === 1 ? 'lh' : 'rh',
        trackIndex: trackIdx,
        isPrimary,
      };
      boxes.push(box);
      if (isPrimary || (!primaryBounds && trackIdx === activeTrackIndex)) {
        primaryBounds = { x: box.x, y: box.y, w: box.w, h: box.h };
      }

      // Specific notehead highlight inside chord (skip during Wait Mode so whole target beat/chord shines cleanly)
      if (isPrimary && selection.primaryNoteKey && selection.source !== 'wait' && bb.notes) {
        const noteIdx = Number(selection.primaryNoteKey.split(':')[5]);
        const matchedNote = bb.notes.find((nb) => nb.note.index === noteIdx);
        if (matchedNote?.noteHeadBounds) {
          const nh = matchedNote.noteHeadBounds;
          boxes.push({
            id: `note-${selection.primaryNoteKey}`,
            x: offsetX + nh.x - 4,
            y: offsetY + nh.y - 4,
            w: nh.w + 8,
            h: nh.h + 8,
            kind: 'note',
            trackIndex: trackIdx,
            isPrimary: true,
          });
        }
      }
    }

    setHighlightBoxes(boxes);

    // Smoothly scroll score into view when driven from text editor, step controls, or wait mode
    if (
      primaryBounds &&
      scrollEl &&
      (selection.source === 'text' || selection.source === 'step' || selection.source === 'wait')
    ) {
      const pad = 36;
      if (layoutMode === 'horizontal') {
        const left = scrollEl.scrollLeft;
        const right = left + scrollEl.clientWidth;
        if (primaryBounds.x < left + pad || primaryBounds.x + primaryBounds.w > right - pad) {
          scrollEl.scrollTo({
            left: Math.max(0, primaryBounds.x - scrollEl.clientWidth * 0.32),
            behavior: 'smooth',
          });
        }
      } else {
        const top = scrollEl.scrollTop;
        const bottom = top + scrollEl.clientHeight;
        const isFirstBarTopVisible =
          (selection.primaryBeat?.barIndex ?? 0) === 0 &&
          top === 0 &&
          primaryBounds.y < scrollEl.clientHeight * 0.68;
        if (
          !isFirstBarTopVisible &&
          (primaryBounds.y < top + pad || primaryBounds.y + primaryBounds.h > bottom - pad)
        ) {
          scrollEl.scrollTo({
            top: Math.max(0, primaryBounds.y - scrollEl.clientHeight * 0.35),
            behavior: 'smooth',
          });
        }
      }
    }
  }, [selection, renderTick, layoutMode, activeTrackIndex]);

  // Recompute heatmap geometry only when heatmap inputs or postRenderFinished (renderTick) update
  useEffect(() => {
    const renderCompleted = prevHeatmapRenderTickRef.current !== renderTick;
    if (renderCompleted) {
      prevHeatmapRenderTickRef.current = renderTick;
      setHeatmapLayoutDirty(false);
    }

    if (heatmapMode === 'off' || !heatmapTake) {
      setHeatmapGeometry(null);
      return;
    }

    const api = apiRef.current;
    const hostEl = hostRef.current;
    if (!api || !hostEl) {
      setHeatmapGeometry(null);
      return;
    }

    const nextGeometry = buildScoreHeatmapGeometry({
      api,
      hostEl,
      validAlphaTex,
      mode: heatmapMode,
      take: heatmapTake,
      analysis: heatmapAnalysis,
      stubborn: heatmapStubborn,
    });
    setHeatmapGeometry(nextGeometry);
  }, [heatmapMode, heatmapTake, heatmapAnalysis, heatmapStubborn, validAlphaTex, renderTick]);

  // Close measure inspection popover when mode, mute state, or active take changes
  useEffect(() => {
    setInspectedBarIndex(null);
  }, [heatmapMode, effectiveHeatmapMuted, heatmapTake?.id]);

  // Close measure inspection popover on outside pointerdown or Escape key
  useEffect(() => {
    if (inspectedBarIndex === null) return;
    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (popoverRef.current?.contains(target)) return;
      if (target instanceof Element && target.closest('.hm-bar-badge')) return;
      setInspectedBarIndex(null);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setInspectedBarIndex(null);
      }
    };
    document.addEventListener('pointerdown', handlePointerDown, true);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [inspectedBarIndex]);

  useImperativeHandle(
    ref,
    () => ({
      playPause() {
        const api = apiRef.current;
        if (!api) return;
        unlockAudioOutput(api);
        maybeShowIosHint();
        api.playPause();
      },
      playFromTick(tick: number) {
        const api = apiRef.current;
        if (!api) return;
        unlockAudioOutput(api);
        maybeShowIosHint();
        callbacksRef.current.onPlaybackReset?.();
        api.tickPosition = tick;
        api.play();
      },
      pause() {
        callbacksRef.current.onPlaybackReset?.();
        apiRef.current?.pause();
      },
      stop() {
        callbacksRef.current.onPlaybackReset?.();
        apiRef.current?.stop();
      },
      seekToTick(tick: number) {
        const api = apiRef.current;
        if (!api) return;
        callbacksRef.current.onPlaybackReset?.();
        api.tickPosition = tick;
      },
      syncCursorTick(tick: number) {
        const api = apiRef.current;
        if (!api || isPlayingRef.current) return;
        api.tickPosition = tick;
      },
      auditionPitches(
        midiKeys: number[],
        durationMs?: number,
        programOverride?: number,
        isPercussion = false,
      ) {
        maybeShowIosHint();
        auditionMidiNotes(
          apiRef.current,
          midiKeys,
          durationMs,
          96,
          programOverride,
          isPercussion,
        );
      },
      auditionPiano() {
        maybeShowIosHint();
        auditionPianoPhrase(apiRef.current);
      },
      loadSoundFont(bytes: Uint8Array | null): Promise<void> {
        const api = apiRef.current;
        const player = api?.player;
        if (!api || !player) {
          return Promise.reject(new Error('播放器尚未初始化'));
        }

        const baseUrl = import.meta.env.BASE_URL || './';
        const normalizedBase = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;

        let preparedBytes: Uint8Array | null = null;
        if (bytes) {
          preparedBytes = prepareSoundFontForAlphaTab(bytes).bytes;
        }

        setSfLoading(true);
        return new Promise<void>((resolve, reject) => {
          let settled = false;
          let offLoaded: (() => void) | null = null;
          let offReady: (() => void) | null = null;
          let offFailed: (() => void) | null = null;

          const cleanup = () => {
            window.clearTimeout(timer);
            offLoaded?.();
            offReady?.();
            offFailed?.();
          };

          const finishOk = () => {
            if (settled) return;
            settled = true;
            cleanup();
            setSfLoading(false);
            resolve();
          };

          const finishErr = (err: unknown) => {
            if (settled) return;
            settled = true;
            cleanup();
            setSfLoading(false);
            reject(err instanceof Error ? err : new Error(String(err || '音源加载失败')));
          };

          const timer = window.setTimeout(() => {
            finishErr(new Error('音源解码超时，请换用体积更小的 .sf2 / .sf3 音源'));
          }, 30000);

          // When MIDI is already loaded, wait for readyForPlayback (which fires right after preset/Vorbis decode)
          if (api.score) {
            offReady = player.readyForPlayback.on(finishOk);
          } else {
            offLoaded = player.soundFontLoaded.on(finishOk);
          }
          offFailed = player.soundFontLoadFailed.on((err) => finishErr(err));

          try {
            if (preparedBytes) {
              api.loadSoundFont(preparedBytes, false);
            } else {
              api.loadSoundFont(`${normalizedBase}soundfont/sonivox.sf2`, false);
            }
          } catch (err) {
            finishErr(err);
          }
        });
      },
      unlockAudio() {
        unlockAudioOutput(apiRef.current);
      },
      remindIosAudio() {
        maybeShowIosHint();
      },
    }),
    [maybeShowIosHint],
  );

  const adjustScale = (delta: number) => {
    const next = Math.round(Math.max(0.65, Math.min(1.3, scoreScale + delta)) * 20) / 20;
    onScoreScaleChange(next);
  };

  const hasStringedTrack = tracks.some((t) => t.isStringed);

  const canShowStubborn = Boolean(heatmapStubborn && heatmapStubborn.takeCount >= 2);
  const stubbornNoteCount = heatmapStubborn?.stubbornNotes.length ?? 0;
  const activeHeatmapGeom =
    heatmapMode !== 'off' && heatmapTake && heatmapGeometry ? heatmapGeometry : null;
  const badgeBars = activeHeatmapGeom
    ? activeHeatmapGeom.bars.filter((bar) => bar.badgeText !== null)
    : [];
  const inspectedBar =
    inspectedBarIndex !== null &&
    activeHeatmapGeom &&
    !effectiveHeatmapMuted &&
    !heatmapLayoutDirty
      ? (activeHeatmapGeom.bars.find((bar) => bar.barIndex === inspectedBarIndex) ?? null)
      : null;

  let popoverStyle: { left: number; top: number } | null = null;
  let popoverHeadMeta = '';
  let popoverTags: string[] = [];
  let popoverIssues: string[] = [];

  if (inspectedBar && activeHeatmapGeom) {
    const POPOVER_W = 248;
    const POPOVER_H = 196;
    const rawLeft = inspectedBar.x + inspectedBar.w / 2 - POPOVER_W / 2;
    const clampedLeft = Math.max(
      8,
      Math.min(rawLeft, Math.max(8, activeHeatmapGeom.surfaceWidth - 256)),
    );
    const spaceBelow = activeHeatmapGeom.surfaceHeight - (inspectedBar.y + inspectedBar.h);
    const preferBelow = inspectedBar.y < POPOVER_H + 16 || spaceBelow >= POPOVER_H;
    const rawTop = preferBelow
      ? inspectedBar.y + inspectedBar.h + 8
      : inspectedBar.y - POPOVER_H - 8;
    const clampedTop = Math.max(
      8,
      Math.min(rawTop, Math.max(8, activeHeatmapGeom.surfaceHeight - 120)),
    );
    popoverStyle = { left: clampedLeft, top: clampedTop };

    if (activeHeatmapGeom.mode === 'stubborn' && inspectedBar.stubbornBar) {
      const sb = inspectedBar.stubbornBar;
      const accPct = Math.round(sb.avgPitchAccuracy * 100);
      popoverHeadMeta =
        sb.stubbornCount > 0
          ? `${sb.attempts}遍 · 顽固 ${sb.stubbornCount} · 音准 ${accPct}%`
          : `${sb.attempts}遍 · 均音准 ${accPct}%`;
      popoverTags = sb.issueTags;
      const barStubbornNotes = (heatmapStubborn?.stubbornNotes ?? []).filter(
        (n) => n.barIndex === inspectedBar.barIndex,
      );
      if (barStubbornNotes.length > 0) {
        popoverIssues = barStubbornNotes.slice(0, 4).map((n) => n.summaryText);
      } else {
        const barImprovingNotes = (heatmapStubborn?.improvingNotes ?? []).filter(
          (n) => n.barIndex === inspectedBar.barIndex,
        );
        if (barImprovingNotes.length > 0) {
          popoverIssues = barImprovingNotes.slice(0, 4).map((n) => n.summaryText);
        } else if (inspectedBar.diagnosis?.noteIssues.length) {
          popoverIssues = inspectedBar.diagnosis.noteIssues
            .slice(0, 4)
            .map(formatPopoverNoteIssue);
        }
      }
    } else if (inspectedBar.diagnosis) {
      const diag = inspectedBar.diagnosis;
      const accPct = Math.round(diag.pitchAccuracy * 100);
      popoverHeadMeta =
        diag.meanRelativeTimingMs !== null && Math.abs(diag.meanRelativeTimingMs) >= 20
          ? `音准 ${accPct}% · ${formatHeatmapSignedMs(diag.meanRelativeTimingMs)}`
          : `音准 ${accPct}% · 强度 ${diag.issueSeverity}`;
      popoverTags = diag.issueTags;
      popoverIssues = diag.noteIssues.slice(0, 4).map(formatPopoverNoteIssue);
    }
  }

  return (
    <div className="score-pane">
      {/* Unified top score toolbar: multi-part track pills (left) + status badges & layout/zoom (right) */}
      <div className="score-floating-bar">
        {tracks.length > 1 && (
          <div
            className="score-track-pills"
            role="toolbar"
            aria-label="多声部视图与发声切换"
          >
            <button
              type="button"
              className={`track-view-chip ${scoreViewMode === 'all' ? 'is-active' : ''}`}
              onClick={() => onScoreViewModeChange('all')}
              title="同时查看全部声部总谱"
            >
              <Layers size={12} />
              <span>总谱</span>
            </button>
            {tracks.map((t) => {
              const mix = getEffectiveTrackMix(trackMixes, t.index);
              const isAllMuted = mix.muted || (t.isTwoHandPiano && mix.muteRh && mix.muteLh);
              const isPartialMuted = !isAllMuted && t.isTwoHandPiano && (mix.muteRh || mix.muteLh);
              const isViewing = scoreViewMode === t.index;
              const isFocusedInAll = scoreViewMode === 'all' && activeTrackIndex === t.index;
              return (
                <div
                  key={t.index}
                  className={`track-pill ${isViewing ? 'is-viewing' : ''} ${
                    isFocusedInAll ? 'is-focused' : ''
                  } ${isAllMuted ? 'is-muted' : ''}`}
                >
                  <button
                    type="button"
                    className="track-pill-main"
                    onClick={() => onScoreViewModeChange(t.index)}
                    title={`只看「${t.name}」分谱，并设为键盘/等待模式焦点`}
                  >
                    {isFocusedInAll && <i className="track-focus-dot" aria-hidden="true" />}
                    <span className="track-pill-name">{t.name}</span>
                    {isPartialMuted && (
                      <span className="track-pill-sub">{mix.muteRh ? '播左' : '播右'}</span>
                    )}
                  </button>
                  <button
                    type="button"
                    className={`track-pill-mute ${isAllMuted ? 'is-muted' : ''}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleTrackMute(t.index);
                    }}
                    aria-pressed={!isAllMuted}
                    title={isAllMuted ? `开启「${t.name}」发声` : `静音「${t.name}」`}
                    aria-label={isAllMuted ? `开启 ${t.name} 发声` : `静音 ${t.name}`}
                  >
                    {isAllMuted ? <VolumeX size={13} /> : <Volume2 size={13} />}
                  </button>
                </div>
              );
            })}
          </div>
        )}

        <div className="score-floating-right">
          {sfLoading && <span className="score-badge loading">音源加载中…</span>}
          {renderError && (
            <span className="score-badge warn" title={renderError}>
              渲染异常: {renderError.slice(0, 48)}
            </span>
          )}
          {hasSyntaxError && (
            <span className="score-badge warn" title="语法暂有错误，当前保留上一版可用五线谱">
              语法错误 · 保留上次谱面
            </span>
          )}
          {loopRange && (
            <span className="score-badge loop">
              循环 {loopRange.startBar + 1}–{loopRange.endBar + 1} 小节
            </span>
          )}
          {midiOutActiveLabel && (
            <span className="score-badge midi" title={`正在由外接 MIDI 设备发声：${midiOutActiveLabel}`}>
              MIDI · {midiOutActiveLabel}
            </span>
          )}
          {waitModeBadge && (
            <span
              className={`score-badge wait ${waitWaiting ? 'is-waiting' : ''} ${waitHasWrong ? 'is-error' : ''}`}
              title="互动等待模式已开启"
            >
              {waitModeBadge}
            </span>
          )}
          <div className="score-mini-group">
            {hasStringedTrack && (
              <button
                type="button"
                className={`mini-icon-btn ${tabDisplayMode !== 'score-tab' ? 'is-tab-custom' : ''}`}
                onClick={() => onTabDisplayModeChange(NEXT_TAB_DISPLAY_MODE[tabDisplayMode])}
                title="切换吉他/贝斯谱面显示：五线+六线 / 仅六线 / 仅五线"
                aria-label="切换六线谱显示模式"
              >
                <span>{TAB_DISPLAY_LABELS[tabDisplayMode]}</span>
              </button>
            )}
            <button
              type="button"
              className="mini-icon-btn"
              onClick={() => onLayoutModeChange(layoutMode === 'page' ? 'horizontal' : 'page')}
              title={layoutMode === 'page' ? '切换单行横向滚动' : '切换竖向多行排版'}
              aria-label="切换五线谱排版模式"
            >
              {layoutMode === 'page' ? <LayoutList size={14} /> : <Columns2 size={14} />}
              <span>{layoutMode === 'page' ? '多行' : '横向'}</span>
            </button>
            {!isEditMode && (
              <>
                <button
                  type="button"
                  className="mini-icon-btn"
                  onClick={() => adjustScale(-0.1)}
                  title="缩小五线谱"
                  aria-label="缩小五线谱"
                >
                  <Minus size={14} />
                </button>
                <span className="scale-readout">{Math.round(scoreScale * 100)}%</span>
                <button
                  type="button"
                  className="mini-icon-btn"
                  onClick={() => adjustScale(0.1)}
                  title="放大五线谱"
                  aria-label="放大五线谱"
                >
                  <Plus size={14} />
                </button>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Phase 2A Floating Score Heatmap Mode Bar */}
      {heatmapTake && !effectiveHeatmapMuted && onHeatmapModeChange && (
        <div className="hm-toolbar-bar" role="toolbar" aria-label="五线谱热力图模式">
          <button
            type="button"
            className={`hm-mode-btn ${heatmapMode === 'off' ? 'is-active' : ''}`}
            aria-pressed={heatmapMode === 'off'}
            onClick={() => onHeatmapModeChange('off')}
          >
            关闭
          </button>
          <button
            type="button"
            className={`hm-mode-btn ${heatmapMode === 'single' ? 'is-active' : ''}`}
            aria-pressed={heatmapMode === 'single'}
            disabled={!heatmapAnalysis}
            title={
              heatmapAnalysis
                ? '在五线谱上标注本遍录音的小节热力与异常音符'
                : '暂无本遍录音分析数据'
            }
            onClick={() => onHeatmapModeChange('single')}
          >
            本遍热力
          </button>
          <button
            type="button"
            className={`hm-mode-btn is-stubborn ${heatmapMode === 'stubborn' ? 'is-active' : ''}`}
            aria-pressed={heatmapMode === 'stubborn'}
            disabled={!canShowStubborn}
            title={
              canShowStubborn && heatmapStubborn
                ? `聚合近 ${heatmapStubborn.takeCount} 遍同段录音，仅突出每遍反复出错的顽固音符`
                : '同一段落至少录制 2 遍后可开启顽固错音热力图'
            }
            onClick={() => onHeatmapModeChange('stubborn')}
          >
            <span>顽固热力</span>
            {canShowStubborn && stubbornNoteCount > 0 && (
              <span
                style={{
                  fontSize: '10px',
                  lineHeight: 1.35,
                  padding: '0 4px',
                  borderRadius: '99px',
                  background: 'color-mix(in srgb, currentColor 16%, transparent)',
                }}
              >
                {stubbornNoteCount}
              </span>
            )}
          </button>

          {activeHeatmapGeom?.staleScoreWarning && (
            <span
              className="hm-warn-chip"
              title="录音后曲谱已有改动，为避免错位已隐藏单音标记，仅保留小节参考"
            >
              <AlertTriangle size={12} />
              <span>谱面已改动，仅显示小节参考</span>
            </span>
          )}

          {activeHeatmapGeom?.trackHiddenWarning && (
            <span className="hm-warn-chip">
              <AlertTriangle size={12} />
              <span>当前视图未显示录制声部</span>
              <button
                type="button"
                className="hm-pop-btn"
                onClick={() => {
                  const hasRecordedTrack = tracks.some((t) => t.index === heatmapTake.trackIndex);
                  onScoreViewModeChange(hasRecordedTrack ? heatmapTake.trackIndex : 'all');
                }}
              >
                切回声部
              </button>
            </span>
          )}
        </div>
      )}

      {/* iOS silent switch reminder */}
      {showIosTip && !iosMuteHintDismissed && (
        <div className="ios-hint-banner">
          <Volume2 size={14} />
          <span>iOS 设备请关闭侧面静音拨片，即可听到钢琴音源</span>
          <button
            type="button"
            className="icon-btn-xs"
            onClick={() => {
              setShowIosTip(false);
              onDismissIosMuteHint();
            }}
            aria-label="关闭提示"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* Transient volume OSD toast when adjusting volume via Up/Down keys */}
      {volumeToast !== null && (
        <div className="volume-osd" role="status" aria-live="polite">
          {volumeToast <= 0.001 ? <VolumeX size={15} /> : <Volume2 size={15} />}
          <span>音量 {Math.round(volumeToast * 100)}%</span>
        </div>
      )}

      {/* Floating 1-bar Count-in visual beat indicator */}
      {(externalCountInBeat ?? countInBeat) !== null && (
        <div className="countin-osd" role="status" aria-live="assertive">
          <span className="countin-osd-label">预备拍</span>
          <span className="countin-osd-beat">{externalCountInBeat ?? countInBeat}</span>
        </div>
      )}

      {/* Scrollable AlphaTab viewport */}
      <div
        ref={scrollRef}
        className={`score-scroll ${layoutMode === 'horizontal' ? 'is-horizontal' : 'is-page'}`}
      >
        <div className="score-stage">
          <div ref={hostRef} className="alphatab-host" />

          {/* Phase 2A Layer 1: Pure SVG score heatmap (bar fills, 3px strips, abnormal note rings) */}
          {activeHeatmapGeom &&
            activeHeatmapGeom.surfaceWidth > 0 &&
            activeHeatmapGeom.surfaceHeight > 0 && (
              <svg
                className={`score-heatmap-svg ${effectiveHeatmapMuted ? 'is-muted' : ''} ${
                  heatmapLayoutDirty ? 'is-dirty' : ''
                }`}
                width={activeHeatmapGeom.surfaceWidth}
                height={activeHeatmapGeom.surfaceHeight}
                viewBox={`0 0 ${activeHeatmapGeom.surfaceWidth} ${activeHeatmapGeom.surfaceHeight}`}
                overflow="visible"
                style={{
                  width: activeHeatmapGeom.surfaceWidth,
                  height: activeHeatmapGeom.surfaceHeight,
                  pointerEvents: 'none',
                }}
                aria-hidden="true"
              >
                {activeHeatmapGeom.bars.map((bar) => {
                  // In stubborn mode, skip clean bars so only stubborn/weak bars stand out
                  if (
                    activeHeatmapGeom.mode === 'stubborn' &&
                    bar.badgeText === null &&
                    (bar.stubbornBar?.stubbornCount ?? 0) === 0
                  ) {
                    return null;
                  }
                  const toneCls = getBarSvgToneClass(bar, activeHeatmapGeom.mode);
                  const rectW = Math.max(1, bar.w);
                  const rectH = Math.max(1, bar.h);
                  return (
                    <g key={`hm-bar-${bar.barIndex}`}>
                      <rect
                        className={`hm-bar-fill ${toneCls}`}
                        x={bar.x}
                        y={bar.y}
                        width={rectW}
                        height={rectH}
                        rx={4}
                      />
                      <rect
                        className={`hm-bar-strip ${toneCls}`}
                        x={bar.x}
                        y={bar.y}
                        width={rectW}
                        height={3}
                        rx={1.5}
                      />
                    </g>
                  );
                })}

                {activeHeatmapGeom.notes.map((note) => {
                  const kindCls = `is-${note.kind}`;
                  const slashDx = note.rx * 0.68;
                  const slashDy = note.ry * 0.68;
                  return (
                    <g key={note.id}>
                      <title>{note.tooltip}</title>
                      <ellipse
                        className={`hm-note-ring ${kindCls}`}
                        cx={note.cx}
                        cy={note.cy}
                        rx={note.rx}
                        ry={note.ry}
                      />
                      {note.kind === 'missed' && (
                        <line
                          className="hm-missed-slash"
                          x1={note.cx - slashDx}
                          y1={note.cy + slashDy}
                          x2={note.cx + slashDx}
                          y2={note.cy - slashDy}
                        />
                      )}
                      {note.kind === 'rush' && (
                        <path
                          className="hm-timing-arrow is-rush"
                          d={`M ${note.cx - note.rx - 5.5} ${note.cy} L ${note.cx - note.rx - 1.5} ${note.cy - 3} L ${note.cx - note.rx - 1.5} ${note.cy + 3} Z`}
                        />
                      )}
                      {note.kind === 'drag' && (
                        <path
                          className="hm-timing-arrow is-drag"
                          d={`M ${note.cx + note.rx + 5.5} ${note.cy} L ${note.cx + note.rx + 1.5} ${note.cy - 3} L ${note.cx + note.rx + 1.5} ${note.cy + 3} Z`}
                        />
                      )}
                      {note.kind === 'stubborn' && (
                        <ellipse
                          className="hm-note-ring is-stubborn"
                          cx={note.cx}
                          cy={note.cy}
                          rx={note.rx + 3.5}
                          ry={note.ry + 3.5}
                          style={{
                            fill: 'none',
                            strokeDasharray: '3 2.5',
                            strokeWidth: 1.4,
                            opacity: 0.85,
                          }}
                        />
                      )}
                    </g>
                  );
                })}
              </svg>
            )}

          <div className="score-overlay" aria-hidden="true">
            {highlightBoxes.map((b) => {
              const isActiveTrackBox = b.trackIndex === activeTrackIndex;
              const handWaitStatus: WaitHandVisualState =
                waitSessionActive && isActiveTrackBox && (b.kind === 'rh' || b.kind === 'lh')
                  ? b.kind === 'lh'
                    ? waitLhStatus
                    : waitRhStatus
                  : 'none';
              const isTargetBox = waitSessionActive ? handWaitStatus !== 'none' : b.isPrimary;
              const waitCls =
                handWaitStatus === 'error'
                  ? 'is-wait-error'
                  : handWaitStatus === 'done'
                    ? 'is-wait-done'
                    : handWaitStatus === 'waiting'
                      ? 'is-wait-waiting'
                      : '';
              return (
                <div
                  key={b.id}
                  className={`score-hl score-hl-${b.kind} ${
                    isTargetBox ? 'is-primary' : 'is-companion'
                  } ${!isActiveTrackBox ? 'is-other-track' : ''} ${waitCls}`}
                  style={{
                    transform: `translate3d(${b.x}px, ${b.y}px, 0)`,
                    width: `${b.w}px`,
                    height: `${b.h}px`,
                  }}
                />
              );
            })}
          </div>

          {/* Phase 2A Layer 2: Clickable top-right problem bar badges */}
          {activeHeatmapGeom && badgeBars.length > 0 && (
            <div
              className={`score-heatmap-badges ${
                effectiveHeatmapMuted || heatmapLayoutDirty ? 'is-muted' : ''
              }`}
              style={{
                width: activeHeatmapGeom.surfaceWidth,
                height: activeHeatmapGeom.surfaceHeight,
              }}
            >
              {badgeBars.map((bar) => {
                const badgeCls = getBarBadgeToneClass(bar, activeHeatmapGeom.mode);
                const isSelected = inspectedBarIndex === bar.barIndex;
                const estBadgeW = Math.min(
                  84,
                  Math.max(44, (bar.badgeText?.length ?? 2) * 10 + 16),
                );
                const badgeLeft = Math.max(
                  2,
                  Math.min(
                    Math.max(bar.x + 2, bar.x + bar.w - estBadgeW),
                    Math.max(2, activeHeatmapGeom.surfaceWidth - estBadgeW - 4),
                  ),
                );
                const badgeTop = Math.max(2, bar.y - 20);
                return (
                  <button
                    key={`hm-badge-${bar.barIndex}`}
                    type="button"
                    className={`hm-bar-badge ${badgeCls} ${isSelected ? 'is-selected' : ''}`}
                    style={{ left: badgeLeft, top: badgeTop }}
                    tabIndex={effectiveHeatmapMuted || heatmapLayoutDirty ? -1 : 0}
                    aria-expanded={isSelected}
                    title={`M${bar.barIndex + 1}：${bar.badgeText}（点击查看详情与试听）`}
                    onPointerDown={(e) => {
                      e.stopPropagation();
                    }}
                    onMouseDown={(e) => {
                      e.stopPropagation();
                    }}
                    onTouchStart={(e) => {
                      e.stopPropagation();
                    }}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (effectiveHeatmapMuted || heatmapLayoutDirty) return;
                      setInspectedBarIndex((prev) => (prev === bar.barIndex ? null : bar.barIndex));
                    }}
                  >
                    {bar.badgeText}
                  </button>
                );
              })}
            </div>
          )}

          {/* Phase 2A Measure inspection popover */}
          {inspectedBar && popoverStyle && (
            <div
              ref={popoverRef}
              className="hm-bar-popover"
              role="dialog"
              aria-label={`第 ${inspectedBar.barIndex + 1} 小节练习诊断`}
              style={{ left: popoverStyle.left, top: popoverStyle.top }}
              onPointerDown={(e) => {
                e.stopPropagation();
              }}
              onMouseDown={(e) => {
                e.stopPropagation();
              }}
              onTouchStart={(e) => {
                e.stopPropagation();
              }}
              onClick={(e) => {
                e.stopPropagation();
              }}
            >
              <div className="hm-pop-head">
                <span>
                  <strong>M{inspectedBar.barIndex + 1}</strong>
                  {popoverHeadMeta ? ` · ${popoverHeadMeta}` : ''}
                </span>
                <button
                  type="button"
                  className="icon-btn-xs"
                  onClick={() => setInspectedBarIndex(null)}
                  aria-label="关闭小节详情"
                >
                  <X size={13} />
                </button>
              </div>

              {popoverTags.length > 0 && (
                <div className="hm-pop-tags">
                  {popoverTags.slice(0, 5).map((tag) => {
                    const tagTone = tag.includes('顽固')
                      ? 'is-stubborn'
                      : tag.includes('已攻克')
                        ? 'is-ok'
                        : /抢拍|拖拍|踏板|偏重|不齐|时值|轻/.test(tag)
                          ? 'is-warn'
                          : '';
                    return (
                      <span key={tag} className={`hm-pop-tag ${tagTone}`}>
                        {tag}
                      </span>
                    );
                  })}
                </div>
              )}

              {popoverIssues.length > 0 && (
                <div className="hm-pop-issues">
                  {popoverIssues.map((line, idx) => (
                    <div key={`${inspectedBar.barIndex}-issue-${idx}`} className="hm-pop-issue-item">
                      {line}
                    </div>
                  ))}
                </div>
              )}

              <div className="hm-pop-actions">
                <button
                  type="button"
                  className="hm-pop-btn"
                  disabled={!onAuditionBarOriginal}
                  onClick={() => onAuditionBarOriginal?.(inspectedBar.barIndex)}
                >
                  <Volume2 size={12} />
                  <span>听原谱</span>
                </button>
                <button
                  type="button"
                  className="hm-pop-btn"
                  disabled={!onAuditionBarRecorded}
                  onClick={() => onAuditionBarRecorded?.(inspectedBar.barIndex)}
                >
                  <Play size={12} />
                  <span>听我弹的</span>
                </button>
                <button
                  type="button"
                  className="hm-pop-btn is-primary"
                  disabled={!onLoopBarRangeFromHeatmap}
                  onClick={() => {
                    onLoopBarRangeFromHeatmap?.({
                      startBar: inspectedBar.barIndex,
                      endBar: inspectedBar.barIndex,
                    });
                    setInspectedBarIndex(null);
                  }}
                >
                  <Repeat size={12} />
                  <span>设循环</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
});
