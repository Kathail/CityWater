"""Shared thread-safe Redis client factory.

Fails open gracefully (returns None) when no Flask app context is active,
`SETTINGS.redis_url` is unset, or the Redis client cannot be initialized.
"""

from __future__ import annotations

import logging
import threading
from typing import Any

from flask import current_app, has_app_context

logger = logging.getLogger(__name__)

_redis_lock = threading.Lock()
_redis_clients: dict[tuple[str, bool], Any] = {}


def get_redis_client(*, decode_responses: bool = False) -> Any | None:
    """Return a cached thread-safe Redis client for `SETTINGS.redis_url`, or None."""
    if not has_app_context():
        return None
    settings = current_app.config.get("SETTINGS")
    redis_url = (getattr(settings, "redis_url", "") or "").strip() if settings else ""
    if not redis_url:
        return None

    cache_key = (redis_url, decode_responses)
    with _redis_lock:
        existing = _redis_clients.get(cache_key)
        if existing is not None:
            return existing

    try:
        import redis

        client = redis.Redis.from_url(
            redis_url,
            socket_connect_timeout=1.0,
            socket_timeout=1.0,
            decode_responses=decode_responses,
        )
    except Exception:
        logger.warning("Redis client initialization failed; caching disabled", exc_info=True)
        return None

    with _redis_lock:
        _redis_clients[cache_key] = client
    return client
