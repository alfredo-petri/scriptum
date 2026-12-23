import type { Issue } from "../types.ts";
/** Thrown at start-up, and by `createAuthoringTools`, when the community needs a store that does not have it. */
export declare class CommunityStoreRequiredError extends Error {
    readonly code: "community_store_required";
    constructor(message?: string);
}
/** Thrown by a command when `communitySettings` returns settings that the host does not allow; the command has no effect. */
export declare class CommunitySettingsError extends Error {
    readonly code: "community_settings_invalid";
    readonly issues: Issue[];
    constructor(issues: Issue[]);
}
