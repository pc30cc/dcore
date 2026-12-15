# syntax=docker/dockerfile:1.7
#
# Valkey with the three roles of the key-value layer (deploy/valkey/): the
# role chosen at start with KV_ROLE (core, cache, rt), one target per service
# (kv-core, kv-cache, kv-rt) over one base. Build context: the repository
# root.
#
# Starts through env-scrub (deploy/scripts/env-scrub.sh) before tini: the
# process keeps only the service's variables, the image's ENV names and PATH,
# HOME, HOSTNAME, TERM, whatever else the platform hands the container. Each
# target copies its own service's keep file (check.sh step 11 compares each
# service with it). kv-core's also has the off-site copy command kv-backup
# (with the off-site prune, kv-backup-prune, and bash, curl and gnupg, which
# they use), run with `docker exec` (the Scheduled Task); it passes through
# the scrub again itself.
# The image's user is root, which docker exec and health checks run as (they
# hold the container's whole environment until their own scrub has run); the
# service switches to its own user after the scrub (su-exec), and a non-root
# process cannot read a root process's /proc/<pid>/environ.
ARG VALKEY_IMAGE=valkey/valkey:8.1.11-alpine
FROM ${VALKEY_IMAGE} AS base
COPY deploy/valkey/kv-core.conf deploy/valkey/kv-cache.conf deploy/valkey/kv-rt.conf /etc/valkey/
COPY --chmod=0755 deploy/valkey/start.sh /usr/local/bin/kv-start
COPY --chmod=0755 deploy/scripts/env-scrub.sh /usr/local/bin/env-scrub
RUN apk add --no-cache su-exec \
 && install -d -m 0755 /etc/env-scrub
# The image's /data belongs to the valkey user, and a new named volume takes
# that ownership over; the server runs as valkey (su-exec), the image as root.
USER root
WORKDIR /data
EXPOSE 6379
# A health check runs with the container's whole environment: through the scrub.
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=5 \
  CMD ["/usr/local/bin/env-scrub", "sh", "-c", "REDISCLI_AUTH=\"$KV_PASSWORD\" valkey-cli -p 6379 ping | grep -q PONG"]
ENTRYPOINT ["/usr/local/bin/env-scrub", "/sbin/su-exec", "valkey", "tini", "--", "/usr/local/bin/kv-start"]
CMD []

FROM base AS kv-core
RUN apk add --no-cache bash curl gnupg
COPY --chmod=0755 deploy/valkey/kv-backup.sh /usr/local/bin/kv-backup
COPY --chmod=0755 deploy/postgres/backup-prune.sh /usr/local/bin/kv-backup-prune
# The image's own ENV names, which env-scrub keeps (written once every ENV of
# the image is set; the proxy variables a builder passes are not the image's).
RUN /usr/local/bin/env-scrub --image-keep > /etc/env-scrub/image.keep \
 && chmod 0644 /etc/env-scrub/image.keep
COPY --chmod=0644 deploy/env/kv-core.keep /etc/env-scrub/service.keep
CMD []

FROM base AS kv-cache
RUN /usr/local/bin/env-scrub --image-keep > /etc/env-scrub/image.keep \
 && chmod 0644 /etc/env-scrub/image.keep
COPY --chmod=0644 deploy/env/kv-cache.keep /etc/env-scrub/service.keep
CMD []

FROM base AS kv-rt
RUN /usr/local/bin/env-scrub --image-keep > /etc/env-scrub/image.keep \
 && chmod 0644 /etc/env-scrub/image.keep
COPY --chmod=0644 deploy/env/kv-rt.keep /etc/env-scrub/service.keep
CMD []
