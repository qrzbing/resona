import { useState } from 'react';
import { Edit3, Eye, X } from 'lucide-react';

interface NotesDrawerProps {
  open: boolean;
  scoreTitle: string;
  notesMarkdown: string;
  onClose: () => void;
  onSaveNotes: (nextNotes: string) => void;
}

export function NotesDrawer({
  open,
  scoreTitle,
  notesMarkdown,
  onClose,
  onSaveNotes,
}: NotesDrawerProps) {
  const [editing, setEditing] = useState(false);

  if (!open) return null;

  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <div className="drawer-sheet bottom-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="drawer-head">
          <div>
            <h2 className="drawer-title">说明与指法笔记</h2>
            <p className="drawer-sub">{scoreTitle} · 导出 .md 时会无损拼回正文</p>
          </div>
          <div className="drawer-head-actions">
            <button
              type="button"
              className="mini-pill"
              onClick={() => setEditing((v) => !v)}
            >
              {editing ? (
                <>
                  <Eye size={13} />
                  <span>预览</span>
                </>
              ) : (
                <>
                  <Edit3 size={13} />
                  <span>编辑</span>
                </>
              )}
            </button>
            <button type="button" className="icon-btn-sm" onClick={onClose} aria-label="关闭">
              <X size={18} />
            </button>
          </div>
        </div>

        <div className="drawer-body">
          {editing ? (
            <textarea
              className="notes-textarea"
              value={notesMarkdown}
              onChange={(e) => onSaveNotes(e.target.value)}
              placeholder="在这里记录曲谱编配说明、指法、难点小节提醒（支持 Markdown，导出 .md 时会自动保留在 alphaTex 代码块上方）..."
              rows={10}
            />
          ) : notesMarkdown.trim() ? (
            <div className="notes-preview">
              {notesMarkdown.split('\n').map((line, i) => {
                if (line.startsWith('# ')) {
                  return <h3 key={i}>{line.slice(2)}</h3>;
                }
                if (line.startsWith('## ')) {
                  return <h4 key={i}>{line.slice(3)}</h4>;
                }
                if (line.startsWith('- ')) {
                  return (
                    <p key={i} className="notes-bullet">
                      • {line.slice(2)}
                    </p>
                  );
                }
                if (!line.trim()) {
                  return <div key={i} className="notes-gap" />;
                }
                return <p key={i}>{line}</p>;
              })}
            </div>
          ) : (
            <div className="empty-hint">
              <p>当前曲谱还没有附带文字说明或指法笔记。</p>
              <button type="button" className="primary-btn-sm" onClick={() => setEditing(true)}>
                添加笔记
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
