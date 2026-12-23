import type { CommunityStoreTransaction } from "../core/community/types.ts";
import type { StoreTransaction } from "../core/store.ts";
import { type Transaction } from "./transaction.ts";
type Community = Omit<CommunityStoreTransaction, keyof StoreTransaction>;
export declare function communityPrimitives(tx: Transaction): Community;
export {};
