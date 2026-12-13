#!/bin/sh
# Create the databases used by `pnpm test:db` (<db>_test) and `pnpm db:drift`
# (<db>_shadow). Runs only when the data volume is first initialised.
set -eu
for suffix in test shadow; do
  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
    -c "CREATE DATABASE \"${POSTGRES_DB}_${suffix}\" OWNER \"$POSTGRES_USER\";"
done
