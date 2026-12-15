# syntax=docker/dockerfile:1.7
ARG PYTHON_VERSION=3.12-slim-bookworm

FROM python:${PYTHON_VERSION} AS builder

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

RUN apt-get update && apt-get install -y --no-install-recommends \
        build-essential \
        libpq-dev \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY --from=ghcr.io/astral-sh/uv:0.11.9 /uv /usr/local/bin/uv

COPY pyproject.toml uv.lock ./
# Install strictly from uv.lock (frozen) so builds are reproducible and
# respect security-audited pinned versions, then install the project itself.
RUN uv export --frozen --no-dev --no-hashes --no-emit-project -o /tmp/requirements.txt \
    && uv pip install --system --no-cache -r /tmp/requirements.txt \
    && rm -f /tmp/requirements.txt

COPY app ./app
RUN uv pip install --system --no-cache --no-deps .

FROM python:${PYTHON_VERSION} AS runtime

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    FLASK_APP=app.wsgi

RUN apt-get update && apt-get install -y --no-install-recommends \
        libpq5 \
    && rm -rf /var/lib/apt/lists/* \
    && useradd -m -u 1000 citywater

WORKDIR /app

COPY --from=builder /usr/local/lib/python3.12/site-packages /usr/local/lib/python3.12/site-packages
COPY --from=builder /usr/local/bin /usr/local/bin

COPY app ./app
COPY migrations ./migrations

ARG GIT_SHA=dev
ENV GIT_SHA=${GIT_SHA}

USER citywater

EXPOSE 5000

HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
    CMD python -c "import os, urllib.request; urllib.request.urlopen(f'http://127.0.0.1:{os.environ.get(\"PORT\", \"5000\")}/healthz', timeout=4)"

# Shell-form CMD so $PORT / $WEB_CONCURRENCY / $FORWARDED_ALLOW_IPS expand at
# runtime — Railway (and most PaaS) inject PORT and expect the app to bind to
# it. Defaults to 5000 for `docker run` locally.
#
# Migrations run once via Railway's `preDeployCommand` (see backend/railway.toml)
# rather than on every replica boot, avoiding rolling-deploy migration races.
# `exec` makes gunicorn PID 1 so SIGTERM triggers graceful shutdown directly.
#
# --forwarded-allow-ips defaults to loopback + RFC1918 + CGNAT + Railway's
# IPv6 private mesh (fd12::/16) rather than `*`, and stays aligned with
# TRUSTED_PROXY_HOPS / ProxyFix in app/__init__.py. Override via
# FORWARDED_ALLOW_IPS if deployed behind a different private proxy CIDR.
CMD sh -c 'exec gunicorn --bind "0.0.0.0:${PORT:-5000}" --workers "${WEB_CONCURRENCY:-2}" --threads "${GUNICORN_THREADS:-16}" --timeout 120 --graceful-timeout 30 --worker-tmp-dir /dev/shm --access-logfile - --forwarded-allow-ips "${FORWARDED_ALLOW_IPS:-127.0.0.1,::1,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,100.64.0.0/10,fd12::/16}" app.wsgi:app'
