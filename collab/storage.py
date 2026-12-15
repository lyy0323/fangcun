"""联句房间 SQLite WAL 持久化存储。"""

from __future__ import annotations

import json
import os
import sqlite3
from dataclasses import dataclass
from typing import Any

ROOM_TTL_MS = 30 * 24 * 3600 * 1000  # 30 天（未归档空房 & 已归档只读终稿统一 30 天）


@dataclass
class StoredRoom:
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


class CollabStorage:
    def __init__(self, db_path: str | None = None):
        self.db_path = (
            db_path
            or os.environ.get("COLLAB_SQLITE_PATH", "").strip()
            or "/var/lib/shiva/collab.sqlite3"
        )
        parent = os.path.dirname(os.path.abspath(self.db_path))
        if parent and not os.path.exists(parent):
            os.makedirs(parent, exist_ok=True)
        self._conn = self._open()
        self._init_schema()

    def _open(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.db_path, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA synchronous=NORMAL")
        conn.execute("PRAGMA busy_timeout=5000")
        return conn

    def _init_schema(self) -> None:
        self._conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS rooms (
                room_id             TEXT PRIMARY KEY,
                status              TEXT NOT NULL DEFAULT 'active',
                rule_name           TEXT NOT NULL,
                host_participant_id TEXT NOT NULL,
                created_date        TEXT NOT NULL,
                rev                 INTEGER NOT NULL DEFAULT 0,
                title_rev           INTEGER NOT NULL DEFAULT 0,
                snapshot_json       TEXT NOT NULL,
                created_at          INTEGER NOT NULL,
                updated_at          INTEGER NOT NULL,
                archived_at         INTEGER,
                expires_at          INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_rooms_expires_at ON rooms(expires_at);
            CREATE INDEX IF NOT EXISTS idx_rooms_host_status ON rooms(host_participant_id, status, created_at DESC);
            """
        )
        self._conn.commit()

    def close(self) -> None:
        self._conn.close()

    def check_health(self) -> bool:
        try:
            row = self._conn.execute("SELECT 1").fetchone()
            return row is not None
        except Exception:
            return False

    def create_room(self, room: StoredRoom) -> None:
        self._conn.execute(
            """
            INSERT INTO rooms (
                room_id, status, rule_name, host_participant_id, created_date,
                rev, title_rev, snapshot_json, created_at, updated_at, archived_at, expires_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                room.room_id,
                room.status,
                room.rule_name,
                room.host_participant_id,
                room.created_date,
                room.rev,
                room.title_rev,
                json.dumps(room.snapshot, ensure_ascii=False),
                room.created_at,
                room.updated_at,
                room.archived_at,
                room.expires_at,
            ),
        )
        self._conn.commit()

    def _row_to_room(self, row: sqlite3.Row) -> StoredRoom:
        return StoredRoom(
            room_id=row["room_id"],
            status=row["status"],
            rule_name=row["rule_name"],
            host_participant_id=row["host_participant_id"],
            created_date=row["created_date"],
            rev=int(row["rev"]),
            title_rev=int(row["title_rev"]),
            snapshot=json.loads(row["snapshot_json"]),
            created_at=int(row["created_at"]),
            updated_at=int(row["updated_at"]),
            archived_at=int(row["archived_at"]) if row["archived_at"] is not None else None,
            expires_at=int(row["expires_at"]),
        )

    def get_room(self, room_id: str, now_ms: int | None = None) -> StoredRoom | None:
        row = self._conn.execute("SELECT * FROM rooms WHERE room_id = ?", (room_id,)).fetchone()
        if row is None:
            return None
        room = self._row_to_room(row)
        if now_ms is not None and room.expires_at <= now_ms:
            return None
        return room

    def save_room(self, room: StoredRoom) -> None:
        self._conn.execute(
            """
            UPDATE rooms
            SET status = ?, rev = ?, title_rev = ?, snapshot_json = ?,
                updated_at = ?, archived_at = ?, expires_at = ?
            WHERE room_id = ?
            """,
            (
                room.status,
                room.rev,
                room.title_rev,
                json.dumps(room.snapshot, ensure_ascii=False),
                room.updated_at,
                room.archived_at,
                room.expires_at,
                room.room_id,
            ),
        )
        self._conn.commit()

    def list_active_rooms_by_host(self, host_participant_id: str, now_ms: int) -> list[StoredRoom]:
        rows = self._conn.execute(
            """
            SELECT * FROM rooms
            WHERE host_participant_id = ?
              AND status = 'active'
              AND expires_at > ?
            ORDER BY created_at DESC
            LIMIT 50
            """,
            (host_participant_id, now_ms),
        ).fetchall()
        return [self._row_to_room(r) for r in rows]

    def get_archived_rooms(self, room_ids: list[str], now_ms: int) -> list[StoredRoom]:
        if not room_ids:
            return []
        clean_ids = [rid.strip() for rid in room_ids if isinstance(rid, str) and rid.strip()][:20]
        if not clean_ids:
            return []
        placeholders = ",".join("?" for _ in clean_ids)
        rows = self._conn.execute(
            f"""
            SELECT * FROM rooms
            WHERE room_id IN ({placeholders})
              AND status = 'archived'
              AND expires_at > ?
            """,
            (*clean_ids, now_ms),
        ).fetchall()
        return [self._row_to_room(r) for r in rows]

    def purge_expired(self, now_ms: int) -> int:
        cur = self._conn.execute("DELETE FROM rooms WHERE expires_at <= ?", (now_ms,))
        self._conn.commit()
        return cur.rowcount
