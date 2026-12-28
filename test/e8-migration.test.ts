import { copyFileSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, expect, it } from "vitest"
import { migrate, migrationsDirectory } from "../src/postgres/index.ts"
import * as v042 from "./fixtures/writers/0.4.2.ts"
import * as v060 from "./fixtures/writers/0.6.0.ts"
import * as v070 from "./fixtures/writers/0.7.0.ts"
import { createTestDatabase, type TestDatabase } from "./support/database.ts"
import { databaseFacts } from "./support/schema-diff.ts"

const cleanup: (() => unknown)[] = []
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step() })

const files = ["0001_editorial_core.sql", "0002_editorial_content.sql", "0003_taxonomy_schedules.sql", "0004_agents.sql", "0005_community.sql", "0006_call_release.sql"]
const [community, release] = files.slice(4) as [string, string]
/** Migrations of a release, by the number of its last file: 4 is 0.5.0 and 0.6.0, 5 is 0.7.0. */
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
async function seeded(last: number, org = "o") {
  const db = await database(last)
  const client = await session(db)
  return { db, client, ids: await v070.seedRun(client, await v060.seed(client, org)) }
}
const recorded = async (db: TestDatabase) => (await db.fresh<{ name: string }>("SELECT name FROM scriptum_migrations ORDER BY name")).map(row => row.name)
const hasColumn = async (db: TestDatabase) =>
  (await db.fresh("SELECT 1 FROM information_schema.columns WHERE table_name = 'scriptum_run_tool_calls' AND column_name = 'allowed_attempt'")).length === 1
const waitingOn = (db: TestDatabase, table: string) => expect.poll(async () =>
  (await db.fresh("SELECT 1 FROM pg_locks WHERE NOT granted AND relation = $1::regclass", [table])).length, { timeout: 15_000, interval: 10 }).toBeGreaterThan(0)
const rows = (db: TestDatabase, without = "") => db.fresh<{ sums: Record<string, string> }>(`SELECT json_object_agg(name, sum) AS sums FROM (
  SELECT c.relname AS name, md5((xpath('/row/x/text()', query_to_xml(format('SELECT coalesce(string_agg((to_jsonb(t) - ''${without}'')::text, chr(10) ORDER BY (to_jsonb(t) - ''${without}'')::text), '''') AS x FROM %I t', c.relname), false, true, '')))[1]::text) AS sum
  FROM pg_class c WHERE c.relkind = 'r' AND c.relname LIKE 'scriptum\\_%' AND c.relname <> 'scriptum_migrations') s`).then(([row]) => row!.sums)

it("E8: an empty database, 0.7.0 and 0.6.0 reach one schema, and every row stays as it was without a guessed release", async () => {
  const clean = await database(0)
  expect(await migrate(clean.pool())).toEqual({ applied: files })
  const facts = await databaseFacts(text => clean.fresh(text))
  for (const [last, applied] of [[5, [release]], [4, [community, release]]] as const) {
    const { db } = await seeded(last)
    const before = await rows(db, "allowed_attempt")
    expect(await migrate(db.pool())).toEqual({ applied })
    expect(await databaseFacts(text => db.fresh(text))).toEqual(facts)
    expect(await rows(db, "allowed_attempt")).toMatchObject(before)
    expect(await db.fresh("SELECT DISTINCT allowed_attempt FROM scriptum_run_tool_calls")).toEqual([{ allowed_attempt: null }])
    expect(await migrate(db.pool())).toEqual({ applied: [] })
  }
})

it("E8: 0.4 still passes by 0.5 or 0.6, and the migrator of 0.7.0 refuses the new database without effect", async () => {
  const old = await database(3)
  await expect(migrate(old.pool())).rejects.toThrow(/0004_agents\.sql.*0005_community\.sql.*0\.5/)
  expect(await recorded(old)).toEqual(files.slice(0, 3))
  const { db } = await seeded(5)
  await migrate(db.pool())
  const before = [await rows(db), await databaseFacts(text => db.fresh(text))]
  await expect(migrate(db.pool(), shippedUntil(5))).rejects.toThrow(/0006_call_release\.sql.*not shipped/)
  expect([await rows(db), await databaseFacts(text => db.fresh(text))]).toEqual(before)
  expect(await recorded(db)).toEqual(files)
})

it("E8: the migration only locks runs against writers and calls against everybody", async () => {
  const { db, client } = await seeded(5)
  await client.query("BEGIN")
  const { readFileSync } = await import("node:fs")
  await client.query(readFileSync(join(migrationsDirectory, release), "utf8"))
  const { rows: locks } = await client.query(`SELECT relation::regclass::text AS name, array_agg(DISTINCT mode ORDER BY mode) AS modes FROM pg_locks
    WHERE pid = pg_backend_pid() AND locktype = 'relation' AND relation::regclass::text LIKE 'scriptum\\_%' AND relation::regclass::text NOT LIKE '%\\_pkey' GROUP BY 1 ORDER BY 1`)
  expect(locks).toEqual([
    { name: "scriptum_run_tool_calls", modes: ["AccessExclusiveLock"] }, { name: "scriptum_runs", modes: ["ExclusiveLock"] },
  ])
  // A reader of runs goes on; the table of calls was not rewritten.
  expect(await db.fresh("SELECT count(*)::int AS n FROM scriptum_runs")).toEqual([{ n: 1 }])
  await client.query("ROLLBACK")
  expect(await hasColumn(db)).toBe(false)
  const file = "SELECT relfilenode FROM pg_class WHERE relname = 'scriptum_run_tool_calls'"
  const before = await db.fresh(file)
  await migrate(db.pool())
  expect(await db.fresh(file)).toEqual(before)
})

it.each(["scriptum_runs", "scriptum_run_tool_calls"])("E8: a timeout on %s undoes 0005 and 0006 together, and the next call applies both", async table => {
  const { db } = await seeded(4)
  const facts = await databaseFacts(text => db.fresh(text))
  const before = await rows(db)
  const blocker = await session(db)
  await blocker.query("BEGIN")
  // ROW SHARE stops the lock of runs; a plain read is enough to stop the ALTER of the calls.
  await blocker.query(table === "scriptum_runs" ? "SELECT id FROM scriptum_runs FOR UPDATE" : "SELECT count(*) FROM scriptum_run_tool_calls")
  await expect(migrate(db.pool(), undefined, { lockTimeoutMs: 300 })).rejects.toMatchObject({ code: "55P03" })
  expect(await recorded(db)).toEqual(files.slice(0, 4))
  expect(await databaseFacts(text => db.fresh(text))).toEqual(facts)
  expect(await rows(db)).toEqual(before)
  await blocker.query("COMMIT")
  expect(await migrate(db.pool(), undefined, { lockTimeoutMs: 300 })).toEqual({ applied: [community, release] })
})

/** Each delegated writer of 0.7.0 before the migration, behind it, and against 0005 and 0006 in one call. */
it.each(Object.keys(v070.writers))("E8: 0006 and %s wait for each other without a deadlock, in both orders", async name => {
  const writer = v070.writers[name]!
  for (const [last, applied] of [[5, [release]], [4, [community, release]]] as const) for (const order of ["writer first", "migration first"] as const) {
    const { db, client, ids } = await seeded(last)
    // Another run of the organization, whose worker ends it in the opposite order of budget and calls.
    const other = await session(db)
    const sibling = await v070.seedRun(client, ids)
    await client.query("BEGIN")
    if (order === "writer first") {
      await writer.lock(client, ids)
      await other.query("BEGIN")
      await v070.writers["finishRun with an open step"]!.lock(other, sibling)
      const migrating = migrate(db.pool(), undefined, { lockTimeoutMs: 20_000 })
      await waitingOn(db, "scriptum_runs")
      await writer.write(client, ids)
      await client.query("COMMIT")
      await v070.writers["finishRun with an open step"]!.write(other, sibling)
      await other.query("COMMIT")
      expect(await migrating).toEqual({ applied })
    } else {
      // An open reader of the calls stops the migration at its last lock, when it already holds the others.
      await other.query("BEGIN")
      await other.query("SELECT count(*) FROM scriptum_run_tool_calls")
      const migrating = migrate(db.pool(), undefined, { lockTimeoutMs: 20_000 })
      await waitingOn(db, "scriptum_run_tool_calls")
      let locked = false
      const writing = writer.lock(client, ids).then(async () => { locked = true; await writer.write(client, ids); await client.query("COMMIT") })
      await waitingOn(db, "scriptum_runs")
      expect(locked).toBe(false)
      await other.query("COMMIT")
      expect(await migrating).toEqual({ applied })
      await writing
    }
  }
}, 90_000)

it("E8: every older writer keeps working after 0006, and none of them erases or changes a release written by 0.8.0", async () => {
  const { db, client, ids } = await seeded(5)
  await migrate(db.pool())
  for (const [name, writer] of Object.entries(v070.writers)) {
    const run = await v070.seedRun(client, ids)
    await db.fresh("UPDATE scriptum_run_tool_calls SET allowed_attempt = 1 WHERE run_id = $1 AND tool_call_id IN ('allowed', 'approved')", [run.runId])
    await client.query("BEGIN")
    await writer.lock(client, run)
    await writer.write(client, run)
    await client.query("COMMIT")
    const calls = await db.fresh<{ id: string; attempt: number | null }>("SELECT tool_call_id AS id, allowed_attempt AS attempt FROM scriptum_run_tool_calls WHERE run_id = $1", [run.runId])
    expect(Object.fromEntries(calls.map(({ id, attempt }) => [id, attempt])), name).toEqual({ allowed: 1, approved: 1, pending: null, ...(name === "callRunTool, new call" ? { new: null } : {}) })
  }
  for (const [name, writer] of Object.entries(v060.writers)) {
    const seed: v042.Ids = await v060.seed(client, name)
    await client.query("BEGIN")
    await writer.lock(client, seed)
    await writer.write(client, seed)
    await client.query("COMMIT")
  }
})

it("E8: the database only lets a release move to a later attempt, and freezes it with the result", async () => {
  const { db, ids } = await seeded(5)
  await migrate(db.pool())
  const set = (values: string) => db.fresh(`UPDATE scriptum_run_tool_calls SET ${values} WHERE run_id = $1 AND tool_call_id = 'allowed'`, [ids.runId])
  for (const first of ["0", "-1"]) await expect(set(`allowed_attempt = ${first}`)).rejects.toThrow(/release/)
  await set("allowed_attempt = 1")
  await set("allowed_attempt = 1, updated_at = clock_timestamp()")
  await set("allowed_attempt = 3")
  for (const wrong of ["NULL", "2"]) await expect(set(`allowed_attempt = ${wrong}`)).rejects.toThrow(/release/)
  await expect(set("tool = 'other'")).rejects.toThrow(/identity is immutable/)
  await set("situation = 'executed', status = 'ok', bytes = 1")
  await expect(set("allowed_attempt = 4")).rejects.toThrow(/release/)
  await expect(set("bytes = 2")).rejects.toThrow(/recorded tool result is immutable/)
  await expect(db.fresh("DELETE FROM scriptum_run_tool_calls WHERE run_id = $1", [ids.runId])).rejects.toThrow(/cannot be deleted/)
  expect(await db.fresh("SELECT allowed_attempt, status FROM scriptum_run_tool_calls WHERE run_id = $1 AND tool_call_id = 'allowed'", [ids.runId])).toEqual([{ allowed_attempt: 3, status: "ok" }])
})
