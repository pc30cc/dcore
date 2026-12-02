#!/usr/bin/env bash
# Logical backup of the application database, run inside the PostgreSQL
# container (a scheduled task, or by hand):
#
#   pg-backup
#
# pg_dump in custom format, encrypted with BACKUP_PASSPHRASE (OpenPGP
# symmetric, AES-256), written to BACKUP_DIR (a volume; default /backups),
# copies older than BACKUP_KEEP_DAYS days (default 14) removed. When
# BACKUP_S3_URL is set (https://<endpoint>/<bucket>/<prefix>), the encrypted
# file is also uploaded there with AWS Signature V4 (BACKUP_S3_ACCESS_KEY_ID,
# BACKUP_S3_SECRET_ACCESS_KEY, BACKUP_S3_REGION): the copy off this server.
# After a successful upload the off-site copies older than BACKUP_KEEP_DAYS
# are removed too (pg-backup-prune, backup-prune.sh in the repository): the
# same age everywhere, the one the admin panel names. Its status is the run's
# (75: the bucket keeps versions or locks objects, so nothing was pruned).
# The off-site settings are checked by the prune's own rules (pg-backup-prune
# --check) before the dump: settings it cannot use (an http:// URL, no bucket,
# a missing key, a URL that is not path style, which one read of the bucket's
# versioning shows) are named and the run ends with 64 once the local copy is
# written and the old local copies removed, with nothing uploaded.
#
# Restore (the passphrase is asked on the terminal):
#   gpg --pinentry-mode loopback --decrypt <file> | pg_restore -U postgres -d <database> --clean --if-exists
# This is a daily
# logical copy; point-in-time recovery needs WAL
# archiving, which this image does not configure.
set -Eeuo pipefail

# Through the image's start step first: docker exec (the Scheduled Task, a
# shell) runs this with the container's whole environment, and env-scrub
# keeps only the postgres service's variables. The marker is an argument, so
# no variable can skip it (the repository's copy of the scrub when run from a
# checkout).
if [ "${1:-}" != --scrubbed ]; then
  scrub=/usr/local/bin/env-scrub
  [ -r "$scrub" ] || scrub="$(dirname "$0")/../scripts/env-scrub.sh"
  exec /bin/sh "$scrub" "$BASH" "$0" --scrubbed "$@"
fi
shift

db="${PG_DATABASE:-app}"
dir="${BACKUP_DIR:-/backups}"
keep_days="${BACKUP_KEEP_DAYS:-14}"
passphrase="${BACKUP_PASSPHRASE:-}"

if [ "${#passphrase}" -lt 20 ]; then
  echo "pg-backup: BACKUP_PASSPHRASE must be set (at least 20 characters)" >&2
  exit 64
fi
case "$keep_days" in '' | *[!0-9]* | ?????*) echo "pg-backup: BACKUP_KEEP_DAYS must be a number of days (1-3650)" >&2; exit 64 ;; esac
keep_days=$((10#$keep_days))
if [ "$keep_days" -lt 1 ] || [ "$keep_days" -gt 3650 ]; then
  echo "pg-backup: BACKUP_KEEP_DAYS must be a number of days (1-3650)" >&2
  exit 64
fi

# The off-site settings, by the prune's rules, before anything is dumped or
# uploaded (one signed read; an endpoint that does not answer is left to the upload).
here="$(dirname "$0")"
prune="$here/pg-backup-prune"
[ -e "$prune" ] || prune="$here/backup-prune.sh"
offsite_status=0
if [ -n "${BACKUP_S3_URL:-}" ]; then
  "$BASH" "$prune" --check || offsite_status=$?
fi

mkdir -p "$dir"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
file="$dir/$db-$stamp.dump.gpg"
partial="$file.partial"

umask 077
# The passphrase goes through a file descriptor, never the command line.
pg_dump --host "${PGHOST_SOCKET:-/var/run/postgresql}" --username "${POSTGRES_USER:-postgres}" \
    --dbname "$db" --format custom --compress 6 --no-password \
  | gpg --batch --yes --quiet --no-tty --pinentry-mode loopback --passphrase-fd 3 \
      --symmetric --cipher-algo AES256 --s2k-digest-algo SHA512 --s2k-count 65011712 \
      --compress-algo none --output "$partial" 3<<<"$passphrase"
mv "$partial" "$file"
size="$(stat -c %s "$file")"
echo "pg-backup: wrote $file ($size bytes)"

prune_status=0
if [ -n "${BACKUP_S3_URL:-}" ] && [ "$offsite_status" -ne 0 ]; then
  echo "pg-backup: not uploaded off-site: the settings above cannot be used" >&2
  prune_status=$offsite_status
elif [ -n "${BACKUP_S3_URL:-}" ]; then
  region="${BACKUP_S3_REGION:-us-east-1}"
  target="${BACKUP_S3_URL%/}/$(basename "$file")"
  # The credentials reach curl through a config on stdin, not its arguments.
  printf 'user = "%s:%s"\n' "$BACKUP_S3_ACCESS_KEY_ID" "$BACKUP_S3_SECRET_ACCESS_KEY" \
    | curl --fail --silent --show-error --config - \
        --aws-sigv4 "aws:amz:$region:s3" \
        --header "x-amz-content-sha256: UNSIGNED-PAYLOAD" \
        --upload-file "$file" "$target"
  echo "pg-backup: uploaded to ${target%%\?*}"
  # The off-site copies older than keep_days, never the one just written.
  "$BASH" "$prune" "$(basename "$file")" || prune_status=$?
fi

# Older than keep_days days, to the minute (as the off-site copies).
find "$dir" -maxdepth 1 -type f -name "$db-*.dump.gpg" -mmin +"$((keep_days * 1440))" -print -delete \
  | sed 's/^/pg-backup: removed /'
find "$dir" -maxdepth 1 -type f -name '*.partial' -mmin +360 -delete
exit "$prune_status"
