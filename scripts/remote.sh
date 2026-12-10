#!/usr/bin/env bash
# Presses keys on the TV from the laptop, for a development build:
#   scripts/remote.sh down down ok      (also: up left right back play pause ff rew stop)
#   scripts/remote.sh mute              mutes the TV (see /api/log for the result)
#   scripts/remote.sh search dune part two
#                                       opens Search with these words; focus goes to the first title found
#   APP=tv-gl scripts/remote.sh ...     the TV-GL app instead of the TV app (scripts/app.sh)
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/app.sh

if [ "${1:-}" = search ]; then
  shift
  [ $# -gt 0 ] || { echo "what to search for: scripts/remote.sh search dune part two"; exit 1; }
  curl -s -m 3 -X POST "http://$TV:$PORT/api/remote" --data-binary "search:$*"; echo
  exit 0
fi

codes=()
for key in "$@"; do
  case "$key" in
    up) codes+=(38) ;; down) codes+=(40) ;; left) codes+=(37) ;; right) codes+=(39) ;;
    ok) codes+=(13) ;; back) codes+=(10009) ;; play) codes+=(415) ;; pause) codes+=(19) ;;
    ff) codes+=(417) ;; rew) codes+=(412) ;; stop) codes+=(413) ;;
    mute) codes+=(900001) ;; # not a key: DEV_MUTE in src/ui/remote/dev-remote.ts
    *) echo "unknown key: $key"; exit 1 ;;
  esac
done
IFS=,; curl -s -m 3 -X POST "http://$TV:$PORT/api/remote" -d "${codes[*]}"; echo
