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
