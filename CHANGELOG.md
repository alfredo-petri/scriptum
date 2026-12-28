# Releases

## 0.8.0 — 2026-12-28

### Minor Changes

- c193211: Record the outcome of external calls that were in flight when access was revoked. When another write ends the run as `revoked` first, the worker of that attempt may still report the status and size of each call once, until its lease expires, if `callRunTool` allowed the call in that same attempt. Nothing else is authorized, and the run stays ended. Runs that end for another reason, cancellation included, keep refusing it.

  Apply `0006_call_release.sql` before deploying; 0.5.0 to 0.7.0 instances may stay online, but they refuse late results and allow calls without the proof. `getRun` may show a result after `run.failed`, without another event. Custom stores need no change: `markRunToolCallAllowed` is optional. See the [upgrade steps](docs/releases.md#080).

## 0.7.0 — 2026-12-23

### Minor Changes

- 3174f0d: Add contributors, credits, comments and moderation. Revisions carry ordered `credits` to public contributor profiles, readers comment on publications with safe retries, moderators work from a queue with a full history, and `eraseCommenter` removes the personal data of a person while the rows stay anonymous, so replies and moderation keep their context. The 17 commands are MCP tools with `createAuthoringTools(scriptum, { languages, community: true })`. Settings of the host, which an organization may only restrict, choose moderation, replies, credit roles and limits.

  Apply `0005_community.sql` before deploying; 0.5.0 and 0.6.0 instances may stay online, and 0.4.x must go through 0.5.0 first. Discussions of posts already published start closed. Review policies for the nine new actions, and turn credits on only after every instance runs 0.7.0. `RevisionComparison` may now name the field `"credits"`. A lock or statement timeout of PostgreSQL returns a retryable `unavailable` instead of being thrown, and `unavailable` has `retryable: false` when a feature is off. The executor ends a run that would wait past its age limit, and keeps the outputs of finished tools when an attempt stops. Listings end only at `cursor: null`. The names of the 17 new tools are reserved: a new agent version refuses a host or MCP tool with one of them. See the [upgrade steps](docs/releases.md#070).

## 0.6.0 — 2026-12-23

### Minor Changes

- 8c0eabe: Run agents on a schedule and execute their runs with the AI SDK. `createAgentSchedule` starts a run of a fixed agent version at an interval, at most one per window and always under the current permissions of its owner; call `runDueAgentSchedules` from your scheduler, and find the four commands as MCP tools with `createAuthoringTools(scriptum, { languages, agents: true, schedules: true })`. The new entry `@alfredo-petri/scriptum/ai` exports `runScriptumAgent`, which drives a whole run (budget, approvals, tools, resumption, cancellation), and `createRunTools` for your own loop. It needs the optional peer `ai@~7.1.16`; nothing else does.

  There is no migration. Review policies for the new action `agent.schedule`. `reapRuns` also reports and cancels the schedules of archived agents, and accepts cursors saved by 0.5.0. Calls that a run can never make, and arguments nested thousands of levels deep, are now `invalid_input` instead of revoking the run or throwing, and `regenerateTranslation` refuses operations created by a run. `settleStep` records real usage above the per-step token ceiling and ends the run with `budget_exhausted` instead of refusing it. During an outage the executor waits longer after each failure, stops after three in a row, does not charge refused requests, and returns `retry_later` with `retryAt` when the provider asks for more than a minute. Since 0.5.0, `migrate` keeps its signature and result but waits at most 5 seconds for each lock by default. See the [upgrade steps](docs/releases.md#060).

## 0.5.0 — 2026-12-23

### Minor Changes

- b56e90e: Add agents that work under a budget and human approval and can only propose changes. The release has a versioned catalog of agents and skills, monthly budgets in exact micros, idempotent runs, a leased worker protocol (`claimRun`, `reserveStep`, `callRunTool`, `settleStep` and others), approval of individual tool calls, revocation on the next write, retention of run content after 30 days and the host jobs `reapRuns`, `runDataRetention` and `recoverRetention`. Automation is off until `agents: { enabled: true }`; its authoring MCP tools appear only with `createAuthoringTools(scriptum, { languages, agents: true })`. Add durable rotation of due publications with `runDuePublicationsDetailed`, a versioned cursor with a fixed cutoff per cycle and per-item reports; `runDuePublications` is unchanged.

  Apply `0004_agents.sql` before deploying (0.4.x writers may stay online) and enable agents only after every instance runs 0.5.0. Review policies for the eleven new actions. `ProposalView` is now a union by `kind` with nullable `usage`: narrow by `kind` before reading translation fields. Stores written for 0.4 keep working without agents. For contributors, `pnpm test:coverage` reports test coverage. See the [upgrade steps](docs/releases.md#050).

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
