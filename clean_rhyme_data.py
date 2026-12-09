#!/usr/bin/env python3
"""
韵书 & 字典数据清洗脚本

1. 移除所有韵书和 char_dict.json 中超出 CJK 基本区 (U+4E00-U+9FFF) 的字符
2. 对词林正韵移除全局污染字（"僻"、"字"出现在不属于它们的韵部）
"""

import json
from pathlib import Path

CONFIG_DIR = Path(__file__).parent / "static" / "config"
RHYME_FILE = CONFIG_DIR / "rhyme_books.json"
DICT_FILE = CONFIG_DIR / "char_dict.json"

# 全局污染字：这些字出现在所有/多数韵部，但实际只应属于特定韵部
# "僻" — 入声，属词林正韵第十七部（陌德韵）
# "字" — 去声，属词林正韵第三部（寘志韵）
CILIN_CONTAMINANTS = {"僻", "字"}
# 这些字真正所属的韵部（不从这些韵部中移除）
CILIN_CONTAMINANT_HOME = {
    "僻": "第十七部",
    "字": "第三部",
}


def is_basic_cjk(ch: str) -> bool:
    """字符是否在 CJK 基本区 U+4E00-U+9FFF"""
    return '\u4e00' <= ch <= '\u9fff'


def clean_range(characters: list[str]) -> tuple[list[str], list[str]]:
    """移除超范围字符，返回 (保留, 移除)"""
    keep, removed = [], []
    for ch in characters:
        if is_basic_cjk(ch):
            keep.append(ch)
        else:
            removed.append(ch)
    return keep, removed


def main():
    # ── 加载数据 ──
    with open(RHYME_FILE, "r", encoding="utf-8") as f:
        rhyme_data = json.load(f)
    with open(DICT_FILE, "r", encoding="utf-8") as f:
        char_dict = json.load(f)

    print("=" * 60)
    print("Step 1: 移除超范围字符 (非 U+4E00-U+9FFF)")
    print("=" * 60)

    # ── Step 1: 超范围字符清洗（所有韵书） ──
    for book_key in list(rhyme_data.keys()):
        book = rhyme_data[book_key]
        book_total_removed = 0
        cats = book.get("categories", {})
        for cat_name, cat in cats.items():
            chars = cat.get("characters", [])
            kept, removed = clean_range(chars)
            if removed:
                cat["characters"] = kept
                book_total_removed += len(removed)
                print(f"  [{book_key}] {cat_name}: 移除 {len(removed)} 字"
                      f" (示例: {' '.join(removed[:5])})")
        print(f"  [{book_key}] 合计移除: {book_total_removed}")
        print()

    # char_dict.json 清洗
    dict_removed = [k for k in char_dict if not is_basic_cjk(k)]
    for k in dict_removed:
        del char_dict[k]
    print(f"  [char_dict.json] 移除 {len(dict_removed)} 个超范围 key")
    if dict_removed[:10]:
        print(f"  示例: {' '.join(dict_removed[:10])}")
    print()

    print("=" * 60)
    print("Step 2: 词林正韵全局污染字清洗 (僻、字)")
    print("=" * 60)

    # ── Step 2: 词林正韵 — 移除 "僻"/"字" (仅从非归属韵部) ──
    cilin = rhyme_data.get("Cilinzhengyun", {})
    cilin_cats = cilin.get("categories", {})
    cilin_total_removed = 0

    for cat_name, cat in cilin_cats.items():
        chars = cat.get("characters", [])
        removed_here = []
        kept = []
        for ch in chars:
            if ch in CILIN_CONTAMINANTS and cat_name != CILIN_CONTAMINANT_HOME.get(ch):
                removed_here.append(ch)
            else:
                kept.append(ch)
        if removed_here:
            cat["characters"] = kept
            cilin_total_removed += len(removed_here)
            print(f"  {cat_name}: 移除 {removed_here}")

    print(f"\n  词林正韵污染字合计移除: {cilin_total_removed}")
    print()

    # ── 保存 ──
    with open(RHYME_FILE, "w", encoding="utf-8") as f:
        json.dump(rhyme_data, f, ensure_ascii=False, indent=2)
    print(f"✓ 已保存 {RHYME_FILE}")

    with open(DICT_FILE, "w", encoding="utf-8") as f:
        json.dump(char_dict, f, ensure_ascii=False)
    print(f"✓ 已保存 {DICT_FILE}")

    # ── 汇总 ──
    print("\n" + "=" * 60)
    print("汇总")
    print("=" * 60)
    for book_key in rhyme_data:
        book = rhyme_data[book_key]
        total_chars = sum(
            len(cat.get("characters", []))
            for cat in book.get("categories", {}).values()
        )
        print(f"  {book_key}: {total_chars} 字")
    print(f"  char_dict.json: {len(char_dict)} 条")


if __name__ == "__main__":
    main()
