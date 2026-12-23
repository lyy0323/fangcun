import { useState, useRef, useCallback, useEffect, useMemo } from 'react';
import { useBoardContext, useActiveBoard } from '../context/BoardContext';
import { useCollab } from '../context/CollabContext';
import { track } from '../lib/api';
import { isMarkdownPaste, parseMarkdownPaste } from '../lib/markdownParse';
import { useValidation } from '../hooks/useValidation';
import { usePinEditorFocus } from '../lib/usePinEditorFocus';
import { GridCell } from './GridCell';
import { AvatarStack } from './AvatarStack';
import { PLACEHOLDER, PAILV_MIN_COUPLETS, PAILV_MAX_COUPLETS, isPailvRule, getShiSentenceLen, type AuthorStamp } from '../lib/types';
import {
  canRemoveLastCouplet,
  computeSegmentAvatarGroups,
  findBlockingScopeAt,
} from '../lib/lianjuScopes';
import {
  codePointToUtf16Index,
  transformCursor,
  utf16ToCodePointIndex,
} from '../lib/textOt';
import { Solar } from 'lunar-javascript';
import { lunarToGregorian } from '../lib/dateConvert';
import type { ValidationResult } from '../lib/types';
import { X, ChevronUp, ChevronDown, Eye, EyeOff, ScrollText, Info } from 'lucide-react';

/** 标题输入框随内容自动增高（支持手动换行） */
function autoGrowTitle(el: HTMLTextAreaElement) {
  el.style.height = 'auto';
  el.style.height = `${el.scrollHeight}px`;
}

// ============================================================================
// Constants
// ============================================================================

const DEFAULT_CELL = 30;
const STANDARD_PUNCTS = ['，', '。', '、', '；', '：', '？', '！'];  // ，。、；：？！
const AUX_MARKS = ['「', '」', '《', '》', '“', '”', '‘', '’'];  // 「」《》“”‘’
const OPENING_AUX = new Set(['「', '《', '“', '‘']);  // 开方向 → 字前
const CLOSING_AUX = new Set(['」', '》', '”', '’']);  // 关方向 → 字后
const PUNCT_WIDTH = 14;
const SEP_WIDTH = 12;
const ORDINALS = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
const PING_COLORS = ['#559977', '#779955', '#888855', '#669966'];
const ZE_COLORS = ['#557799', '#775599', '#885588', '#666699'];
const YE_COLOR = '#d97706';

// ============================================================================
// Pure helpers
// ============================================================================

interface SegmentLike {
  start_index: number;
  text_chars: string[];
  rule_items: { tone: string; comment: string | null }[];
}

function computeLines(
  charCount: number,
  genre: 'Shi' | 'Ci' | 'Free',
  ruleName: string,
  segments?: SegmentLike[],
): number[][] {
  if (genre === 'Shi') {
    const sl = getShiSentenceLen(ruleName, charCount);
    const cl = sl * 2;
    const lines: number[][] = [];
    for (let s = 0; s < charCount; s += cl) {
      const row: number[] = [];
      for (let c = 0; c < cl && s + c < charCount; c++) row.push(s + c);
      lines.push(row);
    }
    return lines;
  }
  if (segments?.length) {
    return segments.map(seg => {
      const row: number[] = [];
      for (let i = 0; i < seg.text_chars.length; i++) row.push(seg.start_index + i);
      return row;
    });
  }
  return [];
}

function getRuleItemAt(gi: number, v: ValidationResult | null) {
  if (!v?.display_segments) return null;
  for (const seg of v.display_segments) {
    const off = gi - seg.start_index;
    if (off >= 0 && off < seg.rule_items.length) return seg.rule_items[off];
  }
  return null;
}

function getPunctuationAt(
  gi: number,
  genre: 'Shi' | 'Ci' | 'Free',
  sentenceLen: number,
  rhymeSet: Set<number>,
  v: ValidationResult | null,
  overrides?: Record<number, string>,
): string | undefined {
  if (overrides && gi in overrides) {
    const val = overrides[gi];
    return val === '' ? undefined : val;
  }
  if (genre === 'Shi') {
    const pos = gi % (sentenceLen * 2);
    const isEnd = pos === sentenceLen - 1 || pos === sentenceLen * 2 - 1;
    if (!isEnd) return undefined;
    return rhymeSet.has(gi) ? '。' : '，';
  }
  const item = getRuleItemAt(gi, v);
  if (!item) return undefined;
  if (rhymeSet.has(gi)) return '。';
  if (item.comment === '叶' || item.comment === '换叶') return '。';
  if (item.comment === '句') return '，';
  if (item.comment === '读') return '、';
  return undefined;
}

function buildRhymeColorMap(v: ValidationResult | null): Map<number, string> {
  const map = new Map<number, string>();
  if (!v) return map;
  const rawGroups = v.rhyme_groups ?? [];
  const relations = v.rhyme_relations ?? [];

  // 去重：多个 group 的 positions 集合若为子集关系，只保留最大的
  const groups = rawGroups
    .map(g => ({ ...g, posSet: new Set(g.positions) }))
    .filter((g, i, arr) => !arr.some((other, j) =>
      j !== i && other.posSet.size > g.posSet.size && g.positions.every(p => other.posSet.has(p))
    ));

  const groupOf = groups.map((_, i) => i);
  const find = (i: number): number => groupOf[i] === i ? i : (groupOf[i] = find(groupOf[i]));
  const union = (a: number, b: number) => { groupOf[find(a)] = find(b); };

  const posToGroup = new Map<number, number>();
  groups.forEach((g, gi) => { for (const p of g.positions) posToGroup.set(p, gi); });

  for (const rel of relations) {
    if (rel.relation === 'neighbor') {
      const ga = posToGroup.get(rel.pos1);
      // pos2 可能是数字或数组
      const pos2list = Array.isArray(rel.pos2) ? rel.pos2 : [rel.pos2];
      for (const p2 of pos2list) {
        const gb = posToGroup.get(p2);
        if (ga != null && gb != null) union(ga, gb);
      }
    }
  }

  const rootToColorIdx = new Map<number, number>();
  let colorCounter = 0;
  for (let i = 0; i < groups.length; i++) {
    const root = find(i);
    if (!rootToColorIdx.has(root)) rootToColorIdx.set(root, colorCounter++);
  }
  const totalGroups = rootToColorIdx.size;

  groups.forEach((g, groupIdx) => {
    const root = find(groupIdx);
    const cIdx = rootToColorIdx.get(root) ?? 0;
    for (const pos of g.positions) {
      const item = (() => {
        if (!v.display_segments) return null;
        for (const seg of v.display_segments) {
          const off = pos - seg.start_index;
          if (off >= 0 && off < seg.rule_items.length) return seg.rule_items[off];
        }
        return null;
      })();
      const tone = item?.tone ?? 'P';
      const palette = tone === 'Z' ? ZE_COLORS : PING_COLORS;
      const colorIdx = totalGroups > 1 ? cIdx % palette.length : 0;
      map.set(pos, palette[colorIdx]);
    }
  });

  for (const rel of relations) {
    if (rel.relation.startsWith('ye_')) {
      const pos2list = Array.isArray(rel.pos2) ? rel.pos2 : [rel.pos2];
      for (const p of pos2list) map.set(p, YE_COLOR);
    }
  }
  return map;
}

// ============================================================================
// Component
// ============================================================================


// ---- Section Date Input (matches MetadataPopover UX) ----

function SectionDateInput({ section, sectionIdx, board, dateFormat, dispatch }: {
  section: { id: string; sectionDate?: string; sectionDateHidden?: boolean };
  sectionIdx: number;
  board: { createdAt: number; updatedAt: number };
  dateFormat: 'Gregorian' | 'Lunar';
  dispatch: (action: any) => void;
}) {
  const [formatOpen, setFormatOpen] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const todayUTC8 = new Date(Date.now() + 8 * 3600_000);
  const todayStr = todayUTC8.toISOString().slice(0, 10);
  const todayLunar = (() => {
    try {
      const [y, m, d] = todayStr.split('-').map(Number);
      const lunar = Solar.fromYmd(y, m, d).getLunar();
      return `${lunar.getYearInGanZhi()}年${lunar.getMonthInChinese()}月${lunar.getDayInChinese()}`;
    } catch { return ''; }
  })();
  const placeholder = dateFormat === 'Gregorian' ? todayStr : todayLunar;

  const convertDate = (value: string, from: string, to: string): string => {
    if (!value.trim()) return value;
    try {
      if (to === 'Lunar' && from === 'Gregorian') {
        const match = value.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
        if (!match) return value;
        const solar = Solar.fromYmd(parseInt(match[1]), parseInt(match[2]), parseInt(match[3]));
        const lunar = solar.getLunar();
        return `${lunar.getYearInGanZhi()}年${lunar.getMonthInChinese()}月${lunar.getDayInChinese()}`;
      } else if (to === 'Gregorian' && from === 'Lunar') {
        return lunarToGregorian(value);
      }
    } catch {}
    return value;
  };

  return (
    <div>
      <div className="flex items-center gap-1.5 mb-0.5">
        <label className="text-[10px] text-[var(--text-secondary)]">日期</label>
        {!section.sectionDate && (
        <button
          className="text-[9px] text-[var(--text-muted)] hover:text-[var(--accent)] border border-[var(--border)] hover:border-[var(--accent)] rounded-full px-1.5 py-px transition-colors"
          onClick={() => {
            const val = dateFormat === 'Gregorian' ? todayStr : todayLunar;
            dispatch({ type: 'UPDATE_SECTION_META', sectionIndex: sectionIdx, field: 'sectionDate', value: val });
          }}
        >今天</button>
        )}
        <div className="relative">
          <button
            className="w-3.5 h-3.5 rounded-full flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--accent)] transition-colors"
            onClick={() => setInfoOpen(v => !v)}
          >
            <Info size={10} />
          </button>
          {infoOpen && (
            <>
            <div className="fixed inset-0 z-[9]" onClick={() => setInfoOpen(false)} />
            <div className="absolute left-0 bottom-full mb-1 z-10 bg-[var(--bg-card)] border border-[var(--border)] rounded-lg shadow-lg p-2 text-[10px] text-[var(--text-muted)] whitespace-nowrap">
              <div>创建：{new Date(board.createdAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' })}</div>
              <div>修改：{new Date(board.updatedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' })}</div>
            </div>
            </>
          )}
        </div>
      </div>
      <div className="flex gap-1.5">
        <input
          type="text"
          defaultValue={section.sectionDate || ''}
          key={`${section.id}-sdate-${section.sectionDate || ''}-${dateFormat}`}
          onBlur={e => dispatch({ type: 'UPDATE_SECTION_META', sectionIndex: sectionIdx, field: 'sectionDate', value: e.target.value.trim() })}
          onKeyDown={e => {
            if (e.key === 'Tab' && !section.sectionDate) {
              e.preventDefault();
              dispatch({ type: 'UPDATE_SECTION_META', sectionIndex: sectionIdx, field: 'sectionDate', value: placeholder });
            }
          }}
          placeholder={placeholder}
          className="flex-1 px-2 py-1 text-xs border border-[var(--border)] rounded bg-[var(--bg-input)] focus:outline-none focus:border-[var(--accent)]"
        />
        <div className="relative">
          <button
            className="flex items-center gap-0.5 px-1.5 py-1 text-[10px] border border-[var(--border)] rounded bg-[var(--bg-input)] hover:border-[var(--accent)] transition-colors"
            onClick={() => setFormatOpen(v => !v)}
          >
            <span>{dateFormat === 'Gregorian' ? '公历' : '农历'}</span>
            <ChevronDown size={8} className={`text-[var(--text-muted)] transition-transform ${formatOpen ? 'rotate-180' : ''}`} />
          </button>
          {formatOpen && (
            <>
              <div className="fixed inset-0 z-40" onClick={() => setFormatOpen(false)} />
              <div className="absolute right-0 bottom-full mb-1 z-50 border border-[var(--border)] rounded-lg overflow-hidden shadow-lg" style={{ backgroundColor: 'var(--bg-card)' }}>
                {(['Gregorian', 'Lunar'] as const).map(fmt => (
                  <button
                    key={fmt}
                    className={`w-full text-left px-3 py-1 text-xs whitespace-nowrap hover:bg-[var(--accent-light)] transition-colors ${fmt === dateFormat ? 'bg-[var(--accent-light)] text-[var(--accent)]' : ''}`}
                    onClick={() => {
                      if (fmt !== dateFormat && section.sectionDate) {
                        const converted = convertDate(section.sectionDate, dateFormat, fmt);
                        if (converted !== section.sectionDate) {
                          dispatch({ type: 'UPDATE_SECTION_META', sectionIndex: sectionIdx, field: 'sectionDate', value: converted });
                        }
                      }
                      dispatch({ type: 'UPDATE_METADATA', metadata: { dateFormat: fmt } });
                      setFormatOpen(false);
                    }}
                  >
                    {fmt === 'Gregorian' ? '公历' : '农历'}
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
      {section.sectionDate && (
        <button
          className="flex items-center gap-1 mt-1 text-[10px] text-[var(--text-muted)] hover:text-[var(--accent)] transition-colors"
          onClick={() => dispatch({ type: 'UPDATE_SECTION_META', sectionIndex: sectionIdx, field: 'sectionDateHidden', value: !section.sectionDateHidden })}
        >
          {section.sectionDateHidden ? <EyeOff size={10} /> : <Eye size={10} />}
          <span>{section.sectionDateHidden ? '导出时隐藏' : '导出时显示'}</span>
        </button>
      )}
    </div>
  );
}

export function GridEditor() {
  const { state, dispatch } = useBoardContext();
  const collab = useCollab();
  const board = useActiveBoard();
  const si = state.activeSectionIndex;
  const sec = board?.sections[si];

  const inputRef = useRef<HTMLInputElement>(null);
  const titleRef = useRef<HTMLTextAreaElement>(null);
  const titleComposingRef = useRef(false);
  const preComposeTitleRef = useRef('');
  const queuedRemoteTitleOpsRef = useRef<import('../lib/textOt').TextOp[]>([]);
  const hadTitleResyncRef = useRef(false);
  const [titleDraft, setTitleDraft] = useState(board?.title ?? '');
  const [cursor, setCursor] = useState(0);
  const [selectionEnd, setSelectionEnd] = useState<number | null>(null);
  const composingRef = useRef(false);
  const [scopeTick, setScopeTick] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);
  const [cellSize, setCellSize] = useState(DEFAULT_CELL);
  const [confirmDeleteSection, setConfirmDeleteSection] = useState<number | null>(null);
  const [confirmDeleteCouplet, setConfirmDeleteCouplet] = useState<number | null>(null);
  const [immersiveHint, setImmersiveHint] = useState<number | null>(null);
  const [inputFocused, setInputFocused] = useState(true);
  // 点击创作区外可聚焦控件时不夺走隐藏输入的焦点（click 照常触发）
  usePinEditorFocus(containerRef, inputRef, !!board);
  const hintTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [punctPickerAt, setPunctPickerAt] = useState<number | null>(null);
  const [auxPickerAt, setAuxPickerAt] = useState<number | null>(null);
  const [confirmClearPunct, setConfirmClearPunct] = useState<number | null>(null);
  const auxTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [sectionMetaOpen, setSectionMetaOpen] = useState<number | null>(null);
  const [gridWidth, setGridWidth] = useState<number>(0);

  // Measure grid width for metadata area alignment (max child row width)
  useEffect(() => {
    if (sectionMetaOpen == null) return;
    const el = containerRef.current?.querySelector(`[data-section="${sectionMetaOpen}"]`) as HTMLElement | null;
    if (!el) return;
    let maxW = 0;
    for (const child of el.children) {
      maxW = Math.max(maxW, (child as HTMLElement).offsetWidth);
    }
    if (maxW > 0) setGridWidth(maxW);
  }, [sectionMetaOpen, si]);

  const enterImmersive = useCallback((sectionIdx: number) => {
    dispatch({ type: 'TOGGLE_IMMERSIVE', sectionIndex: sectionIdx });
    track('toggle_immersive');
    setImmersiveHint(sectionIdx);
    clearTimeout(hintTimerRef.current);
    hintTimerRef.current = setTimeout(() => setImmersiveHint(null), 3000);
  }, [dispatch]);

  const exitImmersive = useCallback((sectionIdx: number) => {
    dispatch({ type: 'TOGGLE_IMMERSIVE', sectionIndex: sectionIdx });
    setImmersiveHint(null);
  }, [dispatch]);
  const pendingCursorRef = useRef<number | null>(null);
  const cursorRef = useRef(cursor);
  cursorRef.current = cursor;

  const { failed: validationFailed, retry: retryValidation } = useValidation();

  // 联句模式：每秒刷新一次锁剩余时间（仅存在活跃锁时开启）
  useEffect(() => {
    if (!collab.isCollab || collab.scopes.length === 0) return;
    const t = setInterval(() => setScopeTick(v => v + 1), 1000);
    return () => clearInterval(t);
  }, [collab.isCollab, collab.scopes.length]);

  // 联句模式：上报本地光标位置（half-shared 感知层）
  useEffect(() => {
    if (!collab.isCollab) return;
    collab.sendCursor(inputFocused ? cursor : null);
  }, [collab.isCollab, collab.sendCursor, cursor, inputFocused]);

  // 联句模式：标题受控草稿与远端 OT 同步（保留 IME 组合态与光标位置）
  useEffect(() => {
    if (!collab.isCollab || titleComposingRef.current) return;
    setTitleDraft(board?.title ?? '');
    if (titleRef.current) {
      autoGrowTitle(titleRef.current);
    }
  }, [collab.isCollab, board?.title]);

  useEffect(() => {
    if (!collab.isCollab) return;
    return collab.subscribeRemoteTitleOp((event) => {
      if (titleComposingRef.current) {
        // IME 组合期间暂存远端 Op，待 onCompositionEnd 时 transform 合并，绝不抹除他人修改
        if (event.kind === 'op') {
          queuedRemoteTitleOpsRef.current.push(event.op);
        } else {
          hadTitleResyncRef.current = true;
        }
        return;
      }
      const el = titleRef.current;
      if (!el) return;
      if (event.kind === 'resync') {
        setTitleDraft(event.nextTitle);
        requestAnimationFrame(() => { if (titleRef.current) autoGrowTitle(titleRef.current); });
        return;
      }
      const isFocused = document.activeElement === el;
      const oldVal = el.value;
      const startCp = isFocused ? utf16ToCodePointIndex(oldVal, el.selectionStart ?? 0) : 0;
      const endCp = isFocused ? utf16ToCodePointIndex(oldVal, el.selectionEnd ?? 0) : 0;
      const nextStartCp = transformCursor(startCp, event.op);
      const nextEndCp = transformCursor(endCp, event.op);
      setTitleDraft(event.nextTitle);
      requestAnimationFrame(() => {
        if (!titleRef.current) return;
        if (isFocused) {
          const s = codePointToUtf16Index(event.nextTitle, nextStartCp);
          const e = codePointToUtf16Index(event.nextTitle, nextEndCp);
          titleRef.current.setSelectionRange(s, e);
        }
        autoGrowTitle(titleRef.current);
      });
    });
  }, [collab.isCollab, collab.subscribeRemoteTitleOp]);

  // 联句模式：按字格下标聚合远程在线光标
  const remoteCursorsByIdx = useMemo(() => {
    const map = new Map<number, AuthorStamp[]>();
    if (!collab.isCollab) return map;
    const selfId = collab.self?.id;
    const presenceById = new Map(collab.presence.map(u => [u.id, u]));
    for (const [pid, idx] of Object.entries(collab.cursors)) {
      if (pid === selfId || idx == null) continue;
      const prof = presenceById.get(pid) ?? collab.snapshot?.authorProfiles[pid];
      if (!prof) continue;
      const arr = map.get(idx);
      if (arr) arr.push(prof);
      else map.set(idx, [prof]);
    }
    return map;
  }, [collab.isCollab, collab.self?.id, collab.presence, collab.cursors, collab.snapshot?.authorProfiles]);

  const pickerRef = useRef<HTMLDivElement>(null);
  const blurTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const closePickers = useCallback(() => { setPunctPickerAt(null); setAuxPickerAt(null); setConfirmClearPunct(null); }, []);

  // Close pickers on outside mousedown (instant, no delay)
  useEffect(() => {
    if (punctPickerAt == null && auxPickerAt == null) return;
    const handler = (e: MouseEvent) => {
      if (pickerRef.current?.contains(e.target as Node)) return;
      closePickers();
    };
    document.addEventListener('mousedown', handler, true);
    return () => document.removeEventListener('mousedown', handler, true);
  }, [punctPickerAt, auxPickerAt, closePickers]);

  // Desktop: auto-close on blur 0.5s (aux picker only, not punct picker)
  const startBlurTimer = useCallback(() => {
    if (punctPickerAt != null) return;
    clearTimeout(blurTimerRef.current);
    blurTimerRef.current = setTimeout(closePickers, 500);
  }, [closePickers, punctPickerAt]);
  const cancelBlurTimer = useCallback(() => { clearTimeout(blurTimerRef.current); }, []);

  // Compute popup position relative to the section's positioned ancestor
  const getPickerPos = useCallback((gi: number) => {
    const sectionEl = containerRef.current?.querySelector(`[data-section="${si}"]`) as HTMLElement | null;
    const el = sectionEl?.querySelector(`[data-charbox="${gi}"]`) as HTMLElement | null;
    if (!el) return { top: 0, left: 0, arrowOffset: 0 };
    const wrap = el.closest('[data-section-wrap]') as HTMLElement | null;
    if (!wrap) return { top: 0, left: 0, arrowOffset: 0 };
    const elRect = el.getBoundingClientRect();
    const wRect = wrap.getBoundingClientRect();
    const targetX = elRect.left - wRect.left + elRect.width / 2;
    const wrapW = wrap.offsetWidth;
    const popupHalf = 110;
    const pad = 8;
    const clampedX = Math.max(popupHalf + pad, Math.min(wrapW - popupHalf - pad, targetX));
    return {
      top: elRect.bottom - wRect.top + 4,
      left: clampedX,
      arrowOffset: targetX - clampedX,
    };
  }, [si]);

  // Position for punct picker: arrow points at the punctuation mark (right of char + aux closing marks)
  const getPunctPickerPos = useCallback((gi: number) => {
    const sectionEl = containerRef.current?.querySelector(`[data-section="${si}"]`) as HTMLElement | null;
    const cellEl = sectionEl?.querySelector(`[data-gi="${gi}"]`) as HTMLElement | null;
    const charEl = sectionEl?.querySelector(`[data-charbox="${gi}"]`) as HTMLElement | null;
    if (!cellEl || !charEl) return { top: 0, left: 0, arrowOffset: 0 };
    const wrap = cellEl.closest('[data-section-wrap]') as HTMLElement | null;
    if (!wrap) return { top: 0, left: 0, arrowOffset: 0 };
    const cellRect = cellEl.getBoundingClientRect();
    const charRect = charEl.getBoundingClientRect();
    const wRect = wrap.getBoundingClientRect();
    const targetX = cellRect.right - wRect.left - (cellRect.right - charRect.right) / 2;
    const wrapW = wrap.offsetWidth;
    const popupHalf = 110;
    const pad = 8;
    const clampedX = Math.max(popupHalf + pad, Math.min(wrapW - popupHalf - pad, targetX));
    return {
      top: charRect.bottom - wRect.top + 4,
      left: clampedX,
      arrowOffset: targetX - clampedX,
    };
  }, [si]);

  // Reset cursor on board/section switch
  useEffect(() => {
    const target = pendingCursorRef.current;
    if (target != null) {
      setCursor(target);
      pendingCursorRef.current = null;
    } else {
      setCursor(0);
    }
    // 切换画板/分组后恢复光标高亮（不主动 focus——移动端避免键盘自动弹出，
    // 焦点与光标已解耦：打字时点格子即 focus，浏览时高亮常驻）
    setInputFocused(true);
    setSelectionEnd(null);
    setConfirmDeleteCouplet(null);
    requestAnimationFrame(() => {
      const gi = target ?? 0;
      const cell = containerRef.current?.querySelector(
        `[data-section="${si}"] [data-gi="${gi}"]`,
      ) as HTMLElement | null;
      cell?.scrollIntoView({ block: 'nearest' });
    });
  }, [state.activeBoardId, si]);

  // Register insert-char callback for active section
  useEffect(() => {
    if (!board || !sec) return;

    const fn = (text: string, mode: 'forward' | 'backward' | 'pair' = 'forward') => {
      const cur = cursorRef.current;
      const chars = [...text].filter(c => /[\u4e00-\u9fff]/.test(c));
      if (chars.length === 0) return;

      // 填入完成后把创作焦点移到「末字后一位」并滚动可见：
      //   - forward / pair（对语同位并入）：从当前格 N 起连续填 k 字，
      //     末字 N+k-1 → 光标 N+k（=N+1 语义），不再计算对句相对位置
      //   - backward：以 N 为末位往前填（词末联想 N-n…N）→ 末字停在 N → 光标 N+1
      let next: number | null = null;
      let focus = true;
      if (mode === 'forward' || mode === 'pair') {
        let pos = cur;
        for (const ch of chars) {
          if (pos >= sec.charCount) break;
          dispatch({ type: 'UPDATE_CHAR', index: pos, char: ch });
          pos++;
        }
        next = Math.min(pos, sec.charCount - 1);
      } else if (mode === 'backward') {
        const endPos = cur;
        const startPos = endPos - chars.length + 1;
        let wroteLast = false;
        for (let i = 0; i < chars.length; i++) {
          const pos = startPos + i;
          if (pos < 0 || pos >= sec.charCount) continue;
          dispatch({ type: 'UPDATE_CHAR', index: pos, char: chars[i] });
          wroteLast = pos === endPos;
        }
        next = wroteLast ? Math.min(endPos + 1, sec.charCount - 1) : cur;
      }
      if (next != null) {
        setCursor(next);
        setSelectionEnd(null);
      }
      if (focus) {
        focusInput();
        requestAnimationFrame(() => {
          const cell = containerRef.current?.querySelector(
            `[data-section="${si}"] [data-gi="${next ?? cur}"]`,
          ) as HTMLElement | null;
          cell?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        });
      }
    };
    dispatch({ type: 'SET_INSERT_FN', fn });
    return () => { dispatch({ type: 'SET_INSERT_FN', fn: null }); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [board?.id, sec?.charCount, board?.genre, si]);

  // --- Pre-compute values needed by hooks below ---
  const genre = board?.genre ?? 'Shi';
  const charCount = sec?.charCount ?? 0;
  const poemChars = sec?.poemChars ?? [];
  const sentenceLen = genre === 'Shi' && charCount > 0 ? getShiSentenceLen(sec?.ruleName ?? '', charCount) : 0;
  const fallbackSegments = genre === 'Ci'
    ? state.validations.find(v => v?.display_segments)?.display_segments
    : undefined;
  const activeValidation = state.validations[si] ?? null;
  const activeLines = computeLines(charCount, genre, sec?.ruleName ?? '', activeValidation?.display_segments ?? fallbackSegments);

  // 删联或撤销后防止光标越界
  useEffect(() => {
    if (charCount > 0 && cursor >= charCount) {
      setCursor(charCount - 1);
    }
  }, [charCount, cursor]);

  // Cell size (adaptive to container width)
  const hasAvatarTrack = !!sec && genre === 'Shi' && isPailvRule(sec.ruleName) && (
    collab.isCollab || (Array.isArray(sec.charAuthors) && sec.charAuthors.some(Boolean))
  );
  useEffect(() => {
    const el = containerRef.current;
    if (!el || activeLines.length === 0) return;
    const measure = () => {
      // 若带首句前/每联末头像，先从可用宽度中预扣固定双侧槽宽，避免 360px 窄屏溢出
      const avatarReserve = hasAvatarTrack ? 96 : 0;
      const containerW = Math.max(160, el.clientWidth - 8 - avatarReserve);
      let maxRowW = 0;
      for (const row of activeLines) {
        let rowW = row.length * DEFAULT_CELL;
        if (genre === 'Shi' && sentenceLen > 0) {
          rowW += Math.floor(row.length / sentenceLen) * PUNCT_WIDTH + SEP_WIDTH;
        } else {
          rowW += Math.ceil(row.length * 0.2) * PUNCT_WIDTH;
        }
        if (rowW > maxRowW) maxRowW = rowW;
      }
      setCellSize(maxRowW <= containerW ? DEFAULT_CELL : Math.max(16, Math.floor(DEFAULT_CELL * containerW / maxRowW)));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeLines.length, genre, sentenceLen, hasAvatarTrack]);

  // Selection range
  const selStart = selectionEnd != null ? Math.min(cursor, selectionEnd) : null;
  const selEnd = selectionEnd != null ? Math.max(cursor, selectionEnd) : null;
  const selectedIndices = new Set<number>();
  if (selStart != null && selEnd != null) {
    for (let i = selStart; i <= selEnd; i++) selectedIndices.add(i);
  }

  // Multi-select → pair query (Shi only)
  useEffect(() => {
    if (selStart == null || selEnd == null || genre !== 'Shi' || sentenceLen <= 0) return;
    const len = selEnd - selStart + 1;
    if (len < 1 || len > 4) return;
    if (Math.floor(selStart / sentenceLen) !== Math.floor(selEnd / sentenceLen)) return;
    const text = poemChars.slice(selStart, selEnd + 1).filter(c => c !== PLACEHOLDER).join('');
    if (text.length !== len) return;
    // 填入不再按对句相对位置定位：仅把选中文本送给字典做对语搜索，
    // 点击结果一律从当前焦点起填（forward）
    dispatch({ type: 'SET_PAIR_QUERY', payload: { text } });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selStart, selEnd]);

  const focusInput = useCallback(() => { inputRef.current?.focus({ preventScroll: true }); }, []);

  // --- Early return ---
  if (!board || board.sections.length === 0) return null;

  const multiSection = board.sections.length > 1;
  const cellW = cellSize;
  const charBoxSize = cellSize - 2;
  const fontSize = Math.max(10, Math.round(charBoxSize * 0.68));
  const punctW = Math.round(PUNCT_WIDTH * (cellSize / DEFAULT_CELL));
  const sepW = Math.round(SEP_WIDTH * (cellSize / DEFAULT_CELL));
  const candidateSize = Math.max(16, cellSize - 6);

  // --- IME handlers ---
  const handleCompositionStart = () => { composingRef.current = true; };
  const handleCompositionEnd = () => { composingRef.current = false; flushInput(); };

  const flushInput = () => {
    const inp = inputRef.current;
    if (!inp) return;
    const val = inp.value;
    inp.value = '';
    if (!val) return;
    let cur = cursor;
    let lastCharIdx = -1;
    setSelectionEnd(null);
    for (const ch of val) {
      if (/[\u4e00-\u9fff\u3400-\u4dbf]/.test(ch) && cur < charCount) {
        dispatch({ type: 'UPDATE_CHAR', index: cur, char: ch });
        lastCharIdx = cur;
        cur = Math.min(cur + 1, charCount - 1);
      } else if (ch === '□' && cur < charCount) {
        // 导出文本中的空位占位符：跳过不写入，保持后续字位不错位
        cur = Math.min(cur + 1, charCount - 1);
      } else if (/[，。、；：？！]/.test(ch) && lastCharIdx >= 0) {
        dispatch({ type: 'SET_PUNCT_OVERRIDE', index: lastCharIdx, punct: ch });
      }
    }
    setCursor(cur);
  };

  const handleInput = () => { if (!composingRef.current) flushInput(); };

  const computeEffectiveCharCount = (startIdx: number, text: string): number => {
    let slotCount = 0;
    for (const ch of text) {
      if (/[\u4e00-\u9fff\u3400-\u4dbf]/.test(ch) || ch === PLACEHOLDER) slotCount++;
    }
    let effective = charCount;
    if (genre === 'Shi' && sec && isPailvRule(sec.ruleName) && sentenceLen > 0) {
      const needed = startIdx + slotCount;
      if (needed > effective) {
        const coupletLen = sentenceLen * 2;
        const targetCouplets = Math.min(PAILV_MAX_COUPLETS, Math.ceil(needed / coupletLen));
        effective = Math.max(effective, targetCouplets * coupletLen);
      }
    }
    return effective;
  };

  const handlePaste = (e: React.ClipboardEvent) => {
    const text = e.clipboardData.getData('text/plain');
    if (!text) return;
    if (isMarkdownPaste(text)) {
      e.preventDefault();
      try {
        const parsed = parseMarkdownPaste(text);
        if (parsed.sections.length > 0 || parsed.title) {
          dispatch({ type: 'IMPORT_MARKDOWN', payload: parsed });
          if (parsed.title) {
            const ti = containerRef.current?.querySelector('input[placeholder]') as HTMLInputElement | null;
            if (ti) ti.value = parsed.title;
          }
          return;
        }
      } catch { /* fall through to plain paste */ }
    }
    e.preventDefault();
    setSelectionEnd(null);
    const effectiveCount = computeEffectiveCharCount(cursor, text);
    let slotCount = 0;
    for (const ch of text) {
      if (/[\u4e00-\u9fff\u3400-\u4dbf]/.test(ch) || ch === PLACEHOLDER) slotCount++;
    }
    dispatch({ type: 'PASTE_CHARS', startIndex: cursor, text, autoExpand: true });
    if (effectiveCount > 0) {
      setCursor(Math.min(cursor + slotCount, effectiveCount - 1));
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (composingRef.current) return;

    // Bulk delete (multi-select)
    if ((e.key === 'Backspace' || e.key === 'Delete') && selectionEnd != null) {
      e.preventDefault();
      const s = Math.min(cursor, selectionEnd);
      const ed = Math.max(cursor, selectionEnd);
      for (let i = s; i <= ed; i++) dispatch({ type: 'UPDATE_CHAR', index: i, char: PLACEHOLDER });
      setCursor(s);
      setSelectionEnd(null);
      dispatch({ type: 'SET_PAIR_QUERY', payload: null });
      return;
    }

    if (e.key === 'Backspace') {
      e.preventDefault();
      if (poemChars[cursor] !== PLACEHOLDER) {
        dispatch({ type: 'UPDATE_CHAR', index: cursor, char: PLACEHOLDER });
      } else if (cursor > 0) {
        dispatch({ type: 'UPDATE_CHAR', index: cursor - 1, char: PLACEHOLDER });
        setCursor(cursor - 1);
      }
    } else if (e.key === 'ArrowLeft') {
      if (cursor > 0) {
        setCursor(c => c - 1);
      } else if (si > 0) {
        pendingCursorRef.current = board.sections[si - 1].charCount - 1;
        dispatch({ type: 'SET_ACTIVE_SECTION', sectionIndex: si - 1 });
      }
      setSelectionEnd(null);
    } else if (e.key === 'ArrowRight') {
      if (cursor < charCount - 1) {
        setCursor(c => c + 1);
      } else if (si < board.sections.length - 1) {
        pendingCursorRef.current = 0;
        dispatch({ type: 'SET_ACTIVE_SECTION', sectionIndex: si + 1 });
      }
      setSelectionEnd(null);
    } else if (e.key === 'ArrowUp') {
      const sLines = activeLines;
      for (let li = 0; li < sLines.length; li++) {
        const ci = sLines[li].indexOf(cursor);
        if (ci !== -1) {
          if (li > 0) {
            setCursor(sLines[li - 1][Math.min(ci, sLines[li - 1].length - 1)]);
          } else if (si > 0) {
            const prevSec = board.sections[si - 1];
            const prevV = state.validations[si - 1] ?? null;
            const prevLines = computeLines(prevSec.charCount, genre, prevSec.ruleName, prevV?.display_segments ?? fallbackSegments);
            if (prevLines.length > 0) {
              const lastRow = prevLines[prevLines.length - 1];
              pendingCursorRef.current = lastRow[Math.min(ci, lastRow.length - 1)];
              dispatch({ type: 'SET_ACTIVE_SECTION', sectionIndex: si - 1 });
            }
          }
          break;
        }
      }
    } else if (e.key === 'ArrowDown') {
      const sLines = activeLines;
      for (let li = 0; li < sLines.length; li++) {
        const ci = sLines[li].indexOf(cursor);
        if (ci !== -1) {
          if (li < sLines.length - 1) {
            setCursor(sLines[li + 1][Math.min(ci, sLines[li + 1].length - 1)]);
          } else if (si < board.sections.length - 1) {
            const nextSec = board.sections[si + 1];
            const nextV = state.validations[si + 1] ?? null;
            const nextLines = computeLines(nextSec.charCount, genre, nextSec.ruleName, nextV?.display_segments ?? fallbackSegments);
            if (nextLines.length > 0) {
              pendingCursorRef.current = nextLines[0][Math.min(ci, nextLines[0].length - 1)];
              dispatch({ type: 'SET_ACTIVE_SECTION', sectionIndex: si + 1 });
            }
          }
          break;
        }
      }
    }
  };

  const handleTitleBlur = (e: React.FocusEvent<HTMLTextAreaElement>) => {
    const val = e.target.value.trim();
    if (val && val !== board.title) dispatch({ type: 'UPDATE_TITLE', title: val });
  };

  const handleTitlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const text = e.clipboardData.getData('text/plain');
    if (!text) return;

    if (isMarkdownPaste(text)) {
      e.preventDefault();
      try {
        const parsed = parseMarkdownPaste(text);
        if (parsed.sections.length > 0 || parsed.title) {
          dispatch({ type: 'IMPORT_MARKDOWN', payload: parsed });
          if (parsed.title) (e.target as HTMLTextAreaElement).value = parsed.title;
        }
      } catch { /* fall through */ }
      return;
    }

    if (text.includes('\n')) {
      e.preventDefault();
      const [first, ...rest] = text.split(/\r?\n/);
      const title = first.trim();
      if (title) {
        dispatch({ type: 'UPDATE_TITLE', title });
        (e.target as HTMLTextAreaElement).value = title;
      }
      const body = rest.map(l => l.trim()).filter(Boolean);
      if (body.length > 0) {
        const raw = body.join('').replace(/[，。、；：？！「」《》""'']/g, '');
        const effectiveCount = computeEffectiveCharCount(cursor, raw);
        let slotCount = 0;
        for (const ch of raw) {
          if (/[\u4e00-\u9fff\u3400-\u4dbf]/.test(ch)) slotCount++;
        }
        dispatch({ type: 'PASTE_CHARS', startIndex: cursor, text: raw, autoExpand: true, skipPunct: true });
        if (effectiveCount > 0) {
          setCursor(Math.min(cursor + slotCount, effectiveCount - 1));
        }
      }
    }
  };

  return (
    <div
      className="w-full relative"
      onClick={() => { setInputFocused(false); setConfirmDeleteCouplet(null); inputRef.current?.blur(); }}
      ref={containerRef}
    >
      {/* Board title */}
      <div className="flex flex-col items-center mb-4" onClick={e => e.stopPropagation()}>
        {collab.isCollab ? (
          <textarea
            ref={(el) => { titleRef.current = el; if (el) autoGrowTitle(el); }}
            rows={1}
            className="text-lg font-semibold text-center bg-transparent outline-none border-b border-dashed border-[var(--grid-empty-border)] focus:border-[var(--accent)] pb-1 w-full max-w-64 text-[var(--text)] placeholder:text-[var(--text-muted)] resize-none overflow-hidden leading-snug"
            value={titleDraft}
            placeholder="点击输入标题..."
            onCompositionStart={e => {
              titleComposingRef.current = true;
              preComposeTitleRef.current = e.currentTarget.value;
              queuedRemoteTitleOpsRef.current = [];
              hadTitleResyncRef.current = false;
            }}
            onCompositionEnd={e => {
              titleComposingRef.current = false;
              const committedVal = e.currentTarget.value;
              const merged = collab.commitTitleComposition(
                preComposeTitleRef.current,
                committedVal,
                queuedRemoteTitleOpsRef.current,
                hadTitleResyncRef.current,
              );
              queuedRemoteTitleOpsRef.current = [];
              hadTitleResyncRef.current = false;
              setTitleDraft(merged);
              autoGrowTitle(e.currentTarget);
            }}
            onChange={e => {
              const val = e.currentTarget.value;
              setTitleDraft(val);
              if (!titleComposingRef.current) {
                collab.editTitleLocal(val);
              }
              autoGrowTitle(e.currentTarget);
            }}
            onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) e.currentTarget.blur(); }}
            onMouseDown={(e) => {
              const anyImmersive = board.sections.findIndex(s => s.immersive);
              if (anyImmersive >= 0 && !multiSection) {
                e.preventDefault();
                exitImmersive(anyImmersive);
              }
            }}
          />
        ) : (
        <textarea
          ref={(el) => { if (el) autoGrowTitle(el); }}
          rows={1}
          className="text-lg font-semibold text-center bg-transparent outline-none border-b border-dashed border-[var(--grid-empty-border)] focus:border-[var(--accent)] pb-1 w-full max-w-64 text-[var(--text)] placeholder:text-[var(--text-muted)] resize-none overflow-hidden leading-snug"
          defaultValue={board.title}
          key={board.id + '-title'}
          placeholder="点击输入标题..."
          onBlur={handleTitleBlur}
          onPaste={handleTitlePaste}
          onInput={e => autoGrowTitle(e.currentTarget)}
          onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) e.currentTarget.blur(); }}
          onMouseDown={(e) => {
            const anyImmersive = board.sections.findIndex(s => s.immersive);
            if (anyImmersive >= 0 && !multiSection) {
              e.preventDefault();
              exitImmersive(anyImmersive);
            }
          }}
        />
        )}
        {!multiSection && (
          <div className="flex items-center justify-center mt-1.5 h-5">
            {board.sections[0]?.immersive ? (
              <span className="text-xs text-[var(--text-muted)] transition-opacity duration-500" style={{ opacity: immersiveHint === 0 ? 1 : 0 }}>
                点击标题退出沉浸模式
              </span>
            ) : (
              <>
                <span className="w-5 shrink-0" />
                <span className="text-xs text-[var(--text-muted)]">
                  {activeValidation?.closest_rule?.name ?? (genre === 'Shi' ? '诗' : '词')}
                </span>
                <button
                  className="w-5 h-5 rounded flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--accent)] hover:bg-[var(--accent-light)] transition-colors shrink-0 ml-0.5"
                  onClick={(e) => { e.stopPropagation(); enterImmersive(0); }}
                  title="沉浸模式"
                >
                  <Eye size={12} />
                </button>
              </>
            )}
          </div>
        )}
      </div>

      {/* Sections */}
      {board.sections.map((section, sectionIdx) => {
        const sV = state.validations[sectionIdx] ?? null;
        const sSegs = sV?.display_segments ?? fallbackSegments;
        const sLines = computeLines(section.charCount, genre, section.ruleName, sSegs);
        const sSL = genre === 'Shi' ? getShiSentenceLen(section.ruleName, section.charCount) : 0;
        const isPailv = genre === 'Shi' && isPailvRule(section.ruleName);
        const coupletLen = sSL * 2;
        const coupletCount = coupletLen > 0 ? Math.floor(section.charCount / coupletLen) : 0;
        const sErrorSet = new Set((sV?.errors ?? []).map(e => e.position));
        const sRhymeSet = new Set(sV?.rhyme_positions ?? []);
        const sColorMap = buildRhymeColorMap(sV);
        const isActive = sectionIdx === si;
        const ciLoading = genre === 'Ci' && sLines.length === 0;
        const sRuleName = sV?.closest_rule?.name ?? '';

        return (
          <div key={section.id} data-section-wrap className={`relative ${sectionIdx > 0 ? 'mt-5 pt-5 border-t border-dashed border-[var(--border)]' : ''}`}
            onPointerDownCapture={(e) => {
              if ((e.target as HTMLElement).closest('[data-move-btn]')) return;
              if (!isActive) dispatch({ type: 'SET_ACTIVE_SECTION', sectionIndex: sectionIdx });
            }}>
            {/* Section header (multi-section) */}
            {multiSection && (
              <div className={`flex items-center mb-3 px-1 ${section.immersive ? 'justify-center' : ''}`} onClick={e => e.stopPropagation()}>
                {!section.immersive && <div className="flex-1" />}
                <div className="flex items-center gap-1.5 relative">
                  <input
                    className={`text-sm text-center bg-transparent outline-none border-b border-dashed border-transparent focus:border-[var(--accent)] placeholder:text-[var(--text-muted)] w-24 transition-colors ${isActive ? 'text-[var(--accent)]' : 'text-[var(--text-secondary)]'}`}
                    defaultValue={section.title}
                    key={section.id + '-stitle'}
                    placeholder={`其${ORDINALS[sectionIdx] ?? sectionIdx + 1}`}
                    onBlur={(e) => dispatch({ type: 'UPDATE_SECTION_TITLE', sectionIndex: sectionIdx, title: e.target.value.trim() })}
                    onMouseDown={(e) => {
                      if (section.immersive) {
                        e.preventDefault();
                        exitImmersive(sectionIdx);
                      }
                    }}
                  />
                  {section.immersive ? (
                    <span className="absolute left-full ml-2 text-xs text-[var(--text-muted)] transition-opacity duration-500 whitespace-nowrap pointer-events-none" style={{ opacity: immersiveHint === sectionIdx ? 1 : 0 }}>
                      点击小标题退出沉浸模式
                    </span>
                  ) : (
                    sRuleName && <span className="text-xs text-[var(--text-muted)]">{sRuleName}</span>
                  )}
                </div>
                {!section.immersive && (
                <div className="flex-1 flex justify-end gap-0.5">
                      <button
                        className="w-5 h-5 rounded flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--accent)] disabled:opacity-0 transition-colors"
                        disabled={sectionIdx === 0}
                        onClick={(e) => { e.stopPropagation(); dispatch({ type: 'MOVE_SECTION', sectionIndex: sectionIdx, direction: 'up' }); track('move_section', { direction: 'up' }); }}
                        title="上移"
                        data-move-btn
                      >
                        <ChevronUp size={12} />
                      </button>
                      <button
                        className="w-5 h-5 rounded flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--accent)] disabled:opacity-0 transition-colors"
                        disabled={sectionIdx === board.sections.length - 1}
                        onClick={(e) => { e.stopPropagation(); dispatch({ type: 'MOVE_SECTION', sectionIndex: sectionIdx, direction: 'down' }); track('move_section', { direction: 'down' }); }}
                        title="下移"
                        data-move-btn
                      >
                        <ChevronDown size={12} />
                      </button>
                      <button
                        className={`w-5 h-5 rounded flex items-center justify-center transition-colors ${sectionMetaOpen === sectionIdx ? 'text-[var(--accent)] bg-[var(--accent-light)]' : 'text-[var(--text-muted)] hover:text-[var(--accent)] hover:bg-[var(--accent-light)]'}`}
                        onClick={(e) => { e.stopPropagation(); setSectionMetaOpen(sectionMetaOpen === sectionIdx ? null : sectionIdx); }}
                        title="本首注释"
                      >
                        <ScrollText size={12} />
                      </button>
                      <button
                        className="w-5 h-5 rounded flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--accent)] hover:bg-[var(--accent-light)] transition-colors"
                        onClick={(e) => { e.stopPropagation(); enterImmersive(sectionIdx); }}
                        title="沉浸模式"
                      >
                        <Eye size={12} />
                      </button>
                      <button
                        className="w-5 h-5 rounded flex items-center justify-center text-[var(--text-muted)] hover:text-rose-500 hover:bg-rose-50 transition-colors"
                        onClick={(e) => {
                          e.stopPropagation();
                          const hasContent = section.poemChars.some(c => c !== PLACEHOLDER);
                          if (hasContent) {
                            setConfirmDeleteSection(sectionIdx);
                          } else {
                            dispatch({ type: 'DELETE_SECTION', sectionIndex: sectionIdx }); track('delete_section');
                          }
                        }}
                        title="删除"
                      >
                        <X size={12} />
                      </button>
                </div>
                )}
              </div>
            )}

            {/* 删除确认遮罩 */}
            {confirmDeleteSection === sectionIdx && (
              <div className="absolute inset-0 rounded-lg backdrop-blur-sm flex items-center justify-center gap-3 z-20" style={{ backgroundColor: 'color-mix(in srgb, var(--bg-card) 70%, transparent)' }}>
                <button
                  className="px-3 py-1 text-xs rounded-md border border-[var(--grid-empty-border)] text-[var(--text-secondary)] hover:bg-[var(--accent-light)]"
                  onClick={() => setConfirmDeleteSection(null)}
                >
                  取消
                </button>
                <button
                  className="px-3 py-1 text-xs rounded-md bg-red-500 text-white hover:bg-red-600"
                  onClick={() => { dispatch({ type: 'DELETE_SECTION', sectionIndex: sectionIdx }); track('delete_section'); setConfirmDeleteSection(null); }}
                >
                  删除
                </button>
              </div>
            )}

            {/* Per-section 编号 + 序（正文上方） */}
            {multiSection && sectionMetaOpen === sectionIdx && !section.immersive && (
              <div className="mb-2 mx-auto max-h-32 overflow-y-auto space-y-2" style={gridWidth ? { width: gridWidth } : undefined} onClick={e => e.stopPropagation()}>
                {localStorage.getItem('fangcun_legacy_id') === '1' && (
                <div>
                  <label className="text-[10px] text-[var(--text-secondary)] mb-0.5 block">编号</label>
                  <input
                    type="text"
                    defaultValue={section.sectionLegacyId || ''}
                    key={`${section.id}-slegacy`}
                    onBlur={e => dispatch({ type: 'UPDATE_SECTION_META', sectionIndex: sectionIdx, field: 'sectionLegacyId', value: e.target.value.trim() })}
                    placeholder="本首编号"
                    className="w-full px-2 py-1 text-xs border border-[var(--border)] rounded bg-[var(--bg-input)] focus:outline-none focus:border-[var(--accent)]"
                  />
                </div>
                )}
                <div>
                  <label className="text-[10px] text-[var(--text-secondary)] mb-0.5 block">序</label>
                  <textarea
                    defaultValue={section.sectionPreface || ''}
                    key={`${section.id}-spreface`}
                    onBlur={e => dispatch({ type: 'UPDATE_SECTION_META', sectionIndex: sectionIdx, field: 'sectionPreface', value: e.target.value.trim() })}
                    placeholder="本首序言"
                    rows={2}
                    className="w-full px-2 py-1 text-xs border border-[var(--border)] rounded bg-[var(--bg-input)] focus:outline-none focus:border-[var(--accent)] resize-none"
                  />
                </div>
              </div>
            )}

            {/* Ci loading / 加载失败 */}
            {ciLoading && !(isActive && validationFailed) && (
              <div className="flex flex-col items-center py-8 gap-3">
                <div className="w-5 h-5 border-2 border-[var(--grid-empty-border)] border-t-[var(--accent)] rounded-full animate-spin" />
                <div className="text-xs text-[var(--text-muted)]">加载词谱...</div>
              </div>
            )}
            {ciLoading && isActive && validationFailed && (
              <div className="flex flex-col items-center py-8 gap-2">
                <div className="text-xs text-[var(--text-muted)]">词谱加载失败，请检查网络后重试</div>
                <button
                  className="px-3 py-1 text-xs rounded-md border border-[var(--border)] text-[var(--text-secondary)] hover:text-[var(--accent)] hover:bg-[var(--accent-light)]"
                  onClick={retryValidation}
                >
                  重试
                </button>
              </div>
            )}

            {/* Grid */}
            {!ciLoading && (() => {
              const showAvatars = !section.immersive && isPailv && sSL > 0 && (
                collab.isCollab || (Array.isArray(section.charAuthors) && section.charAuthors.some(Boolean))
              );
              const segAvatars = showAvatars
                ? computeSegmentAvatarGroups(
                    section.poemChars,
                    section.charAuthors,
                    section.authorProfiles,
                    sSL,
                    section.charCount,
                  )
                : [];
              const avatarSize = Math.max(14, Math.min(20, Math.round(charBoxSize * 0.62)));
              // 适配最多 2 头像半交叠 + "+X" 灰色圆标 + 6px 间距，不侵占首尾字格
              const avatarSlotW = Math.max(40, Math.round(avatarSize * 2.45) + 6);
              const toneTopPad = Math.max(8, fontSize - 4) + 4;
              const serverNow = collab.isCollab ? collab.getServerNow() : 0;
              void scopeTick;
              const presenceById = collab.isCollab
                ? new Map(collab.presence.map(u => [u.id, u]))
                : null;
              const resolveOwnerProfile = (ownerId: string | null): AuthorStamp | null => {
                if (!ownerId) return null;
                return (
                  presenceById?.get(ownerId) ??
                  section.authorProfiles?.[ownerId] ??
                  collab.snapshot?.authorProfiles[ownerId] ??
                  null
                );
              };

              return (
              <div data-section={sectionIdx} className="flex flex-col items-center gap-0.5" onClick={(e) => e.stopPropagation()}>
                {sLines.map((row, li) => {
                  const leftGroup = showAvatars && li === 0 ? segAvatars[0] : null;
                  const rightGroup = showAvatars ? segAvatars[li + 1] : null;
                  return (
                  <div key={li} className="relative flex justify-center items-start">
                    {/* 首句前对称头像槽位（起句段口径） */}
                    {showAvatars && (
                      <div
                        className="flex justify-end items-center shrink-0 pr-1.5"
                        style={{ width: avatarSlotW, marginTop: toneTopPad, height: charBoxSize }}
                      >
                        {leftGroup && leftGroup.avatars.length > 0 && (
                          <AvatarStack
                            authors={leftGroup.avatars}
                            maxVisible={2}
                            overflowCount={leftGroup.overflowCount}
                            size={avatarSize}
                          />
                        )}
                      </div>
                    )}
                    {row.map((gi, ci) => {
                      const blockingScope = collab.isCollab
                        ? findBlockingScopeAt(collab.scopes, gi, collab.self?.id ?? null, serverNow)
                        : null;
                      const lockedBy = blockingScope ? resolveOwnerProfile(blockingScope.ownerId) : null;
                      const lockedHint = blockingScope && lockedBy
                        ? (() => {
                            const rem = blockingScope.expiresAt
                              ? Math.max(1, Math.ceil((blockingScope.expiresAt - serverNow) / 1000))
                              : 0;
                            return rem ? `${lockedBy.name}正在编辑（剩余 ${rem}s）` : `${lockedBy.name}正在编辑`;
                          })()
                        : undefined;
                      return (
                      <div key={gi}
                        onMouseLeave={() => { clearTimeout(auxTimerRef.current); startBlurTimer(); }}
                      >
                      <GridCell
                        key={gi}
                        char={section.poemChars[gi] ?? PLACEHOLDER}
                        globalIndex={gi}
                        isCursor={isActive && gi === cursor && inputFocused}
                        isSelected={isActive && selectedIndices.has(gi)}
                        isError={sErrorSet.has(gi)}
                        isRhyme={sRhymeSet.has(gi)}
                        rhymeColor={sColorMap.get(gi)}
                        remoteCursors={collab.isCollab ? remoteCursorsByIdx.get(gi) : undefined}
                        lockedBy={lockedBy}
                        lockedHint={lockedHint}
                        ruleItem={getRuleItemAt(gi, sV)}
                        hasSepAfter={genre === 'Shi' && sSL > 0 && (ci + 1) === sSL}
                        sepWidth={sepW}
                        punctuation={getPunctuationAt(gi, genre, sSL, sRhymeSet, sV, section.punctOverrides)}
                        hasPunctSlot={!!getPunctuationAt(gi, genre, sSL, sRhymeSet, sV)}
                        auxBefore={(() => { const m = section.auxMarks?.[gi]; if (!m) return undefined; const b = m.filter(c => OPENING_AUX.has(c)); return b.length ? b : undefined; })()}
                        auxAfter={(() => { const m = section.auxMarks?.[gi]; if (!m) return undefined; const a = m.filter(c => CLOSING_AUX.has(c)); return a.length ? a : undefined; })()}
                        cellW={cellW}
                        charBoxSize={charBoxSize}
                        fontSize={fontSize}
                        punctW={punctW}
                        candidateSize={candidateSize}
                        candidates={section.candidatesMap[gi]}
                        immersive={section.immersive}
                        onCharHover={() => {
                          cancelBlurTimer();
                          if (section.immersive || punctPickerAt != null) return;
                          clearTimeout(auxTimerRef.current);
                          auxTimerRef.current = setTimeout(() => setAuxPickerAt(gi), 1000);
                        }}
                        onCharHoverEnd={() => clearTimeout(auxTimerRef.current)}
                        onCharTouchStart={() => {
                          if (section.immersive || punctPickerAt != null) return;
                          clearTimeout(auxTimerRef.current);
                          auxTimerRef.current = setTimeout(() => setAuxPickerAt(gi), 800);
                        }}
                        onCharTouchEnd={() => clearTimeout(auxTimerRef.current)}
                        onPunctClick={(idx) => {
                          setPunctPickerAt(punctPickerAt === idx ? null : idx);
                          setAuxPickerAt(null);
                          setConfirmClearPunct(null);
                        }}
                        onClickCell={(e) => {
                          clearTimeout(auxTimerRef.current);
                          if (auxPickerAt != null && auxPickerAt !== gi) {
                            setAuxPickerAt(gi); setPunctPickerAt(null); setConfirmClearPunct(null);
                          } else if (punctPickerAt != null) {
                            setPunctPickerAt(null); setConfirmClearPunct(null);
                          }
                          if (e.shiftKey && genre === 'Shi' && sSL > 0 && isActive) {
                            setSelectionEnd(gi);
                          } else {
                            if (!isActive) {
                              pendingCursorRef.current = gi;
                              dispatch({ type: 'SET_ACTIVE_SECTION', sectionIndex: sectionIdx });
                            } else {
                              setCursor(gi);
                            }
                            setSelectionEnd(null);
                            dispatch({ type: 'SET_PAIR_QUERY', payload: null });
                            focusInput();
                            const ch = section.poemChars[gi];
                            if (ch && ch !== PLACEHOLDER) {
                              dispatch({ type: 'SET_DICT_QUERY', query: ch, cursor: gi });
                            }
                          }
                        }}
                        onClickCandidate={ch => {
                          if (!isActive) dispatch({ type: 'SET_ACTIVE_SECTION', sectionIndex: sectionIdx });
                          dispatch({ type: 'REPLACE_WITH_CANDIDATE', index: gi, char: ch });
                          focusInput();
                        }}
                        onAddCandidate={() => {
                          const ch = section.poemChars[gi];
                          if (ch && ch !== PLACEHOLDER) {
                            if (!isActive) dispatch({ type: 'SET_ACTIVE_SECTION', sectionIndex: sectionIdx });
                            dispatch({ type: 'ADD_CANDIDATE', index: gi, char: ch });
                          }
                          focusInput();
                        }}
                        onRemoveCandidate={ch => {
                          if (!isActive) dispatch({ type: 'SET_ACTIVE_SECTION', sectionIndex: sectionIdx });
                          dispatch({ type: 'REMOVE_CANDIDATE', index: gi, char: ch });
                          focusInput();
                        }}
                      />
                      </div>
                      );
                    })}
                    {/* 每联末对称头像槽位（按锁定段口径：本联对句 + 下联出句，末联为末句） */}
                    {showAvatars && (
                      <div
                        className="flex justify-start items-center shrink-0 pl-1.5"
                        style={{ width: avatarSlotW, marginTop: toneTopPad, height: charBoxSize }}
                      >
                        {rightGroup && rightGroup.avatars.length > 0 && (
                          <AvatarStack
                            authors={rightGroup.avatars}
                            maxVisible={2}
                            overflowCount={rightGroup.overflowCount}
                            size={avatarSize}
                          />
                        )}
                      </div>
                    )}
                    {isPailv && li === sLines.length - 1 && confirmDeleteCouplet === sectionIdx && (
                      <div
                        className="absolute inset-0 rounded-lg backdrop-blur-sm flex items-center justify-center gap-3 z-20"
                        style={{ backgroundColor: 'color-mix(in srgb, var(--bg-card) 70%, transparent)' }}
                        onClick={e => e.stopPropagation()}
                      >
                        <button
                          className="px-3 py-1 text-xs rounded-md border border-[var(--grid-empty-border)] text-[var(--text-secondary)] hover:bg-[var(--accent-light)]"
                          onClick={() => setConfirmDeleteCouplet(null)}
                        >
                          取消
                        </button>
                        <button
                          className="px-3 py-1 text-xs rounded-md bg-red-500 text-white hover:bg-red-600"
                          onClick={() => {
                            dispatch({ type: 'REMOVE_COUPLET', sectionIndex: sectionIdx });
                            setConfirmDeleteCouplet(null);
                          }}
                        >
                          删除
                        </button>
                      </div>
                    )}
                  </div>
                  );
                })}
              </div>
              );
            })()}

            {/* 常规标点选择器 (popup) */}
            {punctPickerAt != null && isActive && (() => {
              const pos = getPunctPickerPos(punctPickerAt);
              return (
              <div ref={pickerRef} className="absolute z-30 flex flex-col items-center gap-1 p-2 border border-[var(--border)] rounded-lg bg-[var(--bg-card)] shadow-lg -translate-x-1/2"
                style={{ top: pos.top, left: pos.left }}
                onClick={e => e.stopPropagation()}>
                <div className="absolute -top-[12px] border-[6px] border-transparent border-b-[var(--border)]" style={{ left: `calc(50% + ${pos.arrowOffset}px)`, transform: 'translateX(-50%)' }} />
                <div className="absolute -top-[10px] border-[6px] border-transparent border-b-[var(--bg-card)] z-10" style={{ left: `calc(50% + ${pos.arrowOffset}px)`, transform: 'translateX(-50%)' }} />
                {confirmClearPunct != null ? (
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-[var(--text-secondary)]">确认清除？</span>
                    <button className="px-2 py-0.5 text-xs rounded border border-[var(--grid-empty-border)] text-[var(--text-secondary)] hover:bg-[var(--accent-light)]"
                      onClick={() => setConfirmClearPunct(null)}>取消</button>
                    <button className="px-2 py-0.5 text-xs rounded bg-red-500 text-white hover:bg-red-600"
                      onClick={() => { dispatch({ type: 'SET_PUNCT_OVERRIDE', index: confirmClearPunct, punct: '' }); setConfirmClearPunct(null); setPunctPickerAt(null); }}>确认</button>
                  </div>
                ) : (
                  <>
                    <div className="flex gap-1">
                      {STANDARD_PUNCTS.map(p => (
                        <button key={p} className="w-7 h-7 rounded flex items-center justify-center text-sm hover:bg-[var(--accent-light)] hover:text-[var(--accent)] transition-colors"
                          onClick={() => { dispatch({ type: 'SET_PUNCT_OVERRIDE', index: punctPickerAt, punct: p }); setPunctPickerAt(null); }}>{p}</button>
                      ))}
                    </div>
                    <div className="flex gap-1">
                      <button className="px-2 py-0.5 text-xs rounded text-[var(--text-muted)] hover:text-[var(--accent)] hover:bg-[var(--accent-light)] transition-colors"
                        onClick={() => { dispatch({ type: 'SET_PUNCT_OVERRIDE', index: punctPickerAt, punct: null }); setPunctPickerAt(null); }}>恢复默认</button>
                      <button className="px-2 py-0.5 text-xs rounded text-[var(--text-muted)] hover:text-red-500 hover:bg-red-50 transition-colors"
                        onClick={() => setConfirmClearPunct(punctPickerAt)}>清除</button>
                    </div>
                  </>
                )}
              </div>
              );
            })()}

            {/* 辅助标点选择器 (popup) */}
            {auxPickerAt != null && isActive && (() => {
              const pos = getPickerPos(auxPickerAt);
              return (
              <div ref={pickerRef} className="absolute z-30 flex flex-col items-center gap-1 p-2 border border-[var(--border)] rounded-lg bg-[var(--bg-card)] shadow-lg -translate-x-1/2"
                style={{ top: pos.top, left: pos.left }}
                onClick={e => e.stopPropagation()}
                onMouseEnter={cancelBlurTimer} onMouseLeave={startBlurTimer}>
                <div className="absolute -top-[12px] border-[6px] border-transparent border-b-[var(--border)]" style={{ left: `calc(50% + ${pos.arrowOffset}px)`, transform: 'translateX(-50%)' }} />
                <div className="absolute -top-[10px] border-[6px] border-transparent border-b-[var(--bg-card)] z-10" style={{ left: `calc(50% + ${pos.arrowOffset}px)`, transform: 'translateX(-50%)' }} />
                <div className="flex gap-1">
                  {AUX_MARKS.map(m => {
                    const active = section.auxMarks?.[auxPickerAt]?.includes(m);
                    return (
                      <button key={m}
                        className={`w-7 h-7 rounded flex items-center justify-center text-sm transition-colors ${active ? 'bg-[var(--accent)] text-white' : 'hover:bg-[var(--accent-light)] hover:text-[var(--accent)]'}`}
                        onClick={() => dispatch({ type: 'TOGGLE_AUX_MARK', index: auxPickerAt, mark: m })}>{m}</button>
                    );
                  })}
                </div>
              </div>
              );
            })()}


            {/* Per-section 脚注 + 日期（正文下方） */}
            {multiSection && sectionMetaOpen === sectionIdx && !section.immersive && (
              <div className="mt-2 mx-auto space-y-2 max-h-40 overflow-y-auto" style={gridWidth ? { width: gridWidth } : undefined} onClick={e => e.stopPropagation()}>
                <div>
                  <label className="text-[10px] text-[var(--text-secondary)] mb-0.5 block">脚注</label>
                  <textarea
                    defaultValue={section.sectionFootnote || ''}
                    key={`${section.id}-sfootnote`}
                    onBlur={e => dispatch({ type: 'UPDATE_SECTION_META', sectionIndex: sectionIdx, field: 'sectionFootnote', value: e.target.value.trim() })}
                    placeholder="本首脚注"
                    rows={2}
                    className="w-full px-2 py-1 text-xs border border-[var(--border)] rounded bg-[var(--bg-input)] focus:outline-none focus:border-[var(--accent)] resize-none"
                  />
                </div>
                <SectionDateInput
                  section={section}
                  sectionIdx={sectionIdx}
                  board={board}
                  dateFormat={board.metadata?.dateFormat || 'Gregorian'}
                  dispatch={dispatch}
                />
              </div>
            )}

            {/* 缓存降级提示：放在格律校验结果上方，warning 色，不使用胶囊 */}
            {!section.immersive && (sV?.__cache?.source === 'cached' || sV?.__cache?.source === 'template') && (
              <div className="mt-2 text-xs text-amber-500" onClick={e => e.stopPropagation()}>
                <div>
                  格律校验失败，请检查网络{' '}
                  <button
                    type="button"
                    className="underline underline-offset-2 hover:text-amber-600"
                    onClick={retryValidation}
                  >
                    重试
                  </button>
                </div>
                {sV.__cache.source === 'cached' && <div>以下为缓存结果：</div>}
              </div>
            )}

            {/* Errors & warnings */}
            {!section.immersive && sV && sV.errors.length > 0 && (
              <div className="mt-2 text-xs space-y-0.5">
                {sV.errors.filter(e => e.position >= 0).slice(0, 5).map((e, i) => (
                  <div key={i} className="text-rose-500">
                    第{e.position + 1}字「{e.character}」{e.message}{e.error_type === 'Rhyme' && e.expected ? `，应押「${e.expected}」韵` : ''}
                  </div>
                ))}
              </div>
            )}
            {!section.immersive && sV?.warnings && sV.warnings.length > 0 && (
              <div className={`${sV.errors.length > 0 ? 'mt-1' : 'mt-2'} text-xs space-y-0.5`}>
                {sV.warnings.map((w, i) => (
                  <div key={i} className="text-amber-500">{w.message}</div>
                ))}
              </div>
            )}

            {/* 排律增删联（位于“添加一首”上方） */}
            {isPailv && !section.immersive && (() => {
              const delCheck = collab.isCollab
                ? canRemoveLastCouplet(
                    collab.scopes,
                    section.poemChars,
                    sSL,
                    collab.self?.id ?? null,
                    collab.isHost,
                    collab.getServerNow(),
                  )
                : { allowed: true, blocker: null };
              return (
              <div className="flex justify-center gap-2 mt-4" onClick={e => e.stopPropagation()}>
                <button
                  className="text-xs text-[var(--text-muted)] hover:text-rose-500 border border-dashed border-[var(--border)] hover:border-rose-400 rounded-lg px-3 py-1 transition-colors disabled:opacity-35 disabled:pointer-events-none"
                  disabled={coupletCount <= PAILV_MIN_COUPLETS}
                  onClick={() => {
                    if (collab.isCollab && !delCheck.allowed) {
                      const ownerName = collab.snapshot?.authorProfiles[delCheck.blocker?.ownerId ?? '']?.name ?? '其他诗友';
                      collab.showToast(`末联正由${ownerName}锁定，仅锁定人或房主可删除`);
                      return;
                    }
                    const lastStart = section.charCount - coupletLen;
                    const lastHasContent = section.poemChars.slice(lastStart).some(c => c !== PLACEHOLDER);
                    if (lastHasContent) {
                      setConfirmDeleteCouplet(sectionIdx);
                    } else {
                      dispatch({ type: 'REMOVE_COUPLET', sectionIndex: sectionIdx });
                    }
                  }}
                >
                  删除一联
                </button>
                <button
                  className="text-xs text-[var(--text-muted)] hover:text-[var(--accent)] border border-dashed border-[var(--border)] hover:border-[var(--accent)] rounded-lg px-3 py-1 transition-colors disabled:opacity-35 disabled:pointer-events-none"
                  disabled={coupletCount >= PAILV_MAX_COUPLETS}
                  onClick={() => {
                    setConfirmDeleteCouplet(null);
                    dispatch({ type: 'ADD_COUPLET', sectionIndex: sectionIdx });
                  }}
                >
                  添加一联
                </button>
              </div>
              );
            })()}
          </div>
        );
      })}

      {/* Add section（联句一期限定单首排律，隐藏组诗入口） */}
      {!collab.isCollab && !board.sections.some(s => s.immersive) && (
      <div className="flex justify-center mt-6">
        <button
          className="text-xs text-[var(--text-muted)] hover:text-[var(--accent)] border border-dashed border-[var(--border)] hover:border-[var(--accent)] rounded-lg px-4 py-1.5 transition-colors"
          onClick={(e) => { e.stopPropagation(); dispatch({ type: 'ADD_SECTION' }); track('add_section'); }}
        >
          ＋ 添加一首
        </button>
      </div>
      )}

      {/* Hidden input for IME */}
      <input
        ref={inputRef}
        className="absolute opacity-0 pointer-events-none w-0 h-0"
        style={(() => {
          const cell = containerRef.current?.querySelector(
            `[data-section="${si}"] [data-gi="${cursor}"]`,
          ) as HTMLElement | null;
          if (cell) {
            const cr = cell.getBoundingClientRect();
            const pr = containerRef.current!.getBoundingClientRect();
            return { left: cr.left - pr.left, top: cr.bottom - pr.top, fontSize };
          }
          return { left: 0, top: 0 };
        })()}
        onInput={handleInput}
        onKeyDown={handleKeyDown}
        onPaste={handlePaste}
        onCompositionStart={handleCompositionStart}
        onCompositionEnd={handleCompositionEnd}
        onFocus={() => setInputFocused(true)}
        autoFocus={!state.onboardingOpen}
      />
    </div>
  );
}
