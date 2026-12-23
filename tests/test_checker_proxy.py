"""checker 透传代理：调用量计入后端统计 + 请求/响应透传契约 + 长连接复用。

覆盖：
- POST/GET 透传（方法、路径、query、body、Content-Type 原样转发）
- 透传响应状态码与 JSON 原样返回；checker 4xx 不计入调用量
- 成功（<400）计入 record_call；网络失败返回 502 且不计入
- 连接按线程复用（同一线程连续请求只建连一次）
- 建连/读失败时丢弃连接并重试，重试耗尽才 502
"""

import json

import pytest

import app as app_module


class _FakeResp:
    def __init__(self, body: bytes, status: int = 200, content_type: str = "application/json", will_close: bool = False):
        self._body = body
        self.status = status
        self._content_type = content_type
        self.will_close = will_close

    def read(self):
        return self._body

    def getheader(self, name, default=None):
        return self._content_type if name.lower() == "content-type" else default


class _FakeSock:
    def settimeout(self, value):
        pass

    def setsockopt(self, *args):
        pass


class _FakeConn:
    """模拟 http.client 连接：记录请求，按预置脚本返回响应或抛错。"""

    instances = []

    def __init__(self, responses=None, errors=None):
        self.responses = list(responses or [])
        self.errors = list(errors or [])
        self.requests = []
        self.closed = False
        self.sock = _FakeSock()
        _FakeConn.instances.append(self)

    def connect(self):
        pass

    def request(self, method, target, body=None, headers=None):
        self.requests.append({"method": method, "target": target, "body": body, "headers": headers or {}})
        if self.errors:
            raise self.errors.pop(0)

    def getresponse(self):
        return self.responses.pop(0)

    def close(self):
        self.closed = True


@pytest.fixture(autouse=True)
def _reset_checker_state(monkeypatch):
    """每个用例从干净状态开始：无缓存连接、无 TLS 上下文、重试不退避。"""
    monkeypatch.setattr(app_module._CHECKER_CLIENT, "_conn", None, raising=False)
    monkeypatch.setattr(app_module._CHECKER_CLIENT, "_used_at", 0, raising=False)
    monkeypatch.setattr(app_module._CHECKER_CLIENT, "_target", None, raising=False)
    monkeypatch.setattr(app_module, "_checker_tls", None, raising=False)
    monkeypatch.setattr(app_module.time, "sleep", lambda *_: None)
    _FakeConn.instances = []
    yield
    app_module._CHECKER_CLIENT._drop_locked()


def _install_record_call(monkeypatch, captured: dict):
    monkeypatch.setattr(
        app_module, "record_call",
        lambda source, route: captured.setdefault("recorded", []).append((source, route)),
    )


def _use_fake_connections(monkeypatch, queue):
    """替换真实 HTTPSConnection：按队列依次交出预置连接。"""
    def factory(*args, **kwargs):
        return queue.pop(0) if queue else _FakeConn(responses=[_FakeResp(b"{}")])
    monkeypatch.setattr(app_module.http.client, "HTTPSConnection", factory)


def test_validate_meter_passthrough_and_recorded(monkeypatch):
    captured = {}
    _install_record_call(monkeypatch, captured)
    conn = _FakeConn(responses=[_FakeResp(json.dumps({"is_valid": True}).encode())])
    _use_fake_connections(monkeypatch, [conn])

    resp = app_module.app.test_client().post(
        "/api/validate_meter",
        json={"poem_text": "床前明月光", "genre": "Shi", "rhyme_book_name": "Pingshuiyun"},
    )

    assert resp.status_code == 200
    assert resp.get_json() == {"is_valid": True}
    sent = conn.requests[0]
    assert sent["method"] == "POST"
    assert sent["target"] == "/api/validate_meter"
    assert json.loads(sent["body"])["poem_text"] == "床前明月光"
    assert sent["headers"]["Content-Type"] == "application/json"
    assert captured["recorded"] == [("api", "/api/validate_meter:book=Pingshuiyun")]


def test_validate_meter_records_rhyme_book_dimension(monkeypatch):
    """韵书参数进入统计路由（未知值归 Other），透传给 checker 的 body 保持原样。"""
    captured = {}
    _install_record_call(monkeypatch, captured)
    conn = _FakeConn(responses=[_FakeResp(b'{"is_valid": true}')] * 4)
    _use_fake_connections(monkeypatch, [conn])
    client = app_module.app.test_client()

    for payload in (
        {"poem_text": "x", "rhyme_book_name": "Cilinzhengyun"},
        {"poem_text": "x", "rhyme_book_name": "Shangguyun"},
        {"poem_text": "x", "rhyme_book_name": "未知韵书"},
        {"poem_text": "x"},
    ):
        assert client.post("/api/validate_meter", json=payload).status_code == 200

    assert captured["recorded"] == [
        ("api", "/api/validate_meter:book=Cilinzhengyun"),
        ("api", "/api/validate_meter:book=ShangguyunShijing"),
        ("api", "/api/validate_meter:book=Other"),
        ("api", "/api/validate_meter:book=Pingshuiyun"),
    ]
    assert json.loads(conn.requests[-1]["body"]) == {"poem_text": "x"}


def test_char_lookup_get_preserves_query_and_recorded(monkeypatch):
    captured = {}
    _install_record_call(monkeypatch, captured)
    conn = _FakeConn(responses=[_FakeResp('{"char": "中"}'.encode())])
    _use_fake_connections(monkeypatch, [conn])

    resp = app_module.app.test_client().get("/api/char/lookup?char=中&book=Pingshuiyun")

    assert resp.status_code == 200
    assert resp.get_json() == {"char": "中"}
    assert conn.requests[0]["target"] == "/api/char/lookup?char=%E4%B8%AD&book=Pingshuiyun"
    assert conn.requests[0]["method"] == "GET"
    assert captured["recorded"] == [("api", "/api/char/lookup")]


def test_char_lookup_query_keeps_existing_percent_encoding(monkeypatch):
    """已百分号编码的 query（浏览器行为）不得二次编码。"""
    captured = {}
    _install_record_call(monkeypatch, captured)
    conn = _FakeConn(responses=[_FakeResp(b"{}")])
    _use_fake_connections(monkeypatch, [conn])

    app_module.app.test_client().get("/api/char/lookup?char=%E4%B8%AD&book=Pingshuiyun")

    assert conn.requests[0]["target"] == "/api/char/lookup?char=%E4%B8%AD&book=Pingshuiyun"


def test_rhyme_list_and_rules_list_also_recorded(monkeypatch):
    captured = {}
    _install_record_call(monkeypatch, captured)
    conn = _FakeConn(responses=[_FakeResp(b"[]"), _FakeResp(b"[]")])
    _use_fake_connections(monkeypatch, [conn])

    client = app_module.app.test_client()
    assert client.get("/api/rhyme/list?book=Pingshuiyun").status_code == 200
    assert client.get("/api/rules/list?genre=Shi").status_code == 200

    assert captured["recorded"] == [("api", "/api/rhyme/list"), ("api", "/api/rules/list")]


def test_checker_http_error_passthrough_not_recorded(monkeypatch):
    captured = {}
    _install_record_call(monkeypatch, captured)
    conn = _FakeConn(responses=[_FakeResp(b'{"error": "invalid genre"}', status=400)])
    _use_fake_connections(monkeypatch, [conn])

    resp = app_module.app.test_client().post("/api/validate_meter", json={"poem_text": "x", "genre": "Bad"})

    assert resp.status_code == 400
    assert resp.get_json() == {"error": "invalid genre"}
    assert captured.get("recorded", []) == []


def test_checker_connection_error_returns_502_not_recorded(monkeypatch):
    captured = {}
    _install_record_call(monkeypatch, captured)
    failing = _FakeConn(errors=[ConnectionResetError("connection refused")] * app_module.CHECKER_MAX_ATTEMPTS)
    _use_fake_connections(monkeypatch, [failing, failing, failing])

    resp = app_module.app.test_client().post("/api/free_rhyme", json={"lines": ["a"]})

    assert resp.status_code == 502
    assert "checker" in resp.get_json()["error"]
    assert captured.get("recorded", []) == []
    # 重试用尽：同一连接被反复请求后丢弃
    assert len(failing.requests) == app_module.CHECKER_MAX_ATTEMPTS


def test_connection_is_reused_across_requests(monkeypatch):
    """同一线程连续两次请求只建连一次——这是压掉跨境握手成本的关键。"""
    captured = {}
    _install_record_call(monkeypatch, captured)
    conn = _FakeConn(responses=[_FakeResp(b"[]"), _FakeResp(b"[]")])
    _use_fake_connections(monkeypatch, [conn])

    client = app_module.app.test_client()
    assert client.get("/api/rhyme/list?book=Pingshuiyun").status_code == 200
    assert client.get("/api/rules/list?genre=Shi").status_code == 200

    assert len(_FakeConn.instances) == 1
    assert len(conn.requests) == 2


def test_broken_connection_is_retried_once_then_succeeds(monkeypatch):
    """长连接被中间设备回收时应静默重连重试，而不是把 502 抛给浏览器。"""
    captured = {}
    _install_record_call(monkeypatch, captured)
    stale = _FakeConn(errors=[BrokenPipeError("stale keep-alive")])
    fresh = _FakeConn(responses=[_FakeResp(b'{"is_valid": true}')])
    _use_fake_connections(monkeypatch, [stale, fresh])

    resp = app_module.app.test_client().post("/api/validate_meter", json={"poem_text": "x"})

    assert resp.status_code == 200
    assert resp.get_json() == {"is_valid": True}
    assert len(_FakeConn.instances) == 2
    assert captured["recorded"] == [("api", "/api/validate_meter:book=Pingshuiyun")]


def test_falls_back_to_secondary_endpoint(monkeypatch):
    """主用端点是同机 checker；它挂掉时应回退到远端，而不是直接 502。"""
    monkeypatch.setattr(app_module, "_CHECKER_ENDPOINTS", [
        app_module.urlsplit("http://127.0.0.1:5051"),
        app_module.urlsplit("https://checker.example"),
    ])
    captured = {}
    _install_record_call(monkeypatch, captured)
    monkeypatch.setattr(
        app_module.http.client, "HTTPConnection",
        lambda *a, **kw: _FakeConn(errors=[ConnectionRefusedError("refused")]),
    )
    fallback = _FakeConn(responses=[_FakeResp(b'{"is_valid": true}')])
    monkeypatch.setattr(app_module.http.client, "HTTPSConnection", lambda *a, **kw: fallback)

    resp = app_module.app.test_client().post("/api/validate_meter", json={"poem_text": "x"})

    assert resp.status_code == 200
    assert resp.get_json() == {"is_valid": True}
    assert len(fallback.requests) == 1
    assert captured["recorded"] == [("api", "/api/validate_meter:book=Pingshuiyun")]


def test_timeouts_are_bounded_well_under_the_old_30s():
    """建连超时必须远短于原来的 30s，最坏总耗时也要留在 nginx 65s 之内。"""
    assert app_module.CHECKER_CONNECT_TIMEOUT <= 10
    assert app_module.CHECKER_MAX_ATTEMPTS >= 2
    worst = app_module.CHECKER_MAX_ATTEMPTS * (app_module.CHECKER_CONNECT_TIMEOUT + app_module.CHECKER_READ_TIMEOUT)
    assert worst < 60


@pytest.mark.parametrize("configured, expected_target", [
    # 裸 checker 域名：保持既有行为
    ("https://checker.sjtuguoxue.space", "/api/validate_meter"),
    # 国内入口（Nginx 剥离 /__checker 后反代 checker）。CHECKER_URL 可能带末尾
    # /api（3.2.0/3.2.1 的 Android 打包值），也可能只带 /__checker 前缀。
    ("https://shi.sjtuguoxue.space/__checker", "/__checker/api/validate_meter"),
    ("https://shi.sjtuguoxue.space/__checker/", "/__checker/api/validate_meter"),
    ("https://shi.sjtuguoxue.space/__checker/api", "/__checker/api/validate_meter"),
    ("https://shi.sjtuguoxue.space/__checker/api/", "/__checker/api/validate_meter"),
    ("https://gateway.example/prefix", "/prefix/api/validate_meter"),
])
def test_checker_url_path_prefix_is_not_doubled(monkeypatch, configured, expected_target):
    """CHECKER_URL 的路径前缀必须保留，但末尾 /api 不能再和 /api/... 叠成 /api/api。"""
    monkeypatch.setattr(
        app_module, "_CHECKER_ENDPOINTS", [app_module.urlsplit(configured)],
    )
    captured = {}
    _install_record_call(monkeypatch, captured)
    conn = _FakeConn(responses=[_FakeResp(b'{"is_valid": true}')])
    _use_fake_connections(monkeypatch, [conn])

    resp = app_module.app.test_client().post(
        "/api/validate_meter",
        json={"poem_text": "x", "genre": "Shi", "rhyme_book_name": "Pingshuiyun"},
    )

    assert resp.status_code == 200
    assert conn.requests[0]["target"] == expected_target
    assert "/api/api/" not in conn.requests[0]["target"]


def test_checker_url_prefix_applies_to_query_strings(monkeypatch):
    """带 query 的查字请求同样要带上前缀，并且 query 编码不变。"""
    monkeypatch.setattr(
        app_module, "_CHECKER_ENDPOINTS",
        [app_module.urlsplit("https://shi.sjtuguoxue.space/__checker/api")],
    )
    captured = {}
    _install_record_call(monkeypatch, captured)
    conn = _FakeConn(responses=[_FakeResp('{"char": "中"}'.encode())])
    _use_fake_connections(monkeypatch, [conn])

    resp = app_module.app.test_client().get("/api/char/lookup?char=%E4%B8%AD&book=Pingshuiyun")

    assert resp.status_code == 200
    assert conn.requests[0]["target"] == (
        "/__checker/api/char/lookup?char=%E4%B8%AD&book=Pingshuiyun"
    )


def test_checker_keepalive_uses_prefixed_target(monkeypatch):
    """保活探针以前绕过请求路径拼接；带接入前缀的入口必须同样能探活。"""
    monkeypatch.setattr(
        app_module, "_CHECKER_ENDPOINTS",
        [app_module.urlsplit("https://shi.sjtuguoxue.space/__checker/api")],
    )
    conn = _FakeConn(responses=[_FakeResp(b'{}')])
    _use_fake_connections(monkeypatch, [conn])

    assert app_module._CHECKER_CLIENT.warm() is True
    assert conn.requests[0]["target"] == (
        "/__checker/api/char/lookup?char=%E4%B8%80&book=Pingshuiyun"
    )


def test_fallback_endpoint_gets_its_own_path_prefix(monkeypatch):
    """主用不可用时，回退端点也按自己的路径前缀拼接，而不是沿用主用配置。"""
    monkeypatch.setattr(app_module, "_CHECKER_ENDPOINTS", [
        app_module.urlsplit("http://127.0.0.1:5051"),
        app_module.urlsplit("https://shi.sjtuguoxue.space/__checker"),
    ])
    captured = {}
    _install_record_call(monkeypatch, captured)
    monkeypatch.setattr(
        app_module.http.client, "HTTPConnection",
        lambda *a, **kw: _FakeConn(errors=[ConnectionRefusedError("refused")]),
    )
    fallback = _FakeConn(responses=[_FakeResp(b'{"is_valid": true}')])
    monkeypatch.setattr(app_module.http.client, "HTTPSConnection", lambda *a, **kw: fallback)

    resp = app_module.app.test_client().post("/api/validate_meter", json={"poem_text": "x"})

    assert resp.status_code == 200
    assert fallback.requests[0]["target"] == "/__checker/api/validate_meter"
