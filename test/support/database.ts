import { randomBytes } from "node:crypto"
import pg from "pg"
import { inject } from "vitest"

export interface TestDatabase {
  url: string
  /** Opens an independent pool; every pool is closed by `drop`. */
  pool(): pg.Pool
  /** Runs a query on a brand-new connection, outside every pool. */
  fresh<T extends pg.QueryResultRow>(text: string, values?: unknown[]): Promise<T[]>
  drop(): Promise<void>
}

/** Creates an exclusive database on the disposable server. */
export async function createTestDatabase(): Promise<TestDatabase> {
  const admin = inject("adminUrl")
  const name = `scriptum_test_${randomBytes(6).toString("hex")}`
  const adminClient = new pg.Client({ connectionString: admin })
  await adminClient.connect()
  await adminClient.query(`CREATE DATABASE ${name}`)
  await adminClient.end()
  const url = new URL(admin)
  url.pathname = `/${name}`
  const pools: pg.Pool[] = []
  return {
    url: url.toString(),
    pool() {
      const pool = new pg.Pool({ connectionString: url.toString(), max: 4 })
      pools.push(pool)
      return pool
    },
    async fresh(text, values) {
      const client = new pg.Client({ connectionString: url.toString() })
      await client.connect()
      try {
        return (await client.query(text, values)).rows
      } finally {
        await client.end()
      }
    },
    async drop() {
      await Promise.all(pools.map(pool => pool.end()))
      const client = new pg.Client({ connectionString: admin })
      await client.connect()
      await client.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`)
      await client.end()
    },
  }
}
