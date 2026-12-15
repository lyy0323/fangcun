"""通用共享可编辑范围（EditableScope）引擎与一期联句锁定策略（lianju_turn）。"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any
import uuid

PLACEHOLDER = "\u25a1"  # □
PAILV_MIN_COUPLETS = 3
PAILV_MAX_COUPLETS = 200
PAILV_DEFAULT_COUPLETS = 6
LOCK_TTL_MS = 60_000
POLICY_LIANJU_TURN = "lianju_turn"


@dataclass
class EditableScope:
    """通用共享可编辑范围数据结构，支持多业务策略复用。"""

    id: str
    policy: str
    start_index: int
    end_index: int
    owner_id: str | None
    locked_at: int
    expires_at: int | None

    def is_expired(self, now_ms: int) -> bool:
        return self.expires_at is not None and self.expires_at <= now_ms

    def overlaps(self, start: int, end: int) -> bool:
        return self.start_index <= end and start <= self.end_index

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "policy": self.policy,
            "startIndex": self.start_index,
            "endIndex": self.end_index,
            "ownerId": self.owner_id,
            "lockedAt": self.locked_at,
            "expiresAt": self.expires_at,
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "EditableScope":
        return cls(
            id=str(data["id"]),
            policy=str(data["policy"]),
            start_index=int(data["startIndex"]),
            end_index=int(data["endIndex"]),
            owner_id=data.get("ownerId"),
            locked_at=int(data["lockedAt"]),
            expires_at=int(data["expiresAt"]) if data.get("expiresAt") is not None else None,
        )


def sentence_len_for_rule(rule_name: str) -> int:
    if rule_name == "五排":
        return 5
    if rule_name == "七排":
        return 7
    raise ValueError(f"不支持的联句体裁: {rule_name}")


def compute_lianju_range(index: int, sentence_len: int, char_count: int) -> tuple[int, int]:
    """按联句规则计算字格 index 所属的锁定闭区间 [start, end]：

    - 起句（s = 0）：单独成段 [0, L-1]
    - 中间各段（第 m 联对句 + 第 m+1 联出句）：[(2m-1)L, (2m+1)L - 1]
    - 末句（s = 2K - 1）：单独成段 [(2K-1)L, 2KL - 1]
    """
    couplet_len = sentence_len * 2
    if char_count <= 0 or char_count % couplet_len != 0:
        raise ValueError(f"非法排律字数: char_count={char_count}, L={sentence_len}")
    if index < 0 or index >= char_count:
        raise ValueError(f"下标越界: index={index}, char_count={char_count}")

    total_sentences = char_count // sentence_len
    s = index // sentence_len
    if s == 0:
        return 0, sentence_len - 1
    if s == total_sentences - 1:
        return (total_sentences - 1) * sentence_len, char_count - 1
    if s % 2 == 1:
        # 中间对句 → 与下一联出句合段
        return s * sentence_len, (s + 2) * sentence_len - 1
    # 中间出句（偶数且 > 0）→ 与上一联对句合段
    return (s - 1) * sentence_len, (s + 1) * sentence_len - 1


def prune_expired_scopes(scopes: list[EditableScope], now_ms: int) -> tuple[list[EditableScope], bool]:
    kept = [s for s in scopes if not s.is_expired(now_ms)]
    return kept, len(kept) != len(scopes)


def find_conflict_scope(
    scopes: list[EditableScope],
    start: int,
    end: int,
    actor_id: str,
    now_ms: int,
) -> EditableScope | None:
    """查找与 [start, end] 重叠且不属于 actor_id 的未过期锁。"""
    for scope in scopes:
        if scope.is_expired(now_ms):
            continue
        if scope.owner_id == actor_id:
            continue
        if scope.overlaps(start, end):
            return scope
    return None


def acquire_or_refresh_lianju_lock(
    scopes: list[EditableScope],
    target_start: int,
    target_end: int,
    lock_anchor_index: int,
    actor_id: str,
    sentence_len: int,
    char_count: int,
    now_ms: int,
    ttl_ms: int = LOCK_TTL_MS,
) -> tuple[list[EditableScope] | None, EditableScope | None]:
    """校验编辑区间并按「每人最多 1 段、60s 滑动」规则获取或刷新锁。

    返回 (new_scopes, None) 表示成功；返回 (None, conflict_scope) 表示冲突被拒。
    """
    active, _ = prune_expired_scopes(scopes, now_ms)
    conflict = find_conflict_scope(active, target_start, target_end, actor_id, now_ms)
    if conflict is not None:
        return None, conflict

    seg_start, seg_end = compute_lianju_range(lock_anchor_index, sentence_len, char_count)
    seg_conflict = find_conflict_scope(active, seg_start, seg_end, actor_id, now_ms)
    if seg_conflict is not None:
        return None, seg_conflict

    existing_same: EditableScope | None = None
    next_scopes: list[EditableScope] = []
    for scope in active:
        if scope.policy == POLICY_LIANJU_TURN and scope.owner_id == actor_id:
            if scope.start_index == seg_start and scope.end_index == seg_end:
                existing_same = scope
            # 每人同时最多持 1 把 lianju_turn 锁，切段自动释放旧锁
            continue
        next_scopes.append(scope)

    if existing_same is not None:
        next_scopes.append(
            EditableScope(
                id=existing_same.id,
                policy=POLICY_LIANJU_TURN,
                start_index=seg_start,
                end_index=seg_end,
                owner_id=actor_id,
                locked_at=existing_same.locked_at,
                expires_at=now_ms + ttl_ms,
            )
        )
    else:
        next_scopes.append(
            EditableScope(
                id=uuid.uuid4().hex[:12],
                policy=POLICY_LIANJU_TURN,
                start_index=seg_start,
                end_index=seg_end,
                owner_id=actor_id,
                locked_at=now_ms,
                expires_at=now_ms + ttl_ms,
            )
        )
    return next_scopes, None


def expand_scopes_on_add_couplet(
    scopes: list[EditableScope],
    old_char_count: int,
    sentence_len: int,
    now_ms: int,
    ttl_ms: int = LOCK_TTL_MS,
) -> list[EditableScope]:
    """扩联后，原末句若处于有效联句锁，立即与新增出句合并为同一锁定段。"""
    active, _ = prune_expired_scopes(scopes, now_ms)
    out: list[EditableScope] = []
    for scope in active:
        if scope.policy == POLICY_LIANJU_TURN and scope.end_index == old_char_count - 1:
            out.append(
                EditableScope(
                    id=scope.id,
                    policy=scope.policy,
                    start_index=scope.start_index,
                    end_index=old_char_count + sentence_len - 1,
                    owner_id=scope.owner_id,
                    locked_at=scope.locked_at,
                    expires_at=now_ms + ttl_ms,
                )
            )
        else:
            out.append(scope)
    return out


def check_and_shrink_scopes_on_remove_couplet(
    scopes: list[EditableScope],
    poem_chars: list[str],
    sentence_len: int,
    actor_id: str,
    host_id: str,
    now_ms: int,
) -> tuple[list[EditableScope] | None, EditableScope | None]:
    """校验删联权限并收缩/清理受影响的锁。

    规则：
    - 末联无字：所有人都可删；
    - 末联有字且处于有效锁定时：仅锁定人与房主可删；
    - 末联有字但无有效锁（已解锁）：所有人都可删；
    - 删联后跨倒数第二联对句的锁自动收缩至新末句边界。
    """
    active, _ = prune_expired_scopes(scopes, now_ms)
    old_count = len(poem_chars)
    couplet_len = sentence_len * 2
    last_start = old_count - couplet_len
    if last_start < PAILV_MIN_COUPLETS * couplet_len:
        raise ValueError("已达最小联数限制")

    has_content = any(ch != PLACEHOLDER for ch in poem_chars[last_start:])
    overlaps = [s for s in active if s.overlaps(last_start, old_count - 1)]

    if has_content and overlaps and actor_id != host_id:
        for scope in overlaps:
            if scope.owner_id != actor_id:
                return None, scope

    new_count = last_start
    out: list[EditableScope] = []
    for scope in active:
        if scope.start_index >= new_count:
            continue
        if scope.end_index >= new_count:
            out.append(
                EditableScope(
                    id=scope.id,
                    policy=scope.policy,
                    start_index=scope.start_index,
                    end_index=new_count - 1,
                    owner_id=scope.owner_id,
                    locked_at=scope.locked_at,
                    expires_at=scope.expires_at,
                )
            )
        else:
            out.append(scope)
    return out, None
