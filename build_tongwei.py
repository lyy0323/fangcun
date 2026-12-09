#!/usr/bin/env python3
"""
从 phrase_pairs.json 生成 phrase_tongwei.json（仅单字）
同位 = 对语的对语（共享对语伙伴的字）
多字同位在运行时从 pairs 实时计算
"""

import json
from collections import defaultdict

with open("static/config/phrase_pairs.json") as f:
    pairs = json.load(f)

single_pairs = {k: v for k, v in pairs.items() if len(k) == 1}
pair_sets = {ch: set(p[0] for p in plist) for ch, plist in single_pairs.items()}

tongwei = {}
total = len(single_pairs)

for i, (ch, plist) in enumerate(single_pairs.items()):
    if i % 1000 == 0:
        print(f"  {i}/{total}...")

    tw_score = defaultdict(int)
    for partner, _ in plist:
        if partner not in pair_sets:
            continue
        for sibling in pair_sets[partner]:
            if sibling != ch:
                tw_score[sibling] += 1

    if tw_score:
        top = sorted(tw_score.items(), key=lambda x: -x[1])
        top = [(c, s) for c, s in top if s >= 2][:50]
        if top:
            tongwei[ch] = [[c, s] for c, s in top]

print(f"Done: {len(tongwei)} entries")

with open("static/config/phrase_tongwei.json", "w") as f:
    json.dump(tongwei, f, ensure_ascii=False, separators=(",", ":"))

for ch in ["月", "风", "山", "春", "明月", "清风"]:
    tw = tongwei.get(ch, [])
    print(f"{ch} 同位: {[f'{c}({s})' for c, s in tw[:8]]}")
