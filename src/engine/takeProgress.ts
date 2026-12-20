import type {
  AnalyzedNoteMatch,
  ExpectedScoreNote,
  MeasureDiagnosis,
  NoteMatchStatus,
  PracticeTake,
  StubbornBarAggregate,
  StubbornNoteInsight,
  StubbornNoteStatus,
  StubbornProgressSummary,
  TakeAnalysisResult,
  TakeDiffSummary,
} from '../recordingTypes';
import type { LoopRange, SyncIndex } from '../types';
import { analyzeTake } from './takeAnalyzer';

const TAKE_ANALYSIS_CACHE_MAX = 64;
const DEFAULT_MAX_COMPARABLE_TAKES = 10;
const DEFAULT_TIMING_WARN_MS = 55;
const ZERO_SEVERITY_WINDOW_PENALTY = 4;
const STUBBORN_BAR_WEIGHT = 18;

const takeAnalysisCache = new Map<string, TakeAnalysisResult>();

function round1(v: number): number {
  const r = Math.round(v * 10) / 10;
  return Object.is(r, -0) ? 0 : r;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function mean(values: readonly number[]): number {
  if (values.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < values.length; i++) sum += values[i];
  return sum / values.length;
}

function formatBeat(beatInBar: number): string {
  if (Number.isInteger(beatInBar)) return String(beatInBar);
  return String(Number(beatInBar.toFixed(2)));
}

function formatSignedIntMs(ms: number): string {
  const rounded = Math.round(ms);
  if (rounded > 0) return `+${rounded}ms`;
  return `${Object.is(rounded, -0) ? 0 : rounded}ms`;
}

function isPitchFailStatus(status: NoteMatchStatus): boolean {
  return status === 'wrong-pitch' || status === 'missed';
}

function matchStatusSeverityRank(status: NoteMatchStatus): number {
  if (status === 'wrong-pitch') return 3;
  if (status === 'missed') return 2;
  return 1;
}

function pickWorstMatch(a: AnalyzedNoteMatch, b: AnalyzedNoteMatch): AnalyzedNoteMatch {
  const rankA = matchStatusSeverityRank(a.status);
  const rankB = matchStatusSeverityRank(b.status);
  if (rankB !== rankA) {
    return rankB > rankA ? b : a;
  }
  const absTimingA = Math.abs(a.relativeTimingErrorMs ?? 0);
  const absTimingB = Math.abs(b.relativeTimingErrorMs ?? 0);
  return absTimingB > absTimingA ? b : a;
}

function collapseMatchesByNoteKey(
  noteMatches: readonly AnalyzedNoteMatch[],
): Map<string, AnalyzedNoteMatch> {
  const byKey = new Map<string, AnalyzedNoteMatch>();
  for (const match of noteMatches) {
    const key = match.expected.noteKey;
    const prev = byKey.get(key);
    byKey.set(key, prev ? pickWorstMatch(prev, match) : match);
  }
  return byKey;
}

// ============================================================================
// 1. LRU Analysis Cache
// ============================================================================

function makeTakeAnalysisCacheKey(take: PracticeTake, syncIndex: SyncIndex): string {
  return `${take.id}:${take.scoreHash}:${take.events.length}:${syncIndex.barCount}`;
}

/**
 * Returns a cached TakeAnalysisResult (LRU capped at 64 entries) or analyzes and caches it.
 */
export function getCachedTakeAnalysis(
  take: PracticeTake,
  syncIndex: SyncIndex,
): TakeAnalysisResult {
  const key = makeTakeAnalysisCacheKey(take, syncIndex);
  const cached = takeAnalysisCache.get(key);
  if (cached) {
    // Refresh recency for LRU eviction
    takeAnalysisCache.delete(key);
    takeAnalysisCache.set(key, cached);
    return cached;
  }

  const analyzed = analyzeTake(take, syncIndex);
  if (takeAnalysisCache.size >= TAKE_ANALYSIS_CACHE_MAX) {
    const oldestKey = takeAnalysisCache.keys().next().value;
    if (oldestKey !== undefined) {
      takeAnalysisCache.delete(oldestKey);
    }
  }
  takeAnalysisCache.set(key, analyzed);
  return analyzed;
}

/**
 * Clears the module-level take analysis LRU cache (intended for tests or cleanup).
 */
export function clearTakeAnalysisCache(): void {
  takeAnalysisCache.clear();
}

// ============================================================================
// 2. Comparable Take Grouping
// ============================================================================

/**
 * Encodes the practice scope key used to identify comparable takes
 * (same score, track, hand target, and loop bar range).
 */
export function makeTakeScopeKey(take: PracticeTake): string {
  const rangeKey = take.loopRange
    ? `${take.loopRange.startBar}-${take.loopRange.endBar}`
    : 'full';
  return `${take.scoreId}|${take.trackIndex}|${take.handTarget}|${rangeKey}`;
}

/**
 * Filters comparable takes matching `referenceTake`'s scope (and scoreHash when matched),
 * sorted chronologically oldest -> newest, capped at the most recent `maxTakes` while
 * always ensuring `referenceTake` itself is included.
 */
export function groupComparableTakes(
  takes: readonly PracticeTake[],
  referenceTake: PracticeTake,
  options?: { maxTakes?: number; sameSessionOnly?: boolean },
): PracticeTake[] {
  const scopeKey = makeTakeScopeKey(referenceTake);
  const maxTakes = Math.max(1, Math.floor(options?.maxTakes ?? DEFAULT_MAX_COMPARABLE_TAKES));

  let candidates = takes.filter((t) => makeTakeScopeKey(t) === scopeKey);

  if (options?.sameSessionOnly && referenceTake.sessionId) {
    candidates = candidates.filter((t) => t.sessionId === referenceTake.sessionId);
  }

  if (referenceTake.scoreHash) {
    const sameHash = candidates.filter((t) => t.scoreHash === referenceTake.scoreHash);
    if (sameHash.length >= 1) {
      candidates = sameHash;
    }
  }

  // Deduplicate by take id while guaranteeing referenceTake is included
  const byId = new Map<string, PracticeTake>();
  for (const t of candidates) {
    byId.set(t.id, t);
  }
  byId.set(referenceTake.id, referenceTake);

  const sorted = Array.from(byId.values()).sort(
    (a, b) =>
      a.createdAt - b.createdAt ||
      a.takeNumber - b.takeNumber ||
      a.id.localeCompare(b.id),
  );

  if (sorted.length <= maxTakes) {
    return sorted;
  }

  const recent = sorted.slice(sorted.length - maxTakes);
  if (recent.some((t) => t.id === referenceTake.id)) {
    return recent;
  }

  if (maxTakes === 1) {
    return [referenceTake];
  }

  return [referenceTake, ...sorted.slice(sorted.length - (maxTakes - 1))];
}

// ============================================================================
// 3. Smart Weakest Contiguous Loop Window
// ============================================================================

/**
 * Selects a compact 1..maxWindow contiguous bar range with the highest problem density,
 * penalizing included 0-severity bars and trimming leading/trailing clean bars.
 */
export function suggestWeakestLoopWindow(
  bars: ReadonlyArray<{ barIndex: number; severity: number }>,
  maxWindow = 4,
): LoopRange | null {
  const severityByBar = new Map<number, number>();
  for (const item of bars) {
    if (!Number.isFinite(item.barIndex) || !Number.isFinite(item.severity)) continue;
    const barIndex = Math.floor(item.barIndex);
    const severity = Math.max(0, item.severity);
    const prev = severityByBar.get(barIndex);
    severityByBar.set(barIndex, prev === undefined ? severity : Math.max(prev, severity));
  }

  const problemBars = Array.from(severityByBar.entries())
    .filter(([, sev]) => sev > 0)
    .sort((a, b) => a[0] - b[0]);

  if (problemBars.length === 0) {
    return null;
  }

  const safeMaxWindow = Math.max(1, Math.floor(maxWindow));

  if (problemBars.length === 1 || safeMaxWindow === 1) {
    let worst = problemBars[0];
    for (let i = 1; i < problemBars.length; i++) {
      if (problemBars[i][1] > worst[1]) {
        worst = problemBars[i];
      }
    }
    return { startBar: worst[0], endBar: worst[0] };
  }

  // Every optimal edge-trimmed contiguous window [startBar, endBar] begins and ends on a
  // bar with severity > 0 and spans at most safeMaxWindow bars.
  let bestStart = problemBars[0][0];
  let bestEnd = problemBars[0][0];
  let bestScore = -Infinity;
  let bestSum = -Infinity;

  for (let i = 0; i < problemBars.length; i++) {
    const startBar = problemBars[i][0];
    for (let j = i; j < problemBars.length; j++) {
      const endBar = problemBars[j][0];
      const span = endBar - startBar + 1;
      if (span > safeMaxWindow) break;

      let sumSeverity = 0;
      let zeroSeverityCount = 0;
      for (let b = startBar; b <= endBar; b++) {
        const sev = severityByBar.get(b) ?? 0;
        if (sev > 0) {
          sumSeverity += sev;
        } else {
          zeroSeverityCount += 1;
        }
      }

      const score = sumSeverity - ZERO_SEVERITY_WINDOW_PENALTY * zeroSeverityCount;
      const bestSpan = bestEnd - bestStart + 1;

      const isBetter =
        score > bestScore ||
        (score === bestScore &&
          (sumSeverity > bestSum ||
            (sumSeverity === bestSum &&
              (span < bestSpan || (span === bestSpan && startBar < bestStart)))));

      if (isBetter) {
        bestScore = score;
        bestSum = sumSeverity;
        bestStart = startBar;
        bestEnd = endBar;
      }
    }
  }

  return { startBar: bestStart, endBar: Math.max(bestStart, bestEnd) };
}

// ============================================================================
// 4. Two-Take A/B Diff
// ============================================================================

/**
 * Compares two takes on the same score/segment to surface fixed, persistent,
 * and regressed notes alongside overall score, error count, and rhythm jitter deltas.
 */
export function computeTakeDiff(
  baseTake: PracticeTake,
  baseAnalysis: TakeAnalysisResult,
  targetTake: PracticeTake,
  targetAnalysis: TakeAnalysisResult,
): TakeDiffSummary {
  const baseErrs = baseAnalysis.wrongPitchCount + baseAnalysis.missedNoteCount;
  const targetErrs = targetAnalysis.wrongPitchCount + targetAnalysis.missedNoteCount;

  const scoreDelta = targetAnalysis.overallScore - baseAnalysis.overallScore;
  const errorCountDelta = targetErrs - baseErrs;
  const jitterDeltaMs = round1(targetAnalysis.rhythmJitterMs - baseAnalysis.rhythmJitterMs);

  const baseByKey = collapseMatchesByNoteKey(baseAnalysis.noteMatches);
  const targetByKey = collapseMatchesByNoteKey(targetAnalysis.noteMatches);

  const fixedNotes: AnalyzedNoteMatch[] = [];
  const persistentNotes: AnalyzedNoteMatch[] = [];
  const regressedNotes: AnalyzedNoteMatch[] = [];

  for (const [noteKey, targetMatch] of targetByKey.entries()) {
    const baseMatch = baseByKey.get(noteKey);
    if (!baseMatch) continue;

    const baseFailed = isPitchFailStatus(baseMatch.status);
    const targetFailed = isPitchFailStatus(targetMatch.status);

    if (baseFailed && targetMatch.status === 'matched') {
      fixedNotes.push(targetMatch);
    } else if (baseFailed && targetFailed) {
      persistentNotes.push(targetMatch);
    } else if (baseMatch.status === 'matched' && targetFailed) {
      regressedNotes.push(targetMatch);
    }
  }

  return {
    baseTakeId: baseTake.id,
    targetTakeId: targetTake.id,
    baseTakeNumber: baseTake.takeNumber,
    targetTakeNumber: targetTake.takeNumber,
    scoreDelta,
    errorCountDelta,
    jitterDeltaMs,
    fixedNotes,
    persistentNotes,
    regressedNotes,
  };
}

// ============================================================================
// 5. Cross-Take Stubborn Mistake Aggregation
// ============================================================================

interface NoteAttemptRecord {
  isPitchFail: boolean;
  isWrongPitch: boolean;
  isMissed: boolean;
  isTimingBad: boolean;
}

interface NoteAccumulator {
  expected: ExpectedScoreNote;
  records: NoteAttemptRecord[];
  pitchFailCount: number;
  wrongPitchCount: number;
  missedCount: number;
  timingFailCount: number;
  wrongNoteFreq: Map<string, number>;
  timingErrors: number[];
}

function buildInsightSummaryText(params: {
  expected: ExpectedScoreNote;
  attempts: number;
  failCount: number;
  dominantKind: 'missed' | 'wrong-pitch' | 'timing';
  mostCommonWrongNote: string | null;
  avgTimingErrorMs: number | null;
  status: StubbornNoteStatus;
}): string {
  const {
    expected,
    attempts,
    failCount,
    dominantKind,
    mostCommonWrongNote,
    avgTimingErrorMs,
    status,
  } = params;
  const handLabel = expected.hand === 'rh' ? '右手' : '左手';
  const prefix = `M${expected.barIndex + 1} 拍${formatBeat(expected.beatInBar)} ${handLabel} ${expected.noteName}`;

  if (status === 'conquered') {
    if (dominantKind === 'missed') {
      return `${prefix}：已攻克 ✓（前漏${failCount}遍，近期全中）`;
    }
    if (dominantKind === 'timing') {
      return `${prefix}：已攻克 ✓（前偏拍${failCount}遍，近期已稳）`;
    }
    return `${prefix}：已攻克 ✓（前错${failCount}遍，近期全中）`;
  }

  if (status === 'improving') {
    if (dominantKind === 'missed') {
      return `${prefix}：进步中（${attempts}遍漏${failCount}遍，最近已弹中）`;
    }
    if (dominantKind === 'timing') {
      return `${prefix}：进步中（${attempts}遍偏拍${failCount}遍，最近已稳）`;
    }
    return `${prefix}：进步中（${attempts}遍错${failCount}遍，最近已弹中）`;
  }

  if (status === 'regression') {
    if (dominantKind === 'missed') {
      return `${prefix}：新出现漏音（最近1遍漏弹）`;
    }
    if (dominantKind === 'timing') {
      const timingSuffix =
        avgTimingErrorMs !== null ? `（均 ${formatSignedIntMs(avgTimingErrorMs)}）` : '';
      return `${prefix}：新出现节奏偏差${timingSuffix}`;
    }
    return `${prefix}：新出现错音${mostCommonWrongNote ? `（实弹 ${mostCommonWrongNote}）` : ''}`;
  }

  // status === 'stubborn'
  if (dominantKind === 'wrong-pitch') {
    return `${prefix}：${attempts}遍错${failCount}遍${mostCommonWrongNote ? `（常弹成 ${mostCommonWrongNote}）` : ''}`;
  }
  if (dominantKind === 'missed') {
    return `${prefix}：${attempts}遍漏${failCount}遍`;
  }
  const avgStr = avgTimingErrorMs !== null ? formatSignedIntMs(avgTimingErrorMs) : '0ms';
  return `${prefix}：${attempts}遍节奏偏差均 ${avgStr}`;
}

function pickMostCommonWrongNote(
  wrongNoteFreq: ReadonlyMap<string, number>,
): { note: string | null; count: number } {
  let bestNote: string | null = null;
  let bestCount = 0;
  for (const [note, count] of wrongNoteFreq.entries()) {
    if (count > bestCount || (count === bestCount && bestNote !== null && note < bestNote)) {
      bestNote = note;
      bestCount = count;
    }
  }
  return { note: bestNote, count: bestCount };
}

function buildBarIssueTags(params: {
  measures: readonly MeasureDiagnosis[];
  stubbornCount: number;
  conqueredCount: number;
  avgMeanRelativeTimingMs: number | null;
}): string[] {
  const { measures, stubbornCount, conqueredCount, avgMeanRelativeTimingMs } = params;
  const attempts = measures.length;
  const tags: string[] = [];

  if (stubbornCount > 0) {
    tags.push(`顽固${stubbornCount}音`);
  }
  if (conqueredCount > 0) {
    tags.push(`已攻克${conqueredCount}音`);
  }

  if (attempts >= 2) {
    const threshold = Math.ceil(attempts * 0.5);
    const missedTakes = measures.filter((m) => m.missedCount > 0).length;
    const wrongTakes = measures.filter((m) => m.wrongPitchCount > 0).length;
    if (missedTakes >= threshold) {
      tags.push('常漏音');
    } else if (wrongTakes >= threshold && stubbornCount === 0) {
      tags.push('常错音');
    }
  } else if (attempts === 1) {
    if (measures[0].wrongPitchCount > 0) tags.push(`错${measures[0].wrongPitchCount}音`);
    if (measures[0].missedCount > 0) tags.push(`漏${measures[0].missedCount}音`);
  }

  if (avgMeanRelativeTimingMs !== null) {
    if (avgMeanRelativeTimingMs <= -30) {
      tags.push(`均抢拍-${Math.round(Math.abs(avgMeanRelativeTimingMs))}ms`);
    } else if (avgMeanRelativeTimingMs >= 30) {
      tags.push(`均拖拍+${Math.round(avgMeanRelativeTimingMs)}ms`);
    }
  }

  return tags;
}

/**
 * Aggregates comparable takes for `selectedTake` to detect stubborn mistakes,
 * conquered notes, improving notes, per-bar heat metrics, a smart weakest A–B loop
 * recommendation, and a cumulative progress diff.
 */
export function aggregateStubbornIssues(
  takes: readonly PracticeTake[],
  selectedTake: PracticeTake,
  syncIndex: SyncIndex,
  options?: { maxTakes?: number; timingWarnMs?: number; sameSessionOnly?: boolean },
): StubbornProgressSummary {
  const groupKey = makeTakeScopeKey(selectedTake);
  const grouped = groupComparableTakes(takes, selectedTake, {
    maxTakes: options?.maxTakes,
    sameSessionOnly: options?.sameSessionOnly,
  });
  const timingWarnMs = options?.timingWarnMs ?? DEFAULT_TIMING_WARN_MS;

  const analyses = grouped.map((t) => getCachedTakeAnalysis(t, syncIndex));
  const selectedIdx = grouped.findIndex((t) => t.id === selectedTake.id);
  const selectedAnalysis =
    selectedIdx >= 0 ? analyses[selectedIdx] : getCachedTakeAnalysis(selectedTake, syncIndex);

  // Accumulate per-note outcomes across chronological takes (oldest -> newest)
  const noteAccumulators = new Map<string, NoteAccumulator>();

  for (const analysis of analyses) {
    const collapsed = collapseMatchesByNoteKey(analysis.noteMatches);
    for (const [noteKey, match] of collapsed.entries()) {
      let acc = noteAccumulators.get(noteKey);
      if (!acc) {
        acc = {
          expected: match.expected,
          records: [],
          pitchFailCount: 0,
          wrongPitchCount: 0,
          missedCount: 0,
          timingFailCount: 0,
          wrongNoteFreq: new Map<string, number>(),
          timingErrors: [],
        };
        noteAccumulators.set(noteKey, acc);
      }

      const isWrongPitch = match.status === 'wrong-pitch';
      const isMissed = match.status === 'missed';
      const isPitchFail = isWrongPitch || isMissed;
      const isTimingBad =
        match.status === 'matched' &&
        Math.abs(match.relativeTimingErrorMs ?? 0) >= timingWarnMs;

      acc.records.push({
        isPitchFail,
        isWrongPitch,
        isMissed,
        isTimingBad,
      });

      if (isPitchFail) acc.pitchFailCount += 1;
      if (isWrongPitch) {
        acc.wrongPitchCount += 1;
        if (match.performed) {
          const playedName = match.performed.noteName;
          acc.wrongNoteFreq.set(playedName, (acc.wrongNoteFreq.get(playedName) ?? 0) + 1);
        }
      }
      if (isMissed) acc.missedCount += 1;
      if (isTimingBad) acc.timingFailCount += 1;
      if (match.status === 'matched' && match.relativeTimingErrorMs !== null) {
        acc.timingErrors.push(match.relativeTimingErrorMs);
      }
    }
  }

  const stubbornNotes: StubbornNoteInsight[] = [];
  const conqueredNotes: StubbornNoteInsight[] = [];
  const improvingNotes: StubbornNoteInsight[] = [];

  for (const [noteKey, acc] of noteAccumulators.entries()) {
    const attempts = acc.records.length;
    if (attempts < 2) continue;

    const isPitchMode = acc.pitchFailCount > 0;
    const isTimingMode =
      !isPitchMode &&
      acc.timingFailCount >= 2 &&
      acc.timingFailCount / attempts >= 0.6;

    if (!isPitchMode && !isTimingMode) continue;

    const failSequence = isPitchMode
      ? acc.records.map((r) => r.isPitchFail)
      : acc.records.map((r) => r.isTimingBad);

    const failCount = isPitchMode ? acc.pitchFailCount : acc.timingFailCount;
    const failRate = failCount / attempts;
    const recentFailed = failSequence[attempts - 1];
    const last2Failed = failSequence[attempts - 1] && failSequence[attempts - 2];
    const last2Passed = !failSequence[attempts - 1] && !failSequence[attempts - 2];
    const earlierFailed = failSequence.slice(0, attempts - 1).some(Boolean);

    let status: StubbornNoteStatus | null = null;
    if ((failRate >= 0.6 && recentFailed) || last2Failed) {
      status = 'stubborn';
    } else if (earlierFailed && (attempts === 2 ? !recentFailed : last2Passed)) {
      status = 'conquered';
    } else if (earlierFailed && !recentFailed) {
      status = 'improving';
    } else if (!earlierFailed && recentFailed) {
      status = 'regression';
    }

    if (!status) continue;

    const dominantKind: 'missed' | 'wrong-pitch' | 'timing' = isTimingMode
      ? 'timing'
      : acc.wrongPitchCount >= acc.missedCount
        ? 'wrong-pitch'
        : 'missed';

    const commonWrong =
      dominantKind === 'wrong-pitch'
        ? pickMostCommonWrongNote(acc.wrongNoteFreq)
        : { note: null, count: 0 };

    const avgTimingErrorMs =
      acc.timingErrors.length > 0 ? round1(mean(acc.timingErrors)) : null;

    const insight: StubbornNoteInsight = {
      noteKey,
      barIndex: acc.expected.barIndex,
      beatInBar: acc.expected.beatInBar,
      hand: acc.expected.hand,
      staffIndex: acc.expected.staffIndex,
      expectedMidi: acc.expected.midi,
      expectedNoteName: acc.expected.noteName,
      attempts,
      failCount,
      failRate,
      recentFailed,
      dominantKind,
      mostCommonWrongNote: commonWrong.note,
      mostCommonWrongCount: commonWrong.count,
      avgTimingErrorMs,
      status,
      summaryText: buildInsightSummaryText({
        expected: acc.expected,
        attempts,
        failCount,
        dominantKind,
        mostCommonWrongNote: commonWrong.note,
        avgTimingErrorMs,
        status,
      }),
    };

    if (status === 'stubborn') {
      stubbornNotes.push(insight);
    } else if (status === 'conquered') {
      conqueredNotes.push(insight);
    } else if (status === 'improving') {
      improvingNotes.push(insight);
    }
  }

  stubbornNotes.sort(
    (a, b) =>
      b.failRate - a.failRate ||
      b.failCount - a.failCount ||
      a.barIndex - b.barIndex ||
      a.beatInBar - b.beatInBar ||
      a.expectedMidi - b.expectedMidi,
  );

  conqueredNotes.sort(
    (a, b) =>
      b.failCount - a.failCount ||
      b.failRate - a.failRate ||
      a.barIndex - b.barIndex ||
      a.beatInBar - b.beatInBar,
  );

  improvingNotes.sort(
    (a, b) =>
      b.failCount - a.failCount ||
      b.failRate - a.failRate ||
      a.barIndex - b.barIndex ||
      a.beatInBar - b.beatInBar,
  );

  // Per-bar aggregation across all practiced bars in the group
  const measuresByBar = new Map<number, MeasureDiagnosis[]>();
  for (const analysis of analyses) {
    for (const measure of analysis.measures) {
      let list = measuresByBar.get(measure.barIndex);
      if (!list) {
        list = [];
        measuresByBar.set(measure.barIndex, list);
      }
      list.push(measure);
    }
  }

  const stubbornCountByBar = new Map<number, number>();
  for (const n of stubbornNotes) {
    stubbornCountByBar.set(n.barIndex, (stubbornCountByBar.get(n.barIndex) ?? 0) + 1);
  }
  const conqueredCountByBar = new Map<number, number>();
  for (const n of conqueredNotes) {
    conqueredCountByBar.set(n.barIndex, (conqueredCountByBar.get(n.barIndex) ?? 0) + 1);
  }

  const barAggregates: StubbornBarAggregate[] = Array.from(measuresByBar.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([barIndex, barMeasures]) => {
      const avgSeverity = clamp(
        Math.round(mean(barMeasures.map((m) => m.issueSeverity))),
        0,
        100,
      );
      const stubbornCount = stubbornCountByBar.get(barIndex) ?? 0;
      const conqueredCount = conqueredCountByBar.get(barIndex) ?? 0;
      const avgPitchAccuracy = mean(barMeasures.map((m) => m.pitchAccuracy));
      const relTimings = barMeasures
        .map((m) => m.meanRelativeTimingMs)
        .filter((v): v is number => v !== null);
      const avgMeanRelativeTimingMs =
        relTimings.length > 0 ? round1(mean(relTimings)) : null;

      return {
        barIndex,
        attempts: barMeasures.length,
        avgSeverity,
        stubbornCount,
        conqueredCount,
        avgPitchAccuracy,
        avgMeanRelativeTimingMs,
        issueTags: buildBarIssueTags({
          measures: barMeasures,
          stubbornCount,
          conqueredCount,
          avgMeanRelativeTimingMs,
        }),
      };
    });

  const suggestedLoop =
    grouped.length >= 2
      ? suggestWeakestLoopWindow(
          barAggregates.map((b) => ({
            barIndex: b.barIndex,
            severity: b.avgSeverity + b.stubbornCount * STUBBORN_BAR_WEIGHT,
          })),
        )
      : suggestWeakestLoopWindow(
          selectedAnalysis.measures.map((m) => ({
            barIndex: m.barIndex,
            severity: m.issueSeverity,
          })),
        );

  let latestDiff: TakeDiffSummary | null = null;
  if (grouped.length >= 2) {
    const targetIdx =
      selectedIdx > 0 && selectedIdx < grouped.length ? selectedIdx : grouped.length - 1;
    latestDiff = computeTakeDiff(
      grouped[0],
      analyses[0],
      grouped[targetIdx],
      analyses[targetIdx],
    );
  }

  return {
    groupKey,
    takeIds: grouped.map((t) => t.id),
    takeCount: grouped.length,
    stubbornNotes,
    conqueredNotes,
    improvingNotes,
    barAggregates,
    suggestedLoop,
    latestDiff,
  };
}
