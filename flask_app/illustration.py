"""Local panel illustration generator.

No external image provider or API key is required. Rendered panels are
deterministic sketches derived from the author's own panel notes and saved
character references. They are visual drafts, not a claim of AI imagery.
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

HAIR_COLORS = {
    "Espresso": "#4b352e",
    "Chestnut": "#89553c",
    "Copper": "#bd7351",
    "Silver ash": "#a9a6ae",
}
EYE_COLORS = {
    "Moss green": "#71816b",
    "Hazel": "#a8794d",
    "Storm blue": "#758da2",
    "Warm brown": "#684b3d",
}
SKIN_TONES = {
    "Warm umber": "#a86f55",
    "Golden tan": "#cb9673",
    "Olive": "#b58e70",
    "Rose beige": "#d6ad9b",
}
OUTFIT_COLORS = {
    "Field coat": "#6c7160",
    "Travel cloak": "#555f78",
    "Market dress": "#b46f78",
}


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


def _character_color(character: dict[str, Any], key: str, choices: dict[str, str], fallback: str) -> tuple[int, int, int]:
    visual = character.get("visual") if isinstance(character.get("visual"), dict) else {}
    selected = str(visual.get(key) or "")
    appearance = str(character.get("appearance") or "")
    if selected in choices:
        return _rgb(choices[selected])
    lowered = appearance.lower()
    for name, value in choices.items():
        if name.lower() in lowered:
            return _rgb(value)
    return _rgb(fallback)


def _draw_characters(
    image: Image.Image,
    characters: list[dict[str, Any]],
    count: int,
    seed: int,
    palette: tuple[tuple[int, int, int], ...],
) -> None:
    """Draw referenced characters using their saved, stable visual attributes."""
    draw = ImageDraw.Draw(image)
    rng = random.Random(seed + 101)
    width, height = image.size
    references = list(characters[:4]) if characters else [{} for _ in range(min(4, max(0, count)))]
    if not references:
        return

    spacing = 0.52 / max(1, len(references) - 1) if len(references) > 1 else 0
    for index, character in enumerate(references):
        center = int(width * (0.24 + index * spacing))
        ground = int(height * rng.uniform(0.7, 0.86))
        head_radius = int(width * rng.uniform(0.031, 0.042))
        head_y = ground - int(height * rng.uniform(0.16, 0.22))
        body_width = int(head_radius * 1.9)
        body_top = head_y + head_radius

        skin = _character_color(character, "skin_tone", SKIN_TONES, "#a86f55")
        hair = _character_color(character, "hair_color", HAIR_COLORS, "#4b352e")
        outfit = _character_color(character, "outfit", OUTFIT_COLORS, "#6c7160")
        eye = _character_color(character, "eye_color", EYE_COLORS, "#71816b")
        visual = character.get("visual") if isinstance(character.get("visual"), dict) else {}

        # Shoulders and torso use the saved outfit colour.
        draw.polygon(
            [
                (center - body_width, ground),
                (center - body_width // 2, body_top),
                (center + body_width // 2, body_top),
                (center + body_width, ground),
            ],
            fill=outfit,
            outline=palette[3],
        )
        draw.line((center, body_top, center, ground), fill=palette[3], width=2)

        # Head, hair cap and eyes stay consistent across panels and regenerations.
        draw.ellipse(
            (center - head_radius, head_y - head_radius, center + head_radius, head_y + head_radius),
            fill=skin,
            outline=palette[3],
            width=2,
        )
        draw.ellipse(
            (center - head_radius - 3, head_y - head_radius - 8, center + head_radius + 3, head_y - head_radius // 3),
            fill=hair,
        )
        if visual.get("hair_length") == "Long":
            draw.rectangle((center - head_radius - 5, head_y - 8, center - head_radius + 2, ground - int(height * 0.05)), fill=hair)
            draw.rectangle((center + head_radius - 2, head_y - 8, center + head_radius + 5, ground - int(height * 0.05)), fill=hair)
        elif visual.get("hair_length") == "Short":
            draw.ellipse((center - head_radius - 2, head_y - head_radius - 6, center + head_radius + 2, head_y - head_radius // 2), fill=hair)

        eye_offset = max(4, head_radius // 3)
        eye_size = max(3, head_radius // 5)
        for direction in (-1, 1):
            x = center + direction * eye_offset
            draw.ellipse((x - eye_size, head_y - 2, x + eye_size, head_y + eye_size), fill="#fffdf5", outline=palette[3], width=1)
            draw.ellipse((x - eye_size // 2, head_y, x + eye_size // 2, head_y + eye_size - 1), fill=eye)

        accessories = visual.get("accessories") if isinstance(visual.get("accessories"), list) else []
        if "Round glasses" in accessories:
            for direction in (-1, 1):
                x = center + direction * eye_offset
                draw.ellipse((x - eye_size - 3, head_y - 5, x + eye_size + 3, head_y + eye_size + 3), outline=palette[3], width=2)
            draw.line((center - eye_offset + eye_size, head_y, center + eye_offset - eye_size, head_y), fill=palette[3], width=2)
        if "Star pin" in accessories:
            draw.ellipse((center + body_width // 2, body_top + 18, center + body_width // 2 + 10, body_top + 28), fill="#e6c37a")
        if "Brass compass" in accessories:
            draw.ellipse((center - body_width // 2 - 8, body_top + 20, center - body_width // 2 + 2, body_top + 30), fill="#d8b26b", outline=palette[3], width=1)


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
    character_fingerprint = [
        {
            "name": item.get("name"),
            "visual": item.get("visual"),
            "appearance": item.get("appearance"),
        }
        for item in (characters or [])
    ]
    seed = _seed(description, art_style, mood, lighting, camera, setting, action, variant, character_fingerprint)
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

    # Landscape bands give each panel a distinct composition. Setting and action
    # influence the seed, while art style and mood choose the palette.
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

    glow_x = int(width * rng.uniform(0.18, 0.82))
    glow_y = int(height * rng.uniform(0.12, 0.38))
    radius = int(min(width, height) * rng.uniform(0.16, 0.28))
    draw.ellipse((glow_x - radius, glow_y - radius, glow_x + radius, glow_y + radius), fill=(*palette[1], 90))
    for _ in range(14):
        x = rng.randint(0, width)
        y = rng.randint(0, max(1, horizon))
        size = rng.randint(6, 26)
        draw.ellipse((x - size, y - size, x + size, y + size), fill=(*palette[2], rng.randint(18, 55)))

    wash = wash.filter(ImageFilter.GaussianBlur(radius=max(2, width // 220)))
    image = Image.alpha_composite(image.convert("RGBA"), wash).convert("RGB")

    # Characters are drawn after the wash so their saved colours stay readable.
    _draw_characters(image, characters or [], character_count, seed, palette)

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
