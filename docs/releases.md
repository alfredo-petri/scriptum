# Compatibility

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
