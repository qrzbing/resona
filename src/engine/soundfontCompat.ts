import type { SoundFontCatalogItem, SoundFontFormat } from '../types';

export interface SoundFontInspectResult {
  format: SoundFontFormat;
  presetCount: number;
  sampleCount: number;
  hasBank0Preset0: boolean;
  pianoPresetName: string;
}

export interface PreparedSoundFont {
  bytes: Uint8Array;
  inspect: SoundFontInspectResult;
  patches: string[];
}

function readTag(bytes: Uint8Array, pos: number): string {
  return String.fromCharCode(bytes[pos], bytes[pos + 1], bytes[pos + 2], bytes[pos + 3]);
}

function readCString(bytes: Uint8Array, pos: number, maxLen: number): string {
  let end = pos;
  const limit = Math.min(bytes.length, pos + maxLen);
  while (end < limit && bytes[end] !== 0) {
    end += 1;
  }
  let out = '';
  for (let i = pos; i < end; i += 1) {
    out += String.fromCharCode(bytes[i]);
  }
  return out.trim();
}

function findChunk(
  bytes: Uint8Array,
  view: DataView,
  tag: string,
  start = 0,
  end = bytes.length,
): [number, number] | null {
  let pos = start;
  while (pos + 8 <= end) {
    const cid = readTag(bytes, pos);
    const sz = view.getUint32(pos + 4, true);
    if (cid === tag) {
      return [pos + 8, Math.min(sz, end - (pos + 8))];
    }
    if (cid === 'RIFF' || cid === 'LIST') {
      if (pos + 12 <= end) {
        const listType = readTag(bytes, pos + 8);
        if (listType === tag) {
          return [pos + 12, Math.min(Math.max(0, sz - 4), end - (pos + 12))];
        }
        const childEnd = Math.min(end, pos + 8 + sz);
        const found = findChunk(bytes, view, tag, pos + 12, childEnd);
        if (found) return found;
      }
    }
    const step = 8 + sz + (sz & 1);
    if (step <= 8) break;
    pos += step;
  }
  return null;
}

/**
 * Validates that raw bytes are a valid SoundFont 2 / 3 (RIFF/sfbk) archive and
 * extracts basic metadata (format, preset count, piano preset name).
 */
export function inspectSoundFont(rawBytes: Uint8Array): SoundFontInspectResult {
  if (rawBytes.byteLength < 64) {
    throw new Error('文件过小，不是有效的 .sf2 / .sf3 音源文件');
  }
  const riff = readTag(rawBytes, 0);
  const form = readTag(rawBytes, 8);
  if (riff !== 'RIFF' || form !== 'sfbk') {
    if (rawBytes[0] === 0x50 && rawBytes[1] === 0x4b) {
      throw new Error('检测到压缩包 (.zip)，请先解压出其中的 .sf2 或 .sf3 文件后再导入');
    }
    if (rawBytes[0] === 0x37 && rawBytes[1] === 0x7a) {
      throw new Error('检测到压缩包 (.7z)，请先解压出其中的 .sf2 或 .sf3 文件后再导入');
    }
    throw new Error('文件头无效（缺少 RIFF/sfbk 标识），请确认选择的是未损坏的 .sf2 或 .sf3 音源');
  }

  const view = new DataView(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength);
  const phdr = findChunk(rawBytes, view, 'phdr');
  const shdr = findChunk(rawBytes, view, 'shdr');
  if (!phdr || !shdr) {
    throw new Error('音源结构不完整（缺少 phdr 或 shdr 数据块）');
  }

  const [phOff, phSz] = phdr;
  const presetCount = Math.max(0, Math.floor(phSz / 38) - 1);
  if (presetCount === 0) {
    throw new Error('音源中不包含任何可用音色预设');
  }

  let hasBank0Preset0 = false;
  let pianoPresetName = '';
  let fallbackPresetName = '';

  for (let i = 0; i < presetCount; i += 1) {
    const off = phOff + i * 38;
    const preset = view.getUint16(off + 20, true);
    const bank = view.getUint16(off + 22, true);
    const name = readCString(rawBytes, off, 20) || `Preset ${bank}:${preset}`;
    if (bank === 0 && preset === 0) {
      hasBank0Preset0 = true;
      pianoPresetName = name;
      break;
    }
    if (!fallbackPresetName && bank !== 128) {
      fallbackPresetName = name;
    }
  }

  const [shOff, shSz] = shdr;
  const sampleCount = Math.max(0, Math.floor(shSz / 46) - 1);
  let hasVorbis = false;
  for (let i = 0; i < sampleCount; i += 1) {
    const st = view.getUint16(shOff + i * 46 + 44, true);
    if ((st & 0x10) !== 0) {
      hasVorbis = true;
      break;
    }
  }

  return {
    format: hasVorbis ? 'sf3' : 'sf2',
    presetCount,
    sampleCount,
    hasBank0Preset0,
    pianoPresetName: pianoPresetName || fallbackPresetName || 'Piano',
  };
}

/**
 * Prepares a copy of raw SF2/SF3 bytes for alphaTab's TinySoundFont engine:
 * 1. Maps stereo sampleType (2=R, 4=L, 8=Linked) -> 1 (mono stream) while preserving
 *    SF3 Vorbis bit (0x10) and existing L/R pan generators, so alphaTab plays true stereo
 *    instead of silently skipping stereo samples.
 * 2. If Bank 0 Preset 0 is absent (quirky solo-piano SF2), remaps the first non-percussion
 *    preset to Bank 0 Preset 0 so GM program 0 finds it.
 * 3. For FluidSynth/MuseScore SoundFonts authored with 0.4x centibel attenuation and
 *    SF2.01 Velocity->FilterCutoff modulators (which TinySoundFont ignores), applies
 *    matching Preset 0:0 compatibility normalization so playback has proper loudness & timbre.
 */
export function prepareSoundFontForAlphaTab(rawBytes: Uint8Array): PreparedSoundFont {
  const inspect = inspectSoundFont(rawBytes);
  const out = new Uint8Array(rawBytes); // clean copy so IndexedDB buffer is never mutated/detached
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  const patches: string[] = [];

  // 1. Stereo sampleType compatibility for alphaTab TinySoundFont
  const shdr = findChunk(out, view, 'shdr');
  if (shdr) {
    const [off, sz] = shdr;
    const count = Math.max(0, Math.floor(sz / 46) - 1);
    let patchedStereo = 0;
    for (let i = 0; i < count; i += 1) {
      const stOff = off + i * 46 + 44;
      const st = view.getUint16(stOff, true);
      const base = st & 0x0f;
      if (base === 2 || base === 4 || base === 8) {
        view.setUint16(stOff, (st & ~0x0f) | 1, true);
        patchedStereo += 1;
      }
    }
    if (patchedStereo > 0) {
      patches.push(`stereo-samples:${patchedStereo}`);
    }
  }

  // Locate Preset 0:0 (or remap first non-percussion preset if missing)
  const phdr = findChunk(out, view, 'phdr');
  const pbag = findChunk(out, view, 'pbag');
  const pgen = findChunk(out, view, 'pgen');
  const inst = findChunk(out, view, 'inst');
  const ibag = findChunk(out, view, 'ibag');
  const igen = findChunk(out, view, 'igen');

  if (phdr && pbag && pgen && inst && ibag && igen) {
    const [phOff, phSz] = phdr;
    const [pbOff] = pbag;
    const [pgOff] = pgen;
    const [inOff] = inst;
    const [ibOff] = ibag;
    const [igOff] = igen;

    const nPh = Math.max(0, Math.floor(phSz / 38) - 1);
    let p0Idx = -1;
    let firstMelodicIdx = -1;
    for (let i = 0; i < nPh; i += 1) {
      const o = phOff + i * 38;
      const preset = view.getUint16(o + 20, true);
      const bank = view.getUint16(o + 22, true);
      if (bank === 0 && preset === 0) {
        p0Idx = i;
        break;
      }
      if (firstMelodicIdx === -1 && bank !== 128) {
        firstMelodicIdx = i;
      }
    }

    if (p0Idx === -1 && firstMelodicIdx >= 0) {
      const o = phOff + firstMelodicIdx * 38;
      view.setUint16(o + 20, 0, true);
      view.setUint16(o + 22, 0, true);
      p0Idx = firstMelodicIdx;
      patches.push('remapped-preset-0');
    }

    if (p0Idx >= 0) {
      const pb0 = view.getUint16(phOff + p0Idx * 38 + 24, true);
      const pb1 = view.getUint16(phOff + (p0Idx + 1) * 38 + 24, true);

      let globalPAtt = 0;
      let globalPFc = 0;
      const attOffsets = new Set<number>();
      const fcOffsets = new Set<number>();
      const effectiveAtts: number[] = [];
      const effectiveFcs: number[] = [];

      for (let b = pb0; b < pb1; b += 1) {
        const g0 = view.getUint16(pbOff + b * 4, true);
        const g1 = view.getUint16(pbOff + (b + 1) * 4, true);
        let instId = -1;
        let zpAtt: number | null = null;
        let zpFc: number | null = null;

        for (let g = g0; g < g1; g += 1) {
          const op = view.getUint16(pgOff + g * 4, true);
          const amt = view.getInt16(pgOff + g * 4 + 2, true);
          if (op === 41) instId = view.getUint16(pgOff + g * 4 + 2, true);
          if (op === 48) {
            zpAtt = amt;
            attOffsets.add(pgOff + g * 4 + 2);
          }
          if (op === 8) {
            zpFc = amt;
          }
        }

        if (instId === -1) {
          if (b === pb0) {
            if (zpAtt !== null) globalPAtt = zpAtt;
            if (zpFc !== null) globalPFc = zpFc;
          }
          continue;
        }

        const pAtt = zpAtt ?? globalPAtt;
        const pFc = zpFc ?? globalPFc;

        const ib0 = view.getUint16(inOff + instId * 22 + 20, true);
        const ib1 = view.getUint16(inOff + (instId + 1) * 22 + 20, true);
        let globalIAtt = 0;
        let globalIFc = 13500;

        for (let ib = ib0; ib < ib1; ib += 1) {
          const ig0 = view.getUint16(ibOff + ib * 4, true);
          const ig1 = view.getUint16(ibOff + (ib + 1) * 4, true);
          let hasSample = false;
          let ziAtt: number | null = null;
          let ziFc: number | null = null;

          for (let g = ig0; g < ig1; g += 1) {
            const op = view.getUint16(igOff + g * 4, true);
            const amt = view.getInt16(igOff + g * 4 + 2, true);
            if (op === 53) hasSample = true;
            if (op === 48) {
              ziAtt = amt;
              attOffsets.add(igOff + g * 4 + 2);
            }
            if (op === 8) {
              ziFc = amt;
              fcOffsets.add(igOff + g * 4 + 2);
            }
          }

          if (!hasSample) {
            if (ib === ib0) {
              if (ziAtt !== null) globalIAtt = ziAtt;
              if (ziFc !== null) globalIFc = ziFc;
            }
            continue;
          }

          effectiveAtts.push((ziAtt ?? globalIAtt) + pAtt);
          effectiveFcs.push((ziFc ?? globalIFc) + pFc);
        }
      }

      if (effectiveAtts.length > 0) {
        const sortedAtt = [...effectiveAtts].sort((a, b) => a - b);
        const medianAtt = sortedAtt[Math.floor(sortedAtt.length / 2)];
        // FluidSynth uses 0.4x centibel attenuation scaling; SoundFonts authored for FluidSynth
        // (MuseScore_General, MS Basic, FluidR3) sit around 210–250 cB median vs 0–30 cB normally.
        if (medianAtt >= 150) {
          for (const off of attOffsets) {
            const oldVal = view.getInt16(off, true);
            view.setInt16(off, Math.round(oldVal * 0.4), true);
          }
          patches.push('fluidsynth-attenuation-0.4x');
        }
      }

      if (effectiveFcs.length > 0) {
        const maxFc = Math.max(...effectiveFcs);
        // <= 6800 cents (~415 Hz) across all piano zones means the SoundFont relies on SF2.01
        // Velocity->FilterCutoff modulators that TinySoundFont doesn't implement.
        if (maxFc <= 6800) {
          for (const off of fcOffsets) {
            const oldFc = view.getInt16(off, true);
            if (oldFc < 9000) {
              view.setInt16(off, 13500, true);
            }
          }
          patches.push('sf201-filter-modulator-open');
        }
      }
    }
  }

  return { bytes: out, inspect, patches };
}

export interface DownloadProgress {
  loaded: number;
  total: number;
}

/**
 * Downloads a curated catalog SoundFont with streaming progress and AbortSignal support.
 * Uses direct CORS CDN asset (e.g. Cloudflare R2 pruned MuseScore 3 Grand Piano SF3) or
 * same-origin asset first when available, then the same-origin whitelisted proxy (which tries
 * mainland-China mirrors first and handles CORS), and finally ordered CORS-enabled mirrors.
 */
export async function downloadCatalogSoundFont(
  item: SoundFontCatalogItem,
  onProgress: (p: DownloadProgress) => void,
  signal?: AbortSignal,
): Promise<ArrayBuffer> {
  const baseUrl = import.meta.env.BASE_URL || './';
  const normalizedBase = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  const proxyUrl = `${normalizedBase}api/soundfont-proxy?id=${encodeURIComponent(item.id)}`;

  const directCandidates =
    item.corsMirrorUrls && item.corsMirrorUrls.length > 0
      ? item.corsMirrorUrls
      : item.directCors
        ? [item.downloadUrl]
        : [];

  let resp: Response | null = null;
  let lastStatus = 0;

  if (item.cdnUrl) {
    try {
      const cdnResp = await fetch(item.cdnUrl, { signal });
      const ct = cdnResp.headers.get('content-type') || '';
      if (cdnResp.ok && !ct.includes('text/html')) {
        resp = cdnResp;
      } else {
        lastStatus = cdnResp.status;
      }
    } catch (err) {
      if (signal?.aborted) throw err;
    }
  }

  if (!resp && item.sameOriginAsset) {
    try {
      const assetResp = await fetch(`${normalizedBase}${item.sameOriginAsset}`, { signal });
      const ct = assetResp.headers.get('content-type') || '';
      // Guard against SPA HTML fallback returning 200 text/html if asset is absent
      if (assetResp.ok && !ct.includes('text/html')) {
        resp = assetResp;
      } else {
        lastStatus = assetResp.status;
      }
    } catch (err) {
      if (signal?.aborted) throw err;
    }
  }

  if (!resp) {
    try {
      const proxyResp = await fetch(proxyUrl, { signal, cache: 'no-store' });
      if (proxyResp.ok) {
        resp = proxyResp;
      } else {
        lastStatus = proxyResp.status;
      }
    } catch (err) {
      if (signal?.aborted) throw err;
    }
  }

  if (!resp && directCandidates.length > 0) {
    for (const url of directCandidates) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      try {
        const directResp = await fetch(url, { signal, cache: 'no-store' });
        if (directResp.ok) {
          resp = directResp;
          break;
        }
        lastStatus = directResp.status;
      } catch (err) {
        if (signal?.aborted) throw err;
      }
    }
  }

  if (!resp || !resp.ok) {
    const statusHint = lastStatus ? `（HTTP ${lastStatus}）` : '';
    throw new Error(`下载失败${statusHint}，可点击「镜像原链」手动下载后本地导入`);
  }

  const contentLength = Number(resp.headers.get('content-length')) || item.sizeBytes;
  if (!resp.body) {
    const buf = await resp.arrayBuffer();
    onProgress({ loaded: buf.byteLength, total: buf.byteLength });
    return buf;
  }

  const reader = resp.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  let lastEmit = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      loaded += value.byteLength;
      const now = performance.now();
      if (now - lastEmit >= 80) {
        onProgress({ loaded, total: Math.max(contentLength, loaded) });
        lastEmit = now;
      }
    }
  }

  onProgress({ loaded, total: loaded });
  const merged = new Uint8Array(loaded);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return merged.buffer;
}
