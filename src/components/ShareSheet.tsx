import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Copy,
  FileCode2,
  Link2,
  Loader2,
  Share2,
  Sparkles,
  X,
} from 'lucide-react';
import type { ScoreRecord } from '../types';
import {
  SHARE_CHAT_LIMIT,
  SHARE_SHORT_THRESHOLD,
  copyTextToClipboard,
  encodeScoreShareLink,
  findMatchingPreset,
  formatMarkdownShareLink,
  type EncodedShareLink,
} from '../engine/shareLink';
import { exportAsAtex, sanitizeFileName, triggerFileDownload } from '../engine/markdownCodec';

interface ShareSheetProps {
  score: ScoreRecord | null;
  onClose: () => void;
}

function formatByteSizeShort(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

export function ShareSheet({ score, onClose }: ShareSheetProps) {
  const [includeNotes, setIncludeNotes] = useState(true);
  const [preferPreset, setPreferPreset] = useState(true);
  const [encoded, setEncoded] = useState<EncodedShareLink | null>(null);
  const [encoding, setEncoding] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedKind, setCopiedKind] = useState<'url' | 'md' | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const previewRef = useRef<HTMLTextAreaElement | null>(null);

  const hasNotes = Boolean(score?.notesMarkdown?.trim());
  const notesCharCount = score?.notesMarkdown?.trim().length ?? 0;

  const matchesPreset = useMemo(() => {
    if (!score) return false;
    return findMatchingPreset(score, includeNotes) !== null;
  }, [score, includeNotes]);

  const canNativeShare =
    typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  // Reset toggles when opening a new score
  useEffect(() => {
    if (!score) return;
    setIncludeNotes(true);
    setPreferPreset(true);
    setCopiedKind(null);
    setErrorMsg(null);
  }, [score?.id, score?.updatedAt]);

  // Encode share URL asynchronously whenever score or options change
  useEffect(() => {
    if (!score) {
      setEncoded(null);
      return;
    }
    let cancelled = false;
    setEncoding(true);
    setErrorMsg(null);
    void encodeScoreShareLink(score, {
      includeNotes,
      preferPresetShortLink: preferPreset,
    })
      .then((res) => {
        if (cancelled) return;
        setEncoded(res);
        setEncoding(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setEncoded(null);
        setEncoding(false);
        setErrorMsg(err instanceof Error ? err.message : '生成分享链接失败');
      });
    return () => {
      cancelled = true;
    };
  }, [score, includeNotes, preferPreset]);

  // Close on Escape
  useEffect(() => {
    if (!score) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [score, onClose]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  if (!score) return null;

  const markCopied = (kind: 'url' | 'md') => {
    setCopiedKind(kind);
    if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => setCopiedKind(null), 2000);
  };

  const handleCopyUrl = async () => {
    if (!encoded) return;
    const ok = await copyTextToClipboard(encoded.url);
    if (ok) {
      setErrorMsg(null);
      markCopied('url');
    } else {
      previewRef.current?.focus();
      previewRef.current?.select();
      if (previewRef.current) previewRef.current.scrollTop = 0;
      setErrorMsg('自动复制受限，已全选链接，请手动复制');
    }
  };

  const handleCopyMarkdown = async () => {
    if (!encoded) return;
    const md = formatMarkdownShareLink(score.title, encoded.url);
    const ok = await copyTextToClipboard(md);
    if (ok) {
      setErrorMsg(null);
      markCopied('md');
    } else {
      setErrorMsg('自动复制受限，请手动复制上方链接');
    }
  };

  const handleNativeShare = async () => {
    if (!encoded || !canNativeShare) return;
    try {
      await navigator.share({
        title: `${score.title} · PianoBoard`,
        text: `PianoBoard 钢琴曲谱：${score.title}`,
        url: encoded.url,
      });
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
      // Fallback to copy if Web Share rejects long URLs on some mobile OSes
      await handleCopyUrl();
    }
  };

  const handleExportAtex = () => {
    triggerFileDownload(
      exportAsAtex(score),
      `${sanitizeFileName(score.title)}.atex`,
      'text/plain;charset=utf-8',
    );
  };

  const savedPercent =
    encoded && encoded.rawBytes > 0 && encoded.mode === 'deflate'
      ? Math.max(0, Math.round((1 - encoded.charCount / encoded.rawBytes) * 100))
      : null;

  const lengthTier: 'short' | 'medium' | 'long' = !encoded
    ? 'short'
    : encoded.charCount <= SHARE_SHORT_THRESHOLD
      ? 'short'
      : encoded.charCount <= SHARE_CHAT_LIMIT
        ? 'medium'
        : 'long';

  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <section
        className="drawer-sheet bottom-sheet share-sheet"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="分享曲谱链接"
      >
        <div className="drawer-head">
          <div className="share-head-title-wrap">
            <h2 className="drawer-title">分享曲谱链接</h2>
            <p className="drawer-sub">
              {score.title} · 纯前端压缩至网址 #hash，无需服务器、永久有效
            </p>
          </div>
          <button type="button" className="icon-btn-sm" onClick={onClose} aria-label="关闭分享窗口">
            <X size={18} />
          </button>
        </div>

        <div className="drawer-body share-body">
          {(hasNotes || matchesPreset) && (
            <div className="share-options">
              {hasNotes && (
                <label className="share-checkbox-row">
                  <input
                    type="checkbox"
                    checked={includeNotes}
                    onChange={(e) => setIncludeNotes(e.target.checked)}
                  />
                  <span>附带说明与指法笔记（{notesCharCount} 字）</span>
                </label>
              )}
              {matchesPreset && (
                <label className="share-checkbox-row">
                  <input
                    type="checkbox"
                    checked={preferPreset}
                    onChange={(e) => setPreferPreset(e.target.checked)}
                  />
                  <span>使用内置曲超短链（取消勾选则打包完整曲谱文本）</span>
                </label>
              )}
            </div>
          )}

          {errorMsg && <div className="drawer-alert err share-inline-alert">{errorMsg}</div>}

          <div className="share-stats-row">
            {encoding ? (
              <span className="share-stat-text">
                <Loader2 size={13} className="sf-spin" />
                正在压缩曲谱生成链接…
              </span>
            ) : encoded ? (
              <>
                <span className={`share-mode-badge is-${encoded.mode}`}>
                  {encoded.mode === 'preset' ? (
                    <>
                      <Sparkles size={11} />
                      <span>内置曲短链</span>
                    </>
                  ) : encoded.mode === 'deflate' ? (
                    <>
                      <Link2 size={11} />
                      <span>deflate-raw 压缩</span>
                    </>
                  ) : (
                    <>
                      <Link2 size={11} />
                      <span>纯文本编码</span>
                    </>
                  )}
                </span>
                <span className="share-stat-text">
                  {encoded.mode === 'preset' ? (
                    <>
                      链接共 <strong>{encoded.charCount}</strong> 字符（原谱{' '}
                      {formatByteSizeShort(encoded.rawBytes)}）
                    </>
                  ) : (
                    <>
                      原文本 {formatByteSizeShort(encoded.rawBytes)} → 链接{' '}
                      <strong>{encoded.charCount.toLocaleString()}</strong> 字符
                      {savedPercent !== null && savedPercent > 0 ? `（缩减 ${savedPercent}%）` : ''}
                    </>
                  )}
                </span>
              </>
            ) : null}
          </div>

          <textarea
            ref={previewRef}
            className="share-url-preview"
            readOnly
            rows={3}
            value={encoded?.url ?? ''}
            aria-label="曲谱分享链接"
            onFocus={(e) => e.currentTarget.select()}
            onClick={(e) => e.currentTarget.select()}
          />

          {encoded && (
            <div className={`share-tip-box is-${lengthTier}`}>
              {lengthTier === 'short' && (
                <p>长度紧凑，微信、Telegram、短信、Markdown 与浏览器均可直接发送打开。</p>
              )}
              {lengthTier === 'medium' && (
                <p>长度适中，主流聊天软件、Markdown 笔记与浏览器均可直接打开。</p>
              )}
              {lengthTier === 'long' && (
                <p>
                  较长曲谱（超过 Telegram 单条 4,096 字符上限，聊天窗口裸发较刷屏）；推荐点击下方
                  <strong>「复制 Markdown」</strong>贴进笔记，或{' '}
                  <button type="button" className="share-inline-link" onClick={handleExportAtex}>
                    <FileCode2 size={12} />
                    <span>导出 .atex 文件</span>
                  </button>
                  发送。
                </p>
              )}
            </div>
          )}

          <div className="share-actions">
            <button
              type="button"
              className="primary-btn-sm share-btn-main"
              disabled={!encoded || encoding}
              onClick={() => void handleCopyUrl()}
            >
              {copiedKind === 'url' ? <Check size={15} /> : <Copy size={15} />}
              <span>{copiedKind === 'url' ? '已复制链接' : '复制分享链接'}</span>
            </button>

            <button
              type="button"
              className="ghost-btn-sm"
              disabled={!encoded || encoding}
              onClick={() => void handleCopyMarkdown()}
              title="复制为 [曲名](链接) 格式，适合粘贴到 Obsidian / 飞书 / 文档"
            >
              {copiedKind === 'md' ? <Check size={15} /> : <Link2 size={15} />}
              <span>{copiedKind === 'md' ? '已复制 Markdown' : '复制 Markdown'}</span>
            </button>

            {canNativeShare && (
              <button
                type="button"
                className="ghost-btn-sm"
                disabled={!encoded || encoding}
                onClick={() => void handleNativeShare()}
              >
                <Share2 size={15} />
                <span>系统分享</span>
              </button>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
