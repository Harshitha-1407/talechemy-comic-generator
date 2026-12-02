from __future__ import annotations

import os
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Iterator

SCHEMA_PATH = Path(__file__).with_name("schema.sql")

# Bump this whenever schema.sql or MIGRATIONS change. Remote databases skip the
# full migration pass when the stored version already matches, which keeps cold
# starts on serverless hosting from spending dozens of round trips on DDL.
SCHEMA_VERSION = "2"

TURSO_URL_ENV = "TURSO_DATABASE_URL"
TURSO_TOKEN_ENV = "TURSO_AUTH_TOKEN"

try:  # Optional so local SQLite development works without the package.
    import turso_serverless
except ImportError:  # pragma: no cover - exercised by deployments without Turso
    turso_serverless = None

# The remote driver raises its own DB-API exceptions; accept either backend in
# ``except`` clauses so constraint handling works the same way in production.
IntegrityError = (
    (sqlite3.IntegrityError,)
    if turso_serverless is None
    else (sqlite3.IntegrityError, turso_serverless.IntegrityError)
)


class DictRow(dict):
    """A row that supports both ``row["column"]`` and ``row[0]``.

    ``sqlite3.Row`` offers both styles but cannot be used with the remote
    driver. A dict subclass keeps the rest of the app unchanged, including
    ``dict(row)`` serialization, while positional lookups stay available for
    count and aggregate queries.
    """

    __slots__ = ("_values",)

    def __init__(self, keys: list[str] | tuple[str, ...], values: tuple[Any, ...]) -> None:
        super().__init__(zip(keys, values))
        self._values = values

    def __getitem__(self, key: int | str | slice) -> Any:
        if isinstance(key, (int, slice)):
            return self._values[key]
        return super().__getitem__(key)


def _remote_row_factory(cursor: Any, row: Any) -> DictRow:
    if hasattr(row, "keys"):
        keys = list(row.keys())
    else:
        keys = [column[0] for column in (cursor.description or ())]
    return DictRow(keys, tuple(row))

# Additive columns are migrated in place so existing workspaces keep their data.
MIGRATIONS: dict[str, dict[str, str]] = {
    "users": {
        "last_login_at": "TEXT",
    },
    "uploads": {
        "data": "BLOB",
    },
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


def turso_url() -> str | None:
    """Return the configured Turso URL, if the app should use remote storage."""

    value = (os.environ.get(TURSO_URL_ENV) or "").strip()
    return value or None


def using_turso() -> bool:
    return turso_url() is not None


@contextmanager
def connect(database_path: str | Path) -> Iterator[Any]:
    """Open a SQLite or Turso connection with matching transaction behavior.

    When ``TURSO_DATABASE_URL`` is set the path is ignored and every statement
    goes to the remote database, which is what makes data survive a redeploy on
    hosting with an ephemeral filesystem. Otherwise a local SQLite file is used.
    """

    remote_url = turso_url()
    if remote_url:
        if turso_serverless is None:
            raise RuntimeError(
                "TURSO_DATABASE_URL is set but the turso-serverless package is not installed. "
                "Run: pip install -r requirements.txt"
            )
        connection = turso_serverless.connect(
            remote_url,
            auth_token=(os.environ.get(TURSO_TOKEN_ENV) or "").strip() or None,
        )
        # Turso follows SQLite and leaves foreign keys off by default. Enable
        # them for this stream so deletes keep cascading between tables.
        connection.row_factory = _remote_row_factory
        connection.execute("PRAGMA foreign_keys = ON")
        try:
            yield connection
            connection.commit()
        except Exception:
            connection.rollback()
            raise
        finally:
            connection.close()
        return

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
    remote = using_turso()
    path = Path(database_path)
    if not remote:
        path.parent.mkdir(parents=True, exist_ok=True)
    with connect(path) as connection:
        if not remote:
            connection.execute("PRAGMA journal_mode = WAL")

        # The version marker lets a warm/remote database skip the full schema
        # pass. It is created separately so a brand-new database has somewhere
        # to record the version after the schema is applied.
        connection.execute("CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
        version_row = connection.execute("SELECT value FROM app_meta WHERE key = 'schema_version'").fetchone()
        version = version_row["value"] if version_row else None

        if version != SCHEMA_VERSION:
            script = SCHEMA_PATH.read_text(encoding="utf-8")
            if remote:
                # The remote engine does not persist SQLite file pragmas.
                script = "\n".join(
                    line for line in script.splitlines() if not line.strip().upper().startswith("PRAGMA")
                )
            connection.executescript(script)
            for table, columns in MIGRATIONS.items():
                existing = {row["name"] for row in connection.execute(f"PRAGMA table_info({table})").fetchall()}
                for column, definition in columns.items():
                    if column not in existing:
                        connection.execute(f"ALTER TABLE {table} ADD COLUMN {column} {definition}")
            # Older records were written before accounts existed; derive
            # ownership from their project so study history follows the author
            # when claimed.
            for table in ("ai_suggestions", "study_events", "study_ratings"):
                columns = {row["name"] for row in connection.execute(f"PRAGMA table_info({table})").fetchall()}
                if "user_id" in columns:
                    connection.execute(
                        f"UPDATE {table} SET user_id = (SELECT user_id FROM projects WHERE projects.id = {table}.project_id) "
                        "WHERE user_id IS NULL"
                    )
            # Auth indexes are created after migrations so legacy tables gain
            # the user_id column before the index is requested.
            connection.execute("CREATE INDEX IF NOT EXISTS idx_projects_user_default ON projects(user_id, is_default DESC, created_at ASC)")
            connection.execute("CREATE INDEX IF NOT EXISTS idx_study_events_user_created ON study_events(user_id, created_at DESC)")
            connection.execute("CREATE INDEX IF NOT EXISTS idx_study_ratings_user_created ON study_ratings(user_id, created_at DESC)")
            connection.execute(
                "INSERT INTO app_meta (key, value) VALUES ('schema_version', ?) "
                "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                (SCHEMA_VERSION,),
            )

        # Drop expired sessions and idle browser-session rows so the table does
        # not grow forever across restarts.
        current = datetime.now(timezone.utc)
        idle_cutoff = (current - timedelta(days=30)).isoformat(timespec="microseconds")
        connection.execute(
            "DELETE FROM auth_sessions WHERE (expires_at IS NOT NULL AND expires_at <= ?) OR updated_at <= ?",
            (current.isoformat(timespec="microseconds"), idle_cutoff),
        )
