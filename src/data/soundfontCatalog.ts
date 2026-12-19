import rawCatalog from './soundfontCatalog.json';
import type { SoundFontCatalogItem } from '../types';

export const BUILTIN_SOUNDFONT_ID = 'builtin-sonivox';
export const DEFAULT_RECOMMENDED_SOUNDFONT_ID = 'musescore-general';
export const DEFAULT_GM_SOUNDFONT_ID = 'generaluser-gs';

export const BUILTIN_SOUNDFONT = {
  id: BUILTIN_SOUNDFONT_ID,
  name: '内置轻量全乐器 (SONiVOX)',
  shortName: 'SONiVOX',
  fileName: 'sonivox.sf2',
  format: 'sf2' as const,
  sizeBytes: 1_351_906,
  style: '默认内置 · 全乐器 GM 132 音色',
  description: '随应用附带的 1.3 MB 完整 GM 轻量音源（含钢琴、吉他、贝斯、弦乐与鼓组），零下载离线可用。',
  isFullGm: true,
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
