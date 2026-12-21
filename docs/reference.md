# API reference

Public contract of `@alfredo-petri/scriptum` v0.2.1. Everything not listed here is internal.

## Imports

```ts
import { createScriptum } from "@alfredo-petri/scriptum"            // core, ports and types
import { createPostgresStore, migrate } from "@alfredo-petri/scriptum/postgres"
```

`createScriptum(options)` takes:

| Option | Required | Purpose |
| --- | --- | --- |
| `store` | yes | `createPostgresStore({ pool })` with a `pg.Pool` you own and close. |
| `policy` | yes | Your [access policy](#access-policy). |
| `blocks` | yes | Standard Schema validator for `document`. |
| `languages` | yes | Enabled BCP 47 tags; others are `invalid_input`. |
| `telemetry` | no | [Telemetry port](#telemetry). |
| `limits` | no | Overrides for [limits](#limits). |
| `checkpoint` | no | Test-only hook for fault injection; do not set in production. |

## Commands

Every command takes `(context, input)` and resolves to a `Result`. Inputs are validated on the server; unknown properties are rejected.

| Command | Input | Success value |
| --- | --- | --- |
| `createPost` | `language`, `title`, `slug`, `excerpt`, `metadata`, `document` | `{ postId, revisionId }` |
| `saveDraft` | `postId`, `language`, `expectedRevisionId` or `null`, content fields | `{ revisionId }` |
| `submitForReview`, `approve` | `postId`, `language`, `revisionId` | `{ revisionId, state }` |
| `publish` | `postId`, `language`, `revisionId`, `expectedPublishedRevisionId` or `null` | `{ revisionId }` |
| `requestTranslation` | `postId`, `sourceLanguage`, `sourceRevisionId`, `targetLanguage`, `targetBaseRevisionId` or `null`, `agent`, `options?`, `limits?` | `{ operationId, status, created, proposal }` |
| `regenerateTranslation` | `previousOperationId`, `intentId`, `sourceRevisionId`, `targetBaseRevisionId` or `null` | same as above |
| `getTranslationJob` | `operationId` | frozen source content, target, agent, options and limits |
| `completeTranslation` | `operationId`, `result` (content fields), `usage` | `{ proposalId, state, created }` |
| `acceptProposal` | `proposalId` | `{ revisionId }` of the new draft |
| `rejectProposal` | `proposalId` | `{ proposalId }` |
| `getProposal` | `proposalId` | proposal, bases, result, usage and decision |
| `getVariant` | `postId`, `language` | current revision, state, content, `publishedRevisionId`, `translation` |
| `getPublished` | `postId` or `slug`, plus `language` | published content, `revisionId`, `publishedAt` |

`scriptum.advancePolicyVersion(organizationId)` is not a command; see [revocation](#revocation).

## Results and errors

`{ ok: true, value }` or `{ ok: false, error: { code, message, retryable, issues? } }`. Map codes to your transport yourself:

| Code | Meaning | What to do |
| --- | --- | --- |
| `invalid_input` | Validation, block schema, limits or frozen usage limits failed (`issues` lists paths). | Fix the input. |
| `access_denied` | The policy refused, or the action needs a human or a delegated executor. | Do not retry as is. |
| `not_found` | Unknown in this organization (including IDs of other organizations). | — |
| `conflict` | Base revision, state, publication or slug changed. | Reload, compare, resubmit. |
| `key_conflict` | Same operation key with a different payload. | Regenerate explicitly or fix the request. |
| `stale` | The proposal's source or target moved. | Request a new translation. |
| `unavailable` | Transient persistence failure, unreachable policy or policy churn (`retryable: true`). | Retry the same intent. |

Errors never echo content or identifiers from other organizations. Programming errors (for example a broken store) are thrown, not returned.

Inside one organization, identifiers are not secret: an existing post, proposal or operation that the actor may not use returns `access_denied`, and an unknown one returns `not_found`. Slugs are guessable, so `getPublished` by slug returns `not_found` when the policy refuses the post behind it.

## Access policy

```ts
const policy: PolicyPort = {
  authorize: ({ organizationId, principal, action, language, postId, policyVersion }) =>
    myAuthority.allows(organizationId, principal, action, language, postId),
}
```

`principal` is `{ type: "actor", id, kind }`, `{ type: "executor", id }` or `{ type: "delegation", id, delegatorId, executorId }`. Actions: `post.create`, `revision.read`, `revision.edit`, `revision.submit`, `revision.approve`, `publication.publish`, `publication.read`, `source.read`, `translation.request`, `translation.complete`, `proposal.read`, `proposal.decide`. Each command asks for every action it needs, per language — for example `acceptProposal` needs `proposal.decide` and `revision.edit` on the target and `source.read` on the source. Throwing returns `unavailable` without effect. `postId` is set whenever the post is known; for `getPublished` by slug, Scriptum resolves the slug first and asks about that post, then checks that the slug still points to it.

## Revocation

Scriptum reads the organization's policy version, asks your policy, then performs the write in a transaction that holds that version with a shared lock and compares it. To revoke:

1. Change the grant in your authority and commit it.
2. Call `await scriptum.advancePolicyVersion(organizationId)`.

From the moment step 2 commits, no write authorized under an older version can commit: in-flight writes either finished before (the advance waits for them) or are re-authorized and denied. Queued commands are re-checked when they run. Your `authorize` must reflect at least the state committed before `policyVersion` was read.

## Telemetry

`telemetry.record(event)` is called once per command with `command`, `outcome` (`ok` or an error code), `durationMs`, `policyAttempts`, `packageVersion` and, for completions, the reported `usage`. Events never carry titles, slugs, blocks, prompts, organization or actor IDs. Forward them to OpenTelemetry or your metrics backend. Keep `record` fast and non-blocking; if it throws, Scriptum ignores the error and returns the command result unchanged (since 0.2.1).

## Limits

| Field | Default |
| --- | --- |
| `title` | 300 characters |
| `slug` | 200 characters, `a-z`, `0-9` and single hyphens |
| `excerpt` | 1,000 characters |
| `metadataBytes` | 16 KiB of JSON |
| `documentBytes` | 512 KiB of JSON (also applies to translation results) |
| `optionsBytes` | 4 KiB of JSON |

Execution limits per request are described in the [agent guide](agents.md#limits-and-usage).

## Events

Each write appends rows to `scriptum_events` in the same transaction: `revision.saved`, `revision.transitioned`, `publication.published`, `translation.requested`, `proposal.created` (exactly one per proposal), `proposal.accepted`, `proposal.rejected` and `proposal.staled`. Payloads hold identifiers and states only.

**Do not treat `sequence` as a safe cursor.** The sequence is assigned when a row is inserted, not when its transaction commits: a write that got a lower sequence can commit after a write with a higher one. A reader that stores “last sequence seen” and asks for anything greater can skip that event forever. Until a cursor API ships (planned for 0.3.0), read events like this:

1. Keep the highest sequence you processed, but re-read from a margin before it (for example the last 1,000 sequences or the last few minutes by `created_at`).
2. Deduplicate by `(organization_id, sequence)` and make your handlers idempotent.

This is only a mitigation: a transaction that stays open longer than your margin can still commit an event that no re-read reaches. Keep Scriptum calls short (they never wait for model providers) and size the margin above your longest write transaction.
