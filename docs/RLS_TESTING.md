# Tenant isolation / Row Level Security tests (issue #11)

This suite checks **real PostgreSQL RLS**, not mocked authorization. It verifies
policies in `supabase/migrations/00002_restroos_production_schema_and_rls.sql`
after applying the repository's 00002, 00003 and 00004 migrations.

## Safety and local execution

Prerequisites: Docker, Supabase CLI, and PostgreSQL `psql` client.

```sh
supabase start
supabase db reset --local
bash tests/rls/run-local.sh
```

**Never** run these commands with `supabase db reset --linked`. Do not supply
production connection strings, JWT secrets, service-role keys or customer data.
The runner deliberately ignores `PGHOST`, `PGPORT`, `PGUSER` and other remote
connection settings, and targets only `127.0.0.1:54322/postgres`. The SQL
requires an additional explicit local guard. All fixtures are synthetic and
created inside a transaction ending in `ROLLBACK`, including synthetic
`auth.users` rows. The repository's `supabase/seed.sql` is applied by the
local reset before these tests. Existing `supabase/config.jsonc` is retained;
`config.toml` provides the CLI's supported format with matching ports.

## Coverage

Fixture identities: restaurant A owner, restaurant B owner, and restaurant A
kitchen staff. The test assumes `authenticated` or `anon` using
`SET LOCAL ROLE` and populates `request.jwt.claim.sub` so `auth.uid()`
matches the synthetic user. Assertions **never** execute under
`service_role`, which bypasses RLS.

- Private tenant records: restaurants, table QR tokens, orders, line items,
  payments, ingredients, inventory, and alerts.
- Positive same-tenant access and negative cross-tenant access.
- Nested joins: orders to order items and ingredients to inventory.
- Permissions: kitchen may see its orders/ingredients but **not** payments;
  anonymous may read published menu items but not private records.
- Direct authenticated INSERT/UPDATE/DELETE of orders blocked because
  the application uses privileged server-side RPCs. RLS **read** policies
  and server-side privileged write rules are different boundaries.
- A SQL assertion verifies key RLS settings and the orders policy remain active.

For every blocked write, the test accepts either an access rejection or zero
affected rows, and verifies no unauthorized insertion or mutation persisted.

## Limitations

These are representative database integration checks, not complete audits
of all 33 tables, security-definer RPC authorization, storage policies or
browser bundles. Client role tests do **not** prove server RPC safety.
Review client/server credential boundaries separately; never embed the
`service_role` key in a client bundle. Run the dedicated GitHub Action on
pull requests affecting Supabase or these tests. It starts its own local stack
without production secrets.

## Manual verification

After the test completes, rerunning it should pass without duplicate fixture
errors, because the transaction rolls back. Temporarily broadening an orders
RLS policy in an *isolated local database only* should make a negative
assertion fail; restore migrations with `supabase db reset --local`.

## Client credential scanner scope

The scanner checks explicit `use client` modules and `src/lib/supabase/client.ts` for known privileged credential identifiers. It does not follow imports, re-exports, aliases or dynamic imports, inspect generated bundles, or detect arbitrary secret values. A passing scan is not proof that a client dependency is safe. Review transitive imports and production browser bundles separately. This limitation is intentional for this lightweight regression check.

Ingredient write regression checks additionally exercise same-tenant and cross-tenant direct INSERT, UPDATE and DELETE as owner A, with privileged post-checks that both original fixtures remain unchanged and no unauthorized ingredient persists.

## Temporary CI migration compatibility

Upstream currently contains two migrations with version 00015. The dedicated RLS workflow copies the Supabase directory into a disposable workspace and assigns unique sequential versions in original lexical order, preserving every SQL file and its execution order. Both startup and reset use that workspace. This validates schema and policy behavior on a fresh database, not the deployability of the original migration history. Production migration reconciliation remains a separate maintainer task. Never deploy the temporary migration files. Remove this compatibility step once upstream versions are reconciled.
