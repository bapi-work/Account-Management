#!/bin/sh
# Backs up the database, including invoice files, to backups/ and deletes
# backups older than KEEP_DAYS (30 by default). See docs/production.md.
set -eu
umask 077
cd "$(dirname "$0")/.."
mkdir -p backups
out="backups/accounts-$(date +%Y%m%d-%H%M%S).dump"
trap 'rm -f "$out.part"' EXIT
docker compose exec -T db pg_dump -U accounts -Fc accounts > "$out.part"
docker compose exec -T db pg_restore --list < "$out.part" > /dev/null # stops here if the file is unreadable
mv "$out.part" "$out"
find backups -name 'accounts-*.dump' -mtime +"${KEEP_DAYS:-30}" -delete
echo "Saved $out"
