"""Printable PDF packet generators (Contractor Work Packet, etc.).

All user- and tenant-supplied strings MUST pass through `xml.sax.saxutils.escape`
before entering any ReportLab `Paragraph`, and `rl_config.trustedSchemes` /
`trustedHosts` are locked down to `[]` as defense-in-depth against SSRF / LFI.
"""

from __future__ import annotations

import io
import re
from collections.abc import Sequence
from datetime import UTC, datetime
from decimal import Decimal
from typing import Any
from xml.sax.saxutils import escape as xml_escape

from app.services.report_renderers import decode_safe_pdf_logo

_SAFE_FILENAME_RE = re.compile(r"[^A-Za-z0-9_.-]+")


def safe_pdf_filename(prefix: str, identifier: str) -> str:
    """Build an allowlist-sanitized PDF filename safe for Content-Disposition."""
    clean_prefix = _SAFE_FILENAME_RE.sub("-", (prefix or "document").strip()).strip("-.") or "document"
    clean_id = _SAFE_FILENAME_RE.sub("-", (identifier or "item").strip()).strip("-.") or "item"
    return f"{clean_prefix}-{clean_id[:80]}.pdf"


def _esc(value: Any, *, fallback: str = "—") -> str:
    if value is None:
        return fallback
    text = str(value).strip()
    if not text:
        return fallback
    return xml_escape(text).replace("\n", "<br/>")


def _fmt_dt(value: datetime | str | None) -> str:
    if value is None:
        return "—"
    if isinstance(value, datetime):
        return value.strftime("%Y-%m-%d %H:%M UTC")
    return str(value)


def _fmt_money(value: Decimal | float | int | str | None) -> str:
    if value is None or value == "":
        return "—"
    try:
        return f"${Decimal(str(value)):,.2f}"
    except Exception:
        return str(value)


def render_contractor_packet_pdf(
    *,
    tenant_name: str,
    wo_number: str,
    title: str,
    status: str,
    priority: str,
    category: str,
    wo_type: str,
    description: str | None = None,
    address: str | None = None,
    coords: Sequence[float] | None = None,
    asset_uid: str | None = None,
    asset_summary: str | None = None,
    areas: Sequence[str] = (),
    scheduled_for: datetime | None = None,
    due_by: datetime | None = None,
    contractor: dict[str, Any] | None = None,
    po_number: str | None = None,
    quoted_cost: Decimal | str | None = None,
    invoiced_cost: Decimal | str | None = None,
    contractor_signed_off_at: datetime | None = None,
    contractor_signed_off_by_name: str | None = None,
    locate: dict[str, Any] | None = None,
    restoration: dict[str, Any] | None = None,
    tasks: Sequence[dict[str, Any]] = (),
    generated_at: datetime | None = None,
    logo_data_uri: str | None = None,
) -> bytes:
    """Render a clean, printable Contractor Work Packet PDF via ReportLab."""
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

    # Defense-in-depth: block any URI fetching inside ReportLab ParaParser.
    rl_config.trustedSchemes = []
    rl_config.trustedHosts = []

    gen_at = generated_at or datetime.now(UTC)
    buffer = io.BytesIO()
    doc = SimpleDocTemplate(
        buffer,
        pagesize=letter,
        leftMargin=0.6 * inch,
        rightMargin=0.6 * inch,
        topMargin=0.55 * inch,
        bottomMargin=0.55 * inch,
        title=f"Contractor Work Packet - {wo_number}",
        author=tenant_name,
    )

    styles = getSampleStyleSheet()
    kicker_style = ParagraphStyle(
        "packetKicker",
        parent=styles["Normal"],
        fontSize=9,
        textColor=colors.HexColor("#475569"),
        spaceAfter=2,
    )
    title_style = ParagraphStyle(
        "packetTitle",
        parent=styles["Title"],
        fontSize=17,
        leading=21,
        textColor=colors.HexColor("#0f172a"),
        alignment=0,
        spaceAfter=4,
    )
    meta_style = ParagraphStyle(
        "packetMeta",
        parent=styles["Normal"],
        fontSize=9,
        textColor=colors.HexColor("#64748b"),
        spaceAfter=10,
    )
    section_style = ParagraphStyle(
        "packetSection",
        parent=styles["Heading3"],
        fontSize=11,
        leading=14,
        textColor=colors.HexColor("#0f172a"),
        spaceBefore=10,
        spaceAfter=4,
    )
    cell_label = ParagraphStyle(
        "cellLabel",
        parent=styles["Normal"],
        fontName="Helvetica-Bold",
        fontSize=8.5,
        leading=11,
        textColor=colors.HexColor("#334155"),
    )
    cell_val = ParagraphStyle(
        "cellVal",
        parent=styles["Normal"],
        fontSize=9,
        leading=12,
        textColor=colors.HexColor("#0f172a"),
    )
    body_style = ParagraphStyle(
        "packetBody",
        parent=styles["Normal"],
        fontSize=9.5,
        leading=13,
        textColor=colors.HexColor("#0f172a"),
        spaceAfter=6,
    )

    page_w = letter[0] - 1.2 * inch

    def _kv_table(rows_kv: list[tuple[str, str, str, str]]) -> Table:
        data = [
            [
                Paragraph(_esc(k1, fallback=""), cell_label),
                Paragraph(_esc(v1), cell_val),
                Paragraph(_esc(k2, fallback=""), cell_label),
                Paragraph(_esc(v2), cell_val),
            ]
            for k1, v1, k2, v2 in rows_kv
        ]
        tbl = Table(
            data,
            colWidths=[1.35 * inch, page_w / 2 - 1.35 * inch, 1.35 * inch, page_w / 2 - 1.35 * inch],
        )
        tbl.setStyle(
            TableStyle(
                [
                    ("BACKGROUND", (0, 0), (0, -1), colors.HexColor("#f1f5f9")),
                    ("BACKGROUND", (2, 0), (2, -1), colors.HexColor("#f1f5f9")),
                    ("GRID", (0, 0), (-1, -1), 0.35, colors.HexColor("#cbd5e1")),
                    ("VALIGN", (0, 0), (-1, -1), "TOP"),
                    ("LEFTPADDING", (0, 0), (-1, -1), 6),
                    ("RIGHTPADDING", (0, 0), (-1, -1), 6),
                    ("TOPPADDING", (0, 0), (-1, -1), 4),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
                ]
            )
        )
        return tbl

    story: list[Any] = []
    decoded_logo = decode_safe_pdf_logo(logo_data_uri)
    if decoded_logo is not None:
        png_bytes, img_w, img_h = decoded_logo
        max_w = 1.8 * inch
        max_h = 0.45 * inch
        scale = min(max_w / max(img_w, 1), max_h / max(img_h, 1))
        logo_flowable = RLImage(io.BytesIO(png_bytes), width=img_w * scale, height=img_h * scale)
        logo_flowable.hAlign = "LEFT"
        story.append(logo_flowable)
        story.append(Spacer(1, 4))

    story.append(Paragraph(f"{_esc(tenant_name)} · CONTRACTOR WORK PACKET", kicker_style))
    story.append(Paragraph(f"{_esc(wo_number)} — {_esc(title)}", title_style))
    story.append(Paragraph(_esc(f"Generated {gen_at.strftime('%Y-%m-%d %H:%M UTC')}"), meta_style))

    # 1. Work Order & Location Overview
    coords_str = f"{coords[1]:.5f}, {coords[0]:.5f}" if coords and len(coords) >= 2 else "—"
    areas_str = ", ".join(areas) if areas else "—"
    asset_label = f"{asset_uid} ({asset_summary})" if asset_uid and asset_summary else (asset_uid or "—")

    story.append(Paragraph("1. Work Order &amp; Site Details", section_style))
    story.append(
        _kv_table(
            [
                ("WO Number", wo_number, "Status", status.replace("_", " ").upper()),
                ("Priority", priority.upper(), "Category / Type", f"{category} ({wo_type})"),
                ("Scheduled For", _fmt_dt(scheduled_for), "Due By", _fmt_dt(due_by)),
                ("Site Address", address or "—", "GPS (Lat, Lon)", coords_str),
                ("Linked Asset", asset_label, "Service Areas", areas_str),
            ]
        )
    )

    # 2. Contractor & PO Information
    c_info = contractor or {}
    c_contact_parts = [p for p in (c_info.get("contact_name"), c_info.get("phone"), c_info.get("email")) if p]
    c_contact = " · ".join(str(p) for p in c_contact_parts) if c_contact_parts else "—"
    effective_po = po_number or c_info.get("active_po_number") or "—"
    signoff_str = (
        f"Signed off {_fmt_dt(contractor_signed_off_at)}"
        + (f" by {contractor_signed_off_by_name}" if contractor_signed_off_by_name else "")
        if contractor_signed_off_at
        else "Pending municipal sign-off"
    )

    story.append(Paragraph("2. Contractor &amp; Purchase Order", section_style))
    story.append(
        _kv_table(
            [
                ("Contractor", c_info.get("name") or "Unassigned", "Trade", c_info.get("trade") or "—"),
                ("Contact", c_contact, "Contract Ref", c_info.get("contract_ref") or "—"),
                ("PO Number", str(effective_po), "Quoted Cost", _fmt_money(quoted_cost)),
                ("Invoiced Cost", _fmt_money(invoiced_cost), "Sign-Off", signoff_str),
            ]
        )
    )

    # 3. Underground Locate / Excavation Safety
    loc = locate or {}
    loc_required = "YES" if loc.get("required") else "No"
    loc_status = str(loc.get("status") or "not_required").upper() if loc.get("required") else "NOT REQUIRED"
    loc_ticket = loc.get("ticket_number") or "—"
    loc_provider = loc.get("provider") or "—"
    loc_expires = str(loc.get("expires_at") or "—")
    loc_notes = loc.get("notes") or "—"

    story.append(Paragraph("3. Underground Locate &amp; Safety Clearance (811 / One Call)", section_style))
    story.append(
        _kv_table(
            [
                ("Locate Required", loc_required, "Clearance Status", loc_status),
                ("Provider", str(loc_provider), "Ticket Number", str(loc_ticket)),
                ("Expires At", loc_expires, "Safety Notes", str(loc_notes)),
            ]
        )
    )

    # 4. Scope of Work & Restoration Details
    story.append(Paragraph("4. Scope of Work", section_style))
    story.append(Paragraph(_esc(description or "No additional scope description provided."), body_style))

    if isinstance(restoration, dict) and restoration:
        story.append(
            _kv_table(
                [
                    (
                        "Surface Type",
                        str(restoration.get("surface_type") or "—"),
                        "Parent Break WO",
                        str(restoration.get("parent_wo_number") or "—"),
                    ),
                    (
                        "Dimensions",
                        str(restoration.get("dimensions") or "—"),
                        "Restoration Notes",
                        str(restoration.get("notes") or "—"),
                    ),
                ]
            )
        )

    # 5. Task Checklist
    story.append(Paragraph("5. Task Checklist", section_style))
    if tasks:
        task_rows: list[list[Any]] = [
            [
                Paragraph("<b>Done</b>", cell_label),
                Paragraph("<b>#</b>", cell_label),
                Paragraph("<b>Task &amp; Instructions</b>", cell_label),
            ]
        ]
        for idx, t in enumerate(tasks, start=1):
            mark = "[X]" if t.get("is_complete") else "[ ]"
            t_title = _esc(t.get("title") or "Task")
            t_desc = t.get("description")
            detail = f"<b>{t_title}</b><br/>{_esc(t_desc)}" if t_desc else f"<b>{t_title}</b>"
            task_rows.append(
                [
                    Paragraph(mark, cell_val),
                    Paragraph(str(idx), cell_val),
                    Paragraph(detail, cell_val),
                ]
            )
        t_tbl = Table(task_rows, colWidths=[0.55 * inch, 0.4 * inch, page_w - 0.95 * inch], repeatRows=1)
        t_tbl.setStyle(
            TableStyle(
                [
                    ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#0f172a")),
                    ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
                    ("GRID", (0, 0), (-1, -1), 0.35, colors.HexColor("#cbd5e1")),
                    ("VALIGN", (0, 0), (-1, -1), "TOP"),
                    ("LEFTPADDING", (0, 0), (-1, -1), 5),
                    ("RIGHTPADDING", (0, 0), (-1, -1), 5),
                    ("TOPPADDING", (0, 0), (-1, -1), 4),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
                ]
            )
        )
        story.append(t_tbl)
    else:
        story.append(Paragraph("No checklist tasks attached.", meta_style))

    # 6. Printable Field Sign-Off Block
    story.append(Spacer(1, 10))
    story.append(Paragraph("6. Completion &amp; Field Sign-Off", section_style))
    sign_rows = [
        [
            Paragraph("<b>Contractor Representative</b>", cell_label),
            Paragraph("Name: ___________________________", cell_val),
            Paragraph("Signature: _______________________", cell_val),
            Paragraph("Date: ______________", cell_val),
        ],
        [
            Paragraph("<b>Municipal Inspector / Sup.</b>", cell_label),
            Paragraph("Name: ___________________________", cell_val),
            Paragraph("Signature: _______________________", cell_val),
            Paragraph("Date: ______________", cell_val),
        ],
        [
            Paragraph("<b>Final Invoice / Notes</b>", cell_label),
            Paragraph("Invoice #: _______________________", cell_val),
            Paragraph("Final Amount: $___________________", cell_val),
            Paragraph("Pass / Hold: _______", cell_val),
        ],
    ]
    sign_tbl = Table(
        sign_rows,
        colWidths=[1.6 * inch, 2.0 * inch, 2.1 * inch, page_w - 5.7 * inch],
    )
    sign_tbl.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (0, -1), colors.HexColor("#f1f5f9")),
                ("GRID", (0, 0), (-1, -1), 0.35, colors.HexColor("#94a3b8")),
                ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                ("LEFTPADDING", (0, 0), (-1, -1), 6),
                ("RIGHTPADDING", (0, 0), (-1, -1), 6),
                ("TOPPADDING", (0, 0), (-1, -1), 8),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 8),
            ]
        )
    )
    story.append(sign_tbl)

    doc.build(story)
    return buffer.getvalue()
