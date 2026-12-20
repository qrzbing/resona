import { useState } from 'react';
import {
  Code2,
  Gauge,
  Headphones,
  History,
  Layers,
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
import type { LoopRange, ScoreTrackInfo, TrackMixState, WaitHandMode } from '../types';
import type { RecorderPhase } from '../recordingTypes';
import { getInstrumentFamilyLabel } from '../engine/alphatexSync';
import { getEffectiveTrackMix } from '../engine/handAudio';

interface PracticeBarProps {
  isPlaying: boolean;
  isReady: boolean;
  tracks: ScoreTrackInfo[];
  activeTrackIndex: number;
  trackMixes: Record<number, TrackMixState>;
  isTwoHandPiano: boolean; // whether active track has 2+ staves (RH + LH)
  tempoRate: number;
  countInEnabled: boolean;
  metronomeEnabled: boolean;
  waitModeEnabled: boolean;
  waitHandMode: WaitHandMode;
  effectiveWaitHand: 'rh' | 'lh' | 'both';
  waitWaiting: boolean;
  waitPlanSummary: string;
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
  onSelectActiveTrack: (trackIndex: number) => void;
  onToggleTrackMute: (trackIndex: number) => void;
  onSoloTrack: (trackIndex: number) => void;
  onTrackVolumeChange: (trackIndex: number, volume: number) => void;
  onToggleTrackHandMute: (trackIndex: number, hand: 'rh' | 'lh') => void;
  onResetAllMixes: () => void;
  onLoopRangeChange: (range: LoopRange | null) => void;
  onToggleEditor: () => void;
  onToggleKeyboard: () => void;
  isRecording?: boolean;
  recordingPhase?: RecorderPhase;
  recordingTakeCount?: number;
  onToggleRecord?: () => void;
  onOpenRecordings?: () => void;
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
  tracks,
  activeTrackIndex,
  trackMixes,
  isTwoHandPiano,
  tempoRate,
  countInEnabled,
  metronomeEnabled,
  waitModeEnabled,
  waitHandMode,
  effectiveWaitHand,
  waitWaiting,
  waitPlanSummary,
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
  onSelectActiveTrack,
  onToggleTrackMute,
  onSoloTrack,
  onTrackVolumeChange,
  onToggleTrackHandMute,
  onResetAllMixes,
  onLoopRangeChange,
  onToggleEditor,
  onToggleKeyboard,
  isRecording = false,
  recordingPhase = 'idle',
  recordingTakeCount = 0,
  onToggleRecord,
  onOpenRecordings,
}: PracticeBarProps) {
  const [popover, setPopover] = useState<'none' | 'tempo' | 'practice'>('none');

  const maxBar = Math.max(0, totalBars - 1);
  const isMultiTrack = tracks.length > 1;
  const hasNonPianoTracks = tracks.some((t) => t.isPercussion || t.instrumentFamily !== 'piano');
  const hasMelodicTrack = tracks.some((t) => !t.isPercussion);
  const activeTrack = tracks[activeTrackIndex] ?? tracks[0] ?? null;
  const activeMix = getEffectiveTrackMix(trackMixes, activeTrackIndex);
  const muteRh = activeMix.muted || activeMix.muteRh;
  const muteLh = activeMix.muted || activeMix.muteLh;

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

  // Multi-track mix status inspection
  const trackStatuses = tracks.map((t) => {
    const m = getEffectiveTrackMix(trackMixes, t.index);
    const allMuted = m.muted || (t.isTwoHandPiano && m.muteRh && m.muteLh);
    const partialMuted = !allMuted && t.isTwoHandPiano && (m.muteRh || m.muteLh);
    const modified = allMuted || partialMuted || Math.abs(m.volume - 1) > 0.01;
    return { track: t, mix: m, allMuted, partialMuted, modified };
  });
  const audibleTracks = trackStatuses.filter((s) => !s.allMuted);
  const hasAnyMixChange = trackStatuses.some((s) => s.modified);

  // Compact dynamic status label & tone for the unified "声部与等待" pill
  let practicePillLabel = isMultiTrack ? `${tracks.length}声部` : isTwoHandPiano ? '双手' : '等待';
  let practicePillTone = '';
  if (waitModeEnabled) {
    if (isMultiTrack) {
      const short = activeTrack?.shortName || `P${activeTrackIndex + 1}`;
      practicePillLabel = `等待·${short}`;
    } else {
      practicePillLabel = !isTwoHandPiano
        ? '等待'
        : effectiveWaitHand === 'rh'
          ? '等待·右'
          : effectiveWaitHand === 'lh'
            ? '等待·左'
            : '等待·双';
    }
    practicePillTone = 'is-wait-enabled';
  } else if (isMultiTrack) {
    if (audibleTracks.length === 0) {
      practicePillLabel = '全静音';
      practicePillTone = 'is-hands-muted';
    } else if (audibleTracks.length === 1) {
      const only = audibleTracks[0];
      practicePillLabel = `仅 ${only.track.shortName}`;
      practicePillTone = 'is-rh-only';
    } else if (hasAnyMixChange) {
      practicePillLabel = '混音中';
      practicePillTone = 'is-lh-only';
    }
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
          className={`progress-fill ${isRecording ? 'is-recording' : ''}`}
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

      {/* Unified Popover 2: Multi-Track Mixer / Dual-Hand Mute + Interactive Wait Mode */}
      {popover === 'practice' && (
        <div className={`bar-popover ${isMultiTrack ? 'is-mixer-popover' : ''}`}>
          <div className="popover-head">
            <span>
              {isMultiTrack
                ? '多声部混音与等待模式'
                : isTwoHandPiano
                  ? '分手声部与等待模式'
                  : '互动等待模式（Wait Mode）'}
            </span>
            <button type="button" className="icon-btn-xs" onClick={() => setPopover('none')}>
              <X size={15} />
            </button>
          </div>

          {isMultiTrack ? (
            <>
              <div className="track-mixer-list">
                {trackStatuses.map(({ track, mix, allMuted }) => {
                  const isFocused = track.index === activeTrackIndex;
                  const isSoloed =
                    !allMuted && audibleTracks.length === 1 && audibleTracks[0].track.index === track.index;
                  const rhMuted = mix.muted || mix.muteRh;
                  const lhMuted = mix.muted || mix.muteLh;
                  return (
                    <div
                      key={track.index}
                      className={`track-mixer-row ${isFocused ? 'is-focused' : ''} ${
                        allMuted ? 'is-muted' : ''
                      }`}
                    >
                      <div className="track-mixer-top">
                        <button
                          type="button"
                          className="track-mixer-title-btn"
                          onClick={() => onSelectActiveTrack(track.index)}
                          title={`将「${track.name}」设为当前焦点声部`}
                        >
                          <span className="track-mixer-name">{track.name}</span>
                          {hasNonPianoTracks && (
                            <span className={`track-family-tag is-${track.instrumentFamily}`}>
                              {getInstrumentFamilyLabel(track.instrumentFamily)}
                            </span>
                          )}
                          {isFocused && <span className="track-mixer-focus-tag">焦点</span>}
                        </button>
                        <div className="track-mixer-btns">
                          <button
                            type="button"
                            className={`mixer-mini-btn ${allMuted ? 'is-muted' : 'is-on'}`}
                            onClick={() => onToggleTrackMute(track.index)}
                            aria-pressed={!allMuted}
                            title={allMuted ? `开启「${track.name}」发声` : `静音「${track.name}」`}
                          >
                            {allMuted ? <VolumeX size={13} /> : <Volume2 size={13} />}
                            <span>{allMuted ? '静音' : '发声'}</span>
                          </button>
                          <button
                            type="button"
                            className={`mixer-mini-btn solo ${isSoloed ? 'is-solo' : ''}`}
                            onClick={() => onSoloTrack(track.index)}
                            aria-pressed={isSoloed}
                            title={isSoloed ? '取消独奏（恢复全部声部）' : `仅听「${track.name}」独奏`}
                          >
                            <Headphones size={12} />
                            <span>独奏</span>
                          </button>
                        </div>
                      </div>

                      <div className="track-mixer-bottom">
                        <div className="track-mixer-vol">
                          <input
                            type="range"
                            min={0}
                            max={1}
                            step={0.05}
                            value={mix.volume}
                            onChange={(e) =>
                              onTrackVolumeChange(track.index, Number(e.target.value))
                            }
                            aria-label={`${track.name} 音量`}
                            className="track-vol-slider"
                          />
                          <span className="track-vol-readout">{Math.round(mix.volume * 100)}%</span>
                        </div>
                        {track.isTwoHandPiano && (
                          <div className="track-mixer-hands">
                            <button
                              type="button"
                              className={`mixer-hand-chip rh ${rhMuted ? 'is-muted' : ''}`}
                              onClick={() => onToggleTrackHandMute(track.index, 'rh')}
                              aria-pressed={!rhMuted}
                              title={rhMuted ? `开启 ${track.name} 右手` : `静音 ${track.name} 右手`}
                            >
                              右
                            </button>
                            <button
                              type="button"
                              className={`mixer-hand-chip lh ${lhMuted ? 'is-muted' : ''}`}
                              onClick={() => onToggleTrackHandMute(track.index, 'lh')}
                              aria-pressed={!lhMuted}
                              title={lhMuted ? `开启 ${track.name} 左手` : `静音 ${track.name} 左手`}
                            >
                              左
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              {hasAnyMixChange && (
                <div className="mixer-reset-row">
                  <button
                    type="button"
                    className="chip-btn"
                    onClick={onResetAllMixes}
                  >
                    恢复全部声部发声与默认音量
                  </button>
                </div>
              )}
              <div className="popover-divider" />
            </>
          ) : (
            isTwoHandPiano && (
              <>
                <div className="hand-popover-grid">
                  <button
                    type="button"
                    className={`hand-toggle-card rh ${muteRh ? 'is-muted' : ''}`}
                    onClick={() => onToggleTrackHandMute(0, 'rh')}
                    aria-pressed={!muteRh}
                  >
                    {muteRh ? <VolumeX size={15} /> : <Volume2 size={15} />}
                    <span>{muteRh ? '右手：静音' : '右手：发声'}</span>
                  </button>
                  <button
                    type="button"
                    className={`hand-toggle-card lh ${muteLh ? 'is-muted' : ''}`}
                    onClick={() => onToggleTrackHandMute(0, 'lh')}
                    aria-pressed={!muteLh}
                  >
                    {muteLh ? <VolumeX size={15} /> : <Volume2 size={15} />}
                    <span>{muteLh ? '左手：静音' : '左手：发声'}</span>
                  </button>
                  {(muteRh || muteLh) && (
                    <button
                      type="button"
                      className="chip-btn hand-reset-btn"
                      onClick={onResetAllMixes}
                    >
                      恢复双手
                    </button>
                  )}
                </div>
                <div className="popover-divider" />
              </>
            )
          )}

          <div className="wait-popover-row">
            <button
              type="button"
              className={`wait-toggle-btn ${waitModeEnabled ? 'is-on' : ''}`}
              disabled={!hasMelodicTrack && !waitModeEnabled}
              onClick={onToggleWaitMode}
              aria-pressed={waitModeEnabled}
              title={
                !hasMelodicTrack
                  ? '当前曲谱仅包含打击乐声部，暂不支持钢琴键等待模式'
                  : undefined
              }
            >
              <Target size={14} />
              <span>{waitModeEnabled ? '等待模式：已开启' : '开启互动等待模式'}</span>
            </button>
            <span className="wait-plan-tag">{waitPlanSummary}</span>
          </div>

          {isMultiTrack && (
            <div className="popover-chips wait-track-chips">
              <span className="wait-track-label">练习声部</span>
              {tracks.map((t) => (
                <button
                  key={t.index}
                  type="button"
                  disabled={t.isPercussion}
                  className={`chip-btn ${t.index === activeTrackIndex ? 'is-active' : ''}`}
                  onClick={() => onSelectActiveTrack(t.index)}
                  title={
                    t.isPercussion
                      ? '鼓组打击乐轨暂不支持钢琴键等待模式'
                      : `选择「${t.name}」为互动等待模式练习声部`
                  }
                >
                  {t.name}
                  {t.isPercussion ? ' (鼓)' : ''}
                </button>
              ))}
            </div>
          )}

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
            {isMultiTrack
              ? hasNonPianoTracks
                ? '多乐器合奏练习：静音自己要弹的声部（如吉他或钢琴），其余乐器即刻充当乐队伴奏；钢琴与旋律声部还可开启互动等待模式。'
                : '多声部合奏练习：将你要弹的钢琴静音、保留另一台发声，等待模式会自动播放其他声部伴奏并在你的每个落键处停驻等待。'
              : '双手模式下需弹齐该拍左右手音符后推进（可微错开落键）；左手橙、右手蓝，弹对变绿、弹错对应声部标红。'}
          </p>

          {onOpenRecordings && (
            <>
              <div className="popover-divider" />
              <button
                type="button"
                className="rec-popover-open-btn"
                onClick={() => {
                  setPopover('none');
                  onOpenRecordings();
                }}
              >
                <History size={14} />
                <span>查看内录复盘记录</span>
                {recordingTakeCount > 0 && (
                  <span className="rec-popover-count">{recordingTakeCount} 遍</span>
                )}
              </button>
            </>
          )}
        </div>
      )}

      {/* Main practice bar */}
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
            className={`rec-btn ${isRecording ? 'is-recording' : ''} ${
              recordingPhase === 'count-in'
                ? 'is-count-in'
                : recordingPhase === 'armed'
                  ? 'is-armed'
                  : ''
            }`}
            onClick={() => {
              setPopover('none');
              onToggleRecord?.();
            }}
            disabled={!isReady && !isRecording}
            aria-pressed={isRecording}
            aria-label={
              isRecording
                ? recordingPhase === 'armed'
                  ? '取消等待首键内录'
                  : '停止内录'
                : '内录练习'
            }
            title={
              isRecording
                ? recordingPhase === 'armed'
                  ? '待命：按下第一个琴键自动开始录制（点击取消）'
                  : recordingPhase === 'count-in'
                    ? '预备拍中 · 点击停止内录'
                    : '正在内录 · 点击停止并查看复盘'
                : loopRange
                  ? `内录 A-B 循环（M${loopRange.startBar + 1}–M${loopRange.endBar + 1}，等待首键自动开始）`
                  : '内录全曲练习（等待按第一个琴键自动开始，支持 A-B 循环自动分遍）'
            }
          >
            {isRecording ? (
              <span className="rec-stop-sq" aria-hidden="true" />
            ) : (
              <span className="rec-dot" aria-hidden="true" />
            )}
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
            aria-label={isMultiTrack ? '多声部混音与互动等待模式' : '分手声部与互动等待模式'}
            title={
              waitModeEnabled
                ? `等待模式已开启（${waitPlanSummary}）`
                : isMultiTrack
                  ? '切换多部钢琴静音/独奏/音量与互动等待模式'
                  : isTwoHandPiano
                    ? '切换左右手静音与互动等待模式'
                    : '互动等待模式（Wait Mode）'
            }
          >
            {waitModeEnabled || (!isTwoHandPiano && !isMultiTrack) ? (
              <Target size={14} />
            ) : isMultiTrack ? (
              audibleTracks.length === 0 ? (
                <VolumeX size={14} />
              ) : (
                <Layers size={14} />
              )
            ) : muteRh && muteLh ? (
              <VolumeX size={14} />
            ) : (
              <Volume2 size={14} />
            )}
            <span>{practicePillLabel}</span>
          </button>

          <button
            type="button"
            className={`ctrl-btn rec-history-btn ${recordingTakeCount > 0 ? 'has-takes' : ''}`}
            onClick={() => {
              setPopover('none');
              onOpenRecordings?.();
            }}
            title={
              recordingTakeCount > 0
                ? `查看内录复盘记录（共 ${recordingTakeCount} 遍）`
                : '打开内录复盘记录'
            }
            aria-label={
              recordingTakeCount > 0
                ? `内录复盘记录（${recordingTakeCount} 遍）`
                : '内录复盘记录'
            }
          >
            <History size={17} />
            {recordingTakeCount > 0 && (
              <span className="rec-badge" aria-hidden="true">
                {recordingTakeCount > 99 ? '99+' : recordingTakeCount}
              </span>
            )}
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
