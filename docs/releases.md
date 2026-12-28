# Compatibility

## 0.8.0

Next release; until its tag exists, install 0.7.0. It records the outcome of external calls that were in flight when access was revoked. One additive migration, `0006`. Code written for 0.7.0 needs no change.

**Upgrade steps**

1. From 0.4.x, upgrade to 0.5.0 first. Then back up and apply `0006_call_release.sql` with `migrate(pool)` before deploying; 0.5.0 to 0.7.0 instances may stay online ([operations](operations.md#upgrading-to-080)).
2. Replace every instance. The new behavior is complete once no older one is left.

**Behavior to review**

- [Results after a revocation](agents.md#results-after-a-revocation): `recordToolResult` now accepts, once, the status and size of a call that `callRunTool` allowed in the attempt that the revocation ended, until its lease expires. Before, the result was lost whenever another write noticed the revocation first.
- **`getRun` may show a new result after `run.failed`**, without another event. If you audit runs on that event, read them again later, and treat a missing result as unknown.
- A worker of your own must call `callRunTool` in each attempt before an effect, also for approved calls. The protocol already said so; now it is what proves the call.
- `cancelRun` still refuses the result of a call in flight. The guide no longer asks you to cancel the runs of a revoked delegation while their worker is alive.
- [Custom stores](reference.md#custom-stores) keep working. `markRunToolCallAllowed` is optional; without it late results are refused, as in 0.7.0.

## 0.7.0

Adds [contributors, credits, comments and moderation](community.md), and the erasure of personal data. One additive migration, `0005`. Code written for 0.6.0 needs no change, but review the points below.

**Upgrade steps**

1. From 0.4.x, upgrade to 0.5.0 first. Then back up and apply `0005_community.sql` with `migrate(pool)`; 0.5.0 and 0.6.0 instances may stay online ([operations](operations.md#upgrading-to-070)).
2. Review your policy for the nine new actions: `contributor.read`, `contributor.manage`, `comment.create`, `comment.publish`, `comment.read`, `comment.read.own`, `comment.withdraw`, `comment.report` and `comment.moderate`. **A policy that allows everything grants them**, `comment.publish` included; one with an exhaustive `switch` must handle them. Set `community: { enabled: false }` to keep the commands off.
3. Replace every instance, and only then turn credits on with `community: { credits: { enabled: true } }`.
4. Open the discussions you want: the migration closes those of everything already published.

**New calls:** 17 commands, `eraseCommenter` and `isMediaReferenced`; the filter `contributor` of `listPublished`; the options `community`, `communitySettings` and `avatarImageTypes`; eight limits; `createAuthoringTools(scriptum, { languages, community: true })`.

**Behavior to review**

- `getPublished` adds `credits`, and `getMediaUsage` adds `contributors` and `contributorsVisible`. Both are optional in the types. `getMediaUsage` now also asks for `contributor.read`; a policy that throws on it only hides the contributors.
- **17 more tool names are reserved.** A new agent version refuses a host or MCP tool whose name, after the last `:` or `/`, is one of the [community tools](reference.md#authoring-mcp-tools). For example, `mcp:github/list_comments` and `host:create_comment` are now `invalid_input` (path `tools`). Versions that already have such a tool keep running. For a new version, register the tool in your `agents.tools` port under another ID, such as `mcp:github/issue_comments`, and call the real tool from your handler.
- `getTranslationJob` always returns `source.credits`, empty while credits are off.
- `RevisionComparison` has a new field value, `"credits"`: handle it in an exhaustive `switch`.
- A PostgreSQL `lock_timeout` or `statement_timeout` now returns a retryable `unavailable` from every command. Before, it was thrown.
- `unavailable` can now have `retryable: false`, when a feature is off or the store lacks it. Check `retryable` before you repeat a call.
- `listPublished` did not change, but its guide was wrong: stop only at `cursor: null`, not at an empty page.
- Executor: a wait for the provider that would reach `maxRunAgeMs` ends the run at once with `max_age`, and `reapRuns` ends a waiting run whose agent is archived. An attempt that stops keeps the outputs of the tools it ran, and a resumed model may read again. See [the executor](executor.md).
- New event types start with `contributor.` and `comment.`; consumers should ignore types they do not know.

## 0.6.0

Adds [agent schedules](agents.md#schedules) and an optional [run executor](executor.md) for the AI SDK. No migration, and nothing to change in code written for 0.5.0.

**Upgrade steps**

1. Replace the instances. 0.5.0 and 0.6.0 may run side by side ([operations](operations.md#upgrading-to-060)).
2. Review your policy for the new action `agent.schedule`. A policy that allows everything grants it; one with an exhaustive `switch` must handle it.
3. To use schedules, call `runDueAgentSchedules` from your scheduler. To use the executor, install the optional peer `ai@~7.1.16` and import `@alfredo-petri/scriptum/ai`. Without that import nothing needs the AI SDK. With npm, an existing compatible 7.1.x satisfies the range; an exact older version outside it needs a compatible install in the same command (see [install](executor.md#install)).

**New calls:** `createAgentSchedule`, `cancelAgentSchedule`, `resumeAgentSchedule`, `listAgentSchedules` and the host call `runDueAgentSchedules`; `createAuthoringTools(scriptum, { languages, agents: true, schedules: true })`; `runScriptumAgent` and `createRunTools`; the instance limit `scheduleMinIntervalMinutes`.

**Behavior to review**

- `reapRuns` also returns `schedules` and cancels the schedules of archived agents. It accepts a cursor saved by 0.5.0.
- `claimRun` adds `progress.lastSettledStepIndex` and a `stepIndex` on every call of `progress.toolCalls`.
- A Scriptum tool made for the other kind of task, such as `propose_translation` in a `revision` run, is now `invalid_input`, recorded and counted. Before, it could end the run as `revoked` when the person lacked an action that the task never needs.
- Tool arguments nested beyond 1,000 levels are `invalid_input`, and other input too deep to validate is too. Before, they were thrown as an error.
- `regenerateTranslation` refuses an operation created by a run with `conflict`. Before, it created an operation without instructions. Repeating an `intentId` that already worked still returns its operation.
- Authoring tool schemas list the enabled languages in `enum`.
- The new tool `cancel_agent_schedule` declares `destructiveHint`: add it to the ones that a person must confirm.
- `settleStep` records usage above `maxTokensPerStep`, up to 1,000,000,000 tokens, and ends the run with `budget_exhausted`. Before, it refused the settlement and the usage was lost.
- Custom stores written for 0.5.0 keep working. Without the three new primitives, schedule commands answer `unavailable`.
- `migrate` keeps its signature and result. Remember that since 0.5.0 it waits **at most 5 seconds** for each lock by default, instead of indefinitely: retry it, or raise `lockTimeoutMs`.

## 0.5.0

Adds agents: a versioned catalog of agents and skills, monthly budgets, runs with a worker protocol, human approval of tool calls, retention, and authoring MCP tools for all of it. Agents only create proposals; publishing stays human. Also adds durable rotation for due publications. Automation is off until you [enable it](agents.md#enable-agents).

**Upgrade steps**

1. Back up and apply `0004_agents.sql` with `migrate(pool)`. Writers on 0.4.x may stay online ([operations](operations.md#upgrading-to-050)); retry a migration or a write that fails on a lock timeout.
2. Replace every instance with 0.5.0. Instances on 0.4.x cannot read or decide `revision` proposals.
3. Review your policy, add the host jobs and only then set `agents: { enabled: true }`.

**Review in your code**

- **Policies.** New actions: `agent.read`, `agent.manage`, `agent.run`, `run.read`, `run.cancel`, `run.approve`, `run.execute`, `run.purge`, `revision.propose`, `budget.read` and `budget.manage`. A policy that allows everything grants them; one with an exhaustive `switch` must handle them. Requests may carry `agentId`, `agentVersionId` and `runId`.
- **`ProposalView` is now a union by `kind`.** `usage` can be `null`, and `agentId`, `agentVersionId` and `runId` are new. Existing proposals read as `kind: "translation"`.

  ```ts
  const proposal = result.value
  if (proposal.kind === "translation") show(proposal.sourceLanguage, proposal.operationId)
  const cost = proposal.usage?.costMicros ?? null // null for proposals made by a run
  ```

  Test doubles that build a `ProposalView` must set `kind` and the new IDs (`null` for translations).
- **Events.** `proposal.*` carry `kind` and `runId`. New types cover agents, runs, approvals and budgets ([list](reference.md#events)); consumers should ignore types they do not know.
- **Telemetry.** Optional `due` on due publication items and `agent` on worker commands. Dashboards with a closed list of commands need the new names.
- **Completions and budgets.** Once an organization has a budget, `completeTranslation` adds its reported cost to the month. It is never refused for lack of budget, but it leaves less for runs.
- **Custom stores** written for 0.4 keep working without agents; retention and `reapRuns` answer `unavailable`. Enabling agents needs a store with the `AGENTS_STORE` capability, as the PostgreSQL adapter has; otherwise `createScriptum` throws `AgentsStoreRequiredError`. Setting `agents.retention: false` on the PostgreSQL adapter throws `AgentsRetentionRequiredError`.
- **`migrate`** keeps its signature and result, but now waits at most 5 seconds for each lock by default instead of indefinitely. On a timeout it rolls back everything and can be called again; raise `lockTimeoutMs` on a busy database.
- **Unchanged:** `Scriptum`, `Store`, `runDuePublications`, `AuthoringToolsOptions` and the default set of authoring tools.

**New calls:** [`runDuePublicationsDetailed`](publishing.md#scheduling-and-withdrawal) with a persisted cursor, [`reapRuns`, `runDataRetention` and `recoverRetention`](agents.md#host-jobs), `migrate(pool, directory?, { lockTimeoutMs })` and `createAuthoringTools(scriptum, { languages, agents: true })`.

Agent schedules and the executor followed in 0.6.0, without a migration.

## 0.4.2

Patch with no API changes, database migration or writer shutdown. The library API, migrations and runtime behavior are unchanged; `0.5.0` remains reserved for its first milestone, the rotation work tracked in issue #6.

**Who must act.** Only users of the documentation MCP server or the local documentation contract (`pnpm test:docs`) need to update the reader. Library consumers need no change.

**Reader and migration.** The read-only documentation setup now uses Morpheus v0.6.0 (`alfredo-petri/morpheus`, package `@alfredo-petri/morpheus`; when serving its own manual, server `morpheus-docs` and `morpheus://` URIs). The former names have no aliases:

- `MORPHIC_DIR` became `MORPHEUS_DIR`; the former variable is not read. Use `MORPHEUS_DIR` only for a reader checkout outside `../morpheus`.
- The sibling checkout `../morphic` became `../morpheus`; the former directory is not discovered.

A checkout still at v0.1.0 cannot be upgraded by renaming the directory alone. Run the matching block from the Scriptum checkout root; both routes finish with Morpheus v0.6.0 installed at `../morpheus`. Use `MORPHEUS_DIR` instead only when the reader checkout lives somewhere else.

Fresh checkout:

```sh
git clone --branch v0.6.0 https://github.com/alfredo-petri/morpheus.git ../morpheus
pnpm --dir ../morpheus install --frozen-lockfile
pnpm test:docs
```

Existing v0.1.0 checkout:

```sh
git -C ../morphic remote set-url origin https://github.com/alfredo-petri/morpheus.git
git -C ../morphic fetch origin tag v0.6.0
git -C ../morphic checkout v0.6.0
mv ../morphic ../morpheus
pnpm --dir ../morpheus install --frozen-lockfile
pnpm test:docs
```

See [MCP setup](mcp.md#setup).

## 0.4.1

Patch with no migration, no API changes and no writer shutdown. Behavior to review:

- `runDuePublications` now emits telemetry: one `runDuePublications` invocation event and one `runDuePublications.item` event per examined item, with the existing `command`, `outcome`, `durationMs`, `policyAttempts` and `packageVersion` fields only. Item `ok` covers executed and skipped items, terminal failures use `access_denied`/`conflict`, transient failures use `unavailable` and unexpected item defects use `internal_error` while still counting in the legacy `unavailable` counter. The report keeps exactly `executed`, `failed`, `skipped` and `unavailable`; no identifier, content or cursor enters telemetry, and a failing telemetry port is ignored per event.
- Unexpected item defects stay contained and later items run. Transient classification reuses the full `isTransient` predicate (`08*`, `40*` including `40001`/`40P01`, `53*`, `57P*`, connection codes) plus `Failure` `unavailable`. Invalid input returns `invalid_input` before listing; transient listing failures return retryable `unavailable`; unexpected listing errors are recorded as `internal_error` and rethrown (H06b).
- Update dashboards to separate `internal_error` from `unavailable`. Rotation, detailed reports and additive APIs remain planned for the first milestone of 0.5.0; the issue item remains open until then.

## 0.4.0

- Localized categories and tags, immutable revision assignments, exact public filters, scheduled publication, translation acknowledgement and language-specific withdrawal. All nine new editor commands have MCP tools; the due runner is host-only.
- Apply `0003_taxonomy_schedules.sql` before deploying. Writers on 0.3.0 may stay online, but a 0.3.0 instance that migrates on start-up is refused after the migration; **stop 0.2.x writers before migrating**. See [operations](operations.md#upgrading-to-040). Custom store implementations must implement the new transaction primitives and persist revision terms and proposal keys.
- Review `taxonomy.manage`, `taxonomy.read`, `publication.schedule` and `publication.unpublish` before upgrading: permissive policies grant them immediately. Move, archive and creating a category under a parent require the organization-wide `*` language. Archived categories accept no new children. A withdrawn revision stays `published`; republishing needs a new draft, review and approval.
- Stored-content validation details require authorization. Media types match case-insensitively, SEO accepts `seoImageTypes`, and canonical paths reject control characters. New proposals retain original media keys on replay; older proposals without a snapshot use the current registry. Existing unfiltered listing cursors remain valid without filters.

## 0.3.0

Adds editorial content: Tiptap documents validated by a block registry (`content`), media registered by key through your storage port, typed SEO per revision, `listVariants`, `compareRevisions`, `restoreRevision`, `listPublished`, `registerMedia`, `getMediaUsage`, `listEvents` with a gap-free cursor, and authoring MCP tool definitions in `@alfredo-petri/scriptum/mcp`. Migration `0002_editorial_content.sql` is required.

Upgrade steps and behavior changes:

- **Deploy with writes stopped.** After the migration, 0.2.x instances can no longer write (events need a delivery position): stop writers, back up, migrate, start 0.3.0 ([operations](operations.md#upgrading-to-030)). The migration refuses a publication history with rows that have no post.
- **Documents.** Existing revisions keep the `host` format and stay readable, comparable and publishable whatever you configure: reads and publication do not re-validate stored content. To store new documents as Tiptap JSON, pass `content`. If you also keep `blocks`, **every new document must pass both validators**, so a 0.2 schema that only knows the host format refuses Tiptap documents; in that case remove `blocks` (or widen it to accept both formats). `blocks` alone keeps 0.2 behavior and is deprecated.
- **Host-format content under a registry.** With `content` set, content in the 0.2 host format can no longer be saved, restored or accepted: `restoreRevision` of a 0.2 revision and `acceptProposal` of a proposal created by 0.2 return `invalid_input`. Edit the content into the new format instead of restoring it, and regenerate those translations (`regenerateTranslation`) to get proposals in the new format.
- **Attribute schemas.** Attributes and demo props are stored as sent, so a registry schema that would drop a key or transform a value refuses the document ([content](content.md#block-registry)). The deprecated `blocks` validator is not checked this way: make it strict, or unknown keys it strips are still stored.
- **Custom implementations.** If you implement `StoreTransaction` yourself, add `listVariants`, `getEventId`, `listEvents`, `insertMedia`, `getMedia`, `insertRevisionMedia`, `getRevisionMedia`, `getMediaUsage`, `listPostPublications` and `listPublications`, the new `RevisionRecord` fields (`documentFormat`, `seo`, `restoredFromRevisionId`) and `PublicationRecord.firstPublishedAt`; `insertEvent` must assign gap-free positions per organization and a random identity to each event. If you implement or wrap the `Scriptum` interface (for example in test doubles), add `listVariants`, `compareRevisions`, `restoreRevision`, `listPublished`, `registerMedia`, `getMediaUsage` and `listEvents`, and the `mediaKeys` now returned by `createPost`, `saveDraft`, `restoreRevision`, `acceptProposal` and `completeTranslation`.
- **Policies.** New actions `media.register` and `media.read`, asked with language `*`. A policy that allows everything grants them automatically; one with an exhaustive `switch` over actions must handle them. Review permissive policies before upgrading.
- **Events.** Use `listEvents` instead of reading `scriptum_events` by `sequence`, which can skip events. `publication.published` now carries `slug` and `previousSlug`. After restoring a backup older than a consumer's cursor, that cursor is refused: reset the consumer ([publishing](publishing.md#backups-and-restores)).
- **Telemetry.** A thrown programming error is now recorded with `outcome: "internal_error"` before it propagates; a `record` that returns a rejected promise is ignored. Refused slug lookups have been counted as `not_found` since 0.2.1; update dashboards that relied on `access_denied`.
- **Deprecated:** the `checkpoint` option and `Checkpoint` type (wrap the `Store` port in tests instead); they will be removed in a later minor release.

## 0.2.1

Patch release with hardening fixes; no API additions, no new migration, nothing to run besides installing the tag. Behavior changes to review:

- A context with a `delegationId` can read only through `getTranslationJob`; `getVariant`, `getProposal` and `getPublished` now return `access_denied` for it ([agents](agents.md#permissions-of-operations)).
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
