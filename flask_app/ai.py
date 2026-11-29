"""Compatibility wrapper around the swappable language-model service.

Routes keep calling ``generate()`` and receive plain strings, while all mock or
real generation logic lives in ``services/llm_service.py``. Nothing here writes
to manuscript text; the browser only inserts a suggestion after an explicit
accept/edit decision.
"""

from __future__ import annotations

import sys
from pathlib import Path
from typing import Any

_REPO_ROOT = Path(__file__).resolve().parent.parent
if str(_REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(_REPO_ROOT))

from services.llm_service import build_context_summary, generate_suggestions  # noqa: E402

TOOLS = [
    "Brainstorm",
    "Plot alternatives",
    "Twist",
    "Conflict",
    "Dialogue",
    "Continue scene",
    "Rewrite selection",
    "Improve description",
    "Summarize chapter",
    "Scene description",
    "Character help",
    "Relationship progression",
]


def generate(
    feature: str,
    world: dict[str, Any],
    scene: dict[str, Any] | None,
    characters: list[dict[str, Any]],
    relationships: list[dict[str, Any]],
    selection: str = "",
    variant: int = 0,
    count: int = 3,
    chapter_scenes: list[dict[str, Any]] | None = None,
) -> list[str]:
    """Return grounded suggestions through the configured provider."""

    by_id = {str(item.get("id")): item.get("name", "") for item in characters}
    grounded_relationships = []
    for relation in relationships or []:
        grounded_relationships.append({
            "source_name": by_id.get(str(relation.get("from_character_id")), "a character"),
            "target_name": by_id.get(str(relation.get("to_character_id")), "another character"),
            "type": relation.get("relationship_type") or "bond",
            "description": relation.get("notes") or "",
        })
    context = build_context_summary(
        world,
        scene,
        characters,
        grounded_relationships,
        str((scene or {}).get("content") or ""),
        selection,
    )
    if feature == "Summarize chapter" and chapter_scenes:
        context["scene_text"] = " | ".join(
            f"{item.get('title', 'Untitled')}: {item.get('content', '')}" for item in chapter_scenes[:8]
        )[:2400]
    result = generate_suggestions({
        "tool": feature,
        "context": context,
        "selection": selection,
        "variant": variant,
        "count": count,
    })
    options = [str(item) for item in result.get("options", []) if str(item).strip()]
    return options or ["Look again at the saved details and ask what matters most here."]
