import {
  extractZipEntryText,
  isZipBytes,
  listZipEntries,
  type ZipEntryInfo,
} from '../zipReader';
import { parseMscxXml } from './parseMscx';
import type { MsczScoreIR } from './types';
import { childrenByTag, firstChild, parseXml, type XmlNode } from './xml';

export * from './types';
export { emitMsczToAlphaTex, type EmitMsczOptions, type EmitMsczResult } from './emitAlphaTex';
export { parseMscxXml } from './parseMscx';

const utf8Decoder = new TextDecoder('utf-8', { fatal: false });

export function looksLikeMuseScoreXmlText(text: string): boolean {
  if (!text) return false;
  const cleaned = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  return /<museScore\b/i.test(cleaned.slice(0, 4096));
}

function normalizeZipPath(raw: string): string {
  return raw.replace(/\\/g, '/').replace(/^(\.\/|\/)+/, '');
}

function findEntryByNormalizedPath(
  entries: readonly ZipEntryInfo[],
  targetPath: string,
): ZipEntryInfo | undefined {
  const normTarget = normalizeZipPath(targetPath);
  const exact = entries.find((e) => normalizeZipPath(e.name) === normTarget);
  if (exact) return exact;
  const lowerTarget = normTarget.toLowerCase();
  return entries.find((e) => normalizeZipPath(e.name).toLowerCase() === lowerTarget);
}

function findRootfileMscxPath(containerNode: XmlNode): string | undefined {
  const collectRootfiles = (node: XmlNode): XmlNode[] => {
    const direct = childrenByTag(node, 'rootfile');
    const rootfilesEl = firstChild(node, 'rootfiles');
    return rootfilesEl ? [...direct, ...childrenByTag(rootfilesEl, 'rootfile')] : direct;
  };

  for (const rf of collectRootfiles(containerNode)) {
    const fullPath = rf.attrs['full-path'] ?? rf.attrs.fullPath ?? '';
    const norm = normalizeZipPath(fullPath.trim());
    if (norm.toLowerCase().endsWith('.mscx')) {
      return norm;
    }
  }
  return undefined;
}

export async function extractMscxFromBytes(
  bytes: Uint8Array,
  fileName?: string,
): Promise<string> {
  if (!bytes || bytes.byteLength === 0) {
    throw new Error('文件内容为空，无法解析 MuseScore 曲谱。');
  }

  const label = fileName ? `（${fileName}）` : '';

  if (isZipBytes(bytes)) {
    const entries = listZipEntries(bytes);
    let targetEntry: ZipEntryInfo | undefined;

    // 1. Prefer META-INF/container.xml -> <rootfile full-path="..."/>
    const containerEntry = findEntryByNormalizedPath(entries, 'META-INF/container.xml');
    if (containerEntry) {
      try {
        const containerText = await extractZipEntryText(bytes, containerEntry);
        const containerRoot = parseXml(containerText);
        const rootMscxPath = findRootfileMscxPath(containerRoot);
        if (rootMscxPath) {
          targetEntry = findEntryByNormalizedPath(entries, rootMscxPath);
        }
      } catch {
        // Fall back to direct .mscx entry scan if container.xml is malformed
      }
    }

    // 2. Fallback 1: first root-level .mscx (no '/' in normalized path)
    if (!targetEntry) {
      targetEntry = entries.find((e) => {
        const norm = normalizeZipPath(e.name);
        return !norm.includes('/') && norm.toLowerCase().endsWith('.mscx');
      });
    }

    // 3. Fallback 2: first .mscx not under Excerpts/ or META-INF/
    if (!targetEntry) {
      targetEntry = entries.find((e) => {
        const lower = normalizeZipPath(e.name).toLowerCase();
        return (
          lower.endsWith('.mscx') &&
          !lower.startsWith('excerpts/') &&
          !lower.startsWith('meta-inf/')
        );
      });
    }

    if (!targetEntry) {
      throw new Error(`MuseScore 压缩包${label}中未找到有效的 .mscx 乐谱文件。`);
    }

    const xmlText = await extractZipEntryText(bytes, targetEntry);
    if (!looksLikeMuseScoreXmlText(xmlText)) {
      throw new Error(`MuseScore 压缩包${label}中的 .mscx 文件格式无效。`);
    }
    return xmlText;
  }

  const text = utf8Decoder.decode(bytes);
  if (!looksLikeMuseScoreXmlText(text)) {
    throw new Error(`文件${label}不是有效的 MuseScore（.mscz / .mscx）乐谱文件。`);
  }
  return text;
}

export async function parseMsczBytes(
  bytes: Uint8Array,
  fileName: string,
): Promise<MsczScoreIR> {
  const xml = await extractMscxFromBytes(bytes, fileName);
  return parseMscxXml(xml, fileName);
}
