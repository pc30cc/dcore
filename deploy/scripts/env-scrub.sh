#!/bin/sh
# Start step of an image: runs the command with only the variables its
# service declares, whatever the platform hands the container (a stack-wide
# env_file gives every container every variable of the stack).
#
#   env-scrub COMMAND [ARG ...]
#   env-scrub --image-keep        (a build step: prints the image's names)
#
# Kept: the names listed in $ENV_SCRUB_DIR/service.keep (the compose
# service's own `environment:` names, deploy/env/<service>.keep), the names in
# $ENV_SCRUB_DIR/image.keep (the image's own ENV names, written by the
# image's last build step with --image-keep) and PATH, HOME, HOSTNAME, TERM.
# Every other exported variable is unset, then the command replaces this
# shell (exec keeps the PID: as the image's ENTRYPOINT it runs before tini or
# the server, so PID 1 starts scrubbed). Health checks and scripts run with
# `docker exec` get the container's whole environment, so they go through it
# too; until the scrub has run, such a process holds every variable, and any
# process of its uid can read its /proc/<pid>/environ. So each image's USER
# is root, which docker exec and health checks run as, and its service
# switches to a user of its own after the scrub (su-exec, chroot --userspec,
# or the base image's own entrypoint): a non-root process cannot read
# another uid's environment.
#
# Keep files: one variable name per line; blank lines and `#` comments are
# ignored. A missing or unreadable keep file, or a line that is not a
# variable name, stops the start (exit 78) instead of running with the full
# environment.
#
#   ENV_SCRUB_DIR   where the keep files are (default /etc/env-scrub)
#   ENV_SCRUB_ONLY  1: print the kept names that are set, one per line, and
#                   exit without running anything
#
# --image-keep prints the names of its own environment, one per line, sorted,
# except the proxy variables a builder hands to build steps (http_proxy and
# the like, in any case) and the platform's own SERVICE_* and COOLIFY_*
# variables: the image's ENV (and the stage's ARG) names. A platform that
# injects an ARG line for each of its build-time variables (Coolify's
# "Inject Build Args to Dockerfile") hands every build step its generated
# SERVICE_PASSWORD_*/SERVICE_USER_* values; no image declares such a name, and
# listing them would let every service keep every other service's password.
# The same injection hands the step every other variable of the stack, master
# keys included, so names of credentials are left out too: DATA_KEYS,
# DATA_KEY_ID, HASH_PEPPERS, HASH_PEPPER_KID, AUTH_JWT_PRIVATE_KEY,
# AUTH_JWT_SECRET, AUTH_JWT_PREVIOUS_SECRET, ORIGINS_SIGNING_KEY,
# PROVIDER_KEYS, S3_SECRET_ACCESS_KEY and ALERT_WEBHOOK_URL by name, and any
# name (in any case) holding PASSWORD, SECRET, TOKEN, PEPPER or CREDENTIAL, or
# ending in _KEY, _KEYS or _JSON. A name ending in _FILE holds a path, never
# the value (the MinIO base image's own ENV has such names), and stays. A
# service that needs one of these declares it in its own keep file. The counts
# of names left out go to stderr (names only, never values).
#
# Names are taken from the heads of `env` lines. A continuation line of a
# multi-line value can yield a name that does not exist; unsetting it is
# harmless. Removed names are never printed: such a name may be a fragment of
# a secret value. Only the shell's builtins and `env` are used (some images
# have no sed or grep); `sort` only for ENV_SCRUB_ONLY and --image-keep. When
# `env` cannot run (not on PATH, say), nothing could be listed and so nothing
# unset: the start stops (exit 78) instead. bash cannot unset its readonly
# specials (UID, EUID, PPID, SHELLOPTS, BASHOPTS, ...), which a line of a
# multi-line value can name, and passes an environment SHELLOPTS or BASHOPTS
# on with its own value: such names are left out of the command's
# environment with `env -u` (names only, never values).

# First, before any value is read: bash (also as sh) turns on the options an
# environment SHELLOPTS names before line 1 runs, and with xtrace the trace of
# the env listing below would print every value to stderr (the container's
# log, a health check's log). Only this line is traced; as root bash takes
# no PS4 from the environment.
set +xv
# Then the functions an environment may define: bash, also as sh, imports a
# `BASH_FUNC_<name>%%` variable as a function, which then runs in place of
# the tool of that name (an `env` that lists nothing keeps everything; a
# `printf` could print values). unset is a special builtin, which bash as sh
# (POSIX mode, the images' /bin/sh) finds before any function of its name, so
# this line cannot itself be replaced there. Run as plain `bash`, functions
# come before every builtin: the images start it only through /bin/sh.
unset -f env printf read sort echo test command '[' 2> /dev/null || :
set -eu

# Internal names are cleared first, so a variable of the same name in the
# environment can neither steer the scrub nor survive it.
unset __es_dir __es_only __es_keep __es_file __es_line __es_name __es_names __es_cr __es_dump __es_ro __es_left __es_cred
__es_dir=${ENV_SCRUB_DIR:-/etc/env-scrub}
__es_only=${ENV_SCRUB_ONLY:-}
__es_cr=$(printf '\r')

# A variable name: a letter or _, then letters, digits or _ (listed, not
# ranges, so no locale widens them).
__es_is_name() {
  case $1 in
    '' | [!ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_]*) return 1 ;;
    *[!ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_]*) return 1 ;;
  esac
  return 0
}

# The names heading the lines of `env`, one per line; fails when `env` does
# not run (its status, not the loop's).
__es_env_names() {
  __es_dump=$(env) || return 1
  printf '%s\n' "$__es_dump" | while IFS= read -r __es_line || [ -n "$__es_line" ]; do
    case $__es_line in *=*) ;; *) continue ;; esac
    __es_name=${__es_line%%=*}
    if __es_is_name "$__es_name"; then printf '%s\n' "$__es_name"; fi
  done
}

if [ "${1:-}" = --image-keep ]; then
  if ! __es_names=$(__es_env_names); then
    echo "env-scrub: cannot run env to list the environment" >&2
    exit 78
  fi
  __es_left=0
  __es_cred=0
  __es_dump=''
  for __es_name in $__es_names; do
    case $__es_name in
      [Hh][Tt][Tt][Pp]_[Pp][Rr][Oo][Xx][Yy] | [Hh][Tt][Tt][Pp][Ss]_[Pp][Rr][Oo][Xx][Yy]) continue ;;
      [Ff][Tt][Pp]_[Pp][Rr][Oo][Xx][Yy] | [Aa][Ll][Ll]_[Pp][Rr][Oo][Xx][Yy] | [Nn][Oo]_[Pp][Rr][Oo][Xx][Yy]) continue ;;
      SERVICE_* | COOLIFY_*) __es_left=$((__es_left + 1)); continue ;;
      DATA_KEYS | DATA_KEY_ID | HASH_PEPPERS | HASH_PEPPER_KID | AUTH_JWT_PRIVATE_KEY | AUTH_JWT_SECRET | AUTH_JWT_PREVIOUS_SECRET | ORIGINS_SIGNING_KEY | PROVIDER_KEYS | S3_SECRET_ACCESS_KEY | ALERT_WEBHOOK_URL)
        __es_cred=$((__es_cred + 1)); continue ;;
      *_[Ff][Ii][Ll][Ee]) ;;
      *[Pp][Aa][Ss][Ss][Ww][Oo][Rr][Dd]* | *[Ss][Ee][Cc][Rr][Ee][Tt]* | *[Tt][Oo][Kk][Ee][Nn]* | *[Pp][Ee][Pp][Pp][Ee][Rr]* | *[Cc][Rr][Ee][Dd][Ee][Nn][Tt][Ii][Aa][Ll]*)
        __es_cred=$((__es_cred + 1)); continue ;;
      *_[Kk][Ee][Yy] | *_[Kk][Ee][Yy][Ss] | *_[Jj][Ss][Oo][Nn]) __es_cred=$((__es_cred + 1)); continue ;;
    esac
    __es_dump="$__es_dump$__es_name
"
  done
  if [ "$__es_left" -gt 0 ]; then
    echo "env-scrub: --image-keep left out $__es_left platform build variable(s) (SERVICE_*, COOLIFY_*)" >&2
  fi
  if [ "$__es_cred" -gt 0 ]; then
    echo "env-scrub: --image-keep left out $__es_cred build variable(s) named as credentials (keys, passwords, secrets, tokens)" >&2
  fi
  printf '%s' "$__es_dump" | sort -u
  exit 0
fi

# The names of the keep file $__es_file appended to __es_keep; fails on a line that is not one name.
__es_read_keep() {
  while IFS= read -r __es_line || [ -n "$__es_line" ]; do
    __es_line=${__es_line%%#*}
    __es_line=${__es_line%"$__es_cr"}
    # Field splitting trims blanks and finds a second word; no pathname expansion.
    set -f
    # shellcheck disable=SC2086
    set -- $__es_line
    set +f
    case $# in
      0) continue ;;
      1) __es_is_name "$1" || return 1 ;;
      *) return 1 ;;
    esac
    __es_keep="$__es_keep$1 "
  done < "$__es_file"
}

__es_keep=' PATH HOME HOSTNAME TERM '
for __es_file in "$__es_dir/service.keep" "$__es_dir/image.keep"; do
  if [ ! -f "$__es_file" ] || [ ! -r "$__es_file" ]; then
    echo "env-scrub: cannot read $__es_file; not starting with the full environment" >&2
    exit 78
  fi
  if ! __es_read_keep; then
    echo "env-scrub: $__es_file: a line is not a variable name; not starting" >&2
    exit 78
  fi
done

# The internal names are shell variables, never exported, so `env` does not
# list them.
if ! __es_names=$(__es_env_names); then
  echo "env-scrub: cannot run env to list the environment; not starting with the full environment" >&2
  exit 78
fi
__es_ro=''
for __es_name in $__es_names; do
  case $__es_keep in
    *" $__es_name "*) ;;
    *) unset "$__es_name" 2> /dev/null || __es_ro="$__es_ro $__es_name" ;;
  esac
done

if [ "$__es_only" = 1 ]; then
  for __es_name in $__es_keep; do
    eval "[ -n \"\${$__es_name+x}\" ]" && echo "$__es_name"
  done | sort -u
  exit 0
fi

if [ "$#" -eq 0 ]; then
  echo "env-scrub: no command to run" >&2
  exit 64
fi
unset __es_dir __es_only __es_keep __es_file __es_line __es_name __es_names __es_cr __es_dump
if [ -n "$__es_ro" ]; then
  # A readonly name (bash): `env -u` leaves it out of the command's environment.
  # shellcheck disable=SC2046,SC2086
  set -- env $(printf ' -u %s' $__es_ro) -- "$@"
fi
unset __es_ro
exec "$@"
