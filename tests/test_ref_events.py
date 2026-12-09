"""参考站（/ref/*）埋点事件：/api/_track 白名单放行 + props 拼进 route。

参考站静态页由 gen-ref.mjs 生成，事件名写死在 ref-track.js / 页面内联脚本里；
任何一边漏配 VALID_EVENTS 都会让事件静默 400，所以这里把清单钉住。
"""

import pytest

import app as app_module

REF_EVENTS = [
    "ref_view",
    "ref_back_to_app",
    "ref_nav",
    "ref_char_lookup",
    "ref_cipai_search",
    "ref_cipai_open",
    "ref_tutorial_section",
]


@pytest.mark.parametrize("event", REF_EVENTS)
def test_ref_events_accepted(monkeypatch, event):
    recorded = []
    monkeypatch.setattr(app_module, "record_call", lambda source, route: recorded.append((source, route)))

    resp = app_module.app.test_client().post(
        "/api/_track",
        json={"event": event, "props": {"page": "cipai"}, "source": "frontend"},
    )

    assert resp.status_code == 200
    assert recorded == [("frontend", f"_event:{event}:page=cipai")]


def test_ref_event_props_are_sorted_and_sanitized(monkeypatch):
    """props 按 key 排序拼进 route；值里的 : 与 = 被替换，避免解析错位。"""
    recorded = []
    monkeypatch.setattr(app_module, "record_call", lambda source, route: recorded.append((source, route)))

    resp = app_module.app.test_client().post(
        "/api/_track",
        json={
            "event": "ref_cipai_search",
            "props": {"results": 2, "q_len": 3},
            "source": "frontend",
        },
    )

    assert resp.status_code == 200
    assert recorded == [("frontend", "_event:ref_cipai_search:q_len=3:results=2")]
