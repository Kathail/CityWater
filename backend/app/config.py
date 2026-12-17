from __future__ import annotations

from pydantic import AliasChoices, Field, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

# Settings.secret_key falls back to this in dev/test, but is rejected at
# Settings construction time when environment is anything else.
DEV_SECRET_KEY = "dev-secret-do-not-use-in-prod"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        case_sensitive=False,
    )

    environment: str = Field(default="development")
    secret_key: str = Field(default=DEV_SECRET_KEY)
    database_url: str = Field(
        default="postgresql+psycopg://citywater:citywater@localhost:5432/citywater",
    )
    # Auto-populated on Railway deployments (RAILWAY_GIT_COMMIT_SHA is
    # injected by the platform); operators can override by setting
    # GIT_SHA explicitly. Falls back to "dev" for local dev.
    git_sha: str = Field(default="dev")
    railway_git_commit_sha: str = Field(default="")

    @property
    def effective_git_sha(self) -> str:
        if self.git_sha and self.git_sha != "dev":
            return self.git_sha
        if self.railway_git_commit_sha:
            return self.railway_git_commit_sha[:12]
        return self.git_sha

    log_level: str = Field(default="INFO")

    @field_validator("database_url")
    @classmethod
    def _normalize_database_url(cls, v: str) -> str:
        """Railway / Heroku / managed Postgres providers typically
        inject the URL with the bare `postgresql://` (or legacy
        `postgres://`) scheme. SQLAlchemy 2 with psycopg(3) requires
        the explicit dialect prefix, so normalise here rather than
        asking every operator to hand-edit the env value before paste."""
        if v.startswith("postgresql+"):
            return v
        if v.startswith("postgresql://"):
            return "postgresql+psycopg://" + v[len("postgresql://") :]
        if v.startswith("postgres://"):
            return "postgresql+psycopg://" + v[len("postgres://") :]
        return v

    # S12 — hardening
    # Empty string falls back to in-memory limiter (dev only).
    redis_url: str = Field(default="")

    # Cross-tenant safety: AssetClass is globally shared (no tenant_id),
    # so per-tenant admin edits would affect every tenant. Default off;
    # operators on single-tenant deploys can opt in.
    allow_asset_class_edits: bool = Field(default=False)
    rate_limit_login: str = Field(default="10 per minute")
    rate_limit_demo_login: str = Field(default="60 per minute")
    rate_limit_register: str = Field(default="5 per minute")
    rate_limit_invite_accept: str = Field(default="20 per minute")

    # Public demo sandbox identity and self-serve registration gate.
    demo_tenant_slug: str = Field(default="demo")
    demo_admin_email: str = Field(default="admin@demo.citywater.io")
    allow_public_registration: bool | None = Field(default=None)

    @property
    def effective_allow_public_registration(self) -> bool:
        if self.allow_public_registration is not None:
            return self.allow_public_registration
        return self.environment in {"development", "test"}

    # Email driver: "stdout" (logs the URL) or "resend".
    email_provider: str = Field(default="stdout")
    resend_api_key: str = Field(default="")
    email_from: str = Field(default="CityWater <noreply@citywater.local>")
    public_base_url: str = Field(default="")

    # SMS driver: "auto" ("stdout" in dev/test, "disabled" in prod), "stdout", "webhook", or "disabled".
    sms_provider: str = Field(default="auto")
    sms_webhook_url: str = Field(default="")
    sms_webhook_token: str = Field(default="")

    @property
    def effective_sms_provider(self) -> str:
        raw = (self.sms_provider or "auto").strip().lower()
        if raw == "auto":
            return "stdout" if self.environment in {"development", "test"} else "disabled"
        return raw

    # Object storage for attachments. AGENTS.md: "Config via pydantic-settings
    # reading from env. No hardcoded values." Plumb the values that
    # services/storage.py used to read straight from os.environ here.
    s3_endpoint: str = Field(
        default="",
        validation_alias=AliasChoices("s3_endpoint", "s3_endpoint_url"),
    )
    s3_region: str = Field(default="us-east-1")
    s3_bucket: str = Field(default="citywater-attachments")
    s3_access_key: str = Field(
        default="",
        validation_alias=AliasChoices("s3_access_key", "s3_access_key_id"),
    )
    s3_secret_key: str = Field(
        default="",
        validation_alias=AliasChoices("s3_secret_key", "s3_secret_access_key"),
    )
    s3_force_path_style: bool = Field(default=True)
    s3_presign_expiry_seconds: int = Field(default=600)

    # Reverse-proxy trust boundary and geocoder endpoint.
    trusted_proxy_hops: int = Field(default=1, ge=0, le=5)
    nominatim_url: str = Field(default="")

    # SQLAlchemy connection pool tuning (keeps per-worker pool bounded under
    # Railway managed Postgres connection limits and recycles idle sockets).
    db_pool_size: int = Field(default=5, ge=1, le=50)
    db_max_overflow: int = Field(default=10, ge=0, le=100)
    db_pool_recycle: int = Field(default=1800, ge=60, le=86400)
    db_pool_timeout: int = Field(default=30, ge=5, le=120)

    @model_validator(mode="after")
    def _reject_dev_secret_in_prod(self) -> Settings:
        """Hard-fail when SECRET_KEY is missing, weak, or the dev default
        outside development/test.

        Without this, an operator who forgets to set SECRET_KEY in Railway
        would silently boot with a known-public or weak secret and session
        cookies would be forgeable.
        """
        if self.environment not in {"development", "test"} and (
            self.secret_key == DEV_SECRET_KEY or len(self.secret_key) < 32
        ):
            raise ValueError(
                f"SECRET_KEY must be at least 32 characters and not the dev default in environment={self.environment!r}"
            )
        return self
