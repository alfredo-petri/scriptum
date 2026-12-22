# Releases

## 0.4.2 — 2026-12-22

### Patch Changes

- fc386ba: Use the Morpheus v0.6.0 documentation reader for the read-only MCP setup and documentation contract. Only users of the documentation MCP server or the local documentation contract (`pnpm test:docs`) need to act; library consumers need no change. The reader repository, environment variable and sibling checkout directory were renamed without aliases, and an existing v0.1.0 checkout requires a v0.6.0 clone (or a fetch and checkout of that tag) plus a frozen install. See the [0.4.2 migration steps](docs/releases.md#042) for the explicit mapping and commands. The library API, migrations and runtime behavior are unchanged. The documentation job runs the larger reader suite in a shallow checkout. `0.5.0` remains reserved for its first milestone, the rotation work tracked in issue #6.

## 0.4.1 — 2026-12-21

### Patch Changes

- 0d3e11b: Report telemetry for due publication runs and contain item failures without changing the public API. `runDuePublications` emits one invocation event and one event per examined item with duration, policy attempts and package version. Unexpected item defects stay contained, are counted in the legacy `unavailable` counter, and are observed as `internal_error`, distinct from transient `unavailable` failures. Invalid input and transient listing failures return their existing errors; unexpected listing errors are recorded as `internal_error` and rethrown. No migration or new fields, types or methods; rotation, detailed reports and additive APIs remain planned for 0.5.0.

## 0.4.0 — 2026-12-21

### Minor Changes

- 1267613: Add localized taxonomy, revision assignments, filtered listings, scheduled publication with human reauthorization, translation acknowledgement and language-specific withdrawal. Expose all nine new editorial commands through authoring MCP tools. Preserve proposal media keys on redelivery, restrict validation details and support configurable SEO image types. Apply `0003_taxonomy_schedules.sql` before deploying (0.3.0 writers can stay online; stop 0.2.x writers first). Review new taxonomy and publication grants, especially on permissive policies. Custom stores need the new transaction primitives. Creating a category under a parent requires `taxonomy.manage` in `*` and an active parent, and the creation event carries `parentId`. A withdrawn revision stays `published`; republishing needs a new draft, review and approval. A `publishAt` outside the scheduling window is `invalid_input` before authorization, and a policy outage while checking stored content returns retryable `unavailable`.

## 0.3.0 — 2026-12-21

### Minor Changes

- 21b5961: Add editorial content: Tiptap documents validated by a host block registry (`defineBlocks`, `createRenderer`), media registered by key through a host storage port with usage reports, typed SEO per revision, `listVariants`, `compareRevisions` (linear memory, up to 5,000 top-level blocks) and `restoreRevision`, public reads per language with alternates and a stable `listPublished` cursor, a gap-free per-organization event cursor (`listEvents`; cursors carry the identity of the last event and are refused after an older backup is restored), `mediaKeys` returned by commands that create revisions or proposals, attribute schemas that must accept stored values unchanged, and authoring MCP tool definitions in `@alfredo-petri/scriptum/mcp`. Migration `0002_editorial_content.sql` is required (stop 0.2.x writers before migrating). Unexpected errors are reported to telemetry as `internal_error`, rejected async telemetry is contained, and the `blocks` option and `checkpoint` hook are deprecated.

## 0.2.1 — 2026-12-21

### Patch Changes

- Harden the editorial core: delegated executors read only their translation job; `getPublished` by slug authorizes the resolved post and answers `not_found` when refused; telemetry failures no longer replace command results; `migrate` refuses databases with migrations missing from the release; the core no longer reads `package.json` at import; the Drizzle schema mirrors every constraint and index; `check:dist` rebuilds from scratch; the manual warns that sequence-ordered event reads can skip events.

## 0.2.0 — 2026-12-20

### Minor Changes

- Add the multilingual editorial core: posts with per-language revisions, explicit review and publication, idempotent translation operations with stale and outdated signals, human-decided proposals, a policy-versioned revocation guard, a PostgreSQL/Drizzle adapter with explicit migrations, and the quickstart, reference and operations guides.

## 0.1.0 — 2026-12-20

- Added consumer guides for editorial workflows, translations and agent configuration.
- Added read-only MCP documentation access via the shared reader, a Scriptum skill and coverage checks.
