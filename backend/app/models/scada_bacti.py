"""Tenant-scoped read-only SCADA/AMI telemetry models and O. Reg. 170/03 2-step bacti checklists."""

from __future__ import annotations

from datetime import datetime
from decimal import Decimal
from typing import TYPE_CHECKING, Any

import sqlalchemy as sa
from geoalchemy2 import Geometry
from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Identity,
    Index,
    Integer,
    Numeric,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.extensions import Base
from app.models.mixins import (
    AuditableMixin,
    SoftDeleteMixin,
    TenantScopedMixin,
    TimestampMixin,
)

if TYPE_CHECKING:
    from app.models.asset import Asset
    from app.models.incident_report import IncidentReport
    from app.models.service_area import ServiceArea
    from app.models.service_request import ServiceRequest
    from app.models.user import User
    from app.models.work_order import WorkOrder

VALID_SCADA_POINT_TYPES: tuple[str, ...] = (
    "zone_pressure",
    "reservoir_level",
    "tank_level",
    "booster_pump",
    "lift_station_wet_well",
)

VALID_SCADA_POINT_STATUSES: tuple[str, ...] = ("normal", "warning", "alarm")

VALID_SCADA_ALARM_SEVERITIES: tuple[str, ...] = ("warning", "alarm", "critical")

VALID_SCADA_ALARM_STATUSES: tuple[str, ...] = ("active", "acknowledged", "cleared")

VALID_BACTI_CATEGORIES: tuple[str, ...] = ("cat_1", "cat_2")

VALID_BACTI_STATUSES: tuple[str, ...] = (
    "awaiting_1st_sample",
    "awaiting_2nd_clear_sample",
    "cleared",
    "failed_resample_required",
)

VALID_BACTI_SAMPLE_RESULTS: tuple[str, ...] = ("pending", "clear", "positive")


def _enum_check(values: tuple[str, ...], column: str) -> str:
    return f"{column} IN ({', '.join(repr(v) for v in values)})"


class ScadaTelemetryPoint(Base, TenantScopedMixin, TimestampMixin):
    """Latest one-way, read-only SCADA/AMI telemetry reading for a monitored point."""

    __tablename__ = "scada_telemetry_point"
    __table_args__ = (
        UniqueConstraint("tenant_id", "point_key", name="uq_scada_point_tenant_key"),
        CheckConstraint(
            _enum_check(VALID_SCADA_POINT_TYPES, "point_type"),
            name="ck_scada_point_type",
        ),
        CheckConstraint(
            _enum_check(VALID_SCADA_POINT_STATUSES, "status"),
            name="ck_scada_point_status",
        ),
        Index("ix_scada_point_tenant_asset", "tenant_id", "asset_id"),
        Index("ix_scada_point_tenant_area", "tenant_id", "service_area_id"),
        Index("ix_scada_point_location", "location", postgresql_using="gist"),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(always=False), primary_key=True)
    point_key: Mapped[str] = mapped_column(String(96), nullable=False)
    label: Mapped[str] = mapped_column(String(160), nullable=False)
    point_type: Mapped[str] = mapped_column(String(32), nullable=False)
    value: Mapped[Decimal] = mapped_column(Numeric(12, 3), nullable=False)
    unit: Mapped[str] = mapped_column(String(24), nullable=False)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="normal", server_default="normal")
    asset_id: Mapped[int | None] = mapped_column(
        BigInteger,
        ForeignKey("asset.id", ondelete="SET NULL", name="fk_scada_point_asset_id_asset"),
        nullable=True,
    )
    service_area_id: Mapped[int | None] = mapped_column(
        BigInteger,
        ForeignKey("service_area.id", ondelete="SET NULL", name="fk_scada_point_service_area_id_service_area"),
        nullable=True,
    )
    location: Mapped[Any | None] = mapped_column(
        Geometry(geometry_type="POINT", srid=4326, spatial_index=False),
        nullable=True,
    )
    observed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    meta: Mapped[dict[str, Any]] = mapped_column(
        JSONB,
        nullable=False,
        default=dict,
        server_default=sa.text("'{}'::jsonb"),
    )

    asset_obj: Mapped[Asset | None] = relationship("Asset", foreign_keys=[asset_id], lazy="select")
    service_area_obj: Mapped[ServiceArea | None] = relationship(
        "ServiceArea", foreign_keys=[service_area_id], lazy="select"
    )
    alarms: Mapped[list[ScadaAlarm]] = relationship(
        "ScadaAlarm",
        back_populates="point_obj",
        cascade="all, delete-orphan",
        lazy="select",
    )


class ScadaAlarm(Base, TenantScopedMixin, TimestampMixin):
    """Deduplicated SCADA alarm derived from one-way telemetry ingestion."""

    __tablename__ = "scada_alarm"
    __table_args__ = (
        CheckConstraint(
            _enum_check(VALID_SCADA_ALARM_SEVERITIES, "severity"),
            name="ck_scada_alarm_severity",
        ),
        CheckConstraint(
            _enum_check(VALID_SCADA_ALARM_STATUSES, "status"),
            name="ck_scada_alarm_status",
        ),
        CheckConstraint("occurrences >= 1", name="ck_scada_alarm_occurrences_pos"),
        Index("ix_scada_alarm_tenant_dedup_status", "tenant_id", "dedup_key", "status"),
        Index("ix_scada_alarm_tenant_point_status", "tenant_id", "point_id", "status"),
        Index("ix_scada_alarm_tenant_status_last_seen", "tenant_id", "status", "last_seen_at"),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(always=False), primary_key=True)
    point_id: Mapped[int] = mapped_column(
        BigInteger,
        ForeignKey("scada_telemetry_point.id", ondelete="CASCADE", name="fk_scada_alarm_point_id_point"),
        nullable=False,
    )
    dedup_key: Mapped[str] = mapped_column(String(128), nullable=False)
    severity: Mapped[str] = mapped_column(String(16), nullable=False)
    message: Mapped[str] = mapped_column(Text, nullable=False)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="active", server_default="active")
    occurrences: Mapped[int] = mapped_column(Integer, nullable=False, default=1, server_default="1")
    first_seen_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    last_seen_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    acknowledged_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    acknowledged_by: Mapped[int | None] = mapped_column(
        BigInteger,
        ForeignKey("user.id", ondelete="SET NULL", name="fk_scada_alarm_acknowledged_by_user"),
        nullable=True,
    )
    service_request_id: Mapped[int | None] = mapped_column(
        BigInteger,
        ForeignKey("service_request.id", ondelete="SET NULL", name="fk_scada_alarm_service_request_id_sr"),
        nullable=True,
    )

    point_obj: Mapped[ScadaTelemetryPoint] = relationship(
        "ScadaTelemetryPoint",
        foreign_keys=[point_id],
        back_populates="alarms",
        lazy="select",
    )
    acknowledged_by_user: Mapped[User | None] = relationship("User", foreign_keys=[acknowledged_by], lazy="select")
    service_request_obj: Mapped[ServiceRequest | None] = relationship(
        "ServiceRequest", foreign_keys=[service_request_id], lazy="select"
    )


class BactiSampleChecklist(Base, TenantScopedMixin, TimestampMixin, SoftDeleteMixin, AuditableMixin):
    """O. Reg. 170/03 2-step (24h + 48h) bacteriological sample checklist for watermain breaks."""

    __tablename__ = "bacti_sample_checklist"
    __table_args__ = (
        CheckConstraint(
            _enum_check(VALID_BACTI_CATEGORIES, "category"),
            name="ck_bacti_category",
        ),
        CheckConstraint(
            _enum_check(VALID_BACTI_STATUSES, "status"),
            name="ck_bacti_status",
        ),
        CheckConstraint(
            _enum_check(VALID_BACTI_SAMPLE_RESULTS, "sample_1_result"),
            name="ck_bacti_sample_1_result",
        ),
        CheckConstraint(
            _enum_check(VALID_BACTI_SAMPLE_RESULTS, "sample_2_result"),
            name="ck_bacti_sample_2_result",
        ),
        Index("ix_bacti_checklist_tenant_status", "tenant_id", "status"),
        Index("ix_bacti_checklist_tenant_wo", "tenant_id", "work_order_id"),
        Index("ix_bacti_checklist_tenant_asset", "tenant_id", "asset_id"),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(always=False), primary_key=True)
    work_order_id: Mapped[int | None] = mapped_column(
        BigInteger,
        ForeignKey("work_order.id", ondelete="SET NULL", name="fk_bacti_checklist_work_order_id_wo"),
        nullable=True,
    )
    incident_report_id: Mapped[int | None] = mapped_column(
        BigInteger,
        ForeignKey("incident_report.id", ondelete="SET NULL", name="fk_bacti_checklist_incident_report_id_ir"),
        nullable=True,
    )
    asset_id: Mapped[int | None] = mapped_column(
        BigInteger,
        ForeignKey("asset.id", ondelete="SET NULL", name="fk_bacti_checklist_asset_id_asset"),
        nullable=True,
    )
    category: Mapped[str] = mapped_column(String(16), nullable=False, default="cat_2", server_default="cat_2")
    status: Mapped[str] = mapped_column(
        String(32),
        nullable=False,
        default="awaiting_1st_sample",
        server_default="awaiting_1st_sample",
    )
    break_repaired_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    sample_1_due_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    sample_1_collected_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    sample_1_result: Mapped[str] = mapped_column(
        String(16), nullable=False, default="pending", server_default="pending"
    )
    sample_1_lab_ref: Mapped[str | None] = mapped_column(String(64), nullable=True)
    sample_2_due_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    sample_2_collected_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    sample_2_result: Mapped[str] = mapped_column(
        String(16), nullable=False, default="pending", server_default="pending"
    )
    sample_2_lab_ref: Mapped[str | None] = mapped_column(String(64), nullable=True)
    oro_cleared_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    oro_cleared_by: Mapped[int | None] = mapped_column(
        BigInteger,
        ForeignKey("user.id", ondelete="SET NULL", name="fk_bacti_checklist_oro_cleared_by_user"),
        nullable=True,
    )
    oro_notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_by: Mapped[int] = mapped_column(
        BigInteger,
        ForeignKey("user.id", ondelete="RESTRICT", name="fk_bacti_checklist_created_by_user"),
        nullable=False,
    )

    work_order_obj: Mapped[WorkOrder | None] = relationship("WorkOrder", foreign_keys=[work_order_id], lazy="select")
    incident_report_obj: Mapped[IncidentReport | None] = relationship(
        "IncidentReport", foreign_keys=[incident_report_id], lazy="select"
    )
    asset_obj: Mapped[Asset | None] = relationship("Asset", foreign_keys=[asset_id], lazy="select")
    oro_cleared_by_user: Mapped[User | None] = relationship("User", foreign_keys=[oro_cleared_by], lazy="select")
    created_by_user: Mapped[User] = relationship("User", foreign_keys=[created_by], lazy="select")
