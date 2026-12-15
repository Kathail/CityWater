"""NASSCO PACP / WinCAN-compatible XML exchange exporter.

Emits UTF-8 XML that round-trips cleanly through `app.services.wincan_import.parse()`
and can be delivered to external GIS / capital-planning consultants.
"""

from __future__ import annotations

import re
import xml.etree.ElementTree as ET
from datetime import datetime
from typing import Any

_SAFE_FILENAME_RE = re.compile(r"[^A-Za-z0-9._-]+")


def _sub(parent: ET.Element, tag: str, value: Any) -> ET.Element | None:
    if value is None or value == "":
        return None
    el = ET.SubElement(parent, tag)
    if isinstance(value, bool):
        el.text = "true" if value else "false"
    else:
        el.text = str(value)
    return el


def safe_pacp_filename(inspection_number: str) -> str:
    cleaned = _SAFE_FILENAME_RE.sub("-", inspection_number).strip("-") or "inspection"
    return f"{cleaned}-pacp.xml"


def export_pacp_xml(
    *,
    inspection_number: str,
    performed_at: datetime | str | None,
    asset_uid: str | None,
    data: dict[str, Any] | None,
) -> bytes:
    """Serialize a CCTV inspection's normalized `data` dict to PACP exchange XML."""
    payload = data if isinstance(data, dict) else {}
    root = ET.Element("PACPExchange")
    survey = ET.SubElement(root, "Survey")

    _sub(survey, "InspectionNumber", inspection_number)
    _sub(survey, "AssetUID", asset_uid)
    if isinstance(performed_at, datetime):
        _sub(survey, "PerformedAt", performed_at.isoformat())
    elif performed_at:
        _sub(survey, "PerformedAt", performed_at)

    _sub(survey, "Standard", payload.get("standard") or "PACP")
    _sub(survey, "Version", payload.get("version") or "7.0")
    _sub(survey, "UpstreamMH", payload.get("upstream_mh"))
    _sub(survey, "DownstreamMH", payload.get("downstream_mh"))
    _sub(survey, "Direction", payload.get("direction"))
    _sub(survey, "LengthSurveyed", payload.get("length_surveyed_m"))
    _sub(survey, "LengthTotal", payload.get("length_total_m"))
    _sub(survey, "MediaURL", payload.get("media_url"))

    ratings = payload.get("ratings")
    if isinstance(ratings, dict) and any(ratings.get(k) is not None for k in ratings):
        ratings_el = ET.SubElement(survey, "Ratings")
        _sub(ratings_el, "StructuralQR", ratings.get("structural_qr"))
        _sub(ratings_el, "OMQR", ratings.get("om_qr"))
        _sub(ratings_el, "StructuralTotal", ratings.get("structural_total"))
        _sub(ratings_el, "OMTotal", ratings.get("om_total"))

    obs_list = payload.get("observations")
    observations_el = ET.SubElement(survey, "Observations")
    if isinstance(obs_list, list):
        for obs in obs_list:
            if not isinstance(obs, dict):
                continue
            obs_el = ET.SubElement(observations_el, "Observation")
            _sub(obs_el, "Distance", obs.get("distance_m"))
            _sub(obs_el, "Code", obs.get("code"))
            _sub(obs_el, "Value1", obs.get("value_1"))
            _sub(obs_el, "Value2", obs.get("value_2"))
            _sub(obs_el, "ClockFrom", obs.get("clock_from"))
            _sub(obs_el, "ClockTo", obs.get("clock_to"))
            if obs.get("joint"):
                _sub(obs_el, "Joint", True)
            if obs.get("continuous"):
                _sub(obs_el, "Continuous", True)
            _sub(obs_el, "Severity", obs.get("severity"))
            _sub(obs_el, "Remarks", obs.get("remarks"))

    ET.indent(root, space="  ")
    return ET.tostring(root, encoding="utf-8", xml_declaration=True)
