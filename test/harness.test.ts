import { afterAll, beforeAll, expect, it } from "vitest"
import { createTestDatabase, type TestDatabase } from "./support/database.ts"

let db: TestDatabase
beforeAll(async () => { db = await createTestDatabase() })
afterAll(async () => { await db.drop() })

it("runs against an exclusive real PostgreSQL database", async () => {
  const [row] = await db.fresh<{ name: string; version: number }>(
    "SELECT current_database() AS name, current_setting('server_version_num')::int AS version",
  )
  expect(row?.name).toMatch(/^scriptum_test_/)
  expect(row?.version).toBeGreaterThanOrEqual(160000)
})

it("drop closes every pooled connection before dropping the database", async () => {
  const other = await createTestDatabase()
  const pool = other.pool()
  const ended: boolean[] = []
  const errors: unknown[] = []
  pool.on("error", error => { errors.push(error) })
  pool.on("connect", client => { const index = ended.push(false) - 1; client.on("end", () => { ended[index] = true }) })
  const clients = await Promise.all([pool.connect(), pool.connect(), pool.connect()])
  for (const client of clients) client.release()
  await other.drop()
  expect(ended).toEqual([true, true, true])
  expect(errors).toEqual([])
})
