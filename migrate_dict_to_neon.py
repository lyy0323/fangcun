#!/usr/bin/env python3
"""
migrate_dict_to_neon.py
=======================
将字典 JSON 数据迁移到 Neon PostgreSQL。

用法:
    POSTGRES_URL=... python migrate_dict_to_neon.py

迁移内容:
    - char_definitions.json → char_defs
    - phrase_head.json + phrase_tail.json → phrases
    - phrase_pairs.json → pairs
    - phrase_tongwei.json → tongwei
    - allusion_entries.json + allusion_index.json → allusions + allusion_idx
"""

import json
import os
import sys
import time

CFG = os.environ.get("FANGCUN_CONFIG_DIR", "static/config")
POSTGRES_URL = os.environ.get("POSTGRES_URL")

if not POSTGRES_URL:
    print("ERROR: POSTGRES_URL not set")
    sys.exit(1)

import psycopg
from psycopg.rows import dict_row

DDL = """
DROP TABLE IF EXISTS allusion_idx CASCADE;
DROP TABLE IF EXISTS allusions CASCADE;
DROP TABLE IF EXISTS tongwei CASCADE;
DROP TABLE IF EXISTS pairs CASCADE;
DROP TABLE IF EXISTS phrases CASCADE;
DROP TABLE IF EXISTS char_defs CASCADE;
DROP TABLE IF EXISTS sg_char_defs CASCADE;

CREATE TABLE char_defs (
    ch TEXT PRIMARY KEY,
    defs JSONB NOT NULL
);

CREATE TABLE sg_char_defs (
    ch TEXT PRIMARY KEY,
    defs JSONB NOT NULL
);

CREATE TABLE pairs (
    term TEXT NOT NULL,
    paired TEXT NOT NULL,
    freq INT NOT NULL,
    PRIMARY KEY (term, paired)
);

CREATE TABLE tongwei (
    ch TEXT NOT NULL,
    sibling TEXT NOT NULL,
    score INT NOT NULL,
    PRIMARY KEY (ch, sibling)
);

CREATE TABLE allusions (
    id INT PRIMARY KEY,
    word TEXT NOT NULL,
    data JSONB NOT NULL
);

CREATE TABLE allusion_idx (
    ch TEXT NOT NULL,
    entry_id INT NOT NULL,
    PRIMARY KEY (ch, entry_id)
);
"""

INDEXES = [
    "CREATE INDEX IF NOT EXISTS idx_allusions_word ON allusions(word)",
]


def load_json(name):
    path = os.path.join(CFG, name)
    print(f"  Loading {path} ...", end=" ", flush=True)
    with open(path, "r") as f:
        data = json.load(f)
    print(f"OK")
    return data


def migrate():
    t0 = time.time()
    conn = psycopg.connect(POSTGRES_URL)
    conn.autocommit = False

    print("=== Creating tables ===")
    with conn.cursor() as cur:
        cur.execute(DDL)
    conn.commit()

    # --- char_defs ---
    print("\n=== char_defs ===")
    defs = load_json("char_definitions.json")
    with conn.cursor() as cur:
        cur.execute("TRUNCATE char_defs")
        with cur.copy("COPY char_defs (ch, defs) FROM STDIN") as copy:
            for ch, d in defs.items():
                copy.write_row((ch, json.dumps(d, ensure_ascii=False)))
    conn.commit()
    print(f"  {len(defs)} rows")

    # --- sg_char_defs（上古释义）---
    print("\n=== sg_char_defs ===")
    sg = load_json("sg_char_definitions.json")
    with conn.cursor() as cur:
        cur.execute("TRUNCATE sg_char_defs")
        with cur.copy("COPY sg_char_defs (ch, defs) FROM STDIN") as copy:
            for ch, d in sg.items():
                copy.write_row((ch, json.dumps(d, ensure_ascii=False)))
    conn.commit()
    print(f"  {len(sg)} rows")
    del sg

    # --- pairs ---
    print("\n=== pairs ===")
    pairs = load_json("phrase_pairs.json")
    count = 0
    with conn.cursor() as cur:
        cur.execute("TRUNCATE pairs")
        with cur.copy("COPY pairs (term, paired, freq) FROM STDIN") as copy:
            for term, plist in pairs.items():
                for paired, freq in plist:
                    copy.write_row((term, paired, freq))
                    count += 1
    conn.commit()
    print(f"  {count} rows")
    del pairs

    # --- tongwei ---
    print("\n=== tongwei ===")
    tw = load_json("phrase_tongwei.json")
    count = 0
    with conn.cursor() as cur:
        cur.execute("TRUNCATE tongwei")
        with cur.copy("COPY tongwei (ch, sibling, score) FROM STDIN") as copy:
            for ch, slist in tw.items():
                for sibling, score in slist:
                    copy.write_row((ch, sibling, score))
                    count += 1
    conn.commit()
    print(f"  {count} rows")

    # --- allusions ---
    print("\n=== allusions ===")
    entries = load_json("allusion_entries.json")
    with conn.cursor() as cur:
        cur.execute("TRUNCATE allusions CASCADE")
        with cur.copy("COPY allusions (id, word, data) FROM STDIN") as copy:
            for i, entry in enumerate(entries):
                copy.write_row((i, entry.get("w", ""), json.dumps(entry, ensure_ascii=False)))
    conn.commit()
    print(f"  {len(entries)} rows")

    # --- allusion_idx ---
    print("\n=== allusion_idx ===")
    idx = load_json("allusion_index.json")
    count = 0
    with conn.cursor() as cur:
        cur.execute("TRUNCATE allusion_idx")
        with cur.copy("COPY allusion_idx (ch, entry_id) FROM STDIN") as copy:
            for ch, ids in idx.items():
                for eid in ids:
                    copy.write_row((ch, eid))
                    count += 1
    conn.commit()
    print(f"  {count} rows")

    # --- Indexes ---
    print("\n=== Creating indexes ===")
    with conn.cursor() as cur:
        for idx_sql in INDEXES:
            cur.execute(idx_sql)
    conn.commit()

    # --- Verify ---
    print("\n=== Verification ===")
    with conn.cursor() as cur:
        for table in ["char_defs", "pairs", "tongwei", "allusions", "allusion_idx"]:
            cur.execute(f"SELECT COUNT(*) FROM {table}")
            print(f"  {table}: {cur.fetchone()[0]:,} rows")

    conn.close()
    print(f"\nDone in {time.time() - t0:.1f}s")


if __name__ == "__main__":
    migrate()
