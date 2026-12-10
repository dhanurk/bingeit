#!/usr/bin/env bash
# Downloads the TV service's exact runtime, Node 12.16.3, into .tools/ so the
# built service can be tested on it (npm run check:node12). Checksum verified.
set -euo pipefail
cd "$(dirname "$0")/.."
# NODE12=v12.4.0 for a TV whose service runs that (a 2021 TV on Tizen 6.0).
VERSION="${NODE12:-v12.16.3}"
case "$(uname -s)-$(uname -m)" in
  Darwin-*) PLATFORM=darwin-x64 ;;   # runs under Rosetta on Apple silicon
  Linux-x86_64) PLATFORM=linux-x64 ;;
  *) echo "unsupported platform"; exit 1 ;;
esac
NAME="node-$VERSION-$PLATFORM"
[ -x ".tools/$NAME/bin/node" ] && { echo ".tools/$NAME/bin/node"; exit 0; }
mkdir -p .tools && cd .tools
curl -fsSLO "https://nodejs.org/dist/$VERSION/$NAME.tar.gz"
curl -fsSL "https://nodejs.org/dist/$VERSION/SHASUMS256.txt" | grep " $NAME.tar.gz\$" | shasum -a 256 -c -
tar -xzf "$NAME.tar.gz" && rm "$NAME.tar.gz"
echo ".tools/$NAME/bin/node"
