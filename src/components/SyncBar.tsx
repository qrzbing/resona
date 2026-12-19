import { X } from 'lucide-react';
import type { ActiveSelection, BeatSyncEntry, FollowHandMode, SolfegeMode } from '../types';
import {
  formatDurationLabel,
  formatKeySignature,
  midiToSolfege,
  noteDisplayName,
} from '../engine/musicTheory';

interface SyncBarProps {
  selection: ActiveSelection;
  isTwoHandPiano: boolean;
  isPercussion?: boolean;
  activeTrackName?: string | null;
  solfegeMode: SolfegeMode;
  followHand: FollowHandMode;
  canCloseEditor?: boolean;
  onToggleSolfegeMode: () => void;
  onCycleFollowHand: () => void;
  onJumpToHandBeat: (beat: BeatSyncEntry) => void;
  onCloseEditor?: () => void;
}

const FOLLOW_LABEL: Record<FollowHandMode, string> = {
  auto: '追点击',
  rh: '追右手',
  lh: '追左手',
};

export function SyncBar({
  selection,
  isTwoHandPiano,
  isPercussion = false,
  activeTrackName = null,
  solfegeMode,
  followHand,
  canCloseEditor,
  onToggleSolfegeMode,
  onCycleFollowHand,
  onJumpToHandBeat,
  onCloseEditor,
}: SyncBarProps) {
  const beat = selection.primaryBeat ?? selection.rhBeat ?? selection.lhBeat;
  const note = selection.primaryNote ?? beat?.notes[0] ?? null;

  const pitchSummary = (() => {
    if (!beat) return '点选五线谱或下方字符开始同步';
    if (beat.isRest || beat.notes.length === 0) return '休止符 (r)';
    if (isPercussion) {
      return beat.notes.map((n) => n.rawText || `鼓件 #${n.midi}`).join(' + ');
    }
    if (note && beat.notes.length === 1) {
      const name = noteDisplayName(note, beat.keySignature);
      const tabPos =
        typeof note.stringNumber === 'number' && typeof note.fret === 'number'
          ? ` · ${note.stringNumber}弦${note.fret}品`
          : '';
      const { solfege, jianpu } = midiToSolfege(
        note.midi,
        beat.keySignature,
        beat.keySignatureType,
        solfegeMode,
      );
      return `${name}${tabPos} · ${jianpu} ${solfege}`;
    }
    // Chord: highlight focused note first, or list all notes
    const parts = beat.notes.map((n) => {
      const name = noteDisplayName(n, beat.keySignature);
      if (typeof n.stringNumber === 'number' && typeof n.fret === 'number') {
        return `${name}(${n.stringNumber}弦${n.fret}品)`;
      }
      const { jianpu } = midiToSolfege(
        n.midi,
        beat.keySignature,
        beat.keySignatureType,
        solfegeMode,
      );
      return `${name}(${jianpu})`;
    });
    return parts.join(' + ');
  })();

  const durationLabel = beat ? formatDurationLabel(beat) : '';
  const ksLabel = beat ? formatKeySignature(beat.keySignature, beat.keySignatureType) : '';

  const formatHandChip = (beats: BeatSyncEntry[], fallback: BeatSyncEntry | null) => {
    const list = beats.length > 0 ? beats : fallback ? [fallback] : [];
    if (list.length === 0) return '—';
    const nonRests = list.filter((b) => !b.isRest && b.notes.length > 0);
    const shown = nonRests.length > 0 ? nonRests : [list[0]];
    return shown.map((b) => b.rawText).join(' · ');
  };

  const pickHandJumpTarget = (beats: BeatSyncEntry[], fallback: BeatSyncEntry | null): BeatSyncEntry | null => {
    const list = beats.length > 0 ? beats : fallback ? [fallback] : [];
    const nonRests = list.filter((b) => !b.isRest && b.notes.length > 0);
    const pool = nonRests.length > 0 ? nonRests : list;
    if (pool.length === 0) return null;
    const curIdx = pool.findIndex((b) => b.key === selection.primaryBeatKey);
    if (curIdx >= 0 && pool.length > 1) {
      return pool[(curIdx + 1) % pool.length];
    }
    return pool[0];
  };

  const rhTarget = pickHandJumpTarget(selection.rhBeats, selection.rhBeat);
  const lhTarget = pickHandJumpTarget(selection.lhBeats, selection.lhBeat);

  return (
    <div className="sync-bar">
      {/* Row 1: Note Info HUD */}
      <div className="note-hud">
        <div className="note-hud-main">
          {activeTrackName && <span className="hud-chip track">{activeTrackName}</span>}
          {beat && (
            <span className="hud-chip bar">
              M{beat.barIndex + 1}
              {beat.voiceIndex > 0 ? `·V${beat.voiceIndex + 1}` : ''}
            </span>
          )}
          {beat?.chordName && <span className="hud-chip chord">{beat.chordName}</span>}
          <span className="hud-pitch" title={pitchSummary}>
            {pitchSummary}
          </span>
          {durationLabel && <span className="hud-meta">{durationLabel}</span>}
          {ksLabel && <span className="hud-meta ks">{ksLabel}</span>}
        </div>
        <div className="note-hud-actions">
          {!isPercussion && (
            <button
              type="button"
              className="hud-toggle-pill"
              onClick={onToggleSolfegeMode}
              title="切换唱名/简谱计算方式（首调随调号自动换算，固定调永远 C=1）"
            >
              {solfegeMode === 'movable' ? '首调' : '固定调'}
            </button>
          )}
          {canCloseEditor && onCloseEditor && (
            <button
              type="button"
              className="icon-btn-xs"
              onClick={onCloseEditor}
              title="收起编辑器"
              aria-label="收起编辑器"
            >
              <X size={15} />
            </button>
          )}
        </div>
      </div>

      {/* Row 2: Dual-hand synchronized alphaTex strip (only for 2-staff piano) */}
      {isTwoHandPiano && (
        <div className="dual-hand-strip">
          <button
            type="button"
            className={`hand-chip rh ${selection.primaryBeat?.staffIndex === 0 ? 'is-focused' : ''}`}
            disabled={!rhTarget}
            onClick={() => rhTarget && onJumpToHandBeat(rhTarget)}
            title="点击跳到右手源码位置（双声部时再点切换声部）"
          >
            <span className="hand-dot rh" />
            <span className="hand-tag">右</span>
            <code className="hand-code">{formatHandChip(selection.rhBeats, selection.rhBeat)}</code>
          </button>

          <button
            type="button"
            className={`hand-chip lh ${selection.primaryBeat?.staffIndex === 1 ? 'is-focused' : ''}`}
            disabled={!lhTarget}
            onClick={() => lhTarget && onJumpToHandBeat(lhTarget)}
            title="点击跳到左手源码位置（双声部时再点切换声部）"
          >
            <span className="hand-dot lh" />
            <span className="hand-tag">左</span>
            <code className="hand-code">{formatHandChip(selection.lhBeats, selection.lhBeat)}</code>
          </button>

          <button
            type="button"
            className="follow-pill"
            onClick={onCycleFollowHand}
            title="切换主文本框滚动跟随哪只手"
          >
            {FOLLOW_LABEL[followHand]}
          </button>
        </div>
      )}
    </div>
  );
}
