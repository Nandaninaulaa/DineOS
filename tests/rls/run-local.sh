#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
# The connection is hard-coded to a local Supabase test stack. Reject supplied remote DB settings.
unset PGHOST PGHOSTADDR PGPORT PGDATABASE PGUSER PGSERVICE PGPASSFILE PGOPTIONS
export PGCONNECT_TIMEOUT=5
PGPASSWORD=postgres PGOPTIONS='-c rls.test.local_only=yes' \
  psql -X -v ON_ERROR_STOP=1 -h 127.0.0.1 -p 54322 -U postgres -d postgres \
    -f tests/rls/tenant-isolation.sql
