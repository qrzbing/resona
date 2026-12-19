import type { ScoreRecord } from '../types';
import SCORE_MOONLIKE_SMILE from '../../scores/皎洁的笑颜.atex?raw';
import SCORE_WRATHFUL_GOLD from '../../scores/流金的烈怒.atex?raw';
import SCORE_RONDEAU from '../../scores/花与剑的轮舞.atex?raw';
import SCORE_ORDER_IN_CHAOS from '../../scores/方寸颠倒.atex?raw';
import SCORE_WIND_FAREWELL from '../../scores/风息的离别诗.atex?raw';
import SCORE_TRIUMPH_ICE from '../../scores/冰湖上的凯旋礼.atex?raw';
import SCORE_CANON_TWO_PIANOS from '../../scores/卡农_双钢琴.atex?raw';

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
  {
    id: 'preset-canon-two-pianos',
    presetKey: 'canon-two-pianos-v1',
    title: '卡农 · 双钢琴联弹 (Canon in D · Two Pianos)',
    alphaTex: SCORE_CANON_TWO_PIANOS.trim(),
    notesMarkdown:
      '## 双钢琴 / 多声部玩法指南\n\n- **切换视图**：点击五线谱顶部的 `总谱`、`Piano 1`、`Piano 2` 可随时在双钢琴总谱与单人分谱间切换。\n- **一键静音 / 独奏**：点声部芯片右侧的喇叭图标，或展开底部「声部与等待」面板调节各钢琴音量、独奏或左右手单独静音。\n- **互动等待合奏**：在「声部与等待」中将 `Piano 1` 静音、保留 `Piano 2` 发声并开启等待模式，即可由 Resona 扮演第二钢琴伴奏，等你弹对第一钢琴每个和弦后再同步推进。',
    sourceFileName: '卡农_双钢琴.atex',
    isPreset: true,
    createdAt: PRESET_BASE_TIME + 500,
    updatedAt: PRESET_BASE_TIME + 500,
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
