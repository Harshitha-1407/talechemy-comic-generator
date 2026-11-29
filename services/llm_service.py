"""Swappable language-model service with a deterministic offline mock.

Talechemy defaults to ``mock`` mode. It never sends story text to a remote
provider unless a real adapter is explicitly installed and selected. The mock
is intentionally local, inspectable, and grounded in the project context that
Flask already stores in SQLite.
"""

from __future__ import annotations

import hashlib
import os
import re
from typing import Any, Callable, Iterable, Protocol, Sequence

__all__ = [
    "LlmProvider",
    "MockLlmProvider",
    "RealLlmProviderStub",
    "NoopLlmProvider",
    "get_llm_provider",
    "generate_suggestions",
    "build_context_summary",
    "generation_mode",
    "provider_name",
]


class LlmProvider(Protocol):
    """Interface every language-model provider must implement."""

    def generate(self, request: dict[str, Any]) -> dict[str, Any]:
        ...


class RealLlmProviderStub:
    """Clear failure for a configured real provider with no adapter installed.

    Replace this class with an adapter that implements :class:`LlmProvider` to
    connect a hosted model. Keeping the stub explicit prevents accidental
    network calls and makes the local-first behavior easy to verify.
    """

    def generate(self, request: dict[str, Any]) -> dict[str, Any]:
        raise RuntimeError(
            "TALECHEMY_LLM_PROVIDER=real is selected, but no real LLM adapter is "
            "installed. Keep TALECHEMY_LLM_PROVIDER=mock for offline generation, "
            "or implement services.llm_service.RealLlmProviderStub."
        )


class NoopLlmProvider:
    """Fallback provider that returns no options without inventing prose."""

    def generate(self, request: dict[str, Any]) -> dict[str, Any]:
        return {"source": "noop", "options": [], "provider": "noop"}


DEFAULT_PROVIDERS: dict[str, Callable[[], Any]] = {
    "mock": lambda: MockLlmProvider(),
    "real": lambda: RealLlmProviderStub(),
    "none": lambda: NoopLlmProvider(),
}


def _normalized_mode() -> str:
    return os.environ.get("TALECHEMY_LLM_PROVIDER", "mock").strip().lower() or "mock"


def generation_mode() -> str:
    """Return the configured provider mode (``mock`` by default)."""

    return _normalized_mode()


def provider_name(provider: Any) -> str:
    return os.environ.get("TALECHEMY_LLM_NAME") or provider.__class__.__name__


def get_llm_provider(mode: str | None = None) -> Any:
    """Construct a provider by name.

    Additional providers can be registered by extending
    :data:`DEFAULT_PROVIDERS` in code.
    """

    selected = (mode or _normalized_mode()).strip().lower() or "mock"
    factory = DEFAULT_PROVIDERS.get(selected)
    if factory is None:
        raise RuntimeError(
            f"Unknown LLM provider mode {selected!r}. Use 'mock', 'real', or 'none'."
        )
    return factory()


def _compact(value: Any, limit: int = 1200) -> str:
    return re.sub(r"\s+", " ", str(value or "")).strip()[:limit]


def _names(rows: Iterable[dict[str, Any]], key: str = "name", limit: int = 6) -> str:
    values = [_compact(row.get(key), 80) for row in rows if _compact(row.get(key), 80)]
    return ", ".join(dict.fromkeys(values))[:400] or "the cast"


def build_context_summary(
    world: dict[str, Any] | None,
    scene: dict[str, Any] | None = None,
    characters: Sequence[dict[str, Any]] | None = None,
    relationships: Sequence[dict[str, Any]] | None = None,
    scene_text: str = "",
    selection: str = "",
) -> dict[str, str]:
    """Normalize Flask data into stable strings used by every generation tool."""

    world = world or {}
    scene = scene or {}
    characters = list(characters or [])
    relationships = list(relationships or [])
    text = _compact(scene_text or scene.get("content") or "", 2400)
    focus = _compact(selection or "", 1200)
    relationship_text = "; ".join(
        f"{_compact(rel.get('source_name') or rel.get('from_name') or rel.get('character_a'), 60)}"
        f" and {_compact(rel.get('target_name') or rel.get('to_name') or rel.get('character_b'), 60)}: "
        f"{_compact(rel.get('bond_type') or rel.get('type') or rel.get('description'), 120)}"
        for rel in relationships[:8]
    )
    return {
        "title": _compact(world.get("title") or scene.get("title"), 160) or "Untitled story",
        "genre": _compact(world.get("genre"), 100) or "story",
        "writing_style": _compact(world.get("writing_style"), 200) or "literary",
        "art_style": _compact(world.get("art_style"), 200) or "illustrated",
        "first_spark": _compact(world.get("first_spark"), 400),
        "story_seed": _compact(world.get("story_seed"), 400),
        "character_seed": _compact(world.get("character_seed"), 400),
        "scene_title": _compact(scene.get("title"), 160),
        "characters": _names(characters),
        "character_profiles": "; ".join(
            f"{_compact(ch.get('name'), 60)} — role {_compact(ch.get('role'), 60)}, "
            f"trait {_compact(ch.get('appearance') or ch.get('personality'), 100)}"
            for ch in characters[:6]
        ),
        "relationships": relationship_text[:600],
        "scene_text": text,
        "selection": focus,
        "scene_tail": text[-500:],
    }


def _stem(context: dict[str, str], selection: str = "") -> str:
    source = selection or context["scene_tail"] or context["scene_text"] or context["first_spark"] or context["story_seed"]
    words = re.findall(r"[A-Za-z’']+", source)
    return " ".join(dict.fromkeys(word.lower() for word in words[-9:])) or "the quiet choice"


def _sentences(text: str, count: int = 2) -> list[str]:
    parts = [part.strip() for part in re.split(r"(?<=[.!?])\s+", text) if part.strip()]
    return parts[-count:] or [text.strip() or "The moment waits."]


def _mock_brainstorm(context: dict[str, str], selection: str) -> list[str]:
    stem = _stem(context, selection)
    genre = context["genre"]
    return [
        f"In {context['title']}, let {stem} reveal what {context['characters']} cannot say aloud.",
        f"Turn {stem} into a {genre.lower()} omen that changes how {context['title']} begins.",
        f"In {context['title']}, use {context['writing_style']} pacing: one quiet observation, then a single irreversible question about {stem}.",
        f"Connect {stem} to the established tension between {context['relationships'] or context['characters']}.",
    ]


def _mock_continue(context: dict[str, str], selection: str) -> list[str]:
    tail = _sentences(context["scene_text"] or selection or context["first_spark"], 1)[-1]
    stem = _stem(context, selection)
    return [
        f"The air tightened around {stem}. {context['characters']} moved as if the room had heard the same unspoken warning.",
        f"For a moment, nothing happened. Then {stem} mattered more than any of them expected, and the scene turned on that small fact.",
        f"'We should talk about {stem},' someone said, though every person in the room already knew the answer would cost them something.",
    ]


def _mock_rewrite(context: dict[str, str], selection: str) -> list[str]:
    source = _compact(selection or context["scene_tail"] or context["scene_text"], 500)
    stem = _stem(context, selection)
    return [
        f"Strip the scene to concrete detail: {stem}, breath, a held glance — then let the subtext carry the rest.",
        f"Rewrite the beat with shorter sentences and a sharper turn at the end: {source[:180]}",
        f"Keep the meaning, change the rhythm: begin with the consequence of {stem}, then reveal the cause in {context['writing_style']} prose.",
    ]


def _mock_dialogue(context: dict[str, str], selection: str) -> list[str]:
    stem = _stem(context, selection)
    names = [name.strip() for name in context["characters"].split(",")[:3] if name.strip() and name.strip() != "the cast"]
    a = names[0] if names else "Mara"
    b = names[1] if len(names) > 1 else "the stranger"
    return [
        f'"{a}: If we name {stem}, we have to choose. {b}: Then let us choose carefully."',
        f'"{b}: You keep saying {stem} like it is ordinary. {a}: It is only ordinary until it is not."',
        f'"{a}: I know what this looks like. {b}: No. You know what you want it to mean."',
    ]


def _mock_twist(context: dict[str, str], selection: str) -> list[str]:
    stem = _stem(context, selection)
    return [
        f"The clue about {stem} was planted by {context['characters']} to protect someone else.",
        f"The scene's real conflict is not {stem} but who gets to remember it afterward.",
        f"A second witness contradicts the account in {context['scene_title'] or context['title']}, turning the established bond into leverage.",
    ]


def _mock_summary(context: dict[str, str], selection: str) -> list[str]:
    source = _compact(selection or context["scene_text"] or context["first_spark"], 600)
    return [
        f"{context['scene_title'] or context['title']} turns on {_stem(context, selection)}: {_sentences(source, 1)[0]}",
        f"So far in {context['title']}: {context['characters']} face a {context['genre'].lower()} situation shaped by {context['first_spark'] or 'one unanswered question'}.",
        f"Current beat — {_sentences(source, 2)[0]}",
    ]


def _mock_traits(context: dict[str, str], selection: str) -> list[str]:
    profiles = context["character_profiles"] or context["characters"]
    return [
        f"Core contradiction: {profiles[:220]}; give them one habit that reveals it without explanation.",
        f"Voice cue: let this character use precise, concrete nouns when emotional and metaphor only when lying.",
        f"Want vs. fear: they pursue {context['story_seed'] or 'belonging'} while dreading the consequence of {_stem(context, selection)}.",
    ]


def _mock_panels(context: dict[str, str], selection: str, count: int = 5) -> list[str]:
    base = _stem(context, selection)
    beats = [
        f"Wide establishing shot: {context['first_spark'] or context['title']}, {context['art_style']} atmosphere.",
        f"Close-up: {context['characters']} notice {base}; mood turns.",
        f"Action beat: a choice is made around {base}, caught in dramatic perspective.",
        f"Quiet reaction: dialogue lands; the panel holds on the cost of the decision.",
        f"Cliffhanger: the consequence of {base} appears at the edge of the frame.",
    ]
    while len(beats) < count:
        beats.append(f"Insert beat {len(beats) + 1}: another angle on {base} in {context['art_style']}.")
    return [f"Panel {index + 1}: {beat}" for index, beat in enumerate(beats[:count])]


def _mock_insights(context: dict[str, str], selection: str) -> list[str]:
    return [
        f"Continuity: keep {context['art_style']} consistent across panels featuring {context['characters']}.",
        f"Pacing: alternate broad setting shots with tight reactions around {_stem(context, selection)}.",
        f"Character logic: the current beat works best if {context['characters']} wants something specific and fears its price.",
    ]


def _mock_scene_description(context: dict[str, str], selection: str) -> list[str]:
    stem = _stem(context, selection)
    return [
        f"{context['art_style']} scene of {stem}, shaped by {context['genre'].lower()} atmosphere and readable silhouettes.",
        f"A layered establishing image: {context['first_spark'] or context['title']}, with {context['characters']} small against the setting.",
        f"Focus on light and gesture: the moment before {stem} changes the scene.",
    ]


TOOL_ALIASES: dict[str, Callable[..., list[str]]] = {
    "brainstorm": _mock_brainstorm,
    "plot alternatives": _mock_brainstorm,
    "continue scene": _mock_continue,
    "rewrite selection": _mock_rewrite,
    "improve description": _mock_rewrite,
    "dialogue": _mock_dialogue,
    "twist": _mock_twist,
    "conflict": _mock_twist,
    "summarize chapter": _mock_summary,
    "summary": _mock_summary,
    "traits": _mock_traits,
    "character help": _mock_traits,
    "scene description": _mock_scene_description,
    "scene-to-panel breakdown": _mock_panels,
    "panel breakdown": _mock_panels,
    "story insights": _mock_insights,
    "insights": _mock_insights,
    "relationship progression": _mock_insights,
}


def _normalized_tool(value: Any) -> str:
    return re.sub(r"\s+", " ", str(value or "Brainstorm").strip().lower())


class MockLlmProvider:
    """Deterministic, context-aware provider used by default.

    Output is stable for the same tool, variant, and normalized context so it
    is easy to test and never changes silently between requests.
    """

    def generate(self, request: dict[str, Any]) -> dict[str, Any]:
        context = request.get("context")
        if not isinstance(context, dict):
            context = build_context_summary(
                request.get("world"),
                request.get("scene"),
                request.get("characters"),
                request.get("relationships"),
                str(request.get("scene_text") or ""),
                str(request.get("selection") or ""),
            )
        context = {key: _compact(value, 2400) for key, value in context.items() if isinstance(value, (str, int, float))}
        tool = _normalized_tool(request.get("tool") or request.get("feature"))
        selection = _compact(request.get("selection") or request.get("prompt") or context.get("selection"), 1200)
        variant = int(request.get("variant") or 0)
        requested = int(request.get("count") or request.get("panel_count") or 3)
        count = max(1, min(12, requested))
        builder = TOOL_ALIASES.get(tool, _mock_brainstorm)
        if builder is _mock_panels:
            options = builder(context, selection, count)
        else:
            options = builder(context, selection)

        # Rotate deterministically by variant, then fill the requested count by
        # cycling. Normal Muse requests ask for three; scene breakdowns can ask
        # for more panels without collapsing into duplicate text.
        offset = variant % len(options)
        rotated = options[offset:] + options[:offset]
        options = [rotated[index % len(rotated)] for index in range(min(count, max(len(rotated), 1)))]
        seed = hashlib.sha256(
            "|".join([tool, str(variant), context.get("title", ""), context.get("scene_text", ""), selection]).encode("utf-8")
        ).hexdigest()[:8]
        return {
            "source": "local",
            "mode": "mock",
            "provider": "MockLlmProvider",
            "tool": tool,
            "variant": variant,
            "seed": seed,
            "options": options,
        }


def generate_suggestions(request: dict[str, Any]) -> dict[str, Any]:
    """Generate suggestions through the configured provider.

    The request shape is intentionally simple so Flask and the service can be
    tested independently. Callers keep suggestions separate from story text
    until a user explicitly accepts or edits them.
    """

    provider = get_llm_provider()
    result = provider.generate(request)
    if not isinstance(result, dict):
        raise TypeError("LLM provider must return a dictionary.")
    result.setdefault("source", "local")
    result.setdefault("options", [])
    result.setdefault("provider", provider_name(provider))
    return result
