import type { RevisionComparison } from "./types.ts";
import type { RevisionRecord } from "./store.ts";
/** Field changes in a fixed order, then a longest-common-subsequence diff of top-level blocks. */
export declare function compareRevisions(from: RevisionRecord, to: RevisionRecord): RevisionComparison;
