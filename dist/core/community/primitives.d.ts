import type { Store, StoreTransaction } from "../store.ts";
import { type CommunityStore, type CommunityStoreTransaction } from "./types.ts";
/** Names that the mark of a community store lists, exactly. */
type Primitive = Exclude<keyof CommunityStoreTransaction, keyof StoreTransaction>;
export declare const COMMUNITY_STORE_PRIMITIVES: Primitive[];
/** The store as a community store, or null when its mark, version, list or transaction is not exactly the supported one. */
export declare function validCommunityStore(store: Store): CommunityStore | null;
export {};
