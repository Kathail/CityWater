# syntax=docker/dockerfile:1.7
#
# Production image for the citywater.ca brochure. Two-stage build:
# node builds the static bundle into ./dist, nginx serves it.
# Mirrors the frontend/Dockerfile pattern (envsubst-templated config,
# $PORT bound at runtime) so Railway can host both services the same way.
#
# Pinned base images for reproducibility: `nginx:alpine` floats to
# whatever Alpine + nginx happen to be latest at build time, which has
# bitten us before with non-deterministic re-builds across replicas.

FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .

# Cache-buster: this ARG forces the COPY + npm-run-build layer to
# re-run on every commit (Railway sets it to the commit SHA via build
# args). Without this, Railway's build cache occasionally reuses an
# older `dist/` from a previous build, causing two replicas to serve
# different output.css. See HANDOFF for the diagnosis.
ARG RAILWAY_GIT_COMMIT_SHA=local
ARG BUILD_ID=local
ENV BUILD_ID=$BUILD_ID
RUN echo "Build ID: ${RAILWAY_GIT_COMMIT_SHA} (${BUILD_ID})" && npm run build

FROM nginxinc/nginx-unprivileged:1.27-alpine AS runtime

# Bake reusable security headers snippet included by every location block
# so `add_header Cache-Control ...` never drops security headers. Zero
# inline JS on the brochure allows `script-src 'none'`.
USER root
RUN mkdir -p /etc/nginx/snippets && cat <<'EOF' > /etc/nginx/snippets/security-headers.conf
add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;
add_header X-Frame-Options "DENY" always;
add_header X-Content-Type-Options "nosniff" always;
add_header Referrer-Policy "strict-origin-when-cross-origin" always;
add_header Permissions-Policy "geolocation=(), camera=(), microphone=(), payment=(), usb=()" always;
add_header Cross-Origin-Opener-Policy "same-origin" always;
add_header Cross-Origin-Resource-Policy "same-origin" always;
add_header Content-Security-Policy "default-src 'self'; script-src 'none'; style-src 'self' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'none'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; upgrade-insecure-requests;" always;
EOF
RUN chmod 0644 /etc/nginx/snippets/security-headers.conf

COPY --from=builder --chown=101:101 /app/dist /usr/share/nginx/html
COPY --chown=101:101 nginx.conf.template /etc/nginx/templates/default.conf.template

USER 101

# Unprivileged nginx runs as UID 101 and binds >= 1024; Railway injects $PORT.
ENV PORT=8080

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
    CMD wget -q --spider http://127.0.0.1:${PORT}/ || exit 1

# nginx-unprivileged's entrypoint expands /etc/nginx/templates/*.template
# into /etc/nginx/conf.d/ before launching nginx as UID 101.
CMD ["nginx", "-g", "daemon off;"]
