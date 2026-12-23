import type {
  ClosestRule,
  DisplaySegment,
  RhymeGroup,
  RhymeRelation,
  RuleItem,
  ValidationResult,
} from './types';

/**
 * 校验结果缓存（IndexedDB）。
 *
 * 两层：
 * - validations：按「正文 + 词牌 + 韵书 + 参数」精确寻址的完整 ValidationResult；
 * - templates：Ci 词谱骨架。正文改字后精确结果失效，但断行 / 平仄提示 / 韵位还能用。
 *
 * 缓存是本地派生数据：不写进 Board，不影响画板 JSON 导入导出，也不进 localStorage。
 * 所有读写失败都静默当作未命中，不能影响编辑与联网校验。
 */

export const VALIDATION_CACHE_VERSION = 1;

const DB_NAME = 'fangcun-validation-cache';
const DB_VERSION = 1;
const VALIDATION_STORE = 'validations';
const TEMPLATE_STORE = 'templates';
const MAX_VALIDATION_RECORDS = 160;
const MAX_TEMPLATE_RECORDS = 80;

export interface ValidationInput {
  poemText: string;
  genre: 'Shi' | 'Ci' | 'Free';
  ruleName: string;
  charCount: number;
  rhymeBookName: string;
  ensureLongpu: boolean;
}

const normalizePoemText = (text: string) => text.replace(/[\u3400-\u4dbf]/g, '□');

/** 一个会影响 validate_meter 结果的全部输入 → 缓存 key（不同输入绝不共用结果）。 */
export function validationInputKey(input: ValidationInput): string {
  return JSON.stringify([
    'validation',
    VALIDATION_CACHE_VERSION,
    input.genre,
    input.ruleName,
    input.rhymeBookName,
    input.ensureLongpu ? 1 : 0,
    input.charCount,
    normalizePoemText(input.poemText),
  ]);
}

export function templateCacheKey(genre: string, ruleName: string, charCount: number): string {
  return JSON.stringify([
    'template',
    VALIDATION_CACHE_VERSION,
    genre,
    ruleName,
    charCount,
  ]);
}

export interface TemplateSegment {
  start_index: number;
  rule_items: RuleItem[];
}

export interface CachedTemplate {
  key: string;
  version: number;
  genre: 'Ci';
  ruleName: string;
  charCount: number;
  closest_rule: ClosestRule;
  segments: TemplateSegment[];
  rhyme_positions: number[];
  rhyme_groups: RhymeGroup[];
  rhyme_relations: RhymeRelation[];
  savedAt: number;
}

/**
 * 从一次成功（或不通过但规则确定）的 Ci 校验结果中抽出与正文无关的骨架。
 *
 * 仅接受 ruleName 精确等于 closest_rule.name 的结果：前缀匹配时不同正文可能选中
 * 不同格式，把某次选中的格式当通用模板会误导。Shi 的规则含内容相关的变体块，也
 * 不在这里缓存骨架（只走完整结果的精确缓存）。
 */
export function deriveCiTemplate(
  input: ValidationInput,
  result: ValidationResult,
  savedAt = Date.now(),
): CachedTemplate | null {
  if (input.genre !== 'Ci' || !input.ruleName) return null;

  const rule = result.closest_rule;
  if (!rule || rule.name !== input.ruleName) return null;

  const segments = result.display_segments ?? [];
  if (segments.length === 0) return null;
  const charCount = segments.reduce((total, seg) => total + seg.rule_items.length, 0);
  if (charCount !== input.charCount) return null;

  return {
    key: templateCacheKey(input.genre, input.ruleName, input.charCount),
    version: VALIDATION_CACHE_VERSION,
    genre: 'Ci',
    ruleName: input.ruleName,
    charCount: input.charCount,
    closest_rule: rule,
    segments: segments.map(seg => ({
      start_index: seg.start_index,
      rule_items: seg.rule_items.map(item => ({ tone: item.tone, comment: item.comment })),
    })),
    rhyme_positions: [...(result.rhyme_positions ?? [])],
    rhyme_groups: result.rhyme_groups ?? [],
    rhyme_relations: result.rhyme_relations ?? [],
    savedAt,
  };
}

/** 用缓存词谱 + 当前正文重建一个仅供显示的 ValidationResult。 */
export function materializeTemplate(
  template: CachedTemplate,
  poemChars: string[],
  validationKey: string,
): ValidationResult | null {
  if (template.genre !== 'Ci' || poemChars.length !== template.charCount) return null;

  const display_segments: DisplaySegment[] = template.segments.map(seg => ({
    start_index: seg.start_index,
    text_chars: poemChars.slice(seg.start_index, seg.start_index + seg.rule_items.length),
    rule_items: seg.rule_items,
  }));

  return {
    is_valid: false,
    closest_rule: template.closest_rule,
    errors: [],
    warnings: [],
    display_segments,
    rhyme_name: null,
    rhyme_positions: [...template.rhyme_positions],
    rhyme_chars: template.rhyme_positions.map(pos => poemChars[pos] ?? ''),
    rhyme_groups: template.rhyme_groups,
    rhyme_relations: template.rhyme_relations,
    __cache: { key: validationKey, source: 'template', savedAt: template.savedAt },
  };
}

interface ValidationRecord {
  key: string;
  result: ValidationResult;
  savedAt: number;
}

interface TemplateRecord {
  key: string;
  template: CachedTemplate;
  savedAt: number;
}

type CacheStoreName = typeof VALIDATION_STORE | typeof TEMPLATE_STORE;

let dbPromise: Promise<IDBDatabase | null> | null = null;

function getDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (dbPromise) return dbPromise;

  dbPromise = new Promise(resolve => {
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION);
    } catch {
      resolve(null);
      return;
    }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(VALIDATION_STORE)) {
        db.createObjectStore(VALIDATION_STORE, { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains(TEMPLATE_STORE)) {
        db.createObjectStore(TEMPLATE_STORE, { keyPath: 'key' });
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    request.onerror = () => {
      dbPromise = null;
      resolve(null);
    };
  });

  return dbPromise;
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function readRecord<T>(storeName: CacheStoreName, key: string): Promise<T | null> {
  const db = await getDb();
  if (!db) return null;
  try {
    const tx = db.transaction(storeName, 'readonly');
    const request = tx.objectStore(storeName).get(key) as IDBRequest<T | undefined>;
    return (await requestResult(request)) ?? null;
  } catch {
    return null;
  }
}

function pruneStore(storeName: CacheStoreName, maxEntries: number): Promise<void> {
  return getDb().then(db => {
    if (!db) return;
    return new Promise<void>(resolve => {
      try {
        const tx = db.transaction(storeName, 'readwrite');
        const store = tx.objectStore(storeName);
        const countRequest = store.count();
        countRequest.onsuccess = () => {
          const excess = countRequest.result - maxEntries;
          if (excess <= 0) return;
          const allRequest = store.getAll() as IDBRequest<Array<{ key: string; savedAt: number }>>;
          allRequest.onsuccess = () => {
            const rows = [...allRequest.result].sort((a, b) => a.savedAt - b.savedAt);
            for (const row of rows.slice(0, excess)) store.delete(row.key);
          };
        };
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  });
}

async function putRecord(
  storeName: CacheStoreName,
  record: ValidationRecord | TemplateRecord,
  maxEntries: number,
): Promise<void> {
  const db = await getDb();
  if (!db) return;
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } catch {
    return;
  }
  await pruneStore(storeName, maxEntries).catch(() => {});
}

export async function readCachedValidation(
  key: string,
): Promise<{ result: ValidationResult; savedAt: number } | null> {
  const record = await readRecord<ValidationRecord>(VALIDATION_STORE, key);
  if (!record || !record.result || typeof record.savedAt !== 'number') return null;
  return { result: record.result, savedAt: record.savedAt };
}

export async function readCachedTemplate(key: string): Promise<CachedTemplate | null> {
  const record = await readRecord<TemplateRecord>(TEMPLATE_STORE, key);
  if (!record?.template || !Array.isArray(record.template.segments)) return null;
  return record.template;
}

/**
 * 保存一次成功校验，并派生 Ci 词谱骨架。去掉__cache，避免把 last source
 * 写进下一次读取的 `cachedAt`/source 里。
 */
export async function rememberValidationSuccess(
  input: ValidationInput,
  result: ValidationResult,
): Promise<void> {
  const savedAt = Date.now();
  const key = validationInputKey(input);
  const clean: ValidationResult = { ...result };
  delete clean.__cache;

  await putRecord(
    VALIDATION_STORE,
    { key, result: clean, savedAt },
    MAX_VALIDATION_RECORDS,
  );

  if (input.genre === 'Ci') {
    const template = deriveCiTemplate(input, clean, savedAt);
    if (template) {
      await putRecord(
        TEMPLATE_STORE,
        { key: template.key, template, savedAt },
        MAX_TEMPLATE_RECORDS,
      );
    }
  }
}
