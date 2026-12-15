import { useState, useRef, useEffect } from 'react';
import { Solar } from 'lunar-javascript';
import { useBoardContext, useActiveBoard } from '../context/BoardContext';
import { useCollab } from '../context/CollabContext';
import { lunarToGregorian } from '../lib/dateConvert';
import { PLACEHOLDER, resolveAuthor } from '../lib/types';
import { track } from '../lib/api';
import type { BoardMetadata } from '../lib/types';
import { ChevronDown, Info, Eye, EyeOff } from 'lucide-react';

export function MetadataPopover({ onClose, overlay = true }: { onClose: () => void; overlay?: boolean }) {
  const { dispatch } = useBoardContext();
  const { isCollab, snapshot } = useCollab();
  const board = useActiveBoard();
  const [dateError, setDateError] = useState<string>('');
  const [dateFormatOpen, setDateFormatOpen] = useState(false);
  const trackedRef = useRef({ date: false, preface: false, footnote: false, author: false });
  const [dateInfoOpen, setDateInfoOpen] = useState(false);

  // 联句模式下序言/脚注维护本地草稿 + IME 保护 + 防抖同步，避免受控回写打断中文输入法
  const [prefaceDraft, setPrefaceDraft] = useState(board?.metadata?.preface || '');
  const [footnoteDraft, setFootnoteDraft] = useState(board?.metadata?.footnote || '');
  const prefaceFocusRef = useRef(false);
  const footnoteFocusRef = useRef(false);
  const prefaceCompRef = useRef(false);
  const footnoteCompRef = useRef(false);
  const prefaceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const footnoteTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!isCollab || prefaceFocusRef.current || prefaceCompRef.current) return;
    setPrefaceDraft(board?.metadata?.preface || '');
  }, [isCollab, board?.metadata?.preface]);

  useEffect(() => {
    if (!isCollab || footnoteFocusRef.current || footnoteCompRef.current) return;
    setFootnoteDraft(board?.metadata?.footnote || '');
  }, [isCollab, board?.metadata?.footnote]);

  useEffect(() => {
    return () => {
      if (prefaceTimerRef.current) clearTimeout(prefaceTimerRef.current);
      if (footnoteTimerRef.current) clearTimeout(footnoteTimerRef.current);
    };
  }, []);

  if (!board) return null;

  const metadata = board.metadata || {};
  const dateFormat = metadata.dateFormat || 'Gregorian';

  // 当天日期（UTC+8）
  const todayUTC8 = new Date(Date.now() + 8 * 3600_000);
  const todayStr = todayUTC8.toISOString().slice(0, 10);
  const todayLunar = (() => {
    try {
      const [y, m, d] = todayStr.split('-').map(Number);
      const lunar = Solar.fromYmd(y, m, d).getLunar();
      return `${lunar.getYearInGanZhi()}年${lunar.getMonthInChinese()}月${lunar.getDayInChinese()}`;
    } catch { return '甲辰年三月初一'; }
  })();

  // 最后修改日期（UTC+8，取 board.updatedAt 当天）
  const lastModUTC8 = new Date(board.updatedAt + 8 * 3600_000);
  const lastModStr = lastModUTC8.toISOString().slice(0, 10);

  const update = (field: keyof BoardMetadata, value: string) => {
    dispatch({ type: 'UPDATE_METADATA', metadata: { [field]: value } });
  };

  // 画板级日期快捷填充；组诗时（sections>1）同步给每个 section 填入同一日期（原子 action）
  const fillBoardDate = (value: string) => {
    dispatch({ type: 'FILL_BOARD_DATE', date: value, sectionsToo: board.sections.length > 1 });
    setDateError('');
    if (!trackedRef.current.date) { trackedRef.current.date = true; track('fill_date', { format: dateFormat }); }
  };

  // ── 日期校验（增强版：校验月/日范围） ──

  const validateDate = (value: string): string => {
    if (!value.trim()) return '';

    if (dateFormat === 'Gregorian') {
      const match = value.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
      if (!match) return '格式：YYYY-MM-DD';
      const year = parseInt(match[1]);
      const month = parseInt(match[2]);
      const day = parseInt(match[3]);
      if (month < 1 || month > 12) return '月份须为 1-12';
      const daysInMonth = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
      if ((year % 4 === 0 && year % 100 !== 0) || year % 400 === 0) daysInMonth[2] = 29;
      if (day < 1 || day > daysInMonth[month]) return `${month}月最多 ${daysInMonth[month]} 天`;
      return '';
    } else {
      // 完整结构匹配：年+月+日，锚定首尾避免子串误匹配
      // 年: 干支(甲子~癸亥) 或 4位数字
      // 月: 正/一~十/十一/十二/冬/腊
      // 日: 初一~初十/十~十九/二十~二十九(廿一~廿九)/三十
      const lunarPat = /^(\d{4}|[甲乙丙丁戊己庚辛壬癸][子丑寅卯辰巳午未申酉戌亥])年(正|十一|十二|一|二|三|四|五|六|七|八|九|十|冬|腊)月(初[一二三四五六七八九十]|二十[一二三四五六七八九]?|廿[一二三四五六七八九]|十[一二三四五六七八九]?|三十)日?$/;
      const m = value.match(lunarPat);
      if (!m) return '格式：甲辰年三月初一 或 2024年三月初一';

      // 尝试实际转换，验证日期是否存在
      const converted = lunarToGregorian(value);
      if (converted === value) return '日期不存在，请检查';

      return '';
    }
  };

  // ── 公历转农历 ──

  const convertGregorianToLunar = (gregorianDate: string): string => {
    try {
      const match = gregorianDate.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
      if (!match) return gregorianDate;
      const solar = Solar.fromYmd(parseInt(match[1]), parseInt(match[2]), parseInt(match[3]));
      const lunar = solar.getLunar();
      return `${lunar.getYearInGanZhi()}年${lunar.getMonthInChinese()}月${lunar.getDayInChinese()}`;
    } catch {
      return gregorianDate;
    }
  };

  // ── 农历转公历 ──

  const convertLunarToGregorian = lunarToGregorian;

  const handleDateFormatChange = (newFormat: 'Gregorian' | 'Lunar') => {
    const currentDate = metadata.date || '';
    let convertedDate = currentDate;
    if (currentDate.trim()) {
      if (newFormat === 'Lunar' && dateFormat === 'Gregorian') {
        convertedDate = convertGregorianToLunar(currentDate);
      } else if (newFormat === 'Gregorian' && dateFormat === 'Lunar') {
        convertedDate = convertLunarToGregorian(currentDate);
      }
    }
    dispatch({
      type: 'UPDATE_METADATA',
      metadata: { dateFormat: newFormat, ...(convertedDate !== currentDate ? { date: convertedDate } : {}) }
    });
    track('switch_date_format', { format: newFormat });
    setDateError('');
  };

  const inputClass = "w-full px-2 py-1.5 text-xs border border-[var(--border)] rounded bg-[var(--bg-input)] focus:outline-none focus:border-[var(--accent)]";

  return (
    <>
      {overlay && <div className="fixed inset-0 z-30" onClick={onClose} />}
      <div
        className="absolute top-10 left-0 bg-[var(--bg-card)] border border-[var(--border)] rounded-lg shadow-lg w-72 py-3 px-3 z-40 space-y-3 max-h-[60vh] overflow-y-auto"
        onClick={e => e.stopPropagation()}
        onKeyDown={e => { if (e.key === 'Escape') onClose(); }}
      >
        {/* 署名 */}
        <div>
          <label className="text-[10px] text-[var(--text-secondary)] mb-1 block">署名</label>
          {isCollab ? (() => {
            const names: string[] = [];
            const seen = new Set<string>();
            if (snapshot) {
              for (let i = 0; i < snapshot.charAuthors.length; i++) {
                const pid = snapshot.charAuthors[i];
                if (!pid || seen.has(pid) || snapshot.poemChars[i] === PLACEHOLDER) continue;
                seen.add(pid);
                const n = snapshot.authorProfiles[pid]?.name;
                if (n) names.push(n);
              }
            }
            return (
              <div className="px-2 py-1.5 text-xs rounded border border-[var(--border)] bg-[var(--bg)] text-[var(--text-muted)]">
                {names.length > 0 ? names.join('、') : '归档时自动填入'}
              </div>
            );
          })() : metadata.author === '' ? (
            <div className="flex items-center gap-2">
              <span className="text-xs text-[var(--text-muted)] italic">不署名</span>
              <button
                className="text-[10px] text-[var(--accent)] hover:underline"
                onClick={() => dispatch({ type: 'UPDATE_METADATA', metadata: { author: undefined } })}
              >
                恢复默认
              </button>
            </div>
          ) : (
            <div className="flex gap-1.5">
              <input
                type="text"
                value={metadata.author ?? ''}
                onChange={e => {
                  update('author', e.target.value);
                  if (e.target.value.trim() && !trackedRef.current.author) { trackedRef.current.author = true; track('fill_author'); }
                }}
                onBlur={e => {
                  if (e.target.value === '') {
                    dispatch({ type: 'UPDATE_METADATA', metadata: { author: undefined } });
                  }
                }}
                placeholder={resolveAuthor() || '署名（可在设置中配置默认值）'}
                className={inputClass}
              />
              {resolveAuthor(metadata) && (
                <button
                  className="shrink-0 text-[10px] text-[var(--text-muted)] hover:text-[var(--text-secondary)] transition-colors"
                  onClick={() => dispatch({ type: 'UPDATE_METADATA', metadata: { author: '' } })}
                  title="出图时不显示署名"
                >
                  不署名
                </button>
              )}
            </div>
          )}
        </div>

        {/* 日期 */}
        <div>
          <div className="flex items-center gap-1.5 mb-1">
            <label className="text-[10px] text-[var(--text-secondary)]">日期</label>
            {!isCollab && !metadata.date && (
            <>
            <button
              className="text-[9px] text-[var(--text-muted)] hover:text-[var(--accent)] border border-[var(--border)] hover:border-[var(--accent)] rounded-full px-1.5 py-px transition-colors"
              onClick={() => {
                const val = dateFormat === 'Gregorian' ? todayStr : todayLunar;
                fillBoardDate(val);
              }}
            >今天</button>
            <button
              className="text-[9px] text-[var(--text-muted)] hover:text-[var(--accent)] border border-[var(--border)] hover:border-[var(--accent)] rounded-full px-1.5 py-px transition-colors"
              onClick={() => {
                const val = dateFormat === 'Gregorian' ? lastModStr : convertGregorianToLunar(lastModStr);
                fillBoardDate(val);
              }}
              title="按画板最后修改日期填入"
            >最后修改</button>
            </>
            )}
            <div className="relative">
              <button
                className="w-3.5 h-3.5 rounded-full flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--accent)] transition-colors"
                onClick={() => setDateInfoOpen(v => !v)}
              >
                <Info size={10} />
              </button>
              {dateInfoOpen && (
                <>
                <div className="fixed inset-0 z-[9]" onClick={() => setDateInfoOpen(false)} />
                <div className="absolute left-1/2 -translate-x-1/2 top-5 z-10 bg-[var(--bg-card)] border border-[var(--border)] rounded-lg shadow-lg p-2 text-[10px] text-[var(--text-muted)] whitespace-nowrap">
                  <div>创建：{new Date(board.createdAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' })}</div>
                  <div>修改：{new Date(board.updatedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' })}</div>
                </div>
                </>
              )}
            </div>
          </div>
          {isCollab ? (
            <div className="px-2 py-1.5 text-xs rounded border border-[var(--border)] bg-[var(--bg)] text-[var(--text-muted)]">
              {metadata.date || snapshot?.createdDate || todayStr}
            </div>
          ) : (
          <>
          <div className="flex gap-1.5">
            <input
              type="text"
              value={metadata.date || ''}
              onChange={e => {
                const value = e.target.value;
                update('date', value);
                setDateError(validateDate(value));
                if (value.trim() && !trackedRef.current.date) { trackedRef.current.date = true; track('fill_date', { format: dateFormat }); }
              }}
              onKeyDown={e => {
                if (e.key === 'Tab' && !metadata.date) {
                  e.preventDefault();
                  const placeholder = dateFormat === 'Gregorian' ? todayStr : todayLunar;
                  update('date', placeholder);
                }
              }}
              placeholder={dateFormat === 'Gregorian' ? todayStr : todayLunar}
              className={`flex-1 px-2 py-1.5 text-xs border rounded bg-[var(--bg-input)] focus:outline-none ${
                dateError ? 'border-red-400 focus:border-red-400' : 'border-[var(--border)] focus:border-[var(--accent)]'
              }`}
            />
            <div className="relative">
              <button
                className={`flex items-center gap-1 px-1.5 py-1.5 text-xs border border-[var(--border)] rounded bg-[var(--bg-input)] hover:border-[var(--accent)] transition-colors ${dateError ? 'opacity-40 cursor-not-allowed' : ''}`}
                onClick={() => { if (!dateError) setDateFormatOpen(v => !v); }}
                disabled={!!dateError}
              >
                <span>{dateFormat === 'Gregorian' ? '公历' : '农历'}</span>
                <ChevronDown size={10} className={`text-[var(--text-muted)] transition-transform ${dateFormatOpen ? 'rotate-180' : ''}`} />
              </button>
              {dateFormatOpen && (
                <>
                  <div className="fixed inset-0 z-40" onClick={() => setDateFormatOpen(false)} />
                  <div className="absolute right-0 top-full mt-1 z-50 border border-[var(--border)] rounded-lg overflow-hidden shadow-lg" style={{ backgroundColor: 'var(--bg-card)' }}>
                    {([['Gregorian', '公历'], ['Lunar', '农历']] as const).map(([val, label]) => (
                      <button
                        key={val}
                        className={`w-full text-left px-3 py-1.5 text-sm whitespace-nowrap hover:bg-[var(--accent-light)] transition-colors ${val === dateFormat ? 'bg-[var(--accent-light)] text-[var(--accent)]' : ''}`}
                        onClick={() => { handleDateFormatChange(val); setDateFormatOpen(false); }}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>
          </div>
          {dateError && <div className="text-[10px] text-red-500 mt-0.5">{dateError}</div>}
          {dateFormat === 'Lunar' && !dateError && !metadata.date && (
            <div className="text-[10px] text-[var(--text-muted)] mt-0.5">干支年+月+日，如 甲辰年三月初一</div>
          )}
          {metadata.date && (
            <button
              className="flex items-center gap-1 mt-1 text-[10px] text-[var(--text-muted)] hover:text-[var(--accent)] transition-colors"
              onClick={() => dispatch({ type: 'UPDATE_METADATA', metadata: { dateHidden: !metadata.dateHidden } })}
            >
              {metadata.dateHidden ? <EyeOff size={10} /> : <Eye size={10} />}
              <span>{metadata.dateHidden ? '导出时隐藏' : '导出时显示'}</span>
            </button>
          )}
          </>
          )}
        </div>

        {/* 作品编号（实验性；联句模式隐藏） */}
        {!isCollab && localStorage.getItem('fangcun_legacy_id') === '1' && (
        <div>
          <label className="text-[10px] text-[var(--text-secondary)] mb-1 block">编号</label>
          <input
            type="text"
            value={metadata.legacyId || ''}
            onChange={e => update('legacyId', e.target.value)}
            placeholder="作品编号（可选）"
            className={inputClass}
          />
        </div>
        )}

        {/* 序 */}
        <div>
          <label className="text-[10px] text-[var(--text-secondary)] mb-1 block">序</label>
          <textarea
            value={isCollab ? prefaceDraft : (metadata.preface || '')}
            onFocus={() => { prefaceFocusRef.current = true; }}
            onCompositionStart={() => { prefaceCompRef.current = true; }}
            onCompositionEnd={e => {
              prefaceCompRef.current = false;
              const val = e.currentTarget.value;
              setPrefaceDraft(val);
              if (isCollab) {
                if (prefaceTimerRef.current) clearTimeout(prefaceTimerRef.current);
                update('preface', val);
              }
            }}
            onChange={e => {
              const val = e.target.value;
              if (isCollab) {
                setPrefaceDraft(val);
                if (!prefaceCompRef.current) {
                  if (prefaceTimerRef.current) clearTimeout(prefaceTimerRef.current);
                  prefaceTimerRef.current = setTimeout(() => update('preface', val), 350);
                }
              } else {
                update('preface', val);
              }
              if (val.trim() && !trackedRef.current.preface) { trackedRef.current.preface = true; track('fill_preface'); }
            }}
            onBlur={e => {
              prefaceFocusRef.current = false;
              if (isCollab) {
                if (prefaceTimerRef.current) { clearTimeout(prefaceTimerRef.current); prefaceTimerRef.current = null; }
                update('preface', e.currentTarget.value);
              }
            }}
            placeholder="序言..."
            rows={3}
            className={`${inputClass} resize-none`}
          />
        </div>

        {/* 脚注 */}
        <div>
          <label className="text-[10px] text-[var(--text-secondary)] mb-1 block">脚注</label>
          <textarea
            value={isCollab ? footnoteDraft : (metadata.footnote || '')}
            onFocus={() => { footnoteFocusRef.current = true; }}
            onCompositionStart={() => { footnoteCompRef.current = true; }}
            onCompositionEnd={e => {
              footnoteCompRef.current = false;
              const val = e.currentTarget.value;
              setFootnoteDraft(val);
              if (isCollab) {
                if (footnoteTimerRef.current) clearTimeout(footnoteTimerRef.current);
                update('footnote', val);
              }
            }}
            onChange={e => {
              const val = e.target.value;
              if (isCollab) {
                setFootnoteDraft(val);
                if (!footnoteCompRef.current) {
                  if (footnoteTimerRef.current) clearTimeout(footnoteTimerRef.current);
                  footnoteTimerRef.current = setTimeout(() => update('footnote', val), 350);
                }
              } else {
                update('footnote', val);
              }
              if (val.trim() && !trackedRef.current.footnote) { trackedRef.current.footnote = true; track('fill_footnote'); }
            }}
            onBlur={e => {
              footnoteFocusRef.current = false;
              if (isCollab) {
                if (footnoteTimerRef.current) { clearTimeout(footnoteTimerRef.current); footnoteTimerRef.current = null; }
                update('footnote', e.currentTarget.value);
              }
            }}
            placeholder="脚注..."
            rows={2}
            className={`${inputClass} resize-none`}
          />
        </div>
      </div>
    </>
  );
}
