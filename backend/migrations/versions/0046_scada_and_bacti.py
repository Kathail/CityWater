"""Tenant-scoped read-only SCADA/AMI telemetry tables and O. Reg. 170/03 2-step bacti checklist.

Revision ID: 0046_scada_and_bacti
Revises: 0044_incident_reports
Create Date: 2026-12-15 17:35:00.000000
"""

from __future__ import annotations

import geoalchemy2
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0046_scada_and_bacti"
down_revision = "0044_incident_reports"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "scada_telemetry_point",
        sa.Column("id", sa.BigInteger(), sa.Identity(always=False), nullable=False),
        sa.Column(
            "tenant_id",
            sa.BigInteger(),
            sa.ForeignKey("tenant.id", ondelete="RESTRICT", name="fk_scada_telemetry_point_tenant_id_tenant"),
            nullable=False,
        ),
        sa.Column("point_key", sa.String(length=96), nullable=False),
        sa.Column("label", sa.String(length=160), nullable=False),
        sa.Column("point_type", sa.String(length=32), nullable=False),
        sa.Column("value", sa.Numeric(precision=12, scale=3), nullable=False),
        sa.Column("unit", sa.String(length=24), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False, server_default="normal"),
        sa.Column(
            "asset_id",
            sa.BigInteger(),
            sa.ForeignKey("asset.id", ondelete="SET NULL", name="fk_scada_point_asset_id_asset"),
            nullable=True,
        ),
        sa.Column(
            "service_area_id",
            sa.BigInteger(),
            sa.ForeignKey(
                "service_area.id",
                ondelete="SET NULL",
                name="fk_scada_point_service_area_id_service_area",
            ),
            nullable=True,
        ),
        sa.Column(
            "location",
            geoalchemy2.types.Geometry(
                geometry_type="POINT",
                srid=4326,
                spatial_index=False,
                from_text="ST_GeomFromEWKT",
                name="geometry",
            ),
            nullable=True,
        ),
        sa.Column("observed_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column(
            "meta",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
            server_default=sa.text("'{}'::jsonb"),
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.PrimaryKeyConstraint("id", name="pk_scada_telemetry_point"),
        sa.UniqueConstraint("tenant_id", "point_key", name="uq_scada_point_tenant_key"),
        sa.CheckConstraint(
            "point_type IN ('zone_pressure', 'reservoir_level', 'tank_level', 'booster_pump', 'lift_station_wet_well')",
            name="ck_scada_point_type",
        ),
        sa.CheckConstraint(
            "status IN ('normal', 'warning', 'alarm')",
            name="ck_scada_point_status",
        ),
    )
    op.create_index("ix_scada_telemetry_point_tenant_id", "scada_telemetry_point", ["tenant_id"])
    op.create_index("ix_scada_point_tenant_asset", "scada_telemetry_point", ["tenant_id", "asset_id"])
    op.create_index("ix_scada_point_tenant_area", "scada_telemetry_point", ["tenant_id", "service_area_id"])
    op.create_index("ix_scada_point_location", "scada_telemetry_point", ["location"], postgresql_using="gist")

    op.create_table(
        "scada_alarm",
        sa.Column("id", sa.BigInteger(), sa.Identity(always=False), nullable=False),
        sa.Column(
            "tenant_id",
            sa.BigInteger(),
            sa.ForeignKey("tenant.id", ondelete="RESTRICT", name="fk_scada_alarm_tenant_id_tenant"),
            nullable=False,
        ),
        sa.Column(
            "point_id",
            sa.BigInteger(),
            sa.ForeignKey("scada_telemetry_point.id", ondelete="CASCADE", name="fk_scada_alarm_point_id_point"),
            nullable=False,
        ),
        sa.Column("dedup_key", sa.String(length=128), nullable=False),
        sa.Column("severity", sa.String(length=16), nullable=False),
        sa.Column("message", sa.Text(), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False, server_default="active"),
        sa.Column("occurrences", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("first_seen_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("last_seen_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("acknowledged_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "acknowledged_by",
            sa.BigInteger(),
            sa.ForeignKey("user.id", ondelete="SET NULL", name="fk_scada_alarm_acknowledged_by_user"),
            nullable=True,
        ),
        sa.Column(
            "service_request_id",
            sa.BigInteger(),
            sa.ForeignKey("service_request.id", ondelete="SET NULL", name="fk_scada_alarm_service_request_id_sr"),
            nullable=True,
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.PrimaryKeyConstraint("id", name="pk_scada_alarm"),
        sa.CheckConstraint(
            "severity IN ('warning', 'alarm', 'critical')",
            name="ck_scada_alarm_severity",
        ),
        sa.CheckConstraint(
            "status IN ('active', 'acknowledged', 'cleared')",
            name="ck_scada_alarm_status",
        ),
        sa.CheckConstraint("occurrences >= 1", name="ck_scada_alarm_occurrences_pos"),
    )
    op.create_index("ix_scada_alarm_tenant_id", "scada_alarm", ["tenant_id"])
    op.create_index("ix_scada_alarm_tenant_dedup_status", "scada_alarm", ["tenant_id", "dedup_key", "status"])
    op.create_index("ix_scada_alarm_tenant_point_status", "scada_alarm", ["tenant_id", "point_id", "status"])
    op.create_index(
        "ix_scada_alarm_tenant_status_last_seen",
        "scada_alarm",
        ["tenant_id", "status", "last_seen_at"],
    )

    op.create_table(
        "bacti_sample_checklist",
        sa.Column("id", sa.BigInteger(), sa.Identity(always=False), nullable=False),
        sa.Column(
            "tenant_id",
            sa.BigInteger(),
            sa.ForeignKey("tenant.id", ondelete="RESTRICT", name="fk_bacti_sample_checklist_tenant_id_tenant"),
            nullable=False,
        ),
        sa.Column(
            "work_order_id",
            sa.BigInteger(),
            sa.ForeignKey("work_order.id", ondelete="SET NULL", name="fk_bacti_checklist_work_order_id_wo"),
            nullable=True,
        ),
        sa.Column(
            "incident_report_id",
            sa.BigInteger(),
            sa.ForeignKey("incident_report.id", ondelete="SET NULL", name="fk_bacti_checklist_incident_report_id_ir"),
            nullable=True,
        ),
        sa.Column(
            "asset_id",
            sa.BigInteger(),
            sa.ForeignKey("asset.id", ondelete="SET NULL", name="fk_bacti_checklist_asset_id_asset"),
            nullable=True,
        ),
        sa.Column("category", sa.String(length=16), nullable=False, server_default="cat_2"),
        sa.Column("status", sa.String(length=32), nullable=False, server_default="awaiting_1st_sample"),
        sa.Column("break_repaired_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("sample_1_due_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("sample_1_collected_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("sample_1_result", sa.String(length=16), nullable=False, server_default="pending"),
        sa.Column("sample_1_lab_ref", sa.String(length=64), nullable=True),
        sa.Column("sample_2_due_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("sample_2_collected_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("sample_2_result", sa.String(length=16), nullable=False, server_default="pending"),
        sa.Column("sample_2_lab_ref", sa.String(length=64), nullable=True),
        sa.Column("oro_cleared_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "oro_cleared_by",
            sa.BigInteger(),
            sa.ForeignKey("user.id", ondelete="SET NULL", name="fk_bacti_checklist_oro_cleared_by_user"),
            nullable=True,
        ),
        sa.Column("oro_notes", sa.Text(), nullable=True),
        sa.Column(
            "created_by",
            sa.BigInteger(),
            sa.ForeignKey("user.id", ondelete="RESTRICT", name="fk_bacti_checklist_created_by_user"),
            nullable=False,
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.PrimaryKeyConstraint("id", name="pk_bacti_sample_checklist"),
        sa.CheckConstraint("category IN ('cat_1', 'cat_2')", name="ck_bacti_category"),
        sa.CheckConstraint(
            "status IN ('awaiting_1st_sample', 'awaiting_2nd_clear_sample', 'cleared', 'failed_resample_required')",
            name="ck_bacti_status",
        ),
        sa.CheckConstraint(
            "sample_1_result IN ('pending', 'clear', 'positive')",
            name="ck_bacti_sample_1_result",
        ),
        sa.CheckConstraint(
            "sample_2_result IN ('pending', 'clear', 'positive')",
            name="ck_bacti_sample_2_result",
        ),
    )
    op.create_index("ix_bacti_sample_checklist_tenant_id", "bacti_sample_checklist", ["tenant_id"])
    op.create_index("ix_bacti_checklist_tenant_status", "bacti_sample_checklist", ["tenant_id", "status"])
    op.create_index("ix_bacti_checklist_tenant_wo", "bacti_sample_checklist", ["tenant_id", "work_order_id"])
    op.create_index("ix_bacti_checklist_tenant_asset", "bacti_sample_checklist", ["tenant_id", "asset_id"])


def downgrade() -> None:
    op.drop_index("ix_bacti_checklist_tenant_asset", table_name="bacti_sample_checklist")
    op.drop_index("ix_bacti_checklist_tenant_wo", table_name="bacti_sample_checklist")
    op.drop_index("ix_bacti_checklist_tenant_status", table_name="bacti_sample_checklist")
    op.drop_index("ix_bacti_sample_checklist_tenant_id", table_name="bacti_sample_checklist")
    op.drop_table("bacti_sample_checklist")

    op.drop_index("ix_scada_alarm_tenant_status_last_seen", table_name="scada_alarm")
    op.drop_index("ix_scada_alarm_tenant_point_status", table_name="scada_alarm")
    op.drop_index("ix_scada_alarm_tenant_dedup_status", table_name="scada_alarm")
    op.drop_index("ix_scada_alarm_tenant_id", table_name="scada_alarm")
    op.drop_table("scada_alarm")

    op.drop_index("ix_scada_point_location", table_name="scada_telemetry_point")
    op.drop_index("ix_scada_point_tenant_area", table_name="scada_telemetry_point")
    op.drop_index("ix_scada_point_tenant_asset", table_name="scada_telemetry_point")
    op.drop_index("ix_scada_telemetry_point_tenant_id", table_name="scada_telemetry_point")
    op.drop_table("scada_telemetry_point")
