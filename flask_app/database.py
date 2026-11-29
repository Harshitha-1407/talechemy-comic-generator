from __future__ import annotations

import sqlite3
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator

SCHEMA_PATH = Path(__file__).with_name("schema.sql")

# Additive columns are migrated in place so existing workspaces keep their data.
MIGRATIONS: dict[str, dict[str, str]] = {
    "projects": {
        "user_id": "TEXT REFERENCES users(id) ON DELETE SET NULL",
        "is_default": "INTEGER NOT NULL DEFAULT 0",
    },
    "ai_suggestions": {
        "user_id": "TEXT REFERENCES users(id) ON DELETE SET NULL",
    },
    "characters": {
        "reference_locked": "INTEGER NOT NULL DEFAULT 0",
        "portrait_path": "TEXT NOT NULL DEFAULT ''",
    },
    "panels": {
        "character_refs_json": "TEXT NOT NULL DEFAULT '[]'",
        "setting": "TEXT NOT NULL DEFAULT ''",
        "action": "TEXT NOT NULL DEFAULT ''",
        "visual_prompt": "TEXT NOT NULL DEFAULT ''",
        "aspect_ratio": "TEXT NOT NULL DEFAULT '16:9'",
        "caption_position": "TEXT NOT NULL DEFAULT 'bottom'",
        "bubble_position": "TEXT NOT NULL DEFAULT 'right'",
        "artwork_path": "TEXT NOT NULL DEFAULT ''",
    },
    "relationships": {
        "direction": "TEXT NOT NULL DEFAULT 'forward'",
        "strength": "INTEGER NOT NULL DEFAULT 3",
        "color": "TEXT NOT NULL DEFAULT ''",
    },
    "study_events": {
        "user_id": "TEXT REFERENCES users(id) ON DELETE SET NULL",
    },
    "study_ratings": {
        "user_id": "TEXT REFERENCES users(id) ON DELETE SET NULL",
    },
}


@contextmanager
def connect(database_path: str | Path) -> Iterator[sqlite3.Connection]:
    connection = sqlite3.connect(str(database_path), timeout=10)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    connection.execute("PRAGMA busy_timeout = 10000")
    try:
        yield connection
        connection.commit()
    except Exception:
        connection.rollback()
        raise
    finally:
        connection.close()


def init_database(database_path: str | Path) -> None:
    path = Path(database_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with connect(path) as connection:
        connection.execute("PRAGMA journal_mode = WAL")
        connection.executescript(SCHEMA_PATH.read_text(encoding="utf-8"))
        for table, columns in MIGRATIONS.items():
            existing = {row["name"] for row in connection.execute(f"PRAGMA table_info({table})").fetchall()}
            for column, definition in columns.items():
                if column not in existing:
                    connection.execute(f"ALTER TABLE {table} ADD COLUMN {column} {definition}")
        # Older records were written before accounts existed; derive ownership
        # from their project so study history follows the author when claimed.
        for table in ("ai_suggestions", "study_events", "study_ratings"):
            columns = {row["name"] for row in connection.execute(f"PRAGMA table_info({table})").fetchall()}
            if "user_id" in columns:
                connection.execute(
                    f"UPDATE {table} SET user_id = (SELECT user_id FROM projects WHERE projects.id = {table}.project_id) "
                    "WHERE user_id IS NULL"
                )
        # Auth indexes are created after migrations so legacy tables gain the
        # user_id column before the index is requested.
        connection.execute("CREATE INDEX IF NOT EXISTS idx_projects_user_default ON projects(user_id, is_default DESC, created_at ASC)")
        connection.execute("CREATE INDEX IF NOT EXISTS idx_study_events_user_created ON study_events(user_id, created_at DESC)")
        connection.execute("CREATE INDEX IF NOT EXISTS idx_study_ratings_user_created ON study_ratings(user_id, created_at DESC)")
