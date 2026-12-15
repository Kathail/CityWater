"""Asset network connectivity (`asset_link`) and main-break valve isolation API."""

from __future__ import annotations

from typing import Literal

from flask import Blueprint, jsonify, request
from flask_login import current_user, login_required
from pydantic import BaseModel, Field
from sqlalchemy import or_, select
from sqlalchemy.exc import IntegrityError

from app.api import validate_request as _validate
from app.errors import ConflictError, NotFoundError, ValidationError
from app.extensions import db
from app.models import Asset, AssetLink
from app.services.isolation import run_isolation_trace
from app.services.permissions import require_roles

asset_links_bp = Blueprint("asset_links", __name__, url_prefix="/api/v1/assets")

LinkTypeLiteral = Literal["connected_to", "feeds", "isolates", "drains_to"]


class AssetConnectionCreate(BaseModel):
    target_asset_uid: str = Field(min_length=1, max_length=128)
    link_type: LinkTypeLiteral = "connected_to"
    notes: str | None = Field(default=None, max_length=500)


def _get_asset(asset_uid: str) -> Asset:
    asset = db.session.scalar(select(Asset).where(Asset.asset_uid == asset_uid))
    if asset is None:
        raise NotFoundError(f"asset {asset_uid} not found")
    return asset


@asset_links_bp.get("/<string:asset_uid>/connections")
@login_required
def list_connections(asset_uid: str):
    asset = _get_asset(asset_uid)
    links = db.session.scalars(
        select(AssetLink)
        .where(or_(AssetLink.from_asset_id == asset.id, AssetLink.to_asset_id == asset.id))
        .order_by(AssetLink.id.asc())
    ).all()

    peer_ids = {lnk.to_asset_id if lnk.from_asset_id == asset.id else lnk.from_asset_id for lnk in links}
    peers_by_id: dict[int, Asset] = {}
    if peer_ids:
        for peer in db.session.scalars(select(Asset).where(Asset.id.in_(peer_ids))).all():
            peers_by_id[peer.id] = peer

    items = []
    for lnk in links:
        is_outgoing = lnk.from_asset_id == asset.id
        peer_id = lnk.to_asset_id if is_outgoing else lnk.from_asset_id
        peer = peers_by_id.get(peer_id)
        if peer is None:
            continue
        items.append(
            {
                "id": lnk.id,
                "direction": "outgoing" if is_outgoing else "incoming",
                "link_type": lnk.link_type,
                "notes": lnk.notes,
                "asset_uid": peer.asset_uid,
                "class_code": peer.class_code,
                "status": peer.status,
                "address_cached": peer.address_cached,
                "created_at": lnk.created_at.isoformat(),
            }
        )
    return jsonify({"items": items})


@asset_links_bp.post("/<string:asset_uid>/connections")
@login_required
@require_roles("admin", "supervisor", "tech")
def create_connection(asset_uid: str):
    source = _get_asset(asset_uid)
    data = _validate(AssetConnectionCreate, request.get_json(silent=True) or {})
    target = db.session.scalar(select(Asset).where(Asset.asset_uid == data.target_asset_uid.strip()))
    if target is None:
        raise ValidationError(f"target asset {data.target_asset_uid!r} not found", code="unknown_asset")
    if target.id == source.id:
        raise ValidationError("cannot connect an asset to itself", code="self_link")

    link = AssetLink(
        tenant_id=current_user.tenant_id,
        from_asset_id=source.id,
        to_asset_id=target.id,
        link_type=data.link_type,
        notes=data.notes,
    )
    db.session.add(link)
    try:
        db.session.commit()
    except IntegrityError as e:
        db.session.rollback()
        raise ConflictError("connection already exists", code="duplicate_connection") from e
    db.session.refresh(link)
    return (
        jsonify(
            {
                "id": link.id,
                "direction": "outgoing",
                "link_type": link.link_type,
                "notes": link.notes,
                "asset_uid": target.asset_uid,
                "class_code": target.class_code,
                "status": target.status,
                "address_cached": target.address_cached,
                "created_at": link.created_at.isoformat(),
            }
        ),
        201,
    )


@asset_links_bp.delete("/<string:asset_uid>/connections/<int:link_id>")
@login_required
@require_roles("admin", "supervisor")
def delete_connection(asset_uid: str, link_id: int):
    asset = _get_asset(asset_uid)
    link = db.session.scalar(
        select(AssetLink).where(
            AssetLink.id == link_id,
            or_(AssetLink.from_asset_id == asset.id, AssetLink.to_asset_id == asset.id),
        )
    )
    if link is None:
        raise NotFoundError(f"connection {link_id} not found")
    db.session.delete(link)
    db.session.commit()
    return ("", 204)


@asset_links_bp.get("/<string:asset_uid>/isolation")
@login_required
def trace_isolation(asset_uid: str):
    asset = _get_asset(asset_uid)
    spatial_fallback = request.args.get("spatial_fallback", "true").lower() != "false"
    raw_radius = request.args.get("radius_m", "150")
    try:
        radius_m = float(raw_radius)
    except ValueError as e:
        raise ValidationError("radius_m must be a number", code="bad_radius") from e
    if radius_m <= 0 or radius_m > 500:
        raise ValidationError("radius_m must be between 1 and 500 meters", code="bad_radius")

    result = run_isolation_trace(asset, spatial_fallback=spatial_fallback, radius_m=radius_m)
    return jsonify(result.to_dict())
