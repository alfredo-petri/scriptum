import type { NodePgDatabase } from "drizzle-orm/node-postgres";
export type Database = NodePgDatabase<Record<string, never>>;
export type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
export declare function isUniqueViolation(error: unknown, constraint: string): boolean;
