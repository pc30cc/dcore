#!/usr/bin/env bash
# Entrypoint of the PostgreSQL container. Runs the image's own entrypoint
# (first-time initdb, then the server) as a child, waits until the real
# server accepts TCP connections (the temporary server of a first start
# listens on the socket only), applies roles.sh, and only then marks the
# container ready for the health check. Stop signals go to the server.
# The server and pg-roles start without the backups' passphrase and the
# off-site settings (BACKUP_PASSPHRASE, BACKUP_S3_*, KV_BACKUP_S3_*):
# pg-backup and pg-restore-drill, run with docker exec, get them from the
# container's configuration.
set -Eeuo pipefail

ready_marker=/tmp/pg-roles.ok
rm -f "$ready_marker"

# The backups' volume as the image makes it (a volume first written by an older
# image is postgres:postgres 0700, its files root:root 0600): the folder
# dbbackup 2750, its finished backups dbbackup 0640, so the worker (group
# dbbackup) can read them. A failure here never keeps the server from starting.
backup_dir="${BACKUP_DIR:-/backups}"
if [ -d "$backup_dir" ]; then
  if ! { chgrp dbbackup "$backup_dir" && chmod 2750 "$backup_dir" \
    && find "$backup_dir" -maxdepth 1 -type f -name '*.dump.gpg' -exec chgrp dbbackup {} + -exec chmod 0640 {} +; }; then
    echo "start.sh: the backups' folder could not be given to the group dbbackup; the storage pool cannot copy them" >&2
  fi
fi

for name in $(compgen -e); do
  case "$name" in BACKUP_PASSPHRASE | BACKUP_S3_* | KV_BACKUP_S3_*) unset "$name" ;; esac
done

docker-entrypoint.sh "$@" &
server_pid=$!

forward() {
  kill -s "$1" "$server_pid" 2>/dev/null || true
}
trap 'forward INT' INT
trap 'forward TERM' TERM
trap 'forward QUIT' QUIT

(
  for _ in $(seq 1 600); do
    if pg_isready -q -h 127.0.0.1 -p "${PGPORT:-5432}" -U "${POSTGRES_USER:-postgres}"; then
      if /usr/local/bin/pg-roles; then
        touch "$ready_marker"
        exit 0
      fi
    fi
    sleep 1
  done
  echo "start.sh: roles were not applied within 10 minutes; the container stays unhealthy" >&2
) &
sync_pid=$!

set +e
wait "$server_pid"
status=$?
# A trapped signal interrupts wait before the server has stopped.
while kill -0 "$server_pid" 2>/dev/null; do
  wait "$server_pid"
  status=$?
done
kill "$sync_pid" 2>/dev/null
exit "$status"
