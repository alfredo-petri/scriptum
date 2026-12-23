/** Startup errors for the optional Automation capability (spec 004, R11). */
export class AgentsStoreRequiredError extends Error {
    code = "agents_store_required";
    constructor(message = "agents_store_required: an AgentsStore capability is required") {
        super(message);
        this.name = "AgentsStoreRequiredError";
    }
}
export class AgentsRetentionRequiredError extends Error {
    code = "agents_retention_required";
    constructor(message = "agents_retention_required: retention is mandatory with AgentsStore") {
        super(message);
        this.name = "AgentsRetentionRequiredError";
    }
}
export class AgentsCapabilityError extends Error {
    code;
    constructor(code, message = code) {
        super(message);
        this.name = "AgentsCapabilityError";
        this.code = code;
    }
}
