# syntax=docker/dockerfile:1.7
#
# LiveKit server whose configuration (deploy/livekit/livekit.yaml) is filled
# from the environment at start (deploy/livekit/start.sh). Build context: the
# repository root.
#
# Starts through env-scrub (deploy/scripts/env-scrub.sh): the process keeps
# only the service's variables (deploy/env/livekit.keep), the image's ENV
# names and PATH, HOME, HOSTNAME, TERM, whatever else the platform hands the
# container.
# The image's user is root, which docker exec and health checks run as (they
# hold the container's whole environment until their own scrub has run); the
# service switches to its own user after the scrub (su-exec), and a non-root
# process cannot read a root process's /proc/<pid>/environ.
ARG LIVEKIT_IMAGE=livekit/livekit-server:v1.13.11
FROM ${LIVEKIT_IMAGE}
COPY deploy/livekit/livekit.yaml /etc/livekit/livekit.yaml.tpl
COPY --chmod=0755 deploy/livekit/start.sh /usr/local/bin/livekit-start
COPY --chmod=0755 deploy/scripts/env-scrub.sh /usr/local/bin/env-scrub
# The image's own ENV names, which env-scrub keeps (written once every ENV of
# the image is set; the proxy variables a builder passes are not the image's).
RUN apk add --no-cache su-exec \
 && install -d -m 0755 /etc/env-scrub \
 && /usr/local/bin/env-scrub --image-keep > /etc/env-scrub/image.keep \
 && chmod 0644 /etc/env-scrub/image.keep
COPY --chmod=0644 deploy/env/livekit.keep /etc/env-scrub/service.keep
# The server runs unprivileged (65534, su-exec): every port it binds is above
# 1024. The image's user is root (see above).
USER root
EXPOSE 7880
# A health check runs with the container's whole environment: through the scrub.
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=3 \
  CMD ["/usr/local/bin/env-scrub", "wget", "-q", "-O", "/dev/null", "http://127.0.0.1:7880/"]
ENTRYPOINT ["/usr/local/bin/env-scrub", "/sbin/su-exec", "65534:65534", "/usr/local/bin/livekit-start"]
CMD []
