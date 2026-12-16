#!/usr/bin/env bash
# Zphirex — install or refresh the DB-IP "IP to City Lite" database used to
# record the approximate location of application submissions
# (backend/app/integrations/geo/, docs/security.md § 6b).
#
# Run as root, now and then monthly (DB-IP publishes a new file each month):
#     sudo bash /opt/zphirex/app/deploy/vps/scripts/update-ip-geolocation-db.sh
#     # cron, e.g. on the 3rd of each month at 03:30:
#     # 30 3 3 * * root bash /opt/zphirex/app/deploy/vps/scripts/update-ip-geolocation-db.sh
#
# Licence: CC BY 4.0 (https://db-ip.com/db/download/ip-to-city-lite). The
# recruiter pages that show its results already link to DB-IP.com.
#
# The new file is downloaded and checked first, then moved into place in
# one rename, and the API restarted so it opens the new file. If anything
# fails, the current file stays and the API is not touched. With no file
# at all the API still works; submissions record the location UNAVAILABLE.
#
# Then set, once, in /opt/zphirex/app/backend/.env:
#     IP_GEOLOCATION_DB_PATH=/opt/zphirex/data/dbip-city-lite.mmdb
set -euo pipefail

DATA_DIR="${DATA_DIR:-/opt/zphirex/data}"
TARGET="$DATA_DIR/dbip-city-lite.mmdb"
SERVICE="${SERVICE:-zphirex-api}"
PYTHON="${PYTHON:-/opt/zphirex/venv/bin/python}"
MONTH="${MONTH:-$(date -u +%Y-%m)}"
URL="https://download.db-ip.com/free/dbip-city-lite-${MONTH}.mmdb.gz"

install -d -o zphirex -g zphirex -m 0755 "$DATA_DIR"
WORK="$(mktemp -d "$DATA_DIR/.update.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

echo "Downloading $URL"
if ! curl -fsSL --retry 3 --max-time 600 -o "$WORK/db.mmdb.gz" "$URL"; then
    echo "Download failed (the ${MONTH} file may not be published yet). Current file kept." >&2
    exit 1
fi
gunzip "$WORK/db.mmdb.gz"

# The file must open and answer a lookup before it replaces anything.
"$PYTHON" - "$WORK/db.mmdb" <<'PY'
import sys
import maxminddb

reader = maxminddb.open_database(sys.argv[1])
assert reader.metadata().database_type.startswith("DBIP-City"), reader.metadata().database_type
record = reader.get("8.8.8.8")
assert record and record.get("country"), "lookup returned nothing"
print("Verified:", reader.metadata().database_type, "built", reader.metadata().build_epoch)
PY

chown zphirex:zphirex "$WORK/db.mmdb"
chmod 0644 "$WORK/db.mmdb"
mv -f "$WORK/db.mmdb" "$TARGET"
systemctl restart "$SERVICE"
echo "Installed $TARGET (${MONTH}) and restarted $SERVICE."
