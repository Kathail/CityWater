#!/usr/bin/env bash
#
# Daily Postgres dump → encrypted → S3-compatible bucket.
#
# Required env (see docs/RUNBOOKS.md for details):
#   DATABASE_URL             postgresql:// connection string
#   BACKUP_BUCKET            S3 bucket name (B2 or R2)
#   BACKUP_S3_ENDPOINT       (optional) S3-compatible endpoint URL
#   BACKUP_S3_REGION         (optional) defaults to "auto"
#   BACKUP_AGE_RECIPIENT     age public key for encryption
#   AWS_ACCESS_KEY_ID
#   AWS_SECRET_ACCESS_KEY
#
# Retention is enforced inline: anything under daily/ older than
# BACKUP_RETENTION_DAYS (default 30) is purged after a successful upload.

set -euo pipefail
umask 077

: "${DATABASE_URL:?must be set}"
: "${BACKUP_BUCKET:?must be set}"
: "${BACKUP_AGE_RECIPIENT:?must be set}"
: "${AWS_ACCESS_KEY_ID:?must be set}"
: "${AWS_SECRET_ACCESS_KEY:?must be set}"

REGION="${BACKUP_S3_REGION:-auto}"
ENDPOINT_ARGS=()
if [[ -n "${BACKUP_S3_ENDPOINT:-}" ]]; then
  ENDPOINT_ARGS+=(--endpoint-url "$BACKUP_S3_ENDPOINT")
fi
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-30}"
if ! [[ "$RETENTION_DAYS" =~ ^[0-9]+$ ]]; then
  echo "[backup] ERROR: BACKUP_RETENTION_DAYS must be a non-negative integer" >&2
  exit 1
fi

stamp="$(date -u +%Y-%m-%d-%H%M%S)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

# Parse DATABASE_URL into PG* env vars + 0600 PGPASSFILE so DB credentials
# never appear in process argv (`ps aux`).
pgpass="$work/.pgpass"
: > "$pgpass"
chmod 600 "$pgpass"

if command -v python3 >/dev/null 2>&1; then
  eval "$(
    python3 - <<'PY'
import os
import shlex
from urllib.parse import parse_qs, unquote, urlsplit

raw = os.environ["DATABASE_URL"]
if raw.startswith("postgresql+"):
    raw = "postgresql://" + raw.split("://", 1)[1]
u = urlsplit(raw)
host = u.hostname or "localhost"
port = str(u.port or 5432)
user = unquote(u.username or "")
password = unquote(u.password or "")
dbname = unquote((u.path or "/").lstrip("/"))
qs = parse_qs(u.query)
sslmode = qs.get("sslmode", [""])[0]

print(f"export PGHOST={shlex.quote(host)}")
print(f"export PGPORT={shlex.quote(port)}")
if user:
    print(f"export PGUSER={shlex.quote(user)}")
if dbname:
    print(f"export PGDATABASE={shlex.quote(dbname)}")
if sslmode:
    print(f"export PGSSLMODE={shlex.quote(sslmode)}")
print(f"DB_PASS={shlex.quote(password)}")
PY
  )"
else
  rest="${DATABASE_URL#*://}"
  if [[ "$rest" == *"@"* ]]; then
    userinfo="${rest%%@*}"
    hostpart="${rest#*@}"
    if [[ "$userinfo" == *":"* ]]; then
      export PGUSER="${userinfo%%:*}"
      DB_PASS="${userinfo#*:}"
    else
      export PGUSER="$userinfo"
      DB_PASS=""
    fi
  else
    hostpart="$rest"
    DB_PASS=""
  fi
  hostport="${hostpart%%/*}"
  pathquery="${hostpart#*/}"
  dbname="${pathquery%%\?*}"
  query=""
  if [[ "$pathquery" == *"?"* ]]; then
    query="${pathquery#*\?}"
  fi
  if [[ "$hostport" == *":"* ]]; then
    export PGHOST="${hostport%%:*}"
    export PGPORT="${hostport#*:}"
  else
    export PGHOST="$hostport"
    export PGPORT="5432"
  fi
  [[ -n "$dbname" ]] && export PGDATABASE="$dbname"
  if [[ "$query" =~ (^|&)sslmode=([^&]+) ]]; then
    export PGSSLMODE="${BASH_REMATCH[2]}"
  fi
fi

if [[ -n "${DB_PASS:-}" ]]; then
  escaped_pass="${DB_PASS//\\/\\\\}"
  escaped_pass="${escaped_pass//:/\\:}"
  printf '%s:%s:%s:%s:%s\n' \
    "${PGHOST:-*}" "${PGPORT:-*}" "${PGDATABASE:-*}" "${PGUSER:-*}" "$escaped_pass" \
    > "$pgpass"
  export PGPASSFILE="$pgpass"
fi
unset DB_PASS

echo "[backup] dumping and encrypting $stamp"
# Stream directly into age so plaintext SQL/dump bytes never hit disk.
pg_dump --format=custom --compress=6 --no-owner --no-acl \
  | age --recipient "$BACKUP_AGE_RECIPIENT" --output "$work/dump.age"

if [[ ! -s "$work/dump.age" ]]; then
  echo "[backup] ERROR: encrypted dump $work/dump.age is missing or empty; aborting upload" >&2
  exit 1
fi

echo "[backup] uploading to s3://$BACKUP_BUCKET/daily/$stamp.dump.age"
aws s3 cp "$work/dump.age" "s3://$BACKUP_BUCKET/daily/$stamp.dump.age" \
  --region "$REGION" ${ENDPOINT_ARGS[@]+"${ENDPOINT_ARGS[@]}"}

echo "[backup] writing heartbeat"
printf '%s\n' "$stamp" | aws s3 cp - "s3://$BACKUP_BUCKET/last-success.txt" \
  --region "$REGION" ${ENDPOINT_ARGS[@]+"${ENDPOINT_ARGS[@]}"}

# Compute retention cutoff portably (GNU date, BSD/macOS date, or Python).
if cutoff="$(date -u -d "$RETENTION_DAYS days ago" +%Y-%m-%d 2>/dev/null)"; then
  :
elif cutoff="$(date -u -v-"${RETENTION_DAYS}"d +%Y-%m-%d 2>/dev/null)"; then
  :
elif command -v python3 >/dev/null 2>&1; then
  cutoff="$(python3 -c 'import datetime, sys; print((datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(days=int(sys.argv[1]))).strftime("%Y-%m-%d"))' "$RETENTION_DAYS")"
else
  echo "[backup] ERROR: unable to compute retention cutoff date" >&2
  exit 1
fi

echo "[backup] purging older than $RETENTION_DAYS days (before $cutoff)"
if ! listing="$(aws s3 ls "s3://$BACKUP_BUCKET/daily/" --region "$REGION" ${ENDPOINT_ARGS[@]+"${ENDPOINT_ARGS[@]}"})"; then
  echo "[backup] WARNING: failed to list s3://$BACKUP_BUCKET/daily/ for retention pruning; skipping purge" >&2
  listing=""
fi
while IFS= read -r line; do
  [[ -z "$line" ]] && continue
  key="$(awk '{print $4}' <<< "$line")"
  if [[ "$key" =~ ^([0-9]{4}-[0-9]{2}-[0-9]{2})(-[0-9]{6})?\.dump\.age$ ]]; then
    date_in_key="${BASH_REMATCH[1]}"
    if [[ "$date_in_key" < "$cutoff" ]]; then
      echo "  purge: $key"
      aws s3 rm "s3://$BACKUP_BUCKET/daily/$key" \
        --region "$REGION" ${ENDPOINT_ARGS[@]+"${ENDPOINT_ARGS[@]}"}
    fi
  fi
done <<< "$listing"

echo "[backup] done"
