import { createHash } from "node:crypto"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import type pg from "pg"

export const migrationsDirectory = join(import.meta.dirname, "..", "..", "migrations")

export interface MigrationResult {
  applied: string[]
}

export interface MigrateOptions {
  /**
   * Longest wait for each lock inside the migration transaction, in milliseconds; 1..600000, default 5000.
   * On expiry the whole transaction rolls back and `migrate` can be called again. Other sessions are not affected.
   */
  lockTimeoutMs?: number
}

/** Two upgrades that an installation with data takes one at a time, with the release of the first one in between. */
const SEPARATE = ["0004_agents.sql", "0005_community.sql"]

/**
 * Applies pending SQL migrations in one transaction under an advisory lock.
 * Applied files are verified by checksum and must all still be shipped; any failure leaves no partial schema.
 * An empty database takes all of them at once; an installation older than 0.5 has to pass by 0.5 or 0.6.
 * Call it explicitly from a deploy step; nothing runs on import.
 */
export async function migrate(pool: pg.Pool, directory = migrationsDirectory, options: MigrateOptions = {}): Promise<MigrationResult> {
  const lockTimeoutMs = options.lockTimeoutMs ?? 5_000
  if (!Number.isInteger(lockTimeoutMs) || lockTimeoutMs < 1 || lockTimeoutMs > 600_000) {
    throw new Error("lockTimeoutMs must be an integer between 1 and 600000 milliseconds")
  }
  const files = readdirSync(directory).filter(file => /^\d{4}_[a-z0-9_]+\.sql$/.test(file)).sort()
  const client = await pool.connect()
  const applied: string[] = []
  try {
    await client.query("BEGIN")
    await client.query(`SET LOCAL lock_timeout = '${lockTimeoutMs}ms'`)
    await client.query("SELECT pg_advisory_xact_lock(hashtext('scriptum.migrate'))")
    await client.query(`CREATE TABLE IF NOT EXISTS scriptum_migrations (
      name text PRIMARY KEY,
      checksum text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT clock_timestamp()
    )`)
    const { rows } = await client.query<{ name: string; checksum: string }>("SELECT name, checksum FROM scriptum_migrations")
    const known = new Map(rows.map(row => [row.name, row.checksum]))
    const missing = [...known.keys()].filter(name => !files.includes(name)).sort()
    if (missing.length > 0) {
      throw new Error(`Migrations ${missing.join(", ")} were applied but are not shipped by this release; deploy a release that includes them or restore a backup`)
    }
    const pending = (file: string) => files.includes(file) && !known.has(file)
    if (known.size > 0 && SEPARATE.every(pending)) {
      throw new Error(`${SEPARATE.join(" and ")} cannot be applied together to an existing installation; run the migrations of release 0.5 or 0.6 first, then these`)
    }
    for (const file of files) {
      const sql = readFileSync(join(directory, file), "utf8")
      const checksum = createHash("sha256").update(sql).digest("hex")
      const recorded = known.get(file)
      if (recorded !== undefined) {
        if (recorded !== checksum) throw new Error(`Migration ${file} changed after it was applied`)
        continue
      }
      await client.query(sql)
      await client.query("INSERT INTO scriptum_migrations (name, checksum) VALUES ($1, $2)", [file, checksum])
      applied.push(file)
    }
    await client.query("COMMIT")
    return { applied }
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {})
    throw error
  } finally {
    client.release()
  }
}
