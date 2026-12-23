import { useCallback, useEffect, useRef, useState } from 'react';
import { useBoardContext, useActiveBoard } from '../context/BoardContext';
import { useCollab } from '../context/CollabContext';
import { validateMeter } from '../lib/api';
import { normalizeBookKey } from '../lib/types';
import {
  materializeTemplate,
  readCachedTemplate,
  readCachedValidation,
  rememberValidationSuccess,
  templateCacheKey,
  validationInputKey,
  type ValidationInput,
} from '../lib/validationCache';

/** 单次检测请求超时（毫秒）。超时后会进入自动重试，而不是无限等待。 */
const REQUEST_TIMEOUT_MS = 12000;
/** 自动重试间隔（毫秒）。首次请求失败后，最多再试 2 次。 */
const RETRY_DELAYS_MS = [1200, 3000];

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

function makeValidationInput(
  genre: ValidationInput['genre'],
  ruleName: string,
  charCount: number,
  poemText: string,
  rhymeBookName: string,
): ValidationInput {
  return {
    genre,
    ruleName,
    charCount,
    poemText,
    rhymeBookName,
    ensureLongpu: genre === 'Ci',
  };
}

/**
 * 格律检测 hook。
 * 监听当前画板的 poemChars 变化，debounce 500ms 后调用后端检测 API，
 * 将结果写入 context 的 validation 字段。
 * 切换画板时中止旧请求，防止竞态覆盖。
 *
 * 词（Ci）画布的网格分行完全依赖检测结果，请求失败会让画布永久停在
 * 「加载词谱...」。因此：
 * - 优先读本地校验结果缓存（同一输入）或 Ci 词谱骨架（改字后仍可显示断行/平仄）；
 * - 有缓存时仍后台重新校验，成功替换，失败保留缓存；
 * - 只有完全无缓存且联网校验耗尽才进入「加载失败」。
 */
export function useValidation() {
  const { state, dispatch } = useBoardContext();
  const { isCollab } = useCollab();
  const board = useActiveBoard();
  const si = state.activeSectionIndex;
  const sec = board?.sections[si];
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const boardIdRef = useRef(board?.id ?? '');
  /** 手动重试计数：变化后重新触发检测 effect。 */
  const [retryNonce, setRetryNonce] = useState(0);
  /** 当前 section 在重试耗尽后仍然失败（用于替换无限加载动画）。 */
  const [failed, setFailed] = useState(false);

  const charsKey = sec?.poemChars.join('') ?? '';
  const boardId = board?.id ?? '';
  const rhymeBookName = normalizeBookKey(board?.rhymeBookName ?? '');
  const ruleName = sec?.ruleName ?? '';
  const charCount = sec?.charCount ?? 0;
  const genre = board?.genre ?? 'Free';

  boardIdRef.current = boardId;

  const retry = useCallback(() => {
    setFailed(false);
    setRetryNonce(n => n + 1);
  }, []);

  // Active section: debounced validation on content/section changes
  useEffect(() => {
    // 联句模式下由协同服务端统一调本机 checker 并广播 validation_update，避免 N 倍重复请求
    if (isCollab) return;
    if (!board || !sec || board.genre === 'Free') return;

    if (timerRef.current) clearTimeout(timerRef.current);
    if (abortRef.current) abortRef.current.abort();
    setFailed(false);

    const currentBoardId = board.id;
    const currentSi = si;
    const input = makeValidationInput(
      board.genre,
      sec.ruleName,
      sec.charCount,
      sec.poemChars.join(''),
      rhymeBookName,
    );
    const key = validationInputKey(input);
    const previous = state.validations[currentSi] ?? null;
    const hasCurrent = previous?.__cache?.key === key;

    // 正文 / 词牌 / 韵书变了：旧结果宁可先清空，也不能把旧错误挂到新文字上。
    if (previous && !hasCurrent) {
      dispatch({ type: 'SET_VALIDATION', sectionIndex: currentSi, result: null });
    }

    let cancelled = false;
    let fallbackReady = hasCurrent;

    const hydrate = (async () => {
      if (hasCurrent) return;
      try {
        const cached = await readCachedValidation(key);
        if (cancelled) return;
        if (cached) {
          fallbackReady = true;
          dispatch({
            type: 'SET_VALIDATION',
            sectionIndex: currentSi,
            result: {
              ...cached.result,
              __cache: { key, source: 'cached', savedAt: cached.savedAt },
            },
          });
          return;
        }
        if (board.genre === 'Ci' && sec.ruleName) {
          const template = await readCachedTemplate(
            templateCacheKey(board.genre, sec.ruleName, sec.charCount),
          );
          if (cancelled) return;
          if (template) {
            const materialized = materializeTemplate(template, sec.poemChars, key);
            if (materialized) {
              fallbackReady = true;
              dispatch({ type: 'SET_VALIDATION', sectionIndex: currentSi, result: materialized });
            }
          }
        }
      } catch {
        // 缓存只是加速；读取失败时仍走正常联网校验
      }
    })();

    const run = async () => {
      // 必须先让缓存（若有）落到 state，避免网络晚一步或失败时先闪加载态。
      await hydrate;
      if (cancelled) return;

      // navigator.onLine 为 false 时不必空等 3 次 × 12s 超时。
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        if (!fallbackReady) setFailed(true);
        return;
      }

      for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
        if (attempt > 0) {
          await sleep(RETRY_DELAYS_MS[attempt - 1]);
        }
        if (cancelled) return;

        const controller = new AbortController();
        abortRef.current = controller;
        const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

        try {
          const result = await validateMeter({
            poem_text: input.poemText,
            genre: input.genre,
            rhyme_book_name: input.rhymeBookName,
            rule_name: input.ruleName,
            ensure_longpu: input.ensureLongpu,
          }, controller.signal);
          clearTimeout(timeout);
          if (!cancelled && boardIdRef.current === currentBoardId) {
            const savedAt = Date.now();
            dispatch({
              type: 'SET_VALIDATION',
              sectionIndex: currentSi,
              result: { ...result, __cache: { key, source: 'live', savedAt } },
            });
            setFailed(false);
            // 后台写缓存；不阻塞渲染，也不因 IndexedDB 失败影响校验展示。
            void rememberValidationSuccess(input, result);
          }
          return;
        } catch {
          clearTimeout(timeout);
          // 组件已卸载 / 画板或内容已切换：不提示失败，也不覆盖新结果
          if (cancelled) return;
          // 有缓存（精确结果或词谱骨架）兜底时，网络失败不应把画布打成失败态
          if (
            attempt === RETRY_DELAYS_MS.length
            && boardIdRef.current === currentBoardId
            && !fallbackReady
          ) {
            setFailed(true);
          }
        }
      }
    };

    timerRef.current = setTimeout(run, 500);

    return () => {
      cancelled = true;
      if (timerRef.current) clearTimeout(timerRef.current);
      if (abortRef.current) abortRef.current.abort();
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [charsKey, boardId, rhymeBookName, si, retryNonce, isCollab, ruleName, charCount, genre]);

  // Non-active sections: validate on board load or rhyme book change
  useEffect(() => {
    if (isCollab) return;
    if (!board || board.sections.length <= 1 || board.genre === 'Free') return;
    const currentBoardId = board.id;
    const controller = new AbortController();

    board.sections.forEach((s, idx) => {
      if (idx === si) return;

      const input = makeValidationInput(
        board.genre,
        s.ruleName,
        s.charCount,
        s.poemChars.join(''),
        rhymeBookName,
      );
      const key = validationInputKey(input);

      void (async () => {
        try {
          const cached = await readCachedValidation(key);
          if (controller.signal.aborted) return;
          if (cached) {
            dispatch({
              type: 'SET_VALIDATION',
              sectionIndex: idx,
              result: {
                ...cached.result,
                __cache: { key, source: 'cached', savedAt: cached.savedAt },
              },
            });
          } else if (board.genre === 'Ci' && s.ruleName) {
            const template = await readCachedTemplate(
              templateCacheKey(board.genre, s.ruleName, s.charCount),
            );
            if (controller.signal.aborted) return;
            if (template) {
              const materialized = materializeTemplate(template, s.poemChars, key);
              if (materialized) {
                dispatch({ type: 'SET_VALIDATION', sectionIndex: idx, result: materialized });
              }
            }
          }
        } catch {
          // 缓存读取失败不阻断下面的联网校验
        }

        if (controller.signal.aborted) return;
        if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

        try {
          const result = await validateMeter({
            poem_text: input.poemText,
            genre: input.genre,
            rhyme_book_name: input.rhymeBookName,
            rule_name: input.ruleName,
            ensure_longpu: input.ensureLongpu,
          }, controller.signal);
          if (!controller.signal.aborted && boardIdRef.current === currentBoardId) {
            dispatch({
              type: 'SET_VALIDATION',
              sectionIndex: idx,
              result: {
                ...result,
                __cache: { key, source: 'live', savedAt: Date.now() },
              },
            });
            void rememberValidationSuccess(input, result);
          }
        } catch {
          // 保留已命中的缓存；没有缓存时维持原行为（不提示非当前 section 的失败）
        }
      })();
    });

    return () => { controller.abort(); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boardId, rhymeBookName]);

  // 弱网恢复：网络重新上线 / 回到前台时补一次校验（已有缓存继续显示，不阻塞）。
  useEffect(() => {
    if (isCollab) return;
    const refresh = () => setRetryNonce(n => n + 1);
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible' && navigator.onLine !== false) refresh();
    };
    window.addEventListener('online', refresh);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('online', refresh);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [isCollab]);

  return { failed, retry };
}
