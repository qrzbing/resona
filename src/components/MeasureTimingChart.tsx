import { useMemo, useState, type KeyboardEvent } from 'react';
import { Crosshair, Headphones, Music, Repeat } from 'lucide-react';
import type { MeasureDiagnosis } from '../recordingTypes';

export interface MeasureTimingChartProps {
  measures: MeasureDiagnosis[];
  latencyBiasMs: number;
  onAuditionBarOriginal?: (barIndex: number) => void;
  onAuditionBarRecorded?: (barIndex: number) => void;
  onLoopBar?: (barIndex: number) => void;
  onJumpToBar?: (barIndex: number) => void;
}

const SVG_H = 138;
const COMPACT_SVG_W = 360;
const PAD_LEFT = 36;
const PAD_RIGHT = 8;
const PAD_TOP = 14;
const PAD_BOTTOM = 28;
const PLOT_H = SVG_H - PAD_TOP - PAD_BOTTOM;
const ZERO_Y = PAD_TOP + PLOT_H / 2;
const HALF_H = PLOT_H / 2;
const STEADY_BAND_MS = 25;
const SCROLL_THRESHOLD = 14;

function formatSignedIntMs(val: number): string {
  const rounded = Math.round(val);
  if (rounded > 0) return `+${rounded}ms`;
  return `${Object.is(rounded, -0) ? 0 : rounded}ms`;
}

function getTimingCategory(meanMs: number): {
  label: '拖拍' | '抢拍' | '稳拍';
  color: string;
  toneClass: 'is-drag' | 'is-rush' | 'is-ok';
} {
  if (meanMs > STEADY_BAND_MS) {
    return { label: '拖拍', color: 'var(--hm-drag)', toneClass: 'is-drag' };
  }
  if (meanMs < -STEADY_BAND_MS) {
    return { label: '抢拍', color: 'var(--hm-rush)', toneClass: 'is-rush' };
  }
  return { label: '稳拍', color: 'var(--hm-ok)', toneClass: 'is-ok' };
}

export function MeasureTimingChart({
  measures,
  latencyBiasMs,
  onAuditionBarOriginal,
  onAuditionBarRecorded,
  onLoopBar,
  onJumpToBar,
}: MeasureTimingChartProps) {
  const [selectedBarIndex, setSelectedBarIndex] = useState<number | null>(null);

  const hasTimingData = useMemo(
    () => measures.some((m) => m.meanRelativeTimingMs !== null),
    [measures],
  );

  const hasAnyPitchError = useMemo(
    () => measures.some((m) => m.wrongPitchCount + m.missedCount > 0),
    [measures],
  );

  const maxScale = useMemo(() => {
    let peakVal = 0;
    for (const m of measures) {
      if (m.meanRelativeTimingMs === null) continue;
      const absMean = Math.abs(m.meanRelativeTimingMs);
      const jitter = m.timingJitterMs !== null && m.timingJitterMs > 4 ? m.timingJitterMs : 0;
      peakVal = Math.max(peakVal, absMean, absMean + jitter * 0.75);
    }
    return Math.min(180, Math.max(80, Math.ceil(peakVal / 20) * 20));
  }, [measures]);

  const selectedMeasure = useMemo(() => {
    if (selectedBarIndex === null) return null;
    return measures.find((m) => m.barIndex === selectedBarIndex) ?? null;
  }, [measures, selectedBarIndex]);

  if (measures.length === 0 || (measures.length < 2 && !hasTimingData)) {
    return null;
  }

  const roundedBias = Math.round(latencyBiasMs) || 0;
  const biasText = `${roundedBias >= 0 ? '+' : ''}${roundedBias}ms`;

  const isScrollable = measures.length > SCROLL_THRESHOLD;
  const svgWidth = isScrollable
    ? Math.max(320, measures.length * 24 + 44)
    : COMPACT_SVG_W;
  const plotW = svgWidth - PAD_LEFT - PAD_RIGHT;
  const colW = plotW / measures.length;
  const barW = isScrollable ? 13 : Math.min(20, Math.max(8, colW * 0.54));

  const valueToY = (ms: number): number => {
    const clamped = Math.max(-maxScale, Math.min(maxScale, ms));
    return ZERO_Y - (clamped / maxScale) * HALF_H;
  };

  const bandTopY = valueToY(STEADY_BAND_MS);
  const bandBotY = valueToY(-STEADY_BAND_MS);

  const toggleBar = (barIndex: number) => {
    setSelectedBarIndex((prev) => (prev === barIndex ? null : barIndex));
  };

  const handleBarKeyDown = (e: KeyboardEvent<SVGGElement>, barIndex: number) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      toggleBar(barIndex);
    }
  };

  const selectedPitchErrors = selectedMeasure
    ? selectedMeasure.wrongPitchCount + selectedMeasure.missedCount
    : 0;

  return (
    <div className="rec-timing-card" data-testid="measure-timing-card">
      {/* Header */}
      <div className="rec-timing-head">
        <h3 className="rec-timing-title">
          逐小节节奏偏移（已扣延迟 {biasText}）
        </h3>
        {isScrollable && <span className="rec-timing-scroll-hint">左右滑动</span>}
      </div>

      {/* Compact Legend */}
      <div className="rec-timing-legend" aria-label="节奏偏移图例">
        <span className="rec-timing-leg-item">
          <span className="rec-timing-dot is-ok" aria-hidden="true" />
          稳拍 ±{STEADY_BAND_MS}ms
        </span>
        <span className="rec-timing-leg-item">
          <span className="rec-timing-dot is-drag" aria-hidden="true" />
          拖拍 +ms
        </span>
        <span className="rec-timing-leg-item">
          <span className="rec-timing-dot is-rush" aria-hidden="true" />
          抢拍 -ms
        </span>
        <span className="rec-timing-leg-item">
          <span className="rec-timing-whisker-ico" aria-hidden="true" />
          须线 = 小节内抖动
        </span>
        {hasAnyPitchError && (
          <span className="rec-timing-leg-item">
            <span className="rec-timing-dot is-err" aria-hidden="true" />
            错/漏音
          </span>
        )}
      </div>

      {/* Bidirectional Centered-Zero Bar Chart */}
      <div className={`rec-timing-scroll ${isScrollable ? 'is-scrollable' : ''}`}>
        <svg
          className={`rec-timing-svg ${isScrollable ? 'is-fixed-width' : ''}`}
          width={isScrollable ? svgWidth : undefined}
          height={isScrollable ? SVG_H : undefined}
          viewBox={`0 0 ${svgWidth} ${SVG_H}`}
          role="img"
          aria-label={`逐小节节奏偏移柱状图，共 ${measures.length} 小节，已扣固定延迟 ${biasText}`}
        >
          {/* Soft green steady-beat band [-25ms, +25ms] */}
          <rect
            x={PAD_LEFT}
            y={bandTopY}
            width={plotW}
            height={Math.max(1, bandBotY - bandTopY)}
            fill="var(--hm-ok)"
            fillOpacity="0.1"
            data-testid="steady-band"
          />

          {/* Top & bottom outer gridlines (+maxScale / -maxScale) */}
          <line
            x1={PAD_LEFT}
            x2={svgWidth - PAD_RIGHT}
            y1={PAD_TOP}
            y2={PAD_TOP}
            className="rec-timing-gridline"
          />
          <line
            x1={PAD_LEFT}
            x2={svgWidth - PAD_RIGHT}
            y1={PAD_TOP + PLOT_H}
            y2={PAD_TOP + PLOT_H}
            className="rec-timing-gridline"
          />

          {/* Center 0ms axis */}
          <line
            x1={PAD_LEFT}
            x2={svgWidth - PAD_RIGHT}
            y1={ZERO_Y}
            y2={ZERO_Y}
            className="rec-timing-zero-axis"
            data-testid="zero-baseline"
          />

          {/* Symmetric Y-axis tick labels */}
          <text
            x={PAD_LEFT - 5}
            y={PAD_TOP + 3}
            textAnchor="end"
            className="rec-timing-tick"
          >
            +{maxScale}
          </text>
          <text
            x={PAD_LEFT - 5}
            y={ZERO_Y + 3}
            textAnchor="end"
            className="rec-timing-tick is-zero"
          >
            0
          </text>
          <text
            x={PAD_LEFT - 5}
            y={PAD_TOP + PLOT_H + 3}
            textAnchor="end"
            className="rec-timing-tick"
          >
            -{maxScale}
          </text>

          {/* Measure Columns */}
          {measures.map((m, idx) => {
            const colX = PAD_LEFT + idx * colW;
            const cx = colX + colW / 2;
            const isSelected = selectedMeasure?.barIndex === m.barIndex;
            const pitchErrors = m.wrongPitchCount + m.missedCount;
            const meanMs = m.meanRelativeTimingMs;
            const jitterMs = m.timingJitterMs;

            const isClampedHigh = meanMs !== null && meanMs > maxScale;
            const isClampedLow = meanMs !== null && meanMs < -maxScale;

            const category = meanMs !== null ? getTimingCategory(meanMs) : null;

            // Compute bar geometry
            let barRectY = ZERO_Y;
            let barRectH = 0;
            if (meanMs !== null) {
              const endY = valueToY(meanMs);
              const rawH = Math.abs(endY - ZERO_Y);
              if (rawH < 2.6) {
                barRectH = 2.6;
                barRectY = meanMs >= 0 ? ZERO_Y - 2.6 : ZERO_Y;
                if (Math.abs(meanMs) < 1) {
                  barRectY = ZERO_Y - 1.3;
                }
              } else {
                barRectH = rawH;
                barRectY = Math.min(ZERO_Y, endY);
              }
            }

            // Compute whisker geometry
            const showWhisker = meanMs !== null && jitterMs !== null && jitterMs > 4;
            const whiskerTopY = showWhisker ? valueToY(meanMs + jitterMs) : ZERO_Y;
            const whiskerBotY = showWhisker ? valueToY(meanMs - jitterMs) : ZERO_Y;

            const ariaSummary =
              meanMs !== null && category
                ? `M${m.barIndex + 1}，均值 ${formatSignedIntMs(meanMs)}（${category.label}）${
                    jitterMs !== null ? `，抖动 ±${Math.round(jitterMs)}ms` : ''
                  }${pitchErrors > 0 ? `，错漏 ${pitchErrors} 音` : ''}`
                : `M${m.barIndex + 1}，暂无节奏匹配数据${
                    pitchErrors > 0 ? `，错漏 ${pitchErrors} 音` : ''
                  }`;

            return (
              <g
                key={m.barIndex}
                className={`rec-timing-col ${isSelected ? 'is-selected' : ''}`}
                role="button"
                tabIndex={0}
                aria-pressed={isSelected}
                aria-label={`${ariaSummary}，点击展开单小节操作`}
                data-testid={`timing-bar-M${m.barIndex + 1}`}
                onClick={() => toggleBar(m.barIndex)}
                onKeyDown={(e) => handleBarKeyDown(e, m.barIndex)}
              >
                <title>{ariaSummary}</title>

                {/* Column highlight / hit area */}
                <rect
                  x={colX + 0.5}
                  y={PAD_TOP - 4}
                  width={Math.max(4, colW - 1)}
                  height={PLOT_H + PAD_BOTTOM + 3}
                  rx={4}
                  className="rec-timing-col-hit"
                />

                {/* No-data muted dash vs directional bar */}
                {meanMs === null || !category ? (
                  <line
                    x1={cx - Math.min(5.5, barW / 2)}
                    x2={cx + Math.min(5.5, barW / 2)}
                    y1={ZERO_Y}
                    y2={ZERO_Y}
                    className="rec-timing-empty-dash"
                  />
                ) : (
                  <>
                    <rect
                      x={cx - barW / 2}
                      y={barRectY}
                      width={barW}
                      height={barRectH}
                      rx={2.5}
                      fill={category.color}
                      fillOpacity={isSelected ? 0.96 : 0.8}
                      className="rec-timing-bar"
                    />

                    {/* Clamped outlier cap indicator */}
                    {isClampedHigh && (
                      <path
                        d={`M ${(cx - 3.5).toFixed(1)} ${(PAD_TOP - 2).toFixed(1)} L ${cx.toFixed(
                          1,
                        )} ${(PAD_TOP - 6.5).toFixed(1)} L ${(cx + 3.5).toFixed(1)} ${(
                          PAD_TOP - 2
                        ).toFixed(1)} Z`}
                        fill={category.color}
                      />
                    )}
                    {isClampedLow && (
                      <path
                        d={`M ${(cx - 3.2).toFixed(1)} ${(PAD_TOP + PLOT_H + 1.5).toFixed(
                          1,
                        )} L ${cx.toFixed(1)} ${(PAD_TOP + PLOT_H + 5).toFixed(1)} L ${(
                          cx + 3.2
                        ).toFixed(1)} ${(PAD_TOP + PLOT_H + 1.5).toFixed(1)} Z`}
                        fill={category.color}
                      />
                    )}

                    {/* Jitter Whisker [mean - jitter, mean + jitter] */}
                    {showWhisker && (
                      <g className="rec-timing-whisker" data-testid={`timing-whisker-M${m.barIndex + 1}`}>
                        <line
                          x1={cx}
                          x2={cx}
                          y1={whiskerTopY}
                          y2={whiskerBotY}
                          stroke="var(--text-primary)"
                          strokeWidth="1.2"
                          strokeOpacity="0.65"
                        />
                        <line
                          x1={cx - 2}
                          x2={cx + 2}
                          y1={whiskerTopY}
                          y2={whiskerTopY}
                          stroke="var(--text-primary)"
                          strokeWidth="1.2"
                          strokeOpacity="0.72"
                        />
                        <line
                          x1={cx - 2}
                          x2={cx + 2}
                          y1={whiskerBotY}
                          y2={whiskerBotY}
                          stroke="var(--text-primary)"
                          strokeWidth="1.2"
                          strokeOpacity="0.72"
                        />
                      </g>
                    )}
                  </>
                )}

                {/* Pitch-Error Dot above X-axis label */}
                {pitchErrors > 0 && (
                  <circle
                    cx={cx}
                    cy={PAD_TOP + PLOT_H + 10}
                    r={2.4}
                    fill="var(--hm-err)"
                    data-testid={`timing-errdot-M${m.barIndex + 1}`}
                  />
                )}

                {/* X-axis label M{barIndex+1} */}
                <text
                  x={cx}
                  y={SVG_H - 4}
                  textAnchor="middle"
                  className={`rec-timing-xlabel ${isSelected ? 'is-selected' : ''}`}
                >
                  M{m.barIndex + 1}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      {/* Interactive Bar Selection Inline Action Strip */}
      {selectedMeasure ? (
        <div className="rec-timing-detail" data-testid="measure-timing-detail">
          <div className="rec-timing-detail-info">
            {selectedMeasure.meanRelativeTimingMs !== null ? (
              <>
                <span className="rec-timing-detail-bar">M{selectedMeasure.barIndex + 1}：</span>
                <span>
                  均值{' '}
                  <strong
                    className={`rec-timing-detail-val ${
                      getTimingCategory(selectedMeasure.meanRelativeTimingMs).toneClass
                    }`}
                  >
                    {formatSignedIntMs(selectedMeasure.meanRelativeTimingMs)}
                  </strong>
                  （{getTimingCategory(selectedMeasure.meanRelativeTimingMs).label}）
                </span>
                {selectedMeasure.timingJitterMs !== null && (
                  <span> · 抖动 ±{Math.round(selectedMeasure.timingJitterMs)}ms</span>
                )}
                {selectedPitchErrors > 0 && (
                  <span className="rec-timing-detail-err"> · 错漏 {selectedPitchErrors} 音</span>
                )}
              </>
            ) : (
              <>
                <span className="rec-timing-detail-bar">M{selectedMeasure.barIndex + 1}：</span>
                <span>暂无匹配节奏数据</span>
                {selectedPitchErrors > 0 && (
                  <span className="rec-timing-detail-err"> · 错漏 {selectedPitchErrors} 音</span>
                )}
              </>
            )}
          </div>

          <div className="rec-timing-detail-actions">
            {onAuditionBarOriginal && (
              <button
                type="button"
                className="rec-timing-act-btn is-orig"
                onClick={() => onAuditionBarOriginal(selectedMeasure.barIndex)}
                title={`试听 M${selectedMeasure.barIndex + 1} 原谱示范`}
              >
                <Music size={11} />
                <span>听原谱</span>
              </button>
            )}
            {onAuditionBarRecorded && (
              <button
                type="button"
                className="rec-timing-act-btn is-rec"
                onClick={() => onAuditionBarRecorded(selectedMeasure.barIndex)}
                title={`试听 M${selectedMeasure.barIndex + 1} 本遍实弹`}
              >
                <Headphones size={11} />
                <span>听我弹的</span>
              </button>
            )}
            {onLoopBar && (
              <button
                type="button"
                className="rec-timing-act-btn is-loop"
                onClick={() => onLoopBar(selectedMeasure.barIndex)}
                title={`将 M${selectedMeasure.barIndex + 1} 设为 A–B 循环`}
              >
                <Repeat size={11} />
                <span>循环</span>
              </button>
            )}
            {onJumpToBar && (
              <button
                type="button"
                className="rec-timing-act-btn"
                onClick={() => onJumpToBar(selectedMeasure.barIndex)}
                title={`定位到五线谱 M${selectedMeasure.barIndex + 1}`}
              >
                <Crosshair size={11} />
                <span>定位</span>
              </button>
            )}
          </div>
        </div>
      ) : (
        <p className="rec-timing-tip">点击任意小节柱体可查看详情并试听/循环该小节</p>
      )}
    </div>
  );
}
