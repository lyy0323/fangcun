import { PLACEHOLDER, type AuthorStamp } from './types';
import type { EditableScope } from './collabTypes';

/**
 * 按联句规则计算字格 index 所属的锁定闭区间 [start, end]：
 * - 起句（s = 0）：[0, L - 1]
 * - 中间段（第 m 联对句 + 第 m+1 联出句）：[(2m-1)L, (2m+1)L - 1]
 * - 末句（s = 2K - 1）：[(2K-1)L, 2KL - 1]
 */
export function computeLianjuRange(index: number, sentenceLen: number, charCount: number): [number, number] {
  const coupletLen = sentenceLen * 2;
  if (charCount <= 0 || charCount % coupletLen !== 0 || index < 0 || index >= charCount) {
    return [index, index];
  }
  const totalSentences = charCount / sentenceLen;
  const s = Math.floor(index / sentenceLen);
  if (s === 0) return [0, sentenceLen - 1];
  if (s === totalSentences - 1) return [(totalSentences - 1) * sentenceLen, charCount - 1];
  if (s % 2 === 1) return [s * sentenceLen, (s + 2) * sentenceLen - 1];
  return [(s - 1) * sentenceLen, (s + 1) * sentenceLen - 1];
}

/** 列出当前排律所有联句锁定段：段 0 为起句（展示在首句前），段 m (1..K) 展示在第 m 联末 */
export function listLianjuSegments(sentenceLen: number, charCount: number): [number, number][] {
  const coupletLen = sentenceLen * 2;
  if (sentenceLen <= 0 || charCount <= 0 || charCount % coupletLen !== 0) return [];
  const couplets = charCount / coupletLen;
  const segs: [number, number][] = [];
  // 段 0：首句 [0, L-1]
  segs.push([0, sentenceLen - 1]);
  // 段 1 .. K-1：第 m 联对句 + 第 m+1 联出句
  for (let m = 1; m < couplets; m++) {
    segs.push([(2 * m - 1) * sentenceLen, (2 * m + 1) * sentenceLen - 1]);
  }
  // 段 K：末句 [(2K-1)L, 2KL-1]
  segs.push([(2 * couplets - 1) * sentenceLen, charCount - 1]);
  return segs;
}

export interface SegmentAvatarGroup {
  startIndex: number;
  endIndex: number;
  /** 按 主贡献者 > 更早出现 排序后的全部作者 */
  allAuthors: AuthorStamp[];
  /** 最多展示 2 个半交叠头像 */
  avatars: AuthorStamp[];
  /** 超出 2 人时显示的灰色圆角标数值（+X） */
  overflowCount: number;
}

/**
 * 按联句锁定段口径统计每段作者头像：
 * - 返回长度为 couplets + 1 的数组：
 *   [0] → 展示在首句前（起句段）
 *   [m] (1 <= m <= couplets) → 展示在第 m 联末（第 m 联对句 + 下联出句，末联为末句）
 * - 排序：主贡献者（该段有效字数最多） > 更早出现（段内首次落字下标更小）
 */
export function computeSegmentAvatarGroups(
  poemChars: string[],
  charAuthors: (string | null)[] | undefined,
  authorProfiles: Record<string, AuthorStamp> | undefined,
  sentenceLen: number,
  charCount: number,
): SegmentAvatarGroup[] {
  const segs = listLianjuSegments(sentenceLen, charCount);
  if (!charAuthors || !authorProfiles || segs.length === 0) {
    return segs.map(([startIndex, endIndex]) => ({
      startIndex,
      endIndex,
      allAuthors: [],
      avatars: [],
      overflowCount: 0,
    }));
  }

  return segs.map(([startIndex, endIndex]) => {
    const stats = new Map<string, { count: number; firstIndex: number }>();
    for (let i = startIndex; i <= endIndex && i < charAuthors.length; i++) {
      const ch = poemChars[i];
      if (!ch || ch === PLACEHOLDER) continue;
      const pid = charAuthors[i];
      if (!pid) continue;
      const prev = stats.get(pid);
      if (prev) {
        prev.count += 1;
      } else {
        stats.set(pid, { count: 1, firstIndex: i });
      }
    }

    const sorted = Array.from(stats.entries())
      .sort((a, b) => b[1].count - a[1].count || a[1].firstIndex - b[1].firstIndex)
      .map(([pid]) => authorProfiles[pid])
      .filter((p): p is AuthorStamp => !!p);

    return {
      startIndex,
      endIndex,
      allAuthors: sorted,
      avatars: sorted.slice(0, 2),
      overflowCount: Math.max(0, sorted.length - 2),
    };
  });
}

/** 查找覆盖字格 index 且未过期的锁（可用于渲染高亮或交互拦截） */
export function findActiveScopeAt(
  scopes: EditableScope[],
  index: number,
  serverNowMs: number,
): EditableScope | null {
  for (const s of scopes) {
    if (s.expiresAt !== null && s.expiresAt <= serverNowMs) continue;
    if (s.startIndex <= index && index <= s.endIndex) return s;
  }
  return null;
}

/** 判断某用户是否被他人锁阻塞于字格 index */
export function findBlockingScopeAt(
  scopes: EditableScope[],
  index: number,
  selfId: string | null,
  serverNowMs: number,
): EditableScope | null {
  const s = findActiveScopeAt(scopes, index, serverNowMs);
  if (!s) return null;
  if (selfId && s.ownerId === selfId) return null;
  return s;
}

/** 校验删除末联按钮的前端预判权限 */
export function canRemoveLastCouplet(
  scopes: EditableScope[],
  poemChars: string[],
  sentenceLen: number,
  selfId: string | null,
  isHost: boolean,
  serverNowMs: number,
): { allowed: boolean; blocker: EditableScope | null } {
  const coupletLen = sentenceLen * 2;
  const lastStart = poemChars.length - coupletLen;
  if (lastStart < 0) return { allowed: false, blocker: null };
  const hasContent = poemChars.slice(lastStart).some(c => c !== PLACEHOLDER);
  if (!hasContent || isHost) return { allowed: true, blocker: null };

  for (const s of scopes) {
    if (s.expiresAt !== null && s.expiresAt <= serverNowMs) continue;
    if (s.endIndex >= lastStart && s.ownerId !== selfId) {
      return { allowed: false, blocker: s };
    }
  }
  return { allowed: true, blocker: null };
}
