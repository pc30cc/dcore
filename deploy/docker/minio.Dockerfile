# syntax=docker/dockerfile:1.7
#
# The bundled object store: the pinned MinIO image, started through env-scrub
# (deploy/scripts/env-scrub.sh) before its own entrypoint, so the server keeps
# only the minio service's variables (deploy/env/minio.keep), the image's ENV
# names and PATH, HOME, HOSTNAME, TERM, whatever else the platform hands the
# container (it is public through the proxy). The base has a shell and env,
# which is all env-scrub uses at start. Build context: the repository root.
#
# The image's user is root, which docker exec and health checks run as (they
# hold the container's whole environment until their own scrub has run). The
# server runs as 1000:1000, so it cannot read a root process's
# /proc/<pid>/environ: after the scrub, storage-data-owner
# (deploy/storage/data-owner.sh) gives /data to that user (a volume a root
# server wrote, once) and coreutils' chroot --userspec switches to it.
ARG MINIO_IMAGE=pgsty/minio:RELEASE.2026-08-04T00-00-00Z
FROM ${MINIO_IMAGE}
COPY --chmod=0755 deploy/scripts/env-scrub.sh /usr/local/bin/env-scrub
COPY --chmod=0755 deploy/storage/data-owner.sh /usr/local/bin/storage-data-owner
# /data belongs to the server's user, and a new named volume takes that
# ownership over. The image's own ENV names, which env-scrub keeps (written
# once every ENV of the image is set; the proxy variables a builder passes are
# not the image's).
RUN install -d -o 1000 -g 1000 -m 0755 /data \
 && install -d -m 0755 /etc/env-scrub \
 && /usr/local/bin/env-scrub --image-keep > /etc/env-scrub/image.keep \
 && chmod 0644 /etc/env-scrub/image.keep
COPY --chmod=0644 deploy/env/minio.keep /etc/env-scrub/service.keep
USER root
EXPOSE 9000
# A health check runs with the container's whole environment: through the scrub.
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=5 \
  CMD ["/usr/local/bin/env-scrub", "curl", "-fsS", "-o", "/dev/null", "http://127.0.0.1:9000/minio/health/live"]
# A new ENTRYPOINT clears the base image's CMD: it is given again (compose's
# command replaces it).
ENTRYPOINT ["/usr/local/bin/env-scrub", "/usr/local/bin/storage-data-owner", "1000:1000", "/data", "/usr/sbin/chroot", "--userspec=1000:1000", "--skip-chdir", "/", "/usr/bin/docker-entrypoint.sh"]
CMD ["minio"]
