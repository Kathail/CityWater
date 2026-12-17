from __future__ import annotations

import logging

from flask import Blueprint, current_app, jsonify
from flask_login import current_user
from sqlalchemy import text

from app.extensions import db
from app.services.permissions import user_roles

log = logging.getLogger(__name__)

health_bp = Blueprint("health", __name__)


@health_bp.get("/healthz")
def healthz():
    """Lightweight liveness probe — used by Railway healthchecks. Just
    confirms the DB connection responds. Keep this cheap; for deeper
    diagnostics use /healthz/deep."""
    settings = current_app.config["SETTINGS"]
    try:
        db.session.execute(text("SELECT 1"))
        db_status = "ok"
        status_code = 200
    except Exception:
        log.exception("healthz: db check failed")
        db.session.rollback()
        db_status = "error"
        status_code = 503
    expose_details = settings.environment in {"development", "test"} or (
        bool(current_user and current_user.is_authenticated) and "admin" in user_roles(current_user)
    )
    payload: dict[str, str] = {"db": db_status}
    if expose_details:
        payload["version"] = settings.effective_git_sha
        payload["environment"] = settings.environment
    return jsonify(payload), status_code


@health_bp.get("/healthz/deep")
def healthz_deep():
    """Operator-facing readiness check. Confirms:
      - DB reachable
      - PostGIS extension installed and reports a version
      - Redis reachable (if RATELIMIT_STORAGE_URI points at one)

    Returns 200 only if every checked subsystem is healthy. Curl this
    after a deploy to verify the stack is wired correctly:

        curl -s https://<backend>/healthz/deep | jq
    """
    settings = current_app.config["SETTINGS"]
    expose_details = settings.environment in {"development", "test"} or (
        bool(current_user and current_user.is_authenticated) and "admin" in user_roles(current_user)
    )
    checks: dict[str, dict[str, str]] = {}
    overall_ok = True

    # Postgres
    try:
        db.session.execute(text("SELECT 1"))
        checks["postgres"] = {"status": "ok"}
    except Exception:
        log.exception("healthz/deep: postgres check failed")
        db.session.rollback()
        # Don't echo the exception string to the unauthenticated response —
        # it can leak DB connection strings or SQL fragments. Operators
        # read the actual cause from logs.
        checks["postgres"] = {"status": "error"}
        overall_ok = False

    # PostGIS
    try:
        version = db.session.execute(text("SELECT PostGIS_version()")).scalar_one()
        if expose_details:
            checks["postgis"] = {"status": "ok", "version": str(version)}
        else:
            checks["postgis"] = {"status": "ok"}
    except Exception:
        log.exception("healthz/deep: postgis check failed")
        db.session.rollback()
        checks["postgis"] = {"status": "error"}
        overall_ok = False

    # Redis (only meaningful when the operator configured a real URI;
    # the in-memory fallback is fine for dev but should never be the
    # production state, so we surface that as a warning).
    storage_uri = current_app.config.get("RATELIMIT_STORAGE_URI", "memory://")
    if storage_uri.startswith("memory://"):
        if expose_details:
            checks["redis"] = {
                "status": "warning",
                "detail": "RATELIMIT_STORAGE_URI is in-memory; rate limits are per-replica only",
            }
        else:
            checks["redis"] = {"status": "warning"}
    else:
        client = None
        try:
            import redis as redis_lib  # type: ignore[import-untyped]

            client = redis_lib.from_url(
                storage_uri,
                socket_connect_timeout=2,
                socket_timeout=2,
            )
            pong = client.ping()
            checks["redis"] = {"status": "ok" if pong else "error"}
            if not pong:
                overall_ok = False
        except Exception:
            log.exception("healthz/deep: redis check failed")
            checks["redis"] = {"status": "error"}
            overall_ok = False
        finally:
            if client is not None:
                client.close()

    if expose_details:
        body: dict[str, object] = {
            "ok": overall_ok,
            "version": settings.effective_git_sha,
            "environment": settings.environment,
            "checks": checks,
        }
    else:
        body = {
            "ok": overall_ok,
            "checks": checks,
        }
    return jsonify(body), 200 if overall_ok else 503
