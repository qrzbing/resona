import { BookOpen, Edit3, Eye, FileText, Library, Moon, Sun } from 'lucide-react';
import type { EditorMode, ThemeMode } from '../types';

interface TopBarProps {
  title: string;
  editorMode: EditorMode;
  theme: ThemeMode;
  hasNotes: boolean;
  onOpenLibrary: () => void;
  onOpenNotes: () => void;
  onToggleEditorMode: () => void;
  onToggleTheme: () => void;
}

export function TopBar({
  title,
  editorMode,
  theme,
  hasNotes,
  onOpenLibrary,
  onOpenNotes,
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
      </button>

      <div className="top-actions">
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
