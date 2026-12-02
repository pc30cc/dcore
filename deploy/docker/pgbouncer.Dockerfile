# syntax=docker/dockerfile:1.7
#
# PgBouncer (transaction mode) whose configuration and userlist are written
# from the environment at start into a private directory of the process user
# (deploy/pgbouncer/). Build context: the repository root.
#
# Starts through env-scrub (deploy/scripts/env-scrub.sh): the process keeps
# only the service's variables (deploy/env/pgbouncer.keep), the image's ENV
# names and PATH, HOME, HOSTNAME, TERM, whatever else the platform hands the
# container.
# The image's user is root, which docker exec and health checks run as (they
# hold the container's whole environment until their own scrub has run); the
# service switches to its own user after the scrub (su-exec), and a non-root
# process cannot read a root process's /proc/<pid>/environ.
ARG PGBOUNCER_IMAGE=edoburu/pgbouncer:v1.26.1-p0
FROM ${PGBOUNCER_IMAGE}
COPY deploy/pgbouncer/pgbouncer.ini /etc/pgbouncer/pgbouncer.ini.tpl
COPY --chmod=0755 deploy/pgbouncer/entrypoint.sh /usr/local/bin/pgbouncer-entrypoint
COPY --chmod=0755 deploy/scripts/env-scrub.sh /usr/local/bin/env-scrub
# The image's own ENV names, which env-scrub keeps (written once every ENV of
# the image is set; the proxy variables a builder passes are not the image's).
USER root
RUN apk add --no-cache su-exec \
 && install -d -m 0755 /etc/env-scrub \
 && /usr/local/bin/env-scrub --image-keep > /etc/env-scrub/image.keep \
 && chmod 0644 /etc/env-scrub/image.keep
COPY --chmod=0644 deploy/env/pgbouncer.keep /etc/env-scrub/service.keep
EXPOSE 6432
# pg_isready only needs an answer to the startup packet, not a login. A
# health check runs with the container's whole environment: through the scrub.
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=3 \
  CMD ["/usr/local/bin/env-scrub", "sh", "-c", "pg_isready -q -h 127.0.0.1 -p 6432 -U app_api -d \"${PG_DATABASE:-app}\""]
ENTRYPOINT ["/usr/local/bin/env-scrub", "/sbin/su-exec", "postgres", "/usr/local/bin/pgbouncer-entrypoint"]
CMD []
