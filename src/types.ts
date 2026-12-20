export type ThemeMode = 'light' | 'dark';
export type ScoreLayoutMode = 'page' | 'horizontal';
export type FollowHandMode = 'auto' | 'rh' | 'lh';
export type SolfegeMode = 'movable' | 'fixed';
export type EditorMode = 'read' | 'edit';
export type SoundFontFormat = 'sf2' | 'sf3';
export type MidiSustainMode = 'note-extend' | 'cc64';
export type WaitHandMode = 'auto' | 'rh' | 'lh' | 'both';
export type GitProviderKind = 'github' | 'gitea';
export type InstrumentFamily = 'piano' | 'guitar' | 'bass' | 'strings' | 'wind' | 'percussion' | 'other';
export type TabDisplayMode = 'score-tab' | 'tab' | 'score';

export interface GitRemoteEntry {
  path: string; // repo-relative path, e.g. "hoyomix/fontaine/song.atex"
  folder: string; // folder relative to source subPath, e.g. "" or "fontaine"
  name: string; // filename without .atex/.alphatex
  fileName: string; // basename with extension
  sha: string; // git blob SHA for incremental cache validation
  size: number;
}

export interface GitSourceConfig {
  id: string;
  name: string;
  provider: GitProviderKind;
  origin: string; // e.g. "https://github.com" or "https://git.example.com"
  owner: string;
  repo: string;
  branch: string; // empty before first sync -> auto-detected default branch
  subPath: string; // normalized relative folder without leading/trailing slashes
  token?: string; // optional PAT stored locally only (never included in JSON backups)
  useChinaMirror?: boolean; // GitHub public raw mirror acceleration
  lastSyncedAt?: number;
  lastSyncError?: string | null;
  entries: GitRemoteEntry[];
}

export interface LocalDirEntry {
  path: string; // relative path within mounted directory, e.g. "hoyomix/fontaine/song.atex"
  folder: string; // parent subfolder path, e.g. "" or "hoyomix/fontaine"
  name: string; // filename without extension
  fileName: string; // basename with extension
  size: number;
  lastModified: number; // File.lastModified timestamp (ms)
}

export interface LocalDirSourceConfig {
  id: string;
  name: string;
  autoWriteBack: boolean;
  lastScannedAt?: number;
  lastError?: string | null;
  entries: LocalDirEntry[];
}

export interface MidiPrefs {
  midiOutEnabled: boolean;
  midiOutDeviceId: string | null;
  midiOutChannel: number; // 1..16 (auto 4 for Roland SuperNATURAL, 1 default)
  midiOutVelocityScale: number; // 0.3..1.2
  midiOutSustainMode: MidiSustainMode;
  midiInEnabled: boolean;
  midiInDeviceId: string | null; // null = listen to all inputs
  midiInPlayLocalSound: boolean; // false for digital pianos with speakers; true for silent MIDI controllers
}

export interface SoundFontCatalogItem {
  id: string;
  name: string;
  shortName: string;
  fileName: string;
  format: SoundFontFormat;
  sizeBytes: number;
  license: string;
  style: string;
  recommended?: boolean;
  description: string;
  downloadUrl: string;
  cdnUrl?: string;
  sameOriginAsset?: string;
  mirrorUrls?: string[];
  corsMirrorUrls?: string[];
  sourceLabel: string;
  directCors?: boolean;
  isFullGm?: boolean;
}

export interface SoundFontMeta {
  id: string;
  name: string;
  fileName: string;
  format: SoundFontFormat;
  sizeBytes: number;
  source: 'catalog' | 'custom';
  catalogId?: string;
  presetName?: string;
  presetCount?: number;
  hasPercussion?: boolean;
  addedAt: number;
}

export interface ScoreRecord {
  id: string;
  title: string;
  alphaTex: string;
  notesMarkdown: string;
  sourceFileName?: string;
  isPreset?: boolean;
  presetKey?: string;
  favorite?: boolean;
  lastBarIndex?: number;
  remoteSourceId?: string;
  remotePath?: string;
  remoteSha?: string;
  remoteFolder?: string;
  remoteSyncedAt?: number;
  remoteLocalModified?: boolean;
  localDirSourceId?: string;
  localDirPath?: string;
  localDirLastModified?: number;
  localDirFolder?: string;
  localDirDirty?: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface UserPrefs {
  theme: ThemeMode;
  layoutMode: ScoreLayoutMode;
  scoreScale: number; // 0.65 - 1.35
  splitRatio: number; // 0.25 - 0.75 (fraction for score pane)
  solfegeMode: SolfegeMode;
  followHand: FollowHandMode;
  keyboardVisible: boolean;
  keyboardAutoCenter: boolean;
  editorVisible: boolean;
  masterVolume: number; // 0.0 - 1.0
  activeScoreId: string | null;
  tempoRate: number; // 0.5 - 1.25
  activeSoundFontId?: string;
  autoSoundFontDeclined?: boolean;
  defaultGitSourceSeeded?: boolean;
  iosMuteHintDismissed?: boolean;
  countInEnabled?: boolean;
  metronomeEnabled?: boolean;
  waitModeEnabled?: boolean;
  waitHandMode?: WaitHandMode;
  midi?: Partial<MidiPrefs>;
}

export interface BackupPayload {
  schema: 'piano-board-backup';
  version: 1;
  exportedAt: string;
  prefs: Partial<UserPrefs>;
  scores: ScoreRecord[];
}

export interface DiagnosticItem {
  severity: 'error' | 'warning' | 'hint';
  code: number;
  message: string;
  from: number;
  to: number;
  line: number;
  col: number;
}

export interface NoteSyncEntry {
  key: string; // track:staff:bar:voice:beat:note
  beatKey: string;
  trackIndex: number;
  staffIndex: number;
  barIndex: number;
  voiceIndex: number;
  beatIndex: number;
  noteIndex: number;
  midi: number;
  isTieDestination: boolean;
  fret?: number | null;
  stringNumber?: number | null; // 1-based guitar convention (1 = highest/thinnest string)
  from: number; // 0-based inclusive
  to: number; // 0-based exclusive
  line: number;
  col: number;
  rawText: string;
}

export interface BeatSyncEntry {
  key: string; // track:staff:bar:voice:beat
  trackIndex: number;
  staffIndex: number;
  barIndex: number;
  voiceIndex: number;
  beatIndex: number;
  isRest: boolean;
  isGrace?: boolean;
  barStartTick: number;
  tickInBar: number;
  absoluteTick: number;
  playbackDuration: number;
  durationValue: number;
  dots: number;
  tupletNumerator: number;
  tupletDenominator: number;
  chordName: string | null;
  sectionText: string | null;
  keySignature: number;
  keySignatureType: number;
  clef: number;
  from: number; // 0-based inclusive
  to: number; // 0-based exclusive
  line: number;
  col: number;
  rawText: string;
  notes: NoteSyncEntry[];
}

export interface TimelineStep {
  index: number;
  absoluteTick: number;
  barIndex: number;
  tickInBar: number;
  beats: BeatSyncEntry[];
}

export interface ScoreTrackInfo {
  index: number;
  name: string;
  shortName: string;
  staffCount: number;
  isTwoHandPiano: boolean;
  isPercussion: boolean;
  program: number;
  instrumentFamily: InstrumentFamily;
  hasTablature: boolean;
  hasStandardNotation: boolean;
  isStringed: boolean;
}

export interface TrackMixState {
  muted: boolean;
  muteRh: boolean;
  muteLh: boolean;
  volume: number; // 0..1
}

export type ScoreViewMode = 'all' | number;

export interface SyncIndex {
  isTwoHandPiano: boolean;
  trackCount: number;
  tracks: ScoreTrackInfo[];
  staffCount: number;
  barCount: number;
  beatByKey: Map<string, BeatSyncEntry>;
  noteByKey: Map<string, NoteSyncEntry>;
  beatsByOffset: BeatSyncEntry[];
  notesByOffset: NoteSyncEntry[];
  beatsByBarStaff: Map<string, BeatSyncEntry[]>; // `${trackIndex}:${barIndex}:${staffIndex}`
  beatsByBarStaffVoice: Map<string, BeatSyncEntry[]>; // `${trackIndex}:${barIndex}:${staffIndex}:${voiceIndex}`
  timeline: TimelineStep[];
  barStartTicks: number[];
  barEndTicks: number[];
  diagnostics: DiagnosticItem[];
}

export interface ActiveSelection {
  primaryBeatKey: string | null;
  primaryNoteKey: string | null;
  activeBeatKeys: string[]; // all simultaneously sounding beats (e.g. RH + LH, all voices)
  rhBeat: BeatSyncEntry | null;
  lhBeat: BeatSyncEntry | null;
  rhBeats: BeatSyncEntry[];
  lhBeats: BeatSyncEntry[];
  primaryBeat: BeatSyncEntry | null;
  primaryNote: NoteSyncEntry | null;
  source: 'score' | 'text' | 'playback' | 'step' | 'wait' | 'init';
}

export interface LoopRange {
  startBar: number; // 0-based inclusive
  endBar: number; // 0-based inclusive
}
