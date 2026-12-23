"""
Android 端 Flask 启动脚本

由 MainActivity.kt 通过 Chaquopy 调用 start(base_dir)。
- 设置配置目录环境变量
- 埋点本地落盘 + 直连源站补发（离线不丢，绕开 Vercel 回源）
- 导入主 app 并添加前端静态文件服务
- 启动 Flask 本地服务器
"""

import json
import os
import ssl
import sys
import threading
import types
import urllib.error
import urllib.request


def start(base_dir):
    """启动 Flask 服务器，base_dir 为提取后的资源根目录。"""

    config_dir = os.path.join(base_dir, "config")
    frontend_dir = os.path.join(base_dir, "frontend")

    # 1. 环境变量 —— 必须在 import app 之前设置
    os.environ["FANGCUN_CONFIG_DIR"] = config_dir
    # checker 走 coco2 的国内入口（Nginx /__checker/ → 本机 checker）：直连 Vercel 的
    # checker 跨境建连 1–20s，校验与查字都会卡；本机入口不可用时回退 Vercel。
    # 这里只给路径前缀，app.py 的透传路径自带 /api/，不要再拼一份（否则 /api/api）。
    os.environ.setdefault("CHECKER_URL", "https://shi.sjtuguoxue.space/__checker")
    os.environ.setdefault("CHECKER_FALLBACK_URL", "https://checker.sjtuguoxue.space")

    # 2. SSL 上下文（词典代理与埋点补发共用）
    _ssl_ctx = ssl.create_default_context()
    try:
        import certifi
        _ssl_ctx.load_verify_locations(certifi.where())
    except Exception:
        _ssl_ctx.check_hostname = False
        _ssl_ctx.verify_mode = ssl.CERT_NONE

    # 3. 埋点：本地队列 + 后台补发
    #    直连源站（不经 write.sjtuguoxue.space 的 Vercel 回源），
    #    事件先落盘再发送，离线/回源失败都留到下次。
    from event_queue import EventQueue
    _remote_url = "https://shi.sjtuguoxue.space/__shiva"
    event_queue = EventQueue(os.path.join(base_dir, "data", "event_queue.jsonl"))
    flush_signal = threading.Event()

    def _post(item):
        payload = json.dumps({
            "source": item.get("source", "android"),
            "route": item.get("route", ""),
        }).encode()
        req = urllib.request.Request(
            f"{_remote_url}/api/_ping",
            data=payload,
            headers={"Content-Type": "application/json"},
        )
        try:
            with urllib.request.urlopen(req, timeout=6, context=_ssl_ctx) as resp:
                return 200 <= resp.status < 300
        except urllib.error.HTTPError as e:
            # 4xx 是服务端明确拒绝（如事件名单未上线），重试也不会成功，丢弃该条
            if 400 <= e.code < 500 and e.code not in (408, 429):
                return True
            return False

    def _flush_forever():
        backoff = 3
        while True:
            try:
                sent, remaining = event_queue.drain(_post)
            except Exception:
                sent, remaining = 0, 1
            if sent:
                backoff = 3
                if remaining == 0:
                    flush_signal.wait(timeout=backoff)
                    flush_signal.clear()
                continue
            flush_signal.wait(timeout=backoff)
            flush_signal.clear()
            backoff = min(backoff * 2, 300)

    threading.Thread(target=_flush_forever, daemon=True).start()

    # 4. 注入 api_keys 桩模块：统计写入本地队列，由上面的线程补发
    stub = types.ModuleType("api_keys")

    def _record_call(source, route):
        try:
            event_queue.enqueue(source, route)
        except Exception:
            return
        flush_signal.set()

    stub.record_call = _record_call
    stub.get_route_stats = lambda date=None: []
    sys.modules["api_keys"] = stub

    # 5. 导入 Flask app（触发数据加载）
    from app import app

    # 6. 添加前端静态文件服务
    from flask import send_from_directory, request, Response

    # 覆盖 CSP：Android 端允许 data: URL（canvas 导出预览）和 blob:
    # connect-src 需放行源站及联句 WSS；img-src 放行 https: 以加载南洋吟游头像
    @app.after_request
    def relax_csp_for_android(response):
        response.headers["Content-Security-Policy"] = (
            "default-src 'self' data: blob:; "
            "connect-src 'self' https://shi.sjtuguoxue.space wss://shi.sjtuguoxue.space https://checker.sjtuguoxue.space; "
            "style-src 'self' 'unsafe-inline'; "
            "script-src 'self' 'unsafe-inline'; "
            "img-src 'self' data: blob: https:"
        )
        return response

    # 代理外部诗词库 API（Android WebView 无法携带正确 Referer）

    @app.route("/proxy/poems/<path:subpath>")
    def _proxy_poems(subpath):
        url = f"https://shi.sjtuguoxue.space/api/{subpath}"
        if request.query_string:
            url += f"?{request.query_string.decode()}"
        req = urllib.request.Request(url, headers={
            "Referer": "https://write.sjtuguoxue.space/",
        })
        try:
            with urllib.request.urlopen(req, timeout=10, context=_ssl_ctx) as resp:
                data = resp.read()
                return Response(data, status=resp.status,
                                content_type=resp.headers.get("Content-Type", "application/json"))
        except Exception as e:
            return Response(str(e), status=502)

    @app.route("/api/_proxy/submit", methods=["POST"])
    def _proxy_submit():
        import json
        body = request.get_json(force=True, silent=True) or {}
        data = json.dumps(body).encode()
        auth = request.headers.get("Authorization", "")
        try:
            req = urllib.request.Request(
                "https://sjtuguoxue.space/api/submit/",
                data=data,
                headers={"Content-Type": "application/json", "Authorization": auth},
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=15, context=_ssl_ctx) as resp:
                body = resp.read()
                return Response(body, status=resp.status, content_type="application/json")
        except urllib.error.HTTPError as e:
            body = e.read()
            return Response(body, status=e.code, content_type="application/json")
        except Exception as e:
            return Response(json.dumps({"ok": False, "error": str(e)}), status=502, content_type="application/json")

    @app.route("/")
    def _android_index():
        return send_from_directory(frontend_dir, "index.html")

    @app.route("/<path:path>")
    def _android_static(path):
        filepath = os.path.join(frontend_dir, path)
        if os.path.isfile(filepath):
            return send_from_directory(frontend_dir, path)
        return send_from_directory(frontend_dir, "index.html")

    # 7. 启动
    print(f"[Android] Flask 启动于 http://127.0.0.1:5050")
    app.run(host="127.0.0.1", port=5050, debug=False, use_reloader=False)
