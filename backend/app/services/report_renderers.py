from __future__ import annotations

import csv
import io
from collections.abc import Iterable, Sequence
from datetime import datetime
from typing import Any
from xml.sax.saxutils import escape as xml_escape

_CSV_FORMULA_PREFIXES = ("=", "+", "-", "@", "\t", "\r")
_CSV_STRIPPED_PREFIXES = ("=", "+", "-", "@")
MAX_PDF_ROWS = 2_000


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
) -> bytes:
    """Render a simple branded report PDF via ReportLab."""
    from reportlab import rl_config
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import letter
    from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
    from reportlab.lib.units import inch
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

    buffer = io.BytesIO()
    doc = SimpleDocTemplate(
        buffer,
        pagesize=letter,
        leftMargin=0.6 * inch,
        rightMargin=0.6 * inch,
        topMargin=0.6 * inch,
        bottomMargin=0.6 * inch,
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

    story: list[Any] = [
        Paragraph(xml_escape(tenant_name), header_style),
        Paragraph(xml_escape(title), title_style),
        Paragraph(xml_escape(subtitle), subtitle_style),
        Paragraph(
            xml_escape(f"Generated {generated_at.isoformat(timespec='seconds')}"),
            subtitle_style,
        ),
    ]

    truncated = len(rows) > MAX_PDF_ROWS
    rendered_rows = rows[:MAX_PDF_ROWS]

    if rendered_rows:
        data: list[list[Any]] = [list(headers)] + [["" if v is None else v for v in row] for row in rendered_rows]
        table = Table(data, repeatRows=1)
        table.setStyle(
            TableStyle(
                [
                    ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#0f172a")),
                    ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
                    ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
                    ("FONTSIZE", (0, 0), (-1, -1), 9),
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
                    ("LEFTPADDING", (0, 0), (-1, -1), 5),
                    ("RIGHTPADDING", (0, 0), (-1, -1), 5),
                    ("TOPPADDING", (0, 0), (-1, -1), 4),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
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
