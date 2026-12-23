import { type CommunityDependencies } from "./dependencies.ts";
import type { CommunityRunner } from "./types.ts";
type Commands = Pick<CommunityRunner, "createContributor" | "updateContributor" | "localizeContributor" | "archiveContributor" | "eraseContributor" | "listContributors" | "getContributor" | "isMediaReferenced">;
export declare function createContributorCommands(deps: CommunityDependencies): Commands;
export {};
