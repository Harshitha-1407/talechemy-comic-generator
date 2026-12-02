from __future__ import annotations

import base64
import binascii
import csv
import io
import json
import logging
import os
import re
import secrets
import shutil
import sqlite3
import sys
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from flask import Flask, abort, jsonify, make_response, redirect, render_template, request, send_file, send_from_directory, session, url_for
from flask.sessions import SecureCookieSession, SessionInterface
from itsdangerous import BadSignature, URLSafeSerializer
from werkzeug.exceptions import HTTPException
from werkzeug.security import check_password_hash, generate_password_hash
from werkzeug.utils import secure_filename

ROOT = Path(__file__).resolve().parent
REPO_ROOT = ROOT.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from services.image_service import (  # noqa: E402
    ImageProviderConfigurationError,
    ImageProviderError,
    effective_generation_mode,
    generation_status,
    save_panel as save_panel_image,
    save_portrait as save_portrait_image,
)
from services.llm_service import build_context_summary, generate_suggestions as generate_llm_suggestions  # noqa: E402
from database import IntegrityError, connect, init_database, using_turso  # noqa: E402
from ai import TOOLS as AI_TOOLS, generate as generate_suggestions  # noqa: E402
from illustration import render_panel as render_panel_image, description_from_scene  # noqa: E402

INSTANCE = ROOT / "instance"
INSTANCE.mkdir(parents=True, exist_ok=True)


def load_session_secret() -> str:
    configured = os.environ.get("FLASK_SECRET_KEY")
    if configured:
        return configured
    secret_path = INSTANCE / ".session-secret"
    try:
        descriptor = os.open(secret_path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    except FileExistsError:
        return secret_path.read_text(encoding="utf-8").strip()
    secret = secrets.token_urlsafe(48)
    with os.fdopen(descriptor, "w", encoding="utf-8") as secret_file:
        secret_file.write(secret)
    return secret


app = Flask(__name__, template_folder="templates", static_folder="static", instance_path=str(INSTANCE))
try:
    from flask_cors import CORS
    CORS(app, supports_credentials=True)
except ImportError:
    pass
app.config.update(
    SECRET_KEY=load_session_secret(),
    DATABASE=os.environ.get("TALECHEMY_DATABASE", str(INSTANCE / "talechemy.sqlite3")),
    UPLOAD_FOLDER=str(INSTANCE / "uploads"),
    MAX_CONTENT_LENGTH=5 * 1024 * 1024 + 1024,
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE="Lax",
    SESSION_COOKIE_SECURE=os.environ.get("TALECHEMY_COOKIE_SECURE", "1" if os.environ.get("FLASK_ENV") == "production" or os.environ.get("VERCEL") == "1" else "0") == "1",
    PERMANENT_SESSION_LIFETIME=60 * 60 * 24 * 30,
    TEMPLATES_AUTO_RELOAD=True,
    SEND_FILE_MAX_AGE_DEFAULT=0,
)
logging.basicConfig(level=os.environ.get("LOG_LEVEL", "INFO"))
logger = logging.getLogger("talechemy")
init_database(app.config["DATABASE"])

ALLOWED_SETTINGS = {"theme", "autosave", "notifications", "default_genre", "default_writing_style", "default_art_style", "page_size", "author_name", "cover_page", "sidebar_collapsed", "include_characters"}
WORLD_FIELDS = {"title", "genre", "writing_style", "art_style", "description", "first_spark", "story_seed", "character_seed", "status", "cover_upload_id"}
CHARACTER_FIELDS = {"name", "role", "age", "appearance", "personality", "background", "motivation", "strengths", "weaknesses", "goals", "secrets", "visual", "portrait_upload_id", "reference_locked"}
PANEL_FIELDS = {"description", "visual_prompt", "dialogue", "caption", "art_style", "mood", "lighting", "camera", "setting", "action", "layout", "aspect_ratio", "caption_position", "bubble_position", "image_upload_id", "character_refs"}
PANEL_ASPECTS = {"16:9", "4:3", "1:1", "Webtoon"}
CAPTION_POSITIONS = {"top", "bottom"}
BUBBLE_POSITIONS = {"left", "right", "center"}
CHARACTER_IMAGE_DIR = ROOT / "static" / "images" / "characters"
GENERATED_COMIC_DIR = ROOT.parent / "generated" / "comics"
BRAND_LOGO_PATH = ROOT / "static" / "images" / "talechemy-logo.png"
RELATIONSHIP_DIRECTIONS = {"forward", "backward", "bidirectional"}
ALLOWED_STATUSES = {"Draft", "Completed", "Archived"}
MAX_TEXT = 50000


@app.context_processor
def inject_brand_logo() -> dict[str, str]:
    """Expose the uploaded logo URL only when the file actually exists."""

    try:
        version = BRAND_LOGO_PATH.stat().st_mtime_ns if BRAND_LOGO_PATH.is_file() else 0
    except OSError:
        version = 0
    if not version:
        return {"brand_logo_url": ""}
    return {"brand_logo_url": url_for("static", filename="images/talechemy-logo.png") + f"?v={version}"}

DEMO_IDENTITY = "demo@talech.my"
DEMO_DISPLAY_NAME = "Local Demo Author"
AUTH_IDENTITY_PATTERN = re.compile(r"^[A-Za-z0-9._%+\-@]+$")


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="microseconds")


def new_id() -> str:
    return uuid.uuid4().hex


def current_project_id() -> str:
    project_id = session.get("project_id")
    if not project_id:
        abort(401, description="Workspace session is missing. Sign in to open your workspace.")
    if not app.config.get("TESTING") and not session.get("user_id"):
        abort(401, description="Sign in to open your Talechemy workspace.")
    with connect(app.config["DATABASE"]) as db:
        project = db.execute("SELECT id, user_id FROM projects WHERE id = ?", (project_id,)).fetchone()
    if project is None:
        session.pop("project_id", None)
        abort(401, description="Workspace session is missing. Sign in to open your workspace.")
    user_id = session.get("user_id")
    if user_id and project["user_id"] and str(project["user_id"]) != str(user_id):
        abort(403, description="This workspace belongs to another author.")
    return str(project_id)


def current_user(required: bool = False) -> sqlite3.Row | None:
    user_id = session.get("user_id")
    if not user_id:
        if required:
            abort(401, description="Sign in to continue.")
        return None
    with connect(app.config["DATABASE"]) as db:
        user = db.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
    if user is None:
        session.pop("user_id", None)
        session.pop("project_id", None)
        if required:
            abort(401, description="Your author session expired. Sign in again.")
    return user


def avatar_url(path: str | None) -> str | None:
    if not path:
        return None
    normalized = str(path).replace("\\", "/")
    if normalized.startswith("db:avatar/"):
        parts = normalized.split("/")
        if len(parts) < 2 or not parts[1]:
            return None
        version = parts[2] if len(parts) > 2 else ""
        query = f"?v={version}" if version else ""
        return f"{url_for('serve_avatar', user_id=parts[1])}{query}"
    if "static/images/avatars/" in normalized:
        return "/static/images/avatars/" + normalized.rsplit("/", 1)[-1]
    if normalized.startswith(("/static/", "/api/")):
        return normalized
    return None


def serialize_user(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": str(row["id"]),
        "display_name": row["display_name"],
        "email": row["email"],
        "author_role": row["author_role"],
        "bio": row["bio"],
        "default_theme": row["default_theme"],
        "avatar_path": row["avatar_path"],
        "avatar_url": avatar_url(row["avatar_path"]),
        "last_login_at": row["last_login_at"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def serialize_auth_state(user: sqlite3.Row | None, project_id: str | None = None, settings: dict[str, Any] | None = None) -> dict[str, Any]:
    if user is None:
        return {"authenticated": False, "user": None, "project": None}
    if project_id is None:
        project_id = session.get("project_id")
    if settings is None and project_id:
        with connect(app.config["DATABASE"]) as db:
            project = db.execute("SELECT settings_json FROM projects WHERE id = ?", (project_id,)).fetchone()
        settings = parse_json(project["settings_json"], {}) if project else {}
    return {
        "authenticated": True,
        "user": serialize_user(user),
        "project": {"id": project_id, "settings": settings or {}},
    }


def clean_identity(value: Any, field: str = "Email or handle") -> str:
    identity = clean_text(value, field, 160, required=True)
    if not AUTH_IDENTITY_PATTERN.fullmatch(identity):
        abort(400, description=f"{field} may only contain letters, numbers, and . _ % + - @ characters.")
    return identity


def clean_password(value: Any, field: str = "Password") -> str:
    password = clean_text(value, field, 200, required=True, strip=False)
    if len(password) < 6:
        abort(400, description=f"{field} must be at least 6 characters.")
    return password


def clean_remember(value: Any) -> bool:
    if value is None:
        return False
    if not isinstance(value, bool):
        abort(400, description="Remember me must be true or false.")
    return value


def claim_legacy_projects(db: sqlite3.Connection, user_id: str, preferred_project_id: str | None = None, claim_all: bool = False) -> str:
    """Attach pre-account demo workspaces to an author instead of losing them."""

    timestamp = now()
    if preferred_project_id:
        db.execute(
            "UPDATE projects SET user_id = ?, is_default = 1, updated_at = ? WHERE id = ? AND user_id IS NULL",
            (user_id, timestamp, preferred_project_id),
        )
    if claim_all:
        db.execute("UPDATE projects SET user_id = ?, updated_at = ? WHERE user_id IS NULL", (user_id, timestamp))
    project = db.execute(
        "SELECT id FROM projects WHERE user_id = ? ORDER BY is_default DESC, created_at ASC LIMIT 1",
        (user_id,),
    ).fetchone()
    if project is None:
        project_id = new_id()
        db.execute(
            "INSERT INTO projects (id, user_id, is_default, name, settings_json, created_at, updated_at) VALUES (?, ?, 1, ?, ?, ?, ?)",
            (project_id, user_id, "My Talechemy workspace", "{}", timestamp, timestamp),
        )
        return project_id
    db.execute("UPDATE projects SET is_default = 0 WHERE user_id = ?", (user_id,))
    db.execute("UPDATE projects SET is_default = 1 WHERE id = ?", (project["id"],))
    return str(project["id"])


def apply_author_defaults(db: sqlite3.Connection, project_id: str, display_name: str, default_theme: str, replace_theme: bool = False) -> dict[str, Any]:
    project = db.execute("SELECT settings_json FROM projects WHERE id = ?", (project_id,)).fetchone()
    settings = parse_json(project["settings_json"], {}) if project else {}
    settings["author_name"] = display_name
    if replace_theme or not settings.get("theme"):
        settings["theme"] = default_theme
    db.execute("UPDATE projects SET settings_json = ?, updated_at = ? WHERE id = ?", (json.dumps(settings, ensure_ascii=False), now(), project_id))
    return settings


LOGIN_METHODS = {"password", "register", "demo"}


def record_login(
    db: sqlite3.Connection,
    *,
    user_id: str | None,
    identity: str,
    method: str,
    success: bool,
    timestamp: str | None = None,
) -> None:
    """Persist every sign-in attempt and update the author's last login time."""

    if method not in LOGIN_METHODS:
        raise ValueError(f"Unsupported login method: {method}")
    created_at = timestamp or now()
    forwarded = request.headers.get("X-Forwarded-For", "").split(",", 1)[0].strip()
    db.execute(
        "INSERT INTO login_events (id, user_id, identity, method, success, ip_address, user_agent, created_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        (
            new_id(),
            user_id,
            identity[:160],
            method,
            1 if success else 0,
            (forwarded or request.remote_addr or "")[:64],
            request.headers.get("User-Agent", "")[:256],
            created_at,
        ),
    )
    if success and user_id:
        db.execute("UPDATE users SET last_login_at = ? WHERE id = ?", (created_at, user_id))


def sign_in_session(user_id: str, project_id: str, remember: bool) -> None:
    previous_session_id = getattr(session, "sid", None)
    session.clear()
    if previous_session_id:
        # Rotate the server-side session id on sign-in to prevent fixation, and
        # remove the anonymous/pre-login session row.
        with connect(app.config["DATABASE"]) as db:
            db.execute("DELETE FROM auth_sessions WHERE id = ?", (previous_session_id,))
        if hasattr(session, "sid"):
            del session.sid
    session["user_id"] = str(user_id)
    session["project_id"] = str(project_id)
    session.permanent = bool(remember)
    session.modified = True


def json_body() -> dict[str, Any]:
    body = request.get_json(silent=True)
    if body is None:
        return {}
    if not isinstance(body, dict):
        abort(400, description="Request body must be a JSON object.")
    return body


def clean_text(value: Any, field: str, maximum: int = MAX_TEXT, required: bool = False, strip: bool = True) -> str:
    if value is None:
        value = ""
    if not isinstance(value, str):
        abort(400, description=f"{field} must be text.")
    value = value.strip() if strip else value
    if required and not value:
        abort(400, description=f"{field} is required.")
    if len(value) > maximum:
        abort(400, description=f"{field} must be no longer than {maximum} characters.")
    return value


def parse_json(value: str | None, fallback: Any) -> Any:
    if not value:
        return fallback
    try:
        return json.loads(value)
    except (TypeError, json.JSONDecodeError):
        return fallback


class SQLiteSessionInterface(SessionInterface):
    """Keep session data in SQLite so sign-ins survive server restarts.

    The browser cookie only carries a signed, random session id. All author and
    project state lives in the ``auth_sessions`` table.
    """

    SALT = "talechemy.session"

    def _serializer(self, app: Flask) -> URLSafeSerializer:
        return URLSafeSerializer(app.config["SECRET_KEY"], salt=self.SALT)

    def _connect(self, app: Flask):
        return connect(app.config["DATABASE"])

    def open_session(self, app: Flask, request) -> SecureCookieSession:
        raw = request.cookies.get(self.get_cookie_name(app))
        if not raw:
            return SecureCookieSession()
        try:
            session_id = self._serializer(app).loads(raw)
        except BadSignature:
            return SecureCookieSession()
        if not isinstance(session_id, str) or not session_id:
            return SecureCookieSession()
        with self._connect(app) as db:
            row = db.execute(
                "SELECT data_json, permanent, expires_at FROM auth_sessions WHERE id = ?",
                (session_id,),
            ).fetchone()
            if row is None:
                return SecureCookieSession()
            if row["expires_at"] and row["expires_at"] <= now():
                db.execute("DELETE FROM auth_sessions WHERE id = ?", (session_id,))
                return SecureCookieSession()
        stored = parse_json(row["data_json"], {})
        session = SecureCookieSession(stored if isinstance(stored, dict) else {})
        session.permanent = bool(row["permanent"])
        session.sid = session_id
        session.modified = False
        return session

    def save_session(self, app: Flask, session: SecureCookieSession, response) -> None:
        name = self.get_cookie_name(app)
        domain = self.get_cookie_domain(app)
        path = self.get_cookie_path(app)
        secure = self.get_cookie_secure(app)
        httponly = self.get_cookie_httponly(app)
        samesite = self.get_cookie_samesite(app)
        partitioned = self.get_cookie_partitioned(app)

        # Flask keeps the permanent flag inside the session dict, so ignore it
        # when deciding whether the session still holds real author data.
        has_payload = any(key != "_permanent" for key in session)
        if not has_payload:
            session_id = getattr(session, "sid", None)
            if session_id:
                with self._connect(app) as db:
                    db.execute("DELETE FROM auth_sessions WHERE id = ?", (session_id,))
            if request.cookies.get(name):
                response.delete_cookie(name, domain=domain, path=path, secure=secure, httponly=httponly, samesite=samesite, partitioned=partitioned)
            return

        session_id = getattr(session, "sid", None)
        is_new = not session_id
        if session_id and not session.modified:
            return
        if is_new:
            session_id = secrets.token_urlsafe(32)

        permanent = bool(session.permanent)
        expires = self.get_expiration_time(app, session)
        timestamp = now()
        forwarded = request.headers.get("X-Forwarded-For", "").split(",", 1)[0].strip()
        with self._connect(app) as db:
            db.execute(
                "INSERT INTO auth_sessions (id, user_id, data_json, permanent, ip_address, user_agent, created_at, updated_at, expires_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) "
                "ON CONFLICT(id) DO UPDATE SET user_id = excluded.user_id, data_json = excluded.data_json, "
                "permanent = excluded.permanent, ip_address = excluded.ip_address, user_agent = excluded.user_agent, "
                "updated_at = excluded.updated_at, expires_at = excluded.expires_at",
                (
                    session_id,
                    session.get("user_id"),
                    json.dumps(dict(session), ensure_ascii=False),
                    1 if permanent else 0,
                    (forwarded or request.remote_addr or "")[:64],
                    request.headers.get("User-Agent", "")[:256],
                    timestamp,
                    timestamp,
                    expires.isoformat(timespec="microseconds") if expires else None,
                ),
            )
        response.set_cookie(
            name,
            self._serializer(app).dumps(session_id),
            expires=expires if permanent else None,
            max_age=int(app.permanent_session_lifetime.total_seconds()) if permanent else None,
            domain=domain,
            path=path,
            secure=secure,
            httponly=httponly,
            samesite=samesite,
            partitioned=partitioned,
        )
        session.sid = session_id


app.session_interface = SQLiteSessionInterface()


def scoped_row(table: str, row_id: str) -> sqlite3.Row:
    allowed_tables = {"worlds", "chapters", "scenes", "characters", "relationships", "panels"}
    if table not in allowed_tables:
        abort(500)
    with connect(app.config["DATABASE"]) as db:
        row = db.execute(f"SELECT * FROM {table} WHERE id = ? AND project_id = ?", (row_id, current_project_id())).fetchone()
    if row is None:
        abort(404, description=f"{table[:-1].title()} not found in this workspace.")
    return row


def upload_url(upload_id: str | None) -> str | None:
    """Return a generated/uploaded image URL with an explicit cache-bust token."""

    if not upload_id:
        return None
    return f"{url_for('serve_upload', upload_id=upload_id)}?v={upload_id}"


def upload_data(upload: sqlite3.Row, project_id: str | None = None) -> bytes | None:
    """Read an upload from the database, falling back to older local files."""

    stored = upload["data"] if "data" in upload.keys() else None
    if stored:
        return bytes(stored)
    folder = Path(app.config["UPLOAD_FOLDER"]) / (project_id or current_project_id())
    try:
        return (folder / upload["stored_name"]).read_bytes()
    except OSError:
        return None


def store_generated_image(data: bytes, label: str) -> tuple[str, str]:
    """Persist a locally rendered illustration through the normal upload path."""
    if not data or len(data) > 5 * 1024 * 1024:
        abort(500, description="The generated image could not be saved.")
    project_id = current_project_id()
    upload_id = new_id()
    stored_name = f"{upload_id}.png"
    folder = Path(app.config["UPLOAD_FOLDER"]) / project_id
    with connect(app.config["DATABASE"]) as db:
        db.execute("INSERT INTO uploads (id, project_id, stored_name, original_name, content_type, byte_size, data, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", (upload_id, project_id, stored_name, f"{label}.png"[:200], "image/png", len(data), data, now()))
    # The database is the durable copy. Keep the local file as a cache for
    # existing deployments, but never let an ephemeral or read-only filesystem
    # lose a freshly generated image.
    try:
        folder.mkdir(parents=True, exist_ok=True)
        (folder / stored_name).write_bytes(data)
    except OSError:
        logger.warning("Could not cache generated image %s on the local filesystem.", stored_name)
    return upload_id, upload_url(upload_id)


def publish_generated_image(data: bytes, label: str, folder: Path, filename: str) -> tuple[str, str]:
    """Cache a real local PNG draft and register the durable database copy."""

    destination = folder / filename
    cached = False
    try:
        folder.mkdir(parents=True, exist_ok=True)
        destination.write_bytes(data)
        cached = True
    except OSError:
        logger.warning("Could not cache generated image %s on the local filesystem.", filename)
    try:
        return store_generated_image(data, label)
    except Exception:
        if cached:
            destination.unlink(missing_ok=True)
        raise


def abort_for_image_error(error: Exception, fallback_description: str) -> None:
    """Log a provider failure server-side and return a safe, useful HTTP error."""

    logger.error("Image generation failed: %s", error)
    if isinstance(error, ImageProviderConfigurationError):
        abort(503, description=str(error))
    if isinstance(error, ImageProviderError):
        abort(502, description=str(error))
    abort(500, description=fallback_description)


def serialize_character(row: sqlite3.Row) -> dict[str, Any]:
    result = dict(row)
    result["visual"] = parse_json(result.pop("visual_json", "{}"), {})
    result["portrait_url"] = upload_url(result.get("portrait_upload_id"))
    result["portrait_path"] = result.get("portrait_path") or ""
    result["local_path"] = result["portrait_path"]
    result["reference_locked"] = bool(result.get("reference_locked"))
    return result


def serialize_panel(row: sqlite3.Row) -> dict[str, Any]:
    result = dict(row)
    result["image_url"] = upload_url(result.pop("image_upload_id", None))
    result["character_refs"] = parse_json(result.pop("character_refs_json", "[]"), [])
    result.setdefault("visual_prompt", "")
    result["artwork_path"] = result.get("artwork_path") or ""
    result["image_path"] = result["artwork_path"]
    result["local_path"] = result["artwork_path"]
    result.setdefault("aspect_ratio", "16:9")
    result.setdefault("caption_position", "bottom")
    result.setdefault("bubble_position", "right")
    return result


def serialize_relationship(row: sqlite3.Row) -> dict[str, Any]:
    result = dict(row)
    result["progression"] = parse_json(result.pop("progression_json", "[]"), [])
    return result


def clean_relationship_direction(value: Any) -> str:
    direction = str(value or "forward").strip().lower()
    if direction not in RELATIONSHIP_DIRECTIONS:
        abort(400, description="Direction must be forward, backward, or bidirectional.")
    return direction


def clean_relationship_strength(value: Any) -> int:
    if value in (None, ""):
        return 3
    if not isinstance(value, int) or isinstance(value, bool) or not 1 <= value <= 5:
        abort(400, description="Relationship strength must be a number from 1 to 5.")
    return value


def clean_relationship_color(value: Any) -> str:
    color = clean_text(value, "Relationship color", 20) or ""
    if color and not re.fullmatch(r"#[0-9A-Fa-f]{6}", color):
        abort(400, description="Relationship color must be a hex color such as #8A7AD6.")
    return color


def panel_characters(world_id: str, refs: list[str]) -> list[dict[str, Any]]:
    """Resolve saved character refs into stable visual data for the renderer."""
    ids = [str(item) for item in refs if isinstance(item, str)][:4]
    if not ids:
        return []
    placeholders = ", ".join("?" for _ in ids)
    with connect(app.config["DATABASE"]) as db:
        rows = db.execute(
            f"SELECT * FROM characters WHERE world_id = ? AND project_id = ? AND id IN ({placeholders})",
            (world_id, current_project_id(), *ids),
        ).fetchall()
    by_id = {row["id"]: serialize_character(row) for row in rows}
    return [by_id[item] for item in ids if item in by_id]


def panel_breakdown(scene: dict[str, Any], world: dict[str, Any], characters: list[dict[str, Any]], index: int, total: int) -> dict[str, Any]:
    """Build a grounded panel brief from the author's saved scene and cast."""
    content = str(scene.get("content") or "").strip()
    sentences = [part.strip() for part in re.split(r"(?<=[.!?])\s+", content) if part.strip()] or ["The page is still waiting for its first moment."]
    action = sentences[min(index, len(sentences) - 1)][:500]
    llm_result = generate_llm_suggestions({
        "tool": "Scene-to-panel breakdown",
        "context": build_context_summary(world, scene, characters, [], content, action),
        "selection": action,
        "variant": index,
        "count": 1,
    })
    llm_options = [str(item) for item in llm_result.get("options", []) if str(item).strip()]
    setting = str(world.get("description") or world.get("first_spark") or world.get("title") or "the story world")[:240]
    moods = ["quiet", "warm", "tense", "hopeful", "mysterious"]
    cameras = ["wide shot", "medium shot", "close-up", "low angle", "over-the-shoulder"]
    lighting = ["soft daylight", "golden hour", "moonlight", "warm lamplight", "cool morning light"]
    mood, camera, light = moods[index % len(moods)], cameras[index % len(cameras)], lighting[index % len(lighting)]

    mentioned = [character for character in characters if any(
        name and re.search(rf"(?<!\w){re.escape(name)}(?!\w)", action, flags=re.IGNORECASE)
        for name in {character.get("name", ""), character.get("name", "").split()[0] if character.get("name") else ""}
    )]
    chosen = (mentioned or characters)[:3]
    refs = [character["id"] for character in chosen if character.get("id")]
    names = ", ".join(character.get("name", "") for character in chosen if character.get("name")) or "no named cast"
    quotes = re.findall(r"[“\"]([^”\"]+)[”\"]", action)

    description = (
        f"{action} Setting: {setting}. Cast: {names}. "
        f"Camera: {camera}. Mood: {mood}. Lighting: {light}. Panel {index + 1} of {total}."
    )[:2000]
    visual_prompt = (
        llm_options[0]
        if llm_options
        else f"Panel {index + 1}: {action[:180]} in {world.get('art_style') or 'Watercolor storybook'} style."
    )[:2000]
    return {
        "description": description,
        "visual_prompt": visual_prompt,
        "setting": setting,
        "action": action,
        "mood": mood,
        "camera": camera,
        "lighting": light,
        "dialogue": quotes[0][:2000] if quotes else "",
        "caption": action[:140],
        "art_style": str(world.get("art_style") or "Watercolor storybook")[:100],
        "character_refs": refs,
    }


def world_summary(db: sqlite3.Connection, project_id: str, world: sqlite3.Row) -> dict[str, Any]:
    result = dict(world)
    counts = db.execute(
        """SELECT
            (SELECT COUNT(*) FROM chapters WHERE world_id = ? AND project_id = ?) AS chapter_count,
            (SELECT COUNT(*) FROM characters WHERE world_id = ? AND project_id = ?) AS character_count,
            (SELECT COUNT(*) FROM panels WHERE world_id = ? AND project_id = ?) AS panel_count,
            (SELECT COALESCE(SUM(word_count), 0) FROM scenes WHERE world_id = ? AND project_id = ?) AS word_count
        """,
        (world["id"], project_id, world["id"], project_id, world["id"], project_id, world["id"], project_id),
    ).fetchone()
    result.update(dict(counts))
    started = db.execute(
        """SELECT COUNT(DISTINCT c.id) FROM chapters c WHERE c.world_id = ? AND c.project_id = ?
           AND EXISTS (SELECT 1 FROM scenes s WHERE s.chapter_id = c.id AND s.project_id = c.project_id AND LENGTH(TRIM(s.content)) > 0)""",
        (world["id"], project_id),
    ).fetchone()[0]
    total_chapters = int(counts["chapter_count"] or 0)
    result["progress"] = 100 if world["status"] == "Completed" else round(started / total_chapters * 100) if total_chapters else 0
    result["cover_url"] = upload_url(result.pop("cover_upload_id", None))
    current_scene_id = world["last_scene_id"]
    if not current_scene_id:
        first_scene = db.execute("SELECT id FROM scenes WHERE world_id = ? AND project_id = ? ORDER BY created_at, position LIMIT 1", (world["id"], project_id)).fetchone()
        current_scene_id = first_scene["id"] if first_scene else None
    last_scene = db.execute("SELECT s.title, s.position AS scene_position, c.title AS chapter_title, c.position AS chapter_position, (SELECT COUNT(*) FROM scenes WHERE chapter_id = s.chapter_id AND project_id = s.project_id) AS scene_count FROM scenes s JOIN chapters c ON c.id = s.chapter_id AND c.project_id = s.project_id WHERE s.id = ? AND s.project_id = ?", (current_scene_id, project_id)).fetchone() if current_scene_id else None
    if current_scene_id and last_scene is None:
        first_scene = db.execute("SELECT id FROM scenes WHERE world_id = ? AND project_id = ? ORDER BY created_at, position LIMIT 1", (world["id"], project_id)).fetchone()
        current_scene_id = first_scene["id"] if first_scene else None
        last_scene = db.execute("SELECT s.title, s.position AS scene_position, c.title AS chapter_title, c.position AS chapter_position, (SELECT COUNT(*) FROM scenes WHERE chapter_id = s.chapter_id AND project_id = s.project_id) AS scene_count FROM scenes s JOIN chapters c ON c.id = s.chapter_id AND c.project_id = s.project_id WHERE s.id = ? AND s.project_id = ?", (current_scene_id, project_id)).fetchone() if current_scene_id else None
    result["last_scene_id"] = current_scene_id
    result["last_scene_title"] = last_scene["title"] if last_scene else None
    result["last_chapter_title"] = last_scene["chapter_title"] if last_scene else None
    result["last_chapter_number"] = last_scene["chapter_position"] + 1 if last_scene else 0
    result["last_scene_number"] = last_scene["scene_position"] + 1 if last_scene else 0
    result["last_scene_count"] = last_scene["scene_count"] if last_scene else 0
    result["last_edited"] = result["updated_at"]
    return result


def get_world_detail(world_id: str) -> dict[str, Any]:
    project_id = current_project_id()
    with connect(app.config["DATABASE"]) as db:
        world = db.execute("SELECT * FROM worlds WHERE id = ? AND project_id = ?", (world_id, project_id)).fetchone()
        if world is None:
            abort(404, description="World not found in this workspace.")
        chapters = db.execute("SELECT * FROM chapters WHERE world_id = ? AND project_id = ? ORDER BY position, created_at", (world_id, project_id)).fetchall()
        chapter_data = []
        for chapter in chapters:
            item = dict(chapter)
            item["scenes"] = [dict(scene) for scene in db.execute("SELECT * FROM scenes WHERE chapter_id = ? AND project_id = ? ORDER BY position, created_at", (chapter["id"], project_id)).fetchall()]
            chapter_data.append(item)
        characters = [serialize_character(row) for row in db.execute("SELECT * FROM characters WHERE world_id = ? AND project_id = ? ORDER BY name COLLATE NOCASE", (world_id, project_id)).fetchall()]
        relationships = [serialize_relationship(row) for row in db.execute("SELECT * FROM relationships WHERE world_id = ? AND project_id = ? ORDER BY created_at", (world_id, project_id)).fetchall()]
        result = world_summary(db, project_id, world)
    result["chapters"] = chapter_data
    result["characters"] = characters
    result["relationships"] = relationships
    return result


def require_world(world_id: str) -> sqlite3.Row:
    with connect(app.config["DATABASE"]) as db:
        world = db.execute("SELECT * FROM worlds WHERE id = ? AND project_id = ?", (world_id, current_project_id())).fetchone()
    if world is None:
        abort(404, description="World not found in this workspace.")
    return world


def require_scene(scene_id: str) -> sqlite3.Row:
    with connect(app.config["DATABASE"]) as db:
        scene = db.execute("SELECT * FROM scenes WHERE id = ? AND project_id = ?", (scene_id, current_project_id())).fetchone()
    if scene is None:
        abort(404, description="Scene not found in this workspace.")
    return scene


def update_world_timestamp(db: sqlite3.Connection, world_id: str, project_id: str, timestamp: str | None = None) -> None:
    db.execute("UPDATE worlds SET updated_at = ? WHERE id = ? AND project_id = ?", (timestamp or now(), world_id, project_id))


@app.before_request
def ensure_workspace_session():
    path = request.path
    if (
        path.startswith("/static/")
        or path.startswith("/assets/")
        or path.startswith("/api/auth/")
        or path in {"/api/health", "/login", "/favicon.ico"}
    ):
        return None

    user_id = session.get("user_id")
    with connect(app.config["DATABASE"]) as db:
        if user_id:
            user = db.execute("SELECT id FROM users WHERE id = ?", (user_id,)).fetchone()
            if user is None:
                session.pop("user_id", None)
                session.pop("project_id", None)
                user_id = None

        project_id = session.get("project_id")
        project = None
        if project_id:
            project = db.execute("SELECT id, user_id FROM projects WHERE id = ?", (project_id,)).fetchone()
        if project is not None:
            if user_id and not project["user_id"]:
                claim_legacy_projects(db, str(user_id), preferred_project_id=str(project["id"]))
            elif user_id and str(project["user_id"]) != str(user_id):
                session.pop("project_id", None)
                project = None
            else:
                return None

        if user_id:
            session["project_id"] = claim_legacy_projects(db, str(user_id))
            return None

        if app.config.get("TESTING") and path in {"/", "/api/bootstrap"}:
            project_id = new_id()
            timestamp = now()
            db.execute("INSERT INTO projects (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)", (project_id, "My Talechemy workspace", timestamp, timestamp))
            session["project_id"] = project_id
            session.permanent = True
            return None

    if path == "/":
        return redirect(url_for("login_page"))
    if path == "/api/bootstrap":
        abort(401, description="Sign in to load your Talechemy workspace.")
    return None


@app.errorhandler(HTTPException)
def handle_http_error(error: HTTPException):
    if request.path.startswith("/api/"):
        return jsonify({"error": error.description or error.name}), error.code
    return error


@app.errorhandler(Exception)
def handle_unexpected_error(error: Exception):
    logger.exception("Unhandled Talechemy request error", exc_info=error)
    if request.path.startswith("/api/"):
        return jsonify({"error": "Something went wrong while saving this request. Your existing story text was not changed."}), 500
    return make_response("Something went wrong. Please try again.", 500)


@app.after_request
def add_security_headers(response):
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    response.headers.setdefault("X-Frame-Options", "SAMEORIGIN")
    response.headers.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
    if request.path == "/login" or request.path.startswith("/api/auth/"):
        response.headers["Cache-Control"] = "no-store"
    if request.is_secure:
        response.headers.setdefault("Strict-Transport-Security", "max-age=63072000")
    return response


@app.route("/")
def home():
    return render_template("index.html")


@app.get("/assets/<filename>")
def public_story_asset(filename: str):
    allowed = {"whispering-woods.png", "atlas-of-elsewhere.png", "tidebound.png", "mara-portrait.png"}
    if filename not in allowed:
        abort(404)
    return send_from_directory(ROOT.parent / "public" / "worlds", filename, conditional=True, max_age=3600)


@app.get("/api/health")
def health():
    with connect(app.config["DATABASE"]) as db:
        db.execute("SELECT 1").fetchone()
    return jsonify({"ok": True, "storage": "turso" if using_turso() else "sqlite"})


@app.get("/login")
def login_page():
    if session.get("user_id"):
        return redirect(url_for("home"))
    with connect(app.config["DATABASE"]) as db:
        rows = db.execute("SELECT id, display_name, email, avatar_path FROM users ORDER BY display_name COLLATE NOCASE").fetchall()
    profiles = [
        {"id": row["id"], "display_name": row["display_name"], "email": row["email"], "avatar_url": avatar_url(row["avatar_path"])}
        for row in rows
    ]
    return render_template("login.html", profiles=profiles, demo_identity=DEMO_IDENTITY)


@app.get("/api/auth/status")
def auth_status():
    user = current_user()
    if user is None:
        return jsonify(serialize_auth_state(None))
    project_id = session.get("project_id")
    with connect(app.config["DATABASE"]) as db:
        owned = None
        if project_id:
            owned = db.execute("SELECT id FROM projects WHERE id = ? AND user_id = ?", (project_id, user["id"])).fetchone()
        if owned is None:
            project_id = claim_legacy_projects(db, str(user["id"]))
            session["project_id"] = project_id
    return jsonify(serialize_auth_state(user, project_id))


@app.get("/api/auth/profiles")
def auth_profiles():
    with connect(app.config["DATABASE"]) as db:
        rows = db.execute("SELECT id, display_name, email, avatar_path FROM users ORDER BY display_name COLLATE NOCASE").fetchall()
    return jsonify([
        {"id": row["id"], "display_name": row["display_name"], "email": row["email"], "avatar_url": avatar_url(row["avatar_path"])}
        for row in rows
    ])


@app.get("/api/auth/logins")
def auth_login_history():
    """Return the signed-in author's saved sign-in attempts, newest first."""

    user = current_user(required=True)
    with connect(app.config["DATABASE"]) as db:
        rows = db.execute(
            "SELECT id, identity, method, success, ip_address, user_agent, created_at "
            "FROM login_events WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 50",
            (user["id"],),
        ).fetchall()
    return jsonify([dict(row) for row in rows])


@app.post("/api/auth/register")
def register():
    body = json_body()
    display_name = clean_text(body.get("display_name"), "Author / display name", 80, required=True)
    if len(display_name) < 2:
        abort(400, description="Author / display name must be at least 2 characters.")
    identity = clean_identity(body.get("identity"))
    password = clean_password(body.get("password"))
    author_role = clean_text(body.get("author_role") or "Author", "Author role", 80) or "Author"
    bio = clean_text(body.get("bio"), "Bio", 500)
    default_theme = str(body.get("default_theme") or "light").lower()
    if default_theme not in {"light", "dark"}:
        abort(400, description="Default theme must be light or dark.")
    remember = clean_remember(body.get("remember"))
    import_legacy = clean_remember(body.get("import_legacy"))

    timestamp = now()
    user_id = new_id()
    with connect(app.config["DATABASE"]) as db:
        duplicate = db.execute("SELECT 1 FROM users WHERE email = ?", (identity,)).fetchone()
        if duplicate:
            abort(409, description="That email or handle is already registered. Try signing in instead.")
        db.execute(
            "INSERT INTO users (id, display_name, email, password_hash, author_role, bio, avatar_path, default_theme, created_at, updated_at) "
            "VALUES (?, ?, ?, ?, ?, ?, '', ?, ?, ?)",
            (user_id, display_name, identity, generate_password_hash(password), author_role, bio, default_theme, timestamp, timestamp),
        )
        project_id = claim_legacy_projects(
            db,
            user_id,
            preferred_project_id=session.get("project_id"),
            claim_all=import_legacy,
        )
        settings = apply_author_defaults(db, project_id, display_name, default_theme, replace_theme=True)
        record_login(db, user_id=user_id, identity=identity, method="register", success=True, timestamp=timestamp)
        user = db.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
    sign_in_session(user_id, project_id, remember)
    return jsonify(serialize_auth_state(user, project_id, settings)), 201


@app.post("/api/auth/login")
def login():
    body = json_body()
    identity = clean_identity(body.get("identity"))
    password = clean_password(body.get("password"))
    remember = clean_remember(body.get("remember"))
    import_legacy = clean_remember(body.get("import_legacy"))
    timestamp = now()
    with connect(app.config["DATABASE"]) as db:
        user = db.execute("SELECT * FROM users WHERE email = ?", (identity,)).fetchone()
        authenticated = user is not None and check_password_hash(user["password_hash"], password)
        if not authenticated:
            # Save the failed attempt before rejecting it, so the audit trail is complete.
            record_login(db, user_id=str(user["id"]) if user else None, identity=identity, method="password", success=False, timestamp=timestamp)
        else:
            user_id = str(user["id"])
            project_id = claim_legacy_projects(
                db,
                user_id,
                preferred_project_id=session.get("project_id"),
                claim_all=import_legacy,
            )
            settings = apply_author_defaults(db, project_id, user["display_name"], user["default_theme"])
            record_login(db, user_id=user_id, identity=identity, method="password", success=True, timestamp=timestamp)
            user = db.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
    if not authenticated:
        abort(401, description="Email or handle and password do not match.")
    sign_in_session(user_id, project_id, remember)
    return jsonify(serialize_auth_state(user, project_id, settings))


@app.post("/api/auth/demo")
def demo_sign_in():
    remember = clean_remember(json_body().get("remember"))
    timestamp = now()
    with connect(app.config["DATABASE"]) as db:
        user = db.execute("SELECT * FROM users WHERE email = ?", (DEMO_IDENTITY,)).fetchone()
        if user is None:
            user_id = new_id()
            db.execute(
                "INSERT INTO users (id, display_name, email, password_hash, author_role, bio, avatar_path, default_theme, created_at, updated_at) "
                "VALUES (?, ?, ?, ?, ?, ?, '', 'light', ?, ?)",
                (user_id, DEMO_DISPLAY_NAME, DEMO_IDENTITY, generate_password_hash(secrets.token_urlsafe(32)), "Storyteller & Comic Creator", "A local demo author for trying Talechemy.", timestamp, timestamp),
            )
        else:
            user_id = str(user["id"])
        project_id = claim_legacy_projects(db, user_id, preferred_project_id=session.get("project_id"), claim_all=True)
        settings = apply_author_defaults(db, project_id, DEMO_DISPLAY_NAME, "light")
        record_login(db, user_id=user_id, identity=DEMO_IDENTITY, method="demo", success=True, timestamp=timestamp)
        user = db.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
    sign_in_session(user_id, project_id, remember if remember else True)
    return jsonify(serialize_auth_state(user, project_id, settings))


@app.post("/api/auth/logout")
def logout():
    session.clear()
    return jsonify({"ok": True, "authenticated": False})


@app.patch("/api/auth/profile")
def update_profile():
    user = current_user(required=True)
    body = json_body()
    allowed = {"display_name", "email", "author_role", "bio", "default_theme", "current_password", "new_password"}
    if not set(body).issubset(allowed):
        abort(400, description="One or more profile fields are not supported.")
    changes: dict[str, Any] = {}
    display_name = None
    default_theme = None
    if "display_name" in body:
        display_name = clean_text(body.get("display_name"), "Author / display name", 80, required=True)
        if len(display_name) < 2:
            abort(400, description="Author / display name must be at least 2 characters.")
        changes["display_name"] = display_name
    if "email" in body:
        changes["email"] = clean_identity(body.get("email"))
    if "author_role" in body:
        changes["author_role"] = clean_text(body.get("author_role"), "Author role", 80) or "Author"
    if "bio" in body:
        changes["bio"] = clean_text(body.get("bio"), "Bio", 500)
    if "default_theme" in body:
        default_theme = str(body.get("default_theme") or "").lower()
        if default_theme not in {"light", "dark"}:
            abort(400, description="Default theme must be light or dark.")
        changes["default_theme"] = default_theme
    if "new_password" in body:
        new_password = clean_password(body.get("new_password"), "New password")
        current_password = clean_text(body.get("current_password"), "Current password", 200, required=True, strip=False)
        if not check_password_hash(user["password_hash"], current_password):
            abort(403, description="Current password is incorrect.")
        changes["password_hash"] = generate_password_hash(new_password)

    with connect(app.config["DATABASE"]) as db:
        if "email" in changes:
            duplicate = db.execute("SELECT 1 FROM users WHERE email = ? AND id <> ?", (changes["email"], user["id"])).fetchone()
            if duplicate:
                abort(409, description="That email or handle is already registered.")
        if changes:
            assignments = ", ".join(f"{field} = ?" for field in changes)
            db.execute(f"UPDATE users SET {assignments}, updated_at = ? WHERE id = ?", (*changes.values(), now(), user["id"]))
        user = db.execute("SELECT * FROM users WHERE id = ?", (user["id"],)).fetchone()
        project_id = session.get("project_id")
        owned = db.execute("SELECT id FROM projects WHERE id = ? AND user_id = ?", (project_id, user["id"])).fetchone() if project_id else None
        if owned is None:
            project_id = claim_legacy_projects(db, str(user["id"]))
            session["project_id"] = project_id
        projects = db.execute("SELECT id FROM projects WHERE user_id = ?", (user["id"],)).fetchall()
        settings_for_current: dict[str, Any] | None = None
        for project in projects:
            settings = apply_author_defaults(db, str(project["id"]), user["display_name"], user["default_theme"], replace_theme=default_theme is not None)
            if str(project["id"]) == str(project_id):
                settings_for_current = settings
        if settings_for_current is None:
            settings_for_current = apply_author_defaults(db, project_id, user["display_name"], user["default_theme"], replace_theme=default_theme is not None)
    return jsonify({"user": serialize_user(user), "settings": settings_for_current, "project": {"id": project_id, "settings": settings_for_current}})


@app.get("/api/avatars/<user_id>")
def serve_avatar(user_id: str):
    with connect(app.config["DATABASE"]) as db:
        avatar = db.execute("SELECT content_type, data FROM user_avatars WHERE user_id = ?", (user_id,)).fetchone()
    if avatar is None or not avatar["data"]:
        abort(404, description="Avatar not found.")
    return send_file(io.BytesIO(avatar["data"]), mimetype=avatar["content_type"] or "image/png", max_age=3600)


@app.post("/api/auth/avatar")
def update_avatar():
    user = current_user(required=True)
    image = str(json_body().get("image") or "")
    match = re.fullmatch(r"data:image/(png|jpeg|jpg|webp);base64,(.+)", image, re.DOTALL)
    if not match:
        abort(400, description="Avatar must be a PNG, JPEG, or WebP data URL.")
    try:
        raw = base64.b64decode(match.group(2), validate=True)
    except (binascii.Error, ValueError):
        abort(400, description="Avatar image data is invalid.")
    if not raw or len(raw) > 2 * 1024 * 1024:
        abort(400, description="Avatar images must be smaller than 2 MB.")
    try:
        from PIL import Image
        with Image.open(io.BytesIO(raw)) as opened:
            width, height = opened.size
            opened.verify()
    except Exception:
        abort(400, description="Avatar image could not be read.")
    if max(width, height) > 1200:
        abort(400, description="Avatar images must be 1200 pixels or smaller.")
    extension = "png" if match.group(1) == "png" else ("jpg" if match.group(1) in {"jpeg", "jpg"} else "webp")
    content_type = "image/png" if extension == "png" else ("image/jpeg" if extension == "jpg" else "image/webp")
    version = new_id()[:10]
    marker = f"db:avatar/{user['id']}/{version}"
    timestamp = now()
    with connect(app.config["DATABASE"]) as db:
        db.execute(
            "INSERT INTO user_avatars (user_id, content_type, data, updated_at) VALUES (?, ?, ?, ?) "
            "ON CONFLICT(user_id) DO UPDATE SET content_type = excluded.content_type, data = excluded.data, updated_at = excluded.updated_at",
            (user["id"], content_type, raw, timestamp),
        )
        db.execute("UPDATE users SET avatar_path = ?, updated_at = ? WHERE id = ?", (marker, timestamp, user["id"]))
        user = db.execute("SELECT * FROM users WHERE id = ?", (user["id"],)).fetchone()
    return jsonify({"user": serialize_user(user), "avatar_url": avatar_url(user["avatar_path"])})


@app.get("/api/bootstrap")
def bootstrap():
    project_id = current_project_id()
    with connect(app.config["DATABASE"]) as db:
        project = db.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
        rows = db.execute("SELECT * FROM worlds WHERE project_id = ? ORDER BY updated_at DESC, created_at DESC", (project_id,)).fetchall()
        worlds = [world_summary(db, project_id, row) for row in rows]
    project_data = dict(project)
    project_data["settings"] = parse_json(project_data.pop("settings_json"), {})
    user = current_user()
    return jsonify({"project": project_data, "worlds": worlds, "user": serialize_user(user) if user else None})


@app.get("/api/worlds")
def list_worlds():
    project_id = current_project_id()
    with connect(app.config["DATABASE"]) as db:
        rows = db.execute("SELECT * FROM worlds WHERE project_id = ? ORDER BY updated_at DESC", (project_id,)).fetchall()
        return jsonify([world_summary(db, project_id, row) for row in rows])


@app.post("/api/worlds")
def create_world():
    body = json_body()
    title = clean_text(body.get("title"), "Title", 120, required=True)
    genre = clean_text(body.get("genre", "Fantasy"), "Genre", 80) or "Fantasy"
    writing_style = clean_text(body.get("writing_style"), "Writing style", 100)
    art_style = clean_text(body.get("art_style", "Watercolor storybook"), "Art style", 100)
    description = clean_text(body.get("description"), "Description", 4000)
    first_spark = clean_text(body.get("first_spark"), "First spark", 2000)
    story_seed = clean_text(body.get("story_seed"), "Story seed", 2000)
    character_seed = clean_text(body.get("character_seed"), "Character seed", 2000)
    cover_upload_id = body.get("cover_upload_id") or None
    if cover_upload_id:
        with connect(app.config["DATABASE"]) as db:
            if not db.execute("SELECT 1 FROM uploads WHERE id = ? AND project_id = ?", (cover_upload_id, current_project_id())).fetchone():
                abort(400, description="Cover image does not belong to this workspace.")
    project_id = current_project_id()
    world_id = new_id()
    chapter_id = new_id()
    scene_id = new_id()
    timestamp = now()
    with connect(app.config["DATABASE"]) as db:
        db.execute("INSERT INTO worlds (id, project_id, title, genre, writing_style, art_style, description, first_spark, story_seed, character_seed, cover_upload_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", (world_id, project_id, title, genre, writing_style, art_style, description, first_spark, story_seed, character_seed, cover_upload_id, timestamp, timestamp))
        db.execute("INSERT INTO chapters (id, project_id, world_id, title, position, created_at, updated_at) VALUES (?, ?, ?, ?, 0, ?, ?)", (chapter_id, project_id, world_id, "Chapter One", timestamp, timestamp))
        db.execute("INSERT INTO scenes (id, project_id, world_id, chapter_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)", (scene_id, project_id, world_id, chapter_id, "First scene", timestamp, timestamp))
        db.execute("UPDATE worlds SET last_scene_id = ? WHERE id = ? AND project_id = ?", (scene_id, world_id, project_id))
    return jsonify(get_world_detail(world_id)), 201


@app.get("/api/worlds/<world_id>")
def world_detail(world_id: str):
    return jsonify(get_world_detail(world_id))


@app.patch("/api/worlds/<world_id>")
def update_world(world_id: str):
    body = json_body()
    require_world(world_id)
    updates: dict[str, Any] = {}
    for field in WORLD_FIELDS.intersection(body):
        if field == "status":
            if body[field] not in ALLOWED_STATUSES:
                abort(400, description="Status must be Draft, Completed, or Archived.")
            updates[field] = body[field]
        elif field == "cover_upload_id":
            upload_id = body[field] or None
            if upload_id:
                with connect(app.config["DATABASE"]) as db:
                    valid = db.execute("SELECT 1 FROM uploads WHERE id = ? AND project_id = ?", (upload_id, current_project_id())).fetchone()
                if not valid:
                    abort(400, description="Cover image does not belong to this workspace.")
            updates[field] = upload_id
        else:
            max_length = 120 if field == "title" else 4000 if field == "description" else 2000 if field in {"first_spark", "story_seed", "character_seed"} else 100
            updates[field] = clean_text(body[field], field.replace("_", " ").title(), max_length, required=field == "title")
    if not updates:
        return jsonify(get_world_detail(world_id))
    updates["updated_at"] = now()
    assignments = ", ".join(f"{field} = ?" for field in updates)
    with connect(app.config["DATABASE"]) as db:
        db.execute(f"UPDATE worlds SET {assignments} WHERE id = ? AND project_id = ?", (*updates.values(), world_id, current_project_id()))
    return jsonify(get_world_detail(world_id))


@app.delete("/api/worlds/<world_id>")
def delete_world(world_id: str):
    require_world(world_id)
    with connect(app.config["DATABASE"]) as db:
        db.execute("DELETE FROM worlds WHERE id = ? AND project_id = ?", (world_id, current_project_id()))
    return jsonify({"deleted": True})


@app.post("/api/worlds/<world_id>/duplicate")
def duplicate_world(world_id: str):
    original = require_world(world_id)
    detail = get_world_detail(world_id)
    project_id = current_project_id()
    timestamp = now()
    duplicate_id = new_id()
    with connect(app.config["DATABASE"]) as db:
        db.execute("INSERT INTO worlds (id, project_id, title, genre, writing_style, art_style, description, first_spark, story_seed, character_seed, status, cover_upload_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Draft', ?, ?, ?)", (duplicate_id, project_id, f"Copy of {original['title']}", original["genre"], original["writing_style"], original["art_style"], original["description"], original["first_spark"], original["story_seed"], original["character_seed"], original["cover_upload_id"], timestamp, timestamp))
        chapter_map: dict[str, str] = {}
        scene_map: dict[str, str] = {}
        for chapter in detail["chapters"]:
            new_chapter_id = new_id()
            chapter_map[chapter["id"]] = new_chapter_id
            db.execute("INSERT INTO chapters (id, project_id, world_id, title, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)", (new_chapter_id, project_id, duplicate_id, chapter["title"], chapter["position"], timestamp, timestamp))
            for scene in chapter["scenes"]:
                new_scene_id = new_id()
                scene_map[scene["id"]] = new_scene_id
                db.execute("INSERT INTO scenes (id, project_id, world_id, chapter_id, title, content, notes, position, word_count, character_count, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", (new_scene_id, project_id, duplicate_id, new_chapter_id, scene["title"], scene["content"], scene["notes"], scene["position"], scene["word_count"], scene["character_count"], timestamp, timestamp))
        char_map: dict[str, str] = {}
        for character in detail["characters"]:
            new_character_id = new_id()
            char_map[character["id"]] = new_character_id
            db.execute("INSERT INTO characters (id, project_id, world_id, name, role, age, appearance, personality, background, motivation, strengths, weaknesses, goals, secrets, visual_json, portrait_upload_id, portrait_path, reference_locked, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", (new_character_id, project_id, duplicate_id, character["name"], character["role"], character["age"], character["appearance"], character["personality"], character["background"], character["motivation"], character["strengths"], character["weaknesses"], character["goals"], character["secrets"], json.dumps(character["visual"], ensure_ascii=False), character["portrait_upload_id"], character.get("portrait_path", ""), 0, timestamp, timestamp))
        for relation in detail["relationships"]:
            if relation["from_character_id"] in char_map and relation["to_character_id"] in char_map:
                db.execute("INSERT INTO relationships (id, project_id, world_id, from_character_id, to_character_id, relationship_type, notes, progression_json, direction, strength, color, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", (new_id(), project_id, duplicate_id, char_map[relation["from_character_id"]], char_map[relation["to_character_id"]], relation["relationship_type"], relation["notes"], json.dumps(relation["progression"], ensure_ascii=False), relation.get("direction", "forward"), relation.get("strength", 3), relation.get("color", ""), timestamp, timestamp))
        for source_scene_id, copied_scene_id in scene_map.items():
            source_panels = db.execute("SELECT * FROM panels WHERE scene_id = ? AND project_id = ?", (source_scene_id, project_id)).fetchall()
            for panel in source_panels:
                references = [char_map[item] for item in parse_json(panel["character_refs_json"], []) if item in char_map]
                db.execute("INSERT INTO panels (id, project_id, world_id, scene_id, position, description, visual_prompt, dialogue, caption, art_style, mood, lighting, camera, setting, action, character_refs_json, layout, aspect_ratio, caption_position, bubble_position, artwork_path, image_upload_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", (new_id(), project_id, duplicate_id, copied_scene_id, panel["position"], panel["description"], panel["visual_prompt"], panel["dialogue"], panel["caption"], panel["art_style"], panel["mood"], panel["lighting"], panel["camera"], panel["setting"], panel["action"], json.dumps(references), panel["layout"], panel["aspect_ratio"], panel["caption_position"], panel["bubble_position"], panel["artwork_path"], panel["image_upload_id"], timestamp, timestamp))
        if original["last_scene_id"] in scene_map:
            db.execute("UPDATE worlds SET last_scene_id = ? WHERE id = ? AND project_id = ?", (scene_map[original["last_scene_id"]], duplicate_id, project_id))
    return jsonify(get_world_detail(duplicate_id)), 201


@app.post("/api/worlds/<world_id>/chapters")
def create_chapter(world_id: str):
    require_world(world_id)
    title = clean_text(json_body().get("title", "New chapter"), "Chapter title", 120, required=True)
    project_id = current_project_id()
    chapter_id = new_id()
    timestamp = now()
    with connect(app.config["DATABASE"]) as db:
        position = db.execute("SELECT COALESCE(MAX(position), -1) + 1 FROM chapters WHERE world_id = ? AND project_id = ?", (world_id, project_id)).fetchone()[0]
        db.execute("INSERT INTO chapters (id, project_id, world_id, title, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)", (chapter_id, project_id, world_id, title, position, timestamp, timestamp))
        scene_id = new_id()
        db.execute("INSERT INTO scenes (id, project_id, world_id, chapter_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)", (scene_id, project_id, world_id, chapter_id, "First scene", timestamp, timestamp))
        update_world_timestamp(db, world_id, project_id, timestamp)
    return jsonify({"id": chapter_id, "world_id": world_id, "title": title, "position": position, "scenes": [{"id": scene_id, "title": "First scene", "content": "", "word_count": 0}]}), 201


@app.put("/api/worlds/<world_id>/chapters/order")
def reorder_chapters(world_id: str):
    require_world(world_id)
    body = json_body()
    chapter_ids = body.get("chapter_ids")
    if not isinstance(chapter_ids, list) or len(chapter_ids) > 100 or any(not isinstance(item, str) for item in chapter_ids):
        abort(400, description="Chapter order must be a list of chapter IDs.")
    project_id = current_project_id()
    timestamp = now()
    with connect(app.config["DATABASE"]) as db:
        existing = {row["id"] for row in db.execute("SELECT id FROM chapters WHERE world_id = ? AND project_id = ?", (world_id, project_id)).fetchall()}
        if len(chapter_ids) != len(existing) or set(chapter_ids) != existing:
            abort(400, description="Chapter order must include each chapter in this world exactly once.")
        for position, chapter_id in enumerate(chapter_ids):
            db.execute("UPDATE chapters SET position = ? WHERE id = ? AND world_id = ? AND project_id = ?", (position + 1000, chapter_id, world_id, project_id))
        for position, chapter_id in enumerate(chapter_ids):
            db.execute("UPDATE chapters SET position = ?, updated_at = ? WHERE id = ? AND world_id = ? AND project_id = ?", (position, timestamp, chapter_id, world_id, project_id))
        update_world_timestamp(db, world_id, project_id, timestamp)
    return jsonify({"ordered": True})


@app.patch("/api/chapters/<chapter_id>")
def update_chapter(chapter_id: str):
    chapter = scoped_row("chapters", chapter_id)
    body = json_body()
    title = clean_text(body.get("title"), "Chapter title", 120, required=True)
    timestamp = now()
    with connect(app.config["DATABASE"]) as db:
        db.execute("UPDATE chapters SET title = ?, updated_at = ? WHERE id = ? AND project_id = ?", (title, timestamp, chapter_id, current_project_id()))
        update_world_timestamp(db, chapter["world_id"], current_project_id(), timestamp)
    return jsonify({"id": chapter_id, "title": title, "updated_at": timestamp})


@app.delete("/api/chapters/<chapter_id>")
def delete_chapter(chapter_id: str):
    chapter = scoped_row("chapters", chapter_id)
    with connect(app.config["DATABASE"]) as db:
        db.execute("UPDATE worlds SET last_scene_id = NULL WHERE id = ? AND project_id = ? AND last_scene_id IN (SELECT id FROM scenes WHERE chapter_id = ? AND project_id = ?)", (chapter["world_id"], current_project_id(), chapter_id, current_project_id()))
        db.execute("DELETE FROM chapters WHERE id = ? AND project_id = ?", (chapter_id, current_project_id()))
        update_world_timestamp(db, chapter["world_id"], current_project_id())
    return jsonify({"deleted": True})


@app.post("/api/chapters/<chapter_id>/scenes")
def create_scene(chapter_id: str):
    chapter = scoped_row("chapters", chapter_id)
    title = clean_text(json_body().get("title", "New scene"), "Scene title", 160, required=True)
    project_id = current_project_id()
    scene_id = new_id()
    timestamp = now()
    with connect(app.config["DATABASE"]) as db:
        position = db.execute("SELECT COALESCE(MAX(position), -1) + 1 FROM scenes WHERE chapter_id = ? AND project_id = ?", (chapter_id, project_id)).fetchone()[0]
        db.execute("INSERT INTO scenes (id, project_id, world_id, chapter_id, title, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", (scene_id, project_id, chapter["world_id"], chapter_id, title, position, timestamp, timestamp))
        db.execute("UPDATE worlds SET last_scene_id = ?, updated_at = ? WHERE id = ? AND project_id = ?", (scene_id, timestamp, chapter["world_id"], project_id))
    return jsonify({"id": scene_id, "world_id": chapter["world_id"], "chapter_id": chapter_id, "title": title, "content": "", "notes": "", "position": position, "word_count": 0, "updated_at": timestamp}), 201


@app.put("/api/chapters/<chapter_id>/scenes/order")
def reorder_scenes(chapter_id: str):
    chapter = scoped_row("chapters", chapter_id)
    body = json_body()
    scene_ids = body.get("scene_ids")
    if not isinstance(scene_ids, list) or len(scene_ids) > 200 or any(not isinstance(item, str) for item in scene_ids):
        abort(400, description="Scene order must be a list of scene IDs.")
    project_id = current_project_id()
    timestamp = now()
    with connect(app.config["DATABASE"]) as db:
        existing = {row["id"] for row in db.execute("SELECT id FROM scenes WHERE chapter_id = ? AND project_id = ?", (chapter_id, project_id)).fetchall()}
        if len(scene_ids) != len(existing) or set(scene_ids) != existing:
            abort(400, description="Scene order must include each scene in this chapter exactly once.")
        for position, scene_id in enumerate(scene_ids):
            db.execute("UPDATE scenes SET position = ? WHERE id = ? AND chapter_id = ? AND project_id = ?", (position + 1000, scene_id, chapter_id, project_id))
        for position, scene_id in enumerate(scene_ids):
            db.execute("UPDATE scenes SET position = ?, updated_at = ? WHERE id = ? AND chapter_id = ? AND project_id = ?", (position, timestamp, scene_id, chapter_id, project_id))
        update_world_timestamp(db, chapter["world_id"], project_id, timestamp)
    return jsonify({"ordered": True})


@app.patch("/api/scenes/<scene_id>")
def update_scene(scene_id: str):
    scene = require_scene(scene_id)
    body = json_body()
    allowed = {"title", "content", "notes"}.intersection(body)
    if not allowed:
        return jsonify(dict(scene))
    updates: dict[str, Any] = {}
    for field in allowed:
        updates[field] = clean_text(body[field], field.title(), 160 if field == "title" else MAX_TEXT, required=field == "title", strip=field != "content")
    if not any(updates[field] != scene[field] for field in updates):
        return jsonify(dict(scene))
    timestamp = now()
    project_id = current_project_id()
    with connect(app.config["DATABASE"]) as db:
        if "content" in updates and updates["content"] != scene["content"]:
            db.execute("INSERT INTO scene_versions (id, project_id, world_id, scene_id, title, content, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)", (new_id(), project_id, scene["world_id"], scene_id, scene["title"], scene["content"], timestamp))
            db.execute("DELETE FROM scene_versions WHERE scene_id = ? AND project_id = ? AND id NOT IN (SELECT id FROM scene_versions WHERE scene_id = ? AND project_id = ? ORDER BY created_at DESC LIMIT 50)", (scene_id, project_id, scene_id, project_id))
        if "content" in updates:
            updates["word_count"] = len(re.findall(r"\b[\w’'-]+\b", updates["content"], flags=re.UNICODE))
            updates["character_count"] = len(updates["content"])
        updates["updated_at"] = timestamp
        assignments = ", ".join(f"{field} = ?" for field in updates)
        db.execute(f"UPDATE scenes SET {assignments} WHERE id = ? AND project_id = ?", (*updates.values(), scene_id, project_id))
        db.execute("UPDATE worlds SET last_scene_id = ?, updated_at = ? WHERE id = ? AND project_id = ?", (scene_id, timestamp, scene["world_id"], project_id))
        db.execute("UPDATE chapters SET updated_at = ? WHERE id = ? AND project_id = ?", (timestamp, scene["chapter_id"], project_id))
        row = db.execute("SELECT * FROM scenes WHERE id = ? AND project_id = ?", (scene_id, project_id)).fetchone()
    return jsonify(dict(row))


@app.delete("/api/scenes/<scene_id>")
def delete_scene(scene_id: str):
    scene = require_scene(scene_id)
    with connect(app.config["DATABASE"]) as db:
        db.execute("DELETE FROM scenes WHERE id = ? AND project_id = ?", (scene_id, current_project_id()))
        db.execute("UPDATE worlds SET last_scene_id = NULL WHERE id = ? AND project_id = ? AND last_scene_id = ?", (scene["world_id"], current_project_id(), scene_id))
        update_world_timestamp(db, scene["world_id"], current_project_id())
    return jsonify({"deleted": True})


@app.get("/api/scenes/<scene_id>/versions")
def scene_versions(scene_id: str):
    require_scene(scene_id)
    with connect(app.config["DATABASE"]) as db:
        rows = db.execute("SELECT id, title, created_at, length(content) AS character_count FROM scene_versions WHERE scene_id = ? AND project_id = ? ORDER BY created_at DESC LIMIT 50", (scene_id, current_project_id())).fetchall()
    return jsonify([dict(row) for row in rows])


@app.post("/api/scenes/<scene_id>/versions/<version_id>/restore")
def restore_scene_version(scene_id: str, version_id: str):
    scene = require_scene(scene_id)
    project_id = current_project_id()
    timestamp = now()
    with connect(app.config["DATABASE"]) as db:
        version = db.execute("SELECT * FROM scene_versions WHERE id = ? AND scene_id = ? AND project_id = ?", (version_id, scene_id, project_id)).fetchone()
        if version is None:
            abort(404, description="Scene version not found in this workspace.")
        db.execute("INSERT INTO scene_versions (id, project_id, world_id, scene_id, title, content, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)", (new_id(), project_id, scene["world_id"], scene_id, scene["title"], scene["content"], timestamp))
        content = version["content"]
        db.execute("UPDATE scenes SET title = ?, content = ?, word_count = ?, character_count = ?, updated_at = ? WHERE id = ? AND project_id = ?", (version["title"], content, len(re.findall(r"\b[\w’'-]+\b", content)), len(content), timestamp, scene_id, project_id))
        db.execute("UPDATE worlds SET last_scene_id = ?, updated_at = ? WHERE id = ? AND project_id = ?", (scene_id, timestamp, scene["world_id"], project_id))
        restored = db.execute("SELECT * FROM scenes WHERE id = ? AND project_id = ?", (scene_id, project_id)).fetchone()
    return jsonify(dict(restored))


@app.route("/api/worlds/<world_id>/characters", methods=["GET", "POST"])
def world_characters(world_id: str):
    require_world(world_id)
    project_id = current_project_id()
    if request.method == "GET":
        with connect(app.config["DATABASE"]) as db:
            rows = db.execute("SELECT * FROM characters WHERE world_id = ? AND project_id = ? ORDER BY name COLLATE NOCASE", (world_id, project_id)).fetchall()
        return jsonify([serialize_character(row) for row in rows])
    body = json_body()
    name = clean_text(body.get("name"), "Name", 100, required=True)
    values = {field: clean_text(body.get(field), field.title(), 4000) for field in CHARACTER_FIELDS - {"age", "visual", "portrait_upload_id", "reference_locked", "name"}}
    age = body.get("age")
    if age in ("", None):
        age = None
    elif not isinstance(age, int) or isinstance(age, bool) or age < 0 or age > 130:
        abort(400, description="Age must be a whole number between 0 and 130.")
    visual = body.get("visual", {})
    if not isinstance(visual, dict) or len(json.dumps(visual)) > 10000:
        abort(400, description="Visual reference must be a small JSON object.")
    portrait_id = body.get("portrait_upload_id") or None
    if portrait_id:
        with connect(app.config["DATABASE"]) as db:
            if not db.execute("SELECT 1 FROM uploads WHERE id = ? AND project_id = ?", (portrait_id, project_id)).fetchone():
                abort(400, description="Portrait image does not belong to this workspace.")
    character_id = new_id()
    timestamp = now()
    with connect(app.config["DATABASE"]) as db:
        db.execute("INSERT INTO characters (id, project_id, world_id, name, role, age, appearance, personality, background, motivation, strengths, weaknesses, goals, secrets, visual_json, portrait_upload_id, reference_locked, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", (character_id, project_id, world_id, name, values["role"], age, values["appearance"], values["personality"], values["background"], values["motivation"], values["strengths"], values["weaknesses"], values["goals"], values["secrets"], json.dumps(visual, ensure_ascii=False), portrait_id, 0, timestamp, timestamp))
        update_world_timestamp(db, world_id, project_id, timestamp)
        row = db.execute("SELECT * FROM characters WHERE id = ? AND project_id = ?", (character_id, project_id)).fetchone()
    return jsonify(serialize_character(row)), 201


@app.patch("/api/characters/<character_id>")
def update_character(character_id: str):
    character = scoped_row("characters", character_id)
    body = json_body()
    updates: dict[str, Any] = {}
    wants_unlock = body.get("reference_locked") is False
    if character["reference_locked"] and not wants_unlock and ({"visual", "portrait_upload_id"} & set(body)):
        abort(409, description="Unlock this character's reference before changing their saved look.")
    for field in CHARACTER_FIELDS.intersection(body):
        value = body[field]
        if field == "reference_locked":
            if not isinstance(value, bool):
                abort(400, description="Reference lock must be true or false.")
            updates[field] = 1 if value else 0
        elif field == "name":
            updates[field] = clean_text(value, "Name", 100, required=True)
        elif field == "age":
            if value in ("", None):
                updates[field] = None
            elif not isinstance(value, int) or isinstance(value, bool) or value < 0 or value > 130:
                abort(400, description="Age must be a whole number between 0 and 130.")
            else:
                updates[field] = value
        elif field == "visual":
            if not isinstance(value, dict) or len(json.dumps(value)) > 10000:
                abort(400, description="Visual reference must be a small JSON object.")
            updates["visual_json"] = json.dumps(value, ensure_ascii=False)
        elif field == "portrait_upload_id":
            upload_id = value or None
            if upload_id:
                with connect(app.config["DATABASE"]) as db:
                    if not db.execute("SELECT 1 FROM uploads WHERE id = ? AND project_id = ?", (upload_id, current_project_id())).fetchone():
                        abort(400, description="Portrait image does not belong to this workspace.")
            updates[field] = upload_id
        else:
            updates[field] = clean_text(value, field.title(), 4000)
    if not updates:
        return jsonify(serialize_character(character))
    updates["updated_at"] = now()
    assignments = ", ".join(f"{field} = ?" for field in updates)
    with connect(app.config["DATABASE"]) as db:
        db.execute(f"UPDATE characters SET {assignments} WHERE id = ? AND project_id = ?", (*updates.values(), character_id, current_project_id()))
        update_world_timestamp(db, character["world_id"], current_project_id())
        row = db.execute("SELECT * FROM characters WHERE id = ? AND project_id = ?", (character_id, current_project_id())).fetchone()
    return jsonify(serialize_character(row))


@app.delete("/api/characters/<character_id>")
def delete_character(character_id: str):
    character = scoped_row("characters", character_id)
    with connect(app.config["DATABASE"]) as db:
        db.execute("DELETE FROM characters WHERE id = ? AND project_id = ?", (character_id, current_project_id()))
        update_world_timestamp(db, character["world_id"], current_project_id())
    return jsonify({"deleted": True})


@app.get("/api/generation/modes")
def generation_modes():
    """Report the active provider configuration without exposing credentials."""

    from services.llm_service import generation_mode as llm_mode

    image = generation_status()
    llm = llm_mode()
    return jsonify({
        "llm": llm,
        "image": image["effective_mode"],
        "offline_only": llm in {"mock", "none"} and image["effective_mode"] in {"mock", "none"},
        "providers": image,
    })


@app.post("/api/characters/<character_id>/portrait/generate")
def generate_character_portrait(character_id: str):
    """Render a portrait draft from the saved controls with the active provider."""

    character = scoped_row("characters", character_id)
    if character["reference_locked"]:
        abort(409, description="Unlock this character's reference before generating another portrait.")
    body = json_body()
    visual = parse_json(character["visual_json"], {})
    if isinstance(body.get("visual"), dict) and len(json.dumps(body["visual"])) <= 10000:
        visual = body["visual"]
    with connect(app.config["DATABASE"]) as db:
        world = db.execute("SELECT art_style, title, genre FROM worlds WHERE id = ? AND project_id = ?", (character["world_id"], current_project_id())).fetchone()
    art_style = clean_text(body.get("art_style"), "Art style", 100) or (world["art_style"] if world else "") or "Watercolor storybook"
    mode = effective_generation_mode()
    try:
        filename, data = save_portrait_image(
            CHARACTER_IMAGE_DIR,
            character["name"],
            visual,
            art_style=art_style,
            mood=clean_text(body.get("mood"), "Mood", 100),
            lighting=clean_text(body.get("lighting"), "Lighting", 100),
            camera=clean_text(body.get("camera"), "Camera", 100),
            variant=int(body.get("variant", 0) or 0),
            role=character["role"],
            appearance=character["appearance"],
            world_title=world["title"] if world else "",
            world_genre=world["genre"] if world else "",
            generation_token=new_id(),
        )
        upload_id, url = publish_generated_image(data, f"portrait-{character_id}", CHARACTER_IMAGE_DIR, filename)
    except Exception as error:
        abort_for_image_error(error, "The character portrait could not be rendered.")
    with connect(app.config["DATABASE"]) as db:
        portrait_path = f"flask_app/static/images/characters/{filename}"
        db.execute("UPDATE characters SET portrait_upload_id = ?, portrait_path = ?, visual_json = ?, updated_at = ? WHERE id = ? AND project_id = ?", (upload_id, portrait_path, json.dumps(visual, ensure_ascii=False), now(), character_id, current_project_id()))
        update_world_timestamp(db, character["world_id"], current_project_id())
        row = db.execute("SELECT * FROM characters WHERE id = ? AND project_id = ?", (character_id, current_project_id())).fetchone()
    result = serialize_character(row)
    result.update({"url": url, "local_path": portrait_path, "portrait_path": portrait_path, "source": mode})
    return jsonify(result), 201


@app.post("/api/characters/<character_id>/portrait/draw")
def save_drawn_character_portrait(character_id: str):
    """Persist a canvas-drawn portrait as a real PNG and a project-scoped upload."""

    character = scoped_row("characters", character_id)
    if character["reference_locked"]:
        abort(409, description="Unlock this character's reference before drawing a new portrait.")
    body = json_body()
    data_url = str(body.get("image") or "")
    header, separator, encoded = data_url.partition(",")
    if not separator or not header.startswith("data:image/png") or "base64" not in header:
        abort(400, description="Send the canvas image as a PNG data URL.")
    try:
        data = base64.b64decode(encoded, validate=True)
    except (ValueError, binascii.Error):
        abort(400, description="The drawing data could not be decoded.")
    if not data or len(data) > 5 * 1024 * 1024 or not data.startswith(b"\x89PNG\r\n\x1a\n"):
        abort(400, description="The drawing must be a PNG no larger than 5 MB.")
    filename = f"drawn-{new_id()}.png"
    portrait_path = f"flask_app/static/images/characters/{filename}"
    upload_id, url = publish_generated_image(data, f"drawn-{character_id}", CHARACTER_IMAGE_DIR, filename)
    with connect(app.config["DATABASE"]) as db:
        db.execute("UPDATE characters SET portrait_upload_id = ?, portrait_path = ?, updated_at = ? WHERE id = ? AND project_id = ?", (upload_id, portrait_path, now(), character_id, current_project_id()))
        update_world_timestamp(db, character["world_id"], current_project_id())
        row = db.execute("SELECT * FROM characters WHERE id = ? AND project_id = ?", (character_id, current_project_id())).fetchone()
    result = serialize_character(row)
    result.update({"url": url, "local_path": portrait_path, "portrait_path": portrait_path, "source": "canvas"})
    return jsonify(result), 201


@app.route("/api/worlds/<world_id>/relationships", methods=["GET", "POST"])
def world_relationships(world_id: str):
    require_world(world_id)
    project_id = current_project_id()
    if request.method == "GET":
        with connect(app.config["DATABASE"]) as db:
            rows = db.execute("SELECT * FROM relationships WHERE world_id = ? AND project_id = ? ORDER BY created_at", (world_id, project_id)).fetchall()
        return jsonify([serialize_relationship(row) for row in rows])
    body = json_body()
    first = clean_text(body.get("from_character_id"), "First character", 40, required=True)
    second = clean_text(body.get("to_character_id"), "Second character", 40, required=True)
    if first == second:
        abort(400, description="Choose two different characters.")
    relationship_type = clean_text(body.get("relationship_type", "Friend"), "Relationship type", 40) or "Friend"
    notes = clean_text(body.get("notes"), "Relationship notes", 2000)
    direction = clean_relationship_direction(body.get("direction"))
    strength = clean_relationship_strength(body.get("strength"))
    color = clean_relationship_color(body.get("color"))
    progression = body.get("progression", [])
    if not isinstance(progression, list) or len(json.dumps(progression)) > 10000:
        abort(400, description="Progression must be a short list of notes.")
    progression = [clean_text(item, "Progression note", 500) for item in progression]
    with connect(app.config["DATABASE"]) as db:
        for character_id in (first, second):
            if not db.execute("SELECT 1 FROM characters WHERE id = ? AND world_id = ? AND project_id = ?", (character_id, world_id, project_id)).fetchone():
                abort(400, description="Both characters must belong to this world.")
        existing = db.execute(
            """SELECT 1 FROM relationships WHERE project_id = ? AND world_id = ?
               AND ((from_character_id = ? AND to_character_id = ?) OR (from_character_id = ? AND to_character_id = ?))""",
            (project_id, world_id, first, second, second, first),
        ).fetchone()
        if existing:
            abort(409, description="These characters are already connected. Edit the existing relationship instead.")
        relationship_id = new_id()
        timestamp = now()
        try:
            db.execute("INSERT INTO relationships (id, project_id, world_id, from_character_id, to_character_id, relationship_type, notes, progression_json, direction, strength, color, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", (relationship_id, project_id, world_id, first, second, relationship_type, notes, json.dumps(progression, ensure_ascii=False), direction, strength, color, timestamp, timestamp))
        except IntegrityError:
            abort(409, description="These characters are already connected. Edit the existing relationship instead.")
        update_world_timestamp(db, world_id, project_id, timestamp)
        row = db.execute("SELECT * FROM relationships WHERE id = ? AND project_id = ?", (relationship_id, project_id)).fetchone()
    return jsonify(serialize_relationship(row)), 201


@app.patch("/api/relationships/<relationship_id>")
def update_relationship(relationship_id: str):
    relation = scoped_row("relationships", relationship_id)
    body = json_body()
    updates: dict[str, Any] = {}
    if "relationship_type" in body:
        updates["relationship_type"] = clean_text(body["relationship_type"], "Relationship type", 40, required=True)
    if "notes" in body:
        updates["notes"] = clean_text(body["notes"], "Notes", 2000)
    if "progression" in body:
        if not isinstance(body["progression"], list) or len(json.dumps(body["progression"])) > 10000:
            abort(400, description="Progression must be a short list of notes.")
        updates["progression_json"] = json.dumps(body["progression"], ensure_ascii=False)
    if "direction" in body:
        updates["direction"] = clean_relationship_direction(body["direction"])
    if "strength" in body:
        updates["strength"] = clean_relationship_strength(body["strength"])
    if "color" in body:
        updates["color"] = clean_relationship_color(body["color"])
    if not updates:
        return jsonify(serialize_relationship(relation))
    updates["updated_at"] = now()
    with connect(app.config["DATABASE"]) as db:
        assignments = ", ".join(f"{field} = ?" for field in updates)
        db.execute(f"UPDATE relationships SET {assignments} WHERE id = ? AND project_id = ?", (*updates.values(), relationship_id, current_project_id()))
        update_world_timestamp(db, relation["world_id"], current_project_id())
        row = db.execute("SELECT * FROM relationships WHERE id = ? AND project_id = ?", (relationship_id, current_project_id())).fetchone()
    return jsonify(serialize_relationship(row))


@app.delete("/api/relationships/<relationship_id>")
def delete_relationship(relationship_id: str):
    relation = scoped_row("relationships", relationship_id)
    with connect(app.config["DATABASE"]) as db:
        db.execute("DELETE FROM relationships WHERE id = ? AND project_id = ?", (relationship_id, current_project_id()))
        update_world_timestamp(db, relation["world_id"], current_project_id())
    return jsonify({"deleted": True})


@app.route("/api/scenes/<scene_id>/panels", methods=["GET", "POST"])
def scene_panels(scene_id: str):
    scene = require_scene(scene_id)
    project_id = current_project_id()
    if request.method == "GET":
        with connect(app.config["DATABASE"]) as db:
            rows = db.execute("SELECT * FROM panels WHERE scene_id = ? AND project_id = ? ORDER BY position", (scene_id, project_id)).fetchall()
        return jsonify([serialize_panel(row) for row in rows])
    return jsonify(_insert_panel(scene_id, json_body())), 201


def _insert_panel(scene_id: str, body: dict[str, Any]) -> dict[str, Any]:
    scene = require_scene(scene_id)
    project_id = current_project_id()
    panel_id = new_id()
    timestamp = now()
    with connect(app.config["DATABASE"]) as db:
        position = db.execute("SELECT COALESCE(MAX(position), -1) + 1 FROM panels WHERE scene_id = ? AND project_id = ?", (scene_id, project_id)).fetchone()[0]
        refs = body.get("character_refs", [])
        if not isinstance(refs, list) or len(refs) > 40 or any(not isinstance(item, str) for item in refs):
            abort(400, description="Character references must be a list of character IDs.")
        for character_id in refs:
            if not db.execute("SELECT 1 FROM characters WHERE id = ? AND world_id = ? AND project_id = ?", (character_id, scene["world_id"], project_id)).fetchone():
                abort(400, description="Panel character references must belong to this world.")
        layout = clean_text(body.get("layout", "Grid"), "Layout", 40) or "Grid"
        if layout not in {"Grid", "Vertical Webtoon"}:
            abort(400, description="Layout must be Grid or Vertical Webtoon.")
        aspect = clean_text(body.get("aspect_ratio", "Webtoon" if layout == "Vertical Webtoon" else "16:9"), "Aspect ratio", 40) or "16:9"
        if aspect not in PANEL_ASPECTS:
            abort(400, description="Aspect ratio must be 16:9, 4:3, 1:1, or Webtoon.")
        caption_position = clean_text(body.get("caption_position", "bottom"), "Caption position", 20) or "bottom"
        if caption_position not in CAPTION_POSITIONS:
            abort(400, description="Caption position must be top or bottom.")
        bubble_position = clean_text(body.get("bubble_position", "right"), "Bubble position", 20) or "right"
        if bubble_position not in BUBBLE_POSITIONS:
            abort(400, description="Bubble position must be left, right, or center.")
        db.execute("INSERT INTO panels (id, project_id, world_id, scene_id, position, description, visual_prompt, dialogue, caption, art_style, mood, lighting, camera, setting, action, character_refs_json, layout, aspect_ratio, caption_position, bubble_position, artwork_path, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", (panel_id, project_id, scene["world_id"], scene_id, position, clean_text(body.get("description"), "Panel description", 2000), clean_text(body.get("visual_prompt"), "Visual prompt", 2000), clean_text(body.get("dialogue"), "Dialogue", 2000), clean_text(body.get("caption"), "Caption", 2000), clean_text(body.get("art_style"), "Art style", 100), clean_text(body.get("mood"), "Mood", 100), clean_text(body.get("lighting"), "Lighting", 100), clean_text(body.get("camera"), "Camera", 100), clean_text(body.get("setting"), "Setting", 2000), clean_text(body.get("action"), "Action", 2000), json.dumps(list(dict.fromkeys(refs))), layout, aspect, caption_position, bubble_position, clean_text(body.get("artwork_path"), "Artwork path", 500), timestamp, timestamp))
        update_world_timestamp(db, scene["world_id"], project_id, timestamp)
        row = db.execute("SELECT * FROM panels WHERE id = ? AND project_id = ?", (panel_id, project_id)).fetchone()
    return serialize_panel(row)


@app.patch("/api/panels/<panel_id>")
def update_panel(panel_id: str):
    panel = scoped_row("panels", panel_id)
    body = json_body()
    updates: dict[str, Any] = {}
    for field in PANEL_FIELDS.intersection(body):
        if field == "layout":
            if body[field] not in {"Grid", "Vertical Webtoon"}:
                abort(400, description="Layout must be Grid or Vertical Webtoon.")
            updates[field] = body[field]
            if body[field] == "Vertical Webtoon":
                updates["aspect_ratio"] = "Webtoon"
            elif panel["aspect_ratio"] == "Webtoon":
                updates["aspect_ratio"] = "16:9"
        elif field == "aspect_ratio":
            if body[field] not in PANEL_ASPECTS:
                abort(400, description="Aspect ratio must be 16:9, 4:3, 1:1, or Webtoon.")
            updates[field] = body[field]
            updates["layout"] = "Vertical Webtoon" if body[field] == "Webtoon" else "Grid"
        elif field == "caption_position":
            if body[field] not in CAPTION_POSITIONS:
                abort(400, description="Caption position must be top or bottom.")
            updates[field] = body[field]
        elif field == "bubble_position":
            if body[field] not in BUBBLE_POSITIONS:
                abort(400, description="Bubble position must be left, right, or center.")
            updates[field] = body[field]
        elif field == "image_upload_id":
            upload_id = body[field] or None
            if upload_id:
                with connect(app.config["DATABASE"]) as db:
                    if not db.execute("SELECT 1 FROM uploads WHERE id = ? AND project_id = ?", (upload_id, current_project_id())).fetchone():
                        abort(400, description="Panel image does not belong to this workspace.")
            updates[field] = upload_id
        elif field == "character_refs":
            refs = body[field]
            if not isinstance(refs, list) or len(refs) > 40 or any(not isinstance(item, str) for item in refs):
                abort(400, description="Character references must be a list of character IDs.")
            with connect(app.config["DATABASE"]) as db:
                for character_id in refs:
                    if not db.execute("SELECT 1 FROM characters WHERE id = ? AND world_id = ? AND project_id = ?", (character_id, panel["world_id"], current_project_id())).fetchone():
                        abort(400, description="Panel character references must belong to this world.")
            updates["character_refs_json"] = json.dumps(list(dict.fromkeys(refs)))
        else:
            updates[field] = clean_text(body[field], field.replace("_", " ").title(), 2000)
    if not updates:
        return jsonify(serialize_panel(panel))
    updates["updated_at"] = now()
    assignments = ", ".join(f"{field} = ?" for field in updates)
    with connect(app.config["DATABASE"]) as db:
        db.execute(f"UPDATE panels SET {assignments} WHERE id = ? AND project_id = ?", (*updates.values(), panel_id, current_project_id()))
        update_world_timestamp(db, panel["world_id"], current_project_id())
        row = db.execute("SELECT * FROM panels WHERE id = ? AND project_id = ?", (panel_id, current_project_id())).fetchone()
    return jsonify(serialize_panel(row))


@app.delete("/api/panels/<panel_id>")
def delete_panel(panel_id: str):
    panel = scoped_row("panels", panel_id)
    with connect(app.config["DATABASE"]) as db:
        db.execute("DELETE FROM panels WHERE id = ? AND project_id = ?", (panel_id, current_project_id()))
        update_world_timestamp(db, panel["world_id"], current_project_id())
    return jsonify({"deleted": True})


@app.put("/api/scenes/<scene_id>/panels/order")
def reorder_panels(scene_id: str):
    require_scene(scene_id)
    body = json_body()
    panel_ids = body.get("panel_ids")
    if not isinstance(panel_ids, list) or len(panel_ids) > 100 or any(not isinstance(item, str) for item in panel_ids):
        abort(400, description="Panel order must be a list of panel IDs.")
    project_id = current_project_id()
    timestamp = now()
    with connect(app.config["DATABASE"]) as db:
        existing = {row["id"] for row in db.execute("SELECT id FROM panels WHERE scene_id = ? AND project_id = ?", (scene_id, project_id)).fetchall()}
        if len(panel_ids) != len(existing) or set(panel_ids) != existing:
            abort(400, description="Panel order must include each panel in this scene exactly once.")
        for position, panel_id in enumerate(panel_ids):
            db.execute("UPDATE panels SET position = ?, updated_at = ? WHERE id = ? AND scene_id = ? AND project_id = ?", (position + 1000, timestamp, panel_id, scene_id, project_id))
        for position, panel_id in enumerate(panel_ids):
            db.execute("UPDATE panels SET position = ? WHERE id = ? AND scene_id = ? AND project_id = ?", (position, panel_id, scene_id, project_id))
        scene = db.execute("SELECT world_id FROM scenes WHERE id = ? AND project_id = ?", (scene_id, project_id)).fetchone()
        update_world_timestamp(db, scene["world_id"], project_id, timestamp)
    return jsonify({"ordered": True})


@app.post("/api/uploads")
def upload_file():
    uploaded = request.files.get("file")
    if uploaded is None or not uploaded.filename:
        abort(400, description="Choose an image file to upload.")
    safe_name = secure_filename(uploaded.filename)
    extension = Path(safe_name).suffix.lower()
    allowed_types = {
        ".png": ("image/png", "PNG", lambda data: data.startswith(b"\x89PNG\r\n\x1a\n")),
        ".jpg": ("image/jpeg", "JPEG", lambda data: data.startswith(b"\xff\xd8\xff")),
        ".jpeg": ("image/jpeg", "JPEG", lambda data: data.startswith(b"\xff\xd8\xff")),
        ".webp": ("image/webp", "WEBP", lambda data: data.startswith(b"RIFF") and data[8:12] == b"WEBP"),
    }
    if extension not in allowed_types:
        abort(400, description="Upload a PNG, JPEG, or WebP image.")
    data = uploaded.stream.read(5 * 1024 * 1024 + 1)
    content_type, expected_format, check_signature = allowed_types[extension]
    if len(data) > 5 * 1024 * 1024:
        abort(413, description="Images must be 5 MB or smaller.")
    if not check_signature(data):
        abort(400, description="The file does not match its image type.")
    from io import BytesIO
    from PIL import Image, UnidentifiedImageError
    try:
        with Image.open(BytesIO(data)) as image:
            image_format = image.format
            width, height = image.size
            image.verify()
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError):
        abort(400, description="The uploaded file is not a valid supported image.")
    if image_format != expected_format or width * height > 20_000_000:
        abort(400, description="Use a valid image with no more than 20 megapixels.")
    project_id = current_project_id()
    upload_id = new_id()
    stored_name = f"{upload_id}{extension}"
    project_folder = Path(app.config["UPLOAD_FOLDER"]) / project_id
    destination = project_folder / stored_name
    timestamp = now()
    with connect(app.config["DATABASE"]) as db:
        db.execute("INSERT INTO uploads (id, project_id, stored_name, original_name, content_type, byte_size, data, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", (upload_id, project_id, stored_name, safe_name[:200], content_type, len(data), data, timestamp))
    # Keep a local cache for older deployments; the database row is the
    # durable source and is what survives a Render restart.
    try:
        project_folder.mkdir(parents=True, exist_ok=True)
        destination.write_bytes(data)
    except OSError:
        logger.warning("Could not cache uploaded image %s on the local filesystem.", stored_name)
    return jsonify({"id": upload_id, "url": upload_url(upload_id), "name": safe_name, "content_type": content_type, "byte_size": len(data)}), 201


@app.get("/api/uploads/<upload_id>")
def serve_upload(upload_id: str):
    project_id = current_project_id()
    with connect(app.config["DATABASE"]) as db:
        upload = db.execute("SELECT * FROM uploads WHERE id = ? AND project_id = ?", (upload_id, project_id)).fetchone()
    if upload is None:
        abort(404, description="Image not found in this workspace.")
    data = upload_data(upload, project_id)
    if data is None:
        abort(404, description="Image not found in this workspace.")
    return send_file(io.BytesIO(data), mimetype=upload["content_type"], conditional=True, max_age=3600)


@app.get("/api/panels/<panel_id>/image")
def download_panel_image(panel_id: str):
    panel = scoped_row("panels", panel_id)
    if not panel["image_upload_id"]:
        abort(404, description="This panel has no saved illustration yet. Generate or upload one first.")
    project_id = current_project_id()
    with connect(app.config["DATABASE"]) as db:
        upload = db.execute("SELECT * FROM uploads WHERE id = ? AND project_id = ?", (panel["image_upload_id"], project_id)).fetchone()
    if upload is None:
        abort(404, description="Panel illustration not found in this workspace.")
    data = upload_data(upload, project_id)
    if data is None:
        abort(404, description="Panel illustration not found in this workspace.")
    return send_file(
        io.BytesIO(data),
        mimetype=upload["content_type"],
        as_attachment=True,
        download_name=f"talechemy-panel-{panel['position'] + 1}.png",
        max_age=3600,
    )


@app.get("/api/worlds/<world_id>/insights")
def world_insights(world_id: str):
    require_world(world_id)
    project_id = current_project_id()
    with connect(app.config["DATABASE"]) as db:
        scenes = db.execute("SELECT id, title, content, word_count FROM scenes WHERE world_id = ? AND project_id = ? ORDER BY updated_at", (world_id, project_id)).fetchall()
        characters = db.execute("SELECT id, name, appearance, personality, motivation, goals FROM characters WHERE world_id = ? AND project_id = ?", (world_id, project_id)).fetchall()
        relationships = db.execute("SELECT COUNT(*) FROM relationships WHERE world_id = ? AND project_id = ?", (world_id, project_id)).fetchone()[0]
    total_words = sum(scene["word_count"] for scene in scenes)
    scene_count = len(scenes)
    dialogue_lines = sum(len(re.findall(r"[“\"]([^”\"]+)[”\"]\s*(?:said|asked|replied)?", scene["content"])) for scene in scenes)
    filled_traits = sum(bool(character[field]) for character in characters for field in ("appearance", "personality", "motivation", "goals"))
    possible_traits = max(1, len(characters) * 4)
    scene_lengths = [scene["word_count"] for scene in scenes]
    average_scene_words = round(total_words / scene_count) if scene_count else 0
    pacing_spread = max(scene_lengths) - min(scene_lengths) if scene_lengths else 0
    def count_name_mentions(name: str) -> int:
        pattern = rf"(?<!\w){re.escape(name)}(?!\w)"
        return sum(len(re.findall(pattern, scene["content"], flags=re.IGNORECASE)) for scene in scenes)

    character_mentions = 0
    for character in characters:
        full_name = character["name"].strip()
        full_mentions = count_name_mentions(full_name)
        if full_mentions:
            character_mentions += full_mentions
        else:
            first_name = full_name.split()[0] if full_name.split() else full_name
            character_mentions += count_name_mentions(first_name)
    longest_scene = max(scenes, key=lambda scene: scene["word_count"], default=None)
    insights = [
        {"title": "Story coherence", "summary": f"{scene_count} scene{'s' if scene_count != 1 else ''} and {total_words:,} words form the current draft.", "tip": "Keep a short scene note when a detail needs to carry forward.", "tone": "lavender" if scene_count else "peach", "scene_id": scenes[-1]["id"] if scenes else None},
        {"title": "Character consistency", "summary": f"{filled_traits} of {possible_traits} core character traits are documented across {len(characters)} character{'s' if len(characters) != 1 else ''}.", "tip": "Add appearance, motivation, or goals to make continuity checks more useful.", "tone": "mint" if filled_traits >= possible_traits / 2 else "peach", "scene_id": None},
        {"title": "Dialogue clarity", "summary": f"The draft currently contains {dialogue_lines} quoted dialogue line{'s' if dialogue_lines != 1 else ''}.", "tip": "Read dialogue aloud and check that each character has a distinct rhythm.", "tone": "lavender", "scene_id": scenes[-1]["id"] if scenes else None},
        {"title": "Scene development", "summary": f"{scene_count} saved scene{'s' if scene_count != 1 else ''}; {relationships} character relationship{'s' if relationships != 1 else ''} recorded.", "tip": "Give each scene a small change in knowledge, feeling, or intention.", "tone": "mint" if scene_count else "peach", "scene_id": scenes[-1]["id"] if scenes else None},
        {"title": "Plot pacing", "summary": f"Scenes average {average_scene_words:,} words, with a {pacing_spread:,}-word spread between the shortest and longest.", "tip": "Compare the longest scene with its neighbors and see whether each beat has room to breathe.", "tone": "lavender", "scene_id": longest_scene["id"] if longest_scene else None},
        {"title": "Character development", "summary": f"Saved character names appear {character_mentions} time{'s' if character_mentions != 1 else ''} across the current manuscript.", "tip": "Use scene notes to track how a character’s choices shift, not only what they look like.", "tone": "mint" if character_mentions else "peach", "scene_id": scenes[-1]["id"] if scenes else None},
    ]
    return jsonify({"insights": insights, "summary": {"word_count": total_words, "scene_count": scene_count, "character_count": len(characters), "relationship_count": relationships}})


@app.route("/api/settings", methods=["GET", "PUT", "PATCH"])
def settings():
    project_id = current_project_id()
    if request.method == "GET":
        with connect(app.config["DATABASE"]) as db:
            row = db.execute("SELECT settings_json FROM projects WHERE id = ?", (project_id,)).fetchone()
        return jsonify(parse_json(row["settings_json"], {}))
    body = json_body()
    if not set(body).issubset(ALLOWED_SETTINGS):
        abort(400, description="One or more settings are not supported.")
    with connect(app.config["DATABASE"]) as db:
        row = db.execute("SELECT settings_json FROM projects WHERE id = ?", (project_id,)).fetchone()
        updated = parse_json(row["settings_json"], {})
        for key, value in body.items():
            if key in {"autosave", "notifications", "cover_page", "sidebar_collapsed", "include_characters"} and not isinstance(value, bool):
                abort(400, description=f"{key} must be true or false.")
            if key == "theme" and value not in {"light", "dark"}:
                abort(400, description="Theme must be light or dark.")
            if key == "page_size" and value not in {"A4", "Letter"}:
                abort(400, description="Page size must be A4 or Letter.")
            if key not in {"autosave", "notifications", "theme", "page_size", "cover_page", "sidebar_collapsed", "include_characters"}:
                value = clean_text(value, key.replace("_", " ").title(), 100)
            updated[key] = value
        db.execute("UPDATE projects SET settings_json = ?, updated_at = ? WHERE id = ?", (json.dumps(updated, ensure_ascii=False), now(), project_id))
        if "theme" in body and session.get("user_id"):
            db.execute("UPDATE users SET default_theme = ?, updated_at = ? WHERE id = ?", (updated["theme"], now(), session["user_id"]))
    return jsonify(updated)


@app.post("/api/study/events")
def create_study_event():
    body = json_body()
    feature = clean_text(body.get("feature"), "Feature", 80, required=True)
    action = clean_text(body.get("action"), "Action", 80, required=True)
    payload = body.get("payload", {})
    if not isinstance(payload, dict) or len(json.dumps(payload)) > 4000:
        abort(400, description="Event payload must be a small JSON object.")
    duration = body.get("duration_ms", 0)
    if not isinstance(duration, int) or isinstance(duration, bool) or duration < 0 or duration > 86_400_000:
        abort(400, description="Duration must be a non-negative number of milliseconds.")
    world_id = body.get("world_id")
    if world_id:
        require_world(str(world_id))
    event_id = new_id()
    with connect(app.config["DATABASE"]) as db:
        db.execute("INSERT INTO study_events (id, user_id, project_id, world_id, feature, action, payload_json, duration_ms, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", (event_id, session.get("user_id"), current_project_id(), world_id, feature, action, json.dumps(payload, ensure_ascii=False), duration, now()))
    return jsonify({"id": event_id}), 201


@app.route("/api/study/ratings", methods=["GET", "POST"])
def study_ratings():
    project_id = current_project_id()
    if request.method == "GET":
        with connect(app.config["DATABASE"]) as db:
            rows = db.execute("SELECT * FROM study_ratings WHERE project_id = ? ORDER BY created_at DESC", (project_id,)).fetchall()
        return jsonify([dict(row) for row in rows])
    body = json_body()
    ratings: dict[str, int] = {}
    for key in ("satisfaction", "creative_control", "ai_helpfulness"):
        value = body.get(key)
        if not isinstance(value, int) or isinstance(value, bool) or value < 1 or value > 5:
            abort(400, description=f"{key.replace('_', ' ').title()} must be rated from 1 to 5.")
        ratings[key] = value
    feedback = clean_text(body.get("feedback"), "Feedback", 2000)
    rating_id = new_id()
    with connect(app.config["DATABASE"]) as db:
        db.execute("INSERT INTO study_ratings (id, user_id, project_id, satisfaction, creative_control, ai_helpfulness, feedback, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", (rating_id, session.get("user_id"), project_id, ratings["satisfaction"], ratings["creative_control"], ratings["ai_helpfulness"], feedback, now()))
    return jsonify({"id": rating_id, **ratings}), 201


@app.get("/api/study/metrics")
def study_metrics():
    project_id = current_project_id()
    with connect(app.config["DATABASE"]) as db:
        events = db.execute("SELECT feature, action, COUNT(*) AS count, COALESCE(SUM(duration_ms), 0) AS duration_ms FROM study_events WHERE project_id = ? GROUP BY feature, action ORDER BY feature, action", (project_id,)).fetchall()
        ratings = db.execute("SELECT COUNT(*) AS count, ROUND(AVG(satisfaction), 2) AS satisfaction, ROUND(AVG(creative_control), 2) AS creative_control, ROUND(AVG(ai_helpfulness), 2) AS ai_helpfulness FROM study_ratings WHERE project_id = ?", (project_id,)).fetchone()
    return jsonify({"events": [dict(row) for row in events], "ratings": dict(ratings)})


@app.get("/api/study/activity")
def study_activity():
    project_id = current_project_id()
    today = datetime.now(timezone.utc).date()
    start = today - timedelta(days=6)
    with connect(app.config["DATABASE"]) as db:
        rows = db.execute("SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS saves FROM study_events WHERE project_id = ? AND feature = 'manuscript' AND action = 'save' AND created_at >= ? GROUP BY substr(created_at, 1, 10)", (project_id, start.isoformat())).fetchall()
    counts = {row["day"]: row["saves"] for row in rows}
    return jsonify([{"date": (start + timedelta(days=offset)).isoformat(), "saves": counts.get((start + timedelta(days=offset)).isoformat(), 0)} for offset in range(7)])


@app.get("/api/study/export.csv")
def export_study_csv():
    project_id = current_project_id()
    with connect(app.config["DATABASE"]) as db:
        events = db.execute("SELECT feature, action, payload_json, duration_ms, created_at FROM study_events WHERE project_id = ? ORDER BY created_at", (project_id,)).fetchall()
        ratings = db.execute("SELECT satisfaction, creative_control, ai_helpfulness, feedback, created_at FROM study_ratings WHERE project_id = ? ORDER BY created_at", (project_id,)).fetchall()
    output = io.StringIO(newline="")
    writer = csv.writer(output)

    def safe_cell(value: Any) -> str:
        text = str(value if value is not None else "")
        return f"'{text}" if text[:1] in {"=", "+", "-", "@", "\t", "\r"} else text

    writer.writerow(["record_type", "created_at", "feature", "action", "duration_ms", "payload_json", "satisfaction", "creative_control", "ai_helpfulness", "feedback"])
    for row in events:
        writer.writerow([safe_cell(value) for value in ["event", row["created_at"], row["feature"], row["action"], row["duration_ms"], row["payload_json"], "", "", "", ""]])
    for row in ratings:
        writer.writerow([safe_cell(value) for value in ["rating", row["created_at"], "", "", "", "", row["satisfaction"], row["creative_control"], row["ai_helpfulness"], row["feedback"]]])
    response = make_response(output.getvalue())
    response.headers["Content-Type"] = "text/csv; charset=utf-8"
    response.headers["Content-Disposition"] = "attachment; filename=talechemy-study.csv"
    return response


@app.get("/api/scenes/<scene_id>")
def read_scene(scene_id: str):
    return jsonify(dict(require_scene(scene_id)))


def _move_by_direction(table: str, row_id: str, direction: int, parent_column: str, parent_id: str) -> dict[str, Any]:
    row = scoped_row(table, row_id)
    if direction not in (-1, 1):
        abort(400, description="Direction must be -1 or 1.")
    project_id = current_project_id()
    timestamp = now()
    allowed = {"chapters": "world_id", "scenes": "chapter_id", "panels": "scene_id"}
    if allowed.get(table) != parent_column:
        abort(500)
    with connect(app.config["DATABASE"]) as db:
        ids = [item["id"] for item in db.execute(f"SELECT id FROM {table} WHERE {parent_column} = ? AND project_id = ? ORDER BY position, created_at", (parent_id, project_id)).fetchall()]
        if row_id not in ids:
            abort(404, description="Item not found in this list.")
        index = ids.index(row_id)
        target = index + direction
        if target < 0 or target >= len(ids):
            return {"moved": False, "order": ids}
        ids[index], ids[target] = ids[target], ids[index]
        for position, item_id in enumerate(ids):
            db.execute(f"UPDATE {table} SET position = ? WHERE id = ? AND project_id = ?", (position, item_id, project_id))
        world_id = row["world_id"] if table == "chapters" else db.execute(f"SELECT world_id FROM {table} WHERE id = ? AND project_id = ?", (row_id, project_id)).fetchone()["world_id"]
        update_world_timestamp(db, world_id, project_id, timestamp)
    return {"moved": True, "order": ids}


@app.post("/api/chapters/<chapter_id>/reorder")
def reorder_chapter_by_direction(chapter_id: str):
    chapter = scoped_row("chapters", chapter_id)
    direction = json_body().get("direction")
    if not isinstance(direction, int) or isinstance(direction, bool):
        abort(400, description="Direction must be -1 or 1.")
    return jsonify(_move_by_direction("chapters", chapter_id, direction, "world_id", chapter["world_id"]))


@app.post("/api/scenes/<scene_id>/reorder")
def reorder_scene_by_direction(scene_id: str):
    scene = scoped_row("scenes", scene_id)
    direction = json_body().get("direction")
    if not isinstance(direction, int) or isinstance(direction, bool):
        abort(400, description="Direction must be -1 or 1.")
    return jsonify(_move_by_direction("scenes", scene_id, direction, "chapter_id", scene["chapter_id"]))


@app.post("/api/panels/<panel_id>/reorder")
def reorder_panel_by_direction(panel_id: str):
    panel = scoped_row("panels", panel_id)
    direction = json_body().get("direction")
    if not isinstance(direction, int) or isinstance(direction, bool):
        abort(400, description="Direction must be -1 or 1.")
    return jsonify(_move_by_direction("panels", panel_id, direction, "scene_id", panel["scene_id"]))


@app.get("/api/panels")
def list_panels():
    scene_id = request.args.get("scene_id")
    if not scene_id:
        abort(400, description="scene_id is required.")
    require_scene(scene_id)
    with connect(app.config["DATABASE"]) as db:
        rows = db.execute("SELECT * FROM panels WHERE scene_id = ? AND project_id = ? ORDER BY position", (scene_id, current_project_id())).fetchall()
    return jsonify([serialize_panel(row) for row in rows])


@app.post("/api/panels")
def create_panel_alias():
    body = json_body()
    scene_id = clean_text(body.get("scene_id"), "Scene", 40, required=True)
    return jsonify(_insert_panel(scene_id, body)), 201


def _ai_suggestion_row(suggestion_id: str) -> sqlite3.Row:
    with connect(app.config["DATABASE"]) as db:
        row = db.execute("SELECT * FROM ai_suggestions WHERE id = ? AND project_id = ?", (suggestion_id, current_project_id())).fetchone()
    if row is None:
        abort(404, description="Suggestion not found in this workspace.")
    return row


def _ai_context(world_id: str, scene_id: str | None) -> tuple[dict[str, Any], dict[str, Any] | None, list[dict[str, Any]]]:
    world = get_world_detail(world_id)
    with connect(app.config["DATABASE"]) as db:
        scene_row = db.execute("SELECT * FROM scenes WHERE id = ? AND world_id = ? AND project_id = ?", (scene_id, world_id, current_project_id())).fetchone() if scene_id else None
        chapter_scenes = [dict(item) for item in db.execute("SELECT id, title, content, word_count FROM scenes WHERE chapter_id = ? AND project_id = ? ORDER BY position", (scene_row["chapter_id"], current_project_id())).fetchall()] if scene_row else []
    return world, dict(scene_row) if scene_row else None, chapter_scenes


def _serialize_ai_suggestion(row: sqlite3.Row) -> dict[str, Any]:
    result = dict(row)
    options = parse_json(result.pop("options_json", "[]"), [])
    result["options"] = [{"index": index, "text": text} for index, text in enumerate(options)]
    return result


@app.post("/api/ai/suggestions")
def create_ai_suggestions():
    body = json_body()
    feature = clean_text(body.get("feature"), "Feature", 80, required=True)
    if feature not in AI_TOOLS:
        abort(400, description="Choose a supported Muse tool.")
    world_id = clean_text(body.get("world_id"), "World", 40, required=True)
    world, scene, chapter_scenes = _ai_context(world_id, body.get("scene_id") or world.get("last_scene_id"))
    selection = clean_text(body.get("selection"), "Selection", 5000)
    variant = body.get("variant", 0)
    if not isinstance(variant, int) or isinstance(variant, bool) or variant < 0 or variant > 99:
        abort(400, description="Variant must be a small non-negative number.")
    options = generate_suggestions(feature, world, scene, world["characters"], world["relationships"], selection, variant, 3, chapter_scenes)
    suggestion_id = new_id()
    excerpt = selection or ((scene or {}).get("content") or "")[:240]
    with connect(app.config["DATABASE"]) as db:
        db.execute("INSERT INTO ai_suggestions (id, user_id, project_id, world_id, scene_id, feature, source, original_excerpt, options_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", (suggestion_id, session.get("user_id"), current_project_id(), world_id, scene["id"] if scene else None, feature, "local", excerpt, json.dumps(options, ensure_ascii=False), now()))
    create_study_event_internal("ai", "request", {"feature": feature, "world_id": world_id, "scene_id": scene["id"] if scene else None, "source": "local"}, int(body.get("duration_ms", 0) or 0))
    return jsonify({"id": suggestion_id, "feature": feature, "source": "local", "source_label": "Offline Muse · ideas grounded in your saved world", "options": [{"index": index, "text": text} for index, text in enumerate(options)], "original_excerpt": excerpt}), 201


def create_study_event_internal(feature: str, action: str, payload: dict[str, Any], duration_ms: int = 0) -> str:
    if not isinstance(payload, dict) or len(json.dumps(payload, ensure_ascii=False)) > 4000:
        abort(400, description="Event payload must be a small JSON object.")
    if not isinstance(duration_ms, int) or isinstance(duration_ms, bool) or duration_ms < 0 or duration_ms > 86_400_000:
        abort(400, description="Duration must be a non-negative number of milliseconds.")
    event_id = new_id()
    with connect(app.config["DATABASE"]) as db:
        db.execute("INSERT INTO study_events (id, user_id, project_id, world_id, feature, action, payload_json, duration_ms, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", (event_id, session.get("user_id"), current_project_id(), payload.get("world_id"), feature, action, json.dumps(payload, ensure_ascii=False), duration_ms, now()))
    return event_id


@app.post("/api/ai/suggestions/<suggestion_id>/decision")
def decide_ai_suggestion(suggestion_id: str):
    row = _ai_suggestion_row(suggestion_id)
    if row["decision"] != "pending":
        abort(409, description="This suggestion has already been decided.")
    body = json_body()
    decision = clean_text(body.get("decision"), "Decision", 30, required=True)
    if decision not in {"accepted", "edited", "rejected"}:
        abort(400, description="Decision must be accepted, edited, or rejected.")
    chosen = clean_text(body.get("text"), "Chosen text", MAX_TEXT)
    if decision in {"accepted", "edited"} and not chosen:
        abort(400, description="Accepting a suggestion requires its text.")
    with connect(app.config["DATABASE"]) as db:
        db.execute("UPDATE ai_suggestions SET decision = ?, chosen_text = ?, decided_at = ? WHERE id = ? AND project_id = ?", (decision, chosen if decision != "rejected" else "", now(), suggestion_id, current_project_id()))
        updated = db.execute("SELECT * FROM ai_suggestions WHERE id = ? AND project_id = ?", (suggestion_id, current_project_id())).fetchone()
    create_study_event_internal("ai", decision, {"feature": row["feature"], "suggestion_id": suggestion_id, "world_id": row["world_id"], "scene_id": row["scene_id"]}, int(body.get("duration_ms", 0) or 0))
    return jsonify(_serialize_ai_suggestion(updated))


@app.post("/api/ai/suggestions/<suggestion_id>/regenerate")
def regenerate_ai_suggestion(suggestion_id: str):
    row = _ai_suggestion_row(suggestion_id)
    if row["decision"] != "pending":
        abort(409, description="A decided suggestion cannot be regenerated.")
    variant = int(row["regenerate_count"]) + 1
    world, scene, chapter_scenes = _ai_context(row["world_id"], row["scene_id"])
    options = generate_suggestions(row["feature"], world, scene, world["characters"], world["relationships"], row["original_excerpt"], variant, 3, chapter_scenes)
    with connect(app.config["DATABASE"]) as db:
        db.execute("UPDATE ai_suggestions SET options_json = ?, regenerate_count = ? WHERE id = ? AND project_id = ?", (json.dumps(options, ensure_ascii=False), variant, suggestion_id, current_project_id()))
        updated = db.execute("SELECT * FROM ai_suggestions WHERE id = ? AND project_id = ?", (suggestion_id, current_project_id())).fetchone()
    create_study_event_internal("ai", "regenerate", {"feature": row["feature"], "suggestion_id": suggestion_id, "world_id": row["world_id"]})
    return jsonify(_serialize_ai_suggestion(updated))


@app.get("/api/ai/suggestions")
def list_ai_suggestions():
    world_id = request.args.get("world_id")
    project_id = current_project_id()
    query = "SELECT * FROM ai_suggestions WHERE project_id = ?"
    params: list[Any] = [project_id]
    if world_id:
        query += " AND world_id = ?"
        params.append(world_id)
    query += " ORDER BY created_at DESC LIMIT 100"
    with connect(app.config["DATABASE"]) as db:
        rows = db.execute(query, params).fetchall()
    return jsonify([_serialize_ai_suggestion(row) for row in rows])


@app.post("/api/panels/<panel_id>/regenerate")
def regenerate_panel(panel_id: str):
    panel = scoped_row("panels", panel_id)
    body = json_body()
    variant = body.get("variant", int(panel["updated_at"].encode("utf-8").hex()[:8], 16) % 97 + 1)
    if not isinstance(variant, int) or isinstance(variant, bool):
        abort(400, description="Variant must be a number.")
    refs = parse_json(panel["character_refs_json"], [])
    characters = panel_characters(panel["world_id"], refs)
    with connect(app.config["DATABASE"]) as db:
        world = db.execute("SELECT * FROM worlds WHERE id = ? AND project_id = ?", (panel["world_id"], current_project_id())).fetchone()
        total = db.execute("SELECT COUNT(*) FROM panels WHERE scene_id = ? AND project_id = ?", (panel["scene_id"], current_project_id())).fetchone()[0]
    art_style = panel["art_style"] or (world["art_style"] if world else "") or "Watercolor storybook"
    prompt_result = generate_llm_suggestions({
        "tool": "Scene-to-panel breakdown",
        "context": build_context_summary(dict(world) if world else {}, None, characters, [], panel["action"] or panel["description"], panel["visual_prompt"] or panel["action"]),
        "selection": panel["visual_prompt"] or panel["action"] or panel["description"],
        "variant": variant,
        "count": 1,
    })
    prompt_options = [str(item) for item in prompt_result.get("options", []) if str(item).strip()]
    visual_prompt = (panel["visual_prompt"] or (prompt_options[0] if prompt_options else panel["description"]))[:2000]
    render_request = {
        "description": visual_prompt or panel["description"],
        "art_style": art_style,
        "mood": panel["mood"],
        "lighting": panel["lighting"],
        "camera": panel["camera"],
        "character_count": len(characters),
        "variant": variant,
        "webtoon": panel["layout"] == "Vertical Webtoon",
        "characters": characters,
        "setting": panel["setting"],
        "action": panel["action"],
        "dialogue": panel["dialogue"],
        "caption": panel["caption"],
        "panel_number": panel["position"] + 1,
        "total_panels": max(1, total),
    }
    render_request["generation_token"] = new_id()
    try:
        filename, data = save_panel_image(GENERATED_COMIC_DIR, panel["scene_id"], panel["position"] + 1, render_request)
        upload_id, url = publish_generated_image(data, f"panel-{panel_id}", GENERATED_COMIC_DIR, filename)
    except Exception as error:
        abort_for_image_error(error, "The panel illustration could not be rendered from the saved character references.")
    artwork_path = f"generated/comics/{filename}"
    with connect(app.config["DATABASE"]) as db:
        db.execute("UPDATE panels SET image_upload_id = ?, artwork_path = ?, visual_prompt = ?, updated_at = ? WHERE id = ? AND project_id = ?", (upload_id, artwork_path, visual_prompt, now(), panel_id, current_project_id()))
        update_world_timestamp(db, panel["world_id"], current_project_id())
        row = db.execute("SELECT * FROM panels WHERE id = ? AND project_id = ?", (panel_id, current_project_id())).fetchone()
    create_study_event_internal("comic", "regenerate_panel", {"panel_id": panel_id, "world_id": panel["world_id"], "scene_id": panel["scene_id"]})
    result = serialize_panel(row)
    result["url"] = url
    result["local_path"] = artwork_path
    result["image_path"] = artwork_path
    result["source"] = effective_generation_mode()
    return jsonify(result)


@app.post("/api/scenes/<scene_id>/panels/generate")
def generate_scene_panels(scene_id: str):
    scene = require_scene(scene_id)
    body = json_body()
    count = body.get("count", 4)
    if not isinstance(count, int) or isinstance(count, bool) or count < 1 or count > 12:
        abort(400, description="Panel count must be between 1 and 12.")
    layout = clean_text(body.get("layout", "Grid"), "Layout", 40) or "Grid"
    if layout not in {"Grid", "Vertical Webtoon"}:
        abort(400, description="Layout must be Grid or Vertical Webtoon.")
    scene_detail = dict(scene)
    world = get_world_detail(scene["world_id"])
    characters = world.get("characters", [])
    art_style = world.get("art_style") or "Watercolor storybook"

    # Build every brief and illustration before touching panels. If a render
    # fails, no partial or unillustrated panels are silently left behind.
    breakdowns = [panel_breakdown(scene_detail, world, characters, index, count) for index in range(count)]
    prepared: list[tuple[dict[str, Any], str, bytes]] = []
    for index, brief in enumerate(breakdowns):
        referenced = panel_characters(scene["world_id"], brief["character_refs"])
        render_request = {
            "description": brief["visual_prompt"] or brief["description"],
            "art_style": art_style,
            "mood": brief["mood"],
            "lighting": brief["lighting"],
            "camera": brief["camera"],
            "character_count": len(referenced),
            "variant": index,
            "webtoon": layout == "Vertical Webtoon",
            "characters": referenced,
            "setting": brief["setting"],
            "action": brief["action"],
            "dialogue": brief["dialogue"],
            "caption": brief["caption"],
            "panel_number": index + 1,
            "total_panels": count,
            "generation_token": new_id(),
        }
        try:
            filename, data = save_panel_image(GENERATED_COMIC_DIR, scene_id, index + 1, render_request)
        except Exception as error:
            abort_for_image_error(error, f"Panel {index + 1} could not be illustrated from the saved scene and cast.")
        prepared.append((brief, filename, data))

    local_paths: dict[str, str] = {}
    for brief, filename, data in prepared:
        upload_id, _ = publish_generated_image(data, "panel", GENERATED_COMIC_DIR, filename)
        artwork_path = f"generated/comics/{filename}"
        panel = _insert_panel(scene_id, {
            **brief,
            "layout": layout,
            "aspect_ratio": "Webtoon" if layout == "Vertical Webtoon" else "16:9",
            "artwork_path": artwork_path,
        })
        local_paths[panel["id"]] = artwork_path
        with connect(app.config["DATABASE"]) as db:
            db.execute("UPDATE panels SET image_upload_id = ?, artwork_path = ? WHERE id = ? AND project_id = ?", (upload_id, artwork_path, panel["id"], current_project_id()))
    with connect(app.config["DATABASE"]) as db:
        rows = db.execute("SELECT * FROM panels WHERE scene_id = ? AND project_id = ? ORDER BY position", (scene_id, current_project_id())).fetchall()
    create_study_event_internal("comic", "generate_panels", {"scene_id": scene_id, "world_id": scene["world_id"], "count": count})
    panels = [serialize_panel(row) for row in rows]
    for panel in panels:
        panel["local_path"] = local_paths.get(panel["id"], "")
        panel["source"] = effective_generation_mode()
    return jsonify(panels), 201


def export_author_name(settings: dict[str, Any]) -> str:
    user = current_user()
    return str(settings.get("author_name") or (user["display_name"] if user else ""))


@app.get("/api/worlds/<world_id>/export/story")
def export_story(world_id: str):
    world = get_world_detail(world_id)
    with connect(app.config["DATABASE"]) as db:
        settings_row = db.execute("SELECT settings_json FROM projects WHERE id = ?", (current_project_id(),)).fetchone()
    export_settings = parse_json(settings_row["settings_json"], {})
    author = export_author_name(export_settings)
    lines = [f"# {world['title']}", f"**{world['genre']}**", ""]
    if author:
        lines.extend([f"*{author}*", ""])
    lines.extend([world["description"], ""])
    if world["first_spark"]:
        lines.extend(["## First spark", world["first_spark"], ""])
    for chapter in world["chapters"]:
        lines.extend([f"## {chapter['title']}", ""])
        for scene in chapter["scenes"]:
            lines.extend([f"### {scene['title']}", "", scene["content"], ""])
    text = "\n".join(lines)
    format_type = request.args.get("format", "markdown").lower()
    if format_type == "txt":
        response = make_response(re.sub(r"[*#]", "", text))
        response.headers["Content-Type"] = "text/plain; charset=utf-8"
        response.headers["Content-Disposition"] = f"attachment; filename=\"{secure_filename(world['title']) or 'talechemy-story'}.txt\""
        return response
    if format_type == "pdf":
        try:
            from reportlab.lib.pagesizes import A4, LETTER
            from reportlab.lib.styles import getSampleStyleSheet
            from reportlab.platypus import PageBreak, Paragraph, SimpleDocTemplate, Spacer
            from reportlab.lib.units import inch
            from xml.sax.saxutils import escape
        except ImportError:
            abort(501, description="PDF export dependency is unavailable. Install the requirements to enable PDF export.")
        from io import BytesIO
        buffer = BytesIO()
        page_size = LETTER if export_settings.get("page_size") == "Letter" else A4
        document = SimpleDocTemplate(buffer, pagesize=page_size, rightMargin=0.8 * inch, leftMargin=0.8 * inch, topMargin=0.8 * inch, bottomMargin=0.8 * inch, title=world["title"], author=author)
        styles = getSampleStyleSheet()
        story = []
        include_cover = request.args.get("cover", "1") != "0" and export_settings.get("cover_page", True)
        if include_cover:
            story.extend([Spacer(1, 1.8 * inch), Paragraph(escape(world["title"]), styles["Title"]), Paragraph(escape(world["genre"]), styles["Normal"])])
            if author:
                story.append(Paragraph(escape(author), styles["Normal"]))
            if world["description"]:
                story.append(Paragraph(escape(world["description"]), styles["BodyText"]))
            story.append(PageBreak())
        else:
            story.extend([Paragraph(escape(world["title"]), styles["Title"]), Paragraph(escape(world["genre"]), styles["Normal"])])
            if author:
                story.append(Paragraph(escape(author), styles["Normal"]))
            if world["description"]:
                story.extend([Paragraph(escape(world["description"]), styles["BodyText"]), Spacer(1, 16)])
        for chapter in world["chapters"]:
            story.append(Paragraph(escape(chapter["title"]), styles["Heading1"]))
            for scene in chapter["scenes"]:
                story.append(Paragraph(escape(scene["title"]), styles["Heading2"]))
                for paragraph in scene["content"].splitlines():
                    if paragraph.strip():
                        story.append(Paragraph(escape(paragraph), styles["BodyText"]))
                        story.append(Spacer(1, 6))
        if export_settings.get("include_characters") and world["characters"]:
            story.append(Paragraph("Character notes", styles["Heading1"]))
            for character in world["characters"]:
                details = [character["role"], character["appearance"], character["personality"], character["motivation"]]
                story.append(Paragraph(escape(character["name"]), styles["Heading2"]))
                for detail in details:
                    if detail:
                        story.append(Paragraph(escape(detail), styles["BodyText"]))
        document.build(story)
        buffer.seek(0)
        return send_file(buffer, as_attachment=True, download_name=f"{secure_filename(world['title']) or 'talechemy-story'}.pdf", mimetype="application/pdf")
    response = make_response(text)
    response.headers["Content-Type"] = "text/markdown; charset=utf-8"
    response.headers["Content-Disposition"] = f"attachment; filename=\"{secure_filename(world['title']) or 'talechemy-story'}.md\""
    return response


@app.get("/api/worlds/<world_id>/export/comic.pdf")
def export_comic_pdf(world_id: str):
    world = get_world_detail(world_id)
    project_id = current_project_id()
    with connect(app.config["DATABASE"]) as db:
        rows = db.execute("SELECT p.*, s.title AS scene_title FROM panels p JOIN scenes s ON s.id = p.scene_id AND s.project_id = p.project_id WHERE p.world_id = ? AND p.project_id = ? ORDER BY s.updated_at, p.position", (world_id, project_id)).fetchall()
    try:
        from reportlab.lib.pagesizes import A4, LETTER
        from reportlab.lib.styles import getSampleStyleSheet
        from reportlab.platypus import Image as PdfImage, Paragraph, SimpleDocTemplate, Spacer
        from reportlab.lib.units import inch
        from xml.sax.saxutils import escape
    except ImportError:
        abort(501, description="PDF export dependency is unavailable. Install the requirements to enable PDF export.")
    from io import BytesIO
    buffer = BytesIO()
    with connect(app.config["DATABASE"]) as db:
        settings_row = db.execute("SELECT settings_json FROM projects WHERE id = ?", (project_id,)).fetchone()
    export_settings = parse_json(settings_row["settings_json"], {})
    author = export_author_name(export_settings)
    page_size = LETTER if export_settings.get("page_size") == "Letter" else A4
    document = SimpleDocTemplate(buffer, pagesize=page_size, rightMargin=0.7 * inch, leftMargin=0.7 * inch, topMargin=0.7 * inch, bottomMargin=0.7 * inch, title=f"{world['title']} — Comic Folio", author=author)
    styles = getSampleStyleSheet()
    story = [Paragraph(f"{escape(world['title'])} — Comic Folio", styles["Title"])]
    if author:
        story.append(Paragraph(escape(author), styles["Normal"]))
    story.append(Spacer(1, 12))
    for panel in rows:
        story.append(Paragraph(f"{escape(panel['scene_title'])} · Panel {panel['position'] + 1}", styles["Heading2"]))
        if panel["image_upload_id"]:
            with connect(app.config["DATABASE"]) as db:
                image_row = db.execute("SELECT stored_name, content_type, data FROM uploads WHERE id = ? AND project_id = ?", (panel["image_upload_id"], project_id)).fetchone()
            image_bytes = upload_data(image_row, project_id) if image_row else None
            if image_bytes:
                story.append(PdfImage(io.BytesIO(image_bytes), width=6.2 * inch, height=3.6 * inch, kind="proportional"))
        story.append(Paragraph(escape(panel["description"] or "Illustration not added yet."), styles["BodyText"]))
        details = []
        if panel["setting"]:
            details.append(f"Setting: {panel['setting']}")
        if panel["action"]:
            details.append(f"Action: {panel['action']}")
        if panel["camera"]:
            details.append(f"Camera: {panel['camera']}")
        if details:
            story.append(Paragraph(escape(" · ".join(details)), styles["BodyText"]))
        if panel["dialogue"]:
            story.append(Paragraph(f"Dialogue: {escape(panel['dialogue'])}", styles["BodyText"]))
        if panel["caption"]:
            story.append(Paragraph(f"Caption: {escape(panel['caption'])}", styles["BodyText"]))
        story.append(Spacer(1, 12))
    document.build(story)
    buffer.seek(0)
    return send_file(buffer, as_attachment=True, download_name=f"{secure_filename(world['title']) or 'talechemy'}-comic.pdf", mimetype="application/pdf")


@app.delete("/api/workspace")
def delete_workspace_data():
    project_id = current_project_id()
    with connect(app.config["DATABASE"]) as db:
        db.execute("DELETE FROM projects WHERE id = ?", (project_id,))
    upload_root = Path(app.config["UPLOAD_FOLDER"]).resolve()
    project_uploads = (upload_root / project_id).resolve()
    if project_uploads.is_relative_to(upload_root):
        shutil.rmtree(project_uploads, ignore_errors=True)
    session.pop("project_id", None)
    return jsonify({"deleted": True})


@app.post("/api/chapters")
def create_chapter_alias():
    body = json_body()
    world_id = clean_text(body.get("world_id"), "World", 40, required=True)
    return create_chapter(world_id)


@app.post("/api/scenes")
def create_scene_alias():
    body = json_body()
    chapter_id = clean_text(body.get("chapter_id"), "Chapter", 40, required=True)
    return create_scene(chapter_id)


@app.post("/api/characters")
def create_character_alias():
    body = json_body()
    world_id = clean_text(body.get("world_id"), "World", 40, required=True)
    return world_characters(world_id)


@app.post("/api/relationships")
def create_relationship_alias():
    body = json_body()
    world_id = clean_text(body.get("world_id"), "World", 40, required=True)
    return world_relationships(world_id)


@app.errorhandler(413)
def request_too_large(error):
    if request.path.startswith("/api/"):
        return jsonify({"error": "The upload is too large. Images must be 5 MB or smaller."}), 413
    return "The upload is too large.", 413


if __name__ == "__main__":
    app.run(host=os.environ.get("HOST", "0.0.0.0"), port=int(os.environ.get("PORT", "5000")), debug=os.environ.get("FLASK_DEBUG", "0") == "1")
