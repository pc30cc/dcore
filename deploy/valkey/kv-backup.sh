#!/usr/bin/env bash
# Off-site copy of kv-core, run inside the kv-core container (a scheduled
# task, or by hand):
#
#   kv-backup
#
# A snapshot of the instance (valkey-cli --rdb) into a private temporary
# folder (kv-backup.XXXXXX in TMPDIR, default /tmp), encrypted with
# BACKUP_PASSPHRASE (OpenPGP symmetric, AES-256, the parameters pg-backup
# uses) and uploaded with AWS Signature V4 to KV_BACKUP_S3_URL
# (https://<endpoint>/<bucket>/<prefix>, a prefix of its own) as
# kv_core-<UTC stamp>.dump.gpg. The key pair comes from one source: its own,
# KV_BACKUP_S3_ACCESS_KEY_ID and KV_BACKUP_S3_SECRET_ACCESS_KEY with
# KV_BACKUP_S3_REGION, when both keys are set; pg-backup's BACKUP_S3_* pair
# and region when neither key nor that region is set; anything in between is
# refused as off-site settings (64) before the snapshot. The upload gives up
# when under 1 KiB/s for 2 minutes, or after an hour (a 2 GB snapshot, the
# instance's cap, needs under 0.6 MB/s, and the next day's run never meets
# this one). After a successful upload the copies of that prefix older than
# 7 days are removed by the off-site prune's own rules
# (kv-backup-prune, deploy/postgres/backup-prune.sh in the repository: never
# the copy just written, never a key of another shape; 75 when the bucket
# keeps versions or locks objects). The off-site settings are checked by the
# same rules (--check) before the snapshot. The snapshot and the encrypted
# file are deleted however the run ends: no local copy is kept (the
# append-only file is the local one).
#
# One run at a time: a second one while another holds the lock exits 75 and
# records nothing. The run that holds it first removes the temporary folders
# a stopped run left (kv-backup.* in TMPDIR). BACKUP_PASSPHRASE and the S3
# settings are no longer exported once read: gpg gets the passphrase through
# a file descriptor, curl the keys through its config on stdin, the prune
# its settings by name for its own run.
#
# KV_BACKUP_S3_URL empty: nothing is written or uploaded, and the run says
# so (exit 0).
#
# Each run, past the scrub and the lock, leaves its outcome in the kv-core hash
# <REDIS_KEY_PREFIX>ops:kvbackup (no TTL, replaced whole by each run):
# `outcome` done, not_set_up, not_written (the settings refused, the
# snapshot or the encryption failed), offsite_settings (the off-site
# settings cannot be used: 64), upload_failed, offsite_kept (uploaded,
# nothing pruned: 75) or prune_failed; `at`, when the run ended (epoch ms);
# `size`, the encrypted file in bytes, once one was written. Never a URL, a
# key or a file name. A record that fails prints "kv-backup: run not
# recorded"; the run keeps its own exit status.
#
# KV_PORT stands in for the instance's port (6379): a switch for the tests'
# own keep files, as BACKUP_ALLOW_HTTP is for the prune. Neither is a
# variable of the kv-core service, so on a stack env-scrub removes them.
set -Eeuo pipefail

# Through the image's start step first: docker exec (the Scheduled Task, a
# shell) runs this with the container's whole environment, and env-scrub
# keeps only the kv-core service's variables. The marker is an argument, so
# no variable can skip it (the repository's copy of the scrub when run from a
# checkout).
if [ "${1:-}" != --scrubbed ]; then
  scrub=/usr/local/bin/env-scrub
  [ -r "$scrub" ] || scrub="$(dirname "$0")/../scripts/env-scrub.sh"
  exec /bin/sh "$scrub" "$BASH" "$0" --scrubbed "$@"
fi
shift

export LC_ALL=C
name=kv_core
port="${KV_PORT:-6379}"
prefix="${REDIS_KEY_PREFIX:-app:}"
export REDISCLI_AUTH="${KV_PASSWORD:-}"

# One run at a time (the lock is this file, held until the run and its
# children end); then the temporary folders a stopped run left.
if command -v flock > /dev/null 2>&1; then
  exec 9< "$0"
  if ! flock -n 9; then
    echo "kv-backup: another copy is running" >&2
    exit 75
  fi
fi
tmp="${TMPDIR:-/tmp}"
for stale in "$tmp"/kv-backup.??????; do
  if [ -d "$stale" ] && [ ! -L "$stale" ]; then rm -rf -- "$stale"; fi
done

# The settings, then out of the environment: children get what each needs.
url="${KV_BACKUP_S3_URL:-}"
passphrase="${BACKUP_PASSPHRASE:-}"
own_id="${KV_BACKUP_S3_ACCESS_KEY_ID:-}"
own_secret="${KV_BACKUP_S3_SECRET_ACCESS_KEY:-}"
own_region="${KV_BACKUP_S3_REGION:-}"
shared_id="${BACKUP_S3_ACCESS_KEY_ID:-}"
shared_secret="${BACKUP_S3_SECRET_ACCESS_KEY:-}"
shared_region="${BACKUP_S3_REGION:-}"
export -n BACKUP_PASSPHRASE
for setting in $(compgen -e); do
  case "$setting" in BACKUP_S3_* | KV_BACKUP_S3_*) export -n "$setting" ;; esac
done

# The run's record (see the header): where the run stopped, read when it
# exits. The trap never changes the exit status.
outcome=not_written
size=''
work=''
# KEYS[1] the hash; ARGV its fields and values. Replaces the hash whole.
RECORD="redis.call('DEL', KEYS[1]) redis.call('HSET', KEYS[1], unpack(ARGV)) return 1"
record_run() {
  local status=$? at answer
  set +eu
  [ -z "$work" ] || rm -rf "$work"
  at="${EPOCHREALTIME/./}"
  at=$((at / 1000))
  fields=(outcome "$outcome" at "$at")
  case "$size" in '' | *[!0-9]*) ;; *) fields+=(size "$size") ;; esac
  if [[ "$prefix" =~ ^[a-z0-9][a-z0-9:_-]{0,31}:$ ]]; then
    answer="$(valkey-cli -h 127.0.0.1 -p "$port" EVAL "$RECORD" 1 "${prefix}ops:kvbackup" "${fields[@]}" 2> /dev/null)"
  else
    answer=''
  fi
  [ "$answer" = 1 ] || echo "kv-backup: run not recorded" >&2
  exit "$status"
}
trap record_run EXIT

if [ -z "$url" ]; then
  outcome=not_set_up
  echo "kv-backup: KV_BACKUP_S3_URL is not set: nothing written or uploaded"
  exit 0
fi
if [ "${#passphrase}" -lt 20 ]; then
  echo "kv-backup: BACKUP_PASSPHRASE must be set (at least 20 characters)" >&2
  exit 64
fi

# The key pair and its region from one source.
keys_named=''
if [ -n "$own_id" ] && [ -n "$own_secret" ]; then
  key_id="$own_id"
  secret="$own_secret"
  region="$own_region"
  keys_named=KV_
elif [ -z "$own_id" ] && [ -z "$own_secret" ] && [ -z "$own_region" ]; then
  key_id="$shared_id"
  secret="$shared_secret"
  region="$shared_region"
else
  outcome=offsite_settings
  echo "kv-backup: KV_BACKUP_S3_ACCESS_KEY_ID, KV_BACKUP_S3_SECRET_ACCESS_KEY and KV_BACKUP_S3_REGION are its own key pair: set both keys, or none of the three to use BACKUP_S3_*" >&2
  echo "kv-backup: nothing written: the off-site settings above cannot be used" >&2
  exit 64
fi
region="${region:-us-east-1}"

work="$(umask 077 && mktemp -d "$tmp/kv-backup.XXXXXX")"
here="$(dirname "$0")"
prune="$here/kv-backup-prune"
[ -e "$prune" ] || prune="$here/../postgres/backup-prune.sh"

# The prune, with this copy's settings under the names it reads: its rules,
# a fixed 7 days, this instance's own file names. Its lines name this
# script's variables (the keys by the source they came from).
prune() {
  local status=0
  BACKUP_S3_URL="$url" BACKUP_S3_ACCESS_KEY_ID="$key_id" BACKUP_S3_SECRET_ACCESS_KEY="$secret" \
    BACKUP_S3_REGION="$region" BACKUP_KEEP_DAYS=7 PG_DATABASE="$name" \
    "$BASH" "$prune" --scrubbed "$@" > "$work/prune.out" 2> "$work/prune.err" || status=$?
  relabel < "$work/prune.out"
  relabel < "$work/prune.err" >&2
  return "$status"
}
relabel() {
  sed -E -e 's/^pg-backup: /kv-backup: /' -e 's/(^|[^A-Z_])BACKUP_S3_URL/\1KV_BACKUP_S3_URL/g' \
    -e "s/(^|[^A-Z_])BACKUP_S3_(ACCESS|SECRET|REGION)/\\1${keys_named}BACKUP_S3_\\2/g"
}

# The off-site settings, by the prune's rules, before anything is written.
status=0
prune --check || status=$?
if [ "$status" -ne 0 ]; then
  outcome=offsite_settings
  echo "kv-backup: nothing written: the off-site settings above cannot be used" >&2
  exit "$status"
fi

umask 077
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
file="$work/$name-$stamp.dump.gpg"
if ! valkey-cli -h 127.0.0.1 -p "$port" --rdb "$work/snapshot.rdb" > /dev/null 2> "$work/rdb.err"; then
  sed -n '1,3p' "$work/rdb.err" | sed 's/^/kv-backup: /' >&2
  echo "kv-backup: the snapshot failed" >&2
  exit 1
fi
magic="$(head -c 6 "$work/snapshot.rdb" 2> /dev/null | tr -dc 'A-Z')" || magic=''
case "$magic" in
  REDIS* | VALKEY) ;;
  *)
    echo "kv-backup: the snapshot is not an RDB file" >&2
    exit 1
    ;;
esac
# The passphrase goes through a file descriptor, never the command line.
gpg --batch --yes --quiet --no-tty --pinentry-mode loopback --no-symkey-cache --passphrase-fd 3 \
  --symmetric --cipher-algo AES256 --s2k-digest-algo SHA512 --s2k-count 65011712 \
  --compress-algo none --output "$file" "$work/snapshot.rdb" 3<<< "$passphrase"
rm -f "$work/snapshot.rdb"
size="$(stat -c %s "$file")"
echo "kv-backup: snapshot encrypted ($size bytes)"

outcome=upload_failed
target="${url%/}/$(basename "$file")"
# The credentials reach curl through a config on stdin, not its arguments.
printf 'user = "%s:%s"\n' "$key_id" "$secret" \
  | curl --fail --silent --show-error --config - \
      --aws-sigv4 "aws:amz:$region:s3" \
      --header "x-amz-content-sha256: UNSIGNED-PAYLOAD" \
      --connect-timeout 20 --speed-limit 1024 --speed-time 120 --max-time 3600 \
      --upload-file "$file" "$target"
rm -f "$file"
echo "kv-backup: uploaded $(basename "$file")"

# The copies older than 7 days, never the one just written.
status=0
prune "$(basename "$file")" || status=$?
case "$status" in
  0) outcome=done ;;
  75) outcome=offsite_kept ;;
  *) outcome=prune_failed ;;
esac
exit "$status"
