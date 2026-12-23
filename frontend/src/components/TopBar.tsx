import { useState, useEffect, useRef, useCallback } from 'react';
import { useBoardContext, useActiveBoard } from '../context/BoardContext';
import { useCollab } from '../context/CollabContext';
import { flattenTitle, PLACEHOLDER, getShiSentenceLen } from '../lib/types';
import { shouldExcludeImagesFromImportExport, stripBoardsImageInspirations } from '../lib/inspirationImagePerf';
import { Layers, Plus, ClipboardType, Check, Upload, Sun, Moon, Settings, ChevronRight, ChevronDown, X, BookOpen, Library, Lightbulb, SendHorizontal, ExternalLink, Download, FolderUp, ImageDown, ScrollText, FolderPlus, Pencil, FolderInput, ChevronUp, ArrowUpDown, ArrowDown, ArrowUp, ArrowDownAZ, Undo2, Redo2, FileText, Compass, LogOut, Link2, Archive, RefreshCw } from 'lucide-react';
import type { Board, SortMode } from '../lib/types';
import { track } from '../lib/api';
import { buildBoardMarkdown } from '../lib/markdownRoundTrip';
import { formatLianjuText, isLianjuBoard } from '../lib/lianjuFormat';
import { buildRoomShareUrl } from '../lib/collabClient';
import { NYYY_PROFILE_URL, clearCachedNyyyProfile } from '../lib/nyyyAuth';
import { AvatarStack } from './AvatarStack';
import { ExportPreview } from './ExportPreview';
import { MetadataPopover } from './MetadataPopover';
import { UploadModal } from './UploadModal';

function SettingsModal({
  onClose,
  onExportMarkdown,
  initialSection = null,
  isCollab = false,
}: {
  onClose: () => void;
  onExportMarkdown: () => void;
  initialSection?: string | null;
  isCollab?: boolean;
}) {
  const { state, dispatch } = useBoardContext();
  const [openSection, setOpenSection] = useState<string | null>(initialSection);
  const [importMsg, setImportMsg] = useState<string | null>(null);
  const [defaultAuthor, setDefaultAuthor] = useState(() => localStorage.getItem('default_author') ?? '');
  const [legacyIdEnabled, setLegacyIdEnabled] = useState(() => localStorage.getItem('fangcun_legacy_id') === '1');
  const [seqStyle, setSeqStyle] = useState<'space' | 'paren'>(() => (localStorage.getItem('fangcun_seq_style') as 'space' | 'paren') || 'space');
  const [titleSpacing, setTitleSpacing] = useState(() => localStorage.getItem('fangcun_title_spacing') === '1');
  const [apiKey, setApiKey] = useState(() => localStorage.getItem('fangcun_sk') ?? '');
  const [exportFormat, setExportFormat] = useState<'plain' | 'markdown'>(() => (localStorage.getItem('fangcun_export_format') as 'plain' | 'markdown') || 'plain');
  const [exportAuthor, setExportAuthor] = useState<'off' | 'override' | 'all'>(() => (localStorage.getItem('fangcun_export_author') as 'off' | 'override' | 'all') || 'all');
  const [exportDate, setExportDate] = useState(() => localStorage.getItem('fangcun_export_date') !== '0');
  const toggle = (id: string) => setOpenSection(prev => prev === id ? null : id);

  const localBoardCount = state.boards.filter(b => !b.id.startsWith('collab:')).length;

  function handleExport() {
    const localBoards = state.boards.filter(b => !b.id.startsWith('collab:'));
    const data: Record<string, unknown> = {
      version: 1,
      app: 'fangcun',
      exportedAt: new Date().toISOString(),
      boards: shouldExcludeImagesFromImportExport() ? stripBoardsImageInspirations(localBoards) : localBoards,
    };
    if (state.folders.length > 0) {
      data.folders = state.folders;
    }
    const prefs: Record<string, string> = {};
    if (defaultAuthor) prefs.default_author = defaultAuthor;
    if (legacyIdEnabled) prefs.fangcun_legacy_id = '1';
    if (seqStyle !== 'space') prefs.fangcun_seq_style = seqStyle;
    if (titleSpacing) prefs.fangcun_title_spacing = '1';
    if (exportFormat !== 'plain') prefs.fangcun_export_format = exportFormat;
    if (exportAuthor !== 'all') prefs.fangcun_export_author = exportAuthor;
    if (!exportDate) prefs.fangcun_export_date = '0';
    if (Object.keys(prefs).length > 0) data.preferences = prefs;
    const json = JSON.stringify(data, null, 2);
    const ts = new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-');
    const author = localStorage.getItem('default_author') || '';
    const fileName = author ? `fangcun-${author}-${ts}.json` : `fangcun-boards-${ts}.json`;

    if (window.AndroidBridge?.saveFile) {
      window.AndroidBridge.saveFile(json, fileName, 'application/json');
    } else {
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      a.click();
      URL.revokeObjectURL(url);
    }
    track('export_boards', { count: localBoards.length });
  }

  function handleImport(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const data = JSON.parse(reader.result as string);
        if (!data.boards || !Array.isArray(data.boards)) {
          setImportMsg('文件格式无效：缺少 boards 字段');
          return;
        }
        const incoming = data.boards as Board[];
        const incomingFolders = Array.isArray(data.folders) ? data.folders : [];
        const existingIds = new Set(state.boards.map(b => b.id));
        const newCount = incoming.filter(b => !existingIds.has(b.id)).length;
        const skipCount = incoming.length - newCount;
        const existingFolderIds = new Set(state.folders.map(f => f.id));
        const newFolderCount = incomingFolders.filter((f: { id: string }) => !existingFolderIds.has(f.id)).length;
        dispatch({ type: 'IMPORT_BOARDS', boards: incoming, folders: incomingFolders });
        if (data.preferences && typeof data.preferences === 'object') {
          const p = data.preferences as Record<string, string>;
          if (p.default_author) { localStorage.setItem('default_author', p.default_author); setDefaultAuthor(p.default_author); }
          if (p.fangcun_legacy_id) { localStorage.setItem('fangcun_legacy_id', p.fangcun_legacy_id); setLegacyIdEnabled(p.fangcun_legacy_id === '1'); }
          if (p.fangcun_seq_style) { localStorage.setItem('fangcun_seq_style', p.fangcun_seq_style); setSeqStyle(p.fangcun_seq_style as 'space' | 'paren'); }
          if (p.fangcun_title_spacing) { localStorage.setItem('fangcun_title_spacing', p.fangcun_title_spacing); setTitleSpacing(p.fangcun_title_spacing === '1'); }
          if (p.fangcun_export_format) { localStorage.setItem('fangcun_export_format', p.fangcun_export_format); setExportFormat(p.fangcun_export_format as 'plain' | 'markdown'); }
          if (p.fangcun_export_author) { localStorage.setItem('fangcun_export_author', p.fangcun_export_author); setExportAuthor(p.fangcun_export_author as 'off' | 'override' | 'all'); }
          if (p.fangcun_export_date) { localStorage.setItem('fangcun_export_date', p.fangcun_export_date); setExportDate(p.fangcun_export_date !== '0'); }
        }
        track('import_boards', { count: newCount });
        const parts = [`导入 ${newCount} 个画板`];
        if (newFolderCount > 0) parts.push(`${newFolderCount} 个文件夹`);
        if (skipCount > 0) parts.push(`跳过 ${skipCount} 个重复`);
        setImportMsg(parts.join('，'));
      } catch {
        setImportMsg('文件解析失败，请检查 JSON 格式');
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  }

  const sections = [
    {
      id: 'tutorial',
      title: '教程',
      content: (
        <div className="text-sm text-[var(--text-secondary)] space-y-3 leading-relaxed">
          {/* 新手引导入口：关闭设置后以聚光灯引导重播 */}
          <div className="flex items-center justify-between gap-2 rounded-xl border border-[var(--accent)] bg-[var(--accent-light)] px-3 py-2.5">
            <div className="min-w-0">
              <p className="text-[13px] font-medium text-[var(--accent)] flex items-center gap-1.5">
                <Compass size={14} /> 新手引导
              </p>
              <p className="text-[11px] text-[var(--text-muted)] mt-0.5">分步介绍顶部按钮、创作网格、字典与韵部面板</p>
            </div>
            <button
              disabled={isCollab}
              onClick={() => { dispatch({ type: 'SET_ONBOARDING', open: true }); onClose(); }}
              className="shrink-0 text-xs px-3 py-1.5 rounded-lg bg-[var(--accent)] text-white font-medium hover:opacity-90 transition-opacity disabled:opacity-40 disabled:pointer-events-none"
            >
              重新开始
            </button>
          </div>
          <div>
            <p className="font-medium text-[var(--text)] flex items-center gap-1.5">顶部按钮</p>
            <ul className="mt-1 space-y-1.5 pl-1">
              <li className="flex items-start gap-2"><span className="shrink-0 w-5 h-5 rounded border border-[var(--border)] flex items-center justify-center mt-0.5"><Layers size={11} /></span><span><b>画板切换</b> — 管理多个创作画板，支持文件夹分组和排序</span></li>
              <li className="flex items-start gap-2"><span className="shrink-0 w-5 h-5 rounded border border-[var(--border)] flex items-center justify-center mt-0.5"><ScrollText size={11} /></span><span><b>元数据</b> — 署名、日期（支持农历/公历）、序言、脚注；组诗可为每首单独配置</span></li>
              <li className="flex items-start gap-2"><span className="shrink-0 w-5 h-5 rounded border border-[var(--border)] flex items-center justify-center mt-0.5"><Moon size={11} /></span><span><b>深浅模式</b> — 切换浅色/深色主题</span></li>
              <li className="flex items-start gap-2"><span className="shrink-0 w-5 h-5 rounded border border-[var(--border)] flex items-center justify-center mt-0.5"><Settings size={11} /></span><span><b>设置</b> — 教程、署名、导入导出、API Key、实验性选项</span></li>
              <li className="flex items-start gap-2"><span className="shrink-0 w-5 h-5 rounded border border-[var(--border)] flex items-center justify-center mt-0.5"><Download size={11} /></span><span><b>导出菜单</b> — 复制文字、导出图片、上传至南洋吟游</span></li>
              <li className="flex items-start gap-2"><span className="shrink-0 w-5 h-5 rounded border border-[var(--border)] flex items-center justify-center mt-0.5"><Plus size={11} /></span><span><b>新建</b> — 选择诗/词/自由诗体裁创建新画板</span></li>
            </ul>
          </div>
          <div>
            <p className="font-medium text-[var(--text)] flex items-center gap-1.5">创作网格（诗/词）</p>
            <ul className="list-disc pl-4 mt-1 space-y-1">
              <li>点击格子输入汉字，光标自动前进</li>
              <li>系统实时校验平仄与韵律，错误处标红提示</li>
              <li>点击已填字可在下方字典查询该字韵部</li>
              <li>Shift+点击可多选文字，查询对语</li>
              <li>点击标点可替换为其他常规标点</li>
              <li>悬停字格 1 秒可添加辅助标点（引号/书名号）</li>
              <li>组诗模式：添加多首，每首可独立配置序言/脚注/日期</li>
            </ul>
          </div>
          <div>
            <p className="font-medium text-[var(--text)] flex items-center gap-1.5">自由诗编辑器</p>
            <ul className="list-disc pl-4 mt-1 space-y-1">
              <li>逐行输入，支持全角标点</li>
              <li>自动检测韵脚并着色标记</li>
              <li>沉浸模式隐藏辅助元素，专注创作</li>
            </ul>
          </div>
          <div>
            <p className="font-medium text-[var(--text)] flex items-center gap-1.5">导出图片</p>
            <ul className="list-disc pl-4 mt-1 space-y-1">
              <li>23 款配色主题，多款字体可选</li>
              <li>自由诗支持左/居中/两端对齐</li>
              <li>竖排标题自动转换竖排标点</li>
              <li>长按图片可保存（移动端）</li>
            </ul>
          </div>
          <div>
            <p className="font-medium text-[var(--text)] flex items-center gap-1.5">底部字典</p>
            <ul className="mt-1 space-y-1.5 pl-1">
              <li>输入汉字实时搜索，无需按回车</li>
              <li><b>韵部</b> — 查看字所属韵部，点击可联动右侧韵部面板</li>
              <li><b>词首/词末</b> — 按首字或末字查词组，支持按平仄和字数筛选</li>
              <li><b>对语</b> — 查找对仗词组，点击可直接填入对仗位置</li>
              <li className="flex items-start gap-2"><span className="shrink-0 w-5 h-5 rounded border border-[var(--border)] flex items-center justify-center mt-0.5"><SendHorizontal size={11} /></span><span>将输入内容发送到创作网格当前光标处</span></li>
            </ul>
          </div>
          <div>
            <p className="font-medium text-[var(--text)] flex items-center gap-1.5"><span className="shrink-0 w-5 h-5 rounded border border-[var(--border)] flex items-center justify-center"><BookOpen size={11} /></span>右侧韵部面板</p>
            <ul className="list-disc pl-4 mt-1 space-y-1">
              <li>浏览完整韵书（平水韵/词林正韵/中华通韵），按韵部分类查看韵字</li>
              <li>在字典中点击韵部标签可联动切换到对应韵部</li>
              <li>点击韵脚字可跳转到对应韵部</li>
              <li>移动端点击右上角书本图标呼出</li>
            </ul>
          </div>
          <div>
            <p className="font-medium text-[var(--text)] flex items-center gap-1.5"><span className="shrink-0 w-5 h-5 rounded border border-[var(--border)] flex items-center justify-center"><Lightbulb size={11} /></span>左侧灵感板</p>
            <ul className="list-disc pl-4 mt-1 space-y-1">
              <li>记录创作灵感和参考素材，支持文字和图片</li>
              <li>移动端点击左上角灯泡图标呼出</li>
            </ul>
          </div>
        </div>
      ),
    },
    {
      id: 'author',
      title: '署名',
      content: (
        <div className="text-sm text-[var(--text-secondary)] space-y-2 py-2">
          <input
            type="text"
            value={defaultAuthor}
            onChange={e => {
              const v = e.target.value;
              setDefaultAuthor(v);
              if (v) localStorage.setItem('default_author', v);
              else localStorage.removeItem('default_author');
            }}
            placeholder="输入默认署名"
            className="w-full px-3 py-2 rounded-lg bg-[var(--bg)] border border-[var(--border)] text-sm text-[var(--text)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)] transition-colors"
          />
          <p className="text-xs text-[var(--text-muted)]">设置后，导出图片将自动显示署名。可在每个画板的元数据中单独修改。</p>
        </div>
      ),
    },
    {
      id: 'import-export',
      title: '导入导出',
      content: (
        <div className="text-sm text-[var(--text-secondary)] space-y-3 py-2">
          <div className="flex gap-2">
            <button
              onClick={handleExport}
              disabled={localBoardCount === 0}
              className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-[var(--accent-light)] text-[var(--accent)] font-medium text-sm hover:opacity-80 transition-opacity disabled:opacity-40"
            >
              <Download size={14} /> 导出全部画板
            </button>
            <label className={`flex-1 flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-[var(--accent-light)] text-[var(--accent)] font-medium text-sm transition-opacity ${isCollab ? 'opacity-40 pointer-events-none' : 'hover:opacity-80 cursor-pointer'}`}>
              <FolderUp size={14} /> 导入画板
              <input type="file" accept=".json" disabled={isCollab} onChange={handleImport} className="hidden" />
            </label>
          </div>
          <p className="text-xs text-[var(--text-muted)]">导出为 JSON 文件，可在其他设备导入恢复。导入时自动跳过已存在的画板。</p>
          {importMsg && <p className="text-xs font-medium text-[var(--accent)]">{importMsg}</p>}
          <button
            onClick={onExportMarkdown}
            disabled={localBoardCount === 0}
            className="w-full flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-[var(--border)] text-[var(--text-secondary)] text-sm hover:bg-[var(--accent-light)] hover:text-[var(--accent)] transition-colors disabled:opacity-40"
          >
            <FileText size={14} /> 导出全部画板为 Markdown
          </button>
          <div className="border-t border-[var(--border)] pt-3">
            <div className="flex items-center justify-between mb-1">
              <label className="text-[10px] text-[var(--text-secondary)]">API Key（南洋吟游 / 联句）</label>
              <a
                href={NYYY_PROFILE_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-0.5 text-[10px] text-[var(--accent)] hover:underline"
              >
                获取 Key <ExternalLink size={10} />
              </a>
            </div>
            <div className="flex gap-1.5">
              <input
                type="password"
                value={apiKey}
                onChange={e => {
                  const v = e.target.value;
                  setApiKey(v);
                  clearCachedNyyyProfile();
                  if (v) localStorage.setItem('fangcun_sk', v);
                  else localStorage.removeItem('fangcun_sk');
                }}
                placeholder="sk-nyyy-..."
                className="flex-1 px-3 py-1.5 rounded-lg bg-[var(--bg)] border border-[var(--border)] text-sm text-[var(--text)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)] transition-colors font-mono"
              />
              {apiKey && (
                <button
                  className="shrink-0 text-[10px] text-[var(--text-muted)] hover:text-red-500 transition-colors px-1.5"
                  onClick={() => { setApiKey(''); clearCachedNyyyProfile(); localStorage.removeItem('fangcun_sk'); }}
                >清除</button>
              )}
            </div>
          </div>
        </div>
      ),
    },
    {
      id: 'about',
      title: '关于方寸',
      content: (
        <div className="text-sm text-[var(--text-secondary)] space-y-2 leading-relaxed">
          <p><b>方寸</b>是一款古典诗词创作辅助工具，提供实时格律校验、韵部查询和词语联想功能，助力诗词创作。</p>
          <p className="font-medium text-[var(--text)] pt-1">开发者</p>
          <p>上海交通大学国学社 · 技术部</p>
          <p className="font-medium text-[var(--text)] pt-1">联系方式</p>
          <p>guoxue_sjtu@163.com</p>
          <p className="font-medium text-[var(--text)] pt-1">开发者文档</p>
          <a
            href={navigator.userAgent.includes('FangcunAndroid') ? 'https://write.sjtuguoxue.space/docs' : '/docs'}
            target="_blank" rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-[var(--accent)] hover:underline"
          >
            API 文档 <ExternalLink size={12} />
          </a>
          <p className="font-medium text-[var(--text)] pt-1">更新日志</p>
          <ul className="list-disc pl-4 space-y-1">
            <li>v3.2.2 (12-23) — 问题修复与缓存优化</li>
            <li>v3.2.1 (12-16) — 优化联句的交互和导出体验</li>
            <li>v3.2.0 (12-15) — 新增多人「联句」共享画板：支持五排/七排实时协作、按联段自动锁定、在线诗友感知、每联作者头像标注、错行排版导出图片与一键归档分发；房主可在画板列表「共享画板」文件夹中管理活跃画板</li>
            <li>v3.1 (12-14) — 新增排律支持（五排、七排，支持任意 3–200 联动态增删联与粘贴自动扩联）</li>
            <li>维护更新 (11-28) — 修参考站「查字」查询超时：五部韵书的音韵地位合并为一次请求，查过的字本地缓存，改字时自动取消旧请求；失败不再误显示「未收录」</li>
            <li>v3.0.3 (11-16) — 导出图片：标题可手动换行、可选择横排（默认竖排），竖排西文按词旋转；导出选项随画板记忆</li>
            <li>v3.0.2 (10-27) — Bugfix：修复组诗上传标题丢失总题及序数重复问题，支持空格与括号连缀</li>
            <li>维护更新 (2026-09-27) — 修复典故、对语、同位查询失败时误显示「无结果」或其他标签结果的问题；查询失败时显示重试提示，快速切换标签时结果保持对应</li>
            <li>v3.0 (09-09) — 上古韵检测分设「诗经韵 51 部 / 楚辞韵 36 部」两套韵书，支持上古创作与校验；字典与查字新增上古释义；新建「韵书总览」参考站（五部韵书·查字·词谱·诗格·教程）并在韵书首页加入全库韵部流变桑基图（Beta）；Markdown 粘贴导入可重建标点与引号；新手引导改为聚光灯式引导；导出默认字体改为汇文明朝体；修复上传丢失序/脚注、组诗断点续传等</li>
            <li>v2.4.4 (08-15) — 组诗导出图片支持拆分多图：每张图可选包含 n 首（最大 N/2，或全部），全局序在第 1 首之前、全局脚注+日期在最后 1 首之后，署名每张图都有，预览翻页常驻、一键下载全部；长图可滚动预览</li>
            <li>v2.4.1 (07-15) — 导出图片新增字体/背景/渲染加载提示，优化字体缓存与快速切换；修复标题、水印字体不一致、偶发缺字及加载窗口高度问题，无原生粗体的字体可稳定合成粗体</li>
            <li>v2.4 (06-16) — 撤销/重做，Markdown 导出与粘贴导入，画板集含文件夹导入导出，11 款图片背景主题（墨荷/红梅/巴山/天净沙/烟柳等），导出作者三档控制</li>
            <li>v2.3 (06-16) — 标点编辑（常规替换+辅助标点挂载），导出对齐方式（左/居中/两端），组诗 per-section 元数据，上传重构（Modal 内确认+SK 鉴权），自由诗编辑器优化，Android 安全区适配</li>
            <li>v2.2 (04-30) — 同位语</li>
            <li>v2.1 (04-21) — 导出主题扩展至 23 款（纸感/棉花糖/鱼肚白/极光/春水/暮山/星河/薄荷/大理石/晨暮/丹霞/碧落/苍翠/鎏金/西湖），支持渐变、等高线、有机曲线、纹理背景</li>
            <li>v2.0 (04-20) — 组诗创作，自由诗与古体诗，沉浸模式，画板文件夹管理，署名逻辑统一</li>
            <li>v1.6.7 (04-14) — 韵书数据清洗：移除无法渲染的生僻字及污染字</li>
            <li>v1.6.6 (04-10) — Logo 品牌升级，Android 开屏诗句动画，修复部分设备面板常开</li>
            <li>v1.6.5 (04-09) — 导出字体 CDN 化，新增 6 款字体选择器</li>
            <li>v1.6.4 (04-09) — Android 适配（格律修复、图片保存、外部链接），导出下载动画优化</li>
            <li>v1.6.3 (04-09) — 修复剪贴板粘贴图片、移动端候选字长按删除</li>
            <li>v1.6.2 (04-09) — 自建字体服务，引入汇文明朝体标题字体，移除 Google Fonts 依赖</li>
            <li>v1.6.1 (04-08) — 署名功能（三层优先级），产品介绍幻灯片扩展</li>
            <li>v1.6 (04-08) — 新建画板支持搜索并导入历代诗词（80万首），自动匹配格律</li>
            <li>v1.5 (04-08) — 典故检索，词分行支持叶韵，UI 统一优化</li>
            <li>v1.4 (04-06) — 元数据编辑（序/脚注/农历），韵脚跳转韵部，导出排版重构，8套配色</li>
            <li>v1.3 (2026-04-03) — 导出图片（5套配色、高清输出），画板批量导入导出</li>
            <li>v1.2 (2026-04-02) — 开放 API 及文档，CLI 工具，API Key 认证，前端免认证</li>
            <li>v1.1 (2026-03-18) — 词库扩容至45万首，字典实时搜索，重字提醒，设置面板，字典区收起/展开动画，灵感板换行修复</li>
            <li>v1.0 (2026-02-13) — 首版上线，诗词格律校验，韵部查询，词首/词末/对语字典，灵感板</li>
          </ul>
        </div>
      ),
    },
    {
      id: 'experimental',
      title: '实验性选项',
      content: (
        <div className="text-sm text-[var(--text-secondary)] space-y-3 py-2">
          <label className="flex items-center justify-between gap-3 cursor-pointer">
            <div className="min-w-0">
              <div className="font-medium text-[var(--text)]">维护作品编号</div>
              <div className="text-xs text-[var(--text-muted)] mt-0.5">启用后可为每首作品维护编号（legacy_id），上传时自动携带</div>
            </div>
            <div
              className={`shrink-0 w-9 h-5 rounded-full transition-colors relative ${legacyIdEnabled ? 'bg-[var(--accent)]' : 'bg-[var(--border)]'}`}
              onClick={() => {
                const next = !legacyIdEnabled;
                localStorage.setItem('fangcun_legacy_id', next ? '1' : '0');
                setLegacyIdEnabled(next);
              }}
            >
              <div className={`absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-transform ${legacyIdEnabled ? 'translate-x-[18px]' : 'translate-x-0.5'}`} />
            </div>
          </label>
          <div>
            <div className="font-medium text-[var(--text)]">组诗连缀方式</div>
            <div className="text-xs text-[var(--text-muted)] mt-0.5 mb-2">上传/复制时组诗标题的编号连接方式</div>
            <div className="flex gap-0.5 border border-[var(--border)] rounded-lg p-0.5 w-fit">
              {([['space', '空格'], ['paren', '括号']] as const).map(([val, label]) => (
                <button
                  key={val}
                  onClick={() => { setSeqStyle(val); localStorage.setItem('fangcun_seq_style', val); }}
                  className={`px-3 py-1 rounded-[0.35rem] text-xs transition-colors ${seqStyle === val ? 'bg-[var(--accent)] text-white' : 'text-[var(--text-muted)] hover:bg-[var(--accent-light)]'}`}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="text-[10px] text-[var(--text-muted)] mt-1.5 font-mono">
              {seqStyle === 'space' ? '春日 其一' : '春日（其一）'}
            </div>
          </div>
          <label className="flex items-center justify-between gap-3 cursor-pointer">
            <div className="min-w-0">
              <div className="font-medium text-[var(--text)]">2字标题加空格</div>
              <div className="text-xs text-[var(--text-muted)] mt-0.5">仅导出图片时生效，如「无题」→「无 题」</div>
            </div>
            <div
              className={`shrink-0 w-9 h-5 rounded-full transition-colors relative ${titleSpacing ? 'bg-[var(--accent)]' : 'bg-[var(--border)]'}`}
              onClick={() => {
                const next = !titleSpacing;
                localStorage.setItem('fangcun_title_spacing', next ? '1' : '0');
                setTitleSpacing(next);
              }}
            >
              <div className={`absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-transform ${titleSpacing ? 'translate-x-[18px]' : 'translate-x-0.5'}`} />
            </div>
          </label>
          <div>
            <div className="font-medium text-[var(--text)]">导出文本格式</div>
            <div className="text-xs text-[var(--text-muted)] mt-0.5 mb-2">复制文字时的输出格式</div>
            <div className="flex gap-0.5 border border-[var(--border)] rounded-lg p-0.5 w-fit">
              {([['plain', '纯文本'], ['markdown', 'Markdown']] as const).map(([val, label]) => (
                <button
                  key={val}
                  onClick={() => { setExportFormat(val); localStorage.setItem('fangcun_export_format', val); }}
                  className={`px-3 py-1 rounded-[0.35rem] text-xs transition-colors ${exportFormat === val ? 'bg-[var(--accent)] text-white' : 'text-[var(--text-muted)] hover:bg-[var(--accent-light)]'}`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          <div>
            <div className="font-medium text-[var(--text)]">导出文本包含作者</div>
            <div className="text-xs text-[var(--text-muted)] mt-0.5 mb-2">复制文字和导出 Markdown 时包含署名</div>
            <div className="flex gap-0.5 border border-[var(--border)] rounded-lg p-0.5 w-fit">
              {([['off', '关闭'], ['override', '覆盖'], ['all', '全部']] as const).map(([val, label]) => (
                <button
                  key={val}
                  onClick={() => { setExportAuthor(val); localStorage.setItem('fangcun_export_author', val); }}
                  className={`px-3 py-1 rounded-[0.35rem] text-xs transition-colors ${exportAuthor === val ? 'bg-[var(--accent)] text-white' : 'text-[var(--text-muted)] hover:bg-[var(--accent-light)]'}`}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="text-[10px] text-[var(--text-muted)] mt-1.5">
              {{ off: '不显示作者', override: '仅当作品指定署名时显示', all: '总是显示，包括全局默认署名' }[exportAuthor]}
            </div>
          </div>
          <label className="flex items-center justify-between gap-3 cursor-pointer">
            <div className="min-w-0">
              <div className="font-medium text-[var(--text)]">导出文本包含日期</div>
              <div className="text-xs text-[var(--text-muted)] mt-0.5">复制文字和导出 Markdown 时包含日期</div>
            </div>
            <div
              className={`shrink-0 w-9 h-5 rounded-full transition-colors relative ${exportDate ? 'bg-[var(--accent)]' : 'bg-[var(--border)]'}`}
              onClick={() => {
                const next = !exportDate;
                localStorage.setItem('fangcun_export_date', next ? '1' : '0');
                setExportDate(next);
              }}
            >
              <div className={`absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-transform ${exportDate ? 'translate-x-[18px]' : 'translate-x-0.5'}`} />
            </div>
          </label>
        </div>
      ),
    },
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center" onClick={onClose}>
      <div className="absolute inset-0 backdrop-blur-sm bg-black/30" />
      <div
        className="relative bg-[var(--bg-card)] rounded-2xl shadow-[var(--shadow)] w-[90%] max-w-md max-h-[80vh] overflow-hidden flex flex-col"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 pt-4 pb-3 border-b border-[var(--border)]">
          <h2 className="text-base font-semibold text-[var(--text)]">设置</h2>
          <button
            className="w-7 h-7 rounded-lg flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--accent-light)] transition-colors"
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-3 space-y-1">
          {sections.map(s => (
            <div key={s.id}>
              <button
                className="w-full flex items-center justify-between py-2.5 text-sm font-medium text-[var(--text)] hover:text-[var(--accent)] transition-colors"
                onClick={() => toggle(s.id)}
              >
                {s.title}
                <ChevronRight
                  size={14}
                  className={`text-[var(--text-muted)] transition-transform duration-200 ${openSection === s.id ? 'rotate-90' : ''}`}
                />
              </button>
              <div
                className={`overflow-hidden transition-all duration-200 ${openSection === s.id ? 'max-h-[2000px] opacity-100 pb-3' : 'max-h-0 opacity-0'}`}
              >
                {s.content}
              </div>
              <div className="border-b border-[var(--border)]" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

// 统一 topbar 图标按钮样式（画板选择/元数据/导出/其余图标按钮共用）
const ICON_BTN_CLS = 'w-8 h-8 shrink-0 rounded-lg border border-[var(--border)] flex items-center justify-center text-[var(--text-muted)] hover:bg-[var(--accent-light)] hover:text-[var(--accent)] transition-colors';

export function TopBar() {
  const { state, dispatch, canUndo, canRedo } = useBoardContext();
  const collab = useCollab();
  const board = useActiveBoard();
  const [dropOpen, setDropOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [shareCopied, setShareCopied] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsInitSection, setSettingsInitSection] = useState<string | null>(null);
  const [presenceOpen, setPresenceOpen] = useState(false);
  const [confirmArchiveOpen, setConfirmArchiveOpen] = useState(false);
  const [hostedCollapsed, setHostedCollapsed] = useState(() => localStorage.getItem('fangcun_collab_folder_collapsed') === '1');
  const [showExport, setShowExport] = useState(false);
  const [metaOpen, setMetaOpen] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [dark, setDark] = useState(() => {
    if (typeof window !== 'undefined') {
      return localStorage.getItem('theme') === 'dark' || document.documentElement.classList.contains('dark');
    }
    return false;
  });

  // 响应外部跳转到设置→API Key 的请求
  useEffect(() => {
    if (collab.settingsRequest.nonce > 0) {
      setSettingsInitSection(collab.settingsRequest.section);
      setSettingsOpen(true);
    }
  }, [collab.settingsRequest]);

  // UX 统一：画板选择 / 元数据 / 导出菜单 三弹层共用同一交互——
  // 单一全屏遮罩置于 header 首子元素（DOM 最前、低层），使其它 topbar
  // 按钮始终可 hover/点击（点击自动收起当前弹层），不再各自用高 z 遮罩挡按钮。
  const closeMenus = () => {
    setDropOpen(false); setMetaOpen(false); setExportMenuOpen(false); setPresenceOpen(false);
    setMovingBoardId(null); setSortMenuFor(null); setSortMenuPos(null);
  };
  const toggleDrop = () => {
    setMetaOpen(false); setExportMenuOpen(false); setPresenceOpen(false);
    setDropOpen(v => {
      const next = !v;
      if (next) void collab.refreshHostedRooms();
      return next;
    });
  };
  const toggleMeta = () => { setDropOpen(false); setExportMenuOpen(false); setPresenceOpen(false); setMetaOpen(v => !v); };
  const toggleExport = () => { setDropOpen(false); setMetaOpen(false); setPresenceOpen(false); setExportMenuOpen(v => !v); };
  const anyMenuOpen = dropOpen || metaOpen || exportMenuOpen || presenceOpen;

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    localStorage.setItem('theme', dark ? 'dark' : 'light');
  }, [dark]);
  
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [renamingFolderId, setRenamingFolderId] = useState<string | null>(null);
  const [movingBoardId, setMovingBoardId] = useState<string | null>(null);
  const renameRef = useRef<HTMLInputElement>(null);
  const newFolderRef = useRef<HTMLInputElement>(null);
  const [newFolderMode, setNewFolderMode] = useState(false);

  const fmt = useCallback((ts: number) => new Date(ts).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' }), []);

  const renderBoardItem = useCallback((b: typeof state.boards[0], isCustomSort = false) => {
    const created = fmt(b.createdAt);
    const modified = fmt(b.updatedAt);
    // 体裁/格式标签：词（含组词）统一显示「词」，不展开完整词牌名
    const typeLabel = b.genre === 'Ci' ? '词' : (b.sections[0]?.ruleName || '');
    return (
      <div key={b.id} className="relative group">
        <div
          className={`flex items-center justify-between px-3 py-1.5 text-sm cursor-pointer hover:bg-[var(--accent-light)] transition-colors ${b.id === state.activeBoardId ? 'bg-[var(--accent-light)] text-[var(--accent)]' : ''}`}
          onClick={() => { dispatch({ type: 'SWITCH_BOARD', id: b.id }); track('switch_board'); setDropOpen(false); setConfirmDeleteId(null); }}
        >
          <div className="truncate flex-1 mr-2">
            <div className="truncate text-[13px]">{b.title}</div>
            <div className="text-[11px] text-[var(--text-muted)]">{b.sections.length > 1 ? `${b.sections.length}首·` : ''}{typeLabel} · 建{created} 改{modified}</div>
          </div>
          <div className="flex items-center gap-0.5 shrink-0 opacity-0 group-hover:opacity-100 touch-show transition-opacity">
            {isCustomSort && (
              <>
                <button className="w-5 h-5 rounded flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--accent)]" onClick={e => { e.stopPropagation(); dispatch({ type: 'REORDER_BOARD', boardId: b.id, direction: 'up' }); }} title="上移"><ChevronUp size={11} /></button>
                <button className="w-5 h-5 rounded flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--accent)]" onClick={e => { e.stopPropagation(); dispatch({ type: 'REORDER_BOARD', boardId: b.id, direction: 'down' }); }} title="下移"><ChevronDown size={11} /></button>
              </>
            )}
            {state.folders.length > 0 && (
              <button
                className="w-5 h-5 rounded flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--accent)]"
                onClick={e => { e.stopPropagation(); setMovingBoardId(movingBoardId === b.id ? null : b.id); }}
                title="移至文件夹"
              >
                <FolderInput size={11} />
              </button>
            )}
            <button
              className="w-5 h-5 rounded flex items-center justify-center text-[var(--text-muted)] hover:text-red-500"
              onClick={e => { e.stopPropagation(); setConfirmDeleteId(b.id); }}
            >
              <X size={11} />
            </button>
          </div>
        </div>
        {movingBoardId === b.id && (
          <div className="mx-2 mb-1 border border-[var(--border)] rounded-md overflow-hidden text-[12px]">
            <button
              className={`w-full text-left px-2 py-1 hover:bg-[var(--accent-light)] ${!b.folderId ? 'text-[var(--accent)]' : ''}`}
              onClick={e => { e.stopPropagation(); dispatch({ type: 'MOVE_BOARD', boardId: b.id, folderId: null }); track('move_board'); setMovingBoardId(null); }}
            >
              根目录
            </button>
            {state.folders.map(f => (
              <button
                key={f.id}
                className={`w-full text-left px-2 py-1 hover:bg-[var(--accent-light)] ${b.folderId === f.id ? 'text-[var(--accent)]' : ''}`}
                style={{ paddingLeft: `${8 + (f.parentId ? 16 : 0)}px` }}
                onClick={e => { e.stopPropagation(); dispatch({ type: 'MOVE_BOARD', boardId: b.id, folderId: f.id }); track('move_board'); setMovingBoardId(null); }}
              >
                {f.name}
              </button>
            ))}
          </div>
        )}
        {confirmDeleteId === b.id && (
          <div className="absolute inset-0 backdrop-blur-sm flex items-center justify-center gap-3 z-10 rounded" style={{ backgroundColor: 'color-mix(in srgb, var(--bg-card) 80%, transparent)' }}>
            <button className="px-3 py-1 text-xs rounded-md border border-[var(--grid-empty-border)] text-[var(--text-secondary)] hover:bg-[var(--accent-light)]"
              onClick={e => { e.stopPropagation(); setConfirmDeleteId(null); }}>取消</button>
            <button className="px-3 py-1 text-xs rounded-md bg-red-500 text-white hover:bg-red-600"
              onClick={e => { e.stopPropagation(); dispatch({ type: 'DELETE_BOARD', id: b.id }); track('delete_board'); setConfirmDeleteId(null); }}>删除</button>
          </div>
        )}
      </div>
    );
  }, [state.activeBoardId, state.folders, confirmDeleteId, movingBoardId, fmt, dispatch]);

  const SORT_LABELS: Record<SortMode, string> = {
    'updated-desc': '修改', 'updated-asc': '修改',
    'created-desc': '创建', 'created-asc': '创建',
    'name': '名称', 'custom': '自定义',
  };
  const SORT_ICONS: Record<SortMode, React.ReactNode> = {
    'updated-desc': <ArrowDown size={9} />, 'updated-asc': <ArrowUp size={9} />,
    'created-desc': <ArrowDown size={9} />, 'created-asc': <ArrowUp size={9} />,
    'name': <ArrowDownAZ size={9} />, 'custom': <ArrowUpDown size={9} />,
  };
  const SORT_MODES: SortMode[] = ['updated-desc', 'updated-asc', 'created-desc', 'created-asc', 'name', 'custom'];

  const sortBoards = useCallback((boards: Board[], mode: SortMode) => {
    const sorted = [...boards];
    switch (mode) {
      case 'updated-desc': return sorted.sort((a, b) => b.updatedAt - a.updatedAt);
      case 'updated-asc': return sorted.sort((a, b) => a.updatedAt - b.updatedAt);
      case 'created-desc': return sorted.sort((a, b) => b.createdAt - a.createdAt);
      case 'created-asc': return sorted.sort((a, b) => a.createdAt - b.createdAt);
      case 'name': return sorted.sort((a, b) => a.title.localeCompare(b.title, 'zh-CN'));
      case 'custom': return sorted.sort((a, b) => (a.boardOrder ?? 0) - (b.boardOrder ?? 0));
    }
  }, []);

  const [sortMenuFor, setSortMenuFor] = useState<string | null>(null);

  const sortBtnRef = useRef<HTMLButtonElement>(null);
  const [sortMenuPos, setSortMenuPos] = useState<{ top: number; right: number } | null>(null);

  const renderSortButton = useCallback((folderId: string | null, mode: SortMode) => (
    <div className="relative">
      <button
        ref={sortMenuFor === (folderId ?? '__root__') ? sortBtnRef : undefined}
        className="w-5 h-5 rounded flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--accent)] transition-colors"
        onClick={e => {
          e.stopPropagation();
          const key = folderId ?? '__root__';
          if (sortMenuFor === key) {
            setSortMenuFor(null);
            setSortMenuPos(null);
          } else {
            const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
            setSortMenuPos({ top: rect.bottom + 2, right: window.innerWidth - rect.right - 10 });
            setSortMenuFor(key);
          }
        }}
        title={`排序: ${SORT_LABELS[mode]}`}
      >
        <ArrowUpDown size={11} />
      </button>
    </div>
  ), [sortMenuFor]);

  const renderFolderTree = useCallback((parentId: string | null, depth: number) => {
    const sortMode = parentId === null
      ? state.rootSortMode
      : (state.folders.find(f => f.id === parentId)?.sortMode ?? 'updated-desc');
    const folders = state.folders
      .filter(f => f.parentId === parentId)
      .sort((a, b) => a.order - b.order);
    const boards = sortBoards(
      state.boards.filter(b => (b.folderId ?? null) === parentId),
      sortMode,
    );

    return (
      <>
        {folders.map(f => {
          const isRenaming = renamingFolderId === f.id;
          return (
            <div key={f.id}>
              <div
                className="group flex items-center px-2 py-1 text-sm cursor-pointer bg-[color-mix(in_srgb,var(--text)_3.5%,transparent)] hover:bg-[var(--accent-light)] transition-colors rounded-lg"
                style={{ paddingLeft: `${12 + depth * 16}px`, margin: 4 }}
                onClick={() => dispatch({ type: 'TOGGLE_FOLDER', id: f.id })}
              >
                {f.collapsed ? <ChevronRight size={12} className="shrink-0 text-[var(--text-muted)]" /> : <ChevronDown size={12} className="shrink-0 text-[var(--text-muted)]" />}
                {isRenaming ? (
                  <input
                    ref={renameRef}
                    className="flex-1 ml-1 text-[13px] bg-transparent outline-none border-b border-[var(--accent)] px-0.5"
                    defaultValue={f.name}
                    onClick={e => e.stopPropagation()}
                    onBlur={e => {
                      const name = e.target.value.trim();
                      if (name) { dispatch({ type: 'RENAME_FOLDER', id: f.id, name }); track('rename_folder'); }
                      setRenamingFolderId(null);
                    }}
                    onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
                    autoFocus
                  />
                ) : (
                  <span className="flex-1 ml-1 text-[13px] truncate">{f.name}</span>
                )}
                <div className="flex items-center gap-0 shrink-0 opacity-0 group-hover:opacity-100 touch-show transition-opacity" onClick={e => e.stopPropagation()}>
                  {renderSortButton(f.id, f.sortMode ?? 'updated-desc')}
                  <button className="w-5 h-5 rounded flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--accent)]" onClick={() => dispatch({ type: 'MOVE_FOLDER', id: f.id, direction: 'up' })} title="上移"><ChevronUp size={11} /></button>
                  <button className="w-5 h-5 rounded flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--accent)]" onClick={() => dispatch({ type: 'MOVE_FOLDER', id: f.id, direction: 'down' })} title="下移"><ChevronDown size={11} /></button>
                  <button className="w-5 h-5 rounded flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--accent)]" onClick={() => { setRenamingFolderId(f.id); }} title="重命名"><Pencil size={10} /></button>
                  <button className="w-5 h-5 rounded flex items-center justify-center text-[var(--text-muted)] hover:text-red-500" onClick={() => { dispatch({ type: 'DELETE_FOLDER', id: f.id }); track('delete_folder'); }} title="删除文件夹"><X size={11} /></button>
                </div>
              </div>
              {!f.collapsed && (
                <div>
                  {renderFolderTree(f.id, depth + 1)}
                  {state.boards.filter(b => (b.folderId ?? null) === f.id).length === 0 && state.folders.filter(c => c.parentId === f.id).length === 0 && (
                    <div className="text-[11px] text-[var(--text-muted)] py-1" style={{ paddingLeft: `${24 + depth * 16}px` }}>空</div>
                  )}
                </div>
              )}
            </div>
          );
        })}
        {boards.map(b => (
          <div key={b.id} style={{ paddingLeft: `${depth * 16}px` }}>
            {renderBoardItem(b, sortMode === 'custom')}
          </div>
        ))}
      </>
    );
  }, [state.folders, state.boards, state.rootSortMode, renamingFolderId, dispatch, renderBoardItem, renderSortButton, sortBoards]);

  // --- 组装带标点的正文 ---
  const buildText = () => {
    if (!board) return '';
    if (board.genre === 'Free') {
      return (board.sections[0]?.lines ?? []).filter(l => l.trim()).join('\n');
    }
    if (isLianjuBoard(board, collab.isCollab)) {
      return formatLianjuText(board.sections[0], state.validations[0] ?? null);
    }
    const parts: string[] = [];

    board.sections.forEach((sec, idx) => {
      const validation = state.validations[idx] ?? null;
      const chars = sec.poemChars;
      const rhymeSet = new Set(validation?.rhyme_positions ?? []);
      const sentenceLen = board.genre === 'Shi' ? getShiSentenceLen(sec.ruleName, sec.charCount) : 0;

      if (board.sections.length > 1) {
        if (sec.sectionPreface) parts.push(sec.sectionPreface);
        if (sec.title) parts.push(sec.title);
        else if (idx > 0) parts.push('');
      }

      const getPunct = (gi: number): string => {
        if (sec.punctOverrides && gi in sec.punctOverrides) return sec.punctOverrides[gi];
        if (board.genre === 'Shi') {
          const posInCouplet = gi % (sentenceLen * 2);
          const isSentenceEnd = posInCouplet === sentenceLen - 1 || posInCouplet === sentenceLen * 2 - 1;
          if (!isSentenceEnd) return '';
          return rhymeSet.has(gi) ? '。' : '，';
        } else {
          if (!validation?.display_segments) return '';
          for (const seg of validation.display_segments) {
            const offset = gi - seg.start_index;
            if (offset >= 0 && offset < seg.rule_items.length) {
              const comment = seg.rule_items[offset].comment;
              if (rhymeSet.has(gi)) return '。';
              if (comment === '叶' || comment === '换叶') return '。';
              if (comment === '句') return '，';
              if (comment === '读') return '、';
              return '';
            }
          }
          return '';
        }
      };

      const OPENING = new Set(['「', '《', '“', '‘']);
      let text = '';
      for (let i = 0; i < chars.length; i++) {
        const am = sec.auxMarks?.[i];
        if (am) { for (const m of am) { if (OPENING.has(m)) text += m; } }
        text += chars[i] === PLACEHOLDER ? '□' : chars[i];
        if (am) { for (const m of am) { if (!OPENING.has(m)) text += m; } }
        const punct = getPunct(i);
        if (punct) text += punct;
        if (board.genre === 'Shi' && sentenceLen > 0) {
          const posInCouplet = i % (sentenceLen * 2);
          if (posInCouplet === sentenceLen * 2 - 1 && i < chars.length - 1) text += '\n';
        }
      }
      if (text.length > 0 && !/[，。、；：？！]$/.test(text)) text += '。';
      parts.push(text);
      if (board.sections.length > 1) {
        if (sec.sectionFootnote) parts.push(sec.sectionFootnote);
        if (sec.sectionDate && !sec.sectionDateHidden) parts.push(sec.sectionDate);
      }
    });

    return parts.join('\n');
  };

  const buildAllMarkdown = (opts: { author: 'off' | 'override' | 'all'; date: boolean }) => {
    const parts: string[] = [];

    const renderLevel = (parentId: string | null) => {
      const sortMode = parentId === null
        ? state.rootSortMode
        : (state.folders.find(f => f.id === parentId)?.sortMode ?? 'updated-desc');
      const folders = state.folders
        .filter(f => f.parentId === parentId)
        .sort((a, b) => a.order - b.order);
      const boards = sortBoards(
        state.boards.filter(b => !b.id.startsWith('collab:') && (b.folderId ?? null) === parentId),
        sortMode,
      );

      for (const f of folders) {
        parts.push(`## ${f.name}`, '');
        renderLevel(f.id);
      }
      for (const b of boards) {
        parts.push(buildBoardMarkdown(b, opts, state.validations), '', '---', '');
      }
    };

    renderLevel(null);
    return parts.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd();
  };

  const handleCopy = () => {
    if (!board) return;
    const format = localStorage.getItem('fangcun_export_format') || 'plain';
    const lianju = isLianjuBoard(board, collab.isCollab);
    const text = format === 'markdown'
      ? buildBoardMarkdown(board, {
          author: (localStorage.getItem('fangcun_export_author') || 'all') as 'off' | 'override' | 'all',
          date: localStorage.getItem('fangcun_export_date') !== '0',
          isCollab: collab.isCollab,
        }, state.validations)
      : `${flattenTitle(board.title)}\n${buildText()}`;
    navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      track('copy_text', lianju ? { mode: 'lianju' } : undefined);
      setTimeout(() => { setCopied(false); setExportMenuOpen(false); }, 1000);
    });
  };

  const handleExportMarkdown = () => {
    const md = buildAllMarkdown({
      author: (localStorage.getItem('fangcun_export_author') || 'all') as 'off' | 'override' | 'all',
      date: localStorage.getItem('fangcun_export_date') !== '0',
    });
    const ts = new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-');
    const author = localStorage.getItem('default_author') || '';
    const fileName = author ? `fangcun-${author}-${ts}.md` : `fangcun-all-${ts}.md`;
    if (window.AndroidBridge?.saveFile) {
      window.AndroidBridge.saveFile(md, fileName, 'text/markdown');
    } else {
      const blob = new Blob([md], { type: 'text/markdown' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      a.click();
      URL.revokeObjectURL(url);
    }
    setExportMenuOpen(false);
  };

  const [showUpload, setShowUpload] = useState(false);

  const isAndroid = navigator.userAgent.includes('FangcunAndroid');
  const [safeTop, setSafeTop] = useState(0);
  useEffect(() => {
    if (!isAndroid) return;
    const check = () => {
      const h = (window as any).__STATUS_BAR_HEIGHT__ ?? 0;
      if (h > 0) { setSafeTop(Math.min(h, 24)); return; }
      // Poll until value is injected by native
      const t = setTimeout(check, 100);
      return () => clearTimeout(t);
    };
    check();
  }, [isAndroid]);

  return (
    <header
      className="h-12 border-b border-[var(--border)] bg-[var(--bg-card)] flex items-center px-2 sm:px-3 gap-1.5 sm:gap-2 shrink-0 relative z-40"
      style={safeTop ? { height: 48 + safeTop, paddingTop: safeTop } : undefined}
    >
      {/* 共享遮罩：三弹层统一。置于 header 首子元素（低层），其它按钮在其上仍可 hover/click */}
      {anyMenuOpen && <div className="fixed inset-0" onClick={closeMenus} />}

      {/* 画板切换（联句模式下改为「退出」） */}
      {collab.isCollab ? (
        <button
          onClick={() => { closeMenus(); collab.leaveLianjuRoom(); }}
          className={ICON_BTN_CLS}
          title="退出联句"
        >
          <LogOut size={15} className="rotate-180" />
        </button>
      ) : (
      <div className="relative">
        <button
          onClick={toggleDrop}
          className={ICON_BTN_CLS}
          title="切换画板"
         data-onb="onb-boards">
          <Layers size={16} />
        </button>
        {dropOpen && (
          <>
            {/* Sort dropdown (fixed to escape overflow) */}
            {sortMenuFor && sortMenuPos && (() => {
              const folderId = sortMenuFor === '__root__' ? null : sortMenuFor;
              const mode = folderId === null
                ? state.rootSortMode
                : (state.folders.find(f => f.id === folderId)?.sortMode ?? 'updated-desc');
              return (
                <div
                  className="fixed bg-[var(--bg-card)] border border-[var(--border)] rounded shadow-lg z-[60] w-max"
                  style={{ top: sortMenuPos.top, right: sortMenuPos.right }}
                >
                  {SORT_MODES.map(m => (
                    <button
                      key={m}
                      className={`flex items-center justify-between px-2.5 py-1 text-[11px] whitespace-nowrap hover:bg-[var(--accent-light)] w-full ${m === mode ? 'text-[var(--accent)]' : ''}`}
                      onClick={e => { e.stopPropagation(); dispatch({ type: 'SET_SORT_MODE', folderId, mode: m }); track('sort_folder', { mode: m }); setSortMenuFor(null); setSortMenuPos(null); }}
                    >
                      <span>{SORT_LABELS[m]}</span>
                      <span className="w-5 flex items-center justify-center shrink-0">{SORT_ICONS[m]}</span>
                    </button>
                  ))}
                </div>
              );
            })()}
            <div className="absolute top-10 left-0 bg-[var(--bg-card)] border border-[var(--border)] rounded-lg shadow-[var(--shadow)] min-w-[240px] max-w-[300px] py-1 z-40 max-h-[50vh] overflow-y-auto">
              {/* New folder button */}
              {newFolderMode ? (
                <div className="flex items-center px-3 py-1.5 gap-1">
                  <FolderPlus size={12} className="text-[var(--text-muted)] shrink-0" />
                  <input
                    ref={newFolderRef}
                    className="flex-1 text-[13px] bg-transparent outline-none border-b border-[var(--accent)] px-0.5"
                    placeholder="文件夹名称"
                    onBlur={e => {
                      const name = e.target.value.trim();
                      if (name) { dispatch({ type: 'ADD_FOLDER', name, parentId: null }); track('create_folder'); }
                      setNewFolderMode(false);
                    }}
                    onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setNewFolderMode(false); }}
                    autoFocus
                  />
                </div>
              ) : (
                <div className="flex items-center justify-between px-3 py-1.5">
                  <button
                    className="flex items-center gap-1.5 text-[12px] text-[var(--text-muted)] hover:text-[var(--accent)] transition-colors"
                    onClick={() => setNewFolderMode(true)}
                  >
                    <FolderPlus size={12} /> 新建文件夹
                  </button>
                  {renderSortButton(null, state.rootSortMode)}
                </div>
              )}
              <div className="border-b border-[var(--border)] my-0.5" />
              {/* 房主活跃共享画板文件夹（按创建时间降序） */}
              {collab.hostedRooms.length > 0 && (
                <div>
                  <div
                    className="group flex items-center px-2 py-1 text-sm cursor-pointer bg-[color-mix(in_srgb,var(--text)_3.5%,transparent)] hover:bg-[var(--accent-light)] transition-colors rounded-lg"
                    style={{ paddingLeft: '12px', margin: 4 }}
                    onClick={() => {
                      setHostedCollapsed(prev => {
                        const next = !prev;
                        localStorage.setItem('fangcun_collab_folder_collapsed', next ? '1' : '0');
                        return next;
                      });
                    }}
                  >
                    {hostedCollapsed
                      ? <ChevronRight size={12} className="shrink-0 text-[var(--text-muted)]" />
                      : <ChevronDown size={12} className="shrink-0 text-[var(--text-muted)]" />}
                    <span className="flex-1 ml-1 text-[13px] truncate">共享画板</span>
                    <span className="text-[11px] text-[var(--text-muted)] pr-1">{collab.hostedRooms.length}</span>
                  </div>
                  {!hostedCollapsed && (
                    <div>
                      {collab.hostedRooms.map(r => (
                        <div key={r.room_id} style={{ paddingLeft: '16px' }}>
                          <div
                            className="group flex items-center justify-between px-3 py-1.5 text-sm cursor-pointer hover:bg-[var(--accent-light)] transition-colors"
                            onClick={() => {
                              setDropOpen(false);
                              void collab.joinLianjuRoom(r.room_id, undefined, 'folder');
                            }}
                          >
                            <div className="truncate flex-1 mr-2">
                              <div className="truncate text-[13px]">{r.title || `${r.rule_name}联句`}</div>
                              <div className="text-[11px] text-[var(--text-muted)]">
                                {r.rule_name} · 建{fmt(r.created_at)}{r.online_count > 0 ? ` · ${r.online_count}人在线` : ''}
                              </div>
                            </div>
                            <button
                              className="w-5 h-5 rounded flex items-center justify-center shrink-0 text-[var(--text-muted)] hover:text-[var(--accent)] opacity-0 group-hover:opacity-100 touch-show transition-opacity"
                              onClick={e => {
                                e.stopPropagation();
                                track('collab_share', { via: 'folder' });
                                const url = buildRoomShareUrl(r.room_id);
                                navigator.clipboard.writeText(url)
                                  .then(() => collab.showToast('已复制共享画板链接'))
                                  .catch(() => collab.showToast(`请手动复制链接：${url}`, 5000));
                              }}
                              title="复制共享画板链接"
                            >
                              <Link2 size={11} />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
              {/* Tree */}
              {renderFolderTree(null, 0)}
              {state.boards.length === 0 && state.folders.length === 0 && collab.hostedRooms.length === 0 && (
                <div className="px-3 py-2 text-sm text-[var(--text-muted)]">暂无画板</div>
              )}
            </div>
          </>
        )}
      </div>
      )}

      {/* 元数据（日期/序/脚注） */}
      {board && (
        <div className="relative">
          <button
            className={ICON_BTN_CLS}
            onClick={toggleMeta}
            title="日期 / 序 / 脚注"
           data-onb="onb-meta">
            <ScrollText size={15} />
          </button>
          {metaOpen && <MetadataPopover overlay={false} onClose={() => setMetaOpen(false)} />}
        </div>
      )}

      {/* 撤销/重做（联句模式下隐藏，给同步状态留位） */}
      {board && !collab.isCollab && (
        <>
          <button
            className={`w-8 h-8 rounded-lg border border-[var(--border)] flex items-center justify-center transition-colors ${canUndo ? 'text-[var(--text-muted)] hover:bg-[var(--accent-light)] hover:text-[var(--accent)]' : 'text-[var(--text-muted)] opacity-30 pointer-events-none'}`}
            onClick={() => { closeMenus(); dispatch({ type: 'UNDO' }); }}
            title="撤销"
          >
            <Undo2 size={15} />
          </button>
          <button
            className={`w-8 h-8 rounded-lg border border-[var(--border)] flex items-center justify-center transition-colors ${canRedo ? 'text-[var(--text-muted)] hover:bg-[var(--accent-light)] hover:text-[var(--accent)]' : 'text-[var(--text-muted)] opacity-30 pointer-events-none'}`}
            onClick={() => { closeMenus(); dispatch({ type: 'REDO' }); }}
            title="重做"
          >
            <Redo2 size={15} />
          </button>
        </>
      )}

      {/* 深色模式切换 */}
      <button
        className={ICON_BTN_CLS}
        onClick={() => { closeMenus(); setDark(d => !d); }}
        title={dark ? '切换浅色模式' : '切换深色模式'}
      >
        {dark ? <Sun size={15} /> : <Moon size={15} />}
      </button>

      {/* 联句同步状态指示（仿飞书文档，by 人；无边框，精确到秒） */}
      {collab.isCollab && (() => {
        const st = collab.status;
        const dotCls =
          st === 'synced'
            ? 'bg-emerald-500'
            : st === 'disconnected'
            ? 'bg-rose-500'
            : 'bg-amber-400 animate-pulse';
        const timeText = collab.lastSyncAt
          ? new Date(collab.lastSyncAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
          : '';
        const label =
          st === 'synced'
            ? (timeText ? `已同步 ${timeText}` : '已同步')
            : st === 'syncing'
            ? '同步中…'
            : st === 'reconnecting'
            ? '重连中…'
            : st === 'connecting'
            ? '连接中…'
            : '已断开';
        return (
          <button
            type="button"
            onClick={() => { if (st === 'disconnected') collab.reconnect(); }}
            className={`flex items-center gap-1.5 px-1.5 h-7 text-[11px] text-[var(--text-muted)] shrink-0 ${st === 'disconnected' ? 'hover:text-[var(--accent)] cursor-pointer' : 'cursor-default'}`}
            title={st === 'disconnected' ? '点击重新连接' : `联句同步状态：${label}`}
          >
            <span className={`w-2 h-2 rounded-full shrink-0 ${dotCls}`} />
            <span className="hidden sm:inline whitespace-nowrap tabular-nums">{label}</span>
            {st === 'disconnected' && <RefreshCw size={11} className="shrink-0" />}
          </button>
        );
      })()}

      <div className="flex-1" />

      {/* 联句在线同好头像（half-shared 感知层；无边框，头像稍放大，仍可点） */}
      {collab.isCollab && collab.presence.length > 0 && (
        <div className="relative">
          <button
            type="button"
            onClick={() => {
              setDropOpen(false); setMetaOpen(false); setExportMenuOpen(false);
              setPresenceOpen(v => !v);
            }}
            className="h-8 px-1 rounded-lg hover:bg-[var(--accent-light)] transition-colors flex items-center shrink-0"
            title={`当前 ${collab.presence.length} 人在线`}
          >
            <span className="flex sm:hidden">
              <AvatarStack authors={collab.presence} maxVisible={2} size={22} />
            </span>
            <span className="hidden sm:flex">
              <AvatarStack authors={collab.presence} maxVisible={4} size={24} />
            </span>
          </button>
          {presenceOpen && (
            <div className="absolute right-0 top-10 z-50 w-48 border border-[var(--border)] rounded-lg shadow-lg py-2 px-2.5 space-y-1.5" style={{ backgroundColor: 'var(--bg-card)' }}>
              <div className="text-[10px] text-[var(--text-muted)] px-1">在线诗友（{collab.presence.length}）</div>
              <div className="max-h-52 overflow-y-auto space-y-1">
                {collab.presence.map(u => (
                  <div key={u.id} className="flex items-center gap-2 px-1 py-1 rounded text-xs">
                    <AvatarStack authors={[u]} maxVisible={1} size={20} />
                    <span className="truncate flex-1 text-[var(--text)]">{u.name}</span>
                    {u.isHost && (
                      <span className="text-[10px] px-1.5 py-px rounded bg-[var(--accent-light)] text-[var(--accent)] shrink-0">房主</span>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* 格律参考（联句模式下隐藏，给同步状态留位） */}
      {!collab.isCollab && (
      <button
        className={ICON_BTN_CLS}
        onClick={() => { closeMenus(); window.location.href = '/ref/index.html'; track('open_ref'); }}
        title="格律参考"
        data-onb="onb-ref"
      >
        <Library size={15} />
      </button>
      )}

      {/* 设置 */}
      <button
        className={ICON_BTN_CLS}
        onClick={() => { closeMenus(); setSettingsInitSection(null); setSettingsOpen(true); }}
        title="设置"
        data-onb="onb-settings"
      >
        <Settings size={15} />
      </button>

      {/* 导出菜单 */}
      {board && (
        <div className="relative">
          <button
            className={ICON_BTN_CLS}
            onClick={toggleExport}
            title="导出"
           data-onb="onb-export">
            <Download size={15} />
          </button>
          {exportMenuOpen && (
            <div className="absolute right-0 top-10 z-50 w-40 border border-[var(--border)] rounded-lg overflow-hidden shadow-lg" style={{ backgroundColor: 'var(--bg-card)' }}>
                <button
                  className="w-full text-left px-3 py-2 text-sm flex items-center gap-2 hover:bg-[var(--accent-light)] transition-colors"
                  onClick={() => { handleCopy(); }}
                >
                  {copied ? <Check size={14} className="text-emerald-600" /> : <ClipboardType size={14} />}
                  <span>复制文字</span>
                </button>
                {(() => {
                  const allFilled = board.genre === 'Free'
                    ? (board.sections[0]?.lines ?? []).some(l => l.trim())
                    : board.sections.every(s => !s.poemChars.includes(PLACEHOLDER));
                  const canUpload = !collab.isCollab && allFilled;
                  return (
                    <>
                      {allFilled && (
                        <button
                          className="w-full text-left px-3 py-2 text-sm flex items-center gap-2 hover:bg-[var(--accent-light)] transition-colors"
                          onClick={() => { setShowExport(true); setExportMenuOpen(false); }}
                        >
                          <ImageDown size={14} />
                          <span>导出图片</span>
                        </button>
                      )}
                      {canUpload && (
                        <button
                          className="w-full text-left px-3 py-2 text-sm flex items-center gap-2 hover:bg-[var(--accent-light)] transition-colors"
                          onClick={() => { setShowUpload(true); setExportMenuOpen(false); }}
                        >
                          <Upload size={14} />
                          <span>上传南洋吟游</span>
                        </button>
                      )}
                    </>
                  );
                })()}
                {collab.isCollab && collab.isHost && (
                  <button
                    className="w-full text-left px-3 py-2 text-sm flex items-center gap-2 text-[var(--accent)] border-t border-[var(--border)] hover:bg-[var(--accent-light)] transition-colors font-medium"
                    onClick={() => { setExportMenuOpen(false); setConfirmArchiveOpen(true); }}
                  >
                    <Archive size={14} />
                    <span>归档</span>
                  </button>
                )}
              </div>
          )}
        </div>
      )}

      {/* 新建按钮（联句模式下改为「分享链接」+ 刚创建时锚定气泡引导） */}
      {collab.isCollab && collab.roomId ? (() => {
        const copyShareLink = () => {
          closeMenus();
          collab.dismissShareLinkHint();
          track('collab_share', { via: 'topbar' });
          const url = buildRoomShareUrl(collab.roomId!);
          navigator.clipboard.writeText(url).then(() => {
            setShareCopied(true);
            collab.showToast('已复制共享画板链接');
            setTimeout(() => setShareCopied(false), 1500);
          }).catch(() => {
            collab.showToast(`请手动复制链接：${url}`, 5000);
          });
        };
        return (
          <div className="relative">
            <button
              className={`${ICON_BTN_CLS} ${collab.shareLinkHint ? 'border-[var(--accent)] text-[var(--accent)] bg-[var(--accent-light)] ring-2 ring-[var(--accent)]/30' : ''}`}
              onClick={copyShareLink}
              title="分享共享画板链接"
            >
              {shareCopied ? <Check size={15} className="text-emerald-600" /> : <Link2 size={16} />}
            </button>
            {collab.shareLinkHint && (
              <div
                onClick={copyShareLink}
                className="absolute right-0 top-10 z-50 px-3 py-1.5 rounded-lg bg-[var(--accent)] text-white text-xs whitespace-nowrap shadow-lg cursor-pointer hover:opacity-95 transition-opacity"
              >
                <div className="absolute -top-1.5 right-3 w-3 h-3 bg-[var(--accent)] rotate-45" />
                <span className="relative">点击复制共享画板链接</span>
              </div>
            )}
          </div>
        );
      })() : (
        <button
          className={ICON_BTN_CLS}
          onClick={() => { closeMenus(); dispatch({ type: 'SHOW_GENRE_SELECTOR', show: true }); }}
          title="新建画板"
          data-onb="onb-new"
        >
          <Plus size={18} />
        </button>
      )}
      {settingsOpen && (
        <SettingsModal
          onClose={() => {
            setSettingsOpen(false);
            setSettingsInitSection(null);
            collab.notifySettingsClosed();
          }}
          onExportMarkdown={handleExportMarkdown}
          initialSection={settingsInitSection}
          isCollab={collab.isCollab}
        />
      )}
      {showExport && <ExportPreview onClose={() => setShowExport(false)} />}
      {showUpload && <UploadModal onClose={() => setShowUpload(false)} />}
      {confirmArchiveOpen && (
        <div className="fixed inset-0 bg-[var(--overlay)] z-[65] flex items-center justify-center p-4" onClick={() => setConfirmArchiveOpen(false)}>
          <div className="bg-[var(--bg-card)] rounded-2xl shadow-[var(--shadow)] w-full max-w-xs p-5 space-y-4" onClick={e => e.stopPropagation()}>
            <h3 className="text-base font-semibold text-[var(--text)]">归档联句？</h3>
            <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
              归档后将关闭共享画板，自动填入作者与创建日期，并为所有成员另存到本地画板。
            </p>
            <div className="flex justify-end gap-2">
              <button
                className="px-3 py-1.5 text-xs rounded-lg border border-[var(--border)] text-[var(--text-secondary)] hover:bg-[var(--accent-light)]"
                onClick={() => setConfirmArchiveOpen(false)}
              >
                取消
              </button>
              <button
                className="px-4 py-1.5 text-xs rounded-lg bg-[var(--accent)] text-white font-medium hover:opacity-90"
                onClick={() => {
                  setConfirmArchiveOpen(false);
                  collab.archiveLianjuRoom();
                }}
              >
                归档
              </button>
            </div>
          </div>
        </div>
      )}
    </header>
  );
}
