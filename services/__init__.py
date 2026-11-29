"""Swappable generation services for Talechemy.

The default providers are local, deterministic, and require no API keys. A real
LLM or image provider can be added later by implementing the provider protocol
and selecting it with the documented environment variable.
"""

from __future__ import annotations

__all__ = ["llm_service", "image_service"]
