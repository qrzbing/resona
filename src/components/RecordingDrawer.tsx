import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Cable,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Crosshair,
  Download,
  Eye,
  FileText,
  Headphones,
  Layers,
  Music,
  Pause,
  Play,
  Repeat,
  Sparkles,
  Square,
  Star,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import type { LoopRange } from '../types';
import type {
  HeatmapMode,
  MeasureDiagnosis,
  PracticeTake,
  RecordingHandTarget,
  ReplayOutputTarget,
  ReplaySnapshot,
  StubbornNoteInsight,
  StubbornProgressSummary,
  TakeAnalysisResult,
  TakeDiffSummary,
} from '../recordingTypes';
import { MeasureTimingChart } from './MeasureTimingChart';
import { TakeProgressCard } from './TakeProgressCard';

export interface RecordingDrawerProps {
  open: boolean;
  scoreTitle: string;
  scoreHash: string;
  takes: PracticeTake[];
  selectedTakeId: string | null;
  selectedAnalysis: TakeAnalysisResult | null;
  replayState: ReplaySnapshot;
  midiOutAvailable: boolean;
  midiOutDeviceLabel?: string | null;
  isRecording: boolean;
  onClose: () => void;
  onSelectTake: (takeId: string) => void;
  onStartNewRecording: () => void;
  onPlayPauseReplay: (take: PracticeTake) => void;
  onStopReplay: () => void;
  onSeekReplay: (ms: number) => void;
  onReplaySpeedChange: (rate: number) => void;
  onReplayOutputChange: (target: ReplayOutputTarget) => void;
  onReplayAccompanimentToggle: () => void;
  onToggleFavorite: (takeId: string) => void;
  onUpdateNote: (takeId: string, note: string) => void;
  onDeleteTake: (takeId: string) => void;
  onPracticeBarRange: (range: LoopRange) => void;
  onCopyAiReport: (take: PracticeTake, analysis: TakeAnalysisResult) => Promise<boolean> | boolean;
  onExportMarkdown: (take: PracticeTake, analysis: TakeAnalysisResult) => void;
  onExportMidi: (take: PracticeTake, includeReference: boolean) => void;
  heatmapMode?: HeatmapMode;
  stubbornSummary?: StubbornProgressSummary | null;
  suggestedLoop?: LoopRange | null;
  comparableTakes?: PracticeTake[];
  compareBaseTakeId?: string | null;
  activeDiff?: TakeDiffSummary | null;
  onCompareBaseChange?: (baseTakeId: string) => void;
  onHeatmapModeChange?: (mode: HeatmapMode) => void;
  onAuditionBarOriginal?: (barIndex: number) => void;
  onAuditionBarRecorded?: (barIndex: number) => void;
  onAuditionNotePitch?: (midi: number) => void;
  onJumpToBar?: (barIndex: number) => void;
}

const REPLAY_SPEEDS = [0.5, 0.75, 1.0];

function formatDurationMs(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

function formatDateTime(ts: number): string {
  const d = new Date(ts);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${mi}`;
}

function formatHandTarget(hand: RecordingHandTarget): string {
  switch (hand) {
    case 'rh':
      return '右手';
    case 'lh':
      return '左手';
    case 'both':
      return '双手';
    case 'single':
      return '单谱';
  }
}

function formatScope(range: LoopRange | null): string {
  if (!range) return '全曲';
  if (range.startBar === range.endBar) return `M${range.startBar + 1}`;
  return `M${range.startBar + 1}–M${range.endBar + 1}`;
}

function getScoreTone(score: number): 'is-good' | 'is-mid' | 'is-low' {
  if (score >= 85) return 'is-good';
  if (score >= 65) return 'is-mid';
  return 'is-low';
}

function formatSignedInt(value: number): string {
  const rounded = Math.round(value);
  return rounded > 0 ? `+${rounded}` : `${rounded}`;
}

function formatBeatLabel(beatInBar: number): string {
  const rounded = Math.round(beatInBar * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}` : rounded.toFixed(1);
}

function formatTempoDrift(driftMs: number): string {
  if (driftMs <= -18) return `趋快 (${formatSignedInt(driftMs)}ms)`;
  if (driftMs >= 18) return `趋慢 (${formatSignedInt(driftMs)}ms)`;
  return '平稳';
}

function formatNoteIssue(issue: MeasureDiagnosis['noteIssues'][number]): string {
  const beatPrefix = `第${formatBeatLabel(issue.beatInBar)}拍`;
  const handPrefix = issue.hand === 'rh' ? '右手' : issue.hand === 'lh' ? '左手' : '';
  const loc = handPrefix ? `${beatPrefix} ${handPrefix}` : beatPrefix;

  switch (issue.kind) {
    case 'missed':
      return `${loc} 漏弹 ${issue.expectedNote ?? '音符'}`;
    case 'wrong-pitch':
      return `${loc} 错音 应${issue.expectedNote ?? '?'}→弹${issue.actualNote ?? '?'}`;
    case 'extra':
      return `${loc} 多弹 ${issue.actualNote ?? '音符'}`;
    case 'timing': {
      const delta = Math.round(issue.timingDeltaMs ?? 0);
      const dir = delta < 0 ? '抢拍' : '拖拍';
      const note = issue.expectedNote ? ` (${issue.expectedNote})` : '';
      return `${loc} ${dir} ${formatSignedInt(delta)}ms${note}`;
    }
  }
}

function formatPedalSummary(analysis: TakeAnalysisResult): string {
  const { pedal } = analysis;
  if (!pedal.used) return '未使用延音踏板';
  const parts = [`踏板使用率 ${Math.round(pedal.activeRatio * 100)}%`];
  if (pedal.halfPedalDetected) parts.push('含半踏板');
  if (pedal.unclearedBarTransitions.length > 0) {
    parts.push(`未换清 ${pedal.unclearedBarTransitions.length} 处`);
  }
  return parts.join(' · ');
}

function getDeltaTone(
  delta: number,
  lowerIsBetter: boolean,
): 'is-better' | 'is-worse' | 'is-flat' {
  const rounded = Math.round(delta);
  if (rounded === 0) return 'is-flat';
  const improved = lowerIsBetter ? rounded < 0 : rounded > 0;
  return improved ? 'is-better' : 'is-worse';
}

function formatDeltaArrow(delta: number): string {
  const rounded = Math.round(delta);
  if (rounded < 0) return ' ↓';
  if (rounded > 0) return ' ↑';
  return '';
}

function formatStubbornDetail(item: StubbornNoteInsight): string {
  if (item.dominantKind === 'wrong-pitch' && item.mostCommonWrongNote) {
    return `常弹成 ${item.mostCommonWrongNote}`;
  }
  if (item.dominantKind === 'missed') {
    return '常漏弹';
  }
  if (item.dominantKind === 'timing' && item.avgTimingErrorMs !== null) {
    return `均偏 ${formatSignedInt(item.avgTimingErrorMs)}ms`;
  }
  if (item.mostCommonWrongNote) {
    return `常弹成 ${item.mostCommonWrongNote}`;
  }
  if (item.avgTimingErrorMs !== null) {
    return `均偏 ${formatSignedInt(item.avgTimingErrorMs)}ms`;
  }
  return '音准不稳';
}

export function RecordingDrawer({
  open,
  scoreTitle,
  scoreHash,
  takes,
  selectedTakeId,
  selectedAnalysis,
  replayState,
  midiOutAvailable,
  midiOutDeviceLabel = null,
  isRecording,
  onClose,
  onSelectTake,
  onStartNewRecording,
  onPlayPauseReplay,
  onStopReplay,
  onSeekReplay,
  onReplaySpeedChange,
  onReplayOutputChange,
  onReplayAccompanimentToggle,
  onToggleFavorite,
  onUpdateNote,
  onDeleteTake,
  onPracticeBarRange,
  onCopyAiReport,
  onExportMarkdown,
  onExportMidi,
  heatmapMode = 'off',
  stubbornSummary = null,
  suggestedLoop = null,
  comparableTakes = [],
  compareBaseTakeId = null,
  activeDiff = null,
  onCompareBaseChange,
  onHeatmapModeChange,
  onAuditionBarOriginal,
  onAuditionBarRecorded,
  onAuditionNotePitch,
  onJumpToBar,
}: RecordingDrawerProps) {
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [includeRefMidi, setIncludeRefMidi] = useState(false);
  const [allMeasuresOpen, setAllMeasuresOpen] = useState(false);
  const [noteDraft, setNoteDraft] = useState('');
  const [noteSavedFlash, setNoteSavedFlash] = useState(false);

  const copyTimerRef = useRef<number | null>(null);
  const noteTimerRef = useRef<number | null>(null);

  const selectedTake =
    takes.find((t) => t.id === selectedTakeId) ?? takes[0] ?? null;

  useEffect(() => {
    setNoteDraft(selectedTake?.userNote ?? '');
    setNoteSavedFlash(false);
    setCopyState('idle');
  }, [selectedTake?.id, selectedTake?.userNote]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      if (noteTimerRef.current !== null) window.clearTimeout(noteTimerRef.current);
    };
  }, []);

  if (!open) return null;

  const isReplayForSelected = Boolean(selectedTake && replayState.takeId === selectedTake.id);
  const isPlayingSelected = isReplayForSelected && replayState.playing;
  const displayCurrentMs = isReplayForSelected ? replayState.currentMs : 0;
  const displayDurationMs = Math.max(
    0,
    isReplayForSelected && replayState.durationMs > 0
      ? replayState.durationMs
      : selectedTake?.durationMs ?? 0,
  );

  const isMidiOutSelected =
    midiOutAvailable &&
    (replayState.outputTarget === 'midi-out' || replayState.outputTarget === 'auto');
  const isWebSynthSelected = !isMidiOutSelected;

  const isScoreChanged = Boolean(selectedTake && selectedTake.scoreHash !== scoreHash);
  const isNoteDirty = Boolean(selectedTake && noteDraft !== (selectedTake.userNote ?? ''));

  const stubbornReady = Boolean(stubbornSummary && stubbornSummary.takeCount >= 2);
  const stubbornCount = stubbornSummary?.stubbornNotes.length ?? 0;
  const effectiveSuggestedLoop = suggestedLoop ?? stubbornSummary?.suggestedLoop ?? null;
  const smartLoopLabel = effectiveSuggestedLoop ? formatScope(effectiveSuggestedLoop) : null;
  const effectiveDiff = activeDiff ?? stubbornSummary?.latestDiff ?? null;
  const hasProgressChart = comparableTakes.length >= 2;
  const crossTakeCount = Math.max(comparableTakes.length, stubbornSummary?.takeCount ?? 0);
  const hasStubbornSection = Boolean(
    hasProgressChart ||
      (stubbornReady &&
        stubbornSummary &&
        (effectiveDiff ||
          stubbornSummary.conqueredNotes.length > 0 ||
          stubbornSummary.stubbornNotes.length > 0)),
  );
  const diffBaseIdx = effectiveDiff
    ? comparableTakes.findIndex((t) => t.id === effectiveDiff.baseTakeId)
    : -1;
  const diffTargetIdx = effectiveDiff
    ? comparableTakes.findIndex((t) => t.id === effectiveDiff.targetTakeId)
    : -1;
  const diffBaseNum = effectiveDiff
    ? diffBaseIdx >= 0
      ? diffBaseIdx + 1
      : effectiveDiff.baseTakeNumber
    : 1;
  const diffTargetNum = effectiveDiff
    ? diffTargetIdx >= 0
      ? diffTargetIdx + 1
      : effectiveDiff.targetTakeNumber
    : 1;

  const handleCopyAiClick = async () => {
    if (!selectedTake || !selectedAnalysis) return;
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    try {
      const ok = await onCopyAiReport(selectedTake, selectedAnalysis);
      setCopyState(ok ? 'copied' : 'failed');
    } catch {
      setCopyState('failed');
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopyState('idle');
      copyTimerRef.current = null;
    }, 2200);
  };

  const handleCommitNote = () => {
    if (!selectedTake || !isNoteDirty) return;
    onUpdateNote(selectedTake.id, noteDraft);
    setNoteSavedFlash(true);
    if (noteTimerRef.current !== null) window.clearTimeout(noteTimerRef.current);
    noteTimerRef.current = window.setTimeout(() => {
      setNoteSavedFlash(false);
      noteTimerRef.current = null;
    }, 1800);
  };

  const renderVelocityReadout = (analysis: TakeAnalysisResult): string => {
    const rh = analysis.rhDynamics ? Math.round(analysis.rhDynamics.avgVelocity) : null;
    const lh = analysis.lhDynamics ? Math.round(analysis.lhDynamics.avgVelocity) : null;
    if (rh !== null && lh !== null) return `右 ${rh} / 左 ${lh}`;
    if (rh !== null) return `右手 ${rh}`;
    if (lh !== null) return `左手 ${lh}`;
    return '—';
  };

  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <aside
        className="drawer-sheet side-sheet rec-drawer"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="内录复盘"
      >
        {/* 1. Header */}
        <div className="drawer-head">
          <div className="rec-head-copy">
            <h2 className="drawer-title">内录复盘</h2>
            <p className="drawer-sub rec-head-sub">
              {scoreTitle} · 共 {takes.length} 遍
            </p>
          </div>
          <div className="drawer-head-actions">
            <button
              type="button"
              className={`rec-new-btn ${isRecording ? 'is-recording' : ''}`}
              onClick={onStartNewRecording}
              disabled={isRecording}
              title={isRecording ? '正在录制中' : '开始一次新的定速内录'}
            >
              <span className="rec-dot-xs" aria-hidden="true" />
              <span>{isRecording ? '录制中' : '新录制'}</span>
            </button>
            <button
              type="button"
              className="icon-btn-sm"
              onClick={onClose}
              aria-label="关闭内录复盘抽屉"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        <div className="drawer-body sf-drawer-body rec-drawer-body">
          {/* 2. Empty State */}
          {takes.length === 0 || !selectedTake ? (
            <div className="rec-empty-card">
              <div className="rec-empty-badge">
                <Sparkles size={14} />
                <span>外接电钢琴 · MIDI 精准内录</span>
              </div>
              <h3 className="rec-empty-title">把每一次练琴变成可回放、可诊断的复盘</h3>
              <p className="rec-empty-desc">
                无需麦克风录音，直接记录你电钢琴的每一次落键、力度与踏板变化，弹完即出逐小节诊断。
              </p>
              <ul className="rec-empty-list">
                <li>原汁原味捕捉音高、触键力度（Velocity）与 CC64 延音踏板</li>
                <li>支持全曲与 A–B 循环自动分遍存档，连续刷段无需手动停录</li>
                <li>1:1 回放到电钢琴本机音色，或慢速叠加伴奏自检听感</li>
                <li>一键复制 AI 老师复盘包，直接粘贴到任意 AI 获得练琴处方</li>
              </ul>
              <button
                type="button"
                className="primary-btn-full rec-empty-cta"
                onClick={onStartNewRecording}
                disabled={isRecording}
              >
                <span className="rec-dot-xs is-light" aria-hidden="true" />
                <span>{isRecording ? '正在内录中…' : '开始首次内录'}</span>
              </button>
            </div>
          ) : (
            <>
              {/* 3. Take History Selector */}
              <section className="sf-section">
                <div className="sf-section-head">
                  <h3 className="sf-section-title">录制历史</h3>
                  <span className="sf-section-hint">点击切换复盘 · 共 {takes.length} 遍</span>
                </div>
                <div className="rec-take-list" role="list" aria-label="内录历史列表">
                  {takes.map((take) => {
                    const isSelected = take.id === selectedTake.id;
                    const isThisPlaying = replayState.playing && replayState.takeId === take.id;
                    const summary =
                      take.quickSummary ??
                      (isSelected ? selectedAnalysis?.quickSummary : undefined);
                    const scoreVal = summary ? Math.round(summary.overallScore) : null;

                    return (
                      <div
                        key={take.id}
                        role="listitem"
                        className={`rec-take-row ${isSelected ? 'is-selected' : ''}`}
                      >
                        <button
                          type="button"
                          className="rec-take-select"
                          onClick={() => onSelectTake(take.id)}
                          aria-pressed={isSelected}
                        >
                          <div className="rec-take-top">
                            <span className="rec-take-num">
                              #{take.takeNumber}
                              {isThisPlaying && <span className="rec-playing-dot" aria-hidden="true" />}
                            </span>
                            <span className="rec-take-time">{formatDateTime(take.createdAt)}</span>
                            <span className="rec-take-chip">{formatScope(take.loopRange)}</span>
                            <span className="rec-take-chip">{formatHandTarget(take.handTarget)}</span>
                            <span className="rec-take-chip">{Math.round(take.tempoRate * 100)}%</span>
                          </div>
                          <div className="rec-take-bottom">
                            {summary && scoreVal !== null ? (
                              <>
                                <span className={`rec-score-pill ${getScoreTone(scoreVal)}`}>
                                  {scoreVal}分
                                </span>
                                <span className="rec-take-stat">
                                  音准 {Math.round(summary.pitchAccuracy * 100)}%
                                </span>
                                <span className="rec-take-stat">
                                  抖动 ±{Math.round(summary.rhythmJitterMs)}ms
                                </span>
                              </>
                            ) : (
                              <span className="rec-take-stat">
                                时长 {formatDurationMs(take.durationMs)}
                              </span>
                            )}
                          </div>
                        </button>

                        <div className="rec-take-actions">
                          <button
                            type="button"
                            className={`rec-row-ico-btn ${take.favorite ? 'is-fav' : ''}`}
                            onClick={() => onToggleFavorite(take.id)}
                            aria-label={take.favorite ? '取消收藏该遍' : '收藏该遍'}
                            title={take.favorite ? '取消收藏' : '收藏'}
                          >
                            <Star
                              size={14}
                              fill={take.favorite ? 'currentColor' : 'none'}
                            />
                          </button>
                          <button
                            type="button"
                            className="rec-row-ico-btn is-danger"
                            onClick={() => onDeleteTake(take.id)}
                            aria-label={`删除第 ${take.takeNumber} 遍录制`}
                            title="删除该遍记录"
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>

              {/* 4. Score Modified Warning Banner */}
              {isScoreChanged && (
                <div className="rec-warn-banner" role="status">
                  <AlertTriangle size={15} />
                  <span>曲谱在录制后有过编辑，逐小节对比结果仅供参考</span>
                </div>
              )}

              {/* 4.5. Phase 2A: Score Heatmap Control Strip + Smart Weakest-Window Loop CTA */}
              <section className="rec-hm-panel" aria-label="五线谱热力标注与智能循环">
                <div className="rec-hm-bar">
                  <span className="rec-hm-label">热力图：</span>
                  <div className="rec-hm-seg" role="group" aria-label="五线谱热力模式切换">
                    <button
                      type="button"
                      className={`rec-hm-seg-btn ${heatmapMode === 'off' ? 'is-active' : ''}`}
                      onClick={() => onHeatmapModeChange?.('off')}
                      aria-pressed={heatmapMode === 'off'}
                    >
                      关闭
                    </button>
                    <button
                      type="button"
                      className={`rec-hm-seg-btn ${heatmapMode === 'single' ? 'is-active' : ''}`}
                      disabled={!selectedAnalysis}
                      onClick={() => onHeatmapModeChange?.('single')}
                      aria-pressed={heatmapMode === 'single'}
                      title={
                        selectedAnalysis
                          ? '在五线谱上实时标注本遍错音、漏音与抢拖拍'
                          : '当前录制暂无逐音分析'
                      }
                    >
                      本遍热力
                    </button>
                    <button
                      type="button"
                      className={`rec-hm-seg-btn is-stubborn ${
                        heatmapMode === 'stubborn' ? 'is-active' : ''
                      }`}
                      disabled={!stubbornReady}
                      onClick={() => onHeatmapModeChange?.('stubborn')}
                      aria-pressed={heatmapMode === 'stubborn'}
                      title={
                        stubbornReady
                          ? `叠加显示近 ${stubbornSummary?.takeCount ?? 2} 遍重复出错的顽固音`
                          : '同范围至少录制 2 遍后解锁顽固热力图'
                      }
                    >
                      {stubbornReady ? `顽固热力 (${stubbornCount})` : '顽固热力'}
                    </button>
                  </div>
                  <button
                    type="button"
                    className={`rec-view-score-btn ${heatmapMode !== 'off' ? 'is-active' : ''}`}
                    onClick={onClose}
                    title="收起复盘抽屉，直接在五线谱上查看热力标注"
                  >
                    <Eye size={12} />
                    <span>看谱面</span>
                  </button>
                </div>

                {effectiveSuggestedLoop && smartLoopLabel && (
                  <button
                    type="button"
                    className="rec-smart-loop-btn"
                    onClick={() => onPracticeBarRange(effectiveSuggestedLoop)}
                    title={`将系统定位的最薄弱片段 ${smartLoopLabel} 一键设为 A–B 循环`}
                  >
                    <span className="rec-smart-loop-main">
                      <Repeat size={14} />
                      <span>死磕最弱段 {smartLoopLabel}</span>
                    </span>
                    <span className="rec-smart-loop-tag">一键循环</span>
                  </button>
                )}
              </section>

              {/* 4.6. Phase 2A/2B: Cross-Take Progress Trend, A/B Diff & Stubborn Mistakes Card */}
              {hasStubbornSection && (
                <section className="sf-section">
                  <div className="sf-section-head">
                    <h3 className="sf-section-title">跨遍进步与顽固错音</h3>
                    <span className="sf-section-hint">近 {crossTakeCount} 遍同范围对比</span>
                  </div>

                  <div className="rec-stubborn-card">
                    {/* Phase 2B: Multi-Take Progress Trend Sparkline & Custom Compare Base */}
                    {hasProgressChart && (
                      <TakeProgressCard
                        comparableTakes={comparableTakes}
                        selectedTakeId={selectedTake.id}
                        compareBaseTakeId={compareBaseTakeId}
                        onSelectTake={onSelectTake}
                        onCompareBaseChange={onCompareBaseChange}
                      />
                    )}

                    {/* A/B Progress Summary Banner */}
                    {effectiveDiff && (
                      <div className="rec-diff-strip" data-testid="take-diff-strip">
                        <div className="rec-diff-head">
                          <span className="rec-diff-pair">
                            Take #{diffBaseNum} → Take #{diffTargetNum}
                          </span>
                          <span
                            className={`rec-diff-score ${getDeltaTone(
                              effectiveDiff.scoreDelta,
                              false,
                            )}`}
                          >
                            综合 {formatSignedInt(effectiveDiff.scoreDelta)}分
                          </span>
                        </div>
                        <div className="rec-diff-metrics">
                          <span
                            className={`rec-diff-metric ${getDeltaTone(
                              effectiveDiff.errorCountDelta,
                              true,
                            )}`}
                          >
                            错漏音 {formatSignedInt(effectiveDiff.errorCountDelta)}
                            {formatDeltaArrow(effectiveDiff.errorCountDelta)}
                          </span>
                          <span
                            className={`rec-diff-metric ${getDeltaTone(
                              effectiveDiff.jitterDeltaMs,
                              true,
                            )}`}
                          >
                            节奏抖动 {formatSignedInt(effectiveDiff.jitterDeltaMs)}ms
                            {formatDeltaArrow(effectiveDiff.jitterDeltaMs)}
                          </span>
                        </div>
                        <div className="rec-diff-pills">
                          <span className="rec-diff-pill is-fixed">
                            已改对 {effectiveDiff.fixedNotes.length} 处
                          </span>
                          <span className="rec-diff-pill is-persistent">
                            仍顽固 {effectiveDiff.persistentNotes.length} 处
                          </span>
                          {effectiveDiff.regressedNotes.length > 0 && (
                            <span className="rec-diff-pill is-regressed">
                              新失误 {effectiveDiff.regressedNotes.length} 处
                            </span>
                          )}
                        </div>
                      </div>
                    )}

                    {/* Conquered Celebration Strip */}
                    {stubbornSummary && stubbornSummary.conqueredNotes.length > 0 && (
                      <div className="rec-conquered-bar">
                        <span className="rec-conquered-title">
                          🎉 已攻克 {stubbornSummary.conqueredNotes.length} 处顽固错音：
                        </span>
                        <div className="rec-conquered-chips">
                          {stubbornSummary.conqueredNotes.slice(0, 5).map((item) =>
                            onJumpToBar ? (
                              <button
                                key={item.noteKey}
                                type="button"
                                className="rec-conquered-chip is-clickable"
                                onClick={() => onJumpToBar(item.barIndex)}
                                title={`定位到已攻克的 M${item.barIndex + 1} · ${item.expectedNoteName}`}
                              >
                                M{item.barIndex + 1}·{item.expectedNoteName} ✓
                              </button>
                            ) : (
                              <span key={item.noteKey} className="rec-conquered-chip">
                                M{item.barIndex + 1}·{item.expectedNoteName} ✓
                              </span>
                            ),
                          )}
                          {stubbornSummary.conqueredNotes.length > 5 && (
                            <span className="rec-conquered-more">
                              +{stubbornSummary.conqueredNotes.length - 5}
                            </span>
                          )}
                        </div>
                      </div>
                    )}

                    {/* Stubborn Mistakes Top 5 List */}
                    {stubbornSummary && stubbornSummary.stubbornNotes.length > 0 && (
                      <div className="rec-stubborn-block">
                        <div className="rec-stubborn-head">
                          <span className="rec-stubborn-title">
                            顽固错音聚焦（近 {stubbornSummary.takeCount} 遍共性错误）
                          </span>
                          <button
                            type="button"
                            className="rec-stubborn-focus-btn"
                            onClick={() => {
                              onHeatmapModeChange?.('stubborn');
                              onClose();
                            }}
                            title="切换到顽固热力图并收起抽屉查看谱面"
                          >
                            <Eye size={11} />
                            <span>在谱面仅看顽固音</span>
                          </button>
                        </div>

                        <div className="rec-stubborn-list" role="list" aria-label="顽固错音 Top 5">
                          {stubbornSummary.stubbornNotes.slice(0, 5).map((item) => (
                            <div key={item.noteKey} role="listitem" className="rec-stubborn-item">
                              <div className="rec-stubborn-info">
                                <div className="rec-stubborn-main">
                                  <span className="rec-stubborn-loc">
                                    M{item.barIndex + 1} 拍{formatBeatLabel(item.beatInBar)}
                                  </span>
                                  <span className={`rec-hand-pill is-${item.hand}`}>
                                    {item.hand === 'rh' ? '右' : '左'}
                                  </span>
                                  <strong className="rec-stubborn-note">
                                    {item.expectedNoteName}
                                  </strong>
                                  <span className="rec-stubborn-rate">
                                    {item.failCount}/{item.attempts}遍
                                  </span>
                                </div>
                                <span className="rec-stubborn-detail">
                                  {formatStubbornDetail(item)}
                                </span>
                              </div>

                              <div className="rec-stubborn-actions">
                                {onAuditionNotePitch && (
                                  <button
                                    type="button"
                                    className="rec-mini-act-btn"
                                    onClick={() => onAuditionNotePitch(item.expectedMidi)}
                                    title={`试听标准音高 ${item.expectedNoteName}`}
                                    aria-label={`试听 ${item.expectedNoteName}`}
                                  >
                                    <Volume2 size={11} />
                                    <span>试听</span>
                                  </button>
                                )}
                                {onJumpToBar && (
                                  <button
                                    type="button"
                                    className="rec-mini-act-btn"
                                    onClick={() => onJumpToBar(item.barIndex)}
                                    title={`定位到五线谱 M${item.barIndex + 1}`}
                                    aria-label={`定位到 M${item.barIndex + 1}`}
                                  >
                                    <Crosshair size={11} />
                                    <span>定位</span>
                                  </button>
                                )}
                                <button
                                  type="button"
                                  className="rec-mini-act-btn is-loop"
                                  onClick={() =>
                                    onPracticeBarRange({
                                      startBar: item.barIndex,
                                      endBar: item.barIndex,
                                    })
                                  }
                                  title={`循环重练 M${item.barIndex + 1}`}
                                  aria-label={`循环重练 M${item.barIndex + 1}`}
                                >
                                  <Repeat size={11} />
                                  <span>循环</span>
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                </section>
              )}

              {/* 5. 1:1 Replay Card */}
              <section className="sf-section">
                <div className="sf-section-head">
                  <h3 className="sf-section-title">1:1 原味回放</h3>
                  <span className="sf-section-hint">
                    Take #{selectedTake.takeNumber} · {formatScope(selectedTake.loopRange)}
                    {isPlayingSelected && replayState.sustainPressed ? ' · 踏板中' : ''}
                  </span>
                </div>

                <div className="midi-card rec-replay-card">
                  <div className="rec-replay-transport">
                    <button
                      type="button"
                      className={`rec-replay-play ${isPlayingSelected ? 'is-playing' : ''}`}
                      onClick={() => onPlayPauseReplay(selectedTake)}
                      aria-label={isPlayingSelected ? '暂停回放' : '播放回放'}
                      title={isPlayingSelected ? '暂停回放' : '开始回放'}
                    >
                      {isPlayingSelected ? <Pause size={15} /> : <Play size={15} />}
                    </button>
                    <button
                      type="button"
                      className="rec-replay-stop"
                      onClick={onStopReplay}
                      disabled={!isReplayForSelected || (!replayState.playing && displayCurrentMs === 0)}
                      aria-label="停止回放"
                      title="停止并归零"
                    >
                      <Square size={13} />
                    </button>
                    <input
                      type="range"
                      className="rec-replay-slider"
                      min={0}
                      max={Math.max(1, displayDurationMs)}
                      step={50}
                      value={Math.min(displayCurrentMs, Math.max(1, displayDurationMs))}
                      disabled={displayDurationMs <= 0}
                      onChange={(e) => onSeekReplay(Number(e.target.value))}
                      aria-label="回放进度"
                    />
                    <span className="rec-replay-time">
                      {formatDurationMs(displayCurrentMs)} / {formatDurationMs(displayDurationMs)}
                    </span>
                  </div>

                  <div className="rec-replay-row">
                    <span className="rec-replay-label">倍速</span>
                    <div className="rec-seg-group">
                      {REPLAY_SPEEDS.map((rate) => {
                        const active = Math.abs(replayState.speedRate - rate) < 0.01;
                        return (
                          <button
                            key={rate}
                            type="button"
                            className={`rec-pill-btn ${active ? 'is-active' : ''}`}
                            onClick={() => onReplaySpeedChange(rate)}
                            aria-pressed={active}
                          >
                            {Math.round(rate * 100)}%
                          </button>
                        );
                      })}
                    </div>

                    <button
                      type="button"
                      className={`rec-pill-btn rec-accomp-btn ${
                        replayState.withAccompaniment ? 'is-active' : ''
                      }`}
                      onClick={onReplayAccompanimentToggle}
                      aria-pressed={replayState.withAccompaniment}
                      title="回放时叠加原曲伴奏手/其他声部一起听"
                    >
                      <Layers size={12} />
                      <span>叠加伴奏</span>
                    </button>
                  </div>

                  <div className="rec-replay-row">
                    <span className="rec-replay-label">发声</span>
                    <div className="rec-seg-group rec-output-group">
                      <button
                        type="button"
                        className={`rec-pill-btn ${isMidiOutSelected ? 'is-active' : ''}`}
                        disabled={!midiOutAvailable}
                        onClick={() => onReplayOutputChange('midi-out')}
                        aria-pressed={isMidiOutSelected}
                        title={
                          midiOutAvailable
                            ? `通过电钢琴直出${midiOutDeviceLabel ? `（${midiOutDeviceLabel}）` : ''}`
                            : '请先连接 USB MIDI 输出设备'
                        }
                      >
                        <Cable size={12} />
                        <span>电钢琴直出</span>
                      </button>
                      <button
                        type="button"
                        className={`rec-pill-btn ${isWebSynthSelected ? 'is-active' : ''}`}
                        onClick={() => onReplayOutputChange('web-synth')}
                        aria-pressed={isWebSynthSelected}
                      >
                        <Volume2 size={12} />
                        <span>网页音源</span>
                      </button>
                    </div>
                  </div>

                  <p className="rec-output-hint">
                    {midiOutAvailable
                      ? midiOutDeviceLabel
                        ? `MIDI 输出设备：${midiOutDeviceLabel}`
                        : '已检测到电钢琴 MIDI 输出设备，支持原声直出'
                      : '未检测到 MIDI 输出设备，当前将自动使用网页音源回放'}
                  </p>
                </div>
              </section>

              {/* 6. AI 复盘导出区 (Hero Export Strip — NO API Key) */}
              <section className="rec-export-hero">
                <button
                  type="button"
                  className={`primary-btn-full rec-ai-copy-btn ${
                    copyState === 'copied'
                      ? 'is-copied'
                      : copyState === 'failed'
                        ? 'is-failed'
                        : ''
                  }`}
                  disabled={!selectedAnalysis}
                  onClick={() => void handleCopyAiClick()}
                >
                  {copyState === 'copied' ? (
                    <>
                      <Check size={16} />
                      <span>已复制 ✓</span>
                    </>
                  ) : copyState === 'failed' ? (
                    <>
                      <AlertTriangle size={15} />
                      <span>复制失败，可改用下方导出 .md</span>
                    </>
                  ) : (
                    <>
                      <Sparkles size={15} />
                      <span>一键复制 AI 老师复盘包</span>
                    </>
                  )}
                </button>
                <p className="rec-export-tip">
                  含逐小节量化数据与提问模板，直接粘贴到 ChatGPT / Claude / DeepSeek 即可获针对性指导
                </p>
                <div className="rec-export-secondary">
                  <button
                    type="button"
                    className="ghost-btn-sm rec-export-btn"
                    disabled={!selectedAnalysis}
                    onClick={() => selectedAnalysis && onExportMarkdown(selectedTake, selectedAnalysis)}
                    title="下载 Markdown 复盘报告（适配 Obsidian / Notion）"
                  >
                    <FileText size={14} />
                    <span>导出 .md</span>
                  </button>
                  <button
                    type="button"
                    className="ghost-btn-sm rec-export-btn"
                    onClick={() => onExportMidi(selectedTake, includeRefMidi)}
                    title="导出标准 MIDI 文件，可导入 DAW 或钢琴软件回听"
                  >
                    <Download size={14} />
                    <span>导出 .mid</span>
                  </button>
                  <label className="rec-ref-check">
                    <input
                      type="checkbox"
                      checked={includeRefMidi}
                      onChange={(e) => setIncludeRefMidi(e.target.checked)}
                    />
                    <span>含参考伴奏轨</span>
                  </label>
                </div>
              </section>

              {/* 7. 量化体检总览 (4-Card Grid) */}
              {selectedAnalysis ? (
                <>
                  <section className="sf-section">
                    <div className="sf-section-head">
                      <h3 className="sf-section-title">量化体检总览</h3>
                      <span className="sf-section-hint">
                        实弹 {selectedAnalysis.performedNotes.length} 音 · 谱面{' '}
                        {selectedAnalysis.expectedNoteCount} 音
                      </span>
                    </div>

                    <div className="rec-metrics-grid">
                      {/* Card 1: Overall Score */}
                      <div className="rec-metric-card">
                        <span className="rec-metric-label">综合得分</span>
                        <div className="rec-metric-value-row">
                          <strong
                            className={`rec-metric-val ${getScoreTone(selectedAnalysis.overallScore)}`}
                          >
                            {Math.round(selectedAnalysis.overallScore)}
                          </strong>
                          <span className="rec-metric-unit">/ 100</span>
                        </div>
                        <span className="rec-metric-sub">
                          音准 {Math.round(selectedAnalysis.pitchScore)} · 节奏{' '}
                          {Math.round(selectedAnalysis.rhythmScore)} · 表现{' '}
                          {Math.round(selectedAnalysis.expressionScore)}
                        </span>
                      </div>

                      {/* Card 2: Pitch Accuracy */}
                      <div className="rec-metric-card">
                        <span className="rec-metric-label">音高准确度</span>
                        <div className="rec-metric-value-row">
                          <strong className="rec-metric-val">
                            {Math.round(selectedAnalysis.pitchAccuracy * 100)}%
                          </strong>
                        </div>
                        <span className="rec-metric-sub">
                          对 {selectedAnalysis.matchedNoteCount} · 错{' '}
                          {selectedAnalysis.wrongPitchCount} · 漏{' '}
                          {selectedAnalysis.missedNoteCount} · 多{' '}
                          {selectedAnalysis.extraNoteCount}
                        </span>
                      </div>

                      {/* Card 3: Rhythm Stability */}
                      <div className="rec-metric-card">
                        <span className="rec-metric-label">节奏稳度</span>
                        <div className="rec-metric-value-row">
                          <strong className="rec-metric-val">
                            ±{Math.round(selectedAnalysis.rhythmJitterMs)}
                          </strong>
                          <span className="rec-metric-unit">ms</span>
                        </div>
                        <span className="rec-metric-sub">
                          已扣固定延迟 {formatSignedInt(selectedAnalysis.latencyBiasMs)}ms · 速度
                          {formatTempoDrift(selectedAnalysis.tempoDriftMs)}
                        </span>
                      </div>

                      {/* Card 4: Dynamics & Pedal */}
                      <div className="rec-metric-card">
                        <span className="rec-metric-label">力度与踏板</span>
                        <div className="rec-metric-value-row">
                          <strong className="rec-metric-val is-compact">
                            {renderVelocityReadout(selectedAnalysis)}
                          </strong>
                        </div>
                        <span className="rec-metric-sub">
                          {selectedAnalysis.avgHoldRatio !== null
                            ? `时值保持 ${Math.round(selectedAnalysis.avgHoldRatio * 100)}% · `
                            : ''}
                          {formatPedalSummary(selectedAnalysis)}
                        </span>
                      </div>
                    </div>
                  </section>

                  {/* 7.5. Phase 2B: Per-Measure Timing Deviation Bar Chart */}
                  {(selectedAnalysis.measures.length >= 2 ||
                    selectedAnalysis.measures.some((m) => m.meanRelativeTimingMs !== null)) && (
                    <section className="sf-section">
                      <MeasureTimingChart
                        measures={selectedAnalysis.measures}
                        latencyBiasMs={selectedAnalysis.latencyBiasMs}
                        onAuditionBarOriginal={onAuditionBarOriginal}
                        onAuditionBarRecorded={onAuditionBarRecorded}
                        onLoopBar={(barIndex) =>
                          onPracticeBarRange({ startBar: barIndex, endBar: barIndex })
                        }
                        onJumpToBar={onJumpToBar}
                      />
                    </section>
                  )}

                  {/* 8. Top 3 薄弱小节卡片 */}
                  <section className="sf-section">
                    <div className="sf-section-head">
                      <h3 className="sf-section-title">Top 3 薄弱小节</h3>
                      <span className="sf-section-hint">一键设为 A–B 单小节循环重练</span>
                    </div>

                    {selectedAnalysis.weakestMeasures.length === 0 ? (
                      <div className="rec-perfect-pill">
                        <CheckCircle2 size={15} />
                        <span>本遍全小节零明显失误，非常稳！</span>
                      </div>
                    ) : (
                      <div className="rec-weak-list">
                        {selectedAnalysis.weakestMeasures.slice(0, 3).map((m) => (
                          <div key={m.barIndex} className="rec-weak-card">
                            <div className="rec-weak-top">
                              <div className="rec-weak-title">
                                {onJumpToBar ? (
                                  <button
                                    type="button"
                                    className="rec-bar-badge is-clickable"
                                    onClick={() => onJumpToBar(m.barIndex)}
                                    title={`点击定位到五线谱 M${m.barIndex + 1}`}
                                  >
                                    M{m.barIndex + 1}
                                  </button>
                                ) : (
                                  <span className="rec-bar-badge">M{m.barIndex + 1}</span>
                                )}
                                <span
                                  className={`rec-bar-acc ${getScoreTone(m.pitchAccuracy * 100)}`}
                                >
                                  {Math.round(m.pitchAccuracy * 100)}%
                                </span>
                                <div className="rec-tag-row">
                                  {m.issueTags.map((tag, idx) => (
                                    <span key={`${m.barIndex}-${idx}`} className="rec-issue-tag">
                                      {tag}
                                    </span>
                                  ))}
                                </div>
                              </div>
                              <div className="rec-compare-btns">
                                {onAuditionBarOriginal && (
                                  <button
                                    type="button"
                                    className="rec-compare-btn is-orig"
                                    onClick={() => onAuditionBarOriginal(m.barIndex)}
                                    title={`试听 M${m.barIndex + 1} 原谱示范`}
                                  >
                                    <Music size={11} />
                                    <span>听原谱</span>
                                  </button>
                                )}
                                {onAuditionBarRecorded && (
                                  <button
                                    type="button"
                                    className="rec-compare-btn is-rec"
                                    onClick={() => onAuditionBarRecorded(m.barIndex)}
                                    title={`试听 M${m.barIndex + 1} 本遍实弹`}
                                  >
                                    <Headphones size={11} />
                                    <span>听我弹的</span>
                                  </button>
                                )}
                                <button
                                  type="button"
                                  className="rec-loop-btn"
                                  onClick={() =>
                                    onPracticeBarRange({
                                      startBar: m.barIndex,
                                      endBar: m.barIndex,
                                    })
                                  }
                                  title={`将 M${m.barIndex + 1} 设为 A-B 循环重练`}
                                >
                                  <Repeat size={12} />
                                  <span>循环重练</span>
                                </button>
                              </div>
                            </div>

                            {m.noteIssues.length > 0 && (
                              <ul className="rec-issue-details">
                                {m.noteIssues.slice(0, 3).map((issue, idx) => (
                                  <li key={`${m.barIndex}-iss-${idx}`}>
                                    {formatNoteIssue(issue)}
                                  </li>
                                ))}
                              </ul>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </section>

                  {/* 9. 可折叠「全部小节详情」 */}
                  {selectedAnalysis.measures.length > 0 && (
                    <section className="sf-section">
                      <button
                        type="button"
                        className="rec-collapse-trigger"
                        onClick={() => setAllMeasuresOpen((v) => !v)}
                        aria-expanded={allMeasuresOpen}
                      >
                        <span>
                          全部小节详情（共 {selectedAnalysis.measures.length} 小节）
                        </span>
                        {allMeasuresOpen ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                      </button>

                      {allMeasuresOpen && (
                        <div className="rec-measures-wrap">
                          <div className="rec-measures-head" aria-hidden="true">
                            <span>小节</span>
                            <span>准确</span>
                            <span>时差</span>
                            <span>右/左力</span>
                            <span>诊断</span>
                          </div>
                          <div className="rec-measures-list">
                            {selectedAnalysis.measures.map((m) => {
                              const hasProblem =
                                m.issueSeverity > 0 ||
                                m.issueTags.length > 0 ||
                                m.pitchAccuracy < 0.999;
                              const rhVel =
                                m.rhAvgVelocity !== null ? Math.round(m.rhAvgVelocity) : '—';
                              const lhVel =
                                m.lhAvgVelocity !== null ? Math.round(m.lhAvgVelocity) : '—';
                              const timingTxt =
                                m.meanRelativeTimingMs !== null
                                  ? `${formatSignedInt(m.meanRelativeTimingMs)}ms`
                                  : '—';

                              return (
                                <div
                                  key={m.barIndex}
                                  className={`rec-measure-row ${hasProblem ? 'has-issue' : ''}`}
                                >
                                  {onJumpToBar ? (
                                    <button
                                      type="button"
                                      className="rec-m-bar is-clickable"
                                      onClick={() => onJumpToBar(m.barIndex)}
                                      title={`定位到 M${m.barIndex + 1}`}
                                    >
                                      M{m.barIndex + 1}
                                    </button>
                                  ) : (
                                    <span className="rec-m-bar">M{m.barIndex + 1}</span>
                                  )}
                                  <span
                                    className={`rec-m-acc ${getScoreTone(m.pitchAccuracy * 100)}`}
                                  >
                                    {Math.round(m.pitchAccuracy * 100)}%
                                  </span>
                                  <span className="rec-m-timing">{timingTxt}</span>
                                  <span className="rec-m-vel">
                                    {rhVel}/{lhVel}
                                  </span>
                                  <div className="rec-m-tail">
                                    {m.issueTags.length > 0 ? (
                                      <span className="rec-m-tags" title={m.issueTags.join('、')}>
                                        {m.issueTags.slice(0, 2).join(' · ')}
                                      </span>
                                    ) : (
                                      <span className="rec-m-ok">稳</span>
                                    )}
                                    {hasProblem && (
                                      <div className="rec-m-actions">
                                        {onAuditionBarOriginal && (
                                          <button
                                            type="button"
                                            className="rec-m-ico-mini is-orig"
                                            onClick={() => onAuditionBarOriginal(m.barIndex)}
                                            title={`听原谱 M${m.barIndex + 1}`}
                                            aria-label={`试听 M${m.barIndex + 1} 原谱`}
                                          >
                                            <Music size={11} />
                                          </button>
                                        )}
                                        {onAuditionBarRecorded && (
                                          <button
                                            type="button"
                                            className="rec-m-ico-mini is-rec"
                                            onClick={() => onAuditionBarRecorded(m.barIndex)}
                                            title={`听我弹的 M${m.barIndex + 1}`}
                                            aria-label={`试听 M${m.barIndex + 1} 本遍实弹`}
                                          >
                                            <Headphones size={11} />
                                          </button>
                                        )}
                                        <button
                                          type="button"
                                          className="rec-m-loop-mini"
                                          onClick={() =>
                                            onPracticeBarRange({
                                              startBar: m.barIndex,
                                              endBar: m.barIndex,
                                            })
                                          }
                                          title={`循环重练 M${m.barIndex + 1}`}
                                          aria-label={`将 M${m.barIndex + 1} 设为循环重练`}
                                        >
                                          <Repeat size={11} />
                                        </button>
                                      </div>
                                    )}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </section>
                  )}
                </>
              ) : (
                <div className="info-card rec-no-analysis">
                  <p>当前录制暂未生成逐音对比分析（可能未采集到有效音符）。</p>
                </div>
              )}

              {/* 10. 练习笔记 */}
              <section className="sf-section">
                <div className="sf-section-head">
                  <h3 className="sf-section-title">练习笔记</h3>
                  <span className="sf-section-hint">
                    {noteSavedFlash ? '已保存 ✓' : isNoteDirty ? '未保存（失焦自动保存）' : '导出复盘时会一并附带'}
                  </span>
                </div>
                <div className="rec-note-box">
                  <textarea
                    className="rec-note-textarea"
                    rows={3}
                    value={noteDraft}
                    onChange={(e) => setNoteDraft(e.target.value)}
                    onBlur={handleCommitNote}
                    placeholder="记录这遍的手感、指法或踏板细节，例如：M8 左手大跳前提前看键…"
                    aria-label="本次录制练习笔记"
                  />
                  <div className="rec-note-footer">
                    <button
                      type="button"
                      className="ghost-btn-sm rec-note-save-btn"
                      disabled={!isNoteDirty}
                      onClick={handleCommitNote}
                    >
                      保存笔记
                    </button>
                  </div>
                </div>
              </section>
            </>
          )}
        </div>
      </aside>
    </div>
  );
}
