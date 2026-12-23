/** Thrown at start-up, and by `createAuthoringTools`, when the community needs a store that does not have it. */
export class CommunityStoreRequiredError extends Error {
    code = "community_store_required";
    constructor(message = "community_store_required: a CommunityStore capability is required") {
        super(message);
        this.name = "CommunityStoreRequiredError";
    }
}
/** Thrown by a command when `communitySettings` returns settings that the host does not allow; the command has no effect. */
export class CommunitySettingsError extends Error {
    code = "community_settings_invalid";
    issues;
    constructor(issues) {
        super(`Invalid community settings: ${issues.map(({ path, message }) => `${path || "settings"}: ${message}`).join("; ")}`);
        this.name = "CommunitySettingsError";
        this.issues = issues;
    }
}
