"""单字段文本 OT 引擎单元测试（含 TP1 收敛、compose 结合律、多行标题、CJK 扩展 B 码点）。"""

import random

from collab.text_ot import apply_op, compose_op, diff_to_op, normalize_op, transform_op


def test_diff_and_apply_basic_and_astral_unicode():
    # 包含 CJK 扩展 B（𠀀 U+20000）与换行符，验证 Unicode 码点索引准确
    cases = [
        ("", "五排联句"),
        ("五排联句", "秋日五排联句"),
        ("秋日五排联句", "秋日\n联句"),
        ("𠀀山海经", "𠀀山\n海经记"),
        ("旧题", ""),
    ]
    for old, new in cases:
        op = diff_to_op(old, new)
        assert apply_op(old, op) == new


def test_concurrent_transform_tp1_fuzz():
    rng = random.Random(42)
    alphabet = ["春", "秋", "月", "花", "\n", "𠀀", "·"]

    def random_edit(s: str) -> str:
        pos = rng.randint(0, len(s))
        action = rng.choice(["ins", "del", "rep"])
        if action == "ins" or len(s) == 0:
            chunk = "".join(rng.choices(alphabet, k=rng.randint(1, 3)))
            return s[:pos] + chunk + s[pos:]
        if action == "del":
            end = min(len(s), pos + rng.randint(1, 3))
            if pos == end and pos > 0:
                pos -= 1
            return s[:pos] + s[end:]
        end = min(len(s), pos + rng.randint(0, 2))
        chunk = "".join(rng.choices(alphabet, k=rng.randint(1, 2)))
        return s[:pos] + chunk + s[end:]

    for _ in range(300):
        base = "".join(rng.choices(alphabet, k=rng.randint(0, 12)))
        a_target = random_edit(base)
        b_target = random_edit(base)
        op_a = diff_to_op(base, a_target)
        op_b = diff_to_op(base, b_target)

        op_a_p, op_b_p = transform_op(op_a, op_b)
        left_final = apply_op(apply_op(base, op_a), op_b_p)
        right_final = apply_op(apply_op(base, op_b), op_a_p)
        assert left_final == right_final


def test_compose_matches_sequential_apply():
    s0 = "秋日五排联句"
    s1 = "甲辰秋日五排联句"
    s2 = "甲辰秋日\n南洋联句"
    op1 = diff_to_op(s0, s1)
    op2 = diff_to_op(s1, s2)
    composed = compose_op(op1, op2)
    assert apply_op(s0, composed) == s2


def test_normalize_orders_insert_before_delete():
    assert normalize_op([2, -3, "诗", "词", -1, 0, ""]) == [2, "诗词", -4]
