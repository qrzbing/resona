import { useRef, useState } from 'react';
import {
  Check,
  Database,
  Download,
  FileCode2,
  FilePlus2,
  FileText,
  FolderOpen,
  Link2,
  RotateCcw,
  Share2,
  Star,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { BackupPayload, ScoreRecord } from '../types';
import {
  exportAsAtex,
  exportAsMarkdown,
  parseImportedContent,
  sanitizeFileName,
  triggerFileDownload,
  type ParsedImportCandidate,
} from '../engine/markdownCodec';
import { extractShareToken } from '../engine/shareLink';
import { validateBackupPayload } from '../data/db';

interface LibraryDrawerProps {
  open: boolean;
  scores: ScoreRecord[];
  activeScoreId: string | null;
  hasPresets: boolean;
  onClose: () => void;
  onSelectScore: (id: string) => void;
  onCreateBlank: () => void;
  onToggleFavorite: (id: string) => void;
  onShareScore: (score: ScoreRecord) => void;
  onDeleteScore: (id: string) => void;
  onRestorePresets: () => void;
  onImportCandidates: (candidates: ParsedImportCandidate[]) => void;
  onOpenShareLink: (rawInput: string) => Promise<void>;
  onExportBackup: () => Promise<void>;
  onRestoreBackup: (payload: BackupPayload, mode: 'merge' | 'overwrite') => Promise<void>;
}

type DrawerTab = 'library' | 'import' | 'backup';

export function LibraryDrawer({
  open,
  scores,
  activeScoreId,
  hasPresets,
  onClose,
  onSelectScore,
  onCreateBlank,
  onToggleFavorite,
  onShareScore,
  onDeleteScore,
  onRestorePresets,
  onImportCandidates,
  onOpenShareLink,
  onExportBackup,
  onRestoreBackup,
}: LibraryDrawerProps) {
  const [tab, setTab] = useState<DrawerTab>('library');
  const [shareLinkInput, setShareLinkInput] = useState('');
  const [openingShareLink, setOpeningShareLink] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [candidates, setCandidates] = useState<ParsedImportCandidate[] | null>(null);
  const [selectedIdx, setSelectedIdx] = useState<Set<number>>(new Set());
  const [pendingBackup, setPendingBackup] = useState<BackupPayload | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const scoreFileInputRef = useRef<HTMLInputElement | null>(null);
  const backupFileInputRef = useRef<HTMLInputElement | null>(null);

  if (!open) return null;

  const clearFeedback = () => {
    setStatusMsg(null);
    setErrorMsg(null);
  };

  const handleParsedCandidates = (list: ParsedImportCandidate[]) => {
    if (list.length === 0) {
      setErrorMsg('没有检测到可用的 alphaTex 内容');
      return;
    }
    if (list.length === 1) {
      onImportCandidates(list);
      setPasteText('');
      setStatusMsg(`已导入「${list[0].title}」`);
      setTab('library');
      return;
    }
    // Multiple ```alphatex``` blocks -> let user pick which ones to batch-import
    setCandidates(list);
    setSelectedIdx(new Set(list.map((_, i) => i)));
  };

  const handleScoreFilePick = async (file: File) => {
    clearFeedback();
    try {
      const text = await file.text();
      if (file.name.toLowerCase().endsWith('.json')) {
        const parsed = validateBackupPayload(JSON.parse(text));
        setPendingBackup(parsed);
        setTab('backup');
        return;
      }
      const list = parseImportedContent(text, file.name);
      handleParsedCandidates(list);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '读取文件失败');
    }
  };

  const handleBackupFilePick = async (file: File) => {
    clearFeedback();
    try {
      const text = await file.text();
      const parsed = validateBackupPayload(JSON.parse(text));
      setPendingBackup(parsed);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '备份文件解析失败');
    }
  };

  const confirmMultiImport = () => {
    if (!candidates) return;
    const picked = candidates.filter((_, idx) => selectedIdx.has(idx));
    if (picked.length === 0) {
      setErrorMsg('请至少勾选 1 首曲谱');
      return;
    }
    onImportCandidates(picked);
    setCandidates(null);
    setPasteText('');
    setStatusMsg(`已批量导入 ${picked.length} 首曲谱`);
    setTab('library');
  };

  const handleExportAtex = (score: ScoreRecord) => {
    triggerFileDownload(
      exportAsAtex(score),
      `${sanitizeFileName(score.title)}.atex`,
      'text/plain;charset=utf-8',
    );
    setStatusMsg(`已导出纯 alphaTex：${sanitizeFileName(score.title)}.atex`);
  };

  const handleExportMd = (score: ScoreRecord) => {
    triggerFileDownload(
      exportAsMarkdown(score),
      `${sanitizeFileName(score.title)}.md`,
      'text/markdown;charset=utf-8',
    );
    setStatusMsg(`已导出 Markdown：${sanitizeFileName(score.title)}.md`);
  };

  const handleOpenPastedShareLink = async (raw: string) => {
    clearFeedback();
    setOpeningShareLink(true);
    try {
      await onOpenShareLink(raw);
      setShareLinkInput('');
      setPasteText('');
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '解析分享链接失败');
    } finally {
      setOpeningShareLink(false);
    }
  };

  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <aside className="drawer-sheet side-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="drawer-head">
          <div>
            <h2 className="drawer-title">曲库与备份</h2>
            <p className="drawer-sub">本地 IndexedDB 离线存储 · 共 {scores.length} 首</p>
          </div>
          <button type="button" className="icon-btn-sm" onClick={onClose} aria-label="关闭抽屉">
            <X size={18} />
          </button>
        </div>

        {/* Tab switcher */}
        <div className="drawer-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'library'}
            className={`drawer-tab ${tab === 'library' ? 'is-active' : ''}`}
            onClick={() => {
              clearFeedback();
              setTab('library');
            }}
          >
            <FolderOpen size={14} />
            <span>曲库</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'import'}
            className={`drawer-tab ${tab === 'import' ? 'is-active' : ''}`}
            onClick={() => {
              clearFeedback();
              setTab('import');
            }}
          >
            <Upload size={14} />
            <span>导入</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'backup'}
            className={`drawer-tab ${tab === 'backup' ? 'is-active' : ''}`}
            onClick={() => {
              clearFeedback();
              setTab('backup');
            }}
          >
            <Database size={14} />
            <span>整库备份</span>
          </button>
        </div>

        {statusMsg && <div className="drawer-alert ok">{statusMsg}</div>}
        {errorMsg && <div className="drawer-alert err">{errorMsg}</div>}

        <div className="drawer-body">
          {/* TAB 1: Library */}
          {tab === 'library' && (
            <div className="library-list-wrap">
              <div className="library-actions-row">
                <button
                  type="button"
                  className="primary-btn-sm"
                  onClick={() => {
                    onCreateBlank();
                    onClose();
                  }}
                >
                  <FilePlus2 size={14} />
                  <span>新建空白谱</span>
                </button>
                {hasPresets && (
                  <button
                    type="button"
                    className="ghost-btn-sm"
                    onClick={() => {
                      clearFeedback();
                      onRestorePresets();
                      setStatusMsg('已恢复/更新内置示例曲谱');
                    }}
                  >
                    <RotateCcw size={14} />
                    <span>恢复内置示例</span>
                  </button>
                )}
              </div>

              {scores.length === 0 && (
                <div className="info-card">
                  <p>当前曲库为空，可点击上方「新建空白谱」，或切到「导入」页导入 `.atex` / `.md` 曲谱。</p>
                </div>
              )}

              <ul className="score-list">
                {scores.map((s) => {
                  const isActive = s.id === activeScoreId;
                  return (
                    <li key={s.id} className={`score-card ${isActive ? 'is-active' : ''}`}>
                      <button
                        type="button"
                        className="score-card-main"
                        onClick={() => {
                          onSelectScore(s.id);
                          onClose();
                        }}
                      >
                        <div className="score-card-title-row">
                          <span className="score-card-title">{s.title}</span>
                          {s.isPreset && <span className="tag-pill">内置</span>}
                        </div>
                        <span className="score-card-meta">
                          {s.notesMarkdown.trim() ? '含笔记 · ' : ''}
                          {s.alphaTex.split('\n').length} 行 alphaTex
                        </span>
                      </button>

                      <div className="score-card-tools">
                        <button
                          type="button"
                          className={`card-tool-btn ${s.favorite ? 'is-fav' : ''}`}
                          onClick={() => onToggleFavorite(s.id)}
                          title="收藏置顶"
                          aria-label="收藏置顶"
                        >
                          <Star size={14} />
                        </button>
                        <button
                          type="button"
                          className="card-tool-btn is-share"
                          onClick={() => onShareScore(s)}
                          title="生成压缩分享链接（纯前端 #hash）"
                          aria-label={`分享「${s.title}」`}
                        >
                          <Share2 size={14} />
                          <span>分享</span>
                        </button>
                        <button
                          type="button"
                          className="card-tool-btn"
                          onClick={() => handleExportAtex(s)}
                          title="导出为 .atex（Obsidian Tab Flow 原生纯曲谱文件，可跨笔记嵌入）"
                        >
                          <FileCode2 size={14} />
                          <span>.atex</span>
                        </button>
                        <button
                          type="button"
                          className="card-tool-btn"
                          onClick={() => handleExportMd(s)}
                          title="导出为 .md（含说明笔记 + alphatex 代码块）"
                        >
                          <FileText size={14} />
                          <span>.md</span>
                        </button>
                        {scores.length > 1 && (
                          <button
                            type="button"
                            className="card-tool-btn danger"
                            onClick={() => {
                              if (window.confirm(`确定删除「${s.title}」吗？`)) {
                                onDeleteScore(s.id);
                              }
                            }}
                            title="删除曲谱"
                            aria-label="删除曲谱"
                          >
                            <Trash2 size={14} />
                          </button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {/* TAB 2: Import (Share Link / .atex / .alphatex / .md / .txt / Paste) */}
          {tab === 'import' && (
            <div className="import-panel">
              <div className="share-link-import-box">
                <label className="field-label" htmlFor="share-link-import-input">
                  从分享链接读谱：
                </label>
                <div className="share-link-import-row">
                  <input
                    id="share-link-import-input"
                    type="text"
                    className="share-link-input"
                    value={shareLinkInput}
                    onChange={(e) => setShareLinkInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && shareLinkInput.trim() && !openingShareLink) {
                        e.preventDefault();
                        void handleOpenPastedShareLink(shareLinkInput);
                      }
                    }}
                    placeholder="粘贴分享网址（#s=... / #p=...）或 Markdown 链接"
                  />
                  <button
                    type="button"
                    className="primary-btn-sm"
                    disabled={!shareLinkInput.trim() || openingShareLink}
                    onClick={() => void handleOpenPastedShareLink(shareLinkInput)}
                  >
                    <Link2 size={14} />
                    <span>{openingShareLink ? '解析中…' : '打开'}</span>
                  </button>
                </div>
              </div>

              <div className="info-card">
                <p>
                  支持导入纯 alphaTex（<strong>.atex</strong> / <strong>.alphatex</strong> /{' '}
                  <strong>.txt</strong>）以及 Obsidian Markdown（<strong>.md</strong>，自动提取{' '}
                  <code>```alphatex</code> 代码块并保留正文指法笔记）。
                </p>
                <p className="info-tip">
                  Obsidian 共享推荐：导出为 <code>.atex</code> 后放进库里，可在多篇笔记中用{' '}
                  <code>![[曲名.atex]]</code> 直接复用（Tab Flow 原生支持）。
                </p>
              </div>

              <input
                ref={scoreFileInputRef}
                type="file"
                accept=".atex,.alphatex,.md,.markdown,.txt,.json,text/plain,text/markdown,application/json"
                hidden
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handleScoreFilePick(f);
                  e.target.value = '';
                }}
              />

              <button
                type="button"
                className="primary-btn-full"
                onClick={() => scoreFileInputRef.current?.click()}
              >
                <Upload size={16} />
                <span>选择本地文件（.atex / .alphatex / .md / .txt）</span>
              </button>

              {candidates && (
                <div className="multi-import-box">
                  <h4>检测到 {candidates.length} 个 alphaTex 代码块，请勾选导入：</h4>
                  <ul className="candidate-list">
                    {candidates.map((c, idx) => {
                      const checked = selectedIdx.has(idx);
                      return (
                        <li key={idx}>
                          <label className="candidate-row">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => {
                                const next = new Set(selectedIdx);
                                if (checked) next.delete(idx);
                                else next.add(idx);
                                setSelectedIdx(next);
                              }}
                            />
                            <span>{c.title}</span>
                          </label>
                        </li>
                      );
                    })}
                  </ul>
                  <div className="library-actions-row">
                    <button type="button" className="primary-btn-sm" onClick={confirmMultiImport}>
                      <Check size={14} />
                      <span>批量导入已选（{selectedIdx.size}）</span>
                    </button>
                    <button
                      type="button"
                      className="ghost-btn-sm"
                      onClick={() => setCandidates(null)}
                    >
                      取消
                    </button>
                  </div>
                </div>
              )}

              <div className="paste-section">
                <label className="field-label" htmlFor="paste-import-area">
                  或直接粘贴 alphaTex / Markdown / 分享链接：
                </label>
                <textarea
                  id="paste-import-area"
                  className="notes-textarea"
                  rows={6}
                  value={pasteText}
                  onChange={(e) => setPasteText(e.target.value)}
                  placeholder="粘贴纯 alphaTex 代码、含 ```alphatex 围栏的 Markdown 笔记，或 PianoBoard 分享链接..."
                />
                <button
                  type="button"
                  className="primary-btn-sm"
                  disabled={!pasteText.trim() || openingShareLink}
                  onClick={() => {
                    clearFeedback();
                    if (extractShareToken(pasteText)) {
                      void handleOpenPastedShareLink(pasteText);
                      return;
                    }
                    handleParsedCandidates(parseImportedContent(pasteText));
                  }}
                >
                  解析并导入粘贴内容
                </button>
              </div>
            </div>
          )}

          {/* TAB 3: Full JSON Backup & Restore */}
          {tab === 'backup' && (
            <div className="backup-panel">
              <div className="info-card">
                <p>
                  PWA 数据保存在本机浏览器 IndexedDB 中。定期导出单个 <code>.json</code>{' '}
                  快照存到手机本地文件 / iCloud / 网盘，换手机或清理浏览器缓存后可一键无损恢复。
                </p>
              </div>

              <button
                type="button"
                className="primary-btn-full"
                onClick={async () => {
                  clearFeedback();
                  await onExportBackup();
                  setStatusMsg(`已导出整库备份（共 ${scores.length} 首曲谱）`);
                }}
              >
                <Download size={16} />
                <span>导出整库快照（.json · 共 {scores.length} 首）</span>
              </button>

              <input
                ref={backupFileInputRef}
                type="file"
                accept=".json,application/json"
                hidden
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handleBackupFilePick(f);
                  e.target.value = '';
                }}
              />

              <button
                type="button"
                className="ghost-btn-full"
                onClick={() => backupFileInputRef.current?.click()}
              >
                <Upload size={16} />
                <span>选择备份文件恢复（.json）</span>
              </button>

              {pendingBackup && (
                <div className="restore-preview">
                  <h4>备份校验通过</h4>
                  <p>
                    导出时间：{new Date(pendingBackup.exportedAt).toLocaleString()} · 包含{' '}
                    <strong>{pendingBackup.scores.length}</strong> 首曲谱
                  </p>
                  <div className="library-actions-row">
                    <button
                      type="button"
                      className="primary-btn-sm"
                      onClick={async () => {
                        clearFeedback();
                        await onRestoreBackup(pendingBackup, 'merge');
                        setPendingBackup(null);
                        setStatusMsg('已完成合并恢复（保留较新版本）');
                        setTab('library');
                      }}
                    >
                      合并恢复（推荐）
                    </button>
                    <button
                      type="button"
                      className="danger-btn-sm"
                      onClick={async () => {
                        if (window.confirm('覆盖恢复会清空当前未备份的曲谱，确定继续吗？')) {
                          clearFeedback();
                          await onRestoreBackup(pendingBackup, 'overwrite');
                          setPendingBackup(null);
                          setStatusMsg('已覆盖恢复整个曲库');
                          setTab('library');
                        }
                      }}
                    >
                      覆盖整库
                    </button>
                    <button
                      type="button"
                      className="ghost-btn-sm"
                      onClick={() => setPendingBackup(null)}
                    >
                      取消
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
