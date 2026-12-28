# API reference

Public contract of `@alfredo-petri/scriptum` v0.8.0. Everything not listed here is internal.

## Imports

```ts
import { createScriptum, defineBlocks, createRenderer } from "@alfredo-petri/scriptum" // core, ports and types
import { createPostgresStore, migrate } from "@alfredo-petri/scriptum/postgres"
import { createAuthoringTools } from "@alfredo-petri/scriptum/mcp"                  // MCP tool definitions
import { runScriptumAgent } from "@alfredo-petri/scriptum/ai"                       // run executor, needs the optional peer `ai`
```

`createScriptum(options)` takes:

| Option | Required | Purpose |
| --- | --- | --- |
| `store` | yes | `createPostgresStore({ pool })` with a `pg.Pool` you own and close. |
| `policy` | yes | Your [access policy](#access-policy). |
| `languages` | yes | Enabled BCP 47 tags; others are `invalid_input`. |
| `content` | one of `content`/`blocks` | [Block registry](content.md#block-registry) for Tiptap JSON documents (stored as `tiptap@1`). |
| `blocks` | one of `content`/`blocks` | **Deprecated.** Standard Schema validator for host-format documents (0.2). With `content`, both must accept a document. |
| `media` | to use media | [Media storage port](content.md#media) of your host. |
| `clock` | no | `{ now(): Date }`, default system time; used for scheduling. |
| `seoImageTypes` | no | Allowed MIME patterns for SEO images, default `["image/*"]`. |
| `telemetry` | no | [Telemetry port](#telemetry). |
| `limits` | no | Overrides for [limits](#limits). |
| `agents` | no | [Automation](agents.md#enable-agents): `enabled`, model and tool registries, autonomy, extra approvals, memory. Off by default. |
| `community` | no | [Community settings](community.md#settings) of the host, `enabled` and `credits.enabled`. |
| `communitySettings` | no | `{ get({ organizationId }) }`: [settings per organization](community.md#settings). |
| `avatarImageTypes` | no | Allowed MIME patterns for contributor avatars, default `["image/*"]`. |
| `checkpoint` | no | **Deprecated** test hook; wrap the `Store` port instead. Removed in a later minor release. |

Registry schemas (`attrs`, demo `props`) must accept stored values unchanged: keys they would drop or values they would transform are refused. The deprecated `blocks` validator only reports issues, so use a strict schema there or stripped keys are still stored.

`createScriptum` throws at start-up when neither `content` nor `blocks` is set, or when the registry cannot be enforced (for example a child type that is not registered, or a `link` mark without the `link` capability).

## Commands

Every command takes `(context, input)` and resolves to a `Result`. Inputs are validated on the server; unknown properties are rejected. Commands that create a revision or a proposal return its `mediaKeys`: the registered keys used by the document and SEO, sorted. Content fields are `title`, `slug`, `excerpt`, `metadata`, `document` and optional `terms` ([taxonomy](#taxonomy)), `seo` ([SEO](content.md#seo)) and `credits` ([credits](community.md#credits)).

| Command | Input | Success value |
| --- | --- | --- |
| `createPost` | `language` and content fields | `{ postId, revisionId, mediaKeys }` |
| `saveDraft` | `postId`, `language`, `expectedRevisionId` or `null`, content fields | `{ revisionId, mediaKeys }` |
| `submitForReview`, `approve` | `postId`, `language`, `revisionId` | `{ revisionId, state }` |
| `publish` | `postId`, `language`, `revisionId`, `expectedPublishedRevisionId` or `null` | `{ revisionId }` |
| `schedulePublication` | same as `publish`, plus `publishAt` with time zone | `{ scheduleId }` |
| `cancelSchedule` | `scheduleId` | `{ scheduleId }` |
| `unpublish` | `postId`, `language`, `expectedPublishedRevisionId` (required UUID) | `{ revisionId }` removed |
| `acknowledgeSource` | `postId`, `language`, `expectedRevisionId`, `sourceRevisionId` | `{ revisionId, mediaKeys }` of a new draft |
| `createTerm` | `kind`, `parentId?`, `language`, `name`, `slug`, `description?` | `{ termId }` |
| `localizeTerm` | `termId`, `language`, `name`, `slug`, `description?` | `{ termId, previousSlug }` |
| `moveTerm` | `termId`, `parentId` or `null` | `{ termId }` |
| `archiveTerm` | `termId` | `{ termId, archived }` |
| `listTerms` | `language`, `kind?`, `scope?` | localized [terms](#taxonomy) |
| `restoreRevision` | `postId`, `language`, `revisionId` (older), `expectedRevisionId` (current) | `{ revisionId, mediaKeys }` of the new draft |
| `compareRevisions` | `postId`, `language`, `fromRevisionId`, `toRevisionId` | `{ fields, blocks }` ([comparison](editorial.md#compare-and-restore)) |
| `listVariants` | `postId` | languages you may read with revision, state, publication and `translation` |
| `requestTranslation` | `postId`, `sourceLanguage`, `sourceRevisionId`, `targetLanguage`, `targetBaseRevisionId` or `null`, `agent`, `options?`, `limits?` | `{ operationId, status, created, proposal }` |
| `regenerateTranslation` | `previousOperationId`, `intentId`, `sourceRevisionId`, `targetBaseRevisionId` or `null` | same as above |
| `getTranslationJob` | `operationId` | frozen source content, target, agent, options and limits |
| `completeTranslation` | `operationId`, `result` (content fields), `usage` | `{ proposalId, state, created, mediaKeys }` (keys of the stored result, also on redelivery) |
| `acceptProposal` | `proposalId` | `{ revisionId, mediaKeys }` of the new draft |
| `rejectProposal` | `proposalId` | `{ proposalId }` |
| `getProposal` | `proposalId` | proposal, bases, result, usage and decision |
| `getVariant` | `postId`, `language` | current revision, state, content, `publishedRevisionId`, `translation` |
| `getPublished` | `postId` or `slug`, plus `language` | published content, `terms`, `taxonomy`, `seo`, `mediaKeys`, `alternates`, `publishedAt`, `firstPublishedAt`, `credits` |
| `listPublished` | `language`, `category?`, `tag?`, `contributor?`, `cursor?`, `limit?` (1–100, default 20) | `{ items, cursor }` ([publishing](publishing.md#list-publications)) |
| `registerMedia` | `key` | `{ key, mimeType, bytes, width?, height?, created }` |
| `getMediaUsage` | `key` | `{ key, revisions, publications, contributors, contributorsVisible }`, only what you may read |

### Automation commands

Available with `agents: { enabled: true }`; the [agent guide](agents.md) explains the flow. Types are inferred from the service; `createScriptum` returns `Scriptum & DueRunner & AgentsRunner & AgentScheduler`.

| Command | Actor and policy | Input | Success value |
| --- | --- | --- | --- |
| `createSkill` | person, `agent.manage` | `key`, `name` | `{ skillId }` |
| `createSkillVersion` | person, `agent.manage` | `skillId`, `expectedLatestNumber`, `instructions`, `requiredTools?` | `{ skillVersionId, number }` |
| `createAgent` | person, `agent.manage` | `key`, `name`, `description?` | `{ agentId }` |
| `createAgentVersion` | person, `agent.manage` | `agentId`, `expectedLatestNumber`, `instructions`, `skillVersionIds?`, `model: { capability }`, `tools?`, `autonomy`, `outputs?`, `limits?` | `{ agentVersionId, number }` |
| `activateAgentVersion` | person, `agent.manage` | `agentId`, `agentVersionId`, `expectedCurrentVersionId` or `null` | `{ agentId, currentVersionId }` |
| `archiveAgent` | person, `agent.manage` | `agentId`, `expectedCurrentVersionId` or `null` | `{ agentId, state }` |
| `getAgent`, `getAgentVersion`, `getSkillVersion` | not delegated, `agent.read` | the ID | the record |
| `listAgents`, `listSkills` | not delegated, `agent.read` | `cursor?`, `limit?` | `{ items, cursor }` |
| `setBudget` | person, `budget.manage` | `agentId?`, `limitMicros` or `null`, `expectedLimitMicros` or `null` | `{ agentId, period, limitMicros, settledMicros, reservedMicros }` |
| `getBudget` | person, `budget.read` | `agentId?`, `period?` (`YYYY-MM`, UTC) | same as above |
| `startRun` | person, `agent.run`, plus `revision.edit` and the task reads, or `translation.request` and `source.read` | `agentId`, `agentVersionId?`, `intentId`, `task`, `limits?` | `{ runId, state, agentId, agentVersionId }` |
| `getRun` | person, `run.read` | `runId` | history, usage, approvals and proposals |
| `listRuns` | person, `run.read` | `cursor?`, `limit?`, `agentId?`, `agentVersionId?`, `language?`, `state?`, `endReason?` | `{ items, cursor }`, metadata only |
| `cancelRun` | person, `run.cancel` | `runId` | `{ runId, state }` |
| `decideApproval` | person, `run.approve` and the task reads | `approvalId`, `decision` (`approved`, `denied`) | `{ approvalId, state }` |
| `purgeRun` | person, `run.purge` and the task reads | `runId` | `{ runId, purged, alreadyPurged }` |
| `claimRun` | [delegated worker](agents.md#permissions-of-a-run) | `runId`, `leaseMs?` | `{ snapshot, agentVersion, skills, leaseToken, attempt, memoryEpoch, activeTimeRemainingMs, progress }` |
| `renewLease` | delegated worker | `runId`, `leaseToken` | `{ leaseExpiresAt, activeTimeRemainingMs }` |
| `reserveStep` | delegated worker | `runId`, `leaseToken`, `stepIndex`, `estimatedInputTokens` | `{ stepIndex, reservedMicros, grantedMaxOutputTokens }` |
| `settleStep` | delegated worker | `runId`, `leaseToken`, `stepIndex`, `usage` or `null`, `durationMs`, `finishReason` | `{ stepIndex, costMicros, reservedMicros, run }` |
| `callRunTool` | delegated worker | `runId`, `leaseToken`, `stepIndex`, `toolCallId`, `tool`, `args?`, `inputError?` | [one of four kinds](agents.md#worker-protocol) |
| `recordToolResult` | delegated worker | `runId`, `leaseToken`, `toolCallId`, `status` (`ok`, `error`, `timeout`), `bytes` (0 to 2,147,483,647) | `{ toolCallId, status, bytes, run }` |
| `finishRun` | delegated worker | `runId`, `leaseToken`, `outcome` (`succeeded`, `failed`), `code?` | `{ runId, state, endReason }` |
| `registerMemoryWrite` | delegated worker | `runId`, `leaseToken`, `attempt` | `{ memoryEpoch }` |
| `createAgentSchedule` | person, `agent.schedule` plus what `startRun` asks | `agentId`, `agentVersionId`, `task` (without revision IDs), `intervalMinutes`, `startAt` with time zone, `limits?` | `{ scheduleId, state }` |
| `cancelAgentSchedule` | person, `agent.schedule` | `scheduleId` | `{ scheduleId, state }`; repeating it changes nothing |
| `resumeAgentSchedule` | person, `agent.schedule` and the task reads; the owner, everything `createAgentSchedule` asks | `scheduleId` | `{ scheduleId, state }` |
| `listAgentSchedules` | person, `agent.read` and the task reads of each item | `cursor?`, `limit?` | `{ items, cursor }`, metadata only |

Catalog and budget actions are asked with `language: "*"`; run and schedule actions with the target language of the task. `finishReason` is `stop`, `length`, `content-filter`, `tool-calls`, `error` or `other`. `finishRun` accepts `code` only for a failed run: `model_error`, `tool_error`, `invalid_output`, `worker_error`, `tool_changed` or `invalid_input`. `costMicros` is `null` only when a manually edited row is outside the safe integer range.

### Community commands

The [community guide](community.md) explains them. `createScriptum` adds `CommunityRunner` to its type. "Reader" means a person or an agent without a delegation; everybody else in the table is a person without a delegation. Listings take `cursor?` and `limit?` (1 to `pageSize`, default 20) and return `{ items, cursor }`.

| Command | Actor and policy | Input | Success value |
| --- | --- | --- | --- |
| `createContributor` | `contributor.manage` in `*`, and in `language` with a bio | `name`, `slug`, `actorId?`, `avatarMediaKey?`, `language?` with `bio?` | `{ contributorId, version }` |
| `updateContributor` | `contributor.manage` in `*` | `contributorId`, `expectedVersion`, `name?`, `slug?`, `actorId?`, `avatarMediaKey?` | `{ contributorId, version, removedMediaKey }` |
| `localizeContributor` | `contributor.manage` in `language` | `contributorId`, `language`, `bio` | `{ contributorId, language }` |
| `archiveContributor` | `contributor.manage` in `*` | `contributorId` | `{ contributorId, archived }` |
| `eraseContributor` | `contributor.manage` in `*` | `contributorId`, `confirm: true` | `{ contributorId, removedMediaKey }` |
| `listContributors` | reader, `contributor.read`, or `publication.read` in public scope | `language`, `scope?` (`editorial`, `public`) | profiles |
| `getContributor` | same | `contributorId` or `slug`, plus `language` | a profile |
| `setCommentThread` | `comment.moderate` | `postId`, `language`, `status`, `expectedStatus` (`open`, `closed`) | `{ postId, language, status }` |
| `createComment` | `comment.create` and `publication.read`; `comment.publish` decides the state | `postId`, `language`, `requestId`, `parentId?`, `body`, `displayName` | `{ commentId, state, created, removal }` |
| `withdrawComment` | the author, `comment.withdraw` | `commentId`, `confirm: true` | `{ commentId, removal }` |
| `listComments` | reader, `comment.read` and `publication.read` | `postId`, `language` | visible comments and markers |
| `listMyComments` | `comment.read.own` | `postId?`, `language?` | own comments |
| `reportComment` | `comment.report` and `publication.read` | `commentId`, `reason` | `{ reportId, created }` |
| `moderateComment` | `comment.moderate` | `commentId`, `expectedState`, `decision` (`approve`, `reject`), `reason?`, `note?` | `{ commentId, decisionId, state }` |
| `redactComment` | `comment.moderate` | `commentId`, `reason`, `confirm: true` | `{ commentId, decisionId }` |
| `listModerationQueue` | reader, `comment.moderate` | `language`, `postId?`, `state?`, `reported?` | comments with `reportCount` and `reportReasons` |
| `getCommentHistory` | reader, `comment.moderate` | `commentId` | state, removal, decisions and `reportsByReason` |

### Host calls

Host calls without a context (not commands, not MCP tools): `scriptum.runDuePublications({ limit })` and `scriptum.runDuePublicationsDetailed({ limit, rotation: { cursor } })` ([scheduling](publishing.md#scheduling-and-withdrawal)), `scriptum.advancePolicyVersion(organizationId)` ([revocation](#revocation)), `scriptum.listEvents({ organizationId, after, limit? })` ([events](#events)), and the [agent jobs](agents.md#host-jobs) `runDueAgentSchedules`, `reapRuns`, `runDataRetention` and `recoverRetention`. The community adds `scriptum.eraseCommenter({ organizationId, actorId, limit? })`, which returns `{ comments, reports, remaining }` ([erasure](community.md#a-commenter)), and `scriptum.isMediaReferenced({ organizationId, key })`, which returns `{ referenced }` ([avatar files](community.md#the-avatar-file)).

## Results and errors

`{ ok: true, value }` or `{ ok: false, error: { code, message, retryable, issues?, reason? } }`. Map codes to your transport yourself:

| Code | Meaning | What to do |
| --- | --- | --- |
| `invalid_input` | Validation, block registry, media references, limits, cursors or frozen usage limits failed (`issues` lists paths). | Fix the input. |
| `access_denied` | The policy refused, the action needs a human, or a delegated context tried anything but its translation job or its run. | Do not retry as is. |
| `not_found` | Unknown in this organization (including IDs of other organizations). | — |
| `conflict` | Base revision, state, publication or slug changed; or the operation to regenerate belongs to a run. | Reload, compare, resubmit. |
| `key_conflict` | Same operation key with a different payload. | Regenerate explicitly or fix the request. |
| `stale` | The proposal's source or target moved. | Request a new translation. |
| `unavailable` | Transient persistence failure (lock and statement timeouts included), unreachable policy, media storage or community settings, or a policy version that moved three times during the command: `retryable: true`. A capability that is off or missing in this instance: `retryable: false`. | Retry the same intent only when `retryable`. |

`reason` appears only in automation commands, from a closed list. For `conflict` it is the `endReason` of a run that already ended (or ends with this call), or one of `lease`, `settled`, `awaiting_approval`, `not_awaiting_approval`, `not_allowed`, `budget_unconfigured` and `claim` (a purge is running). For `access_denied` it is only `revoked`: the person or the delegation behind the run lost access. A refused caller never gets a reason.

| `reason` | What to do |
| --- | --- |
| `lease` | Stop this attempt and drop what was not confirmed; claim again. |
| `settled` | The step was already closed or has no reservation; claim again to read the progress. |
| `awaiting_approval`, `not_awaiting_approval` | Wait for the decisions, or for the worker to settle the step. |
| `not_allowed` | The call was never allowed, or is a Scriptum tool: do not record a result. |
| `budget_unconfigured` | Set the organization budget; the run can continue. |
| an `endReason` | The run is over. |

Errors never echo content or identifiers from other organizations. Programming errors (for example a broken store) are thrown, not returned, and reported to telemetry as `internal_error`.

### Order of checks

Each command checks, in this order, and stops at the first failure: **context** (`invalid_input`) → **input**, including the document and block registry (`invalid_input`) → **human or delegation requirement** (`access_denied`) → **policy** (`access_denied`) → **lookup and state** (`not_found`, `conflict`, `stale`). So a delegated context with malformed input gets `invalid_input`, not `access_denied`.

Commands that act on stored content load it before asking the policy, because the language and the content come from it:

- `acceptProposal`: context → input → human → **proposal lookup** (`not_found`) → **validation of its result** against the current registry (`invalid_input`) → policy → state (`stale`, `conflict`).
- `restoreRevision`: context → input → human → **revision lookup** in that post and language (`not_found`) → **validation of its content** against the current registry (`invalid_input`) → policy → state (`conflict`).
- `getProposal`, `rejectProposal`, `getTranslationJob`, `completeTranslation` and `regenerateTranslation` also look up the proposal or operation before the policy.
- `getRun`, `cancelRun`, `decideApproval`, `purgeRun` and the worker commands look up the run before the policy; `cancelAgentSchedule` and `resumeAgentSchedule` look up the schedule. `callRunTool` validates the tool arguments only after authorization, state and lease, so a refused caller cannot spend the tool calls of a run.

Community commands read the settings of the organization after the human or delegation requirement and before the policy, then check the limits that it lowered. `createComment` is the exception: a comment over a lowered limit is refused only after the policy and the lookup of its `requestId`, so a retry of an accepted request keeps working. `withdrawComment`, `reportComment`, `moderateComment`, `redactComment` and `getCommentHistory` look up the comment before the policy.

### What an answer reveals

Identifiers are random UUIDs and are not secret inside one organization; slugs are guessable and are. Per command:

| Read | Unknown ID, allowed actor | Unknown ID, actor refused for that language | Delegated context |
| --- | --- | --- | --- |
| `getVariant`, `getPublished` by `postId`, `compareRevisions`, `getMediaUsage` | `not_found` | `access_denied` (the policy is asked before the lookup) | `access_denied` |
| `getPublished` by slug | `not_found` | `not_found` (refusals look like unknown slugs) | `access_denied` |
| `getProposal`, `listVariants` | `not_found` | `not_found` (resolved first); an existing proposal is `access_denied`, refused languages are left out of the list | `access_denied` |
| `listComments`, `createComment`, `setCommentThread`, `getContributor` by ID | `not_found` | `access_denied` | `access_denied` |
| `getContributor` by slug | `not_found`, also when no publication is readable | `access_denied` | `access_denied` |
| `reportComment`, `moderateComment`, `redactComment`, `getCommentHistory` | `not_found` | `not_found` (resolved first); an existing comment is `access_denied`, whatever its state | `access_denied` |
| `withdrawComment` | `not_found` | same; anyone but the author gets one `access_denied`, removed or not | `access_denied` |
| `restoreRevision`, `acceptProposal` (writes) | `not_found` | `not_found` (resolved first); an existing one is `access_denied`, or `invalid_input` if its content no longer passes the registry (details only for an actor the policy allows; `unavailable` if the policy cannot decide) | `access_denied` (human required) |

`listVariants`, `listPublished`, `getMediaUsage`, the public `listContributors` and the `alternates` of `getPublished` leave out what the policy refuses instead of failing. `listModerationQueue` never leaves anything out: it refuses the whole page.

Cursors are readable, not secret. They may hold the ID of an item that was left out, never content or personal data, and a forged one only moves inside what the caller may read.

## Access policy

```ts
const policy: PolicyPort = {
  authorize: ({ organizationId, principal, action, language, postId, policyVersion }) =>
    myAuthority.allows(organizationId, principal, action, language, postId),
}
```

`principal` is `{ type: "actor", id, kind }`, `{ type: "executor", id }` or `{ type: "delegation", id, delegatorId, executorId }`. Actions: `post.create`, `revision.read`, `revision.edit`, `revision.submit`, `revision.approve`, `publication.publish`, `publication.read`, `source.read`, `translation.request`, `translation.complete`, `proposal.read`, `proposal.decide`, `media.register`, `media.read`, `taxonomy.read`, `taxonomy.manage`, `publication.schedule` and `publication.unpublish`, plus the automation actions `agent.read`, `agent.manage`, `agent.run`, `agent.schedule`, `run.read`, `run.cancel`, `run.approve`, `run.execute`, `run.purge`, `revision.propose`, `budget.read` and `budget.manage`, and the community actions `contributor.read`, `contributor.manage`, `comment.create`, `comment.publish`, `comment.read`, `comment.read.own`, `comment.withdraw`, `comment.report` and `comment.moderate`. Requests about runs also carry `agentId`, `agentVersionId` and `runId`, so you can limit a delegation to one agent. Each command asks for every action it needs, per language — for example `acceptProposal` needs `proposal.decide` and `revision.edit` on the target and `source.read` on the source; `restoreRevision` needs `revision.edit`; `compareRevisions` and `listVariants` need `revision.read`.

A usual start for the community: readers get `publication.read`, `comment.read`, `comment.create`, `comment.report`, `comment.withdraw` and `comment.read.own`; moderators get `comment.moderate`; trusted people get `comment.publish`; editors get `contributor.read`, and administrators `contributor.manage`.

Media belongs to the organization, not to a language: `media.register` and `media.read` are asked with the sentinel `language: "*"`, which is never an enabled language. A policy that compares the language with a list denies it unless you add `*`.

Throwing returns `unavailable` without effect. `postId` is set whenever the post is known; for `getPublished` by slug, Scriptum resolves the slug first and asks about that post, then checks that the slug still points to it.

**Permissive policies:** a policy that allows everything by default (like `() => true`) grants every new action of each release, such as `media.register` in 0.3.0 or `run.approve` in 0.5.0. List the actions you allow explicitly, as the [quickstart](quickstart.md) does, and review new ones in the [release notes](releases.md).

## Revocation

Scriptum reads the organization's policy version, asks your policy, then performs the write in a transaction that holds that version with a shared lock and compares it. To revoke:

1. Change the grant in your authority and commit it.
2. Call `await scriptum.advancePolicyVersion(organizationId)`.

From the moment step 2 commits, no write authorized under an older version can commit: in-flight writes either finished before (the advance waits for them) or are re-authorized and denied. Queued commands are re-checked when they run. The one thing a worker may still write is the [outcome of work it had already started](agents.md#results-after-a-revocation), which authorizes nothing new. Your `authorize` must reflect at least the state committed before `policyVersion` was read.

Reads that filter instead of failing (`listVariants`, `listPublished`, `getMediaUsage`, `alternates`) ask the policy per item with the current version but do not hold it locked: a revocation that commits while such a read runs applies from the next read. No write is ever authorized this way.

## Telemetry

`telemetry.record(event)` uses `command`, `outcome` (`ok`, an error code, or `internal_error` for an unexpected programming error), `durationMs`, `policyAttempts`, `packageVersion` and, for completions and `settleStep`, the `usage`. Worker commands of a run add `agent: { provider, modelId }` with the frozen model, except a refused `callRunTool`, which reports only the base fields. Events never carry titles, slugs, blocks, media keys, prompts, organization, post, schedule or actor IDs, language, error messages or cursors. Forward them to OpenTelemetry or your metrics backend.

Commands emit one event; repeating an invalid `callRunTool` emits none. `runDueAgentSchedules`, `reapRuns`, `runDataRetention` and `recoverRetention` emit one event per call; the first three add one event per examined item, such as `runDueAgentSchedules.item`. The outcome of an item is `ok`, `unavailable` or `internal_error`; a failed occurrence of a schedule reports its error code, `access_denied` when the owner lost access. The [executor](executor.md) adds no event of its own: a step is its `settleStep`. `runDuePublications` also emits one invocation event `command: "runDuePublications"` and one event `command: "runDuePublications.item"` per examined item, with no `usage`. Invocation `policyAttempts` is 0; item `policyAttempts` counts the policy decisions for that item (1–3, or 0 before asking). Item `outcome` is `ok` for executed or skipped items, `access_denied`/`conflict` for the terminal failed outcome, `unavailable` for transient failure and `internal_error` for an unexpected defect; the unexpected defect remains counted in the legacy report's `unavailable` while telemetry separates it from transient failures. Invocation outcomes are `ok` (batch finished, even with failed items), `invalid_input` (no listing), `unavailable` (transient listing error returned as retryable `unavailable`) or `internal_error` (unexpected listing error recorded before being rethrown). Relative to the legacy report, `executed`/`skipped` map to item `ok`, `failed` to `access_denied` + `conflict`, and `unavailable` to item `unavailable` + `internal_error`; the invocation event is separate. Item events carry the additive `due?: { result, failureCode? }` (no `agent`), while invocation and editorial events carry neither; the detailed runner emits `runDuePublicationsDetailed` invocation events and the same `runDuePublications.item` events with `due`.

Keep `record` fast and non-blocking. If it throws, or returns a promise that rejects, Scriptum ignores the failure per event and never changes the result or later events. Refused slug lookups are counted as `not_found` (since 0.2.1).

## Limits

| Field | Default |
| --- | --- |
| `title` | 300 characters |
| `slug` | 200 characters, `a-z`, `0-9` and single hyphens |
| `excerpt` | 1,000 characters |
| `metadataBytes` | 16 KiB of JSON |
| `documentBytes` | 512 KiB of JSON (also applies to translation results) |
| `optionsBytes` | 4 KiB of JSON |
| `documentNodes` | 5,000 nodes, text included; also the most top-level blocks per revision `compareRevisions` compares (`invalid_input` beyond, path `fromRevisionId` or `toRevisionId`) |
| `documentDepth` | 16 levels |
| `codeBytes` | 64 KiB per code block or diagram source |
| `scheduleDays` | 365 days |
| `termCategories`, `termTags`, `termDepth` | 8, 32, 3 (absolute depth ceiling) |
| `tableRows`, `tableColumns` | 200 rows, 20 cells per row |
| `alt` | 1,000 characters |
| `seoTitle`, `seoDescription`, `canonicalPath` | 300, 1,000 and 2,000 characters |
| `mediaPerRevision` | 200 keys |
| `pageSize` | 100 items per `listPublished` or `listEvents` page |

Execution limits per request are described in the [agent guide](agents.md#limits-and-usage-of-operations). `settleStep` accepts real usage above `maxTokensPerStep` up to 1,000,000,000 tokens per input or output; `reserveStep` and the configuration still reject values above the configured ceiling.

Automation limits are the ceiling and default of the instance. Values outside the range throw at start-up.

| Field | Default | Range | Set by |
| --- | --- | --- | --- |
| `maxSteps` | 20 | 1–100 | instance, version, run |
| `maxOutputTokens` | 8,000 | 256–`maxTokensPerStep` | instance, version, run |
| `maxCostMicros` | 1,000,000 | 0–10^15 | instance, version, run |
| `maxToolCalls` | 50 | 1–1,000 | instance, version, run |
| `maxAttempts` | 5 | 1–20 | instance, version, run |
| `timeoutMs` | 600,000 | from 1,000 | instance, version, run |
| `maxRunAgeMs` | 1,209,600,000 | at least `timeoutMs` and `approvalMs` | instance, version, run |
| `approvalMs` | 604,800,000 | 60,000–31,536,000,000 | instance, version, run |
| `allowedSeconds` | 60 | 1–600 | instance, version, run |
| `leaseMs` | 60,000 | 10,000–600,000 | instance, version, run |
| `retentionDays` | 30 | 1–3,650 | instance |
| `maxTokensPerStep` | 1,000,000 | 256–1,000,000,000 | instance |
| `maxPriceMicrosPerMillion` | 1,000,000,000 | 0–4,000,000,000 | instance |
| `scheduleMinIntervalMinutes` | 15 | 15–10,080 | instance |

Community limits also belong to the instance; an [organization may lower them](community.md#settings). Versions, runs and schedules do not take them. Values outside the range throw at start-up.

| Field | Default | Range |
| --- | --- | --- |
| `contributorName` | 200 characters | 1–1,000 |
| `contributorBio` | 2,000 characters | 1–20,000 |
| `creditsPerRevision` | 16 | 1–1,000 |
| `commentBody` | 5,000 characters | 1–50,000 |
| `displayName` | 100 characters | 1–1,000 |
| `moderationNote` | 1,000 characters | 1–10,000 |
| `commentsPerAuthorPending` | 20 | 1–1,000 |
| `eraseBatch` | 100 rows | 1–500 |

Instructions are limited to 64 KiB, a version to 16 skills and 32 tools, and external tool arguments and the task to 16 KiB of JSON. Proposals made by a run follow the editorial limits above.

## Events

Each write appends events in the same transaction: `revision.saved` (with `restoredFromRevisionId` when restoring), `revision.transitioned`, `publication.published` (`revisionId`, `previousRevisionId`, `language`, `slug`, `previousSlug`), `translation.requested`, `proposal.created` (exactly one per proposal), `proposal.accepted`, `proposal.rejected`, `proposal.staled` and `media.registered` (`key`). Also watch `publication.unpublished`, `schedule.created`, `schedule.cancelled`, `schedule.executed`, `schedule.failed`, `term.localized`, `term.moved` and `term.archived`.

Automation adds `skill.created`, `skill.version_created`, `agent.created`, `agent.version_created`, `agent.version_activated`, `agent.archived`, `budget.updated`, `run.queued`, `run.started` (`attempt`), `run.awaiting_approval`, `approval.requested` (`tool`, `effect`), `approval.decided`, `approval.expired`, `run.purged` and exactly one end per run: `run.succeeded`, `run.failed` (`endReason`), `run.cancelled` or `budget.exhausted`. Schedules add `agent_schedule.created`, `agent_schedule.triggered` (`runId`), `agent_schedule.failed` (`code`: a reason, an error code or `revoked`), `agent_schedule.suspended`, `agent_schedule.resumed` and `agent_schedule.cancelled`, all with `scheduleId`. `proposal.*` events carry `kind` and `runId` (`null` outside runs); older events are read with `kind: "translation"`. No event names a person or a worker.

The community adds `contributor.created`, `contributor.updated`, `contributor.localized`, `contributor.archived`, `contributor.erased`, `contributor.media_removed` (`key`), `contributor.credits_changed`, `contributor.credits_removed`, `comment.created` (`state`), `comment.moderated` (`decision`, `from`, `to`, `reason?`), `comment.removed` (`removal`) and `comment.thread_changed` (`status`); see [events and caches](community.md#events-and-caches). An approval by the policy emits `comment.created` and `comment.moderated`. Repeating a request, or setting a discussion to the state it already has, emits nothing.

Payloads hold identifiers, languages, public slugs, media keys and states only.

Read them with `listEvents({ organizationId, after, limit })`, passing back the `cursor` of the previous page (`null` the first time). Each committed event is delivered exactly once, in delivery order, even when transactions commit out of order. See [publishing](publishing.md#events-for-caches-and-sitemaps) for cache invalidation, cursor storage and restores.

**Do not read `scriptum_events` by `sequence`.** The sequence is assigned on insert, not on commit, so a reader that stores the last sequence can skip an event forever. In 0.2.x, which has no cursor, the interim mitigation was to re-read a margin before the last sequence and deduplicate; it does not protect against transactions open longer than the margin. Use `listEvents` from 0.3.0.

## Authoring MCP tools

`createAuthoringTools(scriptum, { languages, limits? })` returns one definition per editorial command — `name`, `title`, `description`, `inputSchema` (JSON Schema of the same input), `annotations` and `call(context, args)` — to mount on your own MCP server. Add `agents: true` for the automation commands and also `schedules: true` for the agent schedules, and `community: true` for contributors, comments and moderation; without them they are never exposed. Scriptum ships no MCP SDK and no transport: authenticate the session in your host, build the trusted `Context`, and never take it from tool arguments. Host calls (`runDuePublications`, `runDueAgentSchedules`, `reapRuns`, `runDataRetention`, `recoverRetention`, `listEvents`, `advancePolicyVersion`, `eraseCommenter`, `isMediaReferenced`, `migrate`) are not tools. Pass the same `languages` and `limits` as to `createScriptum` so schemas match server validation.

```ts
const tools = createAuthoringTools(scriptum, { languages: ["en", "pt-BR"] })
server.registerTools(tools.map(tool => ({ ...tool, handler: (args, session) => tool.call(contextFrom(session), args) })))
```

With `agents: true` the service must come from `createScriptum`; a double or a copy throws `AgentsCapabilityError` (`agents_capability_missing`). It adds `create_skill`, `create_skill_version`, `create_agent`, `create_agent_version`, `activate_agent_version`, `archive_agent`, `get_agent`, `list_agents`, `get_agent_version`, `list_skills`, `get_skill_version`, `set_budget`, `get_budget`, `start_run`, `get_run`, `list_runs`, `cancel_run`, `decide_approval`, `purge_run` and, for delegated workers, `claim_run`, `renew_lease`, `reserve_step`, `settle_step`, `call_run_tool`, `record_tool_result`, `finish_run` and `register_memory_write`. With `schedules: true` it also adds `create_agent_schedule`, `cancel_agent_schedule`, `resume_agent_schedule` and `list_agent_schedules`; a store without schedules throws `agent_scheduler_capability_missing`. With `community: true` it adds `create_contributor`, `update_contributor`, `localize_contributor`, `archive_contributor`, `erase_contributor`, `list_contributors`, `get_contributor`, `set_comment_thread`, `create_comment`, `withdraw_comment`, `list_comments`, `list_my_comments`, `report_comment`, `moderate_comment`, `redact_comment`, `list_moderation_queue` and `get_comment_history`; without the capability it throws `CommunityStoreRequiredError`. The options combine, and each has its exported type: `AgentAuthoringToolsOptions`, `AgentSchedulerAuthoringToolsOptions`, `CommunityAuthoringToolsOptions`, `CommunityAgentAuthoringToolsOptions` and `CommunityScheduledAuthoringToolsOptions`.

Ask a person to confirm the tools with `destructiveHint`: `unpublish`, `archive_agent`, `set_budget`, `cancel_run`, `purge_run`, `cancel_agent_schedule`, `erase_contributor`, `withdraw_comment` and `redact_comment`.

Every definition carries `authoring: true`. Keep it when you wrap a tool, and never offer these tools to the model [inside a run](agents.md#tools-and-approval).

## Custom stores

A store of your own needs only the primitives of the features you use. The optional ones are marked: `AGENTS_STORE` for agents and `COMMUNITY_STORE` for the community. The mark is `{ version: 1, primitives }`, and `primitives` must hold exactly the names that `CommunityStoreTransaction` adds. With any other version or list, the store counts as one without the community. `lockCommenter`, `lockContributors` and `lockPending` must be transaction locks, and `insertEvents` must number its events without gaps. `eraseCommenterContributors` answers only how many rows it changed.

`markRunToolCallAllowed(organizationId, runId, toolCallId, attempt)` is optional (since 0.8.0). `callRunTool` calls it in the transaction that answers `allowed`. To offer it, name it in the `primitives` of `AGENTS_STORE`, store the number with the call, and return it as `allowedAttempt` from `getRunToolCall` and `listRunToolCalls`; answer `false` only if the call does not exist, which refuses the release with `unavailable`. A store without it, or a wrapper that copies the mark but not the method, keeps working as in 0.7.0: calls are allowed, and a result that arrives after a [revocation ended the run](agents.md#results-after-a-revocation) is refused. That holds for each instance: one over such a store also refuses a call that another instance allowed and proved, even if its rows carry `allowedAttempt`, so give every instance the same store before you rely on late results.

## Taxonomy

`createTerm(ctx, { kind, parentId?, language, name, slug, description? })` returns a stable `termId`. Pass the trusted context first, as for all editor commands. `localizeTerm` takes `termId` and the localized fields. Slugs are unique per organization, kind and language. Both require a human with `taxonomy.manage` in that language. Creating a category with `parentId` also requires `taxonomy.manage` in `*`, because placing a term in the tree affects every language. The parent must be an active category. Tags are flat. Creation emits `term.localized` with `termId`, `kind`, `language`, `slug`, `previousSlug: null` and `parentId` (`null` at the root); later localizations omit `parentId`.

`moveTerm(ctx, { termId, parentId })` moves a category and its subtree (`null` means root). Only a human with `taxonomy.manage` in `*` can move it. Cycles, archived parents and trees deeper than three levels are rejected; `termDepth` can lower that ceiling. Success emits `term.moved` with `termId` and `parentId`. `archiveTerm(ctx, { termId })` requires the same grant and prevents new assignments and new children without rewriting history; existing children keep their parent. Watch `term.localized`, `term.moved` and `term.archived` to refresh navigation.

Assign ordered IDs in `terms: { categories, tags }` on each revision (defaults: empty arrays, up to 8 categories and 32 tags). `getPublished` includes the IDs and the localized `taxonomy`. `listPublished` intersects exact `category` and `tag` IDs; keep the same filters when paging. Older cursors work only without filters. `listTerms(ctx, { language, kind?, scope? })` defaults to `editorial` (`taxonomy.read`); `public` requires `publication.read` for the language and returns only localized terms used by readable publications.

Authoring tools: `create_term`, `localize_term`, `move_term`, `archive_term`, `list_terms`. Mount them with the same trusted context as the UI.
