import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, expect, it } from "vitest"
import { migrate, migrationsDirectory } from "../src/postgres/index.ts"
import { createTestDatabase } from "./support/database.ts"

const cleanup: (() => unknown)[] = []
afterEach(async () => { for (const step of cleanup.splice(0)) await step() })

function directory(files: Record<string, string>, base = true) {
  const dir = mkdtempSync(join(tmpdir(), "scriptum-migrations-"))
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  if (base) copyFileSync(join(migrationsDirectory, "0001_editorial_core.sql"), join(dir, "0001_editorial_core.sql"))
  for (const [name, sql] of Object.entries(files)) writeFileSync(join(dir, name), sql)
  return dir
}

it("H09: a database migrated by a newer release refuses an older set of migrations without effect", async () => {
  const db = await createTestDatabase()
  cleanup.push(() => db.drop())
  const newer = directory({ "0002_newer.sql": "CREATE TABLE scriptum_newer (id int);" })
  expect(await migrate(db.pool(), newer)).toEqual({ applied: ["0001_editorial_core.sql", "0002_newer.sql"] })

  const older = directory({ "0003_pending.sql": "CREATE TABLE scriptum_pending (id int);" })
  await expect(migrate(db.pool(), older)).rejects.toThrow(/0002_newer\.sql.*not shipped/)
  expect(await db.fresh("SELECT name FROM scriptum_migrations ORDER BY name")).toEqual([
    { name: "0001_editorial_core.sql" }, { name: "0002_newer.sql" },
  ])
  expect(await db.fresh("SELECT to_regclass('scriptum_pending') IS NULL AS absent")).toEqual([{ absent: true }])
})
