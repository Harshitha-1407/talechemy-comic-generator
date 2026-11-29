# Talechemy

A human-led story and comic workspace built with Python, Flask, SQLite, and plain HTML/CSS/JS. The Flask UI at `http://localhost:5000` is the primary experience for the local generation tools. The Next.js app is left unchanged and remains an optional API client.

## What works now

1. **Foundation:** Flask routes, additive SQLite migrations, signed workspace sessions, project-scoped queries, validated uploads, and export endpoints.
2. **Creative workspace:** World CRUD, character dossiers, relationship map, manuscript autosave/history, and scene-linked comic panels.
3. **Review and study:** Content-derived insights, story/comic PDF exports, preferences, writing activity, ratings, and CSV study export.
4. **Image generation:** Offline deterministic PNG drafts by default, with optional backend-only Cloudflare Workers AI Flux portraits and comic panels. Provider keys never reach the browser.

## Local run (Flask UI)

Requires Python 3.10+ (tested on 3.10.11).

```bash
python -m venv .venv
source .venv/bin/activate        # Windows: .venv\Scripts\activate
python -m pip install -r requirements.txt
python flask_app/server.py
```

Open `http://localhost:5000`. Check health at `http://localhost:5000/api/health`.

Optional demo data:

```bash
python flask_app/seed.py
```

SQLite data, the signed session key, and uploaded images live under `flask_app/instance/` and are excluded from Git. Generated drafts are written as real files to:

- `flask_app/static/images/characters/` — generated and canvas-drawn portraits
- `generated/comics/` — generated panel drafts

Both folders include a `.gitkeep`; the generated PNGs themselves are ignored.

To use the official brand mark, place your PNG at `flask_app/static/images/talechemy-logo.png`. When present it replaces the inline sidebar/login mark and favicon with a crisp, contained image; until then the built-in Pastel Zen mark stays visible. The asset is not committed here.

To use another database path, set `TALECHEMY_DATABASE`. Set `FLASK_SECRET_KEY` to a stable, private value when hosting beyond local development.

## Deploy to Render

The Flask app is the service to deploy; the Next.js project stays unchanged. The included `render.yaml` is a Render Blueprint pinned to the `main` branch, so deploy from `main` (or change `branch:` in the Blueprint to the branch you want).

### Option A: Blueprint (recommended)

1. Push this repo to GitHub.
2. In Render, choose **New → Blueprint** and connect the repository.
3. Select the `main` branch and apply the Blueprint. Render will create a Python web service with the correct build/start commands and health check.
4. Add Cloudflare credentials in the Render dashboard as environment variables if you want live images; do not put them in Git.

### Option B: Manual web service

Use **New → Web Service → Python**:

- **Branch:** `main`
- **Root Directory:** repo root
- **Build Command:** `pip install -r requirements.txt`
- **Start Command:** `gunicorn --chdir flask_app server:app --bind 0.0.0.0:$PORT`
- **Health Check Path:** `/api/health`

Set these environment variables in Render (not in `.env`):

```bash
FLASK_ENV=production
FLASK_DEBUG=0
FLASK_SECRET_KEY=<generated-secret>
IMAGE_PROVIDER=mock
```

For Cloudflare generation, change `IMAGE_PROVIDER` to `cloudflare` and add `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_FLUX_MODEL`, `CLOUDFLARE_FLUX_STEPS`, and `CLOUDFLARE_FALLBACK_TO_MOCK` in the Render dashboard. `.env` files are not used on Render.

After deploy, check:

```text
https://<your-render-url>/api/health
https://<your-render-url>/login
https://<your-render-url>/api/generation/modes
```

Render's free plan has an ephemeral filesystem, so SQLite data, uploads, and generated PNGs reset on redeploy/restart. Set `TALECHEMY_DATABASE=/data/talechemy.sqlite3` with a paid persistent disk if you need database persistence; uploaded/generated image folders still need env overrides before they can live on that disk.

## Offline services

Two swappable service layers own generation:

- `services/llm_service.py` — provider interface, deterministic mock, and explicit real-provider stub.
- `services/image_service.py` — provider interface, deterministic Pillow renderers, and local file helpers.

`flask_app/ai.py` and `flask_app/illustration.py` are thin compatibility wrappers, so existing routes and tests keep working while the service implementation can change.

### Character Studio

- Edit layered look controls: hairstyle, length, color, eye shape/color, skin tone, facial detail, expression, outfit, accessories, art style, mood, lighting, and camera.
- **Generate local portrait** renders a PNG from the current layers and saves it as a project-scoped reference.
- **Draw on canvas** opens an HTML5 painting canvas with brush, eraser, color palette, size, undo, clear, and save. The saved drawing is a real PNG and an upload row.
- **Lock reference** fixes the current look and portrait for this project. Unlock before changing the look or regenerating.

### Comic Studio

- Build a scene-to-panel breakdown with an adjustable 1–12 panel count.
- Add, edit, delete, drag-reorder, and switch between Grid and Vertical Webtoon layouts.
- Each panel stores a `visual_prompt`, setting, action, dialogue/caption overlays, art direction, and cast references.
- Regenerate one panel at a time with a shimmer state; other panels stay untouched.
- Every illustration is saved as a real PNG draft rendered from saved notes and character looks by the active provider.

### Cloudflare Workers AI images

Copy `.env.example` to `.env` (Git ignores `.env`) and set backend-only values:

```bash
IMAGE_PROVIDER=cloudflare
CLOUDFLARE_ACCOUNT_ID=your-account-id
CLOUDFLARE_API_TOKEN=your-api-token
CLOUDFLARE_FLUX_MODEL=@cf/black-forest-labs/flux-1-schnell
CLOUDFLARE_FLUX_STEPS=4
CLOUDFLARE_FALLBACK_TO_MOCK=1
```

Restart Flask after changing `.env`. `IMAGE_PROVIDER=mock` keeps the original offline renderer; `TALECHEMY_IMAGE_PROVIDER` still works as a legacy override. Steps are clamped to `1–8`. Missing credentials, rate limits, and API/network errors are logged server-side and fall back to the local renderer when `CLOUDFLARE_FALLBACK_TO_MOCK=1`; set it to `0` to return a clear error instead. `/api/generation/modes` reports the effective mode and token-free Cloudflare status.

Prompts are built in `services/image_service.py` from saved character/world/panel data. Portrait prompts include appearance, visual traits, art style, and head/neck/shoulder anatomy phrasing. Panel prompts include action, setting, cast references, art direction, and an explicit instruction to leave dialogue/captions as editable UI overlays. Generated bytes are saved as PNGs in the same local folders and exposed through the existing cache-busted upload URLs; single-panel regeneration still updates only the requested `panel_id`.

Quick verification:

```bash
python -m unittest discover -s flask_app -p 'test_*.py'
curl http://localhost:5000/api/generation/modes
```

Then generate a character portrait and regenerate one comic panel in the UI; the returned image URLs should change on every generation.

### Other provider modes

The LLM remains offline-only by default. The image provider accepts `cloudflare`, `mock`, the legacy `real` stub, or `none`:

```bash
TALECHEMY_LLM_PROVIDER=mock
TALECHEMY_IMAGE_PROVIDER=mock
TALECHEMY_IMAGE_PROVIDER=none
```

Never put provider keys in HTML, JavaScript, SQLite, or Git.

### Privacy and suggestions

- AI suggestions are stored in `ai_suggestions` with their decision and never overwrite scene text until an explicit Accept/Edit action; Reject leaves writing untouched.
- All world, chapter, scene, character, relationship, panel, upload, suggestion, and study queries are scoped to the project ID in the signed browser session.
- Uploaded images are limited to 5 MB and PNG/JPEG/WebP.
- Story export supports Markdown, plain text, and PDF. Comic PDF export includes saved panel illustrations, descriptions, and dialogue.

## Author sign-in

The Flask workspace is gated by a local author profile. Start the primary app and open `http://localhost:5000`:

```bash
python flask_app/server.py
```

New visitors land on `/login`. Try these flows:

1. **Create a profile** — choose *Create profile* and enter a display name, email/handle, and a passphrase (6+ characters). Expand *Add author role & bio* for optional role, bio, *Remember me*, and *Bring in older local demo worlds*; the selected theme follows you into the workspace.
2. **Return or switch** — use *Quick switch* to fill in a saved author, then enter that password. *Continue as local demo author* opens a shared demo profile and claims all unowned legacy worlds.
3. **Check the author name** — the home greeting, sidebar profile, and story/comic export metadata all use the signed-in display name instead of a placeholder.
4. **Edit the profile** — open the sidebar profile menu to view/edit details, change the password, upload a PNG/JPEG/WebP avatar, or sign out. *Switch author* returns to the gateway.

Accounts live in the SQLite `users` table with salted Werkzeug password hashes (no plaintext). `projects.user_id`, `projects.is_default`, and `user_id` on study/AI rows keep history with the right author; existing files are migrated in place on startup. The Flask session cookie is signed and can be made permanent with *Remember me*. Auth endpoints: `/api/auth/status`, `/profiles`, `/register`, `/login`, `/demo`, `/logout`, `/profile`, `/avatar`.

## Tests and checks

```bash
node --check flask_app/static/app.js
node --check flask_app/static/login.js
node --check flask_app/static/brand.js
python -m unittest discover -s flask_app -p 'test_*.py' -v
python -m compileall -q services flask_app
```

The Next.js project remains unchanged; its original checks still apply if you work on it:

```bash
pnpm exec tsc --noEmit
pnpm exec next build
```
