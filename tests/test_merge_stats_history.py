import json
import sqlite3

import pytest

from merge_stats_history import merge_sqlite


def test_merge_is_additive_and_idempotent(tmp_path):
    db = tmp_path / "stats.sqlite3"
    source = tmp_path / "neon.jsonl"
    with sqlite3.connect(db) as conn:
        conn.execute(
            "CREATE TABLE api_route_stats (date TEXT NOT NULL, source TEXT NOT NULL, "
            "route TEXT NOT NULL, call_count INTEGER NOT NULL, last_called_at TEXT, "
            "PRIMARY KEY(date,source,route))"
        )
        conn.execute(
            "INSERT INTO api_route_stats VALUES (?,?,?,?,?)",
            ("2026-09-27", "api", "/api/rhyme/lookup", 3, "2026-09-27T23:50:00+08:00"),
        )
    records = [
        dict(date="2026-09-26", source="frontend", route="_event:copy_text", call_count=7,
             last_called_at="2026-09-26T17:00:00+08:00"),
        dict(date="2026-09-27", source="api", route="/api/rhyme/lookup", call_count=5,
             last_called_at="2026-09-27T11:20:00+08:00"),
    ]
    source.write_text("".join(json.dumps(r) + "\n" for r in records))
    preview = merge_sqlite(db, source, "neon-pre-cutover", False)
    assert (preview["rows"], preview["overlap_keys"], preview["expected_total_after"]) == (2, 1, 15)
    with sqlite3.connect(db) as conn:
        assert conn.execute("SELECT sum(call_count) FROM api_route_stats").fetchone()[0] == 3

    result = merge_sqlite(db, source, "neon-pre-cutover", True)
    assert result["calls_added"] == 12
    with sqlite3.connect(db) as conn:
        assert conn.execute("SELECT sum(call_count) FROM api_route_stats").fetchone()[0] == 15
        assert conn.execute(
            "SELECT call_count,last_called_at FROM api_route_stats WHERE date='2026-09-27'"
        ).fetchone() == (8, "2026-09-27T23:50:00+08:00")
    assert merge_sqlite(db, source, "neon-pre-cutover", True)["already_imported"]
    source.write_text(source.read_text() + json.dumps(dict(records[0], route="new")) + "\n")
    with pytest.raises(ValueError, match="different content"):
        merge_sqlite(db, source, "neon-pre-cutover", True)
