from __future__ import annotations

import pytest

from app.config import Settings


@pytest.mark.parametrize(
    "raw, expected",
    [
        # Already correct — leave alone.
        (
            "postgresql+psycopg://u:p@h:5432/db",
            "postgresql+psycopg://u:p@h:5432/db",
        ),
        # Railway / managed-Postgres style.
        (
            "postgresql://u:p@host.railway.internal:5432/railway",
            "postgresql+psycopg://u:p@host.railway.internal:5432/railway",
        ),
        # Heroku / older style.
        (
            "postgres://u:p@h:5432/db",
            "postgresql+psycopg://u:p@h:5432/db",
        ),
        # Other dialect prefixes are untouched (e.g. asyncpg, even
        # though we don't use it — guard against regressions).
        (
            "postgresql+asyncpg://u:p@h:5432/db",
            "postgresql+asyncpg://u:p@h:5432/db",
        ),
        # Unknown scheme — pass through (let SQLAlchemy raise).
        ("sqlite:///./dev.db", "sqlite:///./dev.db"),
    ],
)
def test_database_url_normalisation(monkeypatch, raw: str, expected: str) -> None:
    """The `database_url` validator rewrites bare postgres(ql) URLs to
    the `postgresql+psycopg://` dialect SQLAlchemy 2 needs, so operators
    can paste Railway/Heroku DATABASE_URL values straight into env."""
    monkeypatch.setenv("DATABASE_URL", raw)
    monkeypatch.setenv("SECRET_KEY", "test")
    s = Settings(_env_file=None)  # type: ignore[arg-type]
    assert s.database_url == expected


def test_secret_key_length_enforced_outside_dev_test(monkeypatch) -> None:
    monkeypatch.setenv("ENVIRONMENT", "production")
    monkeypatch.setenv("SECRET_KEY", "too-short")
    with pytest.raises(ValueError, match="at least 32 characters"):
        Settings(_env_file=None)  # type: ignore[arg-type]

    monkeypatch.setenv("ENVIRONMENT", "staging")
    monkeypatch.setenv("SECRET_KEY", "dev-secret-do-not-use-in-prod")
    with pytest.raises(ValueError, match="at least 32 characters"):
        Settings(_env_file=None)  # type: ignore[arg-type]

    monkeypatch.setenv("SECRET_KEY", "x" * 32)
    s = Settings(_env_file=None)  # type: ignore[arg-type]
    assert len(s.secret_key) == 32
    assert s.trusted_proxy_hops == 1


def test_sqlalchemy_pool_options_wired_into_app(monkeypatch) -> None:
    from app import create_app

    monkeypatch.setenv("ENVIRONMENT", "test")
    monkeypatch.setenv("DB_POOL_SIZE", "4")
    monkeypatch.setenv("DB_MAX_OVERFLOW", "6")
    monkeypatch.setenv("DB_POOL_RECYCLE", "900")
    monkeypatch.setenv("DB_POOL_TIMEOUT", "20")
    s = Settings(_env_file=None)  # type: ignore[arg-type]
    flask_app = create_app(s)
    assert flask_app.config["SQLALCHEMY_ENGINE_OPTIONS"] == {
        "pool_pre_ping": True,
        "pool_size": 4,
        "max_overflow": 6,
        "pool_recycle": 900,
        "pool_timeout": 20,
    }
