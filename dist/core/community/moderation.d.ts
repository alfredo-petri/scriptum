import { type CommunityDependencies } from "./dependencies.ts";
import type { CommunityRunner } from "./types.ts";
type Commands = Pick<CommunityRunner, "moderateComment" | "redactComment" | "listModerationQueue" | "getCommentHistory">;
export declare function createModerationCommands(deps: CommunityDependencies): Commands;
export {};
