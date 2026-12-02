#!/bin/sh
# Start step of the bundled object store, after env-scrub and before the
# server switches to its own user (chroot --userspec): as root, gives the data
# directory to that user, then runs the rest of its command line.
#
#   storage-data-owner UID:GID DIR COMMAND [ARG ...]
#
# A volume that a server running as root wrote holds root's files. Only a DIR
# that does not belong to UID:GID yet is walked: its entries first and DIR
# itself last, so a walk cut short is done again at the next start. Symbolic
# links are changed themselves, never followed.
set -eu

fail() {
  echo "storage-data-owner: $*" >&2
  exit 64
}

[ "$#" -ge 3 ] || fail "usage: storage-data-owner UID:GID DIR COMMAND [ARG ...]"
owner=$1
dir=$2
shift 2
case $owner in
  *:*) ;;
  *) fail "the owner must be UID:GID" ;;
esac
case $owner in
  :* | *: | *:*:* | *[!0123456789:]*) fail "the owner must be UID:GID (numbers)" ;;
esac
[ "${owner%%:*}" -ne 0 ] || fail "the owner must not be root"
[ -d "$dir" ] || fail "$dir is not a directory"

if [ "$(stat -c %u:%g "$dir")" != "$owner" ]; then
  for entry in "$dir"/* "$dir"/.[!.]* "$dir"/..?*; do
    if [ -e "$entry" ] || [ -L "$entry" ]; then
      chown -R -h "$owner" "$entry"
    fi
  done
  chown -h "$owner" "$dir"
  echo "storage-data-owner: $dir now belongs to $owner"
fi
exec "$@"
