#!/usr/bin/env bash
# Start the dedicated Chrome profile the API drives. Sign in to Goodreads in it once.
set -euo pipefail
PORT="${GOODREADS_CDP_PORT:-9222}"
PROFILE="${GOODREADS_CHROME_PROFILE:-$HOME/.goodreads-api/chrome}"
if curl -s -m 1 "http://localhost:$PORT/json/version" >/dev/null; then echo "Chrome already listening on :$PORT"; exit 0; fi
case "$(uname)" in
  Darwin) CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" ;;
  *) CHROME="$(command -v google-chrome || command -v chromium || command -v chromium-browser)" ;;
esac
mkdir -p "$PROFILE"
nohup "$CHROME" --remote-debugging-port="$PORT" --user-data-dir="$PROFILE" --no-first-run --no-default-browser-check \
  "https://www.goodreads.com/user/sign_in" >/dev/null 2>&1 &
for _ in $(seq 1 40); do curl -s -m 1 "http://localhost:$PORT/json/version" >/dev/null && { echo "Chrome ready on :$PORT (profile $PROFILE)"; exit 0; }; sleep 0.25; done
echo "Chrome did not start" >&2; exit 1
