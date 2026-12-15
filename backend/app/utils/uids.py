from __future__ import annotations

import secrets


def generate_user_uid() -> str:
    """URL-safe short UID for users (AGENTS.md hard rule — no internal IDs in URLs)."""
    return secrets.token_urlsafe(8)
