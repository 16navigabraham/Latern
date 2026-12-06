#!/usr/bin/env bash
# Rebuild and restart the Lantern watcher from the code checked out here, then wait for its
# health check. The Deploy workflow runs this on the VM after writing .env.
set -euo pipefail
cd "$(dirname "$0")/.."

if [ ! -f .env ]; then
  echo "No .env here; the Deploy workflow writes it from the repository secrets." >&2
  exit 1
fi
if docker info >/dev/null 2>&1; then DOCKER=(docker); else DOCKER=(sudo docker); fi

echo "Deploying $(git rev-parse --short HEAD)"
"${DOCKER[@]}" compose up -d --build --remove-orphans
"${DOCKER[@]}" image prune -f >/dev/null

for _ in $(seq 1 30); do
  status="$("${DOCKER[@]}" inspect -f '{{.State.Health.Status}}' lantern-watcher 2>/dev/null || echo unknown)"
  if [ "$status" = "healthy" ]; then
    echo "Lantern watcher is healthy."
    "${DOCKER[@]}" compose logs --tail 5 lantern-watcher
    exit 0
  fi
  sleep 5
done
echo "Not healthy after 150s ($status). Recent logs:" >&2
"${DOCKER[@]}" compose logs --tail 50 lantern-watcher >&2
exit 1
