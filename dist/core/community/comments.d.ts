import { type CommunityDependencies } from "./dependencies.ts";
import type { CommentOwnItem, CommentRecord, CommunityRunner } from "./types.ts";
type Commands = Pick<CommunityRunner, "setCommentThread" | "createComment" | "withdrawComment" | "listComments" | "listMyComments" | "reportComment">;
export declare const ownItem: (row: CommentRecord) => CommentOwnItem;
export declare function createCommentCommands(deps: CommunityDependencies): Commands;
export {};
