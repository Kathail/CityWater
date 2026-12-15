from __future__ import annotations

from datetime import UTC, datetime

import pytest
from pydantic import ValidationError as PydanticValidationError

from app.api.admin_audit import _parse_iso_ts
from app.api.search import VALID_TYPES, _parse_types, escape_like
from app.errors import ValidationError
from app.schemas.search import GlobalSearchResponse
from app.schemas.work_order import (
    CrewCreate,
    CrewMembersReplace,
    CrewUpdate,
    WoTemplateUpdate,
)


def test_escape_like_escapes_wildcards_and_backslash():
    assert escape_like("100%_test\\path") == "100\\%\\_test\\\\path"
    assert escape_like("HYD-001") == "HYD-001"


def test_parse_types_defaults_and_filters_unknown():
    assert _parse_types(None) == set(VALID_TYPES)
    assert _parse_types("") == set(VALID_TYPES)
    assert _parse_types("assets,work_orders") == {"assets", "work_orders"}
    assert _parse_types("assets, bogus") == {"assets"}
    assert _parse_types("bogus_only") == set(VALID_TYPES)


def test_admin_audit_parse_iso_ts():
    naive = _parse_iso_ts("2026-12-01T00:00:00", name="since")
    assert naive == datetime(2026, 12, 1, 0, 0, tzinfo=UTC)

    aware = _parse_iso_ts("2026-12-01T12:30:00+00:00", name="until")
    assert aware.tzinfo is not None

    with pytest.raises(ValidationError) as exc:
        _parse_iso_ts("not-a-timestamp", name="since")
    assert exc.value.code == "bad_timestamp"


def test_crew_and_template_schemas_validate():
    c = CrewCreate.model_validate({"name": "Water Crew A", "lead_user_id": 5, "member_user_ids": [1, 2]})
    assert c.member_user_ids == [1, 2]

    upd = CrewUpdate.model_validate({"lead_user_id": None, "is_active": False})
    assert "lead_user_id" in upd.model_fields_set
    assert upd.lead_user_id is None
    assert upd.is_active is False

    rep = CrewMembersReplace.model_validate({"user_ids": [3, 4]})
    assert rep.user_ids == [3, 4]

    with pytest.raises(PydanticValidationError):
        CrewMembersReplace.model_validate({"user_ids": list(range(201))})

    tpl_upd = WoTemplateUpdate.model_validate(
        {
            "name": "Valve Exercise SOP",
            "category": "valve_exercise",
            "default_priority": "high",
            "applies_to_classes": ["WAT_VLV"],
            "task_template": [{"title": "Locate valve", "sequence": 1}],
            "instructions": None,
        }
    )
    assert "instructions" in tpl_upd.model_fields_set
    assert tpl_upd.instructions is None

    empty = GlobalSearchResponse(query="")
    dumped = empty.model_dump(mode="json")
    assert dumped == {
        "query": "",
        "assets": [],
        "work_orders": [],
        "service_requests": [],
        "inspections": [],
        "locations": [],
    }
