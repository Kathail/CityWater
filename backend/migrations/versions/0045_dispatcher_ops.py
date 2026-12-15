"""Dispatcher operational fields on crew + dispatch_handoff_log and caller_notification_log.

Revision ID: 0045_dispatcher_ops
Revises: 0044_incident_reports
Create Date: 2026-12-15 17:30:00.000000
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from geoalchemy2 import Geometry
from sqlalchemy.dialects import postgresql

revision = "0045_dispatcher_ops"
down_revision = "0044_incident_reports"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "crew",
        sa.Column(
            "dispatch_status",
            sa.String(length=24),
            nullable=False,
            server_default="available",
        ),
    )
    op.create_check_constraint(
        "ck_crew_dispatch_status",
        "crew",
        "dispatch_status IN ('available', 'en_route', 'on_site', 'out_of_service')",
    )
    op.add_column(
        "crew",
        sa.Column(
            "equipment_kits",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
            server_default=sa.text("'[]'::jsonb"),
        ),
    )
    op.add_column(
        "crew",
        sa.Column(
            "current_location",
            Geometry(geometry_type="POINT", srid=4326, spatial_index=False),
            nullable=True,
        ),
    )
    op.create_index(
        "ix_crew_current_location_gist",
        "crew",
        ["current_location"],
        postgresql_using="gist",
    )
    op.add_column(
        "crew",
        sa.Column("status_updated_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column(
        "crew",
        sa.Column("active_work_order_id", sa.BigInteger(), nullable=True),
    )
    op.create_foreign_key(
        "fk_crew_active_work_order_id_work_order",
        "crew",
        "work_order",
        ["active_work_order_id"],
        ["id"],
        ondelete="SET NULL",
    )
    op.create_index("ix_crew_active_wo", "crew", ["active_work_order_id"])

    op.create_table(
        "dispatch_handoff_log",
        sa.Column("id", sa.BigInteger(), sa.Identity(always=False), nullable=False),
        sa.Column(
            "tenant_id",
            sa.BigInteger(),
            sa.ForeignKey("tenant.id", ondelete="RESTRICT", name="fk_dispatch_handoff_log_tenant_id_tenant"),
            nullable=False,
        ),
        sa.Column("entry_type", sa.String(length=24), nullable=False),
        sa.Column("shift_label", sa.String(length=64), nullable=True),
        sa.Column("severity", sa.String(length=16), nullable=False, server_default="info"),
        sa.Column("summary", sa.Text(), nullable=False),
        sa.Column(
            "on_call_user_id",
            sa.BigInteger(),
            sa.ForeignKey("user.id", ondelete="SET NULL", name="fk_dispatch_handoff_on_call_user_id_user"),
            nullable=True,
        ),
        sa.Column(
            "service_request_id",
            sa.BigInteger(),
            sa.ForeignKey(
                "service_request.id",
                ondelete="SET NULL",
                name="fk_dispatch_handoff_sr_id_service_request",
            ),
            nullable=True,
        ),
        sa.Column(
            "work_order_id",
            sa.BigInteger(),
            sa.ForeignKey(
                "work_order.id",
                ondelete="SET NULL",
                name="fk_dispatch_handoff_wo_id_work_order",
            ),
            nullable=True,
        ),
        sa.Column(
            "created_by",
            sa.BigInteger(),
            sa.ForeignKey("user.id", ondelete="RESTRICT", name="fk_dispatch_handoff_created_by_user"),
            nullable=False,
        ),
        sa.Column("acknowledged_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "acknowledged_by",
            sa.BigInteger(),
            sa.ForeignKey("user.id", ondelete="SET NULL", name="fk_dispatch_handoff_acked_by_user"),
            nullable=True,
        ),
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
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.PrimaryKeyConstraint("id", name="pk_dispatch_handoff_log"),
        sa.CheckConstraint(
            "entry_type IN ('shift_handoff', 'on_call_escalation')",
            name="ck_dispatch_handoff_entry_type",
        ),
        sa.CheckConstraint(
            "severity IN ('info', 'warning', 'urgent')",
            name="ck_dispatch_handoff_severity",
        ),
    )
    op.create_index("ix_dispatch_handoff_log_tenant_id", "dispatch_handoff_log", ["tenant_id"])
    op.create_index(
        "ix_dispatch_handoff_log_tenant_created",
        "dispatch_handoff_log",
        ["tenant_id", "created_at"],
    )
    op.create_index(
        "ix_dispatch_handoff_log_tenant_type",
        "dispatch_handoff_log",
        ["tenant_id", "entry_type"],
    )

    op.create_table(
        "caller_notification_log",
        sa.Column("id", sa.BigInteger(), sa.Identity(always=False), nullable=False),
        sa.Column(
            "tenant_id",
            sa.BigInteger(),
            sa.ForeignKey("tenant.id", ondelete="RESTRICT", name="fk_caller_notification_log_tenant_id_tenant"),
            nullable=False,
        ),
        sa.Column(
            "service_request_id",
            sa.BigInteger(),
            sa.ForeignKey(
                "service_request.id",
                ondelete="CASCADE",
                name="fk_caller_notif_sr_id_service_request",
            ),
            nullable=False,
        ),
        sa.Column("channel", sa.String(length=16), nullable=False),
        sa.Column("template_code", sa.String(length=48), nullable=False),
        sa.Column("recipient", sa.String(length=320), nullable=False),
        sa.Column("subject", sa.String(length=200), nullable=True),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False, server_default="sent"),
        sa.Column(
            "sent_by",
            sa.BigInteger(),
            sa.ForeignKey("user.id", ondelete="RESTRICT", name="fk_caller_notif_sent_by_user"),
            nullable=False,
        ),
        sa.Column(
            "sent_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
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
        sa.PrimaryKeyConstraint("id", name="pk_caller_notification_log"),
        sa.CheckConstraint(
            "channel IN ('sms', 'email')",
            name="ck_caller_notif_channel",
        ),
        sa.CheckConstraint(
            "status IN ('sent', 'queued', 'failed')",
            name="ck_caller_notif_status",
        ),
    )
    op.create_index("ix_caller_notification_log_tenant_id", "caller_notification_log", ["tenant_id"])
    op.create_index(
        "ix_caller_notification_log_tenant_sr",
        "caller_notification_log",
        ["tenant_id", "service_request_id", "sent_at"],
    )


def downgrade() -> None:
    op.drop_index("ix_caller_notification_log_tenant_sr", table_name="caller_notification_log")
    op.drop_index("ix_caller_notification_log_tenant_id", table_name="caller_notification_log")
    op.drop_table("caller_notification_log")

    op.drop_index("ix_dispatch_handoff_log_tenant_type", table_name="dispatch_handoff_log")
    op.drop_index("ix_dispatch_handoff_log_tenant_created", table_name="dispatch_handoff_log")
    op.drop_index("ix_dispatch_handoff_log_tenant_id", table_name="dispatch_handoff_log")
    op.drop_table("dispatch_handoff_log")

    op.drop_index("ix_crew_active_wo", table_name="crew")
    op.drop_constraint("fk_crew_active_work_order_id_work_order", "crew", type_="foreignkey")
    op.drop_column("crew", "active_work_order_id")
    op.drop_column("crew", "status_updated_at")
    op.drop_index("ix_crew_current_location_gist", table_name="crew")
    op.drop_column("crew", "current_location")
    op.drop_column("crew", "equipment_kits")
    op.drop_constraint("ck_crew_dispatch_status", "crew", type_="check")
    op.drop_column("crew", "dispatch_status")
