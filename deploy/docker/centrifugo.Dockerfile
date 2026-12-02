# syntax=docker/dockerfile:1.7
#
# Centrifugo v6 with the channel configuration of deploy/centrifugo/; the
# secrets, the Redis engine address and the allowed origins come from the
# environment at start (deploy/centrifugo/start.sh). Port 8000: client
# WebSocket (public, /connection/websocket); port 9000: server API and
# /health (internal only). Build context: the repository root.
#
# Starts through env-scrub (deploy/scripts/env-scrub.sh): the process keeps
# only the service's variables (deploy/env/centrifugo.keep), the image's ENV
# names and PATH, HOME, HOSTNAME, TERM, whatever else the platform hands the
# container (Centrifugo would also map any CENTRIFUGO_* variable onto its
# configuration; start.sh removes its own inputs before it starts).
# The image's user is root, which docker exec and health checks run as (they
# hold the container's whole environment until their own scrub has run); the
# service switches to its own user after the scrub (su-exec), and a non-root
# process cannot read a root process's /proc/<pid>/environ.
ARG CENTRIFUGO_IMAGE=centrifugo/centrifugo:v6.10.2
FROM ${CENTRIFUGO_IMAGE}
COPY deploy/centrifugo/config.json /centrifugo/config.json
COPY --chmod=0755 deploy/centrifugo/start.sh /usr/local/bin/centrifugo-start
COPY --chmod=0755 deploy/scripts/env-scrub.sh /usr/local/bin/env-scrub
# The image's own ENV names, which env-scrub keeps (written once every ENV of
# the image is set; the proxy variables a builder passes are not the image's).
USER root
RUN apk add --no-cache su-exec \
 && install -d -m 0755 /etc/env-scrub \
 && /usr/local/bin/env-scrub --image-keep > /etc/env-scrub/image.keep \
 && chmod 0644 /etc/env-scrub/image.keep
COPY --chmod=0644 deploy/env/centrifugo.keep /etc/env-scrub/service.keep
EXPOSE 8000 9000
# A health check runs with the container's whole environment: through the scrub.
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
  CMD ["/usr/local/bin/env-scrub", "wget", "-q", "-O", "/dev/null", "http://127.0.0.1:9000/health"]
ENTRYPOINT ["/usr/local/bin/env-scrub", "/sbin/su-exec", "centrifugo", "/usr/local/bin/centrifugo-start"]
CMD []
