#!/bin/sh
# Static checks of docker-compose.yml without Coolify or a Docker daemon (the
# docker CLI with its compose plugin is enough):
#
#   deploy/coolify/check.sh [stack.env ...]
#
#   1. `docker compose config` accepts the file as Coolify runs it: the
#      repository root as the project directory, the variables of
#      .env.example, and without `exclude_from_hc`, a key of Coolify's own
#      that it removes before it calls compose.
#   2. Every ${VAR} of the file is listed in .env.example and every variable
#      of .env.example is used by the file.
#   3. Only livekit publishes host ports; everything else is reached through
#      Coolify's proxy or the stack's network.
#   4. The configurations written at start (realtime server, media server)
#      and the relay's render from their templates with sample values, with
#      every placeholder filled.
#   5. The variables of .env.example's "Required" block are exactly the ones
#      the file requires (${VAR:?...}), so a deploy without one stops.
#   6. No Dockerfile copies files with a mode that has no execute bit into a
#      directory COPY would create (a path ending in "/"): BuildKit gives
#      that new directory the same mode, so a non-root process cannot enter it.
#   7. ADMIN_TOTP_REQUIRED, as compose hands it to the api service (the
#      JSON render, so `export`, quotes and comments in an env file read as
#      on a deploy) and the API reads it (empty is the default; trimmed, any
#      case, true/1/yes/on or false/0/no/off). The shared files keep it on:
#      the file passes it as ${ADMIN_TOTP_REQUIRED:-true}, a stack that
#      leaves it unset gets true and .env.example sets true; otherwise the
#      check fails. An env file named on the command line (a stack's own
#      variables) that turns it off is a WARNING line only: test stacks may
#      turn the second factor off. So is the API's own example
#      (server/apps/api/.env.example) turning it off. A value the API
#      refuses fails. Off, the owner-only writes (providers, SMS routing,
#      legal values) need no second factor either. The api runs with
#      NODE_ENV=production, where it refuses ADMIN_TOTP_REQUIRED=false unless
#      ADMIN_TOTP_OFF_ACK is exactly test-stack-only: an env file that turns
#      it off without that fails (the API does not start). The file passes
#      the acknowledgement as ${ADMIN_TOTP_OFF_ACK:-}, and the shared files
#      keep it empty.
#   8. ADMIN_DEFAULT_LOCALE, as compose hands it to the admin service (the
#      same renders as step 7) and the admin container reads it (trimmed;
#      empty is fa): the file passes it as ${ADMIN_DEFAULT_LOCALE:-fa}, and
#      the value of a stack that leaves it unset, of .env.example and of each
#      env file named on the command line must be a panel language (en, fa
#      or tr), and one of the brand's languages when that env file's BRAND
#      is a brand of the repository (brands/<BRAND>/brand.json); otherwise
#      the admin container does not start, and the check fails.
#   9. The worker keeps PROVIDER_KEYS and none of the API's master keys:
#      checked on what it holds after the scrub, in step 11 (d).
#  10. The storage pool's switches, as compose hands them to each service that
#      takes them (the same renders as step 7): STORAGE_ALLOW_INSECURE is
#      never true (every service runs in production, where the servers refuse
#      it), and every STORAGE_PRIVATE_ALLOW entry is one address (bare, /32
#      or /128), never a range that could cover the stack's own network.
#  11. Each container's variables as Coolify hands them over, and the start
#      step that cuts them down (deploy/scripts/env-scrub.sh):
#      (a) the file rendered with an overlay that gives every service the
#          stack's variables as an env_file (.env.example standing in for
#          Coolify's .env), which is what a container gets on Coolify; the
#          secret variables each would hold without the scrub are printed;
#      (b) every service is built from this repository and starts through
#          /usr/local/bin/env-scrub (its image's ENTRYPOINT, following the
#          Dockerfile's stages, or a compose entrypoint), its image copies a
#          keep file of deploy/env to /etc/env-scrub/service.keep, and its
#          health check (compose's, else the image's) runs through
#          env-scrub too: a health check, like docker exec, gets the
#          container's whole environment. Until their own scrub has run,
#          such processes hold every variable, and any process of their uid
#          can read their /proc/<pid>/environ: so the image's USER (set in
#          the Dockerfile, its base may set another) is root, which docker
#          exec and health checks run as, and its ENTRYPOINT switches to a
#          user of its own after env-scrub (su-exec USER, or chroot
#          --userspec=UID:GID), never root; postgres switches in its base
#          image's entrypoint (gosu), which pg-start runs. No service sets a
#          compose `user:`, which would make both the service's;
#      (c) that keep file, and every deploy/env/<service>.keep (one per
#          service), lists exactly the service's environment names
#          (deploy/coolify/env-keep.sh --write regenerates them);
#      (d) the scrub simulated on (a) (the keep file, the image's keep list,
#          PATH HOME HOSTNAME TERM; the image's keep list is what
#          deploy/scripts/env-scrub.sh --image-keep prints, run here with the
#          stages' ENV and ARG names and every variable of the stack's env
#          file set, as a platform that injects each build-time variable as
#          an ARG into every stage hands them to the image's keep step; that
#          list must hold none of the names below): the API's master keys (DATA_KEYS,
#          DATA_KEY_ID, HASH_PEPPERS, HASH_PEPPER_KID, the token signing keys,
#          ORIGINS_SIGNING_KEY) stay in api only, PROVIDER_KEYS,
#          S3_SECRET_ACCESS_KEY and the alert channels' secrets
#          (ALERT_TELEGRAM_BOT_TOKEN, ALERT_WEBHOOK_URL) in api and worker
#          only, and no raw Coolify secret (SERVICE_PASSWORD_*,
#          SERVICE_USER_*) survives anywhere, as services take them under
#          names of their own. The worker keeps
#          PROVIDER_KEYS (it decodes untrusted images and opens only the
#          panel's provider credentials).
#  12. BACKUP_KEEP_DAYS, as compose hands it to the postgres service
#      (pg-backup removes the local and off-site copies older than that), to
#      the api (the storage page names that age when a store is abandoned),
#      to the worker (the copies on the storage pool's stores go at that
#      age) and to the website's build (the privacy page names it), is one
#      figure, a whole number of days from 1 to 3650 that all read the same
#      way; the file's default and .env.example keep 14.
#  13. The worker mounts the volume postgres writes its backups to
#      (pg-backups at /backups) at /backups, read only: it copies those files
#      to the storage pool's marked stores and never writes there. No other
#      service mounts that volume. The backup of the media (media-backups at
#      /media-backups) is mounted by the worker alone, which writes it.
#  14. Every service logs with the json-file driver, rotated at max-size 20m
#      with max-file 5 (the render, so what Docker gets), set once in the file
#      as the anchor `logging: &logging` that every other service names with
#      `logging: *logging`: no container's logs fill the disk.
#  15. The PostgreSQL settings reach the server's command (the postgres
#      service's `-c` pairs in the render, so what the server starts with),
#      each exactly once: checkpoint_timeout 15min, random_page_cost 1.1,
#      effective_io_concurrency 200, track_io_timing on,
#      autovacuum_max_workers 4, autovacuum_naptime 30s,
#      autovacuum_vacuum_cost_limit 2000 and autovacuum_work_mem 256MB as
#      they are; max_wal_size, work_mem and maintenance_work_mem from
#      PG_MAX_WAL_SIZE, PG_WORK_MEM and PG_MAINTENANCE_WORK_MEM (the file
#      passes each as ${VAR:-default}); every size a whole number with its
#      unit (kB, MB, GB or TB) and at least what PostgreSQL takes
#      (max_wal_size 32MB, work_mem 64kB, maintenance_work_mem and
#      autovacuum_work_mem 1MB); rendered with .env.example, without the
#      three (the file's defaults) and with each env file named on the
#      command line; the shared files keep 4GB, 16MB and 512MB.
set -eu

here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
compose="$here/docker-compose.yml"
example="$here/.env.example"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
status=0

sed '/^[[:space:]]*exclude_from_hc:/d' "$compose" > "$work/compose.yml"
if docker compose --project-directory "$root" -f "$work/compose.yml" --env-file "$example" config > "$work/rendered.yml" 2> "$work/err"; then
  echo "check: compose file is valid"
else
  grep -v 'level=warning' "$work/err" >&2 || true
  echo "check: compose file is NOT valid" >&2
  status=1
fi

grep -o '\${[A-Z0-9_]*' "$compose" | sed 's/^\${//' | sort -u > "$work/used"
grep -E '^[A-Z0-9_]+=' "$example" | cut -d= -f1 | sort -u > "$work/listed"
missing=$(comm -23 "$work/used" "$work/listed")
unused=$(comm -13 "$work/used" "$work/listed")
if [ -n "$missing" ]; then
  echo "check: used but not in .env.example: $(echo $missing)" >&2
  status=1
fi
if [ -n "$unused" ]; then
  echo "check: in .env.example but not used: $(echo $unused)" >&2
  status=1
fi
[ -n "$missing$unused" ] || echo "check: .env.example lists exactly the variables the file uses"

awk '/^# ── Required/ { on = 1; next } /^# ──/ { on = 0 } on && /^[A-Z0-9_]+=/ { sub("=.*", ""); print }' "$example" | sort -u > "$work/required-listed"
grep -o '\${[A-Z0-9_]*:?' "$compose" | sed 's/^\${//; s/:?$//' | sort -u > "$work/required-used"
if cmp -s "$work/required-listed" "$work/required-used"; then
  echo "check: the required variables of .env.example are the ones the file requires"
else
  echo "check: required in .env.example but not in the file: $(echo $(comm -23 "$work/required-listed" "$work/required-used"))" >&2
  echo "check: required by the file but not in .env.example's Required block: $(echo $(comm -13 "$work/required-listed" "$work/required-used"))" >&2
  status=1
fi

# COPY --chmod without an execute bit into a directory COPY creates: the
# directory gets that mode too. Directories made beforehand (install -d -m 0755)
# are listed as known; anything else ending in "/" with such a mode fails.
bad_copies=""
for dockerfile in "$root"/deploy/docker/*.Dockerfile; do
  made=$(grep -oE 'install -d -m 0?755 [^ &;]+' "$dockerfile" | awk '{print $NF}' | sed 's:/*$::')
  # "<mode> <destination>" for every COPY with --chmod.
  grep -E '^COPY .*--chmod=[0-7]+ ' "$dockerfile" \
    | sed -E 's/.*--chmod=([0-7]+) .* ([^ ]+)$/\1 \2/' > "$work/copies" || true
  while read -r mode dest; do
    [ -n "$mode" ] || continue
    case "$dest" in */) ;; *) continue ;; esac
    owner=$(printf '%s' "$mode" | tail -c 3 | cut -c1)
    [ $((owner % 2)) -eq 1 ] && continue
    dir=$(echo "$dest" | sed 's:/*$::')
    echo "$made" | grep -qx "$dir" && continue
    bad_copies="$bad_copies $(basename "$dockerfile"):$dest"
  done < "$work/copies"
done
if [ -z "$bad_copies" ]; then
  echo "check: no restrictive COPY --chmod into a directory the copy creates"
else
  echo "check: COPY --chmod without an execute bit into a new directory (it gets that mode):$bad_copies" >&2
  status=1
fi

# Services with a top-level `ports:` key, from the rendered file.
published=$(awk '
  /^services:/ { in_services = 1; next }
  in_services && /^[^ ]/ { in_services = 0 }
  in_services && /^  [a-z0-9_-]+:$/ { svc = $1; sub(":", "", svc) }
  in_services && /^    ports:/ { print svc }
' "$work/rendered.yml" | sort -u | tr '\n' ' ')
if [ "$published" = "livekit " ]; then
  echo "check: only livekit publishes host ports"
else
  echo "check: services publishing host ports: ${published:-none} (expected: livekit)" >&2
  status=1
fi

# The start scripts in their "write the file and stop" mode, with sample values.
sample_secret=sample0123456789abcdefghijklmnopqrstuvwxyz
if CENTRIFUGO_TOKEN_HMAC_SECRET="$sample_secret" CENTRIFUGO_API_KEY=sample-api-key-0123456789 KV_RT_PASSWORD=sample \
   CENTRIFUGO_PROXY_KEY=sample-proxy-key-0123456789abcdefghij CENTRIFUGO_PROXY_URL=http://api:8081 \
   CENTRIFUGO_ALLOWED_ORIGINS=https://admin.example.com CENTRIFUGO_TEMPLATE="$root/deploy/centrifugo/config.json" \
   CENTRIFUGO_CONFIG_OUT="$work/centrifugo.json" CENTRIFUGO_CONFIG_ONLY=1 sh "$root/deploy/centrifugo/start.sh" \
   && LIVEKIT_API_KEY=sample LIVEKIT_API_SECRET="$sample_secret" LIVEKIT_WEBHOOK_URL=http://api:8080/v1/webhooks/livekit \
   LIVEKIT_NODE_IP=203.0.113.10 LIVEKIT_TEMPLATE="$root/deploy/livekit/livekit.yaml" LIVEKIT_CONFIG_OUT="$work/livekit.yaml" \
   LIVEKIT_CONFIG_ONLY=1 sh "$root/deploy/livekit/start.sh" \
   && printf '%s\n' "$sample_secret" > "$work/relay-secret" \
   && CONFIG_ONLY=1 CONF="$work/turnserver.conf" SECRET_FILE="$work/relay-secret" PUBLIC_IP=198.51.100.7 PEER_IPS=203.0.113.10 \
   sh "$root/deploy/relay/configure.sh"; then
  echo "check: realtime, media and relay configurations render"
else
  echo "check: a configuration template does NOT render" >&2
  status=1
fi

# The admin second factor: on in the shared files; off only in a stack's own variables, never silently.
totp_line='- ADMIN_TOTP_REQUIRED=${ADMIN_TOTP_REQUIRED:-true}'
# The value compose gives NAME in SECTION ("environment", or "args" of its
# build) of SERVICE, rendered with ENV_FILE (the JSON render, so `export`,
# quotes and comments in an env file read as on a deploy): "=<value>", or
# "unset" without one; fails when compose refuses the file.
#   service_value SERVICE SECTION NAME ENV_FILE
service_value() {
  docker compose --project-directory "$root" -f "$work/compose.yml" --env-file "$4" config --format json "$1" > "$work/service.json" 2> /dev/null || return 1
  awk -v svc="$1" -v section="$2" -v name="$3" '
    $0 == "    \"" svc "\": {" { inside = 1; next }
    inside && $0 ~ ("^ *\"" section "\": [{]$") { open = 1; next }
    open && /^ *[}]/ { exit }
    open && index($0, "\"" name "\": \"") { value = $0; sub(/^ *"[A-Za-z0-9_]+": "/, "", value); sub(/",?$/, "", value); found = 1; print "=" value; exit }
    END { if (!found) print "unset" }
  ' "$work/service.json"
}
# The api service's ADMIN_TOTP_REQUIRED rendered with env file $1.
api_totp() {
  service_value api environment ADMIN_TOTP_REQUIRED "$1"
}
# How the API takes a rendered value: on, off or invalid (it does not start).
totp_state() {
  case $1 in
    unset | =) echo on; return ;;
  esac
  case $(printf '%s' "${1#=}" | sed 's/^[[:space:]]*//; s/[[:space:]]*$//' | tr 'A-Z' 'a-z') in
    true | 1 | yes | on) echo on ;;
    false | 0 | no | off) echo off ;;
    *) echo invalid ;;
  esac
}
totp_warned=0
totp_failed=0
if ! grep -Eq '^[[:space:]]*- ADMIN_TOTP_REQUIRED=\$\{ADMIN_TOTP_REQUIRED:-true\}$' "$compose"; then
  echo "check: docker-compose.yml does not pass the api service \"$totp_line\": a stack that leaves it unset may sign admins in without a second factor" >&2
  totp_failed=1
fi
# The acknowledgement that lets a production API start with the second factor off: no default.
ack_value=test-stack-only
ack_line='- ADMIN_TOTP_OFF_ACK=${ADMIN_TOTP_OFF_ACK:-}'
if ! grep -Eq '^[[:space:]]*- ADMIN_TOTP_OFF_ACK=\$\{ADMIN_TOTP_OFF_ACK:-\}$' "$compose"; then
  echo "check: docker-compose.yml does not pass the api service \"$ack_line\": the acknowledgement of a test stack's switch must come from its own variables, never a default" >&2
  totp_failed=1
fi
sed '/ADMIN_TOTP_REQUIRED/d' "$example" > "$work/totp-unset.env"
for env_file in "$work/totp-unset.env" "$example" "$@"; do
  case $env_file in
    "$work/totp-unset.env") name="a stack without ADMIN_TOTP_REQUIRED"; shared=1 ;;
    "$example") name=".env.example"; shared=1 ;;
    *) name=$env_file; shared=0 ;;
  esac
  if [ ! -f "$env_file" ]; then
    echo "check: no such env file: $env_file" >&2
    totp_failed=1
    continue
  fi
  if ! value=$(api_totp "$env_file"); then
    echo "check: compose does not render with $name" >&2
    totp_failed=1
    continue
  fi
  ack=$(service_value api environment ADMIN_TOTP_OFF_ACK "$env_file") || ack=unset
  [ "$ack" != unset ] || ack==
  if [ "$shared" -eq 1 ] && [ "$ack" != = ]; then
    echo "check: $name sets the api's ADMIN_TOTP_OFF_ACK: the shared files keep it empty (a test stack sets it in its own variables)" >&2
    totp_failed=1
  fi
  node_env=$(service_value api environment NODE_ENV "$env_file") || node_env=unset
  case $(totp_state "$value") in
    on) ;;
    off)
      if [ "$shared" -eq 1 ]; then
        echo "check: $name gives the api ADMIN_TOTP_REQUIRED${value}: the shared files must keep the second factor on (set it off in a test stack's own variables)" >&2
        totp_failed=1
      elif [ "$node_env" = =production ] && [ "$ack" != "=$ack_value" ]; then
        echo "check: $name gives the api ADMIN_TOTP_REQUIRED${value} without ADMIN_TOTP_OFF_ACK=$ack_value: the api runs with NODE_ENV=production and does not start" >&2
        totp_failed=1
      else
        echo "check: WARNING: $name gives the api ADMIN_TOTP_REQUIRED${value} (acknowledged by ADMIN_TOTP_OFF_ACK): every admin signs in with the password alone (no TOTP), and the provider, SMS routing and legal writes need no second factor; test stacks only" >&2
        totp_warned=1
      fi
      ;;
    invalid)
      echo "check: $name gives the api ADMIN_TOTP_REQUIRED${value}, which is not true or false: the API does not start" >&2
      totp_failed=1
      ;;
  esac
done
# The API's own example (local and native runs): off there is a WARNING too.
api_example="$root/server/apps/api/.env.example"
if [ -f "$api_example" ]; then
  api_value=$(sed -n 's/^[[:space:]]*ADMIN_TOTP_REQUIRED=//p' "$api_example" | tail -n 1)
  if [ -n "$api_value" ]; then
    case $(totp_state "=$api_value") in
      off)
        echo "check: WARNING: server/apps/api/.env.example sets ADMIN_TOTP_REQUIRED=$api_value: admins sign in with the password alone and the owner-only writes need no second factor" >&2
        totp_warned=1
        ;;
      invalid)
        echo "check: server/apps/api/.env.example sets ADMIN_TOTP_REQUIRED=$api_value, which is not true or false" >&2
        totp_failed=1
        ;;
    esac
  fi
fi
if [ "$totp_failed" -eq 1 ]; then
  status=1
elif [ "$totp_warned" -eq 0 ]; then
  echo "check: ADMIN_TOTP_REQUIRED stays true: admin sign-in asks for a TOTP code"
fi

# The admin panel's default language: a language of the panel and of the brand, or the container stops.
locale_line='- ADMIN_DEFAULT_LOCALE=${ADMIN_DEFAULT_LOCALE:-fa}'
locale_failed=0
if ! grep -Eq '^[[:space:]]*- ADMIN_DEFAULT_LOCALE=\$\{ADMIN_DEFAULT_LOCALE:-fa\}$' "$compose"; then
  echo "check: docker-compose.yml does not pass the admin service \"$locale_line\": the panel's default language would not reach its container" >&2
  locale_failed=1
fi
sed '/ADMIN_DEFAULT_LOCALE/d' "$example" > "$work/locale-unset.env"
for env_file in "$work/locale-unset.env" "$example" "$@"; do
  case $env_file in
    "$work/locale-unset.env") name="a stack without ADMIN_DEFAULT_LOCALE" ;;
    "$example") name=".env.example" ;;
    *) name=$env_file ;;
  esac
  [ -f "$env_file" ] || continue
  if ! value=$(service_value admin environment ADMIN_DEFAULT_LOCALE "$env_file"); then
    echo "check: compose does not render with $name" >&2
    locale_failed=1
    continue
  fi
  # As admin-runtime.sh reads it: CR/LF dropped, trimmed, empty is fa.
  locale=$(printf '%s' "${value#=}" | sed 's/\\[rn]//g; s/^[[:space:]]*//; s/[[:space:]]*$//')
  [ "$value" != unset ] || locale=
  [ -n "$locale" ] || locale=fa
  case $locale in
    en | fa | tr) ;;
    *)
      echo "check: $name gives the admin ADMIN_DEFAULT_LOCALE=$locale: not a panel language (en, fa, tr); the admin container does not start" >&2
      locale_failed=1
      continue
      ;;
  esac
  brand=$(service_value admin args BRAND "$env_file" || echo unset)
  brand=${brand#=}
  case $brand in
    '' | unset | *[!A-Za-z0-9_-]*) continue ;;
  esac
  brand_json="$root/brands/$brand/brand.json"
  [ -f "$brand_json" ] || continue
  brand_locales=$(tr -d '\n' < "$brand_json" | grep -o '"locales"[[:space:]]*:[[:space:]]*\[[^]]*\]' | grep -o '"[a-z][a-z]"' | tr -d '"' | tr '\n' ' ')
  case " $brand_locales" in
    *" $locale "*) ;;
    *)
      echo "check: $name gives the admin ADMIN_DEFAULT_LOCALE=$locale, which brand $brand does not have (its languages: ${brand_locales% }); the admin container does not start" >&2
      locale_failed=1
      ;;
  esac
done
if [ "$locale_failed" -eq 1 ]; then
  status=1
else
  echo "check: ADMIN_DEFAULT_LOCALE is a language of the admin panel"
fi

# The storage pool's switches: no plain transport in production, private addresses one by one.
storage_failed=0
sed '/STORAGE_ALLOW_INSECURE\|STORAGE_PRIVATE_ALLOW/d' "$example" > "$work/storage-unset.env"
storage_services=$(awk '
  /^  [a-z][a-z0-9-]*:$/ { svc = $1; sub(/:$/, "", svc) }
  /^      - STORAGE_ALLOW_INSECURE=/ { print svc }
' "$compose" | sort -u)
if [ -z "$storage_services" ]; then
  echo "check: no service takes STORAGE_ALLOW_INSECURE: the storage pool's switches would not reach the servers" >&2
  storage_failed=1
fi
for env_file in "$work/storage-unset.env" "$example" "$@"; do
  case $env_file in
    "$work/storage-unset.env") name="a stack without the storage pool's variables" ;;
    "$example") name=".env.example" ;;
    *) name=$env_file ;;
  esac
  [ -f "$env_file" ] || continue
  for svc in $storage_services; do
    if ! insecure=$(service_value "$svc" environment STORAGE_ALLOW_INSECURE "$env_file"); then
      echo "check: compose does not render with $name" >&2
      storage_failed=1
      continue 2
    fi
    case $(printf '%s' "${insecure#=}" | sed 's/^[[:space:]]*//; s/[[:space:]]*$//' | tr 'A-Z' 'a-z') in
      false | 0 | no | off) ;;
      true | 1 | yes | on)
        echo "check: $name gives the $svc STORAGE_ALLOW_INSECURE${insecure}: plain http and FTP are refused in production; the $svc does not start" >&2
        storage_failed=1
        ;;
      *)
        echo "check: $name gives the $svc STORAGE_ALLOW_INSECURE${insecure}, which is not true or false: the $svc does not start" >&2
        storage_failed=1
        ;;
    esac
    allow=$(service_value "$svc" environment STORAGE_PRIVATE_ALLOW "$env_file") || allow=unset
    [ "$allow" != unset ] || allow==
    set -f
    for entry in $(printf '%s' "${allow#=}" | tr ',' ' '); do
      address=${entry%/*}
      [ "$address" = "$entry" ] && prefix= || prefix=${entry##*/}
      address=${address#[}
      address=${address%]}
      case $address in
        *:*) family=6; good=$(printf '%s' "$address" | grep -Ec '^[0-9A-Fa-f:.]+$' || true) ;;
        *) family=4; good=$(printf '%s' "$address" | grep -Ec '^((25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])[.]){3}(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])$' || true) ;;
      esac
      case "$family:$prefix" in
        4: | 4:32 | 6: | 6:128) ;;
        *) good=0 ;;
      esac
      if [ "$good" -ne 1 ]; then
        echo "check: $name gives the $svc a STORAGE_PRIVATE_ALLOW entry that is not one address (bare, /32 or /128): $entry; the $svc does not start" >&2
        storage_failed=1
      fi
    done
    set +f
  done
done
if [ "$storage_failed" -eq 1 ]; then
  status=1
else
  echo "check: the storage pool allows no plain transport and private addresses one by one ($(echo $storage_services))"
fi

# Each container's variables as Coolify hands them over, and the start step that cuts them down.
api_only='DATA_KEYS DATA_KEY_ID HASH_PEPPERS HASH_PEPPER_KID AUTH_JWT_PRIVATE_KEY AUTH_JWT_SECRET AUTH_JWT_PREVIOUS_SECRET ORIGINS_SIGNING_KEY'
api_worker='PROVIDER_KEYS S3_SECRET_ACCESS_KEY ALERT_TELEGRAM_BOT_TOKEN ALERT_WEBHOOK_URL'
# Services whose base image's entrypoint switches to the service's user itself (postgres: gosu, run by pg-start).
self_switching='postgres'
scrub_failed=0

# The services of a JSON render.
json_services() {
  awk '
    /^  "services": \{$/ { on = 1; next }
    on && /^  [}]/ { exit }
    on && /^    "[^"]+": \{$/ { name = $0; sub(/^    "/, "", name); sub(/": \{$/, "", name); print name }
  ' "$1"
}
# A service's environment names in a JSON render, sorted.
json_env_names() {
  awk -v svc="$2" '
    /^  "services": \{$/ { on = 1; next }
    on && /^  [}]/ { exit }
    on && $0 == "    \"" svc "\": {" { inside = 1; next }
    inside && /^    [}]/ { exit }
    inside && $0 == "      \"environment\": {" { env = 1; next }
    env && /^      [}]/ { exit }
    env && /^        "/ { name = $0; sub(/^ *"/, "", name); sub(/".*/, "", name); print name }
  ' "$1" | sort -u
}
# A service's build context, Dockerfile, target, first compose entrypoint word, the first two words of its
# compose health check (NONE: turned off) and its compose user, one per line ("-": none).
json_build() {
  awk -v svc="$2" '
    function val(s) { sub(/^[^"]*"[^"]*": "/, "", s); sub(/",?$/, "", s); return s }
    function item(s) { sub(/^ *"/, "", s); sub(/",?$/, "", s); return s }
    /^  "services": \{$/ { on = 1; next }
    on && /^  [}]/ { on = 0 }
    !on { next }
    $0 == "    \"" svc "\": {" { inside = 1; next }
    inside && /^    [}]/ { inside = 0 }
    !inside { next }
    /^      "build": \{$/ { build = 1; next }
    build && /^      [}]/ { build = 0; next }
    build && /^        "context": "/ { ctx = val($0) }
    build && /^        "dockerfile": "/ { df = val($0) }
    build && /^        "target": "/ { tg = val($0) }
    /^      "entrypoint": \[$/ { list = 1; next }
    list && /^      \]/ { list = 0; next }
    list && ep == "" { ep = item($0) }
    /^      "healthcheck": \{$/ { hc = 1; next }
    hc && /^      [}]/ { hc = 0; next }
    hc && /^        "disable": true/ { hcoff = 1 }
    hc && /^        "test": \[$/ { tl = 1; next }
    tl && /^        \]/ { tl = 0; next }
    tl && n < 2 { t[++n] = item($0) }
    /^      "user": "/ { usr = val($0) }
    END {
      print (ctx == "" ? "-" : ctx); print (df == "" ? "-" : df)
      print (tg == "" ? "-" : tg); print (ep == "" ? "-" : ep)
      if (hcoff || t[1] == "NONE") print "NONE"; else if (n == 0) print "-"; else print t[1] " " t[2]
      print (usr == "" ? "-" : usr)
    }
  ' "$1"
}
# A Dockerfile stage (following its FROM chain): the first word of its exec-form ENTRYPOINT, the source of its
# COPY to /etc/env-scrub/service.keep, the first word of its HEALTHCHECK's command (/bin/sh for the shell form,
# NONE when turned off), its USER ("-": none in the file), the user its ENTRYPOINT switches to (the word after
# su-exec, or chroot's --userspec; "-": none) and the ENV and ARG names it declares (which its image.keep holds).
stage_info() {
  awk -v target="$2" '
    function trim(s) { sub(/^[[:space:]]+/, "", s); sub(/[[:space:]]+$/, "", s); return s }
    # The user an exec-form ENTRYPOINT switches to: the word after su-exec, or chroot --userspec=.
    function switch_of(arr,   s, n, parts, i, j, base, v) {
      s = arr
      sub(/^\[[[:space:]]*"/, "", s); sub(/"[[:space:]]*\][[:space:]]*$/, "", s)
      n = split(s, parts, /"[[:space:]]*,[[:space:]]*"/)
      for (i = 1; i <= n; i++) {
        base = parts[i]; sub(/.*\//, "", base)
        if (base == "su-exec" && i < n) return parts[i + 1]
        if (base == "chroot") for (j = i + 1; j <= n; j++) if (parts[j] ~ /^--userspec=/) { v = parts[j]; sub(/^--userspec=/, "", v); return v }
      }
      return "-"
    }
    {
      line = $0
      while (line ~ /\\[[:space:]]*$/) {
        sub(/\\[[:space:]]*$/, "", line)
        if ((getline more) <= 0) break
        line = line " " more
      }
      line = trim(line)
      if (line == "" || line ~ /^#/) next
      k = split(line, w, /[[:space:]]+/)
      op = toupper(w[1])
      if (op == "FROM") {
        base = ""; name = ""
        for (i = 2; i <= k; i++) {
          if (w[i] ~ /^--/) continue
          if (base == "") { base = w[i]; continue }
          if (toupper(w[i]) == "AS" && i < k) { name = w[i + 1]; break }
        }
        stages++
        cur = (name != "") ? name : ("#" stages)
        parent[cur] = base
        last = cur
        next
      }
      if (cur == "") next
      if (op == "ENTRYPOINT") {
        rest = trim(substr(line, length(w[1]) + 1))
        if (rest ~ /^\[/) { first = rest; sub(/^\[[[:space:]]*"/, "", first); sub(/".*/, "", first); sw[cur] = switch_of(rest) } else { first = "/bin/sh"; sw[cur] = "-" }
        ep[cur] = first
      } else if (op == "USER") {
        usr[cur] = w[2]
      } else if (op == "HEALTHCHECK") {
        if (toupper(w[2]) == "NONE") hc[cur] = "NONE"
        else if (match(line, /[[:space:]]CMD[[:space:]]+/)) {
          cmd = substr(line, RSTART + RLENGTH)
          if (cmd ~ /^\[/) { first = cmd; sub(/^\[[[:space:]]*"/, "", first); sub(/".*/, "", first) } else first = "/bin/sh"
          hc[cur] = first
        }
      } else if ((op == "COPY" || op == "ADD") && w[k] == "/etc/env-scrub/service.keep") {
        src = w[k - 1]
        for (i = 2; i < k; i++) if (w[i] ~ /^--from=/) src = "-"
        keep[cur] = src
      } else if (op == "ENV") {
        if (k >= 2 && w[2] !~ /=/) names[cur] = names[cur] " " w[2]
        else for (i = 2; i <= k; i++) if (w[i] ~ /^[A-Za-z_][A-Za-z0-9_]*=/) { nm = w[i]; sub(/=.*/, "", nm); names[cur] = names[cur] " " nm }
      } else if (op == "ARG") {
        for (i = 2; i <= k; i++) { nm = w[i]; sub(/=.*/, "", nm); if (nm ~ /^[A-Za-z_][A-Za-z0-9_]*$/) names[cur] = names[cur] " " nm }
      }
    }
    END {
      s = (target != "-") ? target : last
      e = ""; d = ""; kp = ""; h = ""; u = ""; all = ""; hops = 0
      while ((s in parent) && hops++ < 64) {
        if (e == "" && (s in ep)) { e = ep[s]; d = sw[s] }
        if (kp == "" && (s in keep)) kp = keep[s]
        if (h == "" && (s in hc)) h = hc[s]
        if (u == "" && (s in usr)) u = usr[s]
        all = all names[s]
        s = parent[s]
      }
      print (e == "" ? "-" : e); print (kp == "" ? "-" : kp); print (h == "" ? "-" : h)
      print (u == "" ? "-" : u); print (d == "" ? "-" : d); print all
    }
  ' "$1"
}
# The names an image's keep step writes to image.keep (env-scrub --image-keep, the script itself), given the
# stage's ENV and ARG names ($1) and the names a platform injects as build ARGs into every stage ($2), each set
# to a placeholder; fails when the script does.
image_keep_names() {
  # shellcheck disable=SC2046,SC2086
  env -i PATH="$PATH" $(printf '%s=x\n' $1 $2) sh "$root/deploy/scripts/env-scrub.sh" --image-keep 2> /dev/null
}
# A keep file's names, sorted (comments and blank lines dropped).
keep_names() {
  sed 's/#.*//; s/^[[:space:]]*//; s/[[:space:]]*$//; /^$/d' "$1" | sort -u
}
in_list() {
  printf '%s\n' $2 | grep -qxF "$1"
}

if docker compose --project-directory "$root" -f "$work/compose.yml" --env-file "$example" config --format json > "$work/plain.json" 2> /dev/null; then
  services=$(json_services "$work/plain.json")
  # (a) Coolify's env_file, .env.example standing in for its .env.
  cp "$example" "$work/coolify.env"
  # The stack's variables, which a platform that injects build ARGs hands to every stage of every image.
  injected=$(grep -E '^[A-Za-z_][A-Za-z0-9_]*=' "$work/coolify.env" | cut -d= -f1 | sort -u | tr '\n' ' ')
  {
    echo "services:"
    for svc in $services; do printf '  %s:\n    env_file: ["%s"]\n' "$svc" "$work/coolify.env"; done
  } > "$work/overlay.yml"
  if docker compose --project-directory "$root" -f "$work/compose.yml" -f "$work/overlay.yml" --env-file "$example" config --format json > "$work/coolify.json" 2> /dev/null; then
    : > "$work/exposure"
    for svc in $services; do
      json_env_names "$work/coolify.json" "$svc" > "$work/held-$svc"
      guarded=$(grep -xE "$(echo $api_only $api_worker | tr ' ' '|')" "$work/held-$svc" | tr '\n' ' ' || true)
      raw=$(grep -cE '^SERVICE_(PASSWORD|USER)_' "$work/held-$svc" || true)
      printf '%s|%s raw SERVICE_PASSWORD_*/SERVICE_USER_* values\t%s\n' "${guarded% }" "$raw" "$svc" >> "$work/exposure"
    done
    sort "$work/exposure" | awk -F '\t' '
      $1 != key { if (key != "") print key "\t" list; key = $1; list = $2; next }
      { list = list " " $2 }
      END { if (key != "") print key "\t" list }
    ' | while IFS="$(printf '\t')" read -r held list; do
      echo "check: on Coolify (the stack's env_file in every service), without the scrub $list would each hold ${held%%|*} and ${held#*|}"
    done
  else
    echo "check: compose does not render with an env_file overlay (Coolify's own)" >&2
    scrub_failed=1
  fi

  converted=""
  switched=""
  for svc in $services; do
    { read -r ctx; read -r dockerfile; read -r target; read -r override; read -r compose_hc; read -r compose_user; } <<EOF_BUILD
$(json_build "$work/plain.json" "$svc")
EOF_BUILD
    entry=-; keep_src=-; image_hc=-; image_user=-; switch_to=-; image_names=
    if [ "$dockerfile" != - ] && [ -f "$ctx/$dockerfile" ]; then
      { read -r entry; read -r keep_src; read -r image_hc; read -r image_user; read -r switch_to; read -r image_names || image_names=; } <<EOF_STAGE
$(stage_info "$ctx/$dockerfile" "$target")
EOF_STAGE
    fi
    [ "$override" = - ] || { entry=$override; switch_to=-; }
    # (b) The health check, compose's or else the image's, runs through the scrub.
    case $compose_hc in
      - ) hc_cmd=$image_hc ;;
      NONE) hc_cmd=NONE ;;
      CMD\ *) hc_cmd=${compose_hc#CMD } ;;
      *) hc_cmd=/bin/sh ;;
    esac
    case $hc_cmd in
      - | NONE | /usr/local/bin/env-scrub) ;;
      *)
        echo "check: $svc's health check runs $hc_cmd, not /usr/local/bin/env-scrub: it would run with every variable of the stack (use [\"CMD\", \"/usr/local/bin/env-scrub\", ...])" >&2
        scrub_failed=1
        ;;
    esac
    # (b) The start step.
    if [ "$entry" != /usr/local/bin/env-scrub ]; then
      if [ "$dockerfile" = - ]; then
        where="its image is not built from this repository"
      else
        where="the ENTRYPOINT of $dockerfile$([ "$target" = - ] || echo " ($target)"), or a compose entrypoint"
      fi
      echo "check: $svc does not start through /usr/local/bin/env-scrub ($where): it would hold every variable of the stack" >&2
      scrub_failed=1
      cp "$work/held-$svc" "$work/kept-$svc" 2> /dev/null || : > "$work/kept-$svc"
      continue
    fi
    # (b) docker exec and health checks run as the image's user, root; the service switches to its own. A compose
    # user would set both at once.
    if [ "$compose_user" != - ]; then
      echo "check: $svc sets user: $compose_user in compose: docker exec and health checks would run as the service's own user (leave the user to the image)" >&2
      scrub_failed=1
    fi
    case $image_user in
      root | 0 | root:root | 0:0) ;;
      -)
        echo "check: $svc's image ($dockerfile) sets no USER: it must say USER root (its base image may set another), the user of docker exec and health checks" >&2
        scrub_failed=1
        ;;
      *)
        echo "check: $svc's image runs docker exec and its health checks as $image_user, the user its service may run as: until their own scrub they hold every variable of the stack, which that user can read (USER root; the service switches after env-scrub)" >&2
        scrub_failed=1
        ;;
    esac
    case $switch_to in
      -)
        if in_list "$svc" "$self_switching"; then
          switched="$switched $svc:(its base image's entrypoint)"
        else
          echo "check: $svc's ENTRYPOINT does not switch to a user of its own after env-scrub (su-exec USER, or chroot --userspec=UID:GID): it would run as root, the user of docker exec and health checks" >&2
          scrub_failed=1
        fi
        ;;
      root | root:* | 0 | 0:* | :* | '')
        echo "check: $svc's ENTRYPOINT switches to $switch_to after env-scrub: it must be a user of its own, not root" >&2
        scrub_failed=1
        ;;
      *) switched="$switched $svc:$switch_to" ;;
    esac
    case $keep_src in
      deploy/env/*.keep) ;;
      *)
        echo "check: $svc's image copies no keep file of deploy/env to /etc/env-scrub/service.keep: env-scrub refuses to start it" >&2
        scrub_failed=1
        : > "$work/kept-$svc"
        continue
        ;;
    esac
    if [ ! -f "$ctx/$keep_src" ]; then
      echo "check: $svc's image copies $keep_src, which does not exist" >&2
      scrub_failed=1
      : > "$work/kept-$svc"
      continue
    fi
    converted="$converted $svc"
    # (c) The keep file the image copies lists exactly the service's environment names.
    json_env_names "$work/plain.json" "$svc" > "$work/want-$svc"
    keep_names "$ctx/$keep_src" > "$work/keep-$svc"
    if ! cmp -s "$work/want-$svc" "$work/keep-$svc"; then
      echo "check: $keep_src (copied by $svc's image) differs from the service's environment: missing $(echo $(comm -23 "$work/want-$svc" "$work/keep-$svc")); extra $(echo $(comm -13 "$work/want-$svc" "$work/keep-$svc")) (deploy/coolify/env-keep.sh --write $svc)" >&2
      scrub_failed=1
    fi
    # (d) The image's keep list as its keep step writes it when every variable of the stack is injected as a build
    # ARG: none of the protected names.
    if ! image_keep=$(image_keep_names "$image_names" "$injected"); then
      echo "check: env-scrub --image-keep fails for $svc's image" >&2
      scrub_failed=1
      image_keep=$image_names
    fi
    listed=$(printf '%s\n' $image_keep | grep -xE "$(echo $api_only $api_worker | tr ' ' '|')|SERVICE_(PASSWORD|USER)_.*" | tr '\n' ' ')
    if [ -n "$listed" ]; then
      echo "check: $svc's image keep step (env-scrub --image-keep) lists ${listed% } when the platform injects the stack's variables as build ARGs: every container of the image would keep them" >&2
      scrub_failed=1
    fi
    # (d) The scrub on what Coolify hands it: the keep file, the image's keep list, the four always kept.
    { cat "$work/keep-$svc"; printf '%s\n' $image_keep PATH HOME HOSTNAME TERM; } | sort -u > "$work/keepset-$svc"
    comm -12 "$work/held-$svc" "$work/keepset-$svc" > "$work/kept-$svc"
  done
  converted=${converted# }
  [ -z "$converted" ] || echo "check: $converted start through env-scrub, each image with a keep file of its service, and their health checks run through it"
  [ -z "$switched" ] || echo "check: the images run docker exec and health checks as root, and each service switches to its own user after the scrub:$switched"

  # (c) Every service has deploy/env/<service>.keep, and every keep file belongs to a service and lists exactly
  # its names.
  keep_drift=0
  keep_files=""
  for svc in $services; do
    file="$root/deploy/env/$svc.keep"
    if [ ! -f "$file" ]; then
      echo "check: deploy/env/$svc.keep is missing (deploy/coolify/env-keep.sh --write $svc)" >&2
      keep_drift=1
      continue
    fi
    keep_files="$keep_files $svc"
    json_env_names "$work/plain.json" "$svc" > "$work/want"
    keep_names "$file" > "$work/have"
    if ! cmp -s "$work/want" "$work/have"; then
      echo "check: deploy/env/$svc.keep differs from the service's environment names (deploy/coolify/env-keep.sh --write $svc)" >&2
      keep_drift=1
    fi
  done
  for file in "$root"/deploy/env/*.keep; do
    [ -f "$file" ] || continue
    in_list "$(basename "$file" .keep)" "$services" && continue
    echo "check: deploy/env/$(basename "$file") names no service of docker-compose.yml" >&2
    keep_drift=1
  done
  if [ "$keep_drift" -eq 0 ]; then
    echo "check: the keep files list exactly their services' environment names (deploy/env:$keep_files)"
  else
    scrub_failed=1
  fi

  # (d) What each service keeps.
  leak_failed=0
  for svc in $services; do
    leaked=""
    for name in $api_only; do
      [ "$svc" = api ] && break
      ! grep -qxF "$name" "$work/kept-$svc" || leaked="$leaked $name"
    done
    for name in $api_worker; do
      case $svc in api | worker) break ;; esac
      ! grep -qxF "$name" "$work/kept-$svc" || leaked="$leaked $name"
    done
    raw=$(grep -cE '^SERVICE_(PASSWORD|USER)_' "$work/kept-$svc" || true)
    [ "$raw" -eq 0 ] || leaked="$leaked and $raw raw SERVICE_PASSWORD_*/SERVICE_USER_* values"
    [ -n "$leaked" ] || continue
    echo "check: after the scrub $svc still holds$leaked" >&2
    leak_failed=1
  done
  worker_masters=$(for name in $api_only; do grep -xF "$name" "$work/kept-worker" 2> /dev/null || true; done | tr '\n' ' ')
  if [ -n "$worker_masters" ] || ! grep -qxF PROVIDER_KEYS "$work/kept-worker" 2> /dev/null; then
    echo "check: the worker's keys: ${worker_masters:+master keys it keeps: $worker_masters}$(grep -qxF PROVIDER_KEYS "$work/kept-worker" 2> /dev/null || echo 'PROVIDER_KEYS missing')" >&2
    leak_failed=1
  else
    echo "check: the worker holds PROVIDER_KEYS and none of the API's master keys"
  fi
  if [ "$leak_failed" -eq 0 ]; then
    echo "check: after the scrub the API's master keys stay in api, PROVIDER_KEYS, S3_SECRET_ACCESS_KEY and the alert channels' secrets in api and worker, and no raw SERVICE_PASSWORD_*/SERVICE_USER_* value anywhere ($converted)"
  else
    scrub_failed=1
  fi
else
  echo "check: compose does not render as JSON" >&2
  scrub_failed=1
fi
[ "$scrub_failed" -eq 0 ] || status=1

# The backups' keep days: one figure for pg-backup (postgres), the storage page (api), the pool's copies (worker) and the privacy page (web).
keep_failed=0
owner_keep_days=14
sed '/^[[:space:]]*BACKUP_KEEP_DAYS=/d' "$example" > "$work/keep-unset.env"
for env_file in "$work/keep-unset.env" "$example" "$@"; do
  case $env_file in
    "$work/keep-unset.env") name="a stack without BACKUP_KEEP_DAYS"; shared=1 ;;
    "$example") name=".env.example"; shared=1 ;;
    *) name=$env_file; shared=0 ;;
  esac
  [ -f "$env_file" ] || continue
  if ! pg_keep=$(service_value postgres environment BACKUP_KEEP_DAYS "$env_file") \
     || ! api_keep=$(service_value api environment BACKUP_KEEP_DAYS "$env_file") \
     || ! worker_keep=$(service_value worker environment BACKUP_KEEP_DAYS "$env_file") \
     || ! web_keep=$(service_value web args BACKUP_KEEP_DAYS "$env_file"); then
    echo "check: compose does not render with $name" >&2
    keep_failed=1
    continue
  fi
  if [ "$pg_keep" = unset ] || [ "$api_keep" = unset ] || [ "$worker_keep" = unset ]; then
    echo "check: docker-compose.yml does not pass BACKUP_KEEP_DAYS to $([ "$pg_keep" = unset ] && echo postgres || { [ "$api_keep" = unset ] && echo the api || echo the worker; }): pg-backup, the storage page and the copies on the pool's stores must read the same figure" >&2
    keep_failed=1
    continue
  fi
  if [ "$pg_keep" != "$api_keep" ]; then
    echo "check: $name gives postgres BACKUP_KEEP_DAYS${pg_keep} but the api BACKUP_KEEP_DAYS${api_keep}: the copies pg-backup removes and the age the admin panel names must be one figure" >&2
    keep_failed=1
    continue
  fi
  if [ "$pg_keep" != "$worker_keep" ]; then
    echo "check: $name gives postgres BACKUP_KEEP_DAYS${pg_keep} but the worker BACKUP_KEEP_DAYS${worker_keep}: the copies pg-backup removes and those the worker prunes on the pool's stores must be one figure" >&2
    keep_failed=1
    continue
  fi
  if [ "$pg_keep" != "$web_keep" ]; then
    echo "check: $name gives postgres BACKUP_KEEP_DAYS${pg_keep} but the website's build BACKUP_KEEP_DAYS${web_keep}: the privacy page must name the age at which the copies really go" >&2
    keep_failed=1
    continue
  fi
  days=${pg_keep#=}
  case $days in
    '' | *[!0-9]* | ?????*) ok=0 ;;
    *) days=$(echo "$days" | sed 's/^0*//'); [ -n "$days" ] || days=0; ok=1; [ "$days" -ge 1 ] && [ "$days" -le 3650 ] || ok=0 ;;
  esac
  if [ "$ok" -ne 1 ]; then
    echo "check: $name gives BACKUP_KEEP_DAYS${pg_keep}: not a whole number of days from 1 to 3650 (pg-backup and the API refuse it)" >&2
    keep_failed=1
  elif [ "$shared" -eq 1 ] && [ "$days" -ne "$owner_keep_days" ]; then
    echo "check: $name gives BACKUP_KEEP_DAYS=$days: the shared files keep $owner_keep_days days (a stack sets another figure in its own variables)" >&2
    keep_failed=1
  fi
done
if [ "$keep_failed" -eq 1 ]; then
  status=1
else
  echo "check: BACKUP_KEEP_DAYS is one figure for postgres, the api, the worker and the website ($owner_keep_days days unless a stack sets another)"
fi

# The backups' volume: postgres writes it at /backups, the worker reads it there, read only; nobody else mounts it.
# Each mount of it in the JSON render, one line per mount: service, target, ro or rw.
backup_mounts() {
  awk '
    /^  "services": [{]$/ { services = 1; next }
    services && /^  [}]/ { services = 0 }
    services && /^    "[^"]+": [{]$/ { name = $0; sub(/^    "/, "", name); sub(/": [{]$/, "", name); next }
    services && /^      "volumes": \[$/ { inside = 1; next }
    inside && /^      \]/ { inside = 0; next }
    inside && /^        [{]$/ { source = ""; target = ""; ro = "rw"; next }
    inside && /^          "source": "/ { source = $0; sub(/^ *"source": "/, "", source); sub(/",?$/, "", source) }
    inside && /^          "target": "/ { target = $0; sub(/^ *"target": "/, "", target); sub(/",?$/, "", target) }
    inside && /^          "read_only": true/ { ro = "ro" }
    inside && /^        [}]/ { if (source == "pg-backups" || source == "media-backups") print name, target, ro }
  ' "$1"
}
mounts_failed=0
if docker compose --project-directory "$root" -f "$work/compose.yml" --env-file "$example" config --format json > "$work/mounts.json" 2> /dev/null; then
  backup_mounts "$work/mounts.json" | sort > "$work/backup-mounts"
  printf '%s\n' 'postgres /backups rw' 'worker /backups ro' 'worker /media-backups rw' > "$work/backup-mounts.want"
  if ! cmp -s "$work/backup-mounts" "$work/backup-mounts.want"; then
    echo "check: the pg-backups volume must be mounted at /backups by postgres (read-write) and the worker (read only), and media-backups at /media-backups by the worker alone, by no other service; found:" >&2
    sed 's/^/check:   /' "$work/backup-mounts" >&2
    mounts_failed=1
  fi
else
  echo "check: compose does not render as JSON" >&2
  mounts_failed=1
fi
if [ "$mounts_failed" -eq 1 ]; then
  status=1
else
  echo "check: the worker reads the backups' volume at /backups, read only, and alone writes the media's at /media-backups"
fi

# The containers' logs: json-file, 20m, 5 files, on every service, from one anchor.
# Each service of a JSON render, one line: name, driver, max-size, max-file and the count of other options ("-": none).
service_logging() {
  awk '
    function val(s) { sub(/^[^"]*"[^"]*": "/, "", s); sub(/",?$/, "", s); return s }
    function flush() { if (name != "") print name, drv, size, files, extra }
    /^  "services": [{]$/ { on = 1; next }
    on && /^  [}]/ { flush(); name = ""; on = 0; next }
    !on { next }
    /^    "[^"]+": [{]$/ { flush(); name = $0; sub(/^    "/, "", name); sub(/": [{]$/, "", name); drv = "-"; size = "-"; files = "-"; extra = 0; lg = 0; opt = 0; next }
    /^      "logging": [{]$/ { lg = 1; next }
    lg && /^      [}]/ { lg = 0; next }
    lg && /^        "driver": "/ { drv = val($0); next }
    lg && /^        "options": [{]$/ { opt = 1; next }
    opt && /^        [}]/ { opt = 0; next }
    opt && /^          "max-size": "/ { size = val($0); next }
    opt && /^          "max-file": "/ { files = val($0); next }
    opt { extra++ }
  ' "$1"
}
logging_failed=0
if docker compose --project-directory "$root" -f "$work/compose.yml" --env-file "$example" config --format json > "$work/logging.json" 2> /dev/null; then
  for svc in $(json_services "$work/logging.json"); do
    line=$(service_logging "$work/logging.json" | awk -v svc="$svc" '$1 == svc')
    if [ "$line" != "$svc json-file 20m 5 0" ]; then
      echo "check: $svc does not log with the json-file driver, max-size 20m and max-file 5 (driver, max-size, max-file, other options: ${line#"$svc" }); give it logging: *logging" >&2
      logging_failed=1
    fi
  done
  anchors=$(grep -cE '^    logging: &logging[[:space:]]*$' "$compose" || true)
  aliases=$(grep -cE '^    logging: [*]logging[[:space:]]*$' "$compose" || true)
  others=$(grep -E '^    logging:' "$compose" | grep -cvE '^    logging: (&logging|[*]logging)[[:space:]]*$' || true)
  count=$(json_services "$work/logging.json" | wc -l)
  if [ "$anchors" -ne 1 ] || [ "$others" -ne 0 ] || [ $((anchors + aliases)) -ne "$count" ]; then
    echo "check: the logging settings must be one anchor (logging: &logging, once) named by every other service (logging: *logging): found $anchors anchors, $aliases aliases and $others other logging keys for $count services" >&2
    logging_failed=1
  fi
else
  echo "check: compose does not render as JSON" >&2
  logging_failed=1
fi
if [ "$logging_failed" -eq 1 ]; then
  status=1
else
  echo "check: every service logs with json-file, rotated at 20m with 5 files kept (one anchor)"
fi

# The PostgreSQL settings: in the postgres service's command, each once, with its value.
# The `-c` settings of the postgres service in a JSON render ($1), one name=value per line.
pg_settings() {
  awk '
    /^  "services": [{]$/ { on = 1; next }
    on && /^  [}]/ { on = 0; next }
    on && /^    "postgres": [{]$/ { svc = 1; next }
    svc && /^    [}]/ { svc = 0; next }
    svc && /^      "command": \[$/ { cmd = 1; next }
    cmd && /^      \]/ { cmd = 0; next }
    cmd { v = $0; sub(/^ *"/, "", v); sub(/",?$/, "", v); if (flag) { print v; flag = 0 } else if (v == "-c") flag = 1 }
  ' "$1"
}
# A size as PostgreSQL's settings write it (a whole number and kB, MB, GB or TB) in kB; fails for anything else.
pg_kb() {
  case $1 in
    *kB) pg_n=${1%kB}; pg_m=1 ;;
    *MB) pg_n=${1%MB}; pg_m=1024 ;;
    *GB) pg_n=${1%GB}; pg_m=1048576 ;;
    *TB) pg_n=${1%TB}; pg_m=1073741824 ;;
    *) return 1 ;;
  esac
  printf '%s' "$pg_n" | grep -Eq '^[1-9][0-9]{0,6}$' || return 1
  echo $((pg_n * pg_m))
}
pg_fixed='checkpoint_timeout=15min random_page_cost=1.1 effective_io_concurrency=200 track_io_timing=on autovacuum_max_workers=4 autovacuum_naptime=30s autovacuum_vacuum_cost_limit=2000 autovacuum_work_mem=256MB'
# setting:variable:default
pg_sized='max_wal_size:PG_MAX_WAL_SIZE:4GB work_mem:PG_WORK_MEM:16MB maintenance_work_mem:PG_MAINTENANCE_WORK_MEM:512MB'
# setting:the least PostgreSQL takes
pg_min='max_wal_size:32MB work_mem:64kB maintenance_work_mem:1MB autovacuum_work_mem:1MB'
# The variable a size comes from (empty for a fixed one).
pg_var() {
  for pg_e in $pg_sized; do
    if [ "${pg_e%%:*}" = "$1" ]; then
      pg_r=${pg_e#*:}
      echo "${pg_r%%:*}"
      return 0
    fi
  done
}
pg_failed=0
for entry in $pg_sized; do
  setting=${entry%%:*}; rest=${entry#*:}; var=${rest%%:*}; default=${rest#*:}
  if ! grep -Fxq "      - $setting=\${$var:-$default}" "$compose"; then
    echo "check: docker-compose.yml does not pass postgres \"-c $setting=\${$var:-$default}\" in its command: the stack's $var must reach the server, $default without it" >&2
    pg_failed=1
  fi
done
grep -vE '^(PG_MAX_WAL_SIZE|PG_WORK_MEM|PG_MAINTENANCE_WORK_MEM)=' "$example" > "$work/pg-unset.env"
for env_file in "$work/pg-unset.env" "$example" "$@"; do
  case $env_file in
    "$work/pg-unset.env") name="a stack without PG_MAX_WAL_SIZE, PG_WORK_MEM and PG_MAINTENANCE_WORK_MEM"; shared=1 ;;
    "$example") name=".env.example"; shared=1 ;;
    *) name=$env_file; shared=0 ;;
  esac
  [ -f "$env_file" ] || continue
  if ! docker compose --project-directory "$root" -f "$work/compose.yml" --env-file "$env_file" config --format json > "$work/pg.json" 2> /dev/null; then
    echo "check: compose does not render with $name" >&2
    pg_failed=1
    continue
  fi
  pg_settings "$work/pg.json" > "$work/pg-settings"
  for want in $pg_fixed; do
    setting=${want%%=*}
    got=$(grep -c "^$setting=" "$work/pg-settings" || true)
    line=$(grep "^$setting=" "$work/pg-settings" | head -n 1 || true)
    if [ "$got" -ne 1 ] || [ "$line" != "$want" ]; then
      echo "check: with $name, postgres's command sets $setting $got times (${line:-none}); expected once, $want" >&2
      pg_failed=1
    fi
  done
  for entry in $pg_sized; do
    setting=${entry%%:*}; rest=${entry#*:}; var=${rest%%:*}; default=${rest#*:}
    got=$(grep -c "^$setting=" "$work/pg-settings" || true)
    value=$(grep "^$setting=" "$work/pg-settings" | head -n 1 | cut -d= -f2- || true)
    if [ "$got" -ne 1 ]; then
      echo "check: with $name, postgres's command sets $setting $got times; expected once, from $var" >&2
      pg_failed=1
    elif [ "$shared" -eq 1 ] && [ "$value" != "$default" ]; then
      echo "check: with $name, $setting is $value: the shared files keep $default (a stack sets another figure in its own variables)" >&2
      pg_failed=1
    fi
  done
  for entry in $pg_min; do
    setting=${entry%%:*}; min=${entry#*:}
    value=$(grep "^$setting=" "$work/pg-settings" | head -n 1 | cut -d= -f2- || true)
    [ -n "$value" ] || continue
    var=$(pg_var "$setting")
    from=${var:+ (from $var)}
    if ! kb=$(pg_kb "$value"); then
      echo "check: with $name, $setting=$value$from: write the size as a whole number with its unit, kB, MB, GB or TB (as 512MB)" >&2
      pg_failed=1
    elif [ "$kb" -lt "$(pg_kb "$min")" ]; then
      echo "check: with $name, $setting=$value$from: PostgreSQL takes at least $min; write $min or more" >&2
      pg_failed=1
    fi
  done
done
if [ "$pg_failed" -eq 1 ]; then
  status=1
else
  echo "check: the PostgreSQL settings reach the server's command (checkpoints, planner, I/O, autovacuum; max_wal_size, work_mem and maintenance_work_mem from the stack's variables)"
fi

exit "$status"
