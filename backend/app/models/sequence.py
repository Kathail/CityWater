from __future__ import annotations

from sqlalchemy import BigInteger, ForeignKey, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from app.extensions import Base


class TenantSequence(Base):
    """Per-tenant atomic counter for human-readable sequential codes.

    Replaces O(N) full-table prefix scans on `work_order`, `service_request`,
    `inspection`, and `asset` with a single-row Postgres UPSERT.
    """

    __tablename__ = "tenant_sequence"

    tenant_id: Mapped[int] = mapped_column(
        BigInteger,
        ForeignKey("tenant.id", ondelete="CASCADE", name="fk_tenant_sequence_tenant_id_tenant"),
        primary_key=True,
    )
    scope_key: Mapped[str] = mapped_column(String(64), primary_key=True)
    last_value: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
