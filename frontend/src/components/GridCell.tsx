import { PLACEHOLDER, type AuthorStamp, type RuleItem } from '../lib/types';
import { Plus } from 'lucide-react';

interface Props {
  char: string;
  globalIndex: number;
  isCursor: boolean;
  isError: boolean;
  isRhyme: boolean;
  rhymeColor?: string;
  ruleItem: RuleItem | null;
  hasSepAfter?: boolean;
  sepWidth?: number;
  punctuation?: string;
  hasPunctSlot?: boolean;
  auxBefore?: string[];
  auxAfter?: string[];
  onPunctClick?: (gi: number) => void;
  candidates?: string[];
  cellW?: number;
  charBoxSize?: number;
  fontSize?: number;
  punctW?: number;
  candidateSize?: number;
  isSelected?: boolean;
  immersive?: boolean;
  remoteCursors?: AuthorStamp[];
  lockedBy?: AuthorStamp | null;
  lockedHint?: string;
  onClickCell: (e: React.MouseEvent) => void;
  onCharHover?: () => void;
  onCharHoverEnd?: () => void;
  onCharTouchStart?: () => void;
  onCharTouchEnd?: () => void;
  onClickCandidate?: (char: string) => void;
  onAddCandidate?: () => void;
  onRemoveCandidate?: (char: string) => void;
}

const TONE_SYMBOL: Record<string, string> = {
  P: '\u2014',
  Z: '|',
  A: '\u25cb',
};

export function GridCell({
  char, globalIndex, isCursor, isError, isRhyme, rhymeColor, isSelected, immersive,
  remoteCursors, lockedBy, lockedHint,
  ruleItem,
  hasSepAfter, sepWidth = 12, punctuation, hasPunctSlot, auxBefore, auxAfter, candidates,
  onPunctClick,
  cellW = 30, charBoxSize = 28, fontSize = 14, punctW = 14, candidateSize = 24,
  onClickCell, onCharHover, onCharHoverEnd, onCharTouchStart, onCharTouchEnd,
  onClickCandidate, onAddCandidate, onRemoveCandidate,
}: Props) {
  const isEmpty = char === PLACEHOLDER;
  const hasCandidates = candidates && candidates.length > 0;
  const toneSize = Math.max(8, fontSize - 4);

  return (
    <div
      className="flex items-start select-none"
      style={hasSepAfter ? { marginRight: sepWidth } : undefined}
      data-gi={globalIndex}
    >
      {/* 辅助标点（开方向） */}
      {auxBefore && auxBefore.length > 0 && (
        <div className="flex flex-col items-center" style={{ width: punctW, marginBottom: 2 }}>
          <div style={{ height: toneSize + 4 }} />
          <div className="flex items-center justify-center text-[var(--accent)]" style={{ height: charBoxSize, fontSize: fontSize * 0.85 }}>
            {auxBefore.join('')}
          </div>
          <div style={{ height: 2 }} className="mt-px" />
        </div>
      )}
      <div className="flex flex-col items-center" style={{ width: cellW, marginBottom: 2 }}>
        {/* 平仄符号 */}
        <div className="font-mono leading-none" style={{
          height: toneSize + 4, fontSize: toneSize,
          color: immersive ? 'transparent'
            : ruleItem?.tone === 'P' ? '#559977' : ruleItem?.tone === 'Z' ? '#557799' : 'var(--text-muted)',
        }}>
          {ruleItem ? TONE_SYMBOL[ruleItem.tone] ?? '' : ''}
        </div>
        {/* 字格 */}
        <div
          data-charbox={globalIndex}
          title={!immersive ? lockedHint : undefined}
          className={[
            'relative flex items-center justify-center rounded transition-all cursor-pointer',
            !immersive && isEmpty && !lockedBy ? 'bg-[var(--grid-empty)] border border-dashed border-[var(--grid-empty-border)]' : '',
            isCursor ? (immersive ? 'ring-1' : 'ring-2 ring-offset-1') : '',
            !immersive && isError && !isEmpty ? 'font-bold' : '',
          ].join(' ')}
          style={{
            width: charBoxSize, height: charBoxSize, fontSize,
            ...(isCursor ? { '--tw-ring-color': immersive ? 'var(--text-muted)' : 'var(--accent)' } as React.CSSProperties : {}),
            ...(!immersive && !isEmpty && isSelected ? { backgroundColor: 'var(--accent-light)' } : {}),
            ...(!immersive && lockedBy ? {
              backgroundColor: `color-mix(in srgb, ${lockedBy.color} 10%, transparent)`,
              border: `1px dashed color-mix(in srgb, ${lockedBy.color} 55%, transparent)`,
            } : {}),
            ...(!immersive && !isCursor && remoteCursors && remoteCursors.length > 0 ? {
              boxShadow: `0 0 0 1.5px ${remoteCursors[0].color}`,
            } : {}),
            ...(!immersive && isError && !isEmpty ? { color: '#E11D48' } : {}),
            ...(!immersive && isRhyme && !isEmpty && !isError && rhymeColor ? { color: rhymeColor, fontWeight: 600 } : {}),
          }}
          onClick={(e) => onClickCell(e)}
          onMouseEnter={onCharHover}
          onMouseLeave={onCharHoverEnd}
          onTouchStart={onCharTouchStart}
          onTouchEnd={onCharTouchEnd}
          onTouchMove={onCharTouchEnd}
        >
          {isEmpty ? '' : char}
          {!immersive && remoteCursors && remoteCursors.length > 0 && (
            <span
              className="absolute -top-1 -right-1 w-2 h-2 rounded-full ring-1 ring-[var(--bg-card)] pointer-events-none"
              style={{ backgroundColor: remoteCursors[0].color }}
              title={remoteCursors.map(u => u.name).join('、')}
            />
          )}
        </div>
        {/* 韵脚标记 */}
        {!immersive && isRhyme && (
          <div className="rounded-full mt-px" style={{ width: Math.max(6, charBoxSize * 0.35), height: 2, background: rhymeColor ?? '#559977' }} />
        )}
        {(!isRhyme || immersive) && <div style={{ height: 2 }} className="mt-px" />}

        {/* 候选项 */}
        {!immersive && (
        <div className="flex flex-col items-center gap-0.5 mt-1" style={{ minHeight: candidateSize + 4 }} onMouseDown={e => e.preventDefault()}>
        {(hasCandidates || isCursor) && (<>
            {hasCandidates && candidates!.map(c => (
              <div key={c} className="relative group">
                <div
                  className="flex items-center justify-center text-[var(--text-muted)] cursor-pointer hover:text-[var(--text)] transition-colors"
                  style={{ width: candidateSize, height: candidateSize, fontSize: Math.max(10, fontSize - 2) }}
                  onClick={e => { e.stopPropagation(); onClickCandidate?.(c); }}
                  onTouchStart={e => {
                    const timer = setTimeout(() => { onRemoveCandidate?.(c); }, 500);
                    const el = e.currentTarget;
                    const clear = () => { clearTimeout(timer); el.removeEventListener('touchend', clear); el.removeEventListener('touchmove', clear); };
                    el.addEventListener('touchend', clear, { once: true });
                    el.addEventListener('touchmove', clear, { once: true });
                  }}
                  title="点击替换正文 / 长按删除"
                >
                  {c}
                </div>
                <button
                  className="candidate-remove-btn absolute -top-1 -right-1 w-3 h-3 rounded-full bg-gray-400 text-white text-[8px] leading-3 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity max-touch:hidden"
                  onClick={e => { e.stopPropagation(); onRemoveCandidate?.(c); }}
                >
                  ✕
                </button>
              </div>
            ))}
            {isCursor && (!candidates || candidates.length < 5) && (
              <div
                className="flex items-center justify-center rounded border border-dashed border-[var(--grid-empty-border)] text-[var(--text-muted)] cursor-pointer hover:border-[var(--accent)] hover:text-[var(--accent)] transition-colors"
                style={{ width: candidateSize, height: candidateSize, fontSize: Math.max(10, fontSize - 2) }}
                onClick={e => { e.stopPropagation(); onAddCandidate?.(); }}
                title="添加候选字"
              >
                <Plus size={Math.max(10, fontSize - 2)} />
              </div>
            )}
          </>)}
        </div>
        )}
      </div>

      {/* 辅助标点（关方向）— 紧跟字格 */}
      {auxAfter && auxAfter.length > 0 && (
        <div className="flex flex-col items-center" style={{ width: punctW, marginBottom: 2 }}>
          <div style={{ height: toneSize + 4 }} />
          <div className="flex items-center justify-center text-[var(--accent)]" style={{ height: charBoxSize, fontSize: fontSize * 0.85 }}>
            {auxAfter.join('')}
          </div>
          <div style={{ height: 2 }} className="mt-px" />
        </div>
      )}
      {/* 常规标点 */}
      {(punctuation || hasPunctSlot) && (
        <div className="flex flex-col items-center cursor-pointer hover:opacity-70 transition-opacity" style={{ width: punctW, marginBottom: 2 }}
          onClick={(e) => { e.stopPropagation(); onPunctClick?.(globalIndex); }}>
          <div style={{ height: toneSize + 4 }} />
          <div className="flex items-center justify-center text-[var(--text-secondary)]" style={{ height: charBoxSize, fontSize }}>
            {punctuation || <span className="w-2 h-2 rounded-full border border-dashed border-[var(--grid-empty-border)] opacity-0 group-hover:opacity-50 transition-opacity" />}
          </div>
          <div style={{ height: 2 }} className="mt-px" />
        </div>
      )}
    </div>
  );
}
