"""方寸联句协同 FastAPI + WebSocket 服务入口（监听 127.0.0.1:5052）。"""

from __future__ import annotations

import asyncio
from collections import deque
from contextlib import asynccontextmanager
import json
import logging
import os
import time
from typing import Any

from fastapi import FastAPI, Header, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from .checker_client import CheckerClient
from .nyyy_auth import NyyyAuthClient, NyyyAuthError, make_guest_profile
from .room_manager import RoomManager, now_ms
from .storage import CollabStorage

logger = logging.getLogger("fangcun.collab")

MAX_CONNS_PER_ROOM = int(os.environ.get("COLLAB_MAX_CONNS_PER_ROOM", "100"))
CREATE_RATE_LIMIT_PER_HOUR = int(os.environ.get("COLLAB_CREATE_LIMIT_PER_HOUR", "30"))
MAX_WS_PAYLOAD_BYTES = 16 * 1024


class CreateRoomRequest(BaseModel):
    rule_name: str


class CheckArchivedRequest(BaseModel):
    room_ids: list[str]


def _extract_bearer(authorization: str | None, x_api_key: str | None) -> str:
    if authorization:
        parts = authorization.strip().split(" ", 1)
        if len(parts) == 2 and parts[0].lower() == "bearer":
            return parts[1].strip()
    if x_api_key:
        return x_api_key.strip()
    return ""


def create_app(
    *,
    storage: CollabStorage | None = None,
    auth_client: NyyyAuthClient | None = None,
    checker_client: CheckerClient | None = None,
    enable_rate_limit: bool = True,
) -> FastAPI:
    st = storage or CollabStorage()
    auth = auth_client or NyyyAuthClient()
    checker = checker_client or CheckerClient()
    manager = RoomManager(st, checker)
    create_hits: dict[str, deque[float]] = {}

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        async def _purge_loop() -> None:
            while True:
                try:
                    await asyncio.sleep(3600)
                    manager.purge_expired_and_idle()
                    # 清理过期 IP 限流键，防止字典无限增长
                    now_m = time.monotonic()
                    for k in list(create_hits.keys()):
                        dq = create_hits[k]
                        while dq and now_m - dq[0] > 3600:
                            dq.popleft()
                        if not dq:
                            create_hits.pop(k, None)
                except asyncio.CancelledError:
                    raise
                except Exception:
                    logger.exception("Collab periodic purge failed")

        purge_task = asyncio.create_task(_purge_loop())
        try:
            yield
        finally:
            purge_task.cancel()
            await auth.close()
            await manager.shutdown()

    app = FastAPI(title="Fangcun Collab Service", lifespan=lifespan)
    app.state.room_manager = manager
    app.state.auth_client = auth

    app.add_middleware(
        CORSMiddleware,
        allow_origins=[
            "https://write.sjtuguoxue.space",
            "http://localhost:3000",
            "http://127.0.0.1:3000",
            "http://127.0.0.1:5050",
            "http://localhost:5050",
        ],
        allow_origin_regex=r"^https://([a-z0-9-]+\.)?sjtuguoxue\.space$",
        allow_credentials=False,
        allow_methods=["GET", "POST", "OPTIONS"],
        allow_headers=["Authorization", "X-API-Key", "Content-Type"],
    )

    def _check_create_rate(request: Request) -> None:
        if not enable_rate_limit:
            return
        ip = (
            request.headers.get("x-real-ip")
            or (request.headers.get("x-forwarded-for") or "").split(",")[0].strip()
            or (request.client.host if request.client else "unknown")
        )
        now = time.monotonic()
        dq = create_hits.setdefault(ip, deque())
        while dq and now - dq[0] > 3600:
            dq.popleft()
        if len(dq) >= CREATE_RATE_LIMIT_PER_HOUR:
            raise HTTPException(status_code=429, detail="创建共享画板过于频繁，请稍后再试")
        dq.append(now)

    @app.get("/api/_health")
    async def health() -> dict[str, Any]:
        sqlite_ok = st.check_health()
        checker_ok = await checker.check_health()
        active_conns = sum(len(r.connections) for r in manager.rooms.values())
        return {
            "ok": sqlite_ok,
            "sqlite_ok": sqlite_ok,
            "checker_ok": checker_ok,
            "active_rooms": len(manager.rooms),
            "active_conns": active_conns,
        }

    @app.get("/api/author/me")
    async def author_me(
        authorization: str | None = Header(default=None),
        x_api_key: str | None = Header(default=None, alias="X-API-Key"),
    ) -> dict[str, Any]:
        api_key = _extract_bearer(authorization, x_api_key)
        try:
            profile = await auth.verify_key(api_key)
        except NyyyAuthError as exc:
            raise HTTPException(status_code=exc.status_code, detail=exc.message)
        return {
            "ok": True,
            "id": profile.id.removeprefix("nyyy:"),
            "author": profile.name,
            "name": profile.name,
            "avatar": profile.avatar,
            "color": profile.color,
            "role": profile.role,
            "bound": profile.bound,
        }

    @app.post("/api/rooms")
    async def create_room(
        body: CreateRoomRequest,
        request: Request,
        authorization: str | None = Header(default=None),
        x_api_key: str | None = Header(default=None, alias="X-API-Key"),
    ) -> dict[str, Any]:
        _check_create_rate(request)
        if body.rule_name not in ("五排", "七排"):
            raise HTTPException(status_code=400, detail="一期联句仅支持五排或七排")

        api_key = _extract_bearer(authorization, x_api_key)
        try:
            host_profile = await auth.verify_key(api_key)
        except NyyyAuthError as exc:
            raise HTTPException(status_code=exc.status_code, detail=exc.message)

        room = await manager.create_room(body.rule_name, host_profile)
        return {
            "ok": True,
            "room_id": room.room_id,
            "host_profile": host_profile.to_dict(),
            "rev": room.rev,
            "title_rev": room.title_rev,
            "snapshot": room.snapshot,
        }

    @app.get("/api/rooms/hosted")
    async def list_hosted_rooms(
        authorization: str | None = Header(default=None),
        x_api_key: str | None = Header(default=None, alias="X-API-Key"),
    ) -> dict[str, Any]:
        api_key = _extract_bearer(authorization, x_api_key)
        try:
            host_profile = await auth.verify_key(api_key)
        except NyyyAuthError as exc:
            raise HTTPException(status_code=exc.status_code, detail=exc.message)
        rooms = manager.list_hosted_active_rooms(host_profile.id)
        return {"ok": True, "rooms": rooms}

    @app.get("/api/rooms/{room_id}")
    async def get_room(room_id: str) -> dict[str, Any]:
        meta = manager.get_room_meta(room_id)
        if meta is None:
            raise HTTPException(status_code=404, detail="共享画板不存在或已过期")
        return {"ok": True, **meta}

    @app.post("/api/rooms/check_archived")
    async def check_archived(body: CheckArchivedRequest) -> dict[str, Any]:
        ts = now_ms()
        archived = st.get_archived_rooms(body.room_ids[:20], ts)
        return {
            "ok": True,
            "archived": [
                {
                    "room_id": r.room_id,
                    "title": r.snapshot.get("title", ""),
                    "rule_name": r.rule_name,
                    "created_date": r.created_date,
                    "archived_at": r.archived_at,
                    "snapshot": r.snapshot,
                }
                for r in archived
            ],
        }

    @app.websocket("/ws/{room_id}")
    async def room_ws(websocket: WebSocket, room_id: str) -> None:
        await websocket.accept()
        room = manager.load_or_get_room(room_id)
        if room is None:
            await websocket.send_json({"type": "error", "code": "NOT_FOUND", "message": "共享画板不存在或已过期"})
            await websocket.close(code=4404)
            return

        if room.status == "archived":
            await websocket.send_json(
                {
                    "type": "room_archived",
                    "rev": room.rev,
                    "archivedAt": room.archived_at,
                    "snapshot": room.snapshot,
                    "serverNow": now_ms(),
                }
            )
            await websocket.close(code=1000)
            return

        if len(room.connections) >= MAX_CONNS_PER_ROOM:
            await websocket.send_json({"type": "error", "code": "ROOM_FULL", "message": "该共享画板当前在线人数已满"})
            await websocket.close(code=4429)
            return

        # 等待首包 hello（5s 超时）
        try:
            hello = await asyncio.wait_for(websocket.receive_json(), timeout=5.0)
        except Exception:
            await websocket.close(code=4400)
            return

        if not isinstance(hello, dict) or hello.get("type") != "hello":
            await websocket.send_json({"type": "error", "code": "BAD_HELLO", "message": "缺少握手消息"})
            await websocket.close(code=4400)
            return

        api_key = str(hello.get("apiKey") or "").strip()
        guest_id = str(hello.get("guestId") or "").strip()
        guest_name = str(hello.get("guestName") or "").strip()
        auth_fallback = False
        auth_warning: str | None = None

        profile = None
        if api_key:
            try:
                profile = await auth.verify_key(api_key)
            except NyyyAuthError as exc:
                auth_fallback = True
                auth_warning = exc.message

        if profile is None:
            if not guest_name:
                await websocket.send_json(
                    {
                        "type": "auth_error",
                        "canFallback": True,
                        "message": auth_warning or "请填写联句笔名后加入",
                    }
                )
                await websocket.close(code=4401)
                return
            try:
                profile = make_guest_profile(guest_id or f"anon-{time.time_ns()}", guest_name)
            except ValueError as exc:
                await websocket.send_json({"type": "auth_error", "canFallback": True, "message": str(exc)})
                await websocket.close(code=4401)
                return

        async def _send_json(msg: dict[str, Any]) -> None:
            await websocket.send_json(msg)

        conn = await manager.join_room(room, profile, _send_json)
        self_dict = profile.to_dict()
        self_dict["isHost"] = conn.is_host

        try:
            await websocket.send_json(
                {
                    "type": "welcome",
                    "self": self_dict,
                    "authFallback": auth_fallback,
                    "authWarning": auth_warning,
                    "serverNow": now_ms(),
                    "rev": room.rev,
                    "titleRev": room.title_rev,
                    "snapshot": room.snapshot,
                    "scopes": room.scopes_list(),
                    "presence": room.presence_list(),
                    "cursors": room.cursors,
                }
            )

            while True:
                raw_text = await websocket.receive_text()
                if len(raw_text.encode("utf-8")) > MAX_WS_PAYLOAD_BYTES:
                    await websocket.send_json({"type": "error", "code": "TOO_LARGE", "message": "消息体过大"})
                    continue
                try:
                    msg = json.loads(raw_text)
                except Exception:
                    continue
                if not isinstance(msg, dict):
                    continue
                mtype = msg.get("type")
                if mtype == "ping":
                    await websocket.send_json(
                        {
                            "type": "pong",
                            "clientNow": msg.get("clientNow"),
                            "serverNow": now_ms(),
                        }
                    )
                elif mtype == "cursor_move":
                    await manager.handle_cursor_move(room, conn, msg.get("index"))
                elif mtype == "op":
                    await manager.handle_op(
                        room,
                        conn,
                        msg.get("op"),
                        str(msg.get("clientOpId") or ""),
                    )
                elif mtype == "title_op":
                    await manager.handle_title_op(
                        room,
                        conn,
                        msg.get("baseRev"),
                        msg.get("ops"),
                        str(msg.get("clientOpId") or ""),
                    )
        except WebSocketDisconnect:
            pass
        except Exception:
            logger.debug("WS loop terminated unexpectedly for room=%s conn=%s", room_id, conn.conn_id, exc_info=True)
        finally:
            await manager.leave_room(room, conn.conn_id)

    return app

