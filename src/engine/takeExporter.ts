import * as alphaTab from '@coderline/alphatab';
import { computeScoreHash } from '../recordingTypes';
import type {
  MeasureDiagnosis,
  PracticeTake,
  RecordingHandTarget,
  StubbornProgressSummary,
  TakeAnalysisResult,
} from '../recordingTypes';
import type { BeatSyncEntry, SyncIndex } from '../types';
import {
  getTempoUsAtTick,
  getTimeSigAtTick,
  normalizeTempoChanges,
  normalizeTimeSignatures,
  takeMsToTick,
} from './takeAnalyzer';

export interface MidiExportOptions {
  referenceMidiFile?: alphaTab.midi.MidiFile | null;
  includeReferenceTrack?: boolean;
  accompanimentChannels?: number[];
}

// ============================================================================
// 1. AlphaTex Bar-Range Slicer
// ============================================================================

/**
 * Finds the index of the next unquoted, uncommented, top-level `|` barline starting at `fromIndex`
 * up to `limitIndex`, returning -1 if none is found.
 */
function findNextTopLevelPipe(source: string, fromIndex: number, limitIndex: number): number {
  let braceDepth = 0;
  let inString = false;
  let i = Math.max(0, fromIndex);
  const end = Math.min(source.length, limitIndex);

  while (i < end) {
    const ch = source[i];
    const next = i + 1 < end ? source[i + 1] : '';

    if (inString) {
      if (ch === '\\' && i + 1 < end) {
        i += 2;
        continue;
      }
      if (ch === '"') inString = false;
      i += 1;
      continue;
    }

    if (ch === '/' && next === '/') {
      const nl = source.indexOf('\n', i + 2);
      if (nl === -1 || nl >= end) return -1;
      i = nl + 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      const close = source.indexOf('*/', i + 2);
      if (close === -1 || close + 2 > end) return -1;
      i = close + 2;
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      braceDepth += 1;
    } else if (ch === '}' && braceDepth > 0) {
      braceDepth -= 1;
    } else if (ch === '|' && braceDepth === 0) {
      return i;
    }
    i += 1;
  }

  return -1;
}

/**
 * Extracts the latest stateful alphaTex directives (\ks, \ts, \clef, \tempo) from a skipped
 * bar region so a mid-song slice retains accurate key, meter, clef, and tempo context.
 */
function extractCarryOverDirectives(skippedText: string): string[] {
  const cleaned = skippedText
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/[^\n]*/g, ' ');

  const patterns: Array<{ key: string; re: RegExp }> = [
    { key: 'tempo', re: /\\tempo\s+\d+(?:\.\d+)?(?:\s+"[^"]*")?/g },
    { key: 'ts', re: /\\ts\s+(?:\(\s*\d+\s+\d+\s*\)|\d+\s+\d+)/g },
    { key: 'ks', re: /\\ks\s+(?:\(\s*[^\s)]+(?:\s+[^\s)]+)?\s*\)|[^\s|\\]+)/g },
    { key: 'clef', re: /\\clef\s+[^\s|\\]+/g },
  ];

  const carry: string[] = [];
  for (const { re } of patterns) {
    let lastMatch: string | null = null;
    let m: RegExpExecArray | null;
    while ((m = re.exec(cleaned)) !== null) {
      lastMatch = m[0].trim();
    }
    if (lastMatch) carry.push(lastMatch);
  }
  return carry;
}

/**
 * Removes bar-1-only `\section` directives and trailing bar-1 comments from a stream setup header
 * when slicing from a later bar.
 */
function stripLeadingSections(header: string): string {
  const withoutSection = header
    .replace(/\\section\s*(?:\((?:"(?:\\.|[^"\\])*"|[^()")]+)*\)|"(?:\\.|[^"\\])*")/g, '')
    .replace(/[ \t]+\n/g, '\n');

  const lines = withoutSection.split('\n');
  while (lines.length > 0) {
    const tail = lines[lines.length - 1].trim();
    if (tail === '' || tail.startsWith('//')) {
      lines.pop();
    } else {
      break;
    }
  }
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd();
}

function fallbackLexicalBarSlice(alphaTex: string, fromBar: number, toBar: number): string {
  // Split source into segments starting at \track, \staff, or \voice boundaries
  const boundaryRe = /(?:^|\n)[ \t]*(?=\\(?:track|staff|voice)\b)/g;
  const splitPoints: number[] = [0];
  let m: RegExpExecArray | null;
  while ((m = boundaryRe.exec(alphaTex)) !== null) {
    const pos = m[0].startsWith('\n') ? m.index + 1 : m.index;
    if (pos > 0) splitPoints.push(pos);
  }
  splitPoints.push(alphaTex.length);

  const outputParts: string[] = [];

  for (let s = 0; s < splitPoints.length - 1; s++) {
    const seg = alphaTex.slice(splitPoints[s], splitPoints[s + 1]);
    const pipes: number[] = [];
    let cursor = 0;
    while (cursor < seg.length) {
      const p = findNextTopLevelPipe(seg, cursor, seg.length);
      if (p === -1) break;
      pipes.push(p);
      cursor = p + 1;
    }

    if (pipes.length === 0) {
      if (seg.trim()) outputParts.push(seg.trimEnd());
      continue;
    }

    // Separate metadata/comment lines preceding the first bar's music from bar 0
    const firstPipe = pipes[0];
    const beforeFirstPipe = seg.slice(0, firstPipe);
    const lines = beforeFirstPipe.split('\n');
    let musicLineIdx = 0;
    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      if (
        trimmed === '' ||
        trimmed.startsWith('//') ||
        /^\\(?:title|subtitle|artist|album|words|music|copyright|instructions|notices|tempo|track|instrument|staff|tuning|clef|ks|ts|voice|beaming|chord|articulation|section|hideDynamics|defaultSystemsLayout|systemsLayout|scale)\b/.test(
          trimmed,
        )
      ) {
        musicLineIdx = i + 1;
      } else {
        break;
      }
    }

    const headerRaw = lines.slice(0, musicLineIdx).join('\n');
    const headerLen = headerRaw.length > 0 ? headerRaw.length + (musicLineIdx < lines.length ? 1 : 0) : 0;
    const body = seg.slice(headerLen);

    // Split body into bars by top-level `|`
    const barSlices: string[] = [];
    let barStart = 0;
    let bodyCursor = 0;
    while (bodyCursor < body.length) {
      const p = findNextTopLevelPipe(body, bodyCursor, body.length);
      if (p === -1) break;
      barSlices.push(body.slice(barStart, p + 1));
      barStart = p + 1;
      bodyCursor = p + 1;
    }
    const tail = body.slice(barStart).trim();
    if (tail) barSlices.push(tail);

    if (barSlices.length === 0) {
      if (seg.trim()) outputParts.push(seg.trimEnd());
      continue;
    }

    const clampedStart = Math.min(fromBar, barSlices.length - 1);
    const clampedEnd = Math.min(toBar, barSlices.length - 1);
    const skipped = clampedStart > 0 ? barSlices.slice(0, clampedStart).join('') : '';
    const carry = clampedStart > 0 ? extractCarryOverDirectives(skipped) : [];
    const header = clampedStart > 0 ? stripLeadingSections(headerRaw) : headerRaw.trimEnd();
    const slicedBars = barSlices.slice(clampedStart, clampedEnd + 1).join('').trim();

    const chunkLines: string[] = [];
    if (header.trim()) chunkLines.push(header);
    if (clampedStart > 0 || clampedEnd < barSlices.length - 1) {
      chunkLines.push(`  // [M${clampedStart + 1}–M${clampedEnd + 1}]`);
    }
    if (carry.length > 0) chunkLines.push(`  ${carry.join(' ')}`);
    if (slicedBars) chunkLines.push(`  ${slicedBars}`);
    outputParts.push(chunkLines.join('\n'));
  }

  return outputParts.join('\n\n').trim();
}

/**
 * Extracts a self-contained alphaTex excerpt covering `[startBar, endBar]` (0-based inclusive),
 * preserving score/track/staff setup directives and any mid-piece key/clef/time-signature changes.
 */
export function extractAlphaTexBarSlice(
  alphaTex: string,
  syncIndex: SyncIndex | null,
  startBar: number,
  endBar: number,
): string {
  const trimmed = alphaTex.trim();
  if (!trimmed) return '';

  const fromBar = Math.max(0, Math.floor(startBar));
  const toBar = Math.max(fromBar, Math.floor(endBar));

  if (syncIndex && fromBar === 0 && toBar >= syncIndex.barCount - 1) {
    return trimmed;
  }

  if (!syncIndex || syncIndex.beatByKey.size === 0) {
    return fallbackLexicalBarSlice(alphaTex, fromBar, toBar);
  }

  // Group all beats by (trackIndex, staffIndex, voiceIndex) stream in source appearance order
  interface StreamGroup {
    trackIndex: number;
    staffIndex: number;
    voiceIndex: number;
    beats: BeatSyncEntry[];
    firstFrom: number;
    lastTo: number;
  }

  const streamMap = new Map<string, StreamGroup>();
  for (const beat of syncIndex.beatByKey.values()) {
    const key = `${beat.trackIndex}:${beat.staffIndex}:${beat.voiceIndex}`;
    let group = streamMap.get(key);
    if (!group) {
      group = {
        trackIndex: beat.trackIndex,
        staffIndex: beat.staffIndex,
        voiceIndex: beat.voiceIndex,
        beats: [],
        firstFrom: beat.from,
        lastTo: beat.to,
      };
      streamMap.set(key, group);
    }
    group.beats.push(beat);
    if (beat.from < group.firstFrom) group.firstFrom = beat.from;
    if (beat.to > group.lastTo) group.lastTo = beat.to;
  }

  const streams = Array.from(streamMap.values()).sort((a, b) => a.firstFrom - b.firstFrom);
  if (streams.length === 0) {
    return fallbackLexicalBarSlice(alphaTex, fromBar, toBar);
  }

  for (const st of streams) {
    st.beats.sort(
      (a, b) => a.barIndex - b.barIndex || a.from - b.from || a.beatIndex - b.beatIndex,
    );
  }

  const parts: string[] = [];
  let prevStreamEnd = 0;

  for (let sIdx = 0; sIdx < streams.length; sIdx++) {
    const st = streams[sIdx];
    const nextStreamStart = sIdx + 1 < streams.length ? streams[sIdx + 1].firstFrom : alphaTex.length;

    // Locate the full stream end (including trailing `|` of its final bar)
    const finalPipe = findNextTopLevelPipe(alphaTex, st.lastTo, nextStreamStart);
    const fullStreamEnd = finalPipe !== -1 ? finalPipe + 1 : st.lastTo;

    const setupRaw = alphaTex.slice(prevStreamEnd, st.firstFrom);
    prevStreamEnd = fullStreamEnd;

    const inRange = st.beats.filter((b) => b.barIndex >= fromBar && b.barIndex <= toBar);
    if (inRange.length === 0) continue;

    const firstInRange = inRange[0];
    const lastInRange = inRange[inRange.length - 1];

    let sliceStart = st.firstFrom;
    if (fromBar > 0) {
      // Find the last beat strictly before fromBar in this stream, then start right after its closing `|`
      let prevBeat: BeatSyncEntry | null = null;
      for (const b of st.beats) {
        if (b.barIndex < fromBar) prevBeat = b;
        else break;
      }
      if (prevBeat) {
        const pipeAfterPrev = findNextTopLevelPipe(alphaTex, prevBeat.to, firstInRange.from);
        if (pipeAfterPrev !== -1) {
          sliceStart = pipeAfterPrev + 1;
        } else {
          sliceStart = firstInRange.from;
        }
      } else {
        sliceStart = firstInRange.from;
      }
    }

    // Find closing `|` of lastInRange's bar (stopping before the next beat after toBar if any)
    let nextBeatAfterRange: BeatSyncEntry | null = null;
    for (const b of st.beats) {
      if (b.barIndex > toBar) {
        nextBeatAfterRange = b;
        break;
      }
    }
    const endLimit = nextBeatAfterRange ? nextBeatAfterRange.from : nextStreamStart;
    const closingPipe = findNextTopLevelPipe(alphaTex, lastInRange.to, endLimit);
    const sliceEnd = closingPipe !== -1 ? closingPipe + 1 : lastInRange.to;

    const setupHeader = fromBar > 0 ? stripLeadingSections(setupRaw).trim() : setupRaw.trim();
    const skippedBody = fromBar > 0 && sliceStart > st.firstFrom ? alphaTex.slice(st.firstFrom, sliceStart) : '';
    const rawSlice = alphaTex.slice(sliceStart, sliceEnd).trim();

    // Only prepend carry-over directives that aren't immediately overridden at the start of rawSlice
    const carry =
      skippedBody.length > 0
        ? extractCarryOverDirectives(skippedBody).filter((dir) => {
            const tag = dir.match(/^\\[a-z]+/i)?.[0];
            if (!tag) return true;
            const headChunk = rawSlice.slice(0, 80);
            return !new RegExp(`\\${tag}\\b`, 'i').test(headChunk);
          })
        : [];

    const chunk: string[] = [];
    if (setupHeader) chunk.push(setupHeader);
    chunk.push(`  // [M${fromBar + 1}–M${toBar + 1}]`);
    if (carry.length > 0) chunk.push(`  ${carry.join(' ')}`);
    if (rawSlice) chunk.push(`  ${rawSlice}`);
    parts.push(chunk.join('\n'));
  }

  return parts.length > 0 ? parts.join('\n\n').trim() : trimmed;
}

// ============================================================================
// 2. AI-Ready Chinese Diagnostic Markdown Report
// ============================================================================

function formatHandTargetLabel(target: RecordingHandTarget): string {
  switch (target) {
    case 'rh':
      return '右手 (RH)';
    case 'lh':
      return '左手 (LH)';
    case 'both':
      return '双手 (RH + LH)';
    case 'single':
      return '单声部';
  }
}

function formatSignedMs(ms: number): string {
  const rounded = Math.round(ms * 10) / 10;
  if (rounded > 0) return `+${rounded.toFixed(1)}ms`;
  return `${rounded.toFixed(1)}ms`;
}

function formatPct(ratio: number): string {
  return `${(ratio * 100).toFixed(1)}%`;
}

function formatBeat(beatInBar: number): string {
  return Number.isInteger(beatInBar) ? `${beatInBar}` : beatInBar.toFixed(2).replace(/0$/, '');
}

function formatTimestamp(ms: number): string {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return String(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function formatMeasureVelocityCell(m: MeasureDiagnosis): string {
  if (m.rhAvgVelocity !== null && m.lhAvgVelocity !== null) {
    return `R ${Math.round(m.rhAvgVelocity)} / L ${Math.round(m.lhAvgVelocity)}`;
  }
  if (m.rhAvgVelocity !== null) return `R ${Math.round(m.rhAvgVelocity)}`;
  if (m.lhAvgVelocity !== null) return `L ${Math.round(m.lhAvgVelocity)}`;
  return '—';
}

function formatNoteIssueLine(issue: MeasureDiagnosis['noteIssues'][number]): string {
  const beatStr = `第 ${formatBeat(issue.beatInBar)} 拍`;
  const handStr = issue.hand === 'rh' ? '右手' : issue.hand === 'lh' ? '左手' : '';
  const prefix = handStr ? `${beatStr} (${handStr})` : beatStr;

  if (issue.kind === 'wrong-pitch') {
    const timingSuffix =
      typeof issue.timingDeltaMs === 'number' && Math.abs(issue.timingDeltaMs) >= 35
        ? `（同时${issue.timingDeltaMs < 0 ? '抢拍' : '拖拍'} ${formatSignedMs(issue.timingDeltaMs)}）`
        : '';
    return `- **错音** ${prefix}：应弹 \`${issue.expectedNote ?? '?'}\`，实弹 \`${issue.actualNote ?? '?'}\`${timingSuffix}`;
  }
  if (issue.kind === 'missed') {
    return `- **漏音** ${prefix}：漏弹 \`${issue.expectedNote ?? '?'}\``;
  }
  if (issue.kind === 'extra') {
    return `- **多音** ${beatStr}：多弹 \`${issue.actualNote ?? '?'}\``;
  }
  const delta = issue.timingDeltaMs ?? 0;
  return `- **节奏偏移** ${prefix} \`${issue.expectedNote ?? '?'}\`：${delta < 0 ? '抢拍' : '拖拍'} ${formatSignedMs(delta)}`;
}

/**
 * Generates a structured, high-signal Chinese diagnostic report ready to paste into an AI tutor
 * or save into Obsidian, complete with an alphaTex slice of the practiced measures.
 */
export function buildAiReviewMarkdown(
  take: PracticeTake,
  analysis: TakeAnalysisResult,
  alphaTex: string,
  syncIndex: SyncIndex | null,
  stubbornSummary?: StubbornProgressSummary | null,
): string {
  const tempoChanges = normalizeTempoChanges(take.clock.tempoChanges);
  const timeSignatures = normalizeTimeSignatures(take.clock.timeSignatures);
  const startTempoUs = getTempoUsAtTick(take.clock.rangeStartTick, tempoChanges);
  const origBpm = Math.round(60_000_000 / Math.max(1, startTempoUs));
  const rate = take.tempoRate || take.clock.tempoRate || 1;
  const actualBpm = Math.round(origBpm * rate);
  const startTs = getTimeSigAtTick(take.clock.rangeStartTick, timeSignatures);

  const startBarNum = take.clock.startBar + 1;
  const endBarNum = take.clock.endBar + 1;
  const rangeDesc = take.loopRange
    ? `第 M${startBarNum}–M${endBarNum} 小节（段落循环）`
    : `全曲（M${startBarNum}–M${endBarNum}）`;

  const scoreModifiedWarning =
    take.scoreHash && alphaTex.trim() && computeScoreHash(alphaTex) !== take.scoreHash
      ? '\n> ⚠️ 注意：当前乐谱内容在本次录制后曾有修改，以下小节分析基于当前乐谱对齐。'
      : '';

  const lines: string[] = [];

  lines.push(`# 钢琴练习诊断报告 · ${take.scoreTitle} (Take #${take.takeNumber})`);
  lines.push('');

  // 1. 给 AI 钢琴老师的指令
  lines.push('## 给 AI 钢琴老师的指令');
  lines.push('');
  lines.push(
    '- 我是一名正在按**固定节拍**练琴的钢琴初学者，下面提供的是我本次 MIDI 内录的量化分析数据与对应段落的 `alphaTex` 原谱。',
  );
  lines.push(
    `- **重要提示**：数据中的「固定延迟偏置（\`latencyBiasMs = ${formatSignedMs(analysis.latencyBiasMs)}\`）」来自外接电钢/蓝牙/音频链路与听觉反应的系统性常值偏移，分析引擎已自动分离扣除。**请勿对我整体偏早或偏晚这一固定偏置做负评**；评价节奏稳定性时，请仅依据扣除偏置后的「相对节奏抖动（StdDev）」、「速度漂移」和单小节局部抢拍/拖拍。`,
  );
  lines.push(
    '- 请先肯定我本次演奏中 **1–2 个做得好的亮点**（例如音准、某声部控制、稳定段落或力度层次），保持鼓励式反馈。',
  );
  lines.push(
    '- 再聚焦最影响整体听感的 **Top 3 核心问题**（按「先错/漏音 → 再关键节奏卡顿 → 再左右手平衡与踏板」的优先级排序）。',
  );
  lines.push(
    '- 最后请结合文末的 `alphaTex` 原谱，针对薄弱小节给出**可直接照做的分小节练习方案**（包含建议降速 BPM、分手/合手步骤、指法或拍点拆解、踏板换气点）。',
  );
  lines.push('');

  // 2. 本次练习上下文
  lines.push('## 本次练习上下文');
  lines.push('');
  lines.push(`- **曲目**：${take.scoreTitle}`);
  lines.push(`- **练习范围**：${rangeDesc}（拍号 ${startTs.numerator}/${startTs.denominator}）`);
  lines.push(`- **练习声部 / 手别**：${take.trackName} · ${formatHandTargetLabel(take.handTarget)}`);
  lines.push(
    `- **练习速度**：${Math.round(rate * 100)}%（实际约 ${actualBpm} BPM / 谱面原速 ${origBpm} BPM${tempoChanges.length > 1 ? '，含变速段' : ''}）`,
  );
  lines.push(
    `- **辅助设置**：节拍器 ${take.metronomeUsed ? '开' : '关'} · 伴奏 ${take.accompanimentUsed ? '开' : '关'} · 预备拍 ${take.countInUsed ? '开' : '关'}`,
  );
  lines.push(
    `- **录制信息**：Take #${take.takeNumber} · 录制时间 ${formatTimestamp(take.createdAt)} · 时长 ${(take.durationMs / 1000).toFixed(1)}s`,
  );
  lines.push(`- **输入设备**：${take.inputDeviceName || '虚拟键盘 / 未记录设备'}`);
  if (scoreModifiedWarning) lines.push(scoreModifiedWarning);
  lines.push('');

  // 3. 全局量化体检
  lines.push('## 全局量化体检');
  lines.push('');
  lines.push(
    `- **综合评分**：**${analysis.overallScore} / 100**（音准 ${analysis.pitchScore} · 节奏 ${analysis.rhythmScore} · 表现力 ${analysis.expressionScore}）`,
  );
  lines.push(
    `- **音符准确度**：应弹 ${analysis.expectedNoteCount} 音，正确 **${analysis.matchedNoteCount}** 音（${formatPct(analysis.pitchAccuracy)}）｜错音 ${analysis.wrongPitchCount} · 漏音 ${analysis.missedNoteCount} · 多弹 ${analysis.extraNoteCount}`,
  );
  lines.push(
    `- **节奏与延迟拆分**：已分离固定延迟偏置 \`${formatSignedMs(analysis.latencyBiasMs)}\`（不计扣分）｜相对节奏抖动 (StdDev) **±${analysis.rhythmJitterMs.toFixed(1)}ms**｜平均绝对偏差 ${analysis.meanAbsRelativeTimingMs.toFixed(1)}ms｜速度漂移（后半程-前半程）\`${formatSignedMs(analysis.tempoDriftMs)}\`${Math.abs(analysis.tempoDriftMs) >= 20 ? (analysis.tempoDriftMs > 0 ? '（后半程偏慢）' : '（后半程偏快）') : '（速度较稳）'}`,
  );

  // Dynamics & hand balance
  const dynParts: string[] = [];
  if (analysis.rhDynamics) {
    const d = analysis.rhDynamics;
    dynParts.push(`右手均值 ${d.avgVelocity}（${d.minVelocity}–${d.maxVelocity}, σ=${d.stdVelocity}）`);
  }
  if (analysis.lhDynamics) {
    const d = analysis.lhDynamics;
    dynParts.push(`左手均值 ${d.avgVelocity}（${d.minVelocity}–${d.maxVelocity}, σ=${d.stdVelocity}）`);
  }
  if (analysis.handVelocityDiff !== null) {
    const diffLabel =
      analysis.handVelocityDiff >= 4
        ? '右手旋律突出'
        : analysis.handVelocityDiff <= -8
          ? '左手明显偏重'
          : '左右手接近';
    dynParts.push(
      `RH-LH 差值 ${analysis.handVelocityDiff > 0 ? '+' : ''}${analysis.handVelocityDiff}（${diffLabel}）`,
    );
  }
  lines.push(`- **力度与左右手平衡**：${dynParts.length > 0 ? dynParts.join(' ｜ ') : '无有效力度样本'}`);

  const spreadText =
    analysis.avgChordSpreadMs !== null ? `${analysis.avgChordSpreadMs.toFixed(1)}ms` : '无多音和弦';
  const holdText =
    analysis.avgHoldRatio !== null
      ? `${Math.round(analysis.avgHoldRatio * 100)}% (${analysis.avgHoldRatio.toFixed(2)}x)`
      : '—';
  lines.push(`- **和弦齐奏度 & 时值保持**：平均和弦齐奏散度 ${spreadText} ｜ 平均时值保持率 ${holdText}`);

  // Pedal analysis
  if (!analysis.pedal.used) {
    lines.push('- **延音踏板 (CC64)**：本次未检测到延音踏板输入');
  } else {
    const p = analysis.pedal;
    const unclearedText =
      p.unclearedBarTransitions.length > 0
        ? p.unclearedBarTransitions.map((b) => `M${b + 1}`).join('、')
        : '无';
    const longHoldText =
      p.longHoldBars.length > 0 ? p.longHoldBars.map((b) => `M${b + 1}`).join('、') : '无';
    lines.push(
      `- **延音踏板 (CC64)**：踩下占比 ${formatPct(p.activeRatio)} · 换踏板 ${p.changeCount} 次 · 半踏${p.halfPedalDetected ? '已检测到' : '未检测到'} · 小节线未换清：${unclearedText} · 连续长踩 (>2小节)：${longHoldText}`,
    );
  }
  lines.push('');

  // 4. 最需攻克的薄弱小节 Top 3
  lines.push('## 最需攻克的薄弱小节 Top 3');
  lines.push('');
  if (analysis.weakestMeasures.length === 0) {
    lines.push('本遍各小节表现均衡，未检测到明显薄弱小节。可尝试保持当前准确率并逐步提升练习速度或打磨强弱层次。');
    lines.push('');
  } else {
    for (const m of analysis.weakestMeasures) {
      const tagsText = m.issueTags.length > 0 ? m.issueTags.join(' / ') : '轻微节奏波动';
      lines.push(`### M${m.barIndex + 1}（问题权重 ${m.issueSeverity}/100 · ${tagsText}）`);
      const mStats: string[] = [
        `音准 ${m.matchedCount}/${m.expectedCount} (${formatPct(m.pitchAccuracy)})`,
      ];
      if (m.meanRelativeTimingMs !== null) {
        mStats.push(
          `相对节奏均值 ${formatSignedMs(m.meanRelativeTimingMs)}${m.timingJitterMs !== null ? ` / 抖动 ±${m.timingJitterMs.toFixed(1)}ms` : ''}`,
        );
      }
      if (m.rhAvgVelocity !== null || m.lhAvgVelocity !== null) {
        mStats.push(`力度 ${formatMeasureVelocityCell(m)}`);
      }
      if (m.chordSpreadMs !== null) {
        mStats.push(`和弦散度 ${m.chordSpreadMs.toFixed(1)}ms`);
      }
      if (m.avgHoldRatio !== null) {
        mStats.push(`时值保持 ${Math.round(m.avgHoldRatio * 100)}%`);
      }
      if (m.pedalUnclearedAtEntry) {
        mStats.push('入小节线前踏板未抬清');
      }
      lines.push(`- **小节概况**：${mStats.join(' ｜ ')}`);

      if (m.noteIssues.length > 0) {
        for (const issue of m.noteIssues.slice(0, 10)) {
          lines.push(formatNoteIssueLine(issue));
        }
        if (m.noteIssues.length > 10) {
          lines.push(`- *（其余 ${m.noteIssues.length - 10} 条细节问题略）*`);
        }
      }
      lines.push('');
    }
  }

  // 4.5 跨遍顽固错音与进步轨迹（可选，当存在 >= 2 遍同段对比数据时插入）
  if (
    stubbornSummary &&
    stubbornSummary.takeCount >= 2 &&
    (stubbornSummary.stubbornNotes.length > 0 || stubbornSummary.conqueredNotes.length > 0)
  ) {
    lines.push(`## 跨遍顽固错音与进步轨迹（近 ${stubbornSummary.takeCount} 遍同段聚合）`);
    lines.push('');

    if (stubbornSummary.latestDiff) {
      const d = stubbornSummary.latestDiff;
      const scoreDeltaStr = d.scoreDelta > 0 ? `+${d.scoreDelta}` : `${d.scoreDelta}`;
      const errDeltaStr = d.errorCountDelta > 0 ? `+${d.errorCountDelta}` : `${d.errorCountDelta}`;
      const jitterDeltaStr = formatSignedMs(d.jitterDeltaMs);
      lines.push(
        `- **进步对比（Take #${d.baseTakeNumber} → Take #${d.targetTakeNumber}）**：综合分 ${scoreDeltaStr} · 错漏音 ${errDeltaStr} · 节奏抖动 ${jitterDeltaStr}（修复 ${d.fixedNotes.length} 音 / 持续 ${d.persistentNotes.length} 音 / 回退 ${d.regressedNotes.length} 音）`,
      );
    }

    if (stubbornSummary.suggestedLoop) {
      const loop = stubbornSummary.suggestedLoop;
      const loopRangeStr =
        loop.startBar === loop.endBar
          ? `M${loop.startBar + 1}`
          : `M${loop.startBar + 1}–M${loop.endBar + 1}`;
      lines.push(`- **建议重点循环段**：${loopRangeStr}`);
    }

    if (stubbornSummary.stubbornNotes.length > 0) {
      lines.push('- **顽固错音 / 卡点**：');
      for (const note of stubbornSummary.stubbornNotes.slice(0, 6)) {
        lines.push(`  - ${note.summaryText}`);
      }
    }

    if (stubbornSummary.conqueredNotes.length > 0) {
      lines.push('- **已攻克亮点**：');
      for (const note of stubbornSummary.conqueredNotes.slice(0, 4)) {
        lines.push(`  - ${note.summaryText}`);
      }
    }

    lines.push('');
  }

  // 5. 逐小节诊断概览表
  lines.push('## 逐小节诊断概览表');
  lines.push('');
  lines.push('| 小节 | 音准 | 相对节奏 | RH / LH 力度 | 时值保持 | 诊断状态 |');
  lines.push('| --- | --- | --- | --- | --- | --- |');
  for (const m of analysis.measures) {
    const pitchCell =
      m.expectedCount > 0
        ? `${m.matchedCount}/${m.expectedCount} (${Math.round(m.pitchAccuracy * 100)}%)`
        : m.extraCount > 0
          ? `0/0 (+${m.extraCount})`
          : '休止';
    const timingCell =
      m.meanRelativeTimingMs !== null
        ? `${formatSignedMs(m.meanRelativeTimingMs)}${m.timingJitterMs !== null ? ` (±${Math.round(m.timingJitterMs)})` : ''}`
        : '—';
    const velCell = formatMeasureVelocityCell(m);
    const holdCell = m.avgHoldRatio !== null ? `${Math.round(m.avgHoldRatio * 100)}%` : '—';
    const statusCell =
      m.issueSeverity === 0 && m.issueTags.length === 0
        ? '✓ 良好'
        : m.issueTags.length > 0
          ? m.issueTags.join('、')
          : `轻度偏移 (${m.noteIssues.length})`;
    lines.push(`| M${m.barIndex + 1} | ${pitchCell} | ${timingCell} | ${velCell} | ${holdCell} | ${statusCell} |`);
  }
  lines.push('');

  // 6. 用户备注
  if (take.userNote && take.userNote.trim()) {
    lines.push('## 用户备注');
    lines.push('');
    lines.push(`> ${take.userNote.trim().replace(/\n/g, '\n> ')}`);
    lines.push('');
  }

  // 7. 对应段落 alphaTex 原谱
  const alphaTexSlice = extractAlphaTexBarSlice(
    alphaTex,
    syncIndex,
    take.clock.startBar,
    take.clock.endBar,
  );
  lines.push(`## 对应段落 \`alphaTex\` 原谱（M${startBarNum}–M${endBarNum}）`);
  lines.push('');
  lines.push('```alphatex');
  lines.push(alphaTexSlice || '// (原谱为空)');
  lines.push('```');
  lines.push('');

  return lines.join('\n');
}

// ============================================================================
// 3. Zero-Dependency Standard MIDI File (SMF Type 1) Exporter
// ============================================================================

interface RawTrackEvent {
  tick: number;
  order: number;
  bytes: number[];
}

function clamp7(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(127, Math.round(v)));
}

function writeUint16BE(out: number[], v: number): void {
  out.push((v >>> 8) & 0xff, v & 0xff);
}

function writeUint32BE(out: number[], v: number): void {
  out.push((v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff);
}

function writeVlq(out: number[], value: number): void {
  let v = Math.max(0, Math.floor(value));
  const buf: number[] = [v & 0x7f];
  v >>>= 7;
  while (v > 0) {
    buf.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  for (let i = buf.length - 1; i >= 0; i--) {
    out.push(buf[i]);
  }
}

function encodeUtf8Bytes(text: string): number[] {
  return Array.from(new TextEncoder().encode(text));
}

function makeTrackNameMeta(name: string): number[] {
  const utf8 = encodeUtf8Bytes(name);
  const bytes: number[] = [0xff, 0x03];
  writeVlq(bytes, utf8.length);
  for (const b of utf8) bytes.push(b);
  return bytes;
}

function makeTempoMeta(usPerQuarter: number): number[] {
  const us = Math.max(1000, Math.min(0xffffff, Math.round(usPerQuarter)));
  return [0xff, 0x51, 0x03, (us >>> 16) & 0xff, (us >>> 8) & 0xff, us & 0xff];
}

function makeTimeSigMeta(numerator: number, denominator: number): number[] {
  const num = Math.max(1, Math.min(255, Math.round(numerator)));
  const dd = Math.max(0, Math.min(6, Math.round(Math.log2(Math.max(1, denominator)))));
  return [0xff, 0x58, 0x04, num, dd, 24, 8];
}

function serializeTrackChunk(events: RawTrackEvent[]): number[] {
  events.sort((a, b) => a.tick - b.tick || a.order - b.order);
  const body: number[] = [];
  let prevTick = 0;

  for (const ev of events) {
    const tick = Math.max(prevTick, Math.round(ev.tick));
    writeVlq(body, tick - prevTick);
    for (let i = 0; i < ev.bytes.length; i++) body.push(ev.bytes[i]);
    prevTick = tick;
  }

  // Mandatory SMF EndOfTrack terminator (delta=0, 0xFF 0x2F 0x00)
  body.push(0x00, 0xff, 0x2f, 0x00);

  const chunk: number[] = [0x4d, 0x54, 0x72, 0x6b]; // 'MTrk'
  writeUint32BE(chunk, body.length);
  for (let i = 0; i < body.length; i++) chunk.push(body[i]);
  return chunk;
}

/**
 * Exports a PracticeTake as a standard binary SMF Type 1 (.mid) file:
 * - Track 0: tempo & time-signature meta track (scaled by `1 / take.clock.tempoRate`)
 * - Track 1: user's raw MIDI performance (notes, velocities, CC64/66/67, pitchBend, aftertouch)
 * - Track 2 (optional): reference accompaniment sliced to `[rangeStartTick, rangeEndTick)`
 */
export function exportTakeToStandardMidi(
  take: PracticeTake,
  options?: MidiExportOptions,
): Uint8Array {
  const division = Math.max(1, Math.min(0x7fff, Math.round(take.clock.division || 960)));
  const tempoRate = Math.max(0.1, Math.min(4, take.clock.tempoRate || 1));
  const rangeStartTick = take.clock.rangeStartTick;
  const rangeEndTick = Math.max(rangeStartTick, take.clock.rangeEndTick);

  const tempoChanges = normalizeTempoChanges(take.clock.tempoChanges);
  const timeSignatures = normalizeTimeSignatures(take.clock.timeSignatures);

  // --- Track 0: Tempo & Time Signature Meta Track ---
  const track0Events: RawTrackEvent[] = [];
  let t0Order = 0;
  track0Events.push({
    tick: 0,
    order: t0Order++,
    bytes: makeTrackNameMeta(`${take.scoreTitle || 'Resona Take'} (Tempo)`),
  });

  // Initial active tempo & time signature at rangeStartTick -> tick 0
  const initialTempoUs = getTempoUsAtTick(rangeStartTick, tempoChanges);
  track0Events.push({
    tick: 0,
    order: t0Order++,
    bytes: makeTempoMeta(initialTempoUs / tempoRate),
  });

  const initialTs = getTimeSigAtTick(rangeStartTick, timeSignatures);
  track0Events.push({
    tick: 0,
    order: t0Order++,
    bytes: makeTimeSigMeta(initialTs.numerator, initialTs.denominator),
  });

  for (const seg of tempoChanges) {
    if (seg.tick > rangeStartTick && seg.tick < rangeEndTick) {
      track0Events.push({
        tick: Math.round(seg.tick - rangeStartTick),
        order: t0Order++,
        bytes: makeTempoMeta(seg.usPerQuarter / tempoRate),
      });
    }
  }

  for (const ts of timeSignatures) {
    if (ts.tick > rangeStartTick && ts.tick < rangeEndTick) {
      track0Events.push({
        tick: Math.round(ts.tick - rangeStartTick),
        order: t0Order++,
        bytes: makeTimeSigMeta(ts.numerator, ts.denominator),
      });
    }
  }

  // --- Track 1: User's Recorded MIDI Performance ---
  const track1Events: RawTrackEvent[] = [];
  let t1Order = 0;
  track1Events.push({
    tick: 0,
    order: t1Order++,
    bytes: makeTrackNameMeta(`${take.trackName || 'Performance'} - Take #${take.takeNumber}`),
  });

  const orderedUserEvents = take.events
    .map((ev, idx) => ({ ev, idx }))
    .sort((a, b) => a.ev.t - b.ev.t || a.idx - b.idx);

  const activeUserNotes = new Map<string, { ch: number; midi: number }>();
  let lastUserTick = 0;

  for (const { ev } of orderedUserEvents) {
    const absTick = takeMsToTick(ev.t, take.clock);
    const relTick = Math.max(0, Math.round(absTick - rangeStartTick));
    if (relTick > lastUserTick) lastUserTick = relTick;
    const ch = Math.max(0, Math.min(15, Math.floor(ev.ch)));

    switch (ev.type) {
      case 'noteOn': {
        const midi = clamp7(ev.d1);
        const vel = clamp7(ev.d2);
        const key = `${ch}:${midi}`;
        if (vel > 0) {
          activeUserNotes.set(key, { ch, midi });
          track1Events.push({
            tick: relTick,
            order: t1Order++,
            bytes: [0x90 | ch, midi, vel],
          });
        } else {
          activeUserNotes.delete(key);
          track1Events.push({
            tick: relTick,
            order: t1Order++,
            bytes: [0x80 | ch, midi, 0],
          });
        }
        break;
      }
      case 'noteOff': {
        const midi = clamp7(ev.d1);
        const vel = clamp7(ev.d2);
        activeUserNotes.delete(`${ch}:${midi}`);
        track1Events.push({
          tick: relTick,
          order: t1Order++,
          bytes: [0x80 | ch, midi, vel],
        });
        break;
      }
      case 'cc': {
        track1Events.push({
          tick: relTick,
          order: t1Order++,
          bytes: [0xb0 | ch, clamp7(ev.d1), clamp7(ev.d2)],
        });
        break;
      }
      case 'pitchBend': {
        track1Events.push({
          tick: relTick,
          order: t1Order++,
          bytes: [0xe0 | ch, clamp7(ev.d1), clamp7(ev.d2)],
        });
        break;
      }
      case 'aftertouch': {
        track1Events.push({
          tick: relTick,
          order: t1Order++,
          bytes: [0xd0 | ch, clamp7(ev.d1)],
        });
        break;
      }
      case 'polyAftertouch': {
        track1Events.push({
          tick: relTick,
          order: t1Order++,
          bytes: [0xa0 | ch, clamp7(ev.d1), clamp7(ev.d2)],
        });
        break;
      }
    }
  }

  // Close any dangling NoteOn events at the take boundary so DAWs don't get stuck notes
  if (activeUserNotes.size > 0) {
    const takeEndTick = Math.max(
      lastUserTick,
      Math.round(takeMsToTick(take.durationMs, take.clock) - rangeStartTick),
    );
    for (const { ch, midi } of activeUserNotes.values()) {
      track1Events.push({
        tick: takeEndTick,
        order: t1Order++,
        bytes: [0x80 | ch, midi, 0],
      });
    }
  }

  const tracks: number[][] = [
    serializeTrackChunk(track0Events),
    serializeTrackChunk(track1Events),
  ];

  // --- Optional Track 2: Reference Accompaniment Track ---
  if (options?.includeReferenceTrack && options.referenceMidiFile?.events) {
    const refFile = options.referenceMidiFile;
    const refDivision = refFile.division > 0 ? refFile.division : division;
    const tickScale = division / refDivision;
    const allowedChannels =
      options.accompanimentChannels && options.accompanimentChannels.length > 0
        ? new Set(options.accompanimentChannels)
        : null;

    const NOTE_ON = alphaTab.midi.MidiEventType.NoteOn;
    const NOTE_OFF = alphaTab.midi.MidiEventType.NoteOff;
    const CC = alphaTab.midi.MidiEventType.ControlChange;
    const PC = alphaTab.midi.MidiEventType.ProgramChange;
    const PB = alphaTab.midi.MidiEventType.PitchBend;

    const track2Events: RawTrackEvent[] = [];
    let t2Order = 0;
    track2Events.push({
      tick: 0,
      order: t2Order++,
      bytes: makeTrackNameMeta('Reference Accompaniment'),
    });

    const initialPrograms = new Map<number, number>();
    const initialChannelCc = new Map<string, { ch: number; cc: number; val: number }>();
    const activeRefNotes = new Map<string, { ch: number; midi: number }>();

    const refEvents = [...refFile.events].sort((a, b) => a.tick - b.tick);

    for (const ev of refEvents) {
      if (ev.tick >= rangeEndTick) break;

      const chRaw = (ev as { channel?: number }).channel;
      if (typeof chRaw !== 'number') continue;
      const ch = Math.max(0, Math.min(15, Math.floor(chRaw)));
      if (allowedChannels && !allowedChannels.has(ch)) continue;

      if (ev.tick < rangeStartTick) {
        if (ev.type === PC) {
          const pcEv = ev as alphaTab.midi.ProgramChangeEvent;
          initialPrograms.set(ch, clamp7(pcEv.program));
        } else if (ev.type === CC) {
          const ccEv = ev as alphaTab.midi.ControlChangeEvent;
          if (ccEv.controller === 7 || ccEv.controller === 10 || ccEv.controller === 0 || ccEv.controller === 32) {
            initialChannelCc.set(`${ch}:${ccEv.controller}`, {
              ch,
              cc: clamp7(ccEv.controller),
              val: clamp7(ccEv.value),
            });
          }
        }
        continue;
      }

      const relTick = Math.max(0, Math.round((ev.tick - rangeStartTick) * tickScale));

      if (ev.type === NOTE_ON) {
        const nEv = ev as alphaTab.midi.NoteOnEvent;
        const midi = clamp7(nEv.noteKey);
        const vel = clamp7(nEv.noteVelocity);
        if (vel > 0) {
          activeRefNotes.set(`${ch}:${midi}`, { ch, midi });
          track2Events.push({ tick: relTick, order: t2Order++, bytes: [0x90 | ch, midi, vel] });
        } else {
          activeRefNotes.delete(`${ch}:${midi}`);
          track2Events.push({ tick: relTick, order: t2Order++, bytes: [0x80 | ch, midi, 0] });
        }
      } else if (ev.type === NOTE_OFF) {
        const nEv = ev as alphaTab.midi.NoteOffEvent;
        const midi = clamp7(nEv.noteKey);
        const vel = clamp7(nEv.noteVelocity);
        activeRefNotes.delete(`${ch}:${midi}`);
        track2Events.push({ tick: relTick, order: t2Order++, bytes: [0x80 | ch, midi, vel] });
      } else if (ev.type === CC) {
        const ccEv = ev as alphaTab.midi.ControlChangeEvent;
        track2Events.push({
          tick: relTick,
          order: t2Order++,
          bytes: [0xb0 | ch, clamp7(ccEv.controller), clamp7(ccEv.value)],
        });
      } else if (ev.type === PC) {
        const pcEv = ev as alphaTab.midi.ProgramChangeEvent;
        track2Events.push({
          tick: relTick,
          order: t2Order++,
          bytes: [0xc0 | ch, clamp7(pcEv.program)],
        });
      } else if (ev.type === PB) {
        const pbEv = ev as alphaTab.midi.PitchBendEvent;
        const val = Math.max(0, Math.min(0x3fff, Math.round(pbEv.value)));
        track2Events.push({
          tick: relTick,
          order: t2Order++,
          bytes: [0xe0 | ch, val & 0x7f, (val >>> 7) & 0x7f],
        });
      }
    }

    // Prepend pre-range program & mixer state at tick 0 (with negative order so they precede tick-0 notes)
    let initOrder = -10_000;
    for (const [ch, prog] of initialPrograms.entries()) {
      track2Events.push({ tick: 0, order: initOrder++, bytes: [0xc0 | ch, prog] });
    }
    for (const { ch, cc, val } of initialChannelCc.values()) {
      track2Events.push({ tick: 0, order: initOrder++, bytes: [0xb0 | ch, cc, val] });
    }

    // Release any reference notes still sounding at rangeEndTick
    if (activeRefNotes.size > 0) {
      const relEndTick = Math.max(0, Math.round((rangeEndTick - rangeStartTick) * tickScale));
      for (const { ch, midi } of activeRefNotes.values()) {
        track2Events.push({ tick: relEndTick, order: t2Order++, bytes: [0x80 | ch, midi, 0] });
      }
    }

    tracks.push(serializeTrackChunk(track2Events));
  }

  // --- Assemble SMF Header ('MThd') + Track Chunks ('MTrk') ---
  const out: number[] = [0x4d, 0x54, 0x68, 0x64]; // 'MThd'
  writeUint32BE(out, 6); // header data length
  writeUint16BE(out, 1); // format 1 (multi-track synchronous)
  writeUint16BE(out, tracks.length); // track count
  writeUint16BE(out, division); // ticks per quarter note

  for (const trackBytes of tracks) {
    for (let i = 0; i < trackBytes.length; i++) out.push(trackBytes[i]);
  }

  return new Uint8Array(out);
}

// ============================================================================
// 4. Structured JSON Export
// ============================================================================

/**
 * Serializes the PracticeTake and its TakeAnalysisResult into a formatted JSON backup/exchange string.
 */
export function buildTakeJsonExport(take: PracticeTake, analysis: TakeAnalysisResult): string {
  return JSON.stringify(
    {
      schema: 'resona-take-analysis',
      version: 1,
      exportedAt: new Date().toISOString(),
      take,
      analysis,
    },
    null,
    2,
  );
}
