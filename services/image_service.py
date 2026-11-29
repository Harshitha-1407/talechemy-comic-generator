"""Swappable image generation service.

The default provider renders deterministic PNG drafts with Pillow. Set
``IMAGE_PROVIDER=cloudflare`` with backend-only credentials to generate through
Cloudflare Workers AI Flux instead; failures can fall back to the local mock.
All bytes are saved under Flask's static folders, and provider keys never reach
the browser. The legacy ``TALECHEMY_IMAGE_PROVIDER`` variable still overrides
the provider selection.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import io
import json
import logging
import math
import os
import random
import re
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Protocol

from PIL import Image, ImageDraw, ImageFilter, ImageFont, ImageOps

__all__ = [
    "ImageProvider",
    "ImageProviderError",
    "ImageProviderConfigurationError",
    "CloudflareApiError",
    "CloudflareImageProvider",
    "MockImageProvider",
    "RealImageProviderStub",
    "get_image_provider",
    "generation_mode",
    "effective_generation_mode",
    "generation_status",
    "provider_name",
    "build_portrait_prompt",
    "build_panel_prompt",
    "render_portrait_png",
    "render_panel_png",
    "save_portrait",
    "save_panel",
    "portrait_filename",
    "panel_filename",
    "PALETTES",
]

LOGGER = logging.getLogger(__name__)
_REPO_ROOT = Path(__file__).resolve().parent.parent


class ImageProvider(Protocol):
    def render_portrait(self, request: dict[str, Any]) -> bytes:
        ...

    def render_panel(self, request: dict[str, Any]) -> bytes:
        ...


class ImageProviderError(RuntimeError):
    """Base class for clear, route-safe image provider failures."""


class ImageProviderConfigurationError(ImageProviderError):
    """Raised when a selected provider cannot be used with the current config."""


class CloudflareApiError(ImageProviderError):
    """Raised when Cloudflare Workers AI rejects or cannot complete a request."""


def _load_backend_env(path: Path) -> None:
    """Load backend-only KEY=VALUE settings without overriding process env.

    ``python-dotenv`` is optional; this small parser keeps the Flask app free of
    a new hard dependency while still reading a root ``.env``. Values are only
    written to ``os.environ`` on the server and are never sent to templates.
    """

    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except OSError:
        return
    for line in lines:
        entry = line.strip()
        if not entry or entry.startswith("#"):
            continue
        if entry.startswith("export "):
            entry = entry[7:].strip()
        if "=" not in entry:
            continue
        key, value = entry.split("=", 1)
        key = key.strip()
        if not key or key in os.environ:
            continue
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in {"'", '"'}:
            value = value[1:-1]
        os.environ[key] = value


_load_backend_env(_REPO_ROOT / ".env")


def _env_text(name: str, default: str = "") -> str:
    return str(os.environ.get(name, default) or "").strip()


def _env_flag(name: str, default: bool) -> bool:
    value = _env_text(name)
    if not value:
        return default
    return value.lower() not in {"0", "false", "no", "off"}


def _normalize_provider_mode(value: str) -> str:
    mode = value.strip().lower() or "mock"
    if mode in {"cf", "workers-ai", "workers_ai", "cloudflare"}:
        return "cloudflare"
    if mode in {"local", "mock"}:
        return "mock"
    if mode in {"real", "stub"}:
        return "real"
    if mode in {"none", "disabled", "off"}:
        return "none"
    return mode


def _configured_provider_mode() -> str:
    # The legacy variable wins when explicitly set so older env files and
    # tests keep their established behavior.
    selected = _env_text("TALECHEMY_IMAGE_PROVIDER") or _env_text("IMAGE_PROVIDER") or "mock"
    return _normalize_provider_mode(selected)


def generation_mode() -> str:
    """Return the configured image provider mode."""

    return _configured_provider_mode()


def cloudflare_config() -> dict[str, Any]:
    """Return backend-only Cloudflare settings; callers must not expose tokens."""

    try:
        steps = int(_env_text("CLOUDFLARE_FLUX_STEPS", "4") or 4)
    except ValueError:
        steps = 4
    try:
        timeout = float(_env_text("CLOUDFLARE_REQUEST_TIMEOUT", "45") or 45)
    except ValueError:
        timeout = 45.0
    return {
        "account_id": _env_text("CLOUDFLARE_ACCOUNT_ID"),
        "api_token": _env_text("CLOUDFLARE_API_TOKEN"),
        "model": _env_text("CLOUDFLARE_FLUX_MODEL", "@cf/black-forest-labs/flux-1-schnell")
        or "@cf/black-forest-labs/flux-1-schnell",
        "steps": min(8, max(1, steps)),
        "timeout": min(180.0, max(1.0, timeout)),
        "fallback_to_mock": _env_flag("CLOUDFLARE_FALLBACK_TO_MOCK", True),
    }


def cloudflare_is_configured() -> bool:
    config = cloudflare_config()
    return bool(config["account_id"] and config["api_token"])


def effective_generation_mode() -> str:
    """Report the mode the app can actually use right now."""

    selected = generation_mode()
    if selected == "cloudflare" and not cloudflare_is_configured() and cloudflare_config()["fallback_to_mock"]:
        return "mock"
    return selected


def generation_status() -> dict[str, Any]:
    """Public, token-free provider status for the generation modes endpoint."""

    config = cloudflare_config()
    return {
        "configured_mode": generation_mode(),
        "effective_mode": effective_generation_mode(),
        "cloudflare": {
            "configured": cloudflare_is_configured(),
            "model": config["model"],
            "steps": config["steps"],
            "fallback_to_mock": config["fallback_to_mock"],
            "account_id_set": bool(config["account_id"]),
            "api_token_set": bool(config["api_token"]),
        },
    }


def provider_name(provider: Any) -> str:
    return os.environ.get("TALECHEMY_IMAGE_NAME") or provider.__class__.__name__


def _flatten_values(value: Any) -> str:
    if isinstance(value, (list, tuple, set)):
        return ", ".join(_compact_text(item, 120) for item in value if _compact_text(item, 120))
    return _compact_text(value)


PORTRAIT_TRAIT_LABELS = (
    ("hairstyle", "hairstyle"),
    ("hair_length", "hair length"),
    ("hair_color", "hair color"),
    ("eye_shape", "eye shape"),
    ("eye_color", "eye color"),
    ("skin_tone", "skin tone"),
    ("facial_detail", "facial details"),
    ("expression", "expression"),
    ("outfit", "attire"),
    ("accessories", "accessories"),
)


def _visual_traits(visual: dict[str, Any] | None) -> str:
    visual = visual if isinstance(visual, dict) else {}
    traits = []
    for key, label in PORTRAIT_TRAIT_LABELS:
        value = _flatten_values(visual.get(key))
        if value:
            traits.append(f"{label}: {value}")
    art_style = _flatten_values(visual.get("art_style"))
    if art_style:
        traits.append(f"art style: {art_style}")
    return "; ".join(traits)


def build_portrait_prompt(request: dict[str, Any]) -> str:
    """Build a deterministic, anatomy-aware prompt for a character portrait."""

    visual = request.get("visual") if isinstance(request.get("visual"), dict) else {}
    name = _compact_text(request.get("name"), 80) or "the character"
    role = _compact_text(request.get("role"), 100)
    appearance = _compact_text(request.get("appearance"), 500)
    art_style = _compact_text(request.get("art_style") or visual.get("art_style"), 160)
    mood = _compact_text(request.get("mood"), 120)
    lighting = _compact_text(request.get("lighting"), 120)
    camera = _compact_text(request.get("camera"), 120) or "centered three-quarter bust portrait"
    world = _compact_text(request.get("world_title"), 120)
    genre = _compact_text(request.get("world_genre"), 80)
    traits = _visual_traits(visual)

    lead = f"Create a polished {art_style or 'storybook'} character portrait of {name}"
    if role:
        lead += f", {role}"
    if world:
        lead += f" from {world}"
    if genre:
        lead += f", a {genre} story"
    lines = [lead + "."]
    if appearance:
        lines.append(f"Appearance: {appearance}.")
    if traits:
        lines.append(f"Visual traits: {traits}.")
    direction = [f"Framing: {camera}"]
    if mood:
        direction.append(f"mood: {mood}")
    if lighting:
        direction.append(f"lighting: {lighting}")
    lines.append(", ".join(direction) + ".")
    lines.append(
        "Anatomical consistency: one clear head with aligned eyes, brows, nose, mouth, and ears; "
        "jaw and chin flow into a proportional neck; neck meets natural shoulders and collarbone; "
        "shading is soft and the outfit collar sits naturally over the shoulders and neck."
    )
    lines.append(
        "Clean single character, centered composition, no text, no captions, no speech bubbles, "
        "no logos, no watermark, no extra limbs."
    )
    return " ".join(lines)[:6000]


def build_panel_prompt(request: dict[str, Any]) -> str:
    """Build a comic-panel prompt while leaving dialogue/captions to the UI."""

    art_style = _compact_text(request.get("art_style"), 160) or "storybook comics"
    description = _compact_text(request.get("description"), 1800)
    action = _compact_text(request.get("action"), 800)
    setting = _compact_text(request.get("setting"), 500)
    mood = _compact_text(request.get("mood"), 120)
    lighting = _compact_text(request.get("lighting"), 120)
    camera = _compact_text(request.get("camera"), 160) or "cinematic panel perspective"
    panel_number = request.get("panel_number") or 1
    total_panels = request.get("total_panels") or 1
    webtoon = bool(request.get("webtoon"))
    characters = request.get("characters") if isinstance(request.get("characters"), list) else []

    lines = [
        f"Create one {art_style} comic panel illustration, panel {panel_number} of {total_panels}"
        + (" in a vertical webtoon layout." if webtoon else ".")
    ]
    if description:
        lines.append(f"Scene: {description}.")
    if action:
        lines.append(f"Action: {action}.")
    if setting:
        lines.append(f"Setting: {setting}.")
    if characters:
        descriptions = []
        for character in characters[:6]:
            if not isinstance(character, dict):
                continue
            name = _compact_text(character.get("name"), 80) or "a cast member"
            role = _compact_text(character.get("role"), 80)
            appearance = _compact_text(character.get("appearance"), 300)
            traits = _visual_traits(character.get("visual") or {})
            detail = name + (f", {role}" if role else "")
            if appearance:
                detail += f"; appearance: {appearance}"
            if traits:
                detail += f"; visual traits: {traits}"
            descriptions.append(detail)
        if descriptions:
            lines.append("Cast: " + "; ".join(descriptions) + ".")
    direction = [f"camera: {camera}"]
    if mood:
        direction.append(f"mood: {mood}")
    if lighting:
        direction.append(f"lighting: {lighting}")
    lines.append("Art direction: " + ", ".join(direction) + ".")
    lines.append(
        "Keep dialogue and captions as editable UI overlays: leave clean negative space and do not "
        "render any text, speech bubbles, captions, logos, watermarks, or panel borders in the image."
    )
    lines.append("Consistent anatomy, coherent character likenesses, no extra limbs.")
    return " ".join(lines)[:6000]


def _api_error_message(payload: Any, status: int | None = None) -> str:
    errors = payload.get("errors") if isinstance(payload, dict) else None
    messages = []
    for error in errors or []:
        if isinstance(error, dict):
            messages.append(_compact_text(error.get("message") or error.get("code") or error, 300))
        else:
            messages.append(_compact_text(error, 300))
    detail = "; ".join(messages[:3]) or "no error details returned"
    prefix = f"Cloudflare Workers AI request failed (HTTP {status})" if status else "Cloudflare Workers AI request failed"
    return f"{prefix}: {detail}"[:700]


def _cloudflare_image_request(prompt: str, config: dict[str, Any]) -> tuple[bytes, str]:
    account_id = config["account_id"]
    api_token = config["api_token"]
    if not account_id or not api_token:
        raise ImageProviderConfigurationError(
            "Cloudflare image generation requires CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN "
            "in the backend .env file."
        )
    model = urllib.parse.quote(str(config["model"]), safe="@/._-")
    url = f"https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/run/{model}"
    body = {"prompt": _compact_text(prompt, 6000)}
    steps = config.get("steps")
    if steps is not None:
        body["steps"] = steps
    request = urllib.request.Request(
        url,
        data=json.dumps(body).encode("utf-8"),
        headers={
            "Authorization": f"Bearer {api_token}",
            "Content-Type": "application/json",
            "Accept": "application/json, image/*",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=config["timeout"]) as response:
            return response.read(), str(response.headers.get("Content-Type", ""))
    except urllib.error.HTTPError as exc:
        raw = exc.read(4096).decode("utf-8", "replace")
        try:
            payload = json.loads(raw)
        except (TypeError, ValueError):
            payload = None
        message = _api_error_message(payload, exc.code)
        LOGGER.error("Cloudflare Workers AI image request failed: %s", message)
        raise CloudflareApiError(message) from exc
    except urllib.error.URLError as exc:
        message = f"Cloudflare Workers AI was unreachable: {_compact_text(exc.reason, 250)}"
        LOGGER.error("%s", message)
        raise CloudflareApiError(message) from exc
    except TimeoutError as exc:
        message = "Cloudflare Workers AI image request timed out."
        LOGGER.error("%s", message)
        raise CloudflareApiError(message) from exc


def _decode_cloudflare_image(raw: bytes, content_type: str) -> Image.Image:
    if not raw:
        raise CloudflareApiError("Cloudflare returned an empty image response.")
    image_data = raw
    if not content_type.lower().startswith("image/"):
        try:
            payload = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, TypeError, ValueError) as exc:
            raise CloudflareApiError("Cloudflare returned an unreadable image response.") from exc
        if isinstance(payload, dict) and payload.get("success") is False:
            raise CloudflareApiError(_api_error_message(payload))
        candidates = []
        if isinstance(payload, dict):
            result = payload.get("result")
            candidates.extend([payload.get("image"), payload.get("data")])
            if isinstance(result, dict):
                candidates.extend([result.get("image"), result.get("data"), result.get("output")])
            elif isinstance(result, str):
                candidates.append(result)
        encoded = next((item for item in candidates if isinstance(item, str) and item.strip()), "")
        if encoded.startswith("data:"):
            encoded = encoded.split(",", 1)[-1]
        if not encoded:
            raise CloudflareApiError("Cloudflare response did not contain a base64 image payload.")
        try:
            image_data = base64.b64decode(encoded, validate=True)
        except (binascii.Error, ValueError) as exc:
            raise CloudflareApiError("Cloudflare returned an invalid base64 image payload.") from exc
    try:
        image = Image.open(io.BytesIO(image_data))
        image.load()
        return image
    except OSError as exc:
        raise CloudflareApiError("Cloudflare returned image bytes Pillow could not decode.") from exc


def _encode_png(image: Image.Image, size: tuple[int, int]) -> bytes:
    fitted = ImageOps.fit(image.convert("RGB"), size, method=Image.Resampling.LANCZOS, centering=(0.5, 0.45))
    buffer = io.BytesIO()
    fitted.save(buffer, format="PNG", optimize=True)
    return buffer.getvalue()


class CloudflareImageProvider:
    """Generate illustrations through Cloudflare Workers AI Flux with mock fallback."""

    def __init__(self, config: dict[str, Any] | None = None):
        self.config = config or cloudflare_config()

    def _fallback(self, request: dict[str, Any], kind: str, reason: ImageProviderError) -> bytes:
        if not self.config.get("fallback_to_mock"):
            raise reason
        LOGGER.warning("Cloudflare image generation failed (%s); using local mock fallback.", reason)
        provider = MockImageProvider()
        return provider.render_portrait(request) if kind == "portrait" else provider.render_panel(request)

    def _render(self, request: dict[str, Any], kind: str) -> bytes:
        prompt = build_portrait_prompt(request) if kind == "portrait" else build_panel_prompt(request)
        if kind == "portrait":
            size = (720, 900)
        else:
            size = (720, 1080) if bool(request.get("webtoon")) else (960, 640)
        try:
            raw, content_type = _cloudflare_image_request(prompt, self.config)
            image = _decode_cloudflare_image(raw, content_type)
            return _encode_png(image, size)
        except ImageProviderError as exc:
            return self._fallback(request, kind, exc)

    def render_portrait(self, request: dict[str, Any]) -> bytes:
        return self._render(request, "portrait")

    def render_panel(self, request: dict[str, Any]) -> bytes:
        return self._render(request, "panel")


class RealImageProviderStub:
    """Explicit legacy failure mode until a hosted adapter is installed."""

    def render_portrait(self, request: dict[str, Any]) -> bytes:
        raise ImageProviderConfigurationError(
            "TALECHEMY_IMAGE_PROVIDER=real is selected, but no real image adapter "
            "is installed. Use IMAGE_PROVIDER=cloudflare with backend credentials, "
            "TALECHEMY_IMAGE_PROVIDER=mock for offline local generation, or "
            "TALECHEMY_IMAGE_PROVIDER=none to disable generation."
        )

    def render_panel(self, request: dict[str, Any]) -> bytes:
        return self.render_portrait(request)


class NoopImageProvider:
    def render_portrait(self, request: dict[str, Any]) -> bytes:
        raise ImageProviderConfigurationError("Image generation is disabled (IMAGE_PROVIDER=none).")

    def render_panel(self, request: dict[str, Any]) -> bytes:
        return self.render_portrait(request)


def get_image_provider(mode: str | None = None) -> Any:
    """Construct a provider by name from backend environment configuration."""

    selected = _normalize_provider_mode(mode or generation_mode())
    if selected == "mock":
        return MockImageProvider()
    if selected == "cloudflare":
        config = cloudflare_config()
        if not config["account_id"] or not config["api_token"]:
            message = (
                "Cloudflare image generation requires CLOUDFLARE_ACCOUNT_ID and "
                "CLOUDFLARE_API_TOKEN in the backend .env file."
            )
            if config["fallback_to_mock"]:
                LOGGER.warning("%s Falling back to local mock generation.", message)
                return MockImageProvider()
            raise ImageProviderConfigurationError(message)
        return CloudflareImageProvider(config)
    if selected == "real":
        return RealImageProviderStub()
    if selected == "none":
        return NoopImageProvider()
    raise ImageProviderConfigurationError(
        f"Unknown image provider mode {selected!r}. Use 'cloudflare', 'mock', 'real', or 'none'."
    )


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
    sx, sy = width / 360.0, height / 460.0
    camera_text = camera.lower()
    if "close" in camera_text or "portrait" in camera_text:
        zoom, y_shift = 1.08, 10
    elif "low" in camera_text:
        zoom, y_shift = 0.96, 22
    elif "wide" in camera_text:
        zoom, y_shift = 0.92, 2
    else:
        zoom, y_shift = 1.0, 8

    def px(value: float) -> int:
        return int(round((180 + (value - 180) * zoom) * sx))

    def py(value: float) -> int:
        return int(round((y_shift + 230 + (value - 230) * zoom) * sy))

    def point(x: float, y: float) -> tuple[int, int]:
        return px(x), py(y)

    def box(x1: float, y1: float, x2: float, y2: float) -> tuple[int, int, int, int]:
        return px(x1), py(y1), px(x2), py(y2)

    def weight(value: float) -> int:
        return max(1, int(round(value * (sx + sy) / 2)))

    def polygon(points, fill: str, outline: str | None = None, stroke: float = 0) -> None:
        draw.polygon([point(x, y) for x, y in points], fill=fill, outline=outline, width=weight(stroke) if outline else 1)

    def ellipse(cx: float, cy: float, rx: float, ry: float, fill: str | None = None, outline: str | None = None, stroke: float = 0) -> None:
        draw.ellipse(box(cx - rx, cy - ry, cx + rx, cy + ry), fill=fill, outline=outline, width=weight(stroke) if outline else 1)

    def stroke(points, color: str, size: float, joint: str = "curve") -> None:
        draw.line([point(x, y) for x, y in points], fill=color, width=weight(size), joint=joint)

    expression = str(visual.get("expression", "")).lower()
    face_shape = str(visual.get("facial_detail", "")).lower()
    accessories = str(visual.get("accessories", "")).lower()
    eye_shape = str(visual.get("eye_shape", "")).lower()
    hair_style = str(visual.get("hairstyle", "")).lower()
    outfit_text = str(visual.get("outfit", "")).lower()
    bold = _style_name(art_style) in {
        "ink & wash", "manga ink", "graphic novel", "woodcut folktale",
    }
    palette = PALETTES.get(_style_name(art_style), PALETTES["watercolor storybook"])
    skin = _named_color(visual.get("skin_tone"), SKIN_TONES, "#D8A982")
    hair = _named_color(visual.get("hair_color"), HAIR_COLORS, "#744A35")
    eyes = _named_color(visual.get("eye_color"), EYE_COLORS, "#6B4A35")
    outfit = _named_color(visual.get("outfit"), OUTFIT_COLORS, palette[4])
    outfit_body = _mix(outfit, palette[1], 0.22)
    ink = _mix(palette[4], "#1A1B26", 0.25)
    outline_color = ink if bold else None
    hair_bottom = 252 if "short" in str(visual.get("hair_length", "")).lower() else (
        402 if "long" in str(visual.get("hair_length", "")).lower() and "waist" not in str(visual.get("hair_length", "")).lower() else (
            448 if "waist" in str(visual.get("hair_length", "")).lower() or "flowing" in str(visual.get("hair_length", "")).lower() else 352
        )
    )

    # Quiet background motifs keep each character portrait distinct.
    rng = random.Random(_seed_for("portrait-motifs", {"visual": visual, "variant": variant, "camera": camera}))
    for _ in range(9):
        mx = rng.randrange(40, width - 40)
        my = rng.randrange(40, height - 180)
        radius = rng.randrange(12, 38)
        fill = _mix(palette[rng.randrange(1, 4)], palette[0], 0.35)
        draw.ellipse((mx - radius, my - radius, mx + radius, my + radius), fill=fill)
    if "moon" in lighting.lower() or "gloomy" in mood.lower():
        draw.ellipse((width - 160, 72, width - 80, 152), fill=_mix(palette[1], "#FFFFFF", 0.45))

    # Back hair sits behind the shoulders and torso.
    ellipse(180, (110 + hair_bottom) / 2, 68, max(60, (hair_bottom - 110) / 2), hair)
    polygon(
        [(112, 160), (122, hair_bottom), (150, hair_bottom - 8), (210, hair_bottom - 8), (238, hair_bottom), (248, 160)],
        hair,
    )
    stroke([(126, 136), (152, 108), (180, 92), (210, 108), (234, 136)], _mix(hair, "#FFFFFF", 0.28), 3)

    # Shoulders and outfit body.
    polygon(
        [(30, 460), (44, 360), (118, 322), (140, 312), (156, 316), (180, 340), (204, 316), (220, 312), (242, 322), (316, 360), (330, 460)],
        outfit_body,
        outline_color,
        1.5 if bold else 0,
    )
    polygon([(52, 460), (60, 368), (122, 328), (138, 460)], _mix(outfit_body, "#000000", 0.08))
    polygon([(308, 460), (300, 368), (238, 328), (222, 460)], _mix(outfit_body, "#FFFFFF", 0.08))
    if "cloak" in outfit_text:
        polygon([(30, 460), (38, 350), (112, 318), (142, 460)], _mix(outfit_body, "#000000", 0.1))
        polygon([(330, 460), (322, 350), (248, 318), (218, 460)], _mix(outfit_body, "#FFFFFF", 0.09))
    if "robe" in outfit_text:
        polygon([(18, 460), (34, 344), (116, 318), (150, 460)], outfit_body)
        polygon([(342, 460), (326, 344), (244, 318), (210, 460)], outfit_body)

    # Neck bridges the jaw into the shoulder line before the collar is laid over it.
    polygon(
        [(154, 246), (154, 318), (157, 327), (160, 338), (168, 344), (180, 344), (192, 344), (200, 338), (203, 327), (206, 318), (206, 246)],
        skin,
        outline_color,
        1.4 if bold else 0,
    )
    polygon([(154, 246), (154, 318), (157, 327), (160, 338), (168, 344), (180, 344), (180, 246)], _mix(skin, "#000000", 0.09))
    polygon([(206, 246), (206, 318), (203, 327), (200, 338), (192, 344), (180, 344), (180, 246)], _mix(skin, "#000000", 0.11))
    stroke([(167, 268), (166, 300), (168, 322), (172, 334)], _mix(skin, "#FFFFFF", 0.22), 5)

    # Collars sit over the base of the neck and the shoulder seams.
    if "cloak" in outfit_text:
        polygon([(112, 324), (132, 305), (156, 314), (180, 350), (204, 314), (228, 305), (248, 324), (226, 356), (206, 330), (180, 360), (154, 330), (134, 356)], outfit_body, outline_color, 1.6 if bold else 0)
        stroke([(124, 320), (152, 306), (180, 300), (208, 306), (236, 320)], _mix(outfit, "#FFFFFF", 0.5), 3)
    elif "dress" in outfit_text:
        polygon([(132, 326), (150, 312), (162, 328), (180, 352), (198, 328), (210, 312), (228, 326), (216, 350), (198, 366), (180, 368), (162, 366), (144, 350)], outfit_body, outline_color, 1.6 if bold else 0)
        stroke([(150, 320), (180, 356), (210, 320)], _mix(outfit, "#FFFFFF", 0.55), 3)
    elif "scarf" in outfit_text:
        polygon([(120, 320), (150, 306), (180, 302), (210, 306), (240, 320), (246, 350), (180, 370), (114, 350)], outfit_body, outline_color, 1.6 if bold else 0)
        stroke([(132, 326), (180, 346), (228, 326)], _mix(outfit, "#FFFFFF", 0.5), 3)
        polygon([(204, 346), (224, 430), (202, 434), (186, 356)], outfit_body, outline_color, 1.6 if bold else 0)
    elif "robe" in outfit_text:
        polygon([(110, 318), (140, 300), (160, 310), (180, 346), (200, 310), (220, 300), (250, 318), (232, 352), (208, 330), (180, 360), (152, 330), (128, 352)], outfit_body, outline_color, 1.6 if bold else 0)
        stroke([(180, 350), (180, 446)], "#E6C37A", 3)
    elif "tunic" in outfit_text:
        polygon([(136, 322), (154, 312), (180, 306), (206, 312), (224, 322), (218, 348), (180, 364), (142, 348)], outfit_body, outline_color, 1.6 if bold else 0)
        stroke([(148, 328), (180, 344), (212, 328)], _mix(outfit, "#FFFFFF", 0.5), 2.5)
    else:
        polygon([(120, 320), (158, 312), (180, 352), (151, 358)], outfit_body, outline_color, 1.6 if bold else 0)
        polygon([(240, 320), (202, 312), (180, 352), (209, 358)], outfit_body, outline_color, 1.6 if bold else 0)
        polygon([(158, 312), (180, 348), (202, 312), (194, 308), (180, 332), (166, 308)], "#FDF7EA", outline_color, 1.3 if bold else 0)
        stroke([(180, 352), (180, 460)], _mix(outfit_body, "#000000", 0.35), 2)

    # Ears first, then a tapered face so the chin meets the neck cleanly.
    ellipse(106, 190, 13, 21, skin, outline_color, 1.4 if bold else 0)
    ellipse(254, 190, 13, 21, skin, outline_color, 1.4 if bold else 0)
    stroke([(101, 184), (108, 190), (103, 200)], _mix(skin, ink, 0.35), 2)
    stroke([(259, 184), (252, 190), (257, 200)], _mix(skin, ink, 0.35), 2)
    polygon(
        [(180, 96), (206, 99), (228, 110), (245, 130), (252, 158), (252, 188), (246, 218), (230, 248), (204, 268), (180, 274), (156, 268), (130, 248), (114, 218), (108, 188), (108, 158), (115, 130), (132, 110), (154, 99)],
        skin,
        outline_color,
        2 if bold else 0,
    )
    ellipse(148, 148, 24, 30, _mix(skin, "#FFFFFF", 0.14))
    stroke([(150, 257), (180, 279), (210, 257)], _mix(skin, ink, 0.32), 3)

    # Eyes stay anchored to a fixed facial grid regardless of the selected option.
    eye_y = 188
    eye_width = 15 if "wide" in eye_shape else 13
    for side in (-1, 1):
        ex = 180 + side * 32
        if "round" in eye_shape:
            ellipse(ex, eye_y, 13, 15, "#FFFFFF", outline_color or ink, 1.2)
        elif "wide" in eye_shape:
            ellipse(ex, eye_y, 15, 17, "#FFFFFF", outline_color or ink, 1.2)
        elif "sharp" in eye_shape:
            polygon([(ex - 18, 188), (ex - 9, 180), (ex + 9, 180), (ex + 18, 188), (ex + 9, 198), (ex - 9, 198)], "#FFFFFF", outline_color or ink, 1.2)
        elif "hooded" in eye_shape:
            polygon([(ex - 17, 190), (ex, 178), (ex + 17, 190), (ex, 202)], "#FFFFFF", outline_color or ink, 1.2)
            stroke([(ex - 18, 186), (ex, 172), (ex + 18, 186)], hair, 5)
        else:
            polygon([(ex - 17, 188), (ex, 176), (ex + 17, 188), (ex, 201)], "#FFFFFF", outline_color or ink, 1.2)
        iris_radius = 7.5 if "wide" in eye_shape else 6.5
        ellipse(ex, eye_y + 1, iris_radius, iris_radius, eyes)
        ellipse(ex, eye_y + 1, 2.8, 2.8, "#25232A")
        ellipse(ex - 3, eye_y - 3, 1.8, 1.8, "#FFFFFF")

    # Brows, nose, and mouth move with expression but stay on the same grid.
    if "resolute" in expression or "stern" in expression:
        stroke([(132, 162), (148, 160), (164, 158)], hair, 6)
        stroke([(196, 158), (212, 160), (228, 162)], hair, 6)
    elif "melanch" in expression or "sad" in expression:
        stroke([(132, 156), (148, 159), (164, 163)], hair, 5)
        stroke([(196, 163), (212, 159), (228, 156)], hair, 5)
    elif "curious" in expression:
        stroke([(132, 158), (148, 150), (164, 157)], hair, 6)
        stroke([(196, 157), (212, 150), (228, 158)], hair, 6)
    else:
        stroke([(132, 163), (148, 157), (164, 162)], hair, 5)
        stroke([(196, 162), (212, 157), (228, 163)], hair, 5)
    stroke([(178, 202), (173, 218), (180, 225), (187, 218)], _mix(skin, ink, 0.38), 2)
    if "smile" in expression or "warm" in expression or "joy" in expression:
        stroke([(162, 245), (170, 252), (180, 256), (190, 252), (198, 245)], "#9C5960", 3)
    elif "sad" in expression or "weep" in expression or "melanch" in expression:
        stroke([(166, 255), (174, 249), (180, 247), (188, 249), (194, 255)], "#9C5960", 3)
    elif "curious" in expression:
        ellipse(180, 250, 6, 8, "#9C5960")
    else:
        stroke([(166, 250), (180, 252), (194, 250)], "#9C5960", 3)

    if "scar" in face_shape:
        stroke([(218, 202), (222, 214), (226, 226)], "#B77B72", 3)
        stroke([(214, 209), (222, 205)], "#B77B72", 2)
        stroke([(222, 216), (230, 212)], "#B77B72", 2)
    if "freckle" in face_shape:
        for dx, dy in ((-50, 28), (-42, 34), (-54, 37), (42, 28), (50, 34), (54, 37)):
            ellipse(180 + dx, 186 + dy, 2, 2, "#A06F5C")
    if "beauty" in face_shape:
        ellipse(218, 232, 3.2, 3.2, "#5C3F3A")
    if "cheek" in face_shape or "sharp" in face_shape:
        polygon([(118, 212), (138, 228), (156, 230), (138, 238), (122, 228)], _mix(skin, "#000000", 0.08))
        polygon([(242, 212), (222, 228), (204, 230), (222, 238), (238, 228)], _mix(skin, "#000000", 0.08))

    # Front hair frames the face without shifting the feature grid.
    if "buzz" in hair_style or "shaved" in hair_style:
        polygon([(112, 158), (116, 122), (132, 100), (156, 92), (180, 92), (204, 92), (228, 100), (244, 122), (248, 158), (232, 142), (214, 132), (198, 128), (185, 145), (164, 150), (142, 142), (128, 138), (118, 146)], hair, outline_color, 1.4 if bold else 0)
    else:
        polygon([(104, 164), (108, 126), (120, 102), (142, 86), (166, 80), (180, 78), (198, 82), (222, 94), (242, 116), (252, 142), (256, 164), (238, 145), (220, 132), (202, 126), (188, 150), (160, 158), (137, 144), (123, 139), (112, 151)], hair, outline_color, 1.4 if bold else 0)
        if "braid" in hair_style:
            stroke([(250, 146), (268, 180), (262, hair_bottom - 30), (254, hair_bottom)], hair, 17)
            for index in range(4):
                by = 158 + index * 25
                ellipse(263 - index * 2, by, 11, 9, hair, "#FFFFFF", 1)
        elif "bob" in hair_style:
            polygon([(104, 166), (108, 118), (136, 88), (180, 86), (224, 88), (252, 118), (256, 166), (252, min(hair_bottom, 228)), (240, 210), (234, 176), (214, 158), (194, 148), (176, 148), (150, 148), (128, 160), (118, 178), (110, 212), (104, 222)], hair, outline_color, 1.4 if bold else 0)
            stroke([(116, 166), (148, 130), (180, 130), (212, 130), (244, 166)], _mix(hair, "#FFFFFF", 0.28), 3)
        elif "ponytail" in hair_style:
            polygon([(248, 116), (275, 132), (282, 168), (268, hair_bottom - 8), (258, hair_bottom + 4), (244, hair_bottom - 6), (242, hair_bottom - 20), (252, 174), (250, 142), (240, 124)], hair, outline_color, 1.4 if bold else 0)
            ellipse(250, 122, 11, 11, hair, "#E6C37A", 2)
            stroke([(122, 138), (164, 104), (206, 126)], _mix(hair, "#FFFFFF", 0.28), 3)
        elif "curl" in hair_style:
            for cx, cy, radius in ((120, 130, 18), (146, 108, 18), (176, 98, 19), (208, 108, 18), (238, 130, 18), (112, 164, 17), (248, 164, 17)):
                ellipse(cx, cy, radius, radius, hair)
            stroke([(128, 156), (180, 130), (232, 156)], _mix(hair, "#FFFFFF", 0.25), 3)
        else:
            stroke([(104, 158), (96, 190), (100, hair_bottom - 16), (108, hair_bottom + 6), (99, hair_bottom + 12)], hair, 15)
            stroke([(256, 158), (264, 190), (260, hair_bottom - 16), (252, hair_bottom + 6), (261, hair_bottom + 12)], hair, 15)
            stroke([(132, 120), (161, 101), (193, 112)], _mix(hair, "#FFFFFF", 0.3), 4)

    # Accessories follow the collar and eye grid.
    if "glasses" in accessories:
        for side in (-1, 1):
            ex = 180 + side * 32
            ellipse(ex, 188, 22, 22, outline=ink, stroke=3.4)
        stroke([(170, 186), (180, 180), (190, 186)], ink, 3.4)
        stroke([(126, 185), (105, 181)], ink, 3.4)
        stroke([(234, 185), (255, 181)], ink, 3.4)
    if "compass" in accessories:
        ellipse(142, 366, 17, 17, "#D8B26B", "#7B6135", 2.5)
        ellipse(142, 366, 11, 11, "#FFF7DF", "#7B6135", 1.2)
        polygon([(142, 357), (146, 366), (142, 375), (138, 366)], "#9B4F45")
    if "star" in accessories:
        polygon([(224, 350), (229, 362), (242, 362), (232, 370), (236, 383), (224, 375), (212, 383), (216, 370), (206, 362), (219, 362)], "#E6C37A", "#8A6D3F", 1.5)
    if "locket" in accessories:
        stroke([(152, 318), (180, 346), (208, 318)], "#C9CDD4", 3)
        stroke([(180, 336), (180, 356)], "#C9CDD4", 3)
        ellipse(180, 364, 10, 10, "#E6E9EE", "#8D939F", 2)
    if "satchel" in accessories or "bag" in accessories:
        stroke([(118, 330), (246, 438)], "#7B5A46", 9)
        polygon([(222, 408), (272, 408), (282, 452), (212, 452)], "#8B6048", "#5F4234", 2)
        stroke([(226, 424), (248, 436), (270, 424)], "#D8B26B", 3)

    # Mood and lighting overlays are applied last so they read as art direction.
    if "gloomy" in mood.lower() or "melanch" in mood.lower() or "tense" in mood.lower() or "mysterious" in mood.lower():
        image = Image.alpha_composite(image.convert("RGBA"), Image.new("RGBA", image.size, (40, 38, 65, 30))).convert("RGB")
    if "warm" in lighting.lower() or "golden" in lighting.lower() or "candle" in lighting.lower() or "warm" in mood.lower() or "hopeful" in mood.lower():
        image = Image.alpha_composite(image.convert("RGBA"), Image.new("RGBA", image.size, (255, 190, 120, 26))).convert("RGB")
    if "cool" in lighting.lower() or "moon" in lighting.lower():
        image = Image.alpha_composite(image.convert("RGBA"), Image.new("RGBA", image.size, (150, 200, 255, 26))).convert("RGB")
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


def _compact_text(value: str, limit: int = 400) -> str:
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
        f"{key}={kwargs.get(key, '')}" for key in (
            "art_style", "mood", "lighting", "camera", "role", "appearance",
            "world_title", "world_genre", "generation_token",
        )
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
            ("description", "art_style", "mood", "lighting", "camera", "setting", "action", "dialogue", "caption", "characters", "generation_token")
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
