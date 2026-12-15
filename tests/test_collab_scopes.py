"""EditableScope 联句锁定策略（起句单段、对句+下联出句、扩联合段、删联权限与收缩）单元测试。"""

import pytest

from collab.scopes import (
    EditableScope,
    PLACEHOLDER,
    POLICY_LIANJU_TURN,
    acquire_or_refresh_lianju_lock,
    check_and_shrink_scopes_on_remove_couplet,
    compute_lianju_range,
    expand_scopes_on_add_couplet,
)


def test_compute_lianju_range_wupai_6_couplets():
    # 五排 6 联 = 60 字，共 12 句（s=0..11）
    L, N = 5, 60
    # 起句（s=0）：单独成段 [0, 4]
    for i in range(0, 5):
        assert compute_lianju_range(i, L, N) == (0, 4)
    # 第 1 联对句（s=1）+ 第 2 联出句（s=2）→ [5, 14]
    for i in range(5, 15):
        assert compute_lianju_range(i, L, N) == (5, 14)
    # 第 5 联对句（s=9）+ 第 6 联出句（s=10）→ [45, 54]
    for i in range(45, 55):
        assert compute_lianju_range(i, L, N) == (45, 54)
    # 末句（第 6 联对句，s=11）：单独成段 [55, 59]
    for i in range(55, 60):
        assert compute_lianju_range(i, L, N) == (55, 59)


def test_compute_lianju_range_qipai_3_couplets():
    # 七排 3 联 = 42 字，共 6 句（s=0..5）
    L, N = 7, 42
    assert compute_lianju_range(0, L, N) == (0, 6)
    assert compute_lianju_range(6, L, N) == (0, 6)
    assert compute_lianju_range(7, L, N) == (7, 20)
    assert compute_lianju_range(20, L, N) == (7, 20)
    assert compute_lianju_range(21, L, N) == (21, 34)
    assert compute_lianju_range(35, L, N) == (35, 41)
    assert compute_lianju_range(41, L, N) == (35, 41)


def test_single_lock_per_user_and_conflict_and_expiry():
    L, N = 5, 60
    t0 = 1_000_000
    scopes: list[EditableScope] = []

    # A 编辑第 0 字 → 锁起句 [0, 4]
    scopes, conflict = acquire_or_refresh_lianju_lock(scopes, 0, 0, 0, "A", L, N, t0)
    assert conflict is None
    assert scopes is not None and len(scopes) == 1
    assert (scopes[0].start_index, scopes[0].end_index, scopes[0].owner_id) == (0, 4, "A")
    assert scopes[0].expires_at == t0 + 60_000

    # B 尝试编辑第 3 字 → 冲突被拒
    res, conflict = acquire_or_refresh_lianju_lock(scopes, 3, 3, 3, "B", L, N, t0 + 10_000)
    assert res is None
    assert conflict is not None and conflict.owner_id == "A"

    # B 编辑第 5 字 → 锁 [5, 14]
    scopes, conflict = acquire_or_refresh_lianju_lock(scopes, 5, 5, 5, "B", L, N, t0 + 10_000)
    assert conflict is None and scopes is not None
    assert len(scopes) == 2

    # A 切换到第 20 字（属于 [15, 24]）→ 每人最多 1 锁，自动释放 A 的 [0, 4]
    scopes, conflict = acquire_or_refresh_lianju_lock(scopes, 20, 20, 20, "A", L, N, t0 + 20_000)
    assert conflict is None and scopes is not None
    a_locks = [s for s in scopes if s.owner_id == "A"]
    assert len(a_locks) == 1
    assert (a_locks[0].start_index, a_locks[0].end_index) == (15, 24)

    # 此时 B 可编辑已释放的 [0, 4]（同时释放 B 的 [5, 14]）
    scopes, conflict = acquire_or_refresh_lianju_lock(scopes, 2, 2, 2, "B", L, N, t0 + 25_000)
    assert conflict is None and scopes is not None
    assert {(s.owner_id, s.start_index, s.end_index) for s in scopes} == {
        ("A", 15, 24),
        ("B", 0, 4),
    }

    # 60s 过期后，B 可覆写 A 的 [15, 24]
    scopes, conflict = acquire_or_refresh_lianju_lock(scopes, 16, 16, 16, "B", L, N, t0 + 20_000 + 60_000)
    assert conflict is None and scopes is not None
    assert len(scopes) == 1
    assert (scopes[0].owner_id, scopes[0].start_index, scopes[0].end_index) == ("B", 15, 24)


def test_expand_scopes_on_add_couplet_merges_last_sentence():
    L, N = 5, 60
    t0 = 2_000_000
    # A 正在写末句 [55, 59]
    scopes, _ = acquire_or_refresh_lianju_lock([], 57, 57, 57, "A", L, N, t0)
    assert scopes is not None
    assert (scopes[0].start_index, scopes[0].end_index) == (55, 59)

    # 扩一联后（60 -> 70），原末句 [55, 59] 立即与新出句 [60, 64] 合段为 [55, 64]
    expanded = expand_scopes_on_add_couplet(scopes, N, L, t0 + 5_000)
    assert len(expanded) == 1
    assert (expanded[0].start_index, expanded[0].end_index, expanded[0].owner_id) == (55, 64, "A")
    assert expanded[0].expires_at == t0 + 5_000 + 60_000


def test_remove_couplet_permissions_and_cross_couplet_shrink():
    L, N = 5, 60
    t0 = 3_000_000
    chars = [PLACEHOLDER] * N

    # 场景 1：末联有字且 A 锁着跨联段 [45, 54]（倒数第二联对句 + 末联出句）
    chars[50] = "春"
    scopes, _ = acquire_or_refresh_lianju_lock([], 50, 50, 50, "A", L, N, t0)
    assert scopes is not None
    assert (scopes[0].start_index, scopes[0].end_index) == (45, 54)

    # 普通人 B 不可删
    res, conflict = check_and_shrink_scopes_on_remove_couplet(scopes, chars, L, "B", "HOST", t0 + 1000)
    assert res is None and conflict is not None and conflict.owner_id == "A"

    # 锁定人 A 可删，且跨联锁 [45, 54] 自动收缩为新末句 [45, 49]
    shrunk_a, conflict = check_and_shrink_scopes_on_remove_couplet(scopes, chars, L, "A", "HOST", t0 + 1000)
    assert conflict is None and shrunk_a is not None
    assert len(shrunk_a) == 1
    assert (shrunk_a[0].start_index, shrunk_a[0].end_index) == (45, 49)

    # 房主 HOST 也可删
    shrunk_h, conflict = check_and_shrink_scopes_on_remove_couplet(scopes, chars, L, "HOST", "HOST", t0 + 1000)
    assert conflict is None and shrunk_h is not None
    assert (shrunk_h[0].start_index, shrunk_h[0].end_index) == (45, 49)

    # 60s 解锁后，B 也可删
    unlocked, conflict = check_and_shrink_scopes_on_remove_couplet(scopes, chars, L, "B", "HOST", t0 + 60_001)
    assert conflict is None and unlocked == []

    # 场景 2：末联全空，即便有锁，B 也可直接删，且纯末句锁 [55, 59] 被清除
    empty_chars = [PLACEHOLDER] * N
    last_lock = [
        EditableScope(
            id="x",
            policy=POLICY_LIANJU_TURN,
            start_index=55,
            end_index=59,
            owner_id="A",
            locked_at=t0,
            expires_at=t0 + 60_000,
        )
    ]
    res_empty, conflict = check_and_shrink_scopes_on_remove_couplet(last_lock, empty_chars, L, "B", "HOST", t0 + 1000)
    assert conflict is None and res_empty == []


def test_remove_couplet_min_couplets_guard():
    L = 5
    chars = [PLACEHOLDER] * (3 * 2 * L)
    with pytest.raises(ValueError):
        check_and_shrink_scopes_on_remove_couplet([], chars, L, "HOST", "HOST", 1000)
