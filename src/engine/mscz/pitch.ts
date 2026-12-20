import type { MsczClef } from './types';

const FIFTHS_LETTERS = ['F', 'C', 'G', 'D', 'A', 'E', 'B'] as const;
const NATURAL_PC: Record<string, number> = {
  C: 0,
  D: 2,
  E: 4,
  F: 5,
  G: 7,
  A: 9,
  B: 11,
};
const ALTER_TEXT = ['bb', 'b', '', '#', '##'] as const;
const CHROMATIC_SHARP = [
  'C',
  'C#',
  'D',
  'D#',
  'E',
  'F',
  'F#',
  'G',
  'G#',
  'A',
  'A#',
  'B',
] as const;

export function pitchAndTpcToAlphaTex(pitch: number, tpc?: number): string {
  const midi = Math.max(0, Math.min(127, Math.round(pitch)));

  if (tpc !== undefined && Number.isInteger(tpc) && tpc >= -1 && tpc <= 33) {
    const idx = tpc + 1;
    const letter = FIFTHS_LETTERS[idx % 7];
    const alterIdx = Math.floor(idx / 7);
    const alter = alterIdx - 2;
    const diff = midi - NATURAL_PC[letter] - alter;
    if (diff % 12 === 0) {
      const octave = diff / 12 - 1;
      // alphaTex parses '-' as accidental ForceNone, so negative octaves are invalid
      if (octave >= 0) {
        return `${letter}${ALTER_TEXT[alterIdx]}${octave}`;
      }
    }
  }

  if (midi === 11) return 'Cb0';
  if (midi === 10) return 'Cbb0';
  const pc = ((midi % 12) + 12) % 12;
  const octave = Math.max(0, Math.floor(midi / 12) - 1);
  return `${CHROMATIC_SHARP[pc]}${octave}`;
}

const KEY_FIFTHS_NAMES = [
  'Cb',
  'Gb',
  'Db',
  'Ab',
  'Eb',
  'Bb',
  'F',
  'C',
  'G',
  'D',
  'A',
  'E',
  'B',
  'F#',
  'C#',
] as const;

export function keyFifthsToAlphaTex(fifths: number): string {
  const clamped = Number.isFinite(fifths)
    ? Math.max(-7, Math.min(7, Math.trunc(fifths)))
    : 0;
  return KEY_FIFTHS_NAMES[clamped + 7];
}

export function normalizeMuseScoreClef(raw?: string): MsczClef {
  if (!raw) return 'G2';
  const s = raw.trim().toUpperCase();
  if (!s) return 'G2';
  if (s.startsWith('PERC') || s.startsWith('TAB') || s === 'NEUTRAL' || s === 'N') {
    return 'neutral';
  }
  if (s.startsWith('F') || s === 'BASS') return 'F4';
  if (s.startsWith('C4') || s.startsWith('C5') || s === 'TENOR') return 'C4';
  if (s.startsWith('C') || s === 'ALTO') return 'C3';
  if (s.startsWith('G') || s === 'TREBLE') return 'G2';
  return 'G2';
}

// Exact General MIDI program (0..127) identifiers accepted by alphaTab \instrument
const GM_ALPHATEX_NAMES: readonly string[] = [
  'acousticgrandpiano',
  'brightacousticpiano',
  'electricgrandpiano',
  'honkytonkpiano',
  'electricpiano1',
  'electricpiano2',
  'harpsichord',
  'clavinet',
  'celesta',
  'glockenspiel',
  'musicbox',
  'vibraphone',
  'marimba',
  'xylophone',
  'tubularbells',
  'dulcimer',
  'drawbarorgan',
  'percussiveorgan',
  'rockorgan',
  'churchorgan',
  'reedorgan',
  'accordion',
  'harmonica',
  'tangoaccordion',
  'acousticguitarnylon',
  'acousticguitarsteel',
  'electricguitarjazz',
  'electricguitarclean',
  'electricguitarmuted',
  'overdrivenguitar',
  'distortionguitar',
  'guitarharmonics',
  'acousticbass',
  'electricbassfinger',
  'electricbasspick',
  'fretlessbass',
  'slapbass1',
  'slapbass2',
  'synthbass1',
  'synthbass2',
  'violin',
  'viola',
  'cello',
  'contrabass',
  'tremolostrings',
  'pizzicatostrings',
  'orchestralharp',
  'timpani',
  'stringensemble1',
  'stringensemble2',
  'synthstrings1',
  'synthstrings2',
  'choiraahs',
  'voiceoohs',
  'synthvoice',
  'orchestrahit',
  'trumpet',
  'trombone',
  'tuba',
  'mutedtrumpet',
  'frenchhorn',
  'brasssection',
  'synthbrass1',
  'synthbrass2',
  'sopranosax',
  'altosax',
  'tenorsax',
  'baritonesax',
  'oboe',
  'englishhorn',
  'bassoon',
  'clarinet',
  'piccolo',
  'flute',
  'recorder',
  'panflute',
  'blownbottle',
  'shakuhachi',
  'whistle',
  'ocarina',
  'lead1square',
  'lead2sawtooth',
  'lead3calliope',
  'lead4chiff',
  'lead5charang',
  'lead6voice',
  'lead7fifths',
  'lead8bassandlead',
  'pad1newage',
  'pad2warm',
  'pad3polysynth',
  'pad4choir',
  'pad5bowed',
  'pad6metallic',
  'pad7halo',
  'pad8sweep',
  'fx1rain',
  'fx2soundtrack',
  'fx3crystal',
  'fx4atmosphere',
  'fx5brightness',
  'fx6goblins',
  'fx7echoes',
  'fx8scifi',
  'sitar',
  'banjo',
  'shamisen',
  'koto',
  'kalimba',
  'bagpipe',
  'fiddle',
  'shanai',
  'tinklebell',
  'agogo',
  'steeldrums',
  'woodblock',
  'taikodrum',
  'melodictom',
  'synthdrum',
  'reversecymbal',
  'guitarfretnoise',
  'breathnoise',
  'seashore',
  'birdtweet',
  'telephonering',
  'helicopter',
  'applause',
  'gunshot',
];

export function gmProgramToAlphaTex(program: number): string {
  const idx = Number.isFinite(program)
    ? Math.max(0, Math.min(127, Math.trunc(program)))
    : 0;
  return GM_ALPHATEX_NAMES[idx];
}

// Verified against @coderline/alphatab@1.9.0 `\articulation defaults`
const DRUM_ARTICULATIONS: Readonly<Record<number, string>> = {
  // Core 23 drum-kit notes (MIDI 35..57)
  35: 'kickhit',
  36: 'kickhit2',
  37: 'snaresidestick',
  38: 'snarehit',
  39: 'handclaphit',
  40: 'electricsnarehit',
  41: 'lowfloortomhit',
  42: 'hihatclosed',
  43: 'verylowtomhit',
  44: 'pedalhihathit',
  45: 'lowtomhit',
  46: 'hihatopen',
  47: 'midtomhit',
  48: 'hightomhit',
  49: 'crashhighhit',
  50: 'highfloortomhit',
  51: 'ridemiddle',
  52: 'chinahit',
  53: 'ridebell',
  54: 'tambourinehit',
  55: 'splashhit',
  56: 'cowbellmediumhit',
  57: 'crashmediumhit',
  // Extended GM percussion supported natively by alphaTab defaults
  58: 'vibraslaphit',
  59: 'rideedge2',
  60: 'bongohighhit',
  61: 'bongolowhit',
  62: 'congahighmute',
  63: 'congahighhit',
  64: 'congalowhit',
  65: 'timbalehighhit',
  66: 'timbalelowhit',
  67: 'agogohighhit',
  68: 'agogolowhit',
  69: 'cabasahit',
  70: 'leftmaracahit',
  71: 'whistlehighhit',
  72: 'whistlelowhit',
  73: 'guirohit',
  74: 'guiroscrapreturn',
  75: 'claveshit',
  76: 'woodblockhighhit',
  77: 'woodblocklowhit',
  78: 'cuicamute',
  79: 'cuicaopen',
  80: 'trianglemute',
  81: 'trianglehit',
  82: 'shakerhit',
  83: 'jinglebellhit',
  84: 'belltreehit',
  85: 'castanetshit',
  86: 'surdohit',
  87: 'surdomute',
};

const DRUM_FALLBACK_OVERRIDES: Readonly<Record<number, string>> = {
  31: 'snaresidestick',
  91: 'snarehit',
  92: 'hihatopen',
  93: 'ridemiddle',
  94: 'ridemiddle',
  95: 'splashhit',
  96: 'chinahit',
  97: 'crashhighhit',
  98: 'crashmediumhit',
  99: 'cowbellmediumhit',
  100: 'cowbellmediumhit',
  101: 'cowbellmediumhit',
  102: 'cowbellmediumhit',
  103: 'cowbellmediumhit',
};

export function midiToDrumArticulation(midi: number): {
  name: string;
  exact: boolean;
} {
  const key = Math.round(midi);
  const exactName = DRUM_ARTICULATIONS[key];
  if (exactName) {
    return { name: exactName, exact: true };
  }
  const override = DRUM_FALLBACK_OVERRIDES[key];
  if (override) {
    return { name: override, exact: false };
  }
  if (key < 35) return { name: 'kickhit', exact: false };
  return { name: 'snarehit', exact: false };
}

const VALID_DYNAMICS = new Set([
  'pppppp',
  'ppppp',
  'pppp',
  'ppp',
  'pp',
  'p',
  'mp',
  'mf',
  'f',
  'ff',
  'fff',
  'ffff',
  'fffff',
  'ffffff',
  'sf',
  'sfp',
  'sfpp',
  'fp',
  'rf',
  'rfz',
  'sfz',
  'sffz',
  'fz',
  'n',
  'pf',
  'sfzp',
]);

const DYNAMIC_FALLBACKS: Readonly<Record<string, string>> = {
  m: 'mf',
  r: 'rf',
  sff: 'sffz',
};

export function normalizeDynamic(raw?: string): string | undefined {
  if (!raw) return undefined;
  const s = raw.trim().toLowerCase();
  if (!s) return undefined;
  if (VALID_DYNAMICS.has(s)) return s;
  if (DYNAMIC_FALLBACKS[s]) return DYNAMIC_FALLBACKS[s];
  if (/^p{7,}$/.test(s)) return 'pppppp';
  if (/^f{7,}$/.test(s)) return 'ffffff';
  return undefined;
}

export function resolveTabStringAndFret(
  pitch: number,
  tuningHighToLow: readonly number[],
  capo: number,
  rawString?: number,
  rawFret?: number,
): { stringNumber: number; fret: number } {
  const n = tuningHighToLow.length;
  if (n === 0) return { stringNumber: 1, fret: 0 };

  const effCapo = Number.isFinite(capo) ? Math.max(0, Math.trunc(capo)) : 0;

  if (
    rawString !== undefined &&
    rawFret !== undefined &&
    Number.isInteger(rawString) &&
    Number.isInteger(rawFret) &&
    rawString >= 0 &&
    rawString < n &&
    rawFret >= 0
  ) {
    if (tuningHighToLow[rawString] + rawFret + effCapo === pitch) {
      return { stringNumber: rawString + 1, fret: rawFret };
    }
    const revIdx = n - 1 - rawString;
    if (tuningHighToLow[revIdx] + rawFret + effCapo === pitch) {
      return { stringNumber: revIdx + 1, fret: rawFret };
    }
  }

  let bestString = -1;
  let bestFret = Infinity;
  for (let i = 0; i < n; i++) {
    const fret = pitch - (tuningHighToLow[i] + effCapo);
    if (fret >= 0 && fret <= 24 && fret < bestFret) {
      bestFret = fret;
      bestString = i;
    }
  }
  if (bestString !== -1) {
    return { stringNumber: bestString + 1, fret: bestFret };
  }

  // Fallback when pitch is outside frets 0..24 on all strings: choose closest feasible fret >= 0
  let fallbackIdx = n - 1;
  let minDist = Infinity;
  for (let i = 0; i < n; i++) {
    const open = tuningHighToLow[i] + effCapo;
    const fret = pitch - open;
    const dist = fret < 0 ? -fret + 100 : fret;
    if (dist < minDist) {
      minDist = dist;
      fallbackIdx = i;
    }
  }
  const fallbackFret = Math.max(0, pitch - (tuningHighToLow[fallbackIdx] + effCapo));
  return { stringNumber: fallbackIdx + 1, fret: fallbackFret };
}

const MAJOR_SCALE_OFFSETS = [0, 2, 4, 5, 7, 9, 11] as const;

export function computeTrillTargetMidi(midi: number, keyFifths: number): number {
  const clampedFifths = Number.isFinite(keyFifths)
    ? Math.max(-7, Math.min(7, Math.trunc(keyFifths)))
    : 0;
  const tonic = (((clampedFifths * 7) % 12) + 12) % 12;
  const scale = new Set<number>(
    MAJOR_SCALE_OFFSETS.map((offset) => (tonic + offset) % 12),
  );
  const pc = ((Math.round(midi) % 12) + 12) % 12;
  const step = scale.has((pc + 1) % 12) ? 1 : 2;
  return Math.min(127, Math.round(midi) + step);
}
