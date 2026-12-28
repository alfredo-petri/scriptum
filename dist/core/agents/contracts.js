export const AGENTS_STORE_PRIMITIVES = [
    "insertSkill", "getSkill", "listSkills", "lockSkill", "insertSkillVersion",
    "getSkillVersion", "getLatestSkillVersionNumber", "getSkillVersionByNumber", "insertAgent", "getAgent",
    "listAgents", "lockAgent", "insertAgentVersion", "getAgentVersion",
    "getLatestAgentVersionNumber", "setAgentCurrentVersion", "archiveAgent", "insertAgentProposal",
    "getAgentProposal", "decideAgentProposal", "staleDependentAgentProposals", "getRunMemory",
    "insertRunMemory", "updateRunMemoryRequired", "incrementRunMemoryEpoch", "sealRunMemory",
    "getBudgetScope", "insertBudgetScope", "updateBudgetScope", "getBudgetPeriod", "insertBudgetPeriod",
    "updateBudgetPeriod", "shiftBudgetPeriod", "insertBudgetLedger", "findRunByIntent", "insertRun", "getRun",
    "insertRetentionDecision", "getRetentionDecision", "getRetentionDecisionById",
    "listAgentProposalsByRun", "listRunProposalRefs", "confirmRetentionRemoval", "completeRetentionDecision", "listRunsForRetention", "listRetentionCandidates",
    "updateRun", "incrementRunAttempt", "listRuns", "listRunsForReap", "markRunPurged", "clearRunApprovalArguments",
    "insertRunAttempt", "getRunAttempt", "listRunAttempts", "renewRunAttempt", "endRunAttempt",
    "insertRunStep", "getRunStep", "listRunSteps", "settleRunStep",
    "insertRunToolCall", "getRunToolCall", "listRunToolCalls", "updateRunToolCall",
    "insertApproval", "getApproval", "findApprovalByToolCall", "listRunApprovals", "decideApproval", "cancelPendingApprovals",
    "insertRetentionAttempt", "getCurrentRetentionAttempt", "getLatestRetentionAttemptNumber",
    "supersedeRetentionAttempt", "completeRetentionAttempt", "lockBudgetScope",
    "insertAgentSchedule", "getAgentSchedule", "listAgentSchedules", "updateAgentSchedule",
    "insertAgentScheduleTrigger", "insertAgentScheduleResumption",
];
/** Added in 0.6.0 for schedules. A store without them keeps every other Automation command. */
export const AGENT_SCHEDULER_PRIMITIVES = ["listDueAgentSchedules", "getLatestAgentScheduleTrigger", "listReapItems"];
/** Added in 0.8.0. Without it calls are still allowed, but a result that arrives after a revocation is refused. */
export const CALL_RELEASE_PRIMITIVES = ["markRunToolCallAllowed"];
