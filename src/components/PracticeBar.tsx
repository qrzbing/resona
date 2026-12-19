import { useState } from 'react';
import {
  Code2,
  Gauge,
  Pause,
  Piano,
  Play,
  Repeat,
  SkipBack,
  SkipForward,
  Target,
  Timer,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type { LoopRange, WaitHandMode } from '../types';

interface PracticeBarProps {
  isPlaying: boolean;
  isReady: boolean;
  isTwoHandPiano: boolean;
  tempoRate: number;
  countInEnabled: boolean;
  metronomeEnabled: boolean;
  waitModeEnabled: boolean;
  waitHandMode: WaitHandMode;
  effectiveWaitHand: 'rh' | 'lh' | 'both';
  waitWaiting: boolean;
  waitPlanSummary: string;
  muteRh: boolean;
  muteLh: boolean;
  loopRange: LoopRange | null;
  currentBarIndex: number;
  totalBars: number;
  editorVisible: boolean;
  keyboardVisible: boolean;
  progressRatio: number; // 0..1
  onPlayPause: () => void;
  onStepPrev: () => void;
  onStepNext: () => void;
  onTempoRateChange: (rate: number) => void;
  onToggleCountIn: () => void;
  onToggleMetronome: () => void;
  onToggleWaitMode: () => void;
  onWaitHandModeChange: (mode: WaitHandMode) => void;
  onToggleMuteRh: () => void;
  onToggleMuteLh: () => void;
  onResetHandMutes: () => void;
  onLoopRangeChange: (range: LoopRange | null) => void;
  onToggleEditor: () => void;
  onToggleKeyboard: () => void;
}

const TEMPO_PRESETS = [0.5, 0.75, 0.9, 1.0, 1.15, 1.25];
const WAIT_HAND_OPTIONS: Array<{ value: WaitHandMode; label: string }> = [
  { value: 'auto', label: '智能跟随' },
  { value: 'rh', label: '练右手' },
  { value: 'lh', label: '练左手' },
  { value: 'both', label: '练双手' },
];

export function PracticeBar({
  isPlaying,
  isReady,
  isTwoHandPiano,
  tempoRate,
  countInEnabled,
  metronomeEnabled,
  waitModeEnabled,
  waitHandMode,
  effectiveWaitHand,
  waitWaiting,
  waitPlanSummary,
  muteRh,
  muteLh,
  loopRange,
  currentBarIndex,
  totalBars,
  editorVisible,
  keyboardVisible,
  progressRatio,
  onPlayPause,
  onStepPrev,
  onStepNext,
  onTempoRateChange,
  onToggleCountIn,
  onToggleMetronome,
  onToggleWaitMode,
  onWaitHandModeChange,
  onToggleMuteRh,
  onToggleMuteLh,
  onResetHandMutes,
  onLoopRangeChange,
  onToggleEditor,
  onToggleKeyboard,
}: PracticeBarProps) {
  const [popover, setPopover] = useState<'none' | 'tempo' | 'practice'>('none');

  const maxBar = Math.max(0, totalBars - 1);

  const setLoopStart = (barIdx: number) => {
    const startBar = Math.max(0, Math.min(barIdx, maxBar));
    const endBar = loopRange
      ? Math.max(startBar, Math.min(loopRange.endBar, maxBar))
      : Math.min(maxBar, startBar + 3);
    onLoopRangeChange({ startBar, endBar });
  };

  const setLoopEnd = (barIdx: number) => {
    const endBar = Math.max(0, Math.min(barIdx, maxBar));
    const startBar = loopRange ? Math.min(loopRange.startBar, endBar) : Math.max(0, endBar - 3);
    onLoopRangeChange({ startBar, endBar });
  };

  // Compact dynamic status label & tone for the unified "分手与等待" pill
  let practicePillLabel = isTwoHandPiano ? '双手' : '等待';
  let practicePillTone = '';
  if (waitModeEnabled) {
    practicePillLabel = !isTwoHandPiano
      ? '等待'
      : effectiveWaitHand === 'rh'
        ? '等待·右'
        : effectiveWaitHand === 'lh'
          ? '等待·左'
          : '等待·双';
    practicePillTone = 'is-wait-enabled';
  } else if (isTwoHandPiano) {
    if (muteRh && muteLh) {
      practicePillLabel = '静音';
      practicePillTone = 'is-hands-muted';
    } else if (muteRh) {
      practicePillLabel = '播左';
      practicePillTone = 'is-lh-only';
    } else if (muteLh) {
      practicePillLabel = '播右';
      practicePillTone = 'is-rh-only';
    }
  }

  const hasTempoExtras = Boolean(loopRange || countInEnabled || metronomeEnabled);

  return (
    <div className="practice-bar-wrap">
      {/* Slim playback progress hairline */}
      <div className="progress-track" aria-hidden="true">
        <div
          className="progress-fill"
          style={{ width: `${Math.max(0, Math.min(100, progressRatio * 100))}%` }}
        />
      </div>

      {/* Unified Popover 1: Tempo + Count-in / Metronome + A-B Loop */}
      {popover === 'tempo' && (
        <div className="bar-popover">
          <div className="popover-head">
            <span>速度与循环 · {Math.round(tempoRate * 100)}%</span>
            <button type="button" className="icon-btn-xs" onClick={() => setPopover('none')}>
              <X size={15} />
            </button>
          </div>
          <input
            type="range"
            min={0.5}
            max={1.25}
            step={0.05}
            value={tempoRate}
            onChange={(e) => onTempoRateChange(Number(e.target.value))}
            className="tempo-slider"
          />
          <div className="popover-chips">
            {TEMPO_PRESETS.map((rate) => (
              <button
                key={rate}
                type="button"
                className={`chip-btn ${Math.abs(tempoRate - rate) < 0.01 ? 'is-active' : ''}`}
                onClick={() => onTempoRateChange(rate)}
              >
                {Math.round(rate * 100)}%
              </button>
            ))}
          </div>

          <div className="popover-divider" />
          <div className="popover-chips">
            <button
              type="button"
              className={`chip-btn ${countInEnabled ? 'is-active' : ''}`}
              onClick={onToggleCountIn}
              aria-pressed={countInEnabled}
              title="播放前先打 1 小节预备拍，方便双手就位"
            >
              <Timer size={12} />
              <span>预备拍{countInEnabled ? '：开' : ''}</span>
            </button>
            <button
              type="button"
              className={`chip-btn ${metronomeEnabled ? 'is-active' : ''}`}
              onClick={onToggleMetronome}
              aria-pressed={metronomeEnabled}
              title="播放全程打拍（首拍重音）"
            >
              <span>节拍器{metronomeEnabled ? '：开' : ''}</span>
            </button>
          </div>

          <div className="popover-divider" />
          <div className="popover-subhead">
            <span>
              <Repeat size={12} /> A-B 循环（当前 M{currentBarIndex + 1} / 共 {totalBars} 小节）
            </span>
          </div>
          <div className="loop-quick-row">
            <button
              type="button"
              className="chip-btn"
              onClick={() => setLoopStart(currentBarIndex)}
            >
              设 M{currentBarIndex + 1} 为起点 A
            </button>
            <button
              type="button"
              className="chip-btn"
              onClick={() => setLoopEnd(currentBarIndex)}
            >
              设 M{currentBarIndex + 1} 为终点 B
            </button>
            {loopRange && (
              <button
                type="button"
                className="chip-btn danger"
                onClick={() => onLoopRangeChange(null)}
              >
                清除循环
              </button>
            )}
          </div>
          {loopRange && (
            <div className="loop-stepper-row">
              <label className="loop-field">
                <span>起点 A</span>
                <input
                  type="number"
                  min={1}
                  max={totalBars}
                  value={loopRange.startBar + 1}
                  onChange={(e) => setLoopStart(Number(e.target.value) - 1)}
                />
              </label>
              <span className="loop-dash">—</span>
              <label className="loop-field">
                <span>终点 B</span>
                <input
                  type="number"
                  min={1}
                  max={totalBars}
                  value={loopRange.endBar + 1}
                  onChange={(e) => setLoopEnd(Number(e.target.value) - 1)}
                />
              </label>
            </div>
          )}
        </div>
      )}

      {/* Unified Popover 2: Hands Mute + Interactive Wait Mode */}
      {popover === 'practice' && (
        <div className="bar-popover">
          <div className="popover-head">
            <span>{isTwoHandPiano ? '分手声部与等待模式' : '互动等待模式（Wait Mode）'}</span>
            <button type="button" className="icon-btn-xs" onClick={() => setPopover('none')}>
              <X size={15} />
            </button>
          </div>

          {isTwoHandPiano && (
            <>
              <div className="hand-popover-grid">
                <button
                  type="button"
                  className={`hand-toggle-card rh ${muteRh ? 'is-muted' : ''}`}
                  onClick={onToggleMuteRh}
                  aria-pressed={!muteRh}
                >
                  {muteRh ? <VolumeX size={15} /> : <Volume2 size={15} />}
                  <span>{muteRh ? '右手：静音' : '右手：发声'}</span>
                </button>
                <button
                  type="button"
                  className={`hand-toggle-card lh ${muteLh ? 'is-muted' : ''}`}
                  onClick={onToggleMuteLh}
                  aria-pressed={!muteLh}
                >
                  {muteLh ? <VolumeX size={15} /> : <Volume2 size={15} />}
                  <span>{muteLh ? '左手：静音' : '左手：发声'}</span>
                </button>
                {(muteRh || muteLh) && (
                  <button
                    type="button"
                    className="chip-btn hand-reset-btn"
                    onClick={onResetHandMutes}
                  >
                    恢复双手
                  </button>
                )}
              </div>
              <div className="popover-divider" />
            </>
          )}

          <div className="wait-popover-row">
            <button
              type="button"
              className={`wait-toggle-btn ${waitModeEnabled ? 'is-on' : ''}`}
              onClick={onToggleWaitMode}
              aria-pressed={waitModeEnabled}
            >
              <Target size={14} />
              <span>{waitModeEnabled ? '等待模式：已开启' : '开启互动等待模式'}</span>
            </button>
            <span className="wait-plan-tag">{waitPlanSummary}</span>
          </div>
          {isTwoHandPiano && (
            <div className="popover-chips">
              {WAIT_HAND_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  className={`chip-btn ${waitHandMode === opt.value ? 'is-active' : ''}`}
                  onClick={() => onWaitHandModeChange(opt.value)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}
          <p className="wait-popover-hint">
            双手模式下需弹齐该拍左右手音符后推进（可微错开落键）；左手橙、右手蓝，弹对变绿、弹错对应声部标红。
          </p>
        </div>
      )}

      {/* Main spacious practice bar (7 comfortable touch targets) */}
      <footer className="practice-bar">
        <div className="practice-group practice-transport">
          <button
            type="button"
            className="ctrl-btn"
            onClick={onStepPrev}
            title="上一拍（逐拍步进）"
            aria-label="上一拍"
          >
            <SkipBack size={18} />
          </button>

          <button
            type="button"
            className={`play-btn ${isPlaying ? 'is-playing' : ''}`}
            onClick={onPlayPause}
            disabled={!isReady}
            title={isPlaying ? '暂停' : '播放'}
            aria-label={isPlaying ? '暂停' : '播放'}
          >
            {isPlaying ? <Pause size={19} /> : <Play size={19} />}
          </button>

          <button
            type="button"
            className="ctrl-btn"
            onClick={onStepNext}
            title="下一拍（逐拍步进）"
            aria-label="下一拍"
          >
            <SkipForward size={18} />
          </button>
        </div>

        <div className="practice-group practice-controls">
          <button
            type="button"
            className={`ctrl-pill tempo-pill ${
              popover === 'tempo' || tempoRate !== 1 || hasTempoExtras ? 'is-active' : ''
            }`}
            onClick={() => setPopover((p) => (p === 'tempo' ? 'none' : 'tempo'))}
            aria-label="速度、节拍与 A-B 循环"
            title="调整播放速度、预备拍、节拍器与 A-B 循环"
          >
            <Gauge size={14} />
            <span>{Math.round(tempoRate * 100)}%</span>
            {loopRange && (
              <span className="pill-loop-tag">
                {loopRange.startBar + 1}-{loopRange.endBar + 1}
              </span>
            )}
            {!loopRange && (countInEnabled || metronomeEnabled) && (
              <i className="pill-sub-dot" aria-hidden="true" />
            )}
          </button>

          <button
            type="button"
            className={`ctrl-pill practice-mode-pill ${
              popover === 'practice' ? 'is-active' : ''
            } ${practicePillTone} ${waitWaiting ? 'is-wait-waiting' : ''}`}
            onClick={() => setPopover((p) => (p === 'practice' ? 'none' : 'practice'))}
            aria-label="分手声部与互动等待模式"
            title={
              waitModeEnabled
                ? `等待模式已开启（${waitPlanSummary}）`
                : isTwoHandPiano
                  ? '切换左右手静音与互动等待模式'
                  : '互动等待模式（Wait Mode）'
            }
          >
            {waitModeEnabled || !isTwoHandPiano ? (
              <Target size={14} />
            ) : muteRh && muteLh ? (
              <VolumeX size={14} />
            ) : (
              <Volume2 size={14} />
            )}
            <span>{practicePillLabel}</span>
          </button>

          <button
            type="button"
            className={`ctrl-btn ${editorVisible ? 'is-active' : ''}`}
            onClick={onToggleEditor}
            title={editorVisible ? '收起 alphaTex 编辑器' : '展开 alphaTex 编辑器'}
            aria-label="切换 alphaTex 编辑器"
          >
            <Code2 size={17} />
          </button>

          <button
            type="button"
            className={`ctrl-btn ${keyboardVisible ? 'is-active' : ''}`}
            onClick={onToggleKeyboard}
            title={keyboardVisible ? '收起虚拟琴键' : '展开虚拟钢琴键位条'}
            aria-label="切换虚拟钢琴键位条"
          >
            <Piano size={18} />
          </button>
        </div>
      </footer>
    </div>
  );
}
