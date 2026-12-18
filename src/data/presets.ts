import type { ScoreRecord } from '../types';

/**
 * 默认内置曲谱列表（当前留空）。
 *
 * 如需预置曲谱：
 * 1. 将 `.atex` 曲谱文件放入项目根目录 `scores/` 文件夹（例如 `scores/曲名.atex`），
 *    并通过 Vite `?raw` 导入：`import MY_SCORE from '../../scores/曲名.atex?raw';`
 * 2. 按 `ScoreRecord` 结构追加到下方 `PRESET_SCORES` 数组中；
 *    `src/data/db.ts` 会在首次打开页面或 `updatedAt`/`presetKey` 变化时自动写入本地曲库。
 */
export const PRESET_SCORES: ScoreRecord[] = [];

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
