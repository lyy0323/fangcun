import type { Board, Folder } from './types';
import { shouldExcludeImagesFromUndo, stripImageInspirations } from './inspirationImagePerf';

const BOARDS_KEY = 'boards';
const ACTIVE_KEY = 'active_board_id';
const FOLDERS_KEY = 'folders';

export function loadBoards(): Board[] {
  try {
    const raw = localStorage.getItem(BOARDS_KEY);
    const boards: Board[] = raw ? JSON.parse(raw) : [];
    for (const b of boards) {
      // 上古韵已拆分为诗经/楚辞两套：历史画板存留的旧 key 归一到诗经韵
      if (b.rhymeBookName === 'Shangguyun') b.rhymeBookName = 'ShangguyunShijing';
      if (!b.sections) {
        const legacy = b as Board & { ruleName?: string; charCount?: number; poemChars?: string[]; candidatesMap?: Record<number, string[]> };
        b.sections = [{
          id: crypto.randomUUID(),
          title: '',
          ruleName: legacy.ruleName ?? '',
          charCount: legacy.charCount ?? 0,
          poemChars: legacy.poemChars ?? [],
          candidatesMap: legacy.candidatesMap ?? {},
        }];
        delete legacy.ruleName;
        delete legacy.charCount;
        delete legacy.poemChars;
        delete legacy.candidatesMap;
      }
      // 兼容并校验联句逐字署名字段（长度与 poemChars 对齐）
      for (const sec of b.sections) {
        if (Array.isArray(sec.charAuthors)) {
          const targetLen = sec.poemChars?.length ?? sec.charCount ?? 0;
          if (sec.charAuthors.length !== targetLen) {
            const aligned = Array<string | null>(targetLen).fill(null);
            for (let i = 0; i < Math.min(targetLen, sec.charAuthors.length); i++) {
              const v = sec.charAuthors[i];
              aligned[i] = typeof v === 'string' && v ? v : null;
            }
            sec.charAuthors = aligned;
          }
        }
        if (sec.authorProfiles && typeof sec.authorProfiles !== 'object') {
          delete sec.authorProfiles;
        }
      }
    }
    return boards;
  } catch {
    return [];
  }
}

export function saveBoards(boards: Board[]) {
  try {
    localStorage.setItem(BOARDS_KEY, JSON.stringify(boards));
  } catch { /* 忽略配额超限等存储异常，避免中断编辑 */ }
}

export function loadActiveBoardId(): string | null {
  return localStorage.getItem(ACTIVE_KEY);
}

export function saveActiveBoardId(id: string) {
  localStorage.setItem(ACTIVE_KEY, id);
}

export function loadFolders(): Folder[] {
  try {
    const raw = localStorage.getItem(FOLDERS_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export function saveFolders(folders: Folder[]) {
  localStorage.setItem(FOLDERS_KEY, JSON.stringify(folders));
}

const UNDO_KEY = 'undo_stacks';
const UNDO_PERSIST_LIMIT = 3;

export function loadUndoStacks(): Record<string, Board[]> {
  try {
    const raw = localStorage.getItem(UNDO_KEY);
    const parsed: Record<string, Board[]> = raw ? JSON.parse(raw) : {};
    if (!shouldExcludeImagesFromUndo()) return parsed;
    const cleaned: Record<string, Board[]> = {};
    for (const [k, list] of Object.entries(parsed)) {
      cleaned[k] = list.map(stripImageInspirations);
    }
    return cleaned;
  } catch {
    return {};
  }
}

export function saveUndoStacks(stacks: Record<string, Board[]>) {
  const excludeImages = shouldExcludeImagesFromUndo();
  const trimmed: Record<string, Board[]> = {};
  for (const [k, v] of Object.entries(stacks)) {
    if (v.length > 0) {
      const sliced = v.slice(-UNDO_PERSIST_LIMIT);
      trimmed[k] = excludeImages ? sliced.map(stripImageInspirations) : sliced;
    }
  }
  try {
    localStorage.setItem(UNDO_KEY, JSON.stringify(trimmed));
  } catch { /* 忽略配额超限等存储异常 */ }
}
