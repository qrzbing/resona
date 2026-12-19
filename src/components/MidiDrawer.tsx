import {
  AlertTriangle,
  Cable,
  Check,
  Music,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Square,
  Target,
  Timer,
  Volume2,
  X,
} from 'lucide-react';
import type { MidiPrefs, WaitHandMode } from '../types';
import type { MidiSnapshot } from '../engine/webMidi';
import { getRecommendedMidiChannel, pickPreferredOutputPort } from '../engine/webMidi';
import { midiToScientific } from '../engine/musicTheory';

interface MidiDrawerProps {
  open: boolean;
  snapshot: MidiSnapshot;
  midiPrefs: MidiPrefs;
  isTwoHandPiano: boolean;
  multiTrackLabel?: string | null;
  waitModeEnabled: boolean;
  waitHandMode: WaitHandMode;
  waitPlanSummary: string;
  countInEnabled: boolean;
  metronomeEnabled: boolean;
  liveInputMidis: number[];
  liveInputSustain: boolean;
  keySignature: number;
  onClose: () => void;
  onConnect: () => Promise<void>;
  onUpdateMidiPrefs: (patch: Partial<MidiPrefs>) => void;
  onToggleWaitMode: () => void;
  onWaitHandModeChange: (mode: WaitHandMode) => void;
  onToggleCountIn: () => void;
  onToggleMetronome: () => void;
  onTestOutput: () => void;
  onPanic: () => void;
}

const VELOCITY_PRESETS = [
  { label: '柔和 65%', value: 0.65 },
  { label: '标准 85%', value: 0.85 },
  { label: '原力 100%', value: 1.0 },
];

const WAIT_HAND_CHIPS: Array<{ value: WaitHandMode; label: string }> = [
  { value: 'auto', label: '智能跟随' },
  { value: 'rh', label: '练右手' },
  { value: 'lh', label: '练左手' },
  { value: 'both', label: '练双手' },
];

export function MidiDrawer({
  open,
  snapshot,
  midiPrefs,
  isTwoHandPiano,
  multiTrackLabel = null,
  waitModeEnabled,
  waitHandMode,
  waitPlanSummary,
  countInEnabled,
  metronomeEnabled,
  liveInputMidis,
  liveInputSustain,
  keySignature,
  onClose,
  onConnect,
  onUpdateMidiPrefs,
  onToggleWaitMode,
  onWaitHandModeChange,
  onToggleCountIn,
  onToggleMetronome,
  onTestOutput,
  onPanic,
}: MidiDrawerProps) {
  if (!open) return null;

  const selectedOutput =
    snapshot.outputs.find((o) => o.id === midiPrefs.midiOutDeviceId) ??
    pickPreferredOutputPort(snapshot.outputs);

  const isRolandSelected = Boolean(selectedOutput?.isRolandSuperNatural);
  const recommendedCh = selectedOutput
    ? getRecommendedMidiChannel(selectedOutput.name, selectedOutput.manufacturer)
    : 1;

  const handleOutputDeviceChange = (deviceId: string) => {
    const port = snapshot.outputs.find((o) => o.id === deviceId);
    if (port && port.isRolandSuperNatural) {
      onUpdateMidiPrefs({ midiOutDeviceId: deviceId, midiOutChannel: 4 });
    } else {
      onUpdateMidiPrefs({ midiOutDeviceId: deviceId || null });
    }
  };

  const liveNotesText =
    liveInputMidis.length > 0
      ? liveInputMidis
          .slice(0, 8)
          .map((m) => midiToScientific(m, keySignature))
          .join(' ')
      : null;

  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <aside
        className="drawer-sheet side-sheet"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="电钢琴与 MIDI 设置"
      >
        <div className="drawer-head">
          <div>
            <h2 className="drawer-title">电钢琴 · Web MIDI</h2>
            <p className="drawer-sub">
              USB 直连电钢琴发声伴奏 &amp; 实时亮键（适配 Roland FP-30X 等）
            </p>
          </div>
          <button type="button" className="icon-btn-sm" onClick={onClose} aria-label="关闭 MIDI 抽屉">
            <X size={18} />
          </button>
        </div>

        <div className="drawer-body sf-drawer-body">
          {/* Capability / Connection status banner */}
          {!snapshot.secureContext ? (
            <div className="midi-status-card is-warn">
              <AlertTriangle size={16} />
              <div>
                <strong>Web MIDI 需要 HTTPS 安全环境</strong>
                <p>
                  当前页面通过非加密 HTTP 打开，浏览器安全策略会拦截 USB MIDI 访问；请使用{' '}
                  <strong>HTTPS 地址（如线上版）</strong>或本机 <code>localhost</code>{' '}
                  打开即可直连电钢琴。
                </p>
              </div>
            </div>
          ) : !snapshot.supported ? (
            <div className="midi-status-card is-warn">
              <AlertTriangle size={16} />
              <div>
                <strong>当前浏览器不支持 Web MIDI API</strong>
                <p>
                  iPhone / iPad 的 Safari（WebKit）暂不支持浏览器直连 MIDI；请改用 Windows /
                  Linux / macOS（Chrome、Edge、Firefox）或 Android（Chrome、Edge）通过 USB 线直连电钢琴。
                </p>
              </div>
            </div>
          ) : (
            <div className="midi-connect-bar">
              <div className="midi-connect-info">
                <span
                  className={`midi-conn-dot ${
                    snapshot.status === 'ready' &&
                    (snapshot.outputs.length > 0 || snapshot.inputs.length > 0)
                      ? 'is-on'
                      : ''
                  }`}
                />
                <span>
                  {snapshot.status === 'requesting'
                    ? '正在请求 MIDI 设备权限…'
                    : snapshot.status === 'ready'
                      ? snapshot.outputs.length > 0 || snapshot.inputs.length > 0
                        ? `已检测到 ${snapshot.outputs.length} 个输出 / ${snapshot.inputs.length} 个输入`
                        : '已就绪 · 尚未检测到 USB MIDI 设备（插上线自动识别）'
                      : snapshot.status === 'denied'
                        ? 'MIDI 权限被拒绝'
                        : '点击连接扫描已插入的电钢琴 / MIDI 键盘'}
                </span>
              </div>
              <button
                type="button"
                className="ghost-btn-sm"
                onClick={() => void onConnect()}
                disabled={snapshot.status === 'requesting'}
              >
                <RefreshCw size={13} className={snapshot.status === 'requesting' ? 'sf-spin' : ''} />
                <span>{snapshot.status === 'ready' ? '刷新' : '连接'}</span>
              </button>
            </div>
          )}

          {snapshot.errorMessage && (
            <div className="drawer-alert err share-inline-alert">{snapshot.errorMessage}</div>
          )}

          {/* Section 1: MIDI Out (Drive digital piano speakers) */}
          {snapshot.supported && snapshot.secureContext && (
            <section className="sf-section">
              <div className="sf-section-head">
                <h3 className="sf-section-title">电钢琴发声（MIDI Out）</h3>
                <span className="sf-section-hint">配合底部「右/左」静音实现分手伴奏</span>
              </div>

              <div className="midi-card">
                <label className="midi-switch-row">
                  <input
                    type="checkbox"
                    checked={midiPrefs.midiOutEnabled}
                    onChange={(e) => {
                      const nextEnabled = e.target.checked;
                      if (nextEnabled && snapshot.status !== 'ready') {
                        void onConnect();
                      }
                      onUpdateMidiPrefs({ midiOutEnabled: nextEnabled });
                    }}
                  />
                  <span className="midi-switch-copy">
                    <strong>由外接电钢琴发声播放</strong>
                    <small>开启后自动静音网页琴声，直接驱动电钢琴本机音色</small>
                  </span>
                </label>

                <div className="midi-field">
                  <label className="field-label" htmlFor="midi-out-select">
                    输出设备
                  </label>
                  <select
                    id="midi-out-select"
                    className="midi-select"
                    value={selectedOutput?.id ?? ''}
                    disabled={snapshot.outputs.length === 0}
                    onChange={(e) => handleOutputDeviceChange(e.target.value)}
                  >
                    {snapshot.outputs.length === 0 ? (
                      <option value="">未检测到 MIDI 输出设备</option>
                    ) : (
                      snapshot.outputs.map((port) => (
                        <option key={port.id} value={port.id}>
                          {port.name}
                          {port.isRolandSuperNatural ? ' (Roland SuperNATURAL)' : ''}
                        </option>
                      ))
                    )}
                  </select>
                </div>

                <div className="midi-field-row">
                  <div className="midi-field midi-field-ch">
                    <label className="field-label" htmlFor="midi-ch-select">
                      发送通道
                    </label>
                    <select
                      id="midi-ch-select"
                      className="midi-select"
                      value={midiPrefs.midiOutChannel}
                      onChange={(e) =>
                        onUpdateMidiPrefs({ midiOutChannel: Number(e.target.value) || 1 })
                      }
                    >
                      {Array.from({ length: 16 }, (_, idx) => {
                        const ch = idx + 1;
                        return (
                          <option key={ch} value={ch}>
                            Ch {ch}
                            {ch === 4 && isRolandSelected ? ' · Roland 主钢琴（推荐）' : ''}
                          </option>
                        );
                      })}
                    </select>
                  </div>

                  <div className="midi-field midi-field-vel">
                    <label className="field-label" htmlFor="midi-vel-range">
                      伴奏力度：{Math.round(midiPrefs.midiOutVelocityScale * 100)}%
                    </label>
                    <input
                      id="midi-vel-range"
                      type="range"
                      min={0.35}
                      max={1.2}
                      step={0.05}
                      value={midiPrefs.midiOutVelocityScale}
                      onChange={(e) =>
                        onUpdateMidiPrefs({ midiOutVelocityScale: Number(e.target.value) })
                      }
                      className="tempo-slider"
                    />
                  </div>
                </div>

                <div className="popover-chips">
                  {VELOCITY_PRESETS.map((p) => (
                    <button
                      key={p.value}
                      type="button"
                      className={`chip-btn ${
                        Math.abs(midiPrefs.midiOutVelocityScale - p.value) < 0.02 ? 'is-active' : ''
                      }`}
                      onClick={() => onUpdateMidiPrefs({ midiOutVelocityScale: p.value })}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>

                {isRolandSelected && midiPrefs.midiOutChannel === 4 && (
                  <div className="midi-hint-pill is-ok">
                    <Sparkles size={12} />
                    <span>
                      已匹配 Roland SuperNATURAL 主钢琴通道（Ch 4），不覆盖面板所选音色
                    </span>
                  </div>
                )}

                {multiTrackLabel && (
                  <div className="midi-hint-pill is-ok">
                    <Music size={12} />
                    <span>
                      多声部模式：外接电钢自动播放所有未静音的旋律声部；当前等待焦点「{multiTrackLabel}」
                    </span>
                  </div>
                )}

                {isRolandSelected && midiPrefs.midiOutChannel !== recommendedCh && (
                  <div className="midi-hint-pill is-warn">
                    <span>检测到 Roland 电钢琴：发到 Ch 1 仅触发普通 GM2 音色</span>
                    <button
                      type="button"
                      className="midi-quick-fix"
                      onClick={() => onUpdateMidiPrefs({ midiOutChannel: 4 })}
                    >
                      切至 Ch 4
                    </button>
                  </div>
                )}

                {/* Sustain pedal conflict mode */}
                <div className="midi-field">
                  <span className="field-label">伴奏延音模式</span>
                  <div className="midi-sustain-modes">
                    <button
                      type="button"
                      className={`midi-mode-opt ${
                        midiPrefs.midiOutSustainMode === 'note-extend' ? 'is-active' : ''
                      }`}
                      onClick={() => onUpdateMidiPrefs({ midiOutSustainMode: 'note-extend' })}
                    >
                      <span className="midi-mode-title">
                        <ShieldCheck size={13} />
                        <span>防踏板冲突（推荐）</span>
                      </span>
                      <small>延长 NoteOff 模拟延音，不发 CC64，绝不打断你脚踩 DP-10 踏板</small>
                    </button>
                    <button
                      type="button"
                      className={`midi-mode-opt ${
                        midiPrefs.midiOutSustainMode === 'cc64' ? 'is-active' : ''
                      }`}
                      onClick={() => onUpdateMidiPrefs({ midiOutSustainMode: 'cc64' })}
                    >
                      <span className="midi-mode-title">
                        <Music size={13} />
                        <span>完整 CC64 踏板</span>
                      </span>
                      <small>向电钢发送真实踏板信号（适合双手纯欣赏时触发琴弦共鸣）</small>
                    </button>
                  </div>
                </div>

                <div className="midi-btn-row">
                  <button
                    type="button"
                    className="primary-btn-sm"
                    disabled={!selectedOutput}
                    onClick={onTestOutput}
                  >
                    <Volume2 size={14} />
                    <span>电钢琴试音</span>
                  </button>
                  <button
                    type="button"
                    className="ghost-btn-sm"
                    disabled={!selectedOutput}
                    onClick={onPanic}
                    title="向当前通道发送 CC64=0 与 CC123 全音停止"
                  >
                    <Square size={13} />
                    <span>紧急止音</span>
                  </button>
                </div>
              </div>
            </section>
          )}

          {/* Section 2: MIDI In (Live digital piano keyboard feedback) */}
          {snapshot.supported && snapshot.secureContext && (
            <section className="sf-section">
              <div className="sf-section-head">
                <h3 className="sf-section-title">真琴按键同步（MIDI In）</h3>
                <span className="sf-section-hint">弹电钢时实时点亮屏幕琴键</span>
              </div>

              <div className="midi-card">
                <label className="midi-switch-row">
                  <input
                    type="checkbox"
                    checked={midiPrefs.midiInEnabled}
                    onChange={(e) => {
                      const next = e.target.checked;
                      if (next && snapshot.status !== 'ready') {
                        void onConnect();
                      }
                      onUpdateMidiPrefs({ midiInEnabled: next });
                    }}
                  />
                  <span className="midi-switch-copy">
                    <strong>接收电钢琴 / MIDI 键盘输入</strong>
                    <small>按下的真琴键与踏板实时同步显示在底部虚拟钢琴上</small>
                  </span>
                </label>

                <div className="midi-field">
                  <label className="field-label" htmlFor="midi-in-select">
                    输入设备
                  </label>
                  <select
                    id="midi-in-select"
                    className="midi-select"
                    value={midiPrefs.midiInDeviceId ?? ''}
                    disabled={snapshot.inputs.length === 0}
                    onChange={(e) =>
                      onUpdateMidiPrefs({ midiInDeviceId: e.target.value || null })
                    }
                  >
                    {snapshot.inputs.length === 0 ? (
                      <option value="">未检测到 MIDI 输入设备</option>
                    ) : (
                      <>
                        <option value="">全部已连接 MIDI 输入（{snapshot.inputs.length}）</option>
                        {snapshot.inputs.map((port) => (
                          <option key={port.id} value={port.id}>
                            {port.name}
                          </option>
                        ))}
                      </>
                    )}
                  </select>
                </div>

                <label className="midi-switch-row">
                  <input
                    type="checkbox"
                    checked={midiPrefs.midiInPlayLocalSound}
                    onChange={(e) =>
                      onUpdateMidiPrefs({ midiInPlayLocalSound: e.target.checked })
                    }
                  />
                  <span className="midi-switch-copy">
                    <strong>同时用网页钢琴音源发声</strong>
                    <small>电钢琴自带喇叭请保持关闭（避免重音）；无喇叭纯 MIDI 键盘可开启</small>
                  </span>
                </label>

                <div className="midi-monitor-bar">
                  <Cable size={13} />
                  <span>
                    {liveNotesText ? (
                      <>
                        实时按键：<strong>{liveNotesText}</strong>
                        {liveInputSustain ? ' · 踏板踩下' : ''}
                      </>
                    ) : liveInputSustain ? (
                      '实时输入：延音踏板已踩下'
                    ) : (
                      '实时监听：轻按电钢琴任意键验证信号接入'
                    )}
                  </span>
                </div>
              </div>
            </section>
          )}

          {/* Section 3: Interactive Wait Mode (Synthesia-style wait-for-note trainer) */}
          <section className="sf-section">
            <div className="sf-section-head">
              <h3 className="sf-section-title">互动等待模式（Wait Mode）</h3>
              <span className="sf-section-hint">按对推进 · 绿/红实时反馈</span>
            </div>

            <div className="midi-card">
              <label className="midi-switch-row">
                <input
                  type="checkbox"
                  checked={waitModeEnabled}
                  onChange={() => {
                    if (!waitModeEnabled && snapshot.supported && snapshot.status !== 'ready') {
                      void onConnect();
                    }
                    onToggleWaitMode();
                  }}
                />
                <span className="midi-switch-copy">
                  <strong>
                    <Target size={13} className="midi-inline-ico" /> 开启互动等待模式
                  </strong>
                  <small>
                    光标走到目标音/和弦自动停住等你弹对再推进，并在屏幕琴键用绿/红实时反馈
                  </small>
                </span>
              </label>

              {isTwoHandPiano && (
                <div className="midi-field">
                  <span className="field-label">练习手别（当前：{waitPlanSummary}）</span>
                  <div className="popover-chips">
                    {WAIT_HAND_CHIPS.map((opt) => (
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
                </div>
              )}
            </div>
          </section>

          {/* Section 4: Count-in & Metronome (works on all devices) */}
          <section className="sf-section">
            <div className="sf-section-head">
              <h3 className="sf-section-title">练琴节拍辅助（全平台通用）</h3>
              <span className="sf-section-hint">也可在底部速度弹窗快速开关</span>
            </div>

            <div className="midi-card">
              <label className="midi-switch-row">
                <input
                  type="checkbox"
                  checked={countInEnabled}
                  onChange={onToggleCountIn}
                />
                <span className="midi-switch-copy">
                  <strong>
                    <Timer size={13} className="midi-inline-ico" /> 预备拍（1 小节）
                  </strong>
                  <small>点击播放后先打 1 小节节拍，方便把手放回电钢琴琴键再进曲</small>
                </span>
              </label>

              <label className="midi-switch-row">
                <input
                  type="checkbox"
                  checked={metronomeEnabled}
                  onChange={onToggleMetronome}
                />
                <span className="midi-switch-copy">
                  <strong>
                    <Check size={13} className="midi-inline-ico" /> 全程节拍器
                  </strong>
                  <small>播放期间每拍发出清脆木鱼拍点（首拍重音），可经 USB Audio 直入电钢耳机</small>
                </span>
              </label>
            </div>
          </section>
        </div>
      </aside>
    </div>
  );
}
