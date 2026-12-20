import { classifyInstrumentFamily } from '../alphatexSync';
import {
  ZERO,
  addFrac,
  cmpFrac,
  decomposeDuration,
  divFrac,
  durationTypeToDenom,
  durationTypeToFrac,
  eqFrac,
  frac,
  mulFrac,
  parseFraction,
  subFrac,
  toNumber,
} from './fraction';
import {
  computeTrillTargetMidi,
  midiToDrumArticulation,
  normalizeDynamic,
  normalizeMuseScoreClef,
  pitchAndTpcToAlphaTex,
  resolveTabStringAndFret,
} from './pitch';
import type {
  MsczArpeggioKind,
  MsczBeatIR,
  MsczClef,
  MsczFermataKind,
  MsczGraceKind,
  MsczHairpinKind,
  MsczJumpKind,
  MsczMasterBarIR,
  MsczNoteIR,
  MsczOrnamentKind,
  MsczOttavaKind,
  MsczPartIR,
  MsczScoreIR,
  MsczStaffIR,
  MsczStaffKind,
  MsczStaffMeasureIR,
  MsczVoiceIR,
  Rational,
} from './types';
import {
  type XmlNode,
  childFloat,
  childInt,
  childText,
  childrenByTag,
  firstChild,
  fullText,
  parseXml,
} from './xml';

const SKIP_TAGS = new Set([
  'Style',
  'Excerpts',
  'eid',
  'LayoutBreak',
  'PageList',
  'SystemDivider',
  'ScoreLayout',
]);

const TPC_NAMES = [
  'Fbb', 'Cbb', 'Gbb', 'Dbb', 'Abb', 'Ebb', 'Bbb', // -1..5
  'Fb',  'Cb',  'Gb',  'Db',  'Ab',  'Eb',  'Bb',  // 6..12
  'F',   'C',   'G',   'D',   'A',   'E',   'B',   // 13..19
  'F#',  'C#',  'G#',  'D#',  'A#',  'E#',  'B#',  // 20..26
  'F##', 'C##', 'G##', 'D##', 'A##', 'E##', 'B##', // 27..33
];

const DEFAULT_GUITAR_TUNING = [64, 59, 55, 50, 45, 40];
const DEFAULT_BASS_TUNING = [43, 38, 33, 28];

interface RawStaffDef {
  id: number;
  kind: MsczStaffKind;
  defaultClef: MsczClef;
  linkedTo?: number;
  hasLinkedTag: boolean;
  capo?: number;
  lines?: number;
}

interface RawPartDef {
  index: number;
  name: string;
  shortName: string;
  program: number;
  isPercussion: boolean;
  isTransposing: boolean;
  tuningHighToLow?: number[];
  capo?: number;
  staves: RawStaffDef[];
}

interface ResolvedStaffPlan {
  sourceStaffId: number;
  linkedPitchedStaffId?: number;
  kind: MsczStaffKind;
  showStandardNotation: boolean;
  showTablature: boolean;
  defaultClef: MsczClef;
  tuningHighToLow?: number[];
  capo?: number;
}

interface ResolvedPartPlan {
  def: RawPartDef;
  staves: ResolvedStaffPlan[];
}

interface Timeline {
  masterBars: MsczMasterBarIR[];
  barStarts: Rational[];
  barLens: Rational[];
  hasExplicitLen: boolean[];
  initialTempoBpm: number;
  hasRepeats: boolean;
}

interface TupletRatio {
  actual: number;
  normal: number;
}

interface PendingBeatMarkings {
  dynamic?: string;
  chordName?: string;
  text?: string;
  fermata?: MsczFermataKind;
}

interface CollectedSpanner {
  kind: 'Pedal' | 'Ottava' | 'HairPin' | 'PalmMute' | 'Slur' | 'HammerOnPullOff';
  startBar: number;
  startOffset: Rational;
  startTick: Rational;
  endBar: number;
  endOffset: Rational;
  endTick: Rational;
  voiceIndex: number;
  destVoiceIndex: number;
  crossStaff: boolean;
  ottavaKind?: MsczOttavaKind;
  hairpinKind?: MsczHairpinKind;
}

interface PendingStaffMove {
  partIndex: number;
  srcStaffIndex: number;
  barIndex: number;
  voiceIndex: number;
  beat: MsczBeatIR;
  staffMove: number;
}

interface WarningCollector {
  list: string[];
  counts: Map<string, number>;
  warn(category: string, message: string): void;
}

function createWarningCollector(): WarningCollector {
  const list: string[] = [];
  const counts = new Map<string, number>();
  return {
    list,
    counts,
    warn(category: string, message: string) {
      if (list.length >= 24) return;
      const prev = counts.get(category) ?? 0;
      if (prev >= 3) return;
      counts.set(category, prev + 1);
      list.push(message);
    },
  };
}

function gcd(a: number, b: number): number {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y !== 0) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x || 1;
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function collectDescendantTagTexts(node: XmlNode, tag: string, out: string[]): void {
  for (const child of node.children) {
    if (child.tag === tag) {
      const t = fullText(child);
      if (t) out.push(t);
    } else if (child.children.length > 0) {
      collectDescendantTagTexts(child, tag, out);
    }
  }
}

/** Extract clean readable text from an XML node while removing SMuFL <sym> glyphs and inline HTML tags. */
function cleanTextNode(node: XmlNode | undefined): string {
  if (!node) return '';
  let text = fullText(node);
  const syms: string[] = [];
  collectDescendantTagTexts(node, 'sym', syms);
  for (const sym of syms) {
    text = text.replace(sym, '');
  }
  // Also strip entity-decoded inline rich text tags (e.g. &lt;sym&gt;...&lt;/sym&gt;, &lt;b&gt;...&lt;/b&gt;)
  text = text.replace(/<sym>[\s\S]*?<\/sym>/gi, '').replace(/<[^>]+>/g, '');
  return text.replace(/\s+/g, ' ').trim();
}

function cleanTempoText(node: XmlNode | undefined): string | undefined {
  const raw = cleanTextNode(node);
  if (!raw) return undefined;
  // Strip pure metronome suffix like "= 120" or "( = 120 )" left after removing <sym>
  const stripped = raw
    .replace(/\(\s*=\s*\d+(?:\.\d+)?\s*\)/g, '')
    .replace(/=\s*\d+(?:\.\d+)?/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return stripped || undefined;
}

function tpcToName(tpc: number): string | undefined {
  const idx = tpc + 1;
  return idx >= 0 && idx < TPC_NAMES.length ? TPC_NAMES[idx] : undefined;
}

function resolveDurationFrac(durationType: string, dots: number, fallback: Rational): Rational {
  return durationTypeToFrac(durationType, dots) ?? fallback;
}

function resolveDurationDenom(durationType: string): number {
  return durationTypeToDenom(durationType) ?? 4;
}

function computeCombinedTuplet(stack: readonly TupletRatio[]): TupletRatio | undefined {
  if (stack.length === 0) return undefined;
  let actual = 1;
  let normal = 1;
  for (const item of stack) {
    actual *= item.actual;
    normal *= item.normal;
  }
  const d = gcd(actual, normal);
  actual /= d;
  normal /= d;
  if (actual === normal || actual <= 0 || normal <= 0) return undefined;
  return { actual, normal };
}

function buildRestBeatsForDuration(
  startOffset: Rational,
  duration: Rational,
  tuplet?: TupletRatio,
): MsczBeatIR[] {
  if (cmpFrac(duration, ZERO) <= 0) return [];
  const beats: MsczBeatIR[] = [];
  let offset = startOffset;

  // If a tuplet is specified and the gap isn't a clean power-of-2 fraction, scale by actual/normal
  const effectiveScale = tuplet ? frac(tuplet.normal, tuplet.actual) : undefined;
  const writtenGap = tuplet ? mulFrac(duration, frac(tuplet.actual, tuplet.normal)) : duration;
  const pieces = decomposeDuration(writtenGap);

  for (const piece of pieces) {
    const pieceDur = effectiveScale ? mulFrac(piece.duration, effectiveScale) : piece.duration;
    beats.push({
      offset,
      durationDenom: piece.durationDenom,
      dots: piece.dots,
      soundingDuration: pieceDur,
      tuplet: tuplet ? { ...tuplet } : undefined,
      isRest: true,
      notes: [],
    });
    offset = addFrac(offset, pieceDur);
  }
  return beats;
}

function isPowerOfTwoFraction(r: Rational): boolean {
  if (r.num <= 0 || r.den <= 0) return false;
  return (r.den & (r.den - 1)) === 0;
}

function isGraceChord(chord: XmlNode): MsczGraceKind | undefined {
  if (firstChild(chord, 'acciaccatura')) return 'acciaccatura';
  if (
    firstChild(chord, 'appoggiatura') ||
    firstChild(chord, 'grace4') ||
    firstChild(chord, 'grace8') ||
    firstChild(chord, 'grace16') ||
    firstChild(chord, 'grace32') ||
    firstChild(chord, 'grace8after') ||
    firstChild(chord, 'grace16after') ||
    firstChild(chord, 'grace32after')
  ) {
    return 'appoggiatura';
  }
  return undefined;
}

function parseFermata(node: XmlNode): MsczFermataKind {
  const sub = (childText(node, 'subtype') ?? '').toLowerCase();
  if (sub.includes('short')) return 'short';
  if (sub.includes('long')) return 'long';
  return 'medium';
}

function parseArpeggio(node: XmlNode): MsczArpeggioKind | undefined {
  const sub = (childText(node, 'subtype') ?? '0').trim();
  if (sub === '2' || sub === '5') return 'down';
  if (sub === '3') return undefined; // bracket arpeggio
  return 'up';
}

function parseTremoloMarks(node: XmlNode): 1 | 2 | 3 | undefined {
  const sub = (childText(node, 'subtype') ?? '').toLowerCase();
  if (sub === 'r8' || sub === 'c8') return 1;
  if (sub === 'r16' || sub === 'c16') return 2;
  if (sub === 'r32' || sub === 'r64' || sub === 'c32' || sub === 'c64') return 3;
  return undefined;
}

function parseOttavaKind(node: XmlNode): MsczOttavaKind | undefined {
  const sub = (childText(node, 'subtype') ?? '').trim().toLowerCase();
  if (sub === '8va') return '8va';
  if (sub === '8vb') return '8vb';
  if (sub === '15ma' || sub === '22ma') return '15ma';
  if (sub === '15mb' || sub === '22mb') return '15mb';
  return undefined;
}

function parseHairpinKind(node: XmlNode): MsczHairpinKind {
  const sub = childInt(node, 'subtype') ?? 0;
  return sub === 1 || sub === 3 ? 'decrescendo' : 'crescendo';
}

function parseHarmony(node: XmlNode): string | undefined {
  const rootTpc = childInt(node, 'root');
  const rawName = (childText(node, 'name') ?? '').trim();
  const baseTpc = childInt(node, 'base');
  const rootName = rootTpc !== undefined ? tpcToName(rootTpc) : undefined;
  if (!rootName) return rawName || undefined;
  const baseName = baseTpc !== undefined ? tpcToName(baseTpc) : undefined;
  return `${rootName}${rawName}${baseName ? `/${baseName}` : ''}`;
}

function parseMarkerJump(node: XmlNode): MsczJumpKind | undefined {
  const label = (childText(node, 'label') ?? '').trim().toLowerCase();
  const style = (childText(node, 'style') ?? '').trim().toLowerCase();
  const text = cleanTextNode(firstChild(node, 'text')).toLowerCase();

  if (label === 'segno' || label === 'varsegno') return 'segno';
  if (label === 'fine') return 'fine';
  if (label === 'codab' || label === 'varcoda') return 'coda';
  if (label === 'coda') {
    // MuseScore uses label="coda" + style="repeat_right" for "To Coda"
    if (style === 'repeat_right' || /to\s*coda/.test(text)) return 'dacoda';
    return 'coda';
  }
  if (/to\s*coda/.test(text)) return 'dacoda';
  if (text === 'fine') return 'fine';
  return undefined;
}

function parseJumpElement(node: XmlNode): MsczJumpKind | undefined {
  const jumpTo = (childText(node, 'jumpTo') ?? '').trim().toLowerCase();
  const playUntil = (childText(node, 'playUntil') ?? '').trim().toLowerCase();
  const continueAt = (childText(node, 'continueAt') ?? '').trim().toLowerCase();
  const text = cleanTextNode(firstChild(node, 'text')).toLowerCase();

  const isDaCapo = jumpTo === 'start' || /\bd\.?\s*c\.?\b|da\s+capo/.test(text);
  const isDalSegno = jumpTo.includes('segno') || /\bd\.?\s*s\.?\b|dal\s+segno/.test(text);

  if (isDaCapo) {
    if (playUntil === 'fine' || /al\s+fine/.test(text)) return 'dacapoalfine';
    if (continueAt || playUntil === 'coda' || /al\s+coda/.test(text)) return 'dacapoalcoda';
    return 'dacapo';
  }
  if (isDalSegno) {
    if (playUntil === 'fine' || /al\s+fine/.test(text)) return 'dalsegnoalfine';
    if (continueAt || playUntil === 'coda' || /al\s+coda/.test(text)) return 'dalsegnoalcoda';
    return 'dalsegno';
  }
  if (jumpTo.includes('coda') || /da\s*coda|to\s*coda/.test(text)) {
    return 'dacoda';
  }
  return undefined;
}

function applyArticulationOrOrnament(
  subtypeRaw: string,
  target: {
    staccato?: boolean;
    tenuto?: boolean;
    accent?: boolean;
    heavyAccent?: boolean;
    ornament?: MsczOrnamentKind;
  },
): void {
  const sub = subtypeRaw.toLowerCase();
  if (!sub) return;
  if (sub.includes('staccato') || sub.includes('staccatissimo')) {
    target.staccato = true;
  }
  if (sub.includes('tenuto')) {
    target.tenuto = true;
  }
  if (sub.includes('marcato')) {
    target.heavyAccent = true;
  } else if (sub.includes('accent') || sub.includes('sforzato')) {
    target.accent = true;
  }

  if (sub.includes('shorttrill') || sub.includes('prall') || sub.includes('uppermordent')) {
    target.ornament = 'umordent';
  } else if (sub.includes('mordent')) {
    target.ornament = 'lmordent';
  } else if (sub.includes('trill')) {
    target.ornament = 'trill';
  } else if (sub.includes('turninverted') || sub.includes('turnslash') || sub.includes('invertedturn')) {
    target.ornament = 'iturn';
  } else if (sub.includes('turn')) {
    target.ornament = 'turn';
  }
}

/** Resolve a MuseScore relative <location> from (startBar, startOffset) into exact rational timeline coords. */
function resolveLocation(
  startBar: number,
  startOffset: Rational,
  locNode: XmlNode | undefined,
  barStarts: readonly Rational[],
  barLens: readonly Rational[],
): {
  barIndex: number;
  offset: Rational;
  tick: Rational;
  deltaVoices: number;
  deltaStaves: number;
} {
  const measureCount = barLens.length;
  const totalScoreLen = barStarts[measureCount] ?? ZERO;
  if (!locNode) {
    const tick = addFrac(barStarts[Math.min(startBar, measureCount)] ?? ZERO, startOffset);
    return { barIndex: startBar, offset: startOffset, tick, deltaVoices: 0, deltaStaves: 0 };
  }

  const deltaMeasures = childInt(locNode, 'measures') ?? 0;
  const deltaVoices = childInt(locNode, 'voices') ?? 0;
  const deltaStaves = childInt(locNode, 'staves') ?? 0;
  const fracStr = childText(locNode, 'fractions');
  const deltaFrac = fracStr ? (parseFraction(fracStr) ?? ZERO) : ZERO;

  const targetBarRaw = startBar + deltaMeasures;
  const clampedBaseBar = clamp(targetBarRaw, 0, measureCount);
  const rawOffset = addFrac(startOffset, deltaFrac);
  let tick = addFrac(barStarts[clampedBaseBar] ?? totalScoreLen, rawOffset);

  if (cmpFrac(tick, ZERO) < 0) tick = ZERO;
  if (cmpFrac(tick, totalScoreLen) > 0) tick = totalScoreLen;

  const { barIndex, offset } = tickToBarOffset(tick, barStarts);
  return { barIndex, offset, tick, deltaVoices, deltaStaves };
}

function tickToBarOffset(
  tick: Rational,
  barStarts: readonly Rational[],
): { barIndex: number; offset: Rational } {
  const measureCount = barStarts.length - 1;
  if (measureCount <= 0) return { barIndex: 0, offset: ZERO };
  if (cmpFrac(tick, barStarts[measureCount]) >= 0) {
    return { barIndex: measureCount, offset: ZERO };
  }
  let lo = 0;
  let hi = measureCount - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const cmpStart = cmpFrac(tick, barStarts[mid]);
    if (cmpStart < 0) {
      hi = mid - 1;
    } else if (cmpFrac(tick, barStarts[mid + 1]) >= 0) {
      lo = mid + 1;
    } else {
      return { barIndex: mid, offset: subFrac(tick, barStarts[mid]) };
    }
  }
  return { barIndex: 0, offset: ZERO };
}

function extractMetadata(
  scoreNode: XmlNode,
  contentStaves: Map<number, XmlNode>,
  sourceFileName: string,
): { title: string; subtitle: string; artist: string } {
  const meta = new Map<string, string>();
  for (const tag of childrenByTag(scoreNode, 'metaTag')) {
    const name = (tag.attrs.name ?? '').trim();
    const val = cleanTextNode(tag);
    if (name && val) meta.set(name, val);
  }

  let vboxTitle = '';
  let vboxSubtitle = '';
  let vboxComposer = '';

  const firstStaff = contentStaves.values().next().value as XmlNode | undefined;
  if (firstStaff) {
    for (const vbox of childrenByTag(firstStaff, 'VBox')) {
      for (const textEl of childrenByTag(vbox, 'Text')) {
        const style = (childText(textEl, 'style') ?? '').trim().toLowerCase();
        const text = cleanTextNode(firstChild(textEl, 'text'));
        if (!text) continue;
        if (style === 'title' && !vboxTitle) vboxTitle = text;
        else if (style === 'subtitle' && !vboxSubtitle) vboxSubtitle = text;
        else if (style === 'composer' && !vboxComposer) vboxComposer = text;
      }
    }
  }

  const fallbackName =
    sourceFileName
      .replace(/^.*[/\\]/, '')
      .replace(/\.(mscz|mscx)$/i, '')
      .trim() || 'Untitled';

  const title = meta.get('workTitle') || vboxTitle || fallbackName;
  const subtitle = meta.get('subtitle') || vboxSubtitle || '';
  const artist = meta.get('composer') || vboxComposer || meta.get('arranger') || '';

  return { title, subtitle, artist };
}

function selectDefaultChannel(instNode: XmlNode | undefined): XmlNode | undefined {
  if (!instNode) return undefined;
  const channels = childrenByTag(instNode, 'Channel');
  if (channels.length === 0) return undefined;
  const preferred = channels.find((ch) => {
    const name = (ch.attrs.name ?? '').trim().toLowerCase();
    return name === '' || name === 'normal' || name === 'open';
  });
  if (preferred) return preferred;
  const nonHarmony = channels.find((ch) => {
    const name = (ch.attrs.name ?? '').trim().toLowerCase();
    return name !== 'harmony' && name !== 'chord';
  });
  return nonHarmony ?? channels[0];
}

function parsePartDefinitions(
  scoreNode: XmlNode,
  contentStaves: Map<number, XmlNode>,
): ResolvedPartPlan[] {
  const partNodes = childrenByTag(scoreNode, 'Part');
  const rawParts: RawPartDef[] = [];

  if (partNodes.length === 0 && contentStaves.size > 0) {
    // Fallback for malformed XML lacking <Part> headers
    const staves: RawStaffDef[] = [];
    for (const id of contentStaves.keys()) {
      staves.push({ id, kind: 'pitched', defaultClef: 'G2', hasLinkedTag: false });
    }
    rawParts.push({
      index: 0,
      name: 'Piano',
      shortName: 'Pno.',
      program: 0,
      isPercussion: false,
      isTransposing: false,
      staves,
    });
  }

  let nextFallbackStaffId = 1;
  partNodes.forEach((partNode, pIdx) => {
    const instNode = firstChild(partNode, 'Instrument');
    const longName = cleanTextNode(instNode ? firstChild(instNode, 'longName') : undefined);
    const instTrackName = cleanTextNode(instNode ? firstChild(instNode, 'trackName') : undefined);
    const partTrackName = cleanTextNode(firstChild(partNode, 'trackName'));
    const rawShortName = cleanTextNode(instNode ? firstChild(instNode, 'shortName') : undefined);
    const name = longName || instTrackName || partTrackName || rawShortName || `Part ${pIdx + 1}`;
    const shortName = rawShortName || name;

    const channel = selectDefaultChannel(instNode);
    const progNode = channel ? firstChild(channel, 'program') : undefined;
    const rawProgram =
      progNode?.attrs.value !== undefined
        ? parseInt(progNode.attrs.value, 10)
        : channel
          ? childInt(channel, 'program')
          : undefined;
    const program =
      typeof rawProgram === 'number' && Number.isFinite(rawProgram)
        ? clamp(rawProgram, 0, 127)
        : 0;

    const midiChannel = channel ? childInt(channel, 'midiChannel') : undefined;
    const useDrumset = instNode ? childInt(instNode, 'useDrumset') === 1 : false;
    const hasDrumNodes = instNode ? childrenByTag(instNode, 'Drum').length > 0 : false;

    const transposeChromatic = instNode ? (childInt(instNode, 'transposeChromatic') ?? 0) : 0;
    const isTransposing = transposeChromatic !== 0 && transposeChromatic !== -12;

    // StringData (MuseScore stores low-to-high -> reverse to high-to-low)
    let tuningHighToLow: number[] | undefined;
    const stringData = instNode ? firstChild(instNode, 'StringData') : undefined;
    if (stringData) {
      const pitches: number[] = [];
      for (const sNode of childrenByTag(stringData, 'string')) {
        const p = parseInt(fullText(sNode).trim(), 10);
        if (Number.isFinite(p)) pitches.push(p);
      }
      if (pitches.length > 0) {
        tuningHighToLow = pitches.reverse();
      }
    }

    const instCapo =
      (instNode ? childInt(instNode, 'capo') : undefined) ?? childInt(partNode, 'capo');

    // Collect <Instrument><clef staff="N"> fallbacks (1-based local staff index within this Part)
    const instClefs = new Map<number, string>();
    if (instNode) {
      for (const clefEl of childrenByTag(instNode, 'clef')) {
        const localIdx = clefEl.attrs.staff ? parseInt(clefEl.attrs.staff, 10) : 1;
        const val = fullText(clefEl).trim();
        if (Number.isFinite(localIdx) && val) {
          instClefs.set(localIdx, val);
        }
      }
    }

    const staffNodes = childrenByTag(partNode, 'Staff');
    const rawStaves: RawStaffDef[] = [];
    let anyPercStaff = false;

    staffNodes.forEach((sNode, localIdx) => {
      const idAttr = sNode.attrs.id ? parseInt(sNode.attrs.id, 10) : NaN;
      const id = Number.isFinite(idAttr) ? idAttr : nextFallbackStaffId;
      nextFallbackStaffId = Math.max(nextFallbackStaffId, id + 1);

      const stNode = firstChild(sNode, 'StaffType');
      const group = (stNode?.attrs.group ?? 'pitched').toLowerCase();
      const lines = stNode ? childInt(stNode, 'lines') : undefined;

      const rawClefStr =
        childText(sNode, 'defaultConcertClef') ??
        childText(sNode, 'defaultClef') ??
        childText(sNode, 'defaultTransposingClef') ??
        instClefs.get(localIdx + 1);

      let kind: MsczStaffKind = 'pitched';
      if (group === 'tablature') {
        kind = 'tablature';
      } else if (group === 'percussion' || /^perc/i.test(rawClefStr ?? '')) {
        kind = 'percussion';
        anyPercStaff = true;
      }

      const defaultClef: MsczClef =
        kind === 'percussion'
          ? 'neutral'
          : kind === 'tablature'
            ? program >= 32 && program <= 39
              ? 'F4'
              : 'G2'
            : rawClefStr
              ? normalizeMuseScoreClef(rawClefStr)
              : localIdx === 1 && staffNodes.length === 2
                ? 'F4'
                : 'G2';

      const linkedTo = childInt(sNode, 'linkedTo');
      const hasLinkedTag = Boolean(firstChild(sNode, 'linked') || firstChild(sNode, 'linkedMain'));
      const staffCapo = childInt(sNode, 'capo');

      rawStaves.push({
        id,
        kind,
        defaultClef,
        linkedTo,
        hasLinkedTag,
        capo: staffCapo,
        lines,
      });
    });

    const isPercussion =
      anyPercStaff || useDrumset || midiChannel === 9 || (hasDrumNodes && !rawStaves.some((s) => s.kind === 'tablature'));

    if (isPercussion) {
      for (const s of rawStaves) {
        s.kind = 'percussion';
        s.defaultClef = 'neutral';
      }
    }

    rawParts.push({
      index: pIdx,
      name,
      shortName,
      program: isPercussion ? 0 : program,
      isPercussion,
      isTransposing,
      tuningHighToLow,
      capo: instCapo,
      staves: rawStaves,
    });
  });

  // Resolve linked Guitar TAB merging per Part
  return rawParts.map((def): ResolvedPartPlan => {
    const resolvedStaves: ResolvedStaffPlan[] = [];
    const consumed = new Set<number>();

    const getMeasureCount = (staffId: number): number => {
      const node = contentStaves.get(staffId);
      return node ? childrenByTag(node, 'Measure').length : 0;
    };

    const resolveTuning = (staffDef: RawStaffDef): number[] => {
      if (def.tuningHighToLow && def.tuningHighToLow.length > 0) return def.tuningHighToLow;
      const isBass =
        (def.program >= 32 && def.program <= 39) ||
        staffDef.lines === 4 ||
        /bass|贝斯/i.test(def.name);
      return isBass ? [...DEFAULT_BASS_TUNING] : [...DEFAULT_GUITAR_TUNING];
    };

    const pitchedStaves = def.staves.filter((s) => s.kind === 'pitched');
    const tabStaves = def.staves.filter((s) => s.kind === 'tablature');

    // Attempt explicit or heuristic linked pitched + tab pairing
    for (const tab of tabStaves) {
      let partner: RawStaffDef | undefined;

      // 1. Explicit <linkedTo> on either staff
      partner = pitchedStaves.find(
        (p) => !consumed.has(p.id) && (tab.linkedTo === p.id || p.linkedTo === tab.id),
      );
      // 2. Explicit <linked> tag when 1:1 in part
      if (!partner && (tab.hasLinkedTag || pitchedStaves.some((p) => p.hasLinkedTag))) {
        partner = pitchedStaves.find((p) => !consumed.has(p.id));
      }
      // 3. Heuristic: Part has 1 pitched + 1 tablature staff with identical measure count
      if (!partner && pitchedStaves.length === 1 && tabStaves.length === 1) {
        const candidate = pitchedStaves[0];
        if (!consumed.has(candidate.id) && getMeasureCount(candidate.id) === getMeasureCount(tab.id)) {
          partner = candidate;
        }
      }

      if (partner) {
        consumed.add(partner.id);
        consumed.add(tab.id);
        resolvedStaves.push({
          sourceStaffId: tab.id,
          linkedPitchedStaffId: partner.id,
          kind: 'tablature',
          showStandardNotation: true,
          showTablature: true,
          defaultClef: partner.defaultClef,
          tuningHighToLow: resolveTuning(tab),
          capo: tab.capo ?? partner.capo ?? def.capo,
        });
      }
    }

    // Remaining unmerged staves in original order
    for (const s of def.staves) {
      if (consumed.has(s.id)) continue;
      if (s.kind === 'tablature') {
        resolvedStaves.push({
          sourceStaffId: s.id,
          kind: 'tablature',
          showStandardNotation: false,
          showTablature: true,
          defaultClef: s.defaultClef,
          tuningHighToLow: resolveTuning(s),
          capo: s.capo ?? def.capo,
        });
      } else {
        resolvedStaves.push({
          sourceStaffId: s.id,
          kind: s.kind,
          showStandardNotation: true,
          showTablature: false,
          defaultClef: s.defaultClef,
        });
      }
    }

    return { def, staves: resolvedStaves };
  });
}

function getMeasureVoices(measureNode: XmlNode): XmlNode[] {
  const voices = childrenByTag(measureNode, 'voice');
  if (voices.length > 0) return voices;
  // MuseScore 2 fallback: elements placed directly inside <Measure>
  const hasDirectMusic = measureNode.children.some(
    (c) => c.tag === 'Chord' || c.tag === 'Rest' || c.tag === 'TimeSig',
  );
  return hasDirectMusic ? [measureNode] : [];
}

/** Pass 1: Build MasterBar timeline, exact rational prefix sums, tempos, repeats, voltas, jumps. */
function buildTimeline(contentStaves: Map<number, XmlNode>): Timeline {
  const allStaffMeasures: XmlNode[][] = [];
  let measureCount = 0;
  for (const staffNode of contentStaves.values()) {
    const measures = childrenByTag(staffNode, 'Measure');
    allStaffMeasures.push(measures);
    if (measures.length > measureCount) measureCount = measures.length;
  }

  const primaryMeasures = allStaffMeasures[0] ?? [];
  const masterBars: MsczMasterBarIR[] = [];
  const barStarts: Rational[] = [ZERO];
  const barLens: Rational[] = [];
  const hasExplicitLen: boolean[] = [];

  let curNum = 4;
  let curDen = 4;
  let curCommon: boolean | undefined;
  let curCut: boolean | undefined;

  for (let m = 0; m < measureCount; m++) {
    const mNode = primaryMeasures[m];
    let timeSigChanged = false;

    if (mNode) {
      const voice0 = getMeasureVoices(mNode)[0];
      const tsNode = voice0 ? firstChild(voice0, 'TimeSig') : firstChild(mNode, 'TimeSig');
      if (tsNode) {
        const sigN = childInt(tsNode, 'sigN');
        const sigD = childInt(tsNode, 'sigD');
        const sub = (childText(tsNode, 'subtype') ?? '').trim();
        if (sigN && sigN > 0 && sigD && sigD > 0) {
          const nextCommon = sub === '1' ? true : undefined;
          const nextCut = sub === '2' ? true : undefined;
          if (
            sigN !== curNum ||
            sigD !== curDen ||
            nextCommon !== curCommon ||
            nextCut !== curCut
          ) {
            curNum = sigN;
            curDen = sigD;
            curCommon = nextCommon;
            curCut = nextCut;
            timeSigChanged = true;
          }
        }
      }
    }

    const timeSigLen = frac(curNum, curDen);
    const lenAttr = mNode?.attrs.len;
    const parsedLen = lenAttr ? parseFraction(lenAttr) : null;
    const explicitLen = Boolean(parsedLen && cmpFrac(parsedLen, ZERO) > 0);
    const actualLength = explicitLen && parsedLen ? parsedLen : timeSigLen;

    const isIrregular = Boolean(
      mNode && (firstChild(mNode, 'irregular') || mNode.attrs.irregular === '1'),
    );
    const isAnacrusis =
      m === 0 && (cmpFrac(actualLength, timeSigLen) < 0 || isIrregular);

    const mb: MsczMasterBarIR = {
      barIndex: m,
      actualLength,
    };
    if (m === 0 || timeSigChanged) {
      mb.timeSig = {
        num: curNum,
        den: curDen,
        ...(curCommon ? { common: true } : {}),
        ...(curCut ? { cut: true } : {}),
      };
    }
    if (isAnacrusis) mb.isAnacrusis = true;

    masterBars.push(mb);
    barLens.push(actualLength);
    hasExplicitLen.push(explicitLen);
    barStarts.push(addFrac(barStarts[m], actualLength));
  }

  let initialTempoBpm = 120;
  let hasInitialTempo = false;
  let hasRepeats = false;

  const addJump = (mb: MsczMasterBarIR, kind: MsczJumpKind) => {
    if (!mb.jumps) mb.jumps = [];
    if (!mb.jumps.includes(kind)) {
      mb.jumps.push(kind);
    }
    hasRepeats = true;
  };

  // Scan all staves for bar-level repeats, jumps, markers, tempos, rehearsal marks, voltas, barlines
  for (const staffMeasures of allStaffMeasures) {
    for (let m = 0; m < staffMeasures.length && m < measureCount; m++) {
      const mNode = staffMeasures[m];
      const mb = masterBars[m];

      if (firstChild(mNode, 'startRepeat')) {
        mb.isRepeatStart = true;
        hasRepeats = true;
      }
      const endRepNode = firstChild(mNode, 'endRepeat');
      if (endRepNode) {
        const count = Math.max(2, parseInt(fullText(endRepNode).trim(), 10) || 2);
        mb.repeatCount = Math.max(mb.repeatCount ?? 0, count);
        hasRepeats = true;
      }

      for (const marker of childrenByTag(mNode, 'Marker')) {
        const kind = parseMarkerJump(marker);
        if (kind) addJump(mb, kind);
      }
      for (const jump of childrenByTag(mNode, 'Jump')) {
        const kind = parseJumpElement(jump);
        if (kind) addJump(mb, kind);
      }

      const voices = getMeasureVoices(mNode);
      for (let vIdx = 0; vIdx < voices.length; vIdx++) {
        const voiceNode = voices[vIdx];
        let cursor = ZERO;
        const tupletStack: TupletRatio[] = [];

        for (const el of voiceNode.children) {
          switch (el.tag) {
            case 'Tuplet': {
              const actual = childInt(el, 'actualNotes') ?? 3;
              const normal = childInt(el, 'normalNotes') ?? 2;
              tupletStack.push({ actual: actual > 0 ? actual : 1, normal: normal > 0 ? normal : 1 });
              break;
            }
            case 'endTuplet': {
              if (tupletStack.length > 0) tupletStack.pop();
              break;
            }
            case 'location': {
              const fStr = childText(el, 'fractions');
              const delta = fStr ? parseFraction(fStr) : null;
              if (delta) {
                cursor = addFrac(cursor, delta);
                if (cmpFrac(cursor, ZERO) < 0) cursor = ZERO;
              }
              break;
            }
            case 'Rest': {
              const durType = childText(el, 'durationType') ?? 'quarter';
              if (durType === 'measure') {
                const dStr = childText(el, 'duration');
                const dur = (dStr ? parseFraction(dStr) : null) ?? barLens[m];
                cursor = addFrac(cursor, dur);
              } else {
                const dots = Math.max(0, childInt(el, 'dots') ?? 0);
                let dur = resolveDurationFrac(durType, dots, frac(1, 4));
                const tup = computeCombinedTuplet(tupletStack);
                if (tup) dur = mulFrac(dur, frac(tup.normal, tup.actual));
                cursor = addFrac(cursor, dur);
              }
              break;
            }
            case 'Chord': {
              if (!isGraceChord(el)) {
                const durType = childText(el, 'durationType') ?? 'quarter';
                const dots = Math.max(0, childInt(el, 'dots') ?? 0);
                let dur = resolveDurationFrac(durType, dots, durType === 'measure' ? barLens[m] : frac(1, 4));
                const tup = computeCombinedTuplet(tupletStack);
                if (tup) dur = mulFrac(dur, frac(tup.normal, tup.actual));
                cursor = addFrac(cursor, dur);
              }
              break;
            }
            case 'Marker': {
              const kind = parseMarkerJump(el);
              if (kind) addJump(mb, kind);
              break;
            }
            case 'Jump': {
              const kind = parseJumpElement(el);
              if (kind) addJump(mb, kind);
              break;
            }
            case 'Tempo': {
              const qps = childFloat(el, 'tempo');
              if (qps !== undefined && qps > 0) {
                const bpm = clamp(Math.round(qps * 60), 20, 400);
                const tText = cleanTempoText(firstChild(el, 'text'));
                if (m === 0 && !hasInitialTempo) {
                  initialTempoBpm = bpm;
                  hasInitialTempo = true;
                }
                if (mb.tempoBpm === undefined) {
                  mb.tempoBpm = bpm;
                  if (tText) mb.tempoText = tText;
                }
              }
              break;
            }
            case 'RehearsalMark': {
              const text = cleanTextNode(firstChild(el, 'text'));
              if (text) {
                if (!mb.sectionMarker && text.length <= 4) {
                  mb.sectionMarker = text;
                } else if (!mb.sectionText) {
                  mb.sectionText = text;
                }
              }
              break;
            }
            case 'BarLine': {
              const sub = (childText(el, 'subtype') ?? '').trim().toLowerCase();
              if (sub === 'double') {
                mb.isDoubleBar = true;
              } else if (sub === 'start-repeat') {
                mb.isRepeatStart = true;
                hasRepeats = true;
              } else if (sub === 'end-repeat') {
                mb.repeatCount = Math.max(mb.repeatCount ?? 0, 2);
                hasRepeats = true;
              } else if (sub === 'end-start-repeat') {
                mb.repeatCount = Math.max(mb.repeatCount ?? 0, 2);
                if (m + 1 < measureCount) {
                  masterBars[m + 1].isRepeatStart = true;
                }
                hasRepeats = true;
              }
              break;
            }
            case 'Spanner': {
              if (el.attrs.type === 'Volta') {
                const nextNode = firstChild(el, 'next');
                const voltaNode = firstChild(el, 'Volta');
                if (nextNode && voltaNode) {
                  const endingsRaw = childText(voltaNode, 'endings') ?? '';
                  const endings = endingsRaw
                    .split(/[,\s]+/)
                    .map((s) => parseInt(s, 10))
                    .filter((n) => Number.isFinite(n) && n >= 1);
                  if (endings.length > 0) {
                    const startTick = addFrac(barStarts[m], cursor);
                    const locNode = firstChild(nextNode, 'location');
                    const { tick: endTick } = resolveLocation(
                      m,
                      cursor,
                      locNode,
                      barStarts,
                      barLens,
                    );
                    let applied = false;
                    for (let b = m; b < measureCount; b++) {
                      if (
                        cmpFrac(barStarts[b], startTick) >= 0 &&
                        cmpFrac(barStarts[b], endTick) < 0
                      ) {
                        masterBars[b].voltaEndings = mergeVoltaEndings(
                          masterBars[b].voltaEndings,
                          endings,
                        );
                        applied = true;
                      } else if (cmpFrac(barStarts[b], endTick) >= 0) {
                        break;
                      }
                    }
                    if (!applied) {
                      masterBars[m].voltaEndings = mergeVoltaEndings(
                        masterBars[m].voltaEndings,
                        endings,
                      );
                    }
                    hasRepeats = true;
                  }
                }
              }
              break;
            }
          }
        }
      }
    }
  }

  return { masterBars, barStarts, barLens, hasExplicitLen, initialTempoBpm, hasRepeats };
}

function mergeVoltaEndings(existing: number[] | undefined, incoming: number[]): number[] {
  const set = new Set<number>(existing ?? []);
  for (const n of incoming) set.add(n);
  return Array.from(set).sort((a, b) => a - b);
}

interface ParsedStaffResult {
  measures: MsczStaffMeasureIR[];
  capoFromBar0?: number;
  hasPedals: boolean;
  hasGraceNotes: boolean;
  staffMoves: PendingStaffMove[];
}

/** Pass 2: Parse a single MuseScore content <Staff> across all measures, voices, notes & spanners. */
function parseContentStaff(
  staffNode: XmlNode | undefined,
  plan: {
    kind: MsczStaffKind;
    defaultClef: MsczClef;
    tuningHighToLow?: number[];
    capo?: number;
  },
  timeline: Timeline,
  partIndex: number,
  staffIndex: number,
  warnings: WarningCollector,
): ParsedStaffResult {
  const measureCount = timeline.barLens.length;
  const staffMeasureNodes = staffNode ? childrenByTag(staffNode, 'Measure') : [];

  const measures: MsczStaffMeasureIR[] = [];
  const collectedSpanners: CollectedSpanner[] = [];
  const staffMoves: PendingStaffMove[] = [];

  let currentClef: MsczClef = plan.defaultClef;
  let prevBarClef: MsczClef | undefined;
  let pendingClefForNextBar: MsczClef | undefined;
  let currentKeyFifths = 0;
  let prevBarKeyFifths: number | undefined;
  let warnedCustomKeySig = false;
  let capoFromBar0: number | undefined;
  let activeCapo = plan.capo ?? 0;
  let hasPedals = false;
  let hasGraceNotes = false;

  for (let m = 0; m < measureCount; m++) {
    const mNode = staffMeasureNodes[m];
    const barLen = timeline.barLens[m];
    const voicesOut: MsczVoiceIR[] = [];

    let barClef: MsczClef | undefined;
    let barKeyFifths: number | undefined;

    if (pendingClefForNextBar !== undefined) {
      currentClef = pendingClefForNextBar;
      barClef = pendingClefForNextBar;
      pendingClefForNextBar = undefined;
    }

    const voiceNodes = mNode ? getMeasureVoices(mNode) : [];

    for (let vIdx = 0; vIdx < voiceNodes.length; vIdx++) {
      const voiceNode = voiceNodes[vIdx];
      const beats: MsczBeatIR[] = [];
      let cursor = ZERO;
      let writtenCursor = ZERO;
      const tupletStack: TupletRatio[] = [];
      let pending: PendingBeatMarkings = {};

      const fillGapBeforeBeat = () => {
        if (cmpFrac(cursor, writtenCursor) > 0) {
          const gap = subFrac(cursor, writtenCursor);
          const tup = computeCombinedTuplet(tupletStack);
          const gapRests = buildRestBeatsForDuration(
            writtenCursor,
            gap,
            tup && !isPowerOfTwoFraction(gap) ? tup : undefined,
          );
          for (const rb of gapRests) beats.push(rb);
          writtenCursor = cursor;
        }
      };

      for (const el of voiceNode.children) {
        switch (el.tag) {
          case 'Capo': {
            if (m === 0) {
              const active = childInt(el, 'active');
              const fretPos = childInt(el, 'fretPosition');
              if (active !== 0 && fretPos !== undefined && fretPos > 0) {
                capoFromBar0 = fretPos;
                if (activeCapo === 0) activeCapo = fretPos;
              }
            }
            break;
          }
          case 'KeySig': {
            if (vIdx === 0) {
              if (childInt(el, 'custom') === 1 && !warnedCustomKeySig) {
                warnedCustomKeySig = true;
                warnings.warn(
                  'custom-keysig',
                  '检测到自定义非标准调号，已映射为最接近的标准调号',
                );
              }
              const rawKey =
                childInt(el, 'concertKey') ??
                childInt(el, 'actualKey') ??
                childInt(el, 'accidental') ??
                0;
              currentKeyFifths = clamp(rawKey, -7, 7);
              barKeyFifths = currentKeyFifths;
            }
            break;
          }
          case 'Clef': {
            if (vIdx === 0 && plan.kind !== 'percussion' && plan.kind !== 'tablature') {
              const rawClef =
                childText(el, 'concertClefType') ??
                childText(el, 'clefType') ??
                childText(el, 'transposingClefType');
              if (rawClef) {
                const normalized = normalizeMuseScoreClef(rawClef);
                if (cmpFrac(cursor, ZERO) === 0 && beats.length === 0) {
                  currentClef = normalized;
                  barClef = normalized;
                } else {
                  pendingClefForNextBar = normalized;
                  warnings.warn(
                    'mid-bar-clef',
                    `第 ${m + 1} 小节中途换谱号已顺延至第 ${m + 2} 小节（alphaTab 仅支持整小节谱号）`,
                  );
                }
              }
            }
            break;
          }
          case 'Tuplet': {
            const actual = childInt(el, 'actualNotes') ?? 3;
            const normal = childInt(el, 'normalNotes') ?? 2;
            tupletStack.push({ actual: actual > 0 ? actual : 1, normal: normal > 0 ? normal : 1 });
            break;
          }
          case 'endTuplet': {
            if (tupletStack.length > 0) tupletStack.pop();
            break;
          }
          case 'location': {
            const fStr = childText(el, 'fractions');
            const delta = fStr ? parseFraction(fStr) : null;
            if (delta) {
              cursor = addFrac(cursor, delta);
              if (cmpFrac(cursor, ZERO) < 0) cursor = ZERO;
            }
            break;
          }
          case 'Dynamic': {
            const rawDyn =
              childText(el, 'subtype') ?? cleanTextNode(firstChild(el, 'text'));
            if (rawDyn) {
              const norm = normalizeDynamic(rawDyn);
              if (norm) pending.dynamic = norm;
            }
            break;
          }
          case 'Harmony': {
            const sym = parseHarmony(el);
            if (sym) pending.chordName = sym;
            break;
          }
          case 'StaffText':
          case 'Expression':
          case 'SystemText':
          case 'PlayTechAnnotation': {
            const txt = cleanTextNode(firstChild(el, 'text'));
            if (txt) {
              pending.text = pending.text ? `${pending.text} ${txt}` : txt;
            }
            break;
          }
          case 'Fermata': {
            pending.fermata = parseFermata(el);
            break;
          }
          case 'Spanner': {
            const spType = el.attrs.type;
            const nextNode = firstChild(el, 'next');
            if (!nextNode) break;
            if (
              spType !== 'Pedal' &&
              spType !== 'Ottava' &&
              spType !== 'HairPin' &&
              spType !== 'PalmMute' &&
              spType !== 'Slur' &&
              spType !== 'HammerOnPullOff'
            ) {
              break;
            }
            const locNode = firstChild(nextNode, 'location');
            const startTick = addFrac(timeline.barStarts[m], cursor);
            const dest = resolveLocation(m, cursor, locNode, timeline.barStarts, timeline.barLens);
            const base: CollectedSpanner = {
              kind: spType,
              startBar: m,
              startOffset: cursor,
              startTick,
              endBar: dest.barIndex,
              endOffset: dest.offset,
              endTick: dest.tick,
              voiceIndex: vIdx,
              destVoiceIndex: vIdx + dest.deltaVoices,
              crossStaff: dest.deltaStaves !== 0,
            };

            if (spType === 'Ottava') {
              const ottNode = firstChild(el, 'Ottava');
              const ottKind = ottNode ? parseOttavaKind(ottNode) : undefined;
              if (!ottKind) break;
              base.ottavaKind = ottKind;
            } else if (spType === 'HairPin') {
              const hpNode = firstChild(el, 'HairPin');
              base.hairpinKind = hpNode ? parseHairpinKind(hpNode) : 'crescendo';
            }
            collectedSpanners.push(base);
            break;
          }
          case 'Rest': {
            const durType = childText(el, 'durationType') ?? 'quarter';
            if (durType === 'measure') {
              const dStr = childText(el, 'duration');
              const restDur = (dStr ? parseFraction(dStr) : null) ?? barLen;
              if (vIdx === 0) {
                fillGapBeforeBeat();
                const restBeats = buildRestBeatsForDuration(cursor, restDur);
                if (restBeats.length > 0) {
                  if (pending.fermata) restBeats[0].fermata = pending.fermata;
                  if (pending.chordName) restBeats[0].chordName = pending.chordName;
                  if (pending.text) restBeats[0].text = pending.text;
                  pending = {};
                }
                for (const rb of restBeats) beats.push(rb);
              }
              cursor = addFrac(cursor, restDur);
              if (cmpFrac(cursor, writtenCursor) > 0) writtenCursor = cursor;
            } else {
              fillGapBeforeBeat();
              const rawDots = Math.max(0, childInt(el, 'dots') ?? 0);
              const dots = Math.min(2, rawDots);
              const denom = resolveDurationDenom(durType);
              const tup = computeCombinedTuplet(tupletStack);
              const writtenDur = resolveDurationFrac(durType, rawDots, frac(1, 4));
              let soundingDur = writtenDur;
              if (tup) soundingDur = mulFrac(soundingDur, frac(tup.normal, tup.actual));

              // Decompose breve/long rests into legal whole rests
              if (cmpFrac(writtenDur, frac(1, 1)) > 0 && !tup) {
                const restBeats = buildRestBeatsForDuration(cursor, soundingDur);
                if (restBeats.length > 0 && pending.fermata) {
                  restBeats[0].fermata = pending.fermata;
                  pending.fermata = undefined;
                }
                for (const rb of restBeats) beats.push(rb);
              } else {
                const restBeat: MsczBeatIR = {
                  offset: cursor,
                  durationDenom: denom,
                  dots,
                  soundingDuration: soundingDur,
                  tuplet: tup ? { ...tup } : undefined,
                  isRest: true,
                  notes: [],
                };
                if (pending.fermata) {
                  restBeat.fermata = pending.fermata;
                  pending.fermata = undefined;
                }
                if (pending.chordName) {
                  restBeat.chordName = pending.chordName;
                  pending.chordName = undefined;
                }
                if (pending.text) {
                  restBeat.text = pending.text;
                  pending.text = undefined;
                }
                beats.push(restBeat);
              }
              cursor = addFrac(cursor, soundingDur);
              if (cmpFrac(cursor, writtenCursor) > 0) writtenCursor = cursor;
            }
            break;
          }
          case 'Chord': {
            fillGapBeforeBeat();
            const grace = isGraceChord(el);
            const durType = childText(el, 'durationType') ?? 'quarter';
            const rawDots = Math.max(0, childInt(el, 'dots') ?? 0);
            const dots = Math.min(2, rawDots);
            const denom = resolveDurationDenom(durType);
            const tup = grace ? undefined : computeCombinedTuplet(tupletStack);

            let soundingDur = ZERO;
            if (!grace) {
              soundingDur = resolveDurationFrac(
                durType,
                rawDots,
                durType === 'measure' ? barLen : frac(1, 4),
              );
              if (tup) soundingDur = mulFrac(soundingDur, frac(tup.normal, tup.actual));
            } else {
              hasGraceNotes = true;
            }

            // Chord-level articulations & ornaments
            const chordArtic: {
              staccato?: boolean;
              tenuto?: boolean;
              accent?: boolean;
              heavyAccent?: boolean;
              ornament?: MsczOrnamentKind;
            } = {};
            for (const art of childrenByTag(el, 'Articulation')) {
              const sub = childText(art, 'subtype');
              if (sub) applyArticulationOrOrnament(sub, chordArtic);
            }
            for (const orn of childrenByTag(el, 'Ornament')) {
              const sub = childText(orn, 'subtype');
              if (sub) applyArticulationOrOrnament(sub, chordArtic);
            }

            const chordFermataNode = firstChild(el, 'Fermata');
            const arpeggioNode = firstChild(el, 'Arpeggio');
            const tremNode =
              firstChild(el, 'TremoloSingleChord') ?? firstChild(el, 'Tremolo');

            // Parse notes inside chord
            const notes: MsczNoteIR[] = [];
            for (const noteEl of childrenByTag(el, 'Note')) {
              const rawMidi = childInt(noteEl, 'pitch');
              if (rawMidi === undefined) continue;
              const midi = clamp(rawMidi, 0, 127);
              const tpc = childInt(noteEl, 'tpc'); // Concert pitch TPC (ignore tpc2)

              const noteIR: MsczNoteIR = { midi };
              if (tpc !== undefined) noteIR.tpc = tpc;

              if (plan.kind === 'pitched') {
                noteIR.pitchName = pitchAndTpcToAlphaTex(midi, tpc);
              } else if (plan.kind === 'tablature') {
                const rawString = childInt(noteEl, 'string');
                const rawFret = childInt(noteEl, 'fret');
                const tuning = plan.tuningHighToLow ?? DEFAULT_GUITAR_TUNING;
                const resolved = resolveTabStringAndFret(
                  midi,
                  tuning,
                  activeCapo,
                  rawString,
                  rawFret,
                );
                noteIR.stringNumber = resolved.stringNumber;
                noteIR.fret = resolved.fret;
              } else {
                const drum = midiToDrumArticulation(midi);
                noteIR.drumArticulation = drum.name;
              }

              // Note-level spanners: Tie, Glissando
              for (const sp of childrenByTag(noteEl, 'Spanner')) {
                if (sp.attrs.type === 'Tie' && firstChild(sp, 'prev')) {
                  noteIR.isTieDestination = true;
                } else if (sp.attrs.type === 'Glissando' && firstChild(sp, 'next')) {
                  noteIR.slideOut = 'shift';
                }
              }

              // Dead / ghost noteheads
              const head = (
                childText(noteEl, 'head') ??
                childText(noteEl, 'headGroup') ??
                ''
              ).toLowerCase();
              if (head === 'cross' || head === 'xcircle') {
                noteIR.dead = true;
              }
              if (childInt(noteEl, 'ghost') === 1) {
                noteIR.ghost = true;
              }

              // Apply chord-level articulations & ornaments to each note
              if (chordArtic.staccato) noteIR.staccato = true;
              if (chordArtic.tenuto) noteIR.tenuto = true;
              if (chordArtic.accent) noteIR.accent = true;
              if (chordArtic.heavyAccent) noteIR.heavyAccent = true;
              if (chordArtic.ornament) {
                noteIR.ornament = chordArtic.ornament;
                if (chordArtic.ornament === 'trill') {
                  noteIR.trillTargetMidi = computeTrillTargetMidi(midi, currentKeyFifths);
                }
              }

              notes.push(noteIR);
            }

            const beat: MsczBeatIR = {
              offset: cursor,
              durationDenom: denom,
              dots,
              soundingDuration: soundingDur,
              tuplet: tup ? { ...tup } : undefined,
              isRest: notes.length === 0,
              notes,
            };

            if (grace) beat.grace = grace;
            if (arpeggioNode) {
              const arp = parseArpeggio(arpeggioNode);
              if (arp) beat.arpeggio = arp;
            }
            if (tremNode) {
              const marks = parseTremoloMarks(tremNode);
              if (marks) beat.tremoloMarks = marks;
            }
            if (chordFermataNode) {
              beat.fermata = parseFermata(chordFermataNode);
            }

            // Attach pending beat-scoped markings to main (non-grace) chords
            if (!grace) {
              if (pending.dynamic) beat.dynamic = pending.dynamic;
              if (pending.chordName) beat.chordName = pending.chordName;
              if (pending.text) beat.text = pending.text;
              if (pending.fermata && !beat.fermata) beat.fermata = pending.fermata;
              pending = {};
            }

            beats.push(beat);

            const staffMove = childInt(el, 'staffMove') ?? 0;
            if (staffMove !== 0 && !beat.isRest) {
              staffMoves.push({
                partIndex,
                srcStaffIndex: staffIndex,
                barIndex: m,
                voiceIndex: vIdx,
                beat,
                staffMove,
              });
            }

            if (!grace) {
              cursor = addFrac(cursor, soundingDur);
              if (cmpFrac(cursor, writtenCursor) > 0) writtenCursor = cursor;
            }
            break;
          }
        }
      }

      if (vIdx === 0 || beats.some((b) => !b.isRest)) {
        voicesOut.push({ voiceIndex: vIdx, beats });
      }
    }

    const measureIR: MsczStaffMeasureIR = {
      barIndex: m,
      voices: voicesOut,
      pedals: [],
    };

    if (m === 0) {
      measureIR.clef = currentClef;
      measureIR.keyFifths = currentKeyFifths;
      prevBarClef = currentClef;
      prevBarKeyFifths = currentKeyFifths;
    } else {
      if (barClef !== undefined && barClef !== prevBarClef) {
        measureIR.clef = barClef;
        prevBarClef = barClef;
      }
      if (barKeyFifths !== undefined && barKeyFifths !== prevBarKeyFifths) {
        measureIR.keyFifths = barKeyFifths;
        prevBarKeyFifths = barKeyFifths;
      }
    }

    measures.push(measureIR);
  }

  // Apply collected staff-level spanners (Pedal, Ottava, HairPin, PalmMute, Slur, HammerOnPullOff)
  let slurSeq = 0;
  for (const sp of collectedSpanners) {
    if (sp.kind === 'Pedal') {
      if (cmpFrac(sp.endTick, sp.startTick) <= 0 || measureCount === 0) continue;
      hasPedals = true;

      const sBar = clamp(sp.startBar, 0, measureCount - 1);
      const startRatio = clamp(toNumber(divFrac(sp.startOffset, timeline.barLens[sBar])), 0, 1);
      measures[sBar].pedals.push({ ratio: startRatio, type: 'down' });

      if (sp.endBar > sBar && eqFrac(sp.endOffset, ZERO)) {
        const upBar = clamp(sp.endBar - 1, 0, measureCount - 1);
        measures[upBar].pedals.push({ ratio: 1, type: 'up' });
      } else if (sp.endBar < measureCount) {
        const endRatio = clamp(
          toNumber(divFrac(sp.endOffset, timeline.barLens[sp.endBar])),
          0,
          1,
        );
        measures[sp.endBar].pedals.push({ ratio: endRatio, type: 'up' });
      } else {
        measures[measureCount - 1].pedals.push({ ratio: 1, type: 'up' });
      }
    } else if (sp.kind === 'Ottava' && sp.ottavaKind) {
      forEachBeatInRange(measures, timeline.barStarts, sp.startTick, sp.endTick, true, (beat) => {
        beat.ottava = sp.ottavaKind;
      });
    } else if (sp.kind === 'HairPin' && sp.hairpinKind) {
      forEachBeatInRange(measures, timeline.barStarts, sp.startTick, sp.endTick, false, (beat) => {
        if (!beat.grace) beat.hairpin = sp.hairpinKind;
      });
    } else if (sp.kind === 'PalmMute' && plan.kind === 'tablature') {
      forEachBeatInRange(measures, timeline.barStarts, sp.startTick, sp.endTick, true, (beat) => {
        for (const n of beat.notes) n.palmMute = true;
      });
    } else if (sp.kind === 'Slur' || sp.kind === 'HammerOnPullOff') {
      if (sp.crossStaff) continue;
      const originBeat = findNoteBeatAt(measures, sp.startBar, sp.voiceIndex, sp.startOffset);
      const destBeat = findNoteBeatAt(measures, sp.endBar, sp.destVoiceIndex, sp.endOffset);
      if (!originBeat || !destBeat || originBeat === destBeat) continue;

      const originNote = originBeat.notes[originBeat.notes.length - 1];
      const destNote = destBeat.notes[destBeat.notes.length - 1];
      if (!originNote || !destNote) continue;

      const isHammerOn =
        sp.kind === 'HammerOnPullOff' ||
        (plan.kind === 'tablature' &&
          originNote.stringNumber !== undefined &&
          originNote.stringNumber === destNote.stringNumber &&
          originNote.fret !== destNote.fret);

      if (isHammerOn) {
        originNote.hammerPull = true;
      } else {
        const id = `s${++slurSeq}`;
        if (!originNote.slurOriginIds) originNote.slurOriginIds = [];
        originNote.slurOriginIds.push(id);
        if (!destNote.slurDestIds) destNote.slurDestIds = [];
        destNote.slurDestIds.push(id);
      }
    }
  }

  // Sort pedal markers cleanly within each bar (at identical ratio, 'up' precedes 'down' for re-pedaling)
  for (const measure of measures) {
    if (measure.pedals.length > 1) {
      measure.pedals.sort((a, b) => {
        if (Math.abs(a.ratio - b.ratio) > 1e-6) return a.ratio - b.ratio;
        return a.type === b.type ? 0 : a.type === 'up' ? -1 : 1;
      });
    }
  }

  return { measures, capoFromBar0, hasPedals, hasGraceNotes, staffMoves };
}

function forEachBeatInRange(
  measures: readonly MsczStaffMeasureIR[],
  barStarts: readonly Rational[],
  startTick: Rational,
  endTick: Rational,
  nonRestOnly: boolean,
  fn: (beat: MsczBeatIR) => void,
): void {
  if (cmpFrac(endTick, startTick) <= 0) return;
  for (let b = 0; b < measures.length; b++) {
    const bStart = barStarts[b];
    const bEnd = barStarts[b + 1];
    if (cmpFrac(bEnd, startTick) <= 0) continue;
    if (cmpFrac(bStart, endTick) >= 0) break;

    for (const voice of measures[b].voices) {
      for (const beat of voice.beats) {
        if (nonRestOnly && beat.isRest) continue;
        const beatStart = addFrac(bStart, beat.offset);
        if (cmpFrac(beatStart, startTick) >= 0 && cmpFrac(beatStart, endTick) < 0) {
          fn(beat);
        }
      }
    }
  }
}

function findNoteBeatAt(
  measures: readonly MsczStaffMeasureIR[],
  barIndex: number,
  voiceIndex: number,
  offset: Rational,
): MsczBeatIR | undefined {
  const measure = measures[barIndex];
  if (!measure) return undefined;
  const preferredVoice = measure.voices.find((v) => v.voiceIndex === voiceIndex);
  if (preferredVoice) {
    const exact = preferredVoice.beats.find(
      (b) => !b.isRest && !b.grace && eqFrac(b.offset, offset),
    );
    if (exact) return exact;
  }
  for (const voice of measure.voices) {
    const exact = voice.beats.find((b) => !b.isRest && !b.grace && eqFrac(b.offset, offset));
    if (exact) return exact;
  }
  return undefined;
}

/** Merge missing musical markings (clef, key, pedals, dynamics, hairpins, ottava, chords, text) from linked pitched staff into TAB staff. */
function mergeLinkedPitchedIntoTab(
  tabMeasures: MsczStaffMeasureIR[],
  pitchedMeasures: MsczStaffMeasureIR[],
  tuningHighToLow: number[],
  capo: number,
): void {
  const len = Math.min(tabMeasures.length, pitchedMeasures.length);
  for (let m = 0; m < len; m++) {
    const tabM = tabMeasures[m];
    const pitchM = pitchedMeasures[m];

    // Standard notation clef & key signature come from the linked pitched staff
    if (pitchM.clef !== undefined) tabM.clef = pitchM.clef;
    if (pitchM.keyFifths !== undefined) {
      tabM.keyFifths = pitchM.keyFifths;
    }
    if (tabM.pedals.length === 0 && pitchM.pedals.length > 0) {
      tabM.pedals = pitchM.pedals.map((p) => ({ ...p }));
    }

    // If TAB bar is completely empty of notes while pitched bar has notes, rescue by resolving fret/string
    const tabHasNotes = tabM.voices.some((v) => v.beats.some((b) => !b.isRest));
    const pitchHasNotes = pitchM.voices.some((v) => v.beats.some((b) => !b.isRest));
    if (!tabHasNotes && pitchHasNotes) {
      tabM.voices = pitchM.voices.map((v) => ({
        voiceIndex: v.voiceIndex,
        beats: v.beats.map((b) => ({
          ...b,
          notes: b.notes.map((n) => {
            const resolved = resolveTabStringAndFret(n.midi, tuningHighToLow, capo);
            const copy: MsczNoteIR = {
              ...n,
              stringNumber: resolved.stringNumber,
              fret: resolved.fret,
            };
            delete copy.pitchName;
            return copy;
          }),
        })),
      }));
      continue;
    }

    // Copy beat-level and note-level markings missing on TAB staff
    for (const pVoice of pitchM.voices) {
      const tVoice = tabM.voices.find((v) => v.voiceIndex === pVoice.voiceIndex) ?? tabM.voices[0];
      if (!tVoice) continue;

      for (const pBeat of pVoice.beats) {
        if (pBeat.grace) continue;
        const tBeat = tVoice.beats.find((b) => !b.grace && eqFrac(b.offset, pBeat.offset));
        if (!tBeat) continue;

        if (!tBeat.dynamic && pBeat.dynamic) tBeat.dynamic = pBeat.dynamic;
        if (!tBeat.hairpin && pBeat.hairpin) tBeat.hairpin = pBeat.hairpin;
        if (!tBeat.ottava && pBeat.ottava) tBeat.ottava = pBeat.ottava;
        if (!tBeat.chordName && pBeat.chordName) tBeat.chordName = pBeat.chordName;
        if (!tBeat.text && pBeat.text) tBeat.text = pBeat.text;
        if (!tBeat.fermata && pBeat.fermata) tBeat.fermata = pBeat.fermata;
        if (!tBeat.arpeggio && pBeat.arpeggio) tBeat.arpeggio = pBeat.arpeggio;
        if (!tBeat.tremoloMarks && pBeat.tremoloMarks) tBeat.tremoloMarks = pBeat.tremoloMarks;

        for (const tNote of tBeat.notes) {
          const pNote = pBeat.notes.find((pn) => pn.midi === tNote.midi);
          if (!pNote) continue;
          if (!tNote.staccato && pNote.staccato) tNote.staccato = true;
          if (!tNote.tenuto && pNote.tenuto) tNote.tenuto = true;
          if (!tNote.accent && pNote.accent) tNote.accent = true;
          if (!tNote.heavyAccent && pNote.heavyAccent) tNote.heavyAccent = true;
          if (!tNote.ornament && pNote.ornament) {
            tNote.ornament = pNote.ornament;
            if (pNote.trillTargetMidi !== undefined) tNote.trillTargetMidi = pNote.trillTargetMidi;
          }
          if (!tNote.ghost && pNote.ghost) tNote.ghost = true;
          if (!tNote.dead && pNote.dead) tNote.dead = true;
        }
      }
    }
  }
}

function findBar0Capo(staffNode: XmlNode | undefined): number | undefined {
  if (!staffNode) return undefined;
  const bar0 = firstChild(staffNode, 'Measure');
  if (!bar0) return undefined;
  for (const voice of getMeasureVoices(bar0)) {
    const capoNode = firstChild(voice, 'Capo');
    if (!capoNode) continue;
    const active = childInt(capoNode, 'active');
    const fretPos = childInt(capoNode, 'fretPosition');
    if (active !== 0 && fretPos !== undefined && fretPos > 0) {
      return fretPos;
    }
  }
  return undefined;
}

/** Pass 3a: Relocate <staffMove> cross-staff chords onto their visual target staff at the exact offset. */
function relocateCrossStaffChords(
  parts: MsczPartIR[],
  moves: PendingStaffMove[],
  warnings: WarningCollector,
): boolean {
  let relocatedAny = false;
  // Sort chronologically so auxiliary voices pack multiple moved chords cleanly
  const sortedMoves = [...moves].sort(
    (a, b) =>
      a.partIndex - b.partIndex ||
      a.barIndex - b.barIndex ||
      cmpFrac(a.beat.offset, b.beat.offset),
  );
  // Track reusable auxiliary voices created per (partIndex, staffIndex, barIndex)
  const auxVoicesByTarget = new Map<string, Array<{ voice: MsczVoiceIR; cursor: Rational }>>();

  for (const move of sortedMoves) {
    const part = parts[move.partIndex];
    if (!part) continue;
    const srcStaff = part.staves[move.srcStaffIndex];
    const dstStaffIdx = move.srcStaffIndex + move.staffMove;
    const dstStaff = part.staves[dstStaffIdx];
    if (!srcStaff || !dstStaff || srcStaff === dstStaff) {
      warnings.warn(
        'staff-move-oob',
        `第 ${move.barIndex + 1} 小节跨谱表偏移 <staffMove>${move.staffMove}</staffMove> 超出范围，已忽略`,
      );
      continue;
    }

    const srcMeasure = srcStaff.measures[move.barIndex];
    const dstMeasure = dstStaff.measures[move.barIndex];
    if (!srcMeasure || !dstMeasure) continue;

    const srcVoice = srcMeasure.voices.find((v) => v.voiceIndex === move.voiceIndex);
    if (!srcVoice) continue;
    const beatIdx = srcVoice.beats.indexOf(move.beat);
    if (beatIdx === -1) continue;

    // 1. Replace source beat with identical-duration rest (or remove if grace beat)
    if (move.beat.grace) {
      srcVoice.beats.splice(beatIdx, 1);
    } else {
      srcVoice.beats[beatIdx] = {
        offset: move.beat.offset,
        durationDenom: move.beat.durationDenom,
        dots: move.beat.dots,
        soundingDuration: move.beat.soundingDuration,
        tuplet: move.beat.tuplet ? { ...move.beat.tuplet } : undefined,
        isRest: true,
        notes: [],
      };
    }

    // 2. Insert moved chord into target staff at exact same (barIndex, offset)
    const dstVoice0 = dstMeasure.voices.find((v) => v.voiceIndex === 0);
    if (dstVoice0 && !move.beat.grace) {
      const matchIdx = dstVoice0.beats.findIndex(
        (b) =>
          !b.grace &&
          eqFrac(b.offset, move.beat.offset) &&
          eqFrac(b.soundingDuration, move.beat.soundingDuration) &&
          b.tuplet?.actual === move.beat.tuplet?.actual &&
          b.tuplet?.normal === move.beat.tuplet?.normal,
      );
      if (matchIdx !== -1) {
        const existing = dstVoice0.beats[matchIdx];
        if (existing.isRest) {
          dstVoice0.beats[matchIdx] = {
            ...move.beat,
            dynamic: move.beat.dynamic ?? existing.dynamic,
            hairpin: move.beat.hairpin ?? existing.hairpin,
            ottava: move.beat.ottava ?? existing.ottava,
            fermata: move.beat.fermata ?? existing.fermata,
            chordName: move.beat.chordName ?? existing.chordName,
            text: move.beat.text ?? existing.text,
          };
        } else {
          for (const n of move.beat.notes) {
            const dup = existing.notes.some(
              (en) => en.midi === n.midi && en.stringNumber === n.stringNumber,
            );
            if (!dup) existing.notes.push(n);
          }
          if (!existing.dynamic && move.beat.dynamic) existing.dynamic = move.beat.dynamic;
          if (!existing.hairpin && move.beat.hairpin) existing.hairpin = move.beat.hairpin;
          if (!existing.ottava && move.beat.ottava) existing.ottava = move.beat.ottava;
          if (!existing.fermata && move.beat.fermata) existing.fermata = move.beat.fermata;
          if (!existing.arpeggio && move.beat.arpeggio) existing.arpeggio = move.beat.arpeggio;
          if (!existing.chordName && move.beat.chordName) existing.chordName = move.beat.chordName;
          if (!existing.text && move.beat.text) existing.text = move.beat.text;
        }
        relocatedAny = true;
        continue;
      }
    }

    // For grace chords, insert right before a matching non-rest beat on target Voice 0 if present
    if (dstVoice0 && move.beat.grace) {
      const anchorIdx = dstVoice0.beats.findIndex(
        (b) => !b.grace && !b.isRest && eqFrac(b.offset, move.beat.offset),
      );
      if (anchorIdx !== -1) {
        dstVoice0.beats.splice(anchorIdx, 0, move.beat);
        relocatedAny = true;
        continue;
      }
    }

    // Otherwise place into a reusable auxiliary voice on target staff
    const key = `${move.partIndex}:${dstStaffIdx}:${move.barIndex}`;
    let auxList = auxVoicesByTarget.get(key);
    if (!auxList) {
      auxList = [];
      auxVoicesByTarget.set(key, auxList);
    }

    let slot = auxList.find((s) => cmpFrac(s.cursor, move.beat.offset) <= 0);
    if (!slot) {
      const maxVoiceIdx = dstMeasure.voices.reduce((max, v) => Math.max(max, v.voiceIndex), 0);
      const newVoice: MsczVoiceIR = { voiceIndex: maxVoiceIdx + 1, beats: [] };
      dstMeasure.voices.push(newVoice);
      slot = { voice: newVoice, cursor: ZERO };
      auxList.push(slot);
    }

    if (cmpFrac(move.beat.offset, slot.cursor) > 0) {
      const gap = subFrac(move.beat.offset, slot.cursor);
      const gapTuplet =
        move.beat.tuplet && !isPowerOfTwoFraction(gap) ? move.beat.tuplet : undefined;
      const gapRests = buildRestBeatsForDuration(slot.cursor, gap, gapTuplet);
      for (const rb of gapRests) slot.voice.beats.push(rb);
      slot.cursor = move.beat.offset;
    }

    slot.voice.beats.push(move.beat);
    if (!move.beat.grace) {
      slot.cursor = addFrac(slot.cursor, move.beat.soundingDuration);
    }
    relocatedAny = true;
  }

  return relocatedAny;
}

/** Pass 3b: Normalize voices, pad incomplete Voice 0 measures, and tally note counts. */
function finalizeMeasuresAndCounts(
  parts: MsczPartIR[],
  timeline: Timeline,
  warnings: WarningCollector,
): void {
  for (const part of parts) {
    let noteCount = 0;

    for (const staff of part.staves) {
      for (const measure of staff.measures) {
        const barLen = timeline.barLens[measure.barIndex] ?? frac(4, 4);
        const isUnlengthedAnacrusis =
          measure.barIndex === 0 &&
          Boolean(timeline.masterBars[0]?.isAnacrusis) &&
          !timeline.hasExplicitLen[0];

        // Ensure Voice 0 exists
        let voice0 = measure.voices.find((v) => v.voiceIndex === 0);
        if (!voice0) {
          voice0 = { voiceIndex: 0, beats: [] };
          measure.voices.unshift(voice0);
        }

        // Remove empty all-rest secondary voices (voiceIndex > 0)
        measure.voices = measure.voices.filter(
          (v) => v.voiceIndex === 0 || v.beats.some((b) => !b.isRest),
        );
        measure.voices.sort((a, b) => a.voiceIndex - b.voiceIndex);

        // If Voice 0 is all rests while a secondary voice has notes (e.g. cross-staff target bar),
        // promote the first non-rest voice to Voice 0 to avoid colliding bar rests.
        let promotedFromAux = false;
        if (voice0.beats.every((b) => b.isRest) && measure.voices.length > 1) {
          measure.voices.shift();
          measure.voices.forEach((v, idx) => {
            v.voiceIndex = idx;
          });
          voice0 = measure.voices[0];
          promotedFromAux = true;
        }

        // Fill completely empty Voice 0 with bar rests
        if (voice0.beats.length === 0) {
          voice0.beats = buildRestBeatsForDuration(ZERO, barLen);
        } else {
          // Verify Voice 0 total sounding duration against barLen
          let total = ZERO;
          for (const b of voice0.beats) {
            total = addFrac(total, b.soundingDuration);
          }

          const diff = cmpFrac(total, barLen);
          if (diff < 0 && !isUnlengthedAnacrusis) {
            const rem = subFrac(barLen, total);
            const lastBeat = voice0.beats[voice0.beats.length - 1];
            if (lastBeat?.tuplet && !isPowerOfTwoFraction(total)) {
              const padBeats = buildRestBeatsForDuration(total, rem, lastBeat.tuplet);
              for (const pb of padBeats) voice0.beats.push(pb);
            } else {
              const padBeats = buildRestBeatsForDuration(total, rem);
              for (const pb of padBeats) voice0.beats.push(pb);
            }
            if (!promotedFromAux) {
              warnings.warn(
                'short-bar',
                `「${part.name}」第 ${measure.barIndex + 1} 小节时值不足，已自动补齐休止符`,
              );
            }
          } else if (diff > 0) {
            warnings.warn(
              'long-bar',
              `「${part.name}」第 ${measure.barIndex + 1} 小节时值超出拍号长度`,
            );
          }
        }

        // If a secondary voice ends mid-tuplet, pad the trailing remainder with matching tuplet rests
        for (const v of measure.voices) {
          if (v.voiceIndex === 0 || v.beats.length === 0) continue;
          const lastBeat = v.beats[v.beats.length - 1];
          if (lastBeat.tuplet) {
            const endPos = addFrac(lastBeat.offset, lastBeat.soundingDuration);
            if (!isPowerOfTwoFraction(endPos) && cmpFrac(endPos, barLen) < 0) {
              const rem = subFrac(barLen, endPos);
              // Find smallest tuplet-scaled gap to reach next clean power-of-2 boundary or barLen
              const pad = buildRestBeatsForDuration(endPos, rem, lastBeat.tuplet);
              for (const pb of pad) v.beats.push(pb);
            }
          }
        }

        for (const v of measure.voices) {
          for (const b of v.beats) {
            if (!b.isRest) noteCount += b.notes.length;
          }
        }
      }
    }

    part.noteCount = noteCount;
  }
}

export function parseMscxXml(xml: string, sourceFileName: string): MsczScoreIR {
  const warnings = createWarningCollector();
  const root = parseXml(xml, { skipTags: SKIP_TAGS });

  const museScoreNode =
    root.tag === 'museScore' ? root : firstChild(root, 'museScore');
  if (!museScoreNode) {
    throw new Error('无效的 MuseScore XML：缺少 <museScore> 根节点。');
  }

  const mscxVersion =
    museScoreNode.attrs.version ?? childText(museScoreNode, 'programVersion') ?? '';

  const scoreNode = firstChild(museScoreNode, 'Score');
  if (!scoreNode) {
    throw new Error('无效的 MuseScore XML：缺少 <Score> 节点。');
  }

  // Index content <Staff id="N"> nodes
  const contentStaves = new Map<number, XmlNode>();
  let fallbackId = 1;
  for (const staffNode of childrenByTag(scoreNode, 'Staff')) {
    const idAttr = staffNode.attrs.id ? parseInt(staffNode.attrs.id, 10) : NaN;
    const id = Number.isFinite(idAttr) ? idAttr : fallbackId;
    fallbackId = Math.max(fallbackId, id + 1);
    contentStaves.set(id, staffNode);
  }

  const { title, subtitle, artist } = extractMetadata(scoreNode, contentStaves, sourceFileName);
  const partPlans = parsePartDefinitions(scoreNode, contentStaves);
  const timeline = buildTimeline(contentStaves);

  let hasPedals = false;
  let hasGraceNotes = false;
  const allStaffMoves: PendingStaffMove[] = [];

  const parts: MsczPartIR[] = partPlans.map((plan, partIdx) => {
    const staves: MsczStaffIR[] = plan.staves.map((staffPlan, staffIdx) => {
      const primaryNode = contentStaves.get(staffPlan.sourceStaffId);
      const pitchedNode =
        staffPlan.linkedPitchedStaffId !== undefined
          ? contentStaves.get(staffPlan.linkedPitchedStaffId)
          : undefined;
      // Resolve bar 0 <Capo> from either TAB or linked pitched staff before resolving frets
      const preCapo =
        staffPlan.capo ?? findBar0Capo(primaryNode) ?? findBar0Capo(pitchedNode);
      const effectivePlan =
        preCapo !== undefined ? { ...staffPlan, capo: preCapo } : staffPlan;

      const parsed = parseContentStaff(
        primaryNode,
        effectivePlan,
        timeline,
        partIdx,
        staffIdx,
        warnings,
      );

      if (parsed.hasPedals) hasPedals = true;
      if (parsed.hasGraceNotes) hasGraceNotes = true;
      for (const mv of parsed.staffMoves) allStaffMoves.push(mv);

      const capo = preCapo ?? parsed.capoFromBar0;

      // Linked Guitar TAB merging: pull clef, key, pedals, dynamics, hairpins, ottava, chords & text from linked pitched staff
      if (pitchedNode) {
        const pitchedParsed = parseContentStaff(
          pitchedNode,
          {
            kind: 'pitched',
            defaultClef: staffPlan.defaultClef,
          },
          timeline,
          partIdx,
          staffIdx,
          warnings,
        );
        if (pitchedParsed.hasPedals) hasPedals = true;
        mergeLinkedPitchedIntoTab(
          parsed.measures,
          pitchedParsed.measures,
          staffPlan.tuningHighToLow ?? DEFAULT_GUITAR_TUNING,
          capo ?? 0,
        );
      }

      const staffIR: MsczStaffIR = {
        sourceStaffId: staffPlan.sourceStaffId,
        kind: staffPlan.kind,
        showStandardNotation: staffPlan.showStandardNotation,
        showTablature: staffPlan.showTablature,
        defaultClef: staffPlan.defaultClef,
        measures: parsed.measures,
      };
      if (staffPlan.tuningHighToLow) staffIR.tuningHighToLow = staffPlan.tuningHighToLow;
      if (capo !== undefined && capo > 0) staffIR.capo = capo;
      return staffIR;
    });

    const isPercussion = plan.def.isPercussion;
    const hasTablature = !isPercussion && staves.some((s) => s.showTablature);
    const isStringed =
      !isPercussion &&
      (hasTablature || Boolean(plan.def.tuningHighToLow && plan.def.tuningHighToLow.length > 0));
    const stringCount =
      staves.find((s) => s.tuningHighToLow && s.tuningHighToLow.length > 0)?.tuningHighToLow
        ?.length ??
      plan.def.tuningHighToLow?.length ??
      0;

    const instrumentFamily = classifyInstrumentFamily(
      plan.def.program,
      isPercussion,
      isStringed,
      stringCount,
      plan.def.name,
    );
    const isTwoHandPiano = !isPercussion && !isStringed && !hasTablature && staves.length >= 2;
    const estimatedChannels = isPercussion ? 1 : isTwoHandPiano ? 4 : 2;

    const partIR: MsczPartIR = {
      index: partIdx,
      name: plan.def.name,
      shortName: plan.def.shortName,
      program: plan.def.program,
      isPercussion,
      isTwoHandPiano,
      instrumentFamily,
      noteCount: 0,
      estimatedChannels,
      staves,
    };
    if (plan.def.isTransposing) partIR.isTransposing = true;
    return partIR;
  });

  // Pass 3: Cross-staff relocation + measure completion & sanity checks
  const hasCrossStaff = relocateCrossStaffChords(parts, allStaffMoves, warnings);
  finalizeMeasuresAndCounts(parts, timeline, warnings);

  return {
    sourceFileName,
    mscxVersion,
    title,
    subtitle,
    artist,
    initialTempoBpm: timeline.initialTempoBpm,
    masterBars: timeline.masterBars,
    parts,
    hasRepeats: timeline.hasRepeats,
    hasPedals,
    hasGraceNotes,
    hasCrossStaff,
    parseWarnings: warnings.list,
  };
}
