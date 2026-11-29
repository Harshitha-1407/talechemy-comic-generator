"""Swappable local image generation service.

The default provider renders deterministic PNG drafts with Pillow. It saves
real files under Flask's static folders and never calls an image API. A real
provider can be introduced later by implementing the ``ImageProvider``
protocol and selecting it explicitly with ``TALECHEMY_IMAGE_PROVIDER=real``.
"""

from __future__ import annotations

import hashlib
import math
import os
import random
import re
from pathlib import Path
from typing import Any, Protocol

from PIL import Image, ImageDraw, ImageFilter, ImageFont

__all__ = [
    "ImageProvider",
    "MockImageProvider",
    "RealImageProviderStub",
    "get_image_provider",
    "generation_mode",
    "provider_name",
    "render_portrait_png",
    "render_panel_png",
    "save_portrait",
    "save_panel",
    "portrait_filename",
    "panel_filename",
    "PALETTES",
]


class ImageProvider(Protocol):
    def render_portrait(self, request: dict[str, Any]) -> bytes:
        ...

    def render_panel(self, request: dict[str, Any]) -> bytes:
        ...


class RealImageProviderStub:
    """Explicit failure mode until a hosted image adapter is installed."""

    def render_portrait(self, request: dict[str, Any]) -> bytes:
        raise RuntimeError(
            "TALECHEMY_IMAGE_PROVIDER=real is selected, but no real image adapter "
            "is installed. Keep TALECHEMY_IMAGE_PROVIDER=mock for offline local "
            "generation, or implement services.image_service.RealImageProviderStub."
        )

    def render_panel(self, request: dict[str, Any]) -> bytes:
        return self.render_portrait(request)


def generation_mode() -> str:
    return os.environ.get("TALECHEMY_IMAGE_PROVIDER", "mock").strip().lower() or "mock"


def provider_name(provider: Any) -> str:
    return os.environ.get("TALECHEMY_IMAGE_NAME") or provider.__class__.__name__


def get_image_provider(mode: str | None = None) -> Any:
    selected = (mode or generation_mode()).strip().lower() or "mock"
    if selected == "mock":
        return MockImageProvider()
    if selected == "real":
        return RealImageProviderStub()
    if selected == "none":
        return NoopImageProvider()
    raise RuntimeError(f"Unknown image provider mode {selected!r}. Use 'mock', 'real', or 'none'.")


class NoopImageProvider:
    def render_portrait(self, request: dict[str, Any]) -> bytes:
        raise RuntimeError("Image generation is disabled (TALECHEMY_IMAGE_PROVIDER=none).")

    def render_panel(self, request: dict[str, Any]) -> bytes:
        return self.render_portrait(request)


PALETTES: dict[str, tuple[str, ...]] = {
    "pastel zen": ("#FDFCF0", "#E0D7FF", "#FFD8BE", "#D4F1F4", "#685D7A"),
    "soft pastel": ("#FFF8F1", "#E7DBFA", "#FFDCC6", "#D7F2F4", "#6E6188"),
    "watercolor storybook": ("#FFF9E9", "#E3D7F5", "#F7CDB0", "#CBE8EA", "#6B5D79"),
    "manga ink": ("#F7F5EF", "#DCD9D2", "#BDBDBD", "#8F8F96", "#24242C"),
    "graphic novel": ("#F8F3E8", "#CFD8E8", "#E9B7A4", "#B9D8D5", "#303548"),
    "dreamlike surrealism": ("#F6F1FF", "#D9C8FF", "#FFD0C0", "#C8F0F2", "#5B4A7A"),
    "cinematic realism": ("#F3EEE4", "#D8CFC2", "#C4A991", "#A9BFC5", "#3B3A40"),
    "pixel art": ("#FBF7E8", "#D6CCF0", "#F3C6A6", "#BFE5E8", "#5B5075"),
    "woodcut folktale": ("#FBEFD6", "#D8BEA5", "#E5B28F", "#B8D2C8", "#674735"),
}


FONT_CANDIDATES = (
    "C:/Windows/Fonts/arial.ttf",
    "C:/Windows/Fonts/segoeui.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
)


def _font(size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    for candidate in FONT_CANDIDATES:
        try:
            return ImageFont.truetype(candidate, size)
        except OSError:
            continue
    return ImageFont.load_default()


def _hex(value: str, default: str = "#685D7A") -> str:
    value = str(value or "").strip()
    if re.fullmatch(r"#[0-9a-fA-F]{6}", value):
        return value
    return default


def _rgb(hex_value: str) -> tuple[int, int, int]:
    hex_value = _hex(hex_value).lstrip("#")
    return tuple(int(hex_value[index:index + 2], 16) for index in (0, 2, 4))


def _mix(first: str, second: str, amount: float) -> tuple[int, int, int]:
    a, b = _rgb(first), _rgb(second)
    return tuple(round(a[i] * (1 - amount) + b[i] * amount) for i in range(3))


HAIR_COLORS = {
    "espresso": "#4B352E", "ink black": "#2E2933", "midnight blue": "#33415F", "auburn": "#9B5238",
    "copper": "#C87545", "chestnut": "#744A35", "honey blonde": "#D9B35F",
    "ash blonde": "#C9C1A8", "silver": "#C9CBD2", "snow white": "#F2F0EA",
    "rose gold": "#D79E86", "violet": "#7E5C9B", "teal": "#3E8D8A",
}
EYE_COLORS = {
    "amber": "#B57936", "hazel": "#8A6B43", "green": "#4F8A67",
    "blue": "#4C7FB3", "brown": "#6B4A35", "violet": "#7B5BA0",
    "gray": "#7C818B",
}
SKIN_TONES = {
    "porcelain": "#F3D7C8", "ivory": "#EFD3BE", "sand": "#D8A982",
    "olive": "#B98D63", "bronze": "#9A6748", "deep brown": "#65402F",
}
OUTFIT_COLORS = {
    "field coat": "#6C7160", "travel cloak": "#555F78", "market dress": "#B46F78",
    "layered scarf": "#8A6B9C", "ceremonial robe": "#D2A45C", "simple tunic": "#9B7A63",
}


def _named_color(value: Any, mapping: dict[str, str], default: str) -> str:
    text = str(value or "").strip().lower()
    if text in mapping:
        return mapping[text]
    for name, color in mapping.items():
        if name.split()[0] in text:
            return color
    return default


def _visual(visual: Any) -> dict[str, str]:
    if not isinstance(visual, dict):
        return {}
    return {str(key): str(value or "") for key, value in visual.items()}


def _seed_for(prefix: str, request: dict[str, Any]) -> int:
    payload = "|".join(f"{key}={request.get(key, '')}" for key in sorted(request))
    return int(hashlib.sha256(f"{prefix}:{payload}".encode("utf-8")).hexdigest()[:16], 16)


def _paper(rng: random.Random, size: tuple[int, int], palette: tuple[str, ...]) -> Image.Image:
    image = Image.new("RGB", size, palette[0])
    draw = ImageDraw.Draw(image)
    for index in range(220):
        x, y = rng.randrange(size[0]), rng.randrange(size[1])
        radius = rng.randrange(1, 4)
        color = palette[rng.randrange(1, 4)]
        draw.ellipse((x, y, x + radius, y + radius), fill=_mix(color, palette[0], 0.55))
    glow = Image.new("RGBA", size, (0, 0, 0, 0))
    glow_draw = ImageDraw.Draw(glow)
    glow_draw.ellipse((-size[0] // 4, -size[1] // 3, size[0] // 2, size[1] // 2), fill=(*_rgb(palette[1]), 95))
    glow_draw.ellipse((size[0] // 2, size[1] // 2, size[0] + size[0] // 3, size[1] + size[1] // 4), fill=(*_rgb(palette[2]), 85))
    glow = glow.filter(ImageFilter.GaussianBlur(70))
    return Image.alpha_composite(image.convert("RGBA"), glow).convert("RGB")


def _hair_shape(draw: ImageDraw.ImageDraw, st: str, length: str, color: str, cx: int, cy: int, head: int) -> None:
    long = any(word in length.lower() for word in ("long", "waist", "flowing", "braid"))
    if long:
        draw.ellipse((cx - head - 48, cy - head - 22, cx + head + 48, cy + head + 170), fill=color)
    draw.ellipse((cx - head - 28, cy - head - 42, cx + head + 28, cy + head - 8), fill=color)
    if "curl" in st.lower() or "wave" in st.lower() or "bob" in st.lower():
        for offset in (-64, -42, 42, 64):
            draw.ellipse((cx + offset - 25, cy - head + 12, cx + offset + 25, cy + head - 20), fill=color)
    if "ponytail" in st.lower():
        draw.ellipse((cx + head - 5, cy - head - 20, cx + head + 75, cy + head + 90), fill=color)
    if "braid" in st.lower():
        for index in range(4):
            y = cy + head + index * 38
            draw.ellipse((cx + head - 30, y, cx + head + 30, y + 44), fill=color)
    if "buzz" in st.lower() or "shaved" in st.lower():
        draw.ellipse((cx - head - 20, cy - head - 28, cx + head + 20, cy + head - 20), fill=color)


def _draw_face(
    image: Image.Image,
    visual: dict[str, str],
    art_style: str,
    mood: str,
    lighting: str,
) -> Image.Image:
    draw = ImageDraw.Draw(image)
    width, height = image.size
    cx, cy = width // 2, height // 2 + 20
    head = min(width, height) // 4
    palette = PALETTES.get(art_style.strip().lower(), PALETTES["watercolor storybook"])
    skin = _named_color(visual.get("skin_tone"), SKIN_TONES, "#D8A982")
    hair = _named_color(visual.get("hair_color"), HAIR_COLORS, "#744A35")
    eyes = _named_color(visual.get("eye_color"), EYE_COLORS, "#6B4A35")

    # Shoulders and neck.
    outfit = _named_color(visual.get("outfit"), OUTFIT_COLORS, palette[4])
    draw.ellipse((cx - head * 2, cy + head, cx + head * 2, cy + head * 3), fill=_mix(outfit, palette[1], 0.25))
    draw.rectangle((cx - head // 3, cy + head - 30, cx + head // 3, cy + head + 60), fill=skin)
    _hair_shape(draw, visual.get("hairstyle", ""), visual.get("hair_length", ""), hair, cx, cy, head)

    # Face.
    draw.ellipse((cx - head, cy - head, cx + head, cy + head), fill=skin)
    draw.ellipse((cx - head, cy - head, cx + head, cy + head), outline=_mix(skin, palette[4], 0.35), width=3)

    # Eyes.
    eye_y = cy - head // 5
    eye_width = 27 if "wide" in visual.get("eye_shape", "").lower() else 22
    for side in (-1, 1):
        ex = cx + side * head // 2
        draw.ellipse((ex - eye_width, eye_y - 14, ex + eye_width, eye_y + 14), fill="#FFFFFF")
        draw.ellipse((ex - 11, eye_y - 10, ex + 11, eye_y + 10), fill=eyes)
        draw.ellipse((ex - 4, eye_y - 6, ex + 4, eye_y + 6), fill="#25232A")
        if "sharp" in visual.get("eye_shape", "").lower():
            draw.line((ex - eye_width, eye_y - 12, ex + eye_width, eye_y - 12), fill=palette[4], width=4)

    # Brows, nose, mouth.
    expression = visual.get("expression", "").lower()
    brow_y = eye_y - 32
    for side in (-1, 1):
        ex = cx + side * head // 2
        if "stern" in expression or "determined" in expression:
            draw.line((ex - 26, brow_y + 8, ex + 24, brow_y - 6), fill=hair, width=6)
        else:
            draw.arc((ex - 28, brow_y - 6, ex + 28, brow_y + 16), 200, 340, fill=hair, width=5)
    draw.line((cx, eye_y + 12, cx - 6, eye_y + head // 3), fill=_mix(skin, palette[4], 0.35), width=3)
    if "smile" in expression or "warm" in expression or "joy" in expression:
        draw.arc((cx - 30, cy + head // 3, cx + 30, cy + head // 2), 15, 165, fill="#9C5960", width=5)
    elif "sad" in expression or "weep" in expression:
        draw.arc((cx - 30, cy + head // 2, cx + 30, cy + head // 3), 200, 340, fill="#9C5960", width=5)
    else:
        draw.line((cx - 24, cy + head // 2, cx + 24, cy + head // 2), fill="#9C5960", width=4)

    if "scar" in visual.get("facial_detail", "").lower():
        draw.line((cx + head // 2 + 18, eye_y + 8, cx + head // 2 + 32, eye_y + 45), fill="#B77B72", width=3)
    if "freckle" in visual.get("facial_detail", "").lower():
        for dx, dy in ((-40, 26), (-28, 34), (32, 26), (44, 34)):
            draw.ellipse((cx + dx, cy + dy, cx + dx + 4, cy + dy + 4), fill="#A06F5C")
    if "glasses" in visual.get("accessories", ""):
        for side in (-1, 1):
            ex = cx + side * head // 2
            draw.ellipse((ex - 36, eye_y - 22, ex + 36, eye_y + 22), outline=palette[4], width=4)
        draw.line((cx - head // 2 + 36, eye_y, cx + head // 2 - 36, eye_y), fill=palette[4], width=4)

    # Mood and lighting overlays.
    if "gloomy" in mood.lower() or "melanch" in mood.lower():
        overlay = Image.new("RGBA", image.size, (40, 38, 65, 45))
        image = Image.alpha_composite(image.convert("RGBA"), overlay).convert("RGB")
    if "warm" in lighting.lower() or "golden" in lighting.lower():
        overlay = Image.new("RGBA", image.size, (255, 190, 120, 38))
        image = Image.alpha_composite(image.convert("RGBA"), overlay).convert("RGB")
    if "cool" in lighting.lower() or "moon" in lighting.lower():
        overlay = Image.new("RGBA", image.size, (150, 200, 255, 38))
        image = Image.alpha_composite(image.convert("RGBA"), overlay).convert("RGB")
    return image


def _footer(image: Image.Image, label: str, subtitle: str) -> None:
    draw = ImageDraw.Draw(image)
    width, height = image.size
    draw.rounded_rectangle((24, height - 96, width - 24, height - 24), radius=18, fill=(253, 252, 240))
    draw.text((46, height - 82), label[:90], fill="#3D3B50", font=_font(22))
    draw.text((46, height - 50), subtitle[:100], fill="#685D7A", font=_font(16))


class MockImageProvider:
    """Local deterministic renderer into real PNG bytes."""

    def render_portrait(self, request: dict[str, Any]) -> bytes:
        return render_portrait_png(
            request.get("visual"),
            str(request.get("name") or "Character"),
            str(request.get("role") or ""),
            str(request.get("art_style") or "Watercolor storybook"),
            str(request.get("mood") or ""),
            str(request.get("lighting") or ""),
        )

    def render_panel(self, request: dict[str, Any]) -> bytes:
        return render_panel_png(
            str(request.get("description") or ""),
            str(request.get("art_style") or ""),
            str(request.get("mood") or ""),
            str(request.get("lighting") or ""),
            str(request.get("camera") or ""),
            int(request.get("character_count") or 0),
            int(request.get("variant") or 0),
            bool(request.get("webtoon")),
            request.get("characters"),
            str(request.get("setting") or ""),
            str(request.get("action") or ""),
            int(request.get("panel_number") or 1),
            int(request.get("total_panels") or 1),
        )


def render_portrait_png(
    visual: dict[str, str] | None,
    name: str,
    role: str = "",
    art_style: str = "Watercolor storybook",
    mood: str = "",
    lighting: str = "",
) -> bytes:
    request = {
        "visual": visual or {}, "name": name, "role": role, "art_style": art_style,
        "mood": mood, "lighting": lighting,
    }
    rng = random.Random(_seed_for("portrait", request))
    palette = PALETTES.get(str(art_style).strip().lower(), PALETTES["watercolor storybook"])
    image = _paper(rng, (720, 900), palette)
    image = _draw_face(image, _visual(visual), str(art_style), str(mood), str(lighting))
    subtitle = " | ".join(
        part for part in (
            _visual(visual).get("hairstyle", ""),
            _visual(visual).get("eyes", ""),
            _visual(visual).get("outfit", ""),
        ) if part
    )[:100] or "Local character draft"
    _footer(image, str(name or "Character"), subtitle or str(role or "Local character draft"))
    return _png_bytes(image)


def render_panel_png(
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
    panel_number: int = 1,
    total_panels: int = 1,
) -> bytes:
    request = {
        "description": description, "art_style": art_style, "mood": mood,
        "lighting": lighting, "camera": camera, "character_count": character_count,
        "variant": variant, "webtoon": webtoon, "characters": characters or [],
        "setting": setting, "action": action, "panel_number": panel_number,
        "total_panels": total_panels,
    }
    rng = random.Random(_seed_for("panel", request))
    size = (720, 1080) if webtoon else (960, 640)
    palette_name = str(art_style or "").strip().lower()
    palette = PALETTES.get(palette_name, PALETTES["watercolor storybook"])
    image = _paper(rng, size, palette)
    draw = ImageDraw.Draw(image)
    width, height = size

    # Camera-aware framing guides and horizon.
    camera_text = camera.lower()
    if "close" in camera_text or "portrait" in camera_text:
        horizon = int(height * 0.68)
    elif "high" in camera_text or "bird" in camera_text:
        horizon = int(height * 0.32)
    elif "low" in camera_text or "worm" in camera_text:
        horizon = int(height * 0.78)
    else:
        horizon = int(height * 0.58)
    draw.rectangle((0, horizon, width, height), fill=_mix(palette[3], palette[4], 0.16))
    draw.line((0, horizon, width, horizon), fill=_mix(palette[3], palette[4], 0.45), width=4)

    # Setting silhouette: towers, trees, or arches seeded from the prompt.
    for index in range(7):
        x = int((index + 0.5) * width / 7) + rng.randrange(-24, 25)
        top = horizon - rng.randrange(70, min(220, horizon - 40))
        w = rng.randrange(48, 96)
        draw.rounded_rectangle((x - w // 2, top, x + w // 2, horizon), radius=12, fill=_mix(palette[4], palette[1], 0.35 + rng.random() * 0.25))
        draw.ellipse((x - 16, top - 26, x + 16, top + 8), fill=_mix(palette[4], palette[2], 0.35))

    # Characters as readable silhouettes; hair/eye colors come from profiles.
    cast = characters or []
    count = max(1, min(6, character_count or len(cast) or 1))
    spacing = width // (count + 1)
    for index in range(count):
        ch = cast[index] if index < len(cast) else {}
        visual = _visual(ch.get("visual")) if isinstance(ch, dict) else {}
        hair = _named_color(visual.get("hair_color"), HAIR_COLORS, palette[4])
        skin = _named_color(visual.get("skin_tone"), SKIN_TONES, "#D8A982")
        outfit = _named_color(visual.get("outfit"), OUTFIT_COLORS, palette[4])
        x = spacing * (index + 1)
        scale = 1.0 if "wide" not in camera_text else 0.82
        head_r = int(30 * scale)
        y = horizon - 44
        draw.ellipse((x - head_r, y - head_r * 2, x + head_r, y), fill=skin)
        draw.ellipse((x - head_r - 6, y - head_r * 2 - 8, x + head_r + 6, y - head_r), fill=hair)
        draw.rounded_rectangle((x - head_r - 14, y, x + head_r + 14, y + 112), radius=18, fill=outfit)

    # Mood/lighting tint and panel-number badge.
    mood_text = mood.lower()
    if any(word in mood_text for word in ("tense", "dark", "gloomy", "ominous")):
        image = Image.alpha_composite(image.convert("RGBA"), Image.new("RGBA", size, (35, 32, 55, 52))).convert("RGB")
    elif any(word in mood_text for word in ("joy", "warm", "hopeful", "tender")):
        image = Image.alpha_composite(image.convert("RGBA"), Image.new("RGBA", size, (255, 214, 170, 40))).convert("RGB")
    if any(word in lighting.lower() for word in ("golden", "warm", "candle")):
        glow = Image.new("RGBA", size, (0, 0, 0, 0))
        ImageDraw.Draw(glow).ellipse((width - 220, -120, width + 120, 260), fill=(255, 196, 124, 110))
        image = Image.alpha_composite(image.convert("RGBA"), glow.filter(ImageFilter.GaussianBlur(45))).convert("RGB")
    draw = ImageDraw.Draw(image)
    badge = f"PANEL {panel_number} / {total_panels}"
    draw.rounded_rectangle((width - 220, 22, width - 22, 70), radius=18, fill=(253, 252, 240))
    draw.text((width - 200, 34), badge[:30], fill="#3D3B50", font=_font(18))
    caption = _compact_text(setting or description or action, 86)
    if caption:
        draw.rounded_rectangle((22, height - 82, width - 22, height - 22), radius=18, fill=(253, 252, 240))
        draw.text((42, height - 66), caption, fill="#3D3B50", font=_font(18))
    return _png_bytes(image)


def _compact_text(value: str, limit: int) -> str:
    return re.sub(r"\s+", " ", str(value or "")).strip()[:limit]


def _png_bytes(image: Image.Image) -> bytes:
    import io

    stream = io.BytesIO()
    image.save(stream, format="PNG", optimize=True)
    return stream.getvalue()


def portrait_filename(name: str, visual: dict[str, str] | None, variant: int = 0) -> str:
    key = "|".join([name, str(visual or {}), str(variant)])
    digest = hashlib.sha256(key.encode("utf-8")).hexdigest()[:12]
    slug = re.sub(r"[^a-z0-9]+", "-", str(name).lower()).strip("-")[:32] or "character"
    return f"{slug}-portrait-{digest}.png"


def panel_filename(scene_id: str, panel_number: int, variant: int = 0, webtoon: bool = False) -> str:
    digest = hashlib.sha256(f"{scene_id}:{panel_number}:{variant}:{webtoon}".encode("utf-8")).hexdigest()[:10]
    kind = "webtoon" if webtoon else "panel"
    return f"{kind}-{panel_number:02d}-{digest}.png"


def save_portrait(folder: str | Path, name: str, visual: dict[str, str] | None, **kwargs: Any) -> tuple[str, bytes]:
    """Save a local portrait draft and return ``(relative path, PNG bytes)``."""

    directory = Path(folder)
    directory.mkdir(parents=True, exist_ok=True)
    provider = get_image_provider()
    payload = {"name": name, "visual": visual or {}, **kwargs}
    data = provider.render_portrait(payload)
    filename = portrait_filename(name, visual, int(kwargs.get("variant") or 0))
    (directory / filename).write_bytes(data)
    return filename, data


def save_panel(folder: str | Path, scene_id: str, panel_number: int, request: dict[str, Any]) -> tuple[str, bytes]:
    """Save a local panel draft and return ``(relative path, PNG bytes)``."""

    directory = Path(folder)
    directory.mkdir(parents=True, exist_ok=True)
    provider = get_image_provider()
    data = provider.render_panel(request)
    filename = panel_filename(
        scene_id,
        panel_number,
        int(request.get("variant") or 0),
        bool(request.get("webtoon")),
    )
    (directory / filename).write_bytes(data)
    return filename, data
