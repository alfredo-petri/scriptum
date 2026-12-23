import type { NodePgDatabase } from "drizzle-orm/node-postgres"

export type Database = NodePgDatabase<Record<string, never>>
export type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0]

export function isUniqueViolation(error: unknown, constraint: string): boolean {
  for (let current: unknown = error; current; current = (current as { cause?: unknown }).cause) {
    const candidate = current as { code?: string; constraint?: string }
    if (candidate.code === "23505" && candidate.constraint === constraint) return true
  }
  return false
}
