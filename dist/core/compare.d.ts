import type { JsonValue, RevisionComparison } from "./types.ts";
import type { RevisionRecord } from "./store.ts";
/** Top-level blocks: `content` of a Tiptap document, `blocks` of a host document, or the whole document. */
export declare function topLevel(document: JsonValue): JsonValue[];
/** Field changes in a fixed order, then a longest-common-subsequence diff of top-level blocks. */
export declare function compareRevisions(from: RevisionRecord, to: RevisionRecord): RevisionComparison;
