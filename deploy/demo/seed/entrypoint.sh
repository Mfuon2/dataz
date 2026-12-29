#!/bin/sh
# Demo container entrypoint: when the data volume is empty (first start or just reset by reset.sh), first start
# dataz-web briefly in normal mode on an unpublished port, write the preset connections through /api/connection/save,
# then start for real with DBX_DEMO_MODE. The seeding port 4555 is not published in compose,
# so the demo-mode lockdown cannot be bypassed from outside.
set -e

DATA_DIR="${DATAZ_DATA_DIR:-/app/data}"
SEED_PORT=4555

if [ ! -f "$DATA_DIR/dataz.db" ]; then
    echo "[demo] empty data dir: seeding demo connections"
    # The seeding instance must bypass the demo lockdown (or connection/save is rejected) and listen only on the internal port.
    DATAZ_PORT="$SEED_PORT" DATAZ_DISABLE_PASSWORD=1 DBX_DEMO_MODE=0 /usr/local/bin/dataz-web &
    SEED_PID=$!

    for _ in $(seq 1 120); do
        if curl -sf -o /dev/null "http://127.0.0.1:$SEED_PORT/api/version"; then
            break
        fi
        sleep 0.5
    done

    curl -sf -o /dev/null \
        -H 'Content-Type: application/json' \
        --data-binary @/seed/connections.json \
        "http://127.0.0.1:$SEED_PORT/api/connection/save"

    kill "$SEED_PID" 2>/dev/null || true
    for _ in $(seq 1 30); do
        kill -0 "$SEED_PID" 2>/dev/null || break
        sleep 0.5
    done
    kill -9 "$SEED_PID" 2>/dev/null || true
    echo "[demo] seeding complete"
fi

exec /usr/local/bin/dataz-web
