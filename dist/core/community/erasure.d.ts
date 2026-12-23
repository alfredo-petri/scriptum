import { type CommunityDependencies } from "./dependencies.ts";
import type { CommunityRunner } from "./types.ts";
export declare function createErasureCommands(deps: CommunityDependencies & {
    eraseBatch: number;
}): Pick<CommunityRunner, "eraseCommenter">;
