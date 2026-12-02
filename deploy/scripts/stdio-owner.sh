#!/bin/sh
# Start step of the nginx images, as root, after env-scrub and before su-exec
# switches to nginx's user: gives the container's stdout and stderr to that
# user, then runs the rest of its command line.
#
#   stdio-owner USER COMMAND [ARG ...]
#
# With the image's user root (the user of docker exec and health checks), the
# runtime leaves the container's stdio pipes to root, mode 0600, and nginx,
# whose logs are links to /dev/stdout and /dev/stderr, could not open them
# as its own user. Only pipes are given; a terminal or a file is left as it is.
set -eu

[ "$#" -ge 2 ] || {
  echo "stdio-owner: usage: stdio-owner USER COMMAND [ARG ...]" >&2
  exit 64
}
user=$1
shift
case $user in
  '' | root | 0 | root:* | 0:*)
    echo "stdio-owner: the user must not be root" >&2
    exit 64
    ;;
esac
for fd in 1 2; do
  if [ -p "/proc/self/fd/$fd" ]; then
    chown "$user" "/proc/self/fd/$fd"
  fi
done
exec "$@"
