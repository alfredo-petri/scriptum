import type pg from "pg";
import { type AgentsStore } from "../core/types.ts";
import { type CommunityStore } from "../core/community/types.ts";
import type { Store } from "../core/store.ts";
export interface PostgresStoreOptions {
    /** Pool owned by the host; Scriptum never closes it. */
    pool: pg.Pool;
}
export declare function createPostgresStore(options: PostgresStoreOptions): Store & AgentsStore & CommunityStore;
