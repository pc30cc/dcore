# syntax=docker/dockerfile:1.7
#
# One-shot set-up job of the bundled object store (deploy/storage/bootstrap.sh).
# Build context: the repository root.
#
# Starts through env-scrub (deploy/scripts/env-scrub.sh): the job keeps only
# the minio-init service's variables (deploy/env/minio-init.keep), the
# image's ENV names and PATH, HOME, HOSTNAME, TERM, whatever else the platform
# hands the container. The image's user is root, which docker exec runs as;
# the job switches to 65534 after the scrub (coreutils' chroot --userspec), so
# it cannot read a root process's /proc/<pid>/environ.
ARG MC_IMAGE=pgsty/mc:RELEASE.2026-10-26T00-00-00Z
FROM ${MC_IMAGE}
COPY --chmod=0755 deploy/storage/bootstrap.sh /usr/local/bin/storage-bootstrap
COPY --chmod=0755 deploy/scripts/env-scrub.sh /usr/local/bin/env-scrub
# The image's own ENV names, which env-scrub keeps (written once every ENV of
# the image is set; the proxy variables a builder passes are not the image's).
RUN install -d -m 0755 /etc/env-scrub \
 && /usr/local/bin/env-scrub --image-keep > /etc/env-scrub/image.keep \
 && chmod 0644 /etc/env-scrub/image.keep
COPY --chmod=0644 deploy/env/minio-init.keep /etc/env-scrub/service.keep
USER root
ENTRYPOINT ["/usr/local/bin/env-scrub", "/usr/sbin/chroot", "--userspec=65534:65534", "--skip-chdir", "/", "/bin/sh", "/usr/local/bin/storage-bootstrap"]
