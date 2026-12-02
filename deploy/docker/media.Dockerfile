# syntax=docker/dockerfile:1.7
#
# Media origin in front of the bundled object store: nginx with njs checks
# each link's signature (deploy/media/verify.js) before it fetches the
# object. A CDN may sit in front of it. Build context: the repository root.
#
# Starts through env-scrub (deploy/scripts/env-scrub.sh) before the image's
# own entrypoint: the process keeps only the media service's variables
# (deploy/env/media.keep), the image's ENV names and PATH, HOME, HOSTNAME,
# TERM, whatever else the platform hands the container. The image's user is
# root (the base's is 101), which docker exec and health checks run as;
# nginx and its start scripts switch to the nginx user (101) after the scrub
# (su-exec), so they cannot read the environment of a probe that has not
# been scrubbed yet. stdio-owner (deploy/scripts/stdio-owner.sh) first gives
# the container's stdout and stderr, nginx's logs, to that user.
ARG NGINX_IMAGE=nginxinc/nginx-unprivileged:1.30.6-alpine
FROM ${NGINX_IMAGE}
COPY deploy/media/nginx.conf /etc/nginx/nginx.conf
COPY deploy/media/media.conf.template /etc/nginx/media.conf.template
COPY deploy/media/verify.js /etc/nginx/njs/verify.js
COPY --chmod=0755 deploy/media/media-runtime.sh /docker-entrypoint.d/40-media-runtime.sh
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
COPY --chmod=0644 deploy/env/media.keep /etc/env-scrub/service.keep
EXPOSE 8080
# A health check runs with the container's whole environment: through the scrub.
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD ["/usr/local/bin/env-scrub", "wget", "-q", "-O", "/dev/null", "http://127.0.0.1:8080/healthz"]
# A new ENTRYPOINT clears the base image's CMD: it is given again.
ENTRYPOINT ["/usr/local/bin/env-scrub", "/usr/local/bin/stdio-owner", "nginx", "/sbin/su-exec", "nginx", "/docker-entrypoint.sh"]
CMD ["nginx", "-g", "daemon off;"]
