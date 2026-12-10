#!/usr/bin/env bash
# Builds an app, installs it on the TV and launches it.
#   scripts/install.sh tv           the TV app, as released
#   scripts/install.sh tv-gl        the TV-GL app, as released
#   scripts/install.sh tv-gl --dev  a development build: keys, logs and muting from the laptop (scripts/remote.sh)
# Needs Tizen Studio, a certificate profile (PROFILE, "bingeit" unless set) and the TV in Developer Mode.
# NO_LAUNCH=1 installs without launching.
set -euo pipefail
cd "$(dirname "$0")/.."
APP="${1:?which app: tv or tv-gl}"
DEV="${2:-}"
[ -z "$DEV" ] || [ "$DEV" = "--dev" ] || { echo "unknown option: $DEV"; exit 1; }
source scripts/app.sh
TIZEN="${TIZEN:-$HOME/tizen-studio/tools/ide/bin/tizen}"
SDB="${SDB:-$HOME/tizen-studio/tools/sdb}"
PROFILE="${PROFILE:-bingeit}"

node scripts/build.mjs --app "$APP" $DEV
# The debug bridge can drop the TV (or its server can stop): connect until the TV is listed as ready
# ("device"). Listed "offline", it is still finishing the handshake, which takes 15 s or more on some TVs
# (a 2021 TU7000): wait, as a reconnect would start it over; only after 20 s of that, start over once.
sdb_state() { "$SDB" devices | awk -v tv="$TV" 'index($1, tv) == 1 { print $2; exit }'; }
for i in $(seq 1 30); do
  state="$(sdb_state)"
  [ "$state" = device ] && break
  if [ -z "$state" ]; then
    "$SDB" connect "$TV" >/dev/null 2>&1 || true
  elif [ $((i % 10)) -eq 0 ]; then
    "$SDB" disconnect "$TV" >/dev/null 2>&1 || true
    "$SDB" connect "$TV" >/dev/null 2>&1 || true
  fi
  sleep 2
done
# The TV's name, as the debug bridge lists it.
TARGET="$("$SDB" devices | awk -v tv="$TV" 'index($1, tv) == 1 && $2 == "device" { print $3 }')"
[ -n "$TARGET" ] || { echo "the TV at $TV does not answer: is Developer Mode on, with this computer's address?"; exit 1; }
# A running service keeps the old code even after a reinstall: stop the app first (this app only).
"$SDB" shell "0 kill $PACKAGE" >/dev/null 2>&1 || true
(cd dist/app && "$TIZEN" package -t wgt -s "$PROFILE" -- . >/dev/null)
# The package file is named after the app's name, which may hold a space: install it under a plain one.
WGT="$PACKAGE.wgt"
(cd dist/app && mv -- *.wgt "$WGT")
"$TIZEN" install -n "$WGT" -t "$TARGET" -- dist/app | grep -q successfully || { echo "install failed"; exit 1; }
echo "installed $APP on $TARGET"
[ -z "${NO_LAUNCH:-}" ] || exit 0
"$SDB" shell "0 was_execute $PACKAGE.BingeIt" >/dev/null
# A release build's engine listens on the TV only: nothing to ask from here.
[ -n "$DEV" ] || exit 0
for i in $(seq 1 30); do
  body="$(curl -sf -m 2 "http://$TV:$PORT/api/health" || true)"
  # Fresh start only: an old instance would report a long uptime.
  if printf '%s' "$body" | python3 -c 'import json,sys; sys.exit(0 if json.load(sys.stdin)["uptimeSeconds"] < 120 else 1)' 2>/dev/null; then echo "engine: $body"; exit 0; fi
  sleep 1
done
echo "engine did not answer"; exit 1
