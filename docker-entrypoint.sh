#!/bin/sh
set -eu

DB_DIR="$(dirname "${DB_PATH:-/data/santa.db}")"
mkdir -p "$DB_DIR"

if [ "$(id -u)" = "0" ]; then
  PUID="${PUID:-99}"
  PGID="${PGID:-100}"
  chown -R "${PUID}:${PGID}" "$DB_DIR"
  exec setpriv --reuid="$PUID" --regid="$PGID" --clear-groups -- "$@"
fi

exec "$@"
