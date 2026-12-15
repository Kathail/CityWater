# CityWater Roadmap

Living product roadmap for **CityWater** — a multi-tenant municipal asset & work management platform for water distribution, wastewater collection, and storm drainage.

---

## Shipped

### Foundation (v1 Core & Security Hardening)
- [x] Multi-tenant PostgreSQL 16 + PostGIS 3.4 backend (`with_loader_criteria` tenant isolation, Argon2id auth, CSRF, rate limiting, append-only audit log)
- [x] Authenticated PostGIS MVT vector-tile server (`/api/v1/tiles/assets/{z}/{x}/{y}.pbf`) + MapLibre GL JS operations map
- [x] Core asset registry, work orders (with route stops, tasks, time/material logs, attachments, Kanban), service requests (with spatial duplicate detection & dispatch), inspections (hydrant flow, valve exercise, manhole, catch basin, lift station, CCTV/PACP), and service areas
- [x] Offline-capable React + TypeScript PWA (`vite-plugin-pwa`, tenant/user-scoped IndexedDB mutation queue, cross-tab drain locking, conflict drawer)
- [x] Hardened CI/CD (lint, format, typecheck, tenant isolation static scan, Alembic migration reversibility, Postgres integration suite, Docker matrix builds)

### P1 — Admin Parity, Global Search & Field Ergonomics
- [x] **Global Search (`Cmd/Ctrl+K`):** Visibility-scoped `GET /api/v1/search` + `CommandPalette` across assets, work orders, service requests, and inspections
- [x] **Admin Consoles:** Audit Log Viewer (filterable by actor/action/entity/date), Crews & Roster CRUD, Service Areas GeoJSON upload/preview/bbox, Work Order Templates CRUD, User & Invitation management
- [x] **Field Offline & Dispatch Ergonomics:** Offline photo attachment queueing (`ArrayBuffer` in IndexedDB), offline route prefetch ("Download route for offline"), field-level conflict diffing in `ConflictDrawer`
- [x] **Dispatch & Reporting Polish:** Bulk work order updates/transitions (`POST /api/v1/work-orders/bulk` with per-item savepoints), spatial map selection → route WO, tenant metric/imperial unit conversion, safe inline PNG/JPEG PDF report branding

### P2 — Municipal Water Differentiators (Complete)
- [x] **NFPA 291 Hydrant Flow Map Layer:** Color-coded flow-rating overlay (`AA` Blue, `A` Green, `B` Orange, `C` Red) + interactive legend
- [x] **PACP CCTV Analytics:** SVG linear pipe defect diagram (`PipeDefectDiagram`) + PACP Rehabilitation Prioritization Report (`GET /api/v1/reports/pacp-rehab` in JSON/CSV/PDF)
- [x] **Class-Wide & Service-Area PM Schedules:** RRULE-driven schedules targeting an asset class and/or service area that materialize multi-stop route work orders on tick
- [x] **Network Connectivity & Valve Isolation Trace:** `asset_link` topology table (`0038_asset_link`), BFS valve-isolation trace with PostGIS spatial proximity fallback, and one-click emergency isolation work order creation
- [x] **NASSCO PACP Exchange XML Export:** `GET /api/v1/inspections/<n>/pacp.xml` (round-trips through WinCAN importer)
- [x] **Shapefile & GeoPackage GIS Import:** Pure-Python ESRI Shapefile (`.zip`) and OGC GeoPackage (`.gpkg`) ingestion with zip-bomb/CRS guards and optional `default_class_code` / `layer` selection
- [x] **Per-Tenant Copy-on-Customize Asset Classes:** Tenant-isolated class overrides (`name`, `color`, `default_criticality`, `is_active`, JSON Schema `attribute_schema`), live `/tile-layers` sync, visual attribute field editor, and one-click reset to catalog defaults
- [x] **Visual Task Definition Builder:** Draft creation, fork-from-active versioning, visual form/SOP/smart-comment builder with inline expression checks, and interactive Live Preview

---

## Active — UI QA & Polish

- [ ] **Live Testing UI Defect Fixes:** Resolve broken UI elements reported during staging/production testing
- [ ] **Frontend Tooling Upgrade:** Upgrade `eslint@8` + `@typescript-eslint@7` → ESLint 9 + `@typescript-eslint@8` (aligns with TypeScript 5.9)
- [ ] **Production Operations Finalization:** Railway Config-as-code (`/backend/railway.toml`), `TRUSTED_PROXY_HOPS=2`, private backend networking, Railway Cron jobs (`schedules-tick`, `geocode-tick`), scheduled dependency security audits

---

## P3 — External Interfaces & Real-Time Operations

- [x] **Public Citizen Portal (`/{slug}/report`):** Unauthenticated resident issue intake with GPS pin drop, anti-spam honeypot, rate limiting, and privacy-preserving ticket status tracking (`sr_number` lookup without leaking resident PII) + tenant enable/disable toggle
- [x] **811 / Ontario One Call Locate Clearance Gating:** Track underground utility locate ticket numbers, providers, expiry dates, and clearance statuses (`PATCH /api/v1/work-orders/<wo>/locate`); server-side gate blocks starting excavation WOs until locates are cleared & unexpired (with audited admin/supervisor emergency override)
- [ ] **Real-Time Dispatcher Updates (SSE):** Tenant-scoped Server-Sent Events stream for live service request intake, work order transitions, and crew dispatch updates without polling
- [ ] **SCADA / AMI Alarm Webhooks:** Signed per-tenant webhook ingestion for high/low pressure, tank level, pump fault, or acoustic leak alarms with deduplication and automatic SR/WO creation

---

## v2+ — Strategic Workspaces

### Maintenance Planner Workspace
- [ ] Conditional JSONB PM rule engine (per-class, per-attribute interval overrides, e.g., dead-end mains flushed semi-annually)
- [ ] Regulatory compliance dashboard (MECP / AWWA / internal SOP overdue & due-this-quarter tracking)
- [ ] Geographically clustered batch work order generation with map preview before commit
- [ ] 90-day crew workload forecast vs. capacity + deferred-PM aging backlog manager
- [ ] Multi-year inspection programs (PACP CCTV and manhole condition cycles)

### Dispatcher Workspace
- [ ] Live operational map with clocked-in crew status (`available`, `en-route`, `on-site`, `out-of-service`) and equipment kits
- [ ] Priority-sorted incoming queue with per-priority SLA timers and drag/one-click nearest-crew assignment
- [ ] Templated caller SMS/email status updates
- [ ] Shift handoff and after-hours on-call escalation log
