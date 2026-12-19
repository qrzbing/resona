import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import * as alphaTab from '@coderline/alphatab';
import { Columns2, Layers, LayoutList, Minus, Plus, Volume2, VolumeX, X } from 'lucide-react';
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
import { beatKeyFromModel, noteKeyFromModel } from '../engine/alphatexSync';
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
        </div>
      </div>
    </div>
  );
});
