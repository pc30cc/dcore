# syntax=docker/dockerfile:1.7
#
# PostgreSQL 17 with PostGIS 3.7, the role and database setup the
# migrations expect (applied on every start, before the container reports
# healthy), the logical backup command `pg-backup` (with its off-site
# prune, pg-backup-prune) and the monthly restore drill of its newest file,
# `pg-restore-drill`. Build context: the repository root.
#
# Starts through env-scrub (deploy/scripts/env-scrub.sh) before the image's
# own entrypoint: the server keeps only the service's variables
# (deploy/env/postgres.keep), the image's ENV names (PGDATA among them) and
# PATH, HOME, HOSTNAME, TERM, whatever else the platform hands the container.
# pg-backup, pg-restore-drill, pg-roles and pg-backup-prune, run with
# `docker exec` (the Scheduled Tasks), pass through it again themselves. The
# image's user is root, which docker exec and health checks run as; the
# server runs as postgres (the base image's entrypoint switches with gosu
# after pg-start), so it cannot read a root process's /proc/<pid>/environ.
ARG POSTGIS_IMAGE=postgis/postgis:17-3.7
FROM ${POSTGIS_IMAGE}

# gnupg encrypts backups; curl uploads them to S3-compatible storage.
# /backups is postgres:dbbackup 2750: the group dbbackup (gid 2468, the same in
# the worker image, whose node user is its other member) reads the finished
# files (pg-backup gives each one that group and 0640) to copy them to the
# storage pool; the setgid bit gives new files the folder's group.
RUN apt-get update \
 && apt-get install -y --no-install-recommends gnupg curl ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && groupadd --gid 2468 dbbackup \
 && usermod -aG dbbackup postgres \
 && install -d -o postgres -g dbbackup -m 2750 /backups

COPY --chmod=0755 deploy/postgres/roles.sh /usr/local/bin/pg-roles
COPY --chmod=0755 deploy/postgres/start.sh /usr/local/bin/pg-start
COPY --chmod=0755 deploy/postgres/backup.sh /usr/local/bin/pg-backup
COPY --chmod=0755 deploy/postgres/backup-prune.sh /usr/local/bin/pg-backup-prune
COPY --chmod=0755 deploy/postgres/restore-drill.sh /usr/local/bin/pg-restore-drill
COPY --chmod=0755 deploy/scripts/env-scrub.sh /usr/local/bin/env-scrub
# The image's own ENV names, which env-scrub keeps (written once every ENV of
# the image is set; the proxy variables a builder passes are not the image's).
RUN install -d -m 0755 /etc/env-scrub \
 && /usr/local/bin/env-scrub --image-keep > /etc/env-scrub/image.keep \
 && chmod 0644 /etc/env-scrub/image.keep
COPY --chmod=0644 deploy/env/postgres.keep /etc/env-scrub/service.keep

STOPSIGNAL SIGINT
USER root
# A health check runs with the container's whole environment: through the scrub.
HEALTHCHECK --interval=10s --timeout=5s --start-period=180s --retries=6 \
  CMD ["/usr/local/bin/env-scrub", "sh", "-c", "test -f /tmp/pg-roles.ok && pg_isready -q -h 127.0.0.1 -U \"${POSTGRES_USER:-postgres}\" -d \"${PG_DATABASE:-app}\""]
ENTRYPOINT ["/usr/local/bin/env-scrub", "pg-start"]
CMD ["postgres"]
