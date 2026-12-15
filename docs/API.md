# CityWater API

High-level catalog of CityWater HTTP endpoints and conventions.

> **OpenAPI status:** `GET /api/v1/openapi.json` emits a minimal OpenAPI 3.1 document containing `components.schemas` for core Auth, Tenant, User, and Asset Pydantic models (used by `openapi-typescript`), with `"paths": {}`. Full path-level OpenAPI generation is deferred; this document and the Flask blueprints under `backend/app/api/` are the authoritative endpoint reference.

## Conventions

- **Base path:** `/api/v1`
- **Auth:** session cookie set by `POST /api/v1/auth/login`. CSRF token in the `XSRF-TOKEN` cookie; clients send it back as `X-CSRFToken` on mutating requests. `credentials: include` on every fetch.
- **Tenant scope:** derived from the session, never accepted from the client. URLs use human-readable identifiers (`asset_uid`, `wo_number`, `sr_number`, `inspection_number`, `user_uid`, `area.code`) rather than internal integer IDs.
- **Pagination:** list endpoints take `?page=` (1-indexed) and `?page_size=` (default 50, capped at 200). Responses include `total`, `page`, `page_size`, `items`.
- **Errors:** `{ "error": { "code": "<symbolic>", "message": "<human>" } }` with appropriate HTTP status. Never echoes back internal exception text.
- **Soft delete:** `DELETE` on a tenant entity sets `deleted_at`; the row is excluded from subsequent reads.
- **Rate limits:** `/auth/login`, `/auth/register-tenant`, `/auth/password/change`, `/invitations/accept`. Limits are configurable via `RATE_LIMIT_*` env.

## Resource map

| Area | Blueprint | Notable endpoints |
|---|---|---|
| Auth | `/auth` | `POST /login`, `POST /logout`, `GET /me`, `POST /register-tenant`, `POST /password/change` |
| Tenant | `/tenant` | `GET` current tenant profile & settings, `PATCH` tenant settings (admin) |
| Health | `/healthz`, `/healthz/deep` | Liveness probe + deep readiness (Postgres, PostGIS, Redis) |
| Dashboard | `/dashboard` | `GET` visibility-scoped operational KPIs, status breakdowns, and overdue counts |
| Global Search | `/search` | `GET` visibility-scoped cross-entity search across Assets, Work Orders, Service Requests, and Inspections (`?q=`, `?limit=`, `?types=`) |
| Assets | `/assets`, `/asset-classes` | CRUD on assets, bulk GIS import (`POST /assets/import` supporting `.csv`, `.geojson`, `.zip` ESRI Shapefile, `.gpkg` GeoPackage with optional `default_class_code`/`layer`), network connectivity (`GET/POST/DELETE /<uid>/connections`), main-break valve isolation trace (`GET /<uid>/isolation`), per-tenant copy-on-customize asset classes (`GET`, `PATCH /<code>`, `DELETE /<code>/override`) |
| Work Orders | `/work-orders` | CRUD, `POST /bulk` batch updates/transitions, transitions (with 811/One Call locate clearance gating & audited emergency override), `PATCH /<wo_number>/locate`, asset attachments/route stops, tasks, time logs, materials, file attachments (`POST /<wo_number>/attachments`, `GET /<wo_number>/attachments/<id>/download`, `DELETE /<wo_number>/attachments/<id>`), kanban view |
| WO Templates | `/wo-templates` | `GET`, `GET /<id>`, `POST`, `PATCH /<id>`, `DELETE /<id>` reusable work-order blueprints (used by schedules and quick-create) |
| Inspections | `/inspections` | CRUD, status transitions, per-kind structured payload (hydrant flow, valve exercise, manhole, catch basin, lift station, CCTV/PACP), CSV export, PACP XML import & export (`GET /<n>/pacp.xml`) |
| PACP Codes | `/pacp-codes` | `GET` NASSCO PACP defect code reference catalog |
| Service Requests | `/service-requests` | CRUD, dispatch as WO, intake form, duplicate detection |
| Public Citizen Portal | `/public/<slug>` | Unauthenticated rate-limited resident portal: `GET /info`, `POST /requests` (CSRF-exempt + honeypot), `GET /requests/<sr_number>` (non-PII status lookup) |
| Resolved | `/work-orders/<wo_number>/resolved`, `/service-requests/<sr_number>/resolved`, `/inspections/<inspection_number>/resolved` | Visibility-checked resolved task-definition schemas & computed entity views |
| Service Areas | `/service-areas` | CRUD on maintenance districts + water/sewer/storm system polygons; `/containing` spatial lookup |
| Schedules | `/schedules` | RRULE-driven recurring task scheduler |
| Crews | `/crews` | `GET` (`?include_inactive=true`), `POST`, `PATCH /<id>`, `PUT/POST /<id>/members`, `DELETE /<id>/members/<user_id>` operational crews and member rosters |
| Daily Assignments | `/daily-assignments` | `GET`, `POST`, `DELETE /<assignment_id>` daily crew/operator dispatch board |
| Operators | `/operators` | `GET /load` per-operator active workload metrics |
| Comments | `/comments` | Polymorphic comments on WO/SR/Inspection |
| Links | `/links` | Polymorphic entity-to-entity links |
| History | `/history` | Per-entity audit timeline |
| Users + Roles | `/users` | Tenant user management, profile fields, role assignment |
| Invitations | `/invitations` | Admin-initiated invitations + public accept |
| Reports | `/reports` | Catalog (`GET /reports`) + per-report endpoints (`break-history`, `wo-summary`, `inspection-summary`, `age-distribution`, `condition-criticality-matrix`, `pacp-rehab`) — JSON, CSV, and branded PDF export |
| Tiles | `/tile-layers`, `/tiles/assets/{z}/{x}/{y}.pbf` | Authenticated vector-tile layer catalog (`GET /tile-layers`) and PostGIS MVT tiles |
| Map overlays | `/map/overlays` | GeoJSON overlays for open WOs (visibility-scoped), active SRs, service areas, and NFPA 291 color-coded hydrant flow ratings |
| Task definitions | `/task-definitions` | Tenant-customisable task catalog |
| Admin Audit Log | `/admin/audit-log` | `GET` paginated tenant audit log (`?entity_type=`, `?action=`, `?user_uid=`, `?since=`, `?until=`, `?q=`) + `POST /cleanup` retention purge (admin-only, minimum 30-day window) |
| OpenAPI | `/openapi.json` | Minimal OpenAPI 3.1 schema registry (`components.schemas` only; `paths: {}`) |

## Response envelope examples

**List:**
```json
{
  "items": [...],
  "total": 1234,
  "page": 1,
  "page_size": 50
}
```

**Error:**
```json
{ "error": { "code": "not_found", "message": "asset HYD-99999 not found" } }
```

**Auth:**
```json
{
  "user": { "user_uid": "...", "email": "...", "full_name": "...", "roles": [{"code":"admin","name":"Administrator"}] },
  "tenant": { "id": 1, "slug": "acme", "name": "Acme Water", "settings": {} }
}
```
