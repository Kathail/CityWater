from __future__ import annotations

from datetime import timedelta

from flask import Flask, g, jsonify
from flask_login import current_user
from flask_wtf.csrf import generate_csrf
from sqlalchemy import select
from werkzeug.middleware.proxy_fix import ProxyFix

from app import (
    models,  # noqa: F401  populate Base.metadata for migrations + create_all
    security,
)
from app.api.admin_audit import admin_audit_bp
from app.api.asset_classes import asset_classes_bp
from app.api.asset_links import asset_links_bp
from app.api.assets import assets_bp
from app.api.auth import auth_bp
from app.api.comments import comments_bp
from app.api.contractors import contractors_bp
from app.api.crews import crews_bp
from app.api.daily_assignments import daily_assignments_bp
from app.api.dashboard import dashboard_bp
from app.api.dispatch import dispatch_bp, events_bp
from app.api.field_ops import field_ops_bp, material_presets_bp
from app.api.gis import gis_bp
from app.api.health import health_bp
from app.api.history import history_bp
from app.api.incident_reports import incident_reports_bp
from app.api.inspections import inspections_bp
from app.api.invitations import invitations_bp
from app.api.links import links_bp
from app.api.map_overlays import map_overlays_bp
from app.api.openapi import openapi_bp
from app.api.operators import operators_bp
from app.api.pacp_codes import pacp_codes_bp
from app.api.planner import planner_bp
from app.api.public_portal import public_portal_bp
from app.api.reports import reports_bp
from app.api.resolved import resolved_bp
from app.api.scada_bacti import scada_bacti_bp
from app.api.schedules import schedules_bp
from app.api.search import search_bp
from app.api.service_areas import service_areas_bp
from app.api.service_requests import service_requests_bp
from app.api.task_definitions import task_definitions_bp
from app.api.tenant import tenant_bp
from app.api.tiles import tiles_bp
from app.api.users import users_bp
from app.api.water_quality import water_quality_bp
from app.api.wo_templates import wo_templates_bp
from app.api.work_orders import work_orders_bp
from app.config import Settings
from app.errors import register_error_handlers
from app.extensions import csrf, db, limiter, login_manager, migrate
from app.logging import configure_logging
from app.models import User
from app.services import audit, tenancy  # noqa: F401  register session listeners


def create_app(settings: Settings | None = None) -> Flask:
    settings = settings or Settings()
    configure_logging(settings)

    # Lock down ReportLab globally so ParaParser cannot fetch remote/local URIs.
    try:
        from reportlab import rl_config

        rl_config.trustedSchemes = []
        rl_config.trustedHosts = []
    except ImportError:
        pass

    app = Flask(__name__)
    # Behind reverse proxies (e.g. Railway -> Nginx -> Gunicorn), ProxyFix
    # rewrites WSGI environ from X-Forwarded-* headers so:
    #   - request.is_secure / url_scheme reflect the original https request
    #   - request.remote_addr is the real client (rate-limit + audit log)
    # Match trusted_proxy_hops to the exact proxy hop count in deployment.
    if settings.trusted_proxy_hops > 0:
        app.wsgi_app = ProxyFix(
            app.wsgi_app,
            x_for=settings.trusted_proxy_hops,
            x_proto=1,
            x_host=1,
        )
    app.config["SETTINGS"] = settings
    app.config["SECRET_KEY"] = settings.secret_key
    app.config["SQLALCHEMY_DATABASE_URI"] = settings.database_url
    app.config["SQLALCHEMY_ENGINE_OPTIONS"] = {
        "pool_pre_ping": True,
        "pool_size": settings.db_pool_size,
        "max_overflow": settings.db_max_overflow,
        "pool_recycle": settings.db_pool_recycle,
        "pool_timeout": settings.db_pool_timeout,
    }
    app.config["SESSION_COOKIE_SECURE"] = settings.environment not in {"development", "test"}
    app.config["SESSION_COOKIE_HTTPONLY"] = True
    app.config["SESSION_COOKIE_SAMESITE"] = "Lax"
    app.config["PERMANENT_SESSION_LIFETIME"] = timedelta(hours=12)
    app.config["WTF_CSRF_TIME_LIMIT"] = 43200
    # Imports cap at 10 MB; attachments at 25 MB. Flask uses one global limit,
    # so pick the larger; per-route enforcement adds finer checks.
    app.config["MAX_CONTENT_LENGTH"] = 25 * 1024 * 1024

    db.init_app(app)
    migrate.init_app(app, db)
    login_manager.init_app(app)
    csrf.init_app(app)

    # Rate limiting — Redis if configured, in-memory otherwise (dev/test).
    storage_uri = settings.redis_url if settings.redis_url else "memory://"
    app.config["RATELIMIT_STORAGE_URI"] = storage_uri
    app.config["RATELIMIT_HEADERS_ENABLED"] = True
    # Disable globally during tests so a flaky test machine doesn't trip
    # 429s mid-suite. Production + dev keep limits on.
    app.config["RATELIMIT_ENABLED"] = settings.environment != "test"
    limiter.init_app(app)

    # Security headers, request IDs, structured request logging.
    security.install(app)

    @login_manager.user_loader
    def load_user(user_id: str):
        return db.session.scalar(
            select(User)
            .where(User.id == int(user_id))
            # justified: session user_loader resolves current_user before g.tenant_id is populated
            .execution_options(skip_tenant_filter=True, populate_existing=True)
        )

    @login_manager.unauthorized_handler
    def _unauthorized():
        return (
            jsonify(
                {
                    "error": {
                        "code": "unauthorized",
                        "message": "authentication required",
                    }
                }
            ),
            401,
        )

    @app.before_request
    def _set_tenant_context():
        # Clear any cached Flask-Login user or tenant left on a shared outer
        # app_context (e.g. multiple test clients in one app context) so each
        # request resolves current_user fresh from its own session cookie.
        g.pop("_login_user", None)
        g.tenant_id = None
        g.skip_tenant_filter = False
        if current_user and current_user.is_authenticated:
            g.tenant_id = current_user.tenant_id

    @app.after_request
    def _set_csrf_cookie(resp):
        if current_user and current_user.is_authenticated:
            resp.set_cookie(
                "XSRF-TOKEN",
                generate_csrf(),
                httponly=False,
                samesite="Lax",
                secure=app.config["SESSION_COOKIE_SECURE"],
            )
        return resp

    register_error_handlers(app)
    app.register_blueprint(health_bp)
    app.register_blueprint(openapi_bp)
    app.register_blueprint(auth_bp)
    app.register_blueprint(tenant_bp)
    app.register_blueprint(users_bp)
    app.register_blueprint(asset_classes_bp)
    app.register_blueprint(asset_links_bp)
    app.register_blueprint(assets_bp)
    app.register_blueprint(gis_bp)
    app.register_blueprint(tiles_bp)
    app.register_blueprint(contractors_bp)
    app.register_blueprint(crews_bp)
    app.register_blueprint(daily_assignments_bp)
    app.register_blueprint(field_ops_bp)
    app.register_blueprint(material_presets_bp)
    app.register_blueprint(operators_bp)
    app.register_blueprint(work_orders_bp)
    app.register_blueprint(wo_templates_bp)
    app.register_blueprint(inspections_bp)
    app.register_blueprint(invitations_bp)
    app.register_blueprint(pacp_codes_bp)
    app.register_blueprint(planner_bp)
    app.register_blueprint(public_portal_bp)
    app.register_blueprint(comments_bp)
    app.register_blueprint(history_bp)
    app.register_blueprint(links_bp)
    app.register_blueprint(reports_bp)
    app.register_blueprint(incident_reports_bp)
    app.register_blueprint(resolved_bp)
    app.register_blueprint(schedules_bp)
    app.register_blueprint(search_bp)
    app.register_blueprint(service_areas_bp)
    app.register_blueprint(service_requests_bp)
    app.register_blueprint(task_definitions_bp)
    app.register_blueprint(dashboard_bp)
    app.register_blueprint(dispatch_bp)
    app.register_blueprint(events_bp)
    app.register_blueprint(map_overlays_bp)
    app.register_blueprint(admin_audit_bp)
    app.register_blueprint(water_quality_bp)
    app.register_blueprint(scada_bacti_bp)

    from app.cli.geocode_tick import register as register_geocode_tick
    from app.cli.schedules_tick import register as register_schedules_tick
    from app.cli.seed_demo import register as register_seed_demo
    from app.cli.simulate_year import register as register_simulate_year
    from app.cli.timmins_gis import register as register_timmins_gis
    from app.cli.timmins_network import register as register_timmins_network
    from app.cli.timmins_simulation import register as register_timmins_simulation

    register_seed_demo(app)
    register_schedules_tick(app)
    register_geocode_tick(app)
    register_simulate_year(app)
    register_timmins_gis(app)
    register_timmins_network(app)
    register_timmins_simulation(app)

    return app
