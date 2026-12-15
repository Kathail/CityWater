# CityWater API

High-level catalog of CityWater HTTP endpoints and conventions.

> **OpenAPI status:** `GET /api/v1/openapi.json` emits a minimal OpenAPI 3.1 document containing `components.schemas` for core Auth, Tenant, User, and Asset Pydantic models (used by `openapi-typescript`), with `"paths": {}`. Full path-level OpenAPI generation is deferred; this document and the Flask blueprints under `backend/app/api/` are the authoritative endpoint reference.

## Conventions

- **Base path:** `/api/v1`
- **Auth:** session cookie set by `POST /api/v1/auth/login`. CSRF token in the `XSRF-TOKEN` cookie; clients send it back as `X-CSRFToken` on mutating requests. `credentials: include` on every fetch.
- **Tenant scope:** derived from the session, never accepted from the client. URLs use human-readable identifiers (`asset_uid`, `wo_number`, `sr_number`, `inspection_number`, `report_number`, `user_uid`, `area.code`) rather than internal integer IDs where public codes exist.
- **Pagination:** list endpoints take `?page=` (1-indexed) and `?page_size=` (default 50, capped at 200). Responses include `total`, `page`, `page_size`, `items`.
- **Errors:** `{ "error": { "code": "<symbolic>", "message": "<human>" } }` with appropriate HTTP status. Never echoes back internal exception text.
- **Soft delete:** `DELETE` on a tenant entity sets `deleted_at`; the row is excluded from subsequent reads.
- **Rate limits:** `/auth/login`, `/auth/register-tenant`, `/auth/password/change`, `/invitations/accept`, and `/public/<slug>/*`. Limits are configurable via `RATE_LIMIT_*` env.

## Resource map

| Area | Blueprint | Notable endpoints |
|---|---|---|
| Auth | `/auth` | `POST /login`, `POST /logout`, `GET /me`, `POST /register-tenant`, `POST /password/change` |
| Tenant & CBA | `/tenant` | `GET` / `PATCH` tenant profile & settings (admin); `GET` / `PATCH /cba-rules` per-tenant Collective Bargaining Agreement shift rules |
| Health | `/healthz`, `/healthz/deep` | Liveness probe + deep readiness (Postgres, PostGIS, Redis) |
| Dashboard | `/dashboard` | `GET` visibility-scoped operational KPIs, status breakdowns, and overdue counts |
| Global Search | `/search` | `GET` visibility-scoped cross-entity search across Assets, Work Orders, Service Requests, Inspections, and GIS addresses/streets (`?q=`, `?limit=`, `?types=`) |
| Assets & Network | `/assets`, `/asset-classes` | CRUD on assets (with `tie_notes` and `out_of_service` status), bulk GIS import (`POST /assets/import` for `.csv`, `.geojson`, `.zip` Shapefile, `.gpkg` GeoPackage), network connectivity (`/<uid>/connections`), ORO valve isolation (`/<uid>/isolation`, `/<uid>/isolation/dispatch`), directed sewer trace (`/<uid>/sewer-trace`, `/<uid>/sewer-trace/dispatch`), hydrant bagging (`/<uid>/bag`, `/<uid>/unbag`), quick residuals (`/<uid>/residuals`), door-hanger PDF (`/<uid>/door-hanger.pdf`), and copy-on-customize asset classes (`GET`, `PATCH /<code>`, `DELETE /<code>/override`) |
| Water Quality | `/water-quality` | `GET` / `POST /readings` O. Reg. 170/03 chlorine residual & turbidity logs, `POST /readings/<id>/oro-review` ORO sign-off |
| GIS & Services | `/gis` | `GET /autocomplete`, `GET /reverse`, `GET /addresses/<id>/services`, `PATCH /laterals/<id>` (Redis-cached local GIS + per-house service laterals & digital `tie_notes`) |
| Tiles | `/tile-layers`, `/tiles/*` | Authenticated vector-tile layer catalog (`GET /tile-layers`) and PostGIS MVT tiles: `/tiles/assets/<z>/<x>/<y>.pbf`, `/tiles/streets/<z>/<x>/<y>.pbf`, `/tiles/services/<z>/<x>/<y>.pbf` |
| Work Orders | `/work-orders` | CRUD, `POST /bulk` batch updates/transitions, transitions (811/Ontario One Call locate gating & audited emergency override), `PATCH /<wo>/locate`, locate packet (`GET`/`POST /<wo>/locate-request`), door-hanger PDF (`GET /<wo>/door-hanger.pdf`), contractor sign-off (`POST /<wo>/sign-off-contractor`), spring restoration spawn (`POST /<wo>/spawn-restoration`), contractor work packet (`GET /<wo>/contractor-packet.pdf`), route stops & 1-tap `POST /<wo>/assets/<uid>/quick-complete`, tasks, time logs, materials, attachments (`POST`, `GET /<id>/download`, `DELETE /<id>`) |
| Contractors | `/contractors` | `GET`, `POST`, `GET /<id>`, `PATCH /<id>`, `DELETE /<id>` tenant-scoped external contractors directory |
| Field Ops & Truck Stock | `/field`, `/material-presets` | `GET`/`PATCH /field/me/profile` (assigned/spare vehicle & shift profile), `GET /field/me/context` (PostGIS `ST_Contains` service areas + nearest assets + active Daily WOs), `GET`/`POST`/`PATCH`/`DELETE /material-presets` |
| WO Templates | `/wo-templates` | `GET`, `GET /<id>`, `POST`, `PATCH /<id>`, `DELETE /<id>` reusable work-order blueprints |
| Inspections | `/inspections` | CRUD, status transitions, per-kind structured payload (hydrant flow, valve exercise, manhole, catch basin, lift station, CCTV/PACP), CSV export, PACP XML import & export (`GET /<n>/pacp.xml`) |
| PACP Codes | `/pacp-codes` | `GET` NASSCO PACP defect code reference catalog |
| Service Requests | `/service-requests` | CRUD, intake form, duplicate detection, dispatch (standalone WO or auto-attach to operator's active Daily System WO), `POST /<sr>/split-wo` (1-click split to standalone WO), `POST /bulk-dispatch` |
| Public Citizen Portal | `/public/<slug>` | Unauthenticated rate-limited resident portal: `GET /info`, `GET /gis/autocomplete`, `GET /gis/reverse`, `POST /requests` (CSRF-exempt + honeypot), `GET /requests/<sr_number>` (non-PII status lookup) |
| Resolved | `/work-orders/<wo>/resolved`, `/service-requests/<sr>/resolved`, `/inspections/<insp>/resolved` | Visibility-checked resolved task-definition schemas & computed entity views |
| Service Areas | `/service-areas` | CRUD on maintenance districts + water/sewer/storm system polygons; `GET /containing` spatial lookup |
| Schedules | `/schedules` | RRULE-driven recurring task scheduler (`GET`, `POST`, `PATCH`, `DELETE`, `POST /tick`) |
| Crews | `/crews` | `GET` (`?include_inactive=true`), `POST`, `PATCH /<id>`, `PUT`/`POST /<id>/members`, `DELETE /<id>/members/<user_id>` |
| Daily Assignments | `/daily-assignments` | `GET`, `POST`, `DELETE /<assignment_id>` daily crew/operator dispatch board |
| Operators | `/operators` | `GET /load` per-operator active workload metrics |
| Comments | `/comments` | Polymorphic comments on WO/SR/Inspection |
| Links | `/links` | Polymorphic entity-to-entity links |
| History | `/history` | Per-entity audit timeline |
| Users + Roles | `/users` | Tenant user management, profile fields, role assignment, `PATCH /<user_uid>/shift-profile` |
| Invitations | `/invitations` | Admin-initiated invitations + public accept |
| Reports & Incident Reports | `/reports` | Catalog (`GET /reports`), tabular analytics (`break-history`, `wo-summary`, `inspection-summary`, `age-distribution`, `condition-criticality-matrix`, `pacp-rehab`, `maintenance-summary`, `shift-timesheet` — JSON/CSV/PDF), plus auto-populated incident reports (`watermain-breaks`, `sewer-backups`, `door-hanger-packet`) |
| Map Overlays | `/map/overlays` | GeoJSON overlays for open WOs (visibility-scoped), active SRs, service areas, and NFPA 291 hydrant flow ratings |
| Task Definitions | `/task-definitions` | Tenant-customisable task catalog with versioning, match, and validation |
| Admin Audit Log | `/admin/audit-log` | `GET` paginated tenant audit log + `POST /cleanup` retention purge (admin-only, minimum 30-day window) |
| OpenAPI | `/openapi.json` | Minimal OpenAPI 3.1 schema registry (`components.schemas` only; `paths: {}`) |

---

## Detailed Endpoint Reference (Phases 1A–5A)

### GIS & Vector Tiles (`gis.py`, `tiles.py`, `public_portal.py`)

| Method | Path | Roles / Auth | Notes |
|---|---|---|---|
| `GET` | `/api/v1/tiles/streets/<int:z>/<int:x>/<int:y>.pbf` | Authenticated | PostGIS `streets_mvt` road centrelines (`Cache-Control: private, max-age=300`). |
| `GET` | `/api/v1/tiles/services/<int:z>/<int:x>/<int:y>.pbf` | Authenticated | PostGIS `services_mvt` (`laterals`, `shutoffs`, `addresses` layers; `minzoom: 15` client-side). |
| `GET` | `/api/v1/gis/autocomplete` | Authenticated | Redis-cached trigram/unaccent search across tenant `gis_addresses` and `gis_streets` (`?q=`, `?limit=1..20`). |
| `GET` | `/api/v1/gis/reverse` | Authenticated | Local nearest-address/street reverse geocode (`?lat=`, `?lng=`). |
| `GET` | `/api/v1/gis/addresses/<int:address_id>/services` | Authenticated | Returns civic address metadata + parallel water/sewer `gis_service_laterals` and linked `main_asset_uid`. |
| `PATCH` | `/api/v1/gis/laterals/<int:lateral_id>` | `admin`, `supervisor`, `tech` | Updates lateral `material`, `diameter_mm`, `tie_notes`, or `status` and purges tenant services tile cache. |
| `GET` | `/api/v1/public/<slug>/gis/autocomplete` | Public (60/min) | Unauthenticated rate-limited address autocomplete scoped strictly to `<slug>` (`?q=`, `?limit=1..10`). |
| `GET` | `/api/v1/public/<slug>/gis/reverse` | Public (60/min) | Unauthenticated rate-limited reverse geocode scoped strictly to `<slug>` (`?lat=`, `?lng=`). |

### ORO Operations, Sewer Trace, Hydrant Bagging & Water Quality (`asset_links.py`, `water_quality.py`)

| Method | Path | Roles / Auth | Notes |
|---|---|---|---|
| `GET` | `/api/v1/assets/<asset_uid>/isolation` | Authenticated | ORO BFS valve isolation trace (`?spatial_fallback=true`, `?radius_m=150`, `?skip_inoperable_valves=true`). Skips `seized`/`inoperable` valves, reports blast-radius delta, affected houses/units/estimated occupants, out-of-service hydrants, critical facilities, and sorted civic addresses. |
| `POST` | `/api/v1/assets/<asset_uid>/isolation/dispatch` | `admin`, `supervisor`, `tech` | 1-click emergency `main_break` WO pre-populated with target break, isolation valves (`isolated_by`), and out-of-service hydrants (`affected`) with `tie_notes`. |
| `GET` | `/api/v1/assets/<asset_uid>/sewer-trace` | Authenticated | Directed gravity-flow (`drains_to`) sewer clearing trace (`?spatial_fallback=true`, `?radius_m=150`) returning Downstream Setup Manhole, Upstream Check Manhole, surcharge-risk homes, and recent PACP defects. |
| `POST` | `/api/v1/assets/<asset_uid>/sewer-trace/dispatch` | `admin`, `supervisor`, `tech` | 1-click vac/jetter `cleaning` WO pre-populated with Setup MH, target main, and Check MH stops. |
| `POST` | `/api/v1/assets/<asset_uid>/bag` | `admin`, `supervisor`, `tech` | Marks hydrant `status = 'out_of_service'` (`attrs.bagged = true`) and logs Fire Dept notification timestamp to `audit_log`. |
| `POST` | `/api/v1/assets/<asset_uid>/unbag` | `admin`, `supervisor`, `tech` | Returns hydrant to `status = 'active'` and logs Fire Dept return-to-service timestamp to `audit_log`. |
| `GET` | `/api/v1/water-quality/readings` | Authenticated | Paginated O. Reg. 170/03 readings (`?asset_uid=`, `?low_residual_only=true`, `?unreviewed_only=true`, `?from=`, `?to=`). |
| `POST` | `/api/v1/water-quality/readings` | `admin`, `supervisor`, `tech` | Logs free/total chlorine (`mg/L`), turbidity (`NTU`), temperature, and flush duration; sets `low_residual_flag = true` when free chlorine `< 0.05 mg/L`. |
| `POST` | `/api/v1/assets/<asset_uid>/residuals` | `admin`, `supervisor`, `tech` | Asset-scoped shortcut for logging a residual reading directly from a hydrant or sample station. |
| `POST` | `/api/v1/water-quality/readings/<int:reading_id>/oro-review` | `admin`, `supervisor` | Records ORO review timestamp, reviewer, and `oro_notes` on a flagged reading. |

### Auto-Populated Incident Reports, Locate Requests & Door-Hanger Packets (`incident_reports.py`)

| Method | Path | Roles / Auth | Notes |
|---|---|---|---|
| `GET` | `/api/v1/reports/watermain-breaks` | Authenticated | Visibility-scoped list/export of MECP/AWWA watermain break reports (`?format=json\|csv\|pdf`, `?status=`, `?from=`, `?to=`, `?asset_uid=`, `?wo_number=`). |
| `POST` | `/api/v1/reports/watermain-breaks` | `admin`, `supervisor`, `tech` | Auto-populates a `watermain_break` snapshot from WO + asset + isolation + before/after attachments (`finalize: true` locks immediately). |
| `GET` | `/api/v1/reports/watermain-breaks/<report_number>` | Authenticated | Fetches a single watermain break report JSON (`report_snapshot` + metadata). |
| `GET` | `/api/v1/reports/watermain-breaks/<report_number>.pdf` | Authenticated | Branded ReportLab PDF with embedded before/after WO photos. |
| `PATCH` | `/api/v1/reports/watermain-breaks/<report_number>` | `admin`, `supervisor`, `tech` | Patches editable fields while `status = 'draft'`; returns `409` once finalized. |
| `POST` | `/api/v1/reports/watermain-breaks/<report_number>/finalize` | `admin`, `supervisor`, `tech` | Locks `report_snapshot` as immutable (`status = 'finalized'`) with `finalized_at` / `finalized_by`. |
| `GET` | `/api/v1/reports/sewer-backups` | Authenticated | Visibility-scoped list/export of sewer backup & main clearing reports (`?format=json\|csv\|pdf`, `?status=`, `?from=`, `?to=`, `?asset_uid=`, `?wo_number=`). |
| `POST` | `/api/v1/reports/sewer-backups` | `admin`, `supervisor`, `tech` | Auto-populates a `sewer_backup` snapshot (private lateral vs. municipal main, setup/check manholes, upstream risk, photos). |
| `GET` | `/api/v1/reports/sewer-backups/<report_number>` | Authenticated | Fetches a single sewer backup report JSON. |
| `GET` | `/api/v1/reports/sewer-backups/<report_number>.pdf` | Authenticated | Branded ReportLab PDF with embedded before/after WO photos. |
| `PATCH` | `/api/v1/reports/sewer-backups/<report_number>` | `admin`, `supervisor`, `tech` | Patches editable fields while `status = 'draft'`. |
| `POST` | `/api/v1/reports/sewer-backups/<report_number>/finalize` | `admin`, `supervisor`, `tech` | Locks `report_snapshot` as immutable (`status = 'finalized'`). |
| `POST` | `/api/v1/reports/sewer-backups/<report_number>/spawn-cctv` | `admin`, `supervisor`, `tech` | 1-click spawn of a linked CCTV follow-up inspection WO (`EntityLink` created). |
| `GET` | `/api/v1/work-orders/<wo_number>/locate-request` | Authenticated | Live Ontario One Call / 811 locate packet preview (`?format=json\|pdf\|text`). |
| `POST` | `/api/v1/work-orders/<wo_number>/locate-request` | `admin`, `supervisor`, `tech` | Saves a `locate_request` `IncidentReport` snapshot and optionally links `attrs.locate` (`required: true, status: 'pending'`) into the WO 811 clearance gate. |
| `GET` | `/api/v1/assets/<asset_uid>/door-hanger.pdf` | Authenticated | Printable ORO door-hanger field packet PDF for an asset's isolation zone. |
| `GET` | `/api/v1/work-orders/<wo_number>/door-hanger.pdf` | Authenticated | Printable ORO door-hanger field packet PDF for a work order's primary/first asset. |
| `POST` | `/api/v1/reports/door-hanger-packet` | `admin`, `supervisor`, `tech` | Builds a door-hanger packet with optional boil-water advisory, restoration ETA, and crew notes (`?format=json\|pdf`, optional `save_snapshot` / `finalize`). |

### Contractors, Spring Restorations & Maintenance Spend (`contractors.py`, `work_orders.py`, `reports.py`)

| Method | Path | Roles / Auth | Notes |
|---|---|---|---|
| `GET` | `/api/v1/contractors` | Authenticated | Lists tenant contractors (`?trade=`, `?active=true\|false`, `?q=`). |
| `POST` | `/api/v1/contractors` | `admin`, `supervisor` | Creates a contractor entry (`name` unique per tenant). |
| `GET` | `/api/v1/contractors/<int:contractor_id>` | Authenticated | Fetches a single contractor record. |
| `PATCH` | `/api/v1/contractors/<int:contractor_id>` | `admin`, `supervisor` | Updates contractor contact, trade, active PO, contract ref, or active flag. |
| `DELETE` | `/api/v1/contractors/<int:contractor_id>` | `admin` | Soft-deletes contractor (`deleted_at`, `is_active = false`). |
| `POST` | `/api/v1/work-orders/<wo_number>/sign-off-contractor` | `admin`, `supervisor` | Records supervisor/admin sign-off timestamp, user, and optional final `invoiced_cost`. |
| `POST` | `/api/v1/work-orders/<wo_number>/spawn-restoration` | `admin`, `supervisor` | Spawns a linked planned spring restoration WO (`asphalt`, `curb`, `sod`, etc.) with `EntityLink(kind='parent_of')`, optional contractor, PO, and `quoted_cost`. |
| `GET` | `/api/v1/work-orders/<wo_number>/contractor-packet.pdf` | `admin`, `supervisor`, `tech`, `readonly` | Generates a printable Contractor Work Packet PDF (no extra user seats needed). |
| `GET` | `/api/v1/reports/maintenance-summary` | `admin`, `supervisor`, `readonly` | Internal labour/material vs. contracted quoted/invoiced spend rollup by district and system (`?format=json\|csv\|pdf`, `?from=`, `?to=`, `?domain=`). |

### Field Ops, CBA Shift Rules, Material Presets & Shift Timesheets (`tenant.py`, `users.py`, `field_ops.py`, `work_orders.py`, `service_requests.py`, `reports.py`)

| Method | Path | Roles / Auth | Notes |
|---|---|---|---|
| `GET` | `/api/v1/tenant/cba-rules` | Authenticated | Returns resolved Collective Bargaining Agreement shift rules (regular window, call-in minimums, OT/weekend/holiday multipliers, standby, job premiums). |
| `PATCH` | `/api/v1/tenant/cba-rules` | `admin` | Updates `tenant.settings["cba_rules"]` with schema validation and audit logging. |
| `PATCH` | `/api/v1/users/<user_uid>/shift-profile` | `admin`, `supervisor` | Updates an operator's `user.shift_profile` (assigned vehicle, home crew, default labor code, shift pattern). |
| `GET` | `/api/v1/field/me/profile` | Authenticated | Returns the signed-in operator's resolved shift profile and effective vehicle for today. |
| `PATCH` | `/api/v1/field/me/profile` | `admin`, `supervisor`, `tech` | Updates the operator's shift profile or sets a 1-tap spare vehicle override for today. |
| `GET` | `/api/v1/field/me/context` | Authenticated | PostGIS GPS context (`?lat=`, `?lng=`): containing `service_areas` (`ST_Contains`), 8 nearest active assets with exact Geography distance in metres, active vehicle/profile, and today's Daily WOs with stop counts. |
| `GET` | `/api/v1/material-presets` | Authenticated | Lists truck-stock material presets (`?include_inactive=false`, `?category=`). |
| `POST` | `/api/v1/material-presets` | `admin`, `supervisor` | Creates a truck-stock material preset (`code` unique per tenant). |
| `PATCH` | `/api/v1/material-presets/<int:preset_id>` | `admin`, `supervisor` | Updates a material preset. |
| `DELETE` | `/api/v1/material-presets/<int:preset_id>` | `admin`, `supervisor` | Deletes a material preset (audited). |
| `POST` | `/api/v1/work-orders/<wo_number>/assets/<asset_uid>/quick-complete` | `admin`, `supervisor`, `tech` | 1-tap route stop completion with optional completion notes, `task_data` merge, and `preset_codes` to auto-log truck-stock materials. |
| `POST` | `/api/v1/service-requests/<sr_number>/split-wo` | `admin`, `supervisor`, `tech` | Splits an SR attached to a Daily System WO into its own standalone reactive WO (audited). |
| `GET` | `/api/v1/reports/shift-timesheet` | `admin`, `supervisor`, `tech`, `readonly` | Per-shift operator hours, assigned/spare vehicle hours, and auto-calculated CBA regular/OT/call-in/premium breakdown (`?format=json\|csv\|pdf`, `?from=`, `?to=`, `?user_uid=`). `tech` users are restricted strictly to their own `user_uid`. |

### Dispatcher Workspace & Tenant-Scoped SSE Stream (`dispatch.py`)

| Method | Path | Roles / Auth | Notes |
|---|---|---|---|
| `GET` | `/api/v1/events/stream` | Authenticated | Tenant-scoped `text/event-stream` (Redis Pub/Sub with local fan-out fallback; supports `?once=1` and `?max_events=N`). Emits `connected`, `crew.status_updated`, `dispatch.assigned`, `caller.notified`, `handoff.created`, `handoff.acknowledged`, `sr.created`, `sr.dispatched`, `wo.transitioned`. |
| `GET` | `/api/v1/dispatch/board` | Authenticated | Unified live board: active crews with status/equipment kits/location, priority+SLA sorted incoming SR queue with nearest crew candidates, visible active WOs, recent shift handoffs, and board summary KPIs. |
| `PATCH` | `/api/v1/dispatch/crews/<int:crew_id>/status` | `admin`, `supervisor`, `tech` | Updates live crew `dispatch_status`, `equipment_kits`, GeoJSON `location`, and/or `active_work_order_id` (audited + SSE broadcast). |
| `POST` | `/api/v1/dispatch/queue/<sr_number>/assign-nearest` | `admin`, `supervisor` | 1-click nearest-crew (or specified `crew_id`) dispatch creating a linked reactive `WorkOrder`, marking SR `dispatched`, optionally setting crew `en_route`, and publishing SSE `dispatch.assigned`. |
| `GET` | `/api/v1/dispatch/caller-templates` | Authenticated | Lists standard resident SMS/email notification templates (`received`, `crew_en_route`, `crew_on_site`, `shutoff_notice`, `resolved`). |
| `GET` | `/api/v1/dispatch/service-requests/<sr_number>/notifications` | Authenticated | Lists sent SMS/email caller notification logs for an SR. |
| `POST` | `/api/v1/dispatch/service-requests/<sr_number>/notify-caller` | `admin`, `supervisor` | Renders, delivers, and logs a templated SMS or email update to the caller (`caller_notification_log`, audited + SSE broadcast). |
| `GET` | `/api/v1/dispatch/handoffs` | Authenticated | Lists shift handoff and after-hours on-call escalation entries (`?entry_type=`, `?severity=`, `?unacknowledged=true`). |
| `POST` | `/api/v1/dispatch/handoffs` | `admin`, `supervisor`, `tech` | Logs a shift handoff or on-call escalation entry with optional tenant-verified `on_call_user_id`, `sr_number`, and `wo_number`. |
| `POST` | `/api/v1/dispatch/handoffs/<int:handoff_id>/ack` | `admin`, `supervisor` | Acknowledges a handoff/escalation entry (audited + SSE broadcast). |

### Read-Only SCADA/AMI Context & O. Reg. 170/03 2-Step Bacti Checklists (`scada_bacti.py`)

| Method | Path | Roles / Auth | Notes |
|---|---|---|---|
| `POST` | `/api/v1/scada/webhook-secret` | `admin` | Generates/rotates the tenant's 32-byte hex HMAC-SHA256 secret and toggles `scada_auto_intake` (secret never logged to audit trail). |
| `POST` | `/api/v1/scada/ingest/<tenant_slug>` | HMAC-SHA256 (`X-CityWater-Signature`) | Strictly one-way read-only telemetry/alarm ingestion (CSRF-exempt, rate-limited `120/minute`, fail-closed constant-time HMAC check). Deduplicates active alarms and optionally auto-creates intake SRs. Zero plant-control routes. |
| `GET` | `/api/v1/scada/context` | Authenticated | Read-only telemetry points & active alarms filtered by `asset_uid`, `service_area_id`, or PostGIS `lat`/`lng`/`radius_m`. |
| `POST` | `/api/v1/scada/alarms/<int:alarm_id>/ack` | `admin`, `supervisor`, `tech` | Operational alarm acknowledgement (returns `409` on already cleared alarms). |
| `GET` | `/api/v1/water-quality/bacti` | Authenticated | Lists O. Reg. 170/03 2-step bacti sample checklists (`?status=`, `?wo_number=`, `?asset_uid=`) with live dashboard status counts. |
| `POST` | `/api/v1/water-quality/bacti` | `admin`, `supervisor`, `tech` | Spawns a 24h + 48h bacti sample checklist linked to a watermain break WO, incident report, and/or asset. |
| `PATCH` | `/api/v1/water-quality/bacti/<int:checklist_id>` | `admin`, `supervisor`, `tech` | Records 24h and 48h sample collection timestamps, results (`pending`/`clear`/`positive`), and lab refs; never auto-clears without ORO sign-off. |
| `POST` | `/api/v1/water-quality/bacti/<int:checklist_id>/oro-clear` | `admin`, `supervisor` | ORO sign-off clearing the checklist once both 24h and 48h samples are `clear` (returns `422` if incomplete/positive, `409` if already cleared). |

### Maintenance Planner Workspace (`planner.py`)

| Method | Path | Roles / Auth | Notes |
|---|---|---|---|
| `GET` | `/api/v1/planner/pm-rules` | Authenticated | Lists conditional JSONB PM rules (`?class_code=`, `?regulatory_framework=`, `?is_active=`). |
| `POST` | `/api/v1/planner/pm-rules` | `admin`, `supervisor` | Creates a conditional JSONB PM rule (`attr_match`, `interval_days`, `regulatory_framework`, `work_category`, `estimated_hours`). |
| `PATCH` | `/api/v1/planner/pm-rules/<int:rule_id>` | `admin`, `supervisor` | Updates an existing PM rule. |
| `DELETE` | `/api/v1/planner/pm-rules/<int:rule_id>` | `admin`, `supervisor` | Soft-deletes and deactivates a PM rule. |
| `GET` | `/api/v1/planner/compliance` | Authenticated | Regulatory compliance dashboard evaluating active assets against custom PM rules and baseline MECP/AWWA/O. Reg. 170/03/O. Reg. 588/17 intervals. |
| `POST` | `/api/v1/planner/cluster-preview` | Authenticated | Read-only spatial clustering of due/overdue assets into route candidates with centroids, radii, bounding boxes, GeoJSON polygons, and ordered stops. |
| `POST` | `/api/v1/planner/cluster-commit` | `admin`, `supervisor` | Commits selected clusters into planned multi-stop route `WorkOrder` + ordered `WorkOrderAsset` rows. |
| `POST` | `/api/v1/planner/backlog/sync-defects` | `admin`, `supervisor` | Idempotently scans seized/inoperable valves, damaged/frozen service laterals, and Grade 4/5 PACP CCTV inspections into `planner_backlog_item`. |
| `GET` | `/api/v1/planner/backlog` | Authenticated | Lists planner defect/deferred-PM backlog items with live `age_days` and aging summary (`?status=`, `?source_type=`, `?severity=`). |
| `POST` | `/api/v1/planner/backlog` | `admin`, `supervisor`, `tech` | Manually creates a planner backlog item. |
| `PATCH` | `/api/v1/planner/backlog/<int:item_id>` | `admin`, `supervisor` | Updates severity, status, deferral date, or deferral reason. |
| `POST` | `/api/v1/planner/backlog/<int:item_id>/convert-wo` | `admin`, `supervisor` | Converts an open/deferred backlog item into a linked `WorkOrder`. |
| `GET` | `/api/v1/planner/forecast` | Authenticated | 13-week (90-day) crew workload demand (scheduled WOs + projected PMs + backlog) vs. capacity forecast plus deferred-PM aging buckets (`0-30d`, `31-90d`, `90d+`). |
| `GET` | `/api/v1/planner/programs` | Authenticated | Lists multi-year inspection programs enriched with live `total_target_assets`, `inspected_in_cycle`, and `progress_pct`. |
| `POST` | `/api/v1/planner/programs` | `admin`, `supervisor` | Creates a multi-year inspection program (`pacp_cctv`, `manhole_condition`, `hydrant_flow`, `valve_exercise`, `custom`). |
| `PATCH` | `/api/v1/planner/programs/<int:program_id>` | `admin`, `supervisor` | Updates a multi-year inspection program. |
| `DELETE` | `/api/v1/planner/programs/<int:program_id>` | `admin`, `supervisor` | Soft-deletes a multi-year inspection program. |

---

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
