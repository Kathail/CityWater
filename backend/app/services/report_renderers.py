from __future__ import annotations

import base64
import binascii
import csv
import io
from collections.abc import Iterable, Sequence
from datetime import datetime
from typing import Any
from xml.sax.saxutils import escape as xml_escape

_CSV_FORMULA_PREFIXES = ("=", "+", "-", "@", "\t", "\r")
_CSV_STRIPPED_PREFIXES = ("=", "+", "-", "@")
MAX_PDF_ROWS = 2_000
MAX_PDF_LOGO_BYTES = 512 * 1024
_PDF_LOGO_PREFIXES = ("data:image/png;base64,", "data:image/jpeg;base64,")


def decode_safe_pdf_logo(logo_data_uri: str | None) -> tuple[bytes, int, int] | None:
    """Decode and sanitize an inline PNG/JPEG data URI for ReportLab embedding.

    Never performs network or filesystem I/O (zero SSRF surface). Returns
    `(clean_png_bytes, width, height)` or `None` if omitted/invalid.
    """
    if not logo_data_uri or not isinstance(logo_data_uri, str):
        return None
    matched_prefix = next((p for p in _PDF_LOGO_PREFIXES if logo_data_uri.startswith(p)), None)
    if matched_prefix is None:
        return None
    b64_part = logo_data_uri[len(matched_prefix) :]
    if not b64_part or len(b64_part) > 700_000:
        return None
    try:
        raw = base64.b64decode(b64_part, validate=True)
    except (binascii.Error, ValueError):
        return None
    if not raw or len(raw) > MAX_PDF_LOGO_BYTES:
        return None
    try:
        from PIL import Image as PilImage

        prev_max = PilImage.MAX_IMAGE_PIXELS
        PilImage.MAX_IMAGE_PIXELS = 4_000_000
        try:
            with PilImage.open(io.BytesIO(raw)) as img:
                if img.format not in {"PNG", "JPEG"}:
                    return None
                clean = img.convert("RGBA") if img.mode in {"RGBA", "LA", "P"} else img.convert("RGB")
                out = io.BytesIO()
                clean.save(out, format="PNG")
                return out.getvalue(), clean.width, clean.height
        finally:
            PilImage.MAX_IMAGE_PIXELS = prev_max
    except Exception:
        return None


def sanitize_csv_cell(value: Any) -> Any:
    """Neutralize spreadsheet formula injection in string CSV cells.

    Numbers, dates, and booleans pass through untouched; strings whose raw
    first char is in `= + - @ \\t \\r` (or whose stripped start is a formula
    trigger) are prefixed with a single quote.
    """
    if value is None:
        return ""
    if (
        isinstance(value, str)
        and value
        and (value[0] in _CSV_FORMULA_PREFIXES or value.lstrip(" \t\r\n")[:1] in _CSV_STRIPPED_PREFIXES)
    ):
        return "'" + value
    return value


def render_csv_lines(headers: Sequence[str], rows: Iterable[Sequence[Any]]) -> Iterable[str]:
    """Yield CSV text incrementally so callers can stream large reports.

    The buffer is reset between rows to avoid memory growth — each `yield`
    returns a self-contained chunk safe to flush to the wire.
    """
    buffer = io.StringIO()
    writer = csv.writer(buffer)
    writer.writerow([sanitize_csv_cell(h) for h in headers])
    yield buffer.getvalue()
    buffer.seek(0)
    buffer.truncate()
    for row in rows:
        writer.writerow([sanitize_csv_cell(v) for v in row])
        yield buffer.getvalue()
        buffer.seek(0)
        buffer.truncate()


def render_pdf(
    *,
    title: str,
    subtitle: str,
    headers: Sequence[str],
    rows: Sequence[Sequence[Any]],
    tenant_name: str,
    generated_at: datetime,
    logo_data_uri: str | None = None,
) -> bytes:
    """Render a simple branded report PDF via ReportLab."""
    from reportlab import rl_config
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import landscape, letter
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

    # Defense-in-depth: prevent ReportLab ParaParser from fetching any remote
    # or local resources even if markup ever reached Paragraph().
    rl_config.trustedSchemes = []
    rl_config.trustedHosts = []

    is_wide = len(headers) > 9
    pagesize = landscape(letter) if is_wide else letter
    margin = 0.45 * inch if is_wide else 0.6 * inch

    buffer = io.BytesIO()
    doc = SimpleDocTemplate(
        buffer,
        pagesize=pagesize,
        leftMargin=margin,
        rightMargin=margin,
        topMargin=margin,
        bottomMargin=margin,
        title=title,
        author=tenant_name,
    )
    styles = getSampleStyleSheet()
    header_style = ParagraphStyle(
        "tenantHeader",
        parent=styles["Normal"],
        fontSize=10,
        textColor=colors.HexColor("#475569"),
        spaceAfter=4,
    )
    title_style = ParagraphStyle(
        "reportTitle",
        parent=styles["Title"],
        fontSize=18,
        textColor=colors.HexColor("#0f172a"),
        spaceAfter=4,
    )
    subtitle_style = ParagraphStyle(
        "reportSubtitle",
        parent=styles["Normal"],
        fontSize=10,
        textColor=colors.HexColor("#64748b"),
        spaceAfter=12,
    )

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
        story.append(Spacer(1, 6))

    story.extend(
        [
            Paragraph(xml_escape(tenant_name), header_style),
            Paragraph(xml_escape(title), title_style),
            Paragraph(xml_escape(subtitle), subtitle_style),
            Paragraph(
                xml_escape(f"Generated {generated_at.isoformat(timespec='seconds')}"),
                subtitle_style,
            ),
        ]
    )

    truncated = len(rows) > MAX_PDF_ROWS
    rendered_rows = rows[:MAX_PDF_ROWS]

    if rendered_rows:
        if is_wide:
            head_cell_style = ParagraphStyle(
                "wideHeaderCell",
                parent=styles["Normal"],
                fontName="Helvetica-Bold",
                fontSize=7.5,
                leading=9,
                textColor=colors.white,
            )
            body_cell_style = ParagraphStyle(
                "wideBodyCell",
                parent=styles["Normal"],
                fontName="Helvetica",
                fontSize=7.5,
                leading=9,
                textColor=colors.HexColor("#0f172a"),
            )
            data: list[list[Any]] = [[Paragraph(xml_escape(str(h)), head_cell_style) for h in headers]] + [
                [Paragraph(xml_escape("" if v is None else str(v)), body_cell_style) for v in row]
                for row in rendered_rows
            ]
            usable_width = pagesize[0] - 2 * margin
            col_widths = [usable_width / max(len(headers), 1)] * len(headers)
            table = Table(data, colWidths=col_widths, repeatRows=1)
        else:
            data = [list(headers)] + [["" if v is None else v for v in row] for row in rendered_rows]
            table = Table(data, repeatRows=1)
        table.setStyle(
            TableStyle(
                [
                    ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#0f172a")),
                    ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
                    ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
                    ("FONTSIZE", (0, 0), (-1, -1), 7.5 if is_wide else 9),
                    (
                        "ROWBACKGROUNDS",
                        (0, 1),
                        (-1, -1),
                        [
                            colors.white,
                            colors.HexColor("#f8fafc"),
                        ],
                    ),
                    ("GRID", (0, 0), (-1, -1), 0.25, colors.HexColor("#cbd5e1")),
                    ("VALIGN", (0, 0), (-1, -1), "TOP"),
                    ("LEFTPADDING", (0, 0), (-1, -1), 3 if is_wide else 5),
                    ("RIGHTPADDING", (0, 0), (-1, -1), 3 if is_wide else 5),
                    ("TOPPADDING", (0, 0), (-1, -1), 3 if is_wide else 4),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 3 if is_wide else 4),
                ]
            )
        )
        story.append(table)
    else:
        story.append(Paragraph("No data for the selected filters.", subtitle_style))

    story.append(Spacer(1, 12))
    if truncated:
        story.append(
            Paragraph(
                xml_escape(
                    f"Truncated: showing first {MAX_PDF_ROWS:,} of {len(rows):,} rows. "
                    "Export as CSV for the full dataset."
                ),
                subtitle_style,
            )
        )
    doc.build(story)
    return buffer.getvalue()
