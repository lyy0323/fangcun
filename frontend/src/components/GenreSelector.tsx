import { useState, useEffect, useRef } from 'react';
import { useBoardContext, createBoard } from '../context/BoardContext';
import { rulesList, track } from '../lib/api';
import { SHI_CHAR_COUNTS, PAILV_OPTIONS, PAILV_DEFAULT_COUPLETS, type RuleListItem, type Board } from '../lib/types';
import { X, ArrowLeft } from 'lucide-react';
import { ImportPoemModal } from './ImportPoemModal';

export function GenreSelector() {
  const { state, dispatch } = useBoardContext();
  const [step, setStep] = useState<'genre' | 'shi' | 'ci'>('genre');
  const [ciRules, setCiRules] = useState<RuleListItem[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [showImport, setShowImport] = useState(false);
  const [importMsg, setImportMsg] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  // 预取词牌列表：选择器一打开就开始加载，用户点「词」时通常已就绪，
  // 避免在词牌界面空等后端代理 2-4 秒。
  useEffect(() => {
    if (ciRules.length === 0) {
      rulesList('Ci', { basic: true }).then(setCiRules).catch(() => {});
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (step === 'ci' && ciRules.length === 0) {
      setLoading(true);
      // 只需要 name/char_count：完整词谱列表响应约 3.4 MB，经代理往返可达数秒
      rulesList('Ci', { basic: true })
        .then(r => { setCiRules(r); setLoading(false); })
        .catch(() => { setLoading(false); setLoadError(true); });
    }
  }, [step, ciRules.length, reloadNonce]);

  const selectShi = (label: string, charCountOverride?: number) => {
    const charCount = charCountOverride ?? SHI_CHAR_COUNTS[label];
    const board = createBoard('Shi', label, charCount);
    dispatch({ type: 'ADD_BOARD', board });
    track('create_board', { genre: 'Shi', rule: label });
  };

  const selectCi = (rule: RuleListItem) => {
    const board = createBoard('Ci', rule.name, rule.char_count);
    dispatch({ type: 'ADD_BOARD', board });
    track('create_board', { genre: 'Ci', rule: rule.name });
  };

  const [showCount, setShowCount] = useState(100);
  const filtered = ciRules.filter(r => r.name.includes(search));
  const hasMore = filtered.length > showCount;

  // 搜索词变化时重置显示数量
  const handleSearchChange = (val: string) => {
    setSearch(val);
    setShowCount(100);
  };

  const randomLongpu = () => {
    const longpu = ciRules.filter(r => r.name.includes('龙谱'));
    if (longpu.length === 0) return;
    const pick = longpu[Math.floor(Math.random() * longpu.length)];
    const cipai = pick.name.split('_')[0];
    handleSearchChange(cipai);
  };

  const handleImportBoards = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const data = JSON.parse(reader.result as string);
        if (!data.boards || !Array.isArray(data.boards)) {
          setImportMsg('文件格式无效');
          return;
        }
        const incoming = data.boards as Board[];
        const incomingFolders = Array.isArray(data.folders) ? data.folders : [];
        const existingIds = new Set(state.boards.map(b => b.id));
        const newCount = incoming.filter(b => !existingIds.has(b.id)).length;
        const skipCount = incoming.length - newCount;
        dispatch({ type: 'IMPORT_BOARDS', boards: incoming, folders: incomingFolders });
        track('import_boards', { count: newCount });
        const parts = [`导入 ${newCount} 个画板`];
        if (skipCount > 0) parts.push(`跳过 ${skipCount} 个重复`);
        setImportMsg(parts.join('，'));
      } catch {
        setImportMsg('文件解析失败');
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  return (
    <div className="fixed inset-0 bg-[var(--overlay)] z-50 flex items-center justify-center p-4">
      <div className="bg-[var(--bg-card)] rounded-2xl shadow-[var(--shadow)] w-full max-w-md max-h-[80vh] flex flex-col overflow-hidden">
        {/* 头部 */}
        <div className="p-4 border-b border-[var(--border)] flex items-center">
          {/* 左侧：返回或占位 */}
          <div className="w-8">
            {step !== 'genre' && (
              <button className="w-6 h-6 rounded-full flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--accent-light)]" onClick={() => setStep('genre')}>
                <ArrowLeft size={14} />
              </button>
            )}
          </div>
          {/* 标题居中 */}
          <h3 className="flex-1 text-center font-semibold text-base">
            {step === 'genre' ? '选择体裁' : step === 'shi' ? '选择诗体' : '选择词牌'}
          </h3>
          {/* 右侧：关闭或占位 */}
          <div className="w-8 flex justify-end">
            {state.boards.length > 0 && (
              <button
                className="w-6 h-6 rounded-full flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--accent-light)]"
                onClick={() => dispatch({ type: 'SHOW_GENRE_SELECTOR', show: false })}
              >
                <X size={14} />
              </button>
            )}
          </div>
        </div>

        <div className="p-4 flex-1 overflow-y-auto">
          {/* 第一步: 诗/词 */}
          {step === 'genre' && (
            <div className="flex flex-col items-center py-8">
              <div className="flex gap-3 justify-center">
                <button
                  className="w-[5.5rem] h-[5.5rem] sm:w-28 sm:h-28 rounded-2xl border-2 border-[var(--border)] hover:border-[var(--accent)] hover:bg-[var(--accent-light)] flex flex-col items-center justify-center gap-2 transition-all"
                  onClick={() => setStep('shi')}
                >
                  <span className="text-3xl">诗</span>
                  <span className="text-xs text-[var(--text-secondary)]">近体·古体</span>
                </button>
                <button
                  className="w-[5.5rem] h-[5.5rem] sm:w-28 sm:h-28 rounded-2xl border-2 border-[var(--border)] hover:border-[var(--accent)] hover:bg-[var(--accent-light)] flex flex-col items-center justify-center gap-2 transition-all"
                  onClick={() => setStep('ci')}
                >
                  <span className="text-3xl">词</span>
                  <span className="text-xs text-[var(--text-secondary)]">词牌</span>
                </button>
                <button
                  className="w-[5.5rem] h-[5.5rem] sm:w-28 sm:h-28 rounded-2xl border-2 border-[var(--border)] hover:border-[var(--accent)] hover:bg-[var(--accent-light)] flex flex-col items-center justify-center gap-2 transition-all"
                  onClick={() => {
                    const board = createBoard('Free', '自由', 0);
                    dispatch({ type: 'ADD_BOARD', board });
                    track('create_board', { genre: 'Free', rule: '自由诗' });
                  }}
                >
                  <span className="text-3xl">文</span>
                  <span className="text-xs text-[var(--text-secondary)]">自由诗</span>
                </button>
              </div>
              <button
                className="mt-6 text-xs text-[var(--text-muted)] hover:text-[var(--accent)] transition-colors"
                onClick={() => setShowImport(true)}
              >
                导入前人作品
              </button>
              <button
                className="mt-2 text-xs text-[var(--text-muted)] hover:text-[var(--accent)] transition-colors"
                onClick={() => fileRef.current?.click()}
              >
                导入「方寸」画板集
              </button>
              <input ref={fileRef} type="file" accept=".json" className="hidden" onChange={handleImportBoards} />
              {importMsg && <div className="mt-2 text-xs text-[var(--accent)]">{importMsg}</div>}
            </div>
          )}

          {/* 第二步(诗): 五绝/七绝/五律/七律/五排/七排/古体诗 */}
          {step === 'shi' && (
            <div className="grid grid-cols-2 gap-3 py-4">
              {Object.entries(SHI_CHAR_COUNTS).map(([label, count]) => (
                <button
                  key={label}
                  className="h-16 rounded-xl border-2 border-[var(--border)] hover:border-[var(--accent)] hover:bg-[var(--accent-light)] flex flex-col items-center justify-center transition-all"
                  onClick={() => selectShi(label)}
                >
                  <span className="font-semibold">{label}</span>
                  <span className="text-xs text-[var(--text-muted)]">{count}字</span>
                </button>
              ))}
              {PAILV_OPTIONS.map(({ label, defaultChars }) => (
                <button
                  key={label}
                  className="h-16 rounded-xl border-2 border-[var(--border)] hover:border-[var(--accent)] hover:bg-[var(--accent-light)] flex flex-col items-center justify-center transition-all"
                  onClick={() => selectShi(label, defaultChars)}
                >
                  <span className="font-semibold">{label}</span>
                  <span className="text-xs text-[var(--text-muted)]">默认{PAILV_DEFAULT_COUPLETS}联</span>
                </button>
              ))}
              <button
                className="col-span-2 h-14 rounded-xl border-2 border-dashed border-[var(--border)] hover:border-[var(--accent)] hover:bg-[var(--accent-light)] flex flex-col items-center justify-center transition-all"
                onClick={() => {
                  const board = createBoard('Free', '古体诗', 0, '古体诗');
                  dispatch({ type: 'ADD_BOARD', board });
                  track('create_board', { genre: 'Free', rule: '古体诗' });
                }}
              >
                <span className="font-semibold">古体诗</span>
                <span className="text-xs text-[var(--text-muted)]">不限格律</span>
              </button>
            </div>
          )}

          {/* 第二步(词): 搜索 + 列表 */}
          {step === 'ci' && (
            <>
              <input
                className="w-full h-10 border border-[var(--grid-empty-border)] rounded-lg px-3 text-sm mb-3 outline-none focus:border-[var(--accent)]"
                placeholder="搜索词牌名..."
                value={search}
                onChange={e => handleSearchChange(e.target.value)}
                autoFocus
              />
              {loading && <div className="text-center text-[var(--text-muted)] py-8">加载中...</div>}
              {!loading && loadError && (
                <div className="flex flex-col items-center py-8 gap-2">
                  <div className="text-xs text-[var(--text-muted)]">词牌列表加载失败，请检查网络后重试</div>
                  <button
                    className="px-3 py-1 text-xs rounded-md border border-[var(--border)] text-[var(--text-secondary)] hover:text-[var(--accent)] hover:bg-[var(--accent-light)]"
                    onClick={() => { setLoadError(false); setReloadNonce(n => n + 1); }}
                  >
                    重试
                  </button>
                </div>
              )}
              <div className="space-y-1 max-h-[50vh]">
                {/* 随机一个（仅搜索框为空时显示） */}
                {!loading && !search && ciRules.length > 0 && (
                  <button
                    className="w-full text-left px-3 py-2 rounded-lg hover:bg-amber-50 flex items-center gap-2 text-sm border border-dashed border-amber-300 mb-2"
                    onClick={randomLongpu}
                  >
                    <span className="text-amber-500">🎲</span>
                    <span className="text-amber-700">随机一个词牌</span>
                  </button>
                )}
                {filtered.slice(0, showCount).map(r => (
                  <button
                    key={r.name}
                    className="w-full text-left px-3 py-2 rounded-lg hover:bg-[var(--accent-light)] flex justify-between items-center text-sm"
                    onClick={() => selectCi(r)}
                  >
                    <span>{r.name}</span>
                    <span className="text-[var(--text-muted)] text-xs">{r.char_count}字</span>
                  </button>
                ))}
                {/* 加载更多 */}
                {!loading && hasMore && (
                  <button
                    className="w-full py-2 text-center text-sm text-[var(--accent)] hover:text-[var(--accent)] hover:bg-[var(--accent-light)] rounded-lg"
                    onClick={() => setShowCount(prev => prev + 100)}
                  >
                    加载更多（还有 {filtered.length - showCount} 个）
                  </button>
                )}
                {!loading && !loadError && filtered.length === 0 && (
                  <div className="text-center text-[var(--text-muted)] py-4">未找到匹配词牌</div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
      {showImport && <ImportPoemModal onClose={() => setShowImport(false)} />}
    </div>
  );
}
