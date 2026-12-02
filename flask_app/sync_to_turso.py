"""Copy an existing local Talechemy SQLite workspace into Turso.

Usage (from the repository root, with the Turso variables set):

    python flask_app/sync_to_turso.py

The script initializes the remote schema, uploads image bytes that still live
only in ``flask_app/instance/uploads``, and copies every workspace table in
foreign-key order. It is safe to run more than once; rows are upserted by
primary key. ``app_meta`` is left alone so the remote schema version stays
current.
"""

from __future__ import annotations

import hashlib
import mimetypes
import os
import sqlite3
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent
REPO_ROOT = ROOT.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from database import (  # noqa: E402
    TURSO_TOKEN_ENV,
    TURSO_URL_ENV,
    connect,
    init_database,
)

TABLE_ORDER = [
    "users",
    "projects",
    "uploads",
    "worlds",
    "chapters",
    "scenes",
    "scene_versions",
    "characters",
    "relationships",
    "panels",
    "ai_suggestions",
    "study_events",
    "study_ratings",
    "login_events",
    "auth_sessions",
    "user_avatars",
]
SKIPPED_TABLES = {"app_meta", "sqlite_sequence"}


def quote_identifier(value: str) -> str:
    return '"' + value.replace('"', '""') + '"'


def table_names(connection: Any) -> set[str]:
    rows = connection.execute("SELECT name FROM sqlite_master WHERE type = 'table'").fetchall()
    return {str(row[0]) for row in rows}


def table_info(connection: Any, table: str) -> list[Any]:
    return connection.execute(f"PRAGMA table_info({quote_identifier(table)})").fetchall()


def primary_keys(connection: Any, table: str) -> list[str]:
    info = table_info(connection, table)
    ordered = sorted((int(row["pk"]), str(row["name"])) for row in info if int(row["pk"]) > 0)
    return [name for _, name in ordered]


def upsert_sql(table: str, columns: list[str], keys: list[str]) -> str:
    placeholders = ", ".join("?" for _ in columns)
    sql = (
        f"INSERT INTO {quote_identifier(table)} "
        f"({', '.join(quote_identifier(column) for column in columns)}) "
        f"VALUES ({placeholders})"
    )
    if not keys or any(key not in columns for key in keys):
        return sql
    updates = [column for column in columns if column not in keys]
    conflict = ", ".join(quote_identifier(key) for key in keys)
    if not updates:
        return f"{sql} ON CONFLICT({conflict}) DO NOTHING"
    assignments = ", ".join(
        f"{quote_identifier(column)} = excluded.{quote_identifier(column)}" for column in updates
    )
    return f"{sql} ON CONFLICT({conflict}) DO UPDATE SET {assignments}"


def image_bytes(row: Any, upload_root: Path) -> bytes | None:
    if "data" in row.keys() and row["data"]:
        return bytes(row["data"])
    try:
        path = upload_root / str(row["project_id"]) / str(row["stored_name"])
        return path.read_bytes()
    except OSError:
        return None


def legacy_avatar(row: Any) -> tuple[str, str, bytes] | None:
    """Read an avatar stored by the old file-based flow, if it still exists."""

    raw_path = str(row["avatar_path"] or "").replace("\\", "/")
    if not raw_path or raw_path.startswith("db:avatar/"):
        return None
    if "/static/images/avatars/" in raw_path:
        candidate = REPO_ROOT / raw_path.lstrip("/")
        if not candidate.is_file():
            candidate = ROOT / raw_path.replace("flask_app/", "", 1).lstrip("/")
    else:
        candidate = Path(raw_path)
    try:
        data = candidate.read_bytes()
    except OSError:
        return None
    content_type = mimetypes.guess_type(candidate.name)[0] or "image/png"
    version = hashlib.sha256(data).hexdigest()[:10]
    return f"db:avatar/{row['id']}/{version}", content_type, data


def sync_database(local_path: Path, remote: Any, upload_root: Path | None = None) -> dict[str, int]:
    """Copy local rows into an initialized remote connection."""

    upload_root = upload_root or ROOT / "instance" / "uploads"
    local = sqlite3.connect(str(local_path))
    local.row_factory = sqlite3.Row
    local_tables = table_names(local)
    remote_tables = table_names(remote)
    copied: dict[str, int] = {}

    try:
        for table in TABLE_ORDER:
            if table not in local_tables or table not in remote_tables:
                continue
            local_columns = [str(row["name"]) for row in table_info(local, table)]
            remote_columns = [str(row["name"]) for row in table_info(remote, table)]
            columns = [column for column in local_columns if column in remote_columns]
            if not columns:
                continue
            keys = [key for key in primary_keys(local, table) if key in columns]
            rows = local.execute(
                f"SELECT {', '.join(quote_identifier(column) for column in columns)} "
                f"FROM {quote_identifier(table)}"
            )
            statement = upsert_sql(table, columns, keys)
            count = 0
            pending_avatars: dict[str, tuple[str, bytes, str]] = {}
            for row in rows:
                values = [row[column] for column in columns]
                if table == "uploads":
                    data = image_bytes(row, upload_root)
                    if data is not None and "data" in columns:
                        values[columns.index("data")] = data
                if table == "users" and "avatar_path" in columns:
                    avatar = legacy_avatar(row)
                    if avatar is not None:
                        marker, content_type, data = avatar
                        values[columns.index("avatar_path")] = marker
                        pending_avatars[str(row["id"])] = (
                            content_type,
                            data,
                            str(row["updated_at"] or "synced"),
                        )
                remote.execute(statement, tuple(values))
                count += 1
            if pending_avatars:
                # Store the legacy avatar bytes right after their owners exist.
                for user_id, (content_type, data, updated_at) in pending_avatars.items():
                    remote.execute(
                        "INSERT INTO user_avatars (user_id, content_type, data, updated_at) VALUES (?, ?, ?, ?) "
                        "ON CONFLICT(user_id) DO UPDATE SET content_type = excluded.content_type, "
                        "data = excluded.data, updated_at = excluded.updated_at",
                        (user_id, content_type, data, updated_at),
                    )
            copied[table] = count
        return copied
    finally:
        local.close()


def main() -> int:
    if not (os.environ.get(TURSO_URL_ENV) or "").strip():
        print(f"Set {TURSO_URL_ENV} (and usually {TURSO_TOKEN_ENV}) before running this script.", file=sys.stderr)
        return 2
    local_path = Path(os.environ.get("TALECHEMY_DATABASE", str(ROOT / "instance" / "talechemy.sqlite3")))
    if not local_path.is_file():
        print(f"Local database not found: {local_path}", file=sys.stderr)
        return 2

    print(f"Preparing remote schema for {local_path} ...")
    init_database(local_path)
    with connect(local_path) as remote:
        copied = sync_database(local_path, remote, ROOT / "instance" / "uploads")
    print("Copied rows into Turso:")
    for table, count in copied.items():
        print(f"  {table}: {count}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
