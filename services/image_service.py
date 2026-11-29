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


def _style_name(value: str) -> str:
    """Resolve a UI art-style label to a supported palette name."""

    text = str(value or "").strip().lower()
    if text in PALETTES:
        return text
    for name in PALETTES:
        if name in text or text in name:
            return name
    return "watercolor storybook"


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
    camera: str = "Portrait",
    variant: int = 0,
) -> Image.Image:
    draw = ImageDraw.Draw(image)
    width, height = image.size
    camera_text = camera.lower()
    expression = str(visual.get("expression", "")).lower()
    face_shape = str(visual.get("facial_detail", "")).lower()
    accessories = str(visual.get("accessories", "")).lower()
    eye_shape = str(visual.get("eye_shape", "")).lower()
    center_y = height // 2 + 30
    head = min(width, height) // 4
    if "close" in camera_text or "portrait" in camera_text:
        head = int(head * 1.16)
        center_y += 20
    elif "low" in camera_text:
        head = int(head * 0.94)
        center_y += 45
    cx, cy = width // 2, center_y
    palette = PALETTES.get(_style_name(art_style), PALETTES["watercolor storybook"])
    skin = _named_color(visual.get("skin_tone"), SKIN_TONES, "#D8A982")
    hair = _named_color(visual.get("hair_color"), HAIR_COLORS, "#744A35")
    eyes = _named_color(visual.get("eye_color"), EYE_COLORS, "#6B4A35")
    outfit = _named_color(visual.get("outfit"), OUTFIT_COLORS, palette[4])
    ink = _mix(palette[4], "#1A1B26", 0.25)

    # Quiet background motifs keep each character portrait distinct.
    rng = random.Random(_seed_for("portrait-motifs", {"visual": visual, "variant": variant, "camera": camera}))
    for index in range(9):
        mx = rng.randrange(40, width - 40)
        my = rng.randrange(40, height - 180)
        radius = rng.randrange(12, 38)
        fill = _mix(palette[rng.randrange(1, 4)], palette[0], 0.35)
        draw.ellipse((mx - radius, my - radius, mx + radius, my + radius), fill=fill)
    if "moon" in lighting.lower() or "gloomy" in mood.lower():
        draw.ellipse((width - 160, 72, width - 80, 152), fill=_mix(palette[1], "#FFFFFF", 0.45))

    # Hair mass and shoulders sit behind the face.
    _hair_shape(draw, visual.get("hairstyle", ""), visual.get("hair_length", ""), hair, cx, cy, head)
    draw.ellipse((cx - head * 2, cy + head, cx + head * 2, cy + head * 3), fill=_mix(outfit, palette[1], 0.25))
    draw.rectangle((cx - head // 3, cy + head - 30, cx + head // 3, cy + head + 60), fill=skin)
    draw.polygon(
        [(cx - head // 2, cy + head - 6), (cx, cy + head + 46), (cx + head // 2, cy + head - 6)],
        fill=_mix(outfit, "#FFFFFF", 0.16),
    )
    if "scarf" in visual.get("outfit", "").lower() or "cloak" in visual.get("outfit", "").lower():
        draw.arc((cx - head, cy + head - 10, cx + head, cy + head + 110), 10, 170, fill=_mix(outfit, palette[2], 0.45), width=18)

    # Face and ears.
    draw.ellipse((cx - head, cy - head, cx + head, cy + head), fill=skin, outline=_mix(skin, ink, 0.3), width=3)
    draw.ellipse((cx - head - 14, cy - 18, cx - head + 18, cy + 38), fill=skin)
    draw.ellipse((cx + head - 18, cy - 18, cx + head + 14, cy + 38), fill=skin)

    # Eyes shaped by the saved eye option.
    eye_y = cy - head // 5
    eye_width = 29 if "wide" in eye_shape else 23
    for side in (-1, 1):
        ex = cx + side * head // 2
        draw.ellipse((ex - eye_width, eye_y - 15, ex + eye_width, eye_y + 15), fill="#FFFFFF", outline=ink, width=2)
        draw.ellipse((ex - 12, eye_y - 11, ex + 12, eye_y + 11), fill=eyes)
        draw.ellipse((ex - 4, eye_y - 7, ex + 4, eye_y + 7), fill="#25232A")
        draw.ellipse((ex - 5, eye_y - 7, ex - 1, eye_y - 3), fill="#FFFFFF")
        if "sharp" in eye_shape or "hooded" in eye_shape:
            draw.line((ex - eye_width, eye_y - 12, ex + eye_width, eye_y - 13), fill=hair, width=5)

    brow_y = eye_y - 34
    for side in (-1, 1):
        ex = cx + side * head // 2
        if "stern" in expression or "resolute" in expression or "determined" in expression:
            draw.line((ex - 28, brow_y + 9, ex + 26, brow_y - 7), fill=hair, width=6)
        elif "melanch" in expression or "sad" in expression:
            draw.line((ex - 26, brow_y - 4, ex + 24, brow_y + 10), fill=hair, width=5)
        else:
            draw.arc((ex - 28, brow_y - 8, ex + 28, brow_y + 16), 200, 340, fill=hair, width=5)
    draw.line((cx, eye_y + 13, cx - 7, eye_y + head // 3), fill=_mix(skin, ink, 0.35), width=3)

    if "smile" in expression or "warm" in expression or "joy" in expression:
        draw.arc((cx - 30, cy + head // 3, cx + 30, cy + head // 2), 15, 165, fill="#9C5960", width=5)
    elif "sad" in expression or "weep" in expression or "melanch" in expression:
        draw.arc((cx - 30, cy + head // 2, cx + 30, cy + head // 3), 200, 340, fill="#9C5960", width=5)
    else:
        draw.line((cx - 24, cy + head // 2, cx + 24, cy + head // 2), fill="#9C5960", width=4)

    if "scar" in face_shape:
        draw.line((cx + head // 2 + 18, eye_y + 8, cx + head // 2 + 32, eye_y + 45), fill="#B77B72", width=3)
    if "freckle" in face_shape:
        for dx, dy in ((-40, 26), (-28, 34), (32, 26), (44, 34)):
            draw.ellipse((cx + dx, cy + dy, cx + dx + 4, cy + dy + 4), fill="#A06F5C")
    if "beauty" in face_shape:
        draw.ellipse((cx + head // 2 + 18, cy + head // 4, cx + head // 2 + 24, cy + head // 4 + 6), fill="#5C3F3A")

    if "glasses" in accessories:
        for side in (-1, 1):
            ex = cx + side * head // 2
            draw.ellipse((ex - 38, eye_y - 23, ex + 38, eye_y + 23), outline=ink, width=4)
        draw.line((cx - head // 2 + 38, eye_y, cx + head // 2 - 38, eye_y), fill=ink, width=4)
    if "compass" in accessories:
        ax, ay = cx - head // 2 - 26, cy + head + 58
        draw.ellipse((ax - 20, ay - 20, ax + 20, ay + 20), fill="#D8B26B", outline="#7B6135", width=3)
        draw.line((ax, ay - 12, ax + 7, ay + 8), fill="#9B4F45", width=4)
    if "locket" in accessories:
        draw.line((cx, cy + head + 34, cx, cy + head + 78), fill="#C8A85D", width=3)
        draw.ellipse((cx - 14, cy + head + 74, cx + 14, cy + head + 102), fill="#E6C37A", outline="#8A6D3F", width=3)
    if "star" in accessories:
        sx, sy = cx + head // 2 + 28, cy + head + 18
        draw.polygon([(sx, sy - 16), (sx + 5, sy - 4), (sx + 18, sy - 4), (sx + 8, sy + 5), (sx + 12, sy + 18), (sx, sy + 9), (sx - 12, sy + 18), (sx - 8, sy + 5), (sx - 18, sy - 4), (sx - 5, sy - 4)], fill="#E6C37A")

    # Front hair framing keeps the selected hairstyle visible over the face.
    front = str(visual.get("hairstyle", "")).lower()
    draw.arc((cx - head, cy - head - 14, cx + head, cy + head // 2), 195, 345, fill=hair, width=22)
    if "braid" in front:
        for index in range(4):
            by = cy + head + index * 42
            draw.ellipse((cx + head - 34, by, cx + head + 34, by + 48), fill=hair, outline=_mix(hair, "#FFFFFF", 0.18), width=2)
    if "ponytail" in front:
        draw.ellipse((cx + head - 10, cy - head - 20, cx + head + 78, cy + head + 86), fill=hair)
    if "curl" in front or "wave" in front:
        for offset in (-72, 72):
            draw.ellipse((cx + offset - 28, cy - head + 18, cx + offset + 28, cy + head // 2), fill=hair)

    # Mood and lighting overlays are applied last so they read as art direction.
    if "gloomy" in mood.lower() or "melanch" in mood.lower() or "tense" in mood.lower():
        image = Image.alpha_composite(image.convert("RGBA"), Image.new("RGBA", image.size, (40, 38, 65, 42))).convert("RGB")
    if "warm" in lighting.lower() or "golden" in lighting.lower() or "candle" in lighting.lower():
        image = Image.alpha_composite(image.convert("RGBA"), Image.new("RGBA", image.size, (255, 190, 120, 36))).convert("RGB")
    if "cool" in lighting.lower() or "moon" in lighting.lower():
        image = Image.alpha_composite(image.convert("RGBA"), Image.new("RGBA", image.size, (150, 200, 255, 36))).convert("RGB")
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
            str(request.get("camera") or "Portrait"),
            int(request.get("variant") or 0),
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
            str(request.get("dialogue") or ""),
            str(request.get("caption") or ""),
        )


def render_portrait_png(
    visual: dict[str, str] | None,
    name: str,
    role: str = "",
    art_style: str = "Watercolor storybook",
    mood: str = "",
    lighting: str = "",
    camera: str = "Portrait",
    variant: int = 0,
) -> bytes:
    request = {
        "visual": visual or {}, "name": name, "role": role, "art_style": art_style,
        "mood": mood, "lighting": lighting, "camera": camera, "variant": variant,
    }
    rng = random.Random(_seed_for("portrait", request))
    palette_name = _style_name(str(art_style))
    palette = PALETTES.get(palette_name, PALETTES["watercolor storybook"])
    image = _paper(rng, (720, 900), palette)
    image = _draw_face(image, _visual(visual), str(art_style), str(mood), str(lighting), str(camera), int(variant or 0))
    v = _visual(visual)
    subtitle = " | ".join(
        part for part in (
            v.get("hairstyle", ""),
            v.get("eye_color", ""),
            v.get("outfit", ""),
            v.get("expression", ""),
            v.get("art_style", "") or str(art_style),
        ) if part
    )[:110] or (str(role) if role else "Local character draft")
    _footer(image, str(name or "Character"), subtitle)
    return _png_bytes(image)


def _draw_action_motifs(
    draw: ImageDraw.ImageDraw,
    text: str,
    size: tuple[int, int],
    horizon: int,
    palette: tuple[str, ...],
    rng: random.Random,
) -> None:
    """Add recognizable scene details from the panel's saved action notes."""

    width, height = size
    words = text.lower()
    accent = _mix(palette[4], palette[2], 0.35)
    if any(word in words for word in ("lantern", "candle", "lamp", "light")):
        lx, ly = int(width * 0.78), horizon - 150
        draw.line((lx, 0, lx, ly - 28), fill=_mix(palette[4], "#000000", 0.1), width=5)
        draw.ellipse((lx - 28, ly - 28, lx + 28, ly + 34), fill=_mix(palette[2], "#FFFFFF", 0.25), outline=accent, width=4)
        draw.rectangle((lx - 18, ly - 6, lx + 18, ly + 22), fill=_mix(palette[2], "#FFE7A8", 0.55))
    if any(word in words for word in ("map", "scroll", "letter", "page", "book")):
        mx, my = int(width * 0.22), horizon - 108
        draw.rounded_rectangle((mx - 62, my - 42, mx + 62, my + 48), radius=8, fill=_mix(palette[0], palette[2], 0.28), outline=accent, width=3)
        for offset in (-18, 0, 18):
            draw.line((mx - 42, my + offset, mx + 42, my + offset), fill=_mix(palette[4], palette[0], 0.45), width=2)
        draw.ellipse((mx + 22, my - 20, mx + 36, my - 6), fill="#B45C57")
    if any(word in words for word in ("door", "gate", "arch", "threshold")):
        dx = int(width * 0.5)
        draw.rounded_rectangle((dx - 70, horizon - 210, dx + 70, horizon), radius=70, fill=_mix(palette[4], palette[1], 0.35), outline=accent, width=5)
        draw.ellipse((dx + 38, horizon - 110, dx + 52, horizon - 96), fill="#E6C37A")
    if any(word in words for word in ("forest", "tree", "wood", "branch")):
        for index in range(3):
            tx = int((index + 1) * width / 4) + rng.randrange(-30, 30)
            draw.rectangle((tx - 12, horizon - 190, tx + 12, horizon), fill=_mix(palette[4], palette[1], 0.25))
            draw.ellipse((tx - 72, horizon - 280, tx + 72, horizon - 120), fill=_mix(palette[3], palette[4], 0.18))
    if any(word in words for word in ("rain", "storm", "snow")):
        for index in range(48):
            rx, ry = rng.randrange(width), rng.randrange(max(1, horizon - 40))
            if "snow" in words:
                draw.ellipse((rx, ry, rx + 4, ry + 4), fill=_mix(palette[1], "#FFFFFF", 0.55))
            else:
                draw.line((rx, ry, rx - 12, ry + 30), fill=_mix(palette[1], "#FFFFFF", 0.35), width=2)
    if any(word in words for word in ("sea", "river", "water", "lake", "wave")):
        for index in range(4):
            wy = horizon - 18 + index * 18
            draw.arc((width // 2 - 180, wy - 28, width // 2 + 180, wy + 28), 190, 350, fill=_mix(palette[3], "#FFFFFF", 0.35), width=4)
    if any(word in words for word in ("star", "night", "moon", "sky")):
        draw.ellipse((width - 190, 50, width - 110, 130), fill=_mix(palette[1], "#FFFFFF", 0.5))
        for index in range(12):
            sx, sy = rng.randrange(30, width - 30), rng.randrange(24, max(25, horizon - 60))
            draw.ellipse((sx, sy, sx + 4, sy + 4), fill=_mix(palette[1], "#FFFFFF", 0.4))
    if any(word in words for word in ("sword", "blade", "fight", "strike")):
        sx, sy = int(width * 0.28), horizon - 170
        draw.line((sx - 60, sy + 90, sx + 90, sy - 90), fill=_mix(palette[4], "#FFFFFF", 0.25), width=12)
        draw.line((sx - 76, sy + 74, sx - 40, sy + 110), fill=accent, width=10)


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
    dialogue: str = "",
    caption: str = "",
) -> bytes:
    request = {
        "description": description, "art_style": art_style, "mood": mood,
        "lighting": lighting, "camera": camera, "character_count": character_count,
        "variant": variant, "webtoon": webtoon, "characters": characters or [],
        "setting": setting, "action": action, "panel_number": panel_number,
        "total_panels": total_panels, "dialogue": dialogue, "caption": caption,
    }
    rng = random.Random(_seed_for("panel", request))
    size = (720, 1080) if webtoon else (960, 640)
    palette_name = _style_name(str(art_style))
    palette = PALETTES.get(palette_name, PALETTES["watercolor storybook"])
    image = _paper(rng, size, palette)
    draw = ImageDraw.Draw(image)
    width, height = size
    ink = _mix(palette[4], "#1A1B26", 0.18)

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

    # Action words become visible story details instead of empty scenery.
    _draw_action_motifs(draw, f"{description} {setting} {action}", size, horizon, palette, rng)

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
        head_r = int(32 * scale)
        y = horizon - 48
        long_hair = any(word in str(visual.get("hair_length", "")).lower() for word in ("long", "waist", "flowing", "braid"))
        if long_hair:
            draw.ellipse((x - head_r - 12, y - head_r * 2 - 8, x + head_r + 12, y + 92), fill=hair)
        draw.ellipse((x - head_r, y - head_r * 2, x + head_r, y), fill=skin, outline=ink, width=2)
        draw.ellipse((x - head_r - 7, y - head_r * 2 - 10, x + head_r + 7, y - head_r), fill=hair)
        eye = _named_color(visual.get("eye_color"), EYE_COLORS, "#6B4A35")
        for side in (-1, 1):
            ex = x + side * head_r // 2
            draw.ellipse((ex - 5, y - head_r, ex + 5, y - head_r + 10), fill="#FFFFFF")
            draw.ellipse((ex - 3, y - head_r + 2, ex + 3, y - head_r + 8), fill=eye)
        draw.rounded_rectangle((x - head_r - 15, y, x + head_r + 15, y + 116), radius=18, fill=outfit, outline=ink, width=2)
        if "cloak" in str(visual.get("outfit", "")).lower() or "robe" in str(visual.get("outfit", "")).lower():
            draw.polygon([(x - head_r - 15, y + 12), (x, y + 60), (x + head_r + 15, y + 12)], fill=_mix(outfit, "#FFFFFF", 0.2))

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
    badge = f"PANEL {panel_number:02d} / {total_panels:02d}"
    draw.rounded_rectangle((width - 220, 22, width - 22, 70), radius=18, fill=_mix(palette[0], "#FFFFFF", 0.6), outline=ink, width=2)
    draw.text((width - 204, 34), badge[:30], fill="#3D3B50", font=_font(18))
    return _png_bytes(image)


def _compact_text(value: str, limit: int) -> str:
    return re.sub(r"\s+", " ", str(value or "")).strip()[:limit]


def _png_bytes(image: Image.Image) -> bytes:
    import io

    stream = io.BytesIO()
    image.save(stream, format="PNG", optimize=True)
    return stream.getvalue()


def portrait_filename(name: str, visual: dict[str, str] | None, variant: int = 0, signature: str = "") -> str:
    key = "|".join([name, str(sorted((visual or {}).items())), str(variant), signature])
    digest = hashlib.sha256(key.encode("utf-8")).hexdigest()[:12]
    slug = re.sub(r"[^a-z0-9]+", "-", str(name).lower()).strip("-")[:32] or "character"
    return f"{slug}-portrait-{digest}.png"


def panel_filename(scene_id: str, panel_number: int, variant: int = 0, webtoon: bool = False, signature: str = "") -> str:
    key = f"{scene_id}:{panel_number}:{variant}:{webtoon}:{signature}"
    digest = hashlib.sha256(key.encode("utf-8")).hexdigest()[:10]
    kind = "webtoon" if webtoon else "panel"
    return f"{kind}-{panel_number:02d}-{digest}.png"


def save_portrait(folder: str | Path, name: str, visual: dict[str, str] | None, **kwargs: Any) -> tuple[str, bytes]:
    """Save a local portrait draft and return ``(relative path, PNG bytes)``."""

    directory = Path(folder)
    directory.mkdir(parents=True, exist_ok=True)
    provider = get_image_provider()
    payload = {"name": name, "visual": visual or {}, **kwargs}
    data = provider.render_portrait(payload)
    signature = "|".join(
        f"{key}={kwargs.get(key, '')}" for key in ("art_style", "mood", "lighting", "camera")
    )
    filename = portrait_filename(name, visual, int(kwargs.get("variant") or 0), signature)
    (directory / filename).write_bytes(data)
    return filename, data


def save_panel(folder: str | Path, scene_id: str, panel_number: int, request: dict[str, Any]) -> tuple[str, bytes]:
    """Save a local panel draft and return ``(relative path, PNG bytes)``."""

    directory = Path(folder)
    directory.mkdir(parents=True, exist_ok=True)
    provider = get_image_provider()
    data = provider.render_panel(request)
    signature = "|".join(
        f"{key}={request.get(key, '')}" for key in sorted(
            ("description", "art_style", "mood", "lighting", "camera", "setting", "action", "dialogue", "caption", "characters")
        )
    )
    filename = panel_filename(
        scene_id,
        panel_number,
        int(request.get("variant") or 0),
        bool(request.get("webtoon")),
        signature,
    )
    (directory / filename).write_bytes(data)
    return filename, data
