"""Tenant-scoped real-time Server-Sent Events (SSE) event bus.

Publishes JSON events `{ "type": event_type, "ts": ISO8601, "payload": payload }`
to:
  1. An in-process per-tenant subscriber registry (works in single-worker dev
     and pytest without requiring Redis), AND
  2. Redis pub/sub channel `citywater:events:tenant:{tenant_id}` when
     `SETTINGS.redis_url` is configured and reachable (for multi-worker
     production deployments).

Publishing is strictly best-effort and never raises on pub/sub errors so live
notifications can never disrupt domain writes.
"""

from __future__ import annotations

import json
import logging
import queue
import threading
import uuid
from collections import defaultdict
from collections.abc import Iterator
from contextlib import contextmanager, suppress
from datetime import UTC, datetime
from typing import Any

from flask import current_app, has_app_context

from app.services.redis_client import get_redis_client

logger = logging.getLogger(__name__)

_SUBSCRIBER_QUEUE_MAX = 200
_PROCESS_ORIGIN_ID = uuid.uuid4().hex
_lock = threading.Lock()
_subscribers: dict[int, set[queue.Queue[str]]] = defaultdict(set)

_bridge_lock = threading.Lock()
_active_bridges: dict[tuple[str, int], threading.Event] = {}


def tenant_channel(tenant_id: int) -> str:
    return f"citywater:events:tenant:{tenant_id}"


def _configured_redis_url() -> str:
    if not has_app_context():
        return ""
    settings = current_app.config.get("SETTINGS")
    return (getattr(settings, "redis_url", "") or "").strip()


def _connect_redis(redis_url: str | None) -> tuple[Any | None, bool]:
    """Return `(client, should_close)` using shared pool when `redis_url is None`."""
    if redis_url is None:
        return get_redis_client(decode_responses=True), False
    try:
        import redis

        client = redis.Redis.from_url(
            redis_url,
            decode_responses=True,
            socket_connect_timeout=1.0,
            socket_timeout=1.0,
        )
        return client, True
    except Exception:
        logger.debug("sse: unable to construct redis client for %s", redis_url, exc_info=True)
        return None, False


def _enqueue_nowait(q: queue.Queue[str], payload: str) -> None:
    try:
        q.put_nowait(payload)
    except queue.Full:
        # Drop oldest frame for slow consumers rather than blocking publisher.
        with suppress(queue.Empty):
            q.get_nowait()
        with suppress(queue.Full):
            q.put_nowait(payload)


def format_sse_frame(event_type: str, data: dict[str, Any] | str) -> str:
    """Format a single SSE frame (`event:` + `data:` + blank line).

    Strips CR/LF from event names and keeps data on a single JSON line to
    prevent SSE frame injection.
    """
    safe_event = (event_type or "message").replace("\r", "").replace("\n", "").strip() or "message"
    encoded = json.dumps(data, separators=(",", ":"), default=str) if isinstance(data, dict) else str(data)
    encoded = encoded.replace("\r", " ").replace("\n", " ")
    return f"event: {safe_event}\ndata: {encoded}\n\n"


@contextmanager
def subscribe_tenant(tenant_id: int) -> Iterator[queue.Queue[str]]:
    """Register an in-process queue for `tenant_id` and clean up on exit."""
    q: queue.Queue[str] = queue.Queue(maxsize=_SUBSCRIBER_QUEUE_MAX)
    with _lock:
        _subscribers[tenant_id].add(q)
    try:
        yield q
    finally:
        with _lock:
            subs = _subscribers.get(tenant_id)
            if subs is not None:
                subs.discard(q)
                if not subs:
                    _subscribers.pop(tenant_id, None)


def subscriber_count(tenant_id: int) -> int:
    """Return active in-process subscriber count for `tenant_id` (primarily for tests)."""
    with _lock:
        return len(_subscribers.get(tenant_id, ()))


def publish_tenant_event(
    tenant_id: int,
    event_type: str,
    payload: dict[str, Any],
    *,
    redis_url: str | None = None,
) -> None:
    """Publish a tenant-scoped event to in-process subscribers and Redis pub/sub.

    Never raises on pub/sub or serialization errors.
    """
    try:
        envelope = {
            "type": event_type,
            "ts": datetime.now(UTC).isoformat(),
            "payload": payload,
        }
        encoded = json.dumps(envelope, separators=(",", ":"), default=str)
    except Exception:
        logger.debug("sse: failed to encode event %r for tenant=%s", event_type, tenant_id, exc_info=True)
        return

    try:
        with _lock:
            queues = list(_subscribers.get(tenant_id, ()))
        for q in queues:
            _enqueue_nowait(q, encoded)
    except Exception:
        logger.debug("sse: in-process fanout failed for tenant=%s", tenant_id, exc_info=True)

    url = _configured_redis_url() if redis_url is None else redis_url.strip()
    if not url:
        return

    client, should_close = _connect_redis(redis_url)
    if client is None:
        return
    try:
        redis_envelope = {**envelope, "_origin": _PROCESS_ORIGIN_ID}
        redis_encoded = json.dumps(redis_envelope, separators=(",", ":"), default=str)
        client.publish(tenant_channel(tenant_id), redis_encoded)
    except Exception:
        logger.debug("sse: redis publish failed for tenant=%s channel=%s", tenant_id, tenant_channel(tenant_id))
    finally:
        if should_close:
            with suppress(Exception):
                client.close()


def _fanout_in_process(tenant_id: int, encoded: str) -> None:
    with _lock:
        queues = list(_subscribers.get(tenant_id, ()))
    for q in queues:
        _enqueue_nowait(q, encoded)


def _run_redis_bridge(redis_url: str, tenant_id: int, stop_event: threading.Event) -> None:
    """Subscribe one Redis pub/sub socket per `(redis_url, tenant_id)` and fan out locally."""
    client: Any | None = None
    pubsub: Any | None = None
    try:
        import redis

        client = redis.Redis.from_url(
            redis_url,
            decode_responses=True,
            socket_connect_timeout=1.0,
            socket_timeout=2.0,
        )
        client.ping()
        pubsub = client.pubsub(ignore_subscribe_messages=True)
        pubsub.subscribe(tenant_channel(tenant_id))

        while not stop_event.is_set():
            msg = pubsub.get_message(timeout=1.0)
            if msg is None or msg.get("type") != "message":
                continue
            raw = msg.get("data")
            if not isinstance(raw, str):
                continue
            try:
                parsed = json.loads(raw)
                if isinstance(parsed, dict):
                    if parsed.get("_origin") == _PROCESS_ORIGIN_ID:
                        continue
                    if "_origin" in parsed:
                        parsed.pop("_origin", None)
                        raw = json.dumps(parsed, separators=(",", ":"), default=str)
            except ValueError:
                pass
            _fanout_in_process(tenant_id, raw)
    except Exception:
        logger.debug("sse: redis bridge stopped for tenant=%s; using in-process bus", tenant_id)
    finally:
        with suppress(Exception):
            if pubsub is not None:
                pubsub.close()
        with suppress(Exception):
            if client is not None:
                client.close()
        with _bridge_lock:
            if _active_bridges.get((redis_url, tenant_id)) is stop_event:
                _active_bridges.pop((redis_url, tenant_id), None)


def _ensure_redis_bridge(redis_url: str, tenant_id: int) -> None:
    key = (redis_url, tenant_id)
    with _bridge_lock:
        if key in _active_bridges:
            return
        stop_event = threading.Event()
        _active_bridges[key] = stop_event
    thread = threading.Thread(
        target=_run_redis_bridge,
        args=(redis_url, tenant_id, stop_event),
        name=f"sse-redis-bridge-{tenant_id}",
        daemon=True,
    )
    thread.start()


def _stop_redis_bridge_if_unused(redis_url: str, tenant_id: int) -> None:
    if subscriber_count(tenant_id) > 0:
        return
    with _bridge_lock:
        stop_event = _active_bridges.pop((redis_url, tenant_id), None)
    if stop_event is not None:
        stop_event.set()


def stream_tenant_events(
    tenant_id: int,
    *,
    tenant_slug: str | None = None,
    once: bool = False,
    max_events: int | None = None,
    keepalive_seconds: float = 15.0,
    redis_url: str | None = None,
) -> Iterator[str]:
    """Yield SSE frames for `tenant_id`.

    Emits an initial `connected` frame, then streams live events and periodic
    `: keepalive` comments until the client disconnects or `max_events` is hit.
    When `once=True`, closes cleanly right after the initial `connected` frame.
    """
    yield format_sse_frame(
        "connected",
        {
            "type": "connected",
            "ts": datetime.now(UTC).isoformat(),
            "payload": {"tenant_slug": tenant_slug} if tenant_slug is not None else {},
        },
    )
    if once:
        return

    url = _configured_redis_url() if redis_url is None else redis_url.strip()

    sent = 0
    try:
        with subscribe_tenant(tenant_id) as q:
            if url:
                _ensure_redis_bridge(url, tenant_id)
            while max_events is None or sent < max_events:
                try:
                    raw = q.get(timeout=keepalive_seconds)
                except queue.Empty:
                    yield ": keepalive\n\n"
                    continue
                event_type = "message"
                try:
                    parsed = json.loads(raw)
                    if isinstance(parsed, dict):
                        if "_origin" in parsed:
                            parsed.pop("_origin", None)
                            raw = json.dumps(parsed, separators=(",", ":"), default=str)
                        if isinstance(parsed.get("type"), str):
                            event_type = parsed["type"]
                except ValueError:
                    pass
                yield format_sse_frame(event_type, raw)
                sent += 1
    finally:
        if url:
            _stop_redis_bridge_if_unused(url, tenant_id)
