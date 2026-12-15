# CityWater Master Plan & Roadmap

Multi-tenant municipal asset and work management platform for water distribution, wastewater collection, and storm drainage, built for small and midsize utilities (5,000 to 50,000 population) moving off paper, clipboards, and spreadsheets.

**Product & Pricing Principles:**
- **One flat, affordable price. Everything included.** No tiers, no paid add-on modules, and no per-seat fees so every operator, investigator, supervisor, and ORO gets full access from day one.
- **Built for crews who hate fighting with computers.** Every routine task takes 1 to 2 clicks (3 clicks max), the app remembers each operator's truck, CBA shift rules, and GPS zone, and reports and timesheets write themselves from map and SOP data.
- **Not just cheaper than big-city enterprise CMMS platforms, actually better to use.** Built for the screen in your hand (Desktop, Laptop, and iPad) with zero unnecessary clicks.
- **Practical, audit-ready records.** Automate routine paperwork and keep records organized for provincial reporting templates without overpromising legal compliance.

## Shipped

### Foundation (v1 Core & Security Hardening)
- [x] Multi-tenant PostgreSQL 16 + PostGIS 3.4 backend (`with_loader_criteria` tenant isolation, Argon2id auth, CSRF, rate limiting, append-only audit log)
- [x] Authenticated PostGIS MVT vector-tile server (`/api/v1/tiles/assets/{z}/{x}/{y}.pbf`) + MapLibre GL JS operations map
- [x] Core asset registry, work orders (route stops, tasks, time/material logs, attachments, Kanban), service requests (spatial duplicate detection & dispatch), inspections (hydrant flow, valve exercise, manhole, catch basin, lift station, CCTV/PACP), and service areas
- [x] Offline-capable React + TypeScript PWA (`vite-plugin-pwa`, tenant/user-scoped IndexedDB mutation queue, cross-tab drain locking, conflict drawer)
- [x] Hardened CI/CD (lint, format, typecheck, tenant isolation static scan, Alembic migration reversibility, Postgres integration suite, Docker matrix builds)

### P1: Admin Parity, Global Search & Field Ergonomics
- [x] Global Search (`Cmd/Ctrl+K`): `GET /api/v1/search` + `CommandPalette`
- [x] Admin Consoles: Audit Log Viewer, Crews & Roster CRUD, Service Areas GeoJSON upload/preview/bbox, Work Order Templates CRUD, User & Invitation management
- [x] Field Offline & Dispatch Ergonomics: Offline photo queueing, offline route prefetch, field-level conflict diffing, bulk WO updates, spatial map selection to route WO, metric/imperial units, branded PDF reports

### P2: Municipal Water Differentiators (Complete)
- [x] NFPA 291 Hydrant Flow Map Layer (`AA`, `A`, `B`, `C`) + interactive legend
- [x] PACP CCTV Analytics (`PipeDefectDiagram`, PACP Rehabilitation Prioritization Report in JSON/CSV/PDF, NASSCO PACP Exchange XML export)
- [x] Class-Wide & Service-Area RRULE PM Schedules
- [x] Network Connectivity & Valve Isolation Trace (`asset_link` / `0038_asset_link`, BFS trace, one-click emergency isolation WO)
- [x] Pure-Python ESRI Shapefile (`.zip`) and GeoPackage (`.gpkg`) GIS Import
- [x] Per-Tenant Copy-on-Customize Asset Classes + Visual Task Definition / Smart-Comment Builder

### P3 (Shipped): External Intake & Excavation Safety
- [x] Public Citizen Portal (`/{slug}/report`) with GPS pin drop, honeypot, rate limiting, and privacy-preserving `sr_number` lookup
- [x] 811 / Ontario One Call Locate Clearance Gating with audited supervisor emergency override

## Active Maintenance & Infra Polish
- [ ] Live Testing UI Defect Fixes
- [ ] Frontend Tooling Upgrade: ESLint 9 + `@typescript-eslint@8`
- [ ] Production Operations Finalization: Railway `backend/railway.toml`, verify Railway `PostGIS` service health, `TRUSTED_PROXY_HOPS=2`, private networking, Railway Cron jobs (`schedules-tick`, `geocode-tick`), scheduled dependency audits

## Bite-Sized Build Phases (1 PR per Session)

### Phase 1A: Timmins Streets & Civic Addresses Index (Backend)
- [x] Pre-flight audit of Railway `PostGIS` health and any partial local branch state
- [x] Reversible migration for tenant-scoped `gis_streets` and `gis_addresses` (occupancy type, unit count, estimated occupants, critical facility tags) with `pg_trgm`, `unaccent`, `EPSG:26917` (UTM 17N), and `EPSG:3857` MVT indexes
- [x] CLI tooling: `wipe-demo-data` and `import-timmins-gis` (Ontario Road Network Composite + StatCan NAR `CSD 3556027` / Overpass fallback + KNN street snap)
- [x] Redis-cached `/api/v1/gis/autocomplete`, `/api/v1/gis/reverse`, public Citizen Portal GIS endpoints, local `geocode-tick` resolution, `CommandPalette` location matches, and `/api/v1/tiles/streets` MVT endpoint

### Phase 1B: Static Timmins Infrastructure, Per-House Laterals, Digital Tie Notes & Base Map
- [x] Reversible migration for tenant-scoped `gis_service_laterals` (parallel water/sewer laterals, curb stops, cleanouts, `tie_notes`) plus `tie_notes` on valves, hydrants, and manholes
- [x] CLI `seed-timmins-network`: creates real Timmins Service Areas (Timmins Central, Schumacher, South Porcupine, Porcupine, Mountjoy, Connaught), snaps 1,800 to 2,500+ static water/sewer/storm mains, valves, hydrants, manholes, catch basins, and lift stations onto `gis_streets`, builds connected `asset_link` topology (undirected water isolation + directed gravity sewer flow), and generates parallel house water/sewer laterals via `ST_ClosestPoint` with realistic `tie_notes`
- [x] Authenticated `/api/v1/tiles/services/{z}/{x}/{y}.pbf` MVT endpoint (`minzoom: 15`)
- [x] Center operations and portal maps on Timmins (`[-81.3305, 48.4758]`), add dark-console street & house/lateral layers, and ship the `AddressLookup` component

### Phase 2: ORO Valve Isolation, Sewer Clearing Manhole Trace, Hydrant Bagging & Residuals (Backend)
- [x] **ORO Valve Isolation Upgrade:** Skip `seized` / `inoperable` valves in BFS and report expanded blast-radius delta; join isolated mains to house laterals for estimated people affected, buildings/units, out-of-service hydrants, critical facility alerts, sorted affected civic addresses, and 1-click isolation WO dispatch
- [x] **Sewer Main Clearing Trace:** Directed gravity-flow trace identifying Downstream Setup Manhole (vac/jetter truck), Upstream Check Manhole, upstream surcharge-risk homes, latest PACP defects, and 1-click vac truck dispatch
- [x] **1-Click Hydrant Bagging:** `Bag Out of Service` / `Return to Service` endpoint logging Fire Dept notification timestamps to the append-only audit trail
- [x] **Quick Chlorine Residual & Turbidity Log (O. Reg. 170/03):** Fast logging for free chlorine (`mg/L`) and turbidity (`NTU`) on hydrants/sample stations, flagging readings below `0.05 mg/L` for ORO review

### Phase 3A: Auto-Populated Industry Reports & 1-Click Locate Requests (Backend)
- [x] `incident_reports` table with immutable `report_snapshot` JSONB
- [x] **1-Click Watermain Break Report** (`/api/v1/reports/watermain-breaks`, JSON/CSV/PDF): MECP Cat 1 & 2 / AWWA fields auto-filled with embedded `before`/`after` photos from existing WO attachments
- [x] **1-Click Sewer Backup & Main Clearing Report** (`/api/v1/reports/sewer-backups`, JSON/CSV/PDF): private lateral vs. municipal main responsibility, setup/check manholes, upstream risk, 1-click CCTV follow-up, and embedded `before`/`after` photos from existing WO attachments
- [x] **1-Click Locate Request Packet** (`/api/v1/work-orders/<wo>/locate-request`, JSON/PDF/copy-ready): auto-fills Ontario One Call / 811 excavation details from GIS + WO and links directly into the 811 clearance gate
- [x] **Printable ORO / Door-Hanger Field Packet PDF** (isolated block details, valves closed, critical facilities, and numbered civic-address checklist with checkboxes)

### Phase 3B: Contracted Work & Spring Restoration Tracking (Backend)
- [x] Tenant-scoped `contractors` directory (name, trade, contact, active PO/contract) plus optional contractor assignment, PO number, quoted/invoiced cost, and sign-off fields on `work_orders`
- [x] **1-Click `Spawn Restoration WO`** from closed watermain breaks (for spring asphalt/curb/sod paving) and **1-Click Contractor Work Packet PDF** (no extra contractor user seats required)
- [x] **Maintenance & Operations Rollup** (`/api/v1/reports/maintenance-summary`) splitting **Internal vs. Contracted Spend** by district and system

### Phase 4A: 1-to-2-Click Operations Map & ORO / Sewer Overlays (Frontend)
- [ ] Selectable Timmins houses with per-house water/sewer service console panel and editable `font-mono` **`Tie Notes`** on Valves, Curb Stops, and Cleanouts
- [ ] **3-Button Smart Action Strip** per map entity (single `#67e8f9` primary CTA), desktop right-click map menu, instant reversible actions with 8-second `Undo` toast (reserving confirmation modals for safety gates like 811 emergency overrides), and verb-first `CommandPalette` chips (`[Map]` `[Isolate]` `[Backup]` `[New WO]`)
- [ ] ORO Impact Review Card (single `Instrument Serif` hero numeral), Sewer Clearing map overlay (`SETUP MH` / `CHECK MH`), and 1-tap **`Log Residual`** & **`Bag Out of Service`** controls

### Phase 4B: Report Drawers, Contractor UI & Printable Truck Sheets (Frontend)
- [ ] Auto-populated **Post-Incident Report Review** drawer on Watermain Break and Sewer Backup WO closeout (1-tap field chips + **`Finalize & Export PDF`**)
- [ ] 1-click **`Generate Locate Request`**, `Internal Crew` / `Contractor` WO toggle, Admin Contractors list, and 1-click **`Spawn Restoration WO`** on break closeout
- [ ] `@media print` door-hanger truck sheets and **Reports Hub** (`Watermain Breaks`, `Sewer Backups`, `Maintenance Rollup`) with click-to-replay-on-map

### Phase 5A: Operator Shift Profiles, CBA Rules Engine, Auto-Attached SRs, GPS Context & Shift Timesheets (Backend)
- [x] **Per-Tenant CBA Shift Rules Engine:** Configurable Collective Bargaining Agreement pay logic (regular shift windows, call-in minimums such as 3-hour minimum, after-hours/weekend/holiday OT, standby, sewer/confined-space premiums)
- [x] **Operator Shift Profiles:** Persist assigned vehicle, home crew, default labor code, and shift pattern with 1-tap spare-truck shift override
- [x] **Auto-Attach Dispatched SRs:** Automatically attach dispatched SRs to an operator's active Daily System WO for that service area/domain, plus 1-click `Split to Standalone WO`
- [x] **GPS System Context (`GET /api/v1/field/me/context`):** PostGIS `ST_Contains` on `service_areas` + nearby assets + `quick-complete` stop endpoint and `material_presets` table
- [x] **Shift Timesheet Export** (`/api/v1/reports/shift-timesheet`, CSV/PDF): Zero double-entry summary of operator hours, assigned vehicle hours, and auto-calculated CBA job premiums per shift

### Phase 5B: iPad Field Mode, Truck-Stock Chips, Camera & Smart Comment Composer (Frontend)
- [ ] **Three-Device Ergonomics:** Dense Desktop layout (`>=1280px`) for Planners/Dispatchers/Managers, 2-pane Laptop layout (`1024px–1279px`) for Investigators, and `pointer: coarse` / 1-tap **`Field Mode`** for iPads (`48px–56px` gloved-hand targets, bottom thumb-zone dock, zero hover-only controls)
- [ ] **Shift Header Bar & GPS District Banner:** Active truck indicator (`TRK-412 · TAP TO SWAP`) and 1-tap district-switch prompt when driving into another service area
- [ ] **1-Tap Closeout Bar:** Context-aware `44px` **Truck-Stock Material Chips** (manhole cover, curb box, repair clamps), `44px` **Before/After Camera button** (writing directly to existing offline WO photo attachments with auto-stamped GPS, address, and asset ID), and 1-click **`End Shift & Export Timesheet`**
- [ ] **Zero-Typing Smart Comment Composer:** Auto-synthesize clean, editable field notes from checked SOP steps + work-type quick-phrase pills + asset/material context, with a `44px` voice-dictation button

### Phase 6: 12-Month Heavy Timmins Activity Simulation & Unattended `/try-demo` Sandbox
- [ ] Deterministic `simulate-timmins-year` CLI backfilling 12 months of Northern Ontario seasonal operations on top of the Phase 1B Timmins network across 18 to 25 operators (with assigned vehicles & shift profiles), 5 to 6 crews, 5 to 6 local Timmins contractors (spring restorations, hydrovac, CCTV/CIPP, electrical), chlorine residual logs, all 6 inspection types, locates, bagged hydrants, truck-stock usage, finalized reports, shift timesheets, and chronological audit logs
- [ ] **3-Button `/try-demo` Self-Guided Strip (Demo Tenant Only):** Slim, dismissible `.console-panel` bar at the top of `/try-demo` so unattended desk visitors immediately hit the 3 best workflows (`Try: Isolate a Watermain Break`, `Try: Find Sewer Jetting Manholes`, `Try: Preview a Break Report PDF`)
- [ ] Railway production cutover, scheduled `/try-demo` nightly reset cron, and pre-trip cross-browser smoke check on Windows Microsoft Edge (`1080p` / `1366x768`), Chrome, and iPad over cellular data

### Phase 7: `citywater.ca` Marketing Polish, Comparison Table & Zero-Friction Story
- [x] Preserve the warm parchment/blueprint editorial aesthetic while fixing ~1024px desktop header overlap and Cloudflare `[email protected]` markup
- [x] Plain human copy pass (zero em dashes, no AI-sounding filler)
- [x] **3-Column Blueprint Comparison (`§ 02B`):** Contrast `Paper & Spreadsheets` vs. `Big-City Enterprise CMMS` vs. `CityWater` (positioning CityWater as not just more affordable, but faster and better built for actual crews, without naming competitors)
- [x] **Zero-Friction Design Policy & Crew Adoption Block:** Highlight that CityWater is software operators will actually want to open (1 to 2 taps, remembers truck/CBA/GPS zone, zero-typing notes, tailored to Desktop, Laptop, and iPad)
- [x] **One Flat Price, Everything Included:** State clearly that there are no tiers, no paid add-on modules, and no per-seat fees
- [x] **Safe, Practical Reporting & Cost Savings (`§ 04 / SETUP`):** Highlight white-glove setup around SOPs, provincial reporting templates, and CBA shift rules, emphasizing audit-ready records, weekly man-hour savings, and less burnout without making legal compliance guarantees
- [x] Add 3 concrete shift stories (1-click Break/Backup/Locate reports, ORO isolation, key jetting manholes, contracted restorations, iPad workflows), Timmins dark-console SVG schematic, and updated live sandbox CTA

### Phase 8: Read-Only SCADA Investigation Context, Bacti Tracking & Real-Time Ops
- [ ] **Read-Only SCADA / AMI Telemetry Context:** One-way, read-only signed per-tenant webhook/feed ingestion for zone pressure, reservoir/tank levels, booster pumps, and lift-station wet-well levels displayed beside the map during investigations (zero plant-control risk), with alarm deduplication and optional automatic SR/WO intake
- [ ] **2-Step Bacti Sample Checklist (O. Reg. 170/03):** Auto-spawned 24h + 48h bacteriological sample tracker on Category 2 watermain breaks with live `AWAITING 2ND CLEAR SAMPLE` dashboard status until cleared by the ORO
- [ ] **Real-Time Dispatcher Updates (SSE):** Tenant-scoped Server-Sent Events stream for live service request intake, work order transitions, and crew dispatch updates without polling

## v2+: Strategic Workspaces

### Maintenance Planner Workspace
- [ ] Conditional JSONB PM rule engine (per-class, per-attribute interval overrides, e.g., dead-end mains flushed semi-annually)
- [ ] Regulatory compliance dashboard (MECP / AWWA / O. Reg. 588/17 overdue and due-this-quarter tracking)
- [ ] Geographically clustered batch route work order generation with map preview before commit
- [ ] Closed-loop field-to-planner defect intake (seized valves, frozen services, PACP defects auto-queued into planner backlog)
- [ ] 90-day crew workload forecast vs. capacity + deferred-PM aging backlog manager
- [ ] Multi-year inspection programs (PACP CCTV and manhole condition cycles)

### Dispatcher Workspace
- [ ] Live operational map with clocked-in crew status (`available`, `en-route`, `on-site`, `out-of-service`) and equipment kits
- [ ] Priority-sorted incoming queue with per-priority SLA timers and 1-click nearest-crew assignment
- [ ] Templated caller SMS/email status updates
- [ ] Shift handoff and after-hours on-call escalation log
