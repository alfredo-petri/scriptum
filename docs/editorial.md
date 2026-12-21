# Editorial workflow

How posts, language variants, revisions and publications behave in v0.2.0. Commands are listed in the [reference](reference.md#commands); the [quickstart](quickstart.md) runs the whole flow.

## Storage and identity

The host authenticates and passes a trusted `Context` with the organization, the actor (`human` or `agent`) and, for delegated work, a delegation ID. Never build the context from request payloads. Every record, unique key, read and event is scoped to the organization: two organizations can use the same slug, and an ID from another organization behaves exactly like an unknown ID (`not_found`).

Configure the enabled languages (BCP 47 tags such as `en` or `pt-BR`) and a block schema. Scriptum stores PostgreSQL rows through the [PostgreSQL adapter](operations.md); media are referenced inside blocks by keys that your host resolves.

## Documents

A `Post` has a stable ID shared by all languages. Each language has one editing line: a current revision and, optionally, a published revision. A revision holds `title`, `slug`, `excerpt`, `metadata` (JSON object) and `document` (JSON blocks). Revision content is immutable; saving creates a new draft whose parent is the revision you edited. Approval is never inherited by a new draft.

Blocks are validated by the schema you pass as `blocks`, any [Standard Schema](https://standardschema.dev) validator such as Zod 4. Register only the block types you render; anything else, including executable content, is rejected with `invalid_input` and no effect. Size limits are listed in the [reference](reference.md#limits).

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

Each command asks your [access policy](reference.md#access-policy) about specific actions per language, so a contributor can edit drafts without being allowed to publish. Accepting, rejecting, approving and publishing require a human actor without delegation; the same person may hold several roles if the policy allows each action. Revoking access takes effect for every later write, including commands already queued — see [revocation](reference.md#revocation).

## Not in this release

The editor UI, HTTP server, authoring MCP server, scheduling, restoration, deletion, media storage, taxonomy, comments and search are planned. Build them in your host on top of these commands; they will share the same operations when shipped.
