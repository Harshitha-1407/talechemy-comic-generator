# Talechemy

A human-led story and comic workspace. The Flask + SQLite backend owns all project data; the Next.js app is the frontend and talks to it through the REST API. The original Flask-rendered UI remains available at `http://localhost:5000` as a standalone fallback.

## What works now

1. **Foundation:** Flask routes, SQLite schema, signed workspace sessions, project-scoped queries, validated uploads, and export endpoints.
2. **Creative workspace:** World CRUD, character dossiers and visual references, relationships, manuscript autosave/history, and scene-linked comic panels.
3. **Review and study:** Content-derived insights, story/comic PDF exports, preferences, writing activity, ratings, and CSV study export.
4. **Offline Muse & panels:** A deterministic local idea engine and local panel renderer work without provider keys. AI suggestions never overwrite writing: Accept, Edit, Reject, and Regenerate are explicit and recorded. No external AI service is called.

This is a local, single-user workspace. Add authentication and shared persistent storage before exposing it to multiple users or deploying across instances.

## Setup

Requires Python 3.10+ (tested on 3.10.11) and Node.js with pnpm.

```bash
python -m venv .venv
source .venv/bin/activate        # Windows: .venv\Scripts\activate
python -m pip install -r requirements.txt
pnpm install
```

Optional demo data:

```bash
pnpm seed
# or: python flask_app/seed.py
```

## Run the app

Start the backend first:

```bash
python flask_app/server.py
```

Then, in a second terminal, start the Next.js frontend:

```bash
pnpm dev
```

Open:

- Next.js frontend: `http://localhost:3000`
- Flask UI / API health: `http://localhost:5000/api/health`

`next.config.mjs` rewrites `/api`, `/uploads`, and `/assets` to `http://127.0.0.1:5000`, so the Flask server must be running on port 5000 for the Next.js UI to load data. If you change `PORT` for Flask, update those rewrites too.

SQLite data, the signed session key, and uploaded images live under `flask_app/instance/` and are excluded from Git. To use another database path, set `TALECHEMY_DATABASE`. Set `FLASK_SECRET_KEY` to a stable, private value when hosting beyond local development.

## Offline AI and illustrations

- The Muse tools are grounded in the saved world, scene, characters, and relationships. They produce deterministic local ideas, not model-generated text from a provider.
- Suggestions are stored in `ai_suggestions` with their decision. Accept/Edit appends the chosen idea to the scene after saving the previous version; Reject leaves writing untouched.
- Comic panels are rendered locally as PNGs with Pillow and saved through the normal upload records. Generation and regeneration are per-panel or per-scene; existing panels are not silently overwritten.
- No API keys are collected, required, or read from the browser. Adding a real provider would be a separate server-side integration.

World, chapter, scene, character, relationship, panel, upload, suggestion, and study-record queries are scoped to the project ID in the signed browser session. Uploaded images are limited to 5 MB and PNG/JPEG/WebP. Do not commit the `instance/` folder.

Story export supports Markdown, plain text, and PDF; comic PDF export includes the saved panel illustrations, descriptions, and dialogue.

## Tests and checks

```bash
python -m unittest discover -s flask_app -p 'test_*.py' -v
pnpm exec tsc --noEmit
pnpm exec next build
```
