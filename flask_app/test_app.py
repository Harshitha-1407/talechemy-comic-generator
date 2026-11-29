from __future__ import annotations

import sqlite3
import tempfile
import unittest
from pathlib import Path

import database
from database import init_database
from illustration import render_panel
from server import app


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

    def test_panel_generation_regeneration_and_image_export(self):
        world = self.create_world()
        scene_id = world["chapters"][0]["scenes"][0]["id"]
        self.client.patch(f"/api/scenes/{scene_id}", json={"content": "A lantern appeared. Mara stepped closer. The map went still."})
        response = self.client.post(f"/api/scenes/{scene_id}/panels/generate", json={"count": 3})
        self.assertEqual(response.status_code, 201)
        panels = response.get_json()
        self.assertEqual(len(panels), 3)
        self.assertTrue(all(panel["image_url"] for panel in panels))
        regenerated = self.client.post(f"/api/panels/{panels[0]['id']}/regenerate", json={"variant": 7})
        self.assertEqual(regenerated.status_code, 200)
        self.assertNotEqual(regenerated.get_json()["image_url"], panels[0]["image_url"])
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
                panel = db.execute("SELECT setting, action, character_refs_json FROM panels WHERE id = 'panel1'").fetchone()
                relation = db.execute("SELECT direction, strength, color, progression_json FROM relationships WHERE id = 'bond1'").fetchone()
            finally:
                db.close()
            self.assertEqual(tuple(panel), ("", "", "[]"))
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


if __name__ == "__main__":
    unittest.main()
