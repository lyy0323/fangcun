#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
从 poetry.csv 提取全部诗词，每条同时用诗-平水韵、词-词林正韵各检测一遍，
无论格律是否通过都原样保留，取更优解标注类型和元数据。
支持多进程加速和断点续跑。
"""

import csv
import json
import os
import re
import sys
from dataclasses import asdict
from multiprocessing import Pool, cpu_count
from typing import Optional, Tuple, Dict, Any, List

from tqdm import tqdm
from zhconv import convert

from checker import PoetryChecker
import config_loader

# ------------------------- 配置 -------------------------
POETRY_CSV = os.path.join(os.path.dirname(__file__), "..", "ancient_poems", "data2", "Poetry", "poetry.csv")
OUTPUT_DIR = os.path.join(os.path.dirname(__file__), "..", "full_poems")
OUTPUT_JSON = os.path.join(OUTPUT_DIR, "full_metadata.json")
CHECKPOINT_DIR = os.path.join(OUTPUT_DIR, "_checkpoints")
CHECKPOINT_INTERVAL = 10000  # 每处理 N 条保存一次中间结果

# 设为 None 处理全部数据；设为正整数则只处理前 N 条（便于调试）
MAX_ROWS: Optional[int] = None

# 多进程数（None = 自动检测 CPU 核心数）
NUM_WORKERS: Optional[int] = None

# ---- 全局 checker（每个子进程初始化一份） ----
_checker: Optional[PoetryChecker] = None


def _init_worker():
    """多进程 worker 初始化：在每个子进程中加载一份 checker"""
    global _checker
    char_dict = config_loader.load_char_dict()
    rhyme_books = config_loader.load_rhyme_books()
    rule_database = config_loader.load_rule_database()
    _checker = PoetryChecker(char_dict=char_dict, rhyme_books=rhyme_books, rule_database=rule_database)


# ------------------------- 数据加载 -------------------------
def load_poetry_csv(filepath: str, max_rows: Optional[int] = None):
    """加载 poetry.csv，返回 [(title, dynasty, author, content), ...]"""
    rows = []
    with open(filepath, "r", encoding="utf-8") as f:
        reader = csv.reader(f)
        for row in reader:
            if max_rows is not None and len(rows) >= max_rows:
                break
            if len(row) < 4:
                continue
            title = (row[0] or "").strip()
            dynasty = (row[1] or "").strip()
            author = (row[2] or "").strip()
            content = (row[3] or "").strip()
            if not content:
                continue
            rows.append((title, dynasty, author, content))
    return rows


def content_to_paragraphs(content: str) -> List[str]:
    """将连续正文按句号等拆成段落列表"""
    content = convert(content, "zh-cn")
    s = re.sub(r"([。！？；])", r"\1\n", content)
    parts = [p.strip() for p in s.split("\n") if p.strip()]
    return parts if parts else [content]


# ------------------------- 单条处理 -------------------------
def process_one(args: Tuple[int, str, str, str, str]) -> Dict[str, Any]:
    """处理单首诗词，返回带元数据的 dict"""
    idx, title, dynasty, author, content = args
    global _checker

    content_sc = convert(content, "zh-cn")
    content_flat = re.sub(r"\s+", "", content_sc)
    if not content_flat:
        return {
            "idx": idx,
            "title": convert(title, "zh-cn"),
            "author": convert(author, "zh-cn"),
            "content": content_flat,
            "paragraphs": [content_sc],
            "朝代": convert(dynasty, "zh-cn"),
            "type": "未定",
            "closest_rule": None,
            "error_count": -1,
            "error_count_shi": -1,
            "error_count_ci": -1,
            "warnings": [],
            "rhyme_name": None,
            "rhyme_chars": [],
            "rhyme_positions": [],
        }

    # 诗-平水韵、词-词林正韵 各检测一遍
    res_shi = _checker.check_auto(content_flat, "Shi", "Pingshuiyun")
    res_ci = _checker.check_auto(content_flat, "Ci", "Cilinzhengyun")

    has_shi = res_shi.closest_rule is not None
    has_ci = res_ci.closest_rule is not None
    err_shi = len(res_shi.errors) if res_shi.errors is not None else -1
    err_ci = len(res_ci.errors) if res_ci.errors is not None else -1

    # 取更优解
    if has_shi and has_ci:
        if err_shi <= err_ci:
            poem_type, check_result, error_count = "诗", res_shi, err_shi
        else:
            poem_type, check_result, error_count = "词", res_ci, err_ci
    elif has_shi:
        poem_type, check_result, error_count = "诗", res_shi, err_shi
    elif has_ci:
        poem_type, check_result, error_count = "词", res_ci, err_ci
    else:
        poem_type, check_result, error_count = "未定", None, -1

    # 提取元数据
    if check_result is not None:
        closest_rule = check_result.closest_rule.name
        rhyme_name = check_result.rhyme_name
        rhyme_positions = list(check_result.rhyme_positions) if check_result.rhyme_positions is not None else []
        rhyme_chars = list(check_result.rhyme_chars) if check_result.rhyme_chars is not None else []
        warnings = [
            {
                "positions": w.positions,
                "character": w.character,
                "warning_type": w.warning_type,
                "message": w.message,
            }
            for w in (check_result.warnings or [])
        ]
    else:
        closest_rule = None
        rhyme_name = None
        rhyme_positions = []
        rhyme_chars = []
        warnings = []

    paragraphs = content_to_paragraphs(content)

    return {
        "idx": idx,
        "title": convert(title, "zh-cn"),
        "author": convert(author, "zh-cn"),
        "content": content_flat,
        "paragraphs": paragraphs,
        "朝代": convert(dynasty, "zh-cn"),
        "type": poem_type,
        "closest_rule": closest_rule,
        "error_count": error_count,
        "error_count_shi": err_shi if has_shi else -1,
        "error_count_ci": err_ci if has_ci else -1,
        "warnings": warnings,
        "rhyme_name": rhyme_name,
        "rhyme_chars": rhyme_chars,
        "rhyme_positions": rhyme_positions,
    }


# ------------------------- 断点续跑 -------------------------
def get_checkpoint_path():
    return os.path.join(CHECKPOINT_DIR, "progress.json")


def save_checkpoint(results: List[Dict], processed_count: int):
    os.makedirs(CHECKPOINT_DIR, exist_ok=True)
    cp_path = get_checkpoint_path()
    with open(cp_path, "w", encoding="utf-8") as f:
        json.dump({"processed_count": processed_count, "results": results}, f, ensure_ascii=False)
    print(f"  [Checkpoint] 已保存 {processed_count} 条到 {cp_path}")


def load_checkpoint():
    cp_path = get_checkpoint_path()
    if os.path.exists(cp_path):
        with open(cp_path, "r", encoding="utf-8") as f:
            data = json.load(f)
        print(f"  [Checkpoint] 从断点恢复：已完成 {data['processed_count']} 条")
        return data["results"], data["processed_count"]
    return [], 0


# ------------------------- 主流程 -------------------------
def main():
    print("[Loader] 加载配置...")
    # 主进程也初始化一份（用于单进程模式或调试）
    _init_worker()

    print(f"[Loader] 读取 {POETRY_CSV} ...")
    rows = load_poetry_csv(POETRY_CSV, max_rows=MAX_ROWS)
    total = len(rows)
    print(f"[Loader] 共 {total} 条记录")

    # 断点续跑
    results, start_idx = load_checkpoint()
    if start_idx >= total:
        print("[Skip] 已全部处理完毕，直接写出。")
    else:
        remaining_rows = rows[start_idx:]
        tasks = [(start_idx + i, t, d, a, c) for i, (t, d, a, c) in enumerate(remaining_rows)]

        workers = NUM_WORKERS or max(1, cpu_count() - 1)
        print(f"[Process] 使用 {workers} 个进程处理剩余 {len(tasks)} 条...")

        batch = []
        with Pool(processes=workers, initializer=_init_worker) as pool:
            for result in tqdm(pool.imap(process_one, tasks, chunksize=200),
                               total=len(tasks), desc="格律检测", initial=0):
                batch.append(result)
                if len(batch) >= CHECKPOINT_INTERVAL:
                    results.extend(batch)
                    save_checkpoint(results, start_idx + len(results))
                    batch = []

        if batch:
            results.extend(batch)

    # 按原始顺序排序，去掉 idx 字段
    results.sort(key=lambda x: x["idx"])
    for r in results:
        del r["idx"]

    # 写出
    os.makedirs(OUTPUT_DIR, exist_ok=True)
    with open(OUTPUT_JSON, "w", encoding="utf-8") as f:
        json.dump(results, f, ensure_ascii=False, indent=2)

    # 统计
    stats = {}
    err_dist = {}
    for r in results:
        t = r["type"]
        stats[t] = stats.get(t, 0) + 1
        ec = r["error_count"]
        err_dist[ec] = err_dist.get(ec, 0) + 1

    print(f"\n[OK] 已写入: {OUTPUT_JSON}, 共 {len(results)} 条")
    print("--- 类型统计 ---")
    for t, cnt in sorted(stats.items(), key=lambda x: -x[1]):
        print(f"  {t}: {cnt}")
    print("--- error_count 分布 (前10) ---")
    for ec, cnt in sorted(err_dist.items(), key=lambda x: x[0])[:10]:
        print(f"  error_count={ec}: {cnt}")

    # 清理 checkpoint
    cp_path = get_checkpoint_path()
    if os.path.exists(cp_path):
        os.remove(cp_path)
        print("[Cleanup] 已删除 checkpoint 文件")


if __name__ == "__main__":
    main()
