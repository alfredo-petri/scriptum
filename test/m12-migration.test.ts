import { randomUUID } from "node:crypto"
import { copyFileSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, expect, it } from "vitest"
import type pg from "pg"
import { migrate, migrationsDirectory } from "../src/postgres/index.ts"
import * as v042 from "./fixtures/writers/0.4.2.ts"
import * as v050 from "./fixtures/writers/0.5.0.ts"
import * as v060 from "./fixtures/writers/0.6.0.ts"
import { createTestDatabase, type TestDatabase } from "./support/database.ts"
import { databaseFacts } from "./support/schema-diff.ts"

const cleanup: (() => unknown)[] = []
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step() })

const files = ["0001_editorial_core.sql", "0002_editorial_content.sql", "0003_taxonomy_schedules.sql", "0004_agents.sql", "0005_community.sql"]
/** Migrations of a release, by the number of its last file. */
function shippedUntil(last: number) {
  const dir = mkdtempSync(join(tmpdir(), "scriptum-shipped-"))
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  for (const file of files.slice(0, last)) copyFileSync(join(migrationsDirectory, file), join(dir, file))
  return dir
}
async function database(last: number) {
  const db = await createTestDatabase()
  cleanup.push(() => db.drop())
  if (last > 0) await migrate(db.pool(), shippedUntil(last))
  return db
}
async function session(db: TestDatabase) {
  const client = await db.pool().connect()
  cleanup.push(() => { client.release() })
  return client
}
const absent = (db: TestDatabase) => db.fresh("SELECT to_regclass('scriptum_comments') IS NULL AS absent, (SELECT count(*)::int FROM scriptum_migrations WHERE name = '0005_community.sql') AS recorded")
async function untilWaiting(db: TestDatabase, table: string) {
  await expect.poll(async () => (await db.fresh("SELECT 1 FROM pg_locks WHERE NOT granted AND relation = $1::regclass", [table])).length, { timeout: 15_000, interval: 10 }).toBeGreaterThan(0)
}
const sums = (db: TestDatabase) => db.fresh<{ sums: Record<string, string> }>(`SELECT json_object_agg(name, sum) AS sums FROM (
  SELECT c.relname AS name, md5((xpath('/row/x/text()', query_to_xml(format('SELECT coalesce(string_agg(t::text, chr(10) ORDER BY t::text), '''') AS x FROM %I t', c.relname), false, true, '')))[1]::text) AS sum
  FROM pg_class c WHERE c.relkind = 'r' AND c.relname LIKE 'scriptum\\_%' AND c.relname <> 'scriptum_migrations') s`).then(([row]) => row!.sums)

it("M12: an installation with history applies 0004 and 0005 in separate calls; both pending together are refused without effect", async () => {
  const db = await database(3)
  await expect(migrate(db.pool())).rejects.toThrow(/0004_agents\.sql.*0005_community\.sql.*0\.5/)
  expect(await db.fresh("SELECT name FROM scriptum_migrations ORDER BY name")).toEqual(files.slice(0, 3).map(name => ({ name })))
  expect(await db.fresh("SELECT to_regclass('scriptum_agents') IS NULL AS absent")).toEqual([{ absent: true }])
  expect(await migrate(db.pool(), shippedUntil(4))).toEqual({ applied: ["0004_agents.sql"] })
  expect(await migrate(db.pool())).toEqual({ applied: ["0005_community.sql"] })
  expect(await migrate(db.pool())).toEqual({ applied: [] })
})

it("M12: an upgraded schema is the one of a clean installation, and 0005 leaves every existing row as it was", async () => {
  const [upgraded, clean] = [await database(4), await database(0)]
  const client = await session(upgraded)
  for (const org of ["a", "b"]) await v060.seed(client, org)
  const before = await sums(upgraded)
  expect(await migrate(upgraded.pool())).toEqual({ applied: ["0005_community.sql"] })
  expect(await migrate(clean.pool())).toEqual({ applied: files })
  expect(await databaseFacts(text => upgraded.fresh(text))).toEqual(await databaseFacts(text => clean.fresh(text)))
  expect(await sums(upgraded)).toMatchObject(before)
  expect(Object.keys(before)).toContain("scriptum_revisions")
  // Every current publication starts closed; nothing else is seeded.
  expect(await upgraded.fresh("SELECT organization_id, language, status FROM scriptum_comment_threads ORDER BY 1")).toEqual([
    { organization_id: "a", language: "en", status: "closed" }, { organization_id: "b", language: "en", status: "closed" },
  ])
  expect(await clean.fresh("SELECT 1 FROM scriptum_comment_threads")).toEqual([])
})

const releases = { "0.5.0": v050, "0.6.0": v060 } as const
it.each(Object.entries(releases))("M12: every writer of %s keeps writing after 0005, and refuses credits as an unknown field", async (_, release) => {
  const db = await database(4)
  const client = await session(db)
  const seeds = new Map<string, v042.Ids>()
  for (const name of Object.keys(release.writers)) seeds.set(name, await release.seed(client, name))
  await migrate(db.pool())
  for (const [name, writer] of Object.entries(release.writers)) {
    await client.query("BEGIN")
    await writer.lock(client, seeds.get(name)!)
    await writer.write(client, seeds.get(name)!)
    await client.query("COMMIT")
  }
  const content = { title: "T", slug: "t", excerpt: "", metadata: {}, document: {} }
  expect(release.validate(content)).toEqual({ ok: true })
  expect(release.validate({ ...content, credits: [] })).toMatchObject({ ok: false, error: { code: "invalid_input", issues: ["unrecognized_keys"] } })
})

/** Each writer in both orders: before the migration locks, or behind it. */
it.each(Object.keys(v060.writers))("M12: 0005 and %s wait for each other without a deadlock, in both orders", async name => {
  const writer = v060.writers[name]!
  for (const order of ["writer first", "migration first"] as const) {
    const db = await database(4)
    const client = await session(db)
    const ids = await v060.seed(client, "o")
    await client.query("BEGIN")
    if (order === "writer first") {
      await writer.lock(client, ids)
      const migrating = migrate(db.pool(), undefined, { lockTimeoutMs: 20_000 })
      await untilWaiting(db, writer.waitsOn)
      // The rest of the writer never waits for the migration, which only holds what this writer no longer needs.
      await writer.write(client, ids)
      await client.query("COMMIT")
      expect(await migrating).toEqual({ applied: ["0005_community.sql"] })
    } else {
      // An open writer of media stops the migration at its last lock, when it already holds the others.
      const media = await session(db)
      await media.query("BEGIN")
      await v042.writers.registerMedia!.lock(media, ids)
      const migrating = migrate(db.pool(), undefined, { lockTimeoutMs: 20_000 })
      await untilWaiting(db, "scriptum_media")
      let locked = false
      const writing = writer.lock(client, ids).then(async () => { locked = true; await writer.write(client, ids); await client.query("COMMIT") })
      await expect.poll(async () => (await db.fresh("SELECT 1 FROM pg_locks WHERE NOT granted AND relation IN ('scriptum_posts'::regclass, 'scriptum_media'::regclass)")).length, { timeout: 15_000, interval: 10 }).toBe(2)
      expect(locked).toBe(false)
      await media.query("COMMIT")
      expect(await migrating).toEqual({ applied: ["0005_community.sql"] })
      await writing
    }
  }
}, 60_000)

it("M12: the seed keeps the boundary of the lock for publish, unpublish and a later publication", async () => {
  const outcomes: Record<string, string | null> = {}
  for (const command of ["publish", "unpublish"] as const) for (const order of ["before", "behind"] as const) {
    const db = await database(4)
    const client = await session(db)
    const ids = await v060.seed(client, "o")
    const writer = v060.writers[command]!
    const language = command === "publish" ? "pt-BR" : "en"
    await client.query("BEGIN")
    if (order === "before") {
      await writer.lock(client, ids)
      const migrating = migrate(db.pool(), undefined, { lockTimeoutMs: 20_000 })
      await untilWaiting(db, "scriptum_posts")
      await writer.write(client, ids)
      await client.query("COMMIT")
      await migrating
    } else {
      const media = await session(db)
      await media.query("BEGIN")
      await v042.writers.registerMedia!.lock(media, ids)
      const migrating = migrate(db.pool(), undefined, { lockTimeoutMs: 20_000 })
      await untilWaiting(db, "scriptum_media")
      const writing = writer.lock(client, ids).then(() => writer.write(client, ids)).then(() => client.query("COMMIT"))
      await untilWaiting(db, "scriptum_posts")
      await media.query("COMMIT")
      await Promise.all([migrating, writing])
    }
    if (command === "unpublish") {
      await client.query("BEGIN")
      await v042.lockPost("UPDATE")(client, ids)
      await v042.publish(client, ids, "en", ids.published)
      await client.query("COMMIT")
    }
    const [thread] = await db.fresh<{ status: string }>("SELECT status FROM scriptum_comment_threads WHERE post_id = $1 AND language = $2", [ids.postId, language])
    outcomes[`${command} ${order}`] = thread?.status ?? null
  }
  // No row means that the discussion follows the default in force.
  expect(outcomes).toEqual({ "publish before": "closed", "publish behind": null, "unpublish before": null, "unpublish behind": "closed" })
}, 60_000)

it("M12: 0005 holds EXCLUSIVE on posts and SHARE ROW EXCLUSIVE on the tables that its foreign keys name", async () => {
  const db = await database(4)
  const client = await session(db)
  await client.query("BEGIN")
  const { readFileSync } = await import("node:fs")
  await client.query(readFileSync(join(migrationsDirectory, files[4]!), "utf8"))
  const { rows } = await client.query(`SELECT relation::regclass::text AS name, array_agg(DISTINCT mode ORDER BY mode) AS modes FROM pg_locks
    WHERE pid = pg_backend_pid() AND relation IN ('scriptum_posts'::regclass, 'scriptum_revisions'::regclass, 'scriptum_media'::regclass, 'scriptum_publications'::regclass, 'scriptum_proposals'::regclass)
    GROUP BY 1 ORDER BY 1`)
  const strongest = Object.fromEntries(rows.map(({ name, modes }) => [name, ["AccessExclusiveLock", "ExclusiveLock", "ShareRowExclusiveLock", "ShareLock"].find(mode => modes.includes(mode))]))
  expect(strongest).toEqual({
    scriptum_posts: "ExclusiveLock", scriptum_revisions: "ShareRowExclusiveLock", scriptum_media: "ShareRowExclusiveLock",
    scriptum_publications: "ShareLock", scriptum_proposals: "ShareLock",
  })
  await client.query("ROLLBACK")
})

it("M12: a lock timeout rolls everything back, before the first lock and at the promotion of a foreign key, and the next call works", async () => {
  for (const [table, mode] of [["scriptum_posts", "ROW SHARE"], ["scriptum_media", "SHARE"]] as const) {
    const db = await database(4)
    const blocker = await session(db)
    await blocker.query("BEGIN")
    await blocker.query(`LOCK TABLE ${table} IN ${mode} MODE`)
    await expect(migrate(db.pool(), undefined, { lockTimeoutMs: 200 })).rejects.toMatchObject({ code: "55P03" })
    expect(await absent(db)).toEqual([{ absent: true, recorded: 0 }])
    await blocker.query("COMMIT")
    expect(await migrate(db.pool(), undefined, { lockTimeoutMs: 200 })).toEqual({ applied: ["0005_community.sql"] })
  }
})

it("M12: writers with a short timeout fail while the migration works and succeed when they repeat", async () => {
  const db = await database(4)
  const [media, first, second] = [await session(db), await session(db), await session(db)]
  const ids = await v060.seed(first, "o")
  await media.query("BEGIN")
  await v042.writers.registerMedia!.lock(media, ids)
  const migrating = migrate(db.pool(), undefined, { lockTimeoutMs: 20_000 })
  await untilWaiting(db, "scriptum_media")
  const attempt = async (client: pg.PoolClient, setting: string) => {
    await client.query("BEGIN")
    await client.query(`SET LOCAL ${setting}`)
    try { await v060.writers.saveDraft!.lock(client, ids); await v060.writers.saveDraft!.write(client, ids); await client.query("COMMIT") } catch (error) { await client.query("ROLLBACK"); throw error }
  }
  await expect(attempt(first, "lock_timeout = '200ms'")).rejects.toMatchObject({ code: "55P03" })
  await expect(attempt(second, "statement_timeout = '200ms'")).rejects.toMatchObject({ code: "57014" })
  await media.query("COMMIT")
  await migrating
  await attempt(first, "lock_timeout = '200ms'")
  await attempt(second, "statement_timeout = '2s'")
})

async function comments() {
  const db = await database(0)
  await migrate(db.pool())
  const client = await session(db)
  const ids = await v060.seed(client, "o")
  const insert = async (values: Record<string, unknown> = {}) => {
    const row = {
      organization_id: "o", id: randomUUID(), post_id: ids.postId, language: "en", author_id: "leo", request_id: randomUUID(), request_hash: "h",
      display_name: "Leo", body: "Hi", state: "pending", on_revision_id: ids.e1, ...values,
    }
    const names = Object.keys(row)
    await client.query(`INSERT INTO scriptum_comments (${names.join(", ")}) VALUES (${names.map((_, index) => `$${index + 1}`).join(", ")})`, Object.values(row))
    return row.id as string
  }
  const update = (id: string, set: string) => client.query(`UPDATE scriptum_comments SET ${set} WHERE id = $1`, [id])
  return { db, client, ids, insert, update }
}
const removal = (kind: string) => `removal = '${kind}', removed_at = clock_timestamp(), body = NULL, display_name = NULL, request_hash = NULL`
const erasure = "author_id = NULL, request_id = NULL, author_erased_at = clock_timestamp()"

it("M12: the database accepts exactly the transitions of a comment", async () => {
  const { insert, update, client } = await comments()
  const states = await insert()
  await update(states, "state = 'rejected'")
  await update(states, "state = 'approved', first_approved_at = clock_timestamp()")
  await update(states, "state = 'rejected'")
  await update(states, "state = 'approved'")
  await insert({ state: "approved", first_approved_at: new Date(), created_at: new Date() })
  for (const kind of ["withdrawn", "redacted"]) {
    const id = await insert()
    await update(id, removal(kind))
    const { rows: [before] } = await client.query("SELECT state, removal, removed_at FROM scriptum_comments WHERE id = $1", [id])
    await update(id, erasure)
    const { rows: [after] } = await client.query("SELECT state, removal, removed_at FROM scriptum_comments WHERE id = $1", [id])
    expect(after).toEqual(before)
  }
  const erased = await insert()
  await update(erased, `${removal("erased")}, ${erasure}`)

  const approved = await insert({ state: "approved", first_approved_at: new Date() })
  const removed = await insert()
  await update(removed, removal("withdrawn"))
  const anonymous = await insert()
  await update(anonymous, `${removal("erased")}, ${erasure}`)
  const refused: [string, string][] = [
    [approved, `post_id = '${randomUUID()}'`], [approved, "language = 'es'"], [approved, `parent_id = '${removed}'`], [approved, "created_at = clock_timestamp()"],
    [approved, `on_revision_id = '${randomUUID()}'`], [approved, "first_approved_at = clock_timestamp()"], [approved, "first_approved_at = NULL"], [approved, "body = 'New'"], [approved, "body = NULL"],
    [approved, "display_name = 'New'"], [approved, "request_hash = 'x'"], [approved, "author_id = 'ana'"], [approved, "removal = 'withdrawn'"], [approved, "removed_at = clock_timestamp()"],
    [approved, `${removal("withdrawn")}, state = 'rejected'`], [approved, erasure], [approved, `${removal("withdrawn")}, ${erasure}`], [approved, "author_erased_at = clock_timestamp()"],
    [approved, "request_id = NULL"], [approved, "state = 'spam'"], [approved, removal("deleted")],
    [states, "state = 'pending', first_approved_at = NULL"],
    [removed, "removal = NULL, removed_at = NULL, body = 'x', display_name = 'x', request_hash = 'x'"], [removed, "removal = 'redacted'"], [removed, "removed_at = clock_timestamp()"],
    [removed, "body = 'Back'"], [removed, "state = 'approved', first_approved_at = clock_timestamp()"], [removed, "author_id = NULL"],
    [anonymous, "author_erased_at = clock_timestamp()"], [anonymous, "author_erased_at = NULL"], [anonymous, "author_id = 'leo', request_id = 'r', author_erased_at = NULL"],
  ]
  for (const [id, set] of refused) await expect(update(id, set), set).rejects.toThrow(/scriptum|violates/)
  await expect(client.query("DELETE FROM scriptum_comments WHERE id = $1", [states])).rejects.toThrow(/cannot be deleted/)
})

it("M12: a parent belongs to the same discussion, and a request is unique per author", async () => {
  const { insert, client, ids } = await comments()
  const other = await v060.seed(client, "p")
  const second = await v060.seed(client, "o")
  const parent = await insert({ state: "approved", first_approved_at: new Date() })
  await insert({ parent_id: parent })
  await insert({ parent_id: null })
  for (const place of [{ post_id: second.postId, on_revision_id: second.e1 }, { language: "pt-BR" }, { organization_id: "p", post_id: other.postId, on_revision_id: other.e1 }]) {
    await expect(insert({ parent_id: parent, ...place })).rejects.toMatchObject({ constraint: "scriptum_comments_parent_fkey" })
  }
  await insert({ request_id: "same" })
  await expect(insert({ request_id: "same", post_id: second.postId, on_revision_id: second.e1 })).rejects.toMatchObject({ constraint: "scriptum_comments_request_key" })
  await insert({ request_id: "same", author_id: "bia" })
  expect(ids.org).toBe("o")
})

it("M12: decisions and reports only lose their note and their reporter; every enumeration is closed", async () => {
  const { insert, client } = await comments()
  const comment = await insert()
  const decide = async (values: Record<string, unknown>) => {
    const row = { organization_id: "o", id: randomUUID(), comment_id: comment, origin: "human", actor_id: "mod", decision: "reject", from_state: "pending", to_state: "rejected", reason: "spam", note: "why", ...values }
    const names = Object.keys(row)
    await client.query(`INSERT INTO scriptum_comment_decisions (${names.join(", ")}) VALUES (${names.map((_, index) => `$${index + 1}`).join(", ")})`, Object.values(row))
    return row.id
  }
  const id = await decide({})
  const policy = { origin: "policy", actor_id: null, decision: "approve", from_state: null, to_state: "approved", reason: null }
  await decide(policy)
  for (const values of [
    { reason: null }, { decision: "redact", reason: null }, { origin: "robot" }, { decision: "hide" }, { from_state: "new" }, { to_state: "new" }, { to_state: null }, { reason: "rude" }, { actor_id: null },
    { ...policy, actor_id: "mod" }, { ...policy, from_state: "pending" }, { ...policy, decision: "reject", reason: "spam" }, { ...policy, to_state: "pending" },
  ]) await expect(decide(values), JSON.stringify(values)).rejects.toThrow(/violates/)
  for (const set of ["note = 'other'", "actor_id = 'x'", "reason = 'abuse'", "decision = 'redact'", "created_at = clock_timestamp()"]) {
    await expect(client.query(`UPDATE scriptum_comment_decisions SET ${set} WHERE id = $1`, [id]), set).rejects.toThrow(/immutable|violates/)
  }
  await client.query("UPDATE scriptum_comment_decisions SET note = NULL WHERE id = $1", [id])
  await expect(client.query("UPDATE scriptum_comment_decisions SET note = 'back' WHERE id = $1", [id])).rejects.toThrow(/immutable/)

  const report = randomUUID()
  const insertReport = (reason: string, reporter = "d1", rid: string = randomUUID()) =>
    client.query("INSERT INTO scriptum_comment_reports (organization_id, id, comment_id, reporter_id, reason) VALUES ('o', $1, $2, $3, $4)", [rid, comment, reporter, reason])
  await insertReport("abuse", "d1", report)
  await expect(insertReport("abuse")).rejects.toMatchObject({ constraint: "scriptum_comment_reports_once" })
  await expect(insertReport("boring", "d2")).rejects.toThrow(/violates/)
  for (const set of [`comment_id = '${await insert()}'`, "reason = 'spam'", "created_at = clock_timestamp()", "reporter_id = 'd2'"]) {
    await expect(client.query(`UPDATE scriptum_comment_reports SET ${set} WHERE id = $1`, [report]), set).rejects.toThrow(/immutable/)
  }
  await client.query("UPDATE scriptum_comment_reports SET reporter_id = NULL WHERE id = $1", [report])
  await expect(client.query("UPDATE scriptum_comment_reports SET reporter_id = 'd1' WHERE id = $1", [report])).rejects.toThrow(/immutable/)
  for (const table of ["scriptum_comment_decisions", "scriptum_comment_reports"]) await expect(client.query(`DELETE FROM ${table}`)).rejects.toThrow(/cannot be deleted/)
  await expect(client.query("UPDATE scriptum_comments SET state = 'hidden'")).rejects.toThrow(/violates/)
  await expect(client.query("INSERT INTO scriptum_comment_threads (organization_id, post_id, language, status) SELECT 'o', post_id, 'es', 'locked' FROM scriptum_comments LIMIT 1")).rejects.toThrow(/violates/)
})

it("M12: contributor, bio and credits keep their rules in the database", async () => {
  const { client, ids } = await comments()
  const contributor = async (values: Record<string, unknown> = {}) => {
    const row = { organization_id: "o", id: randomUUID(), name: "Ana", slug: randomUUID(), state: "active", created_by: "ana", ...values }
    const names = Object.keys(row)
    await client.query(`INSERT INTO scriptum_contributors (${names.join(", ")}) VALUES (${names.map((_, index) => `$${index + 1}`).join(", ")})`, Object.values(row))
    return row.id as string
  }
  const id = await contributor({ slug: "ana", actor_id: "ana" })
  await contributor({ created_by: null })
  for (const values of [{ name: null }, { slug: null }, { state: "gone" }, { state: "erased" }, { state: "erased", name: null, slug: null }, { slug: "ana" }, { actor_id: "ana" }, { avatar_media_key: "img/none" }]) {
    await expect(contributor(values), JSON.stringify(values)).rejects.toThrow(/violates/)
  }
  await contributor({ slug: "ana", organization_id: "p" })
  await client.query("INSERT INTO scriptum_contributor_bios (organization_id, contributor_id, language, bio) VALUES ('o', $1, 'en', 'Hi')", [id])
  for (const bio of ["", "x".repeat(20_001)]) await expect(client.query("UPDATE scriptum_contributor_bios SET bio = $1", [bio])).rejects.toThrow(/violates/)
  await client.query("INSERT INTO scriptum_revision_credits VALUES ('o', $1, $2, 'author', 0)", [ids.e1, id])
  await expect(client.query("INSERT INTO scriptum_revision_credits VALUES ('o', $1, $2, 'author', 1)", [ids.e1, id])).rejects.toThrow(/duplicate/)
  await expect(client.query("UPDATE scriptum_revision_credits SET role = 'editor'")).rejects.toThrow(/immutable/)
  await expect(client.query("DELETE FROM scriptum_revision_credits")).rejects.toThrow(/immutable/)
  await client.query("DELETE FROM scriptum_contributor_bios")
  await client.query("UPDATE scriptum_contributors SET state = 'erased', name = NULL, slug = NULL, actor_id = NULL, created_by = NULL WHERE id = $1", [id])
  await contributor({ slug: "ana", actor_id: "ana" })
})

it("Q07: one migration serves both answers: rows are kept anonymous, or deleted only by a transaction that opens the deletion", async () => {
  const { db, client, insert, update } = await comments()
  const parent = await insert({ state: "approved", first_approved_at: new Date() })
  await insert({ parent_id: parent, author_id: "bia" })
  const alone = await insert()
  await client.query("INSERT INTO scriptum_comment_reports (organization_id, id, comment_id, reporter_id, reason) VALUES ('o', $1, $2, 'bia', 'spam')", [randomUUID(), alone])
  await client.query(`INSERT INTO scriptum_comment_decisions (organization_id, id, comment_id, origin, actor_id, decision, from_state, to_state, reason) VALUES ('o', $1, $2, 'human', 'mod', 'reject', 'pending', 'rejected', 'spam')`, [randomUUID(), alone])
  await update(parent, `${removal("erased")}, ${erasure}`)
  await client.query("BEGIN")
  await client.query("SELECT set_config('scriptum.erasure', 'delete', true)")
  for (const table of ["scriptum_comment_reports", "scriptum_comment_decisions"]) await client.query(`DELETE FROM ${table} WHERE comment_id = $1`, [alone])
  await client.query("DELETE FROM scriptum_comments WHERE id = $1", [alone])
  await client.query("COMMIT")
  expect(await db.fresh("SELECT count(*)::int AS n FROM scriptum_comments")).toEqual([{ n: 2 }])
  // The opening ends with its transaction, even on the same connection.
  await expect(client.query("DELETE FROM scriptum_comments WHERE parent_id IS NOT NULL")).rejects.toThrow(/cannot be deleted/)
})
