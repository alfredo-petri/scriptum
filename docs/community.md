# Contributors, credits and comments

Public profiles for the people behind your content, reader comments with moderation, and the erasure of personal data. New in v0.7.0, on the same database, policy and events as the editorial core.

Words used here: a **contributor** has a public profile and receives **credits** on revisions; the **author** of a revision is the technical actor that saved it, never shown to readers; a **commenter** is a person who writes comments.

## Turn it on

The PostgreSQL adapter brings the community with it, so the commands work after the [upgrade to 0.7.0](operations.md#upgrading-to-070). Your policy still refuses every new action until you allow it.

```ts
const scriptum = createScriptum({
  store, policy, content, languages: ["en", "pt-BR"],
  community: { credits: { enabled: true }, moderation: "policy" },
  limits: { commentBody: 2_000 },
})
```

- `community.enabled` (default `true` with a store that supports it) turns every command of this guide off when `false`. They then answer `unavailable` with `retryable: false`, except `eraseCommenter`, `eraseContributor` and `isMediaReferenced`, which always work.
- `community.credits.enabled` (default `false`) lets revisions carry credits. Turn it on only when **every** instance runs 0.7.0: older ones refuse `credits` as an unknown property. While it is off, a non-empty list is `invalid_input` (path `credits`), and `credits: []` is always accepted and means none.
- A store written for an older version keeps working without the community: these commands answer `unavailable`. Setting `enabled: true` or `credits.enabled: true` on it throws `CommunityStoreRequiredError` at start-up.

## Settings

Settings choose behavior; they **never grant access**. Only your policy does.

| Field | Values (default first) | Effect |
| --- | --- | --- |
| `threadDefault` | `open`, `closed` | State of a discussion that nobody opened or closed yet |
| `moderation` | `policy`, `pre` | `policy`: a comment is approved at once if the policy grants `comment.publish`, else it waits. `pre`: every comment waits |
| `replies` | `one`, `none` | One level of replies, or none. Existing replies stay readable |
| `rejectedParentReplies` | `hidden`, `visibleWithoutParent` | What happens to approved replies when their parent is rejected |
| `creditRoles` | `author`, `editor`, `translator`, `illustrator`, `photographer`, `reviewer` | Roles that a credit may name; use lowercase letters and hyphens |

The host sets them in `createScriptum({ community })`. To vary them per organization, pass a port. It is asked once per command:

```ts
communitySettings: {
  async get({ organizationId }) {
    return await loadSettings(organizationId) // null means: use the ones of the host
  },
}
```

An organization can only **restrict** the host: `moderation: "pre"`, `replies: "none"`, `rejectedParentReplies: "hidden"`, a subset of `creditRoles`, and lower `limits` for the eight community limits. It picks `threadDefault` freely. A field that it omits keeps the value of the host.

- If the port **rejects**, the command returns `unavailable` and you may retry.
- If it returns **invalid settings**, or tries to relax the host, the command throws `CommunitySettingsError` (`code: "community_settings_invalid"`, with `issues`). Nothing is written.
- `listMyComments`, `withdrawComment`, `eraseContributor` and writes without credits never read the port. `eraseCommenter` falls back to the batch size of the host.

New settings apply to the next command and rewrite nothing: an explicit discussion state wins over `threadDefault`.

## Contributors

Only a person with `contributor.manage` manages contributors; an agent never does. The action is asked with `language: "*"`, and with the language of the bio when there is one.

| Command | Notes |
| --- | --- |
| `createContributor(ctx, { name, slug, actorId?, avatarMediaKey?, language?, bio? })` | Send `language` and `bio` together. The slug and the actor are unique in the organization |
| `updateContributor(ctx, { contributorId, expectedVersion, name?, slug?, actorId?, avatarMediaKey? })` | Sends only what changes; `null` unlinks the actor or removes the avatar. Returns `removedMediaKey` |
| `localizeContributor(ctx, { contributorId, language, bio })` | Needs the action only in that language. An empty bio removes it |
| `archiveContributor(ctx, { contributorId })` | Refuses new credits and keeps the existing ones |
| `eraseContributor(ctx, { contributorId, confirm: true })` | Erases the profile for good. See [erasure](#erase-personal-data) |

The avatar is a [registered media key](content.md#media) whose type matches `avatarImageTypes` (default `["image/*"]`).

**Reading.** `listContributors` and `getContributor` take a `language` and return the bio in it, or `null`: there is no fallback. A person or an agent without a delegation may read.

- *Editorial* (`listContributors(ctx, { language })`, `getContributor(ctx, { contributorId, language })`) needs `contributor.read` and adds `state`, `version` and `actorId`.
- *Public* (`scope: "public"`, or `getContributor(ctx, { slug, language })`) needs `publication.read` in the language and shows only contributors credited in a publication that the reader may read.

**Stop only at `cursor: null`.** A public page may be short, or empty, before the end. Each call examines at most 10 publications per contributor; when the policy refuses them all, the next cursor goes on inside the same contributor. A profile by slug asks about at most 100 publications and then answers `not_found`; the listing still reaches it.

## Credits

A revision may carry `credits: [{ contributorId, role }]`, in display order, up to `creditsPerRevision` (16). They are ordinary content: whoever may edit the revision may set them.

- They are fixed with the revision, and a new draft starts without credits unless you send them again.
- The contributor must be active. Otherwise the write is `invalid_input` with a path such as `credits.0.contributorId`. Restoring a revision, acknowledging a source and accepting a proposal check again.
- `getPublished` returns `credits` with the current `name`, `slug` and `bio`. Erased contributors are left out. The field is absent while the community is off.
- `listPublished(ctx, { language, contributor })` lists what credits someone.
- `compareRevisions` reports `credits` last when the ordered lists differ.
- A translator reads `source.credits` in `getTranslationJob` and copies it into its result. It already leaves out what would be refused; if a credit expires meanwhile, read the job again. Runs get the same from `read_task_variant`, and `propose_revision` and `propose_translation` offer `credits` to the model only while credits are on. Nobody is credited automatically: not the agent, its owner or who accepted.

## Comments

A comment belongs to a post and a language and needs a current publication there.

```ts
const result = await scriptum.createComment(reader, {
  postId, language: "en", requestId: crypto.randomUUID(), parentId: null, body: "Great read", displayName: "Leo",
})
```

- **The commenter is `ctx.actor`**, always one person. Never share an actor between visitors: withdrawal, limits and erasure work per actor.
- **Text is plain.** Escape it when you render. `body`, `displayName` and `requestId` are normalized (NFC) and trimmed; only `body` accepts line breaks. Limits: 5,000, 100 and 200 characters.
- **`requestId` makes retries safe.** The same request with the same content returns the first comment with `created: false`, whatever was closed or restricted since. Other content, or another post, language or parent, is `key_conflict` and tells nothing about the first one.
- **State.** `approved` when the policy grants `comment.publish` and `moderation` is `policy`, otherwise `pending`. An author may have `commentsPerAuthorPending` (20) waiting; beyond that, `conflict`.
- **Rate limits and captcha** belong to your host.

`listComments(ctx, { postId, language })` needs `comment.read` and `publication.read` and returns visible comments in order of their first approval. An item has `commentId`, `parentId`, `displayName`, `body`, `createdAt`, `approvedAt`, `onRevisionId` and `mine`. A removed comment that still has visible replies appears as a marker: `{ commentId, parentId, createdAt, onRevisionId, mine, removed: true }`. No answer names the commenter.

| Command | Who and policy | Notes |
| --- | --- | --- |
| `setCommentThread(ctx, { postId, language, status, expectedStatus })` | person, `comment.moderate` | Opens or closes a discussion |
| `withdrawComment(ctx, { commentId, confirm: true })` | its author, `comment.withdraw` | Erases the content for good |
| `listMyComments(ctx, { postId?, language? })` | person, `comment.read.own` | Their comments in any state, except removed ones. Without a language, only those the policy allows |
| `reportComment(ctx, { commentId, reason })` | person, `comment.report` and `publication.read` | One report per person; repeating it returns the first |

Allow `comment.withdraw` and `comment.read.own` to every reader. Refuse them only for a legal hold or a ban; `eraseCommenter` still works then.

## Moderation

```ts
await scriptum.moderateComment(moderator, { commentId, expectedState: "pending", decision: "approve" })
await scriptum.moderateComment(moderator, { commentId, expectedState: "approved", decision: "reject", reason: "spam", note: "Third time" })
await scriptum.redactComment(moderator, { commentId, reason: "personal_data", confirm: true })
```

- A decision starts from the state you saw; if someone decided first, you get `conflict`. A rejected comment can be approved again and returns to its old place.
- `redactComment` erases the content of a comment for good and keeps the record of the decision.
- Reasons: `spam`, `abuse`, `off_topic`, `personal_data`, `legal`, `other`. Rejection and redaction need one. Notes are private to moderators and disappear when the comment is removed.
- `getCommentHistory` returns every decision and `reportsByReason`, never who reported.

**The queue.** `listModerationQueue(ctx, { language, postId?, state?, reported? })` lists `pending` comments by default, oldest first, each with `reportCount` and `reportReasons`. `reported: true` or `false` filters by reports.

- **With `postId`**, the policy is asked about that post. Someone who moderates only some posts must always send it.
- **Without it**, the policy is asked once for the whole language (a request without `postId`), and then once per post on the page. If it refuses one of them, the whole page is `access_denied`. A policy with exceptions per post must therefore refuse the wide request:

```ts
authorize: ({ action, principal, postId }) => action === "comment.moderate" && postId === undefined
  ? moderatesEverything(principal)
  : allows(principal, action, postId)
```

`reported: true` reads past unreported comments until it fills the page, so it costs more on a long queue where reports are rare.

## Erase personal data

### A commenter

`eraseCommenter({ organizationId, actorId, limit? })` is a host call without a context.

1. Stop the person: suspend their access, refuse them in your policy and call [`advancePolicyVersion`](reference.md#revocation).
2. Call it until `remaining` is `0`, and keep them blocked until then.

```ts
for (;;) {
  const batch = await scriptum.eraseCommenter({ organizationId, actorId })
  if (!batch.ok) throw new Error(batch.error.message) // retry when `retryable`
  if (batch.value.remaining === 0) break
}
```

Each call handles up to 100 rows (or a lower `eraseBatch`); omit `limit` unless you need smaller batches. It returns `{ comments, reports, remaining }`.

**What stays.** Comments and reports remain as anonymous rows, so replies keep their context and moderation keeps its history. Erased for good: text, display name, request ID and its hash, the link to the person, and the notes of decisions on their comments. A comment with visible replies shows only the removed marker.

The person is also unlinked from contributors (`actorId` and who created them). The public name, slug and bio stay: use `eraseContributor` to remove those. An editing form opened before is stale and gets `conflict`. No event says that a contributor was unlinked: in the log, it would sit next to the erased comments and tell who wrote them. Nothing public changes, so no cache needs it.

**Then clean PostgreSQL.** The planner statistics keep copies of names and texts until the tables are analyzed again, and old row versions stay until they are vacuumed. Once `remaining` is `0`, run:

```sql
VACUUM (ANALYZE) scriptum_comments, scriptum_comment_decisions, scriptum_comment_reports, scriptum_contributors;
```

**What it does not cover.** The opaque actor ID stays in the editorial audit trail (who saved, approved, published, scheduled or moderated). Use actor IDs without personal data and delete the person from your own mapping. Backups, replicas, the write-ahead log and your own logs are yours to expire.

**What direct access to the database can still show.** No command returns any of this, but someone with SQL access could infer it:

- Comments erased by one call share an instant, and their `comment.removed` events are next to each other. That shows that one person wrote them, not who.
- PostgreSQL stamps each row version with a transaction number (`xmin`), and `VACUUM` does not remove it. A contributor unlinked by the same erasure has a number close to the one of the comments, until somebody edits that contributor again. Comparing them can suggest a link to its public name. Restrict direct access to these tables.

If you authorize the person again, they start from nothing: an old `requestId` creates a new comment.

### A contributor

`eraseContributor` needs a person with `contributor.manage` and `confirm: true`. It erases name, slug, bios, avatar and links, and takes the contributor out of every page. The ID stays on old revisions, outside public reads, and the slug is free again. Then run `VACUUM (ANALYZE) scriptum_contributors, scriptum_contributor_bios`. PostgreSQL keeps the statistics of a table that became empty: if it was the only bio, they go away when a later bio is analyzed.

### The avatar file

Scriptum never deletes files. `updateContributor` and `eraseContributor` return the avatar they stopped using as `removedMediaKey`, and the event `contributor.media_removed` carries the same key, so nothing is lost if your process stops. Before you delete the file:

```ts
const check = await scriptum.isMediaReferenced({ organizationId, key })
if (check.ok && !check.value.referenced) await storage.delete(key)
```

**`false` covers only what Scriptum tracks:** revisions, publications, proposals, contributors, and inputs of runs, approvals and schedules that were not erased. Media named in the body or `metadata` of documents saved with the deprecated `blocks` option is not tracked: check those yourself. Prevent new uses of the key while you delete. To find leftover files, go through the `contributor.media_removed` events only; a registered file that nothing uses yet is not an orphan. `getMediaUsage` is filtered by the policy and proves nothing (`contributorsVisible: false` says that contributors were left out).

## Events and caches

| Event | Purge |
| --- | --- |
| `contributor.updated` | The profile and the contributor listings |
| `contributor.localized` (`language`) | The profile in that language |
| `contributor.credits_changed` (`postId`, `language`) | That page: it shows an old name, slug or bio |
| `contributor.credits_removed` (`postId`, `language`) | That page: it still shows an erased contributor |
| `contributor.erased` | The profile and the listings, in every language |
| `publication.*` | The page, and the profiles of the people it credits or credited |
| `comment.moderated`, `comment.removed` | The discussion of `postId` and `language` |

Also emitted: `contributor.created`, `contributor.archived`, `contributor.media_removed` (`key`), `comment.created` (`state`; `pending` ones feed your notifications) and `comment.thread_changed`. A report emits nothing: use the queue.

Events carry IDs, never a name, slug or text. Keep a private map from `contributorId` to its slug to purge profile pages. When a contributor is erased, its events may span several pages of `listEvents`, and **`contributor.erased` is always the last one**: remove the map entry only then. Credit events cover every language, including ones you disabled.

## Example

Save as `community.ts` and run `DATABASE_URL=postgres://… node community.ts` against an empty database.

```ts
import pg from "pg"
import { createScriptum, defineBlocks, type Context, type PolicyAction, type Result } from "@alfredo-petri/scriptum"
import { createPostgresStore, migrate } from "@alfredo-petri/scriptum/postgres"

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL })
await migrate(pool)

const reading: PolicyAction[] = ["publication.read", "comment.read", "comment.create", "comment.report", "comment.withdraw", "comment.read.own"]
const grants: Record<string, PolicyAction[]> = {
  ana: ["post.create", "revision.edit", "revision.submit", "revision.approve", "publication.publish", "publication.read", "contributor.manage", "comment.moderate"],
  leo: reading,
  bia: reading,
}
const scriptum = createScriptum({
  store: createPostgresStore({ pool }), languages: ["en"], community: { credits: { enabled: true } },
  content: defineBlocks({ nodes: { doc: { content: ["paragraph"] }, paragraph: { content: ["text"] } } }),
  policy: { authorize: ({ principal, action }) => principal.type === "actor" && (grants[principal.id]?.includes(action) ?? false) },
})
function ok<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`)
  return result.value
}
const as = (id: string): Context => ({ organizationId: "acme", actor: { id, kind: "human" } })
const [ana, leo, bia] = [as("ana"), as("leo"), as("bia")]

// 1. A public profile, credited on a published post.
const { contributorId } = ok(await scriptum.createContributor(ana, { name: "Ana Souza", slug: "ana-souza", language: "en", bio: "Writes about queues." }))
const { postId, revisionId } = ok(await scriptum.createPost(ana, {
  language: "en", title: "Queues", slug: "queues", excerpt: "", metadata: {},
  document: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Queues decouple work." }] }] },
  credits: [{ contributorId, role: "author" }],
}))
const ref = { postId, language: "en", revisionId }
ok(await scriptum.submitForReview(ana, ref))
ok(await scriptum.approve(ana, ref))
ok(await scriptum.publish(ana, { ...ref, expectedPublishedRevisionId: null }))
const page = ok(await scriptum.getPublished(leo, { slug: "queues", language: "en" }))
console.log("credits:", page.credits?.map(credit => `${credit.name} (${credit.role})`).join(", "))

// 2. A comment waits for a moderator; repeating the request returns the same one.
const request = { postId, language: "en", requestId: "leo-1", body: "Great read", displayName: "Leo" }
const first = ok(await scriptum.createComment(leo, request))
console.log("comment:", first.state, "again:", ok(await scriptum.createComment(leo, request)).created)
const queue = ok(await scriptum.listModerationQueue(ana, { language: "en" }))
for (const { commentId } of queue.items) ok(await scriptum.moderateComment(ana, { commentId, expectedState: "pending", decision: "approve" }))
const reply = ok(await scriptum.createComment(bia, { ...request, requestId: "bia-1", parentId: first.commentId, body: "Agreed", displayName: "Bia" }))
ok(await scriptum.moderateComment(ana, { commentId: reply.commentId, expectedState: "pending", decision: "approve" }))
const discussion = async () => ok(await scriptum.listComments(bia, { postId, language: "en" })).items
  .map(item => "removed" in item ? "(removed)" : `${item.displayName}: ${item.body}`).join(" | ")
console.log("discussion:", await discussion())

// 3. Leo asks to be erased: stop him first, then erase until nothing remains.
grants.leo = []
await scriptum.advancePolicyVersion("acme")
let batch
do batch = ok(await scriptum.eraseCommenter({ organizationId: "acme", actorId: "leo" }))
while (batch.remaining > 0)
console.log("after the erasure:", await discussion())
await pool.end()
```

Expected output: `credits: Ana Souza (author)`, `comment: pending again: false`, `discussion: Leo: Great read | Bia: Agreed` and `after the erasure: (removed) | Bia: Agreed`.

## MCP tools

`createAuthoringTools(scriptum, { languages, limits, community: true })` adds 17 tools, one per command with a context ([list](reference.md#authoring-mcp-tools)). Ask a person to confirm `erase_contributor`, `withdraw_comment` and `redact_comment`. The host calls are not tools.
