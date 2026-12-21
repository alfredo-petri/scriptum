# Operations

Running the PostgreSQL adapter in production.

## Supported versions

Node 26 LTS, PostgreSQL 16, 17 and 18 (CI runs 16 and 18), `pg` 8.23 or later 8.x, Drizzle ORM 0.45.4 bundled as a dependency. Install only from Git tags.

## Migrations

`migrate(pool)` applies the SQL files shipped in `migrations/` that are not yet recorded in `scriptum_migrations`:

- Runs only when you call it — never on import or on `createScriptum`.
- Uses one transaction and an advisory lock: concurrent deploys apply each file once, and a failure leaves no partial schema.
- Records a checksum per file and refuses to continue if an applied file changed.
- Refuses to run, without changes, if the database has migrations that this release does not ship (an older tag against a newer database, since 0.2.1).
- Applies every pending file in that single transaction: locks taken by one file are held until the last one commits, and statements that cannot run in a transaction (such as `CREATE INDEX CONCURRENTLY`) are never used. Plan a maintenance window for upgrades that ship several migrations.
- Creates tables prefixed `scriptum_`; give the connecting role `CREATE` on the target schema during migration only.

Run it as a deploy step, then start the application. v0.2.0 starts from an empty database: v0.1.0 had no tables.

## Backup, restore and rollback

Take a `pg_dump` before migrating. To roll back the application, deploy the previous tag against the same database only if it shipped the same migrations; otherwise restore the backup taken before migrating. Never edit or delete applied migration files, and never delete `scriptum_` rows to undo a migration: revisions, publications, proposals and events are the audit history.

## Concurrency model

Writes to a post serialize on the post row; publication slugs are unique per organization and language; one proposal and one creation event exist per operation; operation keys are unique per organization. All of this is enforced by PostgreSQL constraints and locks, so any number of application instances can share the database. Keep model calls outside Scriptum calls: no command holds a transaction while your worker waits for a provider.

## Observability

Wire the [telemetry port](reference.md#telemetry) to your metrics. Watch `unavailable` (database or policy trouble), `policyAttempts > 1` (revocations racing writes), `conflict` rates and completion usage. Query `scriptum_events` for business auditing.

## Troubleshooting

- `Migration … changed after it was applied`: restore the original file from the tag you deployed.
- `Migrations … were applied but are not shipped by this release`: you deployed an older tag against a database migrated by a newer one. Deploy the newer tag or restore the backup taken before that migration.
- Frequent `unavailable` with `policyAttempts: 3`: something advances the policy version in a loop.
- `invalid_input` on every save: check `languages` and the block schema passed to `createScriptum`.
