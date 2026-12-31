#!/usr/bin/env bash
# Run XstreamOne as a small self-restarting daemon.
# Usage: scripts/serve-daemon.sh   (logs go to .run/server.log unless XSTREAMONE_LOG is set)
set -u

cd "$(dirname "$0")/.." || exit 1
mkdir -p .run
LOG="${XSTREAMONE_LOG:-.run/server.log}"

while true; do
  node server/index.mjs >> "$LOG" 2>&1
  sleep 2
done
