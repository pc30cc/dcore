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
# Each run, however it ends once past the scrub below, leaves one row in the
# table backup_runs of PG_DATABASE (migration 0061), written by an EXIT trap
# from where the run stopped: 0 done; 1 no backup written (the settings
# refused, the dump or the encryption failed); 2 written, the upload failed;
# 3 written, the off-site settings cannot be used (the 64 above); 4 written
# and uploaded, nothing pruned (the 75 above); 5 written, a prune ended with
# another failure (the off-site one, or the removal of the old local copies).
# With it: when the run started, the encrypted file's size, whether the file
# went off-site (not set up, uploaded, not uploaded) and BACKUP_KEEP_DAYS
# (none when the settings were refused); never a file name, URL, key or
# host. One psql statement over the socket as POSTGRES_USER, under a
# statement_timeout of 5 s, inserts it and deletes the rows older than 90
# days. A record that fails (a database without the table, a timeout) prints
# "pg-backup: run not recorded"; the run keeps its own exit status.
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

# The run's record (see the header): where the run stopped, read when it
# exits. The trap never changes the exit status.
started="$(date -u +%s)"
size=''
uploaded=0
offsite_status=0
prune_status=0
recorded_keep_days=''
record_run() {
  local status=$? outcome offsite statement
  set +eu
  if [ -z "$size" ]; then outcome=1
  elif [ -n "${BACKUP_S3_URL:-}" ] && [ "$offsite_status" -ne 0 ]; then outcome=3
  elif [ -n "${BACKUP_S3_URL:-}" ] && [ "$uploaded" -ne 1 ]; then outcome=2
  elif [ "$prune_status" -eq 75 ]; then outcome=4
  elif [ "$prune_status" -ne 0 ] || [ "$status" -ne 0 ]; then outcome=5
  else outcome=0
  fi
  if [ -z "${BACKUP_S3_URL:-}" ]; then offsite=0
  elif [ "$uploaded" -eq 1 ]; then offsite=1
  else offsite=2
  fi
  # Numbers only (the clock, stat and the checked keep days), or NULL.
  case "$started" in '' | *[!0-9]*) started="$(date -u +%s)" ;; esac
  case "$size" in '' | *[!0-9]*) size=NULL ;; esac
  case "$recorded_keep_days" in '' | *[!0-9]*) recorded_keep_days=NULL ;; esac
  statement="WITH gone AS (DELETE FROM public.backup_runs WHERE finished_at < now() - interval '90 days')
    INSERT INTO public.backup_runs (started_at, outcome, size_bytes, offsite, keep_days)
    VALUES (to_timestamp($started), $outcome, $size, $offsite, $recorded_keep_days)"
  if ! PGOPTIONS='-c statement_timeout=5s' PGCONNECT_TIMEOUT=5 \
      psql --no-psqlrc --quiet --no-password --set ON_ERROR_STOP=1 \
        --host "${PGHOST_SOCKET:-/var/run/postgresql}" --username "${POSTGRES_USER:-postgres}" \
        --dbname "$db" --command "$statement" > /dev/null; then
    echo "pg-backup: run not recorded" >&2
  fi
  exit "$status"
}
trap record_run EXIT

dir="${BACKUP_DIR:-/backups}"
keep_days="${BACKUP_KEEP_DAYS:-14}"
# Read once, then no longer exported: gpg gets it through a file descriptor.
passphrase="${BACKUP_PASSPHRASE:-}"
export -n BACKUP_PASSPHRASE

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
recorded_keep_days=$keep_days

# The off-site settings, by the prune's rules, before anything is dumped or
# uploaded (one signed read; an endpoint that does not answer is left to the upload).
here="$(dirname "$0")"
prune="$here/pg-backup-prune"
[ -e "$prune" ] || prune="$here/backup-prune.sh"
if [ -n "${BACKUP_S3_URL:-}" ]; then
  "$BASH" "$prune" --check || offsite_status=$?
fi

mkdir -p "$dir"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
file="$dir/$db-$stamp.dump.gpg"
# Written under a temporary name and renamed once the encryption ended: a file of the final form is whole (a reader
# of the folder takes only that form).
partial="$file.part"

umask 077
# The passphrase goes through a file descriptor, never the command line.
pg_dump --host "${PGHOST_SOCKET:-/var/run/postgresql}" --username "${POSTGRES_USER:-postgres}" \
    --dbname "$db" --format custom --compress 6 --no-password \
  | gpg --batch --yes --quiet --no-tty --pinentry-mode loopback --no-symkey-cache --passphrase-fd 3 \
      --symmetric --cipher-algo AES256 --s2k-digest-algo SHA512 --s2k-count 65011712 \
      --compress-algo none --output "$partial" 3<<<"$passphrase"
# The worker (group dbbackup) reads the finished file to copy it to the storage pool's stores: its group and mode are
# set before the rename, so a file of the final form is always readable there. A failure leaves the backup itself
# whole (the worker then reports that it cannot read it).
if ! { chgrp dbbackup "$partial" && chmod 0640 "$partial"; }; then
  echo "pg-backup: the file's group could not be set to dbbackup; the storage pool cannot copy it" >&2
fi
mv "$partial" "$file"
size="$(stat -c %s "$file")"
echo "pg-backup: wrote $file ($size bytes)"

if [ -n "${BACKUP_S3_URL:-}" ] && [ "$offsite_status" -ne 0 ]; then
  echo "pg-backup: not uploaded off-site: the settings above cannot be used" >&2
  prune_status=$offsite_status
elif [ -n "${BACKUP_S3_URL:-}" ]; then
  region="${BACKUP_S3_REGION:-us-east-1}"
  target="${BACKUP_S3_URL%/}/$(basename "$file")"
  # The credentials reach curl through a config on stdin, not its arguments.
  # A stalled upload (under 1 KiB/s for 2 minutes) gives up.
  printf 'user = "%s:%s"\n' "$BACKUP_S3_ACCESS_KEY_ID" "$BACKUP_S3_SECRET_ACCESS_KEY" \
    | curl --fail --silent --show-error --config - \
        --aws-sigv4 "aws:amz:$region:s3" \
        --header "x-amz-content-sha256: UNSIGNED-PAYLOAD" \
        --speed-limit 1024 --speed-time 120 \
        --upload-file "$file" "$target"
  uploaded=1
  echo "pg-backup: uploaded to ${target%%\?*}"
  # The off-site copies older than keep_days, never the one just written.
  "$BASH" "$prune" "$(basename "$file")" || prune_status=$?
fi

# Older than keep_days days, to the minute (as the off-site copies).
find "$dir" -maxdepth 1 -type f -name "$db-*.dump.gpg" -mmin +"$((keep_days * 1440))" -print -delete \
  | sed 's/^/pg-backup: removed /'
find "$dir" -maxdepth 1 -type f \( -name '*.part' -o -name '*.partial' \) -mmin +360 -delete
exit "$prune_status"
