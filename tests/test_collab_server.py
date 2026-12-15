"""联句协同 FastAPI + WebSocket 端到端集成测试（Mock 南洋吟游鉴权与本机 checker）。"""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from collab.checker_client import CheckerClient
from collab.nyyy_auth import AuthorProfile, NyyyAuthClient, NyyyAuthError
from collab.server import create_app
from collab.storage import CollabStorage


class FakeAuthClient(NyyyAuthClient):
    def __init__(self):
        super().__init__(author_me_url="http://mock.invalid")
        self.keys: dict[str, AuthorProfile] = {
            "sk-nyyy-host": AuthorProfile(
                id="nyyy:host-uuid",
                name="祁水",
                avatar="https://sjtuguoxue.space/media/host.png",
                color="#bb99dd",
                source="nyyy",
                role="author",
                bound=True,
            ),
            "sk-nyyy-member": AuthorProfile(
                id="nyyy:member-uuid",
                name="林雨夜",
                avatar=None,
                color="#559977",
                source="nyyy",
                role="author",
                bound=True,
            ),
        }

    async def verify_key(self, api_key: str) -> AuthorProfile:
        if api_key in self.keys:
            return self.keys[api_key]
        raise NyyyAuthError("无效的 API Key", status_code=401)


class FakeCheckerClient(CheckerClient):
    async def validate_meter(self, poem_text: str, rule_name: str, rhyme_book_name: str):
        return {
            "is_valid": True,
            "closest_rule": {"name": f"{rule_name}（测试）", "genre": "Shi", "cipai": "", "char_count": len(poem_text)},
            "errors": [],
            "warnings": [],
            "display_segments": [],
            "rhyme_name": None,
            "rhyme_positions": [],
            "rhyme_chars": [],
            "rhyme_groups": [],
            "rhyme_relations": [],
        }

    async def check_health(self) -> bool:
        return True


def make_client(tmp_path) -> TestClient:
    storage = CollabStorage(str(tmp_path / "collab.sqlite3"))
    app = create_app(
        storage=storage,
        auth_client=FakeAuthClient(),
        checker_client=FakeCheckerClient(),
        enable_rate_limit=False,
    )
    return TestClient(app)


def test_create_room_requires_valid_key(tmp_path):
    with make_client(tmp_path) as client:
        r_no_key = client.post("/api/rooms", json={"rule_name": "五排"})
        assert r_no_key.status_code == 401

        r_bad_rule = client.post(
            "/api/rooms",
            json={"rule_name": "五律"},
            headers={"Authorization": "Bearer sk-nyyy-host"},
        )
        assert r_bad_rule.status_code == 400

        r_ok = client.post(
            "/api/rooms",
            json={"rule_name": "五排"},
            headers={"Authorization": "Bearer sk-nyyy-host"},
        )
        assert r_ok.status_code == 200
        body = r_ok.json()
        assert body["ok"] is True
        assert body["snapshot"]["charCount"] == 60
        assert body["snapshot"]["ruleName"] == "五排"
        assert body["snapshot"]["metadata"]["date"] == body["snapshot"]["createdDate"]


def test_ws_collab_flow_lock_title_ot_and_archive(tmp_path):
    with make_client(tmp_path) as client:
        room_id = client.post(
            "/api/rooms",
            json={"rule_name": "五排"},
            headers={"Authorization": "Bearer sk-nyyy-host"},
        ).json()["room_id"]

        with client.websocket_connect(f"/ws/{room_id}") as ws_host, client.websocket_connect(
            f"/ws/{room_id}"
        ) as ws_guest:
            # 房主用 Key 入房
            ws_host.send_json({"type": "hello", "apiKey": "sk-nyyy-host"})
            w_host = ws_host.receive_json()
            assert w_host["type"] == "welcome"
            assert w_host["self"]["isHost"] is True
            assert w_host["self"]["name"] == "祁水"

            # 游客用失效 Key + 笔名降级入房
            ws_guest.send_json(
                {"type": "hello", "apiKey": "sk-bad", "guestId": "g-1", "guestName": "东野"}
            )
            w_guest = ws_guest.receive_json()
            assert w_guest["type"] == "welcome"
            assert w_guest["authFallback"] is True
            assert w_guest["self"]["isHost"] is False
            assert w_guest["self"]["name"] == "东野"

            # 房主收到游客上线的 presence_update
            p_msg = ws_host.receive_json()
            assert p_msg["type"] == "presence_update"
            assert len(p_msg["presence"]) == 2

            # 房主写第 0 字（起句 [0, 4]）
            ws_host.send_json(
                {"type": "op", "clientOpId": "op1", "op": {"kind": "set_char", "index": 0, "char": "白"}}
            )
            msg_h = ws_host.receive_json()
            while msg_h["type"] == "validation_update":
                msg_h = ws_host.receive_json()
            assert msg_h["type"] == "op_applied"
            assert msg_h["actorId"] == "nyyy:host-uuid"
            assert msg_h["scopes"][0]["startIndex"] == 0 and msg_h["scopes"][0]["endIndex"] == 4

            msg_g = ws_guest.receive_json()
            while msg_g["type"] == "validation_update":
                msg_g = ws_guest.receive_json()
            assert msg_g["type"] == "op_applied"

            # 游客尝试改第 2 字 → 落在房主锁区被拒
            ws_guest.send_json(
                {"type": "op", "clientOpId": "op2", "op": {"kind": "set_char", "index": 2, "char": "山"}}
            )
            rej = ws_guest.receive_json()
            while rej["type"] == "validation_update":
                rej = ws_guest.receive_json()
            assert rej["type"] == "op_rejected"
            assert rej["code"] == "LOCKED"

            # 游客改第 5 字（对句 + 下联出句 [5, 14]）→ 成功
            ws_guest.send_json(
                {"type": "op", "clientOpId": "op3", "op": {"kind": "set_char", "index": 5, "char": "黄"}}
            )
            g_ok = ws_guest.receive_json()
            while g_ok["type"] == "validation_update":
                g_ok = ws_guest.receive_json()
            assert g_ok["type"] == "op_applied"
            assert any(s["startIndex"] == 5 and s["endIndex"] == 14 for s in g_ok["scopes"])

            h_ok = ws_host.receive_json()
            while h_ok["type"] == "validation_update":
                h_ok = ws_host.receive_json()
            assert h_ok["type"] == "op_applied"

            # 并发标题 OT：房主在前面插「秋日」，游客在末尾插「记」，均基于 baseRev=0
            # 原标题为 "五排联句"（长度 4）
            ws_host.send_json(
                {"type": "title_op", "clientOpId": "t1", "baseRev": 0, "ops": ["秋日", 4]}
            )
            ws_guest.send_json(
                {"type": "title_op", "clientOpId": "t2", "baseRev": 0, "ops": [4, "记"]}
            )

            # 房主应收到 t1 的 ack + 游客转换后的 remote_op
            h_events = [ws_host.receive_json(), ws_host.receive_json()]
            h_types = {e["type"] for e in h_events}
            assert h_types == {"title_ack", "title_remote_op"}

            g_events = [ws_guest.receive_json(), ws_guest.receive_json()]
            g_types = {e["type"] for e in g_events}
            assert g_types == {"title_ack", "title_remote_op"}

            # 游客不能修改日期，也不能归档
            ws_guest.send_json(
                {"type": "op", "clientOpId": "bad_meta", "op": {"kind": "update_meta", "field": "date", "value": "2020-01-01"}}
            )
            assert ws_guest.receive_json()["code"] == "FORBIDDEN"

            ws_guest.send_json({"type": "op", "clientOpId": "bad_arch", "op": {"kind": "archive"}})
            assert ws_guest.receive_json()["code"] == "FORBIDDEN"

            # 房主归档 → 自动填作者「祁水、东野」与创建日期，并全员广播 room_archived
            ws_host.send_json({"type": "op", "clientOpId": "arch", "op": {"kind": "archive"}})
            arch_h = ws_host.receive_json()
            while arch_h["type"] == "validation_update":
                arch_h = ws_host.receive_json()
            assert arch_h["type"] == "room_archived"
            assert arch_h["snapshot"]["title"] == "秋日五排联句记"
            assert arch_h["snapshot"]["metadata"]["author"] == "祁水、东野"
            assert arch_h["snapshot"]["metadata"]["date"] == arch_h["snapshot"]["createdDate"]

            arch_g = ws_guest.receive_json()
            while arch_g["type"] == "validation_update":
                arch_g = ws_guest.receive_json()
            assert arch_g["type"] == "room_archived"
            assert arch_g["snapshot"]["metadata"]["author"] == "祁水、东野"

        # 离线兜底批量检查接口可拉到已归档终稿
        chk = client.post("/api/rooms/check_archived", json={"room_ids": [room_id, "missing"]})
        assert chk.status_code == 200
        archived_list = chk.json()["archived"]
        assert len(archived_list) == 1
        assert archived_list[0]["room_id"] == room_id
        assert archived_list[0]["snapshot"]["metadata"]["author"] == "祁水、东野"


def test_ws_couplet_expand_shrink_candidates_and_reload(tmp_path):
    db_path = str(tmp_path / "collab.sqlite3")
    storage = CollabStorage(db_path)
    app = create_app(
        storage=storage,
        auth_client=FakeAuthClient(),
        checker_client=FakeCheckerClient(),
        enable_rate_limit=False,
    )
    with TestClient(app) as client:
        room_id = client.post(
            "/api/rooms",
            json={"rule_name": "五排"},
            headers={"Authorization": "Bearer sk-nyyy-host"},
        ).json()["room_id"]

        # 游客未填笔名时收到 auth_error 且允许降级
        with client.websocket_connect(f"/ws/{room_id}") as ws_noname:
            ws_noname.send_json({"type": "hello", "apiKey": "sk-bad"})
            err = ws_noname.receive_json()
            assert err["type"] == "auth_error"
            assert err["canFallback"] is True

        with client.websocket_connect(f"/ws/{room_id}") as ws_host, client.websocket_connect(
            f"/ws/{room_id}"
        ) as ws_m:
            ws_host.send_json({"type": "hello", "apiKey": "sk-nyyy-host"})
            ws_host.receive_json()
            ws_m.send_json({"type": "hello", "apiKey": "sk-nyyy-member"})
            ws_m.receive_json()
            ws_host.receive_json()  # presence

            # 成员写末句第 55 字 → 锁 [55, 59]
            ws_m.send_json({"type": "op", "clientOpId": "m1", "op": {"kind": "set_char", "index": 55, "char": "月"}})
            msg = ws_m.receive_json()
            while msg["type"] == "validation_update":
                msg = ws_m.receive_json()
            assert msg["type"] == "op_applied"
            assert msg["scopes"][0]["startIndex"] == 55 and msg["scopes"][0]["endIndex"] == 59
            ws_host.receive_json()

            # 添加一联 → 原末句锁自动合段至 [55, 64]
            ws_m.send_json({"type": "op", "clientOpId": "m2", "op": {"kind": "add_couplet"}})
            msg = ws_m.receive_json()
            while msg["type"] == "validation_update":
                msg = ws_m.receive_json()
            assert msg["type"] == "op_applied"
            assert msg["charCount"] == 70
            assert msg["scopes"][0]["startIndex"] == 55 and msg["scopes"][0]["endIndex"] == 64
            ws_host.receive_json()

            # 成员在新增出句第 60 字填字（落在自己的合段锁内）
            ws_m.send_json({"type": "op", "clientOpId": "m3", "op": {"kind": "set_char", "index": 60, "char": "风"}})
            msg = ws_m.receive_json()
            while msg["type"] == "validation_update":
                msg = ws_m.receive_json()
            assert msg["type"] == "op_applied"
            ws_host.receive_json()

            # 房主可删有字且被成员锁定的末联，且成员跨联锁收缩回 [55, 59]
            ws_host.send_json({"type": "op", "clientOpId": "h_del", "op": {"kind": "remove_couplet"}})
            msg = ws_host.receive_json()
            while msg["type"] == "validation_update":
                msg = ws_host.receive_json()
            assert msg["type"] == "op_applied"
            assert msg["charCount"] == 60
            assert msg["scopes"][0]["startIndex"] == 55 and msg["scopes"][0]["endIndex"] == 59

    # 模拟进程重启后重新从 SQLite 载入同一房间
    storage2 = CollabStorage(db_path)
    app2 = create_app(
        storage=storage2,
        auth_client=FakeAuthClient(),
        checker_client=FakeCheckerClient(),
        enable_rate_limit=False,
    )
    with TestClient(app2) as client2:
        meta = client2.get(f"/api/rooms/{room_id}")
        assert meta.status_code == 200
        assert meta.json()["status"] == "active"


def test_ws_empty_paste_rejected_and_rhyme_book_normalized(tmp_path):
    with make_client(tmp_path) as client:
        room_id = client.post(
            "/api/rooms",
            json={"rule_name": "五排"},
            headers={"Authorization": "Bearer sk-nyyy-host"},
        ).json()["room_id"]

        with client.websocket_connect(f"/ws/{room_id}") as ws_host:
            ws_host.send_json({"type": "hello", "apiKey": "sk-nyyy-host"})
            ws_host.receive_json()

            # 粘贴纯非汉字内容必须回 op_rejected，不能静默吞包导致前端卡 syncing
            ws_host.send_json(
                {
                    "type": "op",
                    "clientOpId": "p_empty",
                    "op": {"kind": "paste_chars", "startIndex": 0, "text": "abc123!!!"},
                }
            )
            rej = ws_host.receive_json()
            while rej["type"] == "validation_update":
                rej = ws_host.receive_json()
            assert rej["type"] == "op_rejected"
            assert rej["clientOpId"] == "p_empty"

            # 旧韵书别名 Shangguyun 广播前需归一化为 ShangguyunShijing
            ws_host.send_json(
                {
                    "type": "op",
                    "clientOpId": "rb1",
                    "op": {"kind": "set_rhyme_book", "book": "Shangguyun"},
                }
            )
            ok_msg = ws_host.receive_json()
            while ok_msg["type"] == "validation_update":
                ok_msg = ws_host.receive_json()
            assert ok_msg["type"] == "op_applied"
            assert ok_msg["op"]["book"] == "ShangguyunShijing"


def test_list_hosted_active_rooms_order_and_archive_filter(tmp_path):
    with make_client(tmp_path) as client:
        # 未带 Key 返回 401
        assert client.get("/api/rooms/hosted").status_code == 401

        # 房主先后创建 2 个共享画板，另一个成员创建 1 个
        r1 = client.post(
            "/api/rooms",
            json={"rule_name": "五排"},
            headers={"Authorization": "Bearer sk-nyyy-host"},
        ).json()["room_id"]
        import time
        time.sleep(0.01)
        r2 = client.post(
            "/api/rooms",
            json={"rule_name": "七排"},
            headers={"Authorization": "Bearer sk-nyyy-host"},
        ).json()["room_id"]
        _other = client.post(
            "/api/rooms",
            json={"rule_name": "五排"},
            headers={"Authorization": "Bearer sk-nyyy-member"},
        ).json()["room_id"]

        # 房主仅看到自己的 2 个，按创建时间倒序（r2 在 r1 之前）
        hosted = client.get(
            "/api/rooms/hosted",
            headers={"Authorization": "Bearer sk-nyyy-host"},
        )
        assert hosted.status_code == 200
        ids = [r["room_id"] for r in hosted.json()["rooms"]]
        assert ids == [r2, r1]

        # 归档 r2 后，r2 从活跃共享画板列表消失，仅剩 r1
        with client.websocket_connect(f"/ws/{r2}") as ws:
            ws.send_json({"type": "hello", "apiKey": "sk-nyyy-host"})
            ws.receive_json()
            ws.send_json({"type": "op", "clientOpId": "arch_r2", "op": {"kind": "archive"}})
            msg = ws.receive_json()
            while msg["type"] == "validation_update":
                msg = ws.receive_json()
            assert msg["type"] == "room_archived"

        hosted_after = client.get(
            "/api/rooms/hosted",
            headers={"Authorization": "Bearer sk-nyyy-host"},
        )
        assert [r["room_id"] for r in hosted_after.json()["rooms"]] == [r1]
