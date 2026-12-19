import type { ScoreRecord } from '../types';
import SCORE_MOONLIKE_SMILE from '../../scores/皎洁的笑颜.atex?raw';
import SCORE_WRATHFUL_GOLD from '../../scores/流金的烈怒.atex?raw';
import SCORE_RONDEAU from '../../scores/花与剑的轮舞.atex?raw';
import SCORE_ORDER_IN_CHAOS from '../../scores/方寸颠倒.atex?raw';
import SCORE_WIND_FAREWELL from '../../scores/风息的离别诗.atex?raw';
import SCORE_TRIUMPH_ICE from '../../scores/冰湖上的凯旋礼.atex?raw';

const PRESET_BASE_TIME = 1797613800000; // 2026-12-19, descending updatedAt preserves default display order

/**
 * 内置预置曲谱列表（首曲为默认打开曲目）。
 * `src/data/db.ts` 会在首次打开页面或 `updatedAt`/`presetKey` 变化时自动写入本地曲库。
 */
export const PRESET_SCORES: ScoreRecord[] = [
  {
    id: 'preset-moonlike-smile',
    presetKey: 'moonlike-smile-v1',
    title: '皎洁的笑颜 (Moonlike Smile)',
    alphaTex: SCORE_MOONLIKE_SMILE.trim(),
    notesMarkdown: '',
    sourceFileName: '皎洁的笑颜.atex',
    isPreset: true,
    createdAt: PRESET_BASE_TIME + 6000,
    updatedAt: PRESET_BASE_TIME + 6000,
  },
  {
    id: 'preset-wrathful-streaming-gold',
    presetKey: 'wrathful-streaming-gold-v1',
    title: '流金的烈怒 (Wrathful Streaming Gold)',
    alphaTex: SCORE_WRATHFUL_GOLD.trim(),
    notesMarkdown: '',
    sourceFileName: '流金的烈怒.atex',
    isPreset: true,
    createdAt: PRESET_BASE_TIME + 5000,
    updatedAt: PRESET_BASE_TIME + 5000,
  },
  {
    id: 'preset-rondeau-fleurs-rapieres',
    presetKey: 'rondeau-fleurs-rapieres-v1',
    title: '花与剑的轮舞 (Rondeau des fleurs et des rapieres)',
    alphaTex: SCORE_RONDEAU.trim(),
    notesMarkdown: '',
    sourceFileName: '花与剑的轮舞.atex',
    isPreset: true,
    createdAt: PRESET_BASE_TIME + 4000,
    updatedAt: PRESET_BASE_TIME + 4000,
  },
  {
    id: 'preset-order-in-chaos',
    presetKey: 'order-in-chaos-v1',
    title: '方寸颠倒 (Order in Chaos)',
    alphaTex: SCORE_ORDER_IN_CHAOS.trim(),
    notesMarkdown: '',
    sourceFileName: '方寸颠倒.atex',
    isPreset: true,
    createdAt: PRESET_BASE_TIME + 3000,
    updatedAt: PRESET_BASE_TIME + 3000,
  },
  {
    id: 'preset-wind-farewell',
    presetKey: 'wind-farewell-v1',
    title: '风息的离别诗',
    alphaTex: SCORE_WIND_FAREWELL.trim(),
    notesMarkdown: '',
    sourceFileName: '风息的离别诗.atex',
    isPreset: true,
    createdAt: PRESET_BASE_TIME + 2000,
    updatedAt: PRESET_BASE_TIME + 2000,
  },
  {
    id: 'preset-triumph-on-the-ice',
    presetKey: 'triumph-on-the-ice-v1',
    title: '冰湖的凯旋礼 (Triumph on the Ice)',
    alphaTex: SCORE_TRIUMPH_ICE.trim(),
    notesMarkdown: '',
    sourceFileName: '冰湖上的凯旋礼.atex',
    isPreset: true,
    createdAt: PRESET_BASE_TIME + 1000,
    updatedAt: PRESET_BASE_TIME + 1000,
  },
];

export const BLANK_SCORE_TEMPLATE = `\\title "新建钢琴练习"
\\tempo 80
\\track "Piano"
  \\instrument acousticgrandpiano
  \\staff {score}
  \\tuning piano
  \\clef G2
  \\ts (4 4)

  C5.4{ch "C"} D5.4 E5.4 F5.4 | G5.2 E5.2 |

  \\staff {score}
  \\tuning piano
  \\clef F4

  :1 C3 | G2 |`;

export const BLANK_DUET_TEMPLATE = `\\title "新建双钢琴合奏"
\\tempo 84
\\track ("Piano 1" "P1")
  \\instrument acousticgrandpiano
  \\staff {score}
  \\tuning piano
  \\clef G2
  \\ts (4 4)

  E5.4{ch "C"} F5.4 G5.4 A5.4 | G5.2 E5.2 |

  \\staff {score}
  \\tuning piano
  \\clef F4

  (C4 E4).2{spd spe} (C4 G4).2{spd spe} | (B3 G4).1{spd spe} |

\\track ("Piano 2" "P2")
  \\instrument acousticgrandpiano
  \\staff {score}
  \\tuning piano
  \\clef G2

  C4.8 G4.8 E4.8 G4.8 C4.8 G4.8 E4.8 G4.8 | B3.8 G4.8 D4.8 G4.8 B3.8 G4.8 D4.8 G4.8 |

  \\staff {score}
  \\tuning piano
  \\clef F4

  C3.1{spd spe} | G2.1{spd spe} |`;

export const BLANK_BAND_TEMPLATE = `\\title "新建吉他与乐队合奏"
\\tempo 96
\\track ("Piano" "Pno")
  \\instrument acousticgrandpiano
  \\staff {score}
  \\tuning piano
  \\clef G2
  \\ks G
  \\ts (4 4)

  B4.4 D5.4 G5.4 D5.4 | A4.4 D5.4 F#5.2 |

  \\staff {score}
  \\tuning piano
  \\clef F4
  \\ks G

  (G2 D3 B3).1{spd spe} | (D2 A2 F#3).1{spd spe} |

\\track ("Acoustic Guitar" "Gtr")
  \\instrument acousticguitarsteel
  \\staff {score tabs}
  \\tuning (E4 B3 G3 D3 A2 E2)
  \\ks G
  \\chord ("G" 3 0 0 0 2 3)
  \\chord ("D" 2 3 2 0 x x)

  :8 3.6{ch "G"} 0.4 0.3 0.2 3.1 0.2 0.3 0.4 |
  0.4{ch "D"} 2.3 3.2 2.1 3.2 2.3 0.4 2.3 |

\\track ("Bass" "Bs")
  \\instrument electricbassfinger
  \\staff {score tabs}
  \\tuning (G2 D2 A1 E1)
  \\clef F4
  \\ks G

  3.4.2 0.2.2 | 0.2.2 0.3.2 |

\\track ("Drums" "Dr")
  \\instrument percussion
  \\staff {score}
  \\clef neutral
  \\articulation defaults

  :8 (kickhit hihatclosed).8 hihatclosed.8 (snarehit hihatclosed).8 hihatclosed.8 (kickhit hihatclosed).8 hihatclosed.8 (snarehit hihatclosed).8 hihatclosed.8 |
  (kickhit hihatclosed).8 hihatclosed.8 (snarehit hihatclosed).8 hihatclosed.8 (kickhit hihatclosed).8 hihatclosed.8 (snarehit hihatclosed).8 hihatclosed.8 |`;
