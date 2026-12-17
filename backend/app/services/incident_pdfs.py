"""ReportLab PDF renderers for Phase 3A incident reports, locate packets, and door-hanger sheets.

Security invariants:
- Always set `rl_config.trustedSchemes = []` and `rl_config.trustedHosts = []`.
- Escape ALL user, tenant, asset, and address strings via `xml.sax.saxutils.escape` before
  passing to `Paragraph(...)`.
- Validate embedded photos via Pillow with `Image.MAX_IMAGE_PIXELS` enforced and an explicit
  format allowlist (`PNG`, `JPEG`, `WEBP`); gracefully skip missing/unreadable objects.
"""

from __future__ import annotations

import io
import logging
from datetime import datetime
from typing import Any
from xml.sax.saxutils import escape as xml_escape

from PIL import Image as _PilImage
from PIL import ImageOps as _PilImageOps

from app.services.report_renderers import decode_safe_pdf_logo

logger = logging.getLogger(__name__)

MAX_EMBED_PHOTO_BYTES = 10 * 1024 * 1024
MAX_EMBED_PHOTO_PIXELS = 25_000_000
MAX_EMBED_PHOTOS = 6
_ALLOWED_PIL_FORMATS = frozenset({"PNG", "JPEG", "WEBP"})
_PilImage.MAX_IMAGE_PIXELS = MAX_EMBED_PHOTO_PIXELS


def _esc(value: Any, default: str = "—") -> str:
    if value is None or value == "":
        return xml_escape(default)
    return xml_escape(str(value))


def fetch_attachment_bytes(s3_key: str, *, tenant_id: int | None = None) -> bytes | None:
    """Fetch an attachment's raw bytes from S3 storage, returning None if unavailable."""
    if not s3_key:
        return None
    if tenant_id is not None and not s3_key.startswith(f"tenants/{tenant_id}/"):
        logger.warning("rejecting cross-tenant or malformed photo s3_key=%s for tenant_id=%s", s3_key, tenant_id)
        return None
    try:
        from app.services import storage

        client = storage._client()
        bucket = storage._bucket()
        resp = client.get_object(Bucket=bucket, Key=s3_key)
        body = resp.get("Body")
        if body is None:
            return None
        try:
            raw = body.read(MAX_EMBED_PHOTO_BYTES + 1)
        finally:
            if hasattr(body, "close"):
                body.close()
        if not raw or len(raw) > MAX_EMBED_PHOTO_BYTES:
            logger.warning("skipping oversized/empty photo s3_key=%s", s3_key)
            return None
        return bytes(raw)
    except Exception:
        logger.debug("photo unavailable in storage s3_key=%s", s3_key, exc_info=True)
        return None


def sanitize_embed_photo(raw: bytes) -> tuple[bytes, int, int] | None:
    """Validate and re-encode raster photo bytes via Pillow for safe ReportLab embedding."""
    if not raw or len(raw) > MAX_EMBED_PHOTO_BYTES:
        return None
    try:
        with _PilImage.open(io.BytesIO(raw)) as img:
            if img.format not in _ALLOWED_PIL_FORMATS:
                return None
            if img.width * img.height > MAX_EMBED_PHOTO_PIXELS:
                return None
            img.load()
            oriented = _PilImageOps.exif_transpose(img)
            if oriented.mode in {"RGBA", "LA", "P"}:
                rgba = oriented.convert("RGBA")
                bg = _PilImage.new("RGB", rgba.size, (255, 255, 255))
                bg.paste(rgba, mask=rgba.split()[3])
                clean = bg
            else:
                clean = oriented.convert("RGB")
            clean.thumbnail((1200, 900))
            out = io.BytesIO()
            clean.save(out, format="JPEG", quality=82, optimize=True)
            return out.getvalue(), clean.width, clean.height
    except Exception:
        logger.debug("failed to sanitize photo for PDF embedding", exc_info=True)
        return None


def _init_reportlab():
    from reportlab import rl_config
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import letter
    from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
    from reportlab.lib.units import inch
    from reportlab.platypus import (
        Image as RLImage,
    )
    from reportlab.platypus import (
        Paragraph,
        SimpleDocTemplate,
        Spacer,
        Table,
        TableStyle,
    )

    # Hard security invariant: disable ParaParser URI/host fetching.
    rl_config.trustedSchemes = []
    rl_config.trustedHosts = []

    styles = getSampleStyleSheet()
    palette = {
        "ink": colors.HexColor("#0f172a"),
        "slate": colors.HexColor("#475569"),
        "muted": colors.HexColor("#64748b"),
        "border": colors.HexColor("#cbd5e1"),
        "surface": colors.HexColor("#f8fafc"),
        "accent": colors.HexColor("#0e7490"),
        "danger_bg": colors.HexColor("#fef2f2"),
        "danger_border": colors.HexColor("#dc2626"),
        "danger_ink": colors.HexColor("#991b1b"),
        "warn_bg": colors.HexColor("#fffbeb"),
        "warn_border": colors.HexColor("#d97706"),
    }
    st = {
        "tenant": ParagraphStyle(
            "cwTenant",
            parent=styles["Normal"],
            fontSize=9,
            textColor=palette["slate"],
            spaceAfter=2,
        ),
        "title": ParagraphStyle(
            "cwTitle",
            parent=styles["Title"],
            fontSize=16,
            leading=20,
            alignment=0,
            textColor=palette["ink"],
            spaceAfter=4,
        ),
        "subtitle": ParagraphStyle(
            "cwSubtitle",
            parent=styles["Normal"],
            fontSize=9,
            leading=12,
            textColor=palette["muted"],
            spaceAfter=8,
        ),
        "section": ParagraphStyle(
            "cwSection",
            parent=styles["Heading2"],
            fontSize=11,
            leading=14,
            textColor=palette["ink"],
            spaceBefore=10,
            spaceAfter=4,
        ),
        "body": ParagraphStyle(
            "cwBody",
            parent=styles["Normal"],
            fontSize=9,
            leading=12,
            textColor=palette["ink"],
        ),
        "small": ParagraphStyle(
            "cwSmall",
            parent=styles["Normal"],
            fontSize=8,
            leading=10,
            textColor=palette["slate"],
        ),
        "mono": ParagraphStyle(
            "cwMono",
            parent=styles["Normal"],
            fontName="Courier",
            fontSize=8,
            leading=10,
            textColor=palette["ink"],
        ),
        "alert": ParagraphStyle(
            "cwAlert",
            parent=styles["Normal"],
            fontSize=9,
            leading=12,
            textColor=palette["danger_ink"],
        ),
    }
    return {
        "colors": colors,
        "letter": letter,
        "inch": inch,
        "RLImage": RLImage,
        "Paragraph": Paragraph,
        "SimpleDocTemplate": SimpleDocTemplate,
        "Spacer": Spacer,
        "Table": Table,
        "TableStyle": TableStyle,
        "palette": palette,
        "styles": st,
    }


def _append_header(
    story: list[Any],
    rl: dict[str, Any],
    *,
    tenant_name: str,
    title: str,
    subtitle: str,
    generated_at: datetime,
    logo_data_uri: str | None = None,
) -> None:
    paragraph = rl["Paragraph"]
    spacer = rl["Spacer"]
    rl_image = rl["RLImage"]
    inch = rl["inch"]
    st = rl["styles"]

    decoded_logo = decode_safe_pdf_logo(logo_data_uri)
    if decoded_logo is not None:
        png_bytes, img_w, img_h = decoded_logo
        max_w = 1.6 * inch
        max_h = 0.42 * inch
        scale = min(max_w / max(img_w, 1), max_h / max(img_h, 1))
        logo = rl_image(io.BytesIO(png_bytes), width=img_w * scale, height=img_h * scale)
        logo.hAlign = "LEFT"
        story.append(logo)
        story.append(spacer(1, 4))

    story.append(paragraph(_esc(tenant_name), st["tenant"]))
    story.append(paragraph(_esc(title), st["title"]))
    story.append(paragraph(_esc(subtitle), st["subtitle"]))
    story.append(
        paragraph(
            _esc(f"Generated {generated_at.isoformat(timespec='seconds')}"),
            st["small"],
        )
    )
    story.append(spacer(1, 8))


def _kv_table(rl: dict[str, Any], rows: list[tuple[str, Any]], col_widths: list[float] | None = None) -> Any:
    paragraph = rl["Paragraph"]
    table_cls = rl["Table"]
    table_style = rl["TableStyle"]
    inch = rl["inch"]
    st = rl["styles"]
    pal = rl["palette"]

    data = [[paragraph(f"<b>{_esc(label)}</b>", st["small"]), paragraph(_esc(val), st["body"])] for label, val in rows]
    tbl = table_cls(data, colWidths=col_widths or [2.0 * inch, 5.3 * inch])
    tbl.setStyle(
        table_style(
            [
                ("BACKGROUND", (0, 0), (0, -1), pal["surface"]),
                ("GRID", (0, 0), (-1, -1), 0.25, pal["border"]),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("LEFTPADDING", (0, 0), (-1, -1), 5),
                ("RIGHTPADDING", (0, 0), (-1, -1), 5),
                ("TOPPADDING", (0, 0), (-1, -1), 3),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
            ]
        )
    )
    return tbl


def _grid_table(
    rl: dict[str, Any],
    headers: list[str],
    rows: list[list[Any]],
    col_widths: list[float] | None = None,
) -> Any:
    paragraph = rl["Paragraph"]
    table_cls = rl["Table"]
    table_style = rl["TableStyle"]
    colors = rl["colors"]
    st = rl["styles"]
    pal = rl["palette"]

    hdr_style = st["small"].clone("cwHdr")
    hdr_style.textColor = colors.white
    data: list[list[Any]] = [[paragraph(f"<b>{_esc(h)}</b>", hdr_style) for h in headers]]
    for row in rows:
        data.append([paragraph(_esc(cell), st["small"]) for cell in row])

    tbl = table_cls(data, colWidths=col_widths, repeatRows=1)
    tbl.setStyle(
        table_style(
            [
                ("BACKGROUND", (0, 0), (-1, 0), pal["ink"]),
                ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
                ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, pal["surface"]]),
                ("GRID", (0, 0), (-1, -1), 0.25, pal["border"]),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("LEFTPADDING", (0, 0), (-1, -1), 4),
                ("RIGHTPADDING", (0, 0), (-1, -1), 4),
                ("TOPPADDING", (0, 0), (-1, -1), 3),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
            ]
        )
    )
    return tbl


def _append_photos_section(
    story: list[Any],
    rl: dict[str, Any],
    photos_block: dict[str, Any] | None,
    *,
    tenant_id: int | None = None,
) -> None:
    paragraph = rl["Paragraph"]
    spacer = rl["Spacer"]
    rl_image = rl["RLImage"]
    table_cls = rl["Table"]
    table_style = rl["TableStyle"]
    inch = rl["inch"]
    st = rl["styles"]
    pal = rl["palette"]

    photos_block = photos_block if isinstance(photos_block, dict) else {}
    ordered: list[dict[str, Any]] = []
    for phase_key in ("before", "after", "during"):
        items = photos_block.get(phase_key)
        if isinstance(items, list):
            ordered.extend(p for p in items if isinstance(p, dict))
    if not ordered and isinstance(photos_block.get("all"), list):
        ordered = [p for p in photos_block["all"] if isinstance(p, dict)]

    story.append(paragraph(_esc("Field Photographs (Before / After)"), st["section"]))
    if not ordered:
        story.append(paragraph(_esc("No field photographs attached to work order."), st["small"]))
        return

    cells: list[Any] = []
    for photo in ordered[:MAX_EMBED_PHOTOS]:
        phase = str(photo.get("phase") or "photo").upper()
        filename = photo.get("original_filename") or "photo"
        taken = photo.get("taken_at") or ""
        s3_key = str(photo.get("s3_key") or "")
        caption = f"<b>[{_esc(phase)}]</b> {_esc(filename)}" + (f" · {_esc(taken)}" if taken else "")

        raw = fetch_attachment_bytes(s3_key, tenant_id=tenant_id)
        sanitized = sanitize_embed_photo(raw) if raw is not None else None
        if sanitized is not None:
            png_bytes, img_w, img_h = sanitized
            max_w = 3.3 * inch
            max_h = 2.2 * inch
            scale = min(max_w / max(img_w, 1), max_h / max(img_h, 1))
            img_flow = rl_image(io.BytesIO(png_bytes), width=img_w * scale, height=img_h * scale)
            cells.append([img_flow, spacer(1, 3), paragraph(caption, st["small"])])
        else:
            cells.append(
                [
                    paragraph(caption, st["small"]),
                    paragraph(_esc("(Photo unavailable in storage)"), st["small"]),
                ]
            )

    # Render in 2-column grid
    grid_rows: list[list[Any]] = []
    for i in range(0, len(cells), 2):
        left = cells[i]
        right = cells[i + 1] if i + 1 < len(cells) else ""
        grid_rows.append([left, right])

    tbl = table_cls(grid_rows, colWidths=[3.65 * inch, 3.65 * inch])
    tbl.setStyle(
        table_style(
            [
                ("GRID", (0, 0), (-1, -1), 0.25, pal["border"]),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("LEFTPADDING", (0, 0), (-1, -1), 5),
                ("RIGHTPADDING", (0, 0), (-1, -1), 5),
                ("TOPPADDING", (0, 0), (-1, -1), 5),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
            ]
        )
    )
    story.append(tbl)


# ---------------------------------------------------------------------------
# 1. Watermain Break Report PDF (MECP Cat 1 & 2 / AWWA)
# ---------------------------------------------------------------------------


def render_watermain_break_pdf(
    *,
    report_number: str,
    status: str,
    snapshot: dict[str, Any],
    tenant_name: str,
    generated_at: datetime,
    logo_data_uri: str | None = None,
) -> bytes:
    rl = _init_reportlab()
    paragraph = rl["Paragraph"]
    doc_cls = rl["SimpleDocTemplate"]
    spacer = rl["Spacer"]
    table_cls = rl["Table"]
    table_style = rl["TableStyle"]
    inch = rl["inch"]
    st = rl["styles"]
    pal = rl["palette"]

    buffer = io.BytesIO()
    doc = doc_cls(
        buffer,
        pagesize=rl["letter"],
        leftMargin=0.55 * inch,
        rightMargin=0.55 * inch,
        topMargin=0.55 * inch,
        bottomMargin=0.55 * inch,
        title=f"Watermain Break Report {report_number}",
        author=tenant_name,
    )

    ma = snapshot.get("mecp_awwa") if isinstance(snapshot.get("mecp_awwa"), dict) else {}
    asset = snapshot.get("asset") if isinstance(snapshot.get("asset"), dict) else {}
    wo = snapshot.get("work_order") if isinstance(snapshot.get("work_order"), dict) else {}
    iso = snapshot.get("isolation") if isinstance(snapshot.get("isolation"), dict) else {}
    impact = iso.get("impact") if isinstance(iso.get("impact"), dict) else {}

    mecp_label = (
        "Category 2 (Depressurization / Potential Contamination)"
        if ma.get("mecp_category") == "cat_2"
        else "Category 1 (Positive Pressure Maintained)"
    )

    story: list[Any] = []
    _append_header(
        story,
        rl,
        tenant_name=tenant_name,
        title=f"Watermain Break Report · {report_number}",
        subtitle=f"Status: {status.upper()} · MECP Watermain Disinfection Procedure / AWWA Compliance",
        generated_at=generated_at,
        logo_data_uri=logo_data_uri,
    )

    story.append(paragraph(_esc("1. Incident & Pipe Identification"), st["section"]))
    story.append(
        _kv_table(
            rl,
            [
                ("Report Number", report_number),
                ("Status", status.upper()),
                ("Occurred At", snapshot.get("occurred_at")),
                ("Work Order #", wo.get("wo_number")),
                ("Asset UID", asset.get("asset_uid")),
                ("Location / Address", snapshot.get("address") or asset.get("address_cached")),
                ("Pipe Material", ma.get("pipe_material") or asset.get("material")),
                ("Pipe Diameter (mm)", ma.get("pipe_diameter_mm") or asset.get("diameter_mm")),
                ("Excavation Depth (m)", ma.get("excavation_depth_m")),
                ("Asset Tie Notes", asset.get("tie_notes")),
            ],
        )
    )

    story.append(paragraph(_esc("2. MECP Disinfection & AWWA Compliance"), st["section"]))
    story.append(
        _kv_table(
            rl,
            [
                ("MECP Category", mecp_label),
                ("Break Type", ma.get("break_type")),
                ("Depressurization Occurred", "YES" if ma.get("depressurization_occurred") else "NO"),
                ("Boil Water Advisory", "YES — ISSUED" if ma.get("boil_water_advisory") else "NO"),
                ("Repair Method", ma.get("repair_method")),
                ("Disinfection Method", ma.get("disinfection_method")),
                ("Free Chlorine Residual (mg/L)", ma.get("chlorine_residual_mg_l")),
            ],
        )
    )

    story.append(paragraph(_esc("3. Isolation Zone & Customer Impact"), st["section"]))
    buildings_str = f"{impact.get('buildings_affected', 0)} buildings / {impact.get('units_affected', 0)} units"
    story.append(
        _kv_table(
            rl,
            [
                ("Trace Mode", iso.get("mode") or "none"),
                ("Valves Closed", impact.get("valves_to_close", 0)),
                ("Hydrants Out of Service", impact.get("hydrants_out_of_service", 0)),
                ("Buildings / Units Affected", buildings_str),
                ("Est. People Affected", impact.get("estimated_people_affected", 0)),
                ("Critical Facilities", impact.get("critical_facilities_count", 0)),
            ],
        )
    )

    critical = iso.get("critical_facilities") if isinstance(iso.get("critical_facilities"), list) else []
    if critical:
        story.append(spacer(1, 6))
        alert_lines = [f"<b>CRITICAL FACILITIES IN ISOLATION ZONE ({len(critical)}):</b>"]
        for cf in critical:
            alert_lines.append(
                f"• {_esc(cf.get('full_address'))} — {_esc(cf.get('critical_facility_tag'))} "
                f"(Est. occupants: {_esc(cf.get('estimated_occupants'))})"
            )
        alert_tbl = table_cls([[paragraph("<br/>".join(alert_lines), st["alert"])]], colWidths=[7.3 * inch])
        alert_tbl.setStyle(
            table_style(
                [
                    ("BACKGROUND", (0, 0), (-1, -1), pal["danger_bg"]),
                    ("BOX", (0, 0), (-1, -1), 1.0, pal["danger_border"]),
                    ("LEFTPADDING", (0, 0), (-1, -1), 8),
                    ("RIGHTPADDING", (0, 0), (-1, -1), 8),
                    ("TOPPADDING", (0, 0), (-1, -1), 6),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
                ]
            )
        )
        story.append(alert_tbl)

    valves = iso.get("isolation_valves") if isinstance(iso.get("isolation_valves"), list) else []
    if valves:
        story.append(spacer(1, 6))
        story.append(
            _grid_table(
                rl,
                ["Valve UID", "Address", "Diameter (mm)", "Tie Notes"],
                [
                    [v.get("asset_uid"), v.get("address_cached"), v.get("diameter_mm"), v.get("tie_notes")]
                    for v in valves
                ],
                col_widths=[1.3 * inch, 2.2 * inch, 0.9 * inch, 2.9 * inch],
            )
        )

    story.append(paragraph(_esc("4. Crew, Labor & Repair Materials"), st["section"]))
    mats = wo.get("materials") if isinstance(wo.get("materials"), list) else []
    mat_summary = (
        "; ".join(f"{m.get('description')} ({m.get('quantity')} {m.get('unit') or 'ea'})" for m in mats)
        or "None logged"
    )
    story.append(
        _kv_table(
            rl,
            [
                ("Crew / Assignee", f"{wo.get('crew_name') or '—'} / {wo.get('assignee_full_name') or '—'}"),
                ("Total Labor Hours", wo.get("total_hours", 0)),
                ("Repair Materials", mat_summary),
                ("Work Order Resolution", wo.get("resolution")),
                ("Field Notes", ma.get("notes")),
            ],
        )
    )

    _append_photos_section(story, rl, snapshot.get("photos"), tenant_id=snapshot.get("tenant_id"))
    doc.build(story)
    return buffer.getvalue()


# ---------------------------------------------------------------------------
# 2. Sewer Backup & Main Clearing Report PDF
# ---------------------------------------------------------------------------


def render_sewer_backup_pdf(
    *,
    report_number: str,
    status: str,
    snapshot: dict[str, Any],
    tenant_name: str,
    generated_at: datetime,
    logo_data_uri: str | None = None,
) -> bytes:
    rl = _init_reportlab()
    paragraph = rl["Paragraph"]
    doc_cls = rl["SimpleDocTemplate"]
    spacer = rl["Spacer"]
    inch = rl["inch"]
    st = rl["styles"]

    buffer = io.BytesIO()
    doc = doc_cls(
        buffer,
        pagesize=rl["letter"],
        leftMargin=0.55 * inch,
        rightMargin=0.55 * inch,
        topMargin=0.55 * inch,
        bottomMargin=0.55 * inch,
        title=f"Sewer Backup Report {report_number}",
        author=tenant_name,
    )

    sb = snapshot.get("sewer_backup") if isinstance(snapshot.get("sewer_backup"), dict) else {}
    asset = snapshot.get("asset") if isinstance(snapshot.get("asset"), dict) else {}
    wo = snapshot.get("work_order") if isinstance(snapshot.get("work_order"), dict) else {}
    trace = snapshot.get("sewer_trace") if isinstance(snapshot.get("sewer_trace"), dict) else {}
    setup_mh = trace.get("setup_manhole") if isinstance(trace.get("setup_manhole"), dict) else {}
    check_mh = trace.get("check_manhole") if isinstance(trace.get("check_manhole"), dict) else {}

    resp_map = {
        "municipal_main": "MUNICIPAL MAIN",
        "private_lateral": "PRIVATE LATERAL",
        "undetermined": "UNDETERMINED",
    }
    resp_label = resp_map.get(str(sb.get("responsibility") or "undetermined"), "UNDETERMINED")

    story: list[Any] = []
    _append_header(
        story,
        rl,
        tenant_name=tenant_name,
        title=f"Sewer Backup & Main Clearing Report · {report_number}",
        subtitle=f"Status: {status.upper()} · Responsibility: {resp_label}",
        generated_at=generated_at,
        logo_data_uri=logo_data_uri,
    )

    cleanout_val = (
        "YES"
        if sb.get("cleanout_accessible") is True
        else ("NO" if sb.get("cleanout_accessible") is False else "Unknown")
    )
    jetting_str = f"{sb.get('jetting_passes') or 0} passes / {sb.get('vac_loads') or 0} vac loads"

    story.append(paragraph(_esc("1. Incident & Responsibility Determination"), st["section"]))
    story.append(
        _kv_table(
            rl,
            [
                ("Report Number", report_number),
                ("Status", status.upper()),
                ("Occurred At", snapshot.get("occurred_at")),
                ("Work Order #", wo.get("wo_number")),
                ("Primary Asset UID", asset.get("asset_uid")),
                ("Location / Address", snapshot.get("address") or asset.get("address_cached")),
                ("Responsibility", resp_label),
                ("Blockage Cause", sb.get("blockage_cause")),
                ("Basement Flooding Reported", "YES" if sb.get("basement_flooding_reported") else "NO"),
                ("Cleanout Accessible", cleanout_val),
                ("Jetting Passes / Vac Loads", jetting_str),
                ("CCTV Follow-Up WO", sb.get("cctv_followup_wo_number") or "Not spawned"),
            ],
        )
    )

    story.append(paragraph(_esc("2. Manhole Setup & Hydraulic Clearing Trace"), st["section"]))
    mh_rows: list[list[Any]] = []
    if setup_mh:
        mh_rows.append(
            [
                "Setup MH (Downstream)",
                setup_mh.get("asset_uid"),
                setup_mh.get("address_cached"),
                setup_mh.get("tie_notes"),
            ]
        )
    if check_mh:
        mh_rows.append(
            [
                "Check MH (Upstream)",
                check_mh.get("asset_uid"),
                check_mh.get("address_cached"),
                check_mh.get("tie_notes"),
            ]
        )
    if mh_rows:
        story.append(
            _grid_table(
                rl,
                ["Role", "Manhole UID", "Address", "Tie Notes"],
                mh_rows,
                col_widths=[1.5 * inch, 1.3 * inch, 2.0 * inch, 2.5 * inch],
            )
        )
    else:
        story.append(paragraph(_esc("No setup/check manholes linked to this incident."), st["small"]))

    risk_homes = trace.get("upstream_surcharge_risk_homes")
    if isinstance(risk_homes, list) and risk_homes:
        story.append(spacer(1, 6))
        story.append(paragraph(_esc(f"Upstream Surcharge-Risk Properties ({len(risk_homes)})"), st["section"]))
        story.append(
            _grid_table(
                rl,
                ["#", "Address", "Occupancy / Units", "Cleanout Tie Notes"],
                [
                    [
                        idx,
                        h.get("full_address"),
                        f"{h.get('occupancy_type') or 'residential'} ({h.get('unit_count') or 1})",
                        h.get("tie_notes"),
                    ]
                    for idx, h in enumerate(risk_homes[:40], start=1)
                ],
                col_widths=[0.4 * inch, 2.7 * inch, 1.6 * inch, 2.6 * inch],
            )
        )

    pacp = trace.get("pacp_defects")
    if isinstance(pacp, list) and pacp:
        story.append(spacer(1, 6))
        story.append(paragraph(_esc("3. Prior PACP / Inspection Findings"), st["section"]))
        story.append(
            _grid_table(
                rl,
                ["Inspection #", "Kind", "Asset UID", "Structural QR", "O&M QR", "Defects"],
                [
                    [
                        p.get("inspection_number"),
                        p.get("kind"),
                        p.get("asset_uid"),
                        p.get("structural_qr"),
                        p.get("om_qr"),
                        p.get("defect_count"),
                    ]
                    for p in pacp[:10]
                ],
                col_widths=[1.4 * inch, 1.0 * inch, 1.5 * inch, 1.1 * inch, 1.1 * inch, 1.2 * inch],
            )
        )

    story.append(paragraph(_esc("4. Crew, Labor & Notes"), st["section"]))
    story.append(
        _kv_table(
            rl,
            [
                ("Crew / Assignee", f"{wo.get('crew_name') or '—'} / {wo.get('assignee_full_name') or '—'}"),
                ("Total Labor Hours", wo.get("total_hours", 0)),
                ("Field Notes", sb.get("notes") or wo.get("resolution")),
            ],
        )
    )

    _append_photos_section(story, rl, snapshot.get("photos"), tenant_id=snapshot.get("tenant_id"))
    doc.build(story)
    return buffer.getvalue()


# ---------------------------------------------------------------------------
# 3. 1-Click Locate Request Packet PDF (Ontario One Call / 811)
# ---------------------------------------------------------------------------


def render_locate_request_pdf(
    *,
    packet: dict[str, Any],
    tenant_name: str,
    generated_at: datetime,
    report_number: str | None = None,
    logo_data_uri: str | None = None,
) -> bytes:
    rl = _init_reportlab()
    paragraph = rl["Paragraph"]
    doc_cls = rl["SimpleDocTemplate"]
    inch = rl["inch"]
    st = rl["styles"]

    buffer = io.BytesIO()
    title_ref = report_number or packet.get("wo_number") or "Locate Request"
    doc = doc_cls(
        buffer,
        pagesize=rl["letter"],
        leftMargin=0.55 * inch,
        rightMargin=0.55 * inch,
        topMargin=0.55 * inch,
        bottomMargin=0.55 * inch,
        title=f"Utility Locate Request {title_ref}",
        author=tenant_name,
    )

    gps = packet.get("gps") if isinstance(packet.get("gps"), dict) else {}
    lat = gps.get("lat")
    lon = gps.get("lon")
    gps_str = f"{lat:.6f}, {lon:.6f}" if isinstance(lat, int | float) and isinstance(lon, int | float) else "N/A"
    cross_streets = packet.get("cross_streets") or []
    cross_str = " / ".join(str(c) for c in cross_streets) if cross_streets else "Verify nearest intersection on site"
    clearance = packet.get("locate_clearance") if isinstance(packet.get("locate_clearance"), dict) else {}

    provider = packet.get("provider") or "Ontario One Call"
    priority_label = str(packet.get("locate_priority") or "standard").upper()
    ticket_val = packet.get("ticket_number") or clearance.get("ticket_number") or "Pending assignment"

    story: list[Any] = []
    _append_header(
        story,
        rl,
        tenant_name=tenant_name,
        title=f"Underground Utility Locate Request · {title_ref}",
        subtitle=f"{provider} · Priority: {priority_label}",
        generated_at=generated_at,
        logo_data_uri=logo_data_uri,
    )

    story.append(paragraph(_esc("1. Ticket & Work Order Reference"), st["section"]))
    story.append(
        _kv_table(
            rl,
            [
                ("Provider", provider),
                ("Locate Priority", priority_label),
                ("Work Order #", packet.get("wo_number")),
                ("Work Order Title", packet.get("wo_title")),
                ("Ticket Number", ticket_val),
                ("811 Clearance Gate Status", clearance.get("status") or "pending"),
            ],
        )
    )

    story.append(paragraph(_esc("2. Excavation Site & GIS Coordinates"), st["section"]))
    story.append(
        _kv_table(
            rl,
            [
                ("Municipality", packet.get("municipality")),
                ("Street Address", packet.get("street_address")),
                ("Cross Street(s)", cross_str),
                ("Postal Code", packet.get("postal_code")),
                ("GPS (WGS84 Lat, Lon)", gps_str),
                ("Primary Asset", f"{packet.get('asset_uid') or '—'} ({packet.get('asset_class') or '—'})"),
            ],
        )
    )

    story.append(paragraph(_esc("3. Excavation Scope"), st["section"]))
    depth = packet.get("estimated_depth_m")
    story.append(
        _kv_table(
            rl,
            [
                ("Dig Type", packet.get("dig_type")),
                ("Estimated Depth (m)", f"{depth} m" if depth is not None else "2.4 m"),
                ("Excavation Extent", packet.get("excavation_extent")),
                ("Scheduled Start", packet.get("scheduled_for") or "Immediate / TBD"),
                ("Notes", packet.get("notes")),
            ],
        )
    )

    story.append(paragraph(_esc("4. Utility / Caller Contact"), st["section"]))
    story.append(
        _kv_table(
            rl,
            [
                ("Utility Name", packet.get("utility_name") or tenant_name),
                ("Caller Name", packet.get("caller_name")),
                ("Caller Email", packet.get("caller_email")),
                ("Caller Phone", packet.get("caller_phone")),
            ],
        )
    )

    doc.build(story)
    return buffer.getvalue()


# ---------------------------------------------------------------------------
# 4. Printable ORO / Door-Hanger Field Packet PDF
# ---------------------------------------------------------------------------


def render_door_hanger_pdf(
    *,
    snapshot: dict[str, Any],
    tenant_name: str,
    generated_at: datetime,
    report_number: str | None = None,
    logo_data_uri: str | None = None,
) -> bytes:
    rl = _init_reportlab()
    paragraph = rl["Paragraph"]
    doc_cls = rl["SimpleDocTemplate"]
    spacer = rl["Spacer"]
    table_cls = rl["Table"]
    table_style = rl["TableStyle"]
    inch = rl["inch"]
    st = rl["styles"]
    pal = rl["palette"]

    buffer = io.BytesIO()
    asset = snapshot.get("asset") if isinstance(snapshot.get("asset"), dict) else {}
    wo = snapshot.get("work_order") if isinstance(snapshot.get("work_order"), dict) else {}
    iso = snapshot.get("isolation") if isinstance(snapshot.get("isolation"), dict) else {}
    impact = iso.get("impact") if isinstance(iso.get("impact"), dict) else {}

    ref = report_number or wo.get("wo_number") or asset.get("asset_uid") or "Field Packet"
    doc = doc_cls(
        buffer,
        pagesize=rl["letter"],
        leftMargin=0.5 * inch,
        rightMargin=0.5 * inch,
        topMargin=0.5 * inch,
        bottomMargin=0.5 * inch,
        title=f"ORO Door-Hanger Field Packet {ref}",
        author=tenant_name,
    )

    story: list[Any] = []
    _append_header(
        story,
        rl,
        tenant_name=tenant_name,
        title=f"ORO / Door-Hanger Field Packet · {ref}",
        subtitle="Printable Watermain Shutoff & Civic-Address Notification Checklist",
        generated_at=generated_at,
        logo_data_uri=logo_data_uri,
    )

    story.append(paragraph(_esc("Isolated Block Summary"), st["section"]))
    restoration = snapshot.get("estimated_restoration_hours")
    buildings_str = f"{impact.get('buildings_affected', 0)} buildings / {impact.get('units_affected', 0)} units"
    story.append(
        _kv_table(
            rl,
            [
                ("Target Asset", f"{asset.get('asset_uid') or '—'} ({asset.get('class_code') or '—'})"),
                ("Work Order #", wo.get("wo_number")),
                ("Location / Block", snapshot.get("address") or asset.get("address_cached")),
                ("Trace Mode", iso.get("mode") or "none"),
                ("Valves to Close", impact.get("valves_to_close", 0)),
                ("Out-of-Service Hydrants", impact.get("hydrants_out_of_service", 0)),
                ("Affected Buildings / Units", buildings_str),
                ("Estimated People Affected", impact.get("estimated_people_affected", 0)),
                ("Boil Water Advisory", "YES — DELIVER BWA NOTICE" if snapshot.get("boil_water_advisory") else "No"),
                ("Est. Restoration Window", f"{restoration} hours" if restoration is not None else "TBD"),
                ("Crew Notes", snapshot.get("crew_notes")),
            ],
            col_widths=[2.0 * inch, 5.5 * inch],
        )
    )

    # Critical facilities alert callout
    critical = iso.get("critical_facilities") if isinstance(iso.get("critical_facilities"), list) else []
    if critical:
        story.append(spacer(1, 8))
        lines = [f"<b>CRITICAL FACILITIES ALERT — PRIORITY PERSONAL CONTACT REQUIRED ({len(critical)})</b>"]
        for cf in critical:
            lines.append(
                f"• <b>{_esc(cf.get('full_address'))}</b> [{_esc(cf.get('critical_facility_tag'))}] "
                f"— Units: {_esc(cf.get('unit_count', 1))}, Est. Occupants: {_esc(cf.get('estimated_occupants', 0))}"
            )
        callout = table_cls([[paragraph("<br/>".join(lines), st["alert"])]], colWidths=[7.5 * inch])
        callout.setStyle(
            table_style(
                [
                    ("BACKGROUND", (0, 0), (-1, -1), pal["danger_bg"]),
                    ("BOX", (0, 0), (-1, -1), 1.2, pal["danger_border"]),
                    ("LEFTPADDING", (0, 0), (-1, -1), 8),
                    ("RIGHTPADDING", (0, 0), (-1, -1), 8),
                    ("TOPPADDING", (0, 0), (-1, -1), 6),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
                ]
            )
        )
        story.append(callout)

    # Valves to close with digital tie notes
    valves = iso.get("isolation_valves") if isinstance(iso.get("isolation_valves"), list) else []
    story.append(paragraph(_esc(f"Valves to Close ({len(valves)})"), st["section"]))
    if valves:
        story.append(
            _grid_table(
                rl,
                ["Closed", "Valve UID", "Address / Location", "Dia (mm)", "Digital Tie Notes"],
                [
                    [
                        "[ ]",
                        v.get("asset_uid"),
                        v.get("address_cached"),
                        v.get("diameter_mm"),
                        v.get("tie_notes") or "No tie notes recorded",
                    ]
                    for v in valves
                ],
                col_widths=[0.55 * inch, 1.25 * inch, 2.0 * inch, 0.7 * inch, 3.0 * inch],
            )
        )
    else:
        story.append(paragraph(_esc("No isolation valves identified for this asset."), st["small"]))

    # Out-of-service hydrants
    hydrants = iso.get("affected_hydrants") if isinstance(iso.get("affected_hydrants"), list) else []
    story.append(paragraph(_esc(f"Out-of-Service Hydrants — Bag & Notify Fire Dept ({len(hydrants)})"), st["section"]))
    if hydrants:
        story.append(
            _grid_table(
                rl,
                ["Bagged", "Hydrant UID", "Address / Location", "Tie Notes"],
                [
                    [
                        "[ ]",
                        h.get("asset_uid"),
                        h.get("address_cached"),
                        h.get("tie_notes") or "—",
                    ]
                    for h in hydrants
                ],
                col_widths=[0.6 * inch, 1.4 * inch, 2.6 * inch, 2.9 * inch],
            )
        )
    else:
        story.append(paragraph(_esc("No hydrants affected in this isolation zone."), st["small"]))

    # Numbered civic-address door-hanger checklist with printable checkboxes
    addresses = iso.get("affected_addresses") if isinstance(iso.get("affected_addresses"), list) else []
    story.append(paragraph(_esc(f"Civic-Address Door-Hanger Checklist ({len(addresses)} Properties)"), st["section"]))
    checklist_rows: list[list[Any]] = []
    for idx, addr in enumerate(addresses, start=1):
        tag = f" [{addr['critical_facility_tag']}]" if addr.get("critical_facility_tag") else ""
        checklist_rows.append(
            [
                str(idx),
                "[ ]",
                f"{addr.get('full_address') or 'Unknown address'}{tag}",
                f"{addr.get('occupancy_type') or 'residential'} ({addr.get('unit_count') or 1})",
                str(addr.get("estimated_occupants") or 0),
                addr.get("tie_notes") or "—",
                "",
            ]
        )
    if not checklist_rows:
        for idx in range(1, 6):
            checklist_rows.append([str(idx), "[ ]", "(Manual field entry)", "", "", "", ""])

    story.append(
        _grid_table(
            rl,
            ["#", "Done", "Civic Address", "Type (Units)", "Occ.", "Curb Stop Tie Notes", "Time / Initials"],
            checklist_rows,
            col_widths=[0.35 * inch, 0.45 * inch, 2.25 * inch, 1.15 * inch, 0.4 * inch, 1.85 * inch, 1.05 * inch],
        )
    )

    doc.build(story)
    return buffer.getvalue()
