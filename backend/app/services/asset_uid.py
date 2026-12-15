from __future__ import annotations

import re

from sqlalchemy import select

from app.extensions import db
from app.models import Asset
from app.services.sequences import next_sequence_value

_NUMERIC_SUFFIX = re.compile(r"-(\d+)$")

# Some classes share the same `_MAIN` / `_MH` suffix (water/sewer/storm).
# Disambiguate by domain so MAIN-00001 stays unique across the tenant.
_DOMAIN_PREFIX = {"WAT": "W", "SAN": "S", "STM": "STM"}


def derive_prefix(class_code: str) -> str:
    """`WAT_HYD` → `HYD`. `SAN_MAIN` → `SMAIN` (disambiguated from `WMAIN` /
    `STMMAIN`). `SAN_MH` → `SMH` vs `STMMH`. Single-segment codes return as-is."""
    parts = class_code.split("_", 1)
    if len(parts) != 2:
        return class_code
    domain, suffix = parts
    # Suffixes that can collide across domains get a domain prefix
    if suffix in {"MAIN", "MH"}:
        return f"{_DOMAIN_PREFIX.get(domain, domain)}{suffix}"
    return suffix


def _bootstrap_max(tenant_id: int, prefix: str) -> int:
    pattern = f"{prefix}-%"
    rows = db.session.scalars(
        select(Asset.asset_uid)
        .where(
            Asset.tenant_id == tenant_id,
            Asset.asset_uid.like(pattern),
        )
        # justified: explicitly scoped by Asset.tenant_id == tenant_id; allows CLI/worker calls
        .execution_options(skip_tenant_filter=True, include_deleted=True)
    ).all()

    max_num = 0
    for uid in rows:
        match = _NUMERIC_SUFFIX.search(uid)
        if match:
            n = int(match.group(1))
            if n > max_num:
                max_num = n
    return max_num


def next_asset_uid(*, tenant_id: int, class_code: str) -> str:
    """Compute the next sequential asset_uid for `(tenant, prefix)` of the form
    `{PREFIX}-{NNNNN}` using the atomic per-tenant sequence table."""
    prefix = derive_prefix(class_code)
    seq = next_sequence_value(
        tenant_id,
        f"asset:{prefix}"[:64],
        lambda: _bootstrap_max(tenant_id, prefix),
    )
    return f"{prefix}-{seq:05d}"
