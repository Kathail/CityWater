"""Authenticated tenant-scoped GIS autocomplete and reverse-geocoding API."""

from __future__ import annotations

from flask import Blueprint, jsonify, request
from flask_login import current_user, login_required

from app.errors import ValidationError
from app.services.gis import autocomplete_gis, reverse_geocode_gis

gis_bp = Blueprint("gis", __name__, url_prefix="/api/v1/gis")


@gis_bp.get("/autocomplete")
@login_required
def gis_autocomplete():
    q = (request.args.get("q") or "").strip()[:120]
    raw_limit = request.args.get("limit", "8")
    try:
        limit = int(raw_limit)
    except ValueError as err:
        raise ValidationError("limit must be an integer", code="bad_limit") from err
    limit = max(1, min(20, limit))
    items = autocomplete_gis(tenant_id=current_user.tenant_id, query=q, limit=limit)
    return jsonify({"items": items})


@gis_bp.get("/reverse")
@login_required
def gis_reverse():
    raw_lat = request.args.get("lat")
    raw_lng = request.args.get("lng")
    if raw_lat is None or raw_lng is None:
        raise ValidationError("lat and lng query parameters are required", code="missing_coordinates")
    try:
        lat = float(raw_lat)
        lng = float(raw_lng)
    except ValueError as err:
        raise ValidationError("lat and lng must be numbers", code="bad_coordinates") from err

    hit = reverse_geocode_gis(tenant_id=current_user.tenant_id, lat=lat, lng=lng)
    return jsonify({"match": hit})
