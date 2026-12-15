"""单字段纯文本 OT 引擎（Unicode 码点索引，与前端 textOt.ts 严格同构）。

Op 格式：list[int | str]
- 正整数 n  : retain(n) — 保留 n 个码点
- 非空 str s: insert(s) — 插入字符串 s
- 负整数 -n : delete(n) — 删除 n 个码点
"""

from __future__ import annotations

from typing import Union

OpComponent = Union[int, str]
TextOp = list[OpComponent]


def normalize_op(ops: TextOp) -> TextOp:
    """校验并规范化操作序列：合并相邻同类项、丢弃空操作。"""
    if not isinstance(ops, list):
        raise ValueError("ops must be a list")
    out: TextOp = []
    for comp in ops:
        if isinstance(comp, bool):
            raise ValueError("bool is not a valid op component")
        if isinstance(comp, int):
            if comp == 0:
                continue
            if comp > 0:
                if out and isinstance(out[-1], int) and out[-1] > 0:
                    out[-1] += comp
                else:
                    out.append(comp)
            else:
                if out and isinstance(out[-1], int) and out[-1] < 0:
                    out[-1] += comp
                else:
                    out.append(comp)
        elif isinstance(comp, str):
            if not comp:
                continue
            if out and isinstance(out[-1], str):
                out[-1] += comp
            elif out and isinstance(out[-1], int) and out[-1] < 0:
                # 规范化顺序：同一位置的 insert 置于 delete 之前，保证唯一标准型
                if len(out) >= 2 and isinstance(out[-2], str):
                    out[-2] += comp
                else:
                    out.insert(-1, comp)
            else:
                out.append(comp)
        else:
            raise ValueError(f"unsupported op component: {type(comp).__name__}")
    return out


def op_lengths(ops: TextOp) -> tuple[int, int]:
    """返回 (base_len, target_len)，均以 Unicode 码点计。"""
    base_len = 0
    target_len = 0
    for comp in ops:
        if isinstance(comp, int):
            if comp > 0:
                base_len += comp
                target_len += comp
            elif comp < 0:
                base_len += -comp
        elif isinstance(comp, str):
            target_len += len(comp)
        else:
            raise ValueError(f"invalid op component: {comp!r}")
    return base_len, target_len


def apply_op(text: str, ops: TextOp) -> str:
    """将操作应用到文本，长度不匹配时抛出 ValueError。"""
    base_len, _ = op_lengths(ops)
    if base_len != len(text):
        raise ValueError(f"base_len mismatch: op expects {base_len}, text has {len(text)}")
    parts: list[str] = []
    pos = 0
    for comp in ops:
        if isinstance(comp, int):
            if comp > 0:
                parts.append(text[pos : pos + comp])
                pos += comp
            elif comp < 0:
                pos += -comp
        elif isinstance(comp, str):
            parts.append(comp)
    return "".join(parts)


def diff_to_op(old_text: str, new_text: str) -> TextOp:
    """通过最长公共前后缀构造单次编辑的最小 TextOp。"""
    if old_text == new_text:
        return [len(old_text)] if old_text else []

    old_len = len(old_text)
    new_len = len(new_text)
    prefix = 0
    limit = min(old_len, new_len)
    while prefix < limit and old_text[prefix] == new_text[prefix]:
        prefix += 1

    suffix = 0
    while (
        suffix < old_len - prefix
        and suffix < new_len - prefix
        and old_text[old_len - 1 - suffix] == new_text[new_len - 1 - suffix]
    ):
        suffix += 1

    del_len = old_len - prefix - suffix
    ins_str = new_text[prefix : new_len - suffix]
    ops: TextOp = []
    if prefix > 0:
        ops.append(prefix)
    if ins_str:
        ops.append(ins_str)
    if del_len > 0:
        ops.append(-del_len)
    if suffix > 0:
        ops.append(suffix)
    return normalize_op(ops)


def compose_op(op1: TextOp, op2: TextOp) -> TextOp:
    """合成两次连续操作：apply(apply(s, op1), op2) == apply(s, compose(op1, op2))。"""
    _, target1 = op_lengths(op1)
    base2, _ = op_lengths(op2)
    if target1 != base2:
        raise ValueError(f"compose length mismatch: op1 target {target1} != op2 base {base2}")

    a = normalize_op(op1)
    b = normalize_op(op2)
    out: TextOp = []
    i = j = 0
    ca: OpComponent | None = a[0] if a else None
    cb: OpComponent | None = b[0] if b else None

    def next_a() -> OpComponent | None:
        nonlocal i
        i += 1
        return a[i] if i < len(a) else None

    def next_b() -> OpComponent | None:
        nonlocal j
        j += 1
        return b[j] if j < len(b) else None

    while ca is not None or cb is not None:
        if isinstance(ca, int) and ca < 0:
            out.append(ca)
            ca = next_a()
            continue
        if isinstance(cb, str):
            out.append(cb)
            cb = next_b()
            continue

        if ca is None or cb is None:
            raise ValueError("compose exhausted unexpectedly")

        if isinstance(ca, int) and ca > 0 and isinstance(cb, int) and cb > 0:
            m = min(ca, cb)
            out.append(m)
            ca = ca - m if ca > m else next_a()
            cb = cb - m if cb > m else next_b()
        elif isinstance(ca, str) and isinstance(cb, int) and cb < 0:
            del_n = -cb
            if len(ca) > del_n:
                ca = ca[del_n:]
                cb = next_b()
            elif len(ca) < del_n:
                cb = -(del_n - len(ca))
                ca = next_a()
            else:
                ca = next_a()
                cb = next_b()
        elif isinstance(ca, str) and isinstance(cb, int) and cb > 0:
            if len(ca) > cb:
                out.append(ca[:cb])
                ca = ca[cb:]
                cb = next_b()
            elif len(ca) < cb:
                out.append(ca)
                cb = cb - len(ca)
                ca = next_a()
            else:
                out.append(ca)
                ca = next_a()
                cb = next_b()
        elif isinstance(ca, int) and ca > 0 and isinstance(cb, int) and cb < 0:
            del_n = -cb
            if ca > del_n:
                out.append(-del_n)
                ca = ca - del_n
                cb = next_b()
            elif ca < del_n:
                out.append(-ca)
                cb = -(del_n - ca)
                ca = next_a()
            else:
                out.append(-ca)
                ca = next_a()
                cb = next_b()
        else:
            raise ValueError(f"unexpected compose pair: {ca!r}, {cb!r}")

    return normalize_op(out)


def transform_op(op_a: TextOp, op_b: TextOp) -> tuple[TextOp, TextOp]:
    """标准 TP1 并发转换：满足 apply(apply(s, op_a), op_b') == apply(apply(s, op_b), op_a')。

    同位置并发插入时，op_a（先到服务端）排在前面。
    """
    base_a, _ = op_lengths(op_a)
    base_b, _ = op_lengths(op_b)
    if base_a != base_b:
        raise ValueError(f"transform base mismatch: {base_a} != {base_b}")

    a = normalize_op(op_a)
    b = normalize_op(op_b)
    a_prime: TextOp = []
    b_prime: TextOp = []

    i = j = 0
    ca: OpComponent | None = a[0] if a else None
    cb: OpComponent | None = b[0] if b else None

    def next_a() -> OpComponent | None:
        nonlocal i
        i += 1
        return a[i] if i < len(a) else None

    def next_b() -> OpComponent | None:
        nonlocal j
        j += 1
        return b[j] if j < len(b) else None

    while ca is not None or cb is not None:
        if isinstance(ca, str):
            a_prime.append(ca)
            b_prime.append(len(ca))
            ca = next_a()
            continue
        if isinstance(cb, str):
            a_prime.append(len(cb))
            b_prime.append(cb)
            cb = next_b()
            continue

        if ca is None or cb is None:
            raise ValueError("transform exhausted unexpectedly")

        if isinstance(ca, int) and ca > 0 and isinstance(cb, int) and cb > 0:
            m = min(ca, cb)
            a_prime.append(m)
            b_prime.append(m)
            ca = ca - m if ca > m else next_a()
            cb = cb - m if cb > m else next_b()
        elif isinstance(ca, int) and ca < 0 and isinstance(cb, int) and cb < 0:
            m = min(-ca, -cb)
            ca = ca + m if -ca > m else next_a()
            cb = cb + m if -cb > m else next_b()
        elif isinstance(ca, int) and ca < 0 and isinstance(cb, int) and cb > 0:
            m = min(-ca, cb)
            a_prime.append(-m)
            ca = ca + m if -ca > m else next_a()
            cb = cb - m if cb > m else next_b()
        elif isinstance(ca, int) and ca > 0 and isinstance(cb, int) and cb < 0:
            m = min(ca, -cb)
            b_prime.append(-m)
            ca = ca - m if ca > m else next_a()
            cb = cb + m if -cb > m else next_b()
        else:
            raise ValueError(f"unexpected transform pair: {ca!r}, {cb!r}")

    return normalize_op(a_prime), normalize_op(b_prime)
