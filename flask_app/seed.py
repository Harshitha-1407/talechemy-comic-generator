from __future__ import annotations

from pathlib import Path
from database import connect, init_database
from server import app, new_id, now

def seed():
    init_database(app.config["DATABASE"])
    with connect(app.config["DATABASE"]) as db:
        project = db.execute("SELECT id FROM projects LIMIT 1").fetchone()
        if not project:
            proj_id = new_id()
            ts = now()
            db.execute("INSERT INTO projects (id, name, settings_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
                       (proj_id, "My Talechemy workspace", '{"author_name": "Alex Morgan", "page_size": "A4"}', ts, ts))
            project_id = proj_id
        else:
            project_id = project["id"]

        assets = Path(__file__).resolve().parent.parent / "public" / "worlds"
        covers = {
            "The Whispering Woods": "whispering-woods.png",
            "An Atlas of Elsewhere": "atlas-of-elsewhere.png",
            "Tidebound": "tidebound.png",
        }

        def cover_for(db, title):
            filename = covers.get(title)
            if not filename:
                return None
            source = assets / filename
            if not source.exists():
                return None
            data = source.read_bytes()
            upload_id = new_id()
            folder = Path(app.config["UPLOAD_FOLDER"]) / project_id
            folder.mkdir(parents=True, exist_ok=True)
            (folder / f"{upload_id}.png").write_bytes(data)
            db.execute("INSERT INTO uploads (id, project_id, stored_name, original_name, content_type, byte_size, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)", (upload_id, project_id, f"{upload_id}.png", filename, "image/png", len(data), now()))
            return upload_id

        count = db.execute("SELECT COUNT(*) as c FROM worlds WHERE project_id = ?", (project_id,)).fetchone()["c"]
        if count > 0:
            backfilled = 0
            for title, filename in covers.items():
                world = db.execute("SELECT id, cover_upload_id FROM worlds WHERE project_id = ? AND title = ?", (project_id, title)).fetchone()
                if world and not world["cover_upload_id"]:
                    upload_id = cover_for(db, title)
                    if upload_id:
                        db.execute("UPDATE worlds SET cover_upload_id = ? WHERE id = ? AND project_id = ?", (upload_id, world["id"], project_id))
                        backfilled += 1
            print(f"Database already has {count} worlds. Backfilled {backfilled} covers.")
            return

        ts = now()
        # 1. The Whispering Woods
        w1_id = new_id()
        db.execute("""INSERT INTO worlds (id, project_id, title, genre, writing_style, art_style, description, first_spark, status, created_at, updated_at)
                      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                   (w1_id, project_id, "The Whispering Woods", "Folk fantasy", "Lyrical", "Watercolor storybook",
                    "A cartographer follows a map that redraws itself whenever the forest sleeps.",
                    "What if the trees remembered every promise made beneath their boughs?", "Draft", ts, ts))
        db.execute("UPDATE worlds SET cover_upload_id = ? WHERE id = ? AND project_id = ?", (cover_for(db, "The Whispering Woods"), w1_id, project_id))

        # Chapters & Scenes for World 1
        ch1_id = new_id()
        db.execute("INSERT INTO chapters (id, project_id, world_id, title, position, created_at, updated_at) VALUES (?, ?, ?, ?, 0, ?, ?)",
                   (ch1_id, project_id, w1_id, "Chapter One", ts, ts))

        sc1_id = new_id()
        sc1_content = ("The forest did not appear on any map Mara had ever made.\n\n"
                       "She checked her compass again. North, according to the little brass needle, was somewhere behind her. "
                       "It had been pointing that way since the moment she crossed the old stone bridge.\n\n"
                       "“Are you going to keep asking it?” Ivo said. He was standing a careful three paces away, as if the trees might count.\n\n"
                       "“I am going to keep hoping it changes its mind.” Mara folded the map. The paper felt warm in her hands. “Most things do.”")
        db.execute("""INSERT INTO scenes (id, project_id, world_id, chapter_id, title, content, notes, word_count, position, created_at, updated_at)
                      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)""",
                   (sc1_id, project_id, w1_id, ch1_id, "The map that moved", sc1_content, "The compass has pointed north since the old bridge.", len(sc1_content.split()), ts, ts))

        sc2_id = new_id()
        sc2_content = ("An agreement with trees is rarely written in ink.\n\n"
                       "Mara laid her fingertips against the bark of the nearest birch. It pulsed with a steady, quiet warmth, "
                       "like a heart buried deep inside winter timber. “We have until sundown,” she murmured.")
        db.execute("""INSERT INTO scenes (id, project_id, world_id, chapter_id, title, content, notes, word_count, position, created_at, updated_at)
                      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)""",
                   (sc2_id, project_id, w1_id, ch1_id, "An agreement with trees", sc2_content, "Sundown deadline.", len(sc2_content.split()), ts, ts))

        db.execute("UPDATE worlds SET last_scene_id = ? WHERE id = ?", (sc1_id, w1_id))

        # Characters for World 1
        c1_id = new_id()
        db.execute("""INSERT INTO characters (id, project_id, world_id, name, role, age, appearance, personality, motivation, background, strengths, secrets, visual_json, created_at, updated_at)
                      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                   (c1_id, project_id, w1_id, "Mara Venn", "The Reluctant Cartographer", 29,
                    "Ink-stained hands · weathered green coat", "Observant · guarded · quietly funny",
                    "Find the path her mother disappeared on", "Raised in a town that no longer exists",
                    "Patient, perceptive, an excellent listener", "The map is beginning to draw her",
                    '{"hairstyle": "Loose waves", "hair_length": "Shoulder length", "hair_color": "Espresso", "eye_shape": "Almond", "eye_color": "Moss green", "skin_tone": "Warm umber", "outfit": "Field coat", "accessories": ["Brass compass"]}',
                    ts, ts))

        c2_id = new_id()
        db.execute("""INSERT INTO characters (id, project_id, world_id, name, role, age, appearance, personality, motivation, background, strengths, secrets, visual_json, created_at, updated_at)
                      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                   (c2_id, project_id, w1_id, "Ivo Thorne", "The Woodsman Guide", 34,
                    "Ash-gray cloak · carved cedar staff", "Watchful · economical with words · fiercely loyal",
                    "Protect the border before the rot spreads", "Exiled warden of the elder thicket",
                    "Uncanny forest sense, silent footstep", "He made a pact with the roots long ago",
                    '{"hairstyle": "Tucked bob", "hair_length": "Short", "hair_color": "Silver ash", "eye_shape": "Hooded", "eye_color": "Storm blue", "skin_tone": "Golden tan", "outfit": "Travel cloak"}',
                    ts, ts))

        # Relationships
        r1_id = new_id()
        db.execute("""INSERT INTO relationships (id, project_id, world_id, from_character_id, to_character_id, relationship_type, notes, created_at, updated_at)
                      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                   (r1_id, project_id, w1_id, c1_id, c2_id, "Reluctant allies", "Trust is a map they are drawing together.", ts, ts))

        # Comic Panels for Scene 1
        p1_id = new_id()
        db.execute("""INSERT INTO panels (id, project_id, world_id, scene_id, position, description, dialogue, caption, created_at, updated_at)
                      VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, ?)""",
                   (p1_id, project_id, w1_id, sc1_id,
                    "Wide establishing shot of Mara standing at the mossy stone bridge looking into an ancient, whispering forest.",
                    "", "The forest did not appear on any map Mara had ever made.", ts, ts))

        p2_id = new_id()
        db.execute("""INSERT INTO panels (id, project_id, world_id, scene_id, position, description, dialogue, caption, created_at, updated_at)
                      VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?)""",
                   (p2_id, project_id, w1_id, sc1_id,
                    "Close-up on Mara's brass compass. The needle spins backward towards the viewer.",
                    "“North is somewhere behind me.”", "The brass needle refused the true north.", ts, ts))

        p3_id = new_id()
        db.execute("""INSERT INTO panels (id, project_id, world_id, scene_id, position, description, dialogue, caption, created_at, updated_at)
                      VALUES (?, ?, ?, ?, 2, ?, ?, ?, ?, ?)""",
                   (p3_id, project_id, w1_id, sc1_id,
                    "Mara unfolds the thick parchment map. Faint golden lines begin to shimmer on the surface.",
                    "“Most things change their mind.”", "The paper felt warm in her hands.", ts, ts))

        # 2. An Atlas of Elsewhere
        w2_id = new_id()
        db.execute("""INSERT INTO worlds (id, project_id, title, genre, writing_style, art_style, description, first_spark, status, created_at, updated_at)
                      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                   (w2_id, project_id, "An Atlas of Elsewhere", "Magical realism", "Poetic", "Watercolor storybook",
                    "Every constellation is a place someone, somewhere, has forgotten.",
                    "A star fell onto a rooftop and whispered a name.", "Draft", ts, ts))
        db.execute("UPDATE worlds SET cover_upload_id = ? WHERE id = ? AND project_id = ?", (cover_for(db, "An Atlas of Elsewhere"), w2_id, project_id))

        # 3. Tidebound
        w3_id = new_id()
        db.execute("""INSERT INTO worlds (id, project_id, title, genre, writing_style, art_style, description, first_spark, status, created_at, updated_at)
                      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                   (w3_id, project_id, "Tidebound", "Coastal mystery", "Atmospheric", "Ink & wash",
                    "A lighthouse keeper receives letters from a ship lost at sea a century ago.",
                    "The tides carry messages that salt cannot destroy.", "Completed", ts, ts))
        db.execute("UPDATE worlds SET cover_upload_id = ? WHERE id = ? AND project_id = ?", (cover_for(db, "Tidebound"), w3_id, project_id))

        print("Seeded database with initial worlds, chapters, characters, bonds, and panels!")

if __name__ == "__main__":
    seed()
