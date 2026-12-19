import type { LocalDirEntry } from '../types';
import { extractAlphaTexTitle, type ParsedImportCandidate } from './markdownCodec';

export type FsPermissionMode = 'read' | 'readwrite';
export type FsPermissionState = 'granted' | 'prompt' | 'denied';

export interface FsWritableFileStream {
  write: (data: string | BufferSource | Blob) => Promise<void>;
  close: () => Promise<void>;
}

export interface FsHandleBase {
  kind: 'file' | 'directory';
  name: string;
  queryPermission?: (desc?: { mode?: FsPermissionMode }) => Promise<FsPermissionState>;
  requestPermission?: (desc?: { mode?: FsPermissionMode }) => Promise<FsPermissionState>;
  isSameEntry?: (other: FsHandleBase) => Promise<boolean>;
}

export interface FsFileHandle extends FsHandleBase {
  kind: 'file';
  getFile: () => Promise<File>;
  createWritable: () => Promise<FsWritableFileStream>;
}

export interface FsDirectoryHandle extends FsHandleBase {
  kind: 'directory';
  values?: () => AsyncIterableIterator<FsFileHandle | FsDirectoryHandle>;
  entries?: () => AsyncIterableIterator<[string, FsFileHandle | FsDirectoryHandle]>;
  getDirectoryHandle: (name: string, options?: { create?: boolean }) => Promise<FsDirectoryHandle>;
  getFileHandle: (name: string, options?: { create?: boolean }) => Promise<FsFileHandle>;
}

export interface LocalDirScanResult {
  entries: LocalDirEntry[];
  truncated: boolean;
}

const SCORE_FILE_RE = /\.(atex|alphatex)$/i;
const MAX_SCORE_BYTES = 2 * 1024 * 1024;
const MAX_SCAN_DEPTH = 8;
const MAX_SCAN_FILES = 3000;
const SKIP_DIR_NAMES = new Set([
  'node_modules',
  'dist',
  'build',
  'target',
  '__pycache__',
  '.git',
  '.obsidian',
  '.trash',
  '.vscode',
]);

type WindowWithDirPicker = Window & {
  showDirectoryPicker?: (options?: {
    id?: string;
    mode?: FsPermissionMode;
    startIn?: string;
  }) => Promise<FsDirectoryHandle>;
};

export function isLocalDirPickerSupported(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    Boolean(window.isSecureContext) &&
    typeof (window as WindowWithDirPicker).showDirectoryPicker === 'function'
  );
}

/**
 * Opens the native OS directory picker via the File System Access API.
 * Requests `readwrite` so users can optionally save edits straight back to disk;
 * falls back to `read` if a browser rejects readwrite mode. Returns `null` if cancelled.
 */
export async function pickLocalDirectory(): Promise<FsDirectoryHandle | null> {
  if (!isLocalDirPickerSupported()) {
    throw new Error('当前浏览器不支持文件夹直连（File System Access API），请使用桌面端 Chrome / Edge 或改用文件夹批量导入');
  }
  const picker = (window as WindowWithDirPicker).showDirectoryPicker!;
  try {
    return await picker({ id: 'resona-local-scores', mode: 'readwrite' });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return null;
    }
    // Retry read-only if browser/OS rejects readwrite request
    try {
      return await picker({ id: 'resona-local-scores', mode: 'read' });
    } catch (err2) {
      if (err2 instanceof DOMException && err2.name === 'AbortError') {
        return null;
      }
      throw err2 instanceof Error ? err2 : new Error('无法打开本地文件夹');
    }
  }
}

export async function queryDirectoryPermission(
  handle: FsDirectoryHandle | null,
  mode: FsPermissionMode = 'read',
): Promise<FsPermissionState> {
  if (!handle) return 'denied';
  if (typeof handle.queryPermission !== 'function') return 'granted';
  try {
    return await handle.queryPermission({ mode });
  } catch {
    return 'prompt';
  }
}

/**
 * Ensures the requested permission is granted on a directory handle.
 * MUST be invoked inside a user gesture when status is `'prompt'`.
 */
export async function ensureDirectoryPermission(
  handle: FsDirectoryHandle,
  mode: FsPermissionMode = 'read',
): Promise<boolean> {
  const current = await queryDirectoryPermission(handle, mode);
  if (current === 'granted') return true;
  if (typeof handle.requestPermission !== 'function') return false;
  try {
    const res = await handle.requestPermission({ mode });
    return res === 'granted';
  } catch {
    return false;
  }
}

function shouldSkipDir(dirName: string): boolean {
  if (!dirName || dirName.startsWith('.')) return true;
  return SKIP_DIR_NAMES.has(dirName.toLowerCase());
}

async function iterateDirChildren(
  dir: FsDirectoryHandle,
): Promise<Array<FsFileHandle | FsDirectoryHandle>> {
  const out: Array<FsFileHandle | FsDirectoryHandle> = [];
  if (typeof dir.values === 'function') {
    for await (const item of dir.values()) {
      out.push(item);
    }
    return out;
  }
  if (typeof dir.entries === 'function') {
    for await (const [, item] of dir.entries()) {
      out.push(item);
    }
  }
  return out;
}

/**
 * Recursively scans a mounted local directory for `.atex` / `.alphatex` score files,
 * skipping hidden/build directories and honoring safety limits.
 */
export async function scanLocalDirectory(
  rootHandle: FsDirectoryHandle,
): Promise<LocalDirScanResult> {
  const entries: LocalDirEntry[] = [];
  let truncated = false;

  const walk = async (dir: FsDirectoryHandle, folderPath: string, depth: number) => {
    if (depth > MAX_SCAN_DEPTH || truncated) return;
    let children: Array<FsFileHandle | FsDirectoryHandle>;
    try {
      children = await iterateDirChildren(dir);
    } catch {
      return;
    }

    for (const child of children) {
      if (entries.length >= MAX_SCAN_FILES) {
        truncated = true;
        return;
      }
      if (child.kind === 'directory') {
        if (shouldSkipDir(child.name)) continue;
        const nextFolder = folderPath ? `${folderPath}/${child.name}` : child.name;
        await walk(child, nextFolder, depth + 1);
      } else if (child.kind === 'file') {
        if (!SCORE_FILE_RE.test(child.name)) continue;
        try {
          const file = await child.getFile();
          if (file.size > MAX_SCORE_BYTES) continue;
          const relPath = folderPath ? `${folderPath}/${child.name}` : child.name;
          const name = child.name.replace(SCORE_FILE_RE, '').trim() || child.name;
          entries.push({
            path: relPath,
            folder: folderPath,
            name,
            fileName: child.name,
            size: file.size,
            lastModified: file.lastModified || Date.now(),
          });
        } catch {
          // Skip unreadable files without breaking the full directory scan
        }
      }
    }
  };

  await walk(rootHandle, '', 0);

  entries.sort((a, b) => {
    if (a.folder !== b.folder) {
      if (!a.folder) return -1;
      if (!b.folder) return 1;
      return a.folder.localeCompare(b.folder, 'zh-CN', { numeric: true });
    }
    return a.name.localeCompare(b.name, 'zh-CN', { numeric: true });
  });

  return { entries, truncated };
}

async function resolveFileHandle(
  rootHandle: FsDirectoryHandle,
  relativePath: string,
): Promise<FsFileHandle> {
  const parts = relativePath.split('/').filter(Boolean);
  if (parts.length === 0) {
    throw new Error('无效的本地曲谱路径');
  }
  let dir = rootHandle;
  for (let i = 0; i < parts.length - 1; i += 1) {
    dir = await dir.getDirectoryHandle(parts[i]);
  }
  return dir.getFileHandle(parts[parts.length - 1]);
}

export async function readLocalDirScore(
  rootHandle: FsDirectoryHandle,
  relativePath: string,
): Promise<{ text: string; lastModified: number; size: number }> {
  const fileHandle = await resolveFileHandle(rootHandle, relativePath);
  const file = await fileHandle.getFile();
  if (file.size > MAX_SCORE_BYTES) {
    throw new Error('该曲谱文件超过 2 MB 安全限制');
  }
  const raw = await file.text();
  return {
    text: raw.replace(/^\uFEFF/, ''),
    lastModified: file.lastModified || Date.now(),
    size: file.size,
  };
}

export async function writeLocalDirScore(
  rootHandle: FsDirectoryHandle,
  relativePath: string,
  alphaTex: string,
): Promise<{ lastModified: number; size: number }> {
  const fileHandle = await resolveFileHandle(rootHandle, relativePath);
  const writable = await fileHandle.createWritable();
  const normalized = `${alphaTex.trimEnd()}\n`;
  try {
    await writable.write(normalized);
  } finally {
    await writable.close();
  }
  const updatedFile = await fileHandle.getFile();
  return {
    lastModified: updatedFile.lastModified || Date.now(),
    size: updatedFile.size,
  };
}

/**
 * Fallback folder batch importer for browsers without File System Access API
 * (Firefox, Safari, mobile browsers via `<input type="file" webkitdirectory>`).
 */
export async function parseFallbackFolderFiles(
  fileList: FileList | File[],
): Promise<{ candidates: ParsedImportCandidate[]; skippedNonScore: number }> {
  const files = Array.from(fileList);
  const candidates: ParsedImportCandidate[] = [];
  let skippedNonScore = 0;

  for (const file of files) {
    const rel =
      (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
    const segments = rel.split('/').filter(Boolean);
    if (segments.slice(0, -1).some((dir) => shouldSkipDir(dir))) {
      continue;
    }
    if (!SCORE_FILE_RE.test(file.name) || file.size > MAX_SCORE_BYTES) {
      skippedNonScore += 1;
      continue;
    }
    try {
      const text = (await file.text()).replace(/^\uFEFF/, '').trim();
      if (!text) continue;
      const fallbackName = file.name.replace(SCORE_FILE_RE, '').trim() || file.name;
      const title = extractAlphaTexTitle(text) || fallbackName;
      candidates.push({
        title,
        alphaTex: text,
        notesMarkdown: '',
        sourceFileName: rel,
      });
    } catch {
      // ignore unreadable file
    }
  }

  candidates.sort((a, b) =>
    (a.sourceFileName || a.title).localeCompare(b.sourceFileName || b.title, 'zh-CN', {
      numeric: true,
    }),
  );

  return { candidates, skippedNonScore };
}
