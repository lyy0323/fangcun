// ============================================================================
// 联句排版行 & 文本构建（导出图片与复制文字共用同一口径）
// ============================================================================
import { PLACEHOLDER, getShiSentenceLen, isPailvRule } from './types';
import type { Board, PoemSection, ValidationResult } from './types';
import { computeSegmentAvatarGroups } from './lianjuScopes';

export interface LianjuRow {
  /** 'out'（出句，左半行）或 'dui'（对句，右半行，导出图片对齐前一行标点之后） */
  slot: 'out' | 'dui';
  text: string;
  /** 不含括号的作者串（最多 2 人以顿号连接） */
  authorLabel?: string;
}

/**
 * 判断画板是否按联句排版/署名输出：
 * - 协同中的共享画板（isCollab = true）
 * - 归档另存到本地的单节排律且带逐字署名
 */
export function isLianjuBoard(
  board: Pick<Board, 'genre' | 'sections'> | null | undefined,
  isCollab = false,
): boolean {
  if (!board || board.genre !== 'Shi' || board.sections.length !== 1) return false;
  const sec = board.sections[0];
  if (!isPailvRule(sec.ruleName)) return false;
  if (isCollab) return true;
  return Array.isArray(sec.charAuthors) && sec.charAuthors.some(Boolean);
}

/**
 * 构建联句逐句行结构：
 * - 奇数行（出句）：第 0 联附首句作者（seg 0）；第 c(>=1) 联附「上联对句 + 本联出句」作者（seg c）
 * - 偶数行（对句）：无作者，仅末联对句附末句作者（seg totalCouplets）
 */
export function buildLianjuRows(
  sec: PoemSection,
  validation: ValidationResult | null,
): LianjuRow[] {
  const chars = sec.poemChars;
  const rhymeSet = new Set(validation?.rhyme_positions ?? []);
  const sentenceLen = getShiSentenceLen(sec.ruleName, sec.charCount);
  const coupletLen = sentenceLen * 2;
  const totalCouplets = Math.floor(chars.length / coupletLen);
  const OPENING = new Set(['「', '《', '“', '‘']);

  const getDisplayPunct = (gi: number): string => {
    if (sec.punctOverrides && gi in sec.punctOverrides) return sec.punctOverrides[gi];
    const posInCouplet = gi % coupletLen;
    const isSentenceEnd = posInCouplet === sentenceLen - 1 || posInCouplet === coupletLen - 1;
    if (!isSentenceEnd) return '';
    // 无校验结果（如离线查看归档画板）时，对句末默认句号，出句末默认逗号
    if (!validation || rhymeSet.size === 0) {
      return posInCouplet === coupletLen - 1 ? '。' : '，';
    }
    return rhymeSet.has(gi) ? '。' : '，';
  };

  const formatSentence = (start: number, end: number, isDui: boolean): string => {
    let text = '';
    for (let i = start; i < end; i++) {
      const am = sec.auxMarks?.[i];
      if (am) {
        for (const m of am) {
          if (OPENING.has(m)) text += m;
        }
      }
      text += chars[i] === PLACEHOLDER ? '□' : chars[i];
      if (am) {
        for (const m of am) {
          if (!OPENING.has(m)) text += m;
        }
      }
      text += getDisplayPunct(i);
    }
    const endCleared = !!(
      sec.punctOverrides &&
      end - 1 in sec.punctOverrides &&
      sec.punctOverrides[end - 1] === ''
    );
    if (!endCleared && text && !/[，。、；：？！]$/.test(text)) {
      text += isDui ? '。' : '，';
    }
    return text;
  };

  // 按联句锁定段统计作者（已按 主贡献者 > 更早出现 排序，avatars 最多 2 个）
  const segGroups = computeSegmentAvatarGroups(
    chars,
    sec.charAuthors,
    sec.authorProfiles,
    sentenceLen,
    sec.charCount,
  );
  const fmtAuthor = (segIdx: number): string | undefined => {
    const names = (segGroups[segIdx]?.avatars ?? []).map(a => a.name).filter(Boolean);
    return names.length > 0 ? names.join('、') : undefined;
  };

  const rows: LianjuRow[] = [];
  for (let c = 0; c < totalCouplets; c++) {
    const outStart = c * coupletLen;
    const duiStart = outStart + sentenceLen;
    const duiEnd = outStart + coupletLen;
    rows.push({
      slot: 'out',
      text: formatSentence(outStart, duiStart, false),
      authorLabel: fmtAuthor(c),
    });
    rows.push({
      slot: 'dui',
      text: formatSentence(duiStart, duiEnd, true),
      authorLabel: c === totalCouplets - 1 ? fmtAuthor(totalCouplets) : undefined,
    });
  }
  return rows;
}

/** 将联句正文格式化为纯文本：逐句换行，标点与全角括号直接贴合 */
export function formatLianjuText(
  sec: PoemSection,
  validation: ValidationResult | null,
): string {
  return buildLianjuRows(sec, validation)
    .map(row => (row.authorLabel ? `${row.text}（${row.authorLabel}）` : row.text))
    .join('\n');
}

const EXPORT_CANVAS_W = 1080;
const LIANJU_BASE_FONT_SIZE = 44;   // 对齐五言/七言律诗基准字号
const LIANJU_BASE_LINE_HEIGHT = 96; // 对齐五言/七言律诗基准行高
const LIANJU_RIGHT_LIMIT = EXPORT_CANVAS_W - 44;
const LIANJU_MIN_LEFT_X = 64;

function estimateSpacedPx(text: string, fontSize: number, spacingRatio: number): number {
  const chars = [...text];
  if (chars.length === 0) return 0;
  let units = 0;
  for (const ch of chars) {
    units += ch.charCodeAt(0) <= 0x7f ? 0.6 : 1;
  }
  return units * fontSize + (chars.length - 1) * fontSize * spacingRatio;
}

/**
 * 联句导出图片字号计算：
 * - 不受总字数/联数拖累（纵向长图自适应），以五言/七言律诗的 44px / 96px 为基准；
 * - 根据 inline「（作者）」实际占位做温和的横向动态收缩，避免常规笔名被折行或裁切；
 * - 设合理下限（五排 36px / 七排 34px），极端超长笔名交由绘制层署名缩放/折行兜底。
 */
export function computeLianjuFontConfig(
  sentenceLen: number,
  rows: LianjuRow[],
): { fontSize: number; lineHeight: number } {
  const minFontSize = sentenceLen <= 5 ? 36 : 34;
  const fallbackHalfText = '字'.repeat(sentenceLen) + '，';
  const refOutText = rows[0]?.text || fallbackHalfText;
  const refDuiText = rows[1]?.text || refOutText;

  for (let fontSize = LIANJU_BASE_FONT_SIZE; fontSize >= minFontSize; fontSize--) {
    const letterSpacing = fontSize * 0.12;
    const refOutW = estimateSpacedPx(refOutText, fontSize, 0.12);
    const refDuiW = estimateSpacedPx(refDuiText, fontSize, 0.12);
    const refFullW = refOutW + letterSpacing + refDuiW;
    const centerX = EXPORT_CANVAS_W / 2;
    const coupletLeftX = centerX - refFullW / 2;
    const secondHalfX = coupletLeftX + refOutW + letterSpacing;

    if (coupletLeftX < LIANJU_MIN_LEFT_X) continue;

    const authorSize = Math.round(fontSize * 0.66);
    const authorGap = fontSize * 0.25;
    let fitsAll = true;

    for (const row of rows) {
      const startX = row.slot === 'out' ? coupletLeftX : secondHalfX;
      const textW = estimateSpacedPx(row.text, fontSize, 0.12);
      let rowRight = startX + textW;
      if (row.authorLabel) {
        const label = `（${row.authorLabel}）`;
        rowRight += authorGap + estimateSpacedPx(label, authorSize, 0.06);
      }
      if (rowRight > LIANJU_RIGHT_LIMIT) {
        fitsAll = false;
        break;
      }
    }

    if (fitsAll) {
      return {
        fontSize,
        lineHeight: Math.round((fontSize * LIANJU_BASE_LINE_HEIGHT) / LIANJU_BASE_FONT_SIZE),
      };
    }
  }

  return {
    fontSize: minFontSize,
    lineHeight: Math.round((minFontSize * LIANJU_BASE_LINE_HEIGHT) / LIANJU_BASE_FONT_SIZE),
  };
}
