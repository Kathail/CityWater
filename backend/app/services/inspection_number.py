from __future__ import annotations

import re
from datetime import UTC, datetime

from sqlalchemy import select

from app.extensions import db
from app.models.inspection import Inspection
from app.services.sequences import next_sequence_value

_SUFFIX = re.compile(r"-(\d+)$")


def _bootstrap_max(tenant_id: int, prefix: str) -> int:
    rows = db.session.scalars(
        select(Inspection.inspection_number)
        .where(
            Inspection.tenant_id == tenant_id,
            Inspection.inspection_number.like(f"{prefix}%"),
        )
        # justified: explicitly scoped by Inspection.tenant_id == tenant_id; allows CLI/worker calls
        .execution_options(skip_tenant_filter=True, include_deleted=True)
    ).all()
    max_num = 0
    for n in rows:
        m = _SUFFIX.search(n)
        if m:
            v = int(m.group(1))
            if v > max_num:
                max_num = v
    return max_num


def next_inspection_number(tenant_id: int) -> str:
    year = datetime.now(UTC).year
    prefix = f"INS-{year}-"
    seq = next_sequence_value(
        tenant_id,
        f"ins:{year}",
        lambda: _bootstrap_max(tenant_id, prefix),
    )
    return f"{prefix}{seq:05d}"
