import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import * as alphaTab from '@coderline/alphatab';
import { Columns2, LayoutList, Minus, Plus, Volume2, VolumeX, X } from 'lucide-react';
import type {
  ActiveSelection,
  LoopRange,
  ScoreLayoutMode,
  SyncIndex,
  ThemeMode,
} from '../types';
import { beatKeyFromModel, noteKeyFromModel } from '../engine/alphatexSync';
import {
  applyHandMuteState,
  auditionMidiNotes,
  auditionPianoPhrase,
  patchMidiFileForDualHand,
  unlockAudioOutput,
} from '../engine/handAudio';
import { prepareSoundFontForAlphaTab } from '../engine/soundfontCompat';

export interface ScorePaneHandle {
  playPause: () => void;
  playFromTick: (tick: number) => void;
  pause: () => void;
  stop: () => void;
  seekToTick: (tick: number) => void;
  auditionPitches: (midiKeys: number[], durationMs?: number) => void;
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
  muteRh: boolean;
  muteLh: boolean;
  loopRange: LoopRange | null;
  isEditMode: boolean;
  hasSyntaxError: boolean;
  iosMuteHintDismissed?: boolean;
  onDismissIosMuteHint: () => void;
  onLayoutModeChange: (mode: ScoreLayoutMode) => void;
  onScoreScaleChange: (scale: number) => void;
  onSelectFromScore: (beatKey: string, noteKey: string | null) => void;
  onDoubleTapFromScore: (beatKey: string, tick: number) => void;
  onPlaybackBeatsChange: (beatKeys: string[]) => void;
  onPlayerStateChange: (playing: boolean) => void;
  onPlayerReadyChange: (ready: boolean) => void;
  onProgressChange: (currentTick: number, endTick: number) => void;
}

interface HighlightBox {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  kind: 'rh' | 'lh' | 'note';
  isPrimary: boolean;
}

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
    muteRh,
    muteLh,
    loopRange,
    isEditMode,
    hasSyntaxError,
    iosMuteHintDismissed,
    onDismissIosMuteHint,
    onLayoutModeChange,
    onScoreScaleChange,
    onSelectFromScore,
    onDoubleTapFromScore,
    onPlaybackBeatsChange,
    onPlayerStateChange,
    onPlayerReadyChange,
    onProgressChange,
  },
  ref,
) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const apiRef = useRef<alphaTab.AlphaTabApi | null>(null);

  const isDualChannelRef = useRef(false);
  const muteStateRef = useRef({ muteRh, muteLh });
  muteStateRef.current = { muteRh, muteLh };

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
  });
  callbacksRef.current = {
    onSelectFromScore,
    onDoubleTapFromScore,
    onPlaybackBeatsChange,
    onPlayerStateChange,
    onPlayerReadyChange,
    onProgressChange,
  };

  const lastNoteDownRef = useRef<{ noteKey: string; beatKey: string; time: number } | null>(null);
  const lastTapRef = useRef<{ beatKey: string; time: number } | null>(null);
  const lastLoadedTexRef = useRef<string>('');
  const isPlayingRef = useRef(false);

  const [sfLoading, setSfLoading] = useState(true);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [renderTick, setRenderTick] = useState(0);
  const [highlightBoxes, setHighlightBoxes] = useState<HighlightBox[]>([]);
  const [showIosTip, setShowIosTip] = useState(false);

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
    settings.notation.elements.set(alphaTab.NotationElement.TrackNames, false);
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
    settings.player.scrollMode = alphaTab.ScrollMode.Continuous;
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

    api.playerReady.on(() => {
      setSfLoading(false);
      api.playbackSpeed = tempoRateRef.current;
      api.masterVolume = masterVolumeRef.current;
      applyHandMuteState(
        api,
        isDualChannelRef.current,
        muteStateRef.current.muteRh,
        muteStateRef.current.muteLh,
      );
      callbacksRef.current.onPlayerReadyChange(true);
    });

    api.soundFontLoaded.on(() => {
      setSfLoading(false);
    });

    api.midiLoad.on((midiFile) => {
      if (api.score) {
        isDualChannelRef.current = patchMidiFileForDualHand(midiFile, api.score, api.settings);
      } else {
        isDualChannelRef.current = false;
      }
    });

    api.midiLoaded.on((args) => {
      api.playbackSpeed = tempoRateRef.current;
      api.masterVolume = masterVolumeRef.current;
      applyHandMuteState(
        api,
        isDualChannelRef.current,
        muteStateRef.current.muteRh,
        muteStateRef.current.muteLh,
      );
      applyLoopToApi(api, loopRangeRef.current, syncIndexRef.current);
      callbacksRef.current.onProgressChange(args.currentTick, args.endTick);
    });

    api.postRenderFinished.on(() => {
      setRenderError(null);
      setRenderTick((t) => t + 1);
    });

    api.playerStateChanged.on((args) => {
      const playing = args.state === alphaTab.synth.PlayerState.Playing;
      isPlayingRef.current = playing;
      callbacksRef.current.onPlayerStateChange(playing);
    });

    api.playerPositionChanged.on((args) => {
      callbacksRef.current.onProgressChange(args.currentTick, args.endTick);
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
      api.tex(validAlphaTex);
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
    api.tex(validAlphaTex);
  }, [validAlphaTex]);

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

  // Live RH / LH channel mute
  useEffect(() => {
    applyHandMuteState(apiRef.current, isDualChannelRef.current, muteRh, muteLh);
  }, [muteRh, muteLh]);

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
      const box: HighlightBox = {
        id: `beat-${bKey}`,
        x: offsetX + minX - 4,
        y: offsetY + minY - 4,
        w: Math.max(22, maxX - minX + 8),
        h: Math.max(26, maxY - minY + 8),
        kind: staffIdx === 1 ? 'lh' : 'rh',
        isPrimary,
      };
      boxes.push(box);
      if (isPrimary || !primaryBounds) {
        primaryBounds = { x: box.x, y: box.y, w: box.w, h: box.h };
      }

      // Specific notehead highlight inside chord
      if (isPrimary && selection.primaryNoteKey && bb.notes) {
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
            isPrimary: true,
          });
        }
      }
    }

    setHighlightBoxes(boxes);

    // Smoothly scroll score into view when driven from text editor or step controls
    if (
      primaryBounds &&
      scrollEl &&
      (selection.source === 'text' || selection.source === 'step')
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
        if (primaryBounds.y < top + pad || primaryBounds.y + primaryBounds.h > bottom - pad) {
          scrollEl.scrollTo({
            top: Math.max(0, primaryBounds.y - scrollEl.clientHeight * 0.35),
            behavior: 'smooth',
          });
        }
      }
    }
  }, [selection, renderTick, layoutMode]);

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
        api.tickPosition = tick;
        api.play();
      },
      pause() {
        apiRef.current?.pause();
      },
      stop() {
        apiRef.current?.stop();
      },
      seekToTick(tick: number) {
        const api = apiRef.current;
        if (!api) return;
        api.tickPosition = tick;
      },
      auditionPitches(midiKeys: number[], durationMs?: number) {
        maybeShowIosHint();
        auditionMidiNotes(apiRef.current, midiKeys, durationMs);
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

  return (
    <div className="score-pane">
      {/* Floating quick controls */}
      <div className="score-floating-bar">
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
        <div className="score-mini-group">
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

      {/* Scrollable AlphaTab viewport */}
      <div
        ref={scrollRef}
        className={`score-scroll ${layoutMode === 'horizontal' ? 'is-horizontal' : 'is-page'}`}
      >
        <div className="score-stage">
          <div ref={hostRef} className="alphatab-host" />
          <div className="score-overlay" aria-hidden="true">
            {highlightBoxes.map((b) => (
              <div
                key={b.id}
                className={`score-hl score-hl-${b.kind} ${b.isPrimary ? 'is-primary' : 'is-companion'}`}
                style={{
                  transform: `translate3d(${b.x}px, ${b.y}px, 0)`,
                  width: `${b.w}px`,
                  height: `${b.h}px`,
                }}
              />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
});
