# Talechemy

Talechemy is a calm, project-based story and comic creation workspace. Create worlds, develop characters and relationships, write manuscript scenes, generate comic panel breakdowns, and review writing activity.

**Live deployment:** Render

The deployed app is a single Flask web service. Flask serves the Talechemy interface, authentication pages, workspace API, uploads, exports, and image generation.

An additional Next.js interface is included in this repository, but the Render deployment uses the Flask application described below.

## Features

- **World studio:** Create, duplicate, archive, complete, rename, and delete worlds.
- **Characters:** Build character profiles with personality details and layered visual references.
- **Manuscript:** Organize chapters and scenes with autosave and version history.
- **Comic studio:** Create panel sequences, edit shot details, reorder frames, add cast references, and generate or upload artwork.
- **The Muse:** Request deterministic local writing suggestions for brainstorming, plotting, dialogue, rewrites, summaries, and character or relationship development.
- **Insights:** Review word counts, writing activity, and story/comic export options.
- **Export:** Download stories as Markdown, text, or PDF, and export a story plus comic panels as PDF.
- **Author profiles:** Register or sign in, switch authors, change profile details and theme, upload an avatar, and keep project data associated with the signed-in account.

## App architecture

| Part | Technology | Purpose |
| --- | --- | --- |
| Frontend | Server-rendered Flask templates, HTML, CSS, and JavaScript | Live Render interface and interaction |
| Optional frontend | Next.js 16, React 19, TypeScript, Tailwind CSS | Separate API-client interface |
| Backend | Python 3, Flask | Authentication, REST API, and file serving |
| Data | SQLite locally, Turso (libSQL) in production | Worlds, chapters, scenes, characters, panels, images, study events, and author profiles |
| Image output | Pillow | Offline PNG portrait and comic panel drafts |
| PDF export | ReportLab | Story and comic PDF exports |
| Deployment | Render Web Service | Full Flask app hosting |

On Render, the app and API share the same origin. Open `/login` to sign in and `/api/health` to verify the service.

The optional Next.js API client sends same-origin requests under `/api`. Locally, `next.config.mjs` rewrites those requests to `http://127.0.0.1:5000`.

## Live deployment

- **Platform:** Render
- **Repository:** https://github.com/Harshitha-1407/talechemy-comic-generator
- **App:** `https://<your-render-service>.onrender.com`
- **Health check:** `https://<your-render-service>.onrender.com/api/health`
- **Sign-in:** `https://<your-render-service>.onrender.com/login`

The included `render.yaml` deploys the Flask app as a Python web service with these settings:

- Build command: `pip install -r requirements.txt`
- Start command: `gunicorn --chdir flask_app server:app --bind 0.0.0.0:$PORT`
- Health check: `/api/health` (reports `"storage": "turso"` or `"sqlite"`)
- Flask environment: production
- Default image provider: local mock generation

Because the Render free instance has an ephemeral filesystem, production data is stored in a free Turso database. Set `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` in the Render dashboard; without them the service falls back to local SQLite and loses data on restart. See [Environment and storage](#environment-and-storage) for setup.

## Run locally

### 1. Start the Flask API

Use Python 3.10 or newer.

```bash
python -m venv .venv
```

Activate the environment:

```bash
# Windows
.venv\Scripts\activate

# macOS/Linux
source .venv/bin/activate
```

Install and start the backend:

```bash
python -m pip install -r requirements.txt
python flask_app/server.py
```

The API is available at `http://127.0.0.1:5000`; the health check is `http://127.0.0.1:5000/api/health`.

### 2. Start the Next.js interface

In a second terminal:

```bash
pnpm install
pnpm dev
```

Open `http://localhost:3000`. If no author session is active, the interface redirects to `/login`, which is proxied to the Flask sign-in page.

The Next.js development server forwards `/api`, `/uploads`, `/assets`, `/static`, and the Flask auth pages to the local Flask server through `next.config.mjs`. Set `TALECHEMY_BACKEND_URL` to point at a different backend (defaults to `http://127.0.0.1:5000`).

Optional demo data:

```bash
pnpm seed
# or: python flask_app/seed.py
```

## Author sign-in

The workspace is gated by an author profile. Sign-in and profile routes include:

- `/login`
- `/api/auth/status`
- `/api/auth/logins`
- `/register`
- `/profiles`
- `/demo`
- `/logout`
- `/profile`
- `/avatar`

Passwords are stored as salted Werkzeug password hashes. Sessions are stored server-side in the `auth_sessions` table, and the browser cookie only carries a signed, random session id. This keeps authors signed in when the Flask process restarts.

Every sign-in attempt is saved to the `login_events` table, including failed password attempts, with the identity used, method (`register`, `password`, or `demo`), success flag, IP address, user agent, and timestamp. Successful sign-ins also update `users.last_login_at`. Signed-in authors can read their 50 most recent attempts from `GET /api/auth/logins`.

## Image generation

Image generation is offline by default. The mock provider creates deterministic PNG portraits and comic panels from saved character looks and scene/panel details.

Cloudflare Workers AI can optionally provide Flux images. Configure it only on the Flask backend:

```bash
IMAGE_PROVIDER=cloudflare
CLOUDFLARE_ACCOUNT_ID=your-account-id
CLOUDFLARE_API_TOKEN=your-api-token
CLOUDFLARE_FLUX_MODEL=@cf/black-forest-labs/flux-1-schnell
CLOUDFLARE_FLUX_STEPS=4
CLOUDFLARE_FALLBACK_TO_MOCK=1
```

Use `IMAGE_PROVIDER=mock` for fully local generation. Never expose provider credentials in Next.js environment variables or browser code.

Uploaded images are limited to PNG, JPEG, or WebP and 5 MB per file.

## Environment and storage

Useful Flask settings:

```bash
FLASK_SECRET_KEY=<stable-private-secret>
TALECHEMY_DATABASE=/path/to/talechemy.sqlite3
TURSO_DATABASE_URL=libsql://your-database.turso.io
TURSO_AUTH_TOKEN=<turso-database-token>
FLASK_ENV=production
FLASK_DEBUG=0
IMAGE_PROVIDER=mock
```

### Local development

Without `TURSO_DATABASE_URL`, Talechemy uses a local SQLite database at `flask_app/instance/talechemy.sqlite3` (or `TALECHEMY_DATABASE`). Uploaded images, generated panels, and avatars are written to the database and cached under `flask_app/instance/uploads/` for backwards compatibility. The session secret is stored in `flask_app/instance/.session-secret` unless `FLASK_SECRET_KEY` is set.

### Production (Turso)

Render's free filesystem is ephemeral, so the deployed service stores everything in a free [Turso](https://turso.tech) libSQL database: workspace rows, accounts, server-side sessions, login history, uploaded/generated images, and avatars. The filesystem is only used as an optional cache and as a fallback for images saved before the database migration. No paid persistent disk or Postgres instance is required.

1. Install the Turso CLI and sign in.
2. Create a database and copy its URL and a token:

   ```bash
   turso db create talechemy
   turso db show talechemy --url
   turso db tokens create talechemy
   ```

3. In the Render dashboard, set `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` on the web service. `render.yaml` declares both with `sync: false`, so Render prompts for them instead of storing values in the repository.
4. Keep `FLASK_SECRET_KEY` stable across deploys. Changing it invalidates every signed session cookie and signs authors out.
5. Redeploy. `GET /api/health` should report `"storage": "turso"`.

The app creates and migrates the remote schema on startup. The schema version is tracked in `app_meta`, so warm starts skip the full migration pass.

### Copy local data into Turso

`flask_app/sync_to_turso.py` copies an existing local workspace (including image files that predate database storage) into Turso. Run it once from the repository root with the Turso variables set:

```bash
# Windows PowerShell
$env:TURSO_DATABASE_URL = "libsql://your-database.turso.io"
$env:TURSO_AUTH_TOKEN = "<turso-database-token>"
python flask_app/sync_to_turso.py
```

```bash
# macOS/Linux
TURSO_DATABASE_URL="libsql://your-database.turso.io" \
TURSO_AUTH_TOKEN="<turso-database-token>" \
python flask_app/sync_to_turso.py
```

The script copies tables in foreign-key order, reads missing image bytes from `flask_app/instance/uploads/`, migrates legacy file-based avatars, and upserts rows by primary key. It is safe to run more than once. Set `TALECHEMY_DATABASE` to sync a different local SQLite file.

### Storage limits

Turso's free tier is sufficient for this app: roughly 3–5 GB of storage, 500 million rows read per month, and 10 million rows written per month, with no credit card. Images are sent base64-encoded over HTTPS, so uploads are limited to the existing 5 MB per-image cap.

## Project scripts

| Command | Purpose |
| --- | --- |
| `pnpm dev` | Start the Next.js development server |
| `pnpm build` | Create a production Next.js build |
| `pnpm start` | Start the built Next.js app |
| `pnpm server` | Start the Flask server |
| `pnpm seed` | Add optional demo data |
| `python flask_app/sync_to_turso.py` | Copy local SQLite data and image files into Turso |

## Validation

Run the frontend and backend checks from the repository root:

```bash
node --check flask_app/static/app.js
node --check flask_app/static/login.js
python -m unittest discover -s flask_app -p 'test_*.py' -v
python -m compileall -q services flask_app
pnpm exec tsc --noEmit
pnpm build
```
