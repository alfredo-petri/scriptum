import type pg from "pg";
export declare const migrationsDirectory: string;
export interface MigrationResult {
    applied: string[];
}
/**
 * Applies pending SQL migrations in one transaction under an advisory lock.
 * Applied files are verified by checksum and must all still be shipped; any failure leaves no partial schema.
 * Call it explicitly from a deploy step; nothing runs on import.
 */
export interface MigrateOptions {
    /** Session lock timeout in milliseconds for this migration transaction; 1..600000, default 5000. */
    lockTimeoutMs?: number;
}
export declare function migrate(pool: pg.Pool, directory?: string, options?: MigrateOptions): Promise<MigrationResult>;
