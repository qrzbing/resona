import type * as alphaTab from '@coderline/alphatab';
import type {
  AnalyzedNoteMatch,
  BarHeatmapRect,
  HeatmapMode,
  MeasureDiagnosis,
  NoteHeatmapMarker,
  PracticeTake,
  ScoreHeatmapGeometry,
  StubbornBarAggregate,
  StubbornProgressSummary,
  TakeAnalysisResult,
} from '../recordingTypes';
import { computeScoreHash } from '../recordingTypes';

const DEFAULT_TIMING_WARN_MS = 55;

export interface BuildScoreHeatmapGeometryParams {
  api: alphaTab.AlphaTabApi;
  hostEl: HTMLElement;
  validAlphaTex: string;
  mode: Exclude<HeatmapMode, 'off'>;
  take: PracticeTake;
  analysis: TakeAnalysisResult | null;
  stubborn: StubbornProgressSummary | null;
  timingWarnMs?: number;
}

function formatBeatLabel(beatInBar: number): string {
  const rounded = Math.round(beatInBar * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}` : rounded.toFixed(1);
}

function formatSignedMs(ms: number): string {
  const rounded = Math.round(ms);
  return `${rounded > 0 ? '+' : ''}${rounded}ms`;
}

function computeSingleBarBadge(diag: MeasureDiagnosis): {
  badgeText: string | null;
  badgeTone: BarHeatmapRect['badgeTone'];
} {
  const wrong = diag.wrongPitchCount;
  const missed = diag.missedCount;
  const extra = diag.extraCount;
  const meanTiming = diag.meanRelativeTimingMs;

  if (wrong + missed > 0) {
    let label = '';
    if (wrong > 0 && missed > 0) label = `错${wrong}漏${missed}`;
    else if (wrong > 0) label = `错${wrong}`;
    else label = `漏${missed}`;
    return { badgeText: label, badgeTone: 'err' };
  }

  if (extra > 0) {
    return {
      badgeText: `多${extra}`,
      badgeTone: diag.issueSeverity >= 40 ? 'err' : 'warn',
    };
  }

  if (meanTiming !== null && Math.abs(meanTiming) >= 35) {
    return {
      badgeText: formatSignedMs(meanTiming),
      badgeTone: Math.abs(meanTiming) >= 70 || diag.issueSeverity >= 45 ? 'err' : 'warn',
    };
  }

  if (diag.issueSeverity >= 15) {
    return {
      badgeText: diag.issueTags[0] ?? '弱项',
      badgeTone: diag.issueSeverity >= 45 ? 'err' : 'warn',
    };
  }

  if (diag.issueSeverity === 0) {
    return { badgeText: null, badgeTone: 'ok' };
  }

  return { badgeText: null, badgeTone: 'warn' };
}

function computeStubbornBarBadge(agg: StubbornBarAggregate): {
  badgeText: string | null;
  badgeTone: BarHeatmapRect['badgeTone'];
} {
  if (agg.stubbornCount > 0) {
    return { badgeText: `顽固${agg.stubbornCount}`, badgeTone: 'err' };
  }
  if (agg.avgSeverity >= 25) {
    return {
      badgeText: '弱项',
      badgeTone: agg.avgSeverity >= 45 ? 'err' : 'warn',
    };
  }
  return { badgeText: null, badgeTone: 'ok' };
}

interface ResolvedBarGeometry {
  x: number;
  y: number;
  w: number;
  h: number;
  isFirstOfLine: boolean;
  rhRect?: { x: number; y: number; w: number; h: number; errorCount: number };
  lhRect?: { x: number; y: number; w: number; h: number; errorCount: number };
}

function resolveTargetTrackBarGeometry(
  boundsLookup: alphaTab.rendering.BoundsLookup,
  barIndex: number,
  trackIndex: number,
  offsetX: number,
  offsetY: number,
  staffErrMap: Map<string, number>,
): { geom: ResolvedBarGeometry | null; foundOtherTrack: boolean } {
  const mb = boundsLookup.findMasterBarByIndex(barIndex);
  if (!mb) {
    // Safely skip folded MultiBarRest or unrendered master bars
    return { geom: null, foundOtherTrack: false };
  }

  const trackBars = mb.bars.filter((b) => b.bar?.staff?.track?.index === trackIndex);
  if (trackBars.length === 0) {
    return { geom: null, foundOtherTrack: mb.bars.length > 0 };
  }

  const isSingleTrackRendered =
    mb.bars.length > 0 && mb.bars.every((b) => b.bar?.staff?.track?.index === trackIndex);

  let bx: number;
  let by: number;
  let bw: number;
  let bh: number;

  if (isSingleTrackRendered) {
    bx = offsetX + mb.lineAlignedBounds.x;
    by = offsetY + mb.lineAlignedBounds.y;
    bw = mb.lineAlignedBounds.w;
    bh = mb.lineAlignedBounds.h;
  } else {
    // Multi-track full score: isolate vertical span to the recorded track's staves
    const minY = Math.min(...trackBars.map((b) => b.visualBounds.y));
    const maxY = Math.max(...trackBars.map((b) => b.visualBounds.y + b.visualBounds.h));
    bx = offsetX + mb.lineAlignedBounds.x;
    by = offsetY + minY;
    bw = mb.lineAlignedBounds.w;
    bh = maxY - minY;
  }

  if (
    !Number.isFinite(bx) ||
    !Number.isFinite(by) ||
    !Number.isFinite(bw) ||
    !Number.isFinite(bh) ||
    bw <= 0 ||
    bh <= 0
  ) {
    return { geom: null, foundOtherTrack: false };
  }

  // In ScoreTab dual-stave mode, find() picks the first BarBounds (standard notation)
  const rhBar = trackBars.find((b) => b.bar.staff.index === 0);
  const lhBar = trackBars.find((b) => b.bar.staff.index === 1);

  return {
    foundOtherTrack: false,
    geom: {
      x: bx,
      y: by,
      w: bw,
      h: bh,
      isFirstOfLine: mb.isFirstOfLine,
      rhRect: rhBar
        ? {
            x: offsetX + rhBar.visualBounds.x,
            y: offsetY + rhBar.visualBounds.y,
            w: rhBar.visualBounds.w,
            h: rhBar.visualBounds.h,
            errorCount: staffErrMap.get(`${barIndex}:0`) ?? 0,
          }
        : undefined,
      lhRect: lhBar
        ? {
            x: offsetX + lhBar.visualBounds.x,
            y: offsetY + lhBar.visualBounds.y,
            w: lhBar.visualBounds.w,
            h: lhBar.visualBounds.h,
            errorCount: staffErrMap.get(`${barIndex}:1`) ?? 0,
          }
        : undefined,
    },
  };
}

function findNoteHeadBoundsByKey(
  score: alphaTab.model.Score,
  boundsLookup: alphaTab.rendering.BoundsLookup,
  noteKey: string,
): { barIndex: number; bounds: alphaTab.rendering.Bounds } | null {
  const parts = noteKey.split(':').map(Number);
  if (parts.length < 6 || parts.some((n) => Number.isNaN(n))) return null;
  const [t, s, b, v, bt, noteIdx] = parts;
  const modelBeat = score.tracks[t]?.staves[s]?.bars[b]?.voices[v]?.beats[bt];
  if (!modelBeat) return null;

  // Use findBeats so stringed ScoreTab dual-registration safely resolves [0] (standard notation) first
  const beatBoundsList = boundsLookup.findBeats(modelBeat);
  if (!beatBoundsList || beatBoundsList.length === 0) return null;

  for (const bb of beatBoundsList) {
    const nb = bb.notes?.find((item) => item.note.index === noteIdx);
    const nh = nb?.noteHeadBounds;
    if (nh && Number.isFinite(nh.x) && Number.isFinite(nh.y) && nh.w >= 0 && nh.h >= 0) {
      return { barIndex: b, bounds: nh };
    }
  }
  return null;
}

function buildSingleNoteTooltip(
  match: AnalyzedNoteMatch,
  kind: Exclude<NoteHeatmapMarker['kind'], 'stubborn'>,
  repeatTotal: number,
  repeatAbnormal: number,
): string {
  const barLabel = `M${match.expected.barIndex + 1}`;
  const beatLabel = `拍${formatBeatLabel(match.expected.beatInBar)}`;
  const handLabel = match.expected.hand === 'rh' ? '右手' : '左手';
  const expectedName = match.expected.noteName;
  const actualName = match.performed?.noteName ?? null;
  const repeatSuffix = repeatTotal > 1 ? `（${repeatTotal}遍中异常${repeatAbnormal}遍）` : '';

  switch (kind) {
    case 'wrong-pitch':
      return `${barLabel} ${beatLabel} ${handLabel} 错音：应弹 ${expectedName} → 实弹 ${actualName ?? '?'}${repeatSuffix}`;
    case 'missed':
      return `${barLabel} ${beatLabel} ${handLabel} 漏弹：${expectedName}${repeatSuffix}`;
    case 'rush':
      return `${barLabel} ${beatLabel} ${handLabel} ${expectedName} 抢拍 ${formatSignedMs(match.relativeTimingErrorMs ?? 0)}${repeatSuffix}`;
    case 'drag':
      return `${barLabel} ${beatLabel} ${handLabel} ${expectedName} 拖拍 ${formatSignedMs(match.relativeTimingErrorMs ?? 0)}${repeatSuffix}`;
  }
}

/**
 * Extracts alphaTab 1.9 SVG-space coordinates for the Phase 2A hybrid dual-layer
 * score heatmap (measure tint/strip/badge rectangles + abnormal notehead rings).
 */
export function buildScoreHeatmapGeometry(
  params: BuildScoreHeatmapGeometryParams,
): ScoreHeatmapGeometry | null {
  const { api, hostEl, validAlphaTex, mode, take, analysis, stubborn } = params;
  const timingWarnMs = params.timingWarnMs ?? DEFAULT_TIMING_WARN_MS;

  const { score, boundsLookup } = api;
  if (!score || !boundsLookup) return null;
  if (mode === 'single' && !analysis) return null;
  if (mode === 'stubborn' && !stubborn) return null;

  // 1. Detect score edits since recording so stale noteKeys never mis-annotate notes
  const staleScoreWarning = computeScoreHash(validAlphaTex) !== take.scoreHash;

  // 2. Measure .at-surface offset & full scroll dimensions (prevents Horizontal mode clipping)
  const surfaceEl = hostEl.querySelector('.at-surface') as HTMLElement | null;
  const offsetX = surfaceEl ? surfaceEl.offsetLeft : 0;
  const offsetY = surfaceEl ? surfaceEl.offsetTop : 0;
  const surfaceWidth = Math.max(surfaceEl?.scrollWidth ?? 0, hostEl.scrollWidth);
  const surfaceHeight = Math.max(surfaceEl?.scrollHeight ?? 0, hostEl.scrollHeight);

  // 3. Pre-aggregate per-bar, per-staff error counts for RH/LH sub-rects
  const staffErrMap = new Map<string, number>();
  if (mode === 'single' && analysis) {
    for (const m of analysis.noteMatches) {
      if (m.status !== 'matched') {
        const key = `${m.expected.barIndex}:${m.expected.staffIndex}`;
        staffErrMap.set(key, (staffErrMap.get(key) ?? 0) + 1);
      }
    }
  } else if (mode === 'stubborn' && stubborn) {
    for (const insight of stubborn.stubbornNotes) {
      const key = `${insight.barIndex}:${insight.staffIndex}`;
      staffErrMap.set(key, (staffErrMap.get(key) ?? 0) + 1);
    }
  }

  // 4. Build bar-level heatmap rectangles (filtered strictly to take.trackIndex)
  const bars: BarHeatmapRect[] = [];
  let totalTargetBars = 0;
  let renderedTargetTrackBars = 0;
  let sawOtherTrackOnly = false;

  if (mode === 'single' && analysis) {
    totalTargetBars = analysis.measures.length;
    for (const diag of analysis.measures) {
      const resolved = resolveTargetTrackBarGeometry(
        boundsLookup,
        diag.barIndex,
        take.trackIndex,
        offsetX,
        offsetY,
        staffErrMap,
      );
      if (resolved.foundOtherTrack) sawOtherTrackOnly = true;
      if (!resolved.geom) continue;
      renderedTargetTrackBars += 1;

      const { badgeText, badgeTone } = computeSingleBarBadge(diag);
      bars.push({
        barIndex: diag.barIndex,
        x: resolved.geom.x,
        y: resolved.geom.y,
        w: resolved.geom.w,
        h: resolved.geom.h,
        isFirstOfLine: resolved.geom.isFirstOfLine,
        severity: diag.issueSeverity,
        badgeText,
        badgeTone,
        diagnosis: diag,
        rhRect: resolved.geom.rhRect,
        lhRect: resolved.geom.lhRect,
      });
    }
  } else if (mode === 'stubborn' && stubborn) {
    totalTargetBars = stubborn.barAggregates.length;
    const singleDiagByBar = new Map<number, MeasureDiagnosis>();
    if (analysis) {
      for (const diag of analysis.measures) {
        singleDiagByBar.set(diag.barIndex, diag);
      }
    }

    for (const agg of stubborn.barAggregates) {
      const resolved = resolveTargetTrackBarGeometry(
        boundsLookup,
        agg.barIndex,
        take.trackIndex,
        offsetX,
        offsetY,
        staffErrMap,
      );
      if (resolved.foundOtherTrack) sawOtherTrackOnly = true;
      if (!resolved.geom) continue;
      renderedTargetTrackBars += 1;

      const { badgeText, badgeTone } = computeStubbornBarBadge(agg);
      bars.push({
        barIndex: agg.barIndex,
        x: resolved.geom.x,
        y: resolved.geom.y,
        w: resolved.geom.w,
        h: resolved.geom.h,
        isFirstOfLine: resolved.geom.isFirstOfLine,
        severity: Math.max(0, Math.min(100, Math.round(agg.avgSeverity))),
        badgeText,
        badgeTone,
        diagnosis: singleDiagByBar.get(agg.barIndex),
        stubbornBar: agg,
        rhRect: resolved.geom.rhRect,
        lhRect: resolved.geom.lhRect,
      });
    }
  }

  // 5. Build note-level markers (skipped cleanly when score changed or recorded track is hidden)
  const notes: NoteHeatmapMarker[] = [];

  if (!staleScoreWarning && renderedTargetTrackBars > 0) {
    if (mode === 'single' && analysis) {
      // Worst-status deduplication per noteKey (handles native \ro/\rc repeats cleanly)
      const rankMatch = (m: AnalyzedNoteMatch): number => {
        if (m.status === 'wrong-pitch') return 4;
        if (m.status === 'missed') return 3;
        const absDt = Math.abs(m.relativeTimingErrorMs ?? 0);
        if (absDt >= timingWarnMs) return 2 + Math.min(0.99, absDt / 10000);
        return 1;
      };

      const isAbnormal = (m: AnalyzedNoteMatch): boolean =>
        m.status === 'wrong-pitch' ||
        m.status === 'missed' ||
        (m.relativeTimingErrorMs !== null && Math.abs(m.relativeTimingErrorMs) >= timingWarnMs);

      const worstByNoteKey = new Map<
        string,
        { match: AnalyzedNoteMatch; rank: number; total: number; abnormal: number }
      >();

      for (const m of analysis.noteMatches) {
        const key = m.expected.noteKey;
        const r = rankMatch(m);
        const abn = isAbnormal(m) ? 1 : 0;
        const prev = worstByNoteKey.get(key);
        if (!prev) {
          worstByNoteKey.set(key, { match: m, rank: r, total: 1, abnormal: abn });
        } else {
          prev.total += 1;
          prev.abnormal += abn;
          if (r > prev.rank) {
            prev.match = m;
            prev.rank = r;
          }
        }
      }

      for (const [noteKey, entry] of worstByNoteKey) {
        const { match, total, abnormal } = entry;
        let kind: Exclude<NoteHeatmapMarker['kind'], 'stubborn'> | null = null;
        if (match.status === 'wrong-pitch') {
          kind = 'wrong-pitch';
        } else if (match.status === 'missed') {
          kind = 'missed';
        } else if (
          match.relativeTimingErrorMs !== null &&
          match.relativeTimingErrorMs <= -timingWarnMs
        ) {
          kind = 'rush';
        } else if (
          match.relativeTimingErrorMs !== null &&
          match.relativeTimingErrorMs >= timingWarnMs
        ) {
          kind = 'drag';
        }

        // Skip normal matched notes to keep notation crisp and uncluttered
        if (!kind) continue;

        const resolved = findNoteHeadBoundsByKey(score, boundsLookup, noteKey);
        if (!resolved) continue;
        const nh = resolved.bounds;

        notes.push({
          id: `hm-${noteKey}`,
          noteKey,
          barIndex: resolved.barIndex,
          cx: offsetX + nh.x + nh.w / 2,
          cy: offsetY + nh.y + nh.h / 2,
          rx: Math.max(7, nh.w / 2 + 3.5),
          ry: Math.max(6, nh.h / 2 + 3),
          kind,
          timingMs: match.relativeTimingErrorMs,
          expectedName: match.expected.noteName,
          actualName: match.performed?.noteName ?? null,
          tooltip: buildSingleNoteTooltip(match, kind, total, abnormal),
          match,
        });
      }
    } else if (mode === 'stubborn' && stubborn) {
      const seenKeys = new Set<string>();
      for (const insight of stubborn.stubbornNotes) {
        if (seenKeys.has(insight.noteKey)) continue;
        seenKeys.add(insight.noteKey);

        const resolved = findNoteHeadBoundsByKey(score, boundsLookup, insight.noteKey);
        if (!resolved) continue;
        const nh = resolved.bounds;

        notes.push({
          id: `hm-stubborn-${insight.noteKey}`,
          noteKey: insight.noteKey,
          barIndex: resolved.barIndex,
          cx: offsetX + nh.x + nh.w / 2,
          cy: offsetY + nh.y + nh.h / 2,
          rx: Math.max(8, nh.w / 2 + 4),
          ry: Math.max(7, nh.h / 2 + 3.5),
          kind: 'stubborn',
          timingMs: insight.avgTimingErrorMs,
          expectedName: insight.expectedNoteName,
          actualName: insight.mostCommonWrongNote,
          tooltip: insight.summaryText,
          stubborn: insight,
        });
      }
    }
  }

  const trackHiddenWarning =
    totalTargetBars > 0 &&
    renderedTargetTrackBars === 0 &&
    (!staleScoreWarning || sawOtherTrackOnly);

  return {
    mode,
    surfaceWidth,
    surfaceHeight,
    bars,
    notes,
    staleScoreWarning,
    trackHiddenWarning,
  };
}
