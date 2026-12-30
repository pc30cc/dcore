# syntax=docker/dockerfile:1.7
#
# Static builds of the admin panel (Vite SPA) and the website (Astro), each
# served by unprivileged nginx on port 8080. Build context: the repository
# root. Targets: admin, web.
#
# Build arguments:
#   BRAND, BRAND_JSON_BASE64   the brand (brands/<BRAND>/ in the repository,
#                              or the base64 of its brand.json)
#   SITE_URL                   web: the website's public URL; its canonical
#                              links, sitemap and legal links are built for it
#   API_URL                    web: where the deletion forms post
#   LINKS_URL                  web: the app-links host (optional)
#   GOOGLE_WEB_CLIENT_ID       web: deletion page "signed in with Google"
#   DELETION_GRACE_DAYS        web: days before a deletion is final
#   SUPPORT_CLOSED_DAYS        web: days a closed support request is kept
#   BACKUP_KEEP_DAYS           web: days the nightly backups are kept
#   SITE_PERIODS               web: the other periods the legal pages name,
#                              where a setting was changed (optional)
#
# The admin panel takes no host at build time: its container writes
# /config.js (the API and CDN origins, the panel's default language), the
# page of that language and its CSP from the environment at every start
# (deploy/nginx/admin-runtime.sh).
#
# Both runtime images start through env-scrub (deploy/scripts/env-scrub.sh)
# before nginx's own entrypoint: the process keeps only its service's
# variables (deploy/env/admin.keep, web.keep), the image's ENV names and PATH,
# HOME, HOSTNAME, TERM, whatever else the platform hands the container. The
# image's user is root (the base's is 101), which docker exec and health
# checks run as; nginx and its start scripts switch to the nginx user (101)
# after the scrub (su-exec), so they cannot read the environment of a probe
# that has not been scrubbed yet. stdio-owner (deploy/scripts/stdio-owner.sh)
# first gives the container's stdout and stderr, nginx's logs, to that user.

ARG NODE_IMAGE=node:24.22-alpine
ARG NGINX_IMAGE=nginxinc/nginx-unprivileged:1.30.6-alpine

# ── Sources and dependencies of both sites ───────────────────────────────
FROM ${NODE_IMAGE} AS build
ENV PNPM_HOME=/pnpm \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    CI=1
RUN corepack enable
WORKDIR /repo/server
COPY server/ ./
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --prefer-offline \
      --filter "@app/admin..." --filter "@app/web..."
COPY brands /repo/brands
COPY --chmod=0755 deploy/scripts/brand.sh /usr/local/bin/brand.sh
COPY deploy/scripts/public-urls.sh deploy/scripts/brand-hosts.mjs deploy/nginx/csp.mjs deploy/nginx/admin-index.mjs /usr/local/lib/deploy/
ARG BRAND=_template
ARG BRAND_JSON_BASE64=
ENV BRAND=${BRAND} \
    BRANDS_DIR=/repo/brands
RUN BRAND_JSON_BASE64="${BRAND_JSON_BASE64}" brand.sh \
 && test -f "/repo/brands/${BRAND}/brand.json"

# ── Admin panel ──────────────────────────────────────────────────────────
FROM build AS build-admin
# The workspace packages are built first: vite.config.ts imports them. The
# build writes index.html and one copy per language (index.<locale>.html);
# the container serves the one of ADMIN_DEFAULT_LOCALE (admin-runtime.sh).
RUN pnpm --filter "@app/admin..." build \
 && find apps/admin/dist -name '*.map' -delete \
 && ls apps/admin/dist/index.??.html > /dev/null \
 && node /usr/local/lib/deploy/admin-index.mjs apps/admin/dist/index.html apps/admin/dist/index.??.html \
 && node /usr/local/lib/deploy/csp.mjs admin apps/admin/dist/index.html apps/admin/dist/index.??.html > /tmp/csp.template

FROM ${NGINX_IMAGE} AS admin
COPY deploy/nginx/headers.conf deploy/nginx/admin-headers.conf /etc/nginx/snippets/
COPY --from=build-admin /tmp/csp.template /etc/nginx/csp.template
COPY deploy/nginx/admin.conf /etc/nginx/conf.d/default.conf
COPY deploy/scripts/public-urls.sh /usr/local/lib/deploy/public-urls.sh
COPY --chmod=0755 deploy/nginx/admin-runtime.sh /docker-entrypoint.d/40-admin-runtime.sh
COPY --from=build-admin /repo/server/apps/admin/dist /usr/share/nginx/html
COPY --chmod=0755 deploy/scripts/env-scrub.sh /usr/local/bin/env-scrub
COPY --chmod=0755 deploy/scripts/stdio-owner.sh /usr/local/bin/stdio-owner
# Root from here on, the user of docker exec and health checks (see above).
# The image's own ENV names, which env-scrub keeps (written once every ENV of
# the image is set; the proxy variables a builder passes are not the image's).
USER root
RUN apk add --no-cache su-exec \
 && install -d -m 0755 /etc/env-scrub \
 && /usr/local/bin/env-scrub --image-keep > /etc/env-scrub/image.keep \
 && chmod 0644 /etc/env-scrub/image.keep
COPY --chmod=0644 deploy/env/admin.keep /etc/env-scrub/service.keep
EXPOSE 8080
# A health check runs with the container's whole environment: through the scrub.
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD ["/usr/local/bin/env-scrub", "wget", "-q", "-O", "/dev/null", "http://127.0.0.1:8080/healthz"]
# A new ENTRYPOINT clears the base image's CMD: it is given again.
ENTRYPOINT ["/usr/local/bin/env-scrub", "/usr/local/bin/stdio-owner", "nginx", "/sbin/su-exec", "nginx", "/docker-entrypoint.sh"]
CMD ["nginx", "-g", "daemon off;"]

# ── Website ──────────────────────────────────────────────────────────────
FROM build AS build-web
ARG SITE_URL
ARG API_URL
ARG LINKS_URL=
ARG GOOGLE_WEB_CLIENT_ID=
ARG DELETION_GRACE_DAYS=30
ARG SUPPORT_CLOSED_DAYS=730
ARG BACKUP_KEEP_DAYS=14
ARG SITE_PERIODS=
RUN set -eu; \
    . /usr/local/lib/deploy/public-urls.sh; \
    site="$(url_origin "${SITE_URL:-}")"; \
    api="$(url_origin "${API_URL:-}")"; \
    [ -n "$site" ] || { echo 'SITE_URL build argument is required' >&2; exit 64; }; \
    [ -n "$api" ] || { echo 'API_URL build argument is required' >&2; exit 64; }; \
    PUBLIC_SITE_URL="$site" PUBLIC_API_URL="$api" PUBLIC_LINKS_URL="${LINKS_URL:-}" \
      node /usr/local/lib/deploy/brand-hosts.mjs "/repo/brands/${BRAND}/brand.json"; \
    PUBLIC_API_ORIGIN="$api" \
    PUBLIC_GOOGLE_WEB_CLIENT_ID="${GOOGLE_WEB_CLIENT_ID:-}" \
    PUBLIC_DELETION_GRACE_DAYS="${DELETION_GRACE_DAYS:-30}" \
    PUBLIC_SUPPORT_CLOSED_DAYS="${SUPPORT_CLOSED_DAYS:-730}" \
    PUBLIC_PERIODS="backupDays=${BACKUP_KEEP_DAYS:-14},${SITE_PERIODS:-}" \
      pnpm --filter @app/web build; \
    node /usr/local/lib/deploy/csp.mjs web > /tmp/csp.conf

FROM ${NGINX_IMAGE} AS web
COPY deploy/nginx/headers.conf deploy/nginx/web-headers.conf /etc/nginx/snippets/
COPY --from=build-web /tmp/csp.conf /etc/nginx/snippets/csp.conf
COPY deploy/nginx/web.conf /etc/nginx/conf.d/default.conf
COPY --from=build-web /repo/server/apps/web/dist /usr/share/nginx/html
COPY --chmod=0755 deploy/scripts/env-scrub.sh /usr/local/bin/env-scrub
COPY --chmod=0755 deploy/scripts/stdio-owner.sh /usr/local/bin/stdio-owner
# Root from here on, and the image's own ENV names (as in the admin stage).
USER root
RUN apk add --no-cache su-exec \
 && install -d -m 0755 /etc/env-scrub \
 && /usr/local/bin/env-scrub --image-keep > /etc/env-scrub/image.keep \
 && chmod 0644 /etc/env-scrub/image.keep
COPY --chmod=0644 deploy/env/web.keep /etc/env-scrub/service.keep
EXPOSE 8080
# A health check runs with the container's whole environment: through the scrub.
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD ["/usr/local/bin/env-scrub", "wget", "-q", "-O", "/dev/null", "http://127.0.0.1:8080/healthz"]
# A new ENTRYPOINT clears the base image's CMD: it is given again.
ENTRYPOINT ["/usr/local/bin/env-scrub", "/usr/local/bin/stdio-owner", "nginx", "/sbin/su-exec", "nginx", "/docker-entrypoint.sh"]
CMD ["nginx", "-g", "daemon off;"]
