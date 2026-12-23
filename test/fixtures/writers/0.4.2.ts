import { randomUUID } from "node:crypto"
import type pg from "pg"
import { z } from "zod"

/**
 * Write protocol of 0.4.2, frozen: the order of its locks and statements and the shape of its content, over the schema of
 * migration 0003. Never import the current library here; a release that changes a writer adds a file instead of editing one.
 */
export interface Ids {
  org: string; postId: string; e1: string; p1: string; approved: string; published: string; scheduleId: string; operationId: string; proposalId: string
}
/** One writer, split after the lock that a migration has to wait for. */
export interface Writer {
  waitsOn: "scriptum_posts" | "scriptum_media"
  lock(client: pg.ClientBase, ids: Ids): Promise<unknown>
  write(client: pg.ClientBase, ids: Ids): Promise<unknown>
}

/** Content accepted by 0.4.2 to 0.6.0: `credits` is not a field yet. */
const frozenContent = z.object({
  title: z.string().trim().min(1), slug: z.string(), excerpt: z.string(), metadata: z.record(z.string(), z.unknown()), document: z.unknown(),
  seo: z.object({ noindex: z.boolean().default(false) }).loose().optional(),
  terms: z.object({ categories: z.array(z.uuid()), tags: z.array(z.uuid()) }).strict().optional(),
}).strict()
export function validate(input: unknown): { ok: true } | { ok: false; error: { code: "invalid_input"; issues: string[] } } {
  const parsed = frozenContent.safeParse(input)
  return parsed.success ? { ok: true } : { ok: false, error: { code: "invalid_input", issues: parsed.error.issues.map(issue => issue.code) } }
}

const text = (title: string, slug: string) => ({ title, slug, document: JSON.stringify({ type: "doc", blocks: [] }) })
export const lockPolicy = (client: pg.ClientBase, { org }: Ids) =>
  client.query("SELECT version FROM scriptum_policy_versions WHERE organization_id = $1 FOR SHARE", [org])
export const lockPost = (mode: "UPDATE" | "SHARE") => async (client: pg.ClientBase, ids: Ids) => {
  await lockPolicy(client, ids)
  await client.query(`SELECT id FROM scriptum_posts WHERE organization_id = $1 AND id = $2 FOR ${mode}`, [ids.org, ids.postId])
}
export async function event(client: pg.ClientBase, { org, postId }: Ids, type: string) {
  const { rows: [counter] } = await client.query(`INSERT INTO scriptum_event_positions (organization_id, last_position) VALUES ($1, 1)
    ON CONFLICT (organization_id) DO UPDATE SET last_position = scriptum_event_positions.last_position + 1 RETURNING last_position`, [org])
  await client.query("INSERT INTO scriptum_events (organization_id, type, post_id, data, position) VALUES ($1, $2, $3, '{}', $4)", [org, type, postId, counter.last_position])
}
export async function revision(client: pg.ClientBase, { org, postId }: Ids, language: string, state = "draft", title = "Draft") {
  const id = randomUUID()
  const { slug, document } = text(title, `s-${id}`)
  await client.query(`INSERT INTO scriptum_revisions (organization_id, id, post_id, language, state, author_id, title, slug, excerpt, metadata, document, document_format, seo)
    VALUES ($1, $2, $3, $4, $5, 'ana', $6, $7, '', '{}', $8, 'host', '{"noindex": false}')`, [org, id, postId, language, state, title, slug, document])
  await client.query(`INSERT INTO scriptum_variants (organization_id, post_id, language, current_revision_id) VALUES ($1, $2, $3, $4)
    ON CONFLICT (organization_id, post_id, language) DO UPDATE SET current_revision_id = excluded.current_revision_id`, [org, postId, language, id])
  await client.query("INSERT INTO scriptum_transitions (organization_id, revision_id, from_state, to_state, actor_id) VALUES ($1, $2, NULL, 'draft', 'ana')", [org, id])
  return id
}
export async function publish(client: pg.ClientBase, { org, postId }: Ids, language: string, revisionId: string) {
  await client.query(`INSERT INTO scriptum_publications (organization_id, post_id, language, revision_id, slug) VALUES ($1, $2, $3, $4, $5)
    ON CONFLICT (organization_id, post_id, language) DO UPDATE SET revision_id = excluded.revision_id, slug = excluded.slug, published_at = clock_timestamp()`, [org, postId, language, revisionId, `p-${revisionId}`])
  await client.query(`INSERT INTO scriptum_publication_history (organization_id, post_id, language, revision_id, slug, actor_id) VALUES ($1, $2, $3, $4, $5, 'ana')`, [org, postId, language, revisionId, `p-${revisionId}`])
  await client.query("UPDATE scriptum_revisions SET state = 'published' WHERE organization_id = $1 AND id = $2", [org, revisionId])
}
export async function unpublish(client: pg.ClientBase, { org, postId }: Ids, language: string) {
  const { rows: [gone] } = await client.query("DELETE FROM scriptum_publications WHERE organization_id = $1 AND post_id = $2 AND language = $3 RETURNING revision_id, slug", [org, postId, language])
  await client.query(`INSERT INTO scriptum_publication_history (organization_id, post_id, language, revision_id, slug, previous_revision_id, actor_id, action)
    VALUES ($1, $2, $3, $4, $5, $4, 'ana', 'unpublish')`, [org, postId, language, gone.revision_id, gone.slug])
}

export const frozenAgent = JSON.stringify({ version: "translator@3", instructions: "i@1", skills: [], model: "provider/model" })
const operation = (client: pg.ClientBase, { org, postId, e1, p1 }: Ids, id: string) =>
  client.query(`INSERT INTO scriptum_operations (organization_id, id, key_hash, payload_hash, delegator_id, post_id, source_language, source_revision_id, target_language, target_base_revision_id, agent, options, limits, generation, status)
    VALUES ($1, $2, $3, 'p', 'ana', $4, 'en', $5, 'pt-BR', $6, $7, '{}', '{}', 'initial', 'requested')`, [org, id, `k-${id}`, postId, e1, p1, frozenAgent])
const proposal = async (client: pg.ClientBase, { org, postId, e1, p1 }: Ids, operationId: string, id: string) => {
  await client.query(`INSERT INTO scriptum_proposals (organization_id, id, operation_id, post_id, source_language, source_revision_id, target_language, target_base_revision_id, agent_version, executor_id, state, media_keys, result, usage)
    VALUES ($1, $2, $3, $4, 'en', $5, 'pt-BR', $6, 'translator@3', 'worker', 'pending', '[]', '{}', '{}')`, [org, id, operationId, postId, e1, p1])
  await client.query("UPDATE scriptum_operations SET status = 'completed', proposal_id = $3, completed_at = clock_timestamp() WHERE organization_id = $1 AND id = $2", [org, operationId, id])
}

/** Organization with a post, a publication in English, an approved Portuguese draft, a schedule and two translations. */
export async function seed(client: pg.ClientBase, org: string): Promise<Ids> {
  const ids: Ids = { org, postId: randomUUID(), e1: "", p1: "", approved: "", published: "", scheduleId: randomUUID(), operationId: randomUUID(), proposalId: randomUUID() }
  await client.query("INSERT INTO scriptum_policy_versions (organization_id, version) VALUES ($1, 1) ON CONFLICT DO NOTHING", [org])
  await client.query("INSERT INTO scriptum_posts (organization_id, id, created_by) VALUES ($1, $2, 'ana')", [org, ids.postId])
  ids.published = ids.e1 = await revision(client, ids, "en", "approved")
  await publish(client, ids, "en", ids.e1)
  ids.approved = ids.p1 = await revision(client, ids, "pt-BR", "approved")
  await client.query(`INSERT INTO scriptum_schedules (organization_id, id, post_id, language, revision_id, actor_id, publish_at, state)
    VALUES ($1, $2, $3, 'pt-BR', $4, 'ana', clock_timestamp(), 'scheduled')`, [org, ids.scheduleId, ids.postId, ids.approved])
  await operation(client, ids, ids.operationId)
  const done = randomUUID()
  await operation(client, ids, done)
  await proposal(client, ids, done, ids.proposalId)
  await event(client, ids, "seeded")
  return ids
}

const update = lockPost("UPDATE")
const transition = (from: string, to: string): Writer => ({
  waitsOn: "scriptum_posts", lock: update,
  async write(client, ids) {
    const id = await revision(client, ids, "es", from)
    await client.query("UPDATE scriptum_revisions SET state = $3 WHERE organization_id = $1 AND id = $2", [ids.org, id, to])
    await event(client, ids, "revision.transitioned")
  },
})
const draft: Writer = { waitsOn: "scriptum_posts", lock: update, async write(client, ids) { await revision(client, ids, "pt-BR"); await event(client, ids, "revision.saved") } }

export const writers: Record<string, Writer> = {
  createPost: {
    waitsOn: "scriptum_posts",
    // The advisory lock of the taxonomy comes first when the draft has terms; the migration never takes it.
    async lock(client, ids) {
      await lockPolicy(client, ids)
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`scriptum.taxonomy:${ids.org}`])
      await client.query("INSERT INTO scriptum_posts (organization_id, id, created_by) VALUES ($1, $2, 'ana')", [ids.org, ids.postId = randomUUID()])
    },
    async write(client, ids) { await revision(client, ids, "en"); await event(client, ids, "revision.saved") },
  },
  saveDraft: draft, restoreRevision: draft, acknowledgeSource: draft,
  submitForReview: transition("draft", "review"), approve: transition("review", "approved"),
  publish: { waitsOn: "scriptum_posts", lock: update, async write(client, ids) { await publish(client, ids, "pt-BR", ids.approved); await event(client, ids, "publication.published") } },
  runDuePublications: {
    waitsOn: "scriptum_posts", lock: update,
    async write(client, ids) {
      await client.query("SELECT id FROM scriptum_schedules WHERE organization_id = $1 AND id = $2 FOR UPDATE SKIP LOCKED", [ids.org, ids.scheduleId])
      await publish(client, ids, "pt-BR", ids.approved)
      await client.query("UPDATE scriptum_schedules SET state = 'executed' WHERE organization_id = $1 AND id = $2", [ids.org, ids.scheduleId])
      await event(client, ids, "publication.published")
    },
  },
  unpublish: { waitsOn: "scriptum_posts", lock: update, async write(client, ids) { await unpublish(client, ids, "en"); await event(client, ids, "publication.unpublished") } },
  schedulePublication: {
    waitsOn: "scriptum_posts", lock: update,
    async write(client, ids) {
      const id = await revision(client, ids, "es", "approved")
      await client.query(`INSERT INTO scriptum_schedules (organization_id, id, post_id, language, revision_id, actor_id, publish_at, state)
        VALUES ($1, $2, $3, 'es', $4, 'ana', clock_timestamp(), 'scheduled')`, [ids.org, randomUUID(), ids.postId, id])
    },
  },
  cancelSchedule: {
    waitsOn: "scriptum_posts", lock: update,
    write: (client, ids) => client.query("UPDATE scriptum_schedules SET state = 'cancelled' WHERE organization_id = $1 AND id = $2", [ids.org, ids.scheduleId]),
  },
  requestTranslation: { waitsOn: "scriptum_posts", lock: lockPost("SHARE"), write: (client, ids) => operation(client, ids, randomUUID()) },
  completeTranslation: {
    waitsOn: "scriptum_posts",
    async lock(client, ids) {
      await lockPolicy(client, ids)
      await client.query("SELECT id FROM scriptum_operations WHERE organization_id = $1 AND id = $2 FOR UPDATE", [ids.org, ids.operationId])
      await client.query("SELECT key FROM scriptum_media WHERE organization_id = $1", [ids.org])
      await client.query("SELECT id FROM scriptum_posts WHERE organization_id = $1 AND id = $2 FOR SHARE", [ids.org, ids.postId])
    },
    async write(client, ids) { await proposal(client, ids, ids.operationId, randomUUID()); await event(client, ids, "proposal.created.legacy") },
  },
  acceptProposal: {
    waitsOn: "scriptum_posts", lock: update,
    async write(client, ids) {
      await client.query("SELECT id FROM scriptum_proposals WHERE organization_id = $1 AND id = $2 FOR UPDATE", [ids.org, ids.proposalId])
      const id = await revision(client, ids, "pt-BR")
      await client.query("UPDATE scriptum_proposals SET state = 'accepted', decided_by = 'ana', accepted_revision_id = $3 WHERE organization_id = $1 AND id = $2", [ids.org, ids.proposalId, id])
    },
  },
  rejectProposal: {
    waitsOn: "scriptum_posts", lock: update,
    write: (client, ids) => client.query("UPDATE scriptum_proposals SET state = 'rejected', decided_by = 'ana' WHERE organization_id = $1 AND id = $2", [ids.org, ids.proposalId]),
  },
  registerMedia: {
    waitsOn: "scriptum_media",
    async lock(client, ids) {
      await lockPolicy(client, ids)
      await client.query("INSERT INTO scriptum_media (organization_id, key, mime_type, bytes, created_by) VALUES ($1, $2, 'image/png', 1, 'ana')", [ids.org, `img/${randomUUID()}`])
    },
    write: (client, ids) => event(client, ids, "media.registered"),
  },
}
