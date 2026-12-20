import * as alphaTab from '@coderline/alphatab';
import type { InstrumentFamily } from '../types';
import { classifyInstrumentFamily, parseAlphaTexWithSync } from './alphatexSync';
import type { ParsedImportCandidate } from './markdownCodec';
import {
  emitMsczToAlphaTex,
  looksLikeMuseScoreXmlText,
  parseMsczBytes,
  type MsczScoreIR,
} from './mscz';
import { listZipEntries } from './zipReader';

export { looksLikeMuseScoreXmlText };

export type ExternalScoreFormat = 'musicxml' | 'guitarpro' | 'capella' | 'musescore';

export interface ExternalTrackSummary {
  index: number;
  name: string;
  shortName: string;
  staffCount: number;
  isTwoHandPiano: boolean;
  isPercussion: boolean;
  instrumentFamily: InstrumentFamily;
  program: number;
  noteCount: number;
  estimatedChannels: number; // two-hand piano = 4, percussion = 1, other = 2
}

export interface InspectedExternalScore {
  format: ExternalScoreFormat;
  formatLabel: string;
  fileName: string;
  title: string;
  artist: string;
  barCount: number;
  tracks: ExternalTrackSummary[];
  hasRepeats: boolean;
  hasPedals: boolean;
  hasGraceNotes: boolean;
  hasCrossStaff?: boolean;
  recommendedTrackIndices: number[];
  score?: alphaTab.model.Score;
  msczIr?: MsczScoreIR;
}

export interface ExternalConvertOptions {
  selectedTrackIndices?: number[];
  unrollRepeats?: boolean;
  respellByKeySignature?: boolean;
}

export interface ExternalConvertResult {
  candidate: ParsedImportCandidate;
  warnings: string[];
  stats: {
    trackCount: number;
    barCount: number;
    originalBarCount: number;
    unrolledRepeats: boolean;
    noteCount: number;
    pedalCount: number;
    diagnosticErrorCount: number;
  };
}

export const EXTERNAL_SCORE_EXTENSIONS = [
  '.mscz',
  '.mscx',
  '.mxl',
  '.musicxml',
  '.xml',
  '.gp',
  '.gpx',
  '.gp5',
  '.gp4',
  '.gp3',
  '.cap',
  '.capx',
] as const;

const MUSESCORE_EXTENSIONS = ['.mscz', '.mscx'] as const;
const MAX_MELODIC_CHANNELS = 15;
const MAX_UNROLLED_BARS = 800;

const SHARP_KEY_SIGNATURES = new Set([
  'g',
  'd',
  'a',
  'e',
  'b',
  'f#',
  'c#',
  'gmajor',
  'dmajor',
  'amajor',
  'emajor',
  'bmajor',
  'f#major',
  'c#major',
  'eminor',
  'bminor',
  'f#minor',
  'c#minor',
  'g#minor',
  'd#minor',
  'a#minor',
  'em',
  'bm',
  'f#m',
  'c#m',
  'g#m',
  'd#m',
  'a#m',
]);

const FLAT_TO_SHARP: Record<string, string> = {
  Db: 'C#',
  Eb: 'D#',
  Gb: 'F#',
  Ab: 'G#',
  Bb: 'A#',
};

const BOILERPLATE_COMMENT_RE =
  /^\/\/\s*(?:Bar\s+\d+\s+\/\s+Voice\s+\d+\s+(?:no\s+)?contents|Bar\s+\d+\s+Metadata|Masterbar\s+\d+\s+Metadata|Staff\s+\d+\s+Metadata|Score\s+(?:Metadata|Stylesheet)|Track\s+Properties|Staff\s+Properties)\s*$/i;

export function isExternalScoreFileName(fileName: string): boolean {
  const lower = fileName.trim().toLowerCase();
  return EXTERNAL_SCORE_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

export function isMuseScoreProjectFileName(fileName: string): boolean {
  const lower = fileName.trim().toLowerCase();
  return MUSESCORE_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

export function looksLikeMusicXmlText(text: string): boolean {
  const head = text.replace(/^\uFEFF/, '').trimStart().slice(0, 4096);
  if (!head.startsWith('<')) return false;
  return (
    /<\s*score-(?:partwise|timewise)(?:\s|>|\/)/i.test(head) ||
    /<!DOCTYPE\s+score-(?:partwise|timewise)\b/i.test(head)
  );
}

function normalizeText(value: string | null | undefined): string {
  if (!value) return '';
  return value
    .replace(/\u00A0/g, ' ')
    .replace(/\r\n?/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

function stripExternalExtension(fileName: string): string {
  const trimmed = fileName.trim();
  if (!trimmed) return '';
  const base = trimmed.replace(/^.*[/\\]/, '');
  const lower = base.toLowerCase();
  for (const ext of EXTERNAL_SCORE_EXTENSIONS) {
    if (lower.endsWith(ext)) {
      return base.slice(0, base.length - ext.length).trim();
    }
  }
  return base.replace(/\.[^.]+$/, '').trim();
}

function isZipHeader(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07) &&
    (bytes[3] === 0x04 || bytes[3] === 0x06 || bytes[3] === 0x08)
  );
}

function bytesContainAscii(bytes: Uint8Array, needle: string, maxScan = 65536): boolean {
  const len = Math.min(bytes.length, maxScan);
  const nLen = needle.length;
  if (nLen === 0 || len < nLen) return false;
  for (let i = 0; i <= len - nLen; i++) {
    let matched = true;
    for (let j = 0; j < nLen; j++) {
      if (bytes[i + j] !== needle.charCodeAt(j)) {
        matched = false;
        break;
      }
    }
    if (matched) return true;
  }
  return false;
}

function isGuitarProBinary(bytes: Uint8Array): boolean {
  if (bytes.length < 4) return false;
  const sig4 = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  if (sig4 === 'BCFZ' || sig4 === 'BCFS') return true;
  return bytesContainAscii(bytes, 'FICHIER GUITAR PRO', 64);
}

function detectExternalFormat(
  bytes: Uint8Array,
  fileName: string,
): { format: ExternalScoreFormat; formatLabel: string } | null {
  const lower = fileName.trim().toLowerCase();
  if (lower.endsWith('.mxl')) return { format: 'musicxml', formatLabel: 'MusicXML (.mxl)' };
  if (lower.endsWith('.musicxml') || lower.endsWith('.xml')) {
    return { format: 'musicxml', formatLabel: 'MusicXML' };
  }
  if (lower.endsWith('.gp')) return { format: 'guitarpro', formatLabel: 'Guitar Pro (.gp)' };
  if (lower.endsWith('.gpx')) return { format: 'guitarpro', formatLabel: 'Guitar Pro (.gpx)' };
  if (lower.endsWith('.gp5')) return { format: 'guitarpro', formatLabel: 'Guitar Pro 5' };
  if (lower.endsWith('.gp4')) return { format: 'guitarpro', formatLabel: 'Guitar Pro 4' };
  if (lower.endsWith('.gp3')) return { format: 'guitarpro', formatLabel: 'Guitar Pro 3' };
  if (lower.endsWith('.capx')) return { format: 'capella', formatLabel: 'Capella (.capx)' };
  if (lower.endsWith('.cap')) return { format: 'capella', formatLabel: 'Capella' };

  if (isGuitarProBinary(bytes)) {
    return { format: 'guitarpro', formatLabel: 'Guitar Pro' };
  }
  if (isZipHeader(bytes)) {
    if (bytesContainAscii(bytes, 'score.gpif')) {
      return { format: 'guitarpro', formatLabel: 'Guitar Pro (.gp)' };
    }
    if (bytesContainAscii(bytes, 'META-INF/container.xml')) {
      return { format: 'musicxml', formatLabel: 'MusicXML (.mxl)' };
    }
    if (bytesContainAscii(bytes, 'score.xml')) {
      return { format: 'capella', formatLabel: 'Capella (.capx)' };
    }
    return null;
  }

  const headText = new TextDecoder('utf-8', { fatal: false }).decode(
    bytes.subarray(0, Math.min(bytes.length, 8192)),
  );
  if (looksLikeMusicXmlText(headText)) {
    return { format: 'musicxml', formatLabel: 'MusicXML' };
  }
  if (/<\s*score\b/i.test(headText) && /capella/i.test(headText)) {
    return { format: 'capella', formatLabel: 'Capella' };
  }
  return null;
}

function countTrackNotes(track: alphaTab.model.Track): number {
  let count = 0;
  for (const staff of track.staves) {
    for (const bar of staff.bars) {
      for (const voice of bar.voices) {
        for (const beat of voice.beats) {
          if (!beat.isEmpty && !beat.isRest) {
            count += beat.notes.length;
          }
        }
      }
    }
  }
  return count;
}

function countScoreNotes(score: alphaTab.model.Score): number {
  let count = 0;
  for (const track of score.tracks) {
    count += countTrackNotes(track);
  }
  return count;
}

function countScorePedals(score: alphaTab.model.Score): number {
  let downCount = 0;
  let totalMarkers = 0;
  for (const track of score.tracks) {
    for (const staff of track.staves) {
      for (const bar of staff.bars) {
        if (!bar.sustainPedals || bar.sustainPedals.length === 0) continue;
        totalMarkers += bar.sustainPedals.length;
        for (const marker of bar.sustainPedals) {
          if (marker.pedalType === alphaTab.model.SustainPedalMarkerType.Down) {
            downCount += 1;
          }
        }
      }
    }
  }
  return downCount > 0 ? downCount : totalMarkers;
}

function scoreHasGraceNotes(score: alphaTab.model.Score): boolean {
  for (const track of score.tracks) {
    for (const staff of track.staves) {
      for (const bar of staff.bars) {
        for (const voice of bar.voices) {
          for (const beat of voice.beats) {
            if (beat.graceType !== alphaTab.model.GraceType.None) {
              return true;
            }
          }
        }
      }
    }
  }
  return false;
}

function scoreHasRepeats(score: alphaTab.model.Score): boolean {
  for (const mb of score.masterBars) {
    if (
      mb.isRepeatStart ||
      mb.isRepeatEnd ||
      mb.alternateEndings !== 0 ||
      (mb.directions !== null && mb.directions.size > 0)
    ) {
      return true;
    }
  }
  return false;
}

function shouldNormalizeTrackToPitchedStaves(
  track: alphaTab.model.Track,
  instrumentFamily: InstrumentFamily,
): boolean {
  if (track.isPercussion) return false;
  if (instrumentFamily === 'guitar' || instrumentFamily === 'bass') return false;
  if (track.staves.some((s) => Boolean(s.showTablature))) return false;
  return track.staves.some((s) => Boolean(s.isStringed));
}

function summarizeTrack(
  track: alphaTab.model.Track,
  idx: number,
  totalTracks: number,
): ExternalTrackSummary {
  const isPercussion = Boolean(track.isPercussion);
  const staffCount = track.staves.length;
  const program = track.playbackInfo?.program ?? 0;
  const hasTablature = !isPercussion && track.staves.some((s) => Boolean(s.showTablature));
  const rawIsStringed = !isPercussion && track.staves.some((s) => Boolean(s.isStringed));
  const stringCount =
    track.staves.find((s) => Boolean(s.isStringed))?.stringTuning?.tunings?.length ?? 0;
  const rawName = normalizeText(track.name);
  const rawShort = normalizeText(track.shortName);
  const fallbackName = totalTracks > 1 ? `声部 ${idx + 1}` : 'Piano';
  const name = rawName || rawShort || fallbackName;
  const shortName = rawShort || rawName || (totalTracks > 1 ? `P${idx + 1}` : 'Piano');
  const instrumentFamily = classifyInstrumentFamily(
    program,
    isPercussion,
    hasTablature && rawIsStringed,
    stringCount,
    name,
  );
  const effectiveIsStringed =
    rawIsStringed && !shouldNormalizeTrackToPitchedStaves(track, instrumentFamily);
  const isTwoHandPiano = !isPercussion && !effectiveIsStringed && !hasTablature && staffCount >= 2;
  const estimatedChannels = isPercussion ? 1 : isTwoHandPiano ? 4 : 2;
  const noteCount = countTrackNotes(track);

  return {
    index: idx,
    name,
    shortName,
    staffCount,
    isTwoHandPiano,
    isPercussion,
    instrumentFamily,
    program,
    noteCount,
    estimatedChannels,
  };
}

function computeRecommendedTrackIndices(tracks: ExternalTrackSummary[]): number[] {
  if (tracks.length === 0) return [];
  const nonEmpty = tracks.filter((t) => t.noteCount > 0);
  if (nonEmpty.length === 0) return [tracks[0].index];

  const totalMelodic = nonEmpty.reduce(
    (sum, t) => sum + (t.isPercussion ? 0 : t.estimatedChannels),
    0,
  );
  if (totalMelodic <= MAX_MELODIC_CHANNELS) {
    return nonEmpty.map((t) => t.index);
  }

  const prioritized = [
    ...nonEmpty.filter((t) => t.isTwoHandPiano),
    ...nonEmpty.filter((t) => !t.isTwoHandPiano),
  ];
  const selected: number[] = [];
  let usedMelodic = 0;
  for (const t of prioritized) {
    const cost = t.isPercussion ? 0 : t.estimatedChannels;
    if (selected.length === 0 || usedMelodic + cost <= MAX_MELODIC_CHANNELS) {
      selected.push(t.index);
      usedMelodic += cost;
    }
  }
  selected.sort((a, b) => a - b);
  return selected;
}

function looksLikeMuseScoreBytes(bytes: Uint8Array, fileName: string): boolean {
  if (isMuseScoreProjectFileName(fileName)) return true;
  if (isZipHeader(bytes)) {
    try {
      return listZipEntries(bytes).some((e) => e.name.toLowerCase().endsWith('.mscx'));
    } catch {
      return bytesContainAscii(bytes, '.mscx', 65536);
    }
  }
  const headText = new TextDecoder('utf-8', { fatal: false }).decode(
    bytes.subarray(0, Math.min(bytes.length, 8192)),
  );
  return looksLikeMuseScoreXmlText(headText);
}

/**
 * Unified async score inspector supporting both native MuseScore (`.mscz`/`.mscx`)
 * and alphaTab formats (MusicXML `.mxl`/`.musicxml`/`.xml`, Guitar Pro, Capella).
 */
export async function inspectExternalScoreBytesAsync(
  bytes: Uint8Array,
  fileName: string,
): Promise<InspectedExternalScore> {
  if (!bytes || bytes.length === 0) {
    throw new Error('文件内容为空，无法解析曲谱。');
  }
  if (looksLikeMuseScoreBytes(bytes, fileName)) {
    const ir = await parseMsczBytes(bytes, fileName);
    const tracks: ExternalTrackSummary[] = ir.parts.map((p) => ({
      index: p.index,
      name: p.name,
      shortName: p.shortName,
      staffCount: p.staves.length,
      isTwoHandPiano: p.isTwoHandPiano,
      isPercussion: p.isPercussion,
      instrumentFamily: p.instrumentFamily,
      program: p.program,
      noteCount: p.noteCount,
      estimatedChannels: p.estimatedChannels,
    }));
    const recommendedTrackIndices = computeRecommendedTrackIndices(tracks);
    const ver = ir.mscxVersion ? ` ${ir.mscxVersion}` : '';
    return {
      format: 'musescore',
      formatLabel: `MuseScore${ver}`,
      fileName,
      title: ir.title || stripExternalExtension(fileName) || '未命名曲谱',
      artist: ir.artist,
      barCount: ir.masterBars.length,
      tracks,
      hasRepeats: ir.hasRepeats,
      hasPedals: ir.hasPedals,
      hasGraceNotes: ir.hasGraceNotes,
      hasCrossStaff: ir.hasCrossStaff,
      recommendedTrackIndices,
      msczIr: ir,
    };
  }
  return inspectExternalScoreBytes(bytes, fileName);
}

export function inspectExternalScoreBytes(
  bytes: Uint8Array,
  fileName: string,
): InspectedExternalScore {
  if (isMuseScoreProjectFileName(fileName)) {
    throw new Error('MuseScore 工程文件（.mscz / .mscx）需要异步解压，请使用 inspectExternalScoreBytesAsync。');
  }
  if (!bytes || bytes.length === 0) {
    throw new Error('文件内容为空，无法解析曲谱。');
  }

  const isZip = isZipHeader(bytes);
  const isGpBin = isGuitarProBinary(bytes);

  if (isZip && bytesContainAscii(bytes, '.mscx', 4096)) {
    throw new Error('检测到 MuseScore 工程压缩包，请使用 inspectExternalScoreBytesAsync 异步解析。');
  }

  if (!isZip && !isGpBin) {
    const headText = new TextDecoder('utf-8', { fatal: false }).decode(
      bytes.subarray(0, Math.min(bytes.length, 8192)),
    );
    if (/<\s*museScore\b/i.test(headText)) {
      throw new Error('检测到 MuseScore 工程文件（.mscx），请使用 inspectExternalScoreBytesAsync 解析。');
    }
    const looksXml = looksLikeMusicXmlText(headText) || /<\s*score\b/i.test(headText);
    if (!looksXml) {
      throw new Error(
        '无法识别为受支持的外部乐谱格式（支持 MusicXML .mxl/.musicxml/.xml、Guitar Pro .gp/.gpx/.gp5/.gp4/.gp3、Capella .cap/.capx）。',
      );
    }
  }

  const detected = detectExternalFormat(bytes, fileName);
  const settings = new alphaTab.Settings();
  let score: alphaTab.model.Score;
  try {
    score = alphaTab.importer.ScoreLoader.loadScoreFromBytes(bytes, settings);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`外部曲谱解析失败，请确认文件完整且为有效乐谱格式（${detail}）。`);
  }

  if (score.tracks.length === 0 || score.masterBars.length === 0) {
    throw new Error('曲谱中未检测到有效声部或小节。');
  }

  score.rebuildRepeatGroups();

  const format: ExternalScoreFormat = detected?.format ?? 'musicxml';
  const formatLabel = detected?.formatLabel ?? 'MusicXML';
  const title = normalizeText(score.title) || stripExternalExtension(fileName) || '未命名曲谱';
  const artist = normalizeText(score.artist) || normalizeText(score.music);
  const tracks = score.tracks.map((t, idx) => summarizeTrack(t, idx, score.tracks.length));
  const hasRepeats = scoreHasRepeats(score);
  const hasPedals = countScorePedals(score) > 0;
  const hasGraceNotes = scoreHasGraceNotes(score);
  const recommendedTrackIndices = computeRecommendedTrackIndices(tracks);

  return {
    format,
    formatLabel,
    fileName,
    title,
    artist,
    barCount: score.masterBars.length,
    tracks,
    hasRepeats,
    hasPedals,
    hasGraceNotes,
    recommendedTrackIndices,
    score,
  };
}

// ---------------------------------------------------------------------------
// Repeat unrolling controller (safety-capped mirror of alphaTab's MidiPlaybackController)
// ---------------------------------------------------------------------------

interface JumpDefinition {
  jump: alphaTab.model.Direction;
  target: alphaTab.model.Direction | null;
  playUntil: alphaTab.model.Direction | null;
  continueAt: alphaTab.model.Direction | null;
}

const DIRECTION_JUMPS: readonly JumpDefinition[] = [
  {
    jump: alphaTab.model.Direction.JumpDaCapo,
    target: null,
    playUntil: null,
    continueAt: null,
  },
  {
    jump: alphaTab.model.Direction.JumpDaCapoAlCoda,
    target: null,
    playUntil: alphaTab.model.Direction.JumpDaCoda,
    continueAt: alphaTab.model.Direction.TargetCoda,
  },
  {
    jump: alphaTab.model.Direction.JumpDaCapoAlDoubleCoda,
    target: null,
    playUntil: alphaTab.model.Direction.JumpDaDoubleCoda,
    continueAt: alphaTab.model.Direction.TargetDoubleCoda,
  },
  {
    jump: alphaTab.model.Direction.JumpDaCapoAlFine,
    target: null,
    playUntil: alphaTab.model.Direction.TargetFine,
    continueAt: null,
  },
  {
    jump: alphaTab.model.Direction.JumpDalSegno,
    target: alphaTab.model.Direction.TargetSegno,
    playUntil: null,
    continueAt: null,
  },
  {
    jump: alphaTab.model.Direction.JumpDalSegnoAlCoda,
    target: alphaTab.model.Direction.TargetSegno,
    playUntil: alphaTab.model.Direction.JumpDaCoda,
    continueAt: alphaTab.model.Direction.TargetCoda,
  },
  {
    jump: alphaTab.model.Direction.JumpDalSegnoAlDoubleCoda,
    target: alphaTab.model.Direction.TargetSegno,
    playUntil: alphaTab.model.Direction.JumpDaDoubleCoda,
    continueAt: alphaTab.model.Direction.TargetDoubleCoda,
  },
  {
    jump: alphaTab.model.Direction.JumpDalSegnoAlFine,
    target: alphaTab.model.Direction.TargetSegno,
    playUntil: alphaTab.model.Direction.TargetFine,
    continueAt: null,
  },
  {
    jump: alphaTab.model.Direction.JumpDalSegnoSegno,
    target: alphaTab.model.Direction.TargetSegnoSegno,
    playUntil: null,
    continueAt: null,
  },
  {
    jump: alphaTab.model.Direction.JumpDalSegnoSegnoAlCoda,
    target: alphaTab.model.Direction.TargetSegnoSegno,
    playUntil: alphaTab.model.Direction.JumpDaCoda,
    continueAt: alphaTab.model.Direction.TargetCoda,
  },
  {
    jump: alphaTab.model.Direction.JumpDalSegnoSegnoAlDoubleCoda,
    target: alphaTab.model.Direction.TargetSegnoSegno,
    playUntil: alphaTab.model.Direction.JumpDaDoubleCoda,
    continueAt: alphaTab.model.Direction.TargetDoubleCoda,
  },
  {
    jump: alphaTab.model.Direction.JumpDalSegnoSegnoAlFine,
    target: alphaTab.model.Direction.TargetSegnoSegno,
    playUntil: alphaTab.model.Direction.TargetFine,
    continueAt: null,
  },
];

class RepeatFrame {
  readonly group: alphaTab.model.RepeatGroup;
  private readonly hasAlternateEndings: boolean;
  private pass = 0;
  private readonly iterations: number[];
  private currentEndings = 0;

  constructor(group: alphaTab.model.RepeatGroup, finalPass: boolean) {
    this.group = group;
    this.hasAlternateEndings = group.masterBars.some((m) => m.alternateEndings !== 0);
    this.iterations = group.closings.map((c) => (finalPass ? Math.max(0, c.repeatCount - 1) : 0));
    if (finalPass) {
      for (const iter of this.iterations) {
        if (iter > this.pass) this.pass = iter;
      }
    }
  }

  isPlayed(masterBar: alphaTab.model.MasterBar): boolean {
    let endings = masterBar.alternateEndings;
    if (endings === 0) endings = this.currentEndings;
    else this.currentEndings = endings;
    return endings === 0 || (endings & (1 << this.pass)) !== 0;
  }

  onClosing(closing: alphaTab.model.MasterBar, played: boolean): 0 | 1 | 2 {
    const closings = this.group.closings;
    const isLastClosing = closing === closings[closings.length - 1];
    if (this.hasAlternateEndings) {
      if (!played && !isLastClosing) return 0;
      if (this.pass < closing.repeatCount - 1) {
        this.pass += 1;
        this.currentEndings = 0;
        return 1;
      }
      return isLastClosing ? 2 : 0;
    }
    const closingIdx = closings.indexOf(closing);
    if (closingIdx === -1) return 0;
    if (this.iterations[closingIdx] < closing.repeatCount - 1) {
      this.iterations[closingIdx] += 1;
      for (let i = 0; i < closingIdx; i++) this.iterations[i] = 0;
      this.currentEndings = 0;
      return 1;
    }
    return isLastClosing ? 2 : 0;
  }

  willRepeat(masterBar: alphaTab.model.MasterBar): boolean {
    const closings = this.group.closings;
    for (let i = 0; i < closings.length; i++) {
      const closing = closings[i];
      if (closing.index >= masterBar.index) {
        const done = this.hasAlternateEndings ? this.pass : this.iterations[i];
        if (done < closing.repeatCount - 1) return true;
      }
    }
    return false;
  }
}

function computeUnrolledBarIndices(
  score: alphaTab.model.Score,
  maxBars = MAX_UNROLLED_BARS,
): { indices: number[]; truncated: boolean } {
  const masterBars = score.masterBars;
  const barCount = masterBars.length;
  if (barCount === 0) return { indices: [], truncated: false };

  const indices: number[] = [];
  let repeatStack: RepeatFrame[] = [];
  let activeJump: JumpDefinition | null = null;
  const takenJumps = new Set<alphaTab.model.MasterBar>();

  const findDirection = (
    fromIndex: number,
    target: alphaTab.model.Direction,
    step: number,
  ): number => {
    for (let idx = fromIndex; idx >= 0 && idx < barCount; idx += step) {
      const dirs = masterBars[idx].directions;
      if (dirs !== null && dirs.has(target)) return idx;
    }
    return -1;
  };

  const findJumpTarget = (
    fromIndex: number,
    target: alphaTab.model.Direction,
    backwardsFirst: boolean,
  ): number => {
    const firstStep = backwardsFirst ? -1 : 1;
    const hit = findDirection(fromIndex, target, firstStep);
    return hit !== -1 ? hit : findDirection(fromIndex, target, -firstStep);
  };

  let index = 0;
  let steps = 0;
  const maxSteps = Math.max(maxBars * 8, barCount * 16);
  let truncated = false;

  while (index < barCount) {
    if (indices.length >= maxBars || steps >= maxSteps) {
      truncated = true;
      break;
    }
    steps += 1;

    const mb = masterBars[index];
    const group = mb.repeatGroup;
    if (
      group &&
      group.isClosed &&
      group.opening &&
      group.closings.length > 0 &&
      !repeatStack.some((r) => r.group === group)
    ) {
      const lastClosing = group.closings[group.closings.length - 1];
      const isWithinRepeat = mb.index <= lastClosing.index;
      if (mb === group.opening || (activeJump !== null && isWithinRepeat)) {
        repeatStack.push(new RepeatFrame(group, activeJump !== null));
      }
    }

    const activeRepeat = repeatStack.length > 0 ? repeatStack[repeatStack.length - 1] : null;
    const shouldPlay = activeRepeat === null || activeRepeat.isPlayed(mb);
    if (shouldPlay) {
      indices.push(index);
    }

    // Move next: check directions (D.C. / D.S. / Coda / Fine) first
    let jumpedByDirection = false;
    const directions = mb.directions;
    if (shouldPlay && directions !== null && directions.size > 0) {
      if (activeJump === null) {
        if (!takenJumps.has(mb) && !repeatStack.some((r) => r.willRepeat(mb))) {
          for (const jump of DIRECTION_JUMPS) {
            if (!directions.has(jump.jump)) continue;
            const targetIdx =
              jump.target === null ? 0 : findJumpTarget(index, jump.target, true);
            if (targetIdx === -1) continue;
            takenJumps.add(mb);
            activeJump = jump;
            repeatStack = [];
            index = targetIdx;
            jumpedByDirection = true;
            break;
          }
        }
      } else if (activeJump.playUntil !== null && directions.has(activeJump.playUntil)) {
        if (activeJump.continueAt === null) {
          index = barCount;
          jumpedByDirection = true;
        } else {
          const coda = findJumpTarget(index, activeJump.continueAt, false);
          if (coda !== -1) {
            activeJump = null;
            repeatStack = [];
            index = coda;
            jumpedByDirection = true;
          }
        }
      }
    }
    if (jumpedByDirection) continue;

    if (repeatStack.length > 0 && mb.repeatCount > 1) {
      const top = repeatStack[repeatStack.length - 1];
      const action = top.onClosing(mb, shouldPlay);
      if (action === 1 && top.group.opening) {
        index = top.group.opening.index;
        continue;
      }
      if (action === 2) {
        repeatStack.pop();
      }
    }

    index += 1;
  }

  return { indices, truncated };
}

// ---------------------------------------------------------------------------
// Plain serialized Score manipulation (track filter + repeat unrolling)
// ---------------------------------------------------------------------------

type JsonRecord = Record<string, unknown>;

const NOTE_LINK_PAIRS = [
  {
    originField: 'tieoriginnoteid',
    destField: 'tiedestinationnoteid',
    onUnmatchedDest: (n: JsonRecord) => {
      n.istiedestination = false;
    },
  },
  {
    originField: 'sluroriginnoteid',
    destField: 'slurdestinationnoteid',
    onUnmatchedDest: (n: JsonRecord) => {
      n.isslurdestination = false;
    },
  },
  {
    originField: 'hammerpulloriginnoteid',
    destField: 'hammerpulldestinationnoteid',
    onUnmatchedOrigin: (n: JsonRecord) => {
      n.ishammerpullorigin = false;
    },
  },
  {
    originField: 'slideoriginnoteid',
    destField: 'slidetargetnoteid',
    onUnmatchedOrigin: (n: JsonRecord) => {
      if (n.slideouttype === 1 || n.slideouttype === 2) {
        n.slideouttype = 0;
      }
    },
  },
] as const;

function deepClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function remapTrackIndexMap(
  obj: unknown,
  oldToNew: Map<number, number>,
): Record<string, unknown> | undefined {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return undefined;
  const out: Record<string, unknown> = {};
  let hasAny = false;
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const oldIdx = Number.parseInt(k, 10);
    const newIdx = oldToNew.get(oldIdx);
    if (newIdx !== undefined) {
      out[String(newIdx)] = v;
      hasAny = true;
    }
  }
  return hasAny ? out : undefined;
}

function remapTrackIndexList(obj: unknown, oldToNew: Map<number, number>): number[] | undefined {
  if (!Array.isArray(obj)) return undefined;
  const out: number[] = [];
  for (const item of obj) {
    const newIdx = oldToNew.get(Number(item));
    if (newIdx !== undefined) out.push(newIdx);
  }
  return out;
}

function normalizeRawTrackToPitchedStaves(rawTrack: JsonRecord): void {
  const staves = Array.isArray(rawTrack.staves) ? (rawTrack.staves as JsonRecord[]) : [];
  for (const staff of staves) {
    const tuningObj = staff.stringtuning as JsonRecord | undefined;
    const tunings = Array.isArray(tuningObj?.tunings) ? (tuningObj.tunings as number[]) : [];
    if (tunings.length === 0) continue;

    const capo = typeof staff.capo === 'number' ? staff.capo : 0;
    const bars = Array.isArray(staff.bars) ? (staff.bars as JsonRecord[]) : [];
    for (const bar of bars) {
      const voices = Array.isArray(bar.voices) ? (bar.voices as JsonRecord[]) : [];
      for (const voice of voices) {
        const beats = Array.isArray(voice.beats) ? (voice.beats as JsonRecord[]) : [];
        for (const beat of beats) {
          const notes = Array.isArray(beat.notes) ? (beat.notes as JsonRecord[]) : [];
          for (const note of notes) {
            if (typeof note.fret === 'number' && typeof note.string === 'number' && note.string >= 1) {
              const stringPitch = tunings[tunings.length - note.string] ?? 0;
              const midi = capo + stringPitch + note.fret;
              note.octave = Math.floor(midi / 12);
              note.tone = ((midi % 12) + 12) % 12;
              delete note.fret;
              delete note.string;
            }
          }
        }
      }
    }

    staff.stringtuning = { name: '', tunings: [] };
    staff.capo = 0;
    staff.showtablature = false;
  }
}

function filterRawTracks(
  raw: JsonRecord,
  selectedTrackIndices: number[],
  normalizeToPitchedIndices: Set<number>,
): void {
  const origTracks = Array.isArray(raw.tracks) ? (raw.tracks as JsonRecord[]) : [];
  const oldToNew = new Map<number, number>();
  const filtered: JsonRecord[] = [];
  for (const origIdx of selectedTrackIndices) {
    const t = origTracks[origIdx];
    if (!t) continue;
    if (normalizeToPitchedIndices.has(origIdx)) {
      normalizeRawTrackToPitchedStaves(t);
    }
    oldToNew.set(origIdx, filtered.length);
    filtered.push(t);
  }
  raw.tracks = filtered;

  const stylesheet = raw.stylesheet as JsonRecord | undefined;
  if (stylesheet && typeof stylesheet === 'object') {
    for (const key of ['pertrackdisplaytuning', 'pertrackchorddiagramsontop', 'pertrackmultibarrest']) {
      if (!(key in stylesheet)) continue;
      const val = stylesheet[key];
      if (Array.isArray(val)) {
        stylesheet[key] = remapTrackIndexList(val, oldToNew) ?? [];
      } else if (val && typeof val === 'object') {
        const remapped = remapTrackIndexMap(val, oldToNew);
        if (remapped) stylesheet[key] = remapped;
        else delete stylesheet[key];
      }
    }
  }
}

interface UnrolledNoteRef {
  note: JsonRecord;
  uIdx: number;
  origIdx: number;
  origId: number;
  newId: number;
  origLinks: Record<string, number | undefined>;
}

function canLinkSpanUnrolledBars(
  unrolledIndices: number[],
  uA: number,
  uB: number,
  origA: number,
  origB: number,
): boolean {
  if (uB < uA) return false;
  if (uA === uB) return origA === origB;
  if (uB === uA + 1) return true; // handles normal consecutive bars AND 1st->2nd ending cross-bar ties
  const span = origB - origA;
  if (span <= 0 || uB - uA !== span) return false;
  for (let d = 0; d <= span; d++) {
    if (unrolledIndices[uA + d] !== origA + d) return false;
  }
  return true;
}

function unrollStaffBars(
  origBars: JsonRecord[],
  origMasterBars: JsonRecord[],
  unrolledIndices: number[],
  idCounters: { bar: number; beat: number; note: number },
): JsonRecord[] {
  const newBars: JsonRecord[] = [];
  const noteRefs: UnrolledNoteRef[] = [];
  const noteRefsByOrigId = new Map<number, UnrolledNoteRef[]>();
  const origBarByNoteId = new Map<number, number>();

  for (let bi = 0; bi < origBars.length; bi++) {
    const bar = origBars[bi];
    const voices = Array.isArray(bar.voices) ? (bar.voices as JsonRecord[]) : [];
    for (const voice of voices) {
      const beats = Array.isArray(voice.beats) ? (voice.beats as JsonRecord[]) : [];
      for (const beat of beats) {
        const notes = Array.isArray(beat.notes) ? (beat.notes as JsonRecord[]) : [];
        for (const note of notes) {
          if (typeof note.id === 'number') {
            origBarByNoteId.set(note.id, bi);
          }
        }
      }
    }
  }

  let pedalDown = false;

  for (let uIdx = 0; uIdx < unrolledIndices.length; uIdx++) {
    const origIdx = unrolledIndices[uIdx];
    const templateBar = origBars[origIdx];
    if (!templateBar) continue;

    const clonedBar = deepClone(templateBar);
    clonedBar.id = idCounters.bar++;

    // Clear repeat-only barline styles that came from forward/backward repeat barlines
    const origMb = origMasterBars[origIdx];
    if (origMb?.isrepeatstart && clonedBar.barlineleft === 5) {
      clonedBar.barlineleft = 0;
    }
    if (
      typeof origMb?.repeatcount === 'number' &&
      origMb.repeatcount > 0 &&
      clonedBar.barlineright === 6 &&
      uIdx < unrolledIndices.length - 1
    ) {
      clonedBar.barlineright = 0;
    }

    // Resolve single-bar simile marks across non-adjacent jump boundaries
    if (
      clonedBar.similemark === 1 &&
      (uIdx === 0 || unrolledIndices[uIdx - 1] !== origIdx - 1) &&
      origIdx > 0 &&
      origBars[origIdx - 1]
    ) {
      clonedBar.voices = deepClone(origBars[origIdx - 1].voices);
      clonedBar.similemark = 0;
    }

    // Sanitize sustain pedal Hold markers after repeat jumps
    if (Array.isArray(clonedBar.sustainpedals)) {
      const cleanedPedals: JsonRecord[] = [];
      for (const marker of clonedBar.sustainpedals as JsonRecord[]) {
        const pType = marker.pedaltype;
        if (pType === 1 && !pedalDown) continue;
        cleanedPedals.push(marker);
        if (pType === 0 || pType === 1) pedalDown = true;
        else if (pType === 2) pedalDown = false;
      }
      clonedBar.sustainpedals = cleanedPedals;
    }

    const voices = Array.isArray(clonedBar.voices) ? (clonedBar.voices as JsonRecord[]) : [];
    for (const voice of voices) {
      const beats = Array.isArray(voice.beats) ? (voice.beats as JsonRecord[]) : [];
      for (const beat of beats) {
        beat.id = idCounters.beat++;
        const notes = Array.isArray(beat.notes) ? (beat.notes as JsonRecord[]) : [];
        for (const note of notes) {
          const origId = typeof note.id === 'number' ? note.id : -1;
          const newId = idCounters.note++;
          note.id = newId;

          const origLinks: Record<string, number | undefined> = {};
          for (const pair of NOTE_LINK_PAIRS) {
            if (typeof note[pair.originField] === 'number') {
              origLinks[pair.originField] = note[pair.originField] as number;
              delete note[pair.originField];
            }
            if (typeof note[pair.destField] === 'number') {
              origLinks[pair.destField] = note[pair.destField] as number;
              delete note[pair.destField];
            }
          }

          const ref: UnrolledNoteRef = { note, uIdx, origIdx, origId, newId, origLinks };
          noteRefs.push(ref);
          if (origId >= 0) {
            let bucket = noteRefsByOrigId.get(origId);
            if (!bucket) {
              bucket = [];
              noteRefsByOrigId.set(origId, bucket);
            }
            bucket.push(ref);
          }
        }
      }
    }

    newBars.push(clonedBar);
  }

  // Re-establish valid note-to-note links (ties, slurs, hammer-pulls, slides) across unrolled bars
  for (const pair of NOTE_LINK_PAIRS) {
    const matchedOrigins = new Set<UnrolledNoteRef>();
    const matchedDests = new Set<UnrolledNoteRef>();

    for (const originRef of noteRefs) {
      const targetOrigId = originRef.origLinks[pair.destField];
      if (targetOrigId === undefined) continue;

      const candidates = noteRefsByOrigId.get(targetOrigId);
      if (!candidates) continue;

      const targetOrigBar = origBarByNoteId.get(targetOrigId) ?? originRef.origIdx;
      let chosen: UnrolledNoteRef | null = null;
      for (const cand of candidates) {
        if (cand === originRef || matchedDests.has(cand)) continue;
        if (cand.origLinks[pair.originField] !== originRef.origId) continue;
        if (
          canLinkSpanUnrolledBars(
            unrolledIndices,
            originRef.uIdx,
            cand.uIdx,
            originRef.origIdx,
            targetOrigBar,
          )
        ) {
          chosen = cand;
          break;
        }
      }

      if (chosen) {
        originRef.note[pair.destField] = chosen.newId;
        chosen.note[pair.originField] = originRef.newId;
        matchedOrigins.add(originRef);
        matchedDests.add(chosen);
      }
    }

    // Heal any dangling link flags whose partner didn't survive a repeat jump
    for (const ref of noteRefs) {
      if (ref.origLinks[pair.destField] !== undefined && !matchedOrigins.has(ref)) {
        if ('onUnmatchedOrigin' in pair) pair.onUnmatchedOrigin(ref.note);
      }
      if (ref.origLinks[pair.originField] !== undefined && !matchedDests.has(ref)) {
        if ('onUnmatchedDest' in pair) pair.onUnmatchedDest(ref.note);
      }
    }
  }

  return newBars;
}

function unrollRawScore(
  raw: JsonRecord,
  unrolledIndices: number[],
  initialScoreTempo: number,
): void {
  const origMasterBars = Array.isArray(raw.masterbars) ? (raw.masterbars as JsonRecord[]) : [];
  if (origMasterBars.length === 0 || unrolledIndices.length === 0) return;

  // Compute effective tempo at the start of each original bar
  const origTempoAtStart: number[] = [];
  let runningOrigTempo = initialScoreTempo > 0 ? initialScoreTempo : 120;
  for (let i = 0; i < origMasterBars.length; i++) {
    const mb = origMasterBars[i];
    const automations = Array.isArray(mb.tempoautomations)
      ? (mb.tempoautomations as JsonRecord[])
      : [];
    const startAuto = automations.find((a) => (a.ratioposition as number) === 0);
    if (startAuto && typeof startAuto.value === 'number' && startAuto.value > 0) {
      runningOrigTempo = startAuto.value;
    }
    origTempoAtStart.push(runningOrigTempo);
    for (const a of automations) {
      if (typeof a.value === 'number' && a.value > 0) {
        runningOrigTempo = a.value;
      }
    }
  }

  // Rebuild linear masterBars
  const newMasterBars: JsonRecord[] = [];
  let currentUnrolledTempo = initialScoreTempo > 0 ? initialScoreTempo : 120;

  for (let uIdx = 0; uIdx < unrolledIndices.length; uIdx++) {
    const origIdx = unrolledIndices[uIdx];
    const prevOrigIdx = uIdx > 0 ? unrolledIndices[uIdx - 1] : -1;
    const clonedMb = deepClone(origMasterBars[origIdx]);

    clonedMb.isrepeatstart = false;
    clonedMb.repeatcount = 0;
    clonedMb.alternateendings = 0;
    clonedMb.start = 0;
    delete clonedMb.directions;
    delete clonedMb.syncpoints;
    delete clonedMb.custombarnumber;
    delete clonedMb.custombarnumbertext;

    const automations = Array.isArray(clonedMb.tempoautomations)
      ? (clonedMb.tempoautomations as JsonRecord[])
      : [];
    const hasZeroTempo = automations.some((a) => (a.ratioposition as number) === 0);
    const jumped = uIdx > 0 && origIdx !== prevOrigIdx + 1;
    const expectedStartTempo = origTempoAtStart[origIdx] ?? currentUnrolledTempo;

    if (!hasZeroTempo && jumped && expectedStartTempo !== currentUnrolledTempo) {
      automations.unshift({
        islinear: false,
        type: alphaTab.model.AutomationType.Tempo,
        value: expectedStartTempo,
        ratioposition: 0,
        text: '',
        isvisible: true,
      });
      clonedMb.tempoautomations = automations;
    }

    for (const a of automations) {
      if (typeof a.value === 'number' && a.value > 0) {
        currentUnrolledTempo = a.value;
      }
    }

    newMasterBars.push(clonedMb);
  }

  raw.masterbars = newMasterBars;

  // Clear fixed system layouts since bar count changed
  if (Array.isArray(raw.systemslayout)) raw.systemslayout = [];

  // Rebuild bars for every track/staff with fresh IDs and healed note links
  const idCounters = { bar: 1, beat: 1, note: 1 };
  const tracks = Array.isArray(raw.tracks) ? (raw.tracks as JsonRecord[]) : [];
  for (const track of tracks) {
    if (Array.isArray(track.systemslayout)) track.systemslayout = [];
    const staves = Array.isArray(track.staves) ? (track.staves as JsonRecord[]) : [];
    for (const staff of staves) {
      const origBars = Array.isArray(staff.bars) ? (staff.bars as JsonRecord[]) : [];
      staff.bars = unrollStaffBars(origBars, origMasterBars, unrolledIndices, idCounters);
    }
  }
}

function sanitizeScoreStrings(score: alphaTab.model.Score, fallbackTitle: string): void {
  score.title = normalizeText(score.title) || fallbackTitle;
  score.subTitle = normalizeText(score.subTitle);
  score.artist = normalizeText(score.artist);
  score.album = normalizeText(score.album);
  score.words = normalizeText(score.words);
  score.music = normalizeText(score.music);
  score.copyright = normalizeText(score.copyright);
  score.notices = normalizeText(score.notices);
  score.instructions = normalizeText(score.instructions);
  score.tab = normalizeText(score.tab);

  for (const mb of score.masterBars) {
    if (mb.section) {
      mb.section.marker = normalizeText(mb.section.marker);
      mb.section.text = normalizeText(mb.section.text);
    }
  }

  for (const track of score.tracks) {
    track.name = normalizeText(track.name);
    track.shortName = normalizeText(track.shortName);
  }
}

// ---------------------------------------------------------------------------
// alphaTex post-processing, enharmonic respelling & per-bar formatting
// ---------------------------------------------------------------------------

function countBraceDelta(line: string): number {
  let delta = 0;
  let quote: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === '\\') {
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '{') {
      delta += 1;
    } else if (ch === '}') {
      delta -= 1;
    }
  }
  return delta;
}

function findMatchingBraceEnd(text: string, openIdx: number): number {
  let depth = 0;
  let quote: string | null = null;
  for (let i = openIdx; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\') i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return text.length - 1;
}

function respellBeatLineToSharps(line: string): string {
  let out = '';
  let i = 0;

  while (i < line.length) {
    const ch = line[i];

    // Copy quoted strings verbatim
    if (ch === '"' || ch === "'") {
      const start = i;
      i += 1;
      while (i < line.length) {
        if (line[i] === '\\') {
          i += 2;
        } else if (line[i] === ch) {
          i += 1;
          break;
        } else {
          i += 1;
        }
      }
      out += line.slice(start, i);
      continue;
    }

    // Copy effect blocks `{ ... }` verbatim
    if (ch === '{') {
      const end = findMatchingBraceEnd(line, i);
      out += line.slice(i, end + 1);
      i = end + 1;
      continue;
    }

    // Match standalone piano flat pitch token: Db4, Eb5, Gb3, Ab2, Bb-1
    const prev = i > 0 ? line[i - 1] : '';
    if (!/[A-Za-z0-9_.]/.test(prev)) {
      const m = line.slice(i).match(/^(Db|Eb|Gb|Ab|Bb)(-?\d+)(?![A-Za-z0-9_#b])/);
      if (m) {
        const end = i + m[0].length;
        // Respect explicit `{acc forceFlat}` / `{acc forceDoubleFlat}` on this note
        let look = end;
        while (look < line.length && line[look] === ' ') look += 1;
        let forcedFlat = false;
        if (line[look] === '{') {
          const braceEnd = findMatchingBraceEnd(line, look);
          const effectContent = line.slice(look + 1, braceEnd);
          forcedFlat = /\bacc\s+(?:force(?:Double)?Flat|bb?)(?:\s|$)/i.test(effectContent);
        }
        out += forcedFlat ? m[0] : `${FLAT_TO_SHARP[m[1]]}${m[2]}`;
        i = end;
        continue;
      }
    }

    out += ch;
    i += 1;
  }

  return out;
}

function cleanAndFormatAlphaTex(rawTex: string, respellByKeySignature: boolean): string {
  const rawLines = rawTex.replace(/\r\n?/g, '\n').split('\n');
  const outLines: string[] = [];

  let seenTrack = false;
  let inVoice = false;
  let isPercussionTrack = false;
  let isPianoStaff = true;
  let currentKeyIsSharp = false;
  let currentOttava = 'regular';
  let currentSimile = 'none';
  let pendingBeats: string[] = [];

  const contentIndent = (): string => {
    if (!seenTrack) return '';
    return inVoice ? '      ' : '    ';
  };

  const flushBeats = (withPipe: boolean): void => {
    const indent = contentIndent();
    if (pendingBeats.length > 0) {
      outLines.push(`${indent}${pendingBeats.join(' ')}${withPipe ? ' |' : ''}`);
      pendingBeats = [];
    } else if (withPipe) {
      outLines.push(`${indent}|`);
    }
  };

  for (let i = 0; i < rawLines.length; i++) {
    const trimmed = rawLines[i].trim();
    if (!trimmed) continue;

    if (trimmed.startsWith('//')) {
      if (BOILERPLATE_COMMENT_RE.test(trimmed)) continue;
      outLines.push(`${contentIndent()}${trimmed}`);
      continue;
    }

    if (trimmed === '|') {
      flushBeats(true);
      continue;
    }

    // Metadata tag (possibly spanning multiple lines with `{ ... }`)
    if (trimmed.startsWith('\\')) {
      let fullLine = trimmed;
      let braceBalance = countBraceDelta(fullLine);
      if (braceBalance > 0) {
        const parts: string[] = [fullLine];
        while (braceBalance > 0 && i + 1 < rawLines.length) {
          i += 1;
          const nextTrimmed = rawLines[i].trim();
          if (!nextTrimmed || BOILERPLATE_COMMENT_RE.test(nextTrimmed)) continue;
          braceBalance += countBraceDelta(nextTrimmed);
          parts.push(nextTrimmed);
        }
        fullLine = parts.join(' ').replace(/\{\s+/g, '{ ').replace(/\s+\}/g, ' }');
      }

      const tagMatch = fullLine.match(/^\\([A-Za-z][A-Za-z0-9]*)\b(.*)$/);
      const tag = tagMatch?.[1]?.toLowerCase() ?? '';
      const rest = tagMatch?.[2]?.trim() ?? '';

      if (tag === 'hidedynamics') {
        continue;
      }

      if (tag === 'ottava') {
        const val = rest.toLowerCase();
        if (val === currentOttava) continue;
        currentOttava = val;
        flushBeats(false);
        outLines.push(`${contentIndent()}${fullLine}`);
        continue;
      }

      if (tag === 'simile') {
        const val = rest.toLowerCase();
        if (val === currentSimile) continue;
        currentSimile = val;
        flushBeats(false);
        outLines.push(`${contentIndent()}${fullLine}`);
        continue;
      }

      if (tag === 'track') {
        flushBeats(false);
        seenTrack = true;
        inVoice = false;
        isPercussionTrack = /\binstrument\s+percussion\b/i.test(fullLine);
        isPianoStaff = !isPercussionTrack;
        currentKeyIsSharp = false;
        currentOttava = 'regular';
        currentSimile = 'none';
        if (outLines.length > 0 && outLines[outLines.length - 1] !== '') {
          outLines.push('');
        }
        outLines.push(fullLine);
        continue;
      }

      if (tag === 'staff') {
        flushBeats(false);
        inVoice = false;
        isPianoStaff = !isPercussionTrack && !/\btabs\b/i.test(fullLine);
        currentKeyIsSharp = false;
        currentOttava = 'regular';
        currentSimile = 'none';
        const prevLine = outLines.length > 0 ? outLines[outLines.length - 1] : '';
        if (prevLine !== '' && !prevLine.startsWith('\\track')) {
          outLines.push('');
        }
        outLines.push(`  ${fullLine}`);
        continue;
      }

      if (tag === 'voice') {
        flushBeats(false);
        inVoice = true;
        currentKeyIsSharp = false;
        currentOttava = 'regular';
        currentSimile = 'none';
        outLines.push(`    \\voice`);
        continue;
      }

      if (tag === 'tuning') {
        if (rest.toLowerCase() !== 'piano') {
          isPianoStaff = false;
        }
      } else if (tag === 'articulation') {
        isPianoStaff = false;
      } else if (tag === 'ks') {
        const keyToken = rest.split(/\s+/)[0]?.toLowerCase() ?? '';
        currentKeyIsSharp = SHARP_KEY_SIGNATURES.has(keyToken);
      }

      flushBeats(false);
      outLines.push(`${contentIndent()}${fullLine}`);
      continue;
    }

    // Beat line
    const beatText =
      respellByKeySignature && isPianoStaff && currentKeyIsSharp
        ? respellBeatLineToSharps(trimmed)
        : trimmed;
    pendingBeats.push(beatText);
  }

  flushBeats(false);
  return `${outLines.join('\n').trim()}\n`;
}

// ---------------------------------------------------------------------------
// Public conversion entrypoint
// ---------------------------------------------------------------------------

export function convertExternalScoreToCandidate(
  inspected: InspectedExternalScore,
  options?: ExternalConvertOptions,
): ExternalConvertResult {
  const validTrackCount = inspected.tracks.length;
  const rawSelection =
    options?.selectedTrackIndices && options.selectedTrackIndices.length > 0
      ? options.selectedTrackIndices
      : inspected.recommendedTrackIndices;

  const selectedTrackIndices = Array.from(
    new Set(rawSelection.filter((i) => Number.isInteger(i) && i >= 0 && i < validTrackCount)),
  ).sort((a, b) => a - b);

  if (selectedTrackIndices.length === 0 && validTrackCount > 0) {
    selectedTrackIndices.push(0);
  }

  const shouldUnroll = options?.unrollRepeats ?? inspected.hasRepeats;
  const respellByKeySignature = options?.respellByKeySignature ?? true;

  if (inspected.format === 'musescore' && inspected.msczIr) {
    const emitted = emitMsczToAlphaTex(inspected.msczIr, {
      selectedTrackIndices,
      unrollRepeats: shouldUnroll,
    });
    const alphaTex = emitted.alphaTex.trimEnd();
    const parsed = parseAlphaTexWithSync(alphaTex);
    const diagnosticErrorCount = parsed.diagnostics.filter((d) => d.severity === 'error').length;
    const warnings = [...emitted.warnings];
    if (diagnosticErrorCount > 0) {
      warnings.push(`转换后的 alphaTex 检测到 ${diagnosticErrorCount} 处诊断错误，可在编辑器中检查微调`);
    }
    return {
      candidate: {
        title: inspected.msczIr.title || inspected.title,
        alphaTex,
        notesMarkdown: '',
        sourceFileName: inspected.fileName,
      },
      warnings,
      stats: {
        trackCount: parsed.score?.tracks.length ?? emitted.stats.trackCount,
        barCount: parsed.score?.masterBars.length ?? emitted.stats.barCount,
        originalBarCount: emitted.stats.originalBarCount,
        unrolledRepeats: emitted.stats.unrolledRepeats,
        noteCount: parsed.syncIndex?.notesByOffset.length ?? emitted.stats.noteCount,
        pedalCount: parsed.score ? countScorePedals(parsed.score) : emitted.stats.pedalCount,
        diagnosticErrorCount,
      },
    };
  }

  if (!inspected.score) {
    throw new Error('缺少已解析的曲谱数据，无法转换。');
  }

  // Deep-clone score via official JSON serialization so `inspected.score` stays immutable
  const raw = JSON.parse(alphaTab.model.JsonConverter.scoreToJson(inspected.score)) as JsonRecord;
  const normalizeToPitched = new Set<number>();
  for (const summary of inspected.tracks) {
    const origTrack = inspected.score.tracks[summary.index];
    if (origTrack && shouldNormalizeTrackToPitchedStaves(origTrack, summary.instrumentFamily)) {
      normalizeToPitched.add(summary.index);
    }
  }
  filterRawTracks(raw, selectedTrackIndices, normalizeToPitched);

  if (!raw.stylesheet || typeof raw.stylesheet !== 'object') {
    raw.stylesheet = {};
  }
  (raw.stylesheet as JsonRecord).hidedynamics = false;

  let didUnrollRepeats = false;
  let truncatedByCap = false;
  if (shouldUnroll && inspected.hasRepeats) {
    inspected.score.rebuildRepeatGroups();
    const unrolled = computeUnrolledBarIndices(inspected.score, MAX_UNROLLED_BARS);
    if (unrolled.indices.length > 0) {
      unrollRawScore(raw, unrolled.indices, inspected.score.tempo);
      didUnrollRepeats = true;
      truncatedByCap = unrolled.truncated;
    }
  }

  const settings = new alphaTab.Settings();
  const cloned = alphaTab.model.JsonConverter.jsObjectToScore(raw, settings);
  cloned.stylesheet.hideDynamics = false;
  sanitizeScoreStrings(cloned, inspected.title);
  cloned.rebuildRepeatGroups();

  const exportSettings = new alphaTab.Settings();
  exportSettings.exporter.comments = false;
  exportSettings.exporter.indent = 2;
  const exporter = new alphaTab.exporter.AlphaTexExporter();
  const rawAlphaTex = exporter.exportToString(cloned, exportSettings);

  const alphaTex = cleanAndFormatAlphaTex(rawAlphaTex, respellByKeySignature).trimEnd();
  const parsed = parseAlphaTexWithSync(alphaTex);
  const diagnosticErrorCount = parsed.diagnostics.filter((d) => d.severity === 'error').length;

  const finalScore = parsed.score ?? cloned;
  const trackCount = finalScore.tracks.length;
  const barCount = finalScore.masterBars.length;
  const originalBarCount = inspected.barCount;
  const noteCount = parsed.syncIndex
    ? parsed.syncIndex.notesByOffset.length
    : countScoreNotes(finalScore);
  const pedalCount = countScorePedals(finalScore);

  const warnings: string[] = [];
  if (didUnrollRepeats) {
    if (truncatedByCap) {
      warnings.push(
        `反复记号展开超过上限（${MAX_UNROLLED_BARS} 小节），已自动截断以防止异常循环`,
      );
    } else if (barCount !== originalBarCount) {
      warnings.push(
        `已将反复记号展开为线性小节（${originalBarCount} → ${barCount} 小节），确保等待模式与伴奏同步`,
      );
    } else {
      warnings.push('已清理反复记号为线性小节，确保等待模式与伴奏同步');
    }
  } else if (inspected.hasRepeats) {
    warnings.push('曲谱包含反复或跳房子记号且未展开，等待模式将按谱面顺序线性推进');
  }

  const selectedSet = new Set(selectedTrackIndices);
  const selectedMelodicChannels = inspected.tracks
    .filter((t) => selectedSet.has(t.index))
    .reduce((sum, t) => sum + (t.isPercussion ? 0 : t.estimatedChannels), 0);
  if (selectedMelodicChannels > MAX_MELODIC_CHANNELS) {
    warnings.push(
      `已选声部预计占用 ${selectedMelodicChannels} 个旋律 MIDI 通道（超过 ${MAX_MELODIC_CHANNELS} 通道上限），外接 MIDI 输出可能串音，建议减少声部`,
    );
  }

  const skippedEmptyCount = inspected.tracks.filter(
    (t) => t.noteCount === 0 && !selectedSet.has(t.index),
  ).length;
  if (skippedEmptyCount > 0) {
    warnings.push(`已跳过 ${skippedEmptyCount} 个无音符的空声部`);
  }

  if (scoreHasGraceNotes(finalScore)) {
    warnings.push('曲谱包含装饰音（倚音），等待模式将自动跳过倚音、仅判定主音');
  }

  if (diagnosticErrorCount > 0) {
    warnings.push(`转换后的 alphaTex 检测到 ${diagnosticErrorCount} 处诊断错误，可在编辑器中检查微调`);
  }

  const candidate: ParsedImportCandidate = {
    title: cloned.title || inspected.title,
    alphaTex,
    notesMarkdown: '',
    sourceFileName: inspected.fileName,
  };

  return {
    candidate,
    warnings,
    stats: {
      trackCount,
      barCount,
      originalBarCount,
      unrolledRepeats: didUnrollRepeats,
      noteCount,
      pedalCount,
      diagnosticErrorCount,
    },
  };
}
