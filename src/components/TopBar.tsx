import {
  AudioWaveform,
  BookOpen,
  Cable,
  Edit3,
  Eye,
  FileText,
  Library,
  Moon,
  Share2,
  Sun,
} from 'lucide-react';
import type { EditorMode, ThemeMode } from '../types';

interface TopBarProps {
  title: string;
  editorMode: EditorMode;
  theme: ThemeMode;
  hasNotes: boolean;
  hasCustomSoundFont: boolean;
  activeSoundFontName: string;
  midiActive?: boolean;
  midiConnectedCount?: number;
  isSharedPreview?: boolean;
  onOpenLibrary: () => void;
  onOpenSoundFonts: () => void;
  onOpenMidi: () => void;
  onOpenNotes: () => void;
  onOpenShare: () => void;
  onToggleEditorMode: () => void;
  onToggleTheme: () => void;
}

export function TopBar({
  title,
  editorMode,
  theme,
  hasNotes,
  hasCustomSoundFont,
  activeSoundFontName,
  midiActive = false,
  midiConnectedCount = 0,
  isSharedPreview = false,
  onOpenLibrary,
  onOpenSoundFonts,
  onOpenMidi,
  onOpenNotes,
  onOpenShare,
  onToggleEditorMode,
  onToggleTheme,
}: TopBarProps) {
  return (
    <header className="top-bar">
      <button
        type="button"
        className="top-title-btn"
        onClick={onOpenLibrary}
        title="打开曲库与导入/备份"
      >
        <Library size={18} className="top-brand-icon" />
        <span className="top-title-text">{title}</span>
        {isSharedPreview && <span className="top-preview-tag">链接预览</span>}
      </button>

      <div className="top-actions">
        <button
          type="button"
          className={`top-icon-btn ${hasCustomSoundFont ? 'has-dot' : ''}`}
          onClick={onOpenSoundFonts}
          title={`钢琴音色：${activeSoundFontName}（点击下载/切换或导入本地 .sf2/.sf3）`}
          aria-label="钢琴音色与音源管理"
        >
          <AudioWaveform size={17} />
        </button>

        <button
          type="button"
          className={`top-icon-btn ${midiActive ? 'has-dot is-midi-live' : midiConnectedCount > 0 ? 'has-dot' : ''}`}
          onClick={onOpenMidi}
          title={
            midiActive
              ? '电钢琴 MIDI 发声已开启（点击配置通道/踏板/预备拍）'
              : midiConnectedCount > 0
                ? `已连接 ${midiConnectedCount} 个 MIDI 设备（点击配置电钢琴发声与按键同步）`
                : '电钢琴 Web MIDI 连接与预备拍/节拍器设置'
          }
          aria-label="电钢琴与 MIDI 设置"
        >
          <Cable size={16} />
        </button>

        <button
          type="button"
          className={`top-icon-btn ${hasNotes ? 'has-dot' : ''}`}
          onClick={onOpenNotes}
          title="说明与指法笔记"
          aria-label="说明与指法笔记"
        >
          {hasNotes ? <BookOpen size={17} /> : <FileText size={17} />}
        </button>

        <button
          type="button"
          className="top-icon-btn"
          onClick={onOpenShare}
          title="分享当前曲谱链接"
          aria-label="分享当前曲谱链接"
        >
          <Share2 size={16} />
        </button>

        <button
          type="button"
          className={`mode-pill ${editorMode === 'edit' ? 'is-edit' : 'is-read'}`}
          onClick={onToggleEditorMode}
          title={editorMode === 'edit' ? '切回同步阅读模式（隐藏软键盘）' : '切到编辑模式实时改谱'}
        >
          {editorMode === 'edit' ? (
            <>
              <Eye size={14} />
              <span>完成</span>
            </>
          ) : (
            <>
              <Edit3 size={14} />
              <span>编辑</span>
            </>
          )}
        </button>

        <button
          type="button"
          className="top-icon-btn"
          onClick={onToggleTheme}
          title={theme === 'dark' ? '切回暖纸浅色模式' : '切换夜间深色模式'}
          aria-label="切换明暗主题"
        >
          {theme === 'dark' ? <Sun size={17} /> : <Moon size={17} />}
        </button>
      </div>
    </header>
  );
}
