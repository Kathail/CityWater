from __future__ import annotations

from collections.abc import Callable

from sqlalchemy import update
from sqlalchemy.dialects.postgresql import insert as pg_insert

from app.extensions import db
from app.models.sequence import TenantSequence


def next_sequence_value(
    tenant_id: int,
    scope_key: str,
    bootstrap_fn: Callable[[], int],
) -> int:
    """Atomically allocate and return the next integer value for `(tenant_id, scope_key)`.

    Fast path: single-row `UPDATE ... RETURNING` when the counter row already
    exists (avoids calling `bootstrap_fn()`).

    Cold path (first use for a tenant/scope): invokes `bootstrap_fn()` to
    compute the current max value in the target table, then issues an atomic
    Postgres `INSERT ... ON CONFLICT (tenant_id, scope_key) DO UPDATE SET
    last_value = tenant_sequence.last_value + 1 RETURNING last_value` so
    concurrent first-use callers serialize cleanly without collisions.
    """
    existing_next = db.session.scalar(
        update(TenantSequence)
        .where(
            TenantSequence.tenant_id == tenant_id,
            TenantSequence.scope_key == scope_key,
        )
        .values(last_value=TenantSequence.last_value + 1)
        .returning(TenantSequence.last_value)
    )
    if existing_next is not None:
        return int(existing_next)

    seed = max(0, int(bootstrap_fn()))
    stmt = (
        pg_insert(TenantSequence)
        .values(
            tenant_id=tenant_id,
            scope_key=scope_key,
            last_value=seed + 1,
        )
        .on_conflict_do_update(
            index_elements=[TenantSequence.tenant_id, TenantSequence.scope_key],
            set_={"last_value": TenantSequence.last_value + 1},
        )
        .returning(TenantSequence.last_value)
    )
    return int(db.session.scalar(stmt))
