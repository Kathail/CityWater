# syntax=docker/dockerfile:1.7

FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
RUN npm run build

FROM nginxinc/nginx-unprivileged:1.27-alpine AS runtime

# Bake reusable security headers snippet (included in every static/HTML
# location block to avoid nginx `add_header` inheritance drops and avoid
# duplicating headers on proxied /api/ responses).
USER root
RUN mkdir -p /etc/nginx/snippets && cat <<'EOF' > /etc/nginx/snippets/security-headers.conf
add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;
add_header X-Frame-Options "DENY" always;
add_header X-Content-Type-Options "nosniff" always;
add_header Referrer-Policy "strict-origin-when-cross-origin" always;
add_header Permissions-Policy "geolocation=(self), camera=(self), microphone=(self)" always;
add_header Cross-Origin-Opener-Policy "same-origin" always;
add_header Cross-Origin-Resource-Policy "same-origin" always;
add_header Content-Security-Policy "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob: https://tile.openstreetmap.org https://*.tile.openstreetmap.org; connect-src 'self' https://tile.openstreetmap.org https://*.tile.openstreetmap.org; worker-src 'self' blob:; child-src 'self' blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; upgrade-insecure-requests;" always;
EOF
RUN chmod 0644 /etc/nginx/snippets/security-headers.conf

COPY --from=builder --chown=101:101 /app/dist /usr/share/nginx/html
COPY --chown=101:101 nginx.conf.template /etc/nginx/templates/default.conf.template

USER 101

# Unprivileged nginx runs as UID 101 and cannot bind privileged ports (<1024),
# so default to 8080 locally; Railway injects $PORT at runtime.
# NGINX_ENTRYPOINT_LOCAL_RESOLVERS=1 opts into nginx-alpine's built-in
# /docker-entrypoint.d/15-local-resolvers.envsh, which reads the system
# nameservers from /etc/resolv.conf and exports them (correctly bracketed
# for IPv6) as ${NGINX_LOCAL_RESOLVERS} for envsubst to pick up. Required
# on Railway, whose private network advertises an IPv6-only resolver
# (fd12::10) — without bracket wrapping nginx fails to start.
ENV PORT=8080 \
    BACKEND_URL=http://backend:5000 \
    NGINX_ENTRYPOINT_LOCAL_RESOLVERS=1

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
    CMD wget -q --spider http://127.0.0.1:${PORT}/_health || exit 1
# Note: deliberately probes /_health, not /healthz. /healthz proxies to backend
# — if backend is down the frontend can still serve the cached SPA shell,
# so coupling the two healthchecks would unnecessarily route traffic
# away from a working frontend.

# nginx-unprivileged's entrypoint runs envsubst over /etc/nginx/templates/*.template
# into /etc/nginx/conf.d/ before launching nginx as UID 101.
CMD ["nginx", "-g", "daemon off;"]
