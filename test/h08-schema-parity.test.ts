import { afterAll, beforeAll, expect, it } from "vitest"
import { migrate } from "../src/postgres/index.ts"
import * as schema from "../src/postgres/schema.ts"
import { createTestDatabase, type TestDatabase } from "./support/database.ts"
import { databaseFacts, drizzleFacts } from "./support/schema-diff.ts"

let db: TestDatabase
beforeAll(async () => {
  db = await createTestDatabase()
  await migrate(db.pool())
})
afterAll(async () => { await db?.drop() })

it("H08: the Drizzle schema matches types, defaults, keys, foreign keys, checks and indexes of the migrated database", async () => {
  expect(drizzleFacts(schema.tables)).toEqual(await databaseFacts(text => db.fresh(text)))
})

const mutations = {
  type: "ALTER TABLE scriptum_revisions ALTER COLUMN slug TYPE varchar(200)",
  nullability: "ALTER TABLE scriptum_revisions ALTER COLUMN excerpt DROP NOT NULL",
  default: "ALTER TABLE scriptum_posts ALTER COLUMN created_at SET DEFAULT now()",
  unique: "ALTER TABLE scriptum_publications DROP CONSTRAINT scriptum_publications_organization_id_language_slug_key",
  foreignKey: "ALTER TABLE scriptum_variants DROP CONSTRAINT scriptum_variants_organization_id_current_revision_id_fkey",
  check: "ALTER TABLE scriptum_proposals DROP CONSTRAINT scriptum_proposals_state_check",
  checkValues: `ALTER TABLE scriptum_proposals DROP CONSTRAINT scriptum_proposals_state_check,
    ADD CONSTRAINT scriptum_proposals_state_check CHECK (state IN ('pending', 'accepted', 'rejected'))`,
  index: "DROP INDEX scriptum_proposals_pending",
  partial: "DROP INDEX scriptum_proposals_pending; CREATE INDEX scriptum_proposals_pending ON scriptum_proposals (organization_id, post_id)",
  column: "ALTER TABLE scriptum_events ADD COLUMN extra text",
}

it.each(Object.entries(mutations))("H08: the parity check detects a mutated %s", async (_, mutation) => {
  const client = await db.pool().connect()
  try {
    await client.query("BEGIN")
    await client.query(mutation)
    const facts = await databaseFacts(async text => (await client.query(text)).rows)
    expect(facts).not.toEqual(drizzleFacts(schema.tables))
  } finally {
    await client.query("ROLLBACK")
    client.release()
  }
})
