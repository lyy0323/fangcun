import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { BoardCtx, useBoardContext, type Action, type AppState } from './BoardContext';
import { PLACEHOLDER, type AuthorStamp, type Board, type InspirationCard } from '../lib/types';
import type {
  ArchivedRoomRecord,
  CollabOpPayload,
  EditableScope,
  HostedRoomBrief,
  JoinedRoomMeta,
  PresenceUser,
  RoomDocSnapshot,
  SyncStatus,
} from '../lib/collabTypes';
import {
  CollabWsClient,
  apiCheckArchivedRooms,
  apiCreateRoom,
  apiGetRoomMeta,
  apiListHostedRooms,
  type ServerMessage,
} from '../lib/collabClient';
import {
  getOrCreateGuestId,
  getStoredApiKey,
  getStoredGuestName,
  saveGuestName,
} from '../lib/nyyyAuth';
import { findBlockingScopeAt } from '../lib/lianjuScopes';
import { TitleOtClient, applyOp, diffToOp, isNoop, toCodePoints, transformOp, type TextOp } from '../lib/textOt';
import { track } from '../lib/api';

const JOINED_ROOMS_KEY = 'fangcun_collab_joined_rooms';
const CJK_RE = /^[\u4e00-\u9fff\u3400-\u4dbf]$/;
const STANDARD_PUNCTS = new Set(['，', '。', '、', '；', '：', '？', '！']);
const LOCK_BLOCKED_THROTTLE_MS = 10_000;

export type CollabJoinVia = 'url' | 'paste' | 'folder';

export function bucketAuthors(count: number): '0' | '1' | '2' | '3-4' | '5+' {
  if (count <= 0) return '0';
  if (count === 1) return '1';
  if (count === 2) return '2';
  if (count <= 4) return '3-4';
  return '5+';
}

export function bucketCouplets(count: number): '2' | '3-4' | '5-8' | '9+' {
  if (count <= 2) return '2';
  if (count <= 4) return '3-4';
  if (count <= 8) return '5-8';
  return '9+';
}

function loadJoinedRooms(): JoinedRoomMeta[] {
  try {
    const raw = localStorage.getItem(JOINED_ROOMS_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function saveJoinedRooms(list: JoinedRoomMeta[]): void {
  try {
    localStorage.setItem(JOINED_ROOMS_KEY, JSON.stringify(list.slice(-20)));
  } catch {
    /* ignore */
  }
}

function recordJoinedRoom(roomId: string, title: string): void {
  const list = loadJoinedRooms();
  const idx = list.findIndex(r => r.roomId === roomId);
  if (idx >= 0) {
    list[idx] = { ...list[idx], title, joinedAt: Date.now() };
  } else {
    list.push({ roomId, title, joinedAt: Date.now(), claimed: false });
  }
  saveJoinedRooms(list);
}

function markRoomClaimed(roomId: string): void {
  const list = loadJoinedRooms();
  const idx = list.findIndex(r => r.roomId === roomId);
  if (idx >= 0) {
    list[idx] = { ...list[idx], claimed: true };
    saveJoinedRooms(list);
  }
}

function loadLocalInspirations(roomId: string): InspirationCard[] {
  try {
    const raw = localStorage.getItem(`collab_inspirations:${roomId}`);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveLocalInspirations(roomId: string, cards: InspirationCard[]): void {
  try {
    localStorage.setItem(`collab_inspirations:${roomId}`, JSON.stringify(cards));
  } catch {
    /* ignore */
  }
}

function toNumberRecord<T>(rec: Record<string, T> | undefined): Record<number, T> {
  const out: Record<number, T> = {};
  if (!rec) return out;
  for (const [k, v] of Object.entries(rec)) {
    const n = Number(k);
    if (!Number.isNaN(n)) out[n] = v;
  }
  return out;
}

/** 将房间快照投影为普通 Board（用于画布渲染或归档另存到本地） */
export function snapshotToBoard(
  snap: RoomDocSnapshot,
  opts: { id: string; inspirations?: InspirationCard[]; immersive?: boolean; isLocalSave?: boolean },
): Board {
  const punctOverrides = toNumberRecord(snap.punctOverrides);
  const auxMarks = toNumberRecord(snap.auxMarks);
  const candidatesMap = toNumberRecord(snap.candidatesMap);
  const createdTs = Date.parse(`${snap.createdDate}T00:00:00+08:00`) || Date.now();
  return {
    id: opts.id,
    title: snap.title,
    genre: 'Shi',
    rhymeBookName: snap.rhymeBookName || 'Pingshuiyun',
    sections: [
      {
        id: opts.isLocalSave ? crypto.randomUUID() : `collab-sec-${snap.roomId}`,
        title: '',
        ruleName: snap.ruleName,
        charCount: snap.charCount,
        poemChars: [...snap.poemChars],
        candidatesMap,
        immersive: opts.immersive ?? false,
        punctOverrides: Object.keys(punctOverrides).length > 0 ? punctOverrides : undefined,
        auxMarks: Object.keys(auxMarks).length > 0 ? auxMarks : undefined,
        charAuthors: [...snap.charAuthors],
        authorProfiles: { ...snap.authorProfiles },
      },
    ],
    inspirationCards: opts.inspirations ?? [],
    createdAt: createdTs,
    updatedAt: Date.now(),
    metadata: {
      author: snap.metadata.author,
      date: snap.createdDate,
      dateFormat: 'Gregorian',
      rhymeBook: snap.rhymeBookName || 'Pingshuiyun',
      preface: snap.metadata.preface,
      footnote: snap.metadata.footnote,
    },
  };
}

/** 在客户端快照上应用服务端已仲裁通过的 Op */
function applyServerOpToSnapshot(
  prev: RoomDocSnapshot,
  op: CollabOpPayload,
  actorId: string,
  actorProfile: AuthorStamp,
  serverCharCount: number,
  preserveTitle: string,
): RoomDocSnapshot {
  const next: RoomDocSnapshot = {
    ...prev,
    title: preserveTitle,
    poemChars: [...prev.poemChars],
    charAuthors: [...prev.charAuthors],
    authorProfiles: { ...prev.authorProfiles, [actorId]: actorProfile },
    candidatesMap: { ...prev.candidatesMap },
    punctOverrides: { ...prev.punctOverrides },
    auxMarks: { ...prev.auxMarks },
    metadata: { ...prev.metadata },
  };

  switch (op.kind) {
    case 'set_char': {
      if (op.index >= 0 && op.index < next.poemChars.length) {
        next.poemChars[op.index] = op.char;
        next.charAuthors[op.index] = op.char === PLACEHOLDER ? null : actorId;
      }
      break;
    }
    case 'paste_chars': {
      if (serverCharCount > next.charCount) {
        const add = serverCharCount - next.charCount;
        next.poemChars.push(...Array(add).fill(PLACEHOLDER));
        next.charAuthors.push(...Array(add).fill(null));
        next.charCount = serverCharCount;
      }
      let cur = op.startIndex;
      let lastCharIdx = -1;
      for (const ch of op.text) {
        if (CJK_RE.test(ch)) {
          if (cur < next.charCount) {
            next.poemChars[cur] = ch;
            next.charAuthors[cur] = actorId;
            lastCharIdx = cur;
            cur++;
          }
        } else if (ch === PLACEHOLDER) {
          if (cur < next.charCount) {
            lastCharIdx = -1;
            cur++;
          }
        } else if (!op.skipPunct && STANDARD_PUNCTS.has(ch) && lastCharIdx >= 0) {
          next.punctOverrides[String(lastCharIdx)] = ch;
        }
      }
      break;
    }
    case 'add_couplet': {
      const add = serverCharCount - next.charCount;
      if (add > 0) {
        next.poemChars.push(...Array(add).fill(PLACEHOLDER));
        next.charAuthors.push(...Array(add).fill(null));
        next.charCount = serverCharCount;
      }
      break;
    }
    case 'remove_couplet': {
      if (serverCharCount < next.charCount) {
        next.poemChars = next.poemChars.slice(0, serverCharCount);
        next.charAuthors = next.charAuthors.slice(0, serverCharCount);
        next.charCount = serverCharCount;
        for (const k of Object.keys(next.candidatesMap)) {
          if (Number(k) >= serverCharCount) delete next.candidatesMap[k];
        }
        for (const k of Object.keys(next.punctOverrides)) {
          if (Number(k) >= serverCharCount) delete next.punctOverrides[k];
        }
        for (const k of Object.keys(next.auxMarks)) {
          if (Number(k) >= serverCharCount) delete next.auxMarks[k];
        }
      }
      break;
    }
    case 'add_candidate': {
      const key = String(op.index);
      const list = [...(next.candidatesMap[key] ?? [])];
      if (list.length < 5 && !list.includes(op.char)) {
        list.push(op.char);
        next.candidatesMap[key] = list;
      }
      break;
    }
    case 'remove_candidate': {
      const key = String(op.index);
      const list = (next.candidatesMap[key] ?? []).filter(c => c !== op.char);
      if (list.length > 0) next.candidatesMap[key] = list;
      else delete next.candidatesMap[key];
      break;
    }
    case 'replace_candidate': {
      const key = String(op.index);
      const oldChar = next.poemChars[op.index];
      next.poemChars[op.index] = op.char;
      next.charAuthors[op.index] = actorId;
      const list = (next.candidatesMap[key] ?? []).filter(c => c !== op.char);
      if (oldChar && oldChar !== PLACEHOLDER && !list.includes(oldChar)) {
        list.unshift(oldChar);
      }
      if (list.length > 0) next.candidatesMap[key] = list.slice(0, 5);
      else delete next.candidatesMap[key];
      break;
    }
    case 'set_punct': {
      const key = String(op.index);
      if (op.punct === null) delete next.punctOverrides[key];
      else next.punctOverrides[key] = op.punct;
      break;
    }
    case 'toggle_aux': {
      const key = String(op.index);
      const marks = [...(next.auxMarks[key] ?? [])];
      const idx = marks.indexOf(op.mark);
      if (idx >= 0) marks.splice(idx, 1);
      else marks.push(op.mark);
      if (marks.length > 0) next.auxMarks[key] = marks;
      else delete next.auxMarks[key];
      break;
    }
    case 'update_meta': {
      if (op.field === 'preface' || op.field === 'footnote') {
        if (op.value) next.metadata[op.field] = op.value;
        else delete next.metadata[op.field];
      }
      break;
    }
    case 'set_rhyme_book': {
      next.rhymeBookName = op.book;
      break;
    }
    default:
      break;
  }
  return next;
}

export type JoinModalState =
  | { kind: 'guest_name'; roomId: string; warning?: string }
  | { kind: 'archived_readonly'; roomId: string; archivedAt: number | null; snapshot: RoomDocSnapshot }
  | { kind: 'error'; roomId: string; message: string }
  | null;

export type RemoteTitleListener = (event: { kind: 'op'; op: TextOp; nextTitle: string } | { kind: 'resync'; nextTitle: string }) => void;

/** 将未确认的本地乐观 set_char 重放到服务端权威快照之上，消除连续打字闪烁 */
function buildDisplaySnapshot(
  serverSnap: RoomDocSnapshot,
  pendingOps: Map<string, CollabOpPayload>,
  liveTitle: string,
  self: PresenceUser | null,
): RoomDocSnapshot {
  if (pendingOps.size === 0 || !self) {
    return serverSnap.title === liveTitle ? serverSnap : { ...serverSnap, title: liveTitle };
  }
  let poemChars: string[] | null = null;
  let charAuthors: (string | null)[] | null = null;
  for (const op of pendingOps.values()) {
    if (op.kind === 'set_char' && op.index >= 0 && op.index < serverSnap.poemChars.length) {
      if (!poemChars) poemChars = [...serverSnap.poemChars];
      if (!charAuthors) charAuthors = [...serverSnap.charAuthors];
      poemChars[op.index] = op.char;
      charAuthors[op.index] = op.char === PLACEHOLDER ? null : self.id;
    }
  }
  if (!poemChars || !charAuthors) {
    return serverSnap.title === liveTitle ? serverSnap : { ...serverSnap, title: liveTitle };
  }
  return {
    ...serverSnap,
    title: liveTitle,
    poemChars,
    charAuthors,
    authorProfiles: { ...serverSnap.authorProfiles, [self.id]: self },
  };
}

export interface CollabContextValue {
  isCollab: boolean;
  roomId: string | null;
  status: SyncStatus;
  lastSyncAt: number | null;
  snapshot: RoomDocSnapshot | null;
  self: PresenceUser | null;
  isHost: boolean;
  scopes: EditableScope[];
  presence: PresenceUser[];
  cursors: Record<string, number | null>;
  getServerNow: () => number;
  toast: string | null;
  showToast: (msg: string, durationMs?: number) => void;
  shareLinkHint: boolean;
  dismissShareLinkHint: () => void;
  joinModal: JoinModalState;
  closeJoinModal: () => void;
  archivedNotices: ArchivedRoomRecord[];
  claimArchivedNotice: (roomId: string) => void;
  dismissArchivedNotice: (roomId: string) => void;
  hostedRooms: HostedRoomBrief[];
  refreshHostedRooms: () => Promise<void>;
  settingsRequest: { nonce: number; section: string | null };
  requestOpenApiKeySettings: () => void;
  openApiKeySettingsFromJoin: (roomId: string, warning?: string) => void;
  notifySettingsClosed: () => void;
  createLianjuRoom: (ruleName: '五排' | '七排') => Promise<string>;
  joinLianjuRoom: (roomId: string, overrideGuestName?: string, via?: CollabJoinVia) => Promise<void>;
  leaveLianjuRoom: () => void;
  reconnect: () => void;
  sendOp: (op: CollabOpPayload) => void;
  sendCursor: (index: number | null) => void;
  editTitleLocal: (newTitle: string) => void;
  commitTitleComposition: (
    preComposeTitle: string,
    committedValue: string,
    queuedRemoteOps: TextOp[],
    hadResync: boolean,
  ) => string;
  subscribeRemoteTitleOp: (listener: RemoteTitleListener) => () => void;
  archiveLianjuRoom: () => void;
  saveArchivedSnapshotLocally: (snap: RoomDocSnapshot) => void;
}

const CollabCtx = createContext<CollabContextValue | null>(null);

export function CollabProvider({ children }: { children: React.ReactNode }) {
  const outerBoard = useBoardContext();

  const [roomId, setRoomId] = useState<string | null>(null);
  const [status, setStatus] = useState<SyncStatus>('idle');
  const [lastSyncAt, setLastSyncAt] = useState<number | null>(null);
  const [snapshot, setSnapshot] = useState<RoomDocSnapshot | null>(null);
  const [self, setSelf] = useState<PresenceUser | null>(null);
  const [scopes, setScopes] = useState<EditableScope[]>([]);
  const [presence, setPresence] = useState<PresenceUser[]>([]);
  const [cursors, setCursors] = useState<Record<string, number | null>>({});
  const [localInspirations, setLocalInspirations] = useState<InspirationCard[]>([]);
  const [localImmersive, setLocalImmersive] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [shareLinkHint, setShareLinkHint] = useState(false);
  const [joinModal, setJoinModal] = useState<JoinModalState>(null);
  const [archivedNotices, setArchivedNotices] = useState<ArchivedRoomRecord[]>([]);
  const [hostedRooms, setHostedRooms] = useState<HostedRoomBrief[]>([]);
  const [settingsRequest, setSettingsRequest] = useState<{ nonce: number; section: string | null }>({
    nonce: 0,
    section: null,
  });

  const wsRef = useRef<CollabWsClient | null>(null);
  const clockOffsetRef = useRef(0);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const shareHintTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingOpsRef = useRef<Map<string, CollabOpPayload>>(new Map());
  const serverRevRef = useRef(0);
  const serverSnapshotRef = useRef<RoomDocSnapshot | null>(null);
  const liveTitleRef = useRef('');
  const titleOtRef = useRef(new TitleOtClient(0));
  const titleListenersRef = useRef<Set<RemoteTitleListener>>(new Set());
  const cursorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastCursorSentRef = useRef<number | null>(null);
  const roomIdRef = useRef<string | null>(null);
  const selfRef = useRef<PresenceUser | null>(null);
  const scopesRef = useRef<EditableScope[]>([]);
  const localInspirationsRef = useRef<InspirationCard[]>([]);
  const joinViaRef = useRef<{ roomId: string; via: CollabJoinVia | 'create' } | null>(null);
  const trackedJoinSessionRef = useRef<string | null>(null);
  const trackedFirstWriteRef = useRef<string | null>(null);
  const lastLockBlockedAtRef = useRef<Record<'edit' | 'delete', number>>({ edit: 0, delete: 0 });
  const pendingJoinAfterSettingsRef = useRef<{ roomId: string; warning?: string } | null>(null);

  useEffect(() => {
    roomIdRef.current = roomId;
    selfRef.current = self;
    scopesRef.current = scopes;
    localInspirationsRef.current = localInspirations;
  }, [roomId, self, scopes, localInspirations]);

  const getServerNow = useCallback(() => Date.now() + clockOffsetRef.current, []);

  const trackLockBlocked = useCallback((action: 'edit' | 'delete') => {
    const now = Date.now();
    if (now - lastLockBlockedAtRef.current[action] < LOCK_BLOCKED_THROTTLE_MS) return;
    lastLockBlockedAtRef.current[action] = now;
    track('collab_lock_blocked', { action });
  }, []);

  const refreshHostedRooms = useCallback(async () => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;
    const key = getStoredApiKey();
    if (!key) {
      setHostedRooms([]);
      return;
    }
    try {
      const list = await apiListHostedRooms(key);
      setHostedRooms(list);
    } catch {
      /* 静默忽略网络波动 */
    }
  }, []);

  const showToast = useCallback((msg: string, durationMs = 2800) => {
    setToast(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), durationMs);
  }, []);

  const dismissShareLinkHint = useCallback(() => {
    setShareLinkHint(false);
    if (shareHintTimerRef.current) {
      clearTimeout(shareHintTimerRef.current);
      shareHintTimerRef.current = null;
    }
  }, []);

  const requestOpenApiKeySettings = useCallback(() => {
    setSettingsRequest(prev => ({ nonce: prev.nonce + 1, section: 'import-export' }));
  }, []);

  const openApiKeySettingsFromJoin = useCallback(
    (rid: string, warning?: string) => {
      pendingJoinAfterSettingsRef.current = { roomId: rid, warning };
      setJoinModal(null);
      requestOpenApiKeySettings();
    },
    [requestOpenApiKeySettings],
  );

  const clearRoomUrlParam = useCallback(() => {
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.has('room')) {
        url.searchParams.delete('room');
        window.history.replaceState({}, '', url.pathname + url.search + url.hash);
      }
    } catch {
      /* ignore */
    }
  }, []);

  const setRoomUrlParam = useCallback((rid: string) => {
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('room', rid);
      window.history.replaceState({}, '', url.pathname + url.search + url.hash);
    } catch {
      /* ignore */
    }
  }, []);

  const resetCollabRuntime = useCallback(() => {
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }
    if (cursorTimerRef.current) {
      clearTimeout(cursorTimerRef.current);
      cursorTimerRef.current = null;
    }
    lastCursorSentRef.current = null;
    pendingOpsRef.current.clear();
    serverRevRef.current = 0;
    serverSnapshotRef.current = null;
    liveTitleRef.current = '';
    titleOtRef.current.reset(0);
    joinViaRef.current = null;
    trackedJoinSessionRef.current = null;
    trackedFirstWriteRef.current = null;
    setRoomId(null);
    setStatus('idle');
    setLastSyncAt(null);
    setSnapshot(null);
    setSelf(null);
    setScopes([]);
    setPresence([]);
    setCursors({});
    setLocalInspirations([]);
    setLocalImmersive(false);
    dismissShareLinkHint();
  }, [dismissShareLinkHint]);

  const recomputeSyncStatus = useCallback(() => {
    if (pendingOpsRef.current.size === 0 && titleOtRef.current.isSynced()) {
      setStatus('synced');
      setLastSyncAt(Date.now());
    }
  }, []);

  const saveArchivedSnapshotLocally = useCallback(
    (snap: RoomDocSnapshot) => {
      const inspirations = loadLocalInspirations(snap.roomId);
      const localBoard = snapshotToBoard(snap, {
        id: crypto.randomUUID(),
        inspirations,
        isLocalSave: true,
      });
      outerBoard.dispatch({ type: 'ADD_BOARD', board: localBoard });
      markRoomClaimed(snap.roomId);
      setArchivedNotices(prev => prev.filter(n => n.room_id !== snap.roomId));
    },
    [outerBoard],
  );

  const handleServerMessage = useCallback(
    (msg: ServerMessage) => {
      switch (msg.type) {
        case 'pong': {
          if (typeof msg.clientNow === 'number') {
            clockOffsetRef.current = msg.serverNow - Math.round((msg.clientNow + Date.now()) / 2);
          } else {
            clockOffsetRef.current = msg.serverNow - Date.now();
          }
          break;
        }
        case 'welcome': {
          clockOffsetRef.current = msg.serverNow - Date.now();
          serverRevRef.current = msg.rev;
          serverSnapshotRef.current = msg.snapshot;
          liveTitleRef.current = msg.snapshot.title;
          titleOtRef.current.reset(msg.titleRev);
          pendingOpsRef.current.clear();

          setSnapshot(msg.snapshot);
          setSelf(msg.self);
          setScopes(msg.scopes);
          setPresence(msg.presence);
          setCursors(msg.cursors);
          setStatus('synced');
          setLastSyncAt(Date.now());
          setJoinModal(null);
          recordJoinedRoom(msg.snapshot.roomId, msg.snapshot.title);
          if (trackedJoinSessionRef.current !== msg.snapshot.roomId) {
            trackedJoinSessionRef.current = msg.snapshot.roomId;
            const via = joinViaRef.current?.roomId === msg.snapshot.roomId ? joinViaRef.current.via : 'url';
            if (via !== 'create') {
              track('collab_join', {
                rule: msg.snapshot.ruleName,
                role: msg.self.isHost ? 'host' : 'member',
                source: msg.self.source ?? 'guest',
                via,
              });
            }
          }

          if (msg.authFallback && msg.authWarning) {
            showToast(`Key 无效，已以「${msg.self.name}」加入`, 3200);
          }
          break;
        }
        case 'auth_error': {
          const rid = roomIdRef.current;
          resetCollabRuntime();
          if (rid) {
            setJoinModal({ kind: 'guest_name', roomId: rid, warning: msg.message });
          }
          break;
        }
        case 'error': {
          const rid = roomIdRef.current || '';
          if (msg.code === 'NOT_FOUND' || msg.code === 'ROOM_FULL') {
            track('collab_join_fail', { reason: msg.code === 'ROOM_FULL' ? 'full' : 'not_found' });
            resetCollabRuntime();
            clearRoomUrlParam();
            setJoinModal({ kind: 'error', roomId: rid, message: msg.message });
          } else {
            showToast(msg.message);
          }
          break;
        }
        case 'op_applied': {
          serverRevRef.current = Math.max(serverRevRef.current, msg.rev);
          if (msg.clientOpId) {
            pendingOpsRef.current.delete(msg.clientOpId);
          }
          const curServer = serverSnapshotRef.current;
          if (curServer) {
            const updated = applyServerOpToSnapshot(
              curServer,
              msg.op,
              msg.actorId,
              msg.actorProfile,
              msg.charCount,
              liveTitleRef.current,
            );
            serverSnapshotRef.current = updated;
            setSnapshot(buildDisplaySnapshot(updated, pendingOpsRef.current, liveTitleRef.current, selfRef.current));
            if (selfRef.current && msg.actorId === selfRef.current.id) {
              const isBodyWrite =
                (msg.op.kind === 'set_char' && !!msg.op.char && msg.op.char !== PLACEHOLDER) ||
                msg.op.kind === 'paste_chars' ||
                msg.op.kind === 'replace_candidate';
              if (isBodyWrite && trackedFirstWriteRef.current !== updated.roomId) {
                trackedFirstWriteRef.current = updated.roomId;
                track('collab_first_write', {
                  role: selfRef.current.isHost ? 'host' : 'member',
                  source: selfRef.current.source ?? 'guest',
                });
              }
              if (msg.op.kind === 'add_couplet') {
                track('collab_add_couplet', { rule: updated.ruleName });
              }
            }
          }
          setScopes(msg.scopes);
          recomputeSyncStatus();
          break;
        }
        case 'op_rejected': {
          const rejectedOp = msg.clientOpId ? pendingOpsRef.current.get(msg.clientOpId) : undefined;
          if (msg.clientOpId) {
            pendingOpsRef.current.delete(msg.clientOpId);
          }
          if (msg.code === 'LOCKED') {
            trackLockBlocked(rejectedOp?.kind === 'remove_couplet' ? 'delete' : 'edit');
          }
          if (serverSnapshotRef.current) {
            setSnapshot(
              buildDisplaySnapshot(
                serverSnapshotRef.current,
                pendingOpsRef.current,
                liveTitleRef.current,
                selfRef.current,
              ),
            );
          }
          setScopes(msg.scopes);
          recomputeSyncStatus();
          showToast(msg.message);
          break;
        }
        case 'validation_update': {
          if (msg.rev < serverRevRef.current) break;
          if (serverSnapshotRef.current) {
            const next = {
              ...serverSnapshotRef.current,
              title: liveTitleRef.current,
              validation: msg.validation,
            };
            serverSnapshotRef.current = next;
            setSnapshot(buildDisplaySnapshot(next, pendingOpsRef.current, liveTitleRef.current, selfRef.current));
          }
          break;
        }
        case 'scopes_update': {
          setScopes(msg.scopes);
          break;
        }
        case 'title_ack': {
          const nextToSend = titleOtRef.current.serverAck(msg.titleRev);
          if (nextToSend && wsRef.current?.isOpen()) {
            wsRef.current.send({
              type: 'title_op',
              clientOpId: crypto.randomUUID(),
              baseRev: nextToSend.baseRev,
              ops: nextToSend.ops,
            });
          } else {
            recomputeSyncStatus();
          }
          break;
        }
        case 'title_remote_op': {
          try {
            const transformed = titleOtRef.current.applyServer(msg.ops, msg.titleRev);
            const nextTitle = applyOp(liveTitleRef.current, transformed);
            liveTitleRef.current = nextTitle;
            if (serverSnapshotRef.current) {
              serverSnapshotRef.current = { ...serverSnapshotRef.current, title: nextTitle };
            }
            setSnapshot(prev => (prev ? { ...prev, title: nextTitle } : prev));
            setLastSyncAt(Date.now());
            for (const listener of titleListenersRef.current) {
              listener({ kind: 'op', op: transformed, nextTitle });
            }
          } catch {
            /* 等待下一次 resync */
          }
          break;
        }
        case 'title_resync': {
          titleOtRef.current.reset(msg.titleRev);
          liveTitleRef.current = msg.title;
          if (serverSnapshotRef.current) {
            serverSnapshotRef.current = { ...serverSnapshotRef.current, title: msg.title };
          }
          setSnapshot(prev => (prev ? { ...prev, title: msg.title } : prev));
          for (const listener of titleListenersRef.current) {
            listener({ kind: 'resync', nextTitle: msg.title });
          }
          recomputeSyncStatus();
          break;
        }
        case 'cursor_update': {
          setCursors(prev => ({ ...prev, [msg.participantId]: msg.index }));
          break;
        }
        case 'presence_update': {
          setPresence(msg.presence);
          setCursors(msg.cursors);
          break;
        }
        case 'room_archived': {
          const snap = msg.snapshot;
          const wasHost = selfRef.current?.isHost;
          const authorSet = new Set<string>();
          for (let i = 0; i < snap.charAuthors.length; i++) {
            const aid = snap.charAuthors[i];
            const ch = snap.poemChars[i];
            if (aid && ch && ch !== PLACEHOLDER) authorSet.add(aid);
          }
          const sentenceLen = snap.ruleName.startsWith('五') ? 5 : 7;
          const couplets = Math.max(2, Math.floor(snap.charCount / (sentenceLen * 2)));
          saveArchivedSnapshotLocally(snap);
          resetCollabRuntime();
          clearRoomUrlParam();
          void refreshHostedRooms();
          if (wasHost) {
            track('collab_archive', {
              rule: snap.ruleName,
              authors: bucketAuthors(authorSet.size),
              couplets: bucketCouplets(couplets),
            });
          } else {
            track('collab_archive_save', { via: 'online' });
          }
          showToast(
            wasHost ? '已归档并保存' : '已归档，作品已另存到本地',
            3500,
          );
          break;
        }
        default:
          break;
      }
    },
    [clearRoomUrlParam, recomputeSyncStatus, refreshHostedRooms, resetCollabRuntime, saveArchivedSnapshotLocally, showToast, trackLockBlocked],
  );

  const connectToRoom = useCallback(
    (rid: string, overrideGuestName?: string) => {
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
      const apiKey = getStoredApiKey();
      const guestId = getOrCreateGuestId();
      const guestName = (overrideGuestName ?? getStoredGuestName()).trim();
      if (overrideGuestName) saveGuestName(overrideGuestName);

      setRoomId(rid);
      setStatus('connecting');
      setLocalInspirations(loadLocalInspirations(rid));
      setLocalImmersive(false);
      setRoomUrlParam(rid);

      const client = new CollabWsClient(
        rid,
        { apiKey, guestId, guestName },
        {
          onOpen: () => {
            setStatus('connecting');
          },
          onMessage: handleServerMessage,
          onReconnecting: () => {
            setStatus('reconnecting');
          },
          onDisconnected: (permanent, reason) => {
            setStatus('disconnected');
            if (!permanent && reason) {
              showToast(`连接断开：${reason}`);
            }
          },
        },
      );
      wsRef.current = client;
      client.connect();
    },
    [handleServerMessage, setRoomUrlParam, showToast],
  );

  const joinLianjuRoom = useCallback(
    async (rid: string, overrideGuestName?: string, via?: CollabJoinVia) => {
      const cleanId = rid.trim();
      if (!cleanId) return;
      if (via) {
        joinViaRef.current = { roomId: cleanId, via };
      } else if (!joinViaRef.current || joinViaRef.current.roomId !== cleanId) {
        joinViaRef.current = { roomId: cleanId, via: 'url' };
      }
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        track('collab_join_fail', { reason: 'offline' });
        setJoinModal({ kind: 'error', roomId: cleanId, message: '联句需要网络连接，请检查网络后重试' });
        return;
      }

      try {
        const meta = await apiGetRoomMeta(cleanId);
        if (meta.status === 'archived' && meta.snapshot) {
          setJoinModal({
            kind: 'archived_readonly',
            roomId: cleanId,
            archivedAt: meta.archived_at,
            snapshot: meta.snapshot,
          });
          return;
        }
      } catch (err) {
        const status = (err as Error & { status?: number })?.status;
        track('collab_join_fail', { reason: status === 404 ? 'not_found' : 'error' });
        setJoinModal({
          kind: 'error',
          roomId: cleanId,
          message: err instanceof Error ? err.message : '无法加载共享画板',
        });
        clearRoomUrlParam();
        return;
      }

      const apiKey = getStoredApiKey();
      const guestName = (overrideGuestName ?? getStoredGuestName()).trim();
      if (!apiKey && !guestName) {
        setJoinModal({ kind: 'guest_name', roomId: cleanId });
        return;
      }
      connectToRoom(cleanId, overrideGuestName);
    },
    [clearRoomUrlParam, connectToRoom],
  );

  const createLianjuRoom = useCallback(
    async (ruleName: '五排' | '七排'): Promise<string> => {
      const apiKey = getStoredApiKey();
      if (!apiKey) {
        throw new Error('缺少南洋吟游 API Key');
      }
      const res = await apiCreateRoom(ruleName, apiKey);
      track('collab_create', { rule: ruleName });
      joinViaRef.current = { roomId: res.room_id, via: 'create' };
      connectToRoom(res.room_id);
      void refreshHostedRooms();
      setShareLinkHint(true);
      if (shareHintTimerRef.current) clearTimeout(shareHintTimerRef.current);
      shareHintTimerRef.current = setTimeout(() => {
        setShareLinkHint(false);
        shareHintTimerRef.current = null;
      }, 7000);
      return res.room_id;
    },
    [connectToRoom, refreshHostedRooms],
  );

  const leaveLianjuRoom = useCallback(() => {
    const wasHost = selfRef.current?.isHost;
    resetCollabRuntime();
    clearRoomUrlParam();
    void refreshHostedRooms();
    if (wasHost) {
      showToast('已退出（共享画板仍开放）', 3000);
    }
  }, [clearRoomUrlParam, refreshHostedRooms, resetCollabRuntime, showToast]);

  const reconnect = useCallback(() => {
    if (!roomIdRef.current) return;
    connectToRoom(roomIdRef.current);
  }, [connectToRoom]);

  const notifySettingsClosed = useCallback(() => {
    void refreshHostedRooms();
    const pending = pendingJoinAfterSettingsRef.current;
    if (!pending) return;
    pendingJoinAfterSettingsRef.current = null;
    if (getStoredApiKey()) {
      void joinLianjuRoom(pending.roomId);
    } else {
      setJoinModal({ kind: 'guest_name', roomId: pending.roomId });
    }
  }, [joinLianjuRoom, refreshHostedRooms]);

  const sendOp = useCallback(
    (op: CollabOpPayload) => {
      if (!wsRef.current?.isOpen() || status === 'disconnected' || status === 'reconnecting' || status === 'connecting') {
        showToast('当前未连接，请稍候重试');
        return;
      }
      // 粘贴空内容过滤，避免无意义发包
      if (op.kind === 'paste_chars') {
        let slotCount = 0;
        for (const ch of op.text) {
          if (CJK_RE.test(ch) || ch === PLACEHOLDER) slotCount++;
        }
        if (slotCount === 0) return;
      }
      // 前端快速拦截明显被他人锁定的单格操作（后端仍做权威仲裁）
      if (
        (op.kind === 'set_char' ||
          op.kind === 'add_candidate' ||
          op.kind === 'remove_candidate' ||
          op.kind === 'replace_candidate' ||
          op.kind === 'set_punct' ||
          op.kind === 'toggle_aux') &&
        selfRef.current
      ) {
        const now = getServerNow();
        const blocker = findBlockingScopeAt(scopesRef.current, op.index, selfRef.current.id, now);
        if (blocker) {
          const ownerName =
            serverSnapshotRef.current?.authorProfiles[blocker.ownerId ?? '']?.name ?? '其他诗友';
          const rem = blocker.expiresAt ? Math.max(1, Math.ceil((blocker.expiresAt - now) / 1000)) : 0;
          trackLockBlocked('edit');
          showToast(rem ? `${ownerName}正在编辑此段（剩余 ${rem}s）` : `${ownerName}正在编辑此段`);
          return;
        }
      }

      const clientOpId = crypto.randomUUID();
      const sent = wsRef.current.send({
        type: 'op',
        clientOpId,
        op,
      });
      if (!sent) {
        showToast('当前未连接，请稍候重试');
        return;
      }

      pendingOpsRef.current.set(clientOpId, op);
      if (op.kind === 'set_char' && serverSnapshotRef.current) {
        setSnapshot(
          buildDisplaySnapshot(
            serverSnapshotRef.current,
            pendingOpsRef.current,
            liveTitleRef.current,
            selfRef.current,
          ),
        );
      }
      setStatus('syncing');
    },
    [getServerNow, showToast, status, trackLockBlocked],
  );

  const sendCursor = useCallback((index: number | null) => {
    if (lastCursorSentRef.current === index) return;
    lastCursorSentRef.current = index;
    if (cursorTimerRef.current) return;
    cursorTimerRef.current = setTimeout(() => {
      cursorTimerRef.current = null;
      if (wsRef.current?.isOpen()) {
        wsRef.current.send({ type: 'cursor_move', index: lastCursorSentRef.current });
      }
    }, 100);
  }, []);

  const submitTitleOp = useCallback(
    (op: TextOp, nextTitle: string) => {
      if (isNoop(op)) return;
      if (!wsRef.current?.isOpen()) {
        showToast('当前未连接，请稍候重试');
        return;
      }
      liveTitleRef.current = nextTitle;
      setSnapshot(prev => (prev ? { ...prev, title: nextTitle } : prev));
      const toSend = titleOtRef.current.applyClient(op);
      if (toSend) {
        setStatus('syncing');
        wsRef.current.send({
          type: 'title_op',
          clientOpId: crypto.randomUUID(),
          baseRev: toSend.baseRev,
          ops: toSend.ops,
        });
      }
    },
    [showToast],
  );

  const editTitleLocal = useCallback(
    (newTitle: string) => {
      // 按 Unicode 码点截断至 200，避免 UTF-16 slice 劈开生僻字代理对
      const clamped = toCodePoints(newTitle).slice(0, 200).join('');
      const prevTitle = liveTitleRef.current;
      if (clamped === prevTitle) return;
      const op = diffToOp(prevTitle, clamped);
      submitTitleOp(op, clamped);
    },
    [submitTitleOp],
  );

  const commitTitleComposition = useCallback(
    (
      preComposeTitle: string,
      committedValue: string,
      queuedRemoteOps: TextOp[],
      hadResync: boolean,
    ): string => {
      const currentLive = liveTitleRef.current;
      // 取消输入法组合（内容未变）：直接回显最新远端标题，不抹除他人修改
      if (committedValue === preComposeTitle) {
        return currentLive;
      }
      if (hadResync) {
        const clamped = toCodePoints(committedValue).slice(0, 200).join('');
        editTitleLocal(clamped);
        return liveTitleRef.current;
      }
      // 将本地相对组合前基准的纯增量，与组合期间收到的远端 Op 依次转换后安全合入
      let localOp = diffToOp(preComposeTitle, committedValue);
      if (isNoop(localOp)) return currentLive;
      try {
        for (const rOp of queuedRemoteOps) {
          [, localOp] = transformOp(rOp, localOp);
        }
        const merged = applyOp(currentLive, localOp);
        const clamped = toCodePoints(merged).slice(0, 200).join('');
        const finalOp = clamped === merged ? localOp : diffToOp(currentLive, clamped);
        submitTitleOp(finalOp, clamped);
        return liveTitleRef.current;
      } catch {
        const clamped = toCodePoints(committedValue).slice(0, 200).join('');
        editTitleLocal(clamped);
        return liveTitleRef.current;
      }
    },
    [editTitleLocal, submitTitleOp],
  );

  const subscribeRemoteTitleOp = useCallback((listener: RemoteTitleListener) => {
    titleListenersRef.current.add(listener);
    return () => {
      titleListenersRef.current.delete(listener);
    };
  }, []);

  const archiveLianjuRoom = useCallback(() => {
    if (!selfRef.current?.isHost) return;
    sendOp({ kind: 'archive' });
  }, [sendOp]);

  // URL 启动参数检测：/?room=xxx
  const urlCheckedRef = useRef(false);
  useEffect(() => {
    if (urlCheckedRef.current) return;
    urlCheckedRef.current = true;
    const params = new URLSearchParams(window.location.search);
    const rid = params.get('room');
    if (rid) {
      outerBoard.dispatch({ type: 'SHOW_GENRE_SELECTOR', show: false });
      void joinLianjuRoom(rid, undefined, 'url');
    }
  }, [joinLianjuRoom, outerBoard]);

  // 启动静默检查 30 天内曾参与但已归档、尚未领存的联句房间
  const archiveCheckedRef = useRef(false);
  useEffect(() => {
    if (archiveCheckedRef.current) return;
    archiveCheckedRef.current = true;
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;
    const joined = loadJoinedRooms().filter(r => !r.claimed);
    if (joined.length === 0) return;
    const urlRoom = new URLSearchParams(window.location.search).get('room');
    const ids = joined.map(r => r.roomId).filter(id => id !== urlRoom);
    if (ids.length === 0) return;
    apiCheckArchivedRooms(ids)
      .then(list => {
        if (list.length > 0) setArchivedNotices(list);
      })
      .catch(() => {});
  }, []);

  // 启动时预拉取当前房主创建的活跃共享画板列表（供画板切换下拉展示）
  useEffect(() => {
    void refreshHostedRooms();
  }, [refreshHostedRooms]);

  // 组件卸载清理 WS 与所有定时器
  useEffect(() => {
    return () => {
      wsRef.current?.close();
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      if (shareHintTimerRef.current) clearTimeout(shareHintTimerRef.current);
      if (cursorTimerRef.current) clearTimeout(cursorTimerRef.current);
    };
  }, []);

  const claimArchivedNotice = useCallback(
    (rid: string) => {
      const rec = archivedNotices.find(n => n.room_id === rid);
      if (!rec) return;
      saveArchivedSnapshotLocally(rec.snapshot);
      track('collab_archive_save', { via: 'offline_claim' });
      showToast(`已将归档联句「${rec.title}」保存到本地画板`);
    },
    [archivedNotices, saveArchivedSnapshotLocally, showToast],
  );

  const dismissArchivedNotice = useCallback((rid: string) => {
    markRoomClaimed(rid);
    setArchivedNotices(prev => prev.filter(n => n.room_id !== rid));
  }, []);

  const isCollab = !!roomId && !!snapshot;

  const projectedBoard = useMemo(() => {
    if (!isCollab || !snapshot) return null;
    return snapshotToBoard(snapshot, {
      id: `collab:${snapshot.roomId}`,
      inspirations: localInspirations,
      immersive: localImmersive,
    });
  }, [isCollab, snapshot, localInspirations, localImmersive]);

  // 代理 BoardContext.dispatch：联句态下将共享写操作转为 WS Op，个人态保持本地
  const proxyDispatch = useCallback(
    (action: Action) => {
      if (!isCollab) {
        outerBoard.dispatch(action);
        return;
      }
      switch (action.type) {
        case 'UPDATE_CHAR':
          sendOp({ kind: 'set_char', index: action.index, char: action.char });
          return;
        case 'PASTE_CHARS':
          sendOp({
            kind: 'paste_chars',
            startIndex: action.startIndex,
            text: action.text,
            autoExpand: action.autoExpand,
            skipPunct: action.skipPunct,
          });
          return;
        case 'ADD_COUPLET':
          sendOp({ kind: 'add_couplet' });
          return;
        case 'REMOVE_COUPLET':
          sendOp({ kind: 'remove_couplet' });
          return;
        case 'ADD_CANDIDATE':
          sendOp({ kind: 'add_candidate', index: action.index, char: action.char });
          return;
        case 'REMOVE_CANDIDATE':
          sendOp({ kind: 'remove_candidate', index: action.index, char: action.char });
          return;
        case 'REPLACE_WITH_CANDIDATE':
          sendOp({ kind: 'replace_candidate', index: action.index, char: action.char });
          return;
        case 'SET_PUNCT_OVERRIDE':
          sendOp({ kind: 'set_punct', index: action.index, punct: action.punct });
          return;
        case 'TOGGLE_AUX_MARK':
          sendOp({ kind: 'toggle_aux', index: action.index, mark: action.mark });
          return;
        case 'UPDATE_TITLE':
          editTitleLocal(action.title);
          return;
        case 'UPDATE_METADATA': {
          if (action.metadata.rhymeBook !== undefined) {
            sendOp({ kind: 'set_rhyme_book', book: action.metadata.rhymeBook });
          }
          if (action.metadata.preface !== undefined) {
            sendOp({ kind: 'update_meta', field: 'preface', value: action.metadata.preface });
          }
          if (action.metadata.footnote !== undefined) {
            sendOp({ kind: 'update_meta', field: 'footnote', value: action.metadata.footnote });
          }
          // author 与 date 在联句模式禁止手动修改
          return;
        }
        // 灵感板：by 人，按 roomId 独立本地持久化
        case 'ADD_INSPIRATION': {
          const rid = roomIdRef.current;
          if (!rid) return;
          const next = [...localInspirationsRef.current, action.card];
          setLocalInspirations(next);
          saveLocalInspirations(rid, next);
          return;
        }
        case 'DELETE_INSPIRATION': {
          const rid = roomIdRef.current;
          if (!rid) return;
          const next = localInspirationsRef.current.filter(c => c.id !== action.cardId);
          setLocalInspirations(next);
          saveLocalInspirations(rid, next);
          return;
        }
        case 'UPDATE_INSPIRATION': {
          const rid = roomIdRef.current;
          if (!rid) return;
          const next = localInspirationsRef.current.map(c =>
            c.id === action.cardId ? { ...c, content: action.content } : c,
          );
          setLocalInspirations(next);
          saveLocalInspirations(rid, next);
          return;
        }
        case 'TOGGLE_IMMERSIVE':
          setLocalImmersive(v => !v);
          return;
        // 联句禁用项：静默拦截
        case 'UNDO':
        case 'REDO':
        case 'ADD_SECTION':
        case 'DELETE_SECTION':
        case 'MOVE_SECTION':
        case 'FILL_BOARD_DATE':
        case 'IMPORT_MARKDOWN':
        case 'UPDATE_SECTION_TITLE':
        case 'UPDATE_SECTION_META':
        case 'SET_ACTIVE_SECTION':
        case 'SET_VALIDATION':
          return;
        // 个人态 UI 联动（字典 / 韵部 / 插入函数 / 弹窗等）直接透传给外层
        default:
          outerBoard.dispatch(action);
      }
    },
    [editTitleLocal, isCollab, outerBoard, sendOp],
  );

  const bridgedBoardValue = useMemo(() => {
    if (!isCollab || !projectedBoard || !snapshot) return outerBoard;
    const bridgedState: AppState = {
      ...outerBoard.state,
      boards: [...outerBoard.state.boards, projectedBoard],
      activeBoardId: projectedBoard.id,
      activeSectionIndex: 0,
      validations: [snapshot.validation],
      showGenreSelector: false,
    };
    return {
      state: bridgedState,
      dispatch: proxyDispatch,
      canUndo: false,
      canRedo: false,
    };
  }, [isCollab, outerBoard, projectedBoard, proxyDispatch, snapshot]);

  const collabValue = useMemo<CollabContextValue>(
    () => ({
      isCollab,
      roomId,
      status,
      lastSyncAt,
      snapshot,
      self,
      isHost: !!self?.isHost,
      scopes,
      presence,
      cursors,
      getServerNow,
      toast,
      showToast,
      shareLinkHint,
      dismissShareLinkHint,
      joinModal,
      closeJoinModal: () => {
        setJoinModal(null);
        clearRoomUrlParam();
      },
      archivedNotices,
      claimArchivedNotice,
      dismissArchivedNotice,
      hostedRooms,
      refreshHostedRooms,
      settingsRequest,
      requestOpenApiKeySettings,
      openApiKeySettingsFromJoin,
      notifySettingsClosed,
      createLianjuRoom,
      joinLianjuRoom,
      leaveLianjuRoom,
      reconnect,
      sendOp,
      sendCursor,
      editTitleLocal,
      commitTitleComposition,
      subscribeRemoteTitleOp,
      archiveLianjuRoom,
      saveArchivedSnapshotLocally,
    }),
    [
      archiveLianjuRoom,
      archivedNotices,
      claimArchivedNotice,
      clearRoomUrlParam,
      commitTitleComposition,
      createLianjuRoom,
      cursors,
      dismissArchivedNotice,
      editTitleLocal,
      getServerNow,
      hostedRooms,
      isCollab,
      joinLianjuRoom,
      joinModal,
      lastSyncAt,
      leaveLianjuRoom,
      presence,
      reconnect,
      refreshHostedRooms,
      requestOpenApiKeySettings,
      openApiKeySettingsFromJoin,
      notifySettingsClosed,
      roomId,
      saveArchivedSnapshotLocally,
      scopes,
      self,
      sendCursor,
      sendOp,
      settingsRequest,
      showToast,
      shareLinkHint,
      dismissShareLinkHint,
      snapshot,
      status,
      subscribeRemoteTitleOp,
      toast,
    ],
  );

  return (
    <CollabCtx.Provider value={collabValue}>
      <BoardCtx.Provider value={bridgedBoardValue}>{children}</BoardCtx.Provider>
    </CollabCtx.Provider>
  );
}

export function useCollab(): CollabContextValue {
  const ctx = useContext(CollabCtx);
  if (!ctx) throw new Error('useCollab must be inside CollabProvider');
  return ctx;
}
