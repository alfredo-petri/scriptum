# Compatibility

## 0.3.0

Adds editorial content: Tiptap documents validated by a block registry (`content`), media registered by key through your storage port, typed SEO per revision, `listVariants`, `compareRevisions`, `restoreRevision`, `listPublished`, `registerMedia`, `getMediaUsage`, `listEvents` with a gap-free cursor, and authoring MCP tool definitions in `@alfredo-petri/scriptum/mcp`. Migration `0002_editorial_content.sql` is required.

Upgrade steps and behavior changes:

- **Deploy with writes stopped.** After the migration, 0.2.x instances can no longer write (events need a delivery position): stop writers, back up, migrate, start 0.3.0 ([operations](operations.md#upgrading-to-030)). The migration refuses a publication history with rows that have no post.
- **Documents.** Existing revisions keep the `host` format and stay readable, comparable and publishable. Keep passing `blocks` for them; add `content` to store new documents as Tiptap JSON (with both set, both must accept). `blocks` is deprecated.
- **Policies.** New actions `media.register` and `media.read`, asked with language `*`. A policy that allows everything grants them automatically; one with an exhaustive `switch` over actions must handle them. Review permissive policies before upgrading.
- **Events.** Use `listEvents` instead of reading `scriptum_events` by `sequence`, which can skip events. `publication.published` now carries `slug` and `previousSlug`.
- **Telemetry.** A thrown programming error is now recorded with `outcome: "internal_error"` before it propagates; a `record` that returns a rejected promise is ignored. Refused slug lookups have been counted as `not_found` since 0.2.1; update dashboards that relied on `access_denied`.
- **Deprecated:** the `checkpoint` option and `Checkpoint` type (wrap the `Store` port in tests instead); they will be removed in a later minor release.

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
