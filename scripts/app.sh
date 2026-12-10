# Sourced by the TV scripts: which app they work on, and which TV.
#   APP=tv      the TV app (the default): screens as web pages
#   APP=tv-gl   the TV-GL app, installed beside it under its own name: screens drawn with WebGL
# The TV's address comes from TV, in the environment or in .env.local (see .env.example).
# TV_MODEL (in .env.local) adds that model's build settings from tvs/; .env.local is read again so it wins.
# TV and TV_MODEL already in the environment win over .env.local's: scripts/tv-check.mjs installs on the TV
# and with the model it checks.
env_tv="${TV:-}"
env_model="${TV_MODEL:-}"
load_local() {
  if [ -f .env.local ]; then set -a; . ./.env.local; set +a; fi
  if [ -n "$env_tv" ]; then TV="$env_tv"; fi
  if [ -n "$env_model" ]; then TV_MODEL="$env_model"; fi
}
load_local
if [ -n "${TV_MODEL:-}" ]; then
  [ -f "tvs/$TV_MODEL.env" ] || { echo "no TV model tvs/$TV_MODEL.env (see tvs/README.md)"; exit 1; }
  set -a; . "./tvs/$TV_MODEL.env"; set +a
  load_local
fi
APP="${APP:-tv}"
app_field() { python3 -c 'import json,sys; print(json.load(open("src/shared/apps.json"))[sys.argv[1]][sys.argv[2]])' "$APP" "$1"; }
PACKAGE="$(app_field package)"
PORT="$(app_field servicePort)"
# Nothing set yet: ask once, and keep the answers in .env.local (never committed).
if [ -z "${TV:-}" ]; then
  if [ -t 0 ]; then
    echo "First run: where is your TV? (kept in .env.local, which is never committed)"
    read -r -p "  TV's IP address (TV: Settings > General > Network > Network Status > IP Settings): " TV
    read -r -p "  Tizen Studio certificate profile [bingeit]: " PROFILE
    PROFILE="${PROFILE:-bingeit}"
    [ -n "$TV" ] || { echo "no address given"; exit 1; }
    printf 'TV=%s\nPROFILE=%s\n' "$TV" "$PROFILE" > .env.local
    echo "saved to .env.local"
  else
    echo "Set TV to the address of your TV, in the environment or in .env.local (see .env.example)"; exit 1
  fi
fi
