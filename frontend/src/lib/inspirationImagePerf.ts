import type { Board } from './types';

/**
 * 灵感板图片性能优化开关（代码级开关，暂不暴露给用户）。
 * 为后续共享画布及本地大图开销控制预留统一开关：
 * - excludeFromImportExport: 导入/导出画板 JSON 时剥离灵感板图片
 * - excludeFromUndoRedo: 撤销/重做不跟踪灵感板图片（快照剥离、恢复时保留当前图片）
 * - optimizedCompression: 压缩前使用 ObjectURL 解码（避免大原图双倍 base64 内存峰值），优先 WebP 编码
 * - lazyAsyncDecode: 图片缩略图启用 loading="lazy" + decoding="async"
 * - debounceStorage: boards / undoStacks 写入 localStorage 防抖（页面隐藏/关闭前强制落盘）
 */
export const INSPIRATION_IMAGE_PERF = {
  enabled: true,
  excludeFromImportExport: true,
  excludeFromUndoRedo: true,
  optimizedCompression: true,
  lazyAsyncDecode: true,
  debounceStorage: true,
} as const;

export function shouldExcludeImagesFromImportExport(): boolean {
  return INSPIRATION_IMAGE_PERF.enabled && INSPIRATION_IMAGE_PERF.excludeFromImportExport;
}

export function shouldExcludeImagesFromUndo(): boolean {
  return INSPIRATION_IMAGE_PERF.enabled && INSPIRATION_IMAGE_PERF.excludeFromUndoRedo;
}

export function shouldUseOptimizedCompression(): boolean {
  return INSPIRATION_IMAGE_PERF.enabled && INSPIRATION_IMAGE_PERF.optimizedCompression;
}

export function shouldUseLazyAsyncDecode(): boolean {
  return INSPIRATION_IMAGE_PERF.enabled && INSPIRATION_IMAGE_PERF.lazyAsyncDecode;
}

export function shouldDebounceStorage(): boolean {
  return INSPIRATION_IMAGE_PERF.enabled && INSPIRATION_IMAGE_PERF.debounceStorage;
}

/** 剥离单个画板中的图片灵感卡片（无图片时直接返回原引用，零拷贝） */
export function stripImageInspirations(board: Board): Board {
  if (!board.inspirationCards?.some(c => c.type === 'image')) return board;
  return {
    ...board,
    inspirationCards: board.inspirationCards.filter(c => c.type !== 'image'),
  };
}

/** 批量剥离画板数组中的图片灵感卡片 */
export function stripBoardsImageInspirations(boards: Board[]): Board[] {
  return boards.map(stripImageInspirations);
}

/** 撤销/重做恢复快照时，保留当前画板上的图片灵感卡片并按创建时间归位 */
export function mergeCurrentImagesIntoBoard(restored: Board, current: Board): Board {
  const currentImages = (current.inspirationCards ?? []).filter(c => c.type === 'image');
  const restoredNonImages = (restored.inspirationCards ?? []).filter(c => c.type !== 'image');
  if (currentImages.length === 0) {
    return restoredNonImages.length === (restored.inspirationCards ?? []).length
      ? restored
      : { ...restored, inspirationCards: restoredNonImages };
  }
  const merged = [...restoredNonImages, ...currentImages].sort((a, b) => a.createdAt - b.createdAt);
  return { ...restored, inspirationCards: merged };
}

let _webpSupported: boolean | null = null;
function supportsWebpEncode(): boolean {
  if (_webpSupported !== null) return _webpSupported;
  try {
    const c = document.createElement('canvas');
    c.width = 1;
    c.height = 1;
    _webpSupported = c.toDataURL('image/webp').startsWith('data:image/webp');
  } catch {
    _webpSupported = false;
  }
  return _webpSupported;
}

function drawAndEncode(img: HTMLImageElement, maxSide: number, preferWebp: boolean): string {
  let w = img.naturalWidth || img.width;
  let h = img.naturalHeight || img.height;
  if (w > maxSide || h > maxSide) {
    if (w > h) {
      h = Math.round((h * maxSide) / w);
      w = maxSide;
    } else {
      w = Math.round((w * maxSide) / h);
      h = maxSide;
    }
  }
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(img, 0, 0, w, h);

  if (preferWebp && supportsWebpEncode()) {
    return canvas.toDataURL('image/webp', 0.72);
  }
  return canvas.toDataURL('image/jpeg', 0.7);
}

/** 压缩灵感板图片：开关开启时使用 ObjectURL 解码 + WebP 优先，显著降低内存峰值与体积 */
export function compressInspirationImage(file: File): Promise<string> {
  if (shouldUseOptimizedCompression()) {
    return new Promise((resolve, reject) => {
      const objectUrl = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        try {
          resolve(drawAndEncode(img, 1200, true));
        } catch (err) {
          reject(err);
        } finally {
          URL.revokeObjectURL(objectUrl);
        }
      };
      img.onerror = (err) => {
        URL.revokeObjectURL(objectUrl);
        reject(err);
      };
      img.src = objectUrl;
    });
  }

  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        try {
          resolve(drawAndEncode(img, 1200, false));
        } catch (err) {
          reject(err);
        }
      };
      img.onerror = reject;
      img.src = reader.result as string;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}
