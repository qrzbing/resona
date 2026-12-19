import type { ScoreRecord } from '../types';
import { PRESET_SCORES } from '../data/presets';
import { extractAlphaTexTitle } from './markdownCodec';

export const SHARE_MAX_HASH_CHARS = 512 * 1024;
export const SHARE_MAX_DECOMPRESSED_BYTES = 2 * 1024 * 1024;
export const SHARE_SHORT_THRESHOLD = 2000;
export const SHARE_CHAT_LIMIT = 4000;

export type ShareEncodingMode = 'preset' | 'deflate' | 'raw';

export interface SharePayloadInput {
  title: string;
  alphaTex: string;
  notesMarkdown?: string;
}

export interface EncodedShareLink {
  url: string;
  hash: string;
  mode: ShareEncodingMode;
  charCount: number;
  rawBytes: number;
  compressedBytes: number;
  includesNotes: boolean;
  presetId?: string;
}

export interface DecodedSharedScore {
  title: string;
  alphaTex: string;
  notesMarkdown: string;
  mode: ShareEncodingMode;
  presetId?: string;
}

interface CompactSharePayloadV1 {
  /** alphaTex source */
  a: string;
  /** optional explicit title when different from \title */
  t?: string;
  /** optional markdown notes */
  n?: string;
}

interface ExtractedShareToken {
  kind: 's' | 'p';
  value: string;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });

export function bytesToBase64Url(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const sub = bytes.subarray(i, Math.min(i + CHUNK, bytes.length));
    binary += String.fromCharCode(...sub);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function base64UrlToBytes(input: string): Uint8Array {
  const cleaned = input.trim();
  if (!/^[A-Za-z0-9_-]+$/.test(cleaned)) {
    throw new Error('分享链接编码无效（可能被截断或包含非法字符）');
  }
  let base64 = cleaned.replace(/-/g, '+').replace(/_/g, '/');
  const mod = base64.length % 4;
  if (mod === 1) {
    throw new Error('分享链接长度不完整（可能已被截断）');
  }
  if (mod > 0) {
    base64 += '='.repeat(4 - mod);
  }
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function readStreamWithLimit(
  stream: ReadableStream<Uint8Array>,
  maxBytes: number,
): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error('分享链接解压后体积超过安全上限');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

async function deflateRawBytes(input: Uint8Array): Promise<Uint8Array | null> {
  if (typeof CompressionStream === 'undefined') return null;
  try {
    const cs = new CompressionStream('deflate-raw');
    const writer = cs.writable.getWriter();
    const readPromise = readStreamWithLimit(cs.readable, SHARE_MAX_DECOMPRESSED_BYTES);
    const copy = new Uint8Array(input.byteLength);
    copy.set(input);
    await writer.write(copy);
    await writer.close();
    return await readPromise;
  } catch {
    return null;
  }
}

async function inflateRawBytes(input: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('当前浏览器版本过旧，不支持原生解压此分享链接');
  }
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  const readPromise = readStreamWithLimit(ds.readable, SHARE_MAX_DECOMPRESSED_BYTES);
  const copy = new Uint8Array(input.byteLength);
  copy.set(input);
  // Prevent unhandled rejection if stream errors while writing/closing
  const writePromise = writer
    .write(copy)
    .then(() => writer.close())
    .catch(() => {
      // Errors surface via readPromise
    });
  try {
    const out = await readPromise;
    await writePromise;
    return out;
  } catch (err) {
    if (err instanceof Error && err.message.includes('安全上限')) {
      throw err;
    }
    throw new Error('分享链接解压失败，请确认复制了完整网址');
  }
}

/**
 * Checks whether a score matches an unmodified built-in preset so we can offer
 * an ultra-short `#p=<presetId>` link.
 */
export function findMatchingPreset(
  score: SharePayloadInput,
  includeNotes: boolean,
): ScoreRecord | null {
  const trimmedTex = score.alphaTex.replace(/\r\n/g, '\n').trim();
  const notes = includeNotes ? (score.notesMarkdown ?? '').trim() : '';
  if (notes.length > 0) return null;
  for (const preset of PRESET_SCORES) {
    if (
      preset.alphaTex.replace(/\r\n/g, '\n').trim() === trimmedTex &&
      preset.title.trim() === score.title.trim()
    ) {
      return preset;
    }
  }
  return null;
}

export function getShareBaseUrl(): string {
  if (typeof window === 'undefined') return 'https://piano.honkai.today/';
  return `${window.location.origin}${window.location.pathname}`;
}

export async function encodeScoreShareLink(
  score: SharePayloadInput,
  options?: {
    includeNotes?: boolean;
    preferPresetShortLink?: boolean;
    baseUrl?: string;
  },
): Promise<EncodedShareLink> {
  const includeNotes = options?.includeNotes ?? true;
  const preferPresetShortLink = options?.preferPresetShortLink ?? true;
  const baseUrl = options?.baseUrl ?? getShareBaseUrl();

  const normalizedTex = score.alphaTex.replace(/\r\n/g, '\n').trim();
  const normalizedNotes = includeNotes
    ? (score.notesMarkdown ?? '').replace(/\r\n/g, '\n').trim()
    : '';
  const normalizedTitle = score.title.trim() || extractAlphaTexTitle(normalizedTex) || '未命名曲谱';

  const matchedPreset = preferPresetShortLink
    ? findMatchingPreset(
        { title: normalizedTitle, alphaTex: normalizedTex, notesMarkdown: normalizedNotes },
        includeNotes,
      )
    : null;

  const rawTextBytes = textEncoder.encode(
    normalizedNotes ? `${normalizedTex}\n\n${normalizedNotes}` : normalizedTex,
  ).byteLength;

  if (matchedPreset) {
    const hash = `#p=${encodeURIComponent(matchedPreset.id)}`;
    const url = `${baseUrl}${hash}`;
    return {
      url,
      hash,
      mode: 'preset',
      charCount: url.length,
      rawBytes: rawTextBytes,
      compressedBytes: hash.length,
      includesNotes: false,
      presetId: matchedPreset.id,
    };
  }

  const extractedTitle = extractAlphaTexTitle(normalizedTex);
  const payload: CompactSharePayloadV1 = { a: normalizedTex };
  if (normalizedTitle && normalizedTitle !== extractedTitle) {
    payload.t = normalizedTitle;
  }
  if (normalizedNotes) {
    payload.n = normalizedNotes;
  }

  const jsonBytes = textEncoder.encode(JSON.stringify(payload));
  const compressed = await deflateRawBytes(jsonBytes);

  let hash: string;
  let mode: ShareEncodingMode;
  let compressedBytes: number;

  if (compressed && compressed.byteLength < jsonBytes.byteLength) {
    hash = `#s=1.${bytesToBase64Url(compressed)}`;
    mode = 'deflate';
    compressedBytes = compressed.byteLength;
  } else {
    hash = `#s=0.${bytesToBase64Url(jsonBytes)}`;
    mode = 'raw';
    compressedBytes = jsonBytes.byteLength;
  }

  const url = `${baseUrl}${hash}`;
  return {
    url,
    hash,
    mode,
    charCount: url.length,
    rawBytes: rawTextBytes,
    compressedBytes,
    includesNotes: normalizedNotes.length > 0,
  };
}

/**
 * Extracts a `#s=...` or `#p=...` share token from a location hash, full URL,
 * Markdown link `[title](url)`, or chat message containing a share URL.
 */
export function extractShareToken(input: string): ExtractedShareToken | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  // Match explicit #s=... or #p=... anywhere in a URL / Markdown link / chat snippet
  const hashMatch = trimmed.match(/#(s)=([0-9]+\.[A-Za-z0-9_-]{4,})|#(p)=([A-Za-z0-9_-]{2,80})/);
  if (hashMatch) {
    if (hashMatch[1] && hashMatch[2]) {
      return { kind: 's', value: hashMatch[2] };
    }
    if (hashMatch[3] && hashMatch[4]) {
      return { kind: 'p', value: hashMatch[4] };
    }
  }

  // Match bare token pasted without leading '#'
  const bareS = trimmed.match(/^s=([0-9]+\.[A-Za-z0-9_-]{4,})$/);
  if (bareS?.[1]) {
    return { kind: 's', value: bareS[1] };
  }
  const bareP = trimmed.match(/^p=([A-Za-z0-9_-]{2,80})$/);
  if (bareP?.[1]) {
    return { kind: 'p', value: bareP[1] };
  }

  return null;
}

export function hasShareHash(hash: string): boolean {
  return extractShareToken(hash) !== null;
}

export async function decodeScoreShareInput(input: string): Promise<DecodedSharedScore> {
  const token = extractShareToken(input);
  if (!token) {
    throw new Error('未识别到有效的 PianoBoard 分享链接');
  }

  if (token.value.length > SHARE_MAX_HASH_CHARS) {
    throw new Error('分享链接超出长度限制');
  }

  if (token.kind === 'p') {
    const presetId = decodeURIComponent(token.value);
    const preset = PRESET_SCORES.find((p) => p.id === presetId || p.presetKey === presetId);
    if (!preset) {
      throw new Error(`找不到内置曲谱「${presetId}」，可能版本已更新`);
    }
    return {
      title: preset.title,
      alphaTex: preset.alphaTex,
      notesMarkdown: preset.notesMarkdown,
      mode: 'preset',
      presetId: preset.id,
    };
  }

  const dotIdx = token.value.indexOf('.');
  if (dotIdx < 1) {
    throw new Error('分享链接格式无效');
  }
  const version = token.value.slice(0, dotIdx);
  const encodedBody = token.value.slice(dotIdx + 1);
  if (!encodedBody) {
    throw new Error('分享链接内容为空');
  }

  const rawBytes = base64UrlToBytes(encodedBody);
  let plainBytes: Uint8Array;
  let mode: ShareEncodingMode;

  if (version === '1') {
    plainBytes = await inflateRawBytes(rawBytes);
    mode = 'deflate';
  } else if (version === '0') {
    if (rawBytes.byteLength > SHARE_MAX_DECOMPRESSED_BYTES) {
      throw new Error('分享链接内容超过安全上限');
    }
    plainBytes = rawBytes;
    mode = 'raw';
  } else {
    throw new Error(`不支持的分享链接版本（v${version}）`);
  }

  let jsonText: string;
  try {
    jsonText = textDecoder.decode(plainBytes);
  } catch {
    throw new Error('分享链接字符编码损坏');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error('分享链接内容解析失败');
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new Error('分享链接数据结构无效');
  }

  const obj = parsed as Partial<CompactSharePayloadV1>;
  if (typeof obj.a !== 'string' || !obj.a.trim()) {
    throw new Error('分享链接缺少有效的 alphaTex 曲谱内容');
  }

  const alphaTex = obj.a.replace(/\r\n/g, '\n').trim();
  const notesMarkdown =
    typeof obj.n === 'string' ? obj.n.replace(/\r\n/g, '\n').trim() : '';
  const title =
    (typeof obj.t === 'string' && obj.t.trim()) ||
    extractAlphaTexTitle(alphaTex) ||
    '分享曲谱';

  return {
    title,
    alphaTex,
    notesMarkdown,
    mode,
  };
}

export function formatMarkdownShareLink(title: string, url: string): string {
  const safeTitle = (title.trim() || 'PianoBoard 曲谱').replace(/[[\]]/g, '\\$&');
  return `[${safeTitle}](${url})`;
}

function copyTextSyncFallback(text: string): boolean {
  if (typeof document === 'undefined') return false;
  try {
    const el = document.createElement('textarea');
    el.value = text;
    el.setAttribute('readonly', '');
    el.style.position = 'fixed';
    el.style.top = '-9999px';
    el.style.left = '-9999px';
    el.style.opacity = '0';
    document.body.appendChild(el);
    el.focus();
    el.select();
    el.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy');
    document.body.removeChild(el);
    return ok;
  } catch {
    return false;
  }
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  // On non-HTTPS LAN origins (e.g. local preview), run execCommand synchronously
  // right inside the user click gesture without losing activation to an async await.
  const canUseAsyncClipboard =
    typeof window !== 'undefined' &&
    window.isSecureContext &&
    typeof navigator !== 'undefined' &&
    typeof navigator.clipboard?.writeText === 'function';

  if (!canUseAsyncClipboard) {
    return copyTextSyncFallback(text);
  }

  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return copyTextSyncFallback(text);
  }
}
