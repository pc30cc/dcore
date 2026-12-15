#!/usr/bin/env bash
# Restore drill of the application database, run inside the PostgreSQL
# container (a scheduled task, or by hand):
#
#   pg-restore-drill
#
# Takes the newest finished backup pg-backup wrote to BACKUP_DIR (default
# /backups): <db>-<UTC stamp>.dump.gpg of PG_DATABASE, never a .part. It
# restores into a scratch database on this server, <db>_drill:
#
#   1. none found: outcome 1;
#   2. <db>_drill is dropped if a stopped run left it; then the free space of
#      the data directory's file system must be at least 1.5 times
#      pg_database_size(<db>), plus max_wal_size, plus 10% of that file
#      system's size, else outcome 4 and nothing restored;
#   3. <db>_drill is created (template0), with every privilege of PUBLIC on it
#      revoked at once (only the superuser connects); the file is decrypted
#      with BACKUP_PASSPHRASE (through a file descriptor, never the command
#      line) straight into pg_restore --no-owner --no-acl --exit-on-error
#      --jobs 1. Those two processes, and only they, take the lowest CPU and
#      IO priority the image allows (nice 19, the idle IO class or else best
#      effort 7); the server process that serves the restore keeps its own
#      (it writes WAL under locks every commit waits on). The pipeline runs in
#      a process group of its own, stopped whole when the run ends. A failure:
#      outcome 2;
#   4. the restored database is checked: its migrations ledger
#      (public._schema_migrations) is not empty and names no file the live
#      ledger lacks; when the two ledgers are equal, its tables in public
#      (partitions left out: they are made ahead every day) are the live
#      database's; users, matches and store_purchases are counted (counts
#      only) and none is 0 where the live table is not. Any failure:
#      outcome 3, each named on stderr;
#   5. otherwise outcome 0.
#
# A signal (INT, TERM, HUP) stops the run with outcome 5. <db>_drill is
# dropped on every exit (an EXIT trap, past the restore's process group),
# with no statement timeout and one retry 5 s later; when it is still there
# after that, the run's outcome is 6 (the copy is left on the disk) whatever
# it was, and stderr says so. <db> itself is only read (its ledger, its table
# names, its size and the three counts, in read-only transactions) and given
# the run's row. One run at a time: a second one while another holds the
# lock exits 75 and changes nothing.
#
# Each run past the settings leaves one row in the table restore_drills of
# PG_DATABASE (migration 0070), written by the EXIT trap: when it started,
# the outcome, the backup's own time (from its name), its size, how long the
# restore took and the three restored counts; never a file name, path, key
# or person. One psql statement over the socket as POSTGRES_USER, under a
# statement_timeout of 5 s, inserts it and deletes the rows older than 2
# years. A record that fails prints "pg-restore-drill: run not recorded"; the
# run keeps its own exit status, which is the outcome (0 to 6).
#
# The drill needs no off-site setting: the BACKUP_S3_* and KV_BACKUP_S3_*
# names are removed from its environment, and BACKUP_PASSPHRASE is no longer
# exported once read (gpg gets it through the descriptor).
#
# RESTORE_DRILL_FREE_BYTES stands in for the free space measured in step 2:
# a switch for the tests' own keep files. It is not a variable of the
# postgres service, so on a stack env-scrub removes it.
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

export LC_ALL=C
# The passphrase stays in this shell only; the off-site settings are not the drill's.
passphrase="${BACKUP_PASSPHRASE:-}"
export -n BACKUP_PASSPHRASE
for name in $(compgen -e); do
  case "$name" in BACKUP_S3_* | KV_BACKUP_S3_*) unset "$name" ;; esac
done

db="${PG_DATABASE:-app}"
case "$db" in '' | *[!a-z0-9_]*) db='' ;; esac
if [ -z "$db" ] || [ "${#db}" -gt 57 ]; then
  echo "pg-restore-drill: PG_DATABASE must be lowercase letters, digits and _ (at most 57)" >&2
  exit 64
fi
drill="${db}_drill"
# The database the scratch one is dropped and created from: POSTGRES_DB when
# it is a plain name other than these two, else postgres.
maintenance="${POSTGRES_DB:-postgres}"
case "$maintenance" in '' | *[!a-z0-9_]* | "$db" | "$drill") maintenance=postgres ;; esac
dir="${BACKUP_DIR:-/backups}"
host="${PGHOST_SOCKET:-/var/run/postgresql}"
user="${POSTGRES_USER:-postgres}"

# One drill at a time: another would drop this one's scratch database.
if command -v flock > /dev/null 2>&1; then
  exec 9< "$0"
  if ! flock -n 9; then
    echo "pg-restore-drill: another drill is running" >&2
    exit 75
  fi
fi

# psql over the socket as POSTGRES_USER: one query's rows, unaligned, fields
# separated by a space. psql_in DATABASE OPTIONS QUERY.
psql_in() {
  PGOPTIONS="$2" PGCONNECT_TIMEOUT=10 psql --no-psqlrc --quiet --no-password --set ON_ERROR_STOP=1 \
    --no-align --tuples-only --field-separator ' ' \
    --host "$host" --username "$user" --dbname "$1" --command "$3"
}
# The live database: read-only transactions only.
LIVE='-c default_transaction_read_only=on -c statement_timeout=600s'
SCRATCH='-c statement_timeout=600s'
# No NOTICE of an IF EXISTS that found nothing.
QUIET='-c client_min_messages=warning'
DROP_DRILL="DROP DATABASE IF EXISTS \"$drill\" WITH (FORCE)"

# The run's record (see the header), from where the run stopped. `outcome` is
# what an exit at this point means; each step sets it before it starts.
started="$(date -u +%s)"
outcome=1
backup_at=''
size=''
restore_ms=''
counts=''
restore_pid=''
work=''
# The restore's process group (its leader's pid): TERM, then KILL what is
# left after 5 s.
stop_restore() {
  local i
  [ -n "$restore_pid" ] || return 0
  kill -TERM -- "-$restore_pid" 2> /dev/null
  for ((i = 0; i < 50; i++)); do
    kill -0 -- "-$restore_pid" 2> /dev/null || break
    sleep 0.1
  done
  kill -KILL -- "-$restore_pid" 2> /dev/null
  wait "$restore_pid" 2> /dev/null
  restore_pid=''
}
finish() {
  local status=$? statement u m p left
  set +eu
  # The cleanup runs to its end.
  trap '' INT TERM HUP
  stop_restore
  [ -z "$work" ] || rm -rf "$work"
  # No statement timeout: the copy must go. One retry.
  if ! psql_in "$maintenance" "$QUIET -c statement_timeout=0" "$DROP_DRILL" > /dev/null; then
    sleep 5
    psql_in "$maintenance" "$QUIET -c statement_timeout=0" "$DROP_DRILL" > /dev/null
  fi
  left="$(psql_in "$maintenance" '-c statement_timeout=60s' "SELECT count(*) FROM pg_catalog.pg_database WHERE datname = '$drill'")"
  [ "$status" -eq 0 ] || [ "$outcome" -ne 0 ] || outcome=2
  if [ "$left" != 0 ]; then
    outcome=6
    echo "pg-restore-drill: the scratch database $drill could not be dropped: the copy is left on the disk" >&2
  fi
  # Numbers only (the clock, stat, the stamp and the counts), or NULL.
  case "$started" in '' | *[!0-9]*) started="$(date -u +%s)" ;; esac
  case "$backup_at" in '' | *[!0-9]*) backup_at=NULL ;; *) backup_at="to_timestamp($backup_at)" ;; esac
  case "$size" in '' | *[!0-9]*) size=NULL ;; esac
  case "$restore_ms" in '' | *[!0-9]*) restore_ms=NULL ;; esac
  read -r u m p <<< "$counts"
  case "$u" in '' | *[!0-9]*) u=NULL ;; esac
  case "$m" in '' | *[!0-9]*) m=NULL ;; esac
  case "$p" in '' | *[!0-9]*) p=NULL ;; esac
  statement="WITH gone AS (DELETE FROM public.restore_drills WHERE finished_at < now() - interval '2 years')
    INSERT INTO public.restore_drills (started_at, outcome, backup_at, size_bytes, restore_ms, restored_users, restored_matches, restored_purchases)
    VALUES (to_timestamp($started), $outcome, $backup_at, $size, $restore_ms, $u, $m, $p)"
  if ! PGOPTIONS='-c statement_timeout=5s' PGCONNECT_TIMEOUT=5 \
      psql --no-psqlrc --quiet --no-password --set ON_ERROR_STOP=1 \
        --host "$host" --username "$user" --dbname "$db" --command "$statement" > /dev/null; then
    echo "pg-restore-drill: run not recorded" >&2
  fi
  exit "$outcome"
}
interrupted() {
  outcome=5
  echo "pg-restore-drill: interrupted (SIG$1)" >&2
  exit 5
}
trap finish EXIT
trap 'interrupted INT' INT
trap 'interrupted TERM' TERM
trap 'interrupted HUP' HUP

# 1. The newest finished backup (its stamp sorts by time).
file=''
for candidate in "$dir/$db"-*.dump.gpg; do
  name="${candidate##*/}"
  [[ "$name" =~ ^$db-[0-9]{8}T[0-9]{6}Z\.dump\.gpg$ ]] || continue
  [ -f "$candidate" ] && [ -r "$candidate" ] || continue
  if [ -z "$file" ] || [[ "$name" > "${file##*/}" ]]; then file="$candidate"; fi
done
if [ -z "$file" ]; then
  echo "pg-restore-drill: no finished backup of $db in the backups folder" >&2
  exit 1
fi
stamp="${file##*/}"
stamp="${stamp#"$db"-}"
stamp="${stamp%.dump.gpg}"
backup_at="$(date -u -d "${stamp:0:4}-${stamp:4:2}-${stamp:6:2} ${stamp:9:2}:${stamp:11:2}:${stamp:13:2}" +%s 2> /dev/null)" || backup_at=''
size="$(stat -c %s "$file")"
echo "pg-restore-drill: the backup of $stamp ($size bytes)"

# 2. Room, once a stopped run's copy is gone: 1.5 times the live database,
# max_wal_size and a tenth of the file system, all in bytes (df's 1K blocks).
outcome=4
psql_in "$maintenance" "$QUIET $SCRATCH" "$DROP_DRILL" > /dev/null
figures="$(psql_in "$maintenance" "$SCRATCH" "SELECT pg_database_size('$db'), pg_size_bytes(current_setting('max_wal_size')), current_setting('data_directory')")" || figures=''
db_bytes=''
wal_bytes=''
data_dir=''
read -r db_bytes wal_bytes data_dir <<< "$figures"
total_k=''
free_k=''
if [ -n "$data_dir" ]; then
  blocks="$(df -Pk "$data_dir" 2> /dev/null | awk 'NR == 2 { print $2, $4 }')" || blocks=''
  read -r total_k free_k <<< "$blocks"
fi
free="${RESTORE_DRILL_FREE_BYTES:-}"
case "$free_k" in '' | *[!0-9]*) ;; *) [ -n "$free" ] || free=$((free_k * 1024)) ;; esac
for figure in "$db_bytes" "$wal_bytes" "$total_k" "$free"; do
  case "$figure" in
    '' | *[!0-9]*)
      echo "pg-restore-drill: the database's size or the data directory's free space could not be read; nothing restored" >&2
      exit 4
      ;;
  esac
done
total=$((total_k * 1024))
need=$((db_bytes * 3 / 2 + wal_bytes + total / 10))
room="$free bytes free on the data directory, $need needed (1.5 times the database's $db_bytes bytes, max_wal_size $wal_bytes bytes, a tenth of the volume's $total bytes)"
if [ "$free" -lt "$need" ]; then
  echo "pg-restore-drill: not enough room: $room; nothing restored" >&2
  exit 4
fi
echo "pg-restore-drill: room: $room"

# 3. The restore, into a new scratch database only the superuser reaches.
outcome=2
if [ "${#passphrase}" -lt 20 ]; then
  echo "pg-restore-drill: BACKUP_PASSPHRASE must be set (at least 20 characters)" >&2
  exit 2
fi
psql_in "$maintenance" "$QUIET" "CREATE DATABASE \"$drill\" TEMPLATE template0" > /dev/null
psql_in "$maintenance" "$QUIET" "REVOKE ALL ON DATABASE \"$drill\" FROM PUBLIC" > /dev/null

# The lowest priorities this image lets the drill's own processes take.
low=(nice -n 19)
if command -v ionice > /dev/null 2>&1; then
  if ionice -c 3 true > /dev/null 2>&1; then low+=(ionice -c 3)
  elif ionice -c 2 -n 7 true > /dev/null 2>&1; then low+=(ionice -c 2 -n 7)
  fi
fi
work="$(umask 077 && mktemp -d)"

begun="$(date +%s%3N)"
# A process group of its own (job control for this one start), so the trap
# stops gpg and pg_restore together.
set -m
(
  set -o pipefail
  "${low[@]}" gpg --batch --quiet --no-tty --pinentry-mode loopback --no-symkey-cache \
      --passphrase-fd 3 --decrypt "$file" 3<<< "$passphrase" 2> "$work/gpg.err" \
    | "${low[@]}" pg_restore --no-owner --no-acl --exit-on-error --jobs 1 \
        --host "$host" --username "$user" --no-password --dbname "$drill" 2> "$work/restore.err"
) &
restore_pid=$!
set +m
restore_status=0
wait "$restore_pid" || restore_status=$?
restore_pid=''
restore_ms=$(($(date +%s%3N) - begun))
if [ "$restore_status" -ne 0 ]; then
  # The tools' own lines, without a server's DETAIL, CONTEXT or the statement (which may quote row data).
  sed -n '1,5p' "$work/gpg.err" | sed 's/^/pg-restore-drill: /' >&2
  grep -E '^pg_restore: (error|fatal):' "$work/restore.err" | sed -e 's/ DETAIL: .*//' -e 's/^/pg-restore-drill: /' | cut -c 1-300 | head -n 5 >&2 || :
  echo "pg-restore-drill: the restore failed (status $restore_status); nothing checked" >&2
  exit 2
fi
echo "pg-restore-drill: restored into $drill in $((restore_ms / 1000)) s"

# 4. The checks.
outcome=3
failures=0
fail_check() {
  echo "pg-restore-drill: check failed: $1" >&2
  failures=$((failures + 1))
}
LEDGER='SELECT file_name FROM public._schema_migrations ORDER BY file_name COLLATE "C"'
TABLES="SELECT c.relname FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT c.relispartition ORDER BY c.relname COLLATE \"C\""
COUNTS='SELECT (SELECT count(*) FROM public.users), (SELECT count(*) FROM public.matches), (SELECT count(*) FROM public.store_purchases)'

if ! psql_in "$drill" "$SCRATCH" "$LEDGER" > "$work/ledger.drill"; then
  fail_check "the restored database has no readable migrations ledger"
elif [ ! -s "$work/ledger.drill" ]; then
  fail_check "the restored migrations ledger is empty"
fi
if ! psql_in "$db" "$LIVE" "$LEDGER" > "$work/ledger.live"; then
  fail_check "the live migrations ledger could not be read"
elif [ -s "$work/ledger.drill" ]; then
  unknown="$(comm -23 "$work/ledger.drill" "$work/ledger.live" | tr '\n' ' ')"
  [ -z "$unknown" ] || fail_check "the restored ledger names migrations the live database lacks: ${unknown% }"
  if cmp -s "$work/ledger.drill" "$work/ledger.live"; then
    if psql_in "$drill" "$SCRATCH" "$TABLES" > "$work/tables.drill" && psql_in "$db" "$LIVE" "$TABLES" > "$work/tables.live"; then
      only_drill="$(comm -23 "$work/tables.drill" "$work/tables.live" | tr '\n' ' ')"
      only_live="$(comm -13 "$work/tables.drill" "$work/tables.live" | tr '\n' ' ')"
      [ -z "$only_drill" ] || fail_check "tables only in the restored database: ${only_drill% }"
      [ -z "$only_live" ] || fail_check "tables missing from the restored database: ${only_live% }"
    else
      fail_check "the table names could not be read"
    fi
  else
    echo "pg-restore-drill: the live database has $(comm -13 "$work/ledger.drill" "$work/ledger.live" | wc -l) newer migrations: tables not compared"
  fi
fi
restored="$(psql_in "$drill" "$SCRATCH" "$COUNTS")" || restored=''
live="$(psql_in "$db" "$LIVE" "$COUNTS")" || live=''
if [[ ! "$restored" =~ ^[0-9]+\ [0-9]+\ [0-9]+$ ]]; then
  fail_check "users, matches and store_purchases could not be counted in the restored database"
elif [[ ! "$live" =~ ^[0-9]+\ [0-9]+\ [0-9]+$ ]]; then
  counts="$restored"
  fail_check "users, matches and store_purchases could not be counted in the live database"
else
  counts="$restored"
  read -r ru rm rp <<< "$restored"
  read -r lu lm lp <<< "$live"
  [ "$ru" -gt 0 ] || [ "$lu" -eq 0 ] || fail_check "users: none restored, the live table has rows"
  [ "$rm" -gt 0 ] || [ "$lm" -eq 0 ] || fail_check "matches: none restored, the live table has rows"
  [ "$rp" -gt 0 ] || [ "$lp" -eq 0 ] || fail_check "store_purchases: none restored, the live table has rows"
fi
[ "$failures" -eq 0 ] || exit 3

echo "pg-restore-drill: checks passed (users $ru, matches $rm, store_purchases $rp restored)"
outcome=0
exit 0
