# AGENTS.md

Engineering conventions, security invariants, and architectural rules for **CityWater** — a multi-tenant municipal asset management platform for water distribution, wastewater collection, and storm drainage.

Read this file alongside `docs/SPEC.md`, `docs/DATA_MODEL.md`, `docs/API.md`, and `STYLE_GUIDE.md` before making changes.

---

## 1. Tech Stack

- **Backend:** Python 3.12, Flask 3.x, SQLAlchemy 2.x (typed `Mapped[...]`), Alembic, Pydantic v2, `pydantic-settings`.
- **Database:** PostgreSQL 16 + PostGIS 3.4. Never use SQLite. Spatial operations are first-class PostGIS (`ST_*`).
- **Auth:** Flask-Login + Argon2id (`argon2-cffi`). Session cookies (`Secure` outside dev/test, `HttpOnly`, `SameSite=Lax`) + Flask-WTF CSRF (`XSRF-TOKEN` / `X-CSRFToken`) + `flask-limiter`.
- **Frontend:** React 18, TypeScript (`strict: true`), Vite, Tailwind CSS, MapLibre GL JS, TanStack Query, React Router v7, PWA (`vite-plugin-pwa`).
- **Files:** S3-compatible object storage via `boto3` (MinIO locally, Backblaze B2 / Cloudflare R2 in production).
- **Testing & Linting:** `pytest` + `ruff` (backend); `vitest` + React Testing Library + `tsc` + `eslint` (frontend).

---

## 2. Hard Security & Multi-Tenancy Invariants

Cross-tenant data leaks and auth bypasses are **P0 blockers**. Never violate these rules:

1. **Tenant isolation via closure-captured `with_loader_criteria`:**
   - Every domain table has `tenant_id BIGINT NOT NULL REFERENCES tenant(id)` and inherits `TenantScopedMixin`.
   - `app/services/tenancy.py` applies `with_loader_criteria(TenantScopedMixin, lambda cls: cls.tenant_id == tenant_id, include_aliases=True)`. **Never** bind `tenant_id` as a lambda default argument (`_tid=tenant_id`), which breaks SQLAlchemy 2 statement cache keys and poisons queries across tenants.
   - Never trust client-supplied `tenant_id`. Always derive tenancy from the authenticated session (`current_user.tenant_id` / `g.tenant_id`).
   - Every `skip_tenant_filter=True` bypass MUST have a `# justified: ...` comment immediately above or inline explaining why cross-tenant access is safe and how scope is enforced.
   - HTTP API routes must **never** call cross-tenant batch operations (e.g. `schedules.tick()` must scope to `current_user.tenant_id` when invoked via HTTP).
   - Always verify tenant ownership on foreign-key references (`assigned_to`, `crew_id`, `lead_user_id`, `parent_id`, `template_id`, `performed_by`) before persisting.
2. **Defense-in-depth RBAC & per-user visibility:**
   - Every mutating endpoint requires explicit `@require_roles(...)` — never rely on `@login_required` alone (protects against `readonly` writes/deletes).
   - Companion endpoints (`/resolved`, `/history`, `/comments`, `/links`, `/map/overlays`, `/dashboard`) must enforce the same per-user visibility checks as primary WorkOrder/Inspection routes.
   - Enforce state-machine locks server-side (no creating WOs directly in terminal states; no mutating `completed`/`cancelled` WOs or `approved` inspections without admin reopen).
3. **Safe rendering, imports, and uploads:**
   - Never pass unescaped user/tenant strings to ReportLab `Paragraph()` (always `xml.sax.saxutils.escape()`; keep `rl_config.trustedSchemes = []` and `trustedHosts = []`).
   - Neutralize CSV formula prefixes (`=`, `+`, `-`, `@`, `\t`, `\r`) in all CSV exports, and allowlist-validate filenames/headers (`Content-Disposition`).
   - Fail closed on file upload magic-byte verification and Pillow EXIF stripping; reject unsanitized SVG uploads; enforce `Image.MAX_IMAGE_PIXELS` and row/size caps on imports.
   - Use `defusedxml` (catching `DefusedXmlException`) for XML imports.
   - Cap length, token count, and recursion depth in both Python (`services/expr.py`) and TypeScript (`lib/expr.ts`) expression evaluators; block prototype properties (`__proto__`, `constructor`, `prototype`) and require `Object.hasOwn` in JS.
4. **Session, proxy, and client-storage hygiene:**
   - Clear `session` before `login_user()` to prevent session fixation; enforce `len(SECRET_KEY) >= 32` and `SESSION_COOKIE_SECURE` outside `development`/`test`.
   - Use `ProxyFix`-resolved `request.remote_addr` for audit logs and rate limiting — never trust raw leftmost `X-Forwarded-For`. Preserve `X-Forwarded-Proto` in Nginx proxies.
   - **Never** cache authenticated tenant `/api/v1/*` responses in unscoped Service Worker `CacheStorage` or unscoped IndexedDB. Scope offline storage by `(tenantSlug, userId)`, never queue `/api/v1/auth/*` or `/api/v1/invitations/*` payloads (no plaintext passwords in IndexedDB), and clear client caches on logout/login.
   - Serve strict `Content-Security-Policy` and security headers on all HTML/static Nginx locations (avoid Nginx `add_header` inheritance drops).
5. **Auth & passwords:** Argon2id only. Never plaintext, MD5, SHA-1, or bcrypt.
6. **Public identifiers:** Prefer human-readable codes (`asset_uid`, `wo_number`, `sr_number`, `inspection_number`, `user_uid`, `area.code`) in URLs over internal database primary keys.

---

## 3. Coding Conventions

### Backend (Python)
- `from __future__ import annotations` at the top of every module.
- Type hints everywhere; SQLAlchemy 2.0 `Mapped[...]` declarative style only.
- Keep Pydantic schemas in `app/schemas/`, SQLAlchemy models in `app/models/`, blueprints in `app/api/`, and business logic in `app/services/`.
- All configuration via `pydantic-settings` in `app/config.py` (no direct `os.environ` reads).
- Raise typed errors from `app/errors.py`. No `print()`, no bare `except:`, no unexplained `# type: ignore`.
- Wrap per-item retry/batch loops in `db.session.begin_nested()` savepoints — never call bare `db.session.rollback()` mid-batch.
- Keep PostGIS predicates index-friendly (`a.geom && ST_Transform(ST_TileEnvelope(...), 4326)`, GIST indexes on every geometry column, JSONB `.contains(...)` for `jsonb_path_ops` GIN indexes).
- Avoid model-level `lazy="selectin"` on heavy child collections; use explicit `selectinload(...)` on detail endpoints.

### Frontend (TypeScript / React)
- `strict: true`; no `any` without an explicit comment. Named exports, function components.
- Follow `STYLE_GUIDE.md` (dark-only operations console, signal cyan `#67e8f9`, slate scale, no drop shadows, shared `<Button>`, `<StatusPill>`, `<Alert>`, `<Panel>`, `<Modal>`, `<PaginationBar>`).
- **WCAG 2.1 AA baseline:**
  - Use `<Modal>` for all dialogs/drawers (`role="dialog"`, `aria-modal`, focus trap, Escape, focus restoration).
  - Minimum 4.5:1 text contrast (`text-slate-400` or brighter on `slate-900`/`slate-950` — avoid `slate-500`/`slate-600` for readable text).
  - Global `focus-visible` rings and `@media (prefers-reduced-motion: reduce)` support.
  - No bare single-key destructive hotkeys (require modifiers + confirmation).
  - Explicit `<label htmlFor>` / `aria-label` on all form controls; `aria-invalid`/`aria-describedby` on errors; `inert` on off-screen panels; `orientation: "any"` in PWA manifest.
- Always wrap route params with `encodeURIComponent(...)`, handle non-JSON HTTP error bodies cleanly, and keep heavy modules (`maplibre-gl`, feature routes) code-split.

### Database & Migrations
- Every table uses `id BIGSERIAL PRIMARY KEY`, `created_at TIMESTAMPTZ`, `updated_at TIMESTAMPTZ` (except append-only `audit_log` which uses `occurred_at`).
- Explicit names on all FKs and indexes. Soft delete via `deleted_at TIMESTAMPTZ NULL`.
- Never edit an already-applied migration. Two-phase rollout for destructive column drops.

### Infrastructure & Dependencies
- Run containers as non-root users; pin base images and package lockfiles (`uv.lock`, `package-lock.json`).
- Bind local dev services in `infra/docker-compose.yml` to `127.0.0.1` only.
- Run dependency audits against actual locked project dependencies (`uv export --no-hashes --no-dev | uv tool run pip-audit -r /dev/stdin` and `npm audit --omit=dev`).
- Never commit `.env`, private keys, or un-ticketed `TODO`s (`# TODO(#123): ...`).

---

## 4. Verification Checklist Before Completing Changes

- Backend: `cd backend && uv run ruff check . && uv run ruff format --check . && uv run pytest`
- Tenant scan: `python3 tools/audit/mt_iso_scan.py`
- Frontend: `cd frontend && npx tsc --noEmit && npm run lint && npm run format:check && npx vitest run && npm run build`
- Security deps: `npm audit --omit=dev` and `uv export --no-hashes --no-dev | uv tool run pip-audit -r /dev/stdin`
