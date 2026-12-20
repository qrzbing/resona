import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { PracticeTake } from '../recordingTypes';
import type {
  BackupPayload,
  GitSourceConfig,
  LocalDirSourceConfig,
  MidiPrefs,
  ScoreRecord,
  SoundFontMeta,
  UserPrefs,
} from '../types';
import { PRESET_SCORES } from './presets';
import { BUILTIN_SOUNDFONT_ID } from './soundfontCatalog';

interface PianoBoardDB extends DBSchema {
  scores: {
    key: string;
    value: ScoreRecord;
    indexes: { 'by-updated': number };
  };
  meta: {
    key: string;
    value: unknown;
  };
  soundfontMeta: {
    key: string;
    value: SoundFontMeta;
  };
  soundfontBlobs: {
    key: string;
    value: ArrayBuffer;
  };
  recordings: {
    key: string;
    value: PracticeTake;
    indexes: { 'by-score': string; 'by-created': number };
  };
}

const DB_NAME = 'piano-board-db';
const DB_VERSION = 3;
const PREFS_KEY = 'user-prefs';
const GIT_SOURCES_KEY = 'git-sources-v1';
const LOCAL_DIR_SOURCES_KEY = 'local-dir-sources-v1';
const LOCAL_DIR_HANDLE_PREFIX = 'local-dir-handle:';
const SEEDED_KEY = 'presets-seeded-v1';
const SEEDED_PRESET_IDS_KEY = 'seeded-preset-ids-v2';
const LS_SCORES_KEY = 'piano-board-fallback-scores-v1';
const LS_PREFS_KEY = 'piano-board-fallback-prefs-v1';
const LS_GIT_SOURCES_KEY = 'piano-board-fallback-git-sources-v1';
const LS_LOCAL_DIR_SOURCES_KEY = 'piano-board-fallback-local-dir-sources-v1';
const LS_SEEDED_IDS_KEY = 'piano-board-seeded-preset-ids-v2';
const LS_RECORDINGS_KEY = 'piano-board-fallback-recordings-v1';

export const DEFAULT_MIDI_PREFS: MidiPrefs = {
  midiOutEnabled: false,
  midiOutDeviceId: null,
  midiOutChannel: 1,
  midiOutVelocityScale: 0.85,
  midiOutSustainMode: 'note-extend',
  midiInEnabled: true,
  midiInDeviceId: null,
  midiInPlayLocalSound: false,
};

export const DEFAULT_PREFS: UserPrefs = {
  theme: 'light',
  layoutMode: 'page',
  scoreScale: 0.9,
  splitRatio: 0.52,
  solfegeMode: 'movable',
  followHand: 'auto',
  keyboardVisible: false,
  keyboardAutoCenter: true,
  editorVisible: true,
  masterVolume: 1,
  activeScoreId: PRESET_SCORES[0]?.id ?? null,
  tempoRate: 1,
  activeSoundFontId: BUILTIN_SOUNDFONT_ID,
  iosMuteHintDismissed: false,
  countInEnabled: false,
  metronomeEnabled: false,
  waitModeEnabled: false,
  waitHandMode: 'auto',
  midi: DEFAULT_MIDI_PREFS,
};

let dbPromise: Promise<IDBPDatabase<PianoBoardDB>> | null = null;
let useFallbackStorage = false;
let memoryScores: ScoreRecord[] = [...PRESET_SCORES];
let memoryPrefs: UserPrefs = { ...DEFAULT_PREFS };
let memoryGitSources: GitSourceConfig[] = [];
let memoryLocalDirSources: LocalDirSourceConfig[] = [];
const memoryLocalDirHandles = new Map<string, unknown>();
const memorySoundFontMeta = new Map<string, SoundFontMeta>();
const memorySoundFontBlobs = new Map<string, ArrayBuffer>();
let memoryRecordings: PracticeTake[] = [];

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

function readFallbackScores(): ScoreRecord[] {
  try {
    const raw = window.localStorage.getItem(LS_SCORES_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as ScoreRecord[];
      if (Array.isArray(parsed) && parsed.length > 0) {
        memoryScores = parsed;
      }
    }
  } catch {
    // ignore localStorage failure
  }
  return sortScores(memoryScores);
}

function writeFallbackScores(list: ScoreRecord[]): void {
  memoryScores = [...list];
  try {
    window.localStorage.setItem(LS_SCORES_KEY, JSON.stringify(memoryScores));
  } catch {
    // ignore
  }
}

function readFallbackPrefs(): UserPrefs {
  try {
    const raw = window.localStorage.getItem(LS_PREFS_KEY);
    if (raw) {
      memoryPrefs = { ...DEFAULT_PREFS, ...(JSON.parse(raw) as Partial<UserPrefs>) };
    }
  } catch {
    // ignore
  }
  return memoryPrefs;
}

function writeFallbackPrefs(prefs: UserPrefs): void {
  memoryPrefs = { ...prefs };
  try {
    window.localStorage.setItem(LS_PREFS_KEY, JSON.stringify(memoryPrefs));
  } catch {
    // ignore
  }
}

function sortScores(list: ScoreRecord[]): ScoreRecord[] {
  return [...list].sort((a, b) => {
    if (Boolean(a.favorite) !== Boolean(b.favorite)) {
      return a.favorite ? -1 : 1;
    }
    return b.updatedAt - a.updatedAt;
  });
}

async function getDb(): Promise<IDBPDatabase<PianoBoardDB> | null> {
  if (useFallbackStorage || typeof indexedDB === 'undefined') {
    useFallbackStorage = true;
    return null;
  }
  if (!dbPromise) {
    dbPromise = withTimeout(
      openDB<PianoBoardDB>(DB_NAME, DB_VERSION, {
        upgrade(db) {
          if (!db.objectStoreNames.contains('scores')) {
            const store = db.createObjectStore('scores', { keyPath: 'id' });
            store.createIndex('by-updated', 'updatedAt');
          }
          if (!db.objectStoreNames.contains('meta')) {
            db.createObjectStore('meta');
          }
          if (!db.objectStoreNames.contains('soundfontMeta')) {
            db.createObjectStore('soundfontMeta', { keyPath: 'id' });
          }
          if (!db.objectStoreNames.contains('soundfontBlobs')) {
            db.createObjectStore('soundfontBlobs');
          }
          if (!db.objectStoreNames.contains('recordings')) {
            const recStore = db.createObjectStore('recordings', { keyPath: 'id' });
            recStore.createIndex('by-score', 'scoreId');
            recStore.createIndex('by-created', 'createdAt');
          }
        },
      }),
      2000,
      'IndexedDB open',
    );
  }
  try {
    return await dbPromise;
  } catch (err) {
    console.warn('[db] IndexedDB unavailable, falling back to localStorage/memory:', err);
    useFallbackStorage = true;
    dbPromise = null;
    return null;
  }
}

export async function initLibrary(): Promise<{ scores: ScoreRecord[]; prefs: UserPrefs }> {
  try {
    const db = await getDb();
    if (!db) {
      let scores = readFallbackScores();
      let seededIds: string[] = [];
      try {
        const rawIds = window.localStorage.getItem(LS_SEEDED_IDS_KEY);
        if (rawIds) seededIds = JSON.parse(rawIds) as string[];
      } catch {
        // ignore
      }
      const seededSet = new Set(seededIds);
      const existingMap = new Map(scores.map((s) => [s.id, s]));
      let changed = false;
      for (const preset of PRESET_SCORES) {
        const existingItem = existingMap.get(preset.id);
        if (!seededSet.has(preset.id) && !existingItem) {
          existingMap.set(preset.id, preset);
          changed = true;
        } else if (
          existingItem?.isPreset &&
          (existingItem.updatedAt < preset.updatedAt || existingItem.presetKey !== preset.presetKey)
        ) {
          existingMap.set(preset.id, { ...preset, favorite: existingItem.favorite });
          changed = true;
        }
        seededSet.add(preset.id);
      }
      if (changed) {
        scores = sortScores(Array.from(existingMap.values()));
        writeFallbackScores(scores);
      }
      try {
        window.localStorage.setItem(LS_SEEDED_IDS_KEY, JSON.stringify(Array.from(seededSet)));
      } catch {
        // ignore
      }
      const prefs = readFallbackPrefs();
      if (!prefs.activeScoreId || !scores.some((s) => s.id === prefs.activeScoreId)) {
        prefs.activeScoreId = scores[0]?.id ?? null;
      }
      return { scores, prefs };
    }

    const seeded = await db.get('meta', SEEDED_KEY);
    const seededIdsRaw = (await db.get('meta', SEEDED_PRESET_IDS_KEY)) as string[] | undefined;
    const existing = await db.getAll('scores');
    const seededSet = new Set<string>(seededIdsRaw ?? []);

    if (!seeded && existing.length === 0) {
      const tx = db.transaction(['scores', 'meta'], 'readwrite');
      for (const preset of PRESET_SCORES) {
        await tx.objectStore('scores').put(preset);
        seededSet.add(preset.id);
      }
      await tx.objectStore('meta').put(true, SEEDED_KEY);
      await tx.objectStore('meta').put(Array.from(seededSet), SEEDED_PRESET_IDS_KEY);
      await tx.done;
    } else {
      // Seed newly added presets and silently refresh untouched built-in presets when updated
      const existingById = new Map(existing.map((s) => [s.id, s]));
      const toPut: ScoreRecord[] = [];
      for (const preset of PRESET_SCORES) {
        const prev = existingById.get(preset.id);
        if (!seededSet.has(preset.id) && !prev) {
          toPut.push(preset);
        } else if (
          prev?.isPreset &&
          (prev.updatedAt < preset.updatedAt || prev.presetKey !== preset.presetKey)
        ) {
          toPut.push({ ...preset, favorite: prev.favorite });
        }
      }
      if (toPut.length > 0 || !seededIdsRaw) {
        const tx = db.transaction(['scores', 'meta'], 'readwrite');
        for (const item of toPut) {
          await tx.objectStore('scores').put(item);
        }
        for (const preset of PRESET_SCORES) {
          seededSet.add(preset.id);
        }
        await tx.objectStore('meta').put(Array.from(seededSet), SEEDED_PRESET_IDS_KEY);
        await tx.done;
      }
    }

    const scores = await listScores();
    const savedPrefs = (await db.get('meta', PREFS_KEY)) as Partial<UserPrefs> | undefined;
    const prefs: UserPrefs = {
      ...DEFAULT_PREFS,
      ...(savedPrefs ?? {}),
    };

    if (!prefs.activeScoreId || !scores.some((s) => s.id === prefs.activeScoreId)) {
      prefs.activeScoreId = scores[0]?.id ?? null;
    }

    return { scores, prefs };
  } catch (err) {
    console.warn('[db] initLibrary failed, using fallback:', err);
    useFallbackStorage = true;
    const scores = readFallbackScores();
    const prefs = readFallbackPrefs();
    return { scores, prefs };
  }
}

export async function listScores(): Promise<ScoreRecord[]> {
  const db = await getDb();
  if (!db) return readFallbackScores();
  const all = await db.getAll('scores');
  return sortScores(all);
}

export async function saveScore(score: ScoreRecord): Promise<void> {
  const updated = { ...score, updatedAt: Date.now() };
  const db = await getDb();
  if (!db) {
    const cur = readFallbackScores();
    const exists = cur.some((s) => s.id === updated.id);
    writeFallbackScores(exists ? cur.map((s) => (s.id === updated.id ? updated : s)) : [updated, ...cur]);
    return;
  }
  await db.put('scores', updated);
}

export async function deleteScore(id: string): Promise<void> {
  const db = await getDb();
  if (!db) {
    writeFallbackScores(readFallbackScores().filter((s) => s.id !== id));
    return;
  }
  await db.delete('scores', id);
}

export async function restorePresets(): Promise<ScoreRecord[]> {
  const db = await getDb();
  if (!db) {
    const map = new Map(readFallbackScores().map((s) => [s.id, s]));
    for (const preset of PRESET_SCORES) {
      map.set(preset.id, { ...preset });
    }
    const next = sortScores(Array.from(map.values()));
    writeFallbackScores(next);
    return next;
  }
  const tx = db.transaction('scores', 'readwrite');
  for (const preset of PRESET_SCORES) {
    await tx.store.put({ ...preset });
  }
  await tx.done;
  return listScores();
}

export async function savePrefs(prefs: UserPrefs): Promise<void> {
  const db = await getDb();
  if (!db) {
    writeFallbackPrefs(prefs);
    return;
  }
  await db.put('meta', prefs, PREFS_KEY);
}

export async function createBackupPayload(prefs: UserPrefs): Promise<BackupPayload> {
  const scores = await listScores();
  return {
    schema: 'piano-board-backup',
    version: 1,
    exportedAt: new Date().toISOString(),
    prefs,
    scores,
  };
}

export function validateBackupPayload(raw: unknown): BackupPayload {
  if (!raw || typeof raw !== 'object') {
    throw new Error('备份文件格式无效：不是有效的 JSON 对象');
  }
  const obj = raw as Partial<BackupPayload>;
  if (obj.schema !== 'piano-board-backup' || !Array.isArray(obj.scores)) {
    throw new Error('备份文件格式无效：缺少 piano-board-backup 标识或曲谱列表');
  }
  const cleanScores: ScoreRecord[] = obj.scores
    .filter(
      (s): s is ScoreRecord =>
        Boolean(s) && typeof s.id === 'string' && typeof s.alphaTex === 'string',
    )
    .map((s) => ({
      id: s.id,
      title: typeof s.title === 'string' && s.title.trim() ? s.title : '未命名曲谱',
      alphaTex: s.alphaTex,
      notesMarkdown: typeof s.notesMarkdown === 'string' ? s.notesMarkdown : '',
      sourceFileName: s.sourceFileName,
      isPreset: Boolean(s.isPreset),
      presetKey: s.presetKey,
      favorite: Boolean(s.favorite),
      lastBarIndex: typeof s.lastBarIndex === 'number' ? s.lastBarIndex : undefined,
      remoteSourceId: typeof s.remoteSourceId === 'string' ? s.remoteSourceId : undefined,
      remotePath: typeof s.remotePath === 'string' ? s.remotePath : undefined,
      remoteSha: typeof s.remoteSha === 'string' ? s.remoteSha : undefined,
      remoteFolder: typeof s.remoteFolder === 'string' ? s.remoteFolder : undefined,
      remoteSyncedAt: typeof s.remoteSyncedAt === 'number' ? s.remoteSyncedAt : undefined,
      remoteLocalModified: Boolean(s.remoteLocalModified) || undefined,
      localDirSourceId: typeof s.localDirSourceId === 'string' ? s.localDirSourceId : undefined,
      localDirPath: typeof s.localDirPath === 'string' ? s.localDirPath : undefined,
      localDirLastModified:
        typeof s.localDirLastModified === 'number' ? s.localDirLastModified : undefined,
      localDirFolder: typeof s.localDirFolder === 'string' ? s.localDirFolder : undefined,
      localDirDirty: Boolean(s.localDirDirty) || undefined,
      createdAt: typeof s.createdAt === 'number' ? s.createdAt : Date.now(),
      updatedAt: typeof s.updatedAt === 'number' ? s.updatedAt : Date.now(),
    }));

  return {
    schema: 'piano-board-backup',
    version: 1,
    exportedAt: typeof obj.exportedAt === 'string' ? obj.exportedAt : new Date().toISOString(),
    prefs: obj.prefs && typeof obj.prefs === 'object' ? obj.prefs : {},
    scores: cleanScores,
  };
}

export async function importBackupPayload(
  payload: BackupPayload,
  mode: 'merge' | 'overwrite',
): Promise<{ scores: ScoreRecord[]; prefs: Partial<UserPrefs>; importedCount: number }> {
  const db = await getDb();
  if (!db) {
    const map =
      mode === 'overwrite' ? new Map<string, ScoreRecord>() : new Map(readFallbackScores().map((s) => [s.id, s]));
    let importedCount = 0;
    for (const incoming of payload.scores) {
      const existing = map.get(incoming.id);
      if (mode === 'merge' && existing && existing.updatedAt >= incoming.updatedAt) {
        continue;
      }
      map.set(incoming.id, incoming);
      importedCount += 1;
    }
    const next = sortScores(Array.from(map.values()));
    writeFallbackScores(next);
    if (mode === 'overwrite' && payload.prefs) {
      writeFallbackPrefs({ ...readFallbackPrefs(), ...payload.prefs });
    }
    return { scores: next, prefs: payload.prefs ?? {}, importedCount };
  }

  const tx = db.transaction(['scores', 'meta'], 'readwrite');
  const store = tx.objectStore('scores');

  if (mode === 'overwrite') {
    await store.clear();
  }

  let importedCount = 0;
  for (const incoming of payload.scores) {
    if (mode === 'merge') {
      const existing = await store.get(incoming.id);
      if (existing && existing.updatedAt >= incoming.updatedAt) {
        continue;
      }
    }
    await store.put(incoming);
    importedCount += 1;
  }

  if (mode === 'overwrite' && payload.prefs) {
    const existingPrefs = ((await tx.objectStore('meta').get(PREFS_KEY)) ??
      DEFAULT_PREFS) as UserPrefs;
    await tx.objectStore('meta').put({ ...existingPrefs, ...payload.prefs }, PREFS_KEY);
  }

  await tx.done;
  const scores = await listScores();
  return { scores, prefs: payload.prefs ?? {}, importedCount };
}

export function generateScoreId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `score-${crypto.randomUUID()}`;
  }
  return `score-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function generateSoundFontId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `sf-${crypto.randomUUID()}`;
  }
  return `sf-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function generateGitSourceId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `git-${crypto.randomUUID()}`;
  }
  return `git-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function readFallbackGitSources(): GitSourceConfig[] {
  try {
    const raw = window.localStorage.getItem(LS_GIT_SOURCES_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as GitSourceConfig[];
      if (Array.isArray(parsed)) {
        memoryGitSources = parsed;
      }
    }
  } catch {
    // ignore localStorage failure
  }
  return memoryGitSources;
}

function writeFallbackGitSources(list: GitSourceConfig[]): void {
  memoryGitSources = [...list];
  try {
    window.localStorage.setItem(LS_GIT_SOURCES_KEY, JSON.stringify(memoryGitSources));
  } catch {
    // ignore
  }
}

export async function listGitSources(): Promise<GitSourceConfig[]> {
  const db = await getDb();
  if (!db) return readFallbackGitSources();
  const saved = (await db.get('meta', GIT_SOURCES_KEY)) as GitSourceConfig[] | undefined;
  return Array.isArray(saved) ? saved : [];
}

export async function saveGitSources(sources: GitSourceConfig[]): Promise<void> {
  const db = await getDb();
  if (!db) {
    writeFallbackGitSources(sources);
    return;
  }
  await db.put('meta', sources, GIT_SOURCES_KEY);
}

export function generateLocalDirSourceId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `ldir-${crypto.randomUUID()}`;
  }
  return `ldir-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function readFallbackLocalDirSources(): LocalDirSourceConfig[] {
  try {
    const raw = window.localStorage.getItem(LS_LOCAL_DIR_SOURCES_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as LocalDirSourceConfig[];
      if (Array.isArray(parsed)) {
        memoryLocalDirSources = parsed;
      }
    }
  } catch {
    // ignore
  }
  return memoryLocalDirSources;
}

function writeFallbackLocalDirSources(list: LocalDirSourceConfig[]): void {
  memoryLocalDirSources = [...list];
  try {
    window.localStorage.setItem(LS_LOCAL_DIR_SOURCES_KEY, JSON.stringify(memoryLocalDirSources));
  } catch {
    // ignore
  }
}

export async function listLocalDirSources(): Promise<LocalDirSourceConfig[]> {
  const db = await getDb();
  if (!db) return readFallbackLocalDirSources();
  const saved = (await db.get('meta', LOCAL_DIR_SOURCES_KEY)) as LocalDirSourceConfig[] | undefined;
  return Array.isArray(saved) ? saved : [];
}

export async function saveLocalDirSources(sources: LocalDirSourceConfig[]): Promise<void> {
  const db = await getDb();
  if (!db) {
    writeFallbackLocalDirSources(sources);
    return;
  }
  await db.put('meta', sources, LOCAL_DIR_SOURCES_KEY);
}

export async function saveLocalDirHandle(sourceId: string, handle: unknown): Promise<void> {
  memoryLocalDirHandles.set(sourceId, handle);
  const db = await getDb();
  if (!db) return;
  try {
    await db.put('meta', handle, `${LOCAL_DIR_HANDLE_PREFIX}${sourceId}`);
  } catch (err) {
    console.warn('[db] Could not persist FileSystemDirectoryHandle:', err);
  }
}

export async function getLocalDirHandle<T = unknown>(sourceId: string): Promise<T | null> {
  const mem = memoryLocalDirHandles.get(sourceId);
  if (mem) return mem as T;
  const db = await getDb();
  if (!db) return null;
  try {
    const saved = await db.get('meta', `${LOCAL_DIR_HANDLE_PREFIX}${sourceId}`);
    if (saved) {
      memoryLocalDirHandles.set(sourceId, saved);
      return saved as T;
    }
  } catch (err) {
    console.warn('[db] Could not read FileSystemDirectoryHandle:', err);
  }
  return null;
}

export async function deleteLocalDirHandle(sourceId: string): Promise<void> {
  memoryLocalDirHandles.delete(sourceId);
  const db = await getDb();
  if (!db) return;
  try {
    await db.delete('meta', `${LOCAL_DIR_HANDLE_PREFIX}${sourceId}`);
  } catch {
    // ignore
  }
}

export async function listSoundFontMetas(): Promise<SoundFontMeta[]> {
  const db = await getDb();
  if (!db) {
    return Array.from(memorySoundFontMeta.values()).sort((a, b) => b.addedAt - a.addedAt);
  }
  const list = await db.getAll('soundfontMeta');
  return list.sort((a, b) => b.addedAt - a.addedAt);
}

export async function saveSoundFont(meta: SoundFontMeta, data: ArrayBuffer): Promise<void> {
  const db = await getDb();
  if (!db) {
    memorySoundFontMeta.set(meta.id, meta);
    memorySoundFontBlobs.set(meta.id, data);
    return;
  }
  const tx = db.transaction(['soundfontMeta', 'soundfontBlobs'], 'readwrite');
  await tx.objectStore('soundfontMeta').put(meta);
  await tx.objectStore('soundfontBlobs').put(data, meta.id);
  await tx.done;
}

export async function getSoundFontData(id: string): Promise<ArrayBuffer | null> {
  const db = await getDb();
  if (!db) {
    return memorySoundFontBlobs.get(id) ?? null;
  }
  return (await db.get('soundfontBlobs', id)) ?? null;
}

export async function deleteSoundFont(id: string): Promise<void> {
  const db = await getDb();
  if (!db) {
    memorySoundFontMeta.delete(id);
    memorySoundFontBlobs.delete(id);
    return;
  }
  const tx = db.transaction(['soundfontMeta', 'soundfontBlobs'], 'readwrite');
  await tx.objectStore('soundfontMeta').delete(id);
  await tx.objectStore('soundfontBlobs').delete(id);
  await tx.done;
}

function sortTakes(list: PracticeTake[]): PracticeTake[] {
  return [...list].sort((a, b) => b.createdAt - a.createdAt);
}

function readFallbackRecordings(): PracticeTake[] {
  try {
    const raw = window.localStorage.getItem(LS_RECORDINGS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as PracticeTake[];
      if (Array.isArray(parsed)) {
        memoryRecordings = parsed;
      }
    }
  } catch {
    // ignore localStorage failure
  }
  return sortTakes(memoryRecordings);
}

function writeFallbackRecordings(list: PracticeTake[]): void {
  memoryRecordings = [...list];
  try {
    window.localStorage.setItem(LS_RECORDINGS_KEY, JSON.stringify(memoryRecordings));
  } catch {
    // ignore
  }
}

export function generateTakeId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `take-${crypto.randomUUID()}`;
  }
  return `take-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export async function listTakesByScore(scoreId: string): Promise<PracticeTake[]> {
  const db = await getDb();
  if (!db) {
    return sortTakes(readFallbackRecordings().filter((t) => t.scoreId === scoreId));
  }
  const list = await db.getAllFromIndex('recordings', 'by-score', scoreId);
  return sortTakes(list);
}

export async function listAllTakes(): Promise<PracticeTake[]> {
  const db = await getDb();
  if (!db) {
    return readFallbackRecordings();
  }
  const list = await db.getAll('recordings');
  return sortTakes(list);
}

export async function saveTake(take: PracticeTake): Promise<void> {
  const db = await getDb();
  if (!db) {
    const cur = readFallbackRecordings();
    const exists = cur.some((t) => t.id === take.id);
    writeFallbackRecordings(exists ? cur.map((t) => (t.id === take.id ? take : t)) : [take, ...cur]);
    return;
  }
  await db.put('recordings', take);
}

export async function updateTake(
  id: string,
  patch: Partial<Pick<PracticeTake, 'favorite' | 'userNote' | 'quickSummary'>>,
): Promise<PracticeTake | null> {
  const db = await getDb();
  if (!db) {
    const cur = readFallbackRecordings();
    const existing = cur.find((t) => t.id === id);
    if (!existing) return null;
    const updated: PracticeTake = { ...existing, ...patch };
    writeFallbackRecordings(cur.map((t) => (t.id === id ? updated : t)));
    return updated;
  }
  const tx = db.transaction('recordings', 'readwrite');
  const existing = await tx.store.get(id);
  if (!existing) {
    await tx.done;
    return null;
  }
  const updated: PracticeTake = { ...existing, ...patch };
  await tx.store.put(updated);
  await tx.done;
  return updated;
}

export async function deleteTake(id: string): Promise<void> {
  const db = await getDb();
  if (!db) {
    writeFallbackRecordings(readFallbackRecordings().filter((t) => t.id !== id));
    return;
  }
  await db.delete('recordings', id);
}

export async function deleteTakesByScore(scoreId: string): Promise<void> {
  const db = await getDb();
  if (!db) {
    writeFallbackRecordings(readFallbackRecordings().filter((t) => t.scoreId !== scoreId));
    return;
  }
  const tx = db.transaction('recordings', 'readwrite');
  const keys = await tx.store.index('by-score').getAllKeys(scoreId);
  for (const key of keys) {
    await tx.store.delete(key);
  }
  await tx.done;
}
