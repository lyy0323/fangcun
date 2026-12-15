"""南洋吟游 API Key 校验与作者资料拉取（带 60s 内存缓存与古风色板兜底）。"""

from __future__ import annotations

from dataclasses import dataclass
import hashlib
import logging
import os
import re
import time
from typing import Any

import httpx

logger = logging.getLogger("fangcun.collab.auth")
_HEX_COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")

DEFAULT_AUTHOR_ME_URL = "https://sjtuguoxue.space/api/author/me"
CACHE_TTL_SECONDS = 60.0
REQUEST_TIMEOUT_SECONDS = 5.0

# 与方寸主色调一致的低饱和古风色板
AUTHOR_PALETTE = [
    "#559977",
    "#557799",
    "#997755",
    "#775599",
    "#779955",
    "#995577",
    "#996666",
    "#669966",
    "#666699",
    "#888855",
    "#885588",
    "#558888",
]


def allocate_color(seed: str) -> str:
    digest = hashlib.sha256(seed.encode("utf-8")).digest()
    return AUTHOR_PALETTE[digest[0] % len(AUTHOR_PALETTE)]


@dataclass
class AuthorProfile:
    id: str
    name: str
    avatar: str | None
    color: str
    source: str  # 'nyyy' | 'guest'
    role: str = "guest"
    bound: bool = False

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "name": self.name,
            "avatar": self.avatar,
            "color": self.color,
            "source": self.source,
        }


class NyyyAuthError(Exception):
    def __init__(self, message: str, status_code: int = 401):
        super().__init__(message)
        self.message = message
        self.status_code = status_code


class NyyyAuthClient:
    """南洋吟游 /api/author/me 异步校验客户端（绝不落盘明文 Key）。"""

    def __init__(self, author_me_url: str | None = None, cache_ttl: float = CACHE_TTL_SECONDS):
        self.author_me_url = (
            author_me_url
            or os.environ.get("NYYY_AUTHOR_ME_URL", "").strip()
            or DEFAULT_AUTHOR_ME_URL
        )
        self.cache_ttl = cache_ttl
        self._cache: dict[str, tuple[float, AuthorProfile]] = {}
        self._client: httpx.AsyncClient | None = None

    def _get_client(self) -> httpx.AsyncClient:
        if self._client is None or self._client.is_closed:
            self._client = httpx.AsyncClient(
                timeout=httpx.Timeout(REQUEST_TIMEOUT_SECONDS),
                follow_redirects=False,
            )
        return self._client

    async def close(self) -> None:
        if self._client is not None and not self._client.is_closed:
            await self._client.aclose()
            self._client = None

    def _cache_key(self, api_key: str) -> str:
        return hashlib.sha256(api_key.encode("utf-8")).hexdigest()

    async def verify_key(self, api_key: str) -> AuthorProfile:
        key = (api_key or "").strip()
        if not key:
            raise NyyyAuthError("缺少南洋吟游 API Key", status_code=401)

        ck = self._cache_key(key)
        now = time.monotonic()
        cached = self._cache.get(ck)
        if cached and cached[0] > now:
            return cached[1]

        client = self._get_client()
        try:
            resp = await client.get(
                self.author_me_url,
                headers={"Authorization": f"Bearer {key}", "Accept": "application/json"},
            )
        except Exception as exc:
            logger.warning("Failed to reach nyyy author/me: %s", exc)
            raise NyyyAuthError("无法连接南洋吟游验证服务，请稍后重试", status_code=502) from exc

        try:
            data = resp.json()
        except Exception:
            data = {}

        if resp.status_code != 200 or not isinstance(data, dict) or not data.get("ok"):
            err_msg = (
                str(data.get("error"))
                if isinstance(data, dict) and data.get("error")
                else f"API Key 校验失败（HTTP {resp.status_code}）"
            )
            status = resp.status_code if resp.status_code in (401, 403) else 502
            raise NyyyAuthError(err_msg, status_code=status)

        raw_id = str(data.get("id") or data.get("user_id") or "").strip()
        if not raw_id:
            raise NyyyAuthError("南洋吟游返回缺少作者标识", status_code=502)

        participant_id = f"nyyy:{raw_id}"
        display_name = str(data.get("author") or data.get("name") or "").strip()
        if not display_name:
            authors = data.get("authors")
            if isinstance(authors, list) and authors:
                display_name = str(authors[0]).strip()
        if not display_name:
            display_name = "南洋诗友"

        avatar = data.get("avatar")
        avatar_url = (
            str(avatar).strip()
            if isinstance(avatar, str) and str(avatar).strip().startswith(("https://", "http://"))
            else None
        )

        raw_color = data.get("color")
        color = (
            str(raw_color).strip()
            if isinstance(raw_color, str) and _HEX_COLOR_RE.match(str(raw_color).strip())
            else allocate_color(participant_id)
        )

        profile = AuthorProfile(
            id=participant_id,
            name=display_name,
            avatar=avatar_url,
            color=color,
            source="nyyy",
            role=str(data.get("role") or "author"),
            bound=bool(data.get("bound", False)),
        )
        # 控制缓存规模，防止内存无限增长
        if len(self._cache) > 512:
            self._cache = {k: v for k, v in self._cache.items() if v[0] > now}
        self._cache[ck] = (now + self.cache_ttl, profile)
        return profile


def make_guest_profile(guest_id: str, guest_name: str) -> AuthorProfile:
    clean_id = (guest_id or "").strip()
    if not clean_id:
        raise ValueError("guest_id 不能为空")
    clean_name = (guest_name or "").strip()[:24]
    if not clean_name:
        raise ValueError("笔名不能为空")
    pid = clean_id if clean_id.startswith("guest:") else f"guest:{clean_id}"
    return AuthorProfile(
        id=pid,
        name=clean_name,
        avatar=None,
        color=allocate_color(pid),
        source="guest",
        role="guest",
        bound=False,
    )
