import { useId, useMemo, useState, type KeyboardEvent } from 'react';
import type { LoopRange } from '../types';
import type { PracticeTake } from '../recordingTypes';

export type ProgressMetricKey = 'errors' | 'jitter' | 'score';

export interface TakeProgressCardProps {
  comparableTakes: PracticeTake[]; // chronological oldest -> newest (length >= 2)
  selectedTakeId: string;
  compareBaseTakeId: string | null;
  onSelectTake: (takeId: string) => void;
  onCompareBaseChange?: (baseTakeId: string) => void;
}

const SVG_W = 360;
const SVG_H = 118;
const PAD_LEFT = 34;
const PAD_RIGHT = 26;
const PAD_TOP = 26;
const PAD_BOTTOM = 22;
const PLOT_W = SVG_W - PAD_LEFT - PAD_RIGHT;
const PLOT_H = SVG_H - PAD_TOP - PAD_BOTTOM;
const JITTER_TARGET_MS = 30;

function formatScope(range: LoopRange | null): string {
  if (!range) return '全曲';
  if (range.startBar === range.endBar) return `M${range.startBar + 1}`;
  return `M${range.startBar + 1}–M${range.endBar + 1}`;
}

function formatDateTime(ts: number): string {
  const d = new Date(ts);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${mi}`;
}

function getErrorCount(take: PracticeTake): number {
  const q = take.quickSummary;
  if (!q) return 0;
  return Math.max(0, Math.round(q.wrongNoteCount + q.missedNoteCount));
}

function getJitterMs(take: PracticeTake): number {
  const q = take.quickSummary;
  if (!q) return 0;
  return Math.max(0, Math.round(q.rhythmJitterMs));
}

function getOverallScore(take: PracticeTake): number {
  const q = take.quickSummary;
  if (!q) return 0;
  return Math.max(0, Math.min(100, Math.round(q.overallScore)));
}

function getTrendMeta(
  firstVal: number,
  lastVal: number,
  lowerIsBetter: boolean,
): { arrow: string; tone: 'is-better' | 'is-worse' | 'is-flat' } {
  const delta = lastVal - firstVal;
  if (delta === 0) return { arrow: '', tone: 'is-flat' };
  const arrow = delta < 0 ? '↓' : '↑';
  const improved = lowerIsBetter ? delta < 0 : delta > 0;
  return { arrow, tone: improved ? 'is-better' : 'is-worse' };
}

function computeNiceMax(metric: ProgressMetricKey, values: readonly number[]): number {
  if (metric === 'score') return 100;
  const maxVal = values.reduce((acc, v) => Math.max(acc, v), 0);
  if (metric === 'jitter') {
    return Math.max(60, Math.ceil((Math.max(maxVal, JITTER_TARGET_MS + 10) * 1.15) / 20) * 20);
  }
  // errors
  if (maxVal <= 4) return 4;
  if (maxVal <= 20) return Math.ceil(maxVal / 2) * 2;
  return Math.ceil(maxVal / 5) * 5;
}

export function TakeProgressCard({
  comparableTakes,
  selectedTakeId,
  compareBaseTakeId,
  onSelectTake,
  onCompareBaseChange,
}: TakeProgressCardProps) {
  const reactId = useId();
  const gradId = `rec-prog-grad-${reactId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const selectId = `rec-prog-base-${reactId.replace(/[^a-zA-Z0-9_-]/g, '')}`;

  const firstTake = comparableTakes[0];
  const latestTake = comparableTakes[comparableTakes.length - 1];

  const scopeKey = firstTake
    ? `${firstTake.scoreId}|${firstTake.trackIndex}|${firstTake.handTarget}|${
        firstTake.loopRange ? `${firstTake.loopRange.startBar}-${firstTake.loopRange.endBar}` : 'full'
      }`
    : '';

  const defaultMetric = useMemo<ProgressMetricKey>(() => {
    const hasAnyErrors = comparableTakes.some((t) => getErrorCount(t) > 0);
    return hasAnyErrors ? 'errors' : 'jitter';
  }, [comparableTakes]);

  const [metricOverride, setMetricOverride] = useState<{
    scopeKey: string;
    metric: ProgressMetricKey;
  } | null>(null);

  const activeMetric: ProgressMetricKey =
    metricOverride && metricOverride.scopeKey === scopeKey
      ? metricOverride.metric
      : defaultMetric;

  const handleSelectMetric = (metric: ProgressMetricKey) => {
    setMetricOverride({ scopeKey, metric });
  };

  if (comparableTakes.length < 2 || !firstTake || !latestTake) {
    return null;
  }

  const n = comparableTakes.length;
  const scopeLabel = formatScope(firstTake.loopRange);

  const firstErr = getErrorCount(firstTake);
  const lastErr = getErrorCount(latestTake);
  const errTrend = getTrendMeta(firstErr, lastErr, true);

  const firstJit = getJitterMs(firstTake);
  const lastJit = getJitterMs(latestTake);
  const jitTrend = getTrendMeta(firstJit, lastJit, true);

  const values = comparableTakes.map((take) => {
    if (activeMetric === 'errors') return getErrorCount(take);
    if (activeMetric === 'jitter') return getJitterMs(take);
    return getOverallScore(take);
  });

  const yMax = computeNiceMax(activeMetric, values);
  const yMid = Math.round(yMax / 2);
  const yTicks = [0, yMid, yMax];

  const firstMetricVal = values[0];
  const lastMetricVal = values[n - 1];
  const lineColor = (() => {
    if (activeMetric === 'errors') {
      if (lastMetricVal < firstMetricVal || lastMetricVal === 0) return 'var(--hm-ok)';
      if (lastMetricVal > firstMetricVal) return 'var(--hm-err)';
      return 'var(--hm-warn)';
    }
    if (activeMetric === 'jitter') {
      if (lastMetricVal < firstMetricVal || lastMetricVal <= JITTER_TARGET_MS) return 'var(--hm-ok)';
      if (lastMetricVal > firstMetricVal) return 'var(--hm-drag)';
      return 'var(--accent)';
    }
    // score
    if (lastMetricVal > firstMetricVal || lastMetricVal >= 85) return 'var(--hm-ok)';
    if (lastMetricVal < firstMetricVal) return 'var(--hm-warn)';
    return 'var(--accent)';
  })();

  const xInset = Math.min(28, PLOT_W / (n * 2));
  const xSpan = Math.max(1, PLOT_W - xInset * 2);
  const baselineY = PAD_TOP + PLOT_H;

  const valueToY = (val: number): number => {
    const clamped = Math.max(0, Math.min(yMax, val));
    return baselineY - (clamped / yMax) * PLOT_H;
  };

  const points = comparableTakes.map((take, idx) => {
    const x = PAD_LEFT + xInset + (idx / (n - 1)) * xSpan;
    const val = values[idx];
    const y = valueToY(val);
    const isTempoStep =
      idx > 0 && Math.abs(take.tempoRate - comparableTakes[idx - 1].tempoRate) >= 0.01;
    return {
      take,
      idx,
      x,
      y,
      val,
      isTempoStep,
      isSelected: take.id === selectedTakeId,
      isCompareBase: compareBaseTakeId !== null && take.id === compareBaseTakeId,
    };
  });

  const linePath = points
    .map((pt, idx) => `${idx === 0 ? 'M' : 'L'} ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`)
    .join(' ');

  const areaPath =
    `${linePath} L ${points[n - 1].x.toFixed(1)} ${baselineY.toFixed(1)} ` +
    `L ${points[0].x.toFixed(1)} ${baselineY.toFixed(1)} Z`;

  // Compute tempo pills at index 0 and at every tempo step change (clamped inside SVG bounds)
  const tempoPills: Array<{
    idx: number;
    cx: number;
    label: string;
    isStepChange: boolean;
    prevPct?: number;
    pct: number;
  }> = [];
  for (let i = 0; i < points.length; i += 1) {
    if (i === 0 || points[i].isTempoStep) {
      const pct = Math.round(points[i].take.tempoRate * 100);
      const prevPct = i > 0 ? Math.round(points[i - 1].take.tempoRate * 100) : undefined;
      let cx = Math.max(PAD_LEFT + 18, Math.min(SVG_W - PAD_RIGHT - 18, points[i].x));
      const lastPill = tempoPills[tempoPills.length - 1];
      if (lastPill && cx - lastPill.cx < 34) {
        cx = Math.min(SVG_W - PAD_RIGHT - 18, lastPill.cx + 34);
      }
      tempoPills.push({
        idx: i,
        cx,
        label: `${pct}%`,
        isStepChange: i > 0,
        prevPct,
        pct,
      });
    }
  }

  const jitterTargetY = valueToY(JITTER_TARGET_MS);

  const formatPointValue = (val: number): string => {
    if (activeMetric === 'jitter') return `±${val}`;
    return `${val}`;
  };

  const formatTickLabel = (tick: number): string => {
    if (activeMetric === 'jitter' && tick > 0) return `±${tick}`;
    return `${tick}`;
  };

  const handlePointKeyDown = (e: KeyboardEvent<SVGGElement>, takeId: string) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onSelectTake(takeId);
    }
  };

  const baseCandidates = comparableTakes
    .map((take, idx) => ({ take, ordinal: idx + 1 }))
    .filter((entry) => entry.take.id !== selectedTakeId);

  const effectiveSelectValue =
    compareBaseTakeId && baseCandidates.some((c) => c.take.id === compareBaseTakeId)
      ? compareBaseTakeId
      : (baseCandidates[0]?.take.id ?? '');

  return (
    <div className="rec-progress-card" data-testid="take-progress-card">
      {/* 1. 1-Line Summary Header */}
      <div className="rec-progress-header">
        <span className="rec-progress-scope">
          {scopeLabel} · 近 {n} 遍
        </span>
        <div className="rec-progress-trends">
          <span className={`rec-progress-trend ${errTrend.tone}`}>
            错漏音 {firstErr} → {lastErr}
            {errTrend.arrow ? ` ${errTrend.arrow}` : ''}
          </span>
          <span className="rec-progress-sep" aria-hidden="true">
            ·
          </span>
          <span className={`rec-progress-trend ${jitTrend.tone}`}>
            抖动 ±{firstJit}ms → ±{lastJit}ms
            {jitTrend.arrow ? ` ${jitTrend.arrow}` : ''}
          </span>
        </div>
      </div>

      {/* 2. Metric Switch Pills */}
      <div className="rec-progress-controls">
        <div className="rec-progress-pills" role="tablist" aria-label="进步趋势指标切换">
          {(
            [
              { key: 'errors', label: '错漏音' },
              { key: 'jitter', label: '节奏抖动' },
              { key: 'score', label: '综合分' },
            ] as const
          ).map((item) => {
            const active = activeMetric === item.key;
            return (
              <button
                key={item.key}
                type="button"
                role="tab"
                aria-selected={active}
                className={`rec-progress-pill ${active ? 'is-active' : ''}`}
                onClick={() => handleSelectMetric(item.key)}
              >
                {item.label}
              </button>
            );
          })}
        </div>
        <span className={`rec-progress-hint ${activeMetric === 'jitter' ? 'is-target' : ''}`}>
          {activeMetric === 'jitter'
            ? `绿区 ≤±${JITTER_TARGET_MS}ms · 点击节点切换`
            : '点击节点切换复盘'}
        </span>
      </div>

      {/* 3. Pure SVG Sparkline */}
      <div className="rec-progress-chart-wrap">
        <svg
          className="rec-progress-svg"
          viewBox={`0 0 ${SVG_W} ${SVG_H}`}
          role="img"
          aria-label={`${scopeLabel}近 ${n} 遍${
            activeMetric === 'errors'
              ? '错漏音'
              : activeMetric === 'jitter'
                ? '节奏抖动'
                : '综合分'
          }趋势图`}
        >
          <defs>
            <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={lineColor} stopOpacity="0.24" />
              <stop offset="100%" stopColor={lineColor} stopOpacity="0.02" />
            </linearGradient>
          </defs>

          {/* Soft green ±30ms steady target zone (jitter metric only) */}
          {activeMetric === 'jitter' && (
            <g className="rec-progress-target-zone">
              <rect
                x={PAD_LEFT}
                y={jitterTargetY}
                width={PLOT_W}
                height={Math.max(0, baselineY - jitterTargetY)}
                fill="var(--hm-ok)"
                fillOpacity="0.1"
              />
              <line
                x1={PAD_LEFT}
                x2={SVG_W - PAD_RIGHT}
                y1={jitterTargetY}
                y2={jitterTargetY}
                stroke="var(--hm-ok)"
                strokeWidth="1"
                strokeDasharray="3 3"
                strokeOpacity="0.7"
              />
              <text
                x={SVG_W - PAD_RIGHT + 3}
                y={jitterTargetY + 3}
                textAnchor="start"
                className="rec-progress-target-label"
              >
                ±{JITTER_TARGET_MS}
              </text>
            </g>
          )}

          {/* Horizontal gridlines & Y-axis tick labels */}
          {yTicks.map((tick) => {
            const ty = valueToY(tick);
            return (
              <g key={`ytick-${tick}`}>
                <line
                  x1={PAD_LEFT}
                  x2={SVG_W - PAD_RIGHT}
                  y1={ty}
                  y2={ty}
                  className={`rec-progress-gridline ${tick === 0 ? 'is-axis' : ''}`}
                />
                <text
                  x={PAD_LEFT - 5}
                  y={ty + 3}
                  textAnchor="end"
                  className="rec-progress-tick"
                >
                  {formatTickLabel(tick)}
                </text>
              </g>
            );
          })}

          {/* Tempo step-change vertical dashed dividers */}
          {points.map((pt, idx) => {
            if (!pt.isTempoStep || idx === 0) return null;
            const prevPt = points[idx - 1];
            const midX = (prevPt.x + pt.x) / 2;
            return (
              <line
                key={`tempo-div-${pt.take.id}`}
                x1={midX}
                x2={midX}
                y1={PAD_TOP - 7}
                y2={baselineY}
                className="rec-progress-tempo-divider"
                data-testid="tempo-step-divider"
              />
            );
          })}

          {/* Tempo pills at first node and every tempo step change */}
          {tempoPills.map((pill) => {
            const pillW = pill.label.length >= 4 ? 32 : 28;
            const pillH = 14;
            const pillX = pill.cx - pillW / 2;
            const pillY = 2;
            return (
              <g
                key={`tempo-pill-${pill.idx}`}
                className={`rec-progress-tempo-pill ${pill.isStepChange ? 'is-step' : ''}`}
                data-testid="tempo-step-pill"
              >
                <title>
                  {pill.isStepChange && pill.prevPct !== undefined
                    ? `速度切换：${pill.prevPct}% → ${pill.pct}%（提速初期分数小幅波动属正常现象）`
                    : `起始练习速度：${pill.pct}%`}
                </title>
                <rect
                  x={pillX}
                  y={pillY}
                  width={pillW}
                  height={pillH}
                  rx={5}
                  ry={5}
                  className="rec-progress-tempo-pill-bg"
                />
                <text
                  x={pill.cx}
                  y={pillY + 10}
                  textAnchor="middle"
                  className="rec-progress-tempo-pill-text"
                >
                  {pill.label}
                </text>
              </g>
            );
          })}

          {/* Area fill & trend polyline */}
          <path d={areaPath} fill={`url(#${gradId})`} />
          <path
            d={linePath}
            fill="none"
            stroke={lineColor}
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />

          {/* Interactive circular data points & X-axis labels */}
          {points.map((pt) => {
            const labelOffsetAbove = pt.isSelected ? 11.5 : pt.isCompareBase ? 9.5 : 7.5;
            const labelOffsetBelow = pt.isSelected ? 17.5 : 15;
            const labelAbove = pt.y - PAD_TOP >= labelOffsetAbove + 5;
            const valY = labelAbove ? pt.y - labelOffsetAbove : pt.y + labelOffsetBelow;
            const metricDesc =
              activeMetric === 'errors'
                ? `错漏音 ${pt.val}`
                : activeMetric === 'jitter'
                  ? `节奏抖动 ±${pt.val}ms`
                  : `综合分 ${pt.val}`;
            return (
              <g
                key={pt.take.id}
                className={`rec-progress-point ${pt.isSelected ? 'is-selected' : ''} ${
                  pt.isCompareBase ? 'is-base' : ''
                }`}
                role="button"
                tabIndex={0}
                aria-pressed={pt.isSelected}
                aria-label={`第 ${pt.idx + 1} 遍，${Math.round(pt.take.tempoRate * 100)}%，${metricDesc}，点击切换复盘`}
                data-testid={`progress-point-${pt.idx + 1}`}
                onClick={() => onSelectTake(pt.take.id)}
                onKeyDown={(e) => handlePointKeyDown(e, pt.take.id)}
              >
                <title>
                  {`#${pt.idx + 1} · ${formatDateTime(pt.take.createdAt)} · ${Math.round(
                    pt.take.tempoRate * 100,
                  )}% · ${metricDesc}`}
                </title>

                {/* Generous invisible hit area for mobile touch */}
                <circle cx={pt.x} cy={pt.y} r={13} fill="transparent" />

                {/* Subtle ring for active compare base take */}
                {pt.isCompareBase && !pt.isSelected && (
                  <circle
                    cx={pt.x}
                    cy={pt.y}
                    r={6.5}
                    fill="none"
                    stroke="var(--text-muted)"
                    strokeWidth="1.2"
                    strokeDasharray="2 2"
                  />
                )}

                {/* Focus halo for selected take */}
                {pt.isSelected && (
                  <circle
                    cx={pt.x}
                    cy={pt.y}
                    r={8}
                    fill={lineColor}
                    fillOpacity="0.18"
                    stroke={lineColor}
                    strokeWidth="1.4"
                  />
                )}

                {/* Data point dot */}
                <circle
                  cx={pt.x}
                  cy={pt.y}
                  r={pt.isSelected ? 4.6 : 3.4}
                  fill={pt.isSelected ? lineColor : 'var(--bg-surface)'}
                  stroke={pt.isSelected ? 'var(--bg-surface)' : lineColor}
                  strokeWidth={pt.isSelected ? 1.8 : 2}
                />

                {/* Point value label */}
                <text
                  x={pt.x}
                  y={valY}
                  textAnchor="middle"
                  className={`rec-progress-val ${pt.isSelected ? 'is-selected' : ''}`}
                >
                  {formatPointValue(pt.val)}
                </text>

                {/* X-axis compact #1, #2, ... label */}
                <text
                  x={pt.x}
                  y={SVG_H - 6}
                  textAnchor="middle"
                  className={`rec-progress-xlabel ${pt.isSelected ? 'is-selected' : ''}`}
                >
                  #{pt.idx + 1}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      {/* 4. Custom A/B Compare Base Selector (when >= 3 takes) */}
      {n >= 3 && onCompareBaseChange && baseCandidates.length > 0 && (
        <div className="rec-progress-compare">
          <label className="rec-progress-compare-label" htmlFor={selectId}>
            对比基准：
          </label>
          <select
            id={selectId}
            className="rec-progress-select"
            value={effectiveSelectValue}
            onChange={(e) => onCompareBaseChange(e.target.value)}
            aria-label="选择 A/B 对比基准遍次"
          >
            {baseCandidates.map(({ take, ordinal }) => {
              const pct = Math.round(take.tempoRate * 100);
              const scoreTxt = take.quickSummary
                ? `${Math.round(take.quickSummary.overallScore)}分`
                : '—分';
              return (
                <option key={take.id} value={take.id}>
                  Take #{ordinal} · {formatDateTime(take.createdAt)} · {pct}% · {scoreTxt}
                </option>
              );
            })}
          </select>
        </div>
      )}
    </div>
  );
}
