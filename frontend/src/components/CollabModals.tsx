import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { snapshotToBoard, useCollab } from '../context/CollabContext';
import { track } from '../lib/api';
import { NYYY_PROFILE_URL } from '../lib/nyyyAuth';
import { getShiSentenceLen } from '../lib/types';
import { buildLianjuRows } from '../lib/lianjuFormat';
import {
  DEFAULT_FONT,
  convertGregorianToChinese,
  copyCanvasToClipboard,
  downloadCanvas,
  loadExportFonts,
  loadLogo,
  renderToCanvas,
} from '../lib/exportImage';
import type { RoomDocSnapshot } from '../lib/collabTypes';
import { X, Archive, AlertCircle, Save, ExternalLink, Copy, Download, Check, Loader } from 'lucide-react';

const ARCHIVED_THEME = '素白' as const;

interface ArchivedLoadState {
  phase: 'idle' | 'fonts' | 'render' | 'error';
  loaded?: number;
  total?: number;
  message?: string;
}

function ArchivedLianjuPreviewModal({
  snapshot,
  onClose,
  onSaveBoard,
}: {
  snapshot: RoomDocSnapshot;
  onClose: () => void;
  onSaveBoard: () => void;
}) {
  const previewRef = useRef<HTMLDivElement>(null);
  const previewScrollRef = useRef<HTMLDivElement>(null);
  const renderAbortRef = useRef<AbortController | null>(null);
  const renderReqRef = useRef(0);

  const [canvasEl, setCanvasEl] = useState<HTMLCanvasElement | null>(null);
  const [loadState, setLoadState] = useState<ArchivedLoadState>({ phase: 'fonts', message: '加载字体' });
  const [copyState, setCopyState] = useState<'idle' | 'copying' | 'done' | 'error'>('idle');
  const [downloadState, setDownloadState] = useState<'idle' | 'saving' | 'done'>('idle');

  const virtualBoard = useMemo(
    () => snapshotToBoard(snapshot, { id: `archived:${snapshot.roomId}` }),
    [snapshot],
  );
  const sec = virtualBoard.sections[0];
  const lianjuRows = useMemo(
    () => buildLianjuRows(sec, snapshot.validation ?? null),
    [sec, snapshot.validation],
  );

  const render = useCallback(async () => {
    renderAbortRef.current?.abort();
    const controller = new AbortController();
    renderAbortRef.current = controller;
    const reqId = ++renderReqRef.current;
    const isCurrent = () => renderReqRef.current === reqId && !controller.signal.aborted;

    const exportTitle = (() => {
      let t = virtualBoard.title;
      if (localStorage.getItem('fangcun_title_spacing') === '1' && [...t].length === 2) {
        t = [...t].join(' ');
      }
      return t;
    })();
    const date = snapshot.createdDate ? convertGregorianToChinese(snapshot.createdDate) : '';
    const preface = snapshot.metadata.preface || '';
    const footnote = snapshot.metadata.footnote || '';
    const lianjuFontText = lianjuRows
      .map(r => r.text + (r.authorLabel ? `（${r.authorLabel}）` : ''))
      .join('');
    const allText = exportTitle + lianjuFontText + date + preface + footnote;

    setLoadState({ phase: 'fonts', message: '加载字体' });
    try {
      const [fontResult, logo] = await Promise.all([
        loadExportFonts(allText, DEFAULT_FONT, {
          signal: controller.signal,
          onProgress: (loaded, total) => {
            if (isCurrent()) setLoadState({ phase: 'fonts', loaded, total, message: '加载字体' });
          },
        }),
        loadLogo(),
      ]);
      if (!isCurrent() || fontResult.aborted) return;

      setLoadState({ phase: 'render', message: '渲染' });
      const canvas = renderToCanvas({
        title: exportTitle,
        lines: [],
        charCount: sec.charCount,
        sentenceLen: getShiSentenceLen(sec.ruleName, sec.charCount),
        genre: 'Shi',
        theme: ARCHIVED_THEME,
        fontKey: DEFAULT_FONT,
        logo,
        date,
        preface,
        footnote,
        author: '',
        sectionCount: 1,
        lianjuRows,
      });
      if (!isCurrent()) return;
      setCanvasEl(canvas);
      setLoadState({ phase: 'idle' });
    } catch (error) {
      if (!isCurrent()) return;
      if (error instanceof Error && error.name === 'AbortError') return;
      setCanvasEl(null);
      setLoadState({ phase: 'error', message: '渲染失败，请重试' });
    }
  }, [lianjuRows, sec.charCount, sec.ruleName, snapshot.createdDate, snapshot.metadata.footnote, snapshot.metadata.preface, virtualBoard.title]);

  useEffect(() => {
    void render();
    return () => {
      renderAbortRef.current?.abort();
    };
  }, [render]);

  useEffect(() => {
    const el = previewRef.current;
    if (!el) return;
    if (el.clientWidth > 0) el.style.minHeight = `${(el.clientWidth * 4) / 3}px`;
    el.innerHTML = '';
    if (!canvasEl) return;
    try {
      const img = document.createElement('img');
      img.src = canvasEl.toDataURL();
      img.style.width = '100%';
      img.style.height = 'auto';
      img.style.display = 'block';
      img.style.borderRadius = '8px';
      el.appendChild(img);
      if (previewScrollRef.current) previewScrollRef.current.scrollTop = 0;
    } catch {
      setLoadState({ phase: 'error', message: '渲染失败，请重试' });
    }
  }, [canvasEl]);

  const isLoading = loadState.phase !== 'idle' && loadState.phase !== 'error';
  const hasFontProgress = loadState.phase === 'fonts' && !!loadState.total;
  const progress = hasFontProgress
    ? Math.min(100, Math.round(((loadState.loaded ?? 0) / (loadState.total ?? 1)) * 100))
    : 40;
  const canCopyImage =
    !window.AndroidBridge?.saveImage &&
    typeof ClipboardItem !== 'undefined' &&
    typeof navigator.clipboard?.write === 'function';

  const handleCopyImage = async () => {
    if (!canvasEl || copyState === 'copying') return;
    setCopyState('copying');
    try {
      await copyCanvasToClipboard(canvasEl);
      track('copy_image', { theme: ARCHIVED_THEME, genre: 'Shi', mode: 'lianju' });
      setCopyState('done');
    } catch {
      setCopyState('error');
    }
    setTimeout(() => setCopyState('idle'), 1500);
  };

  const handleDownload = async () => {
    if (!canvasEl || downloadState !== 'idle') return;
    setDownloadState('saving');
    const isAndroid = !!window.AndroidBridge?.saveImage;
    await downloadCanvas(canvasEl, virtualBoard.title, ARCHIVED_THEME);
    const props = { theme: ARCHIVED_THEME, genre: 'Shi', split: 0, mode: 'lianju' };
    track('export_image', props);
    if (isAndroid) track('save_image', props);
    setDownloadState('done');
    setTimeout(() => setDownloadState('idle'), 1500);
  };

  return (
    <div
      className="fixed inset-0 z-[65] flex items-center justify-center"
      onClick={onClose}
    >
      <div className="absolute inset-0 backdrop-blur-sm bg-black/30" />
      <div
        className="relative bg-[var(--bg-card)] rounded-2xl shadow-[var(--shadow)] w-[90%] max-w-md max-h-[90vh] overflow-hidden flex flex-col"
        onClick={e => e.stopPropagation()}
      >
        {/* 顶栏 */}
        <div className="flex items-center justify-between px-5 pt-4 pb-3 border-b border-[var(--border)]">
          <div className="flex items-center gap-1.5">
            <Archive size={15} className="text-[var(--accent)]" />
            <h2 className="text-base font-semibold text-[var(--text)]">已归档</h2>
          </div>
          <button
            className="w-7 h-7 rounded-lg flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--accent-light)] transition-colors"
            onClick={onClose}
            aria-label="关闭"
          >
            <X size={16} />
          </button>
        </div>

        {/* 图片预览区（复用导出图片渲染结果，支持长图上下滚动） */}
        <div ref={previewScrollRef} className="flex-1 min-h-0 overflow-y-auto px-4 pt-4 pb-3 relative">
          <div
            ref={previewRef}
            className="w-full rounded-lg shadow-sm"
            onContextMenu={() => track('long_press_image', { theme: ARCHIVED_THEME, genre: 'Shi', mode: 'lianju' })}
          />
          {isLoading && (
            <div className="absolute inset-0 flex items-center justify-center bg-[var(--bg-card)]/85">
              <div className="w-44 flex flex-col items-center gap-3">
                <Loader size={20} className="animate-spin text-[var(--text-muted)]" />
                <div className="w-full h-1 rounded-full bg-[var(--border)] overflow-hidden">
                  <div
                    className={`h-full rounded-full bg-[var(--accent)] transition-all duration-300 ${hasFontProgress ? '' : 'animate-pulse'}`}
                    style={{ width: `${progress}%` }}
                  />
                </div>
                <span className="text-xs text-[var(--text-muted)]">
                  {loadState.message}
                  {hasFontProgress ? ` ${loadState.loaded}/${loadState.total}` : ''}
                </span>
              </div>
            </div>
          )}
          {loadState.phase === 'error' && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-[var(--bg-card)]/90">
              <span className="text-xs text-[var(--text-muted)]">{loadState.message}</span>
              <button
                className="px-3 py-1.5 text-xs rounded-lg bg-[var(--accent-light)] text-[var(--accent)] hover:opacity-80"
                onClick={() => void render()}
              >
                重试
              </button>
            </div>
          )}
        </div>

        {/* 底部动作：左主题色大按钮「另存画板到本地」，右复制/下载图片按钮 */}
        <div className="px-4 py-3 border-t border-[var(--border)] flex items-center gap-2">
          <button
            className="flex-1 h-9 rounded-lg bg-[var(--accent)] text-white text-sm font-medium hover:opacity-90 flex items-center justify-center gap-1.5 transition-opacity"
            onClick={onSaveBoard}
          >
            <Save size={15} />
            <span>另存画板到本地</span>
          </button>
          <div className="shrink-0 flex items-center gap-1.5">
            {canCopyImage && (
              <button
                onClick={() => void handleCopyImage()}
                disabled={!canvasEl || isLoading || loadState.phase === 'error' || copyState === 'copying'}
                className={[
                  'w-9 h-9 rounded-lg flex items-center justify-center transition-all disabled:opacity-40',
                  copyState === 'done'
                    ? 'bg-emerald-100 text-emerald-600'
                    : copyState === 'error'
                      ? 'bg-red-100 text-red-600'
                      : 'bg-[var(--accent-light)] text-[var(--accent)] hover:opacity-80',
                ].join(' ')}
                title={copyState === 'error' ? '复制失败' : '复制图片'}
                aria-label="复制图片"
              >
                {copyState === 'copying' ? <Loader size={16} className="animate-spin" /> :
                 copyState === 'done' ? <Check size={16} /> :
                 <Copy size={16} />}
              </button>
            )}
            <button
              onClick={() => void handleDownload()}
              disabled={!canvasEl || isLoading || loadState.phase === 'error' || downloadState === 'saving'}
              className={[
                'w-9 h-9 rounded-lg flex items-center justify-center transition-all disabled:opacity-40',
                downloadState === 'done'
                  ? 'bg-emerald-100 text-emerald-600'
                  : 'bg-[var(--accent-light)] text-[var(--accent)] hover:opacity-80',
              ].join(' ')}
              title="下载图片"
              aria-label="下载图片"
            >
              {downloadState === 'saving' ? <Loader size={16} className="animate-spin" /> :
               downloadState === 'done' ? <Check size={16} /> :
               <Download size={16} />}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function CollabModals() {
  const {
    toast,
    joinModal,
    closeJoinModal,
    joinLianjuRoom,
    openApiKeySettingsFromJoin,
    saveArchivedSnapshotLocally,
    archivedNotices,
    claimArchivedNotice,
    dismissArchivedNotice,
  } = useCollab();

  const [guestNameInput, setGuestNameInput] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const handleGuestSubmit = async () => {
    if (!joinModal || joinModal.kind !== 'guest_name') return;
    const clean = guestNameInput.trim();
    if (!clean || submitting) return;
    setSubmitting(true);
    try {
      await joinLianjuRoom(joinModal.roomId, clean);
      setGuestNameInput('');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      {/* 全局轻提示 Toast */}
      {toast && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-[70] max-w-[90vw] px-4 py-2 rounded-full bg-[var(--text)] text-[var(--bg-card)] text-xs shadow-lg pointer-events-none">
          {toast}
        </div>
      )}

      {/* 30 天内已归档但尚未领存的联句提醒条 */}
      {archivedNotices.length > 0 && !joinModal && (
        <div className="fixed bottom-4 right-4 z-[60] max-w-xs bg-[var(--bg-card)] border border-[var(--border)] rounded-xl shadow-[var(--shadow)] p-3 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-medium text-[var(--text)] truncate">
              <Archive size={13} className="text-[var(--accent)] shrink-0" />
              <span className="truncate">《{archivedNotices[0].title}》已归档</span>
            </div>
            <button
              className="text-[var(--text-muted)] hover:text-[var(--text)]"
              onClick={() => dismissArchivedNotice(archivedNotices[0].room_id)}
              title="忽略"
            >
              <X size={13} />
            </button>
          </div>
          <div className="flex justify-end gap-2">
            <button
              className="px-2.5 py-1 text-xs rounded-md border border-[var(--border)] text-[var(--text-muted)] hover:text-[var(--text)]"
              onClick={() => dismissArchivedNotice(archivedNotices[0].room_id)}
            >
              忽略
            </button>
            <button
              className="px-2.5 py-1 text-xs rounded-md bg-[var(--accent)] text-white hover:opacity-90 flex items-center gap-1"
              onClick={() => claimArchivedNotice(archivedNotices[0].room_id)}
            >
              <Save size={12} /> 另存到本地
            </button>
          </div>
        </div>
      )}

      {/* 游客笔名弹窗 */}
      {joinModal?.kind === 'guest_name' && (
        <div className="fixed inset-0 bg-[var(--overlay)] z-[65] flex items-center justify-center p-4">
          <div className="bg-[var(--bg-card)] rounded-2xl shadow-[var(--shadow)] w-full max-w-xs p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-[var(--text)]">加入联句</h3>
              <button
                className="w-6 h-6 rounded-full flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text)]"
                onClick={closeJoinModal}
              >
                <X size={14} />
              </button>
            </div>
            {joinModal.warning && (
              <div className="text-xs text-amber-600 flex items-center gap-1.5">
                <AlertCircle size={13} className="shrink-0" />
                <span>{joinModal.warning}</span>
              </div>
            )}
            <input
              type="text"
              maxLength={24}
              value={guestNameInput}
              onChange={e => setGuestNameInput(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') void handleGuestSubmit(); }}
              placeholder="输入笔名"
              autoFocus
              className="w-full px-3 py-2 text-sm border border-[var(--border)] rounded-lg bg-[var(--bg-input)] focus:outline-none focus:border-[var(--accent)]"
            />
            <div className="flex justify-end gap-2">
              <button
                className="px-3 py-1.5 text-xs rounded-lg border border-[var(--border)] text-[var(--text-secondary)] hover:bg-[var(--accent-light)]"
                onClick={closeJoinModal}
              >
                取消
              </button>
              <button
                disabled={!guestNameInput.trim() || submitting}
                onClick={() => void handleGuestSubmit()}
                className="px-4 py-1.5 text-xs rounded-lg bg-[var(--accent)] text-white font-medium hover:opacity-90 disabled:opacity-40"
              >
                {submitting ? '加入中…' : '加入'}
              </button>
            </div>
            <div className="pt-2.5 border-t border-[var(--border)] flex items-center justify-center gap-2 text-[11px] text-[var(--text-muted)]">
              <button
                type="button"
                onClick={() => openApiKeySettingsFromJoin(joinModal.roomId, joinModal.warning)}
                className="hover:text-[var(--accent)] transition-colors"
              >
                配置南洋吟游 Key
              </button>
              <span>·</span>
              <a
                href={NYYY_PROFILE_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-0.5 hover:text-[var(--accent)] transition-colors"
              >
                获取 Key <ExternalLink size={10} />
              </a>
            </div>
          </div>
        </div>
      )}

      {/* 已归档联句终稿预览（复用导出图片渲染引擎） */}
      {joinModal?.kind === 'archived_readonly' && (
        <ArchivedLianjuPreviewModal
          snapshot={joinModal.snapshot}
          onClose={closeJoinModal}
          onSaveBoard={() => {
            saveArchivedSnapshotLocally(joinModal.snapshot);
            track('collab_archive_save', { via: 'readonly_link' });
            closeJoinModal();
          }}
        />
      )}

      {/* 房间无效 / 错误提示弹窗 */}
      {joinModal?.kind === 'error' && (
        <div className="fixed inset-0 bg-[var(--overlay)] z-[65] flex items-center justify-center p-4">
          <div className="bg-[var(--bg-card)] rounded-2xl shadow-[var(--shadow)] w-full max-w-xs p-5 space-y-4 text-center">
            <p className="text-sm text-[var(--text)]">{joinModal.message}</p>
            <button
              className="w-full py-2 text-xs rounded-lg bg-[var(--accent)] text-white font-medium hover:opacity-90"
              onClick={closeJoinModal}
            >
              返回
            </button>
          </div>
        </div>
      )}
    </>
  );
}
