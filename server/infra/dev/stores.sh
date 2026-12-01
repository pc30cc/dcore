#!/usr/bin/env bash
# A MinIO and a pure-ftpd on 127.0.0.1 for the storage integration suite
# (apps/worker/test/storage/realStores.test.ts, REQUIRE_STORAGE_INTEGRATION=1).
#
#   MINIO_BIN=/path/to/minio PUREFTPD_PREFIX=/path/to/pure-ftpd infra/dev/stores.sh up
#   infra/dev/stores.sh env     print the variables the suite reads
#   infra/dev/stores.sh status  show what is running
#   infra/dev/stores.sh down    stop both and remove their data
#
# Nothing is downloaded here: the binaries are given.
# - MinIO: `GOPATH=<dir> go install github.com/minio/minio@<version>`; the binary
#   is <dir>/bin/minio.
# - pure-ftpd: its signed release tarball (verify the minisign signature),
#   `./configure --with-tls --with-nonroot --with-puredb --prefix=<dir>`,
#   `make install-strip`; PUREFTPD_PREFIX is <dir>. Without it, only MinIO runs
#   and the FTP cases are skipped.
#
# Credentials are random, made at `up` and kept in $STORES_DIR (mode 600). The
# FTP server presents a self-signed certificate made here by openssl; `env`
# prints its SHA-256 (what the panel takes for a pinned member). pure-ftpd runs
# unprivileged (as nobody when started by root), each user confined to its own
# home, with MLSD and a listing limit of 2000 entries.
set -euo pipefail

STORES_DIR="${STORES_DIR:-/var/tmp/app-dev/stores}"
MINIO_PORT="${MINIO_PORT:-19000}"
FTP_PORT="${FTP_PORT:-2121}"
FTP_PASSIVE="${FTP_PASSIVE:-30000:30049}"
FTP_LIST_LIMIT="${FTP_LIST_LIMIT:-2000}"

log() { printf '[stores] %s\n' "$*" >&2; }
die() { printf '[stores] error: %s\n' "$*" >&2; exit 1; }

random() { od -An -N24 -tx1 /dev/urandom | tr -d ' \n'; }

running() { [ -f "$1" ] && kill -0 "$(cat "$1")" 2>/dev/null; }

ftp_user() {
  if [ "$(id -u)" -eq 0 ]; then echo nobody; else id -un; fi
}

up_minio() {
  [ -n "${MINIO_BIN:-}" ] || die 'MINIO_BIN is not set (the path of a minio binary)'
  [ -x "$MINIO_BIN" ] || die 'MINIO_BIN is not an executable'
  if running "$STORES_DIR/minio.pid"; then log 'minio: already running'; return; fi
  mkdir -p "$STORES_DIR/minio/data"
  install -m 755 "$MINIO_BIN" "$STORES_DIR/minio/minio"
  MINIO_ROOT_USER="$S3_KEY" MINIO_ROOT_PASSWORD="$S3_SECRET" MINIO_BROWSER=off \
    nohup "$STORES_DIR/minio/minio" server --quiet --address "127.0.0.1:$MINIO_PORT" "$STORES_DIR/minio/data" \
    >"$STORES_DIR/minio/log" 2>&1 &
  echo $! >"$STORES_DIR/minio.pid"
  for _ in $(seq 1 60); do
    if (exec 3<>"/dev/tcp/127.0.0.1/$MINIO_PORT") 2>/dev/null; then log "minio: online on 127.0.0.1:$MINIO_PORT"; return; fi
    sleep 0.5
  done
  die 'minio did not start (see its log in the stores folder)'
}

up_ftp() {
  if [ -z "${PUREFTPD_PREFIX:-}" ]; then log 'pure-ftpd: PUREFTPD_PREFIX is not set, FTP cases will be skipped'; return; fi
  [ -x "$PUREFTPD_PREFIX/sbin/pure-ftpd" ] || die 'PUREFTPD_PREFIX holds no sbin/pure-ftpd'
  if running "$STORES_DIR/ftp.pid"; then log 'pure-ftpd: already running'; return; fi
  local run_as uid gid dir
  run_as="$(ftp_user)"
  uid="$(id -u "$run_as")"
  gid="$(id -g "$run_as")"
  dir="$STORES_DIR/ftp"
  mkdir -p "$dir/bin" "$dir/etc" "$dir/home/mirror" "$dir/home/other"
  install -m 755 "$PUREFTPD_PREFIX/sbin/pure-ftpd" "$dir/bin/pure-ftpd"
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 7 \
    -subj '/CN=ftp.example.com' -addext 'subjectAltName=DNS:ftp.example.com,IP:127.0.0.1' \
    -keyout "$dir/etc/key.pem" -out "$dir/etc/cert.pem" 2>/dev/null
  rm -f "$dir/etc/users" "$dir/etc/users.pdb"
  printf '%s\n%s\n' "$FTP_PASSWORD" "$FTP_PASSWORD" |
    "$PUREFTPD_PREFIX/bin/pure-pw" useradd mirror -u "$uid" -g "$gid" -d "$dir/home/mirror" -f "$dir/etc/users" -m -F "$dir/etc/users.pdb" >/dev/null
  printf '%s\n%s\n' "$FTP_OTHER_PASSWORD" "$FTP_OTHER_PASSWORD" |
    "$PUREFTPD_PREFIX/bin/pure-pw" useradd other -u "$uid" -g "$gid" -d "$dir/home/other" -f "$dir/etc/users" -m -F "$dir/etc/users.pdb" >/dev/null
  chown -R "$uid:$gid" "$dir"
  chmod 755 "$STORES_DIR"
  local start=("$dir/bin/pure-ftpd" -S "127.0.0.1,$FTP_PORT" -l "puredb:$dir/etc/users.pdb" -Y 2
    -2 "$dir/etc/cert.pem,$dir/etc/key.pem" -p "$FTP_PASSIVE" -E -A -H -L "$FTP_LIST_LIMIT:8")
  if [ "$(id -u)" -eq 0 ]; then
    (cd "$dir" && nohup runuser -u "$run_as" -- "${start[@]}" >"$dir/log" 2>&1 & echo $! >"$STORES_DIR/ftp.pid")
  else
    (cd "$dir" && nohup "${start[@]}" >"$dir/log" 2>&1 & echo $! >"$STORES_DIR/ftp.pid")
  fi
  for _ in $(seq 1 30); do
    if (exec 3<>"/dev/tcp/127.0.0.1/$FTP_PORT") 2>/dev/null; then log "pure-ftpd: online on 127.0.0.1:$FTP_PORT (as $run_as)"; return; fi
    sleep 0.3
  done
  die 'pure-ftpd did not start (see its log in the stores folder)'
}

credentials() {
  if [ ! -f "$STORES_DIR/credentials" ]; then
    mkdir -p "$STORES_DIR"
    umask 077
    {
      echo "S3_KEY=k$(random | cut -c1-19)"
      echo "S3_SECRET=$(random)"
      echo "FTP_PASSWORD=$(random | cut -c1-24)"
      echo "FTP_OTHER_PASSWORD=$(random | cut -c1-24)"
    } >"$STORES_DIR/credentials"
  fi
  # shellcheck disable=SC1091
  . "$STORES_DIR/credentials"
}

cmd_up() {
  credentials
  up_minio
  up_ftp
}

cmd_env() {
  [ -f "$STORES_DIR/credentials" ] || die 'nothing is set up: run `up` first'
  credentials
  echo "export TEST_S3_URL=http://127.0.0.1:$MINIO_PORT"
  echo "export TEST_S3_ACCESS_KEY_ID=$S3_KEY"
  echo "export TEST_S3_SECRET_ACCESS_KEY=$S3_SECRET"
  if [ -f "$STORES_DIR/ftp/etc/cert.pem" ]; then
    echo "export TEST_FTP_PORT=$FTP_PORT"
    echo "export TEST_FTP_USER=mirror"
    echo "export TEST_FTP_PASSWORD=$FTP_PASSWORD"
    echo "export TEST_FTP_OTHER_USER=other"
    echo "export TEST_FTP_OTHER_PASSWORD=$FTP_OTHER_PASSWORD"
    echo "export TEST_FTP_HOME=$STORES_DIR/ftp/home/mirror"
    echo "export TEST_FTP_OTHER_HOME=$STORES_DIR/ftp/home/other"
    echo "export TEST_FTP_LIST_LIMIT=$FTP_LIST_LIMIT"
    echo "export TEST_FTP_CERT_SHA256=$(openssl x509 -noout -fingerprint -sha256 -in "$STORES_DIR/ftp/etc/cert.pem" | cut -d= -f2 | tr -d : | tr 'A-F' 'a-f')"
  fi
}

cmd_status() {
  if running "$STORES_DIR/minio.pid"; then echo "minio: running on 127.0.0.1:$MINIO_PORT"; else echo 'minio: stopped'; fi
  if running "$STORES_DIR/ftp.pid"; then echo "pure-ftpd: running on 127.0.0.1:$FTP_PORT"; else echo 'pure-ftpd: stopped'; fi
}

cmd_down() {
  for name in minio ftp; do
    if running "$STORES_DIR/$name.pid"; then kill "$(cat "$STORES_DIR/$name.pid")" 2>/dev/null || true; fi
  done
  # runuser's child keeps running when runuser is stopped first.
  pkill -f "$STORES_DIR/ftp/bin/pure-ftpd" 2>/dev/null || true
  pkill -f "$STORES_DIR/minio/minio" 2>/dev/null || true
  sleep 0.5
  rm -rf "$STORES_DIR"
  log 'stopped; data removed'
}

case "${1:-up}" in
  up) cmd_up ;;
  env) cmd_env ;;
  status) cmd_status ;;
  down) cmd_down ;;
  *) die "unknown command: $1" ;;
esac
