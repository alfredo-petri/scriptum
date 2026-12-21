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

/**
 * Ends a pool and waits until every client's socket is closed. `pool.end()` resolves as soon as clients leave
 * the pool, before they disconnect; a `DROP DATABASE … WITH (FORCE)` issued then terminates them (57P01), and
 * the pool re-emits that error with no listener, which fails the run as an unhandled error.
 */
export function trackPool(pool: {
  on(event: "connect" | "remove", listener: (client: pg.PoolClient) => void): unknown
  end(): Promise<void>
}, timeoutMs = 10_000) {
  const connected = new Set<pg.PoolClient>()
  const drained = Promise.withResolvers<void>()
  let ended = false
  pool.on("connect", client => connected.add(client))
  pool.on("remove", client => {
    connected.delete(client)
    if (ended && !connected.size) drained.resolve()
  })
  return async () => {
    let timer: NodeJS.Timeout | undefined
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Pool teardown exceeded ${timeoutMs} ms: ${connected.size} client(s) still connected`)), timeoutMs)
    })
    try {
      await Promise.race([pool.end(), deadline])
      ended = true
      if (connected.size) await Promise.race([drained.promise, deadline])
    } finally { clearTimeout(timer) }
  }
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
  const pools: Array<() => Promise<void>> = []
  return {
    url: url.toString(),
    pool() {
      const pool = new pg.Pool({ connectionString: url.toString(), max: 4 })
      pools.push(trackPool(pool))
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
      await Promise.all(pools.map(close => close()))
      const client = new pg.Client({ connectionString: admin })
      await client.connect()
      await client.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`)
      await client.end()
    },
  }
}
