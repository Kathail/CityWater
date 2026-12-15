from __future__ import annotations

import importlib.util
import json
import threading
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest

from app.errors import ValidationError
from app.schemas.dispatch import CrewDispatchStatusUpdate, DispatchHandoffCreate
from app.services.dispatch import (
    CALLER_TEMPLATES,
    compute_sla_status,
    haversine_km,
    list_caller_templates,
    rank_nearest_crews,
    render_caller_template,
)
from app.services.sse import (
    format_sse_frame,
    publish_tenant_event,
    stream_tenant_events,
    subscribe_tenant,
)


class TestComputeSlaStatus:
    def test_targets_per_priority(self):
        now = datetime(2026, 12, 15, 12, 0, tzinfo=UTC)
        created = now - timedelta(minutes=5)

        assert compute_sla_status("emergency", created, now=now)["sla_target_minutes"] == 30
        assert compute_sla_status("high", created, now=now)["sla_target_minutes"] == 120
        assert compute_sla_status("normal", created, now=now)["sla_target_minutes"] == 480
        assert compute_sla_status("low", created, now=now)["sla_target_minutes"] == 1440

    def test_ok_at_risk_and_breached_transitions(self):
        now = datetime(2026, 12, 15, 12, 0, tzinfo=UTC)

        # Emergency = 30m target; 25% threshold = 7.5m remaining
        ok = compute_sla_status("emergency", now - timedelta(minutes=10), now=now)
        assert ok["sla_state"] == "ok"
        assert ok["elapsed_minutes"] == 10.0
        assert ok["remaining_minutes"] == 20.0

        at_risk = compute_sla_status("emergency", now - timedelta(minutes=24), now=now)
        assert at_risk["sla_state"] == "at_risk"
        assert at_risk["remaining_minutes"] == 6.0

        boundary_at_risk = compute_sla_status("high", now - timedelta(minutes=90), now=now)
        # 120m target, 30m remaining = exact 25%
        assert boundary_at_risk["sla_state"] == "at_risk"
        assert boundary_at_risk["remaining_minutes"] == 30.0

        exact_zero = compute_sla_status("emergency", now - timedelta(minutes=30), now=now)
        assert exact_zero["sla_state"] == "breached"
        assert exact_zero["remaining_minutes"] == 0.0

        overdue = compute_sla_status("emergency", now - timedelta(minutes=45), now=now)
        assert overdue["sla_state"] == "breached"
        assert overdue["remaining_minutes"] == -15.0

    def test_naive_datetimes_treated_as_utc(self):
        now = datetime(2026, 12, 15, 12, 0)
        created = datetime(2026, 12, 15, 11, 50)
        res = compute_sla_status("emergency", created, now=now)
        assert res["elapsed_minutes"] == 10.0
        assert res["remaining_minutes"] == 20.0
        assert res["sla_state"] == "ok"


class TestRankNearestCrews:
    def test_haversine_sanity(self):
        # Timmins downtown to Schumacher (~2.5 km east)
        dist = haversine_km(-81.3304, 48.4758, -81.2980, 48.4758)
        assert 2.0 < dist < 3.0

    def test_prioritizes_available_then_closest_distance(self):
        sr_loc = {"type": "Point", "coordinates": [-81.3304, 48.4758]}
        crews = [
            {
                "id": 1,
                "name": "Crew On-Site Very Close",
                "dispatch_status": "on_site",
                "current_location": {"type": "Point", "coordinates": [-81.3305, 48.4758]},
            },
            {
                "id": 2,
                "name": "Crew Available Far",
                "dispatch_status": "available",
                "current_location": {"type": "Point", "coordinates": [-81.2000, 48.4758]},
            },
            {
                "id": 3,
                "name": "Crew Available Near",
                "dispatch_status": "available",
                "current_location": (-81.3200, 48.4758),
            },
            {
                "id": 4,
                "name": "Crew Available No GPS",
                "dispatch_status": "available",
                "current_location": None,
            },
            {
                "id": 5,
                "name": "Crew Out Of Service",
                "dispatch_status": "out_of_service",
                "current_location": (-81.3304, 48.4758),
            },
        ]

        ranked = rank_nearest_crews(sr_loc, crews)
        assert [c["id"] for c in ranked] == [3, 2, 4, 1, 5]
        assert ranked[0]["distance_km"] is not None
        assert ranked[1]["distance_km"] is not None
        assert ranked[0]["distance_km"] < ranked[1]["distance_km"]
        assert ranked[2]["distance_km"] is None

    def test_missing_sr_coords_still_ranks_available_first(self):
        crews = [
            {"id": 10, "name": "Busy", "dispatch_status": "en_route", "current_location": (-81.3, 48.4)},
            {"id": 11, "name": "Ready", "dispatch_status": "available", "current_location": (-81.2, 48.4)},
        ]
        ranked = rank_nearest_crews(None, crews)
        assert [c["id"] for c in ranked] == [11, 10]
        assert all(c["distance_km"] is None for c in ranked)


class TestCallerTemplates:
    def test_all_expected_templates_present(self):
        expected = {
            "received",
            "crew_en_route",
            "crew_on_site",
            "water_shutoff_notice",
            "resolved",
        }
        assert set(CALLER_TEMPLATES.keys()) == expected
        assert {t["code"] for t in list_caller_templates()} == expected

    def test_render_sms_and_email(self):
        ctx = {
            "sr_number": "SR-2026-00042",
            "caller_name": "Jane Doe",
            "address": "100 Algonquin Blvd W",
            "crew_name": "Water Distribution Alpha",
            "eta_minutes": 15,
        }
        sms = render_caller_template("crew_en_route", ctx, channel="sms")
        assert "SR-2026-00042" in sms["body"]
        assert "Water Distribution Alpha" in sms["body"]
        assert "100 Algonquin Blvd W" in sms["body"]
        assert "15 minutes" in sms["body"]

        email = render_caller_template("crew_en_route", ctx, channel="email")
        assert "Hello Jane Doe," in email["body"]
        assert email["subject"] == "Update on SR-2026-00042: Crew En Route"

    def test_unknown_template_raises(self):
        with pytest.raises(ValidationError):
            render_caller_template("does_not_exist", {})

    def test_placeholder_injection_is_safe(self):
        # Braces in caller_name must not trigger Python format string attribute lookup.
        res = render_caller_template(
            "received",
            {"caller_name": "{__class__.__mro__}", "sr_number": "SR-1", "address": "Main St"},
            channel="email",
        )
        assert "{__class__.__mro__}" in res["body"]


class TestSseService:
    def test_tenant_isolation_in_process(self):
        with subscribe_tenant(101) as q_a, subscribe_tenant(202) as q_b:
            publish_tenant_event(101, "crew.status_updated", {"crew_id": 7}, redis_url="")
            msg = json.loads(q_a.get(timeout=1.0))
            assert msg["type"] == "crew.status_updated"
            assert msg["payload"] == {"crew_id": 7}
            assert "ts" in msg
            assert q_b.empty()

    def test_stream_once_and_max_events(self):
        frames_once = list(stream_tenant_events(55, once=True, redis_url=""))
        assert len(frames_once) == 1
        assert frames_once[0].startswith("event: connected\ndata: ")
        assert '"tenant_id"' not in frames_once[0]
        assert '"payload":{}' in frames_once[0]

        frames_with_slug = list(stream_tenant_events(55, tenant_slug="springfield", once=True, redis_url=""))
        assert len(frames_with_slug) == 1
        assert '"tenant_slug":"springfield"' in frames_with_slug[0]
        assert '"tenant_id"' not in frames_with_slug[0]

        received: list[str] = []

        def _consume():
            for frame in stream_tenant_events(56, max_events=1, keepalive_seconds=2.0, redis_url=""):
                received.append(frame)

        t = threading.Thread(target=_consume)
        t.start()
        # Wait briefly for subscription to register, then publish
        for _ in range(50):
            from app.services.sse import subscriber_count

            if subscriber_count(56) >= 1:
                break
            threading.Event().wait(0.01)

        publish_tenant_event(56, "dispatch.assigned", {"wo_number": "WO-2026-00001"}, redis_url="")
        t.join(timeout=3.0)
        assert not t.is_alive()
        assert len(received) == 2
        assert received[0].startswith("event: connected\n")
        assert received[1].startswith("event: dispatch.assigned\n")
        assert "WO-2026-00001" in received[1]

    def test_format_sse_frame_strips_newlines(self):
        frame = format_sse_frame("bad\nevent\rname", {"msg": "line1\nline2"})
        lines = frame.strip().split("\n")
        assert len(lines) == 2
        assert lines[0] == "event: badeventname"
        assert lines[1].startswith("data: ")

    def test_unreachable_redis_never_raises(self):
        # Must swallow connection error cleanly
        publish_tenant_event(999, "handoff.created", {"id": 1}, redis_url="redis://127.0.0.1:1/0")


class TestSchemasAndMigrationMetadata:
    def test_equipment_kits_cleaned_and_deduped(self):
        model = CrewDispatchStatusUpdate(
            dispatch_status="available",
            equipment_kits=["  Vac Truck ", "vac truck", "", "Valve Turner"],
        )
        assert model.equipment_kits == ["Vac Truck", "Valve Turner"]

    def test_handoff_blank_summary_rejected(self):
        with pytest.raises(ValueError):
            DispatchHandoffCreate(entry_type="shift_handoff", summary="   ")

    def test_migration_0045_revision_constraints(self):
        mig_path = Path(__file__).resolve().parents[1] / "migrations" / "versions" / "0045_dispatcher_ops.py"
        spec = importlib.util.spec_from_file_location("mig_0045", mig_path)
        assert spec is not None and spec.loader is not None
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)

        assert mod.revision == "0045_dispatcher_ops"
        assert len(mod.revision) <= 32
        assert mod.down_revision == "0044_incident_reports"
