"""协同服务调用本机 checker（127.0.0.1:5051）的异步客户端。"""

from __future__ import annotations

import os
import re
from typing import Any

import httpx

_EXT_A_RE = re.compile(r"[\u3400-\u4dbf]")


def _normalize_poem_text(poem_text: str) -> str:
    return _EXT_A_RE.sub("\u25a1", poem_text)


def _api_base(url: str) -> str:
    """统一为「后面续接 /api/...」的 base：去掉入口 URL 末尾重复的 /api。"""
    base = url.rstrip("/")
    if base.endswith("/api"):
        base = base[:-4]
    return base


class CheckerClient:
    def __init__(
        self,
        primary_url: str | None = None,
        fallback_url: str | None = None,
        timeout_seconds: float = 8.0,
    ):
        self.primary_url = _api_base(
            primary_url
            or os.environ.get("COLLAB_CHECKER_URL", "").strip()
            or os.environ.get("CHECKER_URL", "").strip()
            or "http://127.0.0.1:5051"
        )
        self.fallback_url = _api_base(
            fallback_url
            or os.environ.get("COLLAB_CHECKER_FALLBACK_URL", "").strip()
            or os.environ.get("CHECKER_FALLBACK_URL", "").strip()
            or "https://checker.sjtuguoxue.space"
        )
        self.timeout_seconds = timeout_seconds
        self._client: httpx.AsyncClient | None = None

    def _get_client(self) -> httpx.AsyncClient:
        if self._client is None or self._client.is_closed:
            self._client = httpx.AsyncClient(
                timeout=httpx.Timeout(self.timeout_seconds),
                limits=httpx.Limits(max_connections=8, max_keepalive_connections=4),
            )
        return self._client

    async def close(self) -> None:
        if self._client is not None and not self._client.is_closed:
            await self._client.aclose()
            self._client = None

    async def validate_meter(
        self,
        poem_text: str,
        rule_name: str,
        rhyme_book_name: str,
    ) -> dict[str, Any] | None:
        payload = {
            "poem_text": _normalize_poem_text(poem_text),
            "genre": "Shi",
            "rule_name": rule_name,
            "rhyme_book_name": rhyme_book_name,
        }
        client = self._get_client()
        urls = [self.primary_url]
        if self.fallback_url and self.fallback_url != self.primary_url:
            urls.append(self.fallback_url)

        for base in urls:
            try:
                resp = await client.post(f"{base}/api/validate_meter", json=payload)
                if resp.status_code == 200:
                    data = resp.json()
                    if isinstance(data, dict):
                        return data
            except Exception:
                continue
        return None

    async def check_health(self) -> bool:
        client = self._get_client()
        try:
            resp = await client.get(f"{self.primary_url}/api/rhyme/list", params={"book": "Pingshuiyun"})
            return resp.status_code == 200
        except Exception:
            return False
