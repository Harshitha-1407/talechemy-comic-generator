from __future__ import annotations

import base64
import io
import json
import os
import sqlite3
import tempfile
import unittest
import urllib.error
from pathlib import Path
from unittest import mock

import database
import sync_to_turso
from database import init_database
from illustration import render_panel
from PIL import Image
from server import app
from services import llm_service, image_service


class TalechemyApiTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        root = Path(self.temporary.name)
        app.config.update(
            TESTING=True,
            SECRET_KEY="test-only-secret",
            DATABASE=str(root / "test.sqlite3"),
            UPLOAD_FOLDER=str(root / "uploads"),
        )
        init_database(app.config["DATABASE"])
        self.client = app.test_client()
        self.project_id = self.client.get("/api/bootstrap").get_json()["project"]["id"]

    def tearDown(self):
        self.temporary.cleanup()

    def create_world(self, title="A Test World"):
        response = self.client.post("/api/worlds", json={"title": title, "genre": "Fantasy", "first_spark": "A moonlit map"})
        self.assertEqual(response.status_code, 201, response.get_json())
        return response.get_json()

    def test_world_creation_scopes_chapter_and_scene(self):
        world = self.create_world()
        self.assertEqual(world["title"], "A Test World")
        self.assertEqual(world["first_spark"], "A moonlit map")
        self.assertEqual(world["chapter_count"], 1)
        self.assertEqual(len(world["chapters"]), 1)
        self.assertEqual(len(world["chapters"][0]["scenes"]), 1)
        self.assertEqual(self.client.get("/api/bootstrap").get_json()["worlds"][0]["id"], world["id"])

    def test_scene_autosave_tracks_words_and_restores_versions(self):
        world = self.create_world()
        scene_id = world["chapters"][0]["scenes"][0]["id"]
        first = self.client.patch(f"/api/scenes/{scene_id}", json={"content": "Mara found the map."})
        self.assertEqual(first.status_code, 200)
        self.assertEqual(first.get_json()["word_count"], 4)
        self.client.patch(f"/api/scenes/{scene_id}", json={"content": "The river moved beneath the bridge."})
        versions = self.client.get(f"/api/scenes/{scene_id}/versions").get_json()
        self.assertEqual(len(versions), 2)
        restored = self.client.post(f"/api/scenes/{scene_id}/versions/{versions[0]['id']}/restore", json={})
        self.assertEqual(restored.status_code, 200)
        self.assertEqual(restored.get_json()["content"], "Mara found the map.")

    def test_character_visual_reference_and_relationships_are_saved(self):
        world = self.create_world()
        world_id = world["id"]
        first = self.client.post(f"/api/worlds/{world_id}/characters", json={"name": "Mara", "role": "Cartographer", "visual": {"hair_color": "Copper", "eye_shape": "Almond"}}).get_json()
        second = self.client.post(f"/api/worlds/{world_id}/characters", json={"name": "Ivo", "role": "Guide"}).get_json()
        self.assertEqual(first["visual"]["hair_color"], "Copper")
        relation = self.client.post(f"/api/worlds/{world_id}/relationships", json={"from_character_id": first["id"], "to_character_id": second["id"], "relationship_type": "Reluctant allies", "notes": "They share a map.", "progression": ["Mara offers the compass."]})
        self.assertEqual(relation.status_code, 201, relation.get_json())
        self.assertEqual(relation.get_json()["progression"], ["Mara offers the compass."])
        self.assertEqual(len(self.client.get(f"/api/worlds/{world_id}/relationships").get_json()), 1)

    def test_project_isolation_blocks_other_session_world_access(self):
        world = self.create_world()
        other_client = app.test_client()
        self.assertEqual(other_client.get("/api/worlds").status_code, 401)
        self.assertNotEqual(other_client.get("/api/bootstrap").get_json()["project"]["id"], self.project_id)
        self.assertEqual(other_client.get(f"/api/worlds/{world['id']}").status_code, 404)

    def test_panels_reorder_and_comic_pdf_export(self):
        world = self.create_world()
        scene_id = world["chapters"][0]["scenes"][0]["id"]
        from io import BytesIO
        from PIL import Image
        character = self.client.post(f"/api/worlds/{world['id']}/characters", json={"name": "Mara"}).get_json()
        image_data = BytesIO()
        Image.new("RGB", (2, 2), "#e0d7ff").save(image_data, format="PNG")
        image_data.seek(0)
        upload = self.client.post("/api/uploads", data={"file": (image_data, "panel.png")}, content_type="multipart/form-data").get_json()
        first = self.client.post(f"/api/scenes/{scene_id}/panels", json={"description": "A quiet bridge"}).get_json()
        second = self.client.post(f"/api/scenes/{scene_id}/panels", json={"description": "The river under moonlight"}).get_json()
        saved = self.client.patch(f"/api/panels/{first['id']}", json={"character_refs": [character['id']], "image_upload_id": upload["id"]})
        self.assertEqual(saved.status_code, 200)
        self.assertEqual(saved.get_json()["character_refs"], [character["id"]])
        self.assertTrue(saved.get_json()["image_url"])
        image_response = self.client.get(saved.get_json()["image_url"])
        self.assertEqual(image_response.status_code, 200)
        image_response.close()
        response = self.client.put(f"/api/scenes/{scene_id}/panels/order", json={"panel_ids": [second["id"], first["id"]]})
        self.assertEqual(response.status_code, 200)
        ordered = self.client.get(f"/api/scenes/{scene_id}/panels").get_json()
        self.assertEqual(ordered[0]["id"], second["id"])
        pdf = self.client.get(f"/api/worlds/{world['id']}/export/comic.pdf")
        self.assertEqual(pdf.status_code, 200)
        self.assertEqual(pdf.mimetype, "application/pdf")
        pdf.close()
        duplicate = self.client.post(f"/api/worlds/{world['id']}/duplicate")
        self.assertEqual(duplicate.status_code, 201, duplicate.get_json())
        copy = duplicate.get_json()
        copied_scene_id = copy["chapters"][0]["scenes"][0]["id"]
        copied_panels = self.client.get(f"/api/scenes/{copied_scene_id}/panels").get_json()
        self.assertEqual(len(copied_panels), 2)
        self.assertTrue(any(panel["character_refs"] == [copy["characters"][0]["id"]] for panel in copied_panels))
        self.assertTrue(any(panel["image_url"] for panel in copied_panels))

    def test_chapter_and_scene_reordering_is_persisted(self):
        world = self.create_world()
        original = world["chapters"][0]
        added = self.client.post(f"/api/worlds/{world['id']}/chapters", json={"title": "Chapter Two"}).get_json()
        ordered = self.client.put(f"/api/worlds/{world['id']}/chapters/order", json={"chapter_ids": [added["id"], original["id"]]})
        self.assertEqual(ordered.status_code, 200)
        refreshed = self.client.get(f"/api/worlds/{world['id']}").get_json()
        self.assertEqual(refreshed["chapters"][0]["id"], added["id"])
        scene_a = original["scenes"][0]["id"]
        scene_b = self.client.post(f"/api/chapters/{original['id']}/scenes", json={"title": "Scene Two"}).get_json()["id"]
        response = self.client.put(f"/api/chapters/{original['id']}/scenes/order", json={"scene_ids": [scene_b, scene_a]})
        self.assertEqual(response.status_code, 200)
        refreshed = self.client.get(f"/api/worlds/{world['id']}").get_json()
        first_chapter = next(chapter for chapter in refreshed["chapters"] if chapter["id"] == original["id"])
        self.assertEqual(first_chapter["scenes"][0]["id"], scene_b)

    def test_homepage_and_safe_upload_error(self):
        from io import BytesIO
        self.assertEqual(self.client.get("/").status_code, 200)
        response = self.client.post("/api/uploads", data={"file": (BytesIO(b"not-an-image"), "fake.png")}, content_type="multipart/form-data")
        self.assertEqual(response.status_code, 400)
        self.assertIn("does not match", response.get_json()["error"])

    def test_workspace_deletion_removes_project_uploads(self):
        from io import BytesIO
        from PIL import Image
        image = BytesIO()
        Image.new("RGB", (1, 1), "#fdfcf0").save(image, format="PNG")
        image.seek(0)
        upload = self.client.post("/api/uploads", data={"file": (image, "cover.png")}, content_type="multipart/form-data")
        self.assertEqual(upload.status_code, 201, upload.get_json())
        old_project_id = self.client.get("/api/bootstrap").get_json()["project"]["id"]
        world_response = self.client.post("/api/worlds", json={"title": "Cover Test", "cover_upload_id": upload.get_json()["id"]})
        self.assertEqual(world_response.status_code, 201, world_response.get_json())
        self.assertEqual(self.client.delete("/api/workspace").status_code, 200)
        self.assertFalse((Path(app.config["UPLOAD_FOLDER"]) / old_project_id).exists())
        self.assertNotEqual(self.client.get("/api/bootstrap").get_json()["project"]["id"], old_project_id)

    def test_story_art_is_served_from_local_assets(self):
        response = self.client.get("/assets/whispering-woods.png")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.mimetype, "image/png")
        response.close()

    def test_settings_persist_pdf_and_sidebar_preferences(self):
        response = self.client.put("/api/settings", json={"page_size": "Letter", "cover_page": False, "include_characters": True, "sidebar_collapsed": True})
        self.assertEqual(response.status_code, 200, response.get_json())
        self.assertEqual(self.client.get("/api/settings").get_json(), {"page_size": "Letter", "cover_page": False, "include_characters": True, "sidebar_collapsed": True})

    def test_study_csv_is_workspace_scoped(self):
        self.client.post("/api/study/events", json={"feature": "manuscript", "action": "save", "duration_ms": 1200})
        activity = self.client.get("/api/study/activity").get_json()
        self.assertEqual(len(activity), 7)
        self.assertEqual(sum(day["saves"] for day in activity), 1)
        response = self.client.get("/api/study/export.csv")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.mimetype, "text/csv")
        self.assertIn(b"manuscript,save,1200", response.data)
        response.close()

    def test_bad_titles_and_ai_workshop_keeps_the_original_separate(self):
        self.assertEqual(self.client.post("/api/worlds", json={"title": " "}).status_code, 400)
        self.assertEqual(self.client.post("/api/ai/suggestions", json={"feature": "rewrite"}).status_code, 400)
        world = self.create_world()
        scene_id = world["chapters"][0]["scenes"][0]["id"]
        original = "The compass pointed north behind her."
        self.client.patch(f"/api/scenes/{scene_id}", json={"content": original})
        response = self.client.post("/api/ai/suggestions", json={
            "feature": "Rewrite selection", "world_id": world["id"], "scene_id": scene_id,
            "selection": original,
        })
        self.assertEqual(response.status_code, 201)
        suggestion = response.get_json()
        self.assertEqual(suggestion["source"], "local")
        self.assertGreaterEqual(len(suggestion["options"]), 2)
        regenerated = self.client.post(f"/api/ai/suggestions/{suggestion['id']}/regenerate").get_json()
        self.assertEqual(regenerated["regenerate_count"], 1)
        decision = self.client.post(f"/api/ai/suggestions/{suggestion['id']}/decision", json={
            "decision": "accepted", "text": suggestion["options"][0]["text"],
        })
        self.assertEqual(decision.status_code, 200)
        self.assertEqual(decision.get_json()["decision"], "accepted")
        self.assertEqual(self.client.get(f"/api/scenes/{scene_id}").get_json()["content"], original)
        metrics = self.client.get("/api/study/metrics").get_json()
        actions = {event["action"] for event in metrics["events"] if event["feature"] == "ai"}
        self.assertTrue({"request", "regenerate", "accepted"}.issubset(actions))

    def test_uploaded_images_are_served_from_the_database_after_local_files_vanish(self):
        image = io.BytesIO()
        Image.new("RGB", (4, 4), "#c9d8ff").save(image, format="PNG")
        image.seek(0)
        upload = self.client.post("/api/uploads", data={"file": (image, "durable.png")}, content_type="multipart/form-data")
        self.assertEqual(upload.status_code, 201, upload.get_json())
        saved = upload.get_json()
        with database.connect(app.config["DATABASE"]) as db:
            row = db.execute("SELECT stored_name, data, byte_size FROM uploads WHERE id = ?", (saved["id"],)).fetchone()
        self.assertEqual(row["byte_size"], len(row["data"]))
        local_path = Path(app.config["UPLOAD_FOLDER"]) / self.project_id / row["stored_name"]
        self.assertTrue(local_path.is_file())
        local_path.unlink()

        served = self.client.get(saved["url"])
        self.assertEqual(served.status_code, 200)
        self.assertEqual(served.mimetype, "image/png")
        self.assertEqual(served.data, bytes(row["data"]))
        served.close()

    def test_generated_panel_images_survive_losing_the_local_upload_cache(self):
        world = self.create_world()
        scene_id = world["chapters"][0]["scenes"][0]["id"]
        self.client.patch(f"/api/scenes/{scene_id}", json={"content": "A lantern woke in the dark."})
        generated = self.client.post(f"/api/scenes/{scene_id}/panels/generate", json={"count": 1})
        self.assertEqual(generated.status_code, 201, generated.get_json())
        panel = generated.get_json()[0]
        with database.connect(app.config["DATABASE"]) as db:
            row = db.execute("SELECT stored_name, data FROM uploads WHERE id = (SELECT image_upload_id FROM panels WHERE id = ?)", (panel["id"],)).fetchone()
        self.assertTrue(row["data"])
        local_path = Path(app.config["UPLOAD_FOLDER"]) / self.project_id / row["stored_name"]
        local_path.unlink(missing_ok=True)

        inline = self.client.get(panel["image_url"])
        self.assertEqual(inline.status_code, 200)
        self.assertEqual(inline.data, bytes(row["data"]))
        inline.close()
        download = self.client.get(f"/api/panels/{panel['id']}/image")
        self.assertEqual(download.status_code, 200)
        self.assertEqual(download.data, bytes(row["data"]))
        download.close()

    def test_panel_generation_regeneration_and_image_export(self):
        world = self.create_world()
        scene_id = world["chapters"][0]["scenes"][0]["id"]
        self.client.patch(f"/api/scenes/{scene_id}", json={"content": "A lantern appeared. Mara stepped closer. The map went still."})
        response = self.client.post(f"/api/scenes/{scene_id}/panels/generate", json={"count": 3})
        self.assertEqual(response.status_code, 201)
        panels = response.get_json()
        self.assertEqual(len(panels), 3)
        self.assertTrue(all(panel["image_url"] and "?v=" in panel["image_url"] for panel in panels))
        self.assertTrue(all(panel["artwork_path"] for panel in panels))
        saved_panels = self.client.get(f"/api/scenes/{scene_id}/panels").get_json()
        self.assertEqual([panel["artwork_path"] for panel in saved_panels], [panel["artwork_path"] for panel in panels])
        regenerated = self.client.post(f"/api/panels/{panels[0]['id']}/regenerate", json={"variant": 7})
        self.assertEqual(regenerated.status_code, 200)
        self.assertNotEqual(regenerated.get_json()["image_url"], panels[0]["image_url"])
        self.assertTrue(regenerated.get_json()["artwork_path"])
        image_response = self.client.get(f"/api/panels/{panels[1]['id']}/image")
        self.assertEqual(image_response.status_code, 200)
        image_response.close()
        self.assertEqual(len(self.client.get(f"/api/scenes/{scene_id}/panels").get_json()), 3)

    def test_scene_delete_clears_continue_writing_pointer(self):
        world = self.create_world()
        scene_id = world["chapters"][0]["scenes"][0]["id"]
        self.client.patch(f"/api/scenes/{scene_id}", json={"content": "A saved line."})
        self.assertEqual(self.client.get(f"/api/worlds/{world['id']}").get_json()["last_scene_id"], scene_id)
        self.assertEqual(self.client.delete(f"/api/scenes/{scene_id}").status_code, 200)
        updated = self.client.get(f"/api/worlds/{world['id']}").get_json()
        self.assertIsNone(updated["last_scene_id"])
        self.assertEqual(updated["chapters"][0]["scenes"], [])

    def test_story_export_uses_saved_scene_text(self):
        world = self.create_world()
        scene_id = world["chapters"][0]["scenes"][0]["id"]
        self.client.patch(f"/api/scenes/{scene_id}", json={"content": "Mara found a compass and warmed it in her palm."})
        self.client.post(f"/api/worlds/{world['id']}/characters", json={"name": "Mara Venn", "appearance": "Ink-stained hands"})
        insights = self.client.get(f"/api/worlds/{world['id']}/insights").get_json()
        development = next(item for item in insights["insights"] if item["title"] == "Character development")
        self.assertIn("1 time", development["summary"])
        markdown = self.client.get(f"/api/worlds/{world['id']}/export/story?format=markdown")
        self.assertEqual(markdown.status_code, 200)
        self.assertIn(b"Mara found a compass and warmed it in her palm.", markdown.data)
        self.client.put("/api/settings", json={"page_size": "Letter", "author_name": "Story Keeper", "cover_page": True, "include_characters": True})
        pdf = self.client.get(f"/api/worlds/{world['id']}/export/story?format=pdf")
        self.assertEqual(pdf.status_code, 200)
        self.assertEqual(pdf.mimetype, "application/pdf")

    def test_additive_migrations_preserve_existing_workspace_rows(self):
        with tempfile.TemporaryDirectory() as legacy_dir:
            legacy_root = Path(legacy_dir)
            legacy_schema = legacy_root / "legacy.sql"
            schema = database.SCHEMA_PATH.read_text(encoding="utf-8")
            for line in (
                "    direction TEXT NOT NULL DEFAULT 'forward',\n",
                "    strength INTEGER NOT NULL DEFAULT 3,\n",
                "    color TEXT NOT NULL DEFAULT '',\n",
                "    setting TEXT NOT NULL DEFAULT '',\n",
                "    action TEXT NOT NULL DEFAULT '',\n",
                "    portrait_path TEXT NOT NULL DEFAULT '',\n",
                "    aspect_ratio TEXT NOT NULL DEFAULT '16:9',\n",
                "    caption_position TEXT NOT NULL DEFAULT 'bottom',\n",
                "    bubble_position TEXT NOT NULL DEFAULT 'right',\n",
                "    artwork_path TEXT NOT NULL DEFAULT '',\n",
            ):
                schema = schema.replace(line, "")
            legacy_schema.write_text(schema, encoding="utf-8")
            legacy_db = legacy_root / "legacy.sqlite3"
            db = sqlite3.connect(legacy_db)
            try:
                db.executescript(schema)
                db.execute("INSERT INTO projects (id, name, created_at, updated_at) VALUES ('p1', 'Legacy', 'now', 'now')")
                db.execute("INSERT INTO worlds (id, project_id, title, created_at, updated_at) VALUES ('w1', 'p1', 'Legacy world', 'now', 'now')")
                db.execute("INSERT INTO chapters (id, project_id, world_id, title, position, created_at, updated_at) VALUES ('c1', 'p1', 'w1', 'Chapter', 0, 'now', 'now')")
                db.execute("INSERT INTO scenes (id, project_id, world_id, chapter_id, title, content, position, created_at, updated_at) VALUES ('s1', 'p1', 'w1', 'c1', 'Scene', 'Legacy text', 0, 'now', 'now')")
                db.execute("INSERT INTO characters (id, project_id, world_id, name, created_at, updated_at) VALUES ('a1', 'p1', 'w1', 'Mara', 'now', 'now')")
                db.execute("INSERT INTO characters (id, project_id, world_id, name, created_at, updated_at) VALUES ('a2', 'p1', 'w1', 'Ivo', 'now', 'now')")
                db.execute("INSERT INTO panels (id, project_id, world_id, scene_id, position, created_at, updated_at) VALUES ('panel1', 'p1', 'w1', 's1', 0, 'now', 'now')")
                db.execute("INSERT INTO relationships (id, project_id, world_id, from_character_id, to_character_id, created_at, updated_at) VALUES ('bond1', 'p1', 'w1', 'a1', 'a2', 'now', 'now')")
                db.commit()
            finally:
                db.close()
            original_schema = database.SCHEMA_PATH
            database.SCHEMA_PATH = legacy_schema
            try:
                init_database(legacy_db)
            finally:
                database.SCHEMA_PATH = original_schema
            db = sqlite3.connect(legacy_db)
            try:
                panel = db.execute("SELECT setting, action, character_refs_json, aspect_ratio, caption_position, bubble_position, artwork_path FROM panels WHERE id = 'panel1'").fetchone()
                character = db.execute("SELECT portrait_path FROM characters WHERE id = 'a1'").fetchone()
                relation = db.execute("SELECT direction, strength, color, progression_json FROM relationships WHERE id = 'bond1'").fetchone()
            finally:
                db.close()
            self.assertEqual(tuple(panel), ("", "", "[]", "16:9", "bottom", "right", ""))
            self.assertEqual(tuple(character), ("",))
            self.assertEqual(tuple(relation), ("forward", 3, "", "[]"))

    def test_relationship_graph_fields_and_duplicate_connections(self):
        world = self.create_world()
        world_id = world["id"]
        first = self.client.post(f"/api/worlds/{world_id}/characters", json={"name": "Mara"}).get_json()
        second = self.client.post(f"/api/worlds/{world_id}/characters", json={"name": "Ivo"}).get_json()
        created = self.client.post(f"/api/worlds/{world_id}/relationships", json={
            "from_character_id": first["id"],
            "to_character_id": second["id"],
            "relationship_type": "Mentor",
            "direction": "forward",
            "strength": 4,
            "color": "#8A7AD6",
            "notes": "Mara guides Ivo.",
        })
        self.assertEqual(created.status_code, 201, created.get_json())
        bond = created.get_json()
        self.assertEqual(bond["direction"], "forward")
        self.assertEqual(bond["strength"], 4)
        self.assertEqual(bond["color"], "#8A7AD6")
        duplicate = self.client.post(f"/api/worlds/{world_id}/relationships", json={
            "from_character_id": second["id"],
            "to_character_id": first["id"],
            "relationship_type": "Rival",
        })
        self.assertEqual(duplicate.status_code, 409)
        updated = self.client.patch(f"/api/relationships/{bond['id']}", json={"direction": "bidirectional", "strength": 5})
        self.assertEqual(updated.status_code, 200)
        self.assertEqual(updated.get_json()["direction"], "bidirectional")
        self.assertEqual(updated.get_json()["strength"], 5)
        self.assertEqual(len(self.client.get(f"/api/worlds/{world_id}/relationships").get_json()), 1)

    def test_generated_panels_keep_saved_cast_style_and_direction_fields(self):
        world = self.create_world()
        world_id = world["id"]
        self.assertEqual(self.client.patch(f"/api/worlds/{world_id}", json={"art_style": "Ink & wash"}).status_code, 200)
        scene_id = world["chapters"][0]["scenes"][0]["id"]
        self.client.patch(f"/api/scenes/{scene_id}", json={"content": "Mara found the map. Ivo lit a lantern. They crossed the bridge."})
        mara = self.client.post(f"/api/worlds/{world_id}/characters", json={
            "name": "Mara",
            "visual": {"hair_color": "Copper", "skin_tone": "Warm umber", "outfit": "Field coat"},
        }).get_json()
        ivo = self.client.post(f"/api/worlds/{world_id}/characters", json={
            "name": "Ivo",
            "visual": {"hair_color": "Silver ash", "skin_tone": "Olive", "outfit": "Travel cloak"},
        }).get_json()
        response = self.client.post(f"/api/scenes/{scene_id}/panels/generate", json={"count": 3})
        self.assertEqual(response.status_code, 201, response.get_json())
        panels = response.get_json()
        self.assertEqual(len(panels), 3)
        self.assertTrue(all(panel["image_url"] for panel in panels))
        self.assertTrue(all(panel["art_style"] == "Ink & wash" for panel in panels))
        self.assertTrue(all(panel["setting"] and panel["action"] and panel["camera"] for panel in panels))
        self.assertTrue(any(mara["id"] in panel["character_refs"] for panel in panels))
        self.assertTrue(any(ivo["id"] in panel["character_refs"] for panel in panels))
        before = [panel["image_url"] for panel in panels]
        changed = self.client.patch(f"/api/panels/{panels[0]['id']}", json={"setting": "A moonlit bridge", "action": "Mara opens the map."})
        self.assertEqual(changed.status_code, 200)
        self.assertEqual(changed.get_json()["setting"], "A moonlit bridge")
        regenerated = self.client.post(f"/api/panels/{panels[0]['id']}/regenerate", json={"variant": 3})
        self.assertEqual(regenerated.status_code, 200)
        self.assertNotEqual(regenerated.get_json()["image_url"], before[0])
        after = self.client.get(f"/api/scenes/{scene_id}/panels").get_json()
        self.assertEqual([panel["image_url"] for panel in after[1:]], before[1:])
        self.assertEqual(len(after), 3)

    def test_renderer_uses_saved_character_visuals(self):
        espresso = render_panel("Mara enters the room.", characters=[{"name": "Mara", "visual": {"hair_color": "Espresso"}}])
        copper = render_panel("Mara enters the room.", characters=[{"name": "Mara", "visual": {"hair_color": "Copper"}}])
        self.assertNotEqual(espresso, copper)


    def test_llm_service_is_deterministic_contextual_and_mode_swappable(self):
        previous = os.environ.get("TALECHEMY_LLM_PROVIDER")
        try:
            self.assertIsInstance(llm_service.get_llm_provider("mock"), llm_service.MockLlmProvider)
            context = llm_service.build_context_summary(
                {"title": "Lantern Tide", "genre": "Fantasy", "art_style": "Ink & wash", "first_spark": "A map that redraws itself"},
                {"title": "The crossing", "content": "Mara found the map."},
                [{"name": "Mara Vale", "role": "Cartographer"}],
                [],
                "Mara found the map.",
                "Mara found the map.",
            )
            request = {"tool": "Brainstorm", "context": context, "selection": "Mara found the map.", "variant": 1, "count": 3}
            first = llm_service.MockLlmProvider().generate(request)
            second = llm_service.MockLlmProvider().generate(request)
            self.assertEqual(first["options"], second["options"])
            self.assertEqual(first["source"], "local")
            joined = " ".join(first["options"]).lower()
            self.assertIn("mara", joined)
            self.assertIn("fantasy", joined)
            self.assertIn("lantern tide", joined)

            panels = llm_service.MockLlmProvider().generate({
                "tool": "Scene-to-panel breakdown", "context": context,
                "selection": "Mara found the map.", "variant": 0, "count": 6,
            })
            self.assertEqual(len(panels["options"]), 6)

            os.environ["TALECHEMY_LLM_PROVIDER"] = "real"
            with self.assertRaises(RuntimeError):
                llm_service.generate_suggestions(request)
        finally:
            if previous is None:
                os.environ.pop("TALECHEMY_LLM_PROVIDER", None)
            else:
                os.environ["TALECHEMY_LLM_PROVIDER"] = previous

    def test_image_service_writes_local_pngs_and_rejects_real_mode_stub(self):
        previous = os.environ.get("TALECHEMY_IMAGE_PROVIDER")
        try:
            with tempfile.TemporaryDirectory() as folder:
                filename, data = image_service.save_portrait(
                    folder, "Mara", {"hair_color": "Copper"}, art_style="Watercolor storybook"
                )
                self.assertTrue(data.startswith(b"\x89PNG\r\n\x1a\n"))
                self.assertTrue((Path(folder) / filename).exists())

                espresso, _ = image_service.save_portrait(folder, "Mara", {"hair_color": "Espresso"})
                copper, _ = image_service.save_portrait(folder, "Mara", {"hair_color": "Copper"})
                self.assertNotEqual(espresso, copper)
                self.assertNotEqual(espresso, filename)

                panel_name, panel_data = image_service.save_panel(folder, "scene-1", 2, {
                    "description": "A lantern appeared", "art_style": "Manga ink",
                    "mood": "tense", "lighting": "moonlight", "camera": "close-up",
                    "character_count": 1, "variant": 3, "panel_number": 2, "total_panels": 4,
                    "characters": [{"name": "Mara", "visual": {"hair_color": "Copper"}}],
                })
                self.assertTrue(panel_data.startswith(b"\x89PNG\r\n\x1a\n"))
                self.assertTrue((Path(folder) / panel_name).exists())

            os.environ["TALECHEMY_IMAGE_PROVIDER"] = "real"
            with self.assertRaises(RuntimeError):
                image_service.get_image_provider().render_portrait({"name": "Mara"})
        finally:
            if previous is None:
                os.environ.pop("TALECHEMY_IMAGE_PROVIDER", None)
            else:
                os.environ["TALECHEMY_IMAGE_PROVIDER"] = previous

    def test_local_portrait_connects_face_neck_and_shoulders(self):
        visual = {
            "hairstyle": "Soft braid", "hair_length": "Long", "hair_color": "Copper",
            "eye_shape": "Wide", "eye_color": "Amber", "skin_tone": "Golden tan",
            "facial_detail": "Soft freckles", "expression": "Resolute",
            "outfit": "Travel cloak", "accessories": ["Round glasses"],
        }
        data = image_service.render_portrait_png(
            visual, "Mara", "Cartographer", "Watercolor storybook",
            "Quiet", "Soft daylight", "Portrait", 1,
        )
        image = Image.open(io.BytesIO(data)).convert("RGB")
        background = image.getpixel((6, 6))

        def transformed_y(value: int) -> int:
            return int(round((10 + 230 + (value - 230) * 1.08) * (900 / 460)))

        def reads_as_background(pixel) -> bool:
            return sum(abs(a - b) for a, b in zip(pixel, background)) < 30

        center_column = [
            image.getpixel((360, y))
            for y in range(transformed_y(250), transformed_y(345), 8)
        ]
        self.assertTrue(center_column)
        self.assertFalse(any(reads_as_background(pixel) for pixel in center_column))

        neck = image.getpixel((360, transformed_y(280)))
        skin = image_service._rgb(image_service._named_color("Golden tan", image_service.SKIN_TONES, "#D8A982"))
        self.assertLess(sum(abs(a - b) for a, b in zip(neck, skin)), 100)
        self.assertFalse(reads_as_background(image.getpixel((187, transformed_y(350)))))

    def test_generation_modes_route_reports_offline_defaults(self):
        modes = self.client.get("/api/generation/modes").get_json()
        self.assertEqual(modes["llm"], "mock")
        self.assertEqual(modes["image"], "mock")
        self.assertTrue(modes["offline_only"])

    def test_cloudflare_generation_changes_only_requested_image(self):
        source = Image.new("RGB", (32, 32), "#C48A6A")
        buffer = io.BytesIO()
        source.save(buffer, format="PNG")
        payload = json.dumps({
            "success": True,
            "result": {"image": base64.b64encode(buffer.getvalue()).decode("ascii")},
        }).encode("utf-8")

        class FakeResponse(io.BytesIO):
            def __init__(self, body: bytes) -> None:
                super().__init__(body)
                self.headers = {"Content-Type": "application/json"}

        def fake_urlopen(request: object, timeout: float | None = None) -> FakeResponse:
            return FakeResponse(payload)

        env = {
            "TALECHEMY_IMAGE_PROVIDER": "",
            "IMAGE_PROVIDER": "cloudflare",
            "CLOUDFLARE_ACCOUNT_ID": "cf-account",
            "CLOUDFLARE_API_TOKEN": "cf-token",
            "CLOUDFLARE_FALLBACK_TO_MOCK": "1",
        }
        with mock.patch.dict(os.environ, env, clear=False), mock.patch.object(
            image_service.urllib.request, "urlopen", fake_urlopen
        ):
            world = self.create_world("Cloudflare World")
            character = self.client.post(f"/api/worlds/{world['id']}/characters", json={
                "name": "Mara", "role": "Cartographer",
                "visual": {"hair_color": "Copper", "outfit": "Travel cloak"},
            }).get_json()
            first_portrait = self.client.post(f"/api/characters/{character['id']}/portrait/generate", json={})
            self.assertEqual(first_portrait.status_code, 201, first_portrait.get_json())
            first = first_portrait.get_json()
            second = self.client.post(f"/api/characters/{character['id']}/portrait/generate", json={}).get_json()
            self.assertEqual(first["source"], "cloudflare")
            self.assertEqual(second["source"], "cloudflare")
            self.assertNotEqual(first["portrait_url"], second["portrait_url"])
            self.assertNotEqual(first["portrait_path"], second["portrait_path"])
            self.assertNotIn("cf-token", json.dumps(second))

            scene_id = world["chapters"][0]["scenes"][0]["id"]
            generated = self.client.post(f"/api/scenes/{scene_id}/panels/generate", json={"count": 2})
            self.assertEqual(generated.status_code, 201, generated.get_json())
            panels = generated.get_json()
            self.assertTrue(all(panel["source"] == "cloudflare" for panel in panels))
            self.assertTrue(all("?v=" in panel["image_url"] for panel in panels))
            regenerated = self.client.post(f"/api/panels/{panels[0]['id']}/regenerate", json={"variant": 9})
            self.assertEqual(regenerated.status_code, 200, regenerated.get_json())
            result = regenerated.get_json()
            self.assertEqual(result["source"], "cloudflare")
            self.assertNotEqual(result["image_url"], panels[0]["image_url"])
            self.assertNotEqual(result["artwork_path"], panels[0]["artwork_path"])

            after = self.client.get(f"/api/scenes/{scene_id}/panels").get_json()
            self.assertEqual(after[0]["image_url"], result["image_url"])
            self.assertEqual(after[1]["image_url"], panels[1]["image_url"])
            self.assertEqual(after[1]["artwork_path"], panels[1]["artwork_path"])

            repo_root = Path(__file__).resolve().parent.parent
            paths = [repo_root / item["local_path"] for item in [*panels, result, first, second]]
            try:
                self.assertTrue(all(path.exists() and path.read_bytes().startswith(b"\x89PNG") for path in paths))
            finally:
                for path in paths:
                    path.unlink(missing_ok=True)

    def test_cloudflare_api_error_returns_clear_json_error(self):
        env = {
            "TALECHEMY_IMAGE_PROVIDER": "",
            "IMAGE_PROVIDER": "cloudflare",
            "CLOUDFLARE_ACCOUNT_ID": "cf-account",
            "CLOUDFLARE_API_TOKEN": "cf-token",
            "CLOUDFLARE_FALLBACK_TO_MOCK": "0",
        }

        def rate_limited(request: object, timeout: float | None = None) -> None:
            raise urllib.error.HTTPError(
                request.full_url, 429, "Too Many Requests", {},  # type: ignore[attr-defined]
                io.BytesIO(b'{"success":false,"errors":[{"message":"Daily neuron limit reached"}]}'),
            )

        with mock.patch.dict(os.environ, env, clear=False), mock.patch.object(
            image_service.urllib.request, "urlopen", rate_limited
        ):
            world = self.create_world()
            character = self.client.post(f"/api/worlds/{world['id']}/characters", json={"name": "Mara"}).get_json()
            response = self.client.post(f"/api/characters/{character['id']}/portrait/generate", json={})
            self.assertEqual(response.status_code, 502)
            self.assertIn("Daily neuron limit reached", response.get_json()["error"])
            self.assertNotIn("cf-token", json.dumps(response.get_json()))

    def test_character_portrait_generation_and_canvas_drawing_persist_local_files(self):
        world = self.create_world()
        character = self.client.post(f"/api/worlds/{world['id']}/characters", json={
            "name": "Mara Vale", "visual": {"hair_color": "Copper", "hairstyle": "Soft braid"},
        }).get_json()
        repo_root = Path(__file__).resolve().parent.parent
        generated = self.client.post(f"/api/characters/{character['id']}/portrait/generate", json={
            "visual": {"hair_color": "Copper", "hairstyle": "Soft braid", "mood": "Warm"},
            "mood": "Warm", "lighting": "Golden hour", "variant": 2,
        })
        self.assertEqual(generated.status_code, 201, generated.get_json())
        portrait = generated.get_json()
        self.assertTrue(portrait["portrait_url"])
        self.assertIn("?v=", portrait["portrait_url"])
        self.assertIn("flask_app/static/images/characters/", portrait["local_path"])
        self.assertEqual(portrait["portrait_path"], portrait["local_path"])
        stored = next(item for item in self.client.get(f"/api/worlds/{world['id']}").get_json()["characters"] if item["id"] == character["id"])
        self.assertEqual(stored["portrait_path"], portrait["portrait_path"])
        portrait_path = repo_root / portrait["local_path"]

        buffer = io.BytesIO()
        Image.new("RGB", (24, 24), "#FDFCF0").save(buffer, format="PNG")
        data_url = "data:image/png;base64," + base64.b64encode(buffer.getvalue()).decode("ascii")
        drawn = self.client.post(f"/api/characters/{character['id']}/portrait/draw", json={"image": data_url})
        self.assertEqual(drawn.status_code, 201, drawn.get_json())
        drawing = drawn.get_json()
        self.assertIn("?v=", drawing["portrait_url"])
        self.assertEqual(drawing["portrait_path"], drawing["local_path"])
        drawing_path = repo_root / drawing["local_path"]
        try:
            self.assertTrue(portrait_path.exists())
            self.assertTrue(drawing_path.exists())
            self.assertTrue(portrait_path.read_bytes().startswith(b"\x89PNG"))
            self.assertTrue(drawing_path.read_bytes().startswith(b"\x89PNG"))
            self.assertNotEqual(portrait["portrait_upload_id"], drawing["portrait_upload_id"])
        finally:
            portrait_path.unlink(missing_ok=True)
            drawing_path.unlink(missing_ok=True)

    def test_character_reference_lock_blocks_look_changes_until_unlocked(self):
        world = self.create_world()
        character = self.client.post(f"/api/worlds/{world['id']}/characters", json={"name": "Ivo"}).get_json()
        locked = self.client.patch(f"/api/characters/{character['id']}", json={"reference_locked": True})
        self.assertEqual(locked.status_code, 200)
        self.assertTrue(locked.get_json()["reference_locked"])
        blocked = self.client.patch(f"/api/characters/{character['id']}", json={"visual": {"hair_color": "Teal"}})
        self.assertEqual(blocked.status_code, 409)
        blocked_generation = self.client.post(f"/api/characters/{character['id']}/portrait/generate", json={})
        self.assertEqual(blocked_generation.status_code, 409)
        unlocked = self.client.patch(f"/api/characters/{character['id']}", json={"reference_locked": False})
        self.assertEqual(unlocked.status_code, 200)
        allowed = self.client.patch(f"/api/characters/{character['id']}", json={"visual": {"hair_color": "Teal"}})
        self.assertEqual(allowed.status_code, 200)
        self.assertEqual(allowed.get_json()["visual"]["hair_color"], "Teal")

    def test_panel_visual_prompt_and_single_panel_regeneration(self):
        world = self.create_world()
        scene_id = world["chapters"][0]["scenes"][0]["id"]
        self.client.patch(f"/api/scenes/{scene_id}", json={"content": "A lantern appeared. Mara stepped closer."})
        generated = self.client.post(f"/api/scenes/{scene_id}/panels/generate", json={"count": 2})
        self.assertEqual(generated.status_code, 201, generated.get_json())
        panels = generated.get_json()
        self.assertTrue(all(panel["visual_prompt"] for panel in panels))

        repo_root = Path(__file__).resolve().parent.parent
        paths = [repo_root / panel["local_path"] for panel in panels]
        updated = self.client.patch(f"/api/panels/{panels[0]['id']}", json={"visual_prompt": "Close-up of the lantern."})
        self.assertEqual(updated.status_code, 200)
        self.assertEqual(updated.get_json()["visual_prompt"], "Close-up of the lantern.")

        regenerated = self.client.post(f"/api/panels/{panels[0]['id']}/regenerate", json={"variant": 5})
        self.assertEqual(regenerated.status_code, 200, regenerated.get_json())
        result = regenerated.get_json()
        paths.append(repo_root / result["local_path"])
        self.assertNotEqual(result["image_url"], panels[0]["image_url"])
        self.assertEqual(result["visual_prompt"], "Close-up of the lantern.")
        try:
            after = self.client.get(f"/api/scenes/{scene_id}/panels").get_json()
            self.assertEqual([panel["image_url"] for panel in after[1:]], [panel["image_url"] for panel in panels[1:]])
        finally:
            for path in paths:
                path.unlink(missing_ok=True)

    def test_panel_frame_and_overlay_positions_persist(self):
        world = self.create_world()
        scene_id = world["chapters"][0]["scenes"][0]["id"]
        created = self.client.post(f"/api/scenes/{scene_id}/panels", json={"description": "A framed beat"})
        self.assertEqual(created.status_code, 201)
        panel = created.get_json()
        self.assertEqual(panel["aspect_ratio"], "16:9")
        updated = self.client.patch(f"/api/panels/{panel['id']}", json={
            "aspect_ratio": "4:3", "caption_position": "top", "bubble_position": "left",
        })
        self.assertEqual(updated.status_code, 200)
        saved = self.client.get(f"/api/scenes/{scene_id}/panels").get_json()[0]
        self.assertEqual(saved["aspect_ratio"], "4:3")
        self.assertEqual(saved["caption_position"], "top")
        self.assertEqual(saved["bubble_position"], "left")
        webtoon = self.client.patch(f"/api/panels/{panel['id']}", json={"layout": "Vertical Webtoon"})
        self.assertEqual(webtoon.get_json()["aspect_ratio"], "Webtoon")


class TalechemyCloudflareImageTests(unittest.TestCase):
    def set_env(self, values: dict[str, str | None]) -> None:
        previous: dict[str, str | None] = {}
        for key, value in values.items():
            previous[key] = os.environ.get(key)
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value

        def restore() -> None:
            for key, value in previous.items():
                if value is None:
                    os.environ.pop(key, None)
                else:
                    os.environ[key] = value

        self.addCleanup(restore)

    def cloudflare_env(self, **overrides: str) -> None:
        values = {
            "TALECHEMY_IMAGE_PROVIDER": None,
            "IMAGE_PROVIDER": "cloudflare",
            "CLOUDFLARE_ACCOUNT_ID": "cf-account",
            "CLOUDFLARE_API_TOKEN": "cf-token",
            "CLOUDFLARE_FLUX_MODEL": "@cf/black-forest-labs/flux-1-schnell",
            "CLOUDFLARE_FLUX_STEPS": "12",
            "CLOUDFLARE_FALLBACK_TO_MOCK": "1",
        }
        values.update(overrides)
        self.set_env(values)

    def test_provider_modes_and_cloudflare_config_are_clamped(self):
        with mock.patch.dict(os.environ, {
            "TALECHEMY_IMAGE_PROVIDER": "",
            "IMAGE_PROVIDER": "CLOUDFLARE",
            "CLOUDFLARE_ACCOUNT_ID": "cf-account",
            "CLOUDFLARE_API_TOKEN": "cf-token",
            "CLOUDFLARE_FLUX_STEPS": "12",
        }, clear=False):
            self.assertEqual(image_service.generation_mode(), "cloudflare")
            self.assertEqual(image_service.generation_status()["effective_mode"], "cloudflare")
            self.assertEqual(image_service.cloudflare_config()["steps"], 8)
            self.assertIsInstance(image_service.get_image_provider(), image_service.CloudflareImageProvider)

        with mock.patch.dict(os.environ, {
            "TALECHEMY_IMAGE_PROVIDER": "mock",
            "IMAGE_PROVIDER": "cloudflare",
        }, clear=False):
            self.assertEqual(image_service.generation_mode(), "mock")

        with mock.patch.dict(os.environ, {
            "TALECHEMY_IMAGE_PROVIDER": "",
            "IMAGE_PROVIDER": "cloudflare",
            "CLOUDFLARE_ACCOUNT_ID": "",
            "CLOUDFLARE_API_TOKEN": "",
            "CLOUDFLARE_FLUX_STEPS": "-4",
            "CLOUDFLARE_FALLBACK_TO_MOCK": "0",
        }, clear=False):
            self.assertEqual(image_service.cloudflare_config()["steps"], 1)
            self.assertEqual(image_service.effective_generation_mode(), "cloudflare")
            with self.assertRaises(image_service.ImageProviderConfigurationError):
                image_service.get_image_provider()

    def test_prompt_builders_cover_visual_traits_and_ui_overlays(self):
        portrait = image_service.build_portrait_prompt({
            "name": "Mara", "role": "Cartographer", "appearance": "Ink-stained hands",
            "world_title": "Whispering Woods", "world_genre": "Fantasy",
            "art_style": "Ink & wash", "mood": "Warm", "lighting": "Golden hour",
            "camera": "Three-quarter bust", "visual": {
                "hairstyle": "Soft braid", "hair_length": "Long", "hair_color": "Copper",
                "eye_shape": "Wide", "eye_color": "Amber", "skin_tone": "Golden tan",
                "facial_detail": "Freckles", "expression": "Resolute",
                "outfit": "Travel cloak", "accessories": ["Brass compass"],
            },
        })
        for expected in ("Mara", "Cartographer", "Ink-stained hands", "Whispering Woods",
                         "hair color: Copper", "eye color: Amber", "Travel cloak",
                         "Brass compass", "neck meets natural shoulders", "no text"):
            self.assertIn(expected, portrait)

        panel = image_service.build_panel_prompt({
            "description": "Mara finds a hidden map", "action": "She lifts the lantern",
            "setting": "An old tower", "art_style": "Graphic novel", "mood": "Tense",
            "lighting": "Moonlight", "camera": "Low angle", "panel_number": 2,
            "total_panels": 4,
            "characters": [{"name": "Mara", "role": "Cartographer", "appearance": "Ink-stained hands",
                            "visual": {"hair_color": "Copper", "outfit": "Travel cloak"}}],
            "dialogue": "Do not draw this line", "caption": "Or this caption",
        })
        for expected in ("panel 2 of 4", "Mara finds a hidden map", "An old tower",
                         "Low angle", "hair color: Copper", "editable UI overlays",
                         "do not render any text"):
            self.assertIn(expected, panel)
        self.assertNotIn("Do not draw this line", panel)
        self.assertNotIn("Or this caption", panel)

    def test_cloudflare_provider_decodes_base64_and_uses_backend_config(self):
        self.cloudflare_env()
        source = Image.new("RGB", (80, 80), "#C48A6A")
        buffer = io.BytesIO()
        source.save(buffer, format="PNG")
        encoded = base64.b64encode(buffer.getvalue()).decode("ascii")
        payload = json.dumps({"success": True, "result": {"image": encoded}}).encode("utf-8")
        captured: dict[str, object] = {}

        class FakeResponse(io.BytesIO):
            def __init__(self, body: bytes) -> None:
                super().__init__(body)
                self.headers = {"Content-Type": "application/json"}

        def fake_urlopen(request: object, timeout: float | None = None) -> FakeResponse:
            captured["url"] = request.full_url  # type: ignore[attr-defined]
            captured["authorization"] = request.get_header("Authorization")  # type: ignore[attr-defined]
            captured["body"] = json.loads(request.data.decode("utf-8"))  # type: ignore[attr-defined]
            captured["timeout"] = timeout
            return FakeResponse(payload)

        original = image_service.urllib.request.urlopen
        image_service.urllib.request.urlopen = fake_urlopen
        try:
            data = image_service.CloudflareImageProvider().render_portrait({
                "name": "Mara", "role": "Cartographer", "art_style": "Ink & wash",
                "visual": {"hair_color": "Copper", "outfit": "Travel cloak"},
            })
        finally:
            image_service.urllib.request.urlopen = original

        self.assertTrue(data.startswith(b"\x89PNG\r\n\x1a\n"))
        self.assertEqual(Image.open(io.BytesIO(data)).size, (720, 900))
        self.assertEqual(
            captured["url"],
            "https://api.cloudflare.com/client/v4/accounts/cf-account/ai/run/@cf/black-forest-labs/flux-1-schnell",
        )
        self.assertEqual(captured["authorization"], "Bearer cf-token")
        self.assertEqual(captured["body"]["steps"], 8)
        self.assertIn("Mara", captured["body"]["prompt"])
        self.assertNotIn("cf-token", json.dumps(image_service.generation_status()))

    def test_cloudflare_falls_back_to_mock_for_missing_credentials_and_api_errors(self):
        self.cloudflare_env(CLOUDFLARE_ACCOUNT_ID="", CLOUDFLARE_API_TOKEN="")
        provider = image_service.get_image_provider()
        self.assertIsInstance(provider, image_service.MockImageProvider)
        self.assertTrue(provider.render_portrait({"name": "Mara"}).startswith(b"\x89PNG"))

        self.cloudflare_env()
        captured: dict[str, object] = {}

        def rate_limited(request: object, timeout: float | None = None) -> None:
            captured["url"] = request.full_url  # type: ignore[attr-defined]
            raise urllib.error.HTTPError(
                request.full_url, 429, "Too Many Requests", {},  # type: ignore[attr-defined]
                io.BytesIO(b'{"success":false,"errors":[{"message":"Daily neuron limit reached"}]}'),
            )

        original = image_service.urllib.request.urlopen
        image_service.urllib.request.urlopen = rate_limited
        try:
            data = image_service.CloudflareImageProvider().render_panel({
                "description": "A lantern appeared", "art_style": "Ink & wash",
            })
        finally:
            image_service.urllib.request.urlopen = original

        self.assertTrue(data.startswith(b"\x89PNG"))
        self.assertEqual(Image.open(io.BytesIO(data)).size, (960, 640))
        self.assertIn("/ai/run/", str(captured["url"]))


class TalechemyAuthTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        root = Path(self.temporary.name)
        app.config.update(
            TESTING=True,
            SECRET_KEY="test-only-secret",
            DATABASE=str(root / "test.sqlite3"),
            UPLOAD_FOLDER=str(root / "uploads"),
        )
        init_database(app.config["DATABASE"])
        self.client = app.test_client()

    def tearDown(self):
        app.config["TESTING"] = True
        self.temporary.cleanup()

    def register(self, client, identity="author@example.com", name="Mara Ellery", **extra):
        payload = {
            "display_name": name,
            "identity": identity,
            "password": "correct-horse",
            "remember": True,
            "default_theme": "light",
        }
        payload.update(extra)
        return client.post("/api/auth/register", json=payload)

    def test_register_hashes_password_and_seeds_author_defaults(self):
        response = self.register(self.client)
        self.assertEqual(response.status_code, 201, response.get_json())
        data = response.get_json()
        self.assertEqual(data["user"]["display_name"], "Mara Ellery")
        self.assertEqual(data["project"]["settings"]["author_name"], "Mara Ellery")
        self.assertEqual(data["project"]["settings"]["theme"], "light")
        with database.connect(app.config["DATABASE"]) as db:
            row = db.execute("SELECT password_hash FROM users WHERE email = ?", ("author@example.com",)).fetchone()
        self.assertIsNotNone(row)
        self.assertNotEqual(row["password_hash"], "correct-horse")
        self.assertNotIn("correct-horse", row["password_hash"])
        bootstrap = self.client.get("/api/bootstrap").get_json()
        self.assertEqual(bootstrap["user"]["display_name"], "Mara Ellery")

    def test_registration_validation_and_login_errors(self):
        self.assertEqual(self.register(self.client).status_code, 201)
        duplicate = self.register(self.client, name="Someone Else")
        self.assertEqual(duplicate.status_code, 409, duplicate.get_json())
        short = self.register(self.client, identity="short@example.com", password="tiny")
        self.assertEqual(short.status_code, 400, short.get_json())
        invalid = self.register(self.client, identity="not an email!", password="long-enough")
        self.assertEqual(invalid.status_code, 400, invalid.get_json())
        wrong = self.client.post("/api/auth/login", json={"identity": "author@example.com", "password": "wrong-password"})
        self.assertEqual(wrong.status_code, 401, wrong.get_json())
        missing = self.client.post("/api/auth/login", json={"identity": "nobody@example.com", "password": "long-enough"})
        self.assertEqual(missing.status_code, 401, missing.get_json())

    def test_login_logout_status_and_quick_switch_profiles(self):
        registered = self.register(self.client).get_json()
        self.assertTrue(self.client.get("/api/auth/status").get_json()["authenticated"])
        profiles = self.client.get("/api/auth/profiles").get_json()
        self.assertEqual([profile["email"] for profile in profiles], ["author@example.com"])
        logout = self.client.post("/api/auth/logout", json={})
        self.assertEqual(logout.status_code, 200)
        self.assertFalse(self.client.get("/api/auth/status").get_json()["authenticated"])
        signed_in = self.client.post("/api/auth/login", json={"identity": "AUTHOR@example.com", "password": "correct-horse", "remember": False})
        self.assertEqual(signed_in.status_code, 200, signed_in.get_json())
        self.assertEqual(signed_in.get_json()["user"]["id"], registered["user"]["id"])
        self.assertEqual(signed_in.get_json()["project"]["id"], registered["project"]["id"])
        self.assertEqual(self.client.get("/api/auth/status").get_json()["user"]["id"], registered["user"]["id"])

    def test_every_login_is_saved_with_audit_details(self):
        registered = self.register(self.client).get_json()
        user_id = registered["user"]["id"]
        self.assertIsNotNone(registered["user"]["last_login_at"])

        self.assertEqual(self.client.post("/api/auth/logout", json={}).status_code, 200)
        wrong = self.client.post("/api/auth/login", json={"identity": "author@example.com", "password": "wrong-password"})
        self.assertEqual(wrong.status_code, 401, wrong.get_json())
        signed_in = self.client.post("/api/auth/login", json={"identity": "AUTHOR@example.com", "password": "correct-horse"})
        self.assertEqual(signed_in.status_code, 200, signed_in.get_json())
        newest_login = signed_in.get_json()["user"]["last_login_at"]

        history = self.client.get("/api/auth/logins")
        self.assertEqual(history.status_code, 200, history.get_json())
        events = history.get_json()
        self.assertEqual([(event["method"], event["success"]) for event in events], [("password", 1), ("password", 0), ("register", 1)])
        self.assertTrue(all(event["identity"] for event in events))
        self.assertEqual(events[0]["created_at"], newest_login)

        with database.connect(app.config["DATABASE"]) as db:
            stored = db.execute("SELECT user_id, success FROM login_events WHERE user_id = ? ORDER BY created_at DESC, rowid DESC", (user_id,)).fetchall()
            author = db.execute("SELECT last_login_at FROM users WHERE id = ?", (user_id,)).fetchone()
        self.assertEqual(len(stored), 3)
        self.assertEqual(stored[0]["user_id"], user_id)
        self.assertEqual(author["last_login_at"], newest_login)

        self.assertEqual(self.client.post("/api/auth/logout", json={}).status_code, 200)
        demo = self.client.post("/api/auth/demo", json={"remember": True})
        self.assertEqual(demo.status_code, 200, demo.get_json())
        with database.connect(app.config["DATABASE"]) as db:
            demo_event = db.execute("SELECT method, success FROM login_events WHERE user_id = ? ORDER BY rowid DESC LIMIT 1", (demo.get_json()["user"]["id"],)).fetchone()
        self.assertEqual((demo_event["method"], demo_event["success"]), ("demo", 1))

    def test_sessions_are_server_side_and_survive_a_restart(self):
        registered = self.register(self.client).get_json()
        user_id = registered["user"]["id"]
        cookie = self.client.get_cookie("session")
        self.assertIsNotNone(cookie)
        self.assertNotIn(user_id, cookie.value)

        with database.connect(app.config["DATABASE"]) as db:
            stored = db.execute("SELECT data_json, permanent FROM auth_sessions").fetchall()
        self.assertEqual(len(stored), 1)
        self.assertEqual(stored[0]["permanent"], 1)
        self.assertIn(user_id, stored[0]["data_json"])

        # A fresh client only has the browser cookie, like a restarted server.
        restarted = app.test_client()
        restarted.set_cookie("session", cookie.value, domain="localhost")
        status = restarted.get("/api/auth/status")
        self.assertEqual(status.status_code, 200)
        self.assertTrue(status.get_json()["authenticated"])
        self.assertEqual(status.get_json()["user"]["id"], user_id)

        self.assertEqual(restarted.post("/api/auth/logout", json={}).status_code, 200)
        with database.connect(app.config["DATABASE"]) as db:
            remaining = db.execute("SELECT COUNT(*) FROM auth_sessions").fetchone()[0]
        self.assertEqual(remaining, 0)
        self.assertFalse(self.client.get("/api/auth/status").get_json()["authenticated"])

    def test_demo_sign_in_claims_legacy_demo_worlds(self):
        legacy = self.client.get("/api/bootstrap").get_json()["project"]["id"]
        world = self.client.post("/api/worlds", json={"title": "Legacy Local World", "genre": "Fantasy"}).get_json()
        demo = self.client.post("/api/auth/demo", json={"remember": True})
        self.assertEqual(demo.status_code, 200, demo.get_json())
        data = demo.get_json()
        self.assertEqual(data["user"]["display_name"], "Local Demo Author")
        self.assertEqual(data["project"]["id"], legacy)
        self.assertEqual(self.client.get("/api/bootstrap").get_json()["worlds"][0]["id"], world["id"])
        with database.connect(app.config["DATABASE"]) as db:
            row = db.execute("SELECT password_hash FROM users WHERE email = ?", ("demo@talech.my",)).fetchone()
        self.assertIsNotNone(row)
        self.assertNotEqual(row["password_hash"], "")
        self.assertTrue(self.client.post("/api/auth/demo", json={}).get_json()["authenticated"])

    def test_profile_update_password_change_and_avatar(self):
        registered = self.register(self.client).get_json()
        updated = self.client.patch("/api/auth/profile", json={
            "display_name": "Ivo of the Atlas",
            "email": "ivo@example.com",
            "author_role": "Inkkeeper",
            "bio": "Maps, moonlight, and margins.",
            "default_theme": "dark",
        })
        self.assertEqual(updated.status_code, 200, updated.get_json())
        data = updated.get_json()
        self.assertEqual(data["user"]["display_name"], "Ivo of the Atlas")
        self.assertEqual(data["user"]["bio"], "Maps, moonlight, and margins.")
        self.assertEqual(data["settings"]["author_name"], "Ivo of the Atlas")
        self.assertEqual(data["settings"]["theme"], "dark")
        self.assertEqual(self.client.get("/api/bootstrap").get_json()["project"]["settings"]["author_name"], "Ivo of the Atlas")

        rejected = self.client.patch("/api/auth/profile", json={"current_password": "nope", "new_password": "new-passphrase"})
        self.assertEqual(rejected.status_code, 403, rejected.get_json())
        changed = self.client.patch("/api/auth/profile", json={"current_password": "correct-horse", "new_password": "new-passphrase"})
        self.assertEqual(changed.status_code, 200, changed.get_json())
        self.assertEqual(self.client.post("/api/auth/logout", json={}).status_code, 200)
        signed_in = self.client.post("/api/auth/login", json={"identity": "ivo@example.com", "password": "new-passphrase"})
        self.assertEqual(signed_in.status_code, 200, signed_in.get_json())
        self.assertEqual(signed_in.get_json()["user"]["id"], registered["user"]["id"])

        image = Image.new("RGB", (48, 48), (224, 215, 255))
        buffer = io.BytesIO()
        image.save(buffer, format="PNG")
        avatar = self.client.post("/api/auth/avatar", json={"image": "data:image/png;base64," + base64.b64encode(buffer.getvalue()).decode("ascii")})
        self.assertEqual(avatar.status_code, 200, avatar.get_json())
        avatar_url = avatar.get_json()["avatar_url"]
        self.assertTrue(avatar_url.startswith(f"/api/avatars/{registered['user']['id']}"))
        self.assertEqual(self.client.get("/api/bootstrap").get_json()["user"]["avatar_url"], avatar_url)
        avatar_response = self.client.get(avatar_url)
        self.assertEqual(avatar_response.status_code, 200)
        self.assertEqual(avatar_response.data, buffer.getvalue())
        avatar_response.close()
        with database.connect(app.config["DATABASE"]) as db:
            stored_avatar = db.execute("SELECT content_type, data FROM user_avatars WHERE user_id = ?", (registered["user"]["id"],)).fetchone()
        self.assertEqual(stored_avatar["content_type"], "image/png")
        self.assertEqual(bytes(stored_avatar["data"]), buffer.getvalue())
        invalid = self.client.post("/api/auth/avatar", json={"image": "data:text/plain;base64,eA=="})
        self.assertEqual(invalid.status_code, 400, invalid.get_json())

    def test_project_ownership_isolated_between_authors(self):
        client_a = app.test_client()
        legacy_a = client_a.get("/api/bootstrap").get_json()["project"]["id"]
        world = client_a.post("/api/worlds", json={"title": "Mara's World", "genre": "Fantasy"}).get_json()
        first = self.register(client_a, identity="mara@example.com", name="Mara")
        self.assertEqual(first.get_json()["project"]["id"], legacy_a)

        client_b = app.test_client()
        client_b.get("/api/bootstrap")
        second = self.register(client_b, identity="ivo@example.com", name="Ivo", import_legacy=False)
        self.assertEqual(second.status_code, 201, second.get_json())
        self.assertEqual(client_b.get("/api/bootstrap").get_json()["worlds"], [])
        self.assertEqual(client_b.get(f"/api/worlds/{world['id']}").status_code, 404)
        with client_b.session_transaction() as author_b:
            author_b["project_id"] = legacy_a
        recovered = client_b.get("/api/bootstrap")
        self.assertEqual(recovered.status_code, 200, recovered.get_json())
        self.assertNotEqual(recovered.get_json()["project"]["id"], legacy_a)
        self.assertEqual(recovered.get_json()["worlds"], [])

    def test_unauthenticated_visitor_is_sent_to_login(self):
        previous = app.config["TESTING"]
        app.config["TESTING"] = False
        try:
            visitor = app.test_client()
            root = visitor.get("/")
            self.assertEqual(root.status_code, 302)
            self.assertEqual(root.headers["Location"], "/login")
            self.assertEqual(visitor.get("/login").status_code, 200)
            self.assertEqual(visitor.get("/api/bootstrap").status_code, 401)
            self.assertEqual(visitor.get("/api/settings").status_code, 401)
        finally:
            app.config["TESTING"] = previous


class TalechemyTursoSyncTests(unittest.TestCase):
    def test_sync_copies_local_files_and_can_be_repeated(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "source.sqlite3"
            target = root / "target.sqlite3"
            upload_root = root / "uploads"
            init_database(source)
            init_database(target)

            image = b"\x89PNG\r\n\x1a\nlegacy-image"
            stored = upload_root / "project-1" / "upload-1.png"
            stored.parent.mkdir(parents=True)
            stored.write_bytes(image)
            with sqlite3.connect(source) as db:
                db.execute(
                    "INSERT INTO users (id, display_name, email, password_hash, created_at, updated_at) "
                    "VALUES ('user-1', 'Mara', 'mara@example.com', 'hash', 'now', 'now')"
                )
                db.execute(
                    "INSERT INTO projects (id, user_id, name, created_at, updated_at) "
                    "VALUES ('project-1', 'user-1', 'Workspace', 'now', 'now')"
                )
                db.execute(
                    "INSERT INTO uploads (id, project_id, stored_name, original_name, content_type, byte_size, created_at) "
                    "VALUES ('upload-1', 'project-1', 'upload-1.png', 'upload.png', 'image/png', ?, 'now')",
                    (len(image),),
                )
                db.execute(
                    "INSERT INTO worlds (id, project_id, title, cover_upload_id, created_at, updated_at) "
                    "VALUES ('world-1', 'project-1', 'Mara''s World', 'upload-1', 'now', 'now')"
                )

            with database.connect(target) as remote:
                copied = sync_to_turso.sync_database(source, remote, upload_root)
            self.assertEqual(copied["uploads"], 1)
            with database.connect(target) as db:
                copied_upload = db.execute("SELECT data FROM uploads WHERE id = 'upload-1'").fetchone()
                copied_world = db.execute("SELECT title FROM worlds WHERE id = 'world-1'").fetchone()
            self.assertEqual(bytes(copied_upload["data"]), image)
            self.assertEqual(copied_world["title"], "Mara's World")

            with sqlite3.connect(source) as db:
                db.execute("UPDATE users SET display_name = 'Mara Venn' WHERE id = 'user-1'")
            with database.connect(target) as remote:
                sync_to_turso.sync_database(source, remote, upload_root)
            with database.connect(target) as db:
                rows = db.execute("SELECT COUNT(*) FROM users").fetchone()[0]
                renamed = db.execute("SELECT display_name FROM users WHERE id = 'user-1'").fetchone()
            self.assertEqual(rows, 1)
            self.assertEqual(renamed["display_name"], "Mara Venn")


class TalechemyDatabaseBackendTests(unittest.TestCase):
    def test_turso_connection_is_selected_only_when_configured(self):
        class FakeConnection:
            def __init__(self):
                self.row_factory = None
                self.statements = []
                self.commits = 0
                self.closes = 0

            def execute(self, statement, parameters=()):
                self.statements.append(statement)
                return mock.Mock(fetchone=lambda: None)

            def commit(self):
                self.commits += 1

            def rollback(self):
                raise AssertionError("No rollback expected")

            def close(self):
                self.closes += 1

        connection = FakeConnection()
        calls = {}

        def fake_connect(url, *, auth_token=None):
            calls["url"] = url
            calls["token"] = auth_token
            return connection

        fake_driver = mock.Mock(connect=fake_connect)
        with mock.patch.dict(os.environ, {"TURSO_DATABASE_URL": "libsql://talechemy.turso.io", "TURSO_AUTH_TOKEN": "secret-token"}):
            with mock.patch.object(database, "turso_serverless", fake_driver):
                with database.connect("/tmp/ignored.sqlite3") as db:
                    self.assertIs(db, connection)
        self.assertEqual(calls, {"url": "libsql://talechemy.turso.io", "token": "secret-token"})
        self.assertIs(connection.row_factory, database._remote_row_factory)
        self.assertIn("PRAGMA foreign_keys = ON", connection.statements)
        self.assertEqual((connection.commits, connection.closes), (1, 1))

    def test_remote_rows_support_names_indexes_and_dict_conversion(self):
        class FakeRow:
            def keys(self):
                return ["id", "name", "count"]

            def __iter__(self):
                return iter(("row-1", "Mara", 4))

        row = database._remote_row_factory(mock.Mock(description=None), FakeRow())
        self.assertEqual(row["id"], "row-1")
        self.assertEqual(row[1], "Mara")
        self.assertEqual(dict(row), {"id": "row-1", "name": "Mara", "count": 4})


if __name__ == "__main__":
    unittest.main()
