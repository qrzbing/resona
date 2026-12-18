import type { ScoreRecord } from '../types';

export interface ParsedImportCandidate {
  title: string;
  alphaTex: string;
  notesMarkdown: string;
  sourceFileName?: string;
}

const FENCE_RE = /^(`{3,}|~{3,})\s*alphatex\b[^\n]*\r?\n([\s\S]*?)^\1[ \t]*$/gim;

export function extractAlphaTexTitle(alphaTex: string): string | null {
  const m = alphaTex.match(/\\title\s+(?:\(\s*)?"([^"]+)"/);
  if (m?.[1]?.trim()) return m[1].trim();
  const m2 = alphaTex.match(/\\title\s+(?:\(\s*)?'([^']+)'/);
  if (m2?.[1]?.trim()) return m2[1].trim();
  return null;
}

function stripExtension(fileName?: string): string {
  if (!fileName) return '';
  return fileName.replace(/\.(md|markdown|atex|alphatex|txt)$/i, '').trim();
}

function extractLeadingHeading(markdown: string): string | null {
  const m = markdown.match(/^#{1,6}\s+(.+)$/m);
  return m?.[1]?.trim() ?? null;
}

/**
 * Parses an imported text file or pasted snippet:
 * - `.md` / markdown with one or more ```alphatex``` blocks: extracts each block
 *   plus surrounding prose/fingering notes.
 * - `.atex` / `.alphatex` / `.txt` / raw alphaTex paste: imports directly as pure alphaTex.
 */
export function parseImportedContent(
  content: string,
  fileName?: string,
): ParsedImportCandidate[] {
  const normalized = content.replace(/\r\n/g, '\n');
  const matches = Array.from(normalized.matchAll(FENCE_RE));

  if (matches.length === 0) {
    const trimmed = normalized.trim();
    if (!trimmed) return [];
    const title = extractAlphaTexTitle(trimmed) || stripExtension(fileName) || '未命名曲谱';
    return [
      {
        title,
        alphaTex: trimmed,
        notesMarkdown: '',
        sourceFileName: fileName,
      },
    ];
  }

  if (matches.length === 1) {
    const match = matches[0];
    const alphaTex = match[2].trim();
    const before = normalized.slice(0, match.index ?? 0).trim();
    const after = normalized.slice((match.index ?? 0) + match[0].length).trim();
    const notesMarkdown = [before, after].filter(Boolean).join('\n\n').trim();
    const title =
      extractAlphaTexTitle(alphaTex) ||
      extractLeadingHeading(before) ||
      stripExtension(fileName) ||
      '未命名曲谱';
    return [
      {
        title,
        alphaTex,
        notesMarkdown,
        sourceFileName: fileName,
      },
    ];
  }

  // Multiple ```alphatex``` blocks inside one Markdown file
  const candidates: ParsedImportCandidate[] = [];
  let prevEnd = 0;
  for (let i = 0; i < matches.length; i++) {
    const match = matches[i];
    const start = match.index ?? 0;
    const alphaTex = match[2].trim();
    const segmentBefore = normalized.slice(prevEnd, start).trim();
    prevEnd = start + match[0].length;

    // Extract last heading in segmentBefore as fallback title
    const headings = Array.from(segmentBefore.matchAll(/^#{1,6}\s+(.+)$/gm));
    const nearestHeading = headings.length > 0 ? headings[headings.length - 1][1].trim() : null;
    const baseName = stripExtension(fileName) || '导入曲谱';
    const title = extractAlphaTexTitle(alphaTex) || nearestHeading || `${baseName} (${i + 1})`;

    candidates.push({
      title,
      alphaTex,
      notesMarkdown: segmentBefore,
      sourceFileName: fileName,
    });
  }

  // Append any trailing notes after the last block to the last candidate if non-empty
  const trailing = normalized.slice(prevEnd).trim();
  if (trailing && candidates.length > 0) {
    const last = candidates[candidates.length - 1];
    last.notesMarkdown = [last.notesMarkdown, trailing].filter(Boolean).join('\n\n');
  }

  return candidates;
}

/**
 * Exports a score as standalone `.atex` (native Obsidian Tab Flow standalone format,
 * embeddable across multiple Obsidian notes via `![[filename.atex]]`).
 */
export function exportAsAtex(score: ScoreRecord): string {
  return `${score.alphaTex.trimEnd()}\n`;
}

/**
 * Exports a score as Obsidian Tab Flow compatible Markdown,
 * preserving any notes/fingering markdown losslessly above the fenced block.
 */
export function exportAsMarkdown(score: ScoreRecord): string {
  const parts: string[] = [];
  const notes = score.notesMarkdown.trim();
  if (notes) {
    parts.push(notes);
  } else {
    parts.push(`# ${score.title}`);
  }
  parts.push(`\`\`\`alphatex\n${score.alphaTex.trimEnd()}\n\`\`\``);
  return `${parts.join('\n\n')}\n`;
}

export function sanitizeFileName(name: string): string {
  return (
    name
      .replace(/[\\/:*?"<>|]/g, '_')
      .replace(/\s+/g, ' ')
      .trim() || 'score'
  );
}

export function triggerFileDownload(
  content: string,
  fileName: string,
  mimeType = 'text/plain;charset=utf-8',
): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
