#!/bin/sh
# Fully reset the demo: destroy all data volumes (dataz-web's connections and history, and the three demo databases),
# bring it back up and trigger first-start seeding. Run it from cron, e.g. every 15 minutes:
#   */15 * * * * cd /opt/dbx-demo && ./reset.sh >> /var/log/dbx-demo-reset.log 2>&1
set -e
cd "$(dirname "$0")"
docker compose down -v --remove-orphans
docker compose up -d --quiet-pull
echo "[demo] environment reset at $(date)"
