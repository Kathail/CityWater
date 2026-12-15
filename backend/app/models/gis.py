"""Tenant-scoped PostGIS street centreline & civic address reference models."""

from __future__ import annotations

from typing import Any

from geoalchemy2 import Geometry
from sqlalchemy import BigInteger, CheckConstraint, ForeignKey, Identity, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.extensions import Base
from app.models.mixins import AuditableMixin, TenantScopedMixin, TimestampMixin

VALID_LATERAL_SERVICE_TYPES: tuple[str, ...] = ("water", "sewer")


class GisStreet(Base, TenantScopedMixin, TimestampMixin):
    """Dual-indexed road centreline (WGS84 4326 + NAD83/UTM 17N 26917)."""

    __tablename__ = "gis_streets"
    __table_args__ = (UniqueConstraint("tenant_id", "source_id", name="uq_gis_streets_tenant_source"),)

    id: Mapped[int] = mapped_column(BigInteger, Identity(always=False), primary_key=True)
    source_id: Mapped[str] = mapped_column(String(64), nullable=False)
    full_name: Mapped[str] = mapped_column(Text, nullable=False)
    alt_name: Mapped[str | None] = mapped_column(Text, nullable=True)
    road_class: Mapped[str | None] = mapped_column(String(64), nullable=True)
    l_from_addr: Mapped[int | None] = mapped_column(Integer, nullable=True)
    l_to_addr: Mapped[int | None] = mapped_column(Integer, nullable=True)
    r_from_addr: Mapped[int | None] = mapped_column(Integer, nullable=True)
    r_to_addr: Mapped[int | None] = mapped_column(Integer, nullable=True)
    name_norm: Mapped[str] = mapped_column(Text, nullable=False)
    geom: Mapped[Any] = mapped_column(
        Geometry(geometry_type="MULTILINESTRING", srid=4326, spatial_index=False),
        nullable=False,
    )
    geom_utm: Mapped[Any] = mapped_column(
        Geometry(geometry_type="MULTILINESTRING", srid=26917, spatial_index=False),
        nullable=False,
    )


class GisAddress(Base, TenantScopedMixin, TimestampMixin):
    """Dual-indexed civic address point (StatCan NAR / OSM) linked to `gis_streets`."""

    __tablename__ = "gis_addresses"
    __table_args__ = (UniqueConstraint("tenant_id", "loc_guid", name="uq_gis_addresses_tenant_loc_guid"),)

    id: Mapped[int] = mapped_column(BigInteger, Identity(always=False), primary_key=True)
    loc_guid: Mapped[str] = mapped_column(String(64), nullable=False)
    civic_num: Mapped[str | None] = mapped_column(String(32), nullable=True)
    street_name: Mapped[str | None] = mapped_column(Text, nullable=True)
    street_type: Mapped[str | None] = mapped_column(String(32), nullable=True)
    street_dir: Mapped[str | None] = mapped_column(String(16), nullable=True)
    unit: Mapped[str | None] = mapped_column(String(32), nullable=True)
    community: Mapped[str | None] = mapped_column(String(64), nullable=True)
    postal_code: Mapped[str | None] = mapped_column(String(16), nullable=True)
    full_address: Mapped[str] = mapped_column(Text, nullable=False)
    addr_norm: Mapped[str] = mapped_column(Text, nullable=False)
    occupancy_type: Mapped[str] = mapped_column(
        String(32), nullable=False, default="residential", server_default="residential"
    )
    unit_count: Mapped[int] = mapped_column(Integer, nullable=False, default=1, server_default="1")
    estimated_occupants: Mapped[int] = mapped_column(Integer, nullable=False, default=2, server_default="2")
    critical_facility_tag: Mapped[str | None] = mapped_column(String(64), nullable=True)
    nearest_street_id: Mapped[int | None] = mapped_column(
        BigInteger,
        ForeignKey(
            "gis_streets.id",
            ondelete="SET NULL",
            name="fk_gis_addresses_nearest_street_id_gis_streets",
        ),
        nullable=True,
    )
    geom: Mapped[Any] = mapped_column(
        Geometry(geometry_type="POINT", srid=4326, spatial_index=False),
        nullable=False,
    )
    geom_utm: Mapped[Any] = mapped_column(
        Geometry(geometry_type="POINT", srid=26917, spatial_index=False),
        nullable=False,
    )


class GisServiceLateral(Base, TenantScopedMixin, TimestampMixin, AuditableMixin):
    """Per-house parallel water/sewer service lateral linking a civic address to a utility main."""

    __tablename__ = "gis_service_laterals"
    __table_args__ = (
        CheckConstraint(
            "service_type IN ('water', 'sewer')",
            name="ck_gis_service_laterals_service_type",
        ),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(always=False), primary_key=True)
    address_id: Mapped[int] = mapped_column(
        BigInteger,
        ForeignKey(
            "gis_addresses.id",
            ondelete="CASCADE",
            name="fk_gis_service_laterals_address_id_gis_addresses",
        ),
        nullable=False,
    )
    service_type: Mapped[str] = mapped_column(String(16), nullable=False)
    main_asset_id: Mapped[int | None] = mapped_column(
        BigInteger,
        ForeignKey(
            "asset.id",
            ondelete="SET NULL",
            name="fk_gis_service_laterals_main_asset_id_asset",
        ),
        nullable=True,
    )
    shutoff_geom: Mapped[Any | None] = mapped_column(
        Geometry(geometry_type="POINT", srid=4326, spatial_index=False),
        nullable=True,
    )
    geom: Mapped[Any] = mapped_column(
        Geometry(geometry_type="LINESTRING", srid=4326, spatial_index=False),
        nullable=False,
    )
    material: Mapped[str | None] = mapped_column(String(64), nullable=True)
    diameter_mm: Mapped[int | None] = mapped_column(Integer, nullable=True)
    tie_notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="active", server_default="active")
