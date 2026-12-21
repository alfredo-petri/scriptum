# Compatibility

## 0.2.1

Patch release with hardening fixes; no API additions, no new migration, nothing to run besides installing the tag. Behavior changes to review:

- A context with a `delegationId` can read only through `getTranslationJob`; `getVariant`, `getProposal` and `getPublished` now return `access_denied` for it ([agents](agents.md#delegation-and-permissions)).
- `getPublished` by slug asks the policy about the post behind the slug and returns `not_found` when refused ([errors](reference.md#results-and-errors)).
- An exception thrown by `telemetry.record` no longer replaces the command result.
- `migrate` refuses, without changes, a database that has migrations this release does not ship ([operations](operations.md#migrations)).
- The core no longer reads `package.json` at import, so bundlers can include it.
- Reading `scriptum_events` by sequence can skip events; follow the [interim procedure](reference.md#events).

## 0.2.0

Adds the editorial core: `@alfredo-petri/scriptum` (commands, ports, types) and `@alfredo-petri/scriptum/postgres` (`createPostgresStore`, `migrate`). Requires Node 26 LTS and PostgreSQL 16–18. Migration `0001_editorial_core.sql` creates the `scriptum_` tables in an empty database. The documentation reader is unchanged: Morphic v0.1.0 serves this manual, now including the quickstart, reference and operations guides.

Documentation versions, package versions, agent versions, content revisions and publication state are independent.

## 0.1.0

Documentation-only release: no API and no data.

## Upgrade

From 0.1.0 there is no data to convert. For any upgrade:

1. Read the target notes, then install the tag: `pnpm add github:alfredo-petri/scriptum#vX.Y.Z`.
2. Back up the database and run `migrate(pool)` from your deploy step ([operations](operations.md#migrations)).
3. Deploy the application, then restart MCP clients. `docs_version` must report `scriptum` and the target release before you follow an example.
