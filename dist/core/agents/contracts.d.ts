import type { Content, JsonObject, ProposalState, TranslationUsage } from "../types.ts";
import type { EndReason } from "./constants.ts";
/** Internal persistence records of the Automation context. Only AgentProposalRecord is re-exported publicly. */
export interface AgentProposalRecord {
    id: string;
    kind: "translation" | "revision";
    operationId: string | null;
    postId: string;
    sourceLanguage: string | null;
    sourceRevisionId: string | null;
    targetLanguage: string;
    targetBaseRevisionId: string | null;
    agentVersion: string;
    agentId: string | null;
    agentVersionId: string | null;
    runId: string | null;
    toolCallId: string | null;
    executorId: string;
    state: ProposalState;
    mediaKeys: string[] | null;
    result: Content;
    usage: TranslationUsage | null;
    decidedBy: string | null;
    acceptedRevisionId: string | null;
}
export interface SkillRecord {
    id: string;
    key: string;
    name: string;
    description: string;
    createdBy: string;
    createdAt: Date;
}
export interface SkillVersionRecord {
    id: string;
    skillId: string;
    number: number;
    instructions: string;
    requiredTools: string[];
    createdBy: string;
    createdAt: Date;
}
export interface AgentRecord {
    id: string;
    key: string;
    name: string;
    description: string;
    state: "active" | "archived";
    currentVersionId: string | null;
    createdBy: string;
    createdAt: Date;
}
export interface AgentVersionRecord {
    id: string;
    agentId: string;
    number: number;
    instructions: string;
    model: JsonObject;
    tools: JsonObject[];
    autonomy: "supervised" | "propose";
    outputs: string[];
    limits: JsonObject;
    skillVersionIds: string[];
    createdBy: string;
    createdAt: Date;
}
export interface RunRecord {
    id: string;
    intentId: string;
    intentPayloadHash: string;
    delegatorId: string;
    delegationId: string | null;
    agentId: string;
    agentVersionId: string;
    agentVersion: string;
    capability: JsonObject;
    limits: JsonObject;
    skills: JsonObject[];
    fixedTools: string[];
    toolDescriptors: JsonObject[];
    state: "queued" | "running" | "awaiting_approval" | "succeeded" | "failed" | "cancelled";
    endReason: EndReason | null;
    currentAttempt: number;
    taskKind: "revision" | "translation";
    postId: string;
    sourceLanguage: string | null;
    targetLanguage: string;
    readLanguages: string[];
    taskInput: JsonObject | null;
    createdAt: Date;
    startedAt: Date | null;
    endedAt: Date | null;
    purgedAt: Date | null;
    activeMs: number;
    activeSince: Date | null;
    leaseHash: string | null;
    leaseExpiresAt: Date | null;
}
export interface RunAttemptRecord {
    runId: string;
    attempt: number;
    leaseHash: string;
    executorId: string;
    claimedAt: Date;
    /** Lease granted at claim; every worker write extends the lease by it. */
    leaseMs: number;
    leaseExpiresAt: Date;
    endedAt: Date | null;
    endReason: string | null;
}
export interface RunStepRecord {
    runId: string;
    stepIndex: number;
    attempt: number;
    estimatedInputTokens: number;
    grantedMaxOutputTokens: number;
    reservedMicros: number;
    costMicros: number | null;
    inputTokens: number | null;
    outputTokens: number | null;
    durationMs: number | null;
    finishReason: string | null;
    settledAt: Date | null;
    createdAt: Date;
}
export interface RunToolCallRecord {
    runId: string;
    toolCallId: string;
    tool: string;
    /** Step that asked for the call; approved calls are consumed later with the same index. */
    stepIndex: number;
    argsHash: string;
    situation: "pending" | "approved" | "allowed" | "executed" | "denied" | "expired" | "cancelled" | "invalid_input";
    status: "ok" | "error" | "timeout" | null;
    bytes: number | null;
    createdAt: Date;
    updatedAt: Date;
    /** Last attempt in which `callRunTool` allowed the call. Absent in a store without `markRunToolCallAllowed`. */
    allowedAttempt?: number | null;
}
export interface ApprovalRecord {
    id: string;
    runId: string;
    toolCallId: string;
    tool: string;
    effect: "read" | "external" | "propose";
    arguments: JsonObject | null;
    state: "pending" | "approved" | "denied" | "expired" | "cancelled";
    decidedBy: string | null;
    decidedAt: Date | null;
    expiresAt: Date | null;
    createdAt: Date;
}
export interface RetentionAttemptRecord {
    attemptId: string;
    runId: string;
    decisionId: string;
    attempt: number;
    tokenHash: string;
    claimedAt: Date;
    attemptExpiresAt: Date;
    supersededAt: Date | null;
    doneAt: Date | null;
}
export interface AgentScheduleRecord {
    id: string;
    agentId: string;
    agentVersionId: string;
    ownerId: string;
    taskInput: JsonObject | null;
    taskKind: "revision" | "translation";
    postId: string;
    sourceLanguage: string | null;
    targetLanguage: string;
    readLanguages: string[];
    intervalMinutes: number;
    anchorAt: Date;
    startAt: Date;
    nextRunAt: Date | null;
    limits: JsonObject;
    state: "active" | "suspended" | "cancelled";
    suspensionReason: string | null;
    createdAt: Date;
    updatedAt: Date;
    cancelledAt: Date | null;
}
export interface RunPatch {
    state?: RunRecord["state"];
    endReason?: EndReason | null;
    delegationId?: string;
    currentAttempt?: number;
    startedAt?: Date | null;
    endedAt?: Date | null;
    purgedAt?: Date | null;
    taskInput?: null;
    activeMs?: number;
    activeSince?: Date | null;
    leaseHash?: string | null;
    leaseExpiresAt?: Date | null;
}
export interface RunCursorRecord extends RunRecord {
    runKey: string;
}
export interface OrganizationRunRecord extends RunRecord {
    organizationId: string;
}
export interface RetentionCandidateRecord extends RunRecord {
    retentionKey: string;
}
export interface RunMemoryRecord {
    required: boolean;
    epoch: number;
    sealedAt: Date | null;
    updatedAt: Date;
}
export interface BudgetScopeRecord {
    id: number;
    agentId: string | null;
    limitMicros: number | null;
    updatedAt: Date;
}
export interface BudgetPeriodRecord {
    id: number;
    agentId: string | null;
    period: string;
    limitMicros: number | null;
    settledMicros: number;
    reservedMicros: number;
    updatedAt: Date;
}
export interface RetentionDecisionRecord {
    decisionId: string;
    runId: string;
    trigger: "manual" | "automatic";
    actorId: string | null;
    policyVersion: number | null;
    decidedAt: Date;
    removeRequired: boolean;
    fenceEpoch: number | null;
    removeConfirmedAt: Date | null;
    state: "authorized" | "completed";
    completedAt: Date | null;
}
export declare const AGENTS_STORE_PRIMITIVES: readonly ["insertSkill", "getSkill", "listSkills", "lockSkill", "insertSkillVersion", "getSkillVersion", "getLatestSkillVersionNumber", "getSkillVersionByNumber", "insertAgent", "getAgent", "listAgents", "lockAgent", "insertAgentVersion", "getAgentVersion", "getLatestAgentVersionNumber", "setAgentCurrentVersion", "archiveAgent", "insertAgentProposal", "getAgentProposal", "decideAgentProposal", "staleDependentAgentProposals", "getRunMemory", "insertRunMemory", "updateRunMemoryRequired", "incrementRunMemoryEpoch", "sealRunMemory", "getBudgetScope", "insertBudgetScope", "updateBudgetScope", "getBudgetPeriod", "insertBudgetPeriod", "updateBudgetPeriod", "shiftBudgetPeriod", "insertBudgetLedger", "findRunByIntent", "insertRun", "getRun", "insertRetentionDecision", "getRetentionDecision", "getRetentionDecisionById", "listAgentProposalsByRun", "listRunProposalRefs", "confirmRetentionRemoval", "completeRetentionDecision", "listRunsForRetention", "listRetentionCandidates", "updateRun", "incrementRunAttempt", "listRuns", "listRunsForReap", "markRunPurged", "clearRunApprovalArguments", "insertRunAttempt", "getRunAttempt", "listRunAttempts", "renewRunAttempt", "endRunAttempt", "insertRunStep", "getRunStep", "listRunSteps", "settleRunStep", "insertRunToolCall", "getRunToolCall", "listRunToolCalls", "updateRunToolCall", "insertApproval", "getApproval", "findApprovalByToolCall", "listRunApprovals", "decideApproval", "cancelPendingApprovals", "insertRetentionAttempt", "getCurrentRetentionAttempt", "getLatestRetentionAttemptNumber", "supersedeRetentionAttempt", "completeRetentionAttempt", "lockBudgetScope", "insertAgentSchedule", "getAgentSchedule", "listAgentSchedules", "updateAgentSchedule", "insertAgentScheduleTrigger", "insertAgentScheduleResumption"];
/** Added in 0.6.0 for schedules. A store without them keeps every other Automation command. */
export declare const AGENT_SCHEDULER_PRIMITIVES: readonly ["listDueAgentSchedules", "getLatestAgentScheduleTrigger", "listReapItems"];
/** Added in 0.8.0. Without it calls are still allowed, but a result that arrives after a revocation is refused. */
export declare const CALL_RELEASE_PRIMITIVES: readonly ["markRunToolCallAllowed"];
/** One item of the `reapRuns` rotation, ordered by organization, kind (`run` before `schedule`) and ID. */
export interface ReapItemRecord {
    organizationId: string;
    kind: "run" | "schedule";
    id: string;
    agentId: string;
}
