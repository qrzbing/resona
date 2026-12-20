import type { InstrumentFamily } from '../../types';

/** Exact rational fraction in whole-note units (e.g. quarter = 1/4, eighth triplet = 1/12). */
export interface Rational {
  num: number;
  den: number;
}

export type MsczStaffKind = 'pitched' | 'tablature' | 'percussion';
export type MsczClef = 'G2' | 'F4' | 'C3' | 'C4' | 'neutral';
export type MsczGraceKind = 'acciaccatura' | 'appoggiatura';
export type MsczOttavaKind = '8va' | '8vb' | '15ma' | '15mb';
export type MsczHairpinKind = 'crescendo' | 'decrescendo';
export type MsczArpeggioKind = 'up' | 'down';
export type MsczFermataKind = 'short' | 'medium' | 'long';
export type MsczOrnamentKind = 'trill' | 'umordent' | 'lmordent' | 'turn' | 'iturn';
export type MsczJumpKind =
  | 'segno'
  | 'coda'
  | 'fine'
  | 'dacapo'
  | 'dacapoalfine'
  | 'dacapoalcoda'
  | 'dalsegno'
  | 'dalsegnoalfine'
  | 'dalsegnoalcoda'
  | 'dacoda';

export interface MsczNoteIR {
  /** Sounding MIDI pitch (0..127). */
  midi: number;
  /** MuseScore Tonal Pitch Class (-1..33), when present. */
  tpc?: number;
  /** Pre-resolved scientific pitch name (e.g. "Cb4", "F##5") for pitched staves. */
  pitchName?: string;
  /** Guitar/bass 1-based high-to-low alphaTex string number (1 = highest string). */
  stringNumber?: number;
  /** Guitar/bass fret (>= 0). */
  fret?: number;
  /** Percussion alphaTex articulation identifier (e.g. "kickhit", "hihatclosed"). */
  drumArticulation?: string;
  /** True when tied from a preceding note of the same pitch. */
  isTieDestination?: boolean;
  /** Optional slur start/end IDs (e.g. "s1"). */
  slurOriginIds?: string[];
  slurDestIds?: string[];
  /** Articulations & techniques (note-level in alphaTex). */
  staccato?: boolean;
  tenuto?: boolean;
  accent?: boolean;
  heavyAccent?: boolean;
  ghost?: boolean;
  dead?: boolean;
  palmMute?: boolean;
  hammerPull?: boolean;
  slideOut?: 'shift' | 'legato';
  ornament?: MsczOrnamentKind;
  /** Upper MIDI pitch for trill when ornament === 'trill'. */
  trillTargetMidi?: number;
}

export interface MsczBeatIR {
  /** Start offset within the measure (whole-note units). */
  offset: Rational;
  /** Written base duration denominator: 1, 2, 4, 8, 16, 32, 64. */
  durationDenom: number;
  /** Dots count: 0, 1, or 2. */
  dots: number;
  /** Effective sounding duration in whole-note units (0 for grace notes). */
  soundingDuration: Rational;
  /** Optional tuplet ratio (e.g. { actual: 3, normal: 2 }). */
  tuplet?: { actual: number; normal: number };
  /** True for rests (notes array empty). */
  isRest: boolean;
  notes: MsczNoteIR[];
  /** Optional grace-note kind (precedes next main beat without consuming measure time). */
  grace?: MsczGraceKind;
  /** Beat-level dynamics, hairpins, ottava, pedals, annotations. */
  dynamic?: string;
  hairpin?: MsczHairpinKind;
  ottava?: MsczOttavaKind;
  arpeggio?: MsczArpeggioKind;
  fermata?: MsczFermataKind;
  tremoloMarks?: 1 | 2 | 3;
  chordName?: string;
  text?: string;
  /** Beat-aligned pedal flags applied during emission when aligned to Voice 0 onset/end. */
  pedalDown?: boolean;
  pedalUp?: boolean;
  pedalEnd?: boolean;
}

export interface MsczVoiceIR {
  voiceIndex: number;
  beats: MsczBeatIR[];
}

export interface MsczPedalMarkerIR {
  /** Ratio position within the measure in [0, 1]. */
  ratio: number;
  type: 'down' | 'up';
}

export interface MsczStaffMeasureIR {
  barIndex: number;
  /** Clef effective at this bar (set on bar 0 and when clef changes). */
  clef?: MsczClef;
  /** Key signature in circle-of-fifths (-7..+7), set on bar 0 and when key changes. */
  keyFifths?: number;
  voices: MsczVoiceIR[];
  /** Bar-level sustain pedal events (ratios in [0, 1]). */
  pedals: MsczPedalMarkerIR[];
}

export interface MsczMasterBarIR {
  barIndex: number;
  /** Time signature (set on bar 0 and when time signature changes). */
  timeSig?: { num: number; den: number; common?: boolean; cut?: boolean };
  /** Actual measure length in whole-note units (honors pickup/irregular Measure@len). */
  actualLength: Rational;
  /** True for incomplete opening pickup bar (`\ac`). */
  isAnacrusis?: boolean;
  /** Tempo change in BPM (converted from MuseScore QPS * 60). */
  tempoBpm?: number;
  tempoText?: string;
  /** Section / rehearsal mark text. */
  sectionMarker?: string;
  sectionText?: string;
  /** Repeats, voltas, barlines, jumps. */
  isRepeatStart?: boolean;
  /** Repeat count (>= 2) when measure ends a repeat section. */
  repeatCount?: number;
  /** 1-based volta ending numbers covering this bar, e.g. [1] or [1, 2]. */
  voltaEndings?: number[];
  isDoubleBar?: boolean;
  jumps?: MsczJumpKind[];
}

export interface MsczStaffIR {
  /** Original 1-based MuseScore Staff id. */
  sourceStaffId: number;
  kind: MsczStaffKind;
  /** True when merged from linked pitched + tablature staves in the same Part. */
  showStandardNotation: boolean;
  showTablature: boolean;
  defaultClef: MsczClef;
  /** High-to-low open string MIDI pitches for guitar/bass tablature (e.g. [64,59,55,50,45,40]). */
  tuningHighToLow?: number[];
  capo?: number;
  measures: MsczStaffMeasureIR[];
}

export interface MsczPartIR {
  index: number;
  name: string;
  shortName: string;
  /** GM program 0..127 (0 for piano / percussion). */
  program: number;
  isPercussion: boolean;
  isTwoHandPiano: boolean;
  instrumentFamily: InstrumentFamily;
  /** True if original instrument was transposing (imported at concert pitch). */
  isTransposing?: boolean;
  noteCount: number;
  estimatedChannels: number;
  staves: MsczStaffIR[];
}

export interface MsczScoreIR {
  sourceFileName: string;
  mscxVersion: string;
  title: string;
  subtitle: string;
  artist: string;
  initialTempoBpm: number;
  masterBars: MsczMasterBarIR[];
  parts: MsczPartIR[];
  hasRepeats: boolean;
  hasPedals: boolean;
  hasGraceNotes: boolean;
  hasCrossStaff: boolean;
  parseWarnings: string[];
}
