#!/bin/sh
# The keep files of the images' start step (deploy/scripts/env-scrub.sh):
# deploy/env/<service>.keep lists the names of that service's `environment:`
# in docker-compose.yml, as compose renders the file with .env.example, one per
# line. The image of the service copies it to /etc/env-scrub/service.keep (the
# three valkey services build one Dockerfile, a target each, which copies its
# own service's file).
#
#   deploy/coolify/env-keep.sh                       compare every deploy/env/*.keep
#                                                    with its service; exit 1 on drift
#   deploy/coolify/env-keep.sh --write [SERVICE ...]  rewrite them (every existing
#                                                    file, or those of the services named)
#   deploy/coolify/env-keep.sh --print SERVICE       print a service's names
#
# Needs the docker CLI with its compose plugin (no daemon); check.sh step 11
# refuses a keep file that differs from its service.
set -eu

here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
keep_dir="$root/deploy/env"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

sed '/^[[:space:]]*exclude_from_hc:/d' "$here/docker-compose.yml" > "$work/compose.yml"
if ! docker compose --project-directory "$root" -f "$work/compose.yml" --env-file "$here/.env.example" config --format json > "$work/rendered.json" 2> "$work/err"; then
  grep -v 'level=warning' "$work/err" >&2 || true
  echo "env-keep: compose does not render" >&2
  exit 1
fi

# The services of the render.
services() {
  awk '
    /^  "services": \{$/ { on = 1; next }
    on && /^  [}]/ { exit }
    on && /^    "[^"]+": \{$/ { name = $0; sub(/^    "/, "", name); sub(/": \{$/, "", name); print name }
  ' "$work/rendered.json"
}

# A service's environment names, sorted.
names_of() {
  awk -v svc="$1" '
    /^  "services": \{$/ { on = 1; next }
    on && /^  [}]/ { exit }
    on && $0 == "    \"" svc "\": {" { inside = 1; next }
    inside && /^    [}]/ { exit }
    inside && $0 == "      \"environment\": {" { env = 1; next }
    env && /^      [}]/ { exit }
    env && /^        "/ { name = $0; sub(/^ *"/, "", name); sub(/".*/, "", name); print name }
  ' "$work/rendered.json" | sort -u
}

# A keep file's names, sorted (comments and blank lines dropped).
file_names() {
  sed 's/#.*//; s/^[[:space:]]*//; s/[[:space:]]*$//; /^$/d' "$1" | sort -u
}

is_service() {
  services | grep -qxF "$1"
}

write_one() {
  if ! is_service "$1"; then
    echo "env-keep: no service $1 in docker-compose.yml" >&2
    return 1
  fi
  mkdir -p "$keep_dir"
  {
    echo "# The environment names of the compose service \"$1\": env-scrub keeps only these"
    echo "# (with the image's own ENV names). Written by deploy/coolify/env-keep.sh --write."
    names_of "$1"
  } > "$keep_dir/$1.keep"
  echo "env-keep: wrote deploy/env/$1.keep ($(names_of "$1" | wc -l | tr -d ' ') names)"
}

case ${1:-} in
  --print)
    [ "$#" -eq 2 ] || { echo "usage: env-keep.sh --print SERVICE" >&2; exit 64; }
    is_service "$2" || { echo "env-keep: no service $2 in docker-compose.yml" >&2; exit 1; }
    names_of "$2"
    ;;
  --write)
    shift
    if [ "$#" -eq 0 ]; then
      for file in "$keep_dir"/*.keep; do
        [ -f "$file" ] || continue
        set -- "$@" "$(basename "$file" .keep)"
      done
    fi
    [ "$#" -gt 0 ] || { echo "env-keep: no keep file yet; name the services to write" >&2; exit 64; }
    for svc in "$@"; do
      write_one "$svc"
    done
    ;;
  '')
    status=0
    for file in "$keep_dir"/*.keep; do
      [ -f "$file" ] || continue
      svc=$(basename "$file" .keep)
      if ! is_service "$svc"; then
        echo "env-keep: deploy/env/$svc.keep names no service of docker-compose.yml" >&2
        status=1
        continue
      fi
      names_of "$svc" > "$work/want"
      file_names "$file" > "$work/have"
      if ! cmp -s "$work/want" "$work/have"; then
        echo "env-keep: deploy/env/$svc.keep differs from the service: missing $(echo $(comm -23 "$work/want" "$work/have")); extra $(echo $(comm -13 "$work/want" "$work/have"))" >&2
        status=1
      fi
    done
    [ "$status" -ne 0 ] || echo "env-keep: every deploy/env/*.keep equals its service's environment names"
    exit "$status"
    ;;
  *)
    echo "usage: env-keep.sh [--write [SERVICE ...] | --print SERVICE]" >&2
    exit 64
    ;;
esac
