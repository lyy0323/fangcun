import { useState, useEffect, useRef } from 'react';
import { useBoardContext, useActiveBoard } from '../context/BoardContext';
import { useCollab } from '../context/CollabContext';
import { rhymeLookup, rhymeList, charLookup, track } from '../lib/api';
import type { RhymeLookupResult } from '../lib/types';
import { isShangguyunBook, normalizeBookKey } from '../lib/types';
import { RefreshCw, RotateCcw, ChevronDown } from 'lucide-react';

export function RhymePanel() {
  const { state, dispatch } = useBoardContext();
  const { isCollab } = useCollab();
  const board = useActiveBoard();
  const validation = state.validations[state.activeSectionIndex] ?? null;

  const [rhymeChars, setRhymeChars] = useState<string[]>([]);
  const [rhymeCatName, setRhymeCatName] = useState<string | null>(null);
  const [rhymeTotal, setRhymeTotal] = useState(0);
  const [allCategories, setAllCategories] = useState<{ name: string; tone_type: string; preview?: string }[]>([]);
  const [manualOpen, setManualOpen] = useState(false);
  const [manualOverride, setManualOverride] = useState<string | null>(null); // 手动选韵覆盖
  const [bookOpen, setBookOpen] = useState(false); // 韵书下拉菜单

  const bookName = normalizeBookKey(board?.rhymeBookName ?? 'Pingshuiyun');
  const rhymeName = validation?.rhyme_name ?? null;
  const isHuanyun = rhymeName?.includes('换韵') ?? false;

  const isFree = board?.genre === 'Free';
  const freeRhyme = state.freeRhymeResult;

  // 换韵时自动推断第一韵组的韵部
  const inferHuanyunCategory = (): string | null => {
    if (!isHuanyun || !validation?.rhyme_groups?.length || !validation?.rhyme_chars?.length) return null;
    const firstGroup = validation.rhyme_groups[0];
    if (!firstGroup?.positions?.length) return null;
    const firstPos = firstGroup.positions[0];
    const idx = validation.rhyme_positions?.indexOf(firstPos);
    if (idx == null || idx < 0) return null;
    const ch = validation.rhyme_chars[idx];
    if (!ch || ch === '□') return null;
    return ch;
  };

  // 自由诗：找最大韵组，取其中韵字的共同韵部
  const inferFreeCategory = (): string | null => {
    if (!freeRhyme?.groups?.length || !freeRhyme?.candidates?.length) return null;
    const largest = freeRhyme.groups.reduce((a, b) => b.positions.length > a.positions.length ? b : a);
    const candidateMap = new Map(freeRhyme.candidates.map(c => [`${c.line}:${c.pos}`, c]));
    const catCount: Record<string, number> = {};
    for (const p of largest.positions) {
      const c = candidateMap.get(`${p.line}:${p.pos}`);
      if (c?.categories) {
        for (const cat of c.categories) {
          catCount[cat] = (catCount[cat] || 0) + 1;
        }
      }
    }
    const sorted = Object.entries(catCount).sort((a, b) => b[1] - a[1]);
    return sorted[0]?.[0] ?? null;
  };
  const loadCategory = (name: string) => {
    setRhymeCatName(name);
    setRhymeChars([]);
    rhymeLookup(bookName, name)
      .then(data => {
        const d = data as RhymeLookupResult;
        setRhymeChars(d.characters ?? []);
        setRhymeTotal(d.total ?? 0);
      })
      .catch(() => {});
  };

  // 画板切换时重置所有状态
  const boardId = board?.id;
  useEffect(() => {
    setManualOverride(null);
    setManualOpen(false);
    setBookOpen(false);
    setAllCategories([]);
    setRhymeCatName(null);
    setRhymeChars([]);
    setRhymeTotal(0);
  }, [boardId]);

  // 韵书切换时清除已加载的韵部列表
  useEffect(() => {
    setAllCategories([]);
    setManualOpen(false);
  }, [bookName]);

  // 自由诗：渲染阶段推断韵部名（primitive string，避免对象引用变化触发无意义重载）
  const inferredFreeCategory = isFree ? inferFreeCategory() : null;

  // 跟踪上一次韵书名，用于检测韵书切换
  const prevBookRef = useRef(bookName);

  // 韵部推断变化时自动加载（除非用户手动覆盖了）
  useEffect(() => {
    // 韵书刚切换：清除旧韵部状态，跳过本轮加载（下一轮以干净状态重新触发）
    if (prevBookRef.current !== bookName) {
      prevBookRef.current = bookName;
      setManualOverride(null);
      setRhymeCatName(null);
      setRhymeChars([]);
      setRhymeTotal(0);
      return;
    }
    if (manualOverride) {
      loadCategory(manualOverride);
      return;
    }
    if (isFree) {
      if (inferredFreeCategory) loadCategory(inferredFreeCategory);
      else { setRhymeCatName(null); setRhymeChars([]); setRhymeTotal(0); }
      return;
    }
    if (rhymeName && !isHuanyun) {
      // 有出韵错误时，优先显示 error.expected 韵部（目标韵部）
      const rhymeError = validation?.errors?.find(e => e.error_type === 'Rhyme' && e.expected);
      const targetCat = rhymeError?.expected ?? rhymeName.split(',')[0].trim();
      loadCategory(targetCat);
    } else if (isHuanyun) {
      const ch = inferHuanyunCategory();
      if (ch) {
        charLookup(ch, bookName)
          .then(data => {
            const cat = data.rhyme_categories?.[0];
            if (cat) loadCategory(cat.name);
          })
          .catch(() => {});
      } else {
        setRhymeCatName(null); setRhymeChars([]); setRhymeTotal(0);
      }
    } else {
      setRhymeCatName(null);
      setRhymeChars([]);
      setRhymeTotal(0);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rhymeName, bookName, manualOverride, boardId, inferredFreeCategory]);

  // 加载韵部列表（打开选韵列表时，或韵书变化后重新加载）
  useEffect(() => {
    if (manualOpen && allCategories.length === 0) {
      rhymeList(bookName)
        .then(data => setAllCategories(data.categories))
        .catch(() => {});
    }
  }, [manualOpen, bookName, allCategories.length]);

  const selectCategory = (name: string) => {
    setManualOverride(name);
    setManualOpen(false);
    track('select_rhyme_category', { category: name });
  };

  // 联动：字典韵部点击 → 切换到对应韵部
  useEffect(() => {
    if (state.rhymeOverride) {
      setManualOverride(state.rhymeOverride);
      setManualOpen(false);
      track('select_rhyme_category', { category: state.rhymeOverride });
      dispatch({ type: 'SET_RHYME_OVERRIDE', category: null });
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.rhymeOverride]);

  const clearOverride = () => {
    setManualOverride(null);
    setManualOpen(false);
  };

  // 点击韵脚字 → 查询该字韵部 → 切换
  const handleRhymeCharClick = (ch: string) => {
    charLookup(ch, bookName)
      .then(data => {
        const cat = data.rhyme_categories?.[0];
        if (cat) { setManualOverride(cat.name); track('select_rhyme_category', { category: cat.name }); }
      })
      .catch(() => {});
  };

  // 共享画板（含联句）默认开放全部韵书，不做体裁限制
  const bookOptions = isCollab
    ? [
        { value: 'Pingshuiyun', label: '平水韵' },
        { value: 'Cilinzhengyun', label: '词林正韵' },
        { value: 'Zhonghua_Tongyun', label: '中华通韵' },
        { value: 'ShangguyunShijing', label: '上古诗经韵' },
        { value: 'ShangguyunChuci', label: '上古楚辞韵' },
      ]
    : board?.genre === 'Shi'
    ? [{ value: 'Pingshuiyun', label: '平水韵' }, { value: 'Zhonghua_Tongyun', label: '中华通韵' }, { value: 'ShangguyunShijing', label: '上古诗经韵' }, { value: 'ShangguyunChuci', label: '上古楚辞韵' }]
    : board?.genre === 'Ci'
    ? [{ value: 'Cilinzhengyun', label: '词林正韵' }, { value: 'Zhonghua_Tongyun', label: '中华通韵' }, { value: 'ShangguyunShijing', label: '上古诗经韵' }, { value: 'ShangguyunChuci', label: '上古楚辞韵' }]
    : [{ value: 'Zhonghua_Tongyun', label: '中华通韵' }, { value: 'Pingshuiyun', label: '平水韵' }, { value: 'Cilinzhengyun', label: '词林正韵' }, { value: 'ShangguyunShijing', label: '上古诗经韵' }, { value: 'ShangguyunChuci', label: '上古楚辞韵' }];
  const bookLabel = bookOptions.find(o => o.value === bookName)?.label ?? bookName;

  return (
    <div data-onb="onb-rhyme" className="p-3 text-sm">
      {/* 韵书选择 */}
      <div className="mb-3 pb-3 border-b border-[var(--border)]">
        <div className="text-xs text-[var(--text-secondary)] mb-1">韵书</div>
        <button
          className="w-full flex items-center justify-between px-2 py-1.5 text-xs border border-[var(--border)] rounded bg-[var(--bg-input)] hover:border-[var(--accent)] transition-colors"
          onClick={() => setBookOpen(v => !v)}
        >
          <span>{bookLabel}</span>
          <ChevronDown size={12} className={`text-[var(--text-muted)] transition-transform ${bookOpen ? 'rotate-180' : ''}`} />
        </button>
        {bookOpen && (
          <div className="mt-1 border border-[var(--border)] rounded-lg overflow-hidden">
            {bookOptions.map(o => (
              <button
                key={o.value}
                className={`w-full text-left px-3 py-1.5 text-sm hover:bg-[var(--accent-light)] transition-colors ${o.value === bookName ? 'bg-[var(--accent-light)] text-[var(--accent)]' : ''}`}
                onClick={() => {
                  dispatch({ type: 'UPDATE_METADATA', metadata: { rhymeBook: o.value } });
                  track('switch_rhyme_book', { book: o.value });
                  setBookOpen(false);
                }}
              >
                {o.label}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* 韵部名 */}
      <div className="mb-3">
        <div className="text-xs text-[var(--text-secondary)] mb-1">韵部</div>
        {rhymeCatName ? (
          <div>
            <div className="text-lg font-semibold mb-0.5" style={{ color: 'var(--accent)' }}>{rhymeCatName}</div>
            <div className="flex items-center gap-1.5">
              <span className="text-xs text-[var(--text-muted)]">{rhymeTotal}字</span>
              <button
                className="w-5 h-5 rounded flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--accent)] hover:bg-[var(--accent-light)] transition-colors"
                onClick={() => setManualOpen(!manualOpen)}
                title="切换韵部"
              >
                <RefreshCw size={12} />
              </button>
              {manualOverride && (
                <button
                  className="w-5 h-5 rounded flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--accent)] hover:bg-[var(--accent-light)] transition-colors"
                  onClick={clearOverride}
                  title="恢复自动推断"
                >
                  <RotateCcw size={12} />
                </button>
              )}
            </div>
          </div>
        ) : isHuanyun ? (
          <div className="flex items-center gap-1.5">
            <span className="text-amber-600 text-sm">换韵</span>
            <button
              className="w-5 h-5 rounded flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--accent)] hover:bg-[var(--accent-light)]"
              onClick={() => setManualOpen(!manualOpen)}
              title="选择韵部查看"
            >
              <ChevronDown size={12} />
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-1.5">
            <span className="text-[var(--text-muted)] text-sm">等待检测...</span>
            <button
              className="w-5 h-5 rounded flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--accent)] hover:bg-[var(--accent-light)]"
              onClick={() => setManualOpen(!manualOpen)}
              title="手动选择"
            >
              <ChevronDown size={12} />
            </button>
          </div>
        )}
      </div>

      {/* 韵部列表（手动选韵 / 改选） */}
      {manualOpen && (
        <div className="mb-3 max-h-48 overflow-y-auto border border-[var(--border)] rounded-lg -mx-1">
          {allCategories.map(cat => (
            <button
              key={cat.name}
              className={`w-full text-left px-3 py-1.5 hover:bg-[var(--accent-light)] ${cat.name === rhymeCatName ? 'bg-[var(--accent-light)] text-[var(--accent)]' : ''}`}
              onClick={() => selectCategory(cat.name)}
            >
              <div className="flex items-center justify-between text-sm">
                <span>{cat.name}</span>
                {!isShangguyunBook(bookName) && (
                  <span className="text-xs text-[var(--text-muted)]">{cat.tone_type === 'P' ? '平' : '仄'}</span>
                )}
              </div>
              {cat.preview && <div className="text-xs text-[var(--text-muted)] tracking-wide mt-0.5">{cat.preview}</div>}
            </button>
          ))}
        </div>
      )}

      {/* 韵脚字 */}
      {validation?.rhyme_chars && validation.rhyme_chars.length > 0 && (
        <div className="mb-3">
          <div className="text-xs text-[var(--text-secondary)] mb-1">韵脚</div>
          <div className="flex gap-1.5 flex-wrap">
            {validation.rhyme_chars.map((ch, i) => {
              if (ch === '\u25a1') return null;
              const pos = validation.rhyme_positions?.[i];
              // 获取该位置的 tone
              let tone = 'P';
              if (validation.display_segments && pos != null) {
                for (const seg of validation.display_segments) {
                  const off = pos - seg.start_index;
                  if (off >= 0 && off < seg.rule_items.length) {
                    tone = seg.rule_items[off].tone;
                    break;
                  }
                }
              }
              const hasRhymeError = pos != null && validation.errors?.some(
                e => e.position === pos && e.error_type === 'Rhyme'
              );
              const color = hasRhymeError ? '#cc4444' : tone === 'Z' ? '#557799' : '#559977';
              return (
                <span
                  key={i}
                  className="inline-flex items-center justify-center w-8 h-8 rounded-md border text-base font-medium cursor-pointer hover:opacity-70 transition-opacity"
                  style={{ color, borderColor: color + '40', backgroundColor: color + '10' }}
                  onClick={() => handleRhymeCharClick(ch)}
                  title={`查看「${ch}」所在韵部`}
                >
                  {ch}
                </span>
              );
            })}
          </div>
        </div>
      )}

      {/* 同韵字列表（可点击填入网格，所有韵书一致：仅字排列） */}
      {rhymeChars.length > 0 && (
        <div>
          <div className="text-xs text-[var(--text-secondary)] mb-1">同韵字 <span className="text-[var(--text-muted)]">点击填入</span></div>
          <div className="leading-8 text-base tracking-wider text-[var(--text)] break-all">
            {rhymeChars.map((ch, i) => (
              <span
                key={i}
                className="cursor-pointer hover:text-[var(--accent)] hover:bg-[var(--accent-light)] rounded px-0.5 transition-colors"
                onClick={() => state.insertCharFn?.(ch)}
              >
                {ch}
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
