/** Startup errors for the optional Automation capability (spec 004, R11). */
export declare class AgentsStoreRequiredError extends Error {
    readonly code: "agents_store_required";
    constructor(message?: string);
}
export declare class AgentsRetentionRequiredError extends Error {
    readonly code: "agents_retention_required";
    constructor(message?: string);
}
export type AgentsCapabilityErrorCode = "agents_capability_missing" | "agent_scheduler_capability_missing" | "schedules_requires_agents";
export declare class AgentsCapabilityError extends Error {
    readonly code: AgentsCapabilityErrorCode;
    constructor(code: AgentsCapabilityErrorCode, message?: AgentsCapabilityErrorCode);
}
