"""Compatibility wrapper around the swappable local image service.

Flask routes still import ``render_panel`` from this module. The actual Pillow
renderer, provider selection, and file helpers live in
``services/image_service.py`` so they can be swapped without touching routes.
"""

from __future__ import annotations

import re
import sys
from pathlib import Path
from typing import Any

_REPO_ROOT = Path(__file__).resolve().parent.parent
if str(_REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(_REPO_ROOT))

from services.image_service import PALETTES, render_panel_png  # noqa: E402

__all__ = ["render_panel", "description_from_scene", "PALETTES"]


def render_panel(
    description: str,
    art_style: str = "",
    mood: str = "",
    lighting: str = "",
    camera: str = "",
    character_count: int = 0,
    variant: int = 0,
    webtoon: bool = False,
    characters: list[dict[str, Any]] | None = None,
    setting: str = "",
    action: str = "",
) -> bytes:
    return render_panel_png(
        description,
        art_style,
        mood,
        lighting,
        camera,
        character_count,
        variant,
        webtoon,
        characters,
        setting,
        action,
    )


def description_from_scene(content: str, index: int, total: int) -> str:
    """Derive a concise panel brief from the author's own scene text."""

    sentences = [part.strip() for part in re.split(r"(?<=[.!?])\s+", (content or "").strip()) if part.strip()]
    if not sentences:
        return "An empty page, waiting for the first image."
    if total <= 1:
        return sentences[0]
    return sentences[min(index, len(sentences) - 1)]
