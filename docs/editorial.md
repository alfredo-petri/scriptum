# Editorial workflow

How posts, language variants, revisions and publications behave in v0.7.0. Document bodies, media and SEO are described in [content](content.md); public reads and events in [publishing](publishing.md). Commands are listed in the [reference](reference.md#commands); the [quickstart](quickstart.md) runs the whole flow.

## Storage and identity

The host authenticates and passes a trusted `Context` with the organization, the actor (`human` or `agent`) and, for delegated work, a delegation ID. Never build the context from request payloads. Every record, unique key, read and event is scoped to the organization: two organizations can use the same slug, and an ID from another organization behaves exactly like an unknown ID (`not_found`).

Configure the enabled languages (BCP 47 tags such as `en` or `pt-BR`) and a [block registry](content.md#block-registry). Scriptum stores PostgreSQL rows through the [PostgreSQL adapter](operations.md); media are referenced by keys that your host resolves ([media](content.md#media)).

## Documents

A `Post` has a stable ID shared by all languages. Each language has one editing line: a current revision and, optionally, a published revision. A revision holds `title`, `slug`, `excerpt`, `metadata` (JSON object) and `document` (JSON blocks). Revision content is immutable; saving creates a new draft whose parent is the revision you edited. Approval is never inherited by a new draft.

Documents are Tiptap JSON validated by the [block registry](content.md#block-registry) you pass as `content`. Register only the block types you render; anything else, including executable content, is rejected with `invalid_input` and no effect. The 0.2 `blocks` option (any [Standard Schema](https://standardschema.dev) validator) still works for host-format documents and is deprecated. Size limits are listed in the [reference](reference.md#limits).

## Publication

Each revision moves `draft → review → approved → published`, one explicit command per step, always naming the exact revision and the current revision in that language:

1. `saveDraft` with `expectedRevisionId` (the revision you read) or `null` to start a new language. If another edit landed first you get `conflict`: reload, compare and resubmit.
2. `submitForReview`, then `approve`. Out-of-order transitions return `conflict`.
3. `publish` with the approved revision and `expectedPublishedRevisionId` (the publication you saw, or `null`). Publishing swaps the pointer atomically and appends to the publication history. A slug already published by another post in the same organization and language returns `conflict`; slugs in drafts are not reserved.

`getPublished` reads by post or by slug and returns only the published revision of that language. There is no fallback to drafts or to another language, so navigation and SEO should list only languages that return a publication.

## Translations

`requestTranslation` translates the **current** revision of the source language, including an authorized draft, into another language. It names the source revision and the current target revision (or `null`). The worker completes the operation with a proposal; a human then accepts or rejects it. See the [agent workflow](agents.md) for retries and regeneration.

- **Pending proposals go stale.** Any new revision in the source or target language marks pending proposals of that post and language `stale`, in the same transaction as the edit. A result reported after the source moved is stored as `stale` immediately. Stale proposals cannot be accepted (`stale`); request a new translation.
- **Accepting creates a draft.** `acceptProposal` creates one draft in the target language, linked to the proposal and to the source revision. It never publishes: review, approve and publish it like any other draft.
- **Outdated translations.** After acceptance, if the source gets a new revision, `getVariant` on the target reports `translation.outdated: true` with both source revision IDs. This is a signal only: editing, approving and publishing the translation stay allowed, and nothing is published automatically.

Example: publish an English article, request `pt-BR`, accept the proposal, then edit the English text. The Portuguese draft is flagged outdated; your UI can offer “request a new translation” while the published Portuguese page keeps serving its last publication.

## Permissions and decisions

Each command asks your [access policy](reference.md#access-policy) about specific actions per language, so someone can edit drafts without being allowed to publish. Accepting, rejecting, approving and publishing require a human actor without delegation; the same person may hold several roles if the policy allows each action. Revoking access takes effect for every later write, including commands already queued — see [revocation](reference.md#revocation).

## Compare and restore

- `listVariants(context, { postId })` lists the languages you may read, each with its current revision, state, publication and translation origin with the `outdated` signal.
- `compareRevisions(context, { postId, language, fromRevisionId, toRevisionId })` compares two revisions of the same post and language: `fields` lists changed `title`, `slug`, `excerpt`, `metadata`, `seo`, `terms` and `credits` in that order; `blocks` aligns top-level blocks (`unchanged`, `removed`, `added`, with the block content for changes). The result is deterministic; memory grows linearly with the number of blocks, and revisions with more than `documentNodes` (5,000) top-level blocks — possible only in 0.2 host-format documents — are refused with `invalid_input`.
- `restoreRevision(context, { postId, language, revisionId, expectedRevisionId })` creates a new draft with the content of an older revision, whose parent is the current one, and records `restoredFromRevisionId`. Approval is not inherited, the content is validated against today's registry (a 0.2 document may need editing first), pending proposals of that language go stale, and a translation keeps the origin of the revision you restored. Racing another edit on the same base, only one wins.

Nothing is deleted: history, publications, proposals and events are kept.

## Not in this release

The editor UI and an HTTP server stay in your host; authoring MCP tool definitions ship in `@alfredo-petri/scriptum/mcp` ([reference](reference.md#authoring-mcp-tools)).

## Acknowledge a source change

When a human reviewer decides the existing translation still matches the changed original, call `acknowledgeSource(ctx, { postId, language, expectedRevisionId, sourceRevisionId })` with the translation revision and the current source revision from `listVariants`. This requires `revision.edit` on the translation. A stale pair or a translation that is already current returns `conflict`. The new draft keeps the content and points to the reviewed source. `outdated` clears for that draft; the live translation stays unchanged until review, approval and publication. A later source edit raises the signal again.

Restoring, acknowledging and accepting validate assignments against active terms, [credits](community.md#credits) against active contributors, and current limits. Invalid stored documents return no detailed validation issues to a caller without the required grants.
