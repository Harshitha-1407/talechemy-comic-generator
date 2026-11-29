# Talechemy

A human-led story and comic workspace built with Python, Flask, SQLite, and plain HTML/CSS/JS. The Flask UI at `http://localhost:5000` is the primary experience for the local generation tools. The Next.js app is left unchanged and remains an optional API client.

## What works now

1. **Foundation:** Flask routes, additive SQLite migrations, signed workspace sessions, project-scoped queries, validated uploads, and export endpoints.
2. **Creative workspace:** World CRUD, character dossiers, relationship map, manuscript autosave/history, and scene-linked comic panels.
3. **Review and study:** Content-derived insights, story/comic PDF exports, preferences, writing activity, ratings, and CSV study export.
4. **Offline generation:** Deterministic, context-aware local mock ideas and real local PNG drafts for portraits and comic panels. No provider keys, network calls, or browser-side model configuration.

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

To use another database path, set `TALECHEMY_DATABASE`. Set `FLASK_SECRET_KEY` to a stable, private value when hosting beyond local development.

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
- Every illustration is a deterministic local draft rendered from saved notes and character looks.

### Swapping in a real provider

Default mode is mock and requires no keys or network. The service layers are selected by environment variables:

```bash
# Default: offline deterministic generation
TALECHEMY_LLM_PROVIDER=mock
TALECHEMY_IMAGE_PROVIDER=mock

# Explicit stub: fails clearly until an adapter is implemented
TALECHEMY_LLM_PROVIDER=real
TALECHEMY_IMAGE_PROVIDER=real

# Disable generation
TALECHEMY_LLM_PROVIDER=none
TALECHEMY_IMAGE_PROVIDER=none
```

To connect a hosted service, implement `LlmProvider` or `ImageProvider` in the corresponding module (or replace `RealLlmProviderStub` / `RealImageProviderStub`) and keep the provider output shapes unchanged. Never put provider keys in the browser.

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

1. **Create a profile** — choose *Create profile*, enter a display name, email/handle, and a passphrase (6+ characters). The optional role and bio appear in the profile menu; the default theme follows you into the workspace. Tick *Bring in older local demo worlds* to claim pre-account projects.
2. **Return or switch** — use *Quick switch* to fill in a saved author, then enter that password. *Continue as local demo author* opens a shared demo profile and claims all unowned legacy worlds.
3. **Check the author name** — the home greeting, sidebar profile, and story/comic export metadata all use the signed-in display name instead of a placeholder.
4. **Edit the profile** — open the sidebar profile menu to view/edit details, change the password, upload a PNG/JPEG/WebP avatar, or sign out. *Switch author* returns to the gateway.

Accounts live in the SQLite `users` table with salted Werkzeug password hashes (no plaintext). `projects.user_id`, `projects.is_default`, and `user_id` on study/AI rows keep history with the right author; existing files are migrated in place on startup. The Flask session cookie is signed and can be made permanent with *Remember me*. Auth endpoints: `/api/auth/status`, `/profiles`, `/register`, `/login`, `/demo`, `/logout`, `/profile`, `/avatar`.

## Tests and checks

```bash
node --check flask_app/static/app.js
node --check flask_app/static/login.js
python -m unittest discover -s flask_app -p 'test_*.py' -v
python -m compileall -q services flask_app
```

The Next.js project remains unchanged; its original checks still apply if you work on it:

```bash
pnpm exec tsc --noEmit
pnpm exec next build
```
