"""联句房间内存运行时、Op 仲裁、标题 OT 同步与定时校验/落盘。"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
import re
import secrets
import time
from typing import Any, Awaitable, Callable

from .checker_client import CheckerClient
from .nyyy_auth import AuthorProfile
from .scopes import (
    EditableScope,
    LOCK_TTL_MS,
    PAILV_DEFAULT_COUPLETS,
    PAILV_MAX_COUPLETS,
    PAILV_MIN_COUPLETS,
    PLACEHOLDER,
    acquire_or_refresh_lianju_lock,
    check_and_shrink_scopes_on_remove_couplet,
    expand_scopes_on_add_couplet,
    prune_expired_scopes,
    sentence_len_for_rule,
)
from .storage import CollabStorage, ROOM_TTL_MS, StoredRoom
from .text_ot import TextOp, apply_op, normalize_op, transform_op

_UTC8 = timezone(timedelta(hours=8))
_CJK_RE = re.compile(r"^[\u4e00-\u9fff\u3400-\u4dbf]$")
_STANDARD_PUNCTS = {"，", "。", "、", "；", "：", "？", "！"}
_AUX_MARKS = {"「", "」", "《", "》", "“", "”", "‘", "’"}
_VALID_RHYME_BOOKS = {
    "Pingshuiyun",
    "Cilinzhengyun",
    "Zhonghua_Tongyun",
    "ShangguyunShijing",
    "ShangguyunChuci",
}

MAX_TITLE_LEN = 200
MAX_META_LEN = 2000
MAX_TITLE_LOG = 200
SAVE_DEBOUNCE_SECONDS = 1.5
VALIDATE_DEBOUNCE_SECONDS = 0.25


def now_ms() -> int:
    return int(time.time() * 1000)


def utc8_date_str(ts_ms: int) -> str:
    dt = datetime.fromtimestamp(ts_ms / 1000.0, tz=_UTC8)
    return dt.strftime("%Y-%m-%d")


SendFn = Callable[[dict[str, Any]], Awaitable[None]]


@dataclass
class ClientConn:
    conn_id: str
    profile: AuthorProfile
    is_host: bool
    send: SendFn


@dataclass
class ActiveRoom:
    room_id: str
    status: str
    rule_name: str
    host_participant_id: str
    created_date: str
    rev: int
    title_rev: int
    snapshot: dict[str, Any]
    created_at: int
    updated_at: int
    archived_at: int | None
    expires_at: int
    scopes: list[EditableScope] = field(default_factory=list)
    title_op_log: list[tuple[int, TextOp]] = field(default_factory=list)
    connections: dict[str, ClientConn] = field(default_factory=dict)
    cursors: dict[str, int | None] = field(default_factory=dict)
    save_task: asyncio.Task[None] | None = None
    validate_task: asyncio.Task[None] | None = None
    scope_timer_task: asyncio.Task[None] | None = None
    dirty: bool = False

    @property
    def sentence_len(self) -> int:
        return sentence_len_for_rule(self.rule_name)

    def to_stored(self) -> StoredRoom:
        return StoredRoom(
            room_id=self.room_id,
            status=self.status,
            rule_name=self.rule_name,
            host_participant_id=self.host_participant_id,
            created_date=self.created_date,
            rev=self.rev,
            title_rev=self.title_rev,
            snapshot=self.snapshot,
            created_at=self.created_at,
            updated_at=self.updated_at,
            archived_at=self.archived_at,
            expires_at=self.expires_at,
        )

    def presence_list(self) -> list[dict[str, Any]]:
        seen: dict[str, dict[str, Any]] = {}
        for conn in self.connections.values():
            pid = conn.profile.id
            if pid not in seen:
                d = conn.profile.to_dict()
                d["isHost"] = conn.is_host
                seen[pid] = d
        return list(seen.values())

    def scopes_list(self) -> list[dict[str, Any]]:
        return [s.to_dict() for s in self.scopes]

    def has_participant(self, participant_id: str) -> bool:
        return any(c.profile.id == participant_id for c in self.connections.values())


class RoomManager:
    def __init__(
        self,
        storage: CollabStorage,
        checker: CheckerClient,
        *,
        clock_fn: Callable[[], int] = now_ms,
        save_debounce_sec: float = SAVE_DEBOUNCE_SECONDS,
        validate_debounce_sec: float = VALIDATE_DEBOUNCE_SECONDS,
        lock_ttl_ms: int = LOCK_TTL_MS,
    ):
        self.storage = storage
        self.checker = checker
        self.clock_fn = clock_fn
        self.save_debounce_sec = save_debounce_sec
        self.validate_debounce_sec = validate_debounce_sec
        self.lock_ttl_ms = lock_ttl_ms
        self.rooms: dict[str, ActiveRoom] = {}

    def _new_room_id(self) -> str:
        for _ in range(10):
            rid = secrets.token_urlsafe(8).replace("-", "").replace("_", "")[:10]
            if len(rid) < 8:
                continue
            if rid not in self.rooms and self.storage.get_room(rid) is None:
                return rid
        return secrets.token_hex(6)

    async def create_room(self, rule_name: str, host: AuthorProfile) -> ActiveRoom:
        sentence_len = sentence_len_for_rule(rule_name)
        ts = self.clock_fn()
        created_date = utc8_date_str(ts)
        char_count = sentence_len * 2 * PAILV_DEFAULT_COUPLETS
        room_id = self._new_room_id()

        snapshot: dict[str, Any] = {
            "roomId": room_id,
            "status": "active",
            "hostParticipantId": host.id,
            "createdDate": created_date,
            "title": f"{rule_name}联句",
            "ruleName": rule_name,
            "rhymeBookName": "Pingshuiyun",
            "charCount": char_count,
            "poemChars": [PLACEHOLDER] * char_count,
            "charAuthors": [None] * char_count,
            "authorProfiles": {host.id: host.to_dict()},
            "candidatesMap": {},
            "punctOverrides": {},
            "auxMarks": {},
            "metadata": {
                "date": created_date,
                "dateFormat": "Gregorian",
            },
            "validation": None,
        }

        room = ActiveRoom(
            room_id=room_id,
            status="active",
            rule_name=rule_name,
            host_participant_id=host.id,
            created_date=created_date,
            rev=0,
            title_rev=0,
            snapshot=snapshot,
            created_at=ts,
            updated_at=ts,
            archived_at=None,
            expires_at=ts + ROOM_TTL_MS,
        )
        self.storage.create_room(room.to_stored())
        self.rooms[room_id] = room
        self._schedule_validation(room)
        return room

    def get_room_meta(self, room_id: str) -> dict[str, Any] | None:
        ts = self.clock_fn()
        active = self.rooms.get(room_id)
        if active is not None:
            if active.expires_at <= ts:
                return None
            out: dict[str, Any] = {
                "room_id": active.room_id,
                "status": active.status,
                "rule_name": active.rule_name,
                "title": active.snapshot.get("title", ""),
                "created_date": active.created_date,
                "online_count": len(active.presence_list()),
                "archived_at": active.archived_at,
            }
            if active.status == "archived":
                out["snapshot"] = active.snapshot
            return out

        stored = self.storage.get_room(room_id, now_ms=ts)
        if stored is None:
            return None
        out = {
            "room_id": stored.room_id,
            "status": stored.status,
            "rule_name": stored.rule_name,
            "title": stored.snapshot.get("title", ""),
            "created_date": stored.created_date,
            "online_count": 0,
            "archived_at": stored.archived_at,
        }
        if stored.status == "archived":
            out["snapshot"] = stored.snapshot
        return out

    def list_hosted_active_rooms(self, host_participant_id: str) -> list[dict[str, Any]]:
        """列出某房主名下所有未归档、未过期的活跃共享画板，按创建时间倒序排列。"""
        ts = self.clock_fn()
        stored_list = self.storage.list_active_rooms_by_host(host_participant_id, ts)
        items: list[dict[str, Any]] = []
        for s in stored_list:
            hot = self.rooms.get(s.room_id)
            if hot is not None:
                if hot.status != "active" or hot.expires_at <= ts:
                    continue
                items.append(
                    {
                        "room_id": hot.room_id,
                        "title": hot.snapshot.get("title", ""),
                        "rule_name": hot.rule_name,
                        "created_date": hot.created_date,
                        "created_at": hot.created_at,
                        "updated_at": hot.updated_at,
                        "online_count": len(hot.presence_list()),
                    }
                )
            else:
                items.append(
                    {
                        "room_id": s.room_id,
                        "title": s.snapshot.get("title", ""),
                        "rule_name": s.rule_name,
                        "created_date": s.created_date,
                        "created_at": s.created_at,
                        "updated_at": s.updated_at,
                        "online_count": 0,
                    }
                )
        items.sort(key=lambda x: x["created_at"], reverse=True)
        return items

    def load_or_get_room(self, room_id: str) -> ActiveRoom | None:
        ts = self.clock_fn()
        room = self.rooms.get(room_id)
        if room is not None:
            if room.expires_at <= ts:
                return None
            return room

        stored = self.storage.get_room(room_id, now_ms=ts)
        if stored is None:
            return None
        room = ActiveRoom(
            room_id=stored.room_id,
            status=stored.status,
            rule_name=stored.rule_name,
            host_participant_id=stored.host_participant_id,
            created_date=stored.created_date,
            rev=stored.rev,
            title_rev=stored.title_rev,
            snapshot=stored.snapshot,
            created_at=stored.created_at,
            updated_at=stored.updated_at,
            archived_at=stored.archived_at,
            expires_at=stored.expires_at,
        )
        if room.status == "active":
            self.rooms[room_id] = room
        return room

    async def join_room(self, room: ActiveRoom, profile: AuthorProfile, send: SendFn) -> ClientConn:
        ts = self.clock_fn()
        room.scopes, _ = prune_expired_scopes(room.scopes, ts)
        conn_id = secrets.token_hex(8)
        is_host = profile.id == room.host_participant_id
        conn = ClientConn(conn_id=conn_id, profile=profile, is_host=is_host, send=send)
        room.connections[conn_id] = conn
        room.snapshot.setdefault("authorProfiles", {})[profile.id] = profile.to_dict()

        if room.snapshot.get("validation") is None and room.status == "active":
            self._schedule_validation(room)

        await self._broadcast(
            room,
            {
                "type": "presence_update",
                "presence": room.presence_list(),
                "cursors": room.cursors,
            },
            exclude_conn_id=conn_id,
        )
        return conn

    async def leave_room(self, room: ActiveRoom, conn_id: str) -> None:
        conn = room.connections.pop(conn_id, None)
        if conn is None:
            return
        pid = conn.profile.id
        if not room.has_participant(pid):
            room.cursors.pop(pid, None)
        if room.connections:
            await self._broadcast(
                room,
                {
                    "type": "presence_update",
                    "presence": room.presence_list(),
                    "cursors": room.cursors,
                },
            )
        else:
            self.flush_room(room)

    async def handle_cursor_move(self, room: ActiveRoom, conn: ClientConn, index: int | None) -> None:
        if index is not None:
            if not isinstance(index, int) or index < 0 or index >= room.snapshot["charCount"]:
                index = None
        room.cursors[conn.profile.id] = index
        await self._broadcast(
            room,
            {
                "type": "cursor_update",
                "participantId": conn.profile.id,
                "index": index,
            },
            exclude_conn_id=conn.conn_id,
        )

    async def handle_op(
        self,
        room: ActiveRoom,
        conn: ClientConn,
        op: dict[str, Any],
        client_op_id: str,
    ) -> None:
        ts = self.clock_fn()
        room.scopes, _ = prune_expired_scopes(room.scopes, ts)

        if room.status != "active":
            await self._send_reject(room, conn, client_op_id, "ARCHIVED", "该联句已归档，无法继续编辑", ts)
            return

        if not isinstance(op, dict) or not isinstance(op.get("kind"), str):
            await self._send_reject(room, conn, client_op_id, "INVALID", "无效操作格式", ts)
            return

        kind = op["kind"]
        actor = conn.profile
        snap = room.snapshot
        sentence_len = room.sentence_len
        need_validation = False
        flush_now = False

        try:
            if kind == "set_char":
                idx = op.get("index")
                ch = op.get("char")
                if not isinstance(idx, int) or idx < 0 or idx >= snap["charCount"]:
                    raise ValueError("字格下标越界")
                if not isinstance(ch, str) or (ch != PLACEHOLDER and not _CJK_RE.match(ch)):
                    raise ValueError("仅支持填入单个汉字或占位符")

                next_scopes, conflict = acquire_or_refresh_lianju_lock(
                    room.scopes, idx, idx, idx, actor.id, sentence_len, snap["charCount"], ts, self.lock_ttl_ms
                )
                if next_scopes is None:
                    await self._send_locked(room, conn, client_op_id, conflict, ts)
                    return

                room.scopes = next_scopes
                snap["poemChars"][idx] = ch
                snap["charAuthors"][idx] = None if ch == PLACEHOLDER else actor.id
                snap["authorProfiles"][actor.id] = actor.to_dict()
                need_validation = True

            elif kind == "paste_chars":
                start_idx = op.get("startIndex")
                text = op.get("text")
                auto_expand = bool(op.get("autoExpand", True))
                skip_punct = bool(op.get("skipPunct", False))
                if not isinstance(start_idx, int) or start_idx < 0 or start_idx >= snap["charCount"]:
                    raise ValueError("粘贴起始位置越界")
                if not isinstance(text, str) or len(text) > 4000:
                    raise ValueError("粘贴内容过长或无效")

                slot_count = sum(1 for c in text if _CJK_RE.match(c) or c == PLACEHOLDER)
                if slot_count == 0:
                    await self._send_reject(room, conn, client_op_id, "INVALID", "粘贴内容不含有效汉字", ts)
                    return

                old_count = snap["charCount"]
                target_count = old_count
                couplet_len = sentence_len * 2
                if auto_expand and start_idx + slot_count > old_count:
                    needed_couplets = min(PAILV_MAX_COUPLETS, (start_idx + slot_count + couplet_len - 1) // couplet_len)
                    target_count = max(old_count, needed_couplets * couplet_len)

                effective_end = min(target_count, start_idx + slot_count) - 1
                # 先在原范围内做冲突校验
                check_end = min(old_count - 1, effective_end)
                if check_end >= start_idx:
                    from .scopes import find_conflict_scope

                    conflict = find_conflict_scope(room.scopes, start_idx, check_end, actor.id, ts)
                    if conflict is not None:
                        await self._send_locked(room, conn, client_op_id, conflict, ts)
                        return

                # 若需要扩联，先扩联并按联句规则合段
                if target_count > old_count:
                    added = target_count - old_count
                    snap["poemChars"].extend([PLACEHOLDER] * added)
                    snap["charAuthors"].extend([None] * added)
                    snap["charCount"] = target_count
                    room.scopes = expand_scopes_on_add_couplet(
                        room.scopes, old_count, sentence_len, ts, self.lock_ttl_ms
                    )
                    flush_now = True

                # 写入正文与标点
                cur = start_idx
                last_char_idx = -1
                last_touched = start_idx
                punct_overrides = snap.setdefault("punctOverrides", {})
                for c in text:
                    if _CJK_RE.match(c):
                        if cur < snap["charCount"]:
                            snap["poemChars"][cur] = c
                            snap["charAuthors"][cur] = actor.id
                            last_char_idx = cur
                            last_touched = cur
                            cur += 1
                    elif c == PLACEHOLDER:
                        if cur < snap["charCount"]:
                            last_char_idx = -1
                            last_touched = cur
                            cur += 1
                    elif not skip_punct and c in _STANDARD_PUNCTS and last_char_idx >= 0:
                        punct_overrides[str(last_char_idx)] = c

                next_scopes, conflict = acquire_or_refresh_lianju_lock(
                    room.scopes,
                    start_idx,
                    effective_end,
                    last_touched,
                    actor.id,
                    sentence_len,
                    snap["charCount"],
                    ts,
                    self.lock_ttl_ms,
                )
                if next_scopes is not None:
                    room.scopes = next_scopes
                snap["authorProfiles"][actor.id] = actor.to_dict()
                need_validation = True

            elif kind == "add_couplet":
                couplet_len = sentence_len * 2
                cur_couplets = snap["charCount"] // couplet_len
                if cur_couplets >= PAILV_MAX_COUPLETS:
                    raise ValueError(f"最多支持 {PAILV_MAX_COUPLETS} 联")
                old_count = snap["charCount"]
                snap["poemChars"].extend([PLACEHOLDER] * couplet_len)
                snap["charAuthors"].extend([None] * couplet_len)
                snap["charCount"] = old_count + couplet_len
                room.scopes = expand_scopes_on_add_couplet(
                    room.scopes, old_count, sentence_len, ts, self.lock_ttl_ms
                )
                need_validation = True
                flush_now = True

            elif kind == "remove_couplet":
                couplet_len = sentence_len * 2
                cur_couplets = snap["charCount"] // couplet_len
                if cur_couplets <= PAILV_MIN_COUPLETS:
                    raise ValueError(f"最少保留 {PAILV_MIN_COUPLETS} 联")

                next_scopes, conflict = check_and_shrink_scopes_on_remove_couplet(
                    room.scopes,
                    snap["poemChars"],
                    sentence_len,
                    actor.id,
                    room.host_participant_id,
                    ts,
                )
                if next_scopes is None:
                    await self._send_locked(room, conn, client_op_id, conflict, ts, prefix="末联正在被锁定：")
                    return

                new_count = snap["charCount"] - couplet_len
                room.scopes = next_scopes
                snap["poemChars"] = snap["poemChars"][:new_count]
                snap["charAuthors"] = snap["charAuthors"][:new_count]
                snap["charCount"] = new_count
                # 清理被删除联上的候选字、自定义标点与辅助标点
                for map_key in ("candidatesMap", "punctOverrides", "auxMarks"):
                    mp = snap.get(map_key) or {}
                    snap[map_key] = {k: v for k, v in mp.items() if int(k) < new_count}
                # 校正越界光标
                for pid, cpos in list(room.cursors.items()):
                    if cpos is not None and cpos >= new_count:
                        room.cursors[pid] = new_count - 1
                need_validation = True
                flush_now = True

            elif kind == "add_candidate":
                idx = op.get("index")
                ch = op.get("char")
                if not isinstance(idx, int) or idx < 0 or idx >= snap["charCount"]:
                    raise ValueError("字格下标越界")
                if not isinstance(ch, str) or not _CJK_RE.match(ch):
                    raise ValueError("候选字必须是单个汉字")

                next_scopes, conflict = acquire_or_refresh_lianju_lock(
                    room.scopes, idx, idx, idx, actor.id, sentence_len, snap["charCount"], ts, self.lock_ttl_ms
                )
                if next_scopes is None:
                    await self._send_locked(room, conn, client_op_id, conflict, ts)
                    return

                room.scopes = next_scopes
                cm = snap.setdefault("candidatesMap", {})
                key = str(idx)
                existing = list(cm.get(key) or [])
                if len(existing) < 5 and ch not in existing:
                    existing.append(ch)
                    cm[key] = existing

            elif kind == "remove_candidate":
                idx = op.get("index")
                ch = op.get("char")
                if not isinstance(idx, int) or idx < 0 or idx >= snap["charCount"]:
                    raise ValueError("字格下标越界")
                if not isinstance(ch, str):
                    raise ValueError("候选字无效")

                next_scopes, conflict = acquire_or_refresh_lianju_lock(
                    room.scopes, idx, idx, idx, actor.id, sentence_len, snap["charCount"], ts, self.lock_ttl_ms
                )
                if next_scopes is None:
                    await self._send_locked(room, conn, client_op_id, conflict, ts)
                    return

                room.scopes = next_scopes
                cm = snap.setdefault("candidatesMap", {})
                key = str(idx)
                existing = [c for c in (cm.get(key) or []) if c != ch]
                if existing:
                    cm[key] = existing
                else:
                    cm.pop(key, None)

            elif kind == "replace_candidate":
                idx = op.get("index")
                ch = op.get("char")
                if not isinstance(idx, int) or idx < 0 or idx >= snap["charCount"]:
                    raise ValueError("字格下标越界")
                if not isinstance(ch, str) or not _CJK_RE.match(ch):
                    raise ValueError("候选字无效")

                next_scopes, conflict = acquire_or_refresh_lianju_lock(
                    room.scopes, idx, idx, idx, actor.id, sentence_len, snap["charCount"], ts, self.lock_ttl_ms
                )
                if next_scopes is None:
                    await self._send_locked(room, conn, client_op_id, conflict, ts)
                    return

                room.scopes = next_scopes
                old_ch = snap["poemChars"][idx]
                snap["poemChars"][idx] = ch
                snap["charAuthors"][idx] = actor.id
                snap["authorProfiles"][actor.id] = actor.to_dict()
                cm = snap.setdefault("candidatesMap", {})
                key = str(idx)
                existing = [c for c in (cm.get(key) or []) if c != ch]
                if old_ch and old_ch != PLACEHOLDER and old_ch not in existing:
                    existing.insert(0, old_ch)
                if existing:
                    cm[key] = existing[:5]
                else:
                    cm.pop(key, None)
                need_validation = True

            elif kind == "set_punct":
                idx = op.get("index")
                punct = op.get("punct")
                if not isinstance(idx, int) or idx < 0 or idx >= snap["charCount"]:
                    raise ValueError("标点位置越界")
                if punct is not None and punct != "" and punct not in _STANDARD_PUNCTS:
                    raise ValueError("不支持的标点符号")

                next_scopes, conflict = acquire_or_refresh_lianju_lock(
                    room.scopes, idx, idx, idx, actor.id, sentence_len, snap["charCount"], ts, self.lock_ttl_ms
                )
                if next_scopes is None:
                    await self._send_locked(room, conn, client_op_id, conflict, ts)
                    return

                room.scopes = next_scopes
                po = snap.setdefault("punctOverrides", {})
                key = str(idx)
                if punct is None:
                    po.pop(key, None)
                else:
                    po[key] = punct

            elif kind == "toggle_aux":
                idx = op.get("index")
                mark = op.get("mark")
                if not isinstance(idx, int) or idx < 0 or idx >= snap["charCount"]:
                    raise ValueError("辅助标点位置越界")
                if mark not in _AUX_MARKS:
                    raise ValueError("不支持的辅助标点")

                next_scopes, conflict = acquire_or_refresh_lianju_lock(
                    room.scopes, idx, idx, idx, actor.id, sentence_len, snap["charCount"], ts, self.lock_ttl_ms
                )
                if next_scopes is None:
                    await self._send_locked(room, conn, client_op_id, conflict, ts)
                    return

                room.scopes = next_scopes
                am = snap.setdefault("auxMarks", {})
                key = str(idx)
                marks = list(am.get(key) or [])
                if mark in marks:
                    marks.remove(mark)
                else:
                    marks.append(mark)
                if marks:
                    am[key] = marks
                else:
                    am.pop(key, None)

            elif kind == "update_meta":
                field_name = op.get("field")
                value = op.get("value", "")
                if field_name not in ("preface", "footnote"):
                    await self._send_reject(room, conn, client_op_id, "FORBIDDEN", "联句模式下仅序言与脚注可编辑", ts)
                    return
                if not isinstance(value, str) or len(value) > MAX_META_LEN:
                    raise ValueError("元数据内容过长")
                meta = snap.setdefault("metadata", {})
                if value:
                    meta[field_name] = value
                else:
                    meta.pop(field_name, None)

            elif kind == "set_rhyme_book":
                book = op.get("book")
                if book == "Shangguyun":
                    book = "ShangguyunShijing"
                if book not in _VALID_RHYME_BOOKS:
                    raise ValueError(f"不支持的韵书: {book}")
                snap["rhymeBookName"] = book
                op = {**op, "book": book}
                need_validation = True

            elif kind == "archive":
                if not conn.is_host:
                    await self._send_reject(room, conn, client_op_id, "FORBIDDEN", "仅房主可以归档联句", ts)
                    return
                await self._archive_room(room, ts)
                return

            else:
                raise ValueError(f"未知操作类型: {kind}")

        except ValueError as exc:
            await self._send_reject(room, conn, client_op_id, "INVALID", str(exc), ts)
            return

        room.rev += 1
        room.updated_at = ts
        room.expires_at = ts + ROOM_TTL_MS
        room.dirty = True

        self._reschedule_scope_timer(room)
        if flush_now:
            self.flush_room(room)
        else:
            self._schedule_save(room)
        if need_validation:
            self._schedule_validation(room)

        payload: dict[str, Any] = {
            "type": "op_applied",
            "rev": room.rev,
            "clientOpId": client_op_id,
            "actorId": actor.id,
            "actorProfile": actor.to_dict(),
            "op": op,
            "charCount": snap["charCount"],
            "scopes": room.scopes_list(),
            "serverNow": ts,
        }
        await self._broadcast(room, payload)

    async def handle_title_op(
        self,
        room: ActiveRoom,
        conn: ClientConn,
        base_rev: int,
        raw_ops: Any,
        client_op_id: str,
    ) -> None:
        ts = self.clock_fn()
        if room.status != "active":
            await self._send_reject(room, conn, client_op_id, "ARCHIVED", "该联句已归档，无法修改标题", ts)
            return

        try:
            op = normalize_op(raw_ops)
        except ValueError as exc:
            await self._send_reject(room, conn, client_op_id, "INVALID", f"标题操作无效: {exc}", ts)
            return

        if not isinstance(base_rev, int) or base_rev < 0 or base_rev > room.title_rev:
            await conn.send(
                {
                    "type": "title_resync",
                    "titleRev": room.title_rev,
                    "title": room.snapshot["title"],
                }
            )
            return

        oldest_rev = room.title_op_log[0][0] if room.title_op_log else room.title_rev + 1
        if base_rev < room.title_rev and base_rev < oldest_rev - 1:
            await conn.send(
                {
                    "type": "title_resync",
                    "titleRev": room.title_rev,
                    "title": room.snapshot["title"],
                }
            )
            return

        transformed = op
        try:
            for log_rev, log_op in room.title_op_log:
                if log_rev > base_rev:
                    _, transformed = transform_op(log_op, transformed)
            new_title = apply_op(room.snapshot["title"], transformed)
        except ValueError:
            await conn.send(
                {
                    "type": "title_resync",
                    "titleRev": room.title_rev,
                    "title": room.snapshot["title"],
                }
            )
            return

        if len(new_title) > MAX_TITLE_LEN:
            await conn.send(
                {
                    "type": "title_resync",
                    "titleRev": room.title_rev,
                    "title": room.snapshot["title"],
                }
            )
            return

        room.snapshot["title"] = new_title
        room.title_rev += 1
        room.title_op_log.append((room.title_rev, transformed))
        if len(room.title_op_log) > MAX_TITLE_LOG:
            room.title_op_log = room.title_op_log[-MAX_TITLE_LOG:]

        room.updated_at = ts
        room.expires_at = ts + ROOM_TTL_MS
        room.dirty = True
        self._schedule_save(room)

        await conn.send(
            {
                "type": "title_ack",
                "clientOpId": client_op_id,
                "titleRev": room.title_rev,
                "serverNow": ts,
            }
        )
        await self._broadcast(
            room,
            {
                "type": "title_remote_op",
                "titleRev": room.title_rev,
                "actorId": conn.profile.id,
                "ops": transformed,
                "serverNow": ts,
            },
            exclude_conn_id=conn.conn_id,
        )

    def _compute_archive_author_string(self, snapshot: dict[str, Any]) -> str:
        """按正文中首次出现顺序汇总实际落字作者，去重后以顿号拼接。"""
        poem_chars = snapshot.get("poemChars") or []
        char_authors = snapshot.get("charAuthors") or []
        profiles = snapshot.get("authorProfiles") or {}
        seen_ids: set[str] = set()
        names: list[str] = []
        for idx, pid in enumerate(char_authors):
            if not pid or pid in seen_ids:
                continue
            if idx >= len(poem_chars) or poem_chars[idx] == PLACEHOLDER:
                continue
            seen_ids.add(pid)
            prof = profiles.get(pid)
            name = str(prof.get("name", "")).strip() if isinstance(prof, dict) else ""
            if name:
                names.append(name)
        return "、".join(names)

    async def _archive_room(self, room: ActiveRoom, ts: int) -> None:
        snap = room.snapshot
        meta = snap.setdefault("metadata", {})
        meta["author"] = self._compute_archive_author_string(snap)
        meta["date"] = room.created_date
        meta["dateFormat"] = "Gregorian"

        # 仅保留仍在 charAuthors 中被引用的 authorProfiles，避免无关围观者冗余
        used_ids = {pid for pid in snap.get("charAuthors", []) if pid}
        profiles = snap.get("authorProfiles") or {}
        snap["authorProfiles"] = {k: v for k, v in profiles.items() if k in used_ids}
        snap["status"] = "archived"

        room.status = "archived"
        room.archived_at = ts
        room.updated_at = ts
        room.expires_at = ts + ROOM_TTL_MS
        room.rev += 1
        room.scopes = []
        self._cancel_room_timers(room)
        self.flush_room(room)

        await self._broadcast(
            room,
            {
                "type": "room_archived",
                "rev": room.rev,
                "archivedAt": ts,
                "snapshot": snap,
                "serverNow": ts,
            },
        )

    async def _send_locked(
        self,
        room: ActiveRoom,
        conn: ClientConn,
        client_op_id: str,
        conflict: EditableScope | None,
        ts: int,
        prefix: str = "",
    ) -> None:
        owner_name = "其他诗友"
        remain_sec = 0
        if conflict is not None:
            prof = room.snapshot.get("authorProfiles", {}).get(conflict.owner_id or "")
            if isinstance(prof, dict) and prof.get("name"):
                owner_name = str(prof["name"])
            if conflict.expires_at is not None:
                remain_sec = max(1, (conflict.expires_at - ts + 999) // 1000)
        msg = f"{prefix}{owner_name}正在编辑此段（剩余 {remain_sec}s）" if remain_sec else f"{prefix}{owner_name}正在编辑此段"
        await self._send_reject(room, conn, client_op_id, "LOCKED", msg, ts)

    async def _send_reject(
        self,
        room: ActiveRoom,
        conn: ClientConn,
        client_op_id: str,
        code: str,
        message: str,
        ts: int,
    ) -> None:
        await conn.send(
            {
                "type": "op_rejected",
                "clientOpId": client_op_id,
                "code": code,
                "message": message,
                "scopes": room.scopes_list(),
                "serverNow": ts,
            }
        )

    async def _broadcast(
        self,
        room: ActiveRoom,
        payload: dict[str, Any],
        exclude_conn_id: str | None = None,
    ) -> None:
        targets = [c for cid, c in list(room.connections.items()) if cid != exclude_conn_id]
        if not targets:
            return
        await asyncio.gather(*(self._safe_send(c, payload) for c in targets))

    async def _safe_send(self, conn: ClientConn, payload: dict[str, Any]) -> None:
        try:
            await conn.send(payload)
        except Exception:
            pass

    def flush_room(self, room: ActiveRoom) -> None:
        if room.save_task and not room.save_task.done():
            room.save_task.cancel()
            room.save_task = None
        self.storage.save_room(room.to_stored())
        room.dirty = False

    def _schedule_save(self, room: ActiveRoom) -> None:
        if room.save_task and not room.save_task.done():
            room.save_task.cancel()

        async def _delayed_save() -> None:
            try:
                await asyncio.sleep(self.save_debounce_sec)
                if room.dirty:
                    self.storage.save_room(room.to_stored())
                    room.dirty = False
            except asyncio.CancelledError:
                pass

        room.save_task = asyncio.create_task(_delayed_save())

    def _schedule_validation(self, room: ActiveRoom) -> None:
        if room.validate_task and not room.validate_task.done():
            room.validate_task.cancel()

        async def _delayed_validate() -> None:
            try:
                await asyncio.sleep(self.validate_debounce_sec)
                if room.status != "active":
                    return
                snap = room.snapshot
                poem_text = "".join(snap["poemChars"])
                rhyme_book = snap["rhymeBookName"]
                rev_before = room.rev
                result = await self.checker.validate_meter(
                    poem_text=poem_text,
                    rule_name=snap["ruleName"],
                    rhyme_book_name=rhyme_book,
                )
                if result is None:
                    return
                # 仅当房间仍活跃且正文与韵书均未再变化时覆盖并广播，避免旧校验覆盖新状态
                if (
                    room.status != "active"
                    or "".join(room.snapshot["poemChars"]) != poem_text
                    or room.snapshot["rhymeBookName"] != rhyme_book
                ):
                    return
                room.snapshot["validation"] = result
                room.dirty = True
                self._schedule_save(room)
                await self._broadcast(
                    room,
                    {
                        "type": "validation_update",
                        "rev": max(rev_before, room.rev),
                        "validation": result,
                        "serverNow": self.clock_fn(),
                    },
                )
            except asyncio.CancelledError:
                pass

        room.validate_task = asyncio.create_task(_delayed_validate())

    def _reschedule_scope_timer(self, room: ActiveRoom) -> None:
        current = asyncio.current_task()
        if room.scope_timer_task and not room.scope_timer_task.done() and room.scope_timer_task is not current:
            room.scope_timer_task.cancel()
        room.scope_timer_task = None

        expiries = [s.expires_at for s in room.scopes if s.expires_at is not None]
        if not expiries:
            return
        next_exp = min(expiries)
        delay = max(0.05, (next_exp - self.clock_fn()) / 1000.0 + 0.05)

        async def _on_expire() -> None:
            try:
                await asyncio.sleep(delay)
                ts = self.clock_fn()
                room.scopes, changed = prune_expired_scopes(room.scopes, ts)
                if changed:
                    await self._broadcast(
                        room,
                        {
                            "type": "scopes_update",
                            "scopes": room.scopes_list(),
                            "serverNow": ts,
                        },
                    )
                self._reschedule_scope_timer(room)
            except asyncio.CancelledError:
                pass

        room.scope_timer_task = asyncio.create_task(_on_expire())

    def _cancel_room_timers(self, room: ActiveRoom) -> None:
        for attr in ("save_task", "validate_task", "scope_timer_task"):
            task = getattr(room, attr)
            if task and not task.done():
                task.cancel()
            setattr(room, attr, None)

    def purge_expired_and_idle(self) -> int:
        ts = self.clock_fn()
        removed = self.storage.purge_expired(ts)
        for rid, room in list(self.rooms.items()):
            if not room.connections:
                if room.dirty:
                    self.flush_room(room)
                if room.expires_at <= ts or (ts - room.updated_at > 3600_000):
                    self._cancel_room_timers(room)
                    self.rooms.pop(rid, None)
        return removed

    async def shutdown(self) -> None:
        for room in list(self.rooms.values()):
            self._cancel_room_timers(room)
            if room.dirty:
                self.flush_room(room)
        await self.checker.close()
        self.storage.close()
