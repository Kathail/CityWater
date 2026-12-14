from __future__ import annotations

from flask import g
from sqlalchemy import select

from app.extensions import db
from app.models import User
from tests.conftest import make_tenant, make_user


def test_tenant_filter_isolates_queries(app, tenant):
    other = make_tenant(slug="globex", name="Globex Inc")
    make_user(tenant, email="a@acme.io", role_codes=["tech"])
    make_user(other, email="b@globex.io", role_codes=["tech"])
    db.session.commit()

    # Pretend we're acting as `tenant` (acme) — the filter should hide globex users
    g.skip_tenant_filter = False
    g.tenant_id = tenant.id

    rows = db.session.scalars(select(User)).all()
    emails = {u.email for u in rows}
    assert "a@acme.io" in emails
    assert "b@globex.io" not in emails


def test_skip_tenant_filter_returns_all(app, tenant):
    other = make_tenant(slug="globex", name="Globex Inc")
    make_user(tenant, email="a@acme.io", role_codes=["tech"])
    make_user(other, email="b@globex.io", role_codes=["tech"])
    db.session.commit()

    g.skip_tenant_filter = True
    rows = db.session.scalars(select(User)).all()
    emails = {u.email for u in rows}
    assert "a@acme.io" in emails
    assert "b@globex.io" in emails


def test_tenant_filter_sequential_compilation_no_cache_poisoning():
    """Pure SQL compilation test (no Postgres required): sequential calls with
    g.tenant_id = 10, 20, 30 must bind distinct tenant_id params 10, 20, 30
    even when sharing a SQLAlchemy compiled statement cache."""
    from types import SimpleNamespace

    from flask import Flask
    from sqlalchemy.dialects import postgresql

    from app.services.tenancy import _apply_tenant_filter

    flask_app = Flask(__name__)
    dialect = postgresql.dialect()
    compiled_cache: dict = {}
    compiled_params: list[int] = []

    for tid in (10, 20, 30):
        with flask_app.test_request_context("/"):
            g.skip_tenant_filter = False
            g.tenant_id = tid

            state = SimpleNamespace(
                is_select=True,
                is_relationship_load=False,
                execution_options={},
                statement=select(User),
            )
            _apply_tenant_filter(state)

            compiled, extracted_params, _ = state.statement._compile_w_cache(
                dialect=dialect,
                compiled_cache=compiled_cache,
                column_keys=[],
            )
            bound = compiled.construct_params(extracted_parameters=extracted_params)
            tenant_binds = [
                v for k, v in bound.items() if k.startswith("tenant_id")
            ]
            assert tenant_binds == [tid], (
                f"Expected bound tenant_id={tid}, got {bound}"
            )
            compiled_params.append(tenant_binds[0])

    assert compiled_params == [10, 20, 30]
