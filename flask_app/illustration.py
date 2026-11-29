"""Local panel illustration generator.

No external image provider or API key is required. Rendered panels are
deterministic sketches derived from the author's own panel notes and saved to
disk by the upload layer. They are visual drafts, not a claim of AI imagery.
"""

from __future__ import annotations

import hashlib
import io
import random
import re
from typing import Any

from PIL import Image, ImageDraw, ImageFilter

PALETTES = [
    ("#E0D7FF", "#FFD8BE", "#D4F1F4", "#3D3B50"),
    ("#FDFCF0", "#D4F1F4", "#E0D7FF", "#4A3B34"),
    ("#FFD8BE", "#E0D7FF", "#F6C9C9", "#2E3440"),
    ("#D4F1F4", "#C8D7FF", "#FFF0D4", "#3D3B50"),
]


def _rgb(value: str) -> tuple[int, int, int]:
    value = value.lstrip("#")
    return tuple(int(value[index : index + 2], 16) for index in (0, 2, 4))


def _seed(*parts: Any) -> int:
    text = "|".join(str(part) for part in parts)
    return int(hashlib.sha256(text.encode("utf-8")).hexdigest()[:12], 16)


def _mood_palette(mood: str, art_style: str, seed: int) -> tuple[tuple[int, int, int], ...]:
    text = f"{mood} {art_style}".lower()
    if any(word in text for word in ("warm", "gold", "sun", "hope", "joy")):
        index = 2
    elif any(word in text for word in ("dark", "night", "grim", "tense", "fear", "mystery")):
        index = 3
    elif any(word in text for word in ("calm", "soft", "gentle", "mint", "quiet")):
        index = 1
    else:
        index = seed % len(PALETTES)
    return tuple(_rgb(color) for color in PALETTES[index])


def render_panel(
    description: str,
    art_style: str = "",
    mood: str = "",
    lighting: str = "",
    camera: str = "",
    character_count: int = 0,
    variant: int = 0,
    webtoon: bool = False,
) -> bytes:
    seed = _seed(description, art_style, mood, lighting, camera, variant)
    rng = random.Random(seed)
    palette = _mood_palette(mood, art_style, seed)
    width, height = (720, 1080) if webtoon else (960, 640)
    image = Image.new("RGB", (width, height), palette[0])
    base_draw = ImageDraw.Draw(image)

    # Soft vertical wash, like watercolor paper catching light.
    for y in range(height):
        mix = y / max(1, height - 1) * 0.78
        tint = tuple(int(palette[0][i] * (1 - mix) + palette[1][i] * mix) for i in range(3))
        base_draw.line((0, y, width, y), fill=tint)

    wash = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    draw = ImageDraw.Draw(wash)

    # Landscape bands give each panel a distinct composition.
    horizon = int(height * rng.uniform(0.48, 0.68))
    for layer in range(4):
        shade = palette[2] if layer % 2 == 0 else palette[1]
        alpha = 40 + layer * 18
        top = horizon - 40 + layer * 26
        points = [(0, height), (0, top)]
        for x in range(0, width + 40, 40):
            points.append((x, top + int(rng.uniform(-34, 34))))
        points.append((width, height))
        draw.polygon(points, fill=(*shade, alpha))

    # A light source and a few floating forms for depth.
    glow_x = int(width * rng.uniform(0.18, 0.82))
    glow_y = int(height * rng.uniform(0.12, 0.38))
    radius = int(min(width, height) * rng.uniform(0.16, 0.28))
    draw.ellipse((glow_x - radius, glow_y - radius, glow_x + radius, glow_y + radius), fill=(*palette[1], 90))
    for _ in range(14):
        x = rng.randint(0, width)
        y = rng.randint(0, max(1, horizon))
        size = rng.randint(6, 26)
        draw.ellipse((x - size, y - size, x + size, y + size), fill=(*palette[2], rng.randint(18, 55)))

    # Character silhouettes are keyed to the saved references, not to guessed faces.
    for index in range(min(4, character_count)):
        center = int(width * (0.22 + index * 0.19))
        ground = int(height * rng.uniform(0.72, 0.9))
        body_w = int(width * rng.uniform(0.05, 0.08))
        body_h = int(height * rng.uniform(0.18, 0.26))
        ink = (*palette[3], 210)
        draw.ellipse((center - body_w // 2, ground - body_h - body_w, center + body_w // 2, ground - body_h), fill=ink)
        draw.polygon(
            [
                (center - body_w // 2, ground - body_h),
                (center + body_w // 2, ground - body_h),
                (center + body_w, ground),
                (center - body_w, ground),
            ],
            fill=ink,
        )

    wash = wash.filter(ImageFilter.GaussianBlur(radius=max(2, width // 220)))
    image = Image.alpha_composite(image.convert("RGBA"), wash).convert("RGB")

    # A soft frame keeps the panel readable in both grid and webtoon previews.
    frame = ImageDraw.Draw(image)
    frame.rounded_rectangle((10, 10, width - 10, height - 10), radius=18, outline=palette[3], width=3)

    output = io.BytesIO()
    image.save(output, format="PNG", optimize=True)
    return output.getvalue()


def description_from_scene(content: str, index: int, total: int) -> str:
    """Derive a concise panel brief from the author's own scene text."""
    sentences = [part.strip() for part in re.split(r"(?<=[.!?])\s+", (content or "").strip()) if part.strip()]
    if not sentences:
        return "An empty page, waiting for the first image."
    if total <= 1:
        return sentences[0]
    position = min(index, len(sentences) - 1)
    return sentences[position]
