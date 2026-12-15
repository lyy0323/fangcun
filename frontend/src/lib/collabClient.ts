import type {
  ArchivedRoomRecord,
  CollabOpPayload,
  EditableScope,
  HostedRoomBrief,
  PresenceUser,
  RoomDocSnapshot,
} from './collabTypes';
import type { AuthorStamp, ValidationResult } from './types';
import type { TextOp } from './textOt';

const IS_LOCAL_DEV = ['localhost', '127.0.0.1'].includes(location.hostname);

export function getCollabHttpBase(): string {
  if (IS_LOCAL_DEV && !navigator.userAgent.includes('FangcunAndroid')) {
    return '/__collab';
  }
  return 'https://shi.sjtuguoxue.space/__collab';
}

export function getCollabWsBase(): string {
  if (IS_LOCAL_DEV && !navigator.userAgent.includes('FangcunAndroid')) {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${location.host}/__collab`;
  }
  return 'wss://shi.sjtuguoxue.space/__collab';
}

export function buildRoomShareUrl(roomId: string): string {
  const origin = navigator.userAgent.includes('FangcunAndroid')
    ? 'https://write.sjtuguoxue.space'
    : location.origin;
  return `${origin}/?room=${encodeURIComponent(roomId)}`;
}

// ============================================================================
// REST Calls
// ============================================================================

export async function apiCreateRoom(
  ruleName: '五排' | '七排',
  apiKey: string,
): Promise<{
  room_id: string;
  host_profile: AuthorStamp;
  rev: number;
  title_rev: number;
  snapshot: RoomDocSnapshot;
}> {
  const res = await fetch(`${getCollabHttpBase()}/api/rooms`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey.trim()}`,
    },
    body: JSON.stringify({ rule_name: ruleName }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.detail || data.error || `创建共享画板失败（HTTP ${res.status}）`);
  }
  return data;
}

export async function apiGetRoomMeta(roomId: string): Promise<{
  room_id: string;
  status: 'active' | 'archived';
  rule_name: '五排' | '七排';
  title: string;
  created_date: string;
  online_count: number;
  archived_at: number | null;
  snapshot?: RoomDocSnapshot;
}> {
  const res = await fetch(`${getCollabHttpBase()}/api/rooms/${encodeURIComponent(roomId)}`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.detail || data.error || `共享画板不存在或已过期（HTTP ${res.status}）`) as Error & {
      status?: number;
    };
    err.status = res.status;
    throw err;
  }
  return data;
}

export async function apiListHostedRooms(apiKey: string): Promise<HostedRoomBrief[]> {
  const key = apiKey.trim();
  if (!key) return [];
  const res = await fetch(`${getCollabHttpBase()}/api/rooms/hosted`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${key}`,
      Accept: 'application/json',
    },
    cache: 'no-store',
  });
  if (!res.ok) return [];
  const data = await res.json().catch(() => ({}));
  return Array.isArray(data.rooms) ? data.rooms : [];
}

export async function apiCheckArchivedRooms(roomIds: string[]): Promise<ArchivedRoomRecord[]> {
  if (roomIds.length === 0) return [];
  const res = await fetch(`${getCollabHttpBase()}/api/rooms/check_archived`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ room_ids: roomIds.slice(0, 20) }),
  });
  if (!res.ok) return [];
  const data = await res.json().catch(() => ({}));
  return Array.isArray(data.archived) ? data.archived : [];
}

// ============================================================================
// WebSocket Client
// ============================================================================

export type ServerMessage =
  | {
      type: 'welcome';
      self: PresenceUser;
      authFallback: boolean;
      authWarning?: string | null;
      serverNow: number;
      rev: number;
      titleRev: number;
      snapshot: RoomDocSnapshot;
      scopes: EditableScope[];
      presence: PresenceUser[];
      cursors: Record<string, number | null>;
    }
  | { type: 'auth_error'; canFallback: boolean; message: string }
  | { type: 'error'; code: string; message: string }
  | {
      type: 'op_applied';
      rev: number;
      clientOpId: string;
      actorId: string;
      actorProfile: AuthorStamp;
      op: CollabOpPayload;
      charCount: number;
      scopes: EditableScope[];
      serverNow: number;
    }
  | {
      type: 'op_rejected';
      clientOpId: string;
      code: string;
      message: string;
      scopes: EditableScope[];
      serverNow: number;
    }
  | { type: 'validation_update'; rev: number; validation: ValidationResult; serverNow: number }
  | { type: 'scopes_update'; scopes: EditableScope[]; serverNow: number }
  | { type: 'title_ack'; clientOpId: string; titleRev: number; serverNow: number }
  | { type: 'title_remote_op'; titleRev: number; actorId: string; ops: TextOp; serverNow: number }
  | { type: 'title_resync'; titleRev: number; title: string }
  | { type: 'cursor_update'; participantId: string; index: number | null }
  | { type: 'presence_update'; presence: PresenceUser[]; cursors: Record<string, number | null> }
  | { type: 'room_archived'; rev: number; archivedAt: number; snapshot: RoomDocSnapshot; serverNow: number }
  | { type: 'pong'; clientNow?: number; serverNow: number };

export interface CollabWsCallbacks {
  onOpen: () => void;
  onMessage: (msg: ServerMessage) => void;
  onReconnecting: () => void;
  onDisconnected: (permanent: boolean, reason?: string) => void;
}

export interface HelloCredentials {
  apiKey?: string;
  guestId: string;
  guestName?: string;
}

export class CollabWsClient {
  private ws: WebSocket | null = null;
  private roomId: string;
  private creds: HelloCredentials;
  private callbacks: CollabWsCallbacks;
  private closedByUser = false;
  private retryCount = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;

  constructor(roomId: string, creds: HelloCredentials, callbacks: CollabWsCallbacks) {
    this.roomId = roomId;
    this.creds = creds;
    this.callbacks = callbacks;
  }

  connect(): void {
    this.closedByUser = false;
    this.openSocket();
  }

  updateCredentials(creds: HelloCredentials): void {
    this.creds = creds;
  }

  isOpen(): boolean {
    return !!this.ws && this.ws.readyState === WebSocket.OPEN;
  }

  send(payload: Record<string, unknown>): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(payload));
    return true;
  }

  close(): void {
    this.closedByUser = true;
    this.clearTimers();
    if (this.ws) {
      try {
        this.ws.close(1000, 'leave');
      } catch {
        /* ignore */
      }
      this.ws = null;
    }
  }

  private clearTimers(): void {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private openSocket(): void {
    this.clearTimers();
    const url = `${getCollabWsBase()}/ws/${encodeURIComponent(this.roomId)}`;
    const ws = new WebSocket(url);
    this.ws = ws;

    ws.onopen = () => {
      if (this.closedByUser || this.ws !== ws) {
        try { ws.close(1000, 'stale'); } catch { /* ignore */ }
        return;
      }
      this.retryCount = 0;
      this.callbacks.onOpen();
      ws.send(
        JSON.stringify({
          type: 'hello',
          apiKey: this.creds.apiKey || '',
          guestId: this.creds.guestId,
          guestName: this.creds.guestName || '',
        }),
      );
      this.pingTimer = setInterval(() => {
        if (this.ws === ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'ping', clientNow: Date.now() }));
        }
      }, 25_000);
    };

    ws.onmessage = (ev) => {
      if (this.closedByUser || this.ws !== ws) return;
      try {
        const msg = JSON.parse(String(ev.data)) as ServerMessage;
        this.callbacks.onMessage(msg);
      } catch {
        /* ignore malformed message */
      }
    };

    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      this.clearTimers();
      this.ws = null;
      if (this.closedByUser) return;
      // 4401 (need guest name) / 4404 (not found) / 4429 (full) / 1000 (archived) 不自动重连
      if ([1000, 4400, 4401, 4404, 4429].includes(ev.code)) {
        this.callbacks.onDisconnected(true, ev.reason);
        return;
      }
      this.retryCount++;
      if (this.retryCount > 8) {
        this.callbacks.onDisconnected(false, '重连次数超限');
        return;
      }
      this.callbacks.onReconnecting();
      const delay = Math.min(10_000, 800 * Math.pow(1.6, this.retryCount - 1));
      this.retryTimer = setTimeout(() => this.openSocket(), delay);
    };

    ws.onerror = () => {
      /* onclose handles retry */
    };
  }
}
