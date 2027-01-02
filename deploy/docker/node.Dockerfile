# syntax=docker/dockerfile:1.7
#
# Images of the server workspace's Node processes. Build context: the
# repository root. Targets:
#
#   api      Fastify API (port 8080, GET /healthz and /readyz)
#   worker   BullMQ queues and stream consumers (no port)
#   migrate  one-shot migration runner (packages/db), exits when done
#
# Each runtime image holds only `pnpm deploy --prod` output: compiled dist/,
# production node_modules, no sources of other packages, no dev tools.
#
# Every runtime image starts through env-scrub (deploy/scripts/env-scrub.sh),
# before tini: the process keeps only its service's own variables
# (deploy/env/<service>.keep, copied to /etc/env-scrub/service.keep), the
# image's ENV names (/etc/env-scrub/image.keep, written by each stage's last
# build step with env-scrub --image-keep) and PATH, HOME, HOSTNAME, TERM,
# whatever else the platform hands the container. The image's user is root,
# which docker exec and health checks run as; the service switches to the
# node user after the scrub (su-exec), so it cannot read the environment of
# a probe that has not been scrubbed yet.

ARG NODE_IMAGE=node:24.22-alpine

# ── Build ────────────────────────────────────────────────────────────────
FROM ${NODE_IMAGE} AS build
ENV PNPM_HOME=/pnpm \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    CI=1
# pnpm comes from server/package.json "packageManager" through corepack.
RUN corepack enable
WORKDIR /repo/server
COPY server/ ./
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --prefer-offline \
      --filter "@app/api..." --filter "@app/worker..." --filter "@app/db..."
RUN pnpm --filter "@app/api..." --filter "@app/worker..." build
# The workspace does not inject workspace packages, so deploy runs in legacy
# mode: workspace dependencies are copied with their "files" (dist/,
# migrations/, fixtures/), third-party packages are installed for production.
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm --filter @app/api deploy --prod --legacy /out/api \
 && pnpm --filter @app/worker deploy --prod --legacy /out/worker \
 && pnpm --filter @app/db deploy --prod --legacy /out/migrate \
 && rm -rf /out/api/src /out/api/test /out/worker/src /out/worker/test /out/migrate/src /out/migrate/test \
 && find /out -maxdepth 2 \( -name 'tsconfig*.json' -o -name 'vitest.config.ts' -o -name '.env.example' \) -delete \
 && test -f /out/api/dist/main.js && test -f /out/worker/dist/main.js && test -f /out/migrate/dist/cli/migrate.js

# ── Common runtime ───────────────────────────────────────────────────────
FROM ${NODE_IMAGE} AS runtime
# tini is PID 1: it forwards SIGTERM to node and reaps children, so the
# processes' own graceful shutdown (drain, finish jobs) runs on `docker stop`.
# env-scrub runs first and execs su-exec, which switches to the node user and
# execs tini in its place, so PID 1 never holds the variables it removed.
RUN apk add --no-cache tini su-exec \
 && install -d -m 0755 /etc/env-scrub
ENV NODE_ENV=production \
    LOG_PRETTY=false
WORKDIR /app
STOPSIGNAL SIGTERM
COPY --chmod=0755 deploy/scripts/env-scrub.sh /usr/local/bin/env-scrub
# The image's user stays root: docker exec and health checks run as it and
# hold the container's whole environment until their own scrub has run, and
# the node user cannot read a root process's /proc/<pid>/environ.
# Application files stay owned by root and read-only for the node user.
USER root
ENTRYPOINT ["/usr/local/bin/env-scrub", "/sbin/su-exec", "node", "/sbin/tini", "--"]

# Shared by the API and the worker: public addresses to settings, brand.
FROM runtime AS node-service
# The directory first, traversable: a COPY --chmod into a directory COPY
# creates gives that directory the files' mode (0644), which the process user
# cannot enter.
RUN install -d -m 0755 /usr/local/lib/deploy
COPY --chmod=0755 deploy/scripts/brand.sh /usr/local/bin/brand.sh
COPY --chmod=0644 deploy/scripts/public-urls.sh deploy/scripts/brand-hosts.mjs /usr/local/lib/deploy/
COPY --chmod=0755 deploy/node/entrypoint.sh /usr/local/bin/service-entrypoint
ENTRYPOINT ["/usr/local/bin/env-scrub", "/sbin/su-exec", "node", "/sbin/tini", "--", "/usr/local/bin/service-entrypoint"]

# ── API ──────────────────────────────────────────────────────────────────
# UV_THREADPOOL_SIZE: admin password hashes (Argon2, at most 2 at once) share
# libuv's thread pool with DNS lookups, file reads and SCRAM; 8 threads keep
# room for them while hashes run.
FROM node-service AS api
COPY --from=build /out/api /app
COPY brands /app/brands
COPY --chmod=0644 deploy/env/api.keep /etc/env-scrub/service.keep
ENV BRANDS_DIR=/app/brands \
    HOST=0.0.0.0 \
    PORT=8080 \
    UV_THREADPOOL_SIZE=8
EXPOSE 8080
# A health check runs with the container's whole environment (as docker exec
# does), as root, so it goes through the scrub too.
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=3 \
  CMD ["/usr/local/bin/env-scrub", "sh", "-c", "wget -q -O /dev/null \"http://127.0.0.1:${PORT}/healthz\""]
# Last step, once every ENV of the stage is set: the image's own ENV names,
# which env-scrub keeps (the proxy variables BuildKit passes to build steps
# are not the image's).
RUN /usr/local/bin/env-scrub --image-keep > /etc/env-scrub/image.keep \
 && chmod 0644 /etc/env-scrub/image.keep
CMD ["node", "--enable-source-maps", "dist/main.js"]

# ── Worker ───────────────────────────────────────────────────────────────
FROM node-service AS worker
COPY --from=build /out/worker /app
COPY brands /app/brands
COPY --chmod=0644 deploy/env/worker.keep /etc/env-scrub/service.keep
ENV BRANDS_DIR=/app/brands
COPY --chmod=0644 deploy/node/worker-health.mjs /app/health.mjs
# The group of the database backups' volume (gid 2468, the same in the postgres
# image): node reads the finished backup files (dbbackup 0640) mounted read
# only at /backups. su-exec takes the user's groups from /etc/group.
RUN addgroup -g 2468 dbbackup \
 && addgroup node dbbackup
# The media backup's volume: a new one takes its owner from this folder.
RUN install -d -o node -g node -m 0700 /media-backups
# ffprobe and ffmpeg for the profile videos (queue `video`); the worker only.
RUN apk add --no-cache ffmpeg
# A health check runs with the container's full environment (as docker exec
# does), as root, so it goes through the scrub too (it reads REDIS_URL and
# DATABASE_URL).
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD ["/usr/local/bin/env-scrub", "node", "/app/health.mjs"]
# Last step: the image's ENV names for env-scrub (as in the api stage).
RUN /usr/local/bin/env-scrub --image-keep > /etc/env-scrub/image.keep \
 && chmod 0644 /etc/env-scrub/image.keep
CMD ["node", "--enable-source-maps", "dist/main.js"]

# ── Migrations ───────────────────────────────────────────────────────────
FROM runtime AS migrate
COPY --from=build /out/migrate /app
COPY --chmod=0644 deploy/env/migrate.keep /etc/env-scrub/service.keep
# Last step: the image's ENV names for env-scrub (as in the api stage).
RUN /usr/local/bin/env-scrub --image-keep > /etc/env-scrub/image.keep \
 && chmod 0644 /etc/env-scrub/image.keep
# MIGRATION_DATABASE_URL: a direct PostgreSQL URL of the schema owner (the
# runner takes a session advisory lock, so never PgBouncer).
CMD ["node", "--enable-source-maps", "dist/cli/migrate.js", "up"]
