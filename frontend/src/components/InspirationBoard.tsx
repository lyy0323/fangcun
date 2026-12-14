import { useRef, useState, useEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { useBoardContext, useActiveBoard } from '../context/BoardContext';
import { track } from '../lib/api';
import { compressInspirationImage, shouldUseLazyAsyncDecode } from '../lib/inspirationImagePerf';
import type { InspirationCard } from '../lib/types';
import { Plus, Type, Image as ImageIcon, Clipboard, ZoomIn, ZoomOut } from 'lucide-react';

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 5;
const clampZoom = (v: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, v));

// --- 全屏图片查看器（支持滚轮/双指/按钮缩放、放大后拖拽、轻点退出） ---
function ImageLightbox({ src, onClose }: { src: string; onClose: () => void }) {
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const overlayRef = useRef<HTMLDivElement>(null);
  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchStartRef = useRef<{ dist: number; scale: number } | null>(null);
  const dragStartRef = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);
  const suppressCloseRef = useRef(false);
  const scaleRef = useRef(scale);
  const offsetRef = useRef(offset);

  useEffect(() => {
    scaleRef.current = scale;
    offsetRef.current = offset;
  }, [scale, offset]);

  const applyScale = useCallback((nextRaw: number) => {
    const next = clampZoom(nextRaw);
    setScale(next);
    if (next <= 1) setOffset({ x: 0, y: 0 });
  }, []);

  // 键盘：Esc 退出，+/- 缩放，0 复位
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); onClose(); }
      else if (e.key === '+' || e.key === '=') { e.preventDefault(); applyScale(scaleRef.current * 1.25); }
      else if (e.key === '-') { e.preventDefault(); applyScale(scaleRef.current / 1.25); }
      else if (e.key === '0') { e.preventDefault(); applyScale(1); }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, applyScale]);

  // 滚轮缩放（非 passive，阻止页面滚动）
  useEffect(() => {
    const el = overlayRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      applyScale(scaleRef.current * factor);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [applyScale]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('[data-lightbox-controls]')) return;
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointersRef.current.size === 2) {
      const pts = Array.from(pointersRef.current.values());
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      pinchStartRef.current = { dist: Math.max(dist, 1), scale: scaleRef.current };
      dragStartRef.current = null;
      suppressCloseRef.current = true;
    } else if (pointersRef.current.size === 1) {
      dragStartRef.current = {
        x: e.clientX,
        y: e.clientY,
        ox: offsetRef.current.x,
        oy: offsetRef.current.y,
      };
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!pointersRef.current.has(e.pointerId)) return;
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointersRef.current.size === 2 && pinchStartRef.current) {
      const pts = Array.from(pointersRef.current.values());
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      applyScale(pinchStartRef.current.scale * (dist / pinchStartRef.current.dist));
      suppressCloseRef.current = true;
      return;
    }

    if (pointersRef.current.size === 1 && dragStartRef.current) {
      const dx = e.clientX - dragStartRef.current.x;
      const dy = e.clientY - dragStartRef.current.y;
      if (Math.hypot(dx, dy) > 5) {
        suppressCloseRef.current = true;
        if (scaleRef.current > 1) {
          setOffset({ x: dragStartRef.current.ox + dx, y: dragStartRef.current.oy + dy });
        }
      }
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    pointersRef.current.delete(e.pointerId);
    if (pointersRef.current.size < 2) {
      pinchStartRef.current = null;
    }
    if (pointersRef.current.size === 0) {
      dragStartRef.current = null;
    }
  };

  const handleOverlayClick = () => {
    if (suppressCloseRef.current) {
      suppressCloseRef.current = false;
      return;
    }
    onClose();
  };

  return createPortal(
    <div
      ref={overlayRef}
      className="fixed inset-0 z-[100] bg-black/85 backdrop-blur-sm flex items-center justify-center select-none touch-none overflow-hidden"
      style={{ cursor: scale > 1 ? 'grab' : 'zoom-out' }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onClick={handleOverlayClick}
    >
      <img
        src={src}
        alt=""
        draggable={false}
        className="max-w-[92vw] max-h-[86vh] object-contain pointer-events-none transition-transform duration-75 ease-out"
        style={{
          transform: `translate3d(${offset.x}px, ${offset.y}px, 0) scale(${scale})`,
        }}
      />

      {/* 底部缩放控件 */}
      <div
        data-lightbox-controls
        className="fixed bottom-6 left-1/2 -translate-x-1/2 flex items-center gap-1 px-2.5 py-1.5 rounded-full bg-black/60 text-white/90 text-xs backdrop-blur-md border border-white/15"
        onClick={e => e.stopPropagation()}
        onPointerDown={e => e.stopPropagation()}
      >
        <button
          className="w-7 h-7 rounded-full hover:bg-white/15 flex items-center justify-center transition-colors disabled:opacity-35"
          disabled={scale <= MIN_ZOOM}
          onClick={() => applyScale(scale / 1.25)}
          title="缩小"
        >
          <ZoomOut size={15} />
        </button>
        <button
          className="px-2 h-7 rounded-full hover:bg-white/15 font-mono tabular-nums min-w-[3.2rem] text-center transition-colors"
          onClick={() => applyScale(1)}
          title="重置缩放"
        >
          {Math.round(scale * 100)}%
        </button>
        <button
          className="w-7 h-7 rounded-full hover:bg-white/15 flex items-center justify-center transition-colors disabled:opacity-35"
          disabled={scale >= MAX_ZOOM}
          onClick={() => applyScale(scale * 1.25)}
          title="放大"
        >
          <ZoomIn size={15} />
        </button>
      </div>
    </div>,
    document.body,
  );
}

export function InspirationBoard() {
  const { dispatch } = useBoardContext();
  const board = useActiveBoard();
  const fileRef = useRef<HTMLInputElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [previewSrc, setPreviewSrc] = useState<string | null>(null);
  const pendingFocusId = useRef<string | null>(null);
  const lazyAsync = shouldUseLazyAsyncDecode();

  // 处理粘贴图片的通用逻辑
  const handleImagePaste = useCallback(async (items: DataTransferItemList) => {
    for (const item of Array.from(items)) {
      if (item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (!file) continue;
        try {
          const dataUrl = await compressInspirationImage(file);
          const card: InspirationCard = {
            id: crypto.randomUUID(),
            type: 'image',
            content: dataUrl,
            createdAt: Date.now(),
          };
          dispatch({ type: 'ADD_INSPIRATION', card });
          track('add_inspiration', { type: 'image' });
          return true;
        } catch { /* ignore */ }
      }
    }
    return false;
  }, [dispatch]);

  // 监听 document 级别的粘贴事件，解决 div 无法获得焦点的问题
  // 注意：组件可能被渲染多次（桌面端+移动端），用 _inspirationPasteHandled 防止重复处理
  useEffect(() => {
    const handleGlobalPaste = async (e: ClipboardEvent) => {
      // 防止多个实例重复处理同一事件
      if ((e as ClipboardEvent & { _inspirationPasteHandled?: boolean })._inspirationPasteHandled) {
        return;
      }

      // 如果焦点在可编辑元素上（input/textarea/contentEditable），不拦截
      const active = document.activeElement;
      if (active && (
        active.tagName === 'INPUT' ||
        active.tagName === 'TEXTAREA' ||
        (active as HTMLElement).isContentEditable
      )) {
        return;
      }

      const items = e.clipboardData?.items;
      if (!items) return;

      // 检查是否有图片
      const hasImage = Array.from(items).some(item => item.type.startsWith('image/'));
      if (!hasImage) return;

      // 标记事件已处理，防止其他实例重复处理
      (e as ClipboardEvent & { _inspirationPasteHandled?: boolean })._inspirationPasteHandled = true;
      e.preventDefault();
      await handleImagePaste(items);
    };

    document.addEventListener('paste', handleGlobalPaste);
    return () => document.removeEventListener('paste', handleGlobalPaste);
  }, [handleImagePaste]);

  if (!board) return null;
  const cards = board.inspirationCards;

  const addText = () => {
    const card: InspirationCard = {
      id: crypto.randomUUID(),
      type: 'text',
      content: '',
      createdAt: Date.now(),
    };
    dispatch({ type: 'ADD_INSPIRATION', card });
    track('add_inspiration', { type: 'text' });
    pendingFocusId.current = card.id;
    setMenuOpen(false);
  };

  const addImage = () => {
    fileRef.current?.click();
    setMenuOpen(false);
  };

  // 「剪贴板图片」按钮 → 进入等待粘贴状态，提示用户 Ctrl+V
  const [awaitingPaste, setAwaitingPaste] = useState(false);

  const addImageFromClipboard = async () => {
    setMenuOpen(false);
    try {
      // 优先使用 Clipboard API
      if (navigator.clipboard && typeof navigator.clipboard.read === 'function') {
        const items = await navigator.clipboard.read();
        for (const item of items) {
          const imageType = item.types.find((t: string) => t.startsWith('image/'));
          if (imageType) {
            const blob = await item.getType(imageType);
            const file = new File([blob], 'clipboard.png', { type: imageType });
            const dataUrl = await compressInspirationImage(file);
            const card: InspirationCard = {
              id: crypto.randomUUID(),
              type: 'image',
              content: dataUrl,
              createdAt: Date.now(),
            };
            dispatch({ type: 'ADD_INSPIRATION', card });
            return;
          }
        }
      }
    } catch { /* Clipboard API 不可用，回退到等待粘贴 */ }
    // Clipboard API 未读到图片时，进入等待粘贴状态
    setAwaitingPaste(true);
  };

  // 等待粘贴模式：监听一次粘贴事件后自动退出
  useEffect(() => {
    if (!awaitingPaste) return;
    const handler = () => setAwaitingPaste(false);
    document.addEventListener('paste', handler, { once: true });
    const timer = setTimeout(() => setAwaitingPaste(false), 10000);
    return () => { document.removeEventListener('paste', handler); clearTimeout(timer); };
  }, [awaitingPaste]);

  const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const dataUrl = await compressInspirationImage(file);
      const card: InspirationCard = {
        id: crypto.randomUUID(),
        type: 'image',
        content: dataUrl,
        createdAt: Date.now(),
      };
      dispatch({ type: 'ADD_INSPIRATION', card });
    } catch {
      alert('图片加载失败');
    }
    e.target.value = '';
  };

  const doDelete = (id: string) => {
    dispatch({ type: 'DELETE_INSPIRATION', cardId: id });
    setConfirmDeleteId(null);
  };

  const TEXT_MAX = 2048;

  const updateText = (id: string, content: string) => {
    const trimmed = content.length > TEXT_MAX ? content.slice(0, TEXT_MAX) : content;
    dispatch({ type: 'UPDATE_INSPIRATION', cardId: id, content: trimmed });
  };

  return (
    <div className="h-full flex flex-col">
      {/* 等待粘贴提示 */}
      {awaitingPaste && (
        <div className="mx-2 mb-2 px-3 py-2 rounded-lg bg-[var(--accent-light)] text-sm text-[var(--text-secondary)] text-center animate-pulse">
          请按 Ctrl+V / Cmd+V 粘贴图片
        </div>
      )}
      {/* 卡片列表 */}
      <div className="flex-1 overflow-y-auto space-y-2 min-h-0">
        {cards.map(card => (
          <div key={card.id} className="relative group bg-[var(--bg-card)] rounded-lg border border-[var(--border)] ">
            {/* 删除触发按钮 */}
            <button
              className="absolute top-1 right-1 w-5 h-5 rounded-full text-xs text-[var(--text-muted)] hover:text-red-500 hover:bg-red-50 flex items-center justify-center opacity-0 group-hover:opacity-100 touch-show transition-opacity z-10"
              onClick={e => { e.stopPropagation(); setConfirmDeleteId(card.id); }}
            >
              ✕
            </button>

            {/* 文本卡片 */}
            {card.type === 'text' && (
              <div className="relative">
                <div
                  className={[
                    'p-2.5 pr-6 text-sm min-h-[40px] outline-none whitespace-pre-wrap break-all',
                    !card.content ? 'text-[var(--text-muted)]' : '',
                  ].join(' ')}
                  contentEditable
                  suppressContentEditableWarning
                  ref={el => {
                    if (el && pendingFocusId.current === card.id) {
                      pendingFocusId.current = null;
                      requestAnimationFrame(() => el.focus());
                    }
                  }}
                  onFocus={e => {
                    if (!card.content) {
                      e.currentTarget.innerText = '';
                      e.currentTarget.classList.remove('text-[var(--text-muted)]');
                    }
                  }}
                  onInput={e => {
                    const el = e.currentTarget;
                    const text = el.innerText ?? '';
                    if (text.length > TEXT_MAX) {
                      el.innerText = text.slice(0, TEXT_MAX);
                      const sel = window.getSelection();
                      if (sel) { sel.selectAllChildren(el); sel.collapseToEnd(); }
                    }
                  }}
                  onBlur={e => {
                    const text = e.currentTarget.innerText ?? '';
                    updateText(card.id, text);
                    if (!text) {
                      e.currentTarget.classList.add('text-[var(--text-muted)]');
                    }
                  }}
                >
                  {card.content || '写点什么...'}
                </div>
                {/* 字数提示（有内容时显示） */}
                {card.content && card.content.length > TEXT_MAX * 0.8 && (
                  <div className={`absolute bottom-1 right-2 text-[10px] ${card.content.length >= TEXT_MAX ? 'text-red-400' : 'text-[var(--text-muted)]'}`}>
                    {card.content.length}/{TEXT_MAX}
                  </div>
                )}
              </div>
            )}

            {/* 图片卡片 */}
            {card.type === 'image' && (
              <img
                src={card.content}
                alt=""
                loading={lazyAsync ? 'lazy' : undefined}
                decoding={lazyAsync ? 'async' : undefined}
                onClick={() => setPreviewSrc(card.content)}
                className="w-full rounded-lg object-cover max-h-48 cursor-zoom-in"
              />
            )}

            {/* 删除确认遮罩 */}
            {confirmDeleteId === card.id && (
              <div className="absolute inset-0 rounded-lg backdrop-blur-sm flex items-center justify-center gap-3 z-20" style={{ backgroundColor: 'color-mix(in srgb, var(--bg-card) 70%, transparent)' }}>
                <button
                  className="px-3 py-1 text-xs rounded-md border border-[var(--grid-empty-border)] text-[var(--text-secondary)] hover:bg-[var(--accent-light)]"
                  onClick={() => setConfirmDeleteId(null)}
                >
                  取消
                </button>
                <button
                  className="px-3 py-1 text-xs rounded-md bg-red-500 text-white hover:bg-red-600"
                  onClick={() => doDelete(card.id)}
                >
                  删除
                </button>
              </div>
            )}
          </div>
        ))}

        {cards.length === 0 && (
          <div className="text-xs text-[var(--text-muted)] text-center mt-8">点击下方 + 记录灵感</div>
        )}
      </div>

      {/* 添加按钮 */}
      <div className="pt-2.5 relative">
        <button
          className="w-full h-8 border-2 border-dashed border-[var(--grid-empty-border)] rounded-md text-[var(--text-muted)] hover:border-[var(--accent)] hover:text-[var(--accent)] flex items-center justify-center transition-colors"
          onClick={() => setMenuOpen(!menuOpen)}
        >
          <Plus size={18} />
        </button>
        {menuOpen && (
          <>
            <div className="fixed inset-0 z-10" onClick={() => setMenuOpen(false)} />
            <div className="absolute bottom-11 left-0 right-0 bg-[var(--bg-card)] border border-[var(--border)] rounded-lg shadow-[var(--shadow)] z-20 py-1">
              <button className="w-full text-left px-3 py-2 text-sm hover:bg-[var(--accent-light)] flex items-center gap-2" onClick={addText}>
                <Type size={14} className="text-[var(--text-secondary)]" /> 文本
              </button>
              <button className="w-full text-left px-3 py-2 text-sm hover:bg-[var(--accent-light)] flex items-center gap-2" onClick={addImage}>
                <ImageIcon size={14} className="text-[var(--text-secondary)]" /> 选择图片
              </button>
              {!('ontouchstart' in window) && (
                <button className="w-full text-left px-3 py-2 text-sm hover:bg-[var(--accent-light)] flex items-center gap-2" onClick={addImageFromClipboard}>
                  <Clipboard size={14} className="text-[var(--text-secondary)]" /> 剪贴板图片
                </button>
              )}
            </div>
          </>
        )}
        <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={handleFile} />
      </div>

      {/* 图片全屏预览 */}
      {previewSrc && (
        <ImageLightbox src={previewSrc} onClose={() => setPreviewSrc(null)} />
      )}
    </div>
  );
}
