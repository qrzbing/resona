import { useRef, useState } from 'react';
import {
  Check,
  Download,
  ExternalLink,
  HardDrive,
  Loader2,
  Trash2,
  Upload,
  Volume2,
  X,
} from 'lucide-react';
import type { SoundFontCatalogItem, SoundFontMeta } from '../types';
import {
  BUILTIN_SOUNDFONT,
  BUILTIN_SOUNDFONT_ID,
  SOUNDFONT_CATALOG,
  formatByteSize,
} from '../data/soundfontCatalog';

export interface ActiveDownloadState {
  id: string;
  loaded: number;
  total: number;
}

interface SoundFontDrawerProps {
  open: boolean;
  activeSoundFontId: string;
  switchingId: string | null;
  playerReady: boolean;
  scoreRequiresGm?: boolean;
  activeSoundFontSupportsGm?: boolean;
  nonPianoSummary?: string;
  cachedMetas: SoundFontMeta[];
  activeDownload: ActiveDownloadState | null;
  statusMsg: string | null;
  errorMsg: string | null;
  onClose: () => void;
  onClearFeedback: () => void;
  onSelectSoundFont: (id: string) => void;
  onDownloadCatalog: (item: SoundFontCatalogItem) => void;
  onCancelDownload: () => void;
  onImportLocalFile: (file: File) => void;
  onDeleteCached: (id: string) => void;
  onAudition: () => void;
}

export function SoundFontDrawer({
  open,
  activeSoundFontId,
  switchingId,
  playerReady,
  scoreRequiresGm = false,
  activeSoundFontSupportsGm = true,
  nonPianoSummary = '',
  cachedMetas,
  activeDownload,
  statusMsg,
  errorMsg,
  onClose,
  onClearFeedback,
  onSelectSoundFont,
  onDownloadCatalog,
  onCancelDownload,
  onImportLocalFile,
  onDeleteCached,
  onAudition,
}: SoundFontDrawerProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [importingFile, setImportingFile] = useState(false);

  if (!open) return null;

  const cachedById = new Map(cachedMetas.map((m) => [m.id, m]));
  const customMetas = cachedMetas.filter((m) => m.source === 'custom');
  const totalCachedBytes = cachedMetas.reduce((sum, m) => sum + m.sizeBytes, 0);

  const activeName = (() => {
    if (activeSoundFontId === BUILTIN_SOUNDFONT_ID) return BUILTIN_SOUNDFONT.shortName;
    const cached = cachedById.get(activeSoundFontId);
    if (cached) return cached.name;
    const cat = SOUNDFONT_CATALOG.find((c) => c.id === activeSoundFontId);
    return cat?.shortName ?? BUILTIN_SOUNDFONT.shortName;
  })();

  const isBusy = Boolean(switchingId) || importingFile;

  const handleFileChange = async (file: File | undefined) => {
    if (!file) return;
    onClearFeedback();
    setImportingFile(true);
    try {
      await Promise.resolve(onImportLocalFile(file));
    } finally {
      setImportingFile(false);
    }
  };

  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <aside className="drawer-sheet side-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="drawer-head">
          <div>
            <h2 className="drawer-title">乐器音色与音源</h2>
            <p className="drawer-sub">
              当前：{activeName}
              {totalCachedBytes > 0 ? ` · 本地已缓存 ${formatByteSize(totalCachedBytes)}` : ' · 未缓存外置音源'}
            </p>
          </div>
          <button type="button" className="icon-btn-sm" onClick={onClose} aria-label="关闭音源面板">
            <X size={18} />
          </button>
        </div>

        <div className="sf-toolbar">
          <button
            type="button"
            className="ghost-btn-sm"
            disabled={!playerReady || isBusy}
            onClick={onAudition}
            title="播放一段钢琴琶音试听当前音色"
          >
            <Volume2 size={14} />
            <span>试听当前音色</span>
          </button>

          <input
            ref={fileInputRef}
            type="file"
            accept=".sf2,.sf3"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              void handleFileChange(file);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            className="primary-btn-sm"
            disabled={isBusy}
            onClick={() => fileInputRef.current?.click()}
            title="从本地导入自己下载的 .sf2 或 .sf3 钢琴音源"
          >
            {importingFile ? <Loader2 size={14} className="sf-spin" /> : <Upload size={14} />}
            <span>导入本地 .sf2/.sf3</span>
          </button>
        </div>

        {scoreRequiresGm && !activeSoundFontSupportsGm && (
          <div className="drawer-alert warn">
            当前曲谱包含 {nonPianoSummary || '非钢琴乐器'}，而正在使用的「{activeName}」为纯钢琴音源，非钢琴声部会静音。请切换下方带「全乐器 GM」标识的音源（或切回内置 SONiVOX）。
          </div>
        )}
        {statusMsg && <div className="drawer-alert ok">{statusMsg}</div>}
        {errorMsg && <div className="drawer-alert err">{errorMsg}</div>}

        <div className="drawer-body sf-drawer-body">
          {/* Section 1: Built-in + Local Custom SoundFonts */}
          <section className="sf-section">
            <h3 className="sf-section-title">内置与本地导入</h3>
            <ul className="score-list">
              {/* Built-in default */}
              {(() => {
                const isActive = activeSoundFontId === BUILTIN_SOUNDFONT_ID;
                const isSwitching = switchingId === BUILTIN_SOUNDFONT_ID;
                return (
                  <li className={`score-card sf-card ${isActive ? 'is-active' : ''}`}>
                    <div className="sf-card-top">
                      <div className="score-card-title-row">
                        <span className="score-card-title">{BUILTIN_SOUNDFONT.name}</span>
                        <span className="tag-pill sf-tag-gm">全乐器 GM</span>
                        <span className="tag-pill">内置</span>
                        <span className="tag-pill">{formatByteSize(BUILTIN_SOUNDFONT.sizeBytes)}</span>
                      </div>
                      <p className="sf-card-desc">{BUILTIN_SOUNDFONT.description}</p>
                    </div>
                    <div className="score-card-tools">
                      {isActive ? (
                        <span className="sf-active-badge">
                          <Check size={13} />
                          <span>使用中</span>
                        </span>
                      ) : (
                        <button
                          type="button"
                          className="card-tool-btn sf-use-btn"
                          disabled={isBusy}
                          onClick={() => onSelectSoundFont(BUILTIN_SOUNDFONT_ID)}
                        >
                          {isSwitching ? <Loader2 size={13} className="sf-spin" /> : null}
                          <span>{isSwitching ? '切换中…' : '切换使用'}</span>
                        </button>
                      )}
                    </div>
                  </li>
                );
              })()}

              {/* Locally imported custom SF2/SF3 */}
              {customMetas.map((meta) => {
                const isActive = activeSoundFontId === meta.id;
                const isSwitching = switchingId === meta.id;
                return (
                  <li key={meta.id} className={`score-card sf-card ${isActive ? 'is-active' : ''}`}>
                    <div className="sf-card-top">
                      <div className="score-card-title-row">
                        <span className="score-card-title">{meta.name}</span>
                        {typeof meta.presetCount === 'number' && (
                          <span
                            className={`tag-pill ${
                              meta.presetCount >= 16 || meta.hasPercussion
                                ? 'sf-tag-gm'
                                : 'sf-tag-piano'
                            }`}
                          >
                            {meta.presetCount >= 16 || meta.hasPercussion ? '全乐器 GM' : '纯钢琴'}
                          </span>
                        )}
                        <span className="tag-pill">本地导入</span>
                        <span className="tag-pill">.{meta.format}</span>
                        <span className="tag-pill">{formatByteSize(meta.sizeBytes)}</span>
                      </div>
                      <span className="score-card-meta">
                        {meta.fileName}
                        {meta.presetName ? ` · 预设: ${meta.presetName}` : ''}
                      </span>
                    </div>
                    <div className="score-card-tools">
                      {isActive ? (
                        <span className="sf-active-badge">
                          <Check size={13} />
                          <span>使用中</span>
                        </span>
                      ) : (
                        <button
                          type="button"
                          className="card-tool-btn sf-use-btn"
                          disabled={isBusy}
                          onClick={() => onSelectSoundFont(meta.id)}
                        >
                          {isSwitching ? <Loader2 size={13} className="sf-spin" /> : null}
                          <span>{isSwitching ? '加载中…' : '切换使用'}</span>
                        </button>
                      )}
                      <button
                        type="button"
                        className="card-tool-btn danger"
                        disabled={isBusy}
                        onClick={() => {
                          if (window.confirm(`确定删除本地缓存的「${meta.name}」吗？`)) {
                            onDeleteCached(meta.id);
                          }
                        }}
                        title="删除本地缓存释放空间"
                      >
                        <Trash2 size={13} />
                        <span>删除</span>
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>

          {/* Section 2: Curated Open-Source Piano Catalog (On-Demand Download) */}
          <section className="sf-section">
            <div className="sf-section-head">
              <h3 className="sf-section-title">开源音源目录（按需下载）</h3>
              <span className="sf-section-hint">不随应用打包 · 仅存本机浏览器</span>
            </div>

            <ul className="score-list">
              {SOUNDFONT_CATALOG.map((item) => {
                const cached = cachedById.get(item.id);
                const isActive = activeSoundFontId === item.id;
                const isSwitching = switchingId === item.id;
                const isDownloading = activeDownload?.id === item.id;
                const pct =
                  isDownloading && activeDownload.total > 0
                    ? Math.min(100, Math.round((activeDownload.loaded / activeDownload.total) * 100))
                    : 0;

                return (
                  <li key={item.id} className={`score-card sf-card ${isActive ? 'is-active' : ''}`}>
                    <div className="sf-card-top">
                      <div className="score-card-title-row">
                        <span className="score-card-title">{item.name}</span>
                        {item.isFullGm ? (
                          <span className="tag-pill sf-tag-gm">全乐器 GM</span>
                        ) : (
                          <span className="tag-pill sf-tag-piano">纯钢琴</span>
                        )}
                        {item.recommended && <span className="tag-pill sf-tag-rec">推荐</span>}
                        <span className="tag-pill">.{item.format}</span>
                        <span className="tag-pill">{formatByteSize(item.sizeBytes)}</span>
                      </div>
                      <p className="sf-card-desc">{item.description}</p>
                      <span className="score-card-meta">
                        {item.style} · {item.license} · {item.sourceLabel}
                        {cached ? ' · 已缓存在本机' : ''}
                      </span>
                    </div>

                    {isDownloading && (
                      <div className="sf-progress-wrap">
                        <div className="sf-progress-track">
                          <div className="sf-progress-fill" style={{ width: `${pct}%` }} />
                        </div>
                        <div className="sf-progress-meta">
                          <span>
                            下载中 {formatByteSize(activeDownload.loaded)} /{' '}
                            {formatByteSize(activeDownload.total)} ({pct}%)
                          </span>
                          <button
                            type="button"
                            className="sf-cancel-link"
                            onClick={onCancelDownload}
                          >
                            取消
                          </button>
                        </div>
                      </div>
                    )}

                    <div className="score-card-tools">
                      {isActive ? (
                        <span className="sf-active-badge">
                          <Check size={13} />
                          <span>使用中</span>
                        </span>
                      ) : cached ? (
                        <button
                          type="button"
                          className="card-tool-btn sf-use-btn"
                          disabled={isBusy || Boolean(activeDownload)}
                          onClick={() => onSelectSoundFont(item.id)}
                        >
                          {isSwitching ? (
                            <Loader2 size={13} className="sf-spin" />
                          ) : (
                            <HardDrive size={13} />
                          )}
                          <span>{isSwitching ? '加载中…' : '切换使用'}</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="card-tool-btn sf-download-btn"
                          disabled={isBusy || Boolean(activeDownload)}
                          onClick={() => onDownloadCatalog(item)}
                        >
                          {isDownloading ? (
                            <Loader2 size={13} className="sf-spin" />
                          ) : (
                            <Download size={13} />
                          )}
                          <span>{isDownloading ? '下载中…' : '下载并启用'}</span>
                        </button>
                      )}

                      <a
                        href={item.downloadUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="card-tool-btn sf-ext-link"
                        title={`打开镜像链接手动下载 ${item.fileName}`}
                      >
                        <ExternalLink size={12} />
                        <span>镜像原链</span>
                      </a>

                      {cached && (
                        <button
                          type="button"
                          className="card-tool-btn danger"
                          disabled={isBusy || isDownloading}
                          onClick={() => {
                            if (window.confirm(`确定删除本地缓存的「${item.name}」释放空间吗？`)) {
                              onDeleteCached(item.id);
                            }
                          }}
                          title="删除本地缓存释放空间"
                        >
                          <Trash2 size={13} />
                          <span>删缓存</span>
                        </button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>

          <div className="info-card">
            <p>
              <strong>说明：</strong>下载或导入的 <code>.sf2</code> / <code>.sf3</code>{' '}
              仅缓存在当前浏览器的本地 IndexedDB，不随曲谱备份导出，也不会上传服务器。
            </p>
            <p className="info-tip">
              已内置立体声采样与 MuseScore / FluidSynth 音色兼容适配；手机端建议优先选 50 MB 以内的{' '}
              <code>.sf3</code> 或纯钢琴 <code>.sf2</code>，避免大体积全乐器包占用过高内存。
            </p>
          </div>
        </div>
      </aside>
    </div>
  );
}
