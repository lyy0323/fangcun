#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
南洋吟游·诗词创作画布 — Flask 后端
用法: python app.py
端口: 5050

音韵检测由独立服务提供（默认 checker.sjtuguoxue.space，可通过 CHECKER_URL 配置）。
本服务负责：释义查询、词库搜索、典故、统计、埋点。
"""

import http.client
import json, os, sys, hashlib, socket, ssl, threading, time
from datetime import datetime, timezone, timedelta
from urllib.parse import quote, urlsplit

from flask import Flask, request, jsonify, g, redirect
from flask_cors import CORS
from flask_limiter import Limiter
from flask_limiter.util import get_remote_address

# ============================================================================
# 可选模块：统计/埋点（无 DB 时静默跳过）
# ============================================================================

try:
    from api_keys import record_call, get_route_stats
    _STATS_AVAILABLE = True
except Exception:
    _STATS_AVAILABLE = False
    def record_call(source, route): pass
    def get_route_stats(date=None): return []

_UTC8 = timezone(timedelta(hours=8))


def _record_call_safely(source, route):
    """统计故障不阻断创作或客户端埋点。"""
    try:
        record_call(source, route)
    except Exception:
        app.logger.warning("Call statistics write failed", exc_info=True)

# ============================================================================
# 初始化
# ============================================================================

app = Flask(__name__)
CORS(app, resources={r"/api/*": {"origins": "*"}})

# --- 限流（默认关闭，设置 RATELIMIT_ENABLED=1 开启）---
_RATELIMIT_ENABLED = os.environ.get("RATELIMIT_ENABLED", "0") == "1"
limiter = Limiter(
    get_remote_address,
    app=app,
    default_limits=["60 per minute"] if _RATELIMIT_ENABLED else [],
    storage_uri="memory://",
)
if not _RATELIMIT_ENABLED:
    limiter.enabled = False

VALID_MODES = {"head", "tail", "pair", "tongwei"}
MAX_PARAM_LENGTH = 2000

CFG = os.environ.get("FANGCUN_CONFIG_DIR", "static/config")

print("[App] 加载数据 ...")

with open(f"{CFG}/t2s_map.json", "r") as f:
    T2S_MAP = json.load(f)

import dict_db

print(f"[App] 就绪: 词库→{'SQLite' if os.environ.get('DICT_SQLITE_PATH') else 'DB' if dict_db.POSTGRES_URL else 'JSON'}, "
      f"限流→{'开' if _RATELIMIT_ENABLED else '关'}, "
      f"统计→{'开' if _STATS_AVAILABLE else '关'}")

# ============================================================================
# 中间件
# ============================================================================

@app.before_request
def validate_input():
    """输入校验（无认证）"""
    if not request.path.startswith("/api/"):
        return None
    for val in request.args.values():
        if len(val) > MAX_PARAM_LENGTH:
            return jsonify({"error": f"参数长度超限 (最大 {MAX_PARAM_LENGTH} 字符)"}), 400
    if request.is_json and request.content_length and request.content_length > 50000:
        return jsonify({"error": "请求体过大 (最大 50KB)"}), 400
    mode = request.args.get("mode")
    if mode and mode not in VALID_MODES:
        return jsonify({"error": f"无效模式: {mode}，可选: {', '.join(sorted(VALID_MODES))}"}), 400
    return None


@app.after_request
def track_api_call(response):
    """记录 API 调用统计（可选）。

    视图可通过 g.stats_route 覆盖统计路由，用于带维度的统计
    （例如 /api/validate_meter:book=Pingshuiyun），避免同一端点被混在一起。
    """
    if _STATS_AVAILABLE and request.path.startswith("/api/") and not request.path.startswith("/api/_") and not request.path.startswith("/api/stats/") and response.status_code < 400:
        _record_call_safely("api", getattr(g, "stats_route", None) or request.path)
    return response


@app.after_request
def add_security_headers(response):
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["X-XSS-Protection"] = "1; mode=block"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    return response


# ============================================================================
# 辅助函数
# ============================================================================

def _t2s(ch: str) -> str:
    return T2S_MAP.get(ch, ch)

def _lookup_definitions(ch: str):
    defs = dict_db.lookup_definitions(ch)
    if defs:
        return defs
    simplified = _t2s(ch)
    if simplified != ch:
        return dict_db.lookup_definitions(simplified)
    return None

def _lookup_sg_definitions(ch: str):
    defs = dict_db.lookup_sg_definitions(ch)
    if defs:
        return defs
    simplified = _t2s(ch)
    if simplified != ch:
        return dict_db.lookup_sg_definitions(simplified)
    return None

# ============================================================================
# API 路由
# ============================================================================

@app.route("/api/_health")
@limiter.exempt
def health():
    try:
        return jsonify({"ok": True, "dictionary": dict_db.check_health()})
    except Exception:
        app.logger.exception("Dictionary readiness check failed")
        return jsonify({"ok": False, "error": "词库暂不可用"}), 503

# ---------- GET /api/char/definitions ----------

@app.route("/api/char/definitions")
def char_definitions():
    ch = request.args.get("char", "")
    defs = _lookup_definitions(ch)
    sg_defs = _lookup_sg_definitions(ch)
    return jsonify({
        "char": ch,
        "definitions": defs or [],
        "sg_definitions": sg_defs or [],
    })

# ---------- GET /api/dictionary/search ----------

@app.route("/api/dictionary/search")
def dict_search():
    term_raw = request.args.get("term", "")
    term = ''.join(_t2s(c) for c in term_raw)
    mode = request.args.get("mode", "head")
    length = request.args.get("length", "2")
    tone = request.args.get("tone", "all")

    if mode == "pair":
        result = dict_db.lookup_pairs(term)
    elif mode == "tongwei":
        result = dict_db.lookup_tongwei(term)
    elif mode in ("head", "tail"):
        result = dict_db.lookup_phrases(term, mode, length, tone)
    else:
        return jsonify({"error": f"无效模式: {mode}"}), 400

    limit = request.args.get("limit")
    offset = request.args.get("offset")
    if isinstance(result, list) and (limit is not None or offset is not None):
        o = int(offset) if offset else 0
        if limit is not None:
            result = result[o:o + int(limit)]
        else:
            result = result[o:]

    return jsonify(result)

# ---------- GET /api/dictionary/allusion ----------

def _sort_allusion_results(entries: list, term: str) -> list:
    def score(entry):
        w = entry["w"]
        exact = 0 if w == term else 1
        pos = w.find(term) if term in w else len(w)
        length = len(w) if len(w) <= 4 else len(w) + 2
        rc = -min(entry.get("rc", 0), 20)
        return (exact, pos, length, rc)
    return sorted(entries, key=score)

@app.route("/api/dictionary/allusion")
def allusion_search():
    term_raw = request.args.get("term", "")
    term = ''.join(_t2s(c) for c in term_raw)
    limit = min(int(request.args.get("limit", "60")), 200)

    if not term:
        return jsonify([])

    entries = dict_db.lookup_allusions(term, limit)
    entries = _sort_allusion_results(entries, term)
    return jsonify(entries[:limit])

# ============================================================================
# 文档 & 统计
# ============================================================================

@app.route("/docs")
@limiter.exempt
def docs():
    return app.send_static_file("docs.html")

# ---------- 前端埋点（可选）----------

VALID_EVENTS = {
    'export_image', 'copy_image', 'copy_text',
    'create_board', 'delete_board', 'switch_board',
    'import_poem', 'import_boards', 'export_boards', 'import_ciyun',
    'create_folder', 'delete_folder', 'rename_folder', 'sort_folder', 'move_board',
    'add_inspiration', 'toggle_immersive',
    'switch_rhyme_book', 'select_rhyme_category',
    'add_section', 'delete_section', 'move_section',
    'save_image', 'long_press_image', 'switch_theme',
    'fill_date', 'switch_date_format', 'fill_preface', 'fill_footnote', 'fill_author',
    'upload_attempt', 'upload_poem',
    'onboarding_show', 'onboarding_done', 'onboarding_skip',
    'open_ref',
    # 参考站（/ref/*）埋点
    'ref_view', 'ref_back_to_app', 'ref_nav',
    'ref_char_lookup', 'ref_cipai_search', 'ref_cipai_open', 'ref_tutorial_section',
    # 联句协同埋点
    'collab_entry', 'collab_create', 'collab_share',
    'collab_join', 'collab_join_fail',
    'collab_first_write', 'collab_add_couplet', 'collab_lock_blocked',
    'collab_archive', 'collab_archive_save',
}

@app.route("/api/_ping", methods=["POST"])
def api_ping():
    """补齐一条已格式化的统计记录（本地队列补发用）。

    Android 端把事件先写本地队列，联网后按原 route 字符串补发到这里，
    因此这里同时接受 `/api/...` 调用记录与 `_event:...` 事件记录。
    """
    data = request.get_json(force=True)
    source = data.get("source", "android")
    if source not in ("frontend", "android"):
        source = "android"
    route = data.get("route", "")
    if route.startswith("_event:"):
        event = route.split(":")[1] if ":" in route[7:] else route[7:]
        if event not in VALID_EVENTS:
            return jsonify({"error": "invalid event"}), 400
    elif route.startswith("/api/"):
        if route.startswith("/api/_"):
            return jsonify({"error": "invalid route"}), 400
    else:
        return jsonify({"error": "invalid route"}), 400
    _record_call_safely(source, route)
    return jsonify({"ok": True})

@app.route("/api/_track", methods=["POST"])
def track_event():
    data = request.get_json(force=True)
    event = data.get("event", "")
    if event not in VALID_EVENTS:
        return jsonify({"error": "invalid event"}), 400
    props = data.get("props", {})
    if not isinstance(props, dict):
        props = {}
    parts = [f"_event:{event}"]
    for k, v in sorted(props.items()):
        # 作者名等自由文本可能含分隔符，替换掉以免破坏 route 的 k=v / ":" 解析
        parts.append(f"{k}={str(v).replace(':', ' ').replace('=', ' ')}")
    route = ":".join(parts)
    source = data.get("source", "frontend")
    if source not in ("frontend", "android"):
        source = "frontend"
    _record_call_safely(source, route)
    return jsonify({"ok": True})

# ---------- 统计端点 ----------

@app.route("/api/stats/summary")
@limiter.exempt
def stats_summary():
    date = request.args.get("date")
    if not date:
        date = datetime.now(_UTC8).strftime("%Y-%m-%d")
    rows = get_route_stats(date)

    total_api_calls = 0
    total_events = 0
    north_star_events = {
        "export_image": 0,
        "copy_image": 0,
        "copy_text": 0,
    }
    api_calls = {}
    events = {}
    sources = {}

    for r in rows:
        route, count, source = r["route"], r["call_count"], r["source"]
        # checker 透传端点统一视为 api 来源（后端调用），
        # 与前端事件埋点分离、不重复计入其他来源桶
        if route in CHECKER_PROXY_ROUTES:
            source = "api"
        sources[source] = sources.get(source, 0) + count

        if route.startswith("_event:"):
            total_events += count
            event_name = route.split(":")[1] if ":" in route[7:] else route[7:]
            events[event_name] = events.get(event_name, 0) + count
            if event_name in north_star_events:
                north_star_events[event_name] += count
        else:
            total_api_calls += count
            short = route.replace("/api/", "", 1) if route.startswith("/api/") else route
            # 维度后缀（如 validate_meter:book=Pingshuiyun）在汇总里合回主路由，
            # 保持既有响应结构；逐维度的明细请用 /api/_stats/routes。
            short = short.split(":", 1)[0]
            api_calls[short] = api_calls.get(short, 0) + count

    def _sorted_desc(d):
        return dict(sorted(d.items(), key=lambda x: x[1], reverse=True))

    return jsonify({
        "date": date,
        **north_star_events,
        "north_star_total": sum(north_star_events.values()),
        "total_api_calls": total_api_calls,
        "total_events": total_events,
        "api_calls": _sorted_desc(api_calls),
        "events": _sorted_desc(events),
        "sources": _sorted_desc(sources),
    })


@app.route("/api/_stats/routes")
@limiter.exempt
def stats_routes():
    date = request.args.get("date")
    return jsonify(get_route_stats(date))

@app.route("/api/_stats/keys")
@limiter.exempt
def stats_keys():
    return jsonify([])

@app.route("/dashboard")
@limiter.exempt
def dashboard():
    return app.send_static_file("dashboard.html")

# ---------- 音韵检测代理（→ checker 服务）----------
# 前端对 checker 端点的调用统一经本服务透传，使调用量计入后端统计：
#   - 生产 Web（Vercel）不再于边缘直接转发到 checker（见 vercel.json）
#   - Android 经本地 Flask 透传（原本直连远程 checker，调用量丢失）
# 透传路由走 track_api_call 统计（/api/* 且非 /api/_，状态 < 400）。

CHECKER_URL = os.environ.get("CHECKER_URL", "https://checker.sjtuguoxue.space")
# 主用可以在同机跑一份 checker（127.0.0.1:5051）：跨境链路单次请求 0.4–20s，本机回环 2–3ms。
# 远端保留为回退端点——本机 checker 不可用时仍能校验，只是慢一点，而不是直接 502。
CHECKER_FALLBACK_URL = os.environ.get("CHECKER_FALLBACK_URL", "")
_CHECKER_ENDPOINTS = [urlsplit(u) for u in (CHECKER_URL, CHECKER_FALLBACK_URL) if u]

# 每个端点一条长连接：建连实测 1–20s 且会丢 SYN，并发握手更糟（6 个并发里出现过 24s
# 和两次 45s 建连失败），而单次请求只要 0.3–1s。所以串行复用 + 短超时重试 + 后台保活，
# 把建连代价摊到一次，而不是每个请求、每条线程各一次。
CHECKER_CONNECT_TIMEOUT = float(os.environ.get("CHECKER_CONNECT_TIMEOUT", "5"))
CHECKER_READ_TIMEOUT = float(os.environ.get("CHECKER_READ_TIMEOUT", "12"))
CHECKER_MAX_ATTEMPTS = max(1, int(os.environ.get("CHECKER_MAX_ATTEMPTS", "3")))
CHECKER_IDLE_LIMIT = float(os.environ.get("CHECKER_IDLE_LIMIT", "40"))
# 保活间隔（秒），0 关闭。开启后启动即预热，之后定时 ping，避免空闲被中间设备回收。
CHECKER_KEEPALIVE_SECONDS = float(os.environ.get("CHECKER_KEEPALIVE_SECONDS", "0"))
CHECKER_PING_TARGET = "/api/char/lookup?char=%E4%B8%80&book=Pingshuiyun"

# checker 透传端点：统计归一为 api 来源（后端调用），不计入前端事件/其他来源桶
CHECKER_PROXY_ROUTES = {
    "/api/validate_meter", "/api/free_rhyme",
    "/api/rhyme/lookup", "/api/rhyme/list",
    "/api/rules/list", "/api/char/lookup",
}

# 韵书参数（与 /docs 一致）；validate_meter 的调用统计按此维度下拆
VALID_RHYME_BOOKS = {
    "Pingshuiyun", "Cilinzhengyun", "Zhonghua_Tongyun",
    "ShangguyunShijing", "ShangguyunChuci",
}

_checker_tls = None
_checker_tls_lock = threading.Lock()


def _checker_ssl_context():
    """Android/部分环境需要 certifi 根证书；不可用时退回系统默认。"""
    global _checker_tls
    if _checker_tls is None:
        with _checker_tls_lock:
            if _checker_tls is None:
                try:
                    import certifi
                    _checker_tls = ssl.create_default_context(cafile=certifi.where())
                except Exception:
                    _checker_tls = ssl.create_default_context()
    return _checker_tls


def _checker_keepalive(sock):
    """开启 TCP keepalive，让中间设备别把长连接悄悄回收。"""
    try:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_KEEPALIVE, 1)
        for name, value in (("TCP_KEEPIDLE", 30), ("TCP_KEEPINTVL", 10), ("TCP_KEEPCNT", 3)):
            option = getattr(socket, name, None)
            if option is not None:
                sock.setsockopt(socket.IPPROTO_TCP, option, value)
    except Exception:
        pass


def _checker_path_prefix(endpoint) -> str:
    """CHECKER_URL 的路径前缀（统一为「后面续接 /api/...」的形态）。

    CHECKER_URL 可以是裸源（https://checker...），也可以是带反代前缀的入口
    （.../__checker 或 .../__checker/api）。端点路径末尾的 /api 与透传路径
    自带的 /api 重复，先去重；否则会得到 /__checker/api/api/... 而 404。
    """
    prefix = (endpoint.path or "").rstrip("/")
    if prefix.endswith("/api"):
        prefix = prefix[:-4]
    return prefix


def _checker_request_target(endpoint, target: str) -> str:
    return _checker_path_prefix(endpoint) + target


class _CheckerClient:
    """到 checker 的唯一长连接。

    这条链路的瓶颈是建连而不是带宽：单次请求 0.3–1s，建连却可能 1–20s，并发建连
    还会互相拖累。所以全局共享一条连接，用锁串行化请求；空闲过久或连接被回收时
    才重建一次。串行的代价（每次约 0.4s）远小于并发握手的代价（10–40s）。
    """

    def __init__(self):
        self._lock = threading.Lock()
        self._conn = None
        self._target = None  # 当前连接对应的端点
        self._used_at = 0.0

    # --- 以下方法调用方需持 self._lock ---
    def _drop_locked(self):
        conn = self._conn
        self._conn = None
        self._target = None
        if conn is not None:
            try:
                conn.close()
            except Exception:
                pass

    def _connect_locked(self, endpoint):
        if endpoint.scheme == "https":
            conn = http.client.HTTPSConnection(
                endpoint.hostname, endpoint.port or 443,
                timeout=CHECKER_CONNECT_TIMEOUT, context=_checker_ssl_context(),
            )
        else:
            conn = http.client.HTTPConnection(
                endpoint.hostname, endpoint.port or 80, timeout=CHECKER_CONNECT_TIMEOUT,
            )
        conn.connect()
        if conn.sock is not None:
            conn.sock.settimeout(CHECKER_READ_TIMEOUT)
            _checker_keepalive(conn.sock)
        self._target = endpoint
        return conn

    def _ensure_locked(self, endpoint):
        if self._conn is not None and (
            self._target != endpoint or time.time() - self._used_at > CHECKER_IDLE_LIMIT
        ):
            self._drop_locked()  # 换端点或空闲过久（多半已被中间设备静默回收）
        if self._conn is None:
            self._conn = self._connect_locked(endpoint)
        return self._conn

    def _attempt(self, endpoint, method, target, body, headers, attempts):
        target = _checker_request_target(endpoint, target)
        last_error = None
        for attempt in range(attempts):
            try:
                conn = self._ensure_locked(endpoint)
                conn.request(method, target, body=body, headers=headers)
                resp = conn.getresponse()
                payload = resp.read()
                if resp.will_close:
                    self._drop_locked()
                else:
                    self._used_at = time.time()
                return resp.status, resp.getheader("Content-Type") or "application/json", payload
            except Exception as exc:  # 建连/握手/读超时、对端关闭长连接
                last_error = exc
                self._drop_locked()
                if attempt + 1 < attempts:
                    time.sleep(0.3 * (attempt + 1))
        raise last_error

    def request(self, method: str, target: str, body=None, content_type: str = "application/json", attempts=None):
        """依次尝试主用端点与回退端点，返回 (status, content_type, payload)。

        统计口径不受影响：调用方只在拿到 <400 的响应时才会被 after_request 计入。
        """
        headers = {
            "Content-Type": content_type,
            "Accept": "application/json",
            "Connection": "keep-alive",
        }
        last_error = None
        with self._lock:
            for index, endpoint in enumerate(_CHECKER_ENDPOINTS):
                # 主用按配置重试；回退端点只试一次，别把延迟叠到浏览器无法容忍
                tries = max(1, attempts) if attempts is not None else CHECKER_MAX_ATTEMPTS
                if index > 0:
                    tries = 1
                try:
                    return self._attempt(endpoint, method, target, body, headers, tries)
                except Exception as exc:
                    last_error = exc
        raise last_error

    def warm(self) -> bool:
        """预热/保活主用端点：失败无妨，下一次再试。"""
        headers = {"Accept": "application/json", "Connection": "keep-alive"}
        try:
            with self._lock:
                self._attempt(_CHECKER_ENDPOINTS[0], "GET", CHECKER_PING_TARGET, None, headers, 1)
            return True
        except Exception:
            return False


_CHECKER_CLIENT = _CheckerClient()


def _checker_keepalive_loop(interval: float):
    while True:
        _CHECKER_CLIENT.warm()
        time.sleep(interval)


if CHECKER_KEEPALIVE_SECONDS > 0:
    threading.Thread(
        target=_checker_keepalive_loop, args=(CHECKER_KEEPALIVE_SECONDS,),
        name="checker-keepalive", daemon=True,
    ).start()


def _proxy_checker(path: str):
    target = path
    if request.query_string:
        # 入站 query 可能含未转义的非 ASCII（浏览器已转义，但 curl/CLI 可能直传中文），
        # 统一百分号编码；safe 保留 = & 与已存在的 %XX 序列（避免二次编码）。
        target += "?" + quote(request.query_string.decode(), safe="=&%")
    body = request.get_data() if request.method in ("POST", "PUT", "PATCH") else None
    try:
        status, content_type, payload = _CHECKER_CLIENT.request(
            request.method, target, body=body,
            content_type=request.headers.get("Content-Type", "application/json"),
        )
    except Exception as e:
        return jsonify({"error": f"checker 请求失败: {e}"}), 502
    return app.response_class(payload, status=status, mimetype=content_type)


@app.route("/api/validate_meter", methods=["POST"])
@limiter.exempt
def proxy_validate_meter():
    # 统计维度：把韵书参数带进统计路由，dashboard 可据此下拆；
    # 省略该参数时 checker 按 Pingshuiyun 处理（见 /docs），这里保持一致口径。
    payload = request.get_json(silent=True)
    book = payload.get("rhyme_book_name") if isinstance(payload, dict) else None
    book = str(book or "").strip()
    if book == "Shangguyun":
        book = "ShangguyunShijing"
    if not book:
        book = "Pingshuiyun"
    elif book not in VALID_RHYME_BOOKS:
        book = "Other"
    g.stats_route = f"/api/validate_meter:book={book}"
    return _proxy_checker("/api/validate_meter")


@app.route("/api/free_rhyme", methods=["POST"])
@limiter.exempt
def proxy_free_rhyme():
    return _proxy_checker("/api/free_rhyme")


@app.route("/api/rhyme/lookup")
@limiter.exempt
def proxy_rhyme_lookup():
    return _proxy_checker("/api/rhyme/lookup")


@app.route("/api/rhyme/list")
@limiter.exempt
def proxy_rhyme_list():
    return _proxy_checker("/api/rhyme/list")


@app.route("/api/rules/list")
@limiter.exempt
def proxy_rules_list():
    return _proxy_checker("/api/rules/list")


@app.route("/api/char/lookup")
@limiter.exempt
def proxy_char_lookup():
    return _proxy_checker("/api/char/lookup")


# ---------- 上传代理（绕过 CORS）----------

@app.route("/api/_proxy/submit", methods=["POST"])
@limiter.exempt
def proxy_submit():
    import urllib.request
    body = request.get_json(force=True, silent=True) or {}
    print(f"[proxy_submit] body: {json.dumps(body, ensure_ascii=False)[:500]}, content_length: {request.content_length}")
    data = json.dumps(body).encode()
    auth = request.headers.get("Authorization", "")
    try:
        req = urllib.request.Request(
            "https://sjtuguoxue.space/api/submit/",
            data=data,
            headers={"Content-Type": "application/json", "Authorization": auth},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=30) as resp:
            result = resp.read()
            return app.response_class(result, status=resp.status, mimetype="application/json")
    except urllib.error.HTTPError as e:
        result = e.read()
        return app.response_class(result, status=e.code, mimetype="application/json")
    except Exception as e:
        return jsonify({"ok": False, "error": str(e)}), 502

# ============================================================================
# APK 下载代理（可选，需配置 CDN_AUTH_KEY）
# ============================================================================

def _sign_cdn_url(path: str, key: str, domain: str, expire_sec: int = 3600) -> str:
    ts = int(time.time()) + expire_sec
    rand = os.urandom(16).hex()
    uid = "0"
    s = f"{path}-{ts}-{rand}-{uid}-{key}"
    h = hashlib.md5(s.encode()).hexdigest()
    return f"{domain}{path}?auth_key={ts}-{rand}-{uid}-{h}"

@app.route("/download/android")
@limiter.exempt
def download_android():
    cdn_domain = os.environ.get("CDN_DOMAIN", "").strip()
    apk_path = os.environ.get("APK_PATH", "").strip()
    cdn_key = os.environ.get("CDN_AUTH_KEY", "").strip()
    if not cdn_key or not cdn_domain:
        return "Download not configured", 503
    url = _sign_cdn_url(apk_path, cdn_key, cdn_domain, expire_sec=3600)
    return redirect(url)

# ============================================================================
# 入口
# ============================================================================

if __name__ == "__main__":
    app.run(host="0.0.0.0", port=5050, debug=False)
