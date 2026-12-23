import { randomUUID } from "node:crypto"
import { copyFileSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, expect, it } from "vitest"
import type pg from "pg"
import { createScriptum, type Context, type JsonObject } from "../src/index.ts"
import { createPostgresStore, migrate, migrationsDirectory } from "../src/postgres/index.ts"
import { createTestDatabase, type TestDatabase } from "./support/database.ts"
import { blocks, content, unwrap } from "./support/world.ts"

const cleanup: (() => unknown)[] = []
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step() })

const org = "acme"
/** Database of a 0.4.x installation: every migration that release shipped, and nothing newer. */
async function installed() {
  const db = await createTestDatabase()
  cleanup.push(() => db.drop())
  const dir = mkdtempSync(join(tmpdir(), "scriptum-0003-"))
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  for (const file of ["0001_editorial_core.sql", "0002_editorial_content.sql", "0003_taxonomy_schedules.sql"]) copyFileSync(join(migrationsDirectory, file), join(dir, file))
  await migrate(db.pool(), dir)
  await db.fresh("INSERT INTO scriptum_policy_versions (organization_id, version) VALUES ($1, 3)", [org])
  return db
}

/** Migrations of 0.5.0 and 0.6.0: an installation of 0.4 passes by them before 0005. */
function release05() {
  const dir = mkdtempSync(join(tmpdir(), "scriptum-0004-"))
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  for (const file of ["0001_editorial_core.sql", "0002_editorial_content.sql", "0003_taxonomy_schedules.sql", "0004_agents.sql"]) copyFileSync(join(migrationsDirectory, file), join(dir, file))
  return dir
}

type Query = (text: string, values?: unknown[]) => Promise<unknown>
const frozenAgent = { version: "translator@3", instructions: "i@1", skills: ["tone@1"], model: "provider/model" }
const usage = { inputTokens: 10, outputTokens: 20, costMicros: 30, durationMs: 40 }

/** Post with an English and a Portuguese draft and a requested translation, written as 0.4 writes them. */
async function translation(query: Query, slug: string) {
  const ids = { postId: randomUUID(), e1: randomUUID(), p1: randomUUID(), operationId: randomUUID(), proposalId: randomUUID() }
  await query("INSERT INTO scriptum_posts (organization_id, id, created_by) VALUES ($1, $2, 'ana')", [org, ids.postId])
  for (const [id, language] of [[ids.e1, "en"], [ids.p1, "pt-BR"]]) {
    const { title, excerpt, metadata, document } = content(`${slug} ${language}`, slug)
    await query(`INSERT INTO scriptum_revisions (organization_id, id, post_id, language, state, author_id, title, slug, excerpt, metadata, document)
      VALUES ($1, $2, $3, $4, 'draft', 'ana', $5, $6, $7, $8, $9)`, [org, id, ids.postId, language, title, slug, excerpt, JSON.stringify(metadata), JSON.stringify(document)])
    await query("INSERT INTO scriptum_variants (organization_id, post_id, language, current_revision_id) VALUES ($1, $2, $3, $4)", [org, ids.postId, language, id])
  }
  await query(`INSERT INTO scriptum_operations (organization_id, id, key_hash, payload_hash, delegator_id, post_id, source_language, source_revision_id, target_language, target_base_revision_id, agent, options, limits, generation, status)
    VALUES ($1, $2, $3, 'p', 'ana', $4, 'en', $5, 'pt-BR', $6, $7, '{}', '{"maxOutputTokens":1,"maxCostMicros":1,"timeoutMs":1}', 'initial', 'requested')`,
  [org, ids.operationId, `key-${ids.operationId}`, ids.postId, ids.e1, ids.p1, JSON.stringify(frozenAgent)])
  return ids
}
type Ids = Awaited<ReturnType<typeof translation>>

/** The rows `completeTranslation` of 0.4 writes after its locks. */
async function storeProposal(query: Query, ids: Ids, options: { state?: string; mediaKeys?: string[] | null; result?: object; decidedBy?: string | null; acceptedRevisionId?: string | null } = {}) {
  const { state = "pending", mediaKeys = null, result = content("Traduzido", "traduzido"), decidedBy = null, acceptedRevisionId = null } = options
  await query(`INSERT INTO scriptum_proposals (organization_id, id, operation_id, post_id, source_language, source_revision_id, target_language, target_base_revision_id, agent_version, executor_id, state, media_keys, result, usage, decided_by, decided_at, accepted_revision_id)
    VALUES ($1, $2, $3, $4, 'en', $5, 'pt-BR', $6, $7, 'worker', $8, $9, $10, $11, $12, CASE WHEN $12::text IS NULL THEN NULL ELSE clock_timestamp() END, $13)`,
  [org, ids.proposalId, ids.operationId, ids.postId, ids.e1, ids.p1, frozenAgent.version, state, mediaKeys && JSON.stringify(mediaKeys), JSON.stringify(result), JSON.stringify(usage), decidedBy, acceptedRevisionId])
  await query("UPDATE scriptum_operations SET status = 'completed', proposal_id = $3, completed_at = clock_timestamp() WHERE organization_id = $1 AND id = $2", [org, ids.operationId, ids.proposalId])
}
const insertMedia = (query: Query, key: string) =>
  query("INSERT INTO scriptum_media (organization_id, key, mime_type, bytes, created_by) VALUES ($1, $2, 'image/png', 1, 'ana')", [org, key])

/** Fails unless PostgreSQL shows a session waiting for a lock on that table. */
async function untilWaiting(db: TestDatabase, table: string) {
  const deadline = Date.now() + 15_000
  for (;;) {
    const waiting = await db.fresh("SELECT 1 FROM pg_locks WHERE NOT granted AND relation = $1::regclass", [table])
    if (waiting.length > 0) return
    if (Date.now() > deadline) throw new Error(`Nothing ever waited for a lock on ${table}`)
  }
}
async function session(db: TestDatabase) {
  const client = await db.pool().connect()
  cleanup.push(() => { client.release() })
  await client.query("BEGIN")
  return client
}

it("item 1: 0004 keeps every 0.4 row as it was, and 0.5 reads, accepts, rejects and stales the old proposals", async () => {
  const db = await installed()
  const query: Query = (text, values) => db.fresh(text, values)
  await insertMedia(query, "img/hero")
  const withMedia = { ...content("Com imagem", "com-imagem"), seo: { noindex: false, imageMediaKey: "img/hero" } }
  const made: Record<string, Ids> = {}
  for (const [name, options] of Object.entries({
    accept: { mediaKeys: ["img/hero"], result: withMedia }, reject: { mediaKeys: null }, stale: { mediaKeys: [] },
    rejected: { state: "rejected", decidedBy: "bia", mediaKeys: [] }, staled: { state: "stale", mediaKeys: null },
  })) {
    made[name] = await translation(query, name)
    await storeProposal(query, made[name], options)
  }
  const accepted = made.accepted = await translation(query, "accepted")
  const draft = randomUUID()
  const text = content("Aceita", "aceita")
  await query(`INSERT INTO scriptum_revisions (organization_id, id, post_id, language, state, parent_revision_id, author_id, title, slug, excerpt, metadata, document, translated_from_language, translated_from_revision_id)
    VALUES ($1, $2, $3, 'pt-BR', 'draft', $4, 'ana', $5, $6, $7, $8, $9, 'en', $10)`, [org, draft, accepted.postId, accepted.p1, text.title, text.slug, text.excerpt, JSON.stringify(text.metadata), JSON.stringify(text.document), accepted.e1])
  await query("UPDATE scriptum_variants SET current_revision_id = $3 WHERE organization_id = $1 AND post_id = $2 AND language = 'pt-BR'", [org, accepted.postId, draft])
  await storeProposal(query, accepted, { state: "accepted", decidedBy: "ana", acceptedRevisionId: draft, mediaKeys: ["img/hero"], result: withMedia })

  const tables = ["posts", "revisions", "variants", "operations", "proposals", "media", "events", "policy_versions"]
  const rows = async () => Object.fromEntries(await Promise.all(tables.map(async table =>
    [table, (await db.fresh<{ row: JsonObject }>(`SELECT to_jsonb(t) AS row FROM scriptum_${table} t ORDER BY to_jsonb(t)::text`)).map(({ row }) => row)] as const)))
  const byId = (list: JsonObject[]) => new Map(list.map(row => [row.id, row]))
  const before = await rows()
  expect(await migrate(db.pool(), release05())).toEqual({ applied: ["0004_agents.sql"] })
  const after = await rows()
  for (const table of tables.filter(name => name !== "proposals")) expect(after[table], table).toEqual(before[table])
  expect(after.proposals).toHaveLength(6)
  for (const [id, old] of byId(before.proposals!)) {
    expect(byId(after.proposals!).get(id)).toEqual({ ...old, kind: "translation", run_id: null, tool_call_id: null, agent_id: null, agent_version_id: null })
  }

  await migrate(db.pool())
  const service = createScriptum({ store: createPostgresStore({ pool: db.pool() }), policy: { authorize: () => true }, blocks, languages: ["en", "pt-BR"] })
  const ana: Context = { organizationId: org, actor: { id: "ana", kind: "human" } }
  const read = async (name: string) => unwrap(await service.getProposal(ana, { proposalId: made[name]!.proposalId }))
  for (const [name, state] of Object.entries({ accept: "pending", reject: "pending", stale: "pending", accepted: "accepted", rejected: "rejected", staled: "stale" })) {
    expect(await read(name), name).toMatchObject({ kind: "translation", state, usage, agentId: null, agentVersionId: null, runId: null, agentVersion: "translator@3", sourceRevisionId: made[name]!.e1 })
  }
  const { revisionId, mediaKeys } = unwrap(await service.acceptProposal(ana, { proposalId: made.accept!.proposalId }))
  expect(mediaKeys).toEqual(["img/hero"])
  expect(unwrap(await service.getVariant(ana, { postId: made.accept!.postId, language: "pt-BR" }))).toMatchObject({ revisionId, state: "draft", translation: { sourceRevisionId: made.accept!.e1, outdated: false } })
  unwrap(await service.rejectProposal(ana, { proposalId: made.reject!.proposalId }))
  unwrap(await service.saveDraft(ana, { postId: made.stale!.postId, language: "en", expectedRevisionId: made.stale!.e1, ...content("Newer", "newer") }))
  expect([(await read("accept")).state, (await read("reject")).state, (await read("stale")).state]).toEqual(["accepted", "rejected", "stale"])
  for (const name of ["accepted", "rejected", "accept", "reject"]) expect(await service.acceptProposal(ana, { proposalId: made[name]!.proposalId })).toMatchObject({ ok: false, error: { code: "conflict" } })
  for (const name of ["staled", "stale"]) expect(await service.rejectProposal(ana, { proposalId: made[name]!.proposalId })).toMatchObject({ ok: false, error: { code: "stale" } })
  for (const [id, old] of byId(before.proposals!)) expect(byId((await rows()).proposals!).get(id)).toMatchObject({ result: old.result!, usage: old.usage!, media_keys: old.media_keys ?? null })
  // A redelivery of the old operation still finds its proposal.
  expect(unwrap(await service.completeTranslation({ organizationId: org, actor: { id: "worker", kind: "agent" }, delegationId: "d" }, {
    operationId: made.staled!.operationId, result: content("Outra", "outra"), usage: { ...usage, costMicros: 1, outputTokens: 1, durationMs: 1 },
  }))).toMatchObject({ proposalId: made.staled!.proposalId, state: "stale", created: false })
}, 60_000)

/** Lock and write sequence of each 0.4 writer, split where a transaction can be caught. */
const writers: Record<string, {
  /** Table where the migration waits for the open writer, and where the writer waits for the migration. */
  migrationWaits: string; writerWaits: string
  begin(client: pg.PoolClient, ids: Ids): Promise<unknown>; finish(client: pg.PoolClient, ids: Ids): Promise<unknown>; check(db: TestDatabase, ids: Ids): Promise<void>
}> = {
  registerMedia: {
    migrationWaits: "scriptum_media", writerWaits: "scriptum_media",
    begin: client => insertMedia((text, values) => client.query(text, values), "img/new"),
    finish: async () => {},
    async check(db) { expect(await db.fresh("SELECT key FROM scriptum_media")).toEqual([{ key: "img/new" }]) },
  },
  completeTranslation: {
    migrationWaits: "scriptum_posts", writerWaits: "scriptum_posts",
    async begin(client, ids) {
      await client.query("SELECT version FROM scriptum_policy_versions WHERE organization_id = $1 FOR SHARE", [org])
      await client.query("SELECT * FROM scriptum_operations WHERE organization_id = $1 AND id = $2 FOR UPDATE", [org, ids.operationId])
      await client.query("SELECT * FROM scriptum_media WHERE organization_id = $1", [org])
      await client.query("SELECT id FROM scriptum_posts WHERE organization_id = $1 AND id = $2 FOR SHARE", [org, ids.postId])
    },
    finish: (client, ids) => storeProposal((text, values) => client.query(text, values), ids),
    async check(db, ids) {
      expect(await db.fresh("SELECT p.state, p.kind, p.run_id, o.status FROM scriptum_proposals p JOIN scriptum_operations o ON o.proposal_id = p.id WHERE p.id = $1", [ids.proposalId]))
        .toEqual([{ state: "pending", kind: "translation", run_id: null, status: "completed" }])
    },
  },
  "a reader of proposals": {
    migrationWaits: "scriptum_proposals", writerWaits: "scriptum_proposals",
    begin: (client, ids) => client.query("SELECT state FROM scriptum_proposals WHERE organization_id = $1 AND id = $2", [org, ids.proposalId]),
    finish: async () => {},
    async check(db) { expect(await db.fresh("SELECT count(*)::int AS n FROM scriptum_proposals WHERE kind = 'translation'")).toEqual([{ n: 1 }]) },
  },
}

it.each(Object.keys(writers))("item 1: 0004 and %s wait for each other in both orders without deadlock", async name => {
  const writer = writers[name]!
  for (const order of ["writer first", "migration first"]) {
    const db = await installed()
    const query: Query = (text, values) => db.fresh(text, values)
    const seeded = await translation(query, "seeded")
    await storeProposal(query, seeded)
    const ids = name === "completeTranslation" ? await translation(query, "open") : seeded
    const client = await session(db)
    if (order === "writer first") {
      await writer.begin(client, ids)
      const migrating = migrate(db.pool(), release05(), { lockTimeoutMs: 20_000 })
      await untilWaiting(db, writer.migrationWaits)
      await writer.finish(client, ids)
      await client.query("COMMIT")
      expect(await migrating, order).toEqual({ applied: ["0004_agents.sql"] })
    } else {
      // A reader of the old proposals stops the migration at its ALTER, when it already holds every table lock.
      const reader = await session(db)
      await reader.query("SELECT 1 FROM scriptum_proposals LIMIT 1")
      const migrating = migrate(db.pool(), release05(), { lockTimeoutMs: 20_000 })
      await untilWaiting(db, "scriptum_proposals")
      let started = false
      const writing = writer.begin(client, ids).then(async () => { started = true; await writer.finish(client, ids); await client.query("COMMIT") })
      if (writer.writerWaits !== "scriptum_proposals") await untilWaiting(db, writer.writerWaits)
      else await expect.poll(async () => (await db.fresh("SELECT 1 FROM pg_locks WHERE NOT granted AND relation = 'scriptum_proposals'::regclass")).length, { timeout: 15_000 }).toBe(2)
      expect(started).toBe(false)
      await reader.query("COMMIT")
      expect(await migrating, order).toEqual({ applied: ["0004_agents.sql"] })
      await writing
    }
    await writer.check(db, ids)
  }
}, 60_000)

it("item 1: a lock timeout behind a reader leaves no trace, and the same call works afterwards", async () => {
  const db = await installed()
  const ids = await translation((text, values) => db.fresh(text, values), "kept")
  await storeProposal((text, values) => db.fresh(text, values), ids)
  const reader = await session(db)
  await reader.query("SELECT 1 FROM scriptum_proposals LIMIT 1")
  await expect(migrate(db.pool(), release05(), { lockTimeoutMs: 200 })).rejects.toMatchObject({ code: "55P03" })
  expect(await db.fresh("SELECT to_regclass('scriptum_runs') AS runs, (SELECT count(*)::int FROM information_schema.columns WHERE table_name = 'scriptum_proposals' AND column_name = 'kind') AS kind")).toEqual([{ runs: null, kind: 0 }])
  await reader.query("COMMIT")
  expect(await migrate(db.pool(), release05())).toEqual({ applied: ["0004_agents.sql"] })
})

it("item 2: the schedule rotation of 0.6.0 has its partial index already", async () => {
  const db = await createTestDatabase()
  cleanup.push(() => db.drop())
  await migrate(db.pool())
  const [index] = await db.fresh<{ definition: string; predicate: string }>(`SELECT pg_get_indexdef(i.indexrelid) AS definition, pg_get_expr(i.indpred, i.indrelid) AS predicate
    FROM pg_index i WHERE i.indexrelid = to_regclass('scriptum_agent_schedules_open')`)
  expect(index?.definition).toContain("ON public.scriptum_agent_schedules USING btree (organization_id, id)")
  expect(index?.predicate).toMatch(/state = ANY \(ARRAY\['active'::text, 'suspended'::text\]\)/)
})
