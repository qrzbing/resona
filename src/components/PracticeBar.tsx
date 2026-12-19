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
  Timer,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type { LoopRange } from '../types';

interface PracticeBarProps {
  isPlaying: boolean;
  isReady: boolean;
  isTwoHandPiano: boolean;
  tempoRate: number;
  countInEnabled: boolean;
  metronomeEnabled: boolean;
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
  onToggleMuteRh: () => void;
  onToggleMuteLh: () => void;
  onLoopRangeChange: (range: LoopRange | null) => void;
  onToggleEditor: () => void;
  onToggleKeyboard: () => void;
}

const TEMPO_PRESETS = [0.5, 0.75, 0.9, 1.0, 1.15, 1.25];

export function PracticeBar({
  isPlaying,
  isReady,
  isTwoHandPiano,
  tempoRate,
  countInEnabled,
  metronomeEnabled,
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
  onToggleMuteRh,
  onToggleMuteLh,
  onLoopRangeChange,
  onToggleEditor,
  onToggleKeyboard,
}: PracticeBarProps) {
  const [popover, setPopover] = useState<'none' | 'tempo' | 'loop'>('none');

  const maxBar = Math.max(0, totalBars - 1);

  const setLoopStart = (barIdx: number) => {
    const startBar = Math.max(0, Math.min(barIdx, maxBar));
    const endBar = loopRange ? Math.max(startBar, Math.min(loopRange.endBar, maxBar)) : Math.min(maxBar, startBar + 3);
    onLoopRangeChange({ startBar, endBar });
  };

  const setLoopEnd = (barIdx: number) => {
    const endBar = Math.max(0, Math.min(barIdx, maxBar));
    const startBar = loopRange ? Math.min(loopRange.startBar, endBar) : Math.max(0, endBar - 3);
    onLoopRangeChange({ startBar, endBar });
  };

  return (
    <div className="practice-bar-wrap">
      {/* Slim playback progress hairline */}
      <div className="progress-track" aria-hidden="true">
        <div
          className="progress-fill"
          style={{ width: `${Math.max(0, Math.min(100, progressRatio * 100))}%` }}
        />
      </div>

      {/* Popover for Tempo */}
      {popover === 'tempo' && (
        <div className="bar-popover">
          <div className="popover-head">
            <span>播放速度：{Math.round(tempoRate * 100)}%</span>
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
        </div>
      )}

      {/* Popover for A-B Bar Loop */}
      {popover === 'loop' && (
        <div className="bar-popover">
          <div className="popover-head">
            <span>
              A-B 小节循环（当前 M{currentBarIndex + 1} / 共 {totalBars} 小节）
            </span>
            <button type="button" className="icon-btn-xs" onClick={() => setPopover('none')}>
              <X size={15} />
            </button>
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

      {/* Main compact practice bar */}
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
            className={`ctrl-pill ${
              popover === 'tempo' || tempoRate !== 1 || countInEnabled || metronomeEnabled
                ? 'is-active'
                : ''
            }`}
            onClick={() => setPopover((p) => (p === 'tempo' ? 'none' : 'tempo'))}
            title="调整播放速度、预备拍与节拍器"
          >
            <Gauge size={14} />
            <span>{Math.round(tempoRate * 100)}%</span>
            {(countInEnabled || metronomeEnabled) && <i className="pill-sub-dot" aria-hidden="true" />}
          </button>

          <button
            type="button"
            className={`ctrl-pill ${popover === 'loop' || loopRange ? 'is-active' : ''}`}
            onClick={() => setPopover((p) => (p === 'loop' ? 'none' : 'loop'))}
            title="设置 A-B 小节循环"
          >
            <Repeat size={14} />
            <span>{loopRange ? `${loopRange.startBar + 1}-${loopRange.endBar + 1}` : 'A-B'}</span>
          </button>

          {isTwoHandPiano && (
            <>
              <button
                type="button"
                className={`ctrl-pill hand-mute rh ${muteRh ? 'is-muted' : ''}`}
                onClick={onToggleMuteRh}
                title={muteRh ? '恢复右手发声' : '静音右手（只听左手）'}
              >
                {muteRh ? <VolumeX size={13} /> : <Volume2 size={13} />}
                <span>右</span>
              </button>
              <button
                type="button"
                className={`ctrl-pill hand-mute lh ${muteLh ? 'is-muted' : ''}`}
                onClick={onToggleMuteLh}
                title={muteLh ? '恢复左手发声' : '静音左手（只听右手）'}
              >
                {muteLh ? <VolumeX size={13} /> : <Volume2 size={13} />}
                <span>左</span>
              </button>
            </>
          )}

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
