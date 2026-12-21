# Releases

## 0.2.1 — 2026-12-21

### Patch Changes

- Harden the editorial core: delegated executors read only their translation job; `getPublished` by slug authorizes the resolved post and answers `not_found` when refused; telemetry failures no longer replace command results; `migrate` refuses databases with migrations missing from the release; the core no longer reads `package.json` at import; the Drizzle schema mirrors every constraint and index; `check:dist` rebuilds from scratch; the manual warns that sequence-ordered event reads can skip events.

## 0.2.0 — 2026-12-20

### Minor Changes

- Add the multilingual editorial core: posts with per-language revisions, explicit review and publication, idempotent translation operations with stale and outdated signals, human-decided proposals, a policy-versioned revocation guard, a PostgreSQL/Drizzle adapter with explicit migrations, and the quickstart, reference and operations guides.

## 0.1.0 — 2026-12-20

- Added consumer guides for editorial workflows, translations and agent configuration.
- Added read-only MCP documentation access via the shared reader, a Scriptum skill and coverage checks.
