import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as alphaTab from '@coderline/alphatab';
import {
  Check,
  Link2,
  Loader2,
  Play,
  RotateCcw,
  SkipForward,
  Sparkles,
  Square,
  Target,
  Volume2,
  X,
} from 'lucide-react';
import type {
  ActiveSelection,
  BackupPayload,
  BeatSyncEntry,
  DiagnosticItem,
  EditorMode,
  FollowHandMode,
  GitRemoteEntry,
  GitSourceConfig,
  LocalDirEntry,
  LocalDirSourceConfig,
  LoopRange,
  MidiPrefs,
  ScoreRecord,
  ScoreViewMode,
  SoundFontCatalogItem,
  SoundFontMeta,
  SyncIndex,
  TabDisplayMode,
  TrackMixState,
  UserPrefs,
  WaitHandMode,
} from './types';
import {
  IDLE_RECORDER_SNAPSHOT,
  IDLE_REPLAY_SNAPSHOT,
  computeScoreHash,
  type HeatmapMode,
  type PracticeTake,
  type RecorderLiveSnapshot,
  type RecordingHandTarget,
  type ReplayOutputTarget,
  type ReplaySnapshot,
  type StubbornProgressSummary,
  type TakeAnalysisResult,
  type TakeDiffSummary,
} from './recordingTypes';
import {
  DEFAULT_MIDI_PREFS,
  DEFAULT_PREFS,
  createBackupPayload,
  deleteLocalDirHandle,
  deleteScore,
  deleteSoundFont,
  deleteTake,
  deleteTakesByScore,
  generateGitSourceId,
  generateLocalDirSourceId,
  generateScoreId,
  generateSoundFontId,
  getLocalDirHandle,
  getSoundFontData,
  importBackupPayload,
  initLibrary,
  listGitSources,
  listLocalDirSources,
  listSoundFontMetas,
  listTakesByScore,
  restorePresets,
  saveGitSources,
  saveLocalDirHandle,
  saveLocalDirSources,
  savePrefs,
  saveScore,
  saveSoundFont,
  saveTake,
  updateTake,
} from './data/db';
import {
  BLANK_BAND_TEMPLATE,
  BLANK_DUET_TEMPLATE,
  BLANK_SCORE_TEMPLATE,
  PRESET_SCORES,
} from './data/presets';
import {
  BUILTIN_SOUNDFONT,
  BUILTIN_SOUNDFONT_ID,
  DEFAULT_GM_SOUNDFONT_ID,
  DEFAULT_RECOMMENDED_SOUNDFONT_ID,
  findCatalogItem,
  formatByteSize,
} from './data/soundfontCatalog';
import {
  describeNonPianoTracks,
  findCompanionBeats,
  findSyncAtOffset,
  parseAlphaTexWithSync,
  scoreNeedsFullGm,
} from './engine/alphatexSync';
import {
  extractAlphaTexTitle,
  sanitizeFileName,
  triggerFileDownload,
  type ParsedImportCandidate,
} from './engine/markdownCodec';
import { downloadCatalogSoundFont, inspectSoundFont } from './engine/soundfontCompat';
import {
  DEFAULT_OFFICIAL_GIT_SOURCE_ID,
  createDefaultOfficialGitSource,
  fetchGitRawScore,
  isSameGitRepo,
  syncGitSourceIndex,
} from './engine/gitSource';
import {
  ensureDirectoryPermission,
  pickLocalDirectory,
  queryDirectoryPermission,
  readLocalDirScore,
  scanLocalDirectory,
  writeLocalDirScore,
  type FsDirectoryHandle,
  type FsPermissionState,
} from './engine/localDirSource';
import {
  PERCUSSION_CHANNEL,
  computeChannelVolumes,
  computeMutedChannels,
  computeWaitAccompanimentChannels,
  getEffectiveTrackMix,
  type MidiChannelLayout,
} from './engine/handAudio';
import { LivePianoEngine } from './engine/livePianoAudio';
import { MetronomeClicker } from './engine/metronomeAudio';
import { midiToScientific } from './engine/musicTheory';
import {
  IDLE_WAIT_SNAPSHOT,
  WaitModeController,
  describeWaitModePlan,
  resolveEffectiveWaitHand,
  type WaitModeSnapshot,
} from './engine/waitMode';
import {
  WebMidiController,
  isVirtualLoopbackPort,
  pickPreferredOutputPort,
  type MidiSnapshot,
} from './engine/webMidi';
import {
  PracticeRecorderController,
  RecordingPlaybackController,
  extractClockFromMidiFile,
  tickToRelativeMs,
} from './engine/practiceRecorder';
import {
  aggregateStubbornIssues,
  computeTakeDiff,
  getCachedTakeAnalysis,
  groupComparableTakes,
  suggestWeakestLoopWindow,
} from './engine/takeProgress';
import { buildAiReviewMarkdown, exportTakeToStandardMidi } from './engine/takeExporter';
import {
  decodeScoreShareInput,
  hasShareHash,
  type ShareEncodingMode,
} from './engine/shareLink';
import { TopBar } from './components/TopBar';
import { ScorePane, type ScorePaneHandle, type WaitHandVisualState } from './components/ScorePane';
import { SyncBar } from './components/SyncBar';
import { TextPane } from './components/TextPane';
import {
  PianoKeyboard,
  type ActiveHandBeat,
  type WaitKeyboardFeedback,
} from './components/PianoKeyboard';
import { PracticeBar } from './components/PracticeBar';
import { RecordingDrawer } from './components/RecordingDrawer';
import { LibraryDrawer, type GitSourceDraftInput } from './components/LibraryDrawer';
import { MidiDrawer } from './components/MidiDrawer';
import { NotesDrawer } from './components/NotesDrawer';
import { ShareSheet } from './components/ShareSheet';
import { SoundFontDrawer, type ActiveDownloadState } from './components/SoundFontDrawer';

interface SharedPreviewState {
  score: ScoreRecord;
  mode: ShareEncodingMode;
  presetId?: string;
}

function clearShareHashInUrl(): void {
  if (typeof window === 'undefined') return;
  if (hasShareHash(window.location.hash)) {
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
  }
}

function resolveRecordingHandTarget(
  waitHandMode: WaitHandMode,
  isTwoHandTrack: boolean,
  muteRh: boolean,
  muteLh: boolean,
  trackMuted = false,
): RecordingHandTarget {
  if (!isTwoHandTrack) return 'single';
  if (waitHandMode !== 'auto') return waitHandMode;
  if (trackMuted) return 'both';
  if (muteRh && !muteLh) return 'rh';
  if (muteLh && !muteRh) return 'lh';
  return 'both';
}

function formatRecordingElapsedMs(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

function formatRecordingScope(range: LoopRange | null): string {
  if (!range) return '全曲';
  if (range.startBar === range.endBar) return `M${range.startBar + 1} 循环连录`;
  return `M${range.startBar + 1}–M${range.endBar + 1} 循环连录`;
}

function formatRecordingTargetBadge(
  handTarget: RecordingHandTarget,
  hasAccompaniment: boolean,
  isMultiTrack: boolean,
): string {
  switch (handTarget) {
    case 'rh':
      return hasAccompaniment ? (isMultiTrack ? '右手·含伴奏' : '右手·左手伴奏') : '右手';
    case 'lh':
      return hasAccompaniment ? (isMultiTrack ? '左手·含伴奏' : '左手·右手伴奏') : '左手';
    case 'both':
      return hasAccompaniment ? '双手·合奏伴奏' : '双手';
    case 'single':
      return hasAccompaniment ? '单谱·含伴奏' : '单谱';
  }
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback to execCommand below
    }
  }
  if (typeof document === 'undefined') return false;
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

const EMPTY_SELECTION: ActiveSelection = {
  primaryBeatKey: null,
  primaryNoteKey: null,
  activeBeatKeys: [],
  rhBeat: null,
  lhBeat: null,
  rhBeats: [],
  lhBeats: [],
  primaryBeat: null,
  primaryNote: null,
  source: 'init',
};

function mergeVoiceBeats(primary: BeatSyncEntry | null, companions: BeatSyncEntry[]): BeatSyncEntry[] {
  const byVoice = new Map<number, BeatSyncEntry>();
  for (const b of companions) byVoice.set(b.voiceIndex, b);
  if (primary) byVoice.set(primary.voiceIndex, primary);
  return Array.from(byVoice.values()).sort((a, b) => a.voiceIndex - b.voiceIndex);
}

function pickRepresentativeBeat(beats: BeatSyncEntry[]): BeatSyncEntry | null {
  if (beats.length === 0) return null;
  return beats.find((b) => !b.isRest && b.notes.length > 0) ?? beats[0];
}

function buildSelectionFromBeat(
  index: SyncIndex,
  beat: BeatSyncEntry,
  noteKey: string | null,
  source: ActiveSelection['source'],
): ActiveSelection {
  const primaryNote =
    (noteKey ? index.noteByKey.get(noteKey) : null) ?? beat.notes[0] ?? null;

  const trackInfo = index.tracks[beat.trackIndex];
  const trackIsTwoHand = Boolean(trackInfo?.isTwoHandPiano);

  let rhBeats: BeatSyncEntry[] = [];
  let lhBeats: BeatSyncEntry[] = [];
  let rhBeat: BeatSyncEntry | null = null;
  let lhBeat: BeatSyncEntry | null = null;

  if (trackIsTwoHand) {
    const rhComp = findCompanionBeats(index, beat.barIndex, 0, beat.tickInBar, beat.trackIndex);
    const lhComp = findCompanionBeats(index, beat.barIndex, 1, beat.tickInBar, beat.trackIndex);
    if (beat.staffIndex === 0) {
      rhBeats = mergeVoiceBeats(beat, rhComp);
      lhBeats = lhComp;
      rhBeat = beat;
      lhBeat = pickRepresentativeBeat(lhBeats);
    } else if (beat.staffIndex === 1) {
      lhBeats = mergeVoiceBeats(beat, lhComp);
      rhBeats = rhComp;
      lhBeat = beat;
      rhBeat = pickRepresentativeBeat(rhBeats);
    } else {
      rhBeats = [beat];
      rhBeat = beat;
    }
  } else {
    rhBeats = mergeVoiceBeats(
      beat,
      findCompanionBeats(index, beat.barIndex, beat.staffIndex, beat.tickInBar, beat.trackIndex),
    );
    rhBeat = beat;
  }

  const keySet = new Set<string>();
  for (const b of rhBeats) keySet.add(b.key);
  for (const b of lhBeats) keySet.add(b.key);
  keySet.add(beat.key);

  // In multi-track scores, also collect simultaneous companion beats on other tracks for full-score cursor alignment
  if (index.trackCount > 1) {
    for (const other of index.tracks) {
      if (other.index === beat.trackIndex) continue;
      for (let si = 0; si < other.staffCount; si++) {
        const comps = findCompanionBeats(index, beat.barIndex, si, beat.tickInBar, other.index);
        for (const cb of comps) keySet.add(cb.key);
      }
    }
  }

  return {
    primaryBeatKey: beat.key,
    primaryNoteKey: primaryNote?.key ?? null,
    activeBeatKeys: Array.from(keySet),
    rhBeat,
    lhBeat,
    rhBeats,
    lhBeats,
    primaryBeat: beat,
    primaryNote,
    source,
  };
}

export function App() {
  const [scores, setScores] = useState<ScoreRecord[]>(PRESET_SCORES);
  const scoresRef = useRef<ScoreRecord[]>(scores);
  scoresRef.current = scores;
  const [gitSources, setGitSources] = useState<GitSourceConfig[]>([]);
  const gitSourcesRef = useRef<GitSourceConfig[]>(gitSources);
  gitSourcesRef.current = gitSources;
  const [gitSyncingSourceId, setGitSyncingSourceId] = useState<string | null>(null);
  const [gitOpeningKey, setGitOpeningKey] = useState<string | null>(null);
  const [gitBatchCache, setGitBatchCache] = useState<{
    sourceId: string;
    done: number;
    total: number;
  } | null>(null);
  const gitBatchAbortRef = useRef<AbortController | null>(null);
  const [localDirSources, setLocalDirSources] = useState<LocalDirSourceConfig[]>([]);
  const localDirSourcesRef = useRef<LocalDirSourceConfig[]>(localDirSources);
  localDirSourcesRef.current = localDirSources;
  const [localDirPermissions, setLocalDirPermissions] = useState<
    Record<string, { read: FsPermissionState; write: FsPermissionState }>
  >({});
  const [localDirScanningId, setLocalDirScanningId] = useState<string | null>(null);
  const [localDirOpeningKey, setLocalDirOpeningKey] = useState<string | null>(null);
  const [localDirWritingId, setLocalDirWritingId] = useState<string | null>(null);
  const [prefs, setPrefs] = useState<UserPrefs>(DEFAULT_PREFS);

  const initialAlphaTex = PRESET_SCORES[0]?.alphaTex ?? BLANK_SCORE_TEMPLATE;

  const initialParsed = useMemo(() => {
    try {
      return parseAlphaTexWithSync(initialAlphaTex);
    } catch (err) {
      console.error('[App] Initial parse failed:', err);
      return { score: null, syncIndex: null, diagnostics: [], hasErrors: true };
    }
  }, [initialAlphaTex]);

  const [draftAlphaTex, setDraftAlphaTex] = useState<string>(initialAlphaTex);
  const [validAlphaTex, setValidAlphaTex] = useState<string>(initialAlphaTex);
  const [syncIndex, setSyncIndex] = useState<SyncIndex | null>(initialParsed.syncIndex);
  const [diagnostics, setDiagnostics] = useState<DiagnosticItem[]>(initialParsed.diagnostics);
  const [hasSyntaxError, setHasSyntaxError] = useState(initialParsed.hasErrors);

  const [editorMode, setEditorMode] = useState<EditorMode>('read');
  const [selection, setSelection] = useState<ActiveSelection>(() => {
    const firstBeat = initialParsed.syncIndex?.timeline[0]?.beats[0];
    return initialParsed.syncIndex && firstBeat
      ? buildSelectionFromBeat(initialParsed.syncIndex, firstBeat, null, 'init')
      : EMPTY_SELECTION;
  });
  const [isPlaying, setIsPlaying] = useState(false);
  const [playerReady, setPlayerReady] = useState(false);
  const [scoreViewMode, setScoreViewMode] = useState<ScoreViewMode>('all');
  const [tabDisplayMode, setTabDisplayMode] = useState<TabDisplayMode>('score-tab');
  const [activeTrackIndex, setActiveTrackIndex] = useState<number>(0);
  const [trackMixes, setTrackMixes] = useState<Record<number, TrackMixState>>({});
  const [gmHintDismissed, setGmHintDismissed] = useState(false);
  const [loopRange, setLoopRange] = useState<LoopRange | null>(null);
  const [progress, setProgress] = useState({ current: 0, end: 1 });

  const [libraryOpen, setLibraryOpen] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const [soundFontOpen, setSoundFontOpen] = useState(false);
  const [midiOpen, setMidiOpen] = useState(false);
  const [recordingDrawerOpen, setRecordingDrawerOpen] = useState(false);
  const [shareTarget, setShareTarget] = useState<ScoreRecord | null>(null);
  const [takes, setTakes] = useState<PracticeTake[]>([]);
  const takesRef = useRef<PracticeTake[]>(takes);
  takesRef.current = takes;
  const [selectedTakeId, setSelectedTakeId] = useState<string | null>(null);
  const [compareBaseTakeId, setCompareBaseTakeId] = useState<string | null>(null);
  const [heatmapMode, setHeatmapMode] = useState<HeatmapMode>('single');
  const [recorderState, setRecorderState] = useState<RecorderLiveSnapshot>(IDLE_RECORDER_SNAPSHOT);
  const [replayState, setReplayState] = useState<ReplaySnapshot>(IDLE_REPLAY_SNAPSHOT);
  const replayStateRef = useRef<ReplaySnapshot>(replayState);
  replayStateRef.current = replayState;
  const origAuditionTimersRef = useRef<number[]>([]);
  const origAuditionPitchCountsRef = useRef<Map<number, number>>(new Map());
  const origAuditionUsedMidiRef = useRef(false);
  const pitchAuditionRef = useRef<{ midi: number; timer: number } | null>(null);
  const tempoRateRef = useRef(prefs.tempoRate);
  tempoRateRef.current = prefs.tempoRate;
  const [midiFileVersion, setMidiFileVersion] = useState(0);
  const [recordingToast, setRecordingToast] = useState<
    null | { kind: 'info' | 'saved' | 'warn'; text: string }
  >(null);
  const recordingToastTimerRef = useRef<number | null>(null);
  const recorderCtrlRef = useRef<PracticeRecorderController | null>(null);
  const replayCtrlRef = useRef<RecordingPlaybackController | null>(null);
  const suppressAutoOpenDrawerRef = useRef(false);
  const lastReplayBeatKeyRef = useRef<string | null>(null);
  const [midiChannelLayout, setMidiChannelLayout] = useState<MidiChannelLayout | null>(null);
  const midiChannelLayoutRef = useRef<MidiChannelLayout | null>(midiChannelLayout);
  midiChannelLayoutRef.current = midiChannelLayout;
  const [midiInputNotes, setMidiInputNotes] = useState<number[]>([]);
  const [midiInputSustain, setMidiInputSustain] = useState(false);
  const midiInputSetRef = useRef<Set<number>>(new Set());
  const midiCtrlRef = useRef<WebMidiController | null>(null);
  if (!midiCtrlRef.current) {
    midiCtrlRef.current = new WebMidiController();
  }
  const [midiSnapshot, setMidiSnapshot] = useState<MidiSnapshot>(() =>
    midiCtrlRef.current!.getSnapshot(),
  );
  const metronomeRef = useRef<MetronomeClicker | null>(null);
  if (!metronomeRef.current) {
    metronomeRef.current = new MetronomeClicker();
  }
  const [waitState, setWaitState] = useState<WaitModeSnapshot>(IDLE_WAIT_SNAPSHOT);
  const waitStateRef = useRef<WaitModeSnapshot>(waitState);
  waitStateRef.current = waitState;
  const loadedMidiFileRef = useRef<alphaTab.midi.MidiFile | null>(null);
  const waitAccLiveByChPitchRef = useRef<Map<string, number>>(new Map());
  const waitAccLivePitchCountRef = useRef<Map<number, number>>(new Map());
  const waitCtrlRef = useRef<WaitModeController | null>(null);
  const selectionRef = useRef<ActiveSelection>(selection);
  selectionRef.current = selection;
  const syncIndexRef = useRef<SyncIndex | null>(syncIndex);
  syncIndexRef.current = syncIndex;
  const autoMidiReconnectRef = useRef(false);
  const [sharedPreview, setSharedPreview] = useState<SharedPreviewState | null>(null);
  const [shareBannerNotice, setShareBannerNotice] = useState<
    null | { kind: 'saved' | 'error'; text: string }
  >(null);
  const shareNoticeTimerRef = useRef<number | null>(null);
  const sharedPreviewRef = useRef<SharedPreviewState | null>(null);
  sharedPreviewRef.current = sharedPreview;
  const pendingShareHashRef = useRef<boolean>(
    typeof window !== 'undefined' && hasShareHash(window.location.hash),
  );
  const [prefsLoaded, setPrefsLoaded] = useState(false);
  const [soundFontMetas, setSoundFontMetas] = useState<SoundFontMeta[]>([]);
  const [switchingSfId, setSwitchingSfId] = useState<string | null>(null);
  const [activeSfDownload, setActiveSfDownload] = useState<ActiveDownloadState | null>(null);
  const [sfStatusMsg, setSfStatusMsg] = useState<string | null>(null);
  const [sfErrorMsg, setSfErrorMsg] = useState<string | null>(null);
  const [sfBanner, setSfBanner] = useState<
    | null
    | { kind: 'save-data' }
    | { kind: 'downloading'; name: string; loaded: number; total: number }
    | { kind: 'ready-while-playing'; id: string; name: string }
    | { kind: 'switched'; name: string }
    | { kind: 'failed' }
  >(null);
  const sfDownloadAbortRef = useRef<AbortController | null>(null);
  const appliedSfIdRef = useRef<string>(BUILTIN_SOUNDFONT_ID);
  const autoSfTriggeredRef = useRef(false);
  const isAutoDownloadRef = useRef(false);
  const sfBannerTimerRef = useRef<number | null>(null);
  const isPlayingRef = useRef(false);
  isPlayingRef.current = isPlaying;
  const [viewportHeight, setViewportHeight] = useState<number | null>(null);
  const [volumeToast, setVolumeToast] = useState<number | null>(null);
  const volumeToastTimerRef = useRef<number | null>(null);

  const scoreRef = useRef<ScorePaneHandle | null>(null);
  const livePianoRef = useRef<LivePianoEngine | null>(null);
  const workspaceRef = useRef<HTMLDivElement | null>(null);
  const activeScoreRef = useRef<ScoreRecord | null>(null);

  const activeScore = useMemo(
    () => scores.find((s) => s.id === prefs.activeScoreId) ?? scores[0] ?? null,
    [scores, prefs.activeScoreId],
  );
  activeScoreRef.current = activeScore;

  const displayedScore = sharedPreview?.score ?? activeScore;
  const recordingScoreId = displayedScore?.id ?? null;
  const recordingScoreIdRef = useRef<string | null>(recordingScoreId);
  recordingScoreIdRef.current = recordingScoreId;
  const currentScoreHash = useMemo(() => computeScoreHash(validAlphaTex), [validAlphaTex]);
  const selectedTake = useMemo(
    () => takes.find((t) => t.id === selectedTakeId) ?? takes[0] ?? null,
    [takes, selectedTakeId],
  );
  const selectedTakeRef = useRef<PracticeTake | null>(selectedTake);
  selectedTakeRef.current = selectedTake;
  const selectedAnalysis = useMemo<TakeAnalysisResult | null>(() => {
    if (!selectedTake || !syncIndex) return null;
    try {
      return getCachedTakeAnalysis(selectedTake, syncIndex);
    } catch (err) {
      console.warn('[App] getCachedTakeAnalysis failed:', err);
      return null;
    }
  }, [selectedTake, syncIndex]);
  const comparableTakes = useMemo<PracticeTake[]>(() => {
    if (!selectedTake) return [];
    return groupComparableTakes(takes, selectedTake);
  }, [takes, selectedTake]);
  const effectiveCompareBaseTakeId = useMemo<string | null>(() => {
    if (!selectedTake || comparableTakes.length < 2) return null;
    if (
      compareBaseTakeId &&
      compareBaseTakeId !== selectedTake.id &&
      comparableTakes.some((t) => t.id === compareBaseTakeId)
    ) {
      return compareBaseTakeId;
    }
    return comparableTakes[0].id !== selectedTake.id
      ? comparableTakes[0].id
      : comparableTakes[comparableTakes.length - 1].id;
  }, [comparableTakes, selectedTake, compareBaseTakeId]);
  useEffect(() => {
    if (compareBaseTakeId !== effectiveCompareBaseTakeId) {
      setCompareBaseTakeId(effectiveCompareBaseTakeId);
    }
  }, [compareBaseTakeId, effectiveCompareBaseTakeId]);
  const activeDiff = useMemo<TakeDiffSummary | null>(() => {
    if (!selectedTake || !selectedAnalysis || !syncIndex || !effectiveCompareBaseTakeId) {
      return null;
    }
    const baseTake = comparableTakes.find((t) => t.id === effectiveCompareBaseTakeId);
    if (!baseTake || baseTake.id === selectedTake.id) return null;
    try {
      const baseAnalysis = getCachedTakeAnalysis(baseTake, syncIndex);
      return computeTakeDiff(baseTake, baseAnalysis, selectedTake, selectedAnalysis);
    } catch (err) {
      console.warn('[App] computeTakeDiff failed:', err);
      return null;
    }
  }, [comparableTakes, effectiveCompareBaseTakeId, selectedTake, selectedAnalysis, syncIndex]);
  const stubbornSummary = useMemo<StubbornProgressSummary | null>(() => {
    if (!selectedTake || !syncIndex) return null;
    try {
      return aggregateStubbornIssues(takes, selectedTake, syncIndex);
    } catch (err) {
      console.warn('[App] aggregateStubbornIssues failed:', err);
      return null;
    }
  }, [takes, selectedTake, syncIndex]);
  const suggestedLoop = useMemo<LoopRange | null>(() => {
    if (stubbornSummary && stubbornSummary.takeCount >= 2 && stubbornSummary.suggestedLoop) {
      return stubbornSummary.suggestedLoop;
    }
    if (selectedAnalysis) {
      return suggestWeakestLoopWindow(
        selectedAnalysis.measures.map((m) => ({
          barIndex: m.barIndex,
          severity: m.issueSeverity,
        })),
      );
    }
    return null;
  }, [stubbornSummary, selectedAnalysis]);

  const matchingLocalScore = useMemo(() => {
    if (!sharedPreview) return null;
    const targetTex = sharedPreview.score.alphaTex.trim();
    const targetNotes = sharedPreview.score.notesMarkdown.trim();
    return (
      scores.find(
        (s) => s.alphaTex.trim() === targetTex && s.notesMarkdown.trim() === targetNotes,
      ) ?? null
    );
  }, [sharedPreview, scores]);

  // Load IndexedDB library, cached soundfont metadata, git sources & user prefs asynchronously without blocking initial render
  useEffect(() => {
    let cancelled = false;
    void Promise.all([
      initLibrary(),
      listSoundFontMetas().catch(() => [] as SoundFontMeta[]),
      listGitSources().catch(() => [] as GitSourceConfig[]),
      listLocalDirSources().catch(() => [] as LocalDirSourceConfig[]),
    ])
      .then(([{ scores: dbScores, prefs: dbPrefs }, sfMetas, savedGitSources, savedLocalDirs]) => {
        if (cancelled) return;
        let resolvedPrefs = dbPrefs;
        let resolvedGitSources = savedGitSources;
        if (!dbPrefs.defaultGitSourceSeeded) {
          const official = createDefaultOfficialGitSource();
          const alreadyHasOfficial = savedGitSources.some(
            (s) => s.id === DEFAULT_OFFICIAL_GIT_SOURCE_ID || isSameGitRepo(s, official),
          );
          if (!alreadyHasOfficial) {
            resolvedGitSources = [...savedGitSources, official];
            void saveGitSources(resolvedGitSources);
          }
          resolvedPrefs = { ...dbPrefs, defaultGitSourceSeeded: true };
          void savePrefs(resolvedPrefs);
        }
        setScores(dbScores);
        setPrefs(resolvedPrefs);
        setSoundFontMetas(sfMetas);
        gitSourcesRef.current = resolvedGitSources;
        setGitSources(resolvedGitSources);
        setLocalDirSources(savedLocalDirs);
        setPrefsLoaded(true);

        // Passively query stored directory handle permissions (no user gesture required)
        if (savedLocalDirs.length > 0) {
          void Promise.all(
            savedLocalDirs.map(async (dir) => {
              const handle = await getLocalDirHandle<FsDirectoryHandle>(dir.id);
              const read = await queryDirectoryPermission(handle, 'read');
              const write = await queryDirectoryPermission(handle, 'readwrite');
              return [dir.id, { read, write }] as const;
            }),
          ).then((pairs) => {
            if (cancelled) return;
            setLocalDirPermissions(Object.fromEntries(pairs));
          });
        }
        // Do not clobber a shared link currently loading or being previewed
        if (pendingShareHashRef.current || sharedPreviewRef.current) {
          return;
        }
        const initial =
          dbScores.find((s) => s.id === dbPrefs.activeScoreId) ?? dbScores[0] ?? PRESET_SCORES[0];
        if (initial && initial.alphaTex !== initialAlphaTex) {
          setDraftAlphaTex(initial.alphaTex);
          setValidAlphaTex(initial.alphaTex);
          const parsed = parseAlphaTexWithSync(initial.alphaTex);
          if (parsed.syncIndex) {
            setSyncIndex(parsed.syncIndex);
            const firstBeat = parsed.syncIndex.timeline[0]?.beats[0];
            if (firstBeat) {
              setSelection(buildSelectionFromBeat(parsed.syncIndex, firstBeat, null, 'init'));
            }
          }
          setDiagnostics(parsed.diagnostics);
          setHasSyntaxError(parsed.hasErrors);
        }
      })
      .catch((err) => {
        console.warn('[App] initLibrary error:', err);
        if (!cancelled) setPrefsLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Sync theme attribute on <html>
  useEffect(() => {
    document.documentElement.dataset.theme = prefs.theme;
  }, [prefs.theme]);

  // Track mobile virtual keyboard via visualViewport so quick-symbol bar sits right above it
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const update = () => {
      setViewportHeight(Math.round(vv.height));
    };
    update();
    vv.addEventListener('resize', update);
    return () => vv.removeEventListener('resize', update);
  }, []);

  const updatePrefs = useCallback((patch: Partial<UserPrefs>) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch };
      void savePrefs(next);
      return next;
    });
  }, []);

  const activeSoundFontId = prefs.activeSoundFontId || BUILTIN_SOUNDFONT_ID;
  const showKeyboard = prefs.keyboardVisible && editorMode === 'read';
  const countInEnabled = Boolean(prefs.countInEnabled);
  const metronomeEnabled = Boolean(prefs.metronomeEnabled);
  const waitModeEnabled = Boolean(prefs.waitModeEnabled);
  const waitHandMode: WaitHandMode = prefs.waitHandMode ?? 'auto';
  const waitModeEnabledRef = useRef(waitModeEnabled);
  waitModeEnabledRef.current = waitModeEnabled;
  const tracks = useMemo(() => syncIndex?.tracks ?? [], [syncIndex]);
  const isMultiTrack = tracks.length > 1;
  const safeActiveTrackIndex =
    tracks.length > 0 ? Math.max(0, Math.min(activeTrackIndex, tracks.length - 1)) : 0;
  const activeTrackIndexRef = useRef(safeActiveTrackIndex);
  activeTrackIndexRef.current = safeActiveTrackIndex;
  const activeTrack = tracks[safeActiveTrackIndex] ?? null;
  const activeTrackIsTwoHand = Boolean(activeTrack?.isTwoHandPiano);
  const activeTrackIsPercussion = Boolean(activeTrack?.isPercussion);
  const scoreRequiresGm = useMemo(() => scoreNeedsFullGm(tracks), [tracks]);
  const nonPianoSummary = useMemo(() => describeNonPianoTracks(tracks), [tracks]);
  const activeSoundFontSupportsGm = useMemo(() => {
    if (activeSoundFontId === BUILTIN_SOUNDFONT_ID) return true;
    const cat = findCatalogItem(activeSoundFontId);
    if (cat) return Boolean(cat.isFullGm);
    const meta = soundFontMetas.find((m) => m.id === activeSoundFontId);
    if (meta && typeof meta.presetCount === 'number') {
      return meta.presetCount >= 16 || Boolean(meta.hasPercussion);
    }
    return true;
  }, [activeSoundFontId, soundFontMetas]);
  const cachedGmSoundFont = useMemo(() => {
    const preferredOrder = ['generaluser-gs', 'fluid-r3-mono', 'ms-basic'];
    const isMetaGm = (m: SoundFontMeta): boolean => {
      if (m.source === 'catalog') {
        const cat = findCatalogItem(m.catalogId || m.id);
        if (cat) return Boolean(cat.isFullGm);
      }
      return typeof m.presetCount === 'number' && (m.presetCount >= 16 || Boolean(m.hasPercussion));
    };
    const gmList = soundFontMetas.filter(isMetaGm);
    if (gmList.length === 0) return null;
    for (const id of preferredOrder) {
      const hit = gmList.find((m) => m.id === id);
      if (hit) return hit;
    }
    return gmList[0];
  }, [soundFontMetas]);
  const activeTrackMix = useMemo(
    () => getEffectiveTrackMix(trackMixes, safeActiveTrackIndex),
    [trackMixes, safeActiveTrackIndex],
  );
  const trackMixesRef = useRef(trackMixes);
  trackMixesRef.current = trackMixes;

  const mutedSourceChannels = useMemo(
    () => computeMutedChannels(midiChannelLayout, trackMixes),
    [midiChannelLayout, trackMixes],
  );
  const channelVolumes = useMemo(
    () => computeChannelVolumes(midiChannelLayout, trackMixes),
    [midiChannelLayout, trackMixes],
  );
  const channelVolumesRef = useRef(channelVolumes);
  channelVolumesRef.current = channelVolumes;

  const effectiveWaitHand = useMemo(
    () =>
      resolveEffectiveWaitHand(
        waitHandMode,
        activeTrackIsTwoHand,
        activeTrackMix.muteRh,
        activeTrackMix.muteLh,
        activeTrackMix.muted,
      ),
    [waitHandMode, activeTrackIsTwoHand, activeTrackMix.muteRh, activeTrackMix.muteLh, activeTrackMix.muted],
  );
  const effectiveWaitHandRef = useRef(effectiveWaitHand);
  effectiveWaitHandRef.current = effectiveWaitHand;

  const waitAccompanimentChannels = useMemo(
    () =>
      computeWaitAccompanimentChannels(
        midiChannelLayout,
        trackMixes,
        safeActiveTrackIndex,
        effectiveWaitHand,
      ),
    [midiChannelLayout, trackMixes, safeActiveTrackIndex, effectiveWaitHand],
  );
  const waitPlan = useMemo(
    () => describeWaitModePlan(effectiveWaitHand, tracks, safeActiveTrackIndex, trackMixes),
    [effectiveWaitHand, tracks, safeActiveTrackIndex, trackMixes],
  );
  const waitPlanSummary = `${waitPlan.handLabel} · ${waitPlan.accompanimentLabel}`;
  const effectiveIsPlaying = waitModeEnabled ? waitState.active : isPlaying;
  const heatmapMuted = recorderState.active || (waitModeEnabled && waitState.active);
  const effectiveHeatmapMode: HeatmapMode =
    heatmapMode === 'stubborn' && (!stubbornSummary || stubbornSummary.takeCount < 2)
      ? 'single'
      : heatmapMode;

  const recordingHandTarget = useMemo<RecordingHandTarget>(
    () =>
      resolveRecordingHandTarget(
        waitHandMode,
        activeTrackIsTwoHand,
        activeTrackMix.muteRh,
        activeTrackMix.muteLh,
        activeTrackMix.muted,
      ),
    [
      waitHandMode,
      activeTrackIsTwoHand,
      activeTrackMix.muteRh,
      activeTrackMix.muteLh,
      activeTrackMix.muted,
    ],
  );
  const recordingHandTargetRef = useRef<RecordingHandTarget>(recordingHandTarget);
  recordingHandTargetRef.current = recordingHandTarget;

  const recordingAccompanimentChannels = useMemo(
    () =>
      computeWaitAccompanimentChannels(
        midiChannelLayout,
        trackMixes,
        safeActiveTrackIndex,
        recordingHandTarget === 'single' ? 'both' : recordingHandTarget,
      ),
    [midiChannelLayout, trackMixes, safeActiveTrackIndex, recordingHandTarget],
  );

  const replayAccompanimentChannels = useMemo(() => {
    if (selectedTake) {
      return computeWaitAccompanimentChannels(
        midiChannelLayout,
        trackMixes,
        selectedTake.trackIndex,
        selectedTake.handTarget === 'single' ? 'both' : selectedTake.handTarget,
      );
    }
    return recordingAccompanimentChannels;
  }, [selectedTake, midiChannelLayout, trackMixes, recordingAccompanimentChannels]);
  const replayAccompanimentChannelsRef = useRef<number[]>(replayAccompanimentChannels);
  replayAccompanimentChannelsRef.current = replayAccompanimentChannels;

  const recordingCountInBeats = useMemo(() => {
    if (!syncIndex) return 4;
    const clock = extractClockFromMidiFile(
      syncIndex,
      loadedMidiFileRef.current,
      recorderState.active ? recorderState.loopRange : loopRange,
      recorderState.active ? recorderState.tempoRate : prefs.tempoRate,
    );
    const startTick = clock.rangeStartTick;
    let num = clock.timeSignatures[0]?.numerator ?? 4;
    for (let i = 1; i < clock.timeSignatures.length; i += 1) {
      if (clock.timeSignatures[i].tick <= startTick) {
        num = clock.timeSignatures[i].numerator;
      } else {
        break;
      }
    }
    return Math.max(1, num);
  }, [
    syncIndex,
    midiFileVersion,
    recorderState.active,
    recorderState.loopRange,
    recorderState.tempoRate,
    loopRange,
    prefs.tempoRate,
  ]);

  // Clamp activeTrackIndex / scoreViewMode cleanly if edits remove tracks
  useEffect(() => {
    if (tracks.length === 0) return;
    if (activeTrackIndex >= tracks.length) {
      setActiveTrackIndex(0);
    }
    if (typeof scoreViewMode === 'number' && scoreViewMode >= tracks.length) {
      setScoreViewMode('all');
    }
  }, [tracks.length, activeTrackIndex, scoreViewMode]);

  const midiPrefs: MidiPrefs = useMemo(
    () => ({ ...DEFAULT_MIDI_PREFS, ...(prefs.midi ?? {}) }),
    [prefs.midi],
  );
  const midiPrefsRef = useRef<MidiPrefs>(midiPrefs);
  midiPrefsRef.current = midiPrefs;

  const updateMidiPrefs = useCallback(
    (patch: Partial<MidiPrefs>) => {
      setPrefs((prev) => {
        const mergedMidi: MidiPrefs = { ...DEFAULT_MIDI_PREFS, ...(prev.midi ?? {}), ...patch };
        const next: UserPrefs = { ...prev, midi: mergedMidi };
        void savePrefs(next);
        return next;
      });
    },
    [],
  );

  const selectedMidiOutPort = useMemo(
    () =>
      midiSnapshot.outputs.find((p) => p.id === midiPrefs.midiOutDeviceId) ??
      pickPreferredOutputPort(midiSnapshot.outputs),
    [midiSnapshot.outputs, midiPrefs.midiOutDeviceId],
  );
  const isMidiOutActive = Boolean(midiPrefs.midiOutEnabled && selectedMidiOutPort);
  const isMidiOutActiveRef = useRef(isMidiOutActive);
  isMidiOutActiveRef.current = isMidiOutActive;
  const midiOutAvailable = midiSnapshot.outputs.length > 0;
  const midiOutDeviceLabel = useMemo(() => {
    if (!midiOutAvailable) return null;
    return selectedMidiOutPort?.name ?? midiCtrlRef.current?.getPreferredOutputName() ?? null;
  }, [midiOutAvailable, selectedMidiOutPort]);
  const recordingInputDeviceName = useMemo(() => {
    if (!midiPrefs.midiInEnabled || midiSnapshot.inputs.length === 0) return null;
    if (midiPrefs.midiInDeviceId) {
      const exact = midiSnapshot.inputs.find((p) => p.id === midiPrefs.midiInDeviceId);
      if (exact) return exact.name;
    }
    const nonLoopback = midiSnapshot.inputs.find((p) => !isVirtualLoopbackPort(p.name));
    return nonLoopback?.name ?? midiSnapshot.inputs[0]?.name ?? null;
  }, [midiPrefs.midiInEnabled, midiPrefs.midiInDeviceId, midiSnapshot.inputs]);

  const showRecordingToast = useCallback(
    (kind: 'info' | 'saved' | 'warn', text: string, autoClearMs = 3200) => {
      setRecordingToast({ kind, text });
      if (recordingToastTimerRef.current) window.clearTimeout(recordingToastTimerRef.current);
      if (autoClearMs > 0) {
        recordingToastTimerRef.current = window.setTimeout(() => {
          setRecordingToast(null);
          recordingToastTimerRef.current = null;
        }, autoClearMs);
      }
    },
    [],
  );

  const stopActiveRecording = useCallback((savePartial: boolean, autoOpenDrawer: boolean) => {
    if (!recorderCtrlRef.current?.isActive()) return;
    suppressAutoOpenDrawerRef.current = !autoOpenDrawer;
    recorderCtrlRef.current.stop(savePartial);
  }, []);

  const stopOriginalBarAudition = useCallback(() => {
    if (origAuditionTimersRef.current.length > 0) {
      for (const id of origAuditionTimersRef.current) {
        window.clearTimeout(id);
      }
      origAuditionTimersRef.current = [];
    }
    if (origAuditionPitchCountsRef.current.size > 0) {
      for (const pitch of origAuditionPitchCountsRef.current.keys()) {
        if (origAuditionUsedMidiRef.current) {
          midiCtrlRef.current?.sendLiveNoteOff(pitch);
        }
        livePianoRef.current?.noteOff(pitch);
      }
      origAuditionPitchCountsRef.current.clear();
    }
    origAuditionUsedMidiRef.current = false;

    if (pitchAuditionRef.current) {
      window.clearTimeout(pitchAuditionRef.current.timer);
      livePianoRef.current?.noteOff(pitchAuditionRef.current.midi);
      pitchAuditionRef.current = null;
    }
  }, []);

  const stopActiveReplay = useCallback(() => {
    lastReplayBeatKeyRef.current = null;
    if (replayStateRef.current.playing || replayStateRef.current.takeId) {
      replayCtrlRef.current?.stop();
    }
  }, []);

  // Load saved practice takes whenever the active score changes
  useEffect(() => {
    if (!recordingScoreId) {
      setTakes([]);
      setSelectedTakeId(null);
      return;
    }
    let cancelled = false;
    void listTakesByScore(recordingScoreId)
      .then((list) => {
        if (cancelled) return;
        setTakes(list);
        setSelectedTakeId((prev) =>
          prev && list.some((t) => t.id === prev) ? prev : (list[0]?.id ?? null),
        );
      })
      .catch((err) => {
        console.warn('[App] listTakesByScore failed:', err);
      });
    return () => {
      cancelled = true;
    };
  }, [recordingScoreId]);

  const getLivePiano = useCallback((): LivePianoEngine => {
    if (!livePianoRef.current) {
      livePianoRef.current = new LivePianoEngine();
    }
    return livePianoRef.current;
  }, []);

  // Keep live polyphonic piano engine & metronome volumes synced with masterVolume
  useEffect(() => {
    const vol = prefs.masterVolume ?? 1;
    livePianoRef.current?.setVolume(vol);
    metronomeRef.current?.setVolume(vol);
  }, [prefs.masterVolume]);

  // Subscribe to Web MIDI hotplug state and wire real-time MIDI In -> keyboard + optional local sound
  useEffect(() => {
    const ctrl = midiCtrlRef.current!;
    ctrl.setInputCallbacks({
      onNoteOn: (midi, vel) => {
        midiInputSetRef.current.add(midi);
        setMidiInputNotes(Array.from(midiInputSetRef.current).sort((a, b) => a - b));
        if (midiPrefsRef.current.midiInPlayLocalSound) {
          const engine = getLivePiano();
          engine.unlock();
          engine.noteOn(midi, Math.max(0.15, vel));
        }
        waitCtrlRef.current?.handlePlayerNoteOn(midi);
      },
      onNoteOff: (midi) => {
        midiInputSetRef.current.delete(midi);
        setMidiInputNotes(Array.from(midiInputSetRef.current).sort((a, b) => a - b));
        if (midiPrefsRef.current.midiInPlayLocalSound) {
          livePianoRef.current?.noteOff(midi);
        }
        waitCtrlRef.current?.handlePlayerNoteOff(midi);
      },
      onSustainChange: (pressed) => {
        setMidiInputSustain(pressed);
        if (midiPrefsRef.current.midiInPlayLocalSound) {
          livePianoRef.current?.setSustain(pressed);
        }
      },
      onRawMidiEvent: (ev) => {
        recorderCtrlRef.current?.handleRawMidiInput({ ...ev, source: 'midi' });
      },
    });

    const unsub = ctrl.subscribe((snap) => {
      setMidiSnapshot(snap);
      // Auto-select preferred physical piano output (skipping Linux "Midi Through" / Windows GS Wavetable),
      // and upgrade automatically if the currently saved device was a virtual loopback port while a real piano is connected.
      if (snap.outputs.length > 0) {
        const curSaved = snap.outputs.find((o) => o.id === midiPrefsRef.current.midiOutDeviceId);
        const preferred = pickPreferredOutputPort(snap.outputs);
        const shouldAutoSelect =
          !curSaved ||
          (isVirtualLoopbackPort(curSaved.name) &&
            preferred !== null &&
            !isVirtualLoopbackPort(preferred.name));
        if (shouldAutoSelect && preferred) {
          updateMidiPrefs({
            midiOutDeviceId: preferred.id,
            midiOutChannel: preferred.isRolandSuperNatural
              ? 4
              : midiPrefsRef.current.midiOutChannel,
          });
        }
      }
      if (snap.inputs.length === 0 && midiInputSetRef.current.size > 0) {
        midiInputSetRef.current.clear();
        setMidiInputNotes([]);
        setMidiInputSustain(false);
      }
    });

    const onVisibilityChange = () => {
      if (document.hidden) {
        stopOriginalBarAudition();
        ctrl.releaseAllTrackedNotes();
        waitCtrlRef.current?.pause();
        if (recorderCtrlRef.current?.isActive()) {
          suppressAutoOpenDrawerRef.current = true;
          recorderCtrlRef.current.stop(true);
        }
        lastReplayBeatKeyRef.current = null;
        replayCtrlRef.current?.stop();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      stopOriginalBarAudition();
      unsub();
      ctrl.dispose();
      metronomeRef.current?.dispose();
    };
  }, [getLivePiano, stopOriginalBarAudition, updateMidiPrefs]);

  // Dedicated low-latency Wait Mode controller (shares external MIDI Out / LivePianoEngine / Metronome)
  const releaseWaitAccompaniment = useCallback(() => {
    if (isMidiOutActiveRef.current) {
      midiCtrlRef.current?.releaseAllTrackedNotes();
    }
    if (waitAccLivePitchCountRef.current.size > 0) {
      for (const midi of waitAccLivePitchCountRef.current.keys()) {
        livePianoRef.current?.noteOff(midi);
      }
      waitAccLivePitchCountRef.current.clear();
    }
    waitAccLiveByChPitchRef.current.clear();
  }, []);

  const dispatchWaitAccompaniment = useCallback(
    (events: alphaTab.midi.MidiEvent[]) => {
      if (events.length === 0) return;
      if (isMidiOutActiveRef.current) {
        midiCtrlRef.current?.handlePlaybackMidiEvents(events);
        return;
      }
      const engine = getLivePiano();
      engine.unlock();
      const NOTE_ON = alphaTab.midi.MidiEventType.NoteOn;
      const NOTE_OFF = alphaTab.midi.MidiEventType.NoteOff;
      const byChPitch = waitAccLiveByChPitchRef.current;
      const pitchCounts = waitAccLivePitchCountRef.current;

      const releaseOne = (ch: number, pitch: number) => {
        const key = `${ch}:${pitch}`;
        if (!byChPitch.has(key)) return;
        byChPitch.delete(key);
        const nextCount = (pitchCounts.get(pitch) ?? 1) - 1;
        if (nextCount <= 0) {
          pitchCounts.delete(pitch);
          engine.noteOff(pitch);
        } else {
          pitchCounts.set(pitch, nextCount);
        }
      };

      for (const ev of events) {
        if (ev.type === NOTE_ON) {
          const nEv = ev as alphaTab.midi.NoteOnEvent;
          if (nEv.channel === PERCUSSION_CHANNEL) continue;
          if (nEv.noteVelocity <= 0) {
            releaseOne(nEv.channel, nEv.noteKey);
          } else {
            const key = `${nEv.channel}:${nEv.noteKey}`;
            if (!byChPitch.has(key)) {
              byChPitch.set(key, nEv.noteKey);
              pitchCounts.set(nEv.noteKey, (pitchCounts.get(nEv.noteKey) ?? 0) + 1);
            }
            const trackVol = channelVolumesRef.current[nEv.channel] ?? 1;
            const vel = Math.max(0.08, Math.min(1, (nEv.noteVelocity / 127) * 0.88 * trackVol));
            engine.noteOn(nEv.noteKey, vel);
          }
        } else if (ev.type === NOTE_OFF) {
          const nEv = ev as alphaTab.midi.NoteOffEvent;
          if (nEv.channel === PERCUSSION_CHANNEL) continue;
          releaseOne(nEv.channel, nEv.noteKey);
        }
      }
    },
    [getLivePiano],
  );

  useEffect(() => {
    const waitCtrl = new WaitModeController({
      onStateChange: (snap) => {
        setWaitState(snap);
      },
      onStepChange: (step) => {
        const idx = syncIndexRef.current;
        if (!idx) return;
        const hand = effectiveWaitHandRef.current;
        const targetTrack = activeTrackIndexRef.current;
        const trackBeats = step.beats.filter((b) => b.trackIndex === targetTrack);
        const pool = trackBeats.length > 0 ? trackBeats : step.beats;
        const preferred =
          hand === 'lh'
            ? (pool.find((b) => b.staffIndex === 1 && !b.isRest) ??
              pool.find((b) => b.staffIndex === 1) ??
              pool[0])
            : (pool.find((b) => b.staffIndex === 0 && !b.isRest) ??
              pool.find((b) => b.staffIndex === 0) ??
              pool[0]);
        if (preferred) {
          setSelection(buildSelectionFromBeat(idx, preferred, null, 'wait'));
        }
        scoreRef.current?.syncCursorTick(step.absoluteTick);
      },
      onProgress: (current, end) => {
        setProgress({ current, end: Math.max(1, end) });
      },
      onAccompanimentEvents: (events) => {
        dispatchWaitAccompaniment(events);
      },
      onMetronomeClick: (beatIdx, isCountIn) => {
        metronomeRef.current?.playClick(beatIdx === 0, isCountIn);
      },
      onReleaseAccompaniment: () => {
        releaseWaitAccompaniment();
      },
    });
    waitCtrlRef.current = waitCtrl;
    if (syncIndexRef.current) {
      waitCtrl.loadScore(syncIndexRef.current, loadedMidiFileRef.current);
    }
    return () => {
      waitCtrl.dispose();
      waitCtrlRef.current = null;
    };
  }, [dispatchWaitAccompaniment, releaseWaitAccompaniment]);

  // Keep WaitModeController synced with latest parsed SyncIndex + MidiFile
  useEffect(() => {
    waitCtrlRef.current?.loadScore(syncIndex, loadedMidiFileRef.current);
  }, [syncIndex]);

  // Keep WaitModeController config live-updated mid-session
  useEffect(() => {
    waitCtrlRef.current?.updateConfig({
      targetTrackIndex: safeActiveTrackIndex,
      targetTrackIsTwoHand: activeTrackIsTwoHand,
      effectiveHand: effectiveWaitHand,
      accompanimentChannels: waitAccompanimentChannels,
      tempoRate: prefs.tempoRate,
      countInEnabled,
      metronomeEnabled,
      loopRange,
    });
  }, [
    safeActiveTrackIndex,
    activeTrackIsTwoHand,
    effectiveWaitHand,
    waitAccompanimentChannels,
    prefs.tempoRate,
    countInEnabled,
    metronomeEnabled,
    loopRange,
  ]);

  // Phase 1 Fixed-Tempo MIDI Practice Recorder Controller
  useEffect(() => {
    const recorderCtrl = new PracticeRecorderController({
      onStateChange: (snap) => {
        setRecorderState(snap);
      },
      onStepChange: (step, currentTick) => {
        const idx = syncIndexRef.current;
        if (idx) {
          const hand = recordingHandTargetRef.current;
          const targetTrack = activeTrackIndexRef.current;
          const trackBeats = step.beats.filter((b) => b.trackIndex === targetTrack);
          const pool = trackBeats.length > 0 ? trackBeats : step.beats;
          const preferred =
            hand === 'lh'
              ? (pool.find((b) => b.staffIndex === 1 && !b.isRest) ??
                pool.find((b) => b.staffIndex === 1) ??
                pool[0])
              : (pool.find((b) => b.staffIndex === 0 && !b.isRest) ??
                pool.find((b) => b.staffIndex === 0) ??
                pool[0]);
          if (preferred) {
            setSelection(buildSelectionFromBeat(idx, preferred, null, 'playback'));
          }
        }
        scoreRef.current?.syncCursorTick(currentTick);
      },
      onProgress: (current, end) => {
        setProgress({ current, end: Math.max(1, end) });
      },
      onAccompanimentEvents: (events) => {
        dispatchWaitAccompaniment(events);
      },
      onMetronomeClick: (beatIdx, isCountIn) => {
        metronomeRef.current?.playClick(beatIdx === 0, isCountIn);
      },
      onReleaseAccompaniment: () => {
        releaseWaitAccompaniment();
      },
      onTakeCompleted: (take) => {
        let analysis: TakeAnalysisResult | null = null;
        if (syncIndexRef.current) {
          try {
            analysis = getCachedTakeAnalysis(take, syncIndexRef.current);
          } catch (err) {
            console.warn('[App] getCachedTakeAnalysis on completion failed:', err);
          }
        }
        const enrichedTake: PracticeTake = analysis
          ? { ...take, quickSummary: analysis.quickSummary }
          : take;
        void saveTake(enrichedTake).catch((err) => {
          console.warn('[App] saveTake failed:', err);
        });
        if (enrichedTake.scoreId === recordingScoreIdRef.current) {
          setTakes((prev) => [enrichedTake, ...prev.filter((t) => t.id !== enrichedTake.id)]);
          setSelectedTakeId(enrichedTake.id);
        }
        if (enrichedTake.loopRange !== null && recorderCtrlRef.current?.isActive()) {
          const scoreStr = analysis ? ` · 得分 ${Math.round(analysis.overallScore)}` : '';
          showRecordingToast('saved', `已保存 Take #${enrichedTake.takeNumber}${scoreStr}`, 2800);
        }
      },
      onSessionEnded: (completedCount, wasCancelledBeforeStart) => {
        const suppress = suppressAutoOpenDrawerRef.current;
        suppressAutoOpenDrawerRef.current = false;
        if (suppress) return;
        if (completedCount > 0) {
          setRecordingDrawerOpen(true);
        } else if (!wasCancelledBeforeStart) {
          showRecordingToast('warn', '未检测到按键输入，未保存空录音', 3000);
        }
      },
    });
    recorderCtrlRef.current = recorderCtrl;
    if (syncIndexRef.current) {
      recorderCtrl.loadScore(syncIndexRef.current, loadedMidiFileRef.current);
    }
    return () => {
      suppressAutoOpenDrawerRef.current = true;
      recorderCtrl.dispose();
      recorderCtrlRef.current = null;
    };
  }, [dispatchWaitAccompaniment, releaseWaitAccompaniment, showRecordingToast]);

  // Keep PracticeRecorderController synced with latest SyncIndex + MidiFile
  useEffect(() => {
    if (recorderCtrlRef.current?.isActive()) {
      suppressAutoOpenDrawerRef.current = true;
    }
    recorderCtrlRef.current?.loadScore(syncIndex, loadedMidiFileRef.current);
  }, [syncIndex]);

  // Keep PracticeRecorderController config synced
  useEffect(() => {
    recorderCtrlRef.current?.updateConfig({
      scoreId: recordingScoreId ?? 'default-score',
      scoreTitle: displayedScore?.title ?? (extractAlphaTexTitle(validAlphaTex) || '未命名曲谱'),
      scoreHash: currentScoreHash,
      targetTrackIndex: safeActiveTrackIndex,
      trackName: activeTrack?.name ?? 'Piano',
      instrumentFamily: activeTrack?.instrumentFamily ?? 'piano',
      handTarget: recordingHandTarget,
      accompanimentChannels: recordingAccompanimentChannels,
      tempoRate: prefs.tempoRate,
      countInEnabled,
      metronomeEnabled,
      loopRange,
      inputDeviceName: recordingInputDeviceName,
    });
  }, [
    recordingScoreId,
    displayedScore?.title,
    validAlphaTex,
    currentScoreHash,
    safeActiveTrackIndex,
    activeTrack?.name,
    activeTrack?.instrumentFamily,
    recordingHandTarget,
    recordingAccompanimentChannels,
    prefs.tempoRate,
    countInEnabled,
    metronomeEnabled,
    loopRange,
    recordingInputDeviceName,
  ]);

  // Phase 1 1:1 Take Replay Controller
  useEffect(() => {
    const resolveReplayOutput = (target: ReplayOutputTarget): 'midi-out' | 'web-synth' => {
      if (target === 'web-synth') return 'web-synth';
      if (target === 'midi-out') {
        return midiCtrlRef.current?.hasConnectedOutput() ? 'midi-out' : 'web-synth';
      }
      return midiCtrlRef.current?.hasConnectedOutput() && midiPrefsRef.current.midiOutEnabled
        ? 'midi-out'
        : 'web-synth';
    };

    const replayCtrl = new RecordingPlaybackController({
      onStateChange: (snap) => {
        setReplayState(snap);
      },
      onReplayNoteOn: (midi, rawVel127, target) => {
        if (resolveReplayOutput(target) === 'midi-out') {
          midiCtrlRef.current?.sendReplayNoteOn(midi, rawVel127, true);
        } else {
          const engine = getLivePiano();
          engine.unlock();
          engine.noteOn(midi, Math.max(0.08, rawVel127 / 127));
        }
      },
      onReplayNoteOff: (midi, target) => {
        if (resolveReplayOutput(target) === 'midi-out') {
          midiCtrlRef.current?.sendReplayNoteOff(midi, true);
        } else {
          livePianoRef.current?.noteOff(midi);
        }
      },
      onReplayCC: (controller, value, target) => {
        if (resolveReplayOutput(target) === 'midi-out') {
          midiCtrlRef.current?.sendReplayCC(controller, value, true);
        } else if (controller === 64) {
          livePianoRef.current?.setSustain(value >= 64);
        }
      },
      onAccompanimentEvents: (events) => {
        dispatchWaitAccompaniment(events);
      },
      onReleaseAll: () => {
        midiCtrlRef.current?.releaseReplayNotes(true);
        releaseWaitAccompaniment();
        livePianoRef.current?.releaseAll();
      },
      onCursorTick: (tick) => {
        scoreRef.current?.syncCursorTick(tick);
        const idx = syncIndexRef.current;
        if (!idx || idx.timeline.length === 0) return;
        let lo = 0;
        let hi = idx.timeline.length - 1;
        let foundIdx = -1;
        while (lo <= hi) {
          const mid = (lo + hi) >> 1;
          if (idx.timeline[mid].absoluteTick <= tick) {
            foundIdx = mid;
            lo = mid + 1;
          } else {
            hi = mid - 1;
          }
        }
        const step = foundIdx >= 0 ? idx.timeline[foundIdx] : null;
        if (!step) return;
        const targetTrack = activeTrackIndexRef.current;
        const trackBeats = step.beats.filter((b) => b.trackIndex === targetTrack);
        const pool = trackBeats.length > 0 ? trackBeats : step.beats;
        const preferred = pool.find((b) => b.staffIndex === 0 && !b.isRest) ?? pool[0];
        if (preferred && preferred.key !== lastReplayBeatKeyRef.current) {
          lastReplayBeatKeyRef.current = preferred.key;
          setSelection(buildSelectionFromBeat(idx, preferred, null, 'playback'));
        }
      },
    });
    replayCtrlRef.current = replayCtrl;
    replayCtrl.loadScoreMidi(loadedMidiFileRef.current, replayAccompanimentChannelsRef.current);
    return () => {
      replayCtrl.dispose();
      replayCtrlRef.current = null;
    };
  }, [dispatchWaitAccompaniment, getLivePiano, releaseWaitAccompaniment]);

  // Keep RecordingPlaybackController synced with loaded score MIDI & accompaniment channels
  useEffect(() => {
    replayCtrlRef.current?.loadScoreMidi(loadedMidiFileRef.current, replayAccompanimentChannels);
  }, [midiFileVersion, replayAccompanimentChannels]);

  // Sync MIDI Out & MIDI In configurations to controller
  useEffect(() => {
    midiCtrlRef.current?.setOutputConfig({
      enabled: midiPrefs.midiOutEnabled,
      deviceId: midiPrefs.midiOutDeviceId,
      channel: midiPrefs.midiOutChannel,
      velocityScale: midiPrefs.midiOutVelocityScale,
      sustainMode: midiPrefs.midiOutSustainMode,
      mutedSourceChannels,
      metronomeChannel: midiChannelLayout?.metronomeChannel,
    });
  }, [
    midiPrefs.midiOutEnabled,
    midiPrefs.midiOutDeviceId,
    midiPrefs.midiOutChannel,
    midiPrefs.midiOutVelocityScale,
    midiPrefs.midiOutSustainMode,
    mutedSourceChannels,
    midiChannelLayout?.metronomeChannel,
  ]);

  useEffect(() => {
    midiCtrlRef.current?.setInputConfig({
      enabled: midiPrefs.midiInEnabled,
      deviceId: midiPrefs.midiInDeviceId,
    });
    if (!midiPrefs.midiInEnabled && midiInputSetRef.current.size > 0) {
      midiInputSetRef.current.clear();
      setMidiInputNotes([]);
      setMidiInputSustain(false);
    }
  }, [midiPrefs.midiInEnabled, midiPrefs.midiInDeviceId]);

  // Silently reconnect Web MIDI on reload if user had previously enabled MIDI Out
  useEffect(() => {
    if (!prefsLoaded || autoMidiReconnectRef.current) return;
    if (midiPrefs.midiOutEnabled && midiSnapshot.supported && midiSnapshot.status === 'idle') {
      autoMidiReconnectRef.current = true;
      void midiCtrlRef.current?.connect();
    }
  }, [prefsLoaded, midiPrefs.midiOutEnabled, midiSnapshot.supported, midiSnapshot.status]);

  const needLivePianoBank =
    (showKeyboard && !isMidiOutActive) ||
    (waitModeEnabled && !isMidiOutActive) ||
    (recorderState.active && recordingAccompanimentChannels.length > 0 && !isMidiOutActive) ||
    recordingDrawerOpen ||
    replayState.playing ||
    (Boolean(selectedTake) && effectiveHeatmapMode !== 'off' && !isMidiOutActive) ||
    (midiPrefs.midiInEnabled && midiPrefs.midiInPlayLocalSound && midiSnapshot.inputs.length > 0);

  // Lazily warm live polyphonic piano engine with the active SoundFont ONLY while needed,
  // and release decoded PCM buffers when closed to keep memory lean.
  useEffect(() => {
    if (!needLivePianoBank) {
      livePianoRef.current?.unload();
      return;
    }
    if (!prefsLoaded) return;

    let cancelled = false;
    const engine = getLivePiano();
    engine.setVolume(prefs.masterVolume ?? 1);

    const loadActiveBank = async () => {
      const targetId = activeSoundFontId || BUILTIN_SOUNDFONT_ID;
      if (engine.loadedSoundFontId === targetId && engine.isBankReady) return;

      const loadBuiltin = async () => {
        const baseUrl = import.meta.env.BASE_URL || './';
        const normalizedBase = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
        const resp = await fetch(`${normalizedBase}soundfont/sonivox.sf2`);
        if (!resp.ok || cancelled) return;
        const buf = await resp.arrayBuffer();
        if (cancelled) return;
        await engine.loadSoundFont(BUILTIN_SOUNDFONT_ID, new Uint8Array(buf), false);
      };

      try {
        if (targetId === BUILTIN_SOUNDFONT_ID) {
          await loadBuiltin();
          return;
        }
        const data = await getSoundFontData(targetId);
        if (cancelled) return;
        if (data) {
          await engine.loadSoundFont(targetId, new Uint8Array(data), false);
        } else {
          await loadBuiltin();
        }
      } catch (err) {
        console.warn('[App] Live piano bank load failed:', err);
      }
    };

    void loadActiveBank();
    return () => {
      cancelled = true;
    };
  }, [needLivePianoBank, prefsLoaded, activeSoundFontId, soundFontMetas, getLivePiano, prefs.masterVolume]);

  const handleLiveNoteOn = useCallback(
    (midi: number, velocity = 0.78) => {
      if (recorderCtrlRef.current?.isActive()) {
        recorderCtrlRef.current.handleVirtualKeyNoteOn(midi, velocity);
      }
      waitCtrlRef.current?.handlePlayerNoteOn(midi);
      if (isMidiOutActiveRef.current && midiCtrlRef.current?.sendLiveNoteOn(midi, velocity)) {
        return;
      }
      scoreRef.current?.remindIosAudio();
      const engine = getLivePiano();
      engine.unlock();
      engine.noteOn(midi, velocity);
    },
    [getLivePiano],
  );

  const handleLiveNoteOff = useCallback((midi: number) => {
    if (recorderCtrlRef.current?.isActive()) {
      recorderCtrlRef.current.handleVirtualKeyNoteOff(midi);
    }
    waitCtrlRef.current?.handlePlayerNoteOff(midi);
    if (isMidiOutActiveRef.current && midiCtrlRef.current?.sendLiveNoteOff(midi)) {
      return;
    }
    livePianoRef.current?.noteOff(midi);
  }, []);

  const handleLiveSustainChange = useCallback(
    (enabled: boolean) => {
      recorderCtrlRef.current?.handleRawMidiInput({
        timeStamp: performance.now(),
        type: 'cc',
        ch: 0,
        d1: 64,
        d2: enabled ? 127 : 0,
        source: 'virtual',
      });
      if (isMidiOutActiveRef.current && midiCtrlRef.current?.sendLiveSustain(enabled)) {
        return;
      }
      const engine = getLivePiano();
      engine.unlock();
      engine.setSustain(enabled);
    },
    [getLivePiano],
  );

  const handleLiveReleaseAll = useCallback(() => {
    midiCtrlRef.current?.releaseAllTrackedNotes();
    livePianoRef.current?.releaseAll();
  }, []);

  const activeSoundFontName = useMemo(() => {
    if (activeSoundFontId === BUILTIN_SOUNDFONT_ID) return BUILTIN_SOUNDFONT.shortName;
    const cached = soundFontMetas.find((m) => m.id === activeSoundFontId);
    if (cached) return cached.name;
    return findCatalogItem(activeSoundFontId)?.shortName ?? BUILTIN_SOUNDFONT.shortName;
  }, [activeSoundFontId, soundFontMetas]);

  // Auto-restore user's previously chosen custom/downloaded SoundFont once player & prefs are ready
  useEffect(() => {
    if (!playerReady || !prefsLoaded) return;
    const desiredId = prefs.activeSoundFontId || BUILTIN_SOUNDFONT_ID;
    if (desiredId === appliedSfIdRef.current) return;

    let cancelled = false;
    const restore = async () => {
      if (desiredId === BUILTIN_SOUNDFONT_ID) {
        try {
          await scoreRef.current?.loadSoundFont(null);
          if (!cancelled) appliedSfIdRef.current = BUILTIN_SOUNDFONT_ID;
        } catch (err) {
          console.warn('[App] Failed to restore built-in soundfont:', err);
        }
        return;
      }

      setSwitchingSfId(desiredId);
      try {
        const data = await getSoundFontData(desiredId);
        if (cancelled) return;
        if (!data) {
          // Cached file not present on this device (e.g. after importing a backup) -> silently fall back
          appliedSfIdRef.current = BUILTIN_SOUNDFONT_ID;
          updatePrefs({ activeSoundFontId: BUILTIN_SOUNDFONT_ID });
          return;
        }
        await scoreRef.current?.loadSoundFont(new Uint8Array(data));
        if (!cancelled) {
          appliedSfIdRef.current = desiredId;
        }
      } catch (err) {
        console.warn('[App] Failed to restore persisted soundfont:', err);
        if (!cancelled) {
          appliedSfIdRef.current = BUILTIN_SOUNDFONT_ID;
          updatePrefs({ activeSoundFontId: BUILTIN_SOUNDFONT_ID });
          setSfErrorMsg('上次选中的外置音源加载失败，已自动回退到内置轻量钢琴');
        }
      } finally {
        if (!cancelled) setSwitchingSfId(null);
      }
    };

    void restore();
    return () => {
      cancelled = true;
    };
  }, [playerReady, prefsLoaded, prefs.activeSoundFontId, updatePrefs]);

  // Cancel any in-flight soundfont download, toast timer & live piano audio on unmount
  useEffect(() => {
    return () => {
      sfDownloadAbortRef.current?.abort();
      if (sfBannerTimerRef.current) window.clearTimeout(sfBannerTimerRef.current);
      livePianoRef.current?.dispose();
      livePianoRef.current = null;
    };
  }, []);

  const showSwitchedToast = useCallback((name: string) => {
    if (sfBannerTimerRef.current) window.clearTimeout(sfBannerTimerRef.current);
    setSfBanner({ kind: 'switched', name });
    sfBannerTimerRef.current = window.setTimeout(() => {
      setSfBanner((cur) => (cur?.kind === 'switched' ? null : cur));
      sfBannerTimerRef.current = null;
    }, 3800);
  }, []);

  const clearSfFeedback = useCallback(() => {
    setSfStatusMsg(null);
    setSfErrorMsg(null);
  }, []);

  const handleSelectSoundFont = useCallback(
    async (id: string) => {
      clearSfFeedback();
      setSwitchingSfId(id);
      try {
        if (id === BUILTIN_SOUNDFONT_ID) {
          await scoreRef.current?.loadSoundFont(null);
          appliedSfIdRef.current = BUILTIN_SOUNDFONT_ID;
          updatePrefs({ activeSoundFontId: BUILTIN_SOUNDFONT_ID, autoSoundFontDeclined: true });
          setSfBanner(null);
          setSfStatusMsg(`已切换为「${BUILTIN_SOUNDFONT.name}」`);
          return;
        }

        const data = await getSoundFontData(id);
        if (!data) {
          setSoundFontMetas(await listSoundFontMetas());
          setSfErrorMsg('该音源缓存不存在，请重新下载或导入');
          return;
        }
        await scoreRef.current?.loadSoundFont(new Uint8Array(data));
        appliedSfIdRef.current = id;
        updatePrefs({ activeSoundFontId: id, autoSoundFontDeclined: false });
        const meta = soundFontMetas.find((m) => m.id === id);
        const label = meta?.name ?? findCatalogItem(id)?.name ?? '外置钢琴音源';
        setSfBanner((cur) => (cur?.kind === 'ready-while-playing' ? null : cur));
        setSfStatusMsg(`已启用「${label}」，点击上方「试听当前音色」即可感受变化`);
      } catch (err) {
        setSfErrorMsg(err instanceof Error ? err.message : '音源切换失败');
      } finally {
        setSwitchingSfId(null);
      }
    },
    [clearSfFeedback, soundFontMetas, updatePrefs],
  );

  const handleDownloadCatalogSoundFont = useCallback(
    async (item: SoundFontCatalogItem, options?: { auto?: boolean; showBanner?: boolean }) => {
      const isAuto = Boolean(options?.auto);
      const showProgressBanner = isAuto || Boolean(options?.showBanner);
      clearSfFeedback();
      if (sfBannerTimerRef.current) {
        window.clearTimeout(sfBannerTimerRef.current);
        sfBannerTimerRef.current = null;
      }
      sfDownloadAbortRef.current?.abort();
      const controller = new AbortController();
      sfDownloadAbortRef.current = controller;
      isAutoDownloadRef.current = isAuto;
      setActiveSfDownload({ id: item.id, loaded: 0, total: item.sizeBytes });
      if (showProgressBanner) {
        setSfBanner({ kind: 'downloading', name: item.shortName, loaded: 0, total: item.sizeBytes });
      } else {
        setSfBanner(null);
      }

      try {
        const buf = await downloadCatalogSoundFont(
          item,
          (progress) => {
            setActiveSfDownload({ id: item.id, loaded: progress.loaded, total: progress.total });
            if (showProgressBanner) {
              setSfBanner({
                kind: 'downloading',
                name: item.shortName,
                loaded: progress.loaded,
                total: progress.total,
              });
            }
          },
          controller.signal,
        );

        const info = inspectSoundFont(new Uint8Array(buf));
        const meta: SoundFontMeta = {
          id: item.id,
          name: item.name,
          fileName: item.fileName,
          format: info.format,
          sizeBytes: buf.byteLength,
          source: 'catalog',
          catalogId: item.id,
          presetName: info.pianoPresetName,
          presetCount: info.presetCount,
          hasPercussion: info.hasPercussion,
          addedAt: Date.now(),
        };
        await saveSoundFont(meta, buf);
        const nextMetas = await listSoundFontMetas();
        setSoundFontMetas(nextMetas);
        setActiveSfDownload(null);

        // If this was a background auto-download and the user is currently playing,
        // avoid interrupting playback — offer a one-click switch or auto-apply on pause.
        if (isAuto && isPlayingRef.current) {
          setSfBanner({ kind: 'ready-while-playing', id: item.id, name: item.shortName });
          setSfStatusMsg(`「${item.name}」已下载完成，暂停播放后将自动切换`);
          return;
        }

        if (scoreRef.current && playerReady) {
          setSwitchingSfId(item.id);
          await scoreRef.current.loadSoundFont(new Uint8Array(buf));
          appliedSfIdRef.current = item.id;
        }
        updatePrefs({ activeSoundFontId: item.id, autoSoundFontDeclined: false });
        setSfStatusMsg(`已下载并启用「${item.name}」（已缓存在本机，下次离线秒开）`);
        if (showProgressBanner) {
          showSwitchedToast(item.shortName);
        }
      } catch (err) {
        if (controller.signal.aborted) {
          if (showProgressBanner) {
            setSfBanner(null);
          }
          if (isAuto) {
            updatePrefs({ autoSoundFontDeclined: true });
          }
          setSfStatusMsg('已取消音源下载');
        } else {
          if (showProgressBanner) {
            setSfBanner({ kind: 'failed' });
          }
          setSfErrorMsg(
            err instanceof Error
              ? err.message
              : '下载失败，请检查网络或点击「镜像原链」手动下载后本地导入',
          );
        }
      } finally {
        if (sfDownloadAbortRef.current === controller) {
          sfDownloadAbortRef.current = null;
          isAutoDownloadRef.current = false;
        }
        setActiveSfDownload((cur) => (cur?.id === item.id ? null : cur));
        setSwitchingSfId((cur) => (cur === item.id ? null : cur));
      }
    },
    [clearSfFeedback, playerReady, showSwitchedToast, updatePrefs],
  );

  // Progressive default upgrade (Option A): on first visit with built-in SONiVOX and no cached
  // SoundFonts, automatically download the pruned MuseScore 3 Grand Piano SF3 in the background
  // while letting users play immediately with the built-in soundfont.
  useEffect(() => {
    if (!playerReady || !prefsLoaded) return;
    if (autoSfTriggeredRef.current) return;
    if (prefs.autoSoundFontDeclined) return;
    if (activeSoundFontId !== BUILTIN_SOUNDFONT_ID) return;
    if (soundFontMetas.length > 0) return;
    if (scoreRequiresGm) return;
    if (activeSfDownload || switchingSfId) return;

    const rec = findCatalogItem(DEFAULT_RECOMMENDED_SOUNDFONT_ID);
    if (!rec) return;

    autoSfTriggeredRef.current = true;
    const navConn = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
    if (navConn?.saveData) {
      setSfBanner({ kind: 'save-data' });
      return;
    }

    void handleDownloadCatalogSoundFont(rec, { auto: true });
  }, [
    activeSfDownload,
    activeSoundFontId,
    handleDownloadCatalogSoundFont,
    playerReady,
    prefs.autoSoundFontDeclined,
    prefsLoaded,
    scoreRequiresGm,
    soundFontMetas.length,
    switchingSfId,
  ]);

  // If background auto-download finished while user was playing, seamlessly switch once playback pauses
  useEffect(() => {
    if (isPlaying || recorderState.active || replayState.playing) return;
    if (sfBanner?.kind !== 'ready-while-playing') return;
    const { id, name } = sfBanner;
    void handleSelectSoundFont(id).then(() => {
      showSwitchedToast(name);
    });
  }, [
    isPlaying,
    recorderState.active,
    replayState.playing,
    sfBanner,
    handleSelectSoundFont,
    showSwitchedToast,
  ]);

  const handleCancelSoundFontDownload = useCallback(() => {
    if (isAutoDownloadRef.current) {
      updatePrefs({ autoSoundFontDeclined: true });
      setSfBanner(null);
    }
    sfDownloadAbortRef.current?.abort();
  }, [updatePrefs]);

  const handleImportLocalSoundFont = useCallback(
    async (file: File) => {
      clearSfFeedback();
      const id = generateSoundFontId();
      setSwitchingSfId(id);
      let saved = false;
      try {
        const buf = await file.arrayBuffer();
        const info = inspectSoundFont(new Uint8Array(buf));
        const displayName = file.name.replace(/\.(sf2|sf3)$/i, '') || '本地钢琴音源';
        const meta: SoundFontMeta = {
          id,
          name: displayName,
          fileName: file.name,
          format: info.format,
          sizeBytes: buf.byteLength,
          source: 'custom',
          presetName: info.pianoPresetName,
          presetCount: info.presetCount,
          hasPercussion: info.hasPercussion,
          addedAt: Date.now(),
        };

        if (scoreRef.current && playerReady) {
          await scoreRef.current.loadSoundFont(new Uint8Array(buf));
          appliedSfIdRef.current = id;
        }
        await saveSoundFont(meta, buf);
        saved = true;
        setSoundFontMetas(await listSoundFontMetas());
        updatePrefs({ activeSoundFontId: id, autoSoundFontDeclined: false });
        setSfBanner(null);
        setSfStatusMsg(`已导入并启用「${displayName}」（预设：${info.pianoPresetName}）`);
      } catch (err) {
        if (saved) {
          await deleteSoundFont(id).catch(() => undefined);
          setSoundFontMetas(await listSoundFontMetas().catch(() => []));
        }
        setSfErrorMsg(err instanceof Error ? err.message : '导入音源失败');
      } finally {
        setSwitchingSfId(null);
      }
    },
    [clearSfFeedback, playerReady, updatePrefs],
  );

  const handleDeleteCachedSoundFont = useCallback(
    async (id: string) => {
      clearSfFeedback();
      const target = soundFontMetas.find((m) => m.id === id);
      await deleteSoundFont(id);
      const remaining = await listSoundFontMetas();
      setSoundFontMetas(remaining);

      if (activeSoundFontId === id) {
        setSwitchingSfId(BUILTIN_SOUNDFONT_ID);
        try {
          if (scoreRef.current && playerReady) {
            await scoreRef.current.loadSoundFont(null);
          }
          appliedSfIdRef.current = BUILTIN_SOUNDFONT_ID;
          updatePrefs({
            activeSoundFontId: BUILTIN_SOUNDFONT_ID,
            autoSoundFontDeclined: true,
          });
        } finally {
          setSwitchingSfId(null);
        }
        setSfBanner(null);
        setSfStatusMsg(`已删除「${target?.name ?? '音源'}」缓存并切回内置轻量钢琴`);
      } else {
        setSfStatusMsg(`已删除「${target?.name ?? '音源'}」本地缓存`);
      }
    },
    [activeSoundFontId, clearSfFeedback, playerReady, soundFontMetas, updatePrefs],
  );

  const showShareNotice = useCallback((kind: 'saved' | 'error', text: string, autoClearMs = 0) => {
    setShareBannerNotice({ kind, text });
    if (shareNoticeTimerRef.current) window.clearTimeout(shareNoticeTimerRef.current);
    if (autoClearMs > 0) {
      shareNoticeTimerRef.current = window.setTimeout(() => {
        setShareBannerNotice(null);
      }, autoClearMs);
    }
  }, []);

  // Debounced live parse & autosave timers for draftAlphaTex edits
  const parseTimerRef = useRef<number | null>(null);
  const saveTimerRef = useRef<number | null>(null);

  // Load a score into the active workspace without mutating saved library state
  const applyScoreToWorkspace = useCallback((target: ScoreRecord) => {
    if (parseTimerRef.current) {
      window.clearTimeout(parseTimerRef.current);
      parseTimerRef.current = null;
    }
    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    scoreRef.current?.stop();
    waitCtrlRef.current?.stop(false);
    stopOriginalBarAudition();
    stopActiveRecording(true, false);
    stopActiveReplay();
    loadedMidiFileRef.current = null;
    setRecordingDrawerOpen(false);
    setIsPlaying(false);
    setLoopRange(null);
    setScoreViewMode('all');
    setTabDisplayMode('score-tab');
    setActiveTrackIndex(0);
    setTrackMixes({});
    setGmHintDismissed(false);
    setEditorMode('read');

    setDraftAlphaTex(target.alphaTex);
    const parsed = parseAlphaTexWithSync(target.alphaTex);
    setDiagnostics(parsed.diagnostics);
    setHasSyntaxError(parsed.hasErrors);
    if (parsed.syncIndex) {
      setValidAlphaTex(target.alphaTex);
      setSyncIndex(parsed.syncIndex);
      const firstBeat = parsed.syncIndex.timeline[0]?.beats[0];
      setSelection(
        firstBeat
          ? buildSelectionFromBeat(parsed.syncIndex, firstBeat, null, 'init')
          : EMPTY_SELECTION,
      );
    } else {
      setSelection(EMPTY_SELECTION);
    }
  }, [stopActiveRecording, stopActiveReplay, stopOriginalBarAudition]);

  // Switch active local library score (exiting any shared preview)
  const selectScoreById = useCallback(
    (id: string, listOverride?: ScoreRecord[]) => {
      const targetList = listOverride ?? scores;
      const target = targetList.find((s) => s.id === id);
      if (!target) return;

      if (sharedPreviewRef.current) {
        sharedPreviewRef.current = null;
        setSharedPreview(null);
        clearShareHashInUrl();
      }
      updatePrefs({ activeScoreId: target.id });
      applyScoreToWorkspace(target);
    },
    [scores, updatePrefs, applyScoreToWorkspace],
  );

  // Decode and enter shared-link preview mode (from URL hash or pasted share link)
  const handleOpenShareLink = useCallback(
    async (rawInput: string) => {
      const decoded = await decodeScoreShareInput(rawInput);
      const now = Date.now();
      const previewScore: ScoreRecord = {
        id: `shared-preview-${now}`,
        title: decoded.title,
        alphaTex: decoded.alphaTex,
        notesMarkdown: decoded.notesMarkdown,
        createdAt: now,
        updatedAt: now,
      };
      const nextPreview: SharedPreviewState = {
        score: previewScore,
        mode: decoded.mode,
        presetId: decoded.presetId,
      };
      pendingShareHashRef.current = false;
      sharedPreviewRef.current = nextPreview;
      setSharedPreview(nextPreview);
      setShareBannerNotice(null);
      applyScoreToWorkspace(previewScore);
    },
    [applyScoreToWorkspace],
  );

  const handleExitSharedPreview = useCallback(() => {
    sharedPreviewRef.current = null;
    setSharedPreview(null);
    setShareBannerNotice(null);
    clearShareHashInUrl();
    const fallback = activeScoreRef.current;
    if (fallback) {
      applyScoreToWorkspace(fallback);
    }
  }, [applyScoreToWorkspace]);

  const handleSaveSharedPreview = useCallback(async () => {
    const preview = sharedPreviewRef.current;
    if (!preview) return;
    const latestTex = draftAlphaTex;
    const now = Date.now();
    const saved: ScoreRecord = {
      id: generateScoreId(),
      title: extractAlphaTexTitle(latestTex) || preview.score.title.trim() || '分享曲谱',
      alphaTex: latestTex,
      notesMarkdown: preview.score.notesMarkdown,
      createdAt: now,
      updatedAt: now,
    };
    await saveScore(saved);
    const nextList = [saved, ...scores];
    setScores(nextList);
    sharedPreviewRef.current = null;
    setSharedPreview(null);
    clearShareHashInUrl();
    updatePrefs({ activeScoreId: saved.id });
    applyScoreToWorkspace(saved);
    showShareNotice('saved', `已将「${saved.title}」保存到本地曲库`, 2800);
  }, [draftAlphaTex, scores, updatePrefs, applyScoreToWorkspace, showShareNotice]);

  // Decode initial URL hash share link and respond to subsequent hash changes
  useEffect(() => {
    let cancelled = false;
    const tryDecodeCurrentHash = () => {
      const hash = window.location.hash;
      if (!hasShareHash(hash)) return;
      pendingShareHashRef.current = true;
      void handleOpenShareLink(hash).catch((err) => {
        if (cancelled) return;
        pendingShareHashRef.current = false;
        const msg = err instanceof Error ? err.message : '分享链接解析失败';
        showShareNotice('error', `${msg}，已显示本地曲库`);
        if (!sharedPreviewRef.current && activeScoreRef.current) {
          applyScoreToWorkspace(activeScoreRef.current);
        }
      });
    };

    tryDecodeCurrentHash();
    window.addEventListener('hashchange', tryDecodeCurrentHash);
    return () => {
      cancelled = true;
      window.removeEventListener('hashchange', tryDecodeCurrentHash);
    };
  }, [handleOpenShareLink, showShareNotice, applyScoreToWorkspace]);

  const handleDraftChange = useCallback(
    (nextText: string) => {
      setDraftAlphaTex(nextText);

      if (parseTimerRef.current) window.clearTimeout(parseTimerRef.current);
      parseTimerRef.current = window.setTimeout(() => {
        const parsed = parseAlphaTexWithSync(nextText);
        setDiagnostics(parsed.diagnostics);
        setHasSyntaxError(parsed.hasErrors);
        if (!parsed.hasErrors && parsed.syncIndex) {
          setValidAlphaTex(nextText);
          setSyncIndex(parsed.syncIndex);
        }
      }, 340);

      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = window.setTimeout(() => {
        const parsedTitle = extractAlphaTexTitle(nextText);
        // While previewing a shared link, keep edits strictly in memory until user clicks Save
        if (sharedPreviewRef.current) {
          setSharedPreview((prev) => {
            if (!prev) return prev;
            const nextScore: ScoreRecord = {
              ...prev.score,
              alphaTex: nextText,
              title: parsedTitle || prev.score.title,
              updatedAt: Date.now(),
            };
            const updatedPreview = { ...prev, score: nextScore };
            sharedPreviewRef.current = updatedPreview;
            return updatedPreview;
          });
          return;
        }

        const current = activeScoreRef.current;
        if (!current) {
          const created: ScoreRecord = {
            id: generateScoreId(),
            title: parsedTitle || '新建钢琴练习',
            alphaTex: nextText,
            notesMarkdown: '',
            createdAt: Date.now(),
            updatedAt: Date.now(),
          };
          setScores((prev) => [created, ...prev]);
          updatePrefs({ activeScoreId: created.id });
          void saveScore(created);
          return;
        }
        if (current.alphaTex === nextText) {
          return;
        }
        const updated: ScoreRecord = {
          ...current,
          alphaTex: nextText,
          title: parsedTitle || current.title,
          remoteLocalModified: current.remoteSourceId ? true : current.remoteLocalModified,
          localDirDirty: current.localDirSourceId ? true : current.localDirDirty,
          updatedAt: Date.now(),
        };
        const nextWithDraft = scoresRef.current.map((s) => (s.id === updated.id ? updated : s));
        scoresRef.current = nextWithDraft;
        setScores(nextWithDraft);
        void saveScore(updated);

        // If editing a score from a mounted local directory with autoWriteBack enabled
        // and readwrite already granted, seamlessly flush back to disk.
        if (updated.localDirSourceId && updated.localDirPath) {
          const dirId = updated.localDirSourceId;
          const relPath = updated.localDirPath;
          const dirCfg = localDirSourcesRef.current.find((d) => d.id === dirId);
          if (dirCfg?.autoWriteBack) {
            void (async () => {
              try {
                const handle = await getLocalDirHandle<FsDirectoryHandle>(dirId);
                if (!handle) return;
                const perm = await queryDirectoryPermission(handle, 'readwrite');
                if (perm !== 'granted') return;
                const written = await writeLocalDirScore(handle, relPath, nextText);
                const latest = scoresRef.current.find((s) => s.id === updated.id);
                if (!latest || latest.alphaTex !== nextText) return;
                const cleanScore: ScoreRecord = {
                  ...latest,
                  localDirDirty: false,
                  localDirLastModified: written.lastModified,
                };
                await saveScore(cleanScore);
                const nextScores = scoresRef.current.map((s) =>
                  s.id === cleanScore.id ? cleanScore : s,
                );
                scoresRef.current = nextScores;
                setScores(nextScores);
                const nextDirs = localDirSourcesRef.current.map((d) =>
                  d.id === dirId
                    ? {
                        ...d,
                        entries: d.entries.map((e) =>
                          e.path === relPath
                            ? { ...e, lastModified: written.lastModified, size: written.size }
                            : e,
                        ),
                      }
                    : d,
                );
                localDirSourcesRef.current = nextDirs;
                setLocalDirSources(nextDirs);
                await saveLocalDirSources(nextDirs);
              } catch (err) {
                console.warn('[App] Auto write-back to local file failed:', err);
              }
            })();
          }
        }
      }, 600);
    },
    [updatePrefs],
  );

  useEffect(() => {
    return () => {
      if (parseTimerRef.current) window.clearTimeout(parseTimerRef.current);
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
      if (volumeToastTimerRef.current) window.clearTimeout(volumeToastTimerRef.current);
      if (shareNoticeTimerRef.current) window.clearTimeout(shareNoticeTimerRef.current);
      if (recordingToastTimerRef.current) window.clearTimeout(recordingToastTimerRef.current);
      stopOriginalBarAudition();
      gitBatchAbortRef.current?.abort();
    };
  }, [stopOriginalBarAudition]);

  // Audition helper that respects track/hand mute states and merges all active voices
  const auditionSelection = useCallback(
    (sel: ActiveSelection, singleHandOnly = false) => {
      const targetTrackIdx = sel.primaryBeat?.trackIndex ?? activeTrackIndexRef.current;
      const mix = getEffectiveTrackMix(trackMixesRef.current, targetTrackIdx);
      const midis: number[] = [];
      if (singleHandOnly && sel.primaryBeat) {
        const staffIdx = sel.primaryBeat.staffIndex;
        const muted =
          (!mix.muted && ((staffIdx === 0 && mix.muteRh) || (staffIdx === 1 && mix.muteLh)));
        if (!muted) {
          for (const n of sel.primaryBeat.notes) midis.push(n.midi);
        }
      } else {
        if (!mix.muteRh) {
          const rhList = sel.rhBeats.length > 0 ? sel.rhBeats : sel.rhBeat ? [sel.rhBeat] : [];
          for (const b of rhList) {
            for (const n of b.notes) midis.push(n.midi);
          }
        }
        if (!mix.muteLh) {
          const lhList = sel.lhBeats.length > 0 ? sel.lhBeats : sel.lhBeat ? [sel.lhBeat] : [];
          for (const b of lhList) {
            for (const n of b.notes) midis.push(n.midi);
          }
        }
      }
      if (midis.length > 0) {
        const targetTrack = syncIndexRef.current?.tracks[targetTrackIdx];
        const isPercussion = Boolean(targetTrack?.isPercussion);
        if (!isPercussion && isMidiOutActiveRef.current && midiCtrlRef.current?.auditionPitches(midis, 520)) {
          return;
        }
        scoreRef.current?.auditionPitches(midis, 520, targetTrack?.program, isPercussion);
      }
    },
    [],
  );

  const focusSelectionOnTrack = useCallback(
    (trackIdx: number, source: ActiveSelection['source'] = 'step') => {
      const idx = syncIndexRef.current;
      if (!idx || !idx.tracks[trackIdx]) return;
      const curBeat = selectionRef.current.primaryBeat;
      const barIdx = curBeat?.barIndex ?? 0;
      const tickInBar = curBeat?.tickInBar ?? 0;
      const rhComp = findCompanionBeats(idx, barIdx, 0, tickInBar, trackIdx);
      const lhComp = findCompanionBeats(idx, barIdx, 1, tickInBar, trackIdx);
      const candidate =
        pickRepresentativeBeat(rhComp) ??
        pickRepresentativeBeat(lhComp) ??
        idx.timeline.find((s) => s.beats.some((b) => b.trackIndex === trackIdx))?.beats.find(
          (b) => b.trackIndex === trackIdx,
        ) ??
        null;
      if (candidate) {
        setSelection(buildSelectionFromBeat(idx, candidate, null, source));
      }
    },
    [],
  );

  const handleScoreViewModeChange = useCallback(
    (mode: ScoreViewMode) => {
      setScoreViewMode(mode);
      if (typeof mode === 'number') {
        setActiveTrackIndex(mode);
        focusSelectionOnTrack(mode, 'init');
      }
    },
    [focusSelectionOnTrack],
  );

  const handleSelectActiveTrack = useCallback(
    (trackIdx: number) => {
      setActiveTrackIndex(trackIdx);
      setScoreViewMode((cur) => (typeof cur === 'number' ? trackIdx : cur));
      focusSelectionOnTrack(trackIdx);
    },
    [focusSelectionOnTrack],
  );

  const handleCycleActiveTrack = useCallback(() => {
    if (tracks.length <= 1) return;
    const next = (safeActiveTrackIndex + 1) % tracks.length;
    handleSelectActiveTrack(next);
  }, [tracks.length, safeActiveTrackIndex, handleSelectActiveTrack]);

  const handleToggleTrackMute = useCallback(
    (trackIdx: number) => {
      const trackInfo = syncIndexRef.current?.tracks[trackIdx];
      setTrackMixes((prev) => {
        const cur = getEffectiveTrackMix(prev, trackIdx);
        const isAllMuted =
          cur.muted || (Boolean(trackInfo?.isTwoHandPiano) && cur.muteRh && cur.muteLh);
        if (isAllMuted) {
          return {
            ...prev,
            [trackIdx]: { ...cur, muted: false, muteRh: false, muteLh: false },
          };
        }
        return {
          ...prev,
          [trackIdx]: { ...cur, muted: true },
        };
      });
    },
    [],
  );

  const handleSoloTrack = useCallback((trackIdx: number) => {
    const allTracks = syncIndexRef.current?.tracks ?? [];
    if (allTracks.length <= 1) return;
    setTrackMixes((prev) => {
      const isTrackAudible = (t: (typeof allTracks)[number]) => {
        const m = getEffectiveTrackMix(prev, t.index);
        return !(m.muted || (t.isTwoHandPiano && m.muteRh && m.muteLh));
      };
      const audible = allTracks.filter(isTrackAudible);
      const alreadySoloed = audible.length === 1 && audible[0].index === trackIdx;
      const next: Record<number, TrackMixState> = { ...prev };
      if (alreadySoloed) {
        // Restore all tracks to audible (preserving individual volumes)
        for (const t of allTracks) {
          const cur = getEffectiveTrackMix(prev, t.index);
          next[t.index] = { ...cur, muted: false, muteRh: false, muteLh: false };
        }
      } else {
        for (const t of allTracks) {
          const cur = getEffectiveTrackMix(prev, t.index);
          if (t.index === trackIdx) {
            const bothHandsMuted = t.isTwoHandPiano && cur.muteRh && cur.muteLh;
            next[t.index] = {
              ...cur,
              muted: false,
              muteRh: bothHandsMuted ? false : cur.muteRh,
              muteLh: bothHandsMuted ? false : cur.muteLh,
            };
          } else {
            next[t.index] = { ...cur, muted: true };
          }
        }
      }
      return next;
    });
  }, []);

  const handleTrackVolumeChange = useCallback((trackIdx: number, volume: number) => {
    const clamped = Math.round(Math.max(0, Math.min(1, volume)) * 20) / 20;
    setTrackMixes((prev) => {
      const cur = getEffectiveTrackMix(prev, trackIdx);
      return { ...prev, [trackIdx]: { ...cur, volume: clamped } };
    });
  }, []);

  const handleToggleTrackHandMute = useCallback((trackIdx: number, hand: 'rh' | 'lh') => {
    setTrackMixes((prev) => {
      const cur = getEffectiveTrackMix(prev, trackIdx);
      if (cur.muted) {
        // Unmuting one hand from a wholly muted track: enable only that hand, keep the other muted
        return {
          ...prev,
          [trackIdx]: {
            ...cur,
            muted: false,
            muteRh: hand === 'rh' ? false : true,
            muteLh: hand === 'lh' ? false : true,
          },
        };
      }
      const nextRh = hand === 'rh' ? !cur.muteRh : cur.muteRh;
      const nextLh = hand === 'lh' ? !cur.muteLh : cur.muteLh;
      return {
        ...prev,
        [trackIdx]: { ...cur, muteRh: nextRh, muteLh: nextLh },
      };
    });
  }, []);

  const handleResetAllMixes = useCallback(() => {
    setTrackMixes({});
  }, []);

  // Unified Play / Pause handler (routes to Wait Mode sequencer when Wait Mode is enabled)
  const handlePlayPause = useCallback(() => {
    metronomeRef.current?.unlock();
    stopOriginalBarAudition();
    stopActiveRecording(true, false);
    stopActiveReplay();
    if (waitModeEnabledRef.current) {
      if (waitCtrlRef.current?.isActive()) {
        waitCtrlRef.current.pause();
      } else {
        if (isPlayingRef.current) {
          scoreRef.current?.pause();
        }
        if (!isMidiOutActiveRef.current) {
          getLivePiano().unlock();
        }
        const startTick = selectionRef.current.primaryBeat?.absoluteTick ?? 0;
        waitCtrlRef.current?.start(startTick);
      }
      return;
    }
    scoreRef.current?.playPause();
  }, [getLivePiano, stopActiveRecording, stopActiveReplay, stopOriginalBarAudition]);

  const handleStartRecording = useCallback(() => {
    const idx = syncIndexRef.current;
    if (!idx || idx.barCount === 0) return;

    stopOriginalBarAudition();
    if (isPlayingRef.current) {
      scoreRef.current?.pause();
    }
    if (waitCtrlRef.current?.isActive()) {
      waitCtrlRef.current.stop(false);
    }
    stopActiveReplay();
    setRecordingDrawerOpen(false);
    setEditorMode('read');

    metronomeRef.current?.unlock();
    if (!isMidiOutActiveRef.current) {
      getLivePiano().unlock();
    }

    suppressAutoOpenDrawerRef.current = false;
    recorderCtrlRef.current?.updateConfig({
      scoreId: recordingScoreIdRef.current ?? 'default-score',
      scoreTitle:
        displayedScore?.title ?? (extractAlphaTexTitle(validAlphaTex) || '未命名曲谱'),
      scoreHash: currentScoreHash,
      targetTrackIndex: safeActiveTrackIndex,
      trackName: activeTrack?.name ?? 'Piano',
      instrumentFamily: activeTrack?.instrumentFamily ?? 'piano',
      handTarget: recordingHandTarget,
      accompanimentChannels: recordingAccompanimentChannels,
      tempoRate: prefs.tempoRate,
      countInEnabled,
      metronomeEnabled,
      loopRange,
      inputDeviceName: recordingInputDeviceName,
    });
    recorderCtrlRef.current?.start();
  }, [
    activeTrack?.instrumentFamily,
    activeTrack?.name,
    countInEnabled,
    currentScoreHash,
    displayedScore?.title,
    getLivePiano,
    loopRange,
    metronomeEnabled,
    prefs.tempoRate,
    recordingAccompanimentChannels,
    recordingHandTarget,
    recordingInputDeviceName,
    safeActiveTrackIndex,
    stopActiveReplay,
    stopOriginalBarAudition,
    validAlphaTex,
  ]);

  const handleToggleRecord = useCallback(() => {
    if (recorderCtrlRef.current?.isActive()) {
      stopActiveRecording(true, true);
      return;
    }
    handleStartRecording();
  }, [handleStartRecording, stopActiveRecording]);

  const handlePlayPauseReplay = useCallback(
    (take: PracticeTake) => {
      stopOriginalBarAudition();
      if (replayStateRef.current.takeId === take.id) {
        if (replayStateRef.current.playing) {
          replayCtrlRef.current?.pause();
          return;
        }
        if (isPlayingRef.current) scoreRef.current?.pause();
        if (waitCtrlRef.current?.isActive()) waitCtrlRef.current.stop(false);
        stopActiveRecording(true, false);
        getLivePiano().unlock();
        replayCtrlRef.current?.resume();
        return;
      }

      if (isPlayingRef.current) scoreRef.current?.pause();
      if (waitCtrlRef.current?.isActive()) waitCtrlRef.current.stop(false);
      stopActiveRecording(true, false);
      getLivePiano().unlock();
      lastReplayBeatKeyRef.current = null;
      const accChannels = computeWaitAccompanimentChannels(
        midiChannelLayout,
        trackMixesRef.current,
        take.trackIndex,
        take.handTarget === 'single' ? 'both' : take.handTarget,
      );
      replayCtrlRef.current?.loadScoreMidi(loadedMidiFileRef.current, accChannels);
      replayCtrlRef.current?.play(take);
    },
    [getLivePiano, midiChannelLayout, stopActiveRecording, stopOriginalBarAudition],
  );

  const handleStopReplay = useCallback(() => {
    stopActiveReplay();
  }, [stopActiveReplay]);

  const handleSeekReplay = useCallback(
    (ms: number) => {
      if (!selectedTake) return;
      if (replayStateRef.current.takeId !== selectedTake.id) return;
      lastReplayBeatKeyRef.current = null;
      replayCtrlRef.current?.seek(ms);
    },
    [selectedTake],
  );

  const handleSelectTake = useCallback(
    (takeId: string) => {
      if (replayStateRef.current.playing && replayStateRef.current.takeId !== takeId) {
        stopActiveReplay();
      }
      setSelectedTakeId(takeId);
    },
    [stopActiveReplay],
  );

  const handleToggleTakeFavorite = useCallback((takeId: string) => {
    const existing = takesRef.current.find((t) => t.id === takeId);
    if (!existing) return;
    const nextFav = !existing.favorite;
    setTakes((prev) => prev.map((t) => (t.id === takeId ? { ...t, favorite: nextFav } : t)));
    void updateTake(takeId, { favorite: nextFav }).catch((err) => {
      console.warn('[App] updateTake favorite failed:', err);
    });
  }, []);

  const handleUpdateTakeNote = useCallback((takeId: string, note: string) => {
    setTakes((prev) => prev.map((t) => (t.id === takeId ? { ...t, userNote: note } : t)));
    void updateTake(takeId, { userNote: note }).catch((err) => {
      console.warn('[App] updateTake userNote failed:', err);
    });
  }, []);

  const handleDeleteTake = useCallback(
    (takeId: string) => {
      if (replayStateRef.current.takeId === takeId) {
        stopActiveReplay();
      }
      void deleteTake(takeId).catch((err) => {
        console.warn('[App] deleteTake failed:', err);
      });
      setTakes((prev) => {
        const remaining = prev.filter((t) => t.id !== takeId);
        setSelectedTakeId((cur) => (cur === takeId ? (remaining[0]?.id ?? null) : cur));
        return remaining;
      });
    },
    [stopActiveReplay],
  );

  const handleCopyAiReport = useCallback(
    async (take: PracticeTake, analysis: TakeAnalysisResult): Promise<boolean> => {
      const idx = syncIndexRef.current;
      const summaryForTake = idx
        ? take.id === selectedTakeRef.current?.id
          ? stubbornSummary
          : aggregateStubbornIssues(takesRef.current, take, idx)
        : null;
      const md = buildAiReviewMarkdown(take, analysis, validAlphaTex, idx, summaryForTake);
      return copyTextToClipboard(md);
    },
    [validAlphaTex, stubbornSummary],
  );

  const handleExportTakeMarkdown = useCallback(
    (take: PracticeTake, analysis: TakeAnalysisResult) => {
      const idx = syncIndexRef.current;
      const summaryForTake = idx
        ? take.id === selectedTakeRef.current?.id
          ? stubbornSummary
          : aggregateStubbornIssues(takesRef.current, take, idx)
        : null;
      const md = buildAiReviewMarkdown(take, analysis, validAlphaTex, idx, summaryForTake);
      const safeTitle = sanitizeFileName(take.scoreTitle || displayedScore?.title || 'resona');
      triggerFileDownload(
        md,
        `${safeTitle}-take${take.takeNumber}-复盘.md`,
        'text/markdown;charset=utf-8',
      );
    },
    [validAlphaTex, displayedScore?.title, stubbornSummary],
  );

  const handleExportTakeMidi = useCallback(
    (take: PracticeTake, includeReference: boolean) => {
      const accChannels = computeWaitAccompanimentChannels(
        midiChannelLayout,
        trackMixesRef.current,
        take.trackIndex,
        take.handTarget === 'single' ? 'both' : take.handTarget,
      );
      const bytes = exportTakeToStandardMidi(take, {
        referenceMidiFile: loadedMidiFileRef.current,
        includeReferenceTrack: includeReference,
        accompanimentChannels: accChannels,
      });
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const blob = new Blob([copy.buffer], { type: 'audio/midi' });
      const url = URL.createObjectURL(blob);
      const safeTitle = sanitizeFileName(take.scoreTitle || displayedScore?.title || 'resona');
      const a = document.createElement('a');
      a.href = url;
      a.download = `${safeTitle}-take${take.takeNumber}.mid`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    },
    [midiChannelLayout, displayedScore?.title],
  );

  const handleAuditionBarRecorded = useCallback(
    (barIndex: number) => {
      const take = selectedTakeRef.current ?? takesRef.current[0] ?? null;
      const idx = syncIndexRef.current;
      if (!take || !idx || barIndex < 0 || barIndex >= idx.barCount) return;

      const barStartTick = idx.barStartTicks[barIndex] ?? 0;
      const barEndTick = idx.barEndTicks[barIndex] ?? barStartTick;
      if (barEndTick <= barStartTick) return;

      const barStartMs = tickToRelativeMs(barStartTick, take.clock);
      const barEndMs = tickToRelativeMs(barEndTick, take.clock);
      if (barEndMs <= 0 || barStartMs > take.durationMs + 200) {
        showRecordingToast('warn', `当前录制未包含 M${barIndex + 1} 的演奏数据`, 2600);
        return;
      }

      stopOriginalBarAudition();
      if (isPlayingRef.current) scoreRef.current?.pause();
      if (waitCtrlRef.current?.isActive()) waitCtrlRef.current.stop(false);
      stopActiveRecording(true, false);
      getLivePiano().unlock();
      lastReplayBeatKeyRef.current = null;

      const accChannels = computeWaitAccompanimentChannels(
        midiChannelLayoutRef.current,
        trackMixesRef.current,
        take.trackIndex,
        take.handTarget === 'single' ? 'both' : take.handTarget,
      );
      replayCtrlRef.current?.loadScoreMidi(loadedMidiFileRef.current, accChannels);
      const started = replayCtrlRef.current?.play(take, {
        startMs: Math.max(0, barStartMs - 60),
        endMs: barEndMs + 180,
        speedRate: 1,
        outputTarget: replayStateRef.current.outputTarget,
        withAccompaniment: replayStateRef.current.withAccompaniment,
      });
      if (!started) {
        showRecordingToast('warn', `M${barIndex + 1} 暂无可回放的实弹音符`, 2400);
      }
    },
    [getLivePiano, showRecordingToast, stopActiveRecording, stopOriginalBarAudition],
  );

  const handleAuditionBarOriginal = useCallback(
    (barIndex: number) => {
      const idx = syncIndexRef.current;
      if (!idx || barIndex < 0 || barIndex >= idx.barCount) return;

      const barStartTick = idx.barStartTicks[barIndex] ?? 0;
      const barEndTick = idx.barEndTicks[barIndex] ?? barStartTick;
      if (barEndTick <= barStartTick) return;

      stopOriginalBarAudition();
      if (isPlayingRef.current) scoreRef.current?.pause();
      if (waitCtrlRef.current?.isActive()) waitCtrlRef.current.stop(false);
      stopActiveRecording(true, false);
      stopActiveReplay();

      const take = selectedTakeRef.current;
      const targetTrackIndex = take ? take.trackIndex : activeTrackIndexRef.current;
      const tempoRate = take?.tempoRate ?? tempoRateRef.current;
      const barClock = extractClockFromMidiFile(
        idx,
        loadedMidiFileRef.current,
        { startBar: barIndex, endBar: barIndex },
        tempoRate,
      );
      const barDurMs = Math.max(200, tickToRelativeMs(barEndTick, barClock));

      const layout = midiChannelLayoutRef.current;
      const trackGroup = layout?.tracks.find((g) => g.trackIndex === targetTrackIndex) ?? null;
      let allowedChannels: Set<number> | null = null;
      if (trackGroup) {
        const mix = getEffectiveTrackMix(trackMixesRef.current, targetTrackIndex);
        if (trackGroup.isTwoHand) {
          if (take?.handTarget === 'rh' && !replayStateRef.current.withAccompaniment) {
            allowedChannels = new Set(trackGroup.rhChannels);
          } else if (take?.handTarget === 'lh' && !replayStateRef.current.withAccompaniment) {
            allowedChannels = new Set(trackGroup.lhChannels);
          } else {
            const unmuted: number[] = [];
            if (!mix.muted && !mix.muteRh) unmuted.push(...trackGroup.rhChannels);
            if (!mix.muted && !mix.muteLh) unmuted.push(...trackGroup.lhChannels);
            allowedChannels = new Set(unmuted.length > 0 ? unmuted : trackGroup.allChannels);
          }
        } else {
          allowedChannels = new Set(trackGroup.allChannels);
        }
      }

      interface ScheduledOrigNote {
        pitch: number;
        vel01: number;
        startTick: number;
        startMs: number;
        endMs: number;
      }
      const notesToPlay: ScheduledOrigNote[] = [];
      const midiFile = loadedMidiFileRef.current;
      if (midiFile?.events && midiFile.events.length > 0) {
        const NOTE_ON = alphaTab.midi.MidiEventType.NoteOn;
        const NOTE_OFF = alphaTab.midi.MidiEventType.NoteOff;
        const openByKey = new Map<
          string,
          Array<{ pitch: number; vel01: number; startTick: number }>
        >();

        for (const ev of midiFile.events) {
          if (ev.type === NOTE_ON) {
            const nEv = ev as alphaTab.midi.NoteOnEvent;
            if (nEv.channel === PERCUSSION_CHANNEL) continue;
            if (allowedChannels && !allowedChannels.has(nEv.channel)) continue;
            const key = `${nEv.channel}:${nEv.noteKey}`;
            if (nEv.noteVelocity <= 0) {
              const started = openByKey.get(key)?.shift();
              if (started) {
                const startMs = Math.max(0, tickToRelativeMs(started.startTick, barClock));
                const endTick = Math.max(started.startTick + 30, Math.min(nEv.tick, barEndTick));
                const endMs = Math.max(startMs + 50, tickToRelativeMs(endTick, barClock));
                notesToPlay.push({
                  pitch: started.pitch,
                  vel01: started.vel01,
                  startTick: started.startTick,
                  startMs,
                  endMs,
                });
              }
            } else if (nEv.tick >= barStartTick && nEv.tick < barEndTick) {
              let q = openByKey.get(key);
              if (!q) {
                q = [];
                openByKey.set(key, q);
              }
              const trackVol = channelVolumesRef.current[nEv.channel] ?? 1;
              const vel01 = Math.max(0.12, Math.min(1, (nEv.noteVelocity / 127) * 0.9 * trackVol));
              q.push({ pitch: nEv.noteKey, vel01, startTick: nEv.tick });
            }
          } else if (ev.type === NOTE_OFF) {
            const nEv = ev as alphaTab.midi.NoteOffEvent;
            if (nEv.channel === PERCUSSION_CHANNEL) continue;
            if (allowedChannels && !allowedChannels.has(nEv.channel)) continue;
            const key = `${nEv.channel}:${nEv.noteKey}`;
            const started = openByKey.get(key)?.shift();
            if (started) {
              const startMs = Math.max(0, tickToRelativeMs(started.startTick, barClock));
              const endTick = Math.max(started.startTick + 30, Math.min(nEv.tick, barEndTick));
              const endMs = Math.max(startMs + 50, tickToRelativeMs(endTick, barClock));
              notesToPlay.push({
                pitch: started.pitch,
                vel01: started.vel01,
                startTick: started.startTick,
                startMs,
                endMs,
              });
            }
          }
        }

        for (const q of openByKey.values()) {
          for (const started of q) {
            const startMs = Math.max(0, tickToRelativeMs(started.startTick, barClock));
            const endMs = Math.max(startMs + 50, barDurMs);
            notesToPlay.push({
              pitch: started.pitch,
              vel01: started.vel01,
              startTick: started.startTick,
              startMs,
              endMs,
            });
          }
        }
      }

      if (notesToPlay.length === 0) {
        for (const step of idx.timeline) {
          if (step.barIndex !== barIndex) continue;
          for (const beat of step.beats) {
            if (beat.trackIndex !== targetTrackIndex || beat.isRest || beat.isGrace) continue;
            if (
              take?.handTarget === 'rh' &&
              !replayStateRef.current.withAccompaniment &&
              beat.staffIndex === 1
            ) {
              continue;
            }
            if (
              take?.handTarget === 'lh' &&
              !replayStateRef.current.withAccompaniment &&
              beat.staffIndex === 0
            ) {
              continue;
            }
            const startMs = Math.max(0, tickToRelativeMs(beat.absoluteTick, barClock));
            const endTick = Math.min(
              barEndTick,
              beat.absoluteTick + Math.max(60, beat.playbackDuration),
            );
            const endMs = Math.max(startMs + 50, tickToRelativeMs(endTick, barClock));
            for (const n of beat.notes) {
              if (n.isTieDestination || !Number.isFinite(n.midi)) continue;
              notesToPlay.push({
                pitch: n.midi,
                vel01: 0.78,
                startTick: beat.absoluteTick,
                startMs,
                endMs,
              });
            }
          }
        }
      }

      // Position score cursor on barStartTick before triggering audio
      scoreRef.current?.seekToTick(barStartTick);

      const useMidiOut = isMidiOutActiveRef.current;
      origAuditionUsedMidiRef.current = useMidiOut;
      if (!useMidiOut) {
        scoreRef.current?.remindIosAudio();
        getLivePiano().unlock();
      }

      const triggerNoteOn = (pitch: number, vel01: number, tick: number) => {
        const counts = origAuditionPitchCountsRef.current;
        counts.set(pitch, (counts.get(pitch) ?? 0) + 1);
        if (useMidiOut) {
          midiCtrlRef.current?.sendLiveNoteOn(pitch, vel01);
        } else {
          getLivePiano().noteOn(pitch, vel01);
        }
        scoreRef.current?.syncCursorTick(tick);
      };

      const triggerNoteOff = (pitch: number) => {
        const counts = origAuditionPitchCountsRef.current;
        const next = (counts.get(pitch) ?? 0) - 1;
        if (next <= 0) {
          counts.delete(pitch);
          if (useMidiOut) {
            midiCtrlRef.current?.sendLiveNoteOff(pitch);
          } else {
            livePianoRef.current?.noteOff(pitch);
          }
        } else {
          counts.set(pitch, next);
        }
      };

      let maxEndMs = barDurMs;
      for (const note of notesToPlay) {
        const onDelay = Math.max(0, Math.round(note.startMs));
        const offDelay = Math.max(onDelay + 45, Math.round(note.endMs));
        if (offDelay > maxEndMs) maxEndMs = offDelay;

        if (onDelay <= 4) {
          triggerNoteOn(note.pitch, note.vel01, note.startTick);
        } else {
          const onTimer = window.setTimeout(() => {
            triggerNoteOn(note.pitch, note.vel01, note.startTick);
          }, onDelay);
          origAuditionTimersRef.current.push(onTimer);
        }

        const offTimer = window.setTimeout(() => {
          triggerNoteOff(note.pitch);
        }, offDelay);
        origAuditionTimersRef.current.push(offTimer);
      }

      const finishTimer = window.setTimeout(() => {
        stopOriginalBarAudition();
      }, Math.round(maxEndMs) + 100);
      origAuditionTimersRef.current.push(finishTimer);
    },
    [getLivePiano, stopActiveRecording, stopActiveReplay, stopOriginalBarAudition],
  );

  const handleAuditionNotePitch = useCallback(
    (midi: number) => {
      if (!Number.isFinite(midi) || midi < 21 || midi > 108) return;
      if (isMidiOutActiveRef.current && midiCtrlRef.current?.auditionPitches([midi], 620)) {
        return;
      }
      if (pitchAuditionRef.current) {
        window.clearTimeout(pitchAuditionRef.current.timer);
        livePianoRef.current?.noteOff(pitchAuditionRef.current.midi);
        pitchAuditionRef.current = null;
      }
      scoreRef.current?.remindIosAudio();
      const engine = getLivePiano();
      engine.unlock();
      engine.noteOn(midi, 0.82);
      const timer = window.setTimeout(() => {
        livePianoRef.current?.noteOff(midi);
        if (pitchAuditionRef.current?.timer === timer) {
          pitchAuditionRef.current = null;
        }
      }, 620);
      pitchAuditionRef.current = { midi, timer };
    },
    [getLivePiano],
  );

  const handleJumpToBar = useCallback((barIndex: number) => {
    setRecordingDrawerOpen(false);
    const idx = syncIndexRef.current;
    if (!idx || idx.barCount === 0) return;
    const clamped = Math.max(0, Math.min(barIndex, idx.barCount - 1));
    const barStartTick = idx.barStartTicks[clamped] ?? 0;
    const step = idx.timeline.find((s) => s.barIndex === clamped);
    if (step) {
      const trackBeats = step.beats.filter((b) => b.trackIndex === activeTrackIndexRef.current);
      const pool = trackBeats.length > 0 ? trackBeats : step.beats;
      const preferred = pool.find((b) => b.staffIndex === 0 && !b.isRest) ?? pool[0];
      if (preferred) {
        setSelection(buildSelectionFromBeat(idx, preferred, null, 'step'));
      }
    }
    scoreRef.current?.seekToTick(barStartTick);
  }, []);

  const handlePracticeBarRange = useCallback(
    (range: LoopRange) => {
      stopOriginalBarAudition();
      stopActiveReplay();
      setLoopRange(range);
      setRecordingDrawerOpen(false);
      const idx = syncIndexRef.current;
      if (idx) {
        const clampedStart = Math.max(0, Math.min(range.startBar, Math.max(0, idx.barCount - 1)));
        const targetTick = idx.barStartTicks[clampedStart] ?? 0;
        const step = idx.timeline.find((s) => s.barIndex === clampedStart);
        if (step) {
          const trackBeats = step.beats.filter((b) => b.trackIndex === activeTrackIndexRef.current);
          const pool = trackBeats.length > 0 ? trackBeats : step.beats;
          const preferred = pool.find((b) => b.staffIndex === 0 && !b.isRest) ?? pool[0];
          if (preferred) {
            setSelection(buildSelectionFromBeat(idx, preferred, null, 'step'));
          }
        }
        scoreRef.current?.seekToTick(targetTick);
      }
      const rangeLabel =
        range.startBar === range.endBar
          ? `M${range.startBar + 1}`
          : `M${range.startBar + 1}–M${range.endBar + 1}`;
      showRecordingToast('info', `已将 ${rangeLabel} 设为 A–B 循环，点击录制或播放即可重练`, 4200);
    },
    [showRecordingToast, stopActiveReplay, stopOriginalBarAudition],
  );

  const handleToggleWaitMode = useCallback(() => {
    const next = !waitModeEnabledRef.current;
    if (next) {
      stopOriginalBarAudition();
      stopActiveRecording(true, false);
      stopActiveReplay();
      const allTracks = syncIndexRef.current?.tracks ?? [];
      const curTrack = allTracks[activeTrackIndexRef.current];
      if (curTrack?.isPercussion) {
        const firstMelodic = allTracks.find((t) => !t.isPercussion);
        if (!firstMelodic) return;
        setActiveTrackIndex(firstMelodic.index);
        setScoreViewMode((cur) => (typeof cur === 'number' ? firstMelodic.index : cur));
        focusSelectionOnTrack(firstMelodic.index);
      }
      if (isPlayingRef.current) {
        scoreRef.current?.pause();
      }
      updatePrefs({
        waitModeEnabled: true,
        ...(prefs.keyboardVisible ? {} : { keyboardVisible: true }),
      });
    } else {
      waitCtrlRef.current?.stop(false);
      updatePrefs({ waitModeEnabled: false });
    }
  }, [
    focusSelectionOnTrack,
    prefs.keyboardVisible,
    stopActiveRecording,
    stopActiveReplay,
    stopOriginalBarAudition,
    updatePrefs,
  ]);

  const handleWaitHandModeChange = useCallback(
    (mode: WaitHandMode) => {
      updatePrefs({ waitHandMode: mode });
      const targetIdx = activeTrackIndexRef.current;
      if (activeTrackIsTwoHand) {
        if (mode === 'rh') {
          setTrackMixes((prev) => ({
            ...prev,
            [targetIdx]: {
              ...getEffectiveTrackMix(prev, targetIdx),
              muted: false,
              muteRh: true,
              muteLh: false,
            },
          }));
        } else if (mode === 'lh') {
          setTrackMixes((prev) => ({
            ...prev,
            [targetIdx]: {
              ...getEffectiveTrackMix(prev, targetIdx),
              muted: false,
              muteRh: false,
              muteLh: true,
            },
          }));
        } else if (mode === 'both' && isMultiTrack) {
          setTrackMixes((prev) => ({
            ...prev,
            [targetIdx]: {
              ...getEffectiveTrackMix(prev, targetIdx),
              muted: true,
              muteRh: false,
              muteLh: false,
            },
          }));
        }
      }
    },
    [activeTrackIsTwoHand, isMultiTrack, updatePrefs],
  );

  // 1. Score -> Text & Keyboard sync (single tap on staff)
  const handleSelectFromScore = useCallback(
    (beatKey: string, noteKey: string | null) => {
      if (!syncIndex || recorderCtrlRef.current?.isActive()) return;
      const beat = syncIndex.beatByKey.get(beatKey);
      if (!beat) return;
      if (beat.trackIndex !== activeTrackIndexRef.current) {
        setActiveTrackIndex(beat.trackIndex);
      }
      if (waitCtrlRef.current?.isActive()) {
        waitCtrlRef.current.seekToTick(beat.absoluteTick);
        return;
      }
      const nextSel = buildSelectionFromBeat(syncIndex, beat, noteKey, 'score');
      setSelection(nextSel);
      scoreRef.current?.seekToTick(beat.absoluteTick);
      if (!isPlaying) {
        auditionSelection(nextSel, false);
      }
    },
    [syncIndex, isPlaying, auditionSelection],
  );

  // Double tap on staff -> start continuous playback (or Wait Mode) from that beat
  const handleDoubleTapFromScore = useCallback(
    (beatKey: string, tick: number) => {
      metronomeRef.current?.unlock();
      stopOriginalBarAudition();
      stopActiveRecording(true, false);
      stopActiveReplay();
      if (syncIndex) {
        const beat = syncIndex.beatByKey.get(beatKey);
        if (beat) {
          if (beat.trackIndex !== activeTrackIndexRef.current) {
            setActiveTrackIndex(beat.trackIndex);
          }
          setSelection(buildSelectionFromBeat(syncIndex, beat, null, 'score'));
        }
      }
      if (waitModeEnabledRef.current) {
        if (isPlayingRef.current) scoreRef.current?.pause();
        if (!isMidiOutActiveRef.current) getLivePiano().unlock();
        waitCtrlRef.current?.start(tick);
        return;
      }
      scoreRef.current?.playFromTick(tick);
    },
    [syncIndex, getLivePiano, stopActiveRecording, stopActiveReplay, stopOriginalBarAudition],
  );

  // 2. Text -> Score & Keyboard sync (tap token in Read mode, or move cursor in Edit mode)
  const handleSelectFromText = useCallback(
    (offset: number) => {
      if (!syncIndex) return;
      const hit = findSyncAtOffset(syncIndex, offset);
      if (!hit.beat) return;
      if (hit.beat.trackIndex !== activeTrackIndexRef.current) {
        setActiveTrackIndex(hit.beat.trackIndex);
      }
      const nextSel = buildSelectionFromBeat(syncIndex, hit.beat, hit.note?.key ?? null, 'text');
      setSelection(nextSel);
      scoreRef.current?.seekToTick(hit.beat.absoluteTick);
      if (editorMode === 'read' && !isPlaying) {
        scoreRef.current?.unlockAudio();
        auditionSelection(nextSel, true);
      }
    },
    [syncIndex, editorMode, isPlaying, auditionSelection],
  );

  // 3. Playback -> Score + Text + Keyboard sync (full multi-track & multi-voice support)
  const handlePlaybackBeatsChange = useCallback(
    (beatKeys: string[]) => {
      if (!syncIndex) return;
      const matched = beatKeys
        .map((k) => syncIndex.beatByKey.get(k))
        .filter((b): b is BeatSyncEntry => Boolean(b));
      if (matched.length === 0) return;

      // Determine latest active musical position to include any sustained voices still sounding
      let refBeat = matched[0];
      for (const b of matched) {
        if (b.absoluteTick > refBeat.absoluteTick) refBeat = b;
      }

      const focusTrackIdx = activeTrackIndexRef.current;
      const focusTrackInfo = syncIndex.tracks[focusTrackIdx] ?? syncIndex.tracks[0];
      const focusIsTwoHand = Boolean(focusTrackInfo?.isTwoHandPiano);

      const matchedForFocus = matched.filter((b) => b.trackIndex === focusTrackIdx);
      const matchedRh = matchedForFocus.filter((b) => b.staffIndex === 0);
      const matchedLh = focusIsTwoHand ? matchedForFocus.filter((b) => b.staffIndex === 1) : [];

      // Merge exact matched beats with any sustained companion voices on the focused track at the same tick
      const rhComp = findCompanionBeats(
        syncIndex,
        refBeat.barIndex,
        0,
        refBeat.tickInBar,
        focusTrackIdx,
      );
      const rhByVoice = new Map<number, BeatSyncEntry>();
      for (const b of rhComp) rhByVoice.set(b.voiceIndex, b);
      for (const b of matchedRh) rhByVoice.set(b.voiceIndex, b);
      const rhBeats = Array.from(rhByVoice.values()).sort((a, b) => a.voiceIndex - b.voiceIndex);

      let lhBeats: BeatSyncEntry[] = [];
      if (focusIsTwoHand) {
        const lhComp = findCompanionBeats(
          syncIndex,
          refBeat.barIndex,
          1,
          refBeat.tickInBar,
          focusTrackIdx,
        );
        const lhByVoice = new Map<number, BeatSyncEntry>();
        for (const b of lhComp) lhByVoice.set(b.voiceIndex, b);
        for (const b of matchedLh) lhByVoice.set(b.voiceIndex, b);
        lhBeats = Array.from(lhByVoice.values()).sort((a, b) => a.voiceIndex - b.voiceIndex);
      }

      const rhBeat = pickRepresentativeBeat(matchedRh) ?? pickRepresentativeBeat(rhBeats);
      const lhBeat = pickRepresentativeBeat(matchedLh) ?? pickRepresentativeBeat(lhBeats);

      const primaryBeat =
        prefs.followHand === 'lh' && lhBeat ? lhBeat : (rhBeat ?? lhBeat ?? matched[0]);

      const keySet = new Set<string>(matched.map((b) => b.key));
      for (const b of rhBeats) keySet.add(b.key);
      for (const b of lhBeats) keySet.add(b.key);

      setSelection({
        primaryBeatKey: primaryBeat?.key ?? null,
        primaryNoteKey: primaryBeat?.notes[0]?.key ?? null,
        activeBeatKeys: Array.from(keySet),
        rhBeat,
        lhBeat,
        rhBeats,
        lhBeats,
        primaryBeat,
        primaryNote: primaryBeat?.notes[0] ?? null,
        source: 'playback',
      });
    },
    [syncIndex, prefs.followHand],
  );

  // Click on RH or LH chip in Dual-Hand Sync Bar
  const handleJumpToHandBeat = useCallback(
    (beat: BeatSyncEntry) => {
      if (!syncIndex) return;
      const nextSel = buildSelectionFromBeat(syncIndex, beat, beat.notes[0]?.key ?? null, 'step');
      setSelection(nextSel);
      scoreRef.current?.seekToTick(beat.absoluteTick);
      if (!isPlaying) {
        scoreRef.current?.unlockAudio();
        auditionSelection(nextSel, true);
      }
    },
    [syncIndex, isPlaying, auditionSelection],
  );

  // Step Prev / Next Beat across global musical timeline
  const handleStepBeat = useCallback(
    (delta: -1 | 1) => {
      if (!syncIndex || syncIndex.timeline.length === 0) return;
      stopActiveRecording(true, false);
      if (replayStateRef.current.playing) {
        stopActiveReplay();
      }
      if (waitCtrlRef.current?.isActive()) {
        if (delta === 1 && waitStateRef.current.phase === 'waiting') {
          waitCtrlRef.current.skipCurrentCheckpoint();
          return;
        }
        waitCtrlRef.current.pause();
      }
      if (isPlaying) {
        scoreRef.current?.pause();
      }
      scoreRef.current?.unlockAudio();

      const currentTick = selection.primaryBeat?.absoluteTick ?? -1;
      let curIdx = syncIndex.timeline.findIndex((s) => s.absoluteTick === currentTick);
      if (curIdx === -1) {
        curIdx = delta > 0 ? -1 : 1;
      }
      const nextIdx = Math.max(0, Math.min(syncIndex.timeline.length - 1, curIdx + delta));
      const step = syncIndex.timeline[nextIdx];
      if (!step) return;

      const trackBeats = step.beats.filter((b) => b.trackIndex === activeTrackIndexRef.current);
      const pool = trackBeats.length > 0 ? trackBeats : step.beats;
      const preferred =
        prefs.followHand === 'lh'
          ? (pool.find((b) => b.staffIndex === 1) ?? pool[0])
          : (pool.find((b) => b.staffIndex === 0) ?? pool[0]);
      if (!preferred) return;

      const nextSel = buildSelectionFromBeat(syncIndex, preferred, null, 'step');
      setSelection(nextSel);
      scoreRef.current?.seekToTick(step.absoluteTick);
      auditionSelection(nextSel, false);
    },
    [
      syncIndex,
      isPlaying,
      selection.primaryBeat,
      prefs.followHand,
      auditionSelection,
      stopActiveRecording,
      stopActiveReplay,
    ],
  );

  // Step Prev / Next Measure (ArrowLeft / ArrowRight in read mode)
  const handleStepBar = useCallback(
    (delta: -1 | 1) => {
      if (!syncIndex || syncIndex.barCount === 0) return;
      if (recorderCtrlRef.current?.isActive()) return;
      if (replayStateRef.current.playing) {
        stopActiveReplay();
      }
      const curBar = selection.primaryBeat?.barIndex ?? 0;
      const targetBar = Math.max(0, Math.min(syncIndex.barCount - 1, curBar + delta));
      const step = syncIndex.timeline.find((s) => s.barIndex === targetBar);
      if (!step) return;

      if (waitCtrlRef.current?.isActive()) {
        waitCtrlRef.current.seekToTick(step.absoluteTick);
        return;
      }

      const trackBeats = step.beats.filter((b) => b.trackIndex === activeTrackIndexRef.current);
      const pool = trackBeats.length > 0 ? trackBeats : step.beats;
      const preferred =
        prefs.followHand === 'lh'
          ? (pool.find((b) => b.staffIndex === 1) ?? pool[0])
          : (pool.find((b) => b.staffIndex === 0) ?? pool[0]);
      if (!preferred) return;

      const nextSel = buildSelectionFromBeat(syncIndex, preferred, null, 'step');
      setSelection(nextSel);
      scoreRef.current?.seekToTick(step.absoluteTick);
      if (!isPlaying) {
        scoreRef.current?.unlockAudio();
        auditionSelection(nextSel, false);
      }
    },
    [
      syncIndex,
      isPlaying,
      selection.primaryBeat,
      prefs.followHand,
      auditionSelection,
      stopActiveReplay,
    ],
  );

  const adjustVolume = useCallback(
    (delta: number) => {
      const cur = typeof prefs.masterVolume === 'number' ? prefs.masterVolume : 1;
      const nextVol = Math.round(Math.max(0, Math.min(1, cur + delta)) * 100) / 100;
      updatePrefs({ masterVolume: nextVol });
      setVolumeToast(nextVol);
      if (volumeToastTimerRef.current) window.clearTimeout(volumeToastTimerRef.current);
      volumeToastTimerRef.current = window.setTimeout(() => setVolumeToast(null), 1200);
    },
    [prefs.masterVolume, updatePrefs],
  );

  // Read-mode keyboard shortcuts:
  // Space = Stop Recording or Play/Pause, ArrowLeft/Right = Prev/Next bar, ArrowUp/Down = Volume (while active)
  useEffect(() => {
    if (
      editorMode !== 'read' ||
      libraryOpen ||
      notesOpen ||
      soundFontOpen ||
      midiOpen ||
      recordingDrawerOpen ||
      Boolean(shareTarget)
    ) {
      return;
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      if (e.code === 'Space' || e.key === ' ') {
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) {
          if (recorderCtrlRef.current?.isActive()) {
            stopActiveRecording(true, true);
          } else {
            handlePlayPause();
          }
        }
        return;
      }

      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        e.stopPropagation();
        handleStepBar(-1);
        return;
      }

      if (e.key === 'ArrowRight') {
        e.preventDefault();
        e.stopPropagation();
        handleStepBar(1);
        return;
      }

      if (
        (effectiveIsPlaying || recorderState.active || replayState.playing) &&
        (e.key === 'ArrowUp' || e.key === 'ArrowDown')
      ) {
        e.preventDefault();
        e.stopPropagation();
        adjustVolume(e.key === 'ArrowUp' ? 0.1 : -0.1);
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [
    editorMode,
    libraryOpen,
    notesOpen,
    soundFontOpen,
    midiOpen,
    recordingDrawerOpen,
    shareTarget,
    effectiveIsPlaying,
    recorderState.active,
    replayState.playing,
    stopActiveRecording,
    handlePlayPause,
    handleStepBar,
    adjustVolume,
  ]);

  // Draggable split divider between ScorePane and TextPane
  const handleSplitterPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (editorMode === 'edit') return;
    const container = workspaceRef.current;
    if (!container) return;
    e.preventDefault();
    const rect = container.getBoundingClientRect();
    let latestRatio = prefs.splitRatio;

    const onMove = (ev: PointerEvent) => {
      const y = ev.clientY - rect.top;
      const ratio = Math.max(0.24, Math.min(0.74, y / rect.height));
      latestRatio = Math.round(ratio * 100) / 100;
      setPrefs((p) => ({ ...p, splitRatio: latestRatio }));
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      updatePrefs({ splitRatio: latestRatio });
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  // Library actions
  const handleCreateBlank = async () => {
    const newScore: ScoreRecord = {
      id: generateScoreId(),
      title: '新建钢琴练习',
      alphaTex: BLANK_SCORE_TEMPLATE,
      notesMarkdown: '',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    await saveScore(newScore);
    const nextList = [newScore, ...scores];
    setScores(nextList);
    selectScoreById(newScore.id, nextList);
    setEditorMode('edit');
  };

  const handleCreateBlankDuet = async () => {
    const newScore: ScoreRecord = {
      id: generateScoreId(),
      title: '新建双钢琴合奏',
      alphaTex: BLANK_DUET_TEMPLATE,
      notesMarkdown: '',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    await saveScore(newScore);
    const nextList = [newScore, ...scores];
    setScores(nextList);
    selectScoreById(newScore.id, nextList);
    setEditorMode('edit');
  };

  const handleCreateBlankBand = async () => {
    const newScore: ScoreRecord = {
      id: generateScoreId(),
      title: '新建吉他与乐队合奏',
      alphaTex: BLANK_BAND_TEMPLATE,
      notesMarkdown: '',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    await saveScore(newScore);
    const nextList = [newScore, ...scores];
    setScores(nextList);
    selectScoreById(newScore.id, nextList);
    setEditorMode('edit');
  };

  const handleToggleFavorite = async (id: string) => {
    const target = scores.find((s) => s.id === id);
    if (!target) return;
    const updated = { ...target, favorite: !target.favorite };
    await saveScore(updated);
    setScores((prev) =>
      prev
        .map((s) => (s.id === id ? updated : s))
        .sort((a, b) =>
          Boolean(a.favorite) !== Boolean(b.favorite)
            ? a.favorite
              ? -1
              : 1
            : b.updatedAt - a.updatedAt,
        ),
    );
  };

  const handleDeleteScore = async (id: string) => {
    if (scores.length <= 1) return;
    await deleteScore(id);
    await deleteTakesByScore(id).catch((err) => {
      console.warn('[App] deleteTakesByScore failed:', err);
    });
    const remaining = scores.filter((s) => s.id !== id);
    setScores(remaining);
    if (prefs.activeScoreId === id && remaining[0]) {
      selectScoreById(remaining[0].id, remaining);
    }
  };

  const handleRestorePresets = async () => {
    const updatedList = await restorePresets();
    setScores(updatedList);
  };

  const handleImportCandidates = async (candidates: ParsedImportCandidate[]) => {
    const created: ScoreRecord[] = candidates.map((c, i) => ({
      id: generateScoreId(),
      title: c.title,
      alphaTex: c.alphaTex,
      notesMarkdown: c.notesMarkdown,
      sourceFileName: c.sourceFileName,
      createdAt: Date.now() + i,
      updatedAt: Date.now() + i,
    }));
    for (const s of created) {
      await saveScore(s);
    }
    const nextList = [...created, ...scores];
    setScores(nextList);
    if (created[0]) {
      selectScoreById(created[0].id, nextList);
    }
  };

  const persistGitSources = useCallback(async (next: GitSourceConfig[]) => {
    gitSourcesRef.current = next;
    setGitSources(next);
    await saveGitSources(next);
  }, []);

  const handleSaveGitSource = useCallback(
    async (
      draft: GitSourceDraftInput,
    ): Promise<{ source: GitSourceConfig; totalAtexInRepo: number; truncated: boolean }> => {
      const existing = draft.id
        ? gitSourcesRef.current.find((s) => s.id === draft.id) ?? null
        : null;
      const sourceId = existing?.id ?? generateGitSourceId();
      const candidate: GitSourceConfig = {
        id: sourceId,
        name: draft.name.trim() || (draft.subPath ? `${draft.repo} / ${draft.subPath}` : `${draft.owner}/${draft.repo}`),
        provider: draft.provider,
        origin: draft.origin,
        owner: draft.owner,
        repo: draft.repo,
        branch: draft.branch.trim(),
        subPath: draft.subPath,
        token: draft.token?.trim() || undefined,
        useChinaMirror: draft.provider === 'github' ? Boolean(draft.useChinaMirror) : false,
        lastSyncedAt: existing?.lastSyncedAt,
        lastSyncError: null,
        entries: existing?.entries ?? [],
      };

      setGitSyncingSourceId(sourceId);
      try {
        const synced = await syncGitSourceIndex(candidate);
        const finalized: GitSourceConfig = {
          ...candidate,
          branch: synced.branch,
          entries: synced.entries,
          lastSyncedAt: Date.now(),
          lastSyncError: null,
        };
        const nextSources = existing
          ? gitSourcesRef.current.map((s) => (s.id === sourceId ? finalized : s))
          : [finalized, ...gitSourcesRef.current];
        await persistGitSources(nextSources);
        return {
          source: finalized,
          totalAtexInRepo: synced.totalAtexInRepo,
          truncated: synced.truncated,
        };
      } finally {
        setGitSyncingSourceId((cur) => (cur === sourceId ? null : cur));
      }
    },
    [persistGitSources],
  );

  const handleSyncGitSource = useCallback(
    async (
      sourceId: string,
    ): Promise<{
      added: number;
      updated: number;
      total: number;
      totalAtexInRepo: number;
      truncated: boolean;
    }> => {
      const target = gitSourcesRef.current.find((s) => s.id === sourceId);
      if (!target) {
        throw new Error('找不到目标 Git 曲库源');
      }
      setGitSyncingSourceId(sourceId);
      try {
        const synced = await syncGitSourceIndex(target);
        const prevMap = new Map(target.entries.map((e) => [e.path, e.sha]));
        let added = 0;
        let updated = 0;
        for (const entry of synced.entries) {
          const oldSha = prevMap.get(entry.path);
          if (!oldSha) added += 1;
          else if (oldSha !== entry.sha) updated += 1;
        }
        const finalized: GitSourceConfig = {
          ...target,
          branch: synced.branch,
          entries: synced.entries,
          lastSyncedAt: Date.now(),
          lastSyncError: null,
        };
        const nextSources = gitSourcesRef.current.map((s) => (s.id === sourceId ? finalized : s));
        await persistGitSources(nextSources);
        return {
          added,
          updated,
          total: synced.entries.length,
          totalAtexInRepo: synced.totalAtexInRepo,
          truncated: synced.truncated,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : '同步目录失败';
        const errored = gitSourcesRef.current.map((s) =>
          s.id === sourceId ? { ...s, lastSyncError: msg } : s,
        );
        await persistGitSources(errored);
        throw err;
      } finally {
        setGitSyncingSourceId((cur) => (cur === sourceId ? null : cur));
      }
    },
    [persistGitSources],
  );

  const handleRestoreOfficialGitSource = useCallback(async (): Promise<string> => {
    const official = createDefaultOfficialGitSource();
    const existing = gitSourcesRef.current.find(
      (s) => s.id === DEFAULT_OFFICIAL_GIT_SOURCE_ID || isSameGitRepo(s, official),
    );
    if (existing) {
      await handleSyncGitSource(existing.id);
      return existing.id;
    }
    const nextSources = [official, ...gitSourcesRef.current];
    await persistGitSources(nextSources);
    updatePrefs({ defaultGitSourceSeeded: true });
    await handleSyncGitSource(official.id);
    return official.id;
  }, [handleSyncGitSource, persistGitSources, updatePrefs]);

  const handleDeleteGitSource = useCallback(
    async (sourceId: string, removeCachedScores: boolean) => {
      if (gitBatchCache?.sourceId === sourceId) {
        gitBatchAbortRef.current?.abort();
      }
      const nextSources = gitSourcesRef.current.filter((s) => s.id !== sourceId);
      await persistGitSources(nextSources);

      const curScores = scoresRef.current;
      const matching = curScores.filter((s) => s.remoteSourceId === sourceId);
      if (matching.length === 0) return;

      const updatedScores: ScoreRecord[] = [];
      let remainingCount = curScores.length;

      for (const s of curScores) {
        if (s.remoteSourceId !== sourceId) {
          updatedScores.push(s);
          continue;
        }
        const canDelete = removeCachedScores && !s.remoteLocalModified && remainingCount > 1;
        if (canDelete) {
          await deleteScore(s.id);
          await deleteTakesByScore(s.id).catch(() => undefined);
          remainingCount -= 1;
        } else {
          // Detach from deleted remote source so local edits (or kept copies) stay safe in Local tab
          const detached: ScoreRecord = {
            ...s,
            remoteSourceId: undefined,
            remotePath: undefined,
            remoteSha: undefined,
            remoteFolder: undefined,
            remoteSyncedAt: undefined,
            remoteLocalModified: undefined,
          };
          await saveScore(detached);
          updatedScores.push(detached);
        }
      }

      scoresRef.current = updatedScores;
      setScores(updatedScores);
      if (
        prefs.activeScoreId &&
        !updatedScores.some((s) => s.id === prefs.activeScoreId) &&
        updatedScores[0]
      ) {
        selectScoreById(updatedScores[0].id, updatedScores);
      }
    },
    [gitBatchCache?.sourceId, persistGitSources, prefs.activeScoreId, selectScoreById],
  );

  const handleOpenRemoteScore = useCallback(
    async (
      source: GitSourceConfig,
      entry: GitRemoteEntry,
      options?: { forceRefresh?: boolean },
    ): Promise<{ fromCache: boolean; offlineFallback?: boolean }> => {
      const existing = scoresRef.current.find(
        (s) => s.remoteSourceId === source.id && s.remotePath === entry.path,
      );

      if (existing && !options?.forceRefresh) {
        if (existing.remoteLocalModified || existing.remoteSha === entry.sha) {
          selectScoreById(existing.id, scoresRef.current);
          return { fromCache: true };
        }
      }

      const openKey = `${source.id}:${entry.path}`;
      setGitOpeningKey(openKey);
      try {
        const rawText = (await fetchGitRawScore(source, entry)).trim();
        if (!rawText) {
          throw new Error(`远程文件「${entry.fileName}」内容为空`);
        }
        const title = extractAlphaTexTitle(rawText) || entry.name;
        const now = Date.now();
        const record: ScoreRecord = existing
          ? {
              ...existing,
              title,
              alphaTex: rawText,
              sourceFileName: entry.fileName,
              remoteSourceId: source.id,
              remotePath: entry.path,
              remoteSha: entry.sha,
              remoteFolder: entry.folder,
              remoteSyncedAt: now,
              remoteLocalModified: false,
              updatedAt: now,
            }
          : {
              id: generateScoreId(),
              title,
              alphaTex: rawText,
              notesMarkdown: '',
              sourceFileName: entry.fileName,
              remoteSourceId: source.id,
              remotePath: entry.path,
              remoteSha: entry.sha,
              remoteFolder: entry.folder,
              remoteSyncedAt: now,
              remoteLocalModified: false,
              createdAt: now,
              updatedAt: now,
            };

        await saveScore(record);
        const nextList = existing
          ? scoresRef.current.map((s) => (s.id === record.id ? record : s))
          : [record, ...scoresRef.current];
        scoresRef.current = nextList;
        setScores(nextList);
        selectScoreById(record.id, nextList);
        return { fromCache: false };
      } catch (err) {
        if (existing && !options?.forceRefresh) {
          selectScoreById(existing.id, scoresRef.current);
          return { fromCache: true, offlineFallback: true };
        }
        throw err;
      } finally {
        setGitOpeningKey((cur) => (cur === openKey ? null : cur));
      }
    },
    [selectScoreById],
  );

  const handleBatchCacheGitSource = useCallback(
    async (
      source: GitSourceConfig,
      targetEntries: GitRemoteEntry[],
    ): Promise<{ cached: number; skippedModified: number; failed: number; aborted: boolean }> => {
      gitBatchAbortRef.current?.abort();
      const controller = new AbortController();
      gitBatchAbortRef.current = controller;

      const existingMap = new Map<string, ScoreRecord>();
      for (const s of scoresRef.current) {
        if (s.remoteSourceId === source.id && s.remotePath) {
          existingMap.set(s.remotePath, s);
        }
      }

      let skippedModified = 0;
      const queue: GitRemoteEntry[] = [];
      for (const entry of targetEntries) {
        const ex = existingMap.get(entry.path);
        if (ex?.remoteLocalModified) {
          skippedModified += 1;
          continue;
        }
        if (ex && ex.remoteSha === entry.sha) {
          continue;
        }
        queue.push(entry);
      }

      if (queue.length === 0) {
        if (gitBatchAbortRef.current === controller) gitBatchAbortRef.current = null;
        return { cached: 0, skippedModified, failed: 0, aborted: false };
      }

      setGitBatchCache({ sourceId: source.id, done: 0, total: queue.length });

      let nextIndex = 0;
      let done = 0;
      let cached = 0;
      let failed = 0;

      const worker = async () => {
        while (!controller.signal.aborted) {
          const idx = nextIndex;
          nextIndex += 1;
          if (idx >= queue.length) break;
          const entry = queue[idx];
          try {
            const rawText = (await fetchGitRawScore(source, entry, controller.signal)).trim();
            if (!rawText) {
              failed += 1;
            } else {
              const ex = scoresRef.current.find(
                (s) => s.remoteSourceId === source.id && s.remotePath === entry.path,
              );
              const title = extractAlphaTexTitle(rawText) || entry.name;
              const now = Date.now();
              const record: ScoreRecord = ex
                ? {
                    ...ex,
                    title,
                    alphaTex: rawText,
                    sourceFileName: entry.fileName,
                    remoteSourceId: source.id,
                    remotePath: entry.path,
                    remoteSha: entry.sha,
                    remoteFolder: entry.folder,
                    remoteSyncedAt: now,
                    remoteLocalModified: false,
                    updatedAt: now,
                  }
                : {
                    id: generateScoreId(),
                    title,
                    alphaTex: rawText,
                    notesMarkdown: '',
                    sourceFileName: entry.fileName,
                    remoteSourceId: source.id,
                    remotePath: entry.path,
                    remoteSha: entry.sha,
                    remoteFolder: entry.folder,
                    remoteSyncedAt: now,
                    remoteLocalModified: false,
                    createdAt: now,
                    updatedAt: now,
                  };
              await saveScore(record);
              const nextList = ex
                ? scoresRef.current.map((s) => (s.id === record.id ? record : s))
                : [record, ...scoresRef.current];
              scoresRef.current = nextList;
              setScores(nextList);
              cached += 1;
            }
          } catch {
            if (!controller.signal.aborted) {
              failed += 1;
            }
          } finally {
            done += 1;
            if (!controller.signal.aborted) {
              setGitBatchCache({ sourceId: source.id, done, total: queue.length });
            }
          }
        }
      };

      const concurrency = Math.min(4, queue.length);
      await Promise.all(Array.from({ length: concurrency }, () => worker()));

      const aborted = controller.signal.aborted;
      if (gitBatchAbortRef.current === controller) {
        gitBatchAbortRef.current = null;
      }
      setGitBatchCache((cur) => (cur?.sourceId === source.id ? null : cur));
      return { cached, skippedModified, failed, aborted };
    },
    [],
  );

  const handleCancelBatchCache = useCallback(() => {
    gitBatchAbortRef.current?.abort();
  }, []);

  const persistLocalDirSources = useCallback(async (next: LocalDirSourceConfig[]) => {
    localDirSourcesRef.current = next;
    setLocalDirSources(next);
    await saveLocalDirSources(next);
  }, []);

  const refreshLocalDirPermissionState = useCallback(
    async (sourceId: string, handle: FsDirectoryHandle | null) => {
      const read = await queryDirectoryPermission(handle, 'read');
      const write = await queryDirectoryPermission(handle, 'readwrite');
      setLocalDirPermissions((prev) => ({ ...prev, [sourceId]: { read, write } }));
      return { read, write };
    },
    [],
  );

  const handleMountLocalDir = useCallback(async (): Promise<{
    source: LocalDirSourceConfig;
    truncated: boolean;
    reused: boolean;
  } | null> => {
    const handle = await pickLocalDirectory();
    if (!handle) return null;

    // Reuse existing entry if user picked an already-mounted directory
    let existingSource: LocalDirSourceConfig | null = null;
    if (typeof handle.isSameEntry === 'function') {
      for (const cur of localDirSourcesRef.current) {
        const savedHandle = await getLocalDirHandle<FsDirectoryHandle>(cur.id);
        if (savedHandle) {
          try {
            if (await handle.isSameEntry(savedHandle)) {
              existingSource = cur;
              break;
            }
          } catch {
            // ignore
          }
        }
      }
    }

    const sourceId = existingSource?.id ?? generateLocalDirSourceId();
    setLocalDirScanningId(sourceId);
    try {
      await saveLocalDirHandle(sourceId, handle);
      const perms = await refreshLocalDirPermissionState(sourceId, handle);
      const scanned = await scanLocalDirectory(handle);
      const finalized: LocalDirSourceConfig = {
        id: sourceId,
        name: existingSource?.name || handle.name || '本地文件夹',
        autoWriteBack: existingSource?.autoWriteBack ?? perms.write === 'granted',
        lastScannedAt: Date.now(),
        lastError: null,
        entries: scanned.entries,
      };
      const nextList = existingSource
        ? localDirSourcesRef.current.map((d) => (d.id === sourceId ? finalized : d))
        : [finalized, ...localDirSourcesRef.current];
      await persistLocalDirSources(nextList);
      return {
        source: finalized,
        truncated: scanned.truncated,
        reused: Boolean(existingSource),
      };
    } finally {
      setLocalDirScanningId((cur) => (cur === sourceId ? null : cur));
    }
  }, [persistLocalDirSources, refreshLocalDirPermissionState]);

  const handleRescanLocalDir = useCallback(
    async (
      sourceId: string,
    ): Promise<{ added: number; updated: number; total: number; truncated: boolean }> => {
      const target = localDirSourcesRef.current.find((d) => d.id === sourceId);
      if (!target) {
        throw new Error('找不到对应的本地文件夹挂载');
      }
      const handle = await getLocalDirHandle<FsDirectoryHandle>(sourceId);
      if (!handle) {
        throw new Error('浏览器未保留该文件夹访问句柄，请重新点击「挂载文件夹」选择目录');
      }
      setLocalDirScanningId(sourceId);
      try {
        const readOk = await ensureDirectoryPermission(handle, 'read');
        await refreshLocalDirPermissionState(sourceId, handle);
        if (!readOk) {
          throw new Error('未获得文件夹读取权限，请在浏览器弹窗中允许访问');
        }
        const scanned = await scanLocalDirectory(handle);
        const prevMap = new Map(target.entries.map((e) => [e.path, e]));
        let added = 0;
        let updated = 0;
        for (const entry of scanned.entries) {
          const prev = prevMap.get(entry.path);
          if (!prev) added += 1;
          else if (prev.lastModified !== entry.lastModified || prev.size !== entry.size) {
            updated += 1;
          }
        }
        const finalized: LocalDirSourceConfig = {
          ...target,
          lastScannedAt: Date.now(),
          lastError: null,
          entries: scanned.entries,
        };
        const nextList = localDirSourcesRef.current.map((d) => (d.id === sourceId ? finalized : d));
        await persistLocalDirSources(nextList);
        return {
          added,
          updated,
          total: scanned.entries.length,
          truncated: scanned.truncated,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : '扫描本地文件夹失败';
        const errored = localDirSourcesRef.current.map((d) =>
          d.id === sourceId ? { ...d, lastError: msg } : d,
        );
        await persistLocalDirSources(errored);
        throw err;
      } finally {
        setLocalDirScanningId((cur) => (cur === sourceId ? null : cur));
      }
    },
    [persistLocalDirSources, refreshLocalDirPermissionState],
  );

  const handleToggleLocalDirAutoWrite = useCallback(
    async (sourceId: string): Promise<{ enabled: boolean; writeGranted: boolean }> => {
      const target = localDirSourcesRef.current.find((d) => d.id === sourceId);
      if (!target) return { enabled: false, writeGranted: false };
      const nextEnabled = !target.autoWriteBack;
      let writeGranted = localDirPermissions[sourceId]?.write === 'granted';
      if (nextEnabled) {
        const handle = await getLocalDirHandle<FsDirectoryHandle>(sourceId);
        if (handle) {
          writeGranted = await ensureDirectoryPermission(handle, 'readwrite');
          await refreshLocalDirPermissionState(sourceId, handle);
        }
      }
      const nextList = localDirSourcesRef.current.map((d) =>
        d.id === sourceId ? { ...d, autoWriteBack: nextEnabled } : d,
      );
      await persistLocalDirSources(nextList);
      return { enabled: nextEnabled, writeGranted };
    },
    [localDirPermissions, persistLocalDirSources, refreshLocalDirPermissionState],
  );

  const handleRemoveLocalDir = useCallback(
    async (sourceId: string, removeCachedScores: boolean) => {
      const nextDirs = localDirSourcesRef.current.filter((d) => d.id !== sourceId);
      await persistLocalDirSources(nextDirs);
      await deleteLocalDirHandle(sourceId);
      setLocalDirPermissions((prev) => {
        const copy = { ...prev };
        delete copy[sourceId];
        return copy;
      });

      const curScores = scoresRef.current;
      const matching = curScores.filter((s) => s.localDirSourceId === sourceId);
      if (matching.length === 0) return;

      const updatedScores: ScoreRecord[] = [];
      let remainingCount = curScores.length;
      for (const s of curScores) {
        if (s.localDirSourceId !== sourceId) {
          updatedScores.push(s);
          continue;
        }
        const canDelete = removeCachedScores && !s.localDirDirty && remainingCount > 1;
        if (canDelete) {
          await deleteScore(s.id);
          await deleteTakesByScore(s.id).catch(() => undefined);
          remainingCount -= 1;
        } else {
          const detached: ScoreRecord = {
            ...s,
            localDirSourceId: undefined,
            localDirPath: undefined,
            localDirLastModified: undefined,
            localDirFolder: undefined,
            localDirDirty: undefined,
          };
          await saveScore(detached);
          updatedScores.push(detached);
        }
      }

      scoresRef.current = updatedScores;
      setScores(updatedScores);
      if (
        prefs.activeScoreId &&
        !updatedScores.some((s) => s.id === prefs.activeScoreId) &&
        updatedScores[0]
      ) {
        selectScoreById(updatedScores[0].id, updatedScores);
      }
    },
    [persistLocalDirSources, prefs.activeScoreId, selectScoreById],
  );

  const handleOpenLocalDirScore = useCallback(
    async (
      source: LocalDirSourceConfig,
      entry: LocalDirEntry,
      options?: { forceReload?: boolean },
    ): Promise<{ fromCache: boolean }> => {
      const existing = scoresRef.current.find(
        (s) => s.localDirSourceId === source.id && s.localDirPath === entry.path,
      );

      if (existing && !options?.forceReload && existing.localDirDirty) {
        selectScoreById(existing.id, scoresRef.current);
        return { fromCache: true };
      }

      const openKey = `${source.id}:${entry.path}`;
      setLocalDirOpeningKey(openKey);
      try {
        const handle = await getLocalDirHandle<FsDirectoryHandle>(source.id);
        if (!handle) {
          if (existing && !options?.forceReload) {
            selectScoreById(existing.id, scoresRef.current);
            return { fromCache: true };
          }
          throw new Error('找不到文件夹访问句柄，请重新挂载该本地文件夹');
        }

        const readOk = await ensureDirectoryPermission(handle, 'read');
        await refreshLocalDirPermissionState(source.id, handle);
        if (!readOk) {
          if (existing && !options?.forceReload) {
            selectScoreById(existing.id, scoresRef.current);
            return { fromCache: true };
          }
          throw new Error('未授予本地文件夹读取权限');
        }

        const loaded = await readLocalDirScore(handle, entry.path);
        const trimmed = loaded.text.trim();
        if (!trimmed) {
          throw new Error(`本地文件「${entry.fileName}」内容为空`);
        }

        if (
          existing &&
          !options?.forceReload &&
          existing.alphaTex === trimmed &&
          existing.localDirLastModified === loaded.lastModified
        ) {
          selectScoreById(existing.id, scoresRef.current);
          return { fromCache: true };
        }

        const title = extractAlphaTexTitle(trimmed) || entry.name;
        const now = Date.now();
        const record: ScoreRecord = existing
          ? {
              ...existing,
              title,
              alphaTex: trimmed,
              sourceFileName: entry.fileName,
              localDirSourceId: source.id,
              localDirPath: entry.path,
              localDirLastModified: loaded.lastModified,
              localDirFolder: entry.folder,
              localDirDirty: false,
              updatedAt: now,
            }
          : {
              id: generateScoreId(),
              title,
              alphaTex: trimmed,
              notesMarkdown: '',
              sourceFileName: entry.fileName,
              localDirSourceId: source.id,
              localDirPath: entry.path,
              localDirLastModified: loaded.lastModified,
              localDirFolder: entry.folder,
              localDirDirty: false,
              createdAt: now,
              updatedAt: now,
            };

        await saveScore(record);
        const nextList = existing
          ? scoresRef.current.map((s) => (s.id === record.id ? record : s))
          : [record, ...scoresRef.current];
        scoresRef.current = nextList;
        setScores(nextList);

        // Keep entry metadata fresh in source index
        if (entry.lastModified !== loaded.lastModified || entry.size !== loaded.size) {
          const nextDirs = localDirSourcesRef.current.map((d) =>
            d.id === source.id
              ? {
                  ...d,
                  entries: d.entries.map((e) =>
                    e.path === entry.path
                      ? { ...e, lastModified: loaded.lastModified, size: loaded.size }
                      : e,
                  ),
                }
              : d,
          );
          await persistLocalDirSources(nextDirs);
        }

        selectScoreById(record.id, nextList);
        return { fromCache: false };
      } catch (err) {
        if (existing && !options?.forceReload) {
          selectScoreById(existing.id, scoresRef.current);
          return { fromCache: true };
        }
        throw err;
      } finally {
        setLocalDirOpeningKey((cur) => (cur === openKey ? null : cur));
      }
    },
    [persistLocalDirSources, refreshLocalDirPermissionState, selectScoreById],
  );

  const handleWriteBackLocalDirScore = useCallback(
    async (scoreId: string): Promise<void> => {
      const target = scoresRef.current.find((s) => s.id === scoreId);
      if (!target || !target.localDirSourceId || !target.localDirPath) {
        throw new Error('该曲谱未关联本地磁盘文件');
      }
      const dirId = target.localDirSourceId;
      const relPath = target.localDirPath;
      const handle = await getLocalDirHandle<FsDirectoryHandle>(dirId);
      if (!handle) {
        throw new Error('找不到文件夹访问句柄，请重新挂载该文件夹后再写回');
      }

      setLocalDirWritingId(scoreId);
      try {
        const writeOk = await ensureDirectoryPermission(handle, 'readwrite');
        await refreshLocalDirPermissionState(dirId, handle);
        if (!writeOk) {
          throw new Error('未获得文件夹写入权限，请在浏览器弹窗中允许修改文件');
        }
        const textToWrite =
          !sharedPreviewRef.current && activeScoreRef.current?.id === scoreId
            ? draftAlphaTex
            : target.alphaTex;
        const written = await writeLocalDirScore(handle, relPath, textToWrite);
        const updatedScore: ScoreRecord = {
          ...target,
          alphaTex: textToWrite,
          localDirDirty: false,
          localDirLastModified: written.lastModified,
          updatedAt: Date.now(),
        };
        await saveScore(updatedScore);
        const nextScores = scoresRef.current.map((s) => (s.id === scoreId ? updatedScore : s));
        scoresRef.current = nextScores;
        setScores(nextScores);

        const nextDirs = localDirSourcesRef.current.map((d) =>
          d.id === dirId
            ? {
                ...d,
                entries: d.entries.map((e) =>
                  e.path === relPath
                    ? { ...e, lastModified: written.lastModified, size: written.size }
                    : e,
                ),
              }
            : d,
        );
        await persistLocalDirSources(nextDirs);
      } finally {
        setLocalDirWritingId((cur) => (cur === scoreId ? null : cur));
      }
    },
    [draftAlphaTex, persistLocalDirSources, refreshLocalDirPermissionState],
  );

  const handleWriteBackAllInLocalDir = useCallback(
    async (sourceId: string): Promise<{ written: number; failed: number }> => {
      const dirtyScores = scoresRef.current.filter(
        (s) => s.localDirSourceId === sourceId && s.localDirDirty && s.localDirPath,
      );
      if (dirtyScores.length === 0) return { written: 0, failed: 0 };
      const handle = await getLocalDirHandle<FsDirectoryHandle>(sourceId);
      if (!handle) {
        throw new Error('找不到文件夹访问句柄，请重新挂载文件夹');
      }
      const writeOk = await ensureDirectoryPermission(handle, 'readwrite');
      await refreshLocalDirPermissionState(sourceId, handle);
      if (!writeOk) {
        throw new Error('未获得文件夹写入权限');
      }
      let written = 0;
      let failed = 0;
      for (const s of dirtyScores) {
        try {
          await handleWriteBackLocalDirScore(s.id);
          written += 1;
        } catch {
          failed += 1;
        }
      }
      return { written, failed };
    },
    [handleWriteBackLocalDirScore, refreshLocalDirPermissionState],
  );

  const handleSaveNotes = (nextNotes: string) => {
    if (sharedPreviewRef.current) {
      setSharedPreview((prev) => {
        if (!prev) return prev;
        const nextPreview = {
          ...prev,
          score: { ...prev.score, notesMarkdown: nextNotes, updatedAt: Date.now() },
        };
        sharedPreviewRef.current = nextPreview;
        return nextPreview;
      });
      return;
    }
    const current = activeScoreRef.current;
    if (!current) return;
    const updated: ScoreRecord = { ...current, notesMarkdown: nextNotes, updatedAt: Date.now() };
    setScores((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
    void saveScore(updated);
  };

  const handleExportBackup = async () => {
    const payload = await createBackupPayload(prefs);
    const stamp = new Date().toISOString().slice(0, 10);
    triggerFileDownload(
      JSON.stringify(payload, null, 2),
      `resona-backup-${stamp}.json`,
      'application/json;charset=utf-8',
    );
  };

  const handleRestoreBackup = async (payload: BackupPayload, mode: 'merge' | 'overwrite') => {
    const { scores: nextScores, prefs: restoredPrefs } = await importBackupPayload(payload, mode);
    setScores(nextScores);
    if (mode === 'overwrite' && restoredPrefs) {
      const mergedPrefs: UserPrefs = { ...prefs, ...restoredPrefs };
      if (!nextScores.some((s) => s.id === mergedPrefs.activeScoreId)) {
        mergedPrefs.activeScoreId = nextScores[0]?.id ?? null;
      }
      setPrefs(mergedPrefs);
      void savePrefs(mergedPrefs);
      if (mergedPrefs.activeScoreId) {
        selectScoreById(mergedPrefs.activeScoreId, nextScores);
      }
    } else if (nextScores[0] && !nextScores.some((s) => s.id === prefs.activeScoreId)) {
      selectScoreById(nextScores[0].id, nextScores);
    }
  };

  const cycleFollowHand = () => {
    const order: FollowHandMode[] = ['auto', 'rh', 'lh'];
    const idx = order.indexOf(prefs.followHand);
    updatePrefs({ followHand: order[(idx + 1) % order.length] });
  };

  // Pre-release finger lift during playback right before a non-tied beat ends (per voice!),
  // so Voice 1 repeated notes visibly lift & re-strike while Voice 2 whole notes stay smoothly held.
  const isBeatLifting = useCallback(
    (beat: BeatSyncEntry | null): boolean => {
      if (!isPlaying || !beat || !syncIndex || beat.isRest || beat.notes.length === 0) {
        return false;
      }
      if (beat.playbackDuration < 480) return false;
      const beatEnd = beat.absoluteTick + beat.playbackDuration;
      const windowTicks = Math.min(180, Math.round(beat.playbackDuration * 0.14));
      if (progress.current < beatEnd - windowTicks || progress.current >= beatEnd) {
        return false;
      }

      // Check next beat on the SAME track, SAME staff AND SAME voice for ties
      const sameBarBeats = syncIndex.beatsByBarStaffVoice.get(
        `${beat.trackIndex}:${beat.barIndex}:${beat.staffIndex}:${beat.voiceIndex}`,
      );
      let nextBeat: BeatSyncEntry | null = null;
      if (sameBarBeats) {
        const idx = sameBarBeats.findIndex((b) => b.key === beat.key);
        if (idx >= 0 && idx + 1 < sameBarBeats.length) {
          nextBeat = sameBarBeats[idx + 1];
        }
      }
      if (!nextBeat) {
        const nextBarBeats = syncIndex.beatsByBarStaffVoice.get(
          `${beat.trackIndex}:${beat.barIndex + 1}:${beat.staffIndex}:${beat.voiceIndex}`,
        );
        nextBeat = nextBarBeats?.[0] ?? null;
      }
      if (nextBeat && nextBeat.notes.length > 0) {
        const curMidis = new Set(beat.notes.map((n) => n.midi));
        const continuesViaTie = nextBeat.notes.some(
          (n) => n.isTieDestination && curMidis.has(n.midi),
        );
        if (continuesViaTie) return false;
      }
      return true;
    },
    [isPlaying, syncIndex, progress.current],
  );

  // Build per-voice active keyboard descriptors for RH and LH (skip percussion drum MIDI keys)
  const rhHandBeats: ActiveHandBeat[] = useMemo(
    () =>
      activeTrackIsPercussion
        ? []
        : selection.rhBeats
            .filter((b) => !b.isRest && b.notes.length > 0)
            .map((b) => ({
              key: b.key,
              midis: b.notes.map((n) => n.midi),
              strikeMidis: b.notes.filter((n) => !n.isTieDestination).map((n) => n.midi),
              lifting: isBeatLifting(b),
            })),
    [activeTrackIsPercussion, selection.rhBeats, isBeatLifting],
  );

  const lhHandBeats: ActiveHandBeat[] = useMemo(
    () =>
      activeTrackIsPercussion
        ? []
        : selection.lhBeats
            .filter((b) => !b.isRest && b.notes.length > 0)
            .map((b) => ({
              key: b.key,
              midis: b.notes.map((n) => n.midi),
              strikeMidis: b.notes.filter((n) => !n.isTieDestination).map((n) => n.midi),
              lifting: isBeatLifting(b),
            })),
    [activeTrackIsPercussion, selection.lhBeats, isBeatLifting],
  );
  const scoreMidiRange = useMemo(() => {
    if (!syncIndex || syncIndex.noteByKey.size === 0) return null;
    let min = Infinity;
    let max = -Infinity;
    if (!activeTrackIsPercussion) {
      for (const n of syncIndex.noteByKey.values()) {
        if (isMultiTrack && n.trackIndex !== safeActiveTrackIndex) continue;
        if (n.midi < min) min = n.midi;
        if (n.midi > max) max = n.midi;
      }
    }
    if (!Number.isFinite(min) || !Number.isFinite(max)) {
      for (const n of syncIndex.noteByKey.values()) {
        if (syncIndex.tracks[n.trackIndex]?.isPercussion) continue;
        if (n.midi < min) min = n.midi;
        if (n.midi > max) max = n.midi;
      }
    }
    return Number.isFinite(min) && Number.isFinite(max) ? { min, max } : null;
  }, [syncIndex, isMultiTrack, safeActiveTrackIndex, activeTrackIsPercussion]);

  const currentKeySig = selection.primaryBeat?.keySignature ?? 0;
  const primaryStaffIndex = selection.primaryBeat?.staffIndex ?? 0;
  const currentBarIndex = selection.primaryBeat?.barIndex ?? 0;

  const waitKeyboardFeedback: WaitKeyboardFeedback | null = useMemo(() => {
    if (!waitModeEnabled) return null;
    const isVisible = waitState.active || waitState.justMatchedMidis.length > 0;
    if (!isVisible) return null;
    return {
      active: isVisible,
      phase: waitState.phase === 'idle' ? 'playing' : waitState.phase,
      effectiveHand: waitState.effectiveHand,
      expectedMidis: waitState.expectedMidis,
      expectedRhMidis: waitState.expectedRhMidis,
      expectedLhMidis: waitState.expectedLhMidis,
      matchedMidis: waitState.matchedMidis,
      wrongMidis: waitState.wrongMidis,
      justMatchedMidis: waitState.justMatchedMidis,
    };
  }, [waitModeEnabled, waitState]);

  const waitRhStatus: WaitHandVisualState = useMemo(() => {
    if (!waitModeEnabled || !waitState.active || waitState.expectedRhMidis.length === 0) {
      return 'none';
    }
    if (waitState.wrongRhMidis.length > 0) return 'error';
    if (waitState.expectedRhMidis.every((m) => waitState.matchedMidis.includes(m))) return 'done';
    return waitState.phase === 'waiting' ? 'waiting' : 'none';
  }, [waitModeEnabled, waitState]);

  const waitLhStatus: WaitHandVisualState = useMemo(() => {
    if (!waitModeEnabled || !waitState.active || waitState.expectedLhMidis.length === 0) {
      return 'none';
    }
    if (waitState.wrongLhMidis.length > 0) return 'error';
    if (waitState.expectedLhMidis.every((m) => waitState.matchedMidis.includes(m))) return 'done';
    return waitState.phase === 'waiting' ? 'waiting' : 'none';
  }, [waitModeEnabled, waitState]);

  const waitAccuracyPct = useMemo(() => {
    const attempts = waitState.hitsCount + waitState.mistakesCount;
    return attempts > 0 ? Math.round((waitState.hitsCount / attempts) * 100) : null;
  }, [waitState.hitsCount, waitState.mistakesCount]);

  const keyboardExternalMidis = useMemo(() => {
    if (!replayState.playing || replayState.activeMidis.length === 0) {
      return midiInputNotes;
    }
    if (midiInputNotes.length === 0) {
      return replayState.activeMidis;
    }
    return Array.from(new Set([...midiInputNotes, ...replayState.activeMidis])).sort(
      (a, b) => a - b,
    );
  }, [midiInputNotes, replayState.playing, replayState.activeMidis]);

  const drawerReplayState = useMemo<ReplaySnapshot>(() => {
    if (replayState.outputTarget !== 'auto') return replayState;
    const resolvedAuto: ReplayOutputTarget =
      midiOutAvailable && midiPrefs.midiOutEnabled ? 'midi-out' : 'web-synth';
    return { ...replayState, outputTarget: resolvedAuto };
  }, [replayState, midiOutAvailable, midiPrefs.midiOutEnabled]);

  const recordingTargetBadge = useMemo(
    () =>
      formatRecordingTargetBadge(
        recorderState.active ? recorderState.handTarget : recordingHandTarget,
        recordingAccompanimentChannels.length > 0,
        isMultiTrack,
      ),
    [
      recorderState.active,
      recorderState.handTarget,
      recordingHandTarget,
      recordingAccompanimentChannels.length,
      isMultiTrack,
    ],
  );

  // In edit mode, automatically collapse keyboard, force editor open, and compact score preview to ~36%
  const effectiveScoreFraction = editorMode === 'edit' ? 0.36 : prefs.splitRatio;
  const showEditor = prefs.editorVisible || editorMode === 'edit';

  const rootStyle = viewportHeight ? { height: `${viewportHeight}px` } : undefined;

  return (
    <div className="app-shell" style={rootStyle}>
      <TopBar
        title={displayedScore?.title ?? (extractAlphaTexTitle(draftAlphaTex) || 'Resona')}
        editorMode={editorMode}
        theme={prefs.theme}
        hasNotes={Boolean(displayedScore?.notesMarkdown?.trim())}
        hasCustomSoundFont={activeSoundFontId !== BUILTIN_SOUNDFONT_ID}
        activeSoundFontName={activeSoundFontName}
        midiActive={isMidiOutActive}
        midiConnectedCount={midiSnapshot.outputs.length + midiSnapshot.inputs.length}
        isSharedPreview={Boolean(sharedPreview)}
        onOpenLibrary={() => setLibraryOpen(true)}
        onOpenSoundFonts={() => {
          clearSfFeedback();
          setSoundFontOpen(true);
        }}
        onOpenMidi={() => {
          setMidiOpen(true);
          if (midiSnapshot.supported && midiSnapshot.status === 'idle') {
            void midiCtrlRef.current?.connect();
          }
        }}
        onOpenNotes={() => setNotesOpen(true)}
        onOpenShare={() => {
          const base = displayedScore ?? {
            id: 'draft',
            title: extractAlphaTexTitle(draftAlphaTex) || 'Resona 曲谱',
            alphaTex: draftAlphaTex,
            notesMarkdown: '',
            createdAt: Date.now(),
            updatedAt: Date.now(),
          };
          setShareTarget({
            ...base,
            alphaTex: draftAlphaTex,
          });
        }}
        onToggleEditorMode={() => {
          if (editorMode === 'read') {
            waitCtrlRef.current?.stop(false);
            stopOriginalBarAudition();
            stopActiveRecording(true, false);
            stopActiveReplay();
            if (!prefs.editorVisible) updatePrefs({ editorVisible: true });
            setEditorMode('edit');
          } else {
            setEditorMode('read');
          }
        }}
        onToggleTheme={() => updatePrefs({ theme: prefs.theme === 'dark' ? 'light' : 'dark' })}
      />

      {sharedPreview && (
        <div className="share-preview-banner" role="status" aria-live="polite">
          <div className="share-preview-banner-inner">
            <span className="share-preview-banner-text">
              <Link2 size={13} />
              <span>
                {matchingLocalScore
                  ? `链接分享曲谱（曲库已有相同版本）`
                  : `来自链接的分享曲谱 · 尚未存入本地曲库`}
              </span>
            </span>
            <span className="share-preview-banner-actions">
              {matchingLocalScore ? (
                <>
                  <button
                    type="button"
                    className="sf-banner-btn is-primary"
                    onClick={() => selectScoreById(matchingLocalScore.id)}
                  >
                    打开曲库版
                  </button>
                  <button
                    type="button"
                    className="sf-banner-btn"
                    onClick={() => void handleSaveSharedPreview()}
                  >
                    另存副本
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="sf-banner-btn is-primary"
                  onClick={() => void handleSaveSharedPreview()}
                >
                  保存到曲库
                </button>
              )}
              <button
                type="button"
                className="sf-banner-btn"
                onClick={handleExitSharedPreview}
                title="退出分享预览，返回原曲"
                aria-label="退出分享预览"
              >
                <X size={13} />
              </button>
            </span>
          </div>
        </div>
      )}

      {!sharedPreview && shareBannerNotice && (
        <div
          className={`sf-auto-banner ${shareBannerNotice.kind === 'saved' ? 'is-switched' : 'is-share-error'}`}
          role="status"
          aria-live="polite"
        >
          <div className="sf-auto-banner-inner">
            <span className="sf-auto-banner-text">
              {shareBannerNotice.kind === 'saved' ? <Check size={13} /> : <Link2 size={13} />}
              <span>{shareBannerNotice.text}</span>
            </span>
            <span className="sf-auto-banner-actions">
              <button
                type="button"
                className="sf-banner-btn"
                onClick={() => {
                  setShareBannerNotice(null);
                  clearShareHashInUrl();
                }}
                aria-label="关闭提示"
              >
                <X size={13} />
              </button>
            </span>
          </div>
        </div>
      )}

      {recordingToast && (
        <div
          className={`sf-auto-banner ${
            recordingToast.kind === 'saved'
              ? 'is-switched'
              : recordingToast.kind === 'warn'
                ? 'is-rec-warn'
                : 'is-ready-while-playing'
          }`}
          role="status"
          aria-live="polite"
        >
          <div className="sf-auto-banner-inner">
            <span className="sf-auto-banner-text">
              {recordingToast.kind === 'saved' ? <Check size={13} /> : <Sparkles size={13} />}
              <span>{recordingToast.text}</span>
            </span>
            <span className="sf-auto-banner-actions">
              <button
                type="button"
                className="sf-banner-btn"
                onClick={() => setRecordingToast(null)}
                aria-label="关闭录制提示"
              >
                <X size={13} />
              </button>
            </span>
          </div>
        </div>
      )}

      {sfBanner && (
        <div
          className={`sf-auto-banner is-${sfBanner.kind}`}
          role="status"
          aria-live="polite"
        >
          <div className="sf-auto-banner-inner">
            <span className="sf-auto-banner-text">
              {sfBanner.kind === 'downloading' && (
                <>
                  <Loader2 size={13} className="sf-spin" />
                  <span>
                    正在获取 {sfBanner.name} 音源{' '}
                    {formatByteSize(sfBanner.loaded)} / {formatByteSize(sfBanner.total)} (
                    {sfBanner.total > 0
                      ? Math.min(100, Math.round((sfBanner.loaded / sfBanner.total) * 100))
                      : 0}
                    %) · 暂用当前音色
                  </span>
                </>
              )}
              {sfBanner.kind === 'ready-while-playing' && (
                <>
                  <Sparkles size={13} />
                  <span>{sfBanner.name} 音源已就绪（暂停后自动切换）</span>
                </>
              )}
              {sfBanner.kind === 'switched' && (
                <>
                  <Check size={13} />
                  <span>已切换为 {sfBanner.name} 音源（已缓存，下次秒开）</span>
                </>
              )}
              {sfBanner.kind === 'save-data' && (
                <>
                  <Sparkles size={13} />
                  <span>省流模式 · 推荐下载 MuseScore 3 高清钢琴（14.4 MB，仅首次）</span>
                </>
              )}
              {sfBanner.kind === 'failed' && (
                <span>高清钢琴音色加载失败 · 当前使用基础音色</span>
              )}
            </span>

            <span className="sf-auto-banner-actions">
              {sfBanner.kind === 'downloading' && (
                <button
                  type="button"
                  className="sf-banner-btn"
                  onClick={handleCancelSoundFontDownload}
                >
                  取消
                </button>
              )}
              {sfBanner.kind === 'ready-while-playing' && (
                <button
                  type="button"
                  className="sf-banner-btn is-primary"
                  onClick={() => {
                    const { id, name } = sfBanner;
                    void handleSelectSoundFont(id).then(() => showSwitchedToast(name));
                  }}
                >
                  立即切换
                </button>
              )}
              {(sfBanner.kind === 'save-data' || sfBanner.kind === 'failed') && (
                <>
                  <button
                    type="button"
                    className="sf-banner-btn is-primary"
                    onClick={() => {
                      const rec = findCatalogItem(DEFAULT_RECOMMENDED_SOUNDFONT_ID);
                      if (rec) void handleDownloadCatalogSoundFont(rec, { auto: true });
                    }}
                  >
                    {sfBanner.kind === 'failed' ? '重试' : '立即下载'}
                  </button>
                  <button
                    type="button"
                    className="sf-banner-btn"
                    onClick={() => {
                      setSfBanner(null);
                      if (sfBanner.kind === 'save-data') {
                        updatePrefs({ autoSoundFontDeclined: true });
                      }
                    }}
                    aria-label="关闭提示"
                  >
                    {sfBanner.kind === 'save-data' ? '暂不' : <X size={13} />}
                  </button>
                </>
              )}
              {sfBanner.kind === 'switched' && (
                <button
                  type="button"
                  className="sf-banner-btn"
                  onClick={() => setSfBanner(null)}
                  aria-label="关闭提示"
                >
                  <X size={13} />
                </button>
              )}
            </span>
          </div>
          {sfBanner.kind === 'downloading' && (
            <div className="sf-auto-banner-bar" aria-hidden="true">
              <div
                className="sf-auto-banner-fill"
                style={{
                  width: `${
                    sfBanner.total > 0
                      ? Math.min(100, Math.round((sfBanner.loaded / sfBanner.total) * 100))
                      : 0
                  }%`,
                }}
              />
            </div>
          )}
        </div>
      )}

      {scoreRequiresGm &&
        !activeSoundFontSupportsGm &&
        !isMidiOutActive &&
        !gmHintDismissed &&
        !activeSfDownload && (
          <div className="sf-auto-banner is-gm-warn" role="status" aria-live="polite">
            <div className="sf-auto-banner-inner">
              <span className="sf-auto-banner-text">
                <Volume2 size={13} />
                <span>
                  当前曲谱含 {nonPianoSummary || '其他乐器'}，正在使用的「{activeSoundFontName}」为纯钢琴音源，非钢琴声部将静音
                </span>
              </span>
              <span className="sf-auto-banner-actions">
                {cachedGmSoundFont ? (
                  <button
                    type="button"
                    className="sf-banner-btn is-primary"
                    disabled={Boolean(switchingSfId)}
                    onClick={() => void handleSelectSoundFont(cachedGmSoundFont.id)}
                  >
                    切到 {cachedGmSoundFont.name}
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      className="sf-banner-btn is-primary"
                      disabled={Boolean(switchingSfId)}
                      onClick={() => void handleSelectSoundFont(BUILTIN_SOUNDFONT_ID)}
                      title="立即可用内置 1.3 MB 全乐器 GM 音源（零下载）"
                    >
                      切内置全乐器
                    </button>
                    {(() => {
                      const gmRec = findCatalogItem(DEFAULT_GM_SOUNDFONT_ID);
                      if (!gmRec) return null;
                      return (
                        <button
                          type="button"
                          className="sf-banner-btn"
                          disabled={Boolean(switchingSfId)}
                          onClick={() => void handleDownloadCatalogSoundFont(gmRec, { showBanner: true })}
                          title={`下载 ${gmRec.name}（${formatByteSize(gmRec.sizeBytes)}）以获得高清吉他/贝斯/鼓组音色`}
                        >
                          下载全乐器 ({formatByteSize(gmRec.sizeBytes)})
                        </button>
                      );
                    })()}
                  </>
                )}
                <button
                  type="button"
                  className="sf-banner-btn"
                  onClick={() => {
                    clearSfFeedback();
                    setSoundFontOpen(true);
                  }}
                >
                  音源管理
                </button>
                <button
                  type="button"
                  className="sf-banner-btn"
                  onClick={() => setGmHintDismissed(true)}
                  aria-label="关闭全乐器音源提示"
                >
                  <X size={13} />
                </button>
              </span>
            </div>
          </div>
        )}

      <main ref={workspaceRef} className="workspace">
        <div
          className="pane-top"
          style={{
            flex: showEditor ? `0 0 ${Math.round(effectiveScoreFraction * 100)}%` : '1 1 auto',
          }}
        >
          <ScorePane
            ref={scoreRef}
            validAlphaTex={validAlphaTex}
            syncIndex={syncIndex}
            selection={selection}
            theme={prefs.theme}
            layoutMode={prefs.layoutMode}
            scoreScale={prefs.scoreScale}
            tempoRate={prefs.tempoRate}
            masterVolume={prefs.masterVolume ?? 1}
            volumeToast={volumeToast}
            tracks={tracks}
            scoreViewMode={scoreViewMode}
            tabDisplayMode={tabDisplayMode}
            activeTrackIndex={safeActiveTrackIndex}
            trackMixes={trackMixes}
            muteInternalSynth={isMidiOutActive}
            countInEnabled={countInEnabled}
            metronomeEnabled={metronomeEnabled}
            midiOutActiveLabel={
              isMidiOutActive && selectedMidiOutPort
                ? `${selectedMidiOutPort.name} · Ch ${midiPrefs.midiOutChannel}`
                : null
            }
            waitModeBadge={waitModeEnabled ? `等待 · ${waitPlan.compactLabel}` : null}
            waitSessionActive={waitModeEnabled && waitState.active}
            waitRhStatus={waitRhStatus}
            waitLhStatus={waitLhStatus}
            waitWaiting={waitModeEnabled && waitState.active && waitState.phase === 'waiting'}
            waitHasWrong={waitModeEnabled && waitState.active && waitState.wrongMidis.length > 0}
            externalCountInBeat={
              recorderState.active && recorderState.phase === 'count-in'
                ? recorderState.countInBeat
                : waitState.active
                  ? waitState.countInBeat
                  : null
            }
            loopRange={loopRange}
            isEditMode={editorMode === 'edit'}
            hasSyntaxError={hasSyntaxError}
            iosMuteHintDismissed={prefs.iosMuteHintDismissed}
            onDismissIosMuteHint={() => updatePrefs({ iosMuteHintDismissed: true })}
            onLayoutModeChange={(mode) => updatePrefs({ layoutMode: mode })}
            onScoreScaleChange={(scale) => updatePrefs({ scoreScale: scale })}
            onScoreViewModeChange={handleScoreViewModeChange}
            onTabDisplayModeChange={setTabDisplayMode}
            onToggleTrackMute={handleToggleTrackMute}
            onSelectFromScore={handleSelectFromScore}
            onDoubleTapFromScore={handleDoubleTapFromScore}
            onPlaybackBeatsChange={handlePlaybackBeatsChange}
            onPlayerStateChange={setIsPlaying}
            onPlayerReadyChange={setPlayerReady}
            onProgressChange={(current, end) => setProgress({ current, end: Math.max(1, end) })}
            onChannelLayoutChange={setMidiChannelLayout}
            onMidiFileLoaded={(midiFile) => {
              loadedMidiFileRef.current = midiFile;
              setMidiFileVersion((v) => v + 1);
              waitCtrlRef.current?.loadScore(syncIndexRef.current, midiFile);
              if (recorderCtrlRef.current?.isActive()) {
                suppressAutoOpenDrawerRef.current = true;
              }
              recorderCtrlRef.current?.loadScore(syncIndexRef.current, midiFile);
              replayCtrlRef.current?.loadScoreMidi(
                midiFile,
                replayAccompanimentChannelsRef.current,
              );
            }}
            onMidiEventsPlayed={(events) => {
              midiCtrlRef.current?.handlePlaybackMidiEvents(events);
            }}
            onMetronomeClick={(beatIdx, isCountIn) => {
              metronomeRef.current?.playClick(beatIdx === 0, isCountIn);
            }}
            onPlaybackReset={() => {
              midiCtrlRef.current?.releaseAllTrackedNotes();
            }}
            heatmapMode={effectiveHeatmapMode}
            heatmapTake={selectedTake}
            heatmapAnalysis={selectedAnalysis}
            heatmapStubborn={stubbornSummary}
            heatmapMuted={heatmapMuted}
            onHeatmapModeChange={setHeatmapMode}
            onAuditionBarOriginal={handleAuditionBarOriginal}
            onAuditionBarRecorded={handleAuditionBarRecorded}
            onLoopBarRangeFromHeatmap={handlePracticeBarRange}
          />
        </div>

        {/* Draggable splitter bar & lower editor pane (collapsible like virtual keyboard) */}
        {showEditor && (
          <>
            <div
              className={`split-handle ${editorMode === 'edit' ? 'is-locked' : ''}`}
              onPointerDown={handleSplitterPointerDown}
              role="separator"
              aria-orientation="horizontal"
              aria-label="上下分屏调节把手"
            >
              <span className="split-grip" />
            </div>

            <div className="pane-bottom">
              <SyncBar
                selection={selection}
                isTwoHandPiano={activeTrackIsTwoHand}
                isPercussion={activeTrackIsPercussion}
                activeTrackName={isMultiTrack ? (activeTrack?.name ?? null) : null}
                solfegeMode={prefs.solfegeMode}
                followHand={prefs.followHand}
                canCloseEditor={editorMode === 'read'}
                onToggleSolfegeMode={() =>
                  updatePrefs({
                    solfegeMode: prefs.solfegeMode === 'movable' ? 'fixed' : 'movable',
                  })
                }
                onCycleFollowHand={cycleFollowHand}
                onJumpToHandBeat={handleJumpToHandBeat}
                onCloseEditor={() => updatePrefs({ editorVisible: false })}
              />
              <TextPane
                value={draftAlphaTex}
                editorMode={editorMode}
                theme={prefs.theme}
                selection={selection}
                followHand={prefs.followHand}
                diagnostics={diagnostics}
                onChange={handleDraftChange}
                onSelectFromText={handleSelectFromText}
              />
            </div>
          </>
        )}
      </main>

      {recorderState.active && editorMode === 'read' && (
        <div
          className={`rec-live-bar is-${recorderState.phase}`}
          role="status"
          aria-live="polite"
        >
          <div className="rec-live-main">
            <span className="rec-live-tag">
              <span className="rec-live-dot" aria-hidden="true" />
              <span>
                {recorderState.phase === 'armed'
                  ? '等待首键'
                  : recorderState.phase === 'count-in'
                    ? `预备拍 ${recorderState.countInBeat ?? 1}/${recordingCountInBeats}`
                    : `录制中 · Take #${recorderState.currentTakeNumber}`}
              </span>
            </span>
            <span className="rec-live-chip">{formatRecordingScope(recorderState.loopRange)}</span>
            <span className="rec-live-chip">{recordingTargetBadge}</span>
            <span className="rec-live-chip">{Math.round(recorderState.tempoRate * 100)}%</span>
            <span className="rec-live-stat">
              {recorderState.phase === 'armed' ? (
                '请按下第一个琴键自动开始录制'
              ) : (
                <>
                  {formatRecordingElapsedMs(recorderState.elapsedMs)} · 已录{' '}
                  {recorderState.capturedNoteCount} 音
                  {recorderState.completedTakesInSession > 0
                    ? ` · 已存 ${recorderState.completedTakesInSession} 遍`
                    : ''}
                </>
              )}
            </span>
          </div>
          <div className="rec-live-actions">
            {recorderState.phase === 'armed' ? (
              <>
                <button
                  type="button"
                  className="rec-live-start-btn"
                  onClick={() => recorderCtrlRef.current?.startNow()}
                  title="不等首键，立即开始滚拍录制"
                >
                  <Play size={11} fill="currentColor" />
                  <span>直接开始</span>
                </button>
                <button
                  type="button"
                  className="rec-live-cancel-btn"
                  onClick={() => stopActiveRecording(false, false)}
                  title="取消内录待命"
                >
                  <X size={12} />
                  <span>取消</span>
                </button>
              </>
            ) : (
              <button
                type="button"
                className="rec-live-stop-btn"
                onClick={() => stopActiveRecording(true, true)}
                title="停止内录并查看复盘"
              >
                <Square size={11} fill="currentColor" />
                <span>停止并复盘</span>
              </button>
            )}
          </div>
        </div>
      )}

      {!recorderState.active && waitModeEnabled && editorMode === 'read' && (
        <div
          className={`wait-live-bar is-${waitState.phase} ${
            waitState.wrongMidis.length > 0 ? 'has-wrong' : ''
          }`}
          role="status"
          aria-live="polite"
        >
          <div className="wait-live-main">
            <span className="wait-live-tag">
              <Target size={12} />
              <span>
                {waitState.phase === 'waiting'
                  ? '等待弹奏'
                  : waitState.phase === 'count-in'
                    ? `预备拍 ${waitState.countInBeat ?? ''}`
                    : waitState.phase === 'playing'
                      ? '跟弹中'
                      : waitState.phase === 'finished'
                        ? '练习完成'
                        : '等待模式'}
              </span>
            </span>

            {waitState.phase === 'finished' ? (
              <span className="wait-live-summary">
                命中 {waitState.hitsCount} · 失误 {waitState.mistakesCount}
                {waitAccuracyPct !== null ? ` · 准确率 ${waitAccuracyPct}%` : ''} · 最高连击{' '}
                {waitState.maxStreak}
              </span>
            ) : waitState.active && waitState.expectedMidis.length > 0 ? (
              <span className="wait-note-chips">
                {waitState.expectedLhMidis.length > 0 && (
                  <>
                    <span className="wait-hand-prefix lh">
                      <i className="hand-dot lh" />左
                    </span>
                    {waitState.expectedLhMidis.map((m) => {
                      const matched = waitState.matchedMidis.includes(m);
                      return (
                        <span
                          key={`lh-${m}`}
                          className={`wait-note-chip ${matched ? 'is-ok' : 'is-target-lh'}`}
                        >
                          {matched ? '✓ ' : ''}
                          {midiToScientific(m, currentKeySig)}
                        </span>
                      );
                    })}
                  </>
                )}
                {waitState.expectedRhMidis.length > 0 && (
                  <>
                    {activeTrackIsTwoHand && (
                      <span className="wait-hand-prefix rh">
                        <i className="hand-dot rh" />右
                      </span>
                    )}
                    {waitState.expectedRhMidis.map((m) => {
                      const matched = waitState.matchedMidis.includes(m);
                      return (
                        <span
                          key={`rh-${m}`}
                          className={`wait-note-chip ${matched ? 'is-ok' : 'is-target'}`}
                        >
                          {matched ? '✓ ' : ''}
                          {midiToScientific(m, currentKeySig)}
                        </span>
                      );
                    })}
                  </>
                )}
                {waitState.wrongMidis.slice(0, 3).map((m) => (
                  <span key={`w-${m}`} className="wait-note-chip is-err">
                    ✗ {midiToScientific(m, currentKeySig)}
                  </span>
                ))}
              </span>
            ) : waitState.active ? (
              <span className="wait-live-summary">{waitPlanSummary}</span>
            ) : (
              <span className="wait-live-summary">
                {waitPlanSummary} · 点击播放或按空格开始
              </span>
            )}
          </div>

          <div className="wait-live-actions">
            {waitState.active && (waitState.hitsCount > 0 || waitState.mistakesCount > 0) && (
              <span className="wait-stat-pill">
                连击 {waitState.streak}
                {waitAccuracyPct !== null ? ` · ${waitAccuracyPct}%` : ''}
              </span>
            )}
            {waitState.active && waitState.phase === 'waiting' && (
              <button
                type="button"
                className="wait-act-btn"
                onClick={() => waitCtrlRef.current?.skipCurrentCheckpoint()}
                title="跳过当前音符继续推进"
              >
                <SkipForward size={12} />
                <span>跳过</span>
              </button>
            )}
            {!waitState.active && (
              <button
                type="button"
                className="wait-act-btn is-primary"
                onClick={() => {
                  metronomeRef.current?.unlock();
                  stopOriginalBarAudition();
                  stopActiveRecording(true, false);
                  stopActiveReplay();
                  if (isPlayingRef.current) scoreRef.current?.pause();
                  if (!isMidiOutActiveRef.current) getLivePiano().unlock();
                  const fromTick =
                    waitState.phase === 'finished'
                      ? 0
                      : (selectionRef.current.primaryBeat?.absoluteTick ?? 0);
                  waitCtrlRef.current?.start(fromTick);
                }}
              >
                {waitState.phase === 'finished' ? (
                  <>
                    <RotateCcw size={12} />
                    <span>重练</span>
                  </>
                ) : (
                  <>
                    <Play size={12} />
                    <span>开始</span>
                  </>
                )}
              </button>
            )}
            <button
              type="button"
              className="icon-btn-xs"
              onClick={handleToggleWaitMode}
              title="关闭等待模式"
              aria-label="关闭等待模式"
            >
              <X size={13} />
            </button>
          </div>
        </div>
      )}

      {showKeyboard && (
        <PianoKeyboard
          rhBeats={rhHandBeats}
          lhBeats={lhHandBeats}
          externalMidis={keyboardExternalMidis}
          externalSustain={midiInputSustain || (replayState.playing && replayState.sustainPressed)}
          waitFeedback={waitKeyboardFeedback}
          primaryStaffIndex={primaryStaffIndex}
          followHand={prefs.followHand}
          scoreMidiRange={scoreMidiRange}
          keySignature={currentKeySig}
          autoCenter={prefs.keyboardAutoCenter}
          computerKeysEnabled={
            !libraryOpen &&
            !notesOpen &&
            !soundFontOpen &&
            !midiOpen &&
            !recordingDrawerOpen &&
            !shareTarget
          }
          activeTrackLabel={isMultiTrack ? (activeTrack?.shortName || activeTrack?.name || null) : null}
          onCycleActiveTrack={handleCycleActiveTrack}
          onToggleAutoCenter={() =>
            updatePrefs({ keyboardAutoCenter: !prefs.keyboardAutoCenter })
          }
          onClose={() => updatePrefs({ keyboardVisible: false })}
          onNoteOn={handleLiveNoteOn}
          onNoteOff={handleLiveNoteOff}
          onSustainChange={handleLiveSustainChange}
          onReleaseAll={handleLiveReleaseAll}
        />
      )}

      {editorMode === 'read' && (
        <PracticeBar
          isPlaying={effectiveIsPlaying}
          isReady={playerReady}
          tracks={tracks}
          activeTrackIndex={safeActiveTrackIndex}
          trackMixes={trackMixes}
          isTwoHandPiano={activeTrackIsTwoHand}
          tempoRate={prefs.tempoRate}
          countInEnabled={countInEnabled}
          metronomeEnabled={metronomeEnabled}
          waitModeEnabled={waitModeEnabled}
          waitHandMode={waitHandMode}
          effectiveWaitHand={effectiveWaitHand}
          waitWaiting={waitModeEnabled && waitState.active && waitState.phase === 'waiting'}
          waitPlanSummary={waitPlanSummary}
          loopRange={loopRange}
          currentBarIndex={currentBarIndex}
          totalBars={syncIndex?.barCount ?? 0}
          editorVisible={prefs.editorVisible}
          keyboardVisible={prefs.keyboardVisible}
          progressRatio={progress.current / progress.end}
          onPlayPause={handlePlayPause}
          onStepPrev={() => handleStepBeat(-1)}
          onStepNext={() => handleStepBeat(1)}
          onTempoRateChange={(rate) => updatePrefs({ tempoRate: rate })}
          onToggleCountIn={() => updatePrefs({ countInEnabled: !countInEnabled })}
          onToggleMetronome={() => updatePrefs({ metronomeEnabled: !metronomeEnabled })}
          onToggleWaitMode={handleToggleWaitMode}
          onWaitHandModeChange={handleWaitHandModeChange}
          onSelectActiveTrack={handleSelectActiveTrack}
          onToggleTrackMute={handleToggleTrackMute}
          onSoloTrack={handleSoloTrack}
          onTrackVolumeChange={handleTrackVolumeChange}
          onToggleTrackHandMute={handleToggleTrackHandMute}
          onResetAllMixes={handleResetAllMixes}
          onLoopRangeChange={setLoopRange}
          onToggleEditor={() => updatePrefs({ editorVisible: !prefs.editorVisible })}
          onToggleKeyboard={() => updatePrefs({ keyboardVisible: !prefs.keyboardVisible })}
          isRecording={recorderState.active}
          recordingPhase={recorderState.phase}
          recordingTakeCount={takes.length}
          onToggleRecord={handleToggleRecord}
          onOpenRecordings={() => setRecordingDrawerOpen(true)}
        />
      )}

      <LibraryDrawer
        open={libraryOpen}
        scores={scores}
        activeScoreId={sharedPreview ? null : (activeScore?.id ?? null)}
        hasPresets={PRESET_SCORES.length > 0}
        gitSources={gitSources}
        gitSyncingSourceId={gitSyncingSourceId}
        gitOpeningKey={gitOpeningKey}
        gitBatchCache={gitBatchCache}
        localDirSources={localDirSources}
        localDirPermissions={localDirPermissions}
        localDirScanningId={localDirScanningId}
        localDirOpeningKey={localDirOpeningKey}
        localDirWritingId={localDirWritingId}
        onClose={() => setLibraryOpen(false)}
        onSelectScore={(id) => selectScoreById(id)}
        onCreateBlank={() => void handleCreateBlank()}
        onCreateBlankDuet={() => void handleCreateBlankDuet()}
        onCreateBlankBand={() => void handleCreateBlankBand()}
        onToggleFavorite={(id) => void handleToggleFavorite(id)}
        onShareScore={(score) => {
          setLibraryOpen(false);
          const isCurrentDraft = !sharedPreview && score.id === activeScore?.id;
          setShareTarget(isCurrentDraft ? { ...score, alphaTex: draftAlphaTex } : score);
        }}
        onDeleteScore={(id) => void handleDeleteScore(id)}
        onRestorePresets={() => void handleRestorePresets()}
        onImportCandidates={(list) => void handleImportCandidates(list)}
        onOpenShareLink={handleOpenShareLink}
        onExportBackup={handleExportBackup}
        onRestoreBackup={handleRestoreBackup}
        onSaveGitSource={handleSaveGitSource}
        onSyncGitSource={handleSyncGitSource}
        onRestoreOfficialGitSource={handleRestoreOfficialGitSource}
        onDeleteGitSource={handleDeleteGitSource}
        onOpenRemoteScore={handleOpenRemoteScore}
        onBatchCacheGitSource={handleBatchCacheGitSource}
        onCancelBatchCache={handleCancelBatchCache}
        onMountLocalDir={handleMountLocalDir}
        onRescanLocalDir={handleRescanLocalDir}
        onToggleLocalDirAutoWrite={handleToggleLocalDirAutoWrite}
        onRemoveLocalDir={handleRemoveLocalDir}
        onOpenLocalDirScore={handleOpenLocalDirScore}
        onWriteBackLocalDirScore={handleWriteBackLocalDirScore}
        onWriteBackAllInLocalDir={handleWriteBackAllInLocalDir}
      />

      <NotesDrawer
        open={notesOpen}
        scoreTitle={displayedScore?.title ?? ''}
        notesMarkdown={displayedScore?.notesMarkdown ?? ''}
        onClose={() => setNotesOpen(false)}
        onSaveNotes={handleSaveNotes}
      />

      <ShareSheet score={shareTarget} onClose={() => setShareTarget(null)} />

      <MidiDrawer
        open={midiOpen}
        snapshot={midiSnapshot}
        midiPrefs={midiPrefs}
        isTwoHandPiano={activeTrackIsTwoHand}
        multiTrackLabel={isMultiTrack ? (activeTrack?.name ?? null) : null}
        waitModeEnabled={waitModeEnabled}
        waitHandMode={waitHandMode}
        waitPlanSummary={waitPlanSummary}
        countInEnabled={countInEnabled}
        metronomeEnabled={metronomeEnabled}
        liveInputMidis={midiInputNotes}
        liveInputSustain={midiInputSustain}
        keySignature={currentKeySig}
        onClose={() => setMidiOpen(false)}
        onConnect={async () => {
          await midiCtrlRef.current?.connect();
        }}
        onUpdateMidiPrefs={updateMidiPrefs}
        onToggleWaitMode={handleToggleWaitMode}
        onWaitHandModeChange={handleWaitHandModeChange}
        onToggleCountIn={() => updatePrefs({ countInEnabled: !countInEnabled })}
        onToggleMetronome={() => updatePrefs({ metronomeEnabled: !metronomeEnabled })}
        onTestOutput={() => {
          midiCtrlRef.current?.playTestArpeggio();
        }}
        onPanic={() => {
          midiCtrlRef.current?.sendPanic();
        }}
      />

      <SoundFontDrawer
        open={soundFontOpen}
        activeSoundFontId={activeSoundFontId}
        switchingId={switchingSfId}
        playerReady={playerReady}
        scoreRequiresGm={scoreRequiresGm}
        activeSoundFontSupportsGm={activeSoundFontSupportsGm}
        nonPianoSummary={nonPianoSummary}
        cachedMetas={soundFontMetas}
        activeDownload={activeSfDownload}
        statusMsg={sfStatusMsg}
        errorMsg={sfErrorMsg}
        onClose={() => setSoundFontOpen(false)}
        onClearFeedback={clearSfFeedback}
        onSelectSoundFont={(id) => void handleSelectSoundFont(id)}
        onDownloadCatalog={(item) => void handleDownloadCatalogSoundFont(item)}
        onCancelDownload={handleCancelSoundFontDownload}
        onImportLocalFile={(file) => void handleImportLocalSoundFont(file)}
        onDeleteCached={(id) => void handleDeleteCachedSoundFont(id)}
        onAudition={() => scoreRef.current?.auditionPiano()}
      />

      <RecordingDrawer
        open={recordingDrawerOpen}
        scoreTitle={displayedScore?.title ?? (extractAlphaTexTitle(validAlphaTex) || 'Resona')}
        scoreHash={currentScoreHash}
        takes={takes}
        selectedTakeId={selectedTake?.id ?? null}
        selectedAnalysis={selectedAnalysis}
        replayState={drawerReplayState}
        midiOutAvailable={midiOutAvailable}
        midiOutDeviceLabel={midiOutDeviceLabel}
        isRecording={recorderState.active}
        onClose={() => setRecordingDrawerOpen(false)}
        onSelectTake={handleSelectTake}
        onStartNewRecording={handleStartRecording}
        onPlayPauseReplay={handlePlayPauseReplay}
        onStopReplay={handleStopReplay}
        onSeekReplay={handleSeekReplay}
        onReplaySpeedChange={(rate) => replayCtrlRef.current?.setSpeedRate(rate)}
        onReplayOutputChange={(target) => replayCtrlRef.current?.setOutputTarget(target)}
        onReplayAccompanimentToggle={() =>
          replayCtrlRef.current?.setWithAccompaniment(!replayStateRef.current.withAccompaniment)
        }
        onToggleFavorite={handleToggleTakeFavorite}
        onUpdateNote={handleUpdateTakeNote}
        onDeleteTake={handleDeleteTake}
        onPracticeBarRange={handlePracticeBarRange}
        onCopyAiReport={handleCopyAiReport}
        onExportMarkdown={handleExportTakeMarkdown}
        onExportMidi={handleExportTakeMidi}
        heatmapMode={effectiveHeatmapMode}
        stubbornSummary={stubbornSummary}
        suggestedLoop={suggestedLoop}
        comparableTakes={comparableTakes}
        compareBaseTakeId={effectiveCompareBaseTakeId}
        activeDiff={activeDiff}
        onCompareBaseChange={setCompareBaseTakeId}
        onHeatmapModeChange={setHeatmapMode}
        onAuditionBarOriginal={handleAuditionBarOriginal}
        onAuditionBarRecorded={handleAuditionBarRecorded}
        onAuditionNotePitch={handleAuditionNotePitch}
        onJumpToBar={handleJumpToBar}
      />
    </div>
  );
}
