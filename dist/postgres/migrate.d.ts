import type pg from "pg";
export declare const migrationsDirectory: string;
export interface MigrationResult {
    applied: string[];
}
export interface MigrateOptions {
    /**
     * Longest wait for each lock inside the migration transaction, in milliseconds; 1..600000, default 5000.
     * On expiry the whole transaction rolls back and `migrate` can be called again. Other sessions are not affected.
     */
    lockTimeoutMs?: number;
}
/**
 * Applies pending SQL migrations in one transaction under an advisory lock.
 * Applied files are verified by checksum and must all still be shipped; any failure leaves no partial schema.
 * Call it explicitly from a deploy step; nothing runs on import.
 */
export declare function migrate(pool: pg.Pool, directory?: string, options?: MigrateOptions): Promise<MigrationResult>;
