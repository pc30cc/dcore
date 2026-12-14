#!/usr/bin/env bash
# Size of each store's APK as a phone of one ABI downloads it, against a budget.
#
#   tools/check-apk-size.sh [--abi ABI] [--bazaar-max BYTES] BAZAAR_APK PLAY_APK
#   tools/check-apk-size.sh [--abi ABI] [--bazaar-max BYTES] --release
#
# Builds nothing. An APK carries native code for every ABI (lib/<abi>/); a
# split for one ABI holds everything else and only that ABI's libraries. The
# size of that split is the APK's size less the stored size of every other
# ABI's entries, and is what a phone of that ABI gets from a store that
# splits by ABI (Play, from the bundle) or from an APK built for it alone.
# The Bazaar one must stay within --bazaar-max (default 20000000 bytes); the
# Play one is reported only (Play serves its own download size).
#
# Exit status: 0 within the budget, 1 over it, 2 a usage or tool error.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
outputs="$(dirname "$here")/app/build/outputs/apk"

usage() {
  sed -n '2,5p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//' >&2
  exit 2
}

abi="arm64-v8a"
bazaar_max=20000000
positional=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --abi) abi="${2:-}"; shift 2 ;;
    --bazaar-max) bazaar_max="${2:-}"; shift 2 ;;
    --release)
      positional=()
      for store in bazaar play; do
        apk="$outputs/$store/release/app-$store-release-unsigned.apk"
        [[ -f "$apk" ]] || apk="$outputs/$store/release/app-$store-release.apk"
        positional+=("$apk")
      done
      shift
      ;;
    -h|--help) usage ;;
    *) positional+=("$1"); shift ;;
  esac
done
[[ ${#positional[@]} -eq 2 ]] || usage
[[ "$bazaar_max" =~ ^[0-9]+$ ]] || { echo "error: --bazaar-max takes bytes" >&2; exit 2; }
[[ "$abi" =~ ^[a-z0-9_-]+$ ]] || { echo "error: bad ABI name" >&2; exit 2; }
command -v python3 > /dev/null || { echo "error: python3 is needed" >&2; exit 2; }

# Prints: total bytes, the ABI split's bytes, then the bytes each ABI's libraries take.
measure() {
  python3 -I - "$1" "$abi" <<'PY'
import os, sys, zipfile
path, keep = sys.argv[1], sys.argv[2]
try:
    archive = zipfile.ZipFile(path)
except (OSError, zipfile.BadZipFile) as error:
    print(f"error: {path}: {error}", file=sys.stderr)
    sys.exit(2)
total = os.path.getsize(path)
by_abi = {}
for entry in archive.infolist():
    parts = entry.filename.split("/")
    if len(parts) >= 3 and parts[0] == "lib":
        # The entry's stored bytes, its local header and its central directory record.
        overhead = 30 + 46 + 2 * len(entry.filename.encode()) + len(entry.extra)
        by_abi[parts[1]] = by_abi.get(parts[1], 0) + entry.compress_size + overhead
if by_abi and keep not in by_abi:
    print(f"error: {path} has no lib/{keep}/ (it has {', '.join(sorted(by_abi))})", file=sys.stderr)
    sys.exit(2)
split = total - sum(size for name, size in by_abi.items() if name != keep)
print(total, split, " ".join(f"{name}={size}" for name, size in sorted(by_abi.items())))
PY
}

mb() { awk -v b="$1" 'BEGIN { printf "%.1f MB", b / 1000000 }'; }

status=0
for i in 0 1; do
  apk="${positional[$i]}"
  store=$([[ $i -eq 0 ]] && echo bazaar || echo play)
  [[ -f "$apk" ]] || { echo "error: no APK at $apk (build it first: ./gradlew :app:assembleBazaarRelease :app:assemblePlayRelease)" >&2; exit 2; }
  read -r total split libs < <(measure "$apk") || exit 2
  line="$store: $(mb "$total") as built, $(mb "$split") for $abi"
  [[ -n "${libs:-}" ]] && line="$line (native code: $libs)"
  if [[ "$store" == bazaar ]]; then
    if (( split > bazaar_max )); then
      echo "OVER  $line; budget $(mb "$bazaar_max")"
      status=1
    else
      echo "ok    $line; budget $(mb "$bazaar_max")"
    fi
  else
    echo "info  $line"
  fi
done
exit "$status"
