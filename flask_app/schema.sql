PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    display_name TEXT NOT NULL CHECK (length(display_name) BETWEEN 1 AND 80),
    email TEXT NOT NULL COLLATE NOCASE UNIQUE CHECK (length(email) BETWEEN 1 AND 160),
    password_hash TEXT NOT NULL,
    author_role TEXT NOT NULL DEFAULT 'Author',
    bio TEXT NOT NULL DEFAULT '',
    avatar_path TEXT NOT NULL DEFAULT '',
    default_theme TEXT NOT NULL DEFAULT 'light' CHECK (default_theme IN ('light', 'dark')),
    last_login_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS login_events (
    id TEXT PRIMARY KEY,
    user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    identity TEXT NOT NULL DEFAULT '',
    method TEXT NOT NULL DEFAULT 'password' CHECK (method IN ('password', 'register', 'demo')),
    success INTEGER NOT NULL DEFAULT 1 CHECK (success IN (0, 1)),
    ip_address TEXT NOT NULL DEFAULT '',
    user_agent TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS auth_sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
    data_json TEXT NOT NULL DEFAULT '{}',
    permanent INTEGER NOT NULL DEFAULT 0 CHECK (permanent IN (0, 1)),
    ip_address TEXT NOT NULL DEFAULT '',
    user_agent TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    expires_at TEXT
);

CREATE TABLE IF NOT EXISTS user_avatars (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    content_type TEXT NOT NULL DEFAULT 'image/png',
    data BLOB NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS app_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    is_default INTEGER NOT NULL DEFAULT 0,
    name TEXT NOT NULL DEFAULT 'My Talechemy workspace',
    settings_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS uploads (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    stored_name TEXT NOT NULL,
    original_name TEXT NOT NULL,
    content_type TEXT NOT NULL,
    byte_size INTEGER NOT NULL CHECK (byte_size BETWEEN 1 AND 5242880),
    data BLOB,
    created_at TEXT NOT NULL,
    UNIQUE (id, project_id)
);

CREATE TABLE IF NOT EXISTS worlds (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
    genre TEXT NOT NULL DEFAULT 'Fantasy',
    writing_style TEXT NOT NULL DEFAULT '',
    art_style TEXT NOT NULL DEFAULT 'Watercolor storybook',
    description TEXT NOT NULL DEFAULT '',
    first_spark TEXT NOT NULL DEFAULT '',
    story_seed TEXT NOT NULL DEFAULT '',
    character_seed TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'Draft' CHECK (status IN ('Draft', 'Completed', 'Archived')),
    cover_upload_id TEXT,
    last_scene_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (id, project_id),
    FOREIGN KEY (cover_upload_id, project_id) REFERENCES uploads(id, project_id)
);

CREATE TABLE IF NOT EXISTS chapters (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    world_id TEXT NOT NULL,
    title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
    position INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (id, project_id, world_id),
    UNIQUE (world_id, position),
    FOREIGN KEY (world_id, project_id) REFERENCES worlds(id, project_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS scenes (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    world_id TEXT NOT NULL,
    chapter_id TEXT NOT NULL,
    title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 160),
    content TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    position INTEGER NOT NULL DEFAULT 0,
    word_count INTEGER NOT NULL DEFAULT 0,
    character_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (id, project_id, world_id),
    UNIQUE (chapter_id, position),
    FOREIGN KEY (world_id, project_id) REFERENCES worlds(id, project_id) ON DELETE CASCADE,
    FOREIGN KEY (chapter_id, project_id, world_id) REFERENCES chapters(id, project_id, world_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS scene_versions (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    world_id TEXT NOT NULL,
    scene_id TEXT NOT NULL,
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (scene_id, project_id, world_id) REFERENCES scenes(id, project_id, world_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS characters (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    world_id TEXT NOT NULL,
    name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
    role TEXT NOT NULL DEFAULT '',
    age INTEGER CHECK (age IS NULL OR age BETWEEN 0 AND 130),
    appearance TEXT NOT NULL DEFAULT '',
    personality TEXT NOT NULL DEFAULT '',
    background TEXT NOT NULL DEFAULT '',
    motivation TEXT NOT NULL DEFAULT '',
    strengths TEXT NOT NULL DEFAULT '',
    weaknesses TEXT NOT NULL DEFAULT '',
    goals TEXT NOT NULL DEFAULT '',
    secrets TEXT NOT NULL DEFAULT '',
    visual_json TEXT NOT NULL DEFAULT '{}',
    portrait_upload_id TEXT,
    portrait_path TEXT NOT NULL DEFAULT '',
    reference_locked INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (id, project_id, world_id),
    FOREIGN KEY (world_id, project_id) REFERENCES worlds(id, project_id) ON DELETE CASCADE,
    FOREIGN KEY (portrait_upload_id, project_id) REFERENCES uploads(id, project_id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS relationships (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    world_id TEXT NOT NULL,
    from_character_id TEXT NOT NULL,
    to_character_id TEXT NOT NULL,
    relationship_type TEXT NOT NULL DEFAULT 'Friend',
    notes TEXT NOT NULL DEFAULT '',
    progression_json TEXT NOT NULL DEFAULT '[]',
    direction TEXT NOT NULL DEFAULT 'forward',
    strength INTEGER NOT NULL DEFAULT 3,
    color TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    CHECK (from_character_id <> to_character_id),
    UNIQUE (from_character_id, to_character_id),
    FOREIGN KEY (world_id, project_id) REFERENCES worlds(id, project_id) ON DELETE CASCADE,
    FOREIGN KEY (from_character_id, project_id, world_id) REFERENCES characters(id, project_id, world_id) ON DELETE CASCADE,
    FOREIGN KEY (to_character_id, project_id, world_id) REFERENCES characters(id, project_id, world_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS panels (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    world_id TEXT NOT NULL,
    scene_id TEXT NOT NULL,
    position INTEGER NOT NULL DEFAULT 0,
    description TEXT NOT NULL DEFAULT '',
    visual_prompt TEXT NOT NULL DEFAULT '',
    dialogue TEXT NOT NULL DEFAULT '',
    caption TEXT NOT NULL DEFAULT '',
    art_style TEXT NOT NULL DEFAULT '',
    mood TEXT NOT NULL DEFAULT '',
    lighting TEXT NOT NULL DEFAULT '',
    camera TEXT NOT NULL DEFAULT '',
    setting TEXT NOT NULL DEFAULT '',
    action TEXT NOT NULL DEFAULT '',
    character_refs_json TEXT NOT NULL DEFAULT '[]',
    layout TEXT NOT NULL DEFAULT 'Grid' CHECK (layout IN ('Grid', 'Vertical Webtoon')),
    aspect_ratio TEXT NOT NULL DEFAULT '16:9',
    caption_position TEXT NOT NULL DEFAULT 'bottom',
    bubble_position TEXT NOT NULL DEFAULT 'right',
    artwork_path TEXT NOT NULL DEFAULT '',
    image_upload_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (scene_id, position),
    FOREIGN KEY (scene_id, project_id, world_id) REFERENCES scenes(id, project_id, world_id) ON DELETE CASCADE,
    FOREIGN KEY (image_upload_id, project_id) REFERENCES uploads(id, project_id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS ai_suggestions (
    id TEXT PRIMARY KEY,
    user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    world_id TEXT NOT NULL,
    scene_id TEXT,
    feature TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'local',
    original_excerpt TEXT NOT NULL DEFAULT '',
    options_json TEXT NOT NULL DEFAULT '[]',
    decision TEXT NOT NULL DEFAULT 'pending' CHECK (decision IN ('pending', 'accepted', 'edited', 'rejected')),
    chosen_text TEXT NOT NULL DEFAULT '',
    regenerate_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    decided_at TEXT,
    FOREIGN KEY (world_id, project_id) REFERENCES worlds(id, project_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS study_events (
    id TEXT PRIMARY KEY,
    user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    world_id TEXT,
    feature TEXT NOT NULL,
    action TEXT NOT NULL,
    payload_json TEXT NOT NULL DEFAULT '{}',
    duration_ms INTEGER NOT NULL DEFAULT 0 CHECK (duration_ms >= 0),
    created_at TEXT NOT NULL,
    FOREIGN KEY (world_id, project_id) REFERENCES worlds(id, project_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS study_ratings (
    id TEXT PRIMARY KEY,
    user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    satisfaction INTEGER NOT NULL CHECK (satisfaction BETWEEN 1 AND 5),
    creative_control INTEGER NOT NULL CHECK (creative_control BETWEEN 1 AND 5),
    ai_helpfulness INTEGER NOT NULL CHECK (ai_helpfulness BETWEEN 1 AND 5),
    feedback TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_worlds_project_updated ON worlds(project_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_chapters_world_position ON chapters(world_id, position);
CREATE INDEX IF NOT EXISTS idx_scenes_world_chapter_position ON scenes(world_id, chapter_id, position);
CREATE INDEX IF NOT EXISTS idx_characters_world_name ON characters(world_id, name COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS idx_relationships_world ON relationships(world_id);
CREATE INDEX IF NOT EXISTS idx_panels_scene_position ON panels(scene_id, position);
CREATE INDEX IF NOT EXISTS idx_study_events_project_created ON study_events(project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_login_events_user_created ON login_events(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_login_events_created ON login_events(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_user ON auth_sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_expires ON auth_sessions(expires_at);
