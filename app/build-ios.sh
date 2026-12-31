#!/bin/bash
# Run on the Mac, with your server address:
#   bash build-ios.sh https://thecousinverse.duckdns.org:8443
# Without the paid Apple Developer account, add --free. Then the walkie works only while the app is open:
#   bash build-ios.sh https://thecousinverse.duckdns.org:8443 --free
set -euo pipefail
cd "$(dirname "$0")"
_server="${1:?Give the server address, for example https://thecousinverse.duckdns.org:8443}"
[[ "$_server" == https://* ]] || { echo "The server address must start with https://"; exit 1; }
export COUSINVERSE_SERVER="${_server%/}"
export FREE_APPLE=0
[[ "${2:-}" == "--free" ]] && export FREE_APPLE=1
npm ci
npx expo prebuild --platform ios --clean --no-install
(cd ios && pod install)
open ios/*.xcworkspace
echo "Xcode is open. Choose your team under Signing & Capabilities, then press Run."
