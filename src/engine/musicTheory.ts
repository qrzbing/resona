import type { BeatSyncEntry, NoteSyncEntry, SolfegeMode } from '../types';

const SHARP_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLAT_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];

const SHARP_DISPLAY = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const FLAT_DISPLAY = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'];

// KeySignature (-7..+7) -> Major tonic pitch class (0=C .. 11=B)
const KS_MAJOR_TONIC: Record<number, number> = {
  [-7]: 11, // Cb
  [-6]: 6,  // Gb
  [-5]: 1,  // Db
  [-4]: 8,  // Ab
  [-3]: 3,  // Eb
  [-2]: 10, // Bb
  [-1]: 5,  // F
  0: 0,     // C
  1: 7,     // G
  2: 2,     // D
  3: 9,     // A
  4: 4,     // E
  5: 11,    // B
  6: 6,     // F#
  7: 1,     // C#
};

const KS_MAJOR_NAME: Record<number, string> = {
  [-7]: 'C♭ 大调 (7降)',
  [-6]: 'G♭ 大调 (6降)',
  [-5]: 'D♭ 大调 (5降)',
  [-4]: 'A♭ 大调 (4降)',
  [-3]: 'E♭ 大调 (3降)',
  [-2]: 'B♭ 大调 (2降)',
  [-1]: 'F 大调 (1降)',
  0: 'C 大调',
  1: 'G 大调 (1升)',
  2: 'D 大调 (2升)',
  3: 'A 大调 (3升)',
  4: 'E 大调 (4升)',
  5: 'B 大调 (5升)',
  6: 'F♯ 大调 (6升)',
  7: 'C♯ 大调 (7升)',
};

const KS_MINOR_NAME: Record<number, string> = {
  [-7]: 'A♭ 小调 (7降)',
  [-6]: 'E♭ 小调 (6降)',
  [-5]: 'B♭ 小调 (5降)',
  [-4]: 'F 小调 (4降)',
  [-3]: 'C 小调 (3降)',
  [-2]: 'G 小调 (2降)',
  [-1]: 'D 小调 (1降)',
  0: 'A 小调',
  1: 'E 小调 (1升)',
  2: 'B 小调 (2升)',
  3: 'F♯ 小调 (3升)',
  4: 'C♯ 小调 (4升)',
  5: 'G♯ 小调 (5升)',
  6: 'D♯ 小调 (6升)',
  7: 'A♯ 小调 (7升)',
};

const SOLFEGE_SHARP: Array<{ solfege: string; jianpu: string }> = [
  { solfege: 'Do', jianpu: '1' },
  { solfege: 'Di', jianpu: '♯1' },
  { solfege: 'Re', jianpu: '2' },
  { solfege: 'Ri', jianpu: '♯2' },
  { solfege: 'Mi', jianpu: '3' },
  { solfege: 'Fa', jianpu: '4' },
  { solfege: 'Fi', jianpu: '♯4' },
  { solfege: 'Sol', jianpu: '5' },
  { solfege: 'Si', jianpu: '♯5' },
  { solfege: 'La', jianpu: '6' },
  { solfege: 'Li', jianpu: '♯6' },
  { solfege: 'Ti', jianpu: '7' },
];

const SOLFEGE_FLAT: Array<{ solfege: string; jianpu: string }> = [
  { solfege: 'Do', jianpu: '1' },
  { solfege: 'Ra', jianpu: '♭2' },
  { solfege: 'Re', jianpu: '2' },
  { solfege: 'Me', jianpu: '♭3' },
  { solfege: 'Mi', jianpu: '3' },
  { solfege: 'Fa', jianpu: '4' },
  { solfege: 'Se', jianpu: '♭5' },
  { solfege: 'Sol', jianpu: '5' },
  { solfege: 'Le', jianpu: '♭6' },
  { solfege: 'La', jianpu: '6' },
  { solfege: 'Te', jianpu: '♭7' },
  { solfege: 'Ti', jianpu: '7' },
];

export function midiToScientific(midi: number, keySignature = 0, pretty = true): string {
  const pc = ((midi % 12) + 12) % 12;
  const octave = Math.floor(midi / 12) - 1;
  const useFlats = keySignature < 0;
  const names = pretty
    ? useFlats
      ? FLAT_DISPLAY
      : SHARP_DISPLAY
    : useFlats
      ? FLAT_NAMES
      : SHARP_NAMES;
  return `${names[pc]}${octave}`;
}

/**
 * Prefer spelling written explicitly in alphaTex token (e.g. "Cb6", "Fb5", "G#2")
 * when available; otherwise fall back to key-signature-aware spelling.
 */
export function noteDisplayName(note: NoteSyncEntry, keySignature = 0): string {
  const m = note.rawText.match(/^([A-Ga-g])([#b]{1,2})?(\d)/);
  if (m) {
    const letter = m[1].toUpperCase();
    const acc = m[2] ? m[2].replace(/#/g, '♯').replace(/b/g, '♭') : '';
    return `${letter}${acc}${m[3]}`;
  }
  return midiToScientific(note.midi, keySignature, true);
}

export function midiToSolfege(
  midi: number,
  keySignature: number,
  keySignatureType: number,
  mode: SolfegeMode,
): { solfege: string; jianpu: string } {
  const pc = ((midi % 12) + 12) % 12;
  let interval = pc;
  if (mode === 'movable') {
    const majorTonic = KS_MAJOR_TONIC[keySignature] ?? 0;
    // In minor keys, relative major's tonic keeps La=6 / Do=1 convention familiar to Chinese Jianpu learners
    const tonic = keySignatureType === 1 ? majorTonic : majorTonic;
    interval = (pc - tonic + 12) % 12;
  }
  const table = keySignature < 0 ? SOLFEGE_FLAT : SOLFEGE_SHARP;
  return table[interval];
}

export function formatKeySignature(ks: number, ksType: number): string {
  if (ksType === 1) {
    return KS_MINOR_NAME[ks] ?? 'A 小调';
  }
  return KS_MAJOR_NAME[ks] ?? 'C 大调';
}

export function formatDurationLabel(beat: BeatSyncEntry): string {
  const baseMap: Record<number, string> = {
    [-4]: '倍全音符',
    [-2]: '二倍全音符',
    1: '全音符 (.1)',
    2: '二分音符 (.2)',
    4: '四分音符 (.4)',
    8: '八分音符 (.8)',
    16: '十六分音符 (.16)',
    32: '三十二分音符 (.32)',
    64: '六十四分音符 (.64)',
  };
  let label = baseMap[beat.durationValue] ?? `${beat.durationValue}分音符`;
  if (beat.dots === 1) label = `附点${label}`;
  else if (beat.dots === 2) label = `复附点${label}`;
  if (beat.tupletNumerator > 0 && beat.tupletDenominator > 0) {
    label = `${label} · ${beat.tupletNumerator}连音`;
  }
  if (beat.isRest) {
    label = `休止 · ${label}`;
  }
  return label;
}

export function formatClefLabel(clef: number, staffIndex: number, isTwoHandPiano: boolean): string {
  // alphaTab Clef enum: Neutral=0, C3=1, C4=2, F4=3, G2=4
  if (isTwoHandPiano) {
    if (staffIndex === 0) return '右手 · 高音谱号';
    if (staffIndex === 1) return '左手 · 低音谱号';
  }
  switch (clef) {
    case 4:
      return '高音谱号 (G2)';
    case 3:
      return '低音谱号 (F4)';
    case 1:
      return '中音谱号 (C3)';
    case 2:
      return '次中音谱号 (C4)';
    default:
      return `谱表 ${staffIndex + 1}`;
  }
}

export function isBlackKey(midi: number): boolean {
  const pc = ((midi % 12) + 12) % 12;
  return pc === 1 || pc === 3 || pc === 6 || pc === 8 || pc === 10;
}
