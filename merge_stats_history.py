#!/usr/bin/env python3
"""Export archived Postgres route stats and merge them into a live SQLite stats DB.

Export uses a read-only Postgres transaction. Import uses one SQLite transaction and
records the source digest, so repeating an import cannot double the counters.
"""

import argparse
import hashlib
import json
import os
import sqlite3
import sys
from datetime import date, datetime, timezone
from pathlib import Path


FIELDS = ("date", "source", "route", "call_count", "last_called_at")
CREATE_BATCHES = """
CREATE TABLE IF NOT EXISTS stats_import_batches (
    source_id TEXT PRIMARY KEY,
    sha256 TEXT NOT NULL,
    row_count INTEGER NOT NULL,
    call_count INTEGER NOT NULL,
    imported_at TEXT NOT NULL
)
"""


def export_postgres(output: Path, url: str) -> None:
    import psycopg

    if output.exists():
        raise ValueError(f"output already exists: {output}")
    tmp = output.with_name(output.name + ".partial")
    if tmp.exists():
        raise ValueError(f"partial output already exists: {tmp}")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    count = calls = 0
    try:
        with psycopg.connect(url, connect_timeout=15) as conn:
            with conn.cursor() as cur:
                cur.execute("SET TRANSACTION READ ONLY")
                cur.execute(
                    "SELECT date, source, route, call_count, last_called_at "
                    "FROM api_route_stats ORDER BY date, source, route"
                )
                with os.fdopen(fd, "w", encoding="utf-8") as out:
                    fd = -1
                    for row in cur:
                        record = dict(zip(FIELDS, row))
                        out.write(json.dumps(record, ensure_ascii=False, separators=(",", ":")) + "\n")
                        count += 1
                        calls += row[3]
        os.replace(tmp, output)
    except BaseException:
        if fd >= 0:
            os.close(fd)
        tmp.unlink(missing_ok=True)
        raise
    print(f"exported rows={count} calls={calls} path={output}")


def load_source(path: Path):
    digest = hashlib.sha256()
    rows = []
    seen = set()
    with path.open("rb") as inp:
        for n, raw in enumerate(inp, 1):
            digest.update(raw)
            record = json.loads(raw)
            if set(record) != set(FIELDS):
                raise ValueError(f"line {n}: unexpected fields")
            day, source, route, count, timestamp = (record[k] for k in FIELDS)
            date.fromisoformat(day)
            if not isinstance(source, str) or not isinstance(route, str):
                raise ValueError(f"line {n}: invalid key")
            if type(count) is not int or count < 0:
                raise ValueError(f"line {n}: invalid count")
            if timestamp is not None:
                if not isinstance(timestamp, str) or datetime.fromisoformat(timestamp).tzinfo is None:
                    raise ValueError(f"line {n}: invalid timestamp")
            key = (day, source, route)
            if key in seen:
                raise ValueError(f"line {n}: duplicate key")
            seen.add(key)
            rows.append((day, source, route, count, timestamp))
    if not rows:
        raise ValueError("empty import")
    return digest.hexdigest(), rows


def merge_sqlite(db: Path, source: Path, source_id: str, execute: bool) -> dict:
    if not db.is_file():
        raise ValueError(f"stats database does not exist: {db}")
    digest, rows = load_source(source)
    conn = sqlite3.connect(db, timeout=30)
    try:
        conn.execute("PRAGMA busy_timeout=30000")
        conn.execute("BEGIN IMMEDIATE" if execute else "BEGIN")
        conn.execute("SELECT 1 FROM api_route_stats LIMIT 1")
        exists = conn.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name='stats_import_batches'"
        ).fetchone()
        prior = (
            conn.execute("SELECT sha256 FROM stats_import_batches WHERE source_id=?", (source_id,)).fetchone()
            if exists else None
        )
        if prior and prior[0] != digest:
            raise ValueError(f"source_id {source_id!r} already imported with different content")
        if prior:
            print(f"already imported source={source_id} sha256={digest}")
            conn.rollback()
            return {"already_imported": True, "rows": len(rows)}

        conn.execute(
            "CREATE TEMP TABLE incoming (date TEXT, source TEXT, route TEXT, "
            "call_count INTEGER, last_called_at TEXT, PRIMARY KEY(date,source,route))"
        )
        conn.executemany("INSERT INTO incoming VALUES (?,?,?,?,?)", rows)
        overlap = conn.execute(
            "SELECT count(*),coalesce(sum(i.call_count),0) FROM incoming i "
            "JOIN api_route_stats s USING(date,source,route)"
        ).fetchone()
        total_before = conn.execute("SELECT coalesce(sum(call_count),0) FROM api_route_stats").fetchone()[0]
        total_added = sum(r[3] for r in rows)
        result = {
            "rows": len(rows), "calls_added": total_added,
            "overlap_keys": overlap[0], "overlap_calls_added": overlap[1],
            "total_before": total_before, "expected_total_after": total_before + total_added,
            "sha256": digest,
        }
        if execute:
            conn.execute(CREATE_BATCHES)
            conn.execute(
                "INSERT INTO api_route_stats(date,source,route,call_count,last_called_at) "
                "SELECT date,source,route,call_count,last_called_at FROM incoming WHERE true "
                "ON CONFLICT(date,source,route) DO UPDATE SET "
                "call_count=api_route_stats.call_count+excluded.call_count, "
                "last_called_at=CASE "
                "WHEN api_route_stats.last_called_at IS NULL THEN excluded.last_called_at "
                "WHEN excluded.last_called_at IS NULL THEN api_route_stats.last_called_at "
                "WHEN excluded.last_called_at>api_route_stats.last_called_at "
                "THEN excluded.last_called_at ELSE api_route_stats.last_called_at END"
            )
            actual = conn.execute("SELECT coalesce(sum(call_count),0) FROM api_route_stats").fetchone()[0]
            if actual != result["expected_total_after"]:
                raise RuntimeError(f"sum mismatch: {actual} != {result['expected_total_after']}")
            conn.execute(
                "INSERT INTO stats_import_batches VALUES (?,?,?,?,?)",
                (source_id, digest, len(rows), total_added, datetime.now(timezone.utc).isoformat()),
            )
            conn.commit()
        else:
            conn.rollback()
        return result
    except BaseException:
        conn.rollback()
        raise
    finally:
        conn.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    exp = sub.add_parser("export")
    exp.add_argument("--output", type=Path, required=True)
    exp.add_argument("--url-env", default="POSTGRES_URL_NON_POOLING")
    imp = sub.add_parser("import")
    imp.add_argument("--db", type=Path, required=True)
    imp.add_argument("--input", type=Path, required=True)
    imp.add_argument("--source-id", default="neon-pre-cutover")
    imp.add_argument("--execute", action="store_true", help="apply the import; default is dry run")
    args = parser.parse_args()
    if args.command == "export":
        url = os.environ.get(args.url_env)
        if not url:
            parser.error(f"{args.url_env} is not set")
        export_postgres(args.output, url)
    else:
        print(json.dumps(merge_sqlite(args.db, args.input, args.source_id, args.execute), sort_keys=True))


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"error: {exc}", file=sys.stderr)
        sys.exit(1)
