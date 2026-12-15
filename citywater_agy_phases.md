# CityWater Full Audit, Debloat, Optimization & UX Execution Plan (Zed / agy)

- **Repository Root:** `/home/bb0rn/Documents/Projects/CityWater`
- **Audited Commit:** `97899962f3a1` (Alembic head `0048_mvt_zoom_simplify`)
- **Surfaces Audited:** Live `https://citywater.ca` (`marketing/`), live `https://app.citywater.ca/demo/` (`frontend/`), Flask/SQLAlchemy/PostGIS API (`backend/`), and Railway/Docker/Nginx configs (`infra/`)
- **Mandatory Context Files:** Read `AGENTS.md`, `STYLE_GUIDE.md`, `docs/SPEC.md`, `docs/DATA_MODEL.md`, and `docs/API.md` before editing any file.

## 1. Consolidated Audit Ledger & Debloat Baseline

### 1.1 Verified Production Strengths (Preserve Intact)

- **Multi-tenant ORM static scan:** `python3 tools/audit/mt_iso_scan.py` passes across all `174` backend files with `0` critical, `0` high, and `0` medium findings. Closure-captured `with_loader_criteria` in `backend/app/services/tenancy.py`, constant-time `hmac.compare_digest` on SCADA webhooks, and `_tenant_id` filtering inside PL/pgSQL `assets_mvt`, `streets_mvt`, and `services_mvt` (`0048_mvt_zoom_simplify.py`) are intact.
- **Copy, privacy, and WCAG token baseline:** Zero restricted municipality or employer references across the repository; zero em dashes across `citywater.ca/`, `/privacy`, `/terms`, and `/404`; marketing text contrast measures `6.11:1` to `15.4:1` across paper/band tokens; `StatusPill` tones clear `6.06:1` to `16.0:1` on `slate-900`/`slate-950`.
- **Safe exports and offline PWA storage:** ReportLab locks `rl_config.trustedSchemes = []` and `trustedHosts = []` with `xml.sax.saxutils.escape` and Pillow `MAX_IMAGE_PIXELS` guards; CSV exports neutralize formula prefixes and sanitize `Content-Disposition`; Workbox sets `runtimeCaching: []` and IndexedDB scopes offline records by `(tenantSlug, userId)`.

### 1.2 Findings & Remediation Matrix (`F-01` to `F-17`)

| ID | Sev | Area | Issue & Root Cause | Target Phase & Agent |
| :--- | :--- | :--- | :--- | :--- |
| **F-01** | **P0** | Security | `TenantRead` (`backend/app/schemas/tenant.py:16-25`) serializes `tenant.settings` unfiltered on `/auth/me`, `/auth/login`, and `/tenant`, leaking plaintext `scada_webhook_secret` to `readonly`, `tech`, and `intake` users so any user can forge signed SCADA alarms. | Phase 1 (`Agent 1A`) |
| **F-02** | **P0** | Demo Auth | `DemoLoginPage.tsx:20-24` ships `DemoPassword123!` and signs into `admin@demo.citywater.io`, while `/auth/password/change` (`auth.py:248`) and `users.py` lack demo guards and `wipe-demo-data` (`timmins_gis.py:196-300`) does not reset `password_hash`, enabling permanent `/try-demo` lockout. | Phase 1 (`Agent 1A`), Phase 4 (`Agent 4B`) |
| **F-03** | **P1** | Multi-Tenant | `_mvt_response()` (`backend/app/api/tiles.py:24-57`) sets `Cache-Control: private, max-age=30, stale-while-revalidate=60` without `Vary: Cookie` or tenant slug in tile URLs, allowing 90-second cross-tenant vector tile cache bleed on shared browsers/tablets. | Phase 1 (`Agent 1B`), Phase 4 (`Agent 4A`) |
| **F-04** | **P1** | SSE / Infra | `GET /api/v1/events/stream` (`dispatch.py:270-303`) holds Flask-Login's `db.session` connection open in `IDLE IN TRANSACTION` for the lifetime of the stream, emits internal `tenant_id`, proxies over Nginx HTTP/1.0, and exhausts all `8` Gunicorn threads (`2x4`) with 8 open `/dispatch` tabs. | Phase 2 (`Agent 2A`) |
| **F-05** | **P1** | RBAC / Vis | `can_view_work_order()` (`permissions.py:23-28`) and `work_orders.py:526` ignore `CrewMember` membership, locking non-lead `tech` crew members out of crew-assigned WOs; `dispatch.py` lets any `tech` mutate any crew (`:477`) and leaks hidden WO titles on `crews[]` (`:102`); `planner.py:274` lacks `@require_roles`. | Phase 1 (`Agent 1B`) |
| **F-06** | **P1** | Tenant / Auth | `PATCH /api/v1/tenant` (`tenant.py:49-59`) preserves only `asset_class_overrides` and `cba_rules`, wiping `scada_webhook_secret`, `scada_auto_intake`, and `citizen_portal_enabled`; open `POST /api/v1/auth/register-tenant` (`auth.py:67`) allows public municipal slug squatting. | Phase 1 (`Agent 1A`) |
| **F-07** | **P2** | Marketing Edge | Live `https://citywater.ca/` injects Cloudflare `beacon.min.js`, throwing a browser CSP violation against `script-src 'none'` (`marketing/Dockerfile:43`) and contradicting `/privacy` § 02 and § 04 (where Cloudflare edge proxy is also omitted from sub-processors). | Phase 6 (`Agent 6A`, `Agent 6B`) |
| **F-08** | **P2** | Demo Rate Limit | `/try-demo` hits `POST /api/v1/auth/login` (`624 ms` Argon2id in live test) under `rate_limit_login = "10 per minute"`, risking `429` lockouts when municipal staff behind a shared NAT IP open the demo simultaneously. | Phase 1 (`Agent 1A`), Phase 4 (`Agent 4B`) |
| **F-09** | **P2** | Perf / Bundle | `Dashboard.tsx:18,193` mounts `<MapPreview />` unconditionally on initial render, downloading `maplibre-*.js` (`2,441 ms` in live test) on every `/try-demo` landing; `TenantShell.tsx:85` polls the full 12-query `/api/v1/dashboard` endpoint every 60s across all routes just for 2 nav badge counts. | Phase 2 (`Agent 2B`), Phase 4 (`Agent 4A`, `Agent 4B`) |
| **F-10** | **P2** | PostGIS Perf | `GET /api/v1/field/me/context` (`field_ops.py:116-135`) runs a full-table non-indexed `Geography` spheroid distance sort without `Asset.geom.is_not(None)` or GiST KNN `<->` pre-filtering, followed by 8 lazy N+1 `AssetClass` queries per GPS poll. | Phase 2 (`Agent 2B`) |
| **F-11** | **P2** | Code Bloat | Six zero-import packages bloat installs (`@dnd-kit/sortable`, `openapi-typescript`, `apispec[validation]`, `apispec-webframeworks`, `factory-boy`, `faker`); `PlannerWorkspacePage.tsx` (`3,463` lines, `124 KB`) and `MapPage.tsx` (`3,537` lines, `128 KB`) pack all tabs/basemaps monolithically with 3x duplicated MapLibre styles. | Phase 3 (`Agent 3A`, `Agent 3B`) |
| **F-12** | **P2** | Console UX | `DemoBanner.tsx` and `DemoLoginPage.tsx` use legacy `emerald-*` chrome clashing with `STYLE_GUIDE.md` `signal` cyan (`#67e8f9`), and stack 4 to 6 full-width top/bottom bars (`DemoBanner` + `DemoGuideStrip` + `ShiftHeaderBar` + `GpsDistrictBanner` + `AppFooter`), consuming `220px+` vertical height on `1366x768` laptops and iPads. | Phase 5 (`Agent 5A`) |
| **F-13** | **P2** | Map & Nav UX | `MapPage.tsx` allows left `LayerPanel` and right detail/ORO/SCADA drawers open simultaneously on `1024px-1279px` laptops, squeezing the map canvas; `TenantShell.tsx` exposes `Planner` to `tech`/`intake` roles, references non-existent `"dispatcher"` role, and hardcodes `⌘K` on Windows/Linux. | Phase 5 (`Agent 5A`, `Agent 5B`) |
| **F-14** | **P2** | Marketing UX | `citywater.ca` header hides `Try the demo` below `640px` (`hidden sm:inline-flex` at `marketing/index.html:140`), `<details class="mobile-menu">` lacks an obvious close state when open over anchor targets, legal pages load a mismatched Google Fonts URL (`WONK` axis and `600` weight missing), and `terms.html` (`2026-05-07`) predates Phases 1A-8. | Phase 6 (`Agent 6A`, `Agent 6B`) |
| **F-15** | **P3** | Query Hygiene | `TenantShell.tsx:86` (`["dashboard"]`) and `PlanningPage.tsx:53-55` (`["service-areas"]`, `["admin", "users"]`, `["daily-assignments", date]`) omit `tenant.slug` and `user.id` from TanStack Query cache keys. | Phase 4 (`Agent 4B`) |
| **F-16** | **P3** | GIS & Realtime | `normalize_gis_text()` (`services/gis.py:34,49`) leaves `_` unescaped in SQL `LIKE` clauses; `PATCH /api/v1/gis/laterals/<id>` (`api/gis.py:110`) omits `emit_event` audit logging; Citizen Portal (`public_portal.py:218`) and SCADA auto-SR (`services/scada_bacti.py:288`) omit `sr.created` SSE fan-out and `IntegrityError` savepoint retries; Redis client lock boilerplate is duplicated in `gis.py` and `sse.py`. | Phase 2 (`Agent 2A`, `Agent 2B`) |
| **F-17** | **P3** | UI & Repo Polish | `frontend/index.html` omits `IBM Plex Sans 700` and italic `Instrument Serif`; `MapPage.tsx:3533` `/` divider lacks `aria-hidden="true"`; list tables use raw `"\u2014"` strings instead of `<Dash />`; `/api/v1/openapi.json` is unauthenticated; `marketing/public/og-image.svg` is unused/outdated; `ACCOMPLISHMENTS_2026-12-15.md` lists head `0047` instead of `0048`. | Phase 3 (`Agent 3A`), Phase 5 (`Agent 5B`) |

## 2. Multi-Agent Orchestration Protocol for agy

Execute this document sequentially from **Phase 1** through **Phase 6**. Within each phase, spawn the listed parallel subagents simultaneously and enforce strict file boundaries.

1. **Zero file overlap across concurrent subagents:** Every subagent prompt MUST embed its exact **Owned Files** list and forbid touching any other file. Never merge two phases into one parallel batch.
2. **Self-contained subagent dispatch template:** Subagents start with a blank context window. When spawning each subagent, pass:
   - Repository path: `/home/bb0rn/Documents/Projects/CityWater`
   - Required initial reads: `AGENTS.md`, `STYLE_GUIDE.md`, and the subagent's owned files
   - Global invariants from Section 3 verbatim
   - The subagent's exact **Owned Files** and **Tasks** block from this file
   - Instruction to update/add unit or API tests for its changes and report modified files plus test output
3. **Lead-agent phase gate & atomic commit:** Once both subagents in a phase complete, inspect `git status` and `git diff` to confirm zero out-of-scope edits, run that phase's **Verification Gate** commands directly, fix any integration discrepancy, and create one clean commit (`chore(phase-N): <summary>`) before launching Phase `N+1`.

| Phase | Gate Focus | Parallel Agents | Gate Requirement Before Next Phase |
| :--- | :--- | :--- | :--- |
| **Phase 1** | Security, Demo Sandbox & RBAC | `Agent 1A` + `Agent 1B` | `mt_iso_scan.py` (`0` crit/high/med) + `ruff` + full `pytest` green |
| **Phase 2** | Backend SSE, Proxy & PostGIS Perf | `Agent 2A` + `Agent 2B` | `mt_iso_scan.py` + `ruff` + full `pytest` green |
| **Phase 3** | Dependency & Monolith Debloat | `Agent 3A` + `Agent 3B` | `pytest` + `pip-audit` + `tsc` + `eslint` + `vitest` + `vite build` + `npm audit` |
| **Phase 4** | Frontend Bundle & Query Isolation | `Agent 4A` + `Agent 4B` | `tsc` + `eslint` + `prettier` + `vitest` + `vite build` (no eager `maplibre` preload) |
| **Phase 5** | Operations Console UX & UI Polish | `Agent 5A` + `Agent 5B` | `tsc` + `eslint` + `prettier` + `vitest` + `vite build` |
| **Phase 6** | `citywater.ca` Marketing & Legal | `Agent 6A` + `Agent 6B` | Full stack gate (`mt_iso_scan`, `backend`, `frontend`, `marketing` build assertions) |

## 3. Global Invariants & Banned Patterns (Include in Every Subagent Prompt)

- **Multi-tenancy (`P0`):**
  - Never bind `tenant_id` as a lambda default argument in `with_loader_criteria` (use closure capture `lambda cls: cls.tenant_id == tenant_id` only).
  - Derive tenancy strictly from `current_user.tenant_id` / `g.tenant_id`, never from client payloads or query params.
  - Every `skip_tenant_filter=True` must have an inline or immediately preceding `# justified: <reason>` comment and explicit `tenant_id` filtering.
  - Verify tenant ownership on every foreign key (`assigned_to`, `crew_id`, `contractor_id`, `asset_id`, `work_order_id`, `service_area_id`) before commit.
- **Copy & privacy rules:**
  - Zero em dashes (`U+2014`) or en dashes (`U+2013`) anywhere in marketing HTML, legal pages, UI labels, alerts, empty states, or comments/docs added by you (use `<Dash />` from `frontend/src/components/Dash.tsx` strictly for null/empty data cells).
  - Plain, direct human-written prose with zero AI rhetorical contrasts.
  - Demo geography is strictly Timmins, ON (`StatCan CSD 3556027`, `EPSG:26917`). Never reference restricted municipalities or private employer information anywhere.
- **Console visual contract (`STYLE_GUIDE.md`):**
  - Dark-only (`slate-950` page background, `slate-900` panels/inputs, solid or dashed `slate-800` hairlines).
  - Single accent `signal` (`#67e8f9`). Never use `emerald-*` for primary buttons, spinners, or top-level chrome.
  - Fonts: `IBM Plex Sans` (`font-sans`), `IBM Plex Mono` (`font-mono`), and at most one `Instrument Serif` (`font-display`) hero numeral per screen.
  - Contrast: `text-slate-400` or brighter for all readable text (`>= 4.5:1`); mark decorative `slate-600`/`slate-700` separators `aria-hidden="true"`.
  - Geometry & accessibility: `rounded` / `rounded-md` only, zero `shadow-*`, zero background gradients, `>= 44px` coarse-pointer targets, `<Modal>` for all dialogs.

## 4. Phase 1: P0/P1 Security, Demo Sandbox Lockout & RBAC Hardening

### Subagent 1A: Tenant Secret Redaction, Settings Merge & Demo Sandbox Protection

- **Owned Files:**
  - `backend/app/config.py`
  - `backend/app/schemas/tenant.py`
  - `backend/app/api/tenant.py`
  - `backend/app/api/auth.py`
  - `backend/app/api/users.py`
  - `backend/app/cli/timmins_gis.py`
  - `backend/tests/test_tenant.py`
  - `backend/tests/test_auth.py`
  - `backend/tests/test_users.py`
  - `backend/tests/test_phase8_scada_bacti_apis.py`
- **Tasks:**
  1. **Redact SCADA HMAC secret in `TenantRead` (`backend/app/schemas/tenant.py:16-25`):**
     - Add a `@field_validator("settings", mode="after")` (or `@field_serializer`) on `TenantRead` that copies `settings`, pops `"scada_webhook_secret"`, and sets `"scada_webhook_configured": bool(raw_secret)` so `/api/v1/auth/me`, `/api/v1/auth/login`, and `/api/v1/tenant` never expose the HMAC key.
     - In `TenantUpdate._validate_settings` (`schemas/tenant.py:31`), reject `"scada_webhook_secret"` and `"scada_auto_intake"` if passed (those belong exclusively to `POST /api/v1/scada/webhook-secret`).
  2. **Preserve managed keys in `PATCH /api/v1/tenant` (`backend/app/api/tenant.py:49-59`):**
     - Merge allowlisted general settings (`logo_url`, `units`, `citizen_portal_enabled`) onto `dict(tenant.settings or {})` and call `flag_modified(tenant, "settings")` so saving general tenant settings never wipes `scada_webhook_secret`, `scada_auto_intake`, `asset_class_overrides`, or `cba_rules`.
  3. **Eliminate `/try-demo` lockout & shared-IP `429` bottleneck (`config.py`, `auth.py`, `users.py`, `cli/timmins_gis.py`):**
     - Add `demo_tenant_slug: str = "demo"`, `demo_admin_email: str = "admin@demo.citywater.io"`, `rate_limit_demo_login: str = "60 per minute"`, and `allow_public_registration: bool | None = None` (resolving to `True` only when `environment in {"development", "test"}`, else `False`) in `backend/app/config.py`.
     - Add `POST /api/v1/auth/demo-session` (`@csrf.exempt`, `@limiter.limit(_demo_login_limit)`) in `backend/app/api/auth.py` that resolves `(settings.demo_tenant_slug, settings.demo_admin_email)` with explicit `# justified:` `skip_tenant_filter=True`, verifies `user.is_active and user.deleted_at is None`, clears `session`, calls `login_user(user)`, emits audit action `"demo_login"`, and returns `{"user": ..., "tenant": ...}` without paying Argon2id per click or sharing the `10/minute` `/auth/login` bucket.
     - Reject `POST /api/v1/auth/password/change` (`auth.py:248`) with `ForbiddenError("password cannot be changed in the public demo sandbox", code="demo_account_protected")` when the user's tenant slug equals `settings.demo_tenant_slug` or `user.email == settings.demo_admin_email`.
     - Reject deactivating (`is_active=False`), deleting (`DELETE /api/v1/users/<uid>`), or removing `"admin"` role from `settings.demo_admin_email` inside `backend/app/api/users.py`.
     - Update `wipe-demo-data` (`backend/app/cli/timmins_gis.py:196-300`) to explicitly preserve/restore `admin@demo.citywater.io` with `is_active=True`, `deleted_at=None`, `"admin"` role attached, and `password_hash=hash_password("DemoPassword123!")` on every nightly reset.
  4. **Gate public tenant registration (`backend/app/api/auth.py:67-76`):**
     - When effective `allow_public_registration` is `False`, reject `POST /api/v1/auth/register-tenant` with `ForbiddenError("self-serve registration is disabled during managed onboarding", code="registration_closed")` to prevent municipal slug squatting in production. Add a test overriding `allow_public_registration=False` to verify `403`.

### Subagent 1B: Crew-Aware WorkOrder Visibility, Dispatch RBAC & Tile Cache Isolation

- **Owned Files:**
  - `backend/app/services/permissions.py`
  - `backend/app/api/work_orders.py`
  - `backend/app/api/dashboard.py`
  - `backend/app/api/map_overlays.py`
  - `backend/app/api/search.py`
  - `backend/app/api/dispatch.py`
  - `backend/app/api/planner.py`
  - `backend/app/api/tiles.py`
  - `backend/tests/test_work_orders.py`
  - `backend/tests/test_dispatcher_apis.py`
  - `backend/tests/test_tiles.py`
- **Tasks:**
  1. **Unify crew-aware `tech` visibility (`permissions.py`, `work_orders.py`, `dashboard.py`, `map_overlays.py`, `search.py`):**
     - In `backend/app/services/permissions.py`, implement `user_crew_ids(user) -> set[int]` (querying `CrewMember.crew_id` for `user.id` plus validated in-tenant `user.shift_profile.get("home_crew_id")`) and `visible_work_order_clause(user)` returning `true()` for `admin`/`supervisor`/`readonly`, else `or_(WorkOrder.assigned_to == user.id, WorkOrder.crew_id.in_(crew_ids))` when `crew_ids` is non-empty (or `WorkOrder.assigned_to == user.id` otherwise).
     - Update `can_view_work_order(user, wo)` and `can_view_inspection(user, ins)` to permit access when `wo.crew_id in user_crew_ids(user)`.
     - Replace `WorkOrder.assigned_to == current_user.id` visibility filters in `work_orders.py:526`, `dashboard.py:195,275,282,294,301,420,436`, `map_overlays.py:157`, and `search.py:111,181` with `visible_work_order_clause(current_user)`.
  2. **Harden Dispatch & Planner RBAC (`dispatch.py`, `planner.py:274`):**
     - In `PATCH /api/v1/dispatch/crews/<int:crew_id>/status` (`dispatch.py:477-541`), require `crew.id in user_crew_ids(current_user)` when `not is_supervisor_or_admin(current_user)` (raising `ForbiddenError` otherwise), and require `can_view_work_order(current_user, wo)` when binding `active_work_order_id`.
     - In `GET /api/v1/dispatch/board` (`dispatch.py:78-220`), redact `active_work_order_id`, `active_work_order_number`, and `active_work_order_title` on `crews[]` and `work_order_id`/`wo_number` on `handoff_logs[]` whenever the referenced `WorkOrder` fails `can_view_work_order(current_user, wo)`.
     - Add `@require_roles("admin", "supervisor", "readonly")` to `POST /api/v1/planner/cluster-preview` (`planner.py:274`).
  3. **Isolate browser HTTP MVT cache across tenant logins (`backend/app/api/tiles.py:38-57`):**
     - Add `"Vary": "Cookie"` to both `200` and `304` responses in `_mvt_response()` and assert its presence in `backend/tests/test_tiles.py`.

### Phase 1 Verification Gate

```bash
python3 tools/audit/mt_iso_scan.py
cd backend && uv run ruff check . && uv run ruff format --check . && uv run pytest
```

## 5. Phase 2: Backend Performance, SSE Connection Hygiene & PostGIS Optimization

### Subagent 2A: SSE DB Connection Release, Gunicorn/Nginx Streaming & Live SR Fan-Out

- **Owned Files:**
  - `backend/app/api/dispatch.py`
  - `backend/app/services/sse.py`
  - `backend/app/api/public_portal.py`
  - `backend/app/services/scada_bacti.py`
  - `backend/Dockerfile`
  - `frontend/nginx.conf.template`
  - `backend/tests/test_dispatcher_unit.py`
  - `backend/tests/test_phase8_scada_bacti_unit.py`
- **Tasks:**
  1. **Release SQLAlchemy pooled socket before SSE loop (`dispatch.py:270-303`, `services/sse.py:258-292`):**
     - In `events_stream()`, read `tenant_id = current_user.tenant_id` and `tenant_slug = db.session.scalar(select(Tenant.slug).where(Tenant.id == tenant_id))`, then call `db.session.remove()` immediately before returning `Response(stream_with_context(generator), ...)` so open SSE connections hold zero Postgres connections and zero open transactions.
     - Update `stream_tenant_events()` (`services/sse.py:258-280`) to accept `tenant_slug: str | None = None` and emit `{"tenant_slug": tenant_slug}` in the `connected` payload instead of internal `tenant_id` (falling back to `{}` when omitted).
  2. **Scale Gunicorn worker threads & Nginx HTTP/1.1 streaming (`backend/Dockerfile:68`, `frontend/nginx.conf.template:113-124`):**
     - Change default `GUNICORN_THREADS` in `backend/Dockerfile` from `4` to `16` (`${GUNICORN_THREADS:-16}`).
     - Add `proxy_http_version 1.1;` and `proxy_set_header Connection "";` inside `location /api/` in `frontend/nginx.conf.template`.
  3. **Add live `sr.created` SSE fan-out & collision retries (`public_portal.py:212-245`, `services/scada_bacti.py:282-324`):**
     - Wrap `ServiceRequest` insert + `next_sr_number(tenant.id)` in a 3-attempt `IntegrityError` `db.session.begin_nested()` savepoint loop in both `submit_public_report()` and `_auto_create_sr_for_alarm()`.
     - Publish `publish_tenant_event(tenant.id, "sr.created", {"sr_number": sr.sr_number, "category": sr.category, "domain": sr.domain, "priority": sr.priority, "status": sr.status})` after commit in `public_portal.py` and after `ingest_scada_points` commit in `api/scada_bacti.py` / `services/scada_bacti.py`.

### Subagent 2B: PostGIS KNN Index Acceleration, Lightweight Nav Counts & GIS Hygiene

- **Owned Files:**
  - `backend/app/services/redis_client.py` (new)
  - `backend/app/services/gis.py`
  - `backend/app/api/gis.py`
  - `backend/app/api/field_ops.py`
  - `backend/app/api/dashboard.py`
  - `backend/tests/test_phase1a_gis_unit.py`
  - `backend/tests/test_phase5a_field_apis.py`
  - `backend/tests/test_dashboard.py`
- **Tasks:**
  1. **Replace full-table `Geography` scan & N+1 queries on GPS context (`backend/app/api/field_ops.py:115-136`):**
     - Pre-select candidate IDs using the SRID-4326 GiST index via KNN ordering: `select(Asset.id).where(Asset.status == "active", Asset.deleted_at.is_(None), Asset.geom.is_not(None)).order_by(Asset.geom.op("<->")(pt)).limit(32)`.
     - Fetch those candidate `Asset` rows with `.options(selectinload(Asset.asset_class))` and exact `ST_Distance(cast(Asset.geom, Geography), cast(pt, Geography)).label("distance_m")`, ordered by `distance_m.asc(), Asset.id.asc()`, `.limit(8)`.
  2. **Add `GET /api/v1/dashboard/nav-counts` (`backend/app/api/dashboard.py`):**
     - Return `{"wo_open": int, "sr_new": int}` using `visible_work_order_clause(current_user)` for active open work orders and `"new"` service requests in two fast indexed `COUNT` queries.
  3. **Fix GIS `_` wildcard, lateral audit trail & shared Redis helper (`services/gis.py`, `api/gis.py`, `services/redis_client.py`):**
     - Change `_NON_WORD_RE` / `normalize_gis_text()` (`services/gis.py:34,49`) so `_` is normalized to whitespace (`re.compile(r"[^\w\s-]|_")`) and can never act as an unescaped SQL `LIKE` wildcard.
     - Emit `emit_event(action="gis.lateral_updated", entity_type="GisServiceLateral", entity_id=str(lateral.id), tenant_id=current_user.tenant_id, before=before, after=after)` inside `PATCH /api/v1/gis/laterals/<int:lateral_id>` (`api/gis.py:110-130`) before `db.session.commit()`.
     - Extract shared thread-safe `get_redis_client(*, decode_responses: bool)` into `backend/app/services/redis_client.py` and use it from `services/gis.py`.

### Phase 2 Verification Gate

```bash
python3 tools/audit/mt_iso_scan.py
cd backend && uv run ruff check . && uv run ruff format --check . && uv run pytest
```

## 6. Phase 3: Codebase Debloat & Monolith Modularization

### Subagent 3A: Dead Dependency Purge, OpenAPI Gate & Repository Cleanup

- **Owned Files:**
  - `frontend/package.json`
  - `frontend/package-lock.json`
  - `backend/pyproject.toml`
  - `backend/uv.lock`
  - `backend/app/api/openapi.py`
  - `backend/tests/test_openapi.py`
  - `Makefile`
  - `marketing/public/og-image.svg` (delete)
  - `docs/ACCOMPLISHMENTS_2026-12-15.md`
- **Tasks:**
  1. **Remove zero-import frontend packages (`frontend/package.json`):**
     - Delete `@dnd-kit/sortable` from `dependencies` and `openapi-typescript` from `devDependencies` (plus their two `_dependencyJustifications` entries), keeping `@dnd-kit/core` for `KanbanBoard.tsx`. Run `npm install --package-lock-only` in `frontend/` to prune `package-lock.json`.
  2. **Remove zero-import backend packages (`backend/pyproject.toml`):**
     - Delete `apispec[validation]>=6.6` and `apispec-webframeworks>=1` from `dependencies`, delete `factory-boy>=3.3` and `faker>=24` from `[dependency-groups].dev`, and remove `"ignore::DeprecationWarning:passlib.*"` from `[tool.pytest.ini_options]`. Run `uv lock` in `backend/` to prune `uv.lock`.
  3. **Require auth on `/api/v1/openapi.json` (`backend/app/api/openapi.py`):**
     - Decorate `openapi_spec()` with `@login_required` and set `info.version` to `"1.0.0"` unless `is_supervisor_or_admin(current_user)` so unauthenticated clients cannot fingerprint commit SHAs; update `backend/tests/test_openapi.py` and `services/sse.py` import of `services/redis_client.py` if clean.
  4. **Delete stale assets & align `Makefile` / release docs:**
     - Delete unused `marketing/public/og-image.svg` (`og-image.png` is the canonical 1200x630 card).
     - Update `docs/ACCOMPLISHMENTS_2026-12-15.md` to record `0048_mvt_zoom_simplify` as current Alembic head.
     - Add `seed-timmins` to `Makefile` (`wipe-demo-data --tenant demo --yes && seed-timmins-network --tenant demo --seed 42 && simulate-timmins-year --tenant demo --seed 42 --months 12 --scale 1.0`), retaining `seed_demo.py` and `simulate_year.py` for existing test imports.

### Subagent 3B: Frontend Monolith Decomposition (`PlannerWorkspacePage` & Map Basemaps)

- **Owned Files:**
  - `frontend/src/features/planner/PlannerWorkspacePage.tsx`
  - `frontend/src/features/planner/plannerShared.tsx` (new)
  - `frontend/src/features/planner/tabs/ComplianceTab.tsx` (new)
  - `frontend/src/features/planner/tabs/PmRulesTab.tsx` (new)
  - `frontend/src/features/planner/tabs/RouteClusterTab.tsx` (new)
  - `frontend/src/features/planner/tabs/DefectBacklogTab.tsx` (new)
  - `frontend/src/features/planner/tabs/WorkloadForecastTab.tsx` (new)
  - `frontend/src/features/planner/tabs/InspectionProgramsTab.tsx` (new)
  - `frontend/src/features/map/basemapStyles.ts` (new)
  - `frontend/src/features/map/MapPage.tsx`
  - `frontend/src/features/dispatch/DispatchMap.tsx`
  - `frontend/src/features/dashboard/MapPreview.tsx`
- **Tasks:**
  1. **Split `PlannerWorkspacePage.tsx` (`3,463` lines -> slim shell + 6 lazy tab modules):**
     - Move shared constants, formatters, and helper components into `plannerShared.tsx`, extract each of the 6 tabs into `frontend/src/features/planner/tabs/*.tsx`, and load inactive tabs via `React.lazy` + `<Suspense>` inside `PlannerWorkspacePage.tsx` (`< 250` lines). Keep all existing ARIA attributes, button labels, and query keys intact so Vitest suites pass without modification.
  2. **Deduplicate MapLibre basemap styles & modularize `MapPage.tsx` (`3,537` lines):**
     - Extract the 3x duplicated dark/OSM raster MapLibre `StyleSpecification` objects from `MapPage.tsx`, `DispatchMap.tsx`, and `MapPreview.tsx` into `frontend/src/features/map/basemapStyles.ts`.
     - Extract self-contained stateless HUD helpers and GeoJSON builders from `MapPage.tsx` into `frontend/src/features/map/` sibling modules so `MapPage.tsx` drops under `2,400` lines with zero behavioral changes.

### Phase 3 Verification Gate

```bash
cd backend && uv run ruff check . && uv run pytest && uv export --no-hashes --no-dev | uv tool run pip-audit -r /dev/stdin
cd frontend && npx tsc --noEmit && npm run lint && npm run format:check && npx vitest run && npm run build && npm audit --omit=dev
```

## 7. Phase 4: Frontend Bundle & Query Cache Optimization

### Subagent 4A: Deferred Dashboard MapLibre Load, Tenant Tile URLs & Vite Chunks

- **Owned Files:**
  - `frontend/src/features/dashboard/Dashboard.tsx`
  - `frontend/src/features/map/mapStyles.ts`
  - `frontend/vite.config.ts`
- **Tasks:**
  1. **Defer `MapPreview` (`maplibre` 2.44s chunk) until idle (`frontend/src/features/dashboard/Dashboard.tsx:18,193`):**
     - Gate `<MapPreview slug={slug} tab={tab} />` behind a `mapReady` state that activates via `requestIdleCallback` (with a `250ms` `setTimeout` fallback) only after `dash.data` has painted, or immediately on user click (`"Load live map"` button when `navigator.connection?.saveData` is `true`). Keep Vitest compatibility by resolving cleanly in `jsdom` where `requestIdleCallback` falls back to `setTimeout`.
  2. **Add tenant-scoped MVT tile URL builder (`frontend/src/features/map/mapStyles.ts`):**
     - Export `buildTenantTileUrl(path: string, tenantSlug: string): string` appending `?t=${encodeURIComponent(tenantSlug)}` to `/api/v1/tiles/...` vector tile templates so browser cache entries cannot collide across tenants.
  3. **Stabilize Vite vendor chunking (`frontend/vite.config.ts:59-77`):**
     - Group `react-router`, `react-router-dom`, and `@tanstack/react-query` into a `vendor-app` chunk separate from `vendor-react` and lazy `maplibre`.

### Subagent 4B: Scoped TanStack Query Keys, Lightweight Nav Polling & Passwordless Demo Login

- **Owned Files:**
  - `frontend/src/components/TenantShell.tsx`
  - `frontend/src/features/dashboard/api.ts`
  - `frontend/src/features/planning/PlanningPage.tsx`
  - `frontend/src/features/auth/api.ts`
  - `frontend/src/features/auth/DemoLoginPage.tsx`
- **Tasks:**
  1. **Scope TanStack Query keys by `(tenant.slug, user.id)`:**
     - Update unscoped keys in `TenantShell.tsx` (`["nav-counts", tenant.slug, user.id]`) and `PlanningPage.tsx` (`["service-areas", tenant.slug]`, `["admin", "users", tenant.slug]`, `["daily-assignments", tenant.slug, date]`), updating matching `invalidateQueries` calls. Also update `Dashboard.tsx` query key if coordinated or seed `nav-counts` from `queryClient.getQueryData(["dashboard"])`.
  2. **Poll `/api/v1/dashboard/nav-counts` in `TenantShell.tsx`:**
     - Add `getDashboardNavCounts()` in `frontend/src/features/dashboard/api.ts` and switch `TenantShell.tsx`'s 60-second background poll from `getDashboard` to `getDashboardNavCounts`.
  3. **Switch `DemoLoginPage.tsx` to `POST /api/v1/auth/demo-session`:**
     - Add `loginDemoSession(signal?: AbortSignal)` in `frontend/src/features/auth/api.ts` and call it in `DemoLoginPage.tsx`, removing `DEMO_LOGIN` and `DemoPassword123!` from the frontend bundle.

### Phase 4 Verification Gate

```bash
cd frontend && npx tsc --noEmit && npm run lint && npm run format:check && npx vitest run && npm run build
```

## 8. Phase 5: Operations Console UX & UI Fixes (`app.citywater.ca`)

### Subagent 5A: Single Signal-Cyan DemoBar, Vertical Chrome Reclamation & Sidebar Polish

- **Owned Files:**
  - `frontend/src/components/DemoBanner.tsx` (delete after merging into `DemoGuideStrip.tsx`)
  - `frontend/src/components/DemoGuideStrip.tsx`
  - `frontend/src/components/DemoGuideStrip.test.tsx`
  - `frontend/src/components/TenantShell.tsx`
  - `frontend/src/components/TenantShell.test.tsx`
  - `frontend/src/features/auth/DemoLoginPage.tsx`
- **Tasks:**
  1. **Eliminate `emerald-*` brand drift & merge stacked demo banners (`DemoBanner.tsx`, `DemoGuideStrip.tsx`, `DemoLoginPage.tsx`):**
     - Replace `border-t-emerald-400` and `emerald-500` buttons in `DemoLoginPage.tsx` with `border-t-signal` and `<Button variant="primary">` / `<Button variant="secondary">`.
     - Merge `DemoBanner` into `DemoGuideStrip.tsx` (`slate-900/95`, `border-slate-800`, `signal` cyan accent, zero `emerald-*` classes): display `DEMO · Resets nightly`, the 3 `Quick Tour` buttons, `← citywater.ca`, and `Dismiss`, then delete `DemoBanner.tsx` and remove `<DemoBanner />` from `TenantShell.tsx`. When dismissed, show a compact `DEMO · Tour` pill in the `TenantShell` sidebar/mobile header so visitors can reopen the tour or return to `citywater.ca` without a permanent top banner.
  2. **Reclaim `120px+` vertical workspace on `1366x768` laptops & iPads (`TenantShell.tsx`):**
     - Render `<ShiftHeaderBar />` and `<GpsDistrictBanner />` only on operational field routes (`index`, `/dispatch`, `/map`, `/work-orders*`, `/service-requests*`, `/inspections*`, `/assets*`), omitting them on back-office planning/admin routes (`/planner`, `/operators`, `/planning`, `/schedules`, `/reports*`, `/profile`, `/admin*`).
     - Hide `<AppFooter />` on full-viewport map workspaces (`/map`, `/dispatch`) and whenever `fieldMode` is active so the bottom thumb-zone dock sits flush without footer clutter.
  3. **Sidebar role gating & OS shortcut badge (`TenantShell.tsx`):**
     - Gate `Planner` (`TenantShell.tsx:297`) behind `canPlan || isReadonly`, remove the non-existent `"dispatcher"` role check (`:201`), and display `⌘K` on Apple platforms vs `Ctrl K` on Windows/Linux (`:277`).

### Subagent 5B: 2-Pane Laptop Map Ergonomics, Font Weight Sync & Micro-Accessibility

- **Owned Files:**
  - `frontend/index.html`
  - `frontend/src/features/map/MapPage.tsx`
  - `frontend/src/components/AddressLookup.tsx`
  - `frontend/src/features/work-orders/WorkOrderListPage.tsx`
  - `frontend/src/features/service-requests/ServiceRequestListPage.tsx`
- **Tasks:**
  1. **Align Google Fonts weights with `STYLE_GUIDE.md` (`frontend/index.html:18`):**
     - Load `IBM+Plex+Sans:wght@400;500;600;700` and `Instrument+Serif:ital@0;1` so `font-bold` (`700`) uses true glyphs instead of browser faux-bold synthesis.
  2. **Wire tenant tile URLs & fix micro-accessibility (`MapPage.tsx`, `AddressLookup.tsx`, list pages):**
     - Pass `buildTenantTileUrl(..., slug)` into `MapPage.tsx`'s `assets`, `streets`, and `services` vector tile sources.
     - Add `aria-hidden="true"` to the `/` breadcrumb separator in `MapPage.tsx`, change `AddressLookup.tsx:189` unselected arrow from `text-slate-500` to `text-slate-400`, and replace bare `"\u2014"` empty-cell strings in `WorkOrderListPage.tsx` and `ServiceRequestListPage.tsx` with `<Dash />`.
  3. **Auto-collapse left `LayerPanel` on `1024px-1279px` laptops when right drawer opens (`MapPage.tsx`):**
     - Below `1280px` viewport width, opening `AssetSidePanel`, `HouseServicePanel`, `OroImpactCard`, `SewerTracePanel`, or `ScadaContextPanel` automatically closes the left `LayerPanel` so two panels never crush the central map canvas.

### Phase 5 Verification Gate

```bash
cd frontend && npx tsc --noEmit && npm run lint && npm run format:check && npx vitest run && npm run build
```

## 9. Phase 6: `citywater.ca` Marketing UX, Legal Sync & Cloudflare Edge Hardening

### Subagent 6A: Mobile Sticky CTA, Font Cache Parity, Nginx Redirects & Build Assertions

- **Owned Files:**
  - `marketing/index.html`
  - `marketing/404.html`
  - `marketing/src/input.css`
  - `marketing/build.mjs`
  - `marketing/Dockerfile`
  - `marketing/nginx.conf.template`
- **Tasks:**
  1. **Keep sticky header Demo CTA visible below `640px` & clarify `<details>` close state (`index.html`, `404.html`, `src/input.css`):**
     - Replace `hidden shrink-0 sm:inline-flex` on the header `Try the demo` button with an always-visible `inline-flex min-h-[44px] shrink-0` button rendering `Demo` below `sm` and `Try the demo` at `sm+`.
     - Add `.mobile-menu[open] > summary` active styling in `marketing/src/input.css` (blueprint border, tinted paper background, and close glyph via CSS) so mobile visitors clearly see how to dismiss the zero-JS menu after jumping to an anchor.
  2. **Unify Google Fonts `<link>` & enforce build-time quality gates (`404.html`, `marketing/build.mjs`):**
     - Copy the exact Google Fonts `<link>` from `marketing/index.html` into `marketing/404.html`.
     - Extend `marketing/build.mjs` to fail the build if any of `index.html`, `privacy.html`, `terms.html`, or `404.html` contains Unicode `U+2014`/`U+2013` or HTML dash entities, contains `email-protection` / `[email protected]`, contains restricted municipality names, or differs in its Google Fonts stylesheet `href`.
  3. **Nginx header parity & canonical `.html` redirects (`marketing/Dockerfile`, `marketing/nginx.conf.template`):**
     - Add `add_header Cross-Origin-Resource-Policy "same-origin" always;` and `upgrade-insecure-requests;` (inside `Content-Security-Policy`) to `/etc/nginx/snippets/security-headers.conf` in `marketing/Dockerfile`.
     - Add `location = /index.html`, `location = /privacy.html`, and `location = /terms.html` `301` redirects to `/`, `/privacy`, and `/terms` in `marketing/nginx.conf.template` (including `/etc/nginx/snippets/security-headers.conf` in each block).

### Subagent 6B: Privacy Sub-Processor Accuracy, Terms Refresh & Cloudflare Edge Runbook

- **Owned Files:**
  - `marketing/privacy.html`
  - `marketing/terms.html`
  - `docs/DEPLOY.md`
  - `infra/RAILWAY_CRON.md`
- **Tasks:**
  1. **Sync Google Fonts `<link>` & responsive header CTA (`privacy.html`, `terms.html`):**
     - Apply the exact Google Fonts `<link>` and always-visible sticky header Demo CTA from `marketing/index.html` to both `privacy.html` and `terms.html` so `marketing/build.mjs` passes.
  2. **Add Cloudflare edge proxy disclosure (`marketing/privacy.html`):**
     - Update `Last updated` to `2026-12-15` and add **Cloudflare** (`DNS, TLS termination, and edge DDoS/CDN proxy for citywater.ca` / `Global CDN`) to § 04 Sub-processors while keeping § 02 / § 09 accurate (zero third-party analytics or behavioural profiling cookies).
  3. **Refresh `marketing/terms.html` (`2026-05-07` -> `2026-12-15`):**
     - Update `Last updated` to `2026-12-15` and expand § 01 to cover GIS street/address and service-lateral tie-note records, auto-populated incident/locate/contractor report packets, shift/CBA timesheet exports, and one-way read-only SCADA/AMI telemetry ingestion alongside § 09's licensed operator/ORO validation clause.
  4. **Document mandatory Cloudflare Dashboard toggles (`docs/DEPLOY.md`, `infra/RAILWAY_CRON.md`):**
     - Add a **Cloudflare Edge Configuration (`citywater.ca`)** checklist instructing the operator to disable **Analytics & Logs -> Web Analytics** automatic JS injection (`static.cloudflareinsights.com/beacon.min.js`), keep **Scrape Shield -> Email Address Obfuscation** `OFF`, and keep **Speed -> Rocket Loader** `OFF` so `script-src 'none'` never logs browser CSP errors.

### Phase 6 & Final Release Verification Gate

```bash
python3 tools/audit/mt_iso_scan.py
cd backend && uv run ruff check . && uv run ruff format --check . && uv run pytest
cd backend && uv export --no-hashes --no-dev | uv tool run pip-audit -r /dev/stdin
cd frontend && npx tsc --noEmit && npm run lint && npm run format:check && npx vitest run && npm run build
cd frontend && npm audit --omit=dev
cd marketing && npm run build
```