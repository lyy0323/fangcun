#!/usr/bin/env python3
"""
从 mapull/chinese-dictionary 提取释义数据，生成 char_definitions.json

数据源: https://github.com/mapull/chinese-dictionary
输入: character/char_detail.json (JSONL, ~8.7 MB)
输出: static/config/char_definitions.json (~2 MB)
"""

import json
from pathlib import Path

MAPULL_FILE = Path("/tmp/chinese-dictionary/character/char_detail.json")
CHAR_DICT = Path(__file__).parent / "static" / "config" / "char_dict.json"
OUTPUT = Path(__file__).parent / "static" / "config" / "char_definitions.json"

MAX_DEFS_PER_READING = 4


def parse_jsonl(path: Path) -> list[dict]:
    data = path.read_text(encoding="utf-8")
    entries = []
    depth = 0
    start = None
    for i, ch in enumerate(data):
        if ch == '{':
            if depth == 0:
                start = i
            depth += 1
        elif ch == '}':
            depth -= 1
            if depth == 0 and start is not None:
                try:
                    obj = json.loads(data[start:i + 1])
                    if 'char' in obj:
                        entries.append(obj)
                except json.JSONDecodeError:
                    pass
                start = None
    return entries


def build_definitions():
    our_chars = set(json.loads(CHAR_DICT.read_text(encoding="utf-8")).keys())
    print(f"[1/3] char_dict: {len(our_chars)} 字")

    entries = parse_jsonl(MAPULL_FILE)
    print(f"[2/3] mapull: {len(entries)} 字")

    result = {}
    for e in entries:
        ch = e['char']
        if ch not in our_chars:
            continue
        prons = []
        for p in e.get('pronunciations', []):
            defs = []
            for ex in p.get('explanations', []):
                d = ex.get('content', '').strip()
                if not d:
                    continue
                item: dict = {'d': d}
                detail = ex.get('detail', [])
                if detail:
                    text = detail[0].get('text', '').strip()
                    book = detail[0].get('book', '').strip()
                    if text and book:
                        item['c'] = f"{text} —— {book}"
                defs.append(item)
                if len(defs) >= MAX_DEFS_PER_READING:
                    break
            if defs:
                prons.append({'py': p['pinyin'], 'defs': defs})
        if prons:
            result[ch] = prons

    OUTPUT.write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")
    size_kb = OUTPUT.stat().st_size / 1024
    print(f"[3/3] 输出: {len(result)} 字, {size_kb:.0f} KB → {OUTPUT}")


if __name__ == "__main__":
    build_definitions()
