import { useState } from 'react';
import { useCollab } from '../context/CollabContext';
import { track } from '../lib/api';
import { NYYY_PROFILE_URL } from '../lib/nyyyAuth';
import { PLACEHOLDER, getShiSentenceLen } from '../lib/types';
import type { RoomDocSnapshot } from '../lib/collabTypes';
import { X, Archive, AlertCircle, Save, ExternalLink } from 'lucide-react';

function formatArchivedPreviewLines(snap: RoomDocSnapshot): string[] {
  const sl = getShiSentenceLen(snap.ruleName, snap.charCount);
  const coupletLen = sl * 2;
  const lines: string[] = [];
  for (let s = 0; s < snap.poemChars.length; s += coupletLen) {
    const out = snap.poemChars.slice(s, s + sl).map(c => (c === PLACEHOLDER ? '□' : c)).join('');
    const dui = snap.poemChars.slice(s + sl, s + coupletLen).map(c => (c === PLACEHOLDER ? '□' : c)).join('');
    lines.push(`${out}，${dui}。`);
  }
  return lines;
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

      {/* 已归档联句只读终稿页 */}
      {joinModal?.kind === 'archived_readonly' && (
        <div className="fixed inset-0 bg-[var(--overlay)] z-[65] flex items-center justify-center p-4">
          <div className="bg-[var(--bg-card)] rounded-2xl shadow-[var(--shadow)] w-full max-w-md max-h-[82vh] flex flex-col overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[var(--border)] flex items-center justify-between">
              <div className="flex items-center gap-1.5">
                <Archive size={15} className="text-[var(--accent)]" />
                <h3 className="text-sm font-semibold text-[var(--text)]">已归档</h3>
              </div>
              <button
                className="w-6 h-6 rounded-full flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text)]"
                onClick={closeJoinModal}
              >
                <X size={14} />
              </button>
            </div>
            <div className="p-5 overflow-y-auto space-y-3 text-center">
              <div className="text-base font-semibold text-[var(--text)] whitespace-pre-wrap">
                {joinModal.snapshot.title}
              </div>
              <div className="text-xs text-[var(--text-muted)] space-x-2">
                <span>{joinModal.snapshot.ruleName}</span>
                {joinModal.snapshot.metadata.author && <span>· {joinModal.snapshot.metadata.author}</span>}
                <span>· {joinModal.snapshot.createdDate}</span>
              </div>
              <div className="py-2 space-y-1.5 text-sm text-[var(--text)] leading-relaxed font-serif">
                {formatArchivedPreviewLines(joinModal.snapshot).map((line, idx) => (
                  <div key={idx}>{line}</div>
                ))}
              </div>
            </div>
            <div className="px-5 py-3 border-t border-[var(--border)] flex justify-end gap-2">
              <button
                className="px-3 py-1.5 text-xs rounded-lg border border-[var(--border)] text-[var(--text-secondary)] hover:bg-[var(--accent-light)]"
                onClick={closeJoinModal}
              >
                关闭
              </button>
              <button
                className="px-4 py-1.5 text-xs rounded-lg bg-[var(--accent)] text-white font-medium hover:opacity-90 flex items-center gap-1.5"
                onClick={() => {
                  saveArchivedSnapshotLocally(joinModal.snapshot);
                  track('collab_archive_save', { via: 'readonly_link' });
                  closeJoinModal();
                }}
              >
                <Save size={13} /> 另存到本地
              </button>
            </div>
          </div>
        </div>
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
