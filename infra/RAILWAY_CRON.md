# CityWater Railway Cron & Production Checklist

Operational reference for Railway Cron services, private networking, proxy trust boundaries, connection pool sizing, and nightly `/try-demo` sandbox resets.

Canonical per-service deploy contracts live in `backend/railway.toml`, `frontend/railway.toml`, and `marketing/railway.toml`.

---

## 1. Railway Cron Services

Each cron service builds from the same `/backend` root directory and `backend/Dockerfile` as the `backend` API service, shares the same `DATABASE_URL`, `REDIS_URL`, `ENVIRONMENT=production`, and `SECRET_KEY` environment variables, and overrides the start command + cron schedule in the Railway Dashboard.

| Service Name | Cron Schedule (UTC) | Start Command | Purpose |
|---|---|---|---|
| `cron-schedules` | `*/5 * * * *` | `flask --app app.wsgi schedules-tick` | Fans out due recurring PM `Schedule` rows across all tenants (each schedule isolated in a savepoint). |
| `cron-geocode` | `* * * * *` | `flask --app app.wsgi geocode-tick` | Drains `geocode_queue` against local tenant PostGIS `gis_addresses`/`gis_streets` first, then optional Nominatim fallback. |
| `cron-demo-reset` | `0 8 * * *` | `sh -c 'flask --app app.wsgi wipe-demo-data --tenant demo --yes && flask --app app.wsgi seed-timmins-network --tenant demo --seed 42 && flask --app app.wsgi simulate-timmins-year --tenant demo --seed 42 --months 12 --scale 1.0'` | Nightly reset (03:00 EST / 04:00 EDT) of the public `/try-demo` Timmins sandbox (`slug == "demo"`). |
| `cron-backup` | `0 7 * * *` | `/backup/backup.sh` (`infra/Dockerfile.backup`, root `/infra`) | Daily `pg_dump` encrypted with `age` and uploaded to S3/B2 with 7-year retention. |

### Notes on `cron-demo-reset` & Safeguards

1. **One-time GIS bootstrap (not nightly):** `wipe-demo-data` intentionally preserves `tenant`, `role`, the primary admin login, `gis_streets`, and `gis_addresses`, while clearing operational tables and flushing Redis GIS cache keys (`cw:gis:<tenant_id>:*`). Run the Timmins street/address import **once** when provisioning the `demo` tenant:
   ```bash
   railway run --service backend flask --app app.wsgi import-timmins-gis --tenant demo --osm-fallback
   ```
   (Or pass `--nar-dir <path>` when loading StatCan NAR CSVs.)
2. **Non-demo protection:** `flask --app app.wsgi wipe-demo-data` defaults strictly to `--tenant demo` and **refuses to wipe any tenant whose slug is not `"demo"`** unless `--allow-non-demo` is explicitly supplied. Never pass `--allow-non-demo` in any scheduled cron job.
3. **Deterministic Quick Tour state:** Running `seed-timmins-network --tenant demo --seed 42` followed by `simulate-timmins-year --tenant demo --seed 42 --months 12 --scale 1.0` deterministically restores:
   - Real Timmins water, sanitary sewer, and storm networks with directed `asset_link` topology and service laterals
   - Strategic seized valves and bagged hydrants with Fire Dept audit trails
   - Featured Quick Tour sewer mains guaranteed to have connected Setup + Check manholes and Grade 4 PACP CCTV defects (`RMJ` + `FM`)
   - 12 months of seasonal WOs, MECP break/backup reports, O. Reg. 170/03 water quality readings, crews, contractors, and PM schedules.

### Backup & 7-Year Retention Checklist
- [ ] **Required env vars on `cron-backup`:** `DATABASE_URL`, `BACKUP_BUCKET`, `BACKUP_S3_ENDPOINT`, `BACKUP_AGE_RECIPIENT`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`
- [ ] **S3 Object Versioning:** Enable object versioning and lifecycle retention on `S3_BUCKET` for WO attachments and compliance records.
- [ ] **Quarterly restore drill:** Verify backup integrity quarterly with `age -d -i <key.txt> <backup.dump.age> | pg_restore --list`.

---

## 2. Railway Dashboard Production Checklist

### Networking & Proxy Trust Boundary
- [ ] **`backend` service is strictly PRIVATE:** No public domain and no `*.up.railway.app` public URL attached to `backend`. Only reachable over Railway's private network (`${{backend.RAILWAY_PRIVATE_DOMAIN}}:${{backend.PORT}}`).
- [ ] **`frontend` service proxies `/api/*` and `/healthz`:** `BACKEND_URL=http://${{backend.RAILWAY_PRIVATE_DOMAIN}}:${{backend.PORT}}` configured on `frontend`. Custom domain `app.citywater.ca` attached to `frontend` only.
- [ ] **`TRUSTED_PROXY_HOPS=2` set on `backend`:** Matches the exact 2-hop path (`Client -> Railway Edge -> Frontend Nginx -> Backend Gunicorn`). `ProxyFix` uses `x_for=TRUSTED_PROXY_HOPS`, `x_proto=1`, `x_host=1` (Nginx preserves single-valued `X-Forwarded-Proto` via `map $http_x_forwarded_proto`).
- [ ] **`FORWARDED_ALLOW_IPS`:** Defaults in `backend/Dockerfile` to `127.0.0.1,::1,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,100.64.0.0/10,fd12::/16` (covers Railway's private IPv6 mesh `fd12::/16`). Do not set to `*`.

### Backend Deploy Contract (`backend/railway.toml`)
- [ ] `builder = "DOCKERFILE"`, `dockerfilePath = "Dockerfile"`
- [ ] `preDeployCommand = ["flask --app app.wsgi db upgrade"]` (runs Alembic once per release before rolling new replicas; single migration head verified in CI)
- [ ] `healthcheckPath = "/healthz"`, `healthcheckTimeout = 30`
- [ ] `sleepApplication = false` (prevents cold-start timeouts and keeps SSE/dispatcher streams live)
- [ ] `restartPolicyType = "ON_FAILURE"`, `restartPolicyMaxRetries = 3`

### Environment Variables & Secrets (`backend` + cron services)
- [ ] `ENVIRONMENT=production` (enforces `SESSION_COOKIE_SECURE=True`, HSTS, and rejects weak/dev `SECRET_KEY`)
- [ ] `SECRET_KEY` is at least 32 characters (recommend 64+ chars via `python -c "import secrets; print(secrets.token_urlsafe(64))"`)
- [ ] `DATABASE_URL` points to Railway Postgres plugin with PostGIS installed (normalized automatically to `postgresql+psycopg://` by `app/config.py`)
- [ ] `REDIS_URL` points to Railway Redis plugin (shared across Flask-Limiter rate limiting, GIS autocomplete/MVT caching `cw:gis:<tid>:*`, and multi-worker SSE pub/sub `citywater:events:tenant:<tid>`)
- [ ] `PUBLIC_BASE_URL=https://app.citywater.ca`
- [ ] S3 object storage (`S3_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_BUCKET`) configured for Backblaze B2 or Cloudflare R2
- [ ] `EMAIL_PROVIDER=resend` + `RESEND_API_KEY` + verified `EMAIL_FROM` when invitation emails are enabled

### Cloudflare Edge Configuration (`citywater.ca`)
- [ ] **Analytics & Logs -> Web Analytics:** Disable automatic JS injection (`static.cloudflareinsights.com/beacon.min.js`) so `script-src 'none'` never logs browser CSP errors.
- [ ] **Scrape Shield -> Email Address Obfuscation:** Keep `OFF`.
- [ ] **Speed -> Rocket Loader:** Keep `OFF`.

### Database Connection Pool Sizing
`backend/app/__init__.py` configures SQLAlchemy with `pool_pre_ping=True`, `pool_recycle=1800` (30 min), `pool_timeout=30`, `pool_size=5`, and `max_overflow=10` (all tunable via `DB_POOL_SIZE`, `DB_MAX_OVERFLOW`, `DB_POOL_RECYCLE`, `DB_POOL_TIMEOUT`).

- Default backend replica (`WEB_CONCURRENCY=2`, `GUNICORN_THREADS=4`): up to `2 * (5 + 10) = 30` connections worst-case (10 steady-state).
- Cron jobs (`cron-schedules`, `cron-geocode`, `cron-demo-reset`): single process, 1–2 connections each while active.
- If scaling `WEB_CONCURRENCY` or replica count on Railway Starter Postgres (typically `max_connections=100`), lower `DB_POOL_SIZE` / `DB_MAX_OVERFLOW` accordingly so total `replicas * WEB_CONCURRENCY * (DB_POOL_SIZE + DB_MAX_OVERFLOW) + 10` stays safely below Postgres `max_connections`.

---

## 3. Post-Deploy Verification

```bash
# 1. Public frontend + backend liveness through nginx proxy
curl -fsS https://app.citywater.ca/_health
curl -fsS https://app.citywater.ca/healthz

# 2. Deep readiness check (Postgres + PostGIS + Redis — full details when signed in as admin)
curl -fsS https://app.citywater.ca/healthz/deep

# 3. Verify single Alembic head and cron CLI commands via Railway CLI
railway run --service backend flask --app app.wsgi db heads
railway run --service backend flask --app app.wsgi schedules-tick
railway run --service backend flask --app app.wsgi geocode-tick --batch 50
```
