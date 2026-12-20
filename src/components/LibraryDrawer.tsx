import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Cloud,
  CloudDownload,
  Copy,
  Database,
  Download,
  FileCode2,
  FilePlus2,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  GitBranch,
  HardDrive,
  Link2,
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Settings2,
  Share2,
  Star,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  BackupPayload,
  GitProviderKind,
  GitRemoteEntry,
  GitSourceConfig,
  LocalDirEntry,
  LocalDirSourceConfig,
  ScoreRecord,
} from '../types';
import {
  exportAsAtex,
  exportAsMarkdown,
  parseImportedContent,
  sanitizeFileName,
  triggerFileDownload,
  type ParsedImportCandidate,
} from '../engine/markdownCodec';
import { getInstrumentFamilyLabel } from '../engine/alphatexSync';
import {
  EXTERNAL_SCORE_EXTENSIONS,
  convertExternalScoreToCandidate,
  inspectExternalScoreBytesAsync,
  isExternalScoreFileName,
  looksLikeMuseScoreXmlText,
  looksLikeMusicXmlText,
  type InspectedExternalScore,
} from '../engine/scoreImport';
import { copyTextToClipboard, extractShareToken } from '../engine/shareLink';
import {
  buildGiteaCorsSnippet,
  createDefaultOfficialGitSource,
  formatGitSourceUrl,
  isSameGitRepo,
  parseGitSourceUrl,
} from '../engine/gitSource';
import {
  isLocalDirPickerSupported,
  parseFallbackFolderFiles,
  type FsPermissionState,
} from '../engine/localDirSource';
import { validateBackupPayload } from '../data/db';

export interface GitSourceDraftInput {
  id?: string;
  name: string;
  provider: GitProviderKind;
  origin: string;
  owner: string;
  repo: string;
  branch: string;
  subPath: string;
  token?: string;
  useChinaMirror?: boolean;
}

interface LibraryDrawerProps {
  open: boolean;
  scores: ScoreRecord[];
  activeScoreId: string | null;
  hasPresets: boolean;
  gitSources: GitSourceConfig[];
  gitSyncingSourceId: string | null;
  gitOpeningKey: string | null;
  gitBatchCache: { sourceId: string; done: number; total: number } | null;
  localDirSources: LocalDirSourceConfig[];
  localDirPermissions: Record<string, { read: FsPermissionState; write: FsPermissionState }>;
  localDirScanningId: string | null;
  localDirOpeningKey: string | null;
  localDirWritingId: string | null;
  onClose: () => void;
  onSelectScore: (id: string) => void;
  onCreateBlank: () => void;
  onCreateBlankDuet: () => void;
  onCreateBlankBand: () => void;
  onToggleFavorite: (id: string) => void;
  onShareScore: (score: ScoreRecord) => void;
  onDeleteScore: (id: string) => void;
  onRestorePresets: () => void;
  onImportCandidates: (candidates: ParsedImportCandidate[]) => void;
  onOpenShareLink: (rawInput: string) => Promise<void>;
  onExportBackup: () => Promise<void>;
  onRestoreBackup: (payload: BackupPayload, mode: 'merge' | 'overwrite') => Promise<void>;
  onSaveGitSource: (
    draft: GitSourceDraftInput,
  ) => Promise<{ source: GitSourceConfig; totalAtexInRepo: number; truncated: boolean }>;
  onSyncGitSource: (
    sourceId: string,
  ) => Promise<{
    added: number;
    updated: number;
    total: number;
    totalAtexInRepo: number;
    truncated: boolean;
  }>;
  onRestoreOfficialGitSource: () => Promise<string>;
  onDeleteGitSource: (sourceId: string, removeCachedScores: boolean) => Promise<void>;
  onOpenRemoteScore: (
    source: GitSourceConfig,
    entry: GitRemoteEntry,
    options?: { forceRefresh?: boolean },
  ) => Promise<{ fromCache: boolean; offlineFallback?: boolean }>;
  onBatchCacheGitSource: (
    source: GitSourceConfig,
    entries: GitRemoteEntry[],
  ) => Promise<{ cached: number; skippedModified: number; failed: number; aborted: boolean }>;
  onCancelBatchCache: () => void;
  onMountLocalDir: () => Promise<{
    source: LocalDirSourceConfig;
    truncated: boolean;
    reused: boolean;
  } | null>;
  onRescanLocalDir: (
    sourceId: string,
  ) => Promise<{ added: number; updated: number; total: number; truncated: boolean }>;
  onToggleLocalDirAutoWrite: (
    sourceId: string,
  ) => Promise<{ enabled: boolean; writeGranted: boolean }>;
  onRemoveLocalDir: (sourceId: string, removeCachedScores: boolean) => Promise<void>;
  onOpenLocalDirScore: (
    source: LocalDirSourceConfig,
    entry: LocalDirEntry,
    options?: { forceReload?: boolean },
  ) => Promise<{ fromCache: boolean }>;
  onWriteBackLocalDirScore: (scoreId: string) => Promise<void>;
  onWriteBackAllInLocalDir: (sourceId: string) => Promise<{ written: number; failed: number }>;
}

type DrawerTab = 'library' | 'git' | 'import' | 'backup';

const ALL_FOLDERS_KEY = '__ALL__';
const ROOT_FOLDER_KEY = '__ROOT__';
const PERSONAL_LOCAL_SCOPE = '__PERSONAL__';
const SCORE_FILE_ACCEPT = [
  '.atex',
  '.alphatex',
  '.md',
  '.markdown',
  '.txt',
  '.json',
  ...EXTERNAL_SCORE_EXTENSIONS,
  'text/plain',
  'text/markdown',
  'application/json',
  'application/xml',
  'text/xml',
].join(',');

function formatSyncTime(ts?: number): string {
  if (!ts) return '尚未同步';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return '刚刚同步';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  return new Date(ts).toLocaleDateString();
}

export function LibraryDrawer({
  open,
  scores,
  activeScoreId,
  hasPresets,
  gitSources,
  gitSyncingSourceId,
  gitOpeningKey,
  gitBatchCache,
  localDirSources,
  localDirPermissions,
  localDirScanningId,
  localDirOpeningKey,
  localDirWritingId,
  onClose,
  onSelectScore,
  onCreateBlank,
  onCreateBlankDuet,
  onCreateBlankBand,
  onToggleFavorite,
  onShareScore,
  onDeleteScore,
  onRestorePresets,
  onImportCandidates,
  onOpenShareLink,
  onExportBackup,
  onRestoreBackup,
  onSaveGitSource,
  onSyncGitSource,
  onRestoreOfficialGitSource,
  onDeleteGitSource,
  onOpenRemoteScore,
  onBatchCacheGitSource,
  onCancelBatchCache,
  onMountLocalDir,
  onRescanLocalDir,
  onToggleLocalDirAutoWrite,
  onRemoveLocalDir,
  onOpenLocalDirScore,
  onWriteBackLocalDirScore,
  onWriteBackAllInLocalDir,
}: LibraryDrawerProps) {
  const [tab, setTab] = useState<DrawerTab>('library');
  const [shareLinkInput, setShareLinkInput] = useState('');
  const [openingShareLink, setOpeningShareLink] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [candidates, setCandidates] = useState<ParsedImportCandidate[] | null>(null);
  const [selectedIdx, setSelectedIdx] = useState<Set<number>>(new Set());
  const [pendingExternal, setPendingExternal] = useState<InspectedExternalScore | null>(null);
  const [extSelectedTracks, setExtSelectedTracks] = useState<Set<number>>(new Set());
  const [extUnrollRepeats, setExtUnrollRepeats] = useState(true);
  const [extRespellByKey, setExtRespellByKey] = useState(true);
  const [inspectingExternal, setInspectingExternal] = useState(false);
  const [pendingBackup, setPendingBackup] = useState<BackupPayload | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Git sources tab state
  const [selectedSourceId, setSelectedSourceId] = useState<string | null>(null);
  const [selectedFolder, setSelectedFolder] = useState<string>(ALL_FOLDERS_KEY);
  const [gitSearch, setGitSearch] = useState('');
  const [gitFormOpen, setGitFormOpen] = useState(false);
  const [editingSourceId, setEditingSourceId] = useState<string | null>(null);
  const [gitUrlInput, setGitUrlInput] = useState('');
  const [gitProviderOverride, setGitProviderOverride] = useState<'auto' | GitProviderKind>('auto');
  const [gitNameInput, setGitNameInput] = useState('');
  const [gitBranchInput, setGitBranchInput] = useState('');
  const [gitTokenInput, setGitTokenInput] = useState('');
  const [gitChinaMirror, setGitChinaMirror] = useState(false);
  const [gitFormSubmitting, setGitFormSubmitting] = useState(false);
  const [corsCopied, setCorsCopied] = useState(false);

  // Local mounted directory state (inside "本地" tab)
  const [localScope, setLocalScope] = useState<string>(PERSONAL_LOCAL_SCOPE);
  const [localDirFolder, setLocalDirFolder] = useState<string>(ALL_FOLDERS_KEY);
  const [localDirSearch, setLocalDirSearch] = useState('');
  const [mountingLocalDir, setMountingLocalDir] = useState(false);

  const scoreFileInputRef = useRef<HTMLInputElement | null>(null);
  const fallbackDirInputRef = useRef<HTMLInputElement | null>(null);
  const backupFileInputRef = useRef<HTMLInputElement | null>(null);
  const autoSyncedGitIdsRef = useRef<Set<string>>(new Set());
  const [restoringOfficialGit, setRestoringOfficialGit] = useState(false);
  const prevOpenRef = useRef(false);

  const supportsLocalDirPicker = useMemo(() => isLocalDirPickerSupported(), []);

  const localScores = useMemo(
    () => scores.filter((s) => !s.remoteSourceId && !s.localDirSourceId),
    [scores],
  );

  // When opening the drawer, land automatically on the active score's source (Git or Local Dir)
  useEffect(() => {
    if (open && !prevOpenRef.current) {
      const active = scores.find((s) => s.id === activeScoreId);
      if (active?.remoteSourceId && gitSources.some((g) => g.id === active.remoteSourceId)) {
        setTab('git');
        setSelectedSourceId(active.remoteSourceId);
        setGitFormOpen(false);
      } else if (
        active?.localDirSourceId &&
        localDirSources.some((d) => d.id === active.localDirSourceId)
      ) {
        setTab('library');
        setLocalScope(active.localDirSourceId);
      } else if (
        gitSources.length > 0 &&
        (!selectedSourceId || !gitSources.some((g) => g.id === selectedSourceId))
      ) {
        setSelectedSourceId(gitSources[0].id);
      }
    }
    prevOpenRef.current = open;
  }, [open, activeScoreId, scores, gitSources, localDirSources, selectedSourceId]);

  useEffect(() => {
    if (
      localScope !== PERSONAL_LOCAL_SCOPE &&
      !localDirSources.some((d) => d.id === localScope)
    ) {
      setLocalScope(PERSONAL_LOCAL_SCOPE);
    }
  }, [localDirSources, localScope]);

  const activeLocalDir = useMemo(
    () =>
      localScope === PERSONAL_LOCAL_SCOPE
        ? null
        : (localDirSources.find((d) => d.id === localScope) ?? null),
    [localDirSources, localScope],
  );

  const localDirCachedByPath = useMemo(() => {
    const map = new Map<string, ScoreRecord>();
    if (!activeLocalDir) return map;
    for (const s of scores) {
      if (s.localDirSourceId === activeLocalDir.id && s.localDirPath) {
        map.set(s.localDirPath, s);
      }
    }
    return map;
  }, [scores, activeLocalDir]);

  const localDirFolderSummary = useMemo(() => {
    if (!activeLocalDir) {
      return {
        folders: [] as Array<{ key: string; label: string; count: number }>,
        hasSubfolders: false,
      };
    }
    const counts = new Map<string, number>();
    let rootCount = 0;
    for (const e of activeLocalDir.entries) {
      if (!e.folder) rootCount += 1;
      else counts.set(e.folder, (counts.get(e.folder) ?? 0) + 1);
    }
    const sortedDirs = Array.from(counts.entries())
      .sort(([a], [b]) => a.localeCompare(b, 'zh-CN', { numeric: true }))
      .map(([dir, count]) => ({ key: dir, label: dir, count }));
    const hasSubfolders = sortedDirs.length > 0;
    const folders: Array<{ key: string; label: string; count: number }> = [
      { key: ALL_FOLDERS_KEY, label: '全部', count: activeLocalDir.entries.length },
    ];
    if (hasSubfolders && rootCount > 0) {
      folders.push({ key: ROOT_FOLDER_KEY, label: '根目录', count: rootCount });
    }
    folders.push(...sortedDirs);
    return { folders, hasSubfolders };
  }, [activeLocalDir]);

  useEffect(() => {
    if (
      localDirFolder !== ALL_FOLDERS_KEY &&
      !localDirFolderSummary.folders.some((f) => f.key === localDirFolder)
    ) {
      setLocalDirFolder(ALL_FOLDERS_KEY);
    }
  }, [localDirFolderSummary.folders, localDirFolder]);

  const filteredLocalDirEntries = useMemo(() => {
    if (!activeLocalDir) return [] as LocalDirEntry[];
    const q = localDirSearch.trim().toLowerCase();
    const list = activeLocalDir.entries.filter((e) => {
      if (localDirFolder === ROOT_FOLDER_KEY && e.folder !== '') return false;
      if (
        localDirFolder !== ALL_FOLDERS_KEY &&
        localDirFolder !== ROOT_FOLDER_KEY &&
        e.folder !== localDirFolder
      ) {
        return false;
      }
      if (!q) return true;
      const cached = localDirCachedByPath.get(e.path);
      return (
        e.name.toLowerCase().includes(q) ||
        e.path.toLowerCase().includes(q) ||
        Boolean(cached?.title.toLowerCase().includes(q))
      );
    });
    return [...list].sort((a, b) => {
      const favA = Boolean(localDirCachedByPath.get(a.path)?.favorite);
      const favB = Boolean(localDirCachedByPath.get(b.path)?.favorite);
      if (favA !== favB) return favA ? -1 : 1;
      return 0;
    });
  }, [activeLocalDir, localDirFolder, localDirSearch, localDirCachedByPath]);

  const localDirStats = useMemo(() => {
    if (!activeLocalDir) return { cached: 0, dirty: 0, diskUpdated: 0 };
    let cached = 0;
    let dirty = 0;
    let diskUpdated = 0;
    for (const e of activeLocalDir.entries) {
      const ex = localDirCachedByPath.get(e.path);
      if (!ex) continue;
      cached += 1;
      if (ex.localDirDirty) dirty += 1;
      else if (
        typeof ex.localDirLastModified === 'number' &&
        ex.localDirLastModified !== e.lastModified
      ) {
        diskUpdated += 1;
      }
    }
    return { cached, dirty, diskUpdated };
  }, [activeLocalDir, localDirCachedByPath]);

  // Keep selectedSourceId valid if sources change
  useEffect(() => {
    if (gitSources.length === 0) {
      setSelectedSourceId(null);
    } else if (!selectedSourceId || !gitSources.some((g) => g.id === selectedSourceId)) {
      setSelectedSourceId(gitSources[0].id);
    }
  }, [gitSources, selectedSourceId]);

  const activeSource = useMemo(
    () => gitSources.find((g) => g.id === selectedSourceId) ?? gitSources[0] ?? null,
    [gitSources, selectedSourceId],
  );

  const hasOfficialGitSource = useMemo(() => {
    const official = createDefaultOfficialGitSource();
    return gitSources.some((g) => g.id === official.id || isSameGitRepo(g, official));
  }, [gitSources]);

  // Lazy first-time sync: when user opens the Git tab and views a seeded source that
  // hasn't fetched its index yet, sync automatically once without hitting GitHub on landing.
  useEffect(() => {
    if (!open || tab !== 'git' || gitFormOpen || !activeSource) return;
    if (activeSource.lastSyncedAt || activeSource.entries.length > 0) return;
    if (gitSyncingSourceId) return;
    if (autoSyncedGitIdsRef.current.has(activeSource.id)) return;
    autoSyncedGitIdsRef.current.add(activeSource.id);
    void onSyncGitSource(activeSource.id).catch((err) => {
      setErrorMsg(err instanceof Error ? err.message : '首次同步曲库目录失败');
    });
  }, [open, tab, gitFormOpen, activeSource, gitSyncingSourceId, onSyncGitSource]);

  // Map cached ScoreRecords for the currently selected Git source by repo-relative path
  const cachedByPath = useMemo(() => {
    const map = new Map<string, ScoreRecord>();
    if (!activeSource) return map;
    for (const s of scores) {
      if (s.remoteSourceId === activeSource.id && s.remotePath) {
        map.set(s.remotePath, s);
      }
    }
    return map;
  }, [scores, activeSource]);

  const folderSummary = useMemo(() => {
    if (!activeSource) return { folders: [] as Array<{ key: string; label: string; count: number }>, hasSubfolders: false };
    const counts = new Map<string, number>();
    let rootCount = 0;
    for (const e of activeSource.entries) {
      if (!e.folder) {
        rootCount += 1;
      } else {
        counts.set(e.folder, (counts.get(e.folder) ?? 0) + 1);
      }
    }
    const sortedDirs = Array.from(counts.entries())
      .sort(([a], [b]) => a.localeCompare(b, 'zh-CN', { numeric: true }))
      .map(([dir, count]) => ({ key: dir, label: dir, count }));
    const hasSubfolders = sortedDirs.length > 0;
    const folders: Array<{ key: string; label: string; count: number }> = [
      { key: ALL_FOLDERS_KEY, label: '全部', count: activeSource.entries.length },
    ];
    if (hasSubfolders && rootCount > 0) {
      folders.push({ key: ROOT_FOLDER_KEY, label: '根目录', count: rootCount });
    }
    folders.push(...sortedDirs);
    return { folders, hasSubfolders };
  }, [activeSource]);

  // Reset folder filter if switching to a source that doesn't have the selected folder
  useEffect(() => {
    if (
      selectedFolder !== ALL_FOLDERS_KEY &&
      !folderSummary.folders.some((f) => f.key === selectedFolder)
    ) {
      setSelectedFolder(ALL_FOLDERS_KEY);
    }
  }, [folderSummary.folders, selectedFolder]);

  const filteredRemoteEntries = useMemo(() => {
    if (!activeSource) return [] as GitRemoteEntry[];
    const q = gitSearch.trim().toLowerCase();
    const list = activeSource.entries.filter((e) => {
      if (selectedFolder === ROOT_FOLDER_KEY && e.folder !== '') return false;
      if (
        selectedFolder !== ALL_FOLDERS_KEY &&
        selectedFolder !== ROOT_FOLDER_KEY &&
        e.folder !== selectedFolder
      ) {
        return false;
      }
      if (!q) return true;
      const cached = cachedByPath.get(e.path);
      return (
        e.name.toLowerCase().includes(q) ||
        e.path.toLowerCase().includes(q) ||
        Boolean(cached?.title.toLowerCase().includes(q))
      );
    });

    // Float favorited remote scores cleanly to the top within the active view
    return [...list].sort((a, b) => {
      const favA = Boolean(cachedByPath.get(a.path)?.favorite);
      const favB = Boolean(cachedByPath.get(b.path)?.favorite);
      if (favA !== favB) return favA ? -1 : 1;
      return 0;
    });
  }, [activeSource, selectedFolder, gitSearch, cachedByPath]);

  const sourceCacheStats = useMemo(() => {
    if (!activeSource) return { cached: 0, updates: 0, pendingInView: 0 };
    let cached = 0;
    let updates = 0;
    for (const e of activeSource.entries) {
      const ex = cachedByPath.get(e.path);
      if (ex) {
        cached += 1;
        if (!ex.remoteLocalModified && ex.remoteSha !== e.sha) {
          updates += 1;
        }
      }
    }
    let pendingInView = 0;
    for (const e of filteredRemoteEntries) {
      const ex = cachedByPath.get(e.path);
      if (!ex || (!ex.remoteLocalModified && ex.remoteSha !== e.sha)) {
        pendingInView += 1;
      }
    }
    return { cached, updates, pendingInView };
  }, [activeSource, cachedByPath, filteredRemoteEntries]);

  const liveParsedUrl = useMemo(() => {
    if (!gitUrlInput.trim()) return { ok: false as const, error: null as string | null };
    try {
      const parsed = parseGitSourceUrl(gitUrlInput, gitProviderOverride);
      return { ok: true as const, parsed };
    } catch (err) {
      return {
        ok: false as const,
        error: err instanceof Error ? err.message : '链接解析失败',
      };
    }
  }, [gitUrlInput, gitProviderOverride]);

  const selectedMelodicChannels = useMemo(() => {
    if (!pendingExternal) return 0;
    let total = 0;
    for (const t of pendingExternal.tracks) {
      if (!extSelectedTracks.has(t.index) || t.isPercussion) continue;
      total += t.estimatedChannels;
    }
    return total;
  }, [pendingExternal, extSelectedTracks]);

  if (!open) return null;

  const clearFeedback = () => {
    setStatusMsg(null);
    setErrorMsg(null);
  };

  const openAddGitForm = () => {
    clearFeedback();
    setEditingSourceId(null);
    setGitUrlInput('');
    setGitProviderOverride('auto');
    setGitNameInput('');
    setGitBranchInput('');
    setGitTokenInput('');
    setGitChinaMirror(false);
    setGitFormOpen(true);
  };

  const openEditGitForm = (source: GitSourceConfig) => {
    clearFeedback();
    setEditingSourceId(source.id);
    setGitUrlInput(formatGitSourceUrl(source));
    setGitProviderOverride(source.provider);
    setGitNameInput(source.name);
    setGitBranchInput(source.branch);
    setGitTokenInput(source.token ?? '');
    setGitChinaMirror(Boolean(source.useChinaMirror));
    setGitFormOpen(true);
  };

  const handleSubmitGitForm = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    let parsed;
    try {
      parsed = parseGitSourceUrl(gitUrlInput, gitProviderOverride);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '仓库链接无效');
      return;
    }

    setGitFormSubmitting(true);
    try {
      const res = await onSaveGitSource({
        id: editingSourceId ?? undefined,
        name: gitNameInput.trim() || parsed.suggestedName,
        provider: parsed.provider,
        origin: parsed.origin,
        owner: parsed.owner,
        repo: parsed.repo,
        branch: gitBranchInput.trim() || parsed.branch,
        subPath: parsed.subPath,
        token: gitTokenInput.trim() || undefined,
        useChinaMirror: parsed.provider === 'github' ? gitChinaMirror : false,
      });

      setSelectedSourceId(res.source.id);
      setSelectedFolder(ALL_FOLDERS_KEY);
      setGitSearch('');
      setGitFormOpen(false);
      setEditingSourceId(null);

      if (res.source.entries.length === 0 && res.source.subPath && res.totalAtexInRepo > 0) {
        setErrorMsg(
          `子目录「${res.source.subPath}」下未找到 .atex 文件（整个仓库共有 ${res.totalAtexInRepo} 首，请检查子目录路径与大小写）`,
        );
      } else if (res.source.entries.length === 0) {
        setStatusMsg(`已连接「${res.source.name}」，但当前目录下暂未发现 .atex / .alphatex 文件`);
      } else {
        setStatusMsg(
          `已连接「${res.source.name}」（分支 ${res.source.branch}），索引到 ${res.source.entries.length} 首曲谱${res.truncated ? '（仓库过大已截断）' : ''}`,
        );
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '连接 Git 仓库失败');
    } finally {
      setGitFormSubmitting(false);
    }
  };

  const handleRefreshActiveSource = async () => {
    if (!activeSource) return;
    clearFeedback();
    try {
      const res = await onSyncGitSource(activeSource.id);
      if (res.total === 0 && activeSource.subPath && res.totalAtexInRepo > 0) {
        setErrorMsg(
          `子目录「${activeSource.subPath}」下未找到 .atex 文件（整库共 ${res.totalAtexInRepo} 首）`,
        );
      } else {
        const parts = [`共 ${res.total} 首`];
        if (res.added > 0) parts.push(`新增 ${res.added}`);
        if (res.updated > 0) parts.push(`更新 ${res.updated}`);
        setStatusMsg(`目录同步完成：${parts.join(' · ')}`);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '刷新目录失败');
    }
  };

  const handleBatchCacheClick = async () => {
    if (!activeSource) return;
    clearFeedback();
    const target = filteredRemoteEntries;
    const res = await onBatchCacheGitSource(activeSource, target);
    if (res.aborted) {
      setStatusMsg(`已中止缓存（已完成 ${res.cached} 首）`);
      return;
    }
    if (res.cached === 0 && res.failed === 0) {
      setStatusMsg(
        res.skippedModified > 0
          ? `全部曲谱已是最新（保留了 ${res.skippedModified} 首本地修改）`
          : '当前列表全部曲谱都已离线缓存且为最新',
      );
      return;
    }
    const summary = [`已离线缓存 ${res.cached} 首`];
    if (res.skippedModified > 0) summary.push(`跳过 ${res.skippedModified} 首本地修改`);
    if (res.failed > 0) summary.push(`${res.failed} 首失败`);
    if (res.failed > 0 && res.cached === 0) {
      setErrorMsg(`离线缓存失败（${res.failed} 首无法拉取，请检查网络或 Token）`);
    } else {
      setStatusMsg(summary.join(' · '));
    }
  };

  const handleOpenRemoteClick = async (
    entry: GitRemoteEntry,
    options?: { forceRefresh?: boolean },
  ) => {
    if (!activeSource) return;
    clearFeedback();
    try {
      const res = await onOpenRemoteScore(activeSource, entry, options);
      if (res.offlineFallback) {
        setStatusMsg(`当前离线，已打开本地缓存的「${entry.name}」`);
      }
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : `加载「${entry.name}」失败`);
    }
  };

  const handleCopyGiteaCors = async () => {
    const ok = await copyTextToClipboard(buildGiteaCorsSnippet());
    if (ok) {
      setCorsCopied(true);
      window.setTimeout(() => setCorsCopied(false), 1800);
    }
  };

  const handleParsedCandidates = (list: ParsedImportCandidate[]) => {
    if (list.length === 0) {
      setErrorMsg('没有检测到可用的 alphaTex 内容');
      return;
    }
    if (list.length === 1) {
      onImportCandidates(list);
      setPasteText('');
      setStatusMsg(`已导入「${list[0].title}」`);
      setTab('library');
      return;
    }
    setCandidates(list);
    setSelectedIdx(new Set(list.map((_, i) => i)));
  };

  const openExternalPreview = (inspected: InspectedExternalScore) => {
    setCandidates(null);
    setPendingExternal(inspected);
    const initialTracks =
      inspected.recommendedTrackIndices.length > 0
        ? inspected.recommendedTrackIndices
        : inspected.tracks.map((t) => t.index);
    setExtSelectedTracks(new Set(initialTracks));
    setExtUnrollRepeats(true);
    setExtRespellByKey(true);
  };

  const confirmExternalImport = () => {
    if (!pendingExternal) return;
    clearFeedback();
    const selectedTrackIndices = pendingExternal.tracks
      .filter((t) => extSelectedTracks.has(t.index))
      .map((t) => t.index);
    if (selectedTrackIndices.length === 0) {
      setErrorMsg('请至少勾选 1 个声部');
      return;
    }
    try {
      const result = convertExternalScoreToCandidate(pendingExternal, {
        selectedTrackIndices,
        unrollRepeats: pendingExternal.hasRepeats ? extUnrollRepeats : false,
        respellByKeySignature: extRespellByKey,
      });
      onImportCandidates([result.candidate]);
      setPendingExternal(null);
      setPasteText('');
      setLocalScope(PERSONAL_LOCAL_SCOPE);
      setTab('library');

      const summaryParts = [
        `已导入「${result.candidate.title}」`,
        `${result.stats.trackCount} 轨 · ${result.stats.barCount} 小节`,
      ];
      if (result.stats.pedalCount > 0) {
        summaryParts.push(`含 ${result.stats.pedalCount} 处踏板`);
      }
      const warnText =
        result.warnings.length > 0
          ? `（${result.warnings.slice(0, 2).join('；')}${result.warnings.length > 2 ? ` 等 ${result.warnings.length} 条提示` : ''}）`
          : '';
      setStatusMsg(`${summaryParts.join(' · ')}${warnText}`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '转换外部曲谱失败');
    }
  };

  const handleScoreFilePick = async (file: File) => {
    clearFeedback();
    try {
      if (isExternalScoreFileName(file.name)) {
        setInspectingExternal(true);
        try {
          const bytes = new Uint8Array(await file.arrayBuffer());
          const inspected = await inspectExternalScoreBytesAsync(bytes, file.name);
          openExternalPreview(inspected);
        } finally {
          setInspectingExternal(false);
        }
        return;
      }
      setPendingExternal(null);
      const text = await file.text();
      if (file.name.toLowerCase().endsWith('.json')) {
        const parsed = validateBackupPayload(JSON.parse(text));
        setPendingBackup(parsed);
        setTab('backup');
        return;
      }
      const list = parseImportedContent(text, file.name);
      handleParsedCandidates(list);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '读取文件失败');
    }
  };

  const handleBackupFilePick = async (file: File) => {
    clearFeedback();
    try {
      const text = await file.text();
      const parsed = validateBackupPayload(JSON.parse(text));
      setPendingBackup(parsed);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '备份文件解析失败');
    }
  };

  const confirmMultiImport = () => {
    if (!candidates) return;
    const picked = candidates.filter((_, idx) => selectedIdx.has(idx));
    if (picked.length === 0) {
      setErrorMsg('请至少勾选 1 首曲谱');
      return;
    }
    onImportCandidates(picked);
    setCandidates(null);
    setPasteText('');
    setStatusMsg(`已批量导入 ${picked.length} 首曲谱`);
    setTab('library');
  };

  const handleExportAtex = (score: ScoreRecord) => {
    triggerFileDownload(
      exportAsAtex(score),
      `${sanitizeFileName(score.title)}.atex`,
      'text/plain;charset=utf-8',
    );
    setStatusMsg(`已导出纯 alphaTex：${sanitizeFileName(score.title)}.atex`);
  };

  const handleExportMd = (score: ScoreRecord) => {
    triggerFileDownload(
      exportAsMarkdown(score),
      `${sanitizeFileName(score.title)}.md`,
      'text/markdown;charset=utf-8',
    );
    setStatusMsg(`已导出 Markdown：${sanitizeFileName(score.title)}.md`);
  };

  const handleMountLocalDirClick = async () => {
    clearFeedback();
    if (!supportsLocalDirPicker) {
      fallbackDirInputRef.current?.click();
      return;
    }
    setMountingLocalDir(true);
    try {
      const res = await onMountLocalDir();
      if (!res) return;
      setTab('library');
      setLocalScope(res.source.id);
      setLocalDirFolder(ALL_FOLDERS_KEY);
      setLocalDirSearch('');
      setStatusMsg(
        res.source.entries.length === 0
          ? `已挂载「${res.source.name}」，但暂未扫描到 .atex / .alphatex 文件`
          : `${res.reused ? '已刷新挂载' : '已挂载本地文件夹'}「${res.source.name}」，扫描到 ${res.source.entries.length} 首曲谱${res.truncated ? '（已达上限截断）' : ''}`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '挂载本地文件夹失败');
    } finally {
      setMountingLocalDir(false);
    }
  };

  const handleFallbackFolderPick = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    clearFeedback();
    try {
      const { candidates: found } = await parseFallbackFolderFiles(files);
      if (found.length === 0) {
        setErrorMsg('所选文件夹内没有发现 .atex / .alphatex 曲谱文件');
        return;
      }
      onImportCandidates(found);
      setLocalScope(PERSONAL_LOCAL_SCOPE);
      setStatusMsg(`已从文件夹批量导入 ${found.length} 首 .atex 曲谱到本地曲库`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '读取文件夹失败');
    }
  };

  const handleRescanActiveLocalDir = async () => {
    if (!activeLocalDir) return;
    clearFeedback();
    try {
      const res = await onRescanLocalDir(activeLocalDir.id);
      const parts = [`共 ${res.total} 首`];
      if (res.added > 0) parts.push(`新增 ${res.added}`);
      if (res.updated > 0) parts.push(`变更 ${res.updated}`);
      setStatusMsg(`文件夹扫描完成：${parts.join(' · ')}`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '扫描本地文件夹失败');
    }
  };

  const handleOpenLocalDirClick = async (
    entry: LocalDirEntry,
    options?: { forceReload?: boolean },
  ) => {
    if (!activeLocalDir) return;
    clearFeedback();
    try {
      await onOpenLocalDirScore(activeLocalDir, entry, options);
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : `读取「${entry.fileName}」失败`);
    }
  };

  const handleWriteBackSingle = async (scoreId: string, label: string) => {
    clearFeedback();
    try {
      await onWriteBackLocalDirScore(scoreId);
      setStatusMsg(`已将「${label}」写回本地磁盘原文件`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : `写回「${label}」失败`);
    }
  };

  const handleWriteBackAllClick = async () => {
    if (!activeLocalDir) return;
    clearFeedback();
    try {
      const res = await onWriteBackAllInLocalDir(activeLocalDir.id);
      if (res.failed > 0) {
        setErrorMsg(`写回完成：成功 ${res.written} 首，失败 ${res.failed} 首`);
      } else {
        setStatusMsg(`已将 ${res.written} 首本地修改全部写回磁盘`);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '批量写回硬盘失败');
    }
  };

  const handleOpenPastedShareLink = async (raw: string) => {
    clearFeedback();
    setOpeningShareLink(true);
    try {
      await onOpenShareLink(raw);
      setShareLinkInput('');
      setPasteText('');
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '解析分享链接失败');
    } finally {
      setOpeningShareLink(false);
    }
  };

  const showGitForm = gitFormOpen || gitSources.length === 0;
  const isSyncingActive = Boolean(activeSource && gitSyncingSourceId === activeSource.id);
  const activeBatch =
    activeSource && gitBatchCache?.sourceId === activeSource.id ? gitBatchCache : null;
  const effectivePreviewProvider: GitProviderKind = liveParsedUrl.ok
    ? liveParsedUrl.parsed.provider
    : gitProviderOverride === 'auto'
      ? 'github'
      : gitProviderOverride;

  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <aside className="drawer-sheet side-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="drawer-head">
          <div>
            <h2 className="drawer-title">曲库与同步</h2>
            <p className="drawer-sub">
              本地 {localScores.length} 首
              {localDirSources.length > 0 ? ` · ${localDirSources.length} 个文件夹` : ''}
              {gitSources.length > 0 ? ` · ${gitSources.length} 个 Git 源` : ''}
            </p>
          </div>
          <button type="button" className="icon-btn-sm" onClick={onClose} aria-label="关闭抽屉">
            <X size={18} />
          </button>
        </div>

        {/* 4-tab switcher */}
        <div className="drawer-tabs is-four" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'library'}
            className={`drawer-tab ${tab === 'library' ? 'is-active' : ''}`}
            onClick={() => {
              clearFeedback();
              setTab('library');
            }}
          >
            <FolderOpen size={14} />
            <span>本地</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'git'}
            className={`drawer-tab ${tab === 'git' ? 'is-active' : ''}`}
            onClick={() => {
              clearFeedback();
              setTab('git');
            }}
          >
            <GitBranch size={14} />
            <span>Git</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'import'}
            className={`drawer-tab ${tab === 'import' ? 'is-active' : ''}`}
            onClick={() => {
              clearFeedback();
              setTab('import');
            }}
          >
            <Upload size={14} />
            <span>导入</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'backup'}
            className={`drawer-tab ${tab === 'backup' ? 'is-active' : ''}`}
            onClick={() => {
              clearFeedback();
              setTab('backup');
            }}
          >
            <Database size={14} />
            <span>备份</span>
          </button>
        </div>

        {statusMsg && <div className="drawer-alert ok">{statusMsg}</div>}
        {errorMsg && <div className="drawer-alert err">{errorMsg}</div>}

        <div className="drawer-body">
          {/* TAB 1: Local Library + Mounted Local Directories */}
          {tab === 'library' && (
            <div className="library-list-wrap">
              {/* Hidden webkitdirectory fallback input for Safari / Firefox / mobile */}
              <input
                ref={fallbackDirInputRef}
                type="file"
                multiple
                hidden
                {...({ webkitdirectory: '', directory: '' } as Record<string, string>)}
                onChange={(e) => {
                  void handleFallbackFolderPick(e.target.files);
                  e.target.value = '';
                }}
              />

              {/* Local scope switcher (shown once at least 1 local folder is mounted) */}
              {localDirSources.length > 0 && (
                <div className="git-source-strip">
                  <button
                    type="button"
                    className={`git-source-pill ${localScope === PERSONAL_LOCAL_SCOPE ? 'is-active' : ''}`}
                    onClick={() => {
                      clearFeedback();
                      setLocalScope(PERSONAL_LOCAL_SCOPE);
                    }}
                  >
                    <FolderOpen size={12} />
                    <span className="git-source-pill-name">内置与个人</span>
                    <span className="git-source-pill-cnt">{localScores.length}</span>
                  </button>
                  {localDirSources.map((dir) => (
                    <button
                      key={dir.id}
                      type="button"
                      className={`git-source-pill ${localScope === dir.id ? 'is-active' : ''}`}
                      onClick={() => {
                        clearFeedback();
                        setLocalScope(dir.id);
                        setLocalDirFolder(ALL_FOLDERS_KEY);
                        setLocalDirSearch('');
                      }}
                    >
                      <span className="git-provider-dot is-local" />
                      <span className="git-source-pill-name">{dir.name}</span>
                      <span className="git-source-pill-cnt">{dir.entries.length}</span>
                    </button>
                  ))}
                  <button
                    type="button"
                    className="git-source-pill is-add"
                    disabled={mountingLocalDir}
                    onClick={() => void handleMountLocalDirClick()}
                  >
                    {mountingLocalDir ? <Loader2 size={12} className="sf-spin" /> : <Plus size={13} />}
                    <span>挂载</span>
                  </button>
                </div>
              )}

              {/* Scope A: Built-in & Personal IndexedDB scores */}
              {!activeLocalDir && (
                <>
                  <div className="library-actions-row">
                    <button
                      type="button"
                      className="primary-btn-sm"
                      onClick={() => {
                        onCreateBlank();
                        onClose();
                      }}
                    >
                      <FilePlus2 size={14} />
                      <span>新建空白谱</span>
                    </button>
                    <button
                      type="button"
                      className="ghost-btn-sm"
                      onClick={() => {
                        onCreateBlankDuet();
                        onClose();
                      }}
                      title="新建包含 Piano 1 与 Piano 2 的双钢琴联弹模板"
                    >
                      <FilePlus2 size={14} />
                      <span>新建双钢琴</span>
                    </button>
                    <button
                      type="button"
                      className="ghost-btn-sm"
                      onClick={() => {
                        onCreateBlankBand();
                        onClose();
                      }}
                      title="新建包含钢琴、木吉他六线谱、贝斯与鼓组的乐队合奏模板"
                    >
                      <FilePlus2 size={14} />
                      <span>新建乐队谱</span>
                    </button>
                    <button
                      type="button"
                      className="ghost-btn-sm"
                      disabled={mountingLocalDir}
                      onClick={() => void handleMountLocalDirClick()}
                      title={
                        supportsLocalDirPicker
                          ? '直接挂载硬盘文件夹（递归索引子目录 .atex，支持改谱写回原文件）'
                          : '从本地文件夹批量导入 .atex 曲谱（桌面 Chrome/Edge 支持直连写回）'
                      }
                    >
                      {mountingLocalDir ? (
                        <Loader2 size={14} className="sf-spin" />
                      ) : (
                        <FolderPlus size={14} />
                      )}
                      <span>{supportsLocalDirPicker ? '挂载本地文件夹' : '导入文件夹'}</span>
                    </button>
                    {hasPresets && (
                      <button
                        type="button"
                        className="ghost-btn-sm"
                        onClick={() => {
                          clearFeedback();
                          onRestorePresets();
                          setStatusMsg('已恢复/更新内置示例曲谱');
                        }}
                      >
                        <RotateCcw size={14} />
                        <span>恢复内置</span>
                      </button>
                    )}
                  </div>

                  {localScores.length === 0 && (
                    <div className="info-card">
                      <p>
                        当前内置与个人曲库为空，可点击上方「新建空白谱」、「挂载本地文件夹」，或切到「Git」连接远程仓库。
                      </p>
                    </div>
                  )}

                  <ul className="score-list">
                    {localScores.map((s) => {
                      const isActive = s.id === activeScoreId;
                      return (
                        <li key={s.id} className={`score-card ${isActive ? 'is-active' : ''}`}>
                          <button
                            type="button"
                            className="score-card-main"
                            onClick={() => {
                              onSelectScore(s.id);
                              onClose();
                            }}
                          >
                            <div className="score-card-title-row">
                              <span className="score-card-title">{s.title}</span>
                              {s.isPreset && <span className="tag-pill">内置</span>}
                            </div>
                            <span className="score-card-meta">
                              {s.notesMarkdown.trim() ? '含笔记 · ' : ''}
                              {s.alphaTex.split('\n').length} 行 alphaTex
                            </span>
                          </button>

                          <div className="score-card-tools">
                            <button
                              type="button"
                              className={`card-tool-btn ${s.favorite ? 'is-fav' : ''}`}
                              onClick={() => onToggleFavorite(s.id)}
                              title="收藏置顶"
                              aria-label="收藏置顶"
                            >
                              <Star size={14} />
                            </button>
                            <button
                              type="button"
                              className="card-tool-btn is-share"
                              onClick={() => onShareScore(s)}
                              title="生成压缩分享链接（纯前端 #hash）"
                              aria-label={`分享「${s.title}」`}
                            >
                              <Share2 size={14} />
                              <span>分享</span>
                            </button>
                            <button
                              type="button"
                              className="card-tool-btn"
                              onClick={() => handleExportAtex(s)}
                              title="导出为 .atex（纯 alphaTex 曲谱文件）"
                            >
                              <FileCode2 size={14} />
                              <span>.atex</span>
                            </button>
                            <button
                              type="button"
                              className="card-tool-btn"
                              onClick={() => handleExportMd(s)}
                              title="导出为 .md（含说明笔记 + alphatex 代码块）"
                            >
                              <FileText size={14} />
                              <span>.md</span>
                            </button>
                            {scores.length > 1 && (
                              <button
                                type="button"
                                className="card-tool-btn danger"
                                onClick={() => {
                                  if (window.confirm(`确定删除「${s.title}」吗？`)) {
                                    onDeleteScore(s.id);
                                  }
                                }}
                                title="删除曲谱"
                                aria-label="删除曲谱"
                              >
                                <Trash2 size={14} />
                              </button>
                            )}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </>
              )}

              {/* Scope B: Mounted Local Directory View */}
              {activeLocalDir && (() => {
                const perm = localDirPermissions[activeLocalDir.id] ?? {
                  read: 'prompt',
                  write: 'prompt',
                };
                const needsReauth = perm.read !== 'granted';
                const isScanning = localDirScanningId === activeLocalDir.id;
                return (
                  <div className="git-active-wrap">
                    <div className="git-source-summary">
                      <div className="git-summary-top">
                        <div className="git-summary-title-row">
                          <span className="git-badge is-local">本地目录</span>
                          <strong className="git-summary-name">{activeLocalDir.name}</strong>
                          <span
                            className={`tag-pill ${
                              perm.write === 'granted'
                                ? 'is-cached'
                                : perm.read === 'granted'
                                  ? 'is-modified'
                                  : 'is-update'
                            }`}
                          >
                            {perm.write === 'granted'
                              ? '可读写'
                              : perm.read === 'granted'
                                ? '只读'
                                : '需重新授权'}
                          </span>
                        </div>
                        <div className="git-summary-icon-actions">
                          <button
                            type="button"
                            className="icon-btn-xs danger"
                            onClick={() => {
                              const msg =
                                localDirStats.dirty > 0
                                  ? `确定移除挂载「${activeLocalDir.name}」吗？\n\n未修改的缓存曲谱将被移除，${localDirStats.dirty} 首尚未写回硬盘的编辑会自动保留在「内置与个人」中。`
                                  : `确定移除本地文件夹挂载「${activeLocalDir.name}」吗？（不会删除你硬盘上的任何文件）`;
                              if (window.confirm(msg)) {
                                clearFeedback();
                                void onRemoveLocalDir(activeLocalDir.id, true).then(() => {
                                  setLocalScope(PERSONAL_LOCAL_SCOPE);
                                  setStatusMsg(`已移除本地文件夹挂载「${activeLocalDir.name}」`);
                                });
                              }
                            }}
                            title="移除该文件夹挂载（不删硬盘原文件）"
                            aria-label="移除该文件夹挂载"
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      </div>

                      <div className="git-summary-meta">
                        <span>
                          {formatSyncTime(activeLocalDir.lastScannedAt)} · 共{' '}
                          {activeLocalDir.entries.length} 首 .atex · 已缓存 {localDirStats.cached} 首
                          {localDirStats.dirty > 0 ? ` · ${localDirStats.dirty} 首待写回` : ''}
                        </span>
                      </div>

                      {activeLocalDir.lastError && (
                        <div className="git-inline-warn">{activeLocalDir.lastError}</div>
                      )}

                      <div className="git-summary-btns">
                        <button
                          type="button"
                          className={needsReauth ? 'primary-btn-sm' : 'ghost-btn-sm'}
                          disabled={isScanning}
                          onClick={() => void handleRescanActiveLocalDir()}
                        >
                          <RefreshCw size={13} className={isScanning ? 'sf-spin' : ''} />
                          <span>
                            {isScanning
                              ? '扫描中…'
                              : needsReauth
                                ? '重新授权并扫描'
                                : '重新扫描目录'}
                          </span>
                        </button>

                        {localDirStats.dirty > 0 && (
                          <button
                            type="button"
                            className="primary-btn-sm"
                            disabled={Boolean(localDirWritingId)}
                            onClick={() => void handleWriteBackAllClick()}
                          >
                            <Save size={13} />
                            <span>全部写回硬盘 ({localDirStats.dirty})</span>
                          </button>
                        )}
                      </div>

                      <label className="git-checkbox-row">
                        <input
                          type="checkbox"
                          checked={activeLocalDir.autoWriteBack}
                          onChange={() => {
                            clearFeedback();
                            void onToggleLocalDirAutoWrite(activeLocalDir.id).then((res) => {
                              if (res.enabled && !res.writeGranted) {
                                setStatusMsg('已开启自动写回（下次点击「写回硬盘」授予写入权限后生效）');
                              } else {
                                setStatusMsg(
                                  res.enabled
                                    ? '已开启：在编辑器改谱后将自动写回硬盘原文件'
                                    : '已关闭自动写回（改谱仅保存在浏览器，可随时手动写回硬盘）',
                                );
                              }
                            });
                          }}
                        />
                        <span>在编辑模式改谱后自动写回硬盘原文件</span>
                      </label>
                    </div>

                    {activeLocalDir.entries.length > 0 && (
                      <div className="git-filter-bar">
                        {activeLocalDir.entries.length > 4 && (
                          <div className="git-search-box">
                            <Search size={13} className="git-search-icon" />
                            <input
                              type="text"
                              className="git-search-input"
                              value={localDirSearch}
                              onChange={(e) => setLocalDirSearch(e.target.value)}
                              placeholder="筛选曲名或子目录…"
                            />
                            {localDirSearch && (
                              <button
                                type="button"
                                className="icon-btn-xs"
                                onClick={() => setLocalDirSearch('')}
                                aria-label="清空搜索"
                              >
                                <X size={13} />
                              </button>
                            )}
                          </div>
                        )}

                        {localDirFolderSummary.hasSubfolders && (
                          <div className="git-folder-chips">
                            {localDirFolderSummary.folders.map((f) => (
                              <button
                                key={f.key}
                                type="button"
                                className={`git-folder-chip ${localDirFolder === f.key ? 'is-active' : ''}`}
                                onClick={() => setLocalDirFolder(f.key)}
                              >
                                {f.key !== ALL_FOLDERS_KEY && <Folder size={11} />}
                                <span>{f.label}</span>
                                <span className="git-folder-cnt">{f.count}</span>
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                    {activeLocalDir.entries.length === 0 ? (
                      <div className="info-card">
                        <p>
                          该文件夹下暂未扫描到 <code>.atex</code> / <code>.alphatex</code> 曲谱，放入文件后点击上方「重新扫描目录」。
                        </p>
                      </div>
                    ) : filteredLocalDirEntries.length === 0 ? (
                      <div className="info-card">
                        <p>没有匹配「{localDirSearch}」的曲谱。</p>
                      </div>
                    ) : (
                      <ul className="score-list">
                        {filteredLocalDirEntries.map((entry) => {
                          const cached = localDirCachedByPath.get(entry.path) ?? null;
                          const isActive = Boolean(cached && cached.id === activeScoreId);
                          const isOpening =
                            localDirOpeningKey === `${activeLocalDir.id}:${entry.path}`;
                          const isDirty = Boolean(cached?.localDirDirty);
                          const isWriting = Boolean(cached && localDirWritingId === cached.id);
                          const diskChanged = Boolean(
                            cached &&
                              !isDirty &&
                              typeof cached.localDirLastModified === 'number' &&
                              cached.localDirLastModified !== entry.lastModified,
                          );
                          const displayTitle = cached?.title || entry.name;

                          return (
                            <li
                              key={entry.path}
                              className={`score-card local-dir-card ${isActive ? 'is-active' : ''}`}
                            >
                              <button
                                type="button"
                                className="score-card-main"
                                disabled={isOpening}
                                onClick={() => void handleOpenLocalDirClick(entry)}
                              >
                                <div className="score-card-title-row">
                                  {isOpening && <Loader2 size={13} className="sf-spin" />}
                                  <span className="score-card-title">{displayTitle}</span>
                                  {isDirty ? (
                                    <span className="tag-pill is-modified">待写回</span>
                                  ) : diskChanged ? (
                                    <span className="tag-pill is-update">磁盘已更新</span>
                                  ) : cached ? (
                                    <span className="tag-pill is-cached">已同步</span>
                                  ) : (
                                    <span className="tag-pill is-remote">
                                      <HardDrive size={10} />
                                    </span>
                                  )}
                                </div>
                                <span className="score-card-meta">
                                  {entry.folder ? `${entry.folder}/` : ''}
                                  {entry.fileName}
                                  {entry.size > 0
                                    ? ` · ${
                                        entry.size < 1024
                                          ? `${entry.size} B`
                                          : `${(entry.size / 1024).toFixed(1)} KB`
                                      }`
                                    : ''}
                                </span>
                              </button>

                              {cached && (
                                <div className="score-card-tools">
                                  <button
                                    type="button"
                                    className={`card-tool-btn ${cached.favorite ? 'is-fav' : ''}`}
                                    onClick={() => onToggleFavorite(cached.id)}
                                    title="收藏置顶"
                                    aria-label="收藏置顶"
                                  >
                                    <Star size={14} />
                                  </button>
                                  <button
                                    type="button"
                                    className="card-tool-btn is-share"
                                    onClick={() => onShareScore(cached)}
                                    title="生成压缩分享链接"
                                  >
                                    <Share2 size={14} />
                                    <span>分享</span>
                                  </button>
                                  {isDirty && (
                                    <button
                                      type="button"
                                      className="card-tool-btn is-write"
                                      disabled={isWriting}
                                      onClick={() =>
                                        void handleWriteBackSingle(cached.id, displayTitle)
                                      }
                                      title="将当前修改写回本地磁盘原文件"
                                    >
                                      {isWriting ? (
                                        <Loader2 size={12} className="sf-spin" />
                                      ) : (
                                        <Save size={12} />
                                      )}
                                      <span>写回硬盘</span>
                                    </button>
                                  )}
                                  {(diskChanged || isDirty) && (
                                    <button
                                      type="button"
                                      className="card-tool-btn"
                                      disabled={isOpening}
                                      onClick={() => {
                                        if (
                                          isDirty &&
                                          !window.confirm(
                                            `确定放弃尚未写回的修改，并重新读取硬盘上的「${entry.fileName}」吗？`,
                                          )
                                        ) {
                                          return;
                                        }
                                        void handleOpenLocalDirClick(entry, { forceReload: true });
                                      }}
                                      title="从磁盘重新读取最新文件"
                                    >
                                      <RefreshCw size={12} />
                                      <span>{isDirty ? '从磁盘重置' : '重载'}</span>
                                    </button>
                                  )}
                                </div>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                );
              })()}
            </div>
          )}

          {/* TAB 2: Git Remote Sources (GitHub + Self-Hosted Gitea / Forgejo) */}
          {tab === 'git' && (
            <div className="git-panel">
              {/* Source switcher strip */}
              {gitSources.length > 0 && (
                <div className="git-source-strip">
                  {gitSources.map((src) => {
                    const isSelected = !showGitForm && activeSource?.id === src.id;
                    return (
                      <button
                        key={src.id}
                        type="button"
                        className={`git-source-pill ${isSelected ? 'is-active' : ''}`}
                        onClick={() => {
                          clearFeedback();
                          setSelectedSourceId(src.id);
                          setSelectedFolder(ALL_FOLDERS_KEY);
                          setGitSearch('');
                          setGitFormOpen(false);
                        }}
                      >
                        <span className={`git-provider-dot is-${src.provider}`} />
                        <span className="git-source-pill-name">{src.name}</span>
                        <span className="git-source-pill-cnt">{src.entries.length}</span>
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    className={`git-source-pill is-add ${gitFormOpen ? 'is-active' : ''}`}
                    onClick={openAddGitForm}
                  >
                    <Plus size={13} />
                    <span>添加仓库</span>
                  </button>
                </div>
              )}

              {/* Add / Edit Git Source Form */}
              {showGitForm && (
                <form className="git-form-card" onSubmit={(e) => void handleSubmitGitForm(e)}>
                  <div className="git-form-head">
                    <div>
                      <h4>{editingSourceId ? '编辑 Git 曲库源' : '连接 GitHub / 自建 Gitea 曲库'}</h4>
                      <p>
                        仅索引 <code>.atex</code> / <code>.alphatex</code> 曲谱，支持任意子目录与按 SHA 增量离线缓存。
                      </p>
                    </div>
                    {gitSources.length > 0 && (
                      <button
                        type="button"
                        className="icon-btn-xs"
                        onClick={() => {
                          setGitFormOpen(false);
                          setEditingSourceId(null);
                        }}
                        aria-label="取消表单"
                      >
                        <X size={15} />
                      </button>
                    )}
                  </div>

                  <div className="git-field">
                    <label className="field-label" htmlFor="git-url-input">
                      仓库或子目录链接：
                    </label>
                    <input
                      id="git-url-input"
                      type="text"
                      className="share-link-input"
                      value={gitUrlInput}
                      onChange={(e) => setGitUrlInput(e.target.value)}
                      placeholder="https://github.com/user/my-music/hoyomix 或自建 Gitea 地址"
                      autoComplete="off"
                      spellCheck={false}
                      required
                    />
                    {liveParsedUrl.ok ? (
                      <div className="git-url-preview is-ok">
                        <span className={`git-badge is-${liveParsedUrl.parsed.provider}`}>
                          {liveParsedUrl.parsed.provider === 'github' ? 'GitHub' : 'Gitea / Forgejo'}
                        </span>
                        <span>
                          {liveParsedUrl.parsed.owner}/{liveParsedUrl.parsed.repo}
                        </span>
                        <span>·</span>
                        <span>
                          {gitBranchInput.trim() || liveParsedUrl.parsed.branch
                            ? `分支 ${gitBranchInput.trim() || liveParsedUrl.parsed.branch}`
                            : '自动识别分支'}
                        </span>
                        <span>·</span>
                        <span>
                          {liveParsedUrl.parsed.subPath
                            ? `目录 /${liveParsedUrl.parsed.subPath}`
                            : '整个仓库'}
                        </span>
                      </div>
                    ) : liveParsedUrl.error ? (
                      <div className="git-url-preview is-err">{liveParsedUrl.error}</div>
                    ) : (
                      <p className="git-field-hint">
                        支持整库、<code>/tree/分支/子目录</code>、<code>/src/branch/分支/子目录</code>{' '}
                        及简写子路径（如 <code>.../my-music/hoyomix</code>）。
                      </p>
                    )}
                  </div>

                  <div className="git-provider-row">
                    <span className="field-label">协议类型：</span>
                    <div className="git-seg-group">
                      {(
                        [
                          ['auto', '自动识别'],
                          ['github', 'GitHub'],
                          ['gitea', 'Gitea / Forgejo'],
                        ] as const
                      ).map(([val, label]) => (
                        <button
                          key={val}
                          type="button"
                          className={`git-seg-btn ${gitProviderOverride === val ? 'is-active' : ''}`}
                          onClick={() => setGitProviderOverride(val)}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="git-form-grid">
                    <div className="git-field">
                      <label className="field-label" htmlFor="git-name-input">
                        显示名称（可选）：
                      </label>
                      <input
                        id="git-name-input"
                        type="text"
                        className="share-link-input"
                        value={gitNameInput}
                        onChange={(e) => setGitNameInput(e.target.value)}
                        placeholder={
                          liveParsedUrl.ok ? liveParsedUrl.parsed.suggestedName : '例如：HOYO-MiX 曲库'
                        }
                      />
                    </div>
                    <div className="git-field">
                      <label className="field-label" htmlFor="git-branch-input">
                        分支（可选）：
                      </label>
                      <input
                        id="git-branch-input"
                        type="text"
                        className="share-link-input"
                        value={gitBranchInput}
                        onChange={(e) => setGitBranchInput(e.target.value)}
                        placeholder={
                          liveParsedUrl.ok && liveParsedUrl.parsed.branch
                            ? liveParsedUrl.parsed.branch
                            : '留空自动识别'
                        }
                      />
                    </div>
                  </div>

                  <div className="git-field">
                    <label className="field-label" htmlFor="git-token-input">
                      私有仓库 Access Token（公开库可留空）：
                    </label>
                    <input
                      id="git-token-input"
                      type="password"
                      className="share-link-input"
                      value={gitTokenInput}
                      onChange={(e) => setGitTokenInput(e.target.value)}
                      placeholder="只读 PAT / Gitea Token（仅存本机浏览器，不会随备份导出）"
                      autoComplete="off"
                    />
                  </div>

                  {effectivePreviewProvider === 'github' && !gitTokenInput.trim() && (
                    <label className="git-checkbox-row">
                      <input
                        type="checkbox"
                        checked={gitChinaMirror}
                        onChange={(e) => setGitChinaMirror(e.target.checked)}
                      />
                      <span>拉取公开曲谱时优先使用国内加速镜像（gh-proxy）</span>
                    </label>
                  )}

                  <details className="git-help-details">
                    <summary>内网 / Tailscale 自建 Gitea 跨域（CORS）配置参考</summary>
                    <p>
                      纯前端直连内网 HTTPS Gitea 不经过外部服务器；首次连接请在 Gitea 的{' '}
                      <code>custom/conf/app.ini</code> 中开启 CORS 并重启：
                    </p>
                    <div className="git-code-box">
                      <pre>{buildGiteaCorsSnippet()}</pre>
                      <button
                        type="button"
                        className="card-tool-btn"
                        onClick={() => void handleCopyGiteaCors()}
                      >
                        {corsCopied ? <Check size={12} /> : <Copy size={12} />}
                        <span>{corsCopied ? '已复制' : '复制'}</span>
                      </button>
                    </div>
                  </details>

                  <div className="library-actions-row">
                    <button
                      type="submit"
                      className="primary-btn-sm"
                      disabled={gitFormSubmitting || !gitUrlInput.trim()}
                    >
                      {gitFormSubmitting ? (
                        <Loader2 size={14} className="sf-spin" />
                      ) : (
                        <GitBranch size={14} />
                      )}
                      <span>
                        {gitFormSubmitting
                          ? '索引中…'
                          : editingSourceId
                            ? '保存并刷新索引'
                            : '连接并索引曲库'}
                      </span>
                    </button>
                    {!hasOfficialGitSource && !editingSourceId && (
                      <button
                        type="button"
                        className="ghost-btn-sm"
                        disabled={gitFormSubmitting || restoringOfficialGit}
                        onClick={() => {
                          clearFeedback();
                          setRestoringOfficialGit(true);
                          void onRestoreOfficialGitSource()
                            .then((id) => {
                              setSelectedSourceId(id);
                              setSelectedFolder(ALL_FOLDERS_KEY);
                              setGitFormOpen(false);
                              setStatusMsg('已恢复并同步「Resona 官方公版曲库」');
                            })
                            .catch((err) => {
                              setErrorMsg(err instanceof Error ? err.message : '恢复官方曲库失败');
                            })
                            .finally(() => setRestoringOfficialGit(false));
                        }}
                        title="重新添加并同步官方公版曲库 qrzbing/resona-collections"
                      >
                        {restoringOfficialGit ? (
                          <Loader2 size={14} className="sf-spin" />
                        ) : (
                          <RotateCcw size={14} />
                        )}
                        <span>恢复官方曲库</span>
                      </button>
                    )}
                    {gitSources.length > 0 && (
                      <button
                        type="button"
                        className="ghost-btn-sm"
                        disabled={gitFormSubmitting}
                        onClick={() => {
                          setGitFormOpen(false);
                          setEditingSourceId(null);
                        }}
                      >
                        取消
                      </button>
                    )}
                  </div>
                </form>
              )}

              {/* Active Git Source Content */}
              {!showGitForm && activeSource && (
                <div className="git-active-wrap">
                  <div className="git-source-summary">
                    <div className="git-summary-top">
                      <div className="git-summary-title-row">
                        <span className={`git-badge is-${activeSource.provider}`}>
                          {activeSource.provider === 'github' ? 'GitHub' : 'Gitea'}
                        </span>
                        <strong className="git-summary-name">{activeSource.name}</strong>
                        {activeSource.token && (
                          <span className="git-lock-tag" title="已配置私有库 Token">
                            <Lock size={11} />
                          </span>
                        )}
                      </div>
                      <div className="git-summary-icon-actions">
                        <button
                          type="button"
                          className="icon-btn-xs"
                          onClick={() => openEditGitForm(activeSource)}
                          title="编辑源配置"
                          aria-label="编辑源配置"
                        >
                          <Settings2 size={14} />
                        </button>
                        <button
                          type="button"
                          className="icon-btn-xs danger"
                          onClick={() => {
                            const cachedCount = sourceCacheStats.cached;
                            const msg =
                              cachedCount > 0
                                ? `确定移除「${activeSource.name}」吗？\n\n未修改的 ${cachedCount} 首离线缓存曲谱将被清理（本地编辑过的曲谱会自动保留在「本地」标签）。`
                                : `确定移除 Git 曲库源「${activeSource.name}」吗？`;
                            if (window.confirm(msg)) {
                              clearFeedback();
                              void onDeleteGitSource(activeSource.id, true).then(() => {
                                setStatusMsg(`已移除曲库源「${activeSource.name}」`);
                              });
                            }
                          }}
                          title="移除该曲库源"
                          aria-label="移除该曲库源"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </div>

                    <div className="git-summary-meta">
                      <span>
                        {activeSource.owner}/{activeSource.repo} · {activeSource.branch || 'default'}
                        {activeSource.subPath ? ` · /${activeSource.subPath}` : ''}
                      </span>
                      <span>
                        {formatSyncTime(activeSource.lastSyncedAt)} · 已离线 {sourceCacheStats.cached}/
                        {activeSource.entries.length} 首
                        {sourceCacheStats.updates > 0 ? ` · ${sourceCacheStats.updates} 首有更新` : ''}
                      </span>
                    </div>

                    {activeSource.lastSyncError && (
                      <div className="git-inline-warn">
                        上次同步失败：{activeSource.lastSyncError}（已缓存曲谱仍可离线打开）
                      </div>
                    )}

                    <div className="git-summary-btns">
                      <button
                        type="button"
                        className="ghost-btn-sm"
                        disabled={isSyncingActive || Boolean(activeBatch)}
                        onClick={() => void handleRefreshActiveSource()}
                      >
                        <RefreshCw size={13} className={isSyncingActive ? 'sf-spin' : ''} />
                        <span>{isSyncingActive ? '同步中…' : '刷新目录'}</span>
                      </button>

                      {activeBatch ? (
                        <button
                          type="button"
                          className="danger-btn-sm"
                          onClick={onCancelBatchCache}
                        >
                          <Loader2 size={13} className="sf-spin" />
                          <span>
                            缓存中 {activeBatch.done}/{activeBatch.total}（取消）
                          </span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="primary-btn-sm"
                          disabled={
                            isSyncingActive ||
                            filteredRemoteEntries.length === 0 ||
                            sourceCacheStats.pendingInView === 0
                          }
                          onClick={() => void handleBatchCacheClick()}
                          title="将当前列表内未缓存或有更新的曲谱批量拉取到本地 IndexedDB 供离线练琴"
                        >
                          <CloudDownload size={13} />
                          <span>
                            {sourceCacheStats.pendingInView === 0
                              ? '已全部离线'
                              : selectedFolder === ALL_FOLDERS_KEY
                                ? `缓存全部 (${sourceCacheStats.pendingInView})`
                                : `缓存此目录 (${sourceCacheStats.pendingInView})`}
                          </span>
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Search & Subfolder filter bar */}
                  {activeSource.entries.length > 0 && (
                    <div className="git-filter-bar">
                      {activeSource.entries.length > 4 && (
                        <div className="git-search-box">
                          <Search size={13} className="git-search-icon" />
                          <input
                            type="text"
                            className="git-search-input"
                            value={gitSearch}
                            onChange={(e) => setGitSearch(e.target.value)}
                            placeholder="筛选曲名或子目录…"
                          />
                          {gitSearch && (
                            <button
                              type="button"
                              className="icon-btn-xs"
                              onClick={() => setGitSearch('')}
                              aria-label="清空搜索"
                            >
                              <X size={13} />
                            </button>
                          )}
                        </div>
                      )}

                      {folderSummary.hasSubfolders && (
                        <div className="git-folder-chips">
                          {folderSummary.folders.map((f) => (
                            <button
                              key={f.key}
                              type="button"
                              className={`git-folder-chip ${selectedFolder === f.key ? 'is-active' : ''}`}
                              onClick={() => setSelectedFolder(f.key)}
                            >
                              {f.key !== ALL_FOLDERS_KEY && <Folder size={11} />}
                              <span>{f.label}</span>
                              <span className="git-folder-cnt">{f.count}</span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {activeSource.entries.length === 0 ? (
                    <div className="info-card">
                      <p>
                        该目录暂未索引到 <code>.atex</code> / <code>.alphatex</code> 曲谱。可点击上方「编辑」核对子目录路径，或推送新谱后点击「刷新目录」。
                      </p>
                    </div>
                  ) : filteredRemoteEntries.length === 0 ? (
                    <div className="info-card">
                      <p>没有匹配「{gitSearch}」的曲谱。</p>
                    </div>
                  ) : (
                    <ul className="score-list">
                      {filteredRemoteEntries.map((entry) => {
                        const cached = cachedByPath.get(entry.path) ?? null;
                        const isActive = Boolean(cached && cached.id === activeScoreId);
                        const isOpening = gitOpeningKey === `${activeSource.id}:${entry.path}`;
                        const isLocalModified = Boolean(cached?.remoteLocalModified);
                        const hasUpdate = Boolean(
                          cached && !isLocalModified && cached.remoteSha !== entry.sha,
                        );
                        const isCachedFresh = Boolean(
                          cached && !isLocalModified && cached.remoteSha === entry.sha,
                        );
                        const displayTitle = cached?.title || entry.name;

                        return (
                          <li
                            key={entry.path}
                            className={`score-card git-score-card ${isActive ? 'is-active' : ''}`}
                          >
                            <button
                              type="button"
                              className="score-card-main"
                              disabled={isOpening}
                              onClick={() => void handleOpenRemoteClick(entry)}
                            >
                              <div className="score-card-title-row">
                                {isOpening && <Loader2 size={13} className="sf-spin" />}
                                <span className="score-card-title">{displayTitle}</span>
                                {isLocalModified ? (
                                  <span className="tag-pill is-modified">本地已改</span>
                                ) : hasUpdate ? (
                                  <span className="tag-pill is-update">有更新</span>
                                ) : isCachedFresh ? (
                                  <span className="tag-pill is-cached">已离线</span>
                                ) : (
                                  <span className="tag-pill is-remote">
                                    <Cloud size={10} />
                                  </span>
                                )}
                              </div>
                              <span className="score-card-meta">
                                {entry.folder ? `${entry.folder}/` : ''}
                                {entry.fileName}
                                {entry.size > 0
                                  ? ` · ${
                                      entry.size < 1024
                                        ? `${entry.size} B`
                                        : `${(entry.size / 1024).toFixed(1)} KB`
                                    }`
                                  : ''}
                              </span>
                            </button>

                            {cached && (
                              <div className="score-card-tools">
                                <button
                                  type="button"
                                  className={`card-tool-btn ${cached.favorite ? 'is-fav' : ''}`}
                                  onClick={() => onToggleFavorite(cached.id)}
                                  title="收藏置顶"
                                  aria-label="收藏置顶"
                                >
                                  <Star size={14} />
                                </button>
                                <button
                                  type="button"
                                  className="card-tool-btn is-share"
                                  onClick={() => onShareScore(cached)}
                                  title="生成压缩分享链接"
                                >
                                  <Share2 size={14} />
                                  <span>分享</span>
                                </button>
                                <button
                                  type="button"
                                  className="card-tool-btn"
                                  onClick={() => handleExportAtex(cached)}
                                  title="导出 .atex"
                                >
                                  <FileCode2 size={14} />
                                  <span>.atex</span>
                                </button>
                                {(hasUpdate || isLocalModified) && (
                                  <button
                                    type="button"
                                    className="card-tool-btn"
                                    disabled={isOpening}
                                    onClick={() => {
                                      if (
                                        isLocalModified &&
                                        !window.confirm(
                                          `确定用远程最新版本的「${entry.fileName}」覆盖你在本地的修改吗？`,
                                        )
                                      ) {
                                        return;
                                      }
                                      void handleOpenRemoteClick(entry, { forceRefresh: true });
                                    }}
                                    title={isLocalModified ? '放弃本地修改并重新拉取远程版本' : '拉取远程更新'}
                                  >
                                    <RefreshCw size={12} />
                                    <span>{isLocalModified ? '重置为远程' : '更新'}</span>
                                  </button>
                                )}
                              </div>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              )}
            </div>
          )}

          {/* TAB 3: Import (Share Link / .atex / .alphatex / .md / .txt / Paste) */}
          {tab === 'import' && (
            <div className="import-panel">
              <div className="share-link-import-box">
                <label className="field-label" htmlFor="share-link-import-input">
                  从分享链接读谱：
                </label>
                <div className="share-link-import-row">
                  <input
                    id="share-link-import-input"
                    type="text"
                    className="share-link-input"
                    value={shareLinkInput}
                    onChange={(e) => setShareLinkInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && shareLinkInput.trim() && !openingShareLink) {
                        e.preventDefault();
                        void handleOpenPastedShareLink(shareLinkInput);
                      }
                    }}
                    placeholder="粘贴分享网址（#s=... / #p=...）或 Markdown 链接"
                  />
                  <button
                    type="button"
                    className="primary-btn-sm"
                    disabled={!shareLinkInput.trim() || openingShareLink}
                    onClick={() => void handleOpenPastedShareLink(shareLinkInput)}
                  >
                    <Link2 size={14} />
                    <span>{openingShareLink ? '解析中…' : '打开'}</span>
                  </button>
                </div>
              </div>

              <div className="info-card">
                <p>
                  支持直接导入 <strong>MuseScore 工程（.mscz / .mscx）</strong>、{' '}
                  <strong>MusicXML（.mxl / .musicxml）</strong>、{' '}
                  <strong>Guitar Pro（.gp / .gpx / .gp5）</strong>，以及{' '}
                  <strong>.atex</strong> / <strong>.md</strong>（自动提取{' '}
                  <code>```alphatex</code> 并保留笔记）。
                </p>
                <p className="info-tip">
                  MuseScore 3/4 工程纯前端离线解析，保留精确等音拼写、延音踏板、跨谱表、吉他六线谱与鼓组；Obsidian
                  共享推荐导出 <code>.atex</code> 后用 <code>![[曲名.atex]]</code> 复用。
                </p>
              </div>

              <input
                ref={scoreFileInputRef}
                type="file"
                accept={SCORE_FILE_ACCEPT}
                hidden
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handleScoreFilePick(f);
                  e.target.value = '';
                }}
              />

              <button
                type="button"
                className="primary-btn-full"
                disabled={inspectingExternal}
                onClick={() => scoreFileInputRef.current?.click()}
              >
                {inspectingExternal ? <Loader2 size={16} className="sf-spin" /> : <Upload size={16} />}
                <span>
                  {inspectingExternal
                    ? '正在解析曲谱文件…'
                    : '选择本地曲谱（.mscz / .atex / .md / MusicXML / GP）'}
                </span>
              </button>

              {pendingExternal && (() => {
                const recTracks =
                  pendingExternal.recommendedTrackIndices.length > 0
                    ? pendingExternal.recommendedTrackIndices
                    : pendingExternal.tracks.map((t) => t.index);
                const isAllSelected = extSelectedTracks.size === pendingExternal.tracks.length;
                const isRecommendedSelected =
                  extSelectedTracks.size === recTracks.length &&
                  recTracks.every((idx) => extSelectedTracks.has(idx));

                return (
                  <div className="multi-import-box ext-import-box">
                    <div className="ext-import-head">
                      <div className="ext-import-title-row">
                        <span className="ext-format-badge">{pendingExternal.formatLabel}</span>
                        <strong className="ext-import-title">
                          {pendingExternal.title || pendingExternal.fileName}
                        </strong>
                        {pendingExternal.hasPedals && (
                          <span className="tag-pill is-cached">含踏板</span>
                        )}
                        {pendingExternal.hasCrossStaff && (
                          <span className="tag-pill is-modified">跨谱表</span>
                        )}
                      </div>
                      <div className="ext-import-meta">
                        {pendingExternal.artist ? `${pendingExternal.artist} · ` : ''}
                        {pendingExternal.barCount} 小节 · {pendingExternal.tracks.length} 轨
                      </div>
                    </div>

                    <div className="ext-track-head">
                      <span>
                        选择声部（已选 {extSelectedTracks.size}/{pendingExternal.tracks.length}）
                      </span>
                      {pendingExternal.tracks.length > 1 && (
                        <div className="ext-quick-actions">
                          <button
                            type="button"
                            className={`ext-quick-btn ${isRecommendedSelected ? 'is-active' : ''}`}
                            onClick={() => setExtSelectedTracks(new Set(recTracks))}
                          >
                            推荐
                          </button>
                          <button
                            type="button"
                            className={`ext-quick-btn ${isAllSelected ? 'is-active' : ''}`}
                            onClick={() =>
                              setExtSelectedTracks(
                                new Set(pendingExternal.tracks.map((t) => t.index)),
                              )
                            }
                          >
                            全选
                          </button>
                        </div>
                      )}
                    </div>

                    <ul className="ext-track-list">
                      {pendingExternal.tracks.map((track) => {
                        const checked = extSelectedTracks.has(track.index);
                        const familyLabel = getInstrumentFamilyLabel(track.instrumentFamily);
                        return (
                          <li key={track.index}>
                            <label className={`ext-track-row ${checked ? 'is-selected' : ''}`}>
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => {
                                  const next = new Set(extSelectedTracks);
                                  if (checked) next.delete(track.index);
                                  else next.add(track.index);
                                  setExtSelectedTracks(next);
                                }}
                              />
                              <div className="ext-track-info">
                                <span className="ext-track-name">
                                  {track.name || track.shortName || `声部 ${track.index + 1}`}
                                </span>
                                {track.isPercussion ? (
                                  <span className="tag-pill">鼓组</span>
                                ) : (
                                  <>
                                    <span className="tag-pill">{familyLabel}</span>
                                    {track.isTwoHandPiano && (
                                      <span className="tag-pill is-modified">双手钢琴</span>
                                    )}
                                  </>
                                )}
                                <span className="ext-track-count">{track.noteCount} 音符</span>
                              </div>
                            </label>
                          </li>
                        );
                      })}
                    </ul>

                    {selectedMelodicChannels > 15 && (
                      <div className="git-inline-warn">
                        当前已选声部预计占用 {selectedMelodicChannels} 个旋律 MIDI
                        通道（超过标准 15 通道上限），建议仅勾选需要练习或伴奏的主要声部。
                      </div>
                    )}

                    {(pendingExternal.hasRepeats || pendingExternal.format !== 'musescore') && (
                      <div className="ext-options">
                        {pendingExternal.hasRepeats && (
                          <label className="git-checkbox-row">
                            <input
                              type="checkbox"
                              checked={extUnrollRepeats}
                              onChange={(e) => setExtUnrollRepeats(e.target.checked)}
                            />
                            <span>展开反复记号与跳房子为线性小节（推荐，保证等待模式不错拍）</span>
                          </label>
                        )}
                        {pendingExternal.format !== 'musescore' && (
                          <label className="git-checkbox-row">
                            <input
                              type="checkbox"
                              checked={extRespellByKey}
                              onChange={(e) => setExtRespellByKey(e.target.checked)}
                            />
                            <span>按调号整理钢琴等音拼写（如 D 大调写 C# 而非 Db）</span>
                          </label>
                        )}
                      </div>
                    )}

                    <div className="library-actions-row">
                      <button
                        type="button"
                        className="primary-btn-sm"
                        disabled={extSelectedTracks.size === 0}
                        onClick={confirmExternalImport}
                      >
                        <Check size={14} />
                        <span>
                          {pendingExternal.tracks.length > 1
                            ? `导入所选声部（${extSelectedTracks.size}）`
                            : '导入曲谱'}
                        </span>
                      </button>
                      <button
                        type="button"
                        className="ghost-btn-sm"
                        onClick={() => {
                          clearFeedback();
                          setPendingExternal(null);
                        }}
                      >
                        取消
                      </button>
                    </div>
                  </div>
                );
              })()}

              {candidates && (
                <div className="multi-import-box">
                  <h4>检测到 {candidates.length} 个 alphaTex 代码块，请勾选导入：</h4>
                  <ul className="candidate-list">
                    {candidates.map((c, idx) => {
                      const checked = selectedIdx.has(idx);
                      return (
                        <li key={idx}>
                          <label className="candidate-row">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => {
                                const next = new Set(selectedIdx);
                                if (checked) next.delete(idx);
                                else next.add(idx);
                                setSelectedIdx(next);
                              }}
                            />
                            <span>{c.title}</span>
                          </label>
                        </li>
                      );
                    })}
                  </ul>
                  <div className="library-actions-row">
                    <button type="button" className="primary-btn-sm" onClick={confirmMultiImport}>
                      <Check size={14} />
                      <span>批量导入已选（{selectedIdx.size}）</span>
                    </button>
                    <button
                      type="button"
                      className="ghost-btn-sm"
                      onClick={() => setCandidates(null)}
                    >
                      取消
                    </button>
                  </div>
                </div>
              )}

              <div className="paste-section">
                <label className="field-label" htmlFor="paste-import-area">
                  或直接粘贴 alphaTex / Markdown / MusicXML / .mscx / 分享链接：
                </label>
                <textarea
                  id="paste-import-area"
                  className="notes-textarea"
                  rows={6}
                  value={pasteText}
                  onChange={(e) => setPasteText(e.target.value)}
                  placeholder="粘贴 alphaTex 代码、含 ```alphatex 围栏的 Markdown、MusicXML / .mscx 原文，或 Resona 分享链接..."
                />
                <button
                  type="button"
                  className="primary-btn-sm"
                  disabled={!pasteText.trim() || openingShareLink || inspectingExternal}
                  onClick={() => {
                    clearFeedback();
                    if (extractShareToken(pasteText)) {
                      void handleOpenPastedShareLink(pasteText);
                      return;
                    }
                    if (looksLikeMuseScoreXmlText(pasteText) || looksLikeMusicXmlText(pasteText)) {
                      const isMscx = looksLikeMuseScoreXmlText(pasteText);
                      setInspectingExternal(true);
                      void inspectExternalScoreBytesAsync(
                        new TextEncoder().encode(pasteText),
                        isMscx ? 'pasted.mscx' : 'pasted.musicxml',
                      )
                        .then((inspected) => {
                          openExternalPreview(inspected);
                        })
                        .catch((err) => {
                          setErrorMsg(
                            err instanceof Error
                              ? err.message
                              : `解析 ${isMscx ? 'MuseScore XML' : 'MusicXML'} 失败`,
                          );
                        })
                        .finally(() => setInspectingExternal(false));
                      return;
                    }
                    setPendingExternal(null);
                    handleParsedCandidates(parseImportedContent(pasteText));
                  }}
                >
                  解析并导入粘贴内容
                </button>
              </div>
            </div>
          )}

          {/* TAB 4: Full JSON Backup & Restore */}
          {tab === 'backup' && (
            <div className="backup-panel">
              <div className="info-card">
                <p>
                  PWA 数据保存在本机浏览器 IndexedDB 中。定期导出单个 <code>.json</code>{' '}
                  快照存到手机本地文件 / iCloud / 网盘，换手机或清理浏览器缓存后可一键无损恢复（私有 Git Token 不会包含在导出文件中）。
                </p>
              </div>

              <button
                type="button"
                className="primary-btn-full"
                onClick={async () => {
                  clearFeedback();
                  await onExportBackup();
                  setStatusMsg(`已导出整库备份（共 ${scores.length} 首曲谱）`);
                }}
              >
                <Download size={16} />
                <span>导出整库快照（.json · 共 {scores.length} 首）</span>
              </button>

              <input
                ref={backupFileInputRef}
                type="file"
                accept=".json,application/json"
                hidden
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handleBackupFilePick(f);
                  e.target.value = '';
                }}
              />

              <button
                type="button"
                className="ghost-btn-full"
                onClick={() => backupFileInputRef.current?.click()}
              >
                <Upload size={16} />
                <span>选择备份文件恢复（.json）</span>
              </button>

              {pendingBackup && (
                <div className="restore-preview">
                  <h4>备份校验通过</h4>
                  <p>
                    导出时间：{new Date(pendingBackup.exportedAt).toLocaleString()} · 包含{' '}
                    <strong>{pendingBackup.scores.length}</strong> 首曲谱
                  </p>
                  <div className="library-actions-row">
                    <button
                      type="button"
                      className="primary-btn-sm"
                      onClick={async () => {
                        clearFeedback();
                        await onRestoreBackup(pendingBackup, 'merge');
                        setPendingBackup(null);
                        setStatusMsg('已完成合并恢复（保留较新版本）');
                        setTab('library');
                      }}
                    >
                      合并恢复（推荐）
                    </button>
                    <button
                      type="button"
                      className="danger-btn-sm"
                      onClick={async () => {
                        if (window.confirm('覆盖恢复会清空当前未备份的曲谱，确定继续吗？')) {
                          clearFeedback();
                          await onRestoreBackup(pendingBackup, 'overwrite');
                          setPendingBackup(null);
                          setStatusMsg('已覆盖恢复整个曲库');
                          setTab('library');
                        }
                      }}
                    >
                      覆盖整库
                    </button>
                    <button
                      type="button"
                      className="ghost-btn-sm"
                      onClick={() => setPendingBackup(null)}
                    >
                      取消
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
