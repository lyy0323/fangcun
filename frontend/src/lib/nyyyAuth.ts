import type { AuthorStamp } from './types';
import { getCollabHttpBase } from './collabClient';

export const NYYY_PROFILE_URL = 'https://sjtuguoxue.space/profile/';

const SK_STORAGE_KEY = 'fangcun_sk';
const GUEST_ID_KEY = 'fangcun_collab_guest_id';
const GUEST_NAME_KEY = 'fangcun_collab_guest_name';
const DEFAULT_AUTHOR_KEY = 'default_author';
const AUTHOR_CACHE_KEY = 'fangcun_nyyy_author_cache';

export interface NyyyAuthorMe {
  ok: true;
  id: string;
  user_id?: string | number;
  author?: string | null;
  name?: string | null;
  avatar?: string | null;
  color?: string | null;
  role: 'author' | 'admin' | string;
  bound: boolean;
  authors?: string[];
}

export type FetchAuthorResult =
  | { ok: true; data: NyyyAuthorMe; profile: AuthorStamp }
  | { ok: false; status: number; error: string };

export function getStoredApiKey(): string {
  return (localStorage.getItem(SK_STORAGE_KEY) || '').trim();
}

export function getOrCreateGuestId(): string {
  let id = localStorage.getItem(GUEST_ID_KEY);
  if (!id) {
    id = typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    localStorage.setItem(GUEST_ID_KEY, id);
  }
  return id;
}

export function getStoredGuestName(): string {
  return (
    localStorage.getItem(GUEST_NAME_KEY) ||
    localStorage.getItem(DEFAULT_AUTHOR_KEY) ||
    ''
  ).trim();
}

export function saveGuestName(name: string): void {
  const clean = name.trim().slice(0, 24);
  if (clean) {
    localStorage.setItem(GUEST_NAME_KEY, clean);
  }
}

export function getCachedNyyyProfile(): AuthorStamp | null {
  try {
    const raw = localStorage.getItem(AUTHOR_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { skTail?: string; profile?: AuthorStamp; ts?: number };
    const sk = getStoredApiKey();
    if (!sk || parsed.skTail !== sk.slice(-8)) return null;
    if (!parsed.ts || Date.now() - parsed.ts > 24 * 3600_000) return null;
    return parsed.profile ?? null;
  } catch {
    return null;
  }
}

function cacheNyyyProfile(sk: string, profile: AuthorStamp): void {
  try {
    localStorage.setItem(
      AUTHOR_CACHE_KEY,
      JSON.stringify({ skTail: sk.slice(-8), profile, ts: Date.now() }),
    );
  } catch {
    /* ignore */
  }
}

export function clearCachedNyyyProfile(): void {
  localStorage.removeItem(AUTHOR_CACHE_KEY);
}

/**
 * 经由协同服务端代理调用南洋吟游 GET /api/author/me（兼容 Web 生产、本地 localhost:3000 与 Android WebView，无 CORS 限制）
 * 拉取当前 API Key 对应的笔名 + 头像 + 代表色。
 */
export async function fetchNyyyAuthorMe(apiKey?: string): Promise<FetchAuthorResult> {
  const key = (apiKey ?? getStoredApiKey()).trim();
  if (!key) {
    return { ok: false, status: 401, error: '尚未配置南洋吟游 API Key' };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const res = await fetch(`${getCollabHttpBase()}/api/author/me`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${key}`,
        Accept: 'application/json',
      },
      cache: 'no-store',
      signal: controller.signal,
    });
    clearTimeout(timer);
    const data = await res.json().catch(() => ({})) as Partial<NyyyAuthorMe> & { error?: string; detail?: string };
    if (!res.ok || !data.ok) {
      return {
        ok: false,
        status: res.status,
        error: data.detail || data.error || `验证失败（HTTP ${res.status}）`,
      };
    }
    const rawId = String(data.id ?? data.user_id ?? '').trim();
    const displayName = String(data.author || data.name || data.authors?.[0] || '南洋诗友').trim();
    const profile: AuthorStamp = {
      id: `nyyy:${rawId}`,
      name: displayName,
      avatar: data.avatar || null,
      color: data.color || '#557799',
      source: 'nyyy',
    };
    cacheNyyyProfile(key, profile);
    return { ok: true, data: data as NyyyAuthorMe, profile };
  } catch (err) {
    clearTimeout(timer);
    const msg = err instanceof DOMException && err.name === 'AbortError'
      ? '连接南洋吟游超时'
      : '无法连接南洋吟游服务，请检查网络';
    return { ok: false, status: 0, error: msg };
  }
}
