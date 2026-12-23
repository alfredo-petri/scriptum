/** Startup errors for the optional Automation capability (spec 004, R11). */
export class AgentsStoreRequiredError extends Error {
  readonly code = "agents_store_required" as const
  constructor(message = "agents_store_required: an AgentsStore capability is required") {
    super(message)
    this.name = "AgentsStoreRequiredError"
  }
}

export class AgentsRetentionRequiredError extends Error {
  readonly code = "agents_retention_required" as const
  constructor(message = "agents_retention_required: retention is mandatory with AgentsStore") {
    super(message)
    this.name = "AgentsRetentionRequiredError"
  }
}

export type AgentsCapabilityErrorCode =
  | "agents_capability_missing"
  | "agent_scheduler_capability_missing"
  | "schedules_requires_agents"

export class AgentsCapabilityError extends Error {
  readonly code: AgentsCapabilityErrorCode
  constructor(code: AgentsCapabilityErrorCode, message = code) {
    super(message)
    this.name = "AgentsCapabilityError"
    this.code = code
  }
}
