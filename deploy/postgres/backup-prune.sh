#!/usr/bin/env bash
# Prunes the off-site copies of the database backups. pg-backup runs it right
# after a successful upload, in the same run:
#
#   pg-backup-prune <name of the object just uploaded>
#   pg-backup-prune --check    (the settings and one read of the bucket's
#                               versioning: pg-backup runs it before the dump,
#                               so a URL the prune cannot use is refused before
#                               anything is uploaded)
#
# Lists <prefix>/<db>- under BACKUP_S3_URL (ListObjectsV2, every page) and
# deletes each <db>-<UTC stamp>.dump.gpg whose LastModified is older than
# BACKUP_KEEP_DAYS days (default 14), the age at which pg-backup removes the
# local copies: never the object named on the command line, never a key of
# another shape. Credentials reach curl through a config on stdin, never its
# arguments, as the upload's do.
#
# A deletion has to remove the copy. Before deleting, the bucket's versioning
# and object lock are read: a bucket that keeps versions (Enabled or
# Suspended) or locks objects would keep every deleted copy readable as an
# older version, and one whose answers cannot be read might, so nothing is
# deleted and the run exits 75 (the Scheduled Task shows a failure). A
# provider without the feature (NotImplemented), and a bucket without an
# object lock configuration, read as off. An answer is read only when it is
# the S3 document asked for (its root element): any other 200 (a page, a
# listing) cannot be read. A failed listing deletes nothing (exit 1); a
# failed deletion exits 1 once the others were tried. Settings it cannot use:
# exit 64.
#
# BACKUP_S3_URL is https://<endpoint>/<bucket>[/<prefix>], path style, as the
# upload writes it. http:// only with BACKUP_ALLOW_HTTP=1, a switch for the
# tests' own keep files: it is not a variable of the postgres service, so on a
# stack env-scrub removes it and an http:// URL is always refused. A
# virtual-hosted URL (https://<bucket>.<endpoint>/<prefix>) parses as a path
# style one whose bucket is the prefix's first part: uploads to it land, but
# every bucket read would go to an object. The versioning read shows it: an
# answer for an object (NoSuchKey), or with --check a 200 that is neither a
# VersioningConfiguration nor a bucket listing, is refused with 64 naming the
# setting. Any other answer, or none, is left to the steps below.
set -Eeuo pipefail

# Through the image's start step first: docker exec runs this with the
# container's whole environment. The marker is an argument, so no variable
# can skip it (the repository's copy of the scrub when run from a checkout).
if [ "${1:-}" != --scrubbed ]; then
  scrub=/usr/local/bin/env-scrub
  [ -r "$scrub" ] || scrub="$(dirname "$0")/../scripts/env-scrub.sh"
  exec /bin/sh "$scrub" "$BASH" "$0" --scrubbed "$@"
fi
shift

fail() {
  echo "pg-backup: $1" >&2
  exit "${2:-64}"
}

mode=prune
uploaded="${1:-}"
[ "$uploaded" != --check ] || mode=check
db="${PG_DATABASE:-app}"
keep_days="${BACKUP_KEEP_DAYS:-14}"
url="${BACKUP_S3_URL:-}"
region="${BACKUP_S3_REGION:-us-east-1}"
key_id="${BACKUP_S3_ACCESS_KEY_ID:-}"
secret="${BACKUP_S3_SECRET_ACCESS_KEY:-}"

[ "$mode" = check ] || case "$uploaded" in '' | */* | .* | -*) fail "pg-backup-prune needs the name of the object just uploaded" ;; esac
case "$db" in '' | *[!a-z0-9_]*) fail "PG_DATABASE must be lowercase letters, digits and _" ;; esac
case "$keep_days" in '' | *[!0-9]* | ?????*) fail "BACKUP_KEEP_DAYS must be a number of days (1-3650)" ;; esac
keep_days=$((10#$keep_days))
[ "$keep_days" -ge 1 ] && [ "$keep_days" -le 3650 ] || fail "BACKUP_KEEP_DAYS must be a number of days (1-3650)"
case "$region" in '' | *[!A-Za-z0-9_-]*) fail "BACKUP_S3_REGION must be letters, digits, _ or -" ;; esac
[ -n "$key_id" ] && [ -n "$secret" ] || fail "BACKUP_S3_ACCESS_KEY_ID and BACKUP_S3_SECRET_ACCESS_KEY are required with BACKUP_S3_URL"
case "$key_id" in *:*) fail "BACKUP_S3_ACCESS_KEY_ID may not hold a colon" ;; esac
case "$key_id$secret" in *'"'* | *'\'* | *$'\n'* | *$'\r'*) fail "the BACKUP_S3 keys may not hold a quote, a backslash or a line break" ;; esac

case "$url" in
  https://*) scheme=https ;;
  http://*)
    [ "${BACKUP_ALLOW_HTTP:-}" = 1 ] || fail "BACKUP_S3_URL must be an https:// URL"
    scheme=http
    ;;
  *) fail "BACKUP_S3_URL must be https://<endpoint>/<bucket>/<prefix>" ;;
esac
rest="${url#*://}"
rest="${rest%/}"
host="${rest%%/*}"
path="${rest#"$host"}"
path="${path#/}"
bucket="${path%%/*}"
prefix="${path#"$bucket"}"
prefix="${prefix#/}"
case "$host" in '' | *[!A-Za-z0-9.:-]*) fail "BACKUP_S3_URL must be https://<endpoint>/<bucket>/<prefix> (a host, no credentials)" ;; esac
case "$bucket" in '' | *[!A-Za-z0-9._-]* | . | ..) fail "BACKUP_S3_URL names no bucket (https://<endpoint>/<bucket>/<prefix>, path style)" ;; esac
if [ -n "$prefix" ]; then
  case "/$prefix/" in
    *[!A-Za-z0-9._~/-]* | *//* | */./* | */../*) fail "the prefix of BACKUP_S3_URL may hold only letters, digits and . _ ~ / - (no empty, . or .. part)" ;;
  esac
fi
base="$scheme://$host/$bucket"
list_prefix="${prefix:+$prefix/}$db-"
just="${prefix:+$prefix/}$uploaded"

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

# One signed request: s3 METHOD URL OUTPUT prints the HTTP status, 000 when
# no answer came.
s3() {
  local code
  if ! code="$(printf 'user = "%s:%s"\n' "$key_id" "$secret" \
      | curl --silent --show-error --config - --request "$1" \
          --aws-sigv4 "aws:amz:$region:s3" \
          --header "x-amz-content-sha256: UNSIGNED-PAYLOAD" \
          --connect-timeout 20 --max-time 120 \
          --output "$3" --write-out '%{http_code}' "$2")"; then
    code=000
  fi
  printf '%s' "$code"
}

# The name of an answer's root element (after an XML declaration), or nothing.
xml_root() {
  [ -f "$1" ] || return 0
  tr -d '\r\n' < "$1" | sed -e 's/^[[:space:]]*<?[^>]*?>//' -e 's/^[[:space:]]*//' \
    | sed -n 's/^<\([A-Za-z_][A-Za-z0-9_.:-]*\).*/\1/p'
}

# The text of the first <TAG> of an answer (an S3 XML document), or nothing.
xml_value() {
  [ -f "$2" ] || return 0
  tr -d '\r\n' < "$2" | sed -n "s:.*<$1>\([^<]*\)</$1>.*:\1:p" | head -n 1 \
    | sed 's/&lt;/</g; s/&gt;/>/g; s/&quot;/"/g; s/&apos;/'"'"'/g; s/&amp;/\&/g'
}

# A query value as S3 signs it: every byte but A-Z a-z 0-9 - . _ ~ as %XX.
uri_encode() {
  local LC_ALL=C s="$1" out='' c i
  for ((i = 0; i < ${#s}; i++)); do
    c="${s:i:1}"
    case "$c" in
      [A-Za-z0-9._~-]) out+="$c" ;;
      *) printf -v c '%%%02X' "'$c"; out+="$c" ;;
    esac
  done
  printf '%s' "$out"
}

path_style="BACKUP_S3_URL must be path style, https://<endpoint>/<bucket>/<prefix>"

# What the bucket does with a deleted object: off, or why not. The same
# answer shows whether "$bucket" is a bucket at all (see the header).
code="$(s3 GET "$base?versioning=" "$work/versioning.xml")"
if [ "$code" != 200 ] && [ "$(xml_value Code "$work/versioning.xml")" = NoSuchKey ]; then
  fail "$path_style: the endpoint answered a read of bucket \"$bucket\" as one of an object (HTTP $code NoSuchKey), as it does for a virtual-hosted URL (https://<bucket>.<endpoint>/...)"
fi
if [ "$mode" = check ]; then
  if [ "$code" = 200 ]; then
    case "$(xml_root "$work/versioning.xml")" in
      VersioningConfiguration | ListBucketResult) ;;
      *) fail "$path_style: the endpoint answered a read of bucket \"$bucket\" with HTTP 200 and no S3 bucket document" ;;
    esac
  fi
  exit 0
fi
if [ "$code" = 200 ] && [ "$(xml_root "$work/versioning.xml")" != VersioningConfiguration ]; then
  versioning="unreadable (HTTP 200, not a VersioningConfiguration)"
elif [ "$code" = 200 ]; then
  case "$(xml_value Status "$work/versioning.xml")" in
    '') versioning=off ;;
    Enabled) versioning=enabled ;;
    Suspended) versioning=suspended ;;
    *) versioning=unreadable ;;
  esac
elif [ "$(xml_value Code "$work/versioning.xml")" = NotImplemented ]; then
  versioning=off
else
  versioning="unreadable (HTTP $code $(xml_value Code "$work/versioning.xml"))"
fi
code="$(s3 GET "$base?object-lock=" "$work/lock.xml")"
if [ "$code" = 200 ] && [ "$(xml_root "$work/lock.xml")" != ObjectLockConfiguration ]; then
  lock="unreadable (HTTP 200, not an ObjectLockConfiguration)"
elif [ "$code" = 200 ]; then
  if [ "$(xml_value ObjectLockEnabled "$work/lock.xml")" = Enabled ]; then lock=on; else lock=off; fi
else
  case "$(xml_value Code "$work/lock.xml")" in
    ObjectLockConfigurationNotFoundError | NotImplemented) lock=off ;;
    *) lock="unreadable (HTTP $code $(xml_value Code "$work/lock.xml"))" ;;
  esac
fi
if [ "$versioning" != off ] || [ "$lock" != off ]; then
  case "$versioning $lock" in
    *unreadable*)
      fail "could not read the off-site bucket's versioning or object lock (versioning: $versioning; object lock: $lock); copies are not pruned (the key needs GetBucketVersioning and GetBucketObjectLockConfiguration, and $path_style)" 75
      ;;
  esac
  fail "off-site bucket keeps versions or locks objects (versioning: $versioning; object lock: $lock); copies are not pruned: a deleted copy would stay readable as an older version (use a bucket with versioning and object lock off)" 75
fi

# Every page first: a failed listing deletes nothing.
cutoff="$(date -u -d "@$(($(date -u +%s) - keep_days * 86400))" +%Y-%m-%dT%H:%M:%S)"
token=''
pages=0
: > "$work/listed"
while :; do
  pages=$((pages + 1))
  [ "$pages" -le 10000 ] || fail "the off-site listing did not end; copies are not pruned" 1
  query="list-type=2&prefix=$(uri_encode "$list_prefix")"
  [ -z "$token" ] || query="continuation-token=$(uri_encode "$token")&$query"
  code="$(s3 GET "$base?$query" "$work/list.xml")"
  if [ "$code" != 200 ] || [ "$(xml_root "$work/list.xml")" != ListBucketResult ]; then
    fail "could not list the off-site copies (HTTP $code $(xml_value Code "$work/list.xml")); copies are not pruned" 1
  fi
  awk '
    BEGIN { RS = "<Contents>" }
    NR > 1 {
      key = ""; modified = ""
      if (match($0, /<Key>[^<]*<\/Key>/)) key = substr($0, RSTART + 5, RLENGTH - 11)
      if (match($0, /<LastModified>[^<]*<\/LastModified>/)) modified = substr($0, RSTART + 14, RLENGTH - 29)
      if (key != "") print key "\t" modified
    }
  ' "$work/list.xml" >> "$work/listed"
  [ "$(xml_value IsTruncated "$work/list.xml")" = true ] || break
  token="$(xml_value NextContinuationToken "$work/list.xml")"
  [ -n "$token" ] || fail "the off-site listing was cut without a continuation token; copies are not pruned" 1
done

# The copies to remove: this database's dumps, older than the cutoff, not the new one.
listed=0
: > "$work/old"
while IFS=$'\t' read -r key modified; do
  [ "$key" != "$just" ] || continue
  case "$key" in "$list_prefix"*) ;; *) continue ;; esac
  [[ "${key#"$list_prefix"}" =~ ^[0-9]{8}T[0-9]{6}Z\.dump\.gpg$ ]] || continue
  listed=$((listed + 1))
  [[ "$modified" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]+)?Z$ ]] || continue
  [[ "${modified:0:19}" < "$cutoff" ]] || continue
  printf '%s\n' "$key" >> "$work/old"
done < "$work/listed"

removed=0
failed=0
while IFS= read -r key; do
  code="$(s3 DELETE "$base/$key" "$work/delete.xml")"
  case "$code" in
    200 | 204)
      removed=$((removed + 1))
      echo "pg-backup: removed off-site $key"
      ;;
    *)
      failed=$((failed + 1))
      echo "pg-backup: could not remove off-site $key (HTTP $code $(xml_value Code "$work/delete.xml"))" >&2
      ;;
  esac
done < "$work/old"

echo "pg-backup: off-site: removed $removed copies older than $keep_days days, kept $((listed - removed - failed)) besides the new one"
[ "$failed" -eq 0 ] || fail "$failed off-site copies could not be removed" 1
