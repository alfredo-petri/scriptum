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

### Upgrading to 0.8.0

Apply `0006_call_release.sql` before deploying 0.8.0, which reads its column. It adds one nullable column to `scriptum_run_tool_calls` and fills nothing in.

1. **Back up and call `migrate(pool)`** from the 0.8.0 tag. From 0.5.0 or 0.6.0, `0005` and `0006` run in one transaction, so follow the [0.7.0 steps](#upgrading-to-070) as well; from 0.4.x, go through 0.5.0 first. The migration waits for the open writes of runs and then holds the writes of runs and every access to their calls until it commits. If it cannot get a lock within `lockTimeoutMs` it rolls everything back, `0005` included; call it again.
2. **Replace every instance.** 0.5.0 to 0.7.0 instances may stay online meanwhile: they never erase what 0.8.0 wrote. Until the last one is gone, a [result after a revocation](agents.md#results-after-a-revocation) is refused if an older instance receives it, or if an older instance allowed the call. The same applies to instances over a [custom store](reference.md#custom-stores) without the new primitive.

Calls allowed before the upgrade have no proof, and none is guessed. A running worker gets it by calling `callRunTool` again on a new instance.

**Rolling back.** 0.7.0 works on the migrated database as long as it does not call `migrate`: an older release refuses to migrate it, without changes. Replace instances that migrate on start-up instead of restarting them. There is no down migration; do not drop the column nor delete its row in `scriptum_migrations`. To get the old schema back, restore the backup.

### Upgrading to 0.7.0

Apply `0005_community.sql` before deploying 0.7.0. It adds tables only: contributors, bios, credits, discussions, comments, decisions and reports.

1. **Come from 0.5.0 or 0.6.0.** A database with history is refused if `0004` and `0005` are both pending: upgrade 0.4.x to 0.5.0 first, with its own `migrate` call. An empty database gets every file in one call.
2. **Back up and call `migrate(pool)`** from the 0.7.0 tag. Instances on 0.5.0 and 0.6.0 may stay online. The migration locks `scriptum_posts` first and then publications, revisions, proposals and media, so publishing and other writes wait until it commits. If it cannot get a lock within `lockTimeoutMs` (5 seconds by default) it rolls everything back; call it again. Retry a write that fails on a lock timeout.
   **Plan the pause by the number of publications**, because it adds one closed discussion for each. On a busy shared server it took about 3 seconds with 100,000 publications and 30 seconds with 1 million, and writes waited all that time. Public reads go on. Raise your own `lock_timeout` and `statement_timeout` for that window, or expect retries.
3. **Replace every instance**, and only then set `community: { credits: { enabled: true } }`: older instances refuse `credits`, and would drop them from the next draft.
4. **Open discussions where you want them.** The migration closes the discussion of everything already published, so no old page starts to accept comments. New publications follow `threadDefault`. Use `setCommentThread` to open the old ones.

An older instance that calls `migrate(pool)` on start-up is refused once `0005` is applied: replace those instances instead of restarting them. Rolling back means restoring the backup.

### Running the community

- **Contention.** Comments write events, and [all writes of an organization share one event counter](#event-counter-contention). Under heavy comment traffic, watch the p95 of `saveDraft`. Comments on one post do not wait for each other, but they wait for an edit or a publication of that post, and it waits for them.
- **Contributors** have one advisory lock per organization: exclusive for every change of a contributor and for `eraseCommenter`, shared for writes and publications with credits.
- **Large contributors.** Renaming or erasing someone credited in thousands of publications writes one event per page, in one transaction. Do it outside peak hours.
- **Erasure.** Run `eraseCommenter` in a loop from a job, after [stopping the person](community.md#a-commenter), then `VACUUM (ANALYZE)` the tables that it lists. Rows are kept anonymous; the database refuses to delete comments, decisions and reports.
- **Timeouts.** Since 0.7.0, a `lock_timeout` or `statement_timeout` that you set on the pool returns a retryable `unavailable` in every command. Before, it was thrown.

### Upgrading to 0.6.0

No migration: the tables of agent schedules came with `0004`. Instances on 0.5.0 may stay online during the rollout.

- **Schedules.** A 0.5.0 instance does not run them and its `reapRuns` ignores them, so call `runDueAgentSchedules` only from upgraded instances.
- **Saved `reapRuns` cursor.** 0.6.0 accepts the one that 0.5.0 returned. A 0.5.0 instance refuses the new one with `invalid_input`: during a mixed rollout, start again from `null`.
- **Rolling back** to 0.5.0 needs no restore. Schedules stop until you upgrade again, and only the last missed window is recovered.

### Upgrading to 0.5.0

Apply `0004_agents.sql` before deploying 0.5.0. It is additive and includes the agent/skill catalog, budgets, runs, approvals, run memory, retention decisions/attempts and agent schedule tables. `migrate(pool, directory?, { lockTimeoutMs })` accepts `lockTimeoutMs` as an integer from 1 to 600,000 ms (default 5,000), the longest wait for each lock of that transaction, and sets it with `SET LOCAL lock_timeout` at the start of the transaction, before the advisory lock. The migration then locks `scriptum_posts` in `EXCLUSIVE` mode and `scriptum_publications`, `scriptum_revisions`, `scriptum_proposals` and `scriptum_media` in `SHARE` mode before its DDL. Writers from 0.4.x may stay online; a lock timeout rolls back the whole migration without a partial schema or migration row, and the host may retry `migrate` after backoff. Retry any 0.4.x write that fails with a lock timeout. Automation commands remain disabled until the host opts in; enabling them only after the whole fleet runs 0.5.0 avoids mixed proposal types.

After the migration, run [`reapRuns` and `runDataRetention`](agents.md#host-jobs) from your scheduler and turn agents on with `agents: { enabled: true }`. A 0.4.x instance that calls `migrate(pool)` on start-up is refused once `0004` is applied, so replace those instances instead of restarting them. Rolling back means restoring the backup.

### Running agents

- **Schedule `reapRuns`** about as often as `leaseMs` (one minute). Without it, runs of a dead worker wait for the next claim, and deadlines, expired approvals and orphan reservations are not processed. Several instances may run it at the same time.
- **Schedule `runDataRetention`** daily per organization. Persist both cursors between calls, or start from `null` each time and follow the cursor to the end.
- **Schedule `runDueAgentSchedules`** every minute if you use [agent schedules](agents.md#schedules). Several instances may run it at the same time: a schedule being processed is skipped, never waited for.
- **Alert** on `reapRuns.item`, `runDataRetention.item` and `runDueAgentSchedules.item` with `outcome: "internal_error"`, on `agent_schedule.failed` and `agent_schedule.suspended` events, on `budget.exhausted` events and on `run.failed` with `attempts_exhausted` or `tool_changed`.
- **Clocks.** Leases and deadlines compare the clock of each instance with stored instants. Keep clocks synchronized to well under the 10 seconds of the shortest lease.
- **Stopping a worker, moving its work or revoking a delegation** have different effects on open runs: follow [this table](agents.md#stop-a-worker-or-revoke-access), and call `cancelRun` on the open runs of a delegation that you revoke when their worker is gone. A cancelled run refuses the result of an external call in flight.
- **Budget rows** serialize the reservations of one organization for the length of a short transaction. Never edit totals or the ledger by hand: the ledger of a month adds up to its settled plus reserved micros.

### Upgrading to 0.4.2

No migration, schema change or writer shutdown. Deploy as a normal patch. Only users of the documentation MCP server or the local documentation contract (`pnpm test:docs`) need to update the reader; library consumers need no change. The reader is now Morpheus v0.6.0, its environment variable and sibling directory were renamed without aliases, and an existing v0.1.0 checkout requires a v0.6.0 checkout plus a frozen install. Follow the full [0.4.2 migration steps](releases.md#042) for the exact mapping and commands.

### Upgrading to 0.4.1

No migration, schema change or writer shutdown. Deploy as a normal patch; rolling back to 0.4.0 needs no database restore and simply stops the new telemetry events. Update dashboards and alerts for the new invocation and per-item events before rollout.

### Upgrading to 0.4.0

From 0.3.0, back up and apply `0003_taxonomy_schedules.sql` before deploying the new code. It adds taxonomy, immutable revision links, schedules, a history action (existing rows default to `publish`) and nullable proposal media keys. No writer shutdown is required for 0.3.0, though PostgreSQL may briefly block writes during DDL. **A 0.3.0 instance that calls `migrate(pool)` on start-up is refused once `0003` is applied** (the database has a migration that release does not ship), so do not restart or scale out 0.3.0 instances that migrate on start after this step; replace them with 0.4.0. Running 0.3.0 instances keep writing. Finish rolling out before enabling new features: old clients do not preserve assignments in new drafts. From **0.2.x stop all writers first** as below, apply both pending migrations with the 0.4.0 migrator, then start only upgraded writers. Review permissions before enabling traffic.

Use a trusted cron or worker to [run due publications](publishing.md#scheduling-and-withdrawal) regularly. Keep clocks synchronized. Alert separately on `runDuePublications.item` events with `outcome: "unavailable"` (transient retry) and `outcome: "internal_error"` (unexpected defect contained per item), and on `runDuePublications` invocation events whose outcome is `invalid_input` (caller fix), `unavailable` (transient listing retry) or `internal_error` (unexpected listing error rethrown; H06b). Events carry `durationMs`, `policyAttempts` and `packageVersion` but never organization, post, schedule or actor IDs, language, slug, title, content, media keys, error messages or cursors; investigate an individual schedule through `schedule.failed`/`failure_code` and the database, not telemetry. The legacy report still has only `executed`, `failed`, `skipped` and `unavailable`, with unexpected item defects counted in `unavailable`. Legacy batches remain ordered by `publish_at, id`; in 0.5.0 use `runDuePublicationsDetailed` with a durably persisted rotation cursor to isolate permanently failing items (`internal_error` per item, cursor still advances, next cycle revisits). Persist the cursor (including its fixed cutoff) with a single owner or lease/compare-and-swap; losing it causes idempotent re-examination, never duplicate publication or skipped schedules. A listing failure keeps the previous cursor; alert separately on `internal_error` and `unavailable`. If a batch fills, continue in bounded batches; back off on outages.

### Event counter contention

Writers for one organization serialize from the first event until commit. Track p95 and p99 of command `durationMs` and outcomes in host telemetry. During spikes, sample waiting sessions and their blockers:

```sql
SELECT pid, wait_event, pg_blocking_pids(pid) AS blockers, now() - query_start AS elapsed
FROM pg_stat_activity
WHERE datname = current_database() AND wait_event_type = 'Lock'
  AND query ILIKE '%scriptum_event_positions%';
```

Inspect blocker transaction age, shorten long transactions and stagger bursts of writes for busy organizations. Never reset the counter to clear contention.

### Taxonomy lock contention

Each organization has one transaction-scoped advisory lock for taxonomy. Creating, localizing, moving and archiving terms take it, and so does every write that assigns terms (`createPost`, `saveDraft`, `restoreRevision`, `acknowledgeSource`, `completeTranslation`, `acceptProposal`), after the post lock and before the first event. Writes with terms in one organization therefore run one at a time from that point until commit; writes without terms and other organizations are not affected. The [lock order](#concurrency-model) puts taxonomy after budgets and proposals and before the event counter, so it cannot deadlock with the event counter. Watch the same latency percentiles, and find waiters with:

```sql
SELECT pid, now() - query_start AS waiting, pg_blocking_pids(pid) AS blockers
FROM pg_stat_activity
WHERE datname = current_database() AND wait_event_type = 'Lock' AND wait_event = 'advisory';
```

Keep bulk imports with terms in short transactions, and schedule large taxonomy reorganizations outside peak editing.

### Upgrading to 0.3.0

`0002_editorial_content.sql` adds the document format, SEO and restore columns, media tables, the publication listing order and per-organization event positions, and the publication history → post foreign key. It numbers existing events per organization in sequence order and fills `first_published_at` from the publication history. It refuses, without changes, a database whose publication history has rows without a post (only possible through manual SQL): fix or delete those rows and migrate again.

**Deploy order.** After this migration every event needs a delivery position, which 0.3.0 and later assign. A 0.2.x instance that writes after the migration commits fails with a `NOT NULL` violation on `position` and its write is rolled back. Upgrade with writes stopped:

1. Stop 0.2.x writers (or enter maintenance mode); reads can continue.
2. Back up, then run `migrate(pool)` from the 0.3.0 tag.
3. Start 0.3.0 instances, then resume writes.

Rolling back after step 2 means restoring the backup; 0.2.x cannot write to the migrated schema.

## Backup, restore and rollback

Take a `pg_dump` before migrating. Restoring a dump on another server or cluster keeps event cursors valid: delivery positions are data, not transaction IDs. Restoring a backup older than a consumer's saved event cursor loses the events in between, and new writes reuse their positions: `listEvents` detects it by the event identity stored in the cursor and refuses the cursor with `invalid_input`. As part of any restore from an older backup, reset event consumers to `null` and rebuild from `listPublished` ([publishing](publishing.md#backups-and-restores)). To roll back the application, deploy the previous tag against the same database only if it shipped the same migrations; otherwise restore the backup taken before migrating. Never edit or delete applied migration files, and never delete `scriptum_` rows to undo a migration: revisions, publications, proposals and events are the audit history.

## Concurrency model

Writes to a post serialize on the post row. Locks are always taken in the same order — commenter, policy version (shared), post, agent, agent schedule, run, run memory, approval, budget (agent, then organization), schedule or proposal, taxonomy, contributors, discussion, pending comments of the author, comment, then the organization's event counter — and no command takes a lock after appending its first event, so the counter is held only for the end of each write. Writes of one organization therefore commit their events one at a time; publication slugs are unique per organization and language; one proposal and one creation event exist per operation; operation keys are unique per organization. All of this is enforced by PostgreSQL constraints and locks, so any number of application instances can share the database. Keep model calls outside Scriptum calls: no command holds a transaction while your worker waits for a provider, and `registerMedia` asks your storage before opening its write transaction.

Reads by slug use two short transactions (resolve, then read under the authorized post) and retry a bounded number of times if the slug moves meanwhile; `listPublished` adds one policy decision per item.

## Observability

Wire the [telemetry port](reference.md#telemetry) to your metrics. Watch `unavailable` (database or policy trouble), `policyAttempts > 1` (revocations racing writes), `conflict` rates and completion usage. For the due runner, track the `runDuePublications` invocation and `runDuePublications.item` outcomes separately: `internal_error` identifies an unexpected item defect (still counted in the legacy report under `unavailable`), while `unavailable` is a transient failure to retry. Query `scriptum_events` and schedule rows for business auditing and per-schedule diagnosis.

## Troubleshooting

- `Migration … changed after it was applied`: restore the original file from the tag you deployed.
- `Migrations … were applied but are not shipped by this release`: you deployed an older tag against a database migrated by a newer one. Deploy the newer tag or restore the backup taken before that migration.
- Frequent `unavailable` with `policyAttempts: 3`: something advances the policy version in a loop.
- `invalid_input` on every save: check `languages` and the block schema passed to `createScriptum`.
