"""Drain `geocode_queue`, populate `asset.address_cached`.

For v1 the geocoder is a stub that returns ``f"~{lat:.4f}, {lon:.4f}"`` —
real provider integration (Nominatim self-host or commercial) lands in a
separate PR per spec. The interface is the same either way:
`reverse_geocode(lat, lon) -> str | None`.

The worker is deliberately simple: process up to N rows per tick, retry
on transient failures by leaving the row in place + bumping `attempts`,
delete on success. `flask geocode-tick` is the cron entry point.
"""

from __future__ import annotations

import logging
from datetime import UTC, datetime
from typing import Any

from geoalchemy2.shape import to_shape
from shapely.geometry import Point as ShapelyPoint
from sqlalchemy import select

from app.extensions import db
from app.models import Asset, GeocodeQueue
from app.services.gis import resolve_local_address

logger = logging.getLogger(__name__)

MAX_ATTEMPTS = 5


def reverse_geocode_stub(lat: float, lon: float) -> str:
    """Placeholder geocoder. Real providers swap in here."""
    return f"~{lat:.4f}, {lon:.4f}"


def _asset_centroid(asset: Asset) -> tuple[float, float] | None:
    if asset.geom is None:
        return None
    shape = to_shape(asset.geom)
    if isinstance(shape, ShapelyPoint):
        return (shape.y, shape.x)
    centroid = shape.centroid
    return (centroid.y, centroid.x)


def tick(*, batch_size: int = 100) -> dict[str, Any]:
    """Process up to `batch_size` rows across all tenants (CLI cron worker)."""
    rows = db.session.scalars(
        select(GeocodeQueue)
        .where(GeocodeQueue.attempts < MAX_ATTEMPTS)
        .order_by(GeocodeQueue.enqueued_at.asc())
        .limit(batch_size)
        .with_for_update(skip_locked=True)
        # justified: CLI geocode worker drains global geocode_queue across all tenants
        .execution_options(skip_tenant_filter=True)
    ).all()

    geocoded = 0
    failed = 0
    for row in rows:
        try:
            with db.session.begin_nested():
                asset = db.session.scalar(
                    select(Asset)
                    .where(Asset.id == row.asset_id)
                    # justified: CLI geocode worker resolves each queued asset_id across tenants
                    .execution_options(skip_tenant_filter=True)
                )
                if asset is None:
                    # Asset was deleted between enqueue and tick — nothing to do.
                    db.session.delete(row)
                    db.session.flush()
                    continue
                coords = _asset_centroid(asset)
                if coords is None:
                    row.attempts += 1
                    row.last_error = "no geometry"
                    db.session.flush()
                    failed += 1
                    continue
                try:
                    local_label = resolve_local_address(
                        tenant_id=asset.tenant_id,
                        address_text=asset.address_cached,
                        lat=coords[0],
                        lng=coords[1],
                    )
                    label = local_label or reverse_geocode_stub(*coords)
                except Exception as e:
                    row.attempts += 1
                    row.last_error = str(e)[:500]
                    db.session.flush()
                    failed += 1
                    logger.exception("geocode failed for asset %s", asset.id)
                    continue

                asset.address_cached = label
                asset.address_cached_at = datetime.now(UTC)
                db.session.delete(row)
                db.session.flush()
                geocoded += 1
        except Exception:
            failed += 1
            logger.exception("geocode queue row %s failed unexpectedly", row.asset_id)
            continue

    db.session.commit()
    return {"geocoded": geocoded, "failed": failed, "processed": len(rows)}
