# DEPLOY.md — CityWater on Railway

Production deployment for the CityWater app at **`app.citywater.ca`** and the marketing brochure at **`citywater.ca`**.

Both services live in this monorepo (`frontend/`, `backend/`, and `marketing/`) with per-service Railway configs (`frontend/railway.toml`, `backend/railway.toml`, `marketing/railway.toml`). See [§ Brochure site](#brochure-site) for marketing service details.

---

## Architecture

```
                      ┌────────────────────────────┐
  app.citywater.ca ─► │  Railway "frontend" service │
   (custom domain)    │   nginx + Vite build        │
                      │   /api/* → backend          │
                      └────────────────────────────┘
                                    │ private net
                                    ▼
                      ┌────────────────────────────┐
                      │  Railway "backend" service  │
                      │   gunicorn → Flask          │
                      └────────────────────────────┘
                                    │
                  ┌─────────────────┼─────────────────┐
                  ▼                 ▼                 ▼
          ┌───────────────┐ ┌───────────────┐ ┌───────────────┐
          │  Postgres     │ │   Redis       │ │  Cron jobs    │
          │  (PostGIS)    │ │ (Flask-Limiter│ │  schedules,   │
          │   plugin      │ │  + RQ later)  │ │  geocode tick │
          └───────────────┘ └───────────────┘ └───────────────┘
```

**Same-origin design**: `app.citywater.ca` serves both the SPA and the `/api` endpoints (nginx proxies `/api/*` to the backend over Railway's private network). This keeps `SameSite=Lax` cookies working without any CORS gymnastics, and keeps the public attack surface to one hostname.

File storage: S3-compatible (Backblaze B2 or Cloudflare R2 — pick one — see env vars below). Files are uploaded directly to the bucket via the backend; download URLs are presigned per-request, so the bucket itself stays private.

---

## Services to create in Railway

A single Railway **project** with these services:

1. **`backend`** — Dockerfile build from `backend/` (root directory `/backend`). Railway auto-discovers `backend/railway.toml` (`preDeployCommand` runs `flask --app app.wsgi db upgrade` once per release; healthcheck probes `/healthz`; `sleepApplication = false`). **Keep this service private — do not attach a public domain.**
2. **`frontend`** — Dockerfile build from `frontend/` (root directory `/frontend`). Railway auto-discovers `frontend/railway.toml` (`healthcheckPath = "/_health"`, `sleepApplication = false`). nginx serves the Vite build; envsubst expands `nginx.conf.template` at start using `BACKEND_URL` and `PORT`.
3. **`marketing`** — Dockerfile build from `marketing/` (root directory `/marketing`). Railway auto-discovers `marketing/railway.toml` and serves the static brochure at `citywater.ca`.
4. **`postgres`** — Railway's Postgres plugin. *Important:* enable the **PostGIS** extension. Either add it to the database via `psql -c "CREATE EXTENSION postgis;"` once, or rely on the first migration to do it (it does — see `0001_postgis_extension.py`).
5. **`redis`** — Railway's Redis plugin. Used by Flask-Limiter for rate limiting; will host RQ when background jobs ship.
6. **`cron-schedules`** — Cron service running `flask --app app.wsgi schedules-tick` every 5 min.
7. **`cron-geocode`** — Cron service running `flask --app app.wsgi geocode-tick` every 1 min.

Both cron services use the same image as the backend; only the start command differs. In the Railway dashboard set them to share the backend's environment.

---

## Environment variables

### `backend` service

| Var | Value | Notes |
|---|---|---|
| `ENVIRONMENT` | `production` | Enables `Secure` cookies + HSTS |
| `SECRET_KEY` | _generate, 64+ random chars_ | `python -c "import secrets; print(secrets.token_urlsafe(64))"` |
| `DATABASE_URL` | _injected by Postgres plugin_ | Confirm dialect prefix is `postgresql+psycopg://` (rewrite if needed) |
| `REDIS_URL` | _injected by Redis plugin_ | |
| `LOG_LEVEL` | `INFO` | Railway captures stdout |
| `WEB_CONCURRENCY` | `2` | Bump for paid plans |
| `TRUSTED_PROXY_HOPS` | `2` | Railway edge proxy + frontend nginx proxy = 2 hops. Requires keeping `backend` private (no public domain) so clients cannot spoof `X-Forwarded-For` directly against the backend. |
| `PUBLIC_BASE_URL` | `https://app.citywater.ca` | Used by invitation emails |
| `EMAIL_PROVIDER` | `resend` | Or keep `stdout` until email is needed |
| `RESEND_API_KEY` | _from resend.com_ | Required if `EMAIL_PROVIDER=resend` |
| `EMAIL_FROM` | `CityWater <noreply@citywater.ca>` | Verify the sending domain in Resend |
| `S3_ENDPOINT` | per provider | B2: `https://s3.us-west-002.backblazeb2.com` (region-dependent). R2: `https://<acct>.r2.cloudflarestorage.com` |
| `S3_REGION` | per provider | B2: `us-west-002` etc. R2: `auto` |
| `S3_ACCESS_KEY` | _from provider_ | Also accepts `S3_ACCESS_KEY_ID` alias |
| `S3_SECRET_KEY` | _from provider_ | Also accepts `S3_SECRET_ACCESS_KEY` alias |
| `S3_BUCKET` | `citywater-attachments` | Create the bucket in the provider console first |
| `RAILWAY_GIT_COMMIT_SHA` | injected by Railway | Auto-read by `Settings.effective_git_sha` and surfaced in `/healthz` (optional override via `GIT_SHA`) |

### `frontend` service

| Var | Value | Notes |
|---|---|---|
| `BACKEND_URL` | `http://${{backend.RAILWAY_PRIVATE_DOMAIN}}:${{backend.PORT}}` | Railway's variable-reference syntax — points at the backend over the private network |
| `PORT` | injected | nginx binds to this |

The `BACKEND_URL` value uses Railway's [shared variables](https://docs.railway.app/guides/variables#reference-variables) — adjust if your services have different names than `backend`.

### `cron-schedules` / `cron-geocode` services

Same env as `backend`. Cron command override:

- `cron-schedules`: `flask --app app.wsgi schedules-tick`  ·  schedule `*/5 * * * *`
- `cron-geocode`:  `flask --app app.wsgi geocode-tick`     ·  schedule `* * * * *`

---

## Custom domain setup

In the Railway dashboard, on the **`frontend`** service:

1. **Settings → Networking → Custom Domain** → `app.citywater.ca`.
2. Railway shows a CNAME target (something like `xyz.up.railway.app`). Add a CNAME record in your DNS for `app` → that target.
3. Wait for DNS propagation (usually < 5 min). Railway provisions a Let's Encrypt cert automatically; the dashboard shows when it's ready.
4. Hit `https://app.citywater.ca/healthz` — should return `{"db":"ok","version":"<git_sha>"}`.

**Do not** attach a public domain or Railway-generated public URL to the `backend` service. It must remain reachable only via Railway's private network (`frontend` → `backend`). Exposing `backend` publicly would both widen the attack surface and let external callers bypass the frontend nginx hop, undermining `TRUSTED_PROXY_HOPS=2` IP resolution for rate limiting and audit logs.

---

## First-deploy checklist

1. Create the Railway project, add all services + plugins above.
2. Set env vars per the table.
3. Deploy `backend` first (keep networking private — no public domain). Railway executes `preDeployCommand` (`flask --app app.wsgi db upgrade`) once per release before starting replicas; confirm in deploy logs that migrations `0001–0037` applied cleanly.
4. Deploy `frontend` and verify `/_health` and `/healthz` via Railway's frontend subdomain.
5. Add the custom domain `app.citywater.ca`; wait for cert.
6. From your machine: `curl https://app.citywater.ca/healthz` should return JSON, and the SPA should load at the root.
7. Register a real tenant via the `/register` page in the SPA (it POSTs to `/api/v1/auth/register-tenant`, which is rate-limited at 5 / minute by default — tune via the `RATE_LIMIT_REGISTER` env var if needed for bulk testing).
8. Optionally seed the demo tenant for the "Try the demo →" button:
   ```
   railway run --service backend flask --app app.wsgi seed-demo
   railway run --service backend flask --app app.wsgi simulate-year
   ```

---

## Things that change for production behaviour

These already shipped in the codebase but are worth knowing about:

- **`ProxyFix`** wraps the WSGI app (`x_for=TRUSTED_PROXY_HOPS`, `x_proto=TRUSTED_PROXY_HOPS`, `x_host=TRUSTED_PROXY_HOPS`) so `request.remote_addr`, `request.is_secure`, and `request.url_scheme` reflect the original client request rather than Railway's edge or the frontend nginx proxy. Set `TRUSTED_PROXY_HOPS=2` in production (Railway edge → frontend nginx → backend) and keep `backend` strictly private. (`backend/app/__init__.py`)
- **HSTS** ships with `max-age=31536000; includeSubDomains` once the request is detected as HTTPS or `ENVIRONMENT=production`. **No `preload`** by default — opt-in deliberately, since preload is a one-way commitment.
- **CSP** is tight: `connect-src 'self'`, no third-party scripts. Same-origin frontend → backend means no exception needed for an API host.
- **Cookies**: `Secure`, `HttpOnly`, `SameSite=Lax`, scoped to `app.citywater.ca` (Flask's default — no explicit `SESSION_COOKIE_DOMAIN` required for single-host).

---

## Brochure site

The marketing site at `citywater.ca` lives in `marketing/` in this repository and deploys as its own isolated Railway service (`marketing/Dockerfile` + `marketing/railway.toml`, root directory `/marketing`). Keeping it on a separate service and origin (`citywater.ca` vs `app.citywater.ca`) ensures:

1. Brochure deploys do not restart the app frontend or backend.
2. Session cookies scoped to `app.citywater.ca` are never sent to `citywater.ca`.

Configure DNS so `citywater.ca` (apex + `www`) points to the Railway **`marketing`** service, and `app.citywater.ca` points to the Railway **`frontend`** service. "Sign in" and "Try demo" links in the brochure navigate to `https://app.citywater.ca/login` and `https://app.citywater.ca/try-demo`.

### Cloudflare Edge Configuration (`citywater.ca`)

When proxying `citywater.ca` through Cloudflare, keep these dashboard toggles disabled so `script-src 'none'` never logs browser CSP errors:

- [ ] **Analytics & Logs -> Web Analytics:** Disable automatic JS injection (`static.cloudflareinsights.com/beacon.min.js`).
- [ ] **Scrape Shield -> Email Address Obfuscation:** Keep `OFF`.
- [ ] **Speed -> Rocket Loader:** Keep `OFF`.

---

## Operational notes

- **Logs**: Railway captures stdout. The backend emits one structured-JSON line per request via `app/security.py::_log_request`. Searchable in the Railway dashboard.
- **Migrations**: every deploy runs `flask --app app.wsgi db upgrade` once via `preDeployCommand` (`backend/railway.toml`). Reversible migrations only — CI verifies `upgrade` → `downgrade base` → `upgrade` on every push. `AGENTS.md`'s two-phase rollout rule applies for destructive column drops.
- **Backups**: Railway Postgres has automatic daily backups on paid plans. There's also `infra/backup.sh` for manual `pg_dump` against the production URL — run from a trusted machine, not in CI.
- **Secrets rotation**: `SECRET_KEY` rotation invalidates every active session (acceptable for low-traffic v1; revisit when MAU grows). S3 credentials rotate independently — generate a new key in the provider, update the Railway env, redeploy backend.
- **Rolling deploys**: Railway does zero-downtime deploys by default. Migrations run before the new revision starts, so a failing migration leaves the old revision serving — desired behaviour.

---

## Open questions for the operator

These aren't blockers for first deploy but should get a decision soon:

- **File storage provider**: Backblaze B2 vs Cloudflare R2. R2 has free egress (good for image-heavy attachments); B2 is cheaper at-rest. Pick before the first real attachment is uploaded — moving buckets later means re-keying every `s3_key` row.
- **Backup retention beyond Railway's defaults**: if the Railway plan's retention isn't enough, add an off-Railway nightly `pg_dump` to a separate object store (B2/R2 cold tier).
- **Email provider**: `EMAIL_PROVIDER=stdout` is fine until invitations are mailed. Resend is wired and accepts a `noreply@citywater.ca` sender once the SPF/DKIM records are added — those are the same DNS account hosting `citywater.ca`.
- **Worker for RQ**: not needed yet. When background jobs ship (e.g. for batch CSV import or report generation), add an `rq-worker` service running `rq worker --url $REDIS_URL default`.
