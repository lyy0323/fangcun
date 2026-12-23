"""CHECKER_URL 带路径前缀时，各消费方拼接 /api/... 的回归测试。

Android 3.2.0/3.2.1 把 CHECKER_URL 设成了
https://shi.sjtuguoxue.space/__checker/api，但 shiva 的透传客户端只取 host/port，
把路径前缀丢了（实际打到 shi 的 /api/validate_meter → 405），于是词谱/校验加载
失败。修好后各消费方都要同时兼容「裸源」「/__checker」「/__checker/api」三种写法，
且不能产生 /api/api 或把前缀丢掉。
"""

from collab.checker_client import CheckerClient, _api_base
from cli import _join_path


def test_cli_join_path_keeps_gateway_prefix_without_duplicating_api():
    assert _join_path("https://checker.sjtuguoxue.space", "/api/validate_meter") == (
        "/api/validate_meter"
    )
    assert _join_path("https://shi.sjtuguoxue.space/__checker", "/api/validate_meter") == (
        "/__checker/api/validate_meter"
    )
    assert _join_path("https://shi.sjtuguoxue.space/__checker/api/", "/api/validate_meter") == (
        "/__checker/api/validate_meter"
    )


def test_collab_checker_client_normalizes_prefixed_gateway_urls():
    assert _api_base("https://shi.sjtuguoxue.space/__checker/api/") == (
        "https://shi.sjtuguoxue.space/__checker"
    )
    assert _api_base("https://checker.sjtuguoxue.space") == (
        "https://checker.sjtuguoxue.space"
    )

    client = CheckerClient(
        primary_url="https://shi.sjtuguoxue.space/__checker/api",
        fallback_url="https://checker.sjtuguoxue.space/api/",
    )
    assert client.primary_url == "https://shi.sjtuguoxue.space/__checker"
    assert client.fallback_url == "https://checker.sjtuguoxue.space"
