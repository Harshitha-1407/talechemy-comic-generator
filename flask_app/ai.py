"""Offline, deterministic Muse engine.

Talechemy never puts provider keys in the browser. This module provides a
local idea engine so the Story Workshop works without external credentials.
Suggestions are always kept separate from the manuscript until the author
explicitly accepts or edits them.
"""

from __future__ import annotations

import hashlib
import re
from typing import Any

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


def _sentences(text: str) -> list[str]:
    parts = re.split(r"(?<=[.!?])\s+", (text or "").strip())
    return [part.strip() for part in parts if part.strip()]


def _short(text: str, limit: int = 110) -> str:
    text = " ".join((text or "").split())
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"


def _excerpt(selection: str, scene: dict[str, Any] | None) -> str:
    chosen = _short(selection)
    if chosen:
        return chosen
    content = (scene or {}).get("content") or ""
    return _short(_sentences(content)[0] if _sentences(content) else "the first page is still blank")


def _names(characters: list[dict[str, Any]]) -> tuple[str, str]:
    first = characters[0]["name"].split()[0] if characters else "your protagonist"
    second = characters[1]["name"].split()[0] if len(characters) > 1 else "another character"
    return first, second


def _rotate(items: list[str], variant: int, count: int) -> list[str]:
    if not items:
        return []
    offset = variant % len(items)
    ordered = items[offset:] + items[:offset]
    result: list[str] = []
    for item in ordered:
        if item not in result:
            result.append(item)
        if len(result) == count:
            break
    return result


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
    """Return distinct suggestions for a tool, grounded in saved project data."""
    genre = world.get("genre") or "story"
    title = world.get("title") or "this world"
    art_style = world.get("art_style") or "illustrated"
    spark = _short(world.get("first_spark"), 140)
    seed = _short(world.get("story_seed"), 140)
    notes = _short(scene.get("notes"), 140) if scene else ""
    excerpt = _excerpt(selection, scene)
    first, second = _names(characters)
    trait = ""
    if characters:
        chosen = characters[0]
        trait = _short(chosen.get("personality") or chosen.get("appearance") or chosen.get("motivation"), 90)
    bond = ""
    if relationships and characters:
        by_id = {item["id"]: item["name"] for item in characters}
        relation = relationships[0]
        bond = f"{by_id.get(relation.get('from_character_id'), first)} and {by_id.get(relation.get('to_character_id'), second)} ({relation.get('relationship_type', 'ally')})"

    sentences = _sentences(selection or (scene or {}).get("content") or "")
    opening = sentences[0] if sentences else excerpt
    closing = sentences[-1] if len(sentences) > 1 else opening

    if feature == "Brainstorm":
        options = [
            f"Let the smallest detail in “{excerpt}” matter more than anyone expects. Who notices it first?",
            f"In this {genre}, what if {spark or 'the rule everyone trusts quietly reverses itself'}? Put {first} in the middle of that change.",
            f"Give {second} a private reason to want the opposite of what {first} wants, then make them cooperate for one scene.",
            f"Choose an object from the scene and let it carry a memory the characters have not named out loud.",
        ]
    elif feature == "Plot alternatives":
        options = [
            f"Path A: {first} solves the immediate problem but owes a favour. Path B: they refuse, and the cost lands on {second}.",
            f"Path A: the clue in “{excerpt}” is genuine. Path B: it was placed there deliberately for {first} to find.",
            f"Path A: the world changes around the characters. Path B: {first} has to change to keep the world intact.",
        ]
    elif feature == "Twist":
        options = [
            f"The person who gave {first} the information was protecting them from a worse truth.",
            f"The detail “{excerpt}” has been true the whole time; the characters simply read it in the wrong direction.",
            f"What looks like a deadline is actually a gift. {second} knows, and has been waiting for {first} to ask.",
        ]
    elif feature == "Conflict":
        options = [
            f"Put {first} and {second} under a shared deadline where only one of them can keep a promise.",
            f"Let {first} want to leave while {second} needs them to stay, and make the room too small for either to pace.",
            f"Turn {notes or 'the unspoken rule of this scene'} into a choice that costs {first} something they value.",
        ]
    elif feature == "Dialogue":
        options = [
            f"{first}: “I need you to say it plainly.”\n{second}: “Plain is the one thing I can’t afford.”",
            f"{first}: “That isn’t what you told me.”\n{second}: “No. It’s what I could bear to tell you.”",
            f"{first}: “If we’re wrong, people get hurt.”\n{second}: “If we wait, they already are.”",
        ]
    elif feature == "Continue scene":
        options = [
            f"{opening} {first} notices that {notes or 'one small detail no one has explained'} has changed since the last scene.",
            f"{closing} From somewhere beyond the scene comes a sound neither character will admit they heard.",
            f"{first} makes the small decision now, before courage has time to become an argument.",
        ]
    elif feature == "Rewrite selection":
        options = [
            f"{_short(opening, 160)} {_short(closing, 160)}",
            f"For a moment, nothing moves. Then {first} puts the thought into words, and the scene has to answer it.",
            f"{_short(excerpt, 200)} The sentence stays. Everything around it becomes quieter.",
        ]
    elif feature == "Improve description":
        options = [
            f"{_short(opening, 150)} The {art_style.lower()} details are allowed to carry the feeling instead of explaining it.",
            f"{_short(excerpt, 150)} Let one sound, one texture, and one colour do the work of a whole paragraph.",
            f"{_short(closing, 150)} {trait and trait + ' — ' or ''}show that in what the character touches next.",
        ]
    elif feature == "Summarize chapter":
        sources = chapter_scenes if chapter_scenes is not None else ([scene] if scene else [])
        summaries = [f"• {item.get('title', 'Untitled')}: {_short(_sentences(item.get('content', ''))[0] if _sentences(item.get('content', '')) else 'no saved text yet', 90)}" for item in sources]
        options = [
            "This chapter currently follows " + ", ".join(item.get("title", "Untitled") for item in sources or []) + ".",
            "\n".join(summaries) if summaries else "No scenes have been saved in this chapter yet.",
            f"{len(sources)} scene(s), grounded in {title}. The through-line is {seed or spark or 'still taking shape'}.",
        ]
    elif feature == "Scene description":
        options = [
            f"Wide shot in {art_style.lower()}: {_short(excerpt, 160)}. Soft light, unhurried composition.",
            f"Close shot: {first} in frame, {trait or 'expression unreadable'}, with {notes or 'the scene detail'} just out of focus.",
            f"Over-the-shoulder angle, {genre} mood, shallow depth; the panel holds the moment before the next line.",
        ]
    elif feature == "Character help":
        options = [
            f"Make {first} act from this: {trait or 'the traits saved in their dossier'}. Let the choice be small but specific.",
            f"Question for {first}: what would you never admit to {second}, and what would make it unavoidable here?",
            f"Give {first} a contradiction: a strength that becomes a liability in this exact scene.",
        ]
    elif feature == "Relationship progression":
        options = [
            f"{bond or first + ' and ' + second}: one small act of trust, followed immediately by a reason to doubt it.",
            f"Let {first} and {second} use different words for the same event; the gap between them is the progression.",
            f"Change the balance: the character who usually leads steps back, and notice who fills the space.",
        ]
    else:
        options = [f"Look again at “{excerpt}” and ask what {title} would be willing to risk here."]

    # A deterministic spice keeps successive regenerations distinct without inventing facts.
    digest = int(hashlib.sha256((title + genre + excerpt).encode("utf-8")).hexdigest()[:8], 16)
    options = [f"{item}" for item in options]
    if variant and len(options) > 1:
        options = options[variant % len(options) :] + options[: variant % len(options)]
    return _rotate(options, variant, max(1, min(count, 4))) or [options[0]]
