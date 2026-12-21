import type pg from "pg"
import type { Store } from "../core/store.ts"

export interface PostgresStoreOptions {
  pool: pg.Pool
}

export function createPostgresStore(_options: PostgresStoreOptions): Store {
  return {
    transaction: () => Promise.reject(new Error("Not implemented: PostgreSQL store")),
  }
}

/** Applies pending migrations explicitly. Never runs on import. */
export async function migrate(_pool: pg.Pool): Promise<{ applied: string[] }> {
  throw new Error("Not implemented: migrate")
}
