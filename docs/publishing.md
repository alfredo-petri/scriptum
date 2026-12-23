# Publishing and public reads

How a site serves published content per language in v0.7.0 without rebuilding, and how it keeps caches and sitemaps current.

## Serve one page

Call `getPublished(context, { slug, language })` (or by `postId`) on each request or on cache miss. It returns only the revision a publication points to, in that language: title, excerpt, document, `seo`, `mediaKeys`, `alternates`, `publishedAt`, `firstPublishedAt` and, with the community on, [`credits`](community.md#credits). Drafts, revisions in review or approved but unpublished, and other languages are never returned. A slug whose post the policy refuses answers `not_found`, like an unknown slug.

Use a reader context for anonymous visitors (for example `{ organizationId, actor: { id: "public-site", kind: "human" } }`) and grant it only `publication.read`. Lookups by slug resolve the slug, authorize that post, then confirm the slug still points to it, retrying a bounded number of times if it moved: two short transactions instead of one.

## List publications

`listPublished(context, { language, cursor?, limit? })` returns `{ items, cursor }`, newest first publication first. Each item has `postId`, `revisionId`, `slug`, `title`, `excerpt`, `seo`, `publishedAt` and `firstPublishedAt`; fetch the document with `getPublished` when needed.

- **Stable order.** Items are ordered by the instant of their first publication (microsecond precision) and post ID. Republishing changes `publishedAt` and the content, not the position, so a post published during the whole pagination appears exactly once. A post published or withdrawn in the middle may appear or be missing; the corresponding event tells you.
- **Cursor.** Pass back the returned `cursor` unchanged. It is bound to the organization and language; another one is `invalid_input`. **Stop only at `cursor: null`**, never at an empty page: a page can be empty because the policy refused its posts, or because nothing follows a full one.
- **Filters.** `category`, `tag` and, with the community on, `contributor` take exact IDs. Keep them while paging. A listing with `contributor` has its own cursor: exchanging it with the one of another listing is `invalid_input`. An unknown or erased contributor gives an empty page.
- **Post-level policy.** Items whose post the policy refuses are left out, so a page can hold fewer than `limit` items, or none, while more follow.

## Events for caches and sitemaps

`listEvents({ organizationId, after, limit? })` is a host call without a user context. Run it from a background job per organization:

```ts
let cursor = await loadCursor(organizationId) // null the first time
for (;;) {
  const page = await scriptum.listEvents({ organizationId, after: cursor, limit: 100 })
  if (!page.ok) throw new Error(page.error.message)
  for (const event of page.value.events) await handle(event) // idempotent handlers
  await saveCursor(organizationId, page.value.cursor)     // after handling
  if (page.value.events.length === 0) break
  cursor = page.value.cursor
}
```

- **Exactly once, in order.** Every committed event gets the next position of its organization when its transaction commits, so positions are contiguous and follow commit order. A reader that always passes back the returned cursor never skips or repeats an event. The cursor is always returned, even for an empty page; an empty page means you are up to date.
- **Invalidate:** on `publication.published`, purge the page of `slug` and `previousSlug` in `language`, the listing of that language and the `alternates` of the other languages of the post. On `media.registered`, nothing is published yet. Pages with credits, profiles and discussions also follow the [community events](community.md#events-and-caches).
- **Sitemap:** add or update `slug` in `language` on `publication.published`, remove `previousSlug` when it differs, and use `listPublished` for a full rebuild.
- **Cursor storage:** keep the cursor in your own database, updated in the same transaction as the effects of your handler when possible. Cursors are opaque, versioned and bound to the organization; another organization's cursor is `invalid_input`.

### Backups and restores

Delivery positions, event identities and the per-organization counter are ordinary rows, so a `pg_dump` restored on any server — even another cluster — keeps saved cursors valid: reading from a saved cursor returns exactly the events committed after it, and new writes continue the sequence.

A cursor holds the position **and the random identity** of the last event it delivered. If you restore a backup **older** than a consumer's cursor, the events after the backup are gone and new writes reuse their positions with different events. `listEvents` then refuses that cursor with `invalid_input` (path `after`) — before or after new writes, never returning a page that skips events. Procedure after restoring an older backup:

1. Reset every consumer of the affected organizations to `null` (or simply reset all consumers).
2. Rebuild caches and sitemaps from `listPublished`, then process events from the start.

Event cursors are version 2. Cursors from pre-release builds of 0.3.0 are refused the same way; no published release emitted them. See [operations](operations.md#backup-restore-and-rollback).

## Permissions on public reads

Each read asks the policy with the reader's context. Reads that filter (`listPublished` items, `alternates`) ask per post and language with the current policy version without locking it; a revocation applies from the next read. Writes always hold the policy version (see [revocation](reference.md#revocation)).

## Scheduling and withdrawal

A human with `publication.schedule` calls `schedulePublication(ctx, { postId, language, revisionId, expectedPublishedRevisionId, publishAt })`. Use the approved current revision and the live revision ID (`null` for first publication). `publishAt` must be a future ISO timestamp with zone, within `limits.scheduleDays` (365 by default); an instant outside that window is `invalid_input` (path `publishAt`) before the policy is asked, and it is checked again when the schedule is written. One active schedule per post and language is allowed. Keep the returned `scheduleId` for `cancelSchedule(ctx, { scheduleId })` under the same permission. Unknown IDs return `not_found`; an existing ID in a denied language returns `access_denied` without post or language details.

Run `await scriptum.runDuePublications({ limit: 50 })` from a trusted host job. The limit is 1 through `limits.pageSize` (default maximum 100). Each item rechecks `publication.publish` for the scheduling human and runs in its own transaction. No background process starts automatically. The result counts `executed`, `failed`, `skipped` and `unavailable`. A moved base, changed approval, conflicting slug or denied permission ends the schedule with `schedule.failed` and a code. Inspect and reschedule explicitly. Concurrent cancellation or another runner can win; the loser cannot publish a second time. Retry unavailable work on the next tick. The legacy batch stays ordered by `publish_at, id`.

For durable rotation, call `await scriptum.runDuePublicationsDetailed({ limit, rotation: { cursor } })` (0.5.0; `runDuePublicationsDetailed` is also a host-only call with no MCP tool). Persist `rotation.cursor` durably between calls, including its fixed cycle `cutoff`; pass `cursor: null` only to start a cycle. The order is `(publish_at, id, organization_id)`, the cutoff is fixed for the whole cycle, and an item that fails or has an unexpected defect (`internal_error`) never blocks the rest of the batch: the cursor advances past every examined item and comes back to `null` with `cycleComplete: true` at the end, and the next cycle revisits failed schedules. Custom stores without `listDuePage` return `invalid_input`; there is no fallback to the legacy listing. A cursor is validated before the store is called (real UTC calendar dates with six fractional digits, version/type, position, organization and UUID); malformed or foreign cursors return `invalid_input` (`rotation.cursor`). The report contains `executed`, `failed`, `skipped`, `unavailable`, `internal_error`, `examined`, `items` (`result`, `durationMs`, `policyAttempts`, `failureCode` only for terminal `failed`) and `rotation`.

Each call emits one invocation telemetry event (`command: "runDuePublications"`) and one item event (`command: "runDuePublications.item"`) per examined item, using only the existing `TelemetryEvent` fields `command`, `outcome`, `durationMs`, `policyAttempts` and `packageVersion` (no `usage`). Item `policyAttempts` counts the policy decisions for that item (1–3, or 0 if it fails before asking), and invocation events use 0. Item `outcome` is `"ok"` for executed or skipped items, `"access_denied"` or `"conflict"` for the terminal failed outcome, `"unavailable"` for a transient retryable failure, and `"internal_error"` for an unexpected defect. An unexpected defect stays contained to that item, later items run, and the legacy report still counts it in `unavailable`; telemetry distinguishes it from transient failures. The invocation event is `"ok"` when the batch finishes (even with item failures), `"invalid_input"` before any listing, `"unavailable"` for a transient listing failure (returned as retryable `unavailable`, no items processed) or `"internal_error"` for an unexpected listing error (recorded and rethrown). Item events also carry the additive `due` field with exactly `{ result }` or `{ result, failureCode }` (the latter only for terminal `failed`); invocation and editorial events never carry `due`, and no event carries `agent` in the rotation runner. No event carries organization, post, schedule or actor IDs, language, slug, title, content, media keys, error messages or cursors. Telemetry failures are ignored per event and never change the report or database.

After confirming withdrawal, a human with `publication.unpublish` calls `unpublish(ctx, { postId, language, expectedPublishedRevisionId })`. Only that language disappears; its slug becomes available, and revisions and publication history remain. The withdrawn revision keeps the state `published`; `listVariants` shows it with `publishedRevisionId: null`. It cannot be published or scheduled again: to bring the language back, save a new draft (for example with `restoreRevision`), submit it, approve it and publish it. On `publication.unpublished`, remove the URL from the sitemap and purge that page, listings and alternates. Invalidate affected navigation and pages on term changes. Use [taxonomy](reference.md#taxonomy) to filter listings by exact IDs.
