#!/bin/sh
# Show mode: starts the game (if it isn't running) and opens it full screen in its own Chrome window,
# with sound allowed to play without a click (the Pico's button doesn't count as one).
#   sh scripts/kiosk.sh            the local copy (npm run dev)
#   sh scripts/kiosk.sh <url>      any other address, e.g. the GitHub Pages one
# Quit with cmd+Q.

cd "$(dirname "$0")/.." || exit 1
URL="${1:-http://localhost:5173/}"

if [ -z "$1" ] && ! curl -s -o /dev/null "$URL"; then
  npm run dev -- --port 5173 --strictPort >/tmp/getbacktoearth-vite.log 2>&1 &
  until curl -s -o /dev/null "$URL"; do sleep 0.5; done
fi

# A separate profile, so the flags apply even if Chrome is already open (and your own tabs aren't touched).
# The first time, click "Connect controller" (or press K) and pick the Pico; it's remembered after that.
open -na "Google Chrome" --args \
  --user-data-dir="$HOME/.getbacktoearth-chrome" \
  --autoplay-policy=no-user-gesture-required \
  --kiosk --no-first-run --disable-session-crashed-bubble \
  "$URL"
