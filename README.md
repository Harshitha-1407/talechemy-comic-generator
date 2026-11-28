# Talechemy

A human-led story and comic workspace. The Flask app is in `flask_app/`; the existing Next.js preview remains available separately.

## Development phases

1. **Foundation:** Flask routes, SQLite schema, signed workspace sessions, project-scoped queries, and validated uploads.
2. **Creative workspace:** World CRUD, character dossiers and visual references, relationships, manuscript autosave/history, and scene-linked comic panels.
3. **Review and study:** Content-derived insights, story/comic exports, preferences, writing activity, ratings, and CSV study export.
4. **Provider/deployment follow-up:** AI text and image generation are intentionally disabled until a server-side provider is configured. This local SQLite app is single-user; add authentication and shared persistent storage before serving multiple users or deploying across instances.

## Run the Flask + SQLite app

Requires Python 3.11 or newer.

```bash
python -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
python flask_app/server.py
```

Open `http://localhost:5000`. SQLite data, the signed session key, and uploaded images are stored under `flask_app/instance/` and excluded from Git. To use another database path, set `TALECHEMY_DATABASE`. Set `FLASK_SECRET_KEY` to a stable, private value when hosting beyond a local development machine. Set `PORT` to change the listener port.

All world, chapter, scene, character, relationship, panel, upload, and study-record queries are scoped to the project ID in the signed browser session. This Flask app is a local, single-user workspace and does not include account authentication; add an authentication layer before exposing it to multiple users over a public network. Uploaded images are limited to 5 MB and PNG/JPEG/WebP. Do not commit the `instance/` folder.

AI text and image generation are not implemented in this milestone and remain disabled. No provider keys are collected or read. The UI reports this instead of fabricating AI output, and original manuscript text is never overwritten. Enabling these tools requires adding a server-side provider integration. Story export supports Markdown, plain text, and PDF; comic PDF exports saved panel descriptions and dialogue.

## Run tests

```bash
python -m unittest discover -s flask_app -p 'test_*.py'
```

The repository also contains the original Next.js dashboard preview; use it with the existing `pnpm dev` script when needed.
