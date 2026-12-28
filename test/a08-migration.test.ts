import { copyFileSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { getTableConfig } from "drizzle-orm/pg-core"
import { afterEach, expect, it } from "vitest"
import { migrate, migrationsDirectory } from "../src/postgres/index.ts"
import * as schema from "../src/postgres/schema.ts"
import { createTestDatabase, type TestDatabase } from "./support/database.ts"

const cleanup: (() => unknown)[] = []
afterEach(async () => { for (const step of cleanup.splice(0)) await step() })

async function database() {
  const db = await createTestDatabase()
  cleanup.push(() => db.drop())
  return db
}

const shipped = ["0001_editorial_core.sql", "0002_editorial_content.sql", "0003_taxonomy_schedules.sql", "0004_agents.sql", "0005_community.sql", "0006_call_release.sql"]

const scriptumTables = (db: TestDatabase) => db.fresh<{ table_name: string }>(
  "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name LIKE 'scriptum_%' ORDER BY 1",
)

function directory(files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "scriptum-migrations-"))
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  for (const file of readdirSync(migrationsDirectory)) copyFileSync(join(migrationsDirectory, file), join(dir, file))
  for (const [name, sql] of Object.entries(files)) writeFileSync(join(dir, name), sql)
  return dir
}

it("A08: migrates an empty database once, including concurrent runs", async () => {
  const db = await database()
  const results = await Promise.all([migrate(db.pool()), migrate(db.pool())])
  expect(results.map(result => result.applied).sort()).toEqual([[], shipped])
  expect(await migrate(db.pool())).toEqual({ applied: [] })
  expect(await db.fresh("SELECT name FROM scriptum_migrations ORDER BY name")).toEqual(shipped.map(name => ({ name })))
  expect((await scriptumTables(db)).length).toBe(44)
})

it("A08: a failing migration leaves no partial schema and the next run recovers", async () => {
  const db = await database()
  const broken = directory({ "0002_broken.sql": "CREATE TABLE scriptum_partial (id int); SELECT 1 / 0;" })
  await expect(migrate(db.pool(), broken)).rejects.toThrow(/division by zero/)
  expect(await scriptumTables(db)).toEqual([])
  expect(await migrate(db.pool())).toEqual({ applied: shipped })
})

it("A08: an applied migration that changed is refused", async () => {
  const db = await database()
  await migrate(db.pool())
  const changed = directory({})
  writeFileSync(join(changed, "0001_editorial_core.sql"), "-- edited\n")
  await expect(migrate(db.pool(), changed)).rejects.toThrow(/changed after it was applied/)
})

it("A08: the Drizzle schema matches the migrated database and revision content is immutable", async () => {
  const db = await database()
  await migrate(db.pool())
  const columns = await db.fresh<{ table_name: string; column_name: string; is_nullable: string }>(`
    SELECT table_name, column_name, is_nullable FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name LIKE 'scriptum_%' AND table_name <> 'scriptum_migrations'`)
  const actual = columns.map(column => `${column.table_name}.${column.column_name}:${column.is_nullable === "NO"}`).sort()
  const expected = Object.values(schema.tables).flatMap(table => {
    const config = getTableConfig(table)
    const primary = new Set(config.primaryKeys.flatMap(key => key.columns.map(column => column.name)))
    return config.columns.map(column => `${config.name}.${column.name}:${column.notNull || column.primary || primary.has(column.name)}`)
  }).sort()
  expect(actual).toEqual(expected)

  await db.fresh("INSERT INTO scriptum_posts (organization_id, id, created_by) VALUES ('o', '00000000-0000-4000-8000-000000000001', 'a')")
  await db.fresh(`INSERT INTO scriptum_revisions (organization_id, id, post_id, language, state, author_id, title, slug, excerpt, metadata, document)
    VALUES ('o', '00000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000001', 'en', 'draft', 'a', 'T', 't', '', '{}', '{}')`)
  await expect(db.fresh("UPDATE scriptum_revisions SET title = 'Changed'")).rejects.toThrow(/immutable/)
  await db.fresh("UPDATE scriptum_revisions SET state = 'review'")
})
