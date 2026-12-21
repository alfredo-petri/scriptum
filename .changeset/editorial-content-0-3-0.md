---
"@alfredo-petri/scriptum": minor
---

Add editorial content: Tiptap documents validated by a host block registry (`defineBlocks`, `createRenderer`), media registered by key through a host storage port with usage reports, typed SEO per revision, `listVariants`, `compareRevisions` and `restoreRevision`, public reads per language with alternates and a stable `listPublished` cursor, a gap-free per-organization event cursor (`listEvents`), and authoring MCP tool definitions in `@alfredo-petri/scriptum/mcp`. Migration `0002_editorial_content.sql` is required (stop 0.2.x writers before migrating). Unexpected errors are reported to telemetry as `internal_error`, rejected async telemetry is contained, and the `blocks` option and `checkpoint` hook are deprecated.
