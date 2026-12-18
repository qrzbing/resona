import rawCatalog from './soundfontCatalog.json';
import type { SoundFontCatalogItem } from '../types';

export const BUILTIN_SOUNDFONT_ID = 'builtin-sonivox';
export const DEFAULT_RECOMMENDED_SOUNDFONT_ID = 'musescore-general';

export const BUILTIN_SOUNDFONT = {
  id: BUILTIN_SOUNDFONT_ID,
  name: '内置轻量钢琴 (SONiVOX)',
  shortName: 'SONiVOX',
  fileName: 'sonivox.sf2',
  format: 'sf2' as const,
  sizeBytes: 1_351_906,
  style: '默认内置 · 极速启动',
  description: '随应用附带的 1.3 MB 通用轻量音源，零下载即可播放，适合低内存设备或离线兜底。',
};

export const SOUNDFONT_CATALOG: SoundFontCatalogItem[] = rawCatalog as SoundFontCatalogItem[];

export function findCatalogItem(id: string): SoundFontCatalogItem | undefined {
  return SOUNDFONT_CATALOG.find((item) => item.id === id);
}

export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(0)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
