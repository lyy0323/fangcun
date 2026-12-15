import { useState, useEffect, useRef } from 'react';
import { BoardProvider } from './context/BoardContext';
import { CollabProvider, useCollab } from './context/CollabContext';
import { TopBar } from './components/TopBar';
import { CollabModals } from './components/CollabModals';
import { GridEditor } from './components/GridEditor';
import { FreeEditor } from './components/FreeEditor';
import { RhymePanel } from './components/RhymePanel';
import { GenreSelector } from './components/GenreSelector';
import { Onboarding } from './components/Onboarding';
import { InspirationBoard } from './components/InspirationBoard';
import { Dictionary } from './components/Dictionary';
import { useBoardContext, useActiveBoard, createBoard } from './context/BoardContext';
import { Lightbulb, BookOpen, PanelLeftClose, PanelRightClose } from 'lucide-react';
import Slides from './slides/Slides';
import SlidesV3 from './slides/SlidesV3';
import { track } from './lib/api';

// Android WebView 始终走移动端布局（部分设备 viewport >= 1024px 会误触桌面模式）
const isAndroid = navigator.userAgent.includes('FangcunAndroid');
// 桌面端断点 class：Android 上禁用，强制移动布局
const lgShow = isAndroid ? '' : 'lg:flex';
const lgBlock = isAndroid ? '' : 'lg:block';
const lgHide = isAndroid ? '' : 'lg:hidden';
const lgPad = isAndroid ? 'p-4' : 'p-4 lg:p-6';

function MobileDrawer({ side, open, onClose, title, children }: {
  side: 'left' | 'right';
  open: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
}) {
  const isLeft = side === 'left';
  return (
    <>
      {/* 半透明遮罩 */}
      <div
        className={`${lgHide} fixed inset-0 bg-[var(--overlay)] z-40 transition-opacity duration-200 ${open ? 'opacity-100' : 'opacity-0 pointer-events-none'}`}
        onClick={onClose}
      />
      {/* 抽屉面板 */}
      <div
        className={`${lgHide} fixed top-12 bottom-0 z-50 w-[55%] max-w-[280px] bg-[var(--bg-card)] shadow-[var(--shadow)] flex flex-col transition-transform duration-250 ease-out
          ${isLeft ? 'left-0 rounded-r-xl' : 'right-0 rounded-l-xl'}
          ${open
            ? 'translate-x-0'
            : isLeft ? '-translate-x-full' : 'translate-x-full'
          }`}
      >
        {/* 头部 */}
        <div className={`flex items-center gap-2 px-3 py-2 border-b border-[var(--border)] shrink-0 ${isLeft ? '' : 'flex-row-reverse'}`}>
          <button className="w-5 h-5 rounded flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--accent)] transition-colors shrink-0" onClick={onClose}>
            {isLeft ? <PanelLeftClose size={14} /> : <PanelRightClose size={14} />}
          </button>
          <span className="text-xs font-medium text-[var(--text)]">{title}</span>
        </div>
        {/* 内容 */}
        <div className="flex-1 overflow-y-auto p-3">
          {children}
        </div>
      </div>
    </>
  );
}

function Layout() {
  const { state, dispatch } = useBoardContext();
  const { isCollab } = useCollab();
  const board = useActiveBoard();
  const [mobilePanel, setMobilePanel] = useState<'left' | 'right' | null>(null);
  const ciyunHandled = useRef(false);

  // Android safe area offset for fixed buttons
  const safeTop = isAndroid ? Math.min((window as any).__STATUS_BAR_HEIGHT__ ?? 0, 24) : 0;
  const btnTop = 56 + safeTop; // 56px = top-14 default

  // Undo/Redo keyboard shortcuts（联句模式下禁用撤销/重做）
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod || e.key.toLowerCase() !== 'z') return;
      if (isCollab) {
        e.preventDefault();
        return;
      }
      e.preventDefault();
      dispatch({ type: e.shiftKey ? 'REDO' : 'UNDO' });
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [dispatch, isCollab]);

  const togglePanel = (p: 'left' | 'right') => setMobilePanel(prev => prev === p ? null : p);

  // 次韵导入：从 URL params 创建预填画板
  useEffect(() => {
    if (ciyunHandled.current) return;
    const params = new URLSearchParams(window.location.search);
    if (!params.has('ciyun')) return;
    ciyunHandled.current = true;

    const genre = params.get('genre') as 'Shi' | 'Ci' | null;
    const rule = params.get('rule');
    const charCount = parseInt(params.get('chars') || '0', 10);
    const title = params.get('title') || '';
    const rhymesRaw = params.get('rhymes') || '';
    const book = params.get('book') || '';

    if (!genre || !rule || !charCount) {
      window.history.replaceState({}, '', '/');
      return;
    }

    const newBoard = createBoard(genre, rule, charCount);
    if (title) newBoard.title = title;
    if (book) newBoard.rhymeBookName = book;

    // 填入韵脚字：格式 "pos:char,pos:char,..."
    if (rhymesRaw) {
      for (const pair of rhymesRaw.split(',')) {
        const [posStr, char] = pair.split(':');
        const pos = parseInt(posStr, 10);
        if (!isNaN(pos) && char && pos < newBoard.sections[0].poemChars.length) {
          newBoard.sections[0].poemChars[pos] = char;
        }
      }
    }

    dispatch({ type: 'ADD_BOARD', board: newBoard });
    track('import_ciyun', { genre, rule });
    window.history.replaceState({}, '', '/');
  }, [dispatch]);

  // 字典韵部点击联动：移动端自动打开韵部面板
  useEffect(() => {
    if (state.rhymeOverride) setMobilePanel('right');
  }, [state.rhymeOverride]);

  return (
    <div className="h-screen flex flex-col overflow-hidden">
      <TopBar />
      {/* 新手引导：仅 0 作品且未看过时展示，可跳过 */}
      <Onboarding />
      {state.showGenreSelector && <GenreSelector />}
      {board && (
        <div className="flex flex-1 min-h-0 relative">
          {/* 左侧栏 — 桌面端常驻（Android 上不挂载） */}
          {!isAndroid && (
            <aside className={`w-[20%] border-r border-[var(--border)] p-3 hidden ${lgShow} flex-col shrink-0`}>
              <h3 className="text-xs font-medium text-[var(--text-secondary)] mb-2">灵感板</h3>
              <div className="flex-1 overflow-hidden min-h-0">
                <InspirationBoard />
              </div>
            </aside>
          )}

          {/* 中栏 */}
          <main className="flex-1 flex flex-col min-h-0 min-w-0">
            {/* 正文网格区 */}
            <div data-onb="onb-canvas" className={`flex-1 flex flex-col items-center overflow-y-auto ${lgPad} relative`}>
              {/* 移动端侧边触发按钮 */}
              <button
                className={`${lgHide} fixed left-3 z-20 w-8 h-8 rounded-lg bg-[var(--bg-card)] border border-[var(--border)] flex items-center justify-center text-[var(--text-muted)] hover:bg-[var(--accent-light)] hover:text-[var(--accent)] transition-colors`}
                style={{ top: btnTop }}
                onClick={() => togglePanel('left')}
                title="灵感板"
              >
                <Lightbulb size={16} />
              </button>
              <button
                className={`${lgHide} fixed right-3 z-20 w-8 h-8 rounded-lg bg-[var(--bg-card)] border border-[var(--border)] flex items-center justify-center text-[var(--text-muted)] hover:bg-[var(--accent-light)] hover:text-[var(--accent)] transition-colors`}
                style={{ top: btnTop }}
                onClick={() => togglePanel('right')}
                title="韵部"
              >
                <BookOpen size={16} />
              </button>
              {board?.genre === 'Free' ? <FreeEditor /> : <GridEditor />}
            </div>
            <Dictionary />
          </main>

          {/* 右侧栏 — 桌面端常驻（Android 上永远隐藏，不挂载避免抢占 rhymeOverride） */}
          {!isAndroid && (
            <aside className={`w-[30%] border-l border-[var(--border)] overflow-y-auto hidden ${lgBlock} shrink-0`}>
              <RhymePanel />
            </aside>
          )}

          {/* 移动端侧滑抽屉 — Android 上仅激活时渲染，避免部分 WebView transform 不生效 */}
          {(!isAndroid || mobilePanel === 'left') && (
            <MobileDrawer side="left" open={mobilePanel === 'left'} onClose={() => setMobilePanel(null)} title="灵感板">
              <InspirationBoard />
            </MobileDrawer>
          )}
          {(!isAndroid || mobilePanel === 'right') && (
            <MobileDrawer side="right" open={mobilePanel === 'right'} onClose={() => setMobilePanel(null)} title="韵部">
              <RhymePanel />
            </MobileDrawer>
          )}
        </div>
      )}
      {!board && !state.showGenreSelector && (
        <div className="flex-1 flex items-center justify-center text-[var(--text-muted)]">
          无画板，请点击右上角"+"新建
        </div>
      )}
      <CollabModals />
    </div>
  );
}

/** 简单 hash 路由：#slides 产品介绍 / #slidesv3 v3 宣传 */
function useHashRoute() {
  const [hash, setHash] = useState(window.location.hash);
  useEffect(() => {
    const onHash = () => setHash(window.location.hash);
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  return hash;
}

export default function App() {
  const hash = useHashRoute();

  if (hash === '#slides') {
    return <Slides />;
  }
  if (hash === '#slidesv3') {
    return <SlidesV3 />;
  }

  return (
    <BoardProvider>
      <CollabProvider>
        <Layout />
      </CollabProvider>
    </BoardProvider>
  );
}
