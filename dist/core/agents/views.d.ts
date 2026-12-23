import type { Content, JsonObject, ProposalState, RevisionState } from "../types.ts";
import type { EndReason } from "./constants.ts";
import type { AgentRecord, AgentScheduleRecord, ApprovalRecord, RunRecord, RunToolCallRecord } from "./contracts.ts";
import type { RunLimits } from "./lifecycle.ts";
import type { FixedTool, FrozenTool } from "./tools.ts";
/**
 * Structural inputs and results of the Automation commands. The package entry does not export these names in 0.5
 * (spec 004, single export list); consumers get them inferred from `AgentsRunner`.
 */
export type RunState = RunRecord["state"];
export type RunTaskShape = {
    kind: "revision";
    postId: string;
    targetLanguage: string;
    baseRevisionId: string | null;
    readLanguages?: string[];
    input?: JsonObject;
} | {
    kind: "translation";
    postId: string;
    sourceLanguage: string;
    sourceRevisionId: string;
    targetLanguage: string;
    targetBaseRevisionId: string | null;
    input?: JsonObject;
};
/** Task of a schedule: the current revisions are resolved and frozen at every occurrence. */
export type RunTaskTemplate = {
    kind: "revision";
    postId: string;
    targetLanguage: string;
    readLanguages?: string[];
    input?: JsonObject;
} | {
    kind: "translation";
    postId: string;
    sourceLanguage: string;
    targetLanguage: string;
    input?: JsonObject;
};
export interface CreateAgentScheduleInput {
    agentId: string;
    agentVersionId: string;
    task: RunTaskTemplate;
    intervalMinutes: number;
    /** ISO instant with a time zone; every window is a whole number of intervals away from it. */
    startAt: string;
    limits?: Partial<RunLimits>;
}
export interface AgentScheduleSummary {
    scheduleId: string;
    agentId: string;
    agentVersionId: string;
    ownerId: string;
    intervalMinutes: number;
    startAt: Date;
    state: AgentScheduleRecord["state"];
    /** Next window; in the past while the last occurrence keeps failing, `null` unless active. */
    nextRunAt: Date | null;
}
export interface Page<T> {
    items: T[];
    cursor: string | null;
}
export interface AgentSummary {
    agentId: string;
    key: string;
    name: string;
    description: string;
    state: AgentRecord["state"];
    currentVersionId: string | null;
}
export interface AgentVersionDetail {
    agentVersionId: string;
    agentId: string;
    number: number;
    instructions: string;
    skillVersionIds: string[];
    tools: string[];
    autonomy: "supervised" | "propose";
    outputs: string[];
    limits: JsonObject;
    model: {
        capability: string;
    };
    createdAt: Date;
}
export interface SkillSummary {
    skillId: string;
    key: string;
    name: string;
    description: string;
}
export interface SkillVersionDetail {
    skillVersionId: string;
    skillId: string;
    number: number;
    instructions: string;
    requiredTools: string[];
    createdAt: Date;
}
export interface BudgetView {
    agentId: string | null;
    period: string;
    limitMicros: number | null;
    settledMicros: number;
    reservedMicros: number;
}
export interface StartRunInput {
    agentId: string;
    agentVersionId?: string;
    intentId: string;
    task: RunTaskShape;
    limits?: Partial<RunLimits>;
}
export interface StartedRun {
    runId: string;
    state: RunState;
    agentId: string;
    agentVersionId: string;
}
export interface TokenUsage {
    inputTokens: number;
    outputTokens: number;
}
export interface RunDetail {
    runId: string;
    state: RunState;
    endReason: EndReason | null;
    createdAt: Date;
    startedAt: Date | null;
    endedAt: Date | null;
    purgedAt: Date | null;
    agentId: string;
    agentVersionId: string;
    agentVersion: string;
    capability: JsonObject;
    limits: JsonObject;
    attempts: {
        attempt: number;
        executorId: string;
        claimedAt: Date;
        leaseExpiresAt: Date;
        doneAt: Date | null;
        endReason: string | null;
    }[];
    steps: {
        stepIndex: number;
        attempt: number;
        reservedMicros: number;
        costMicros: number | null;
        usage: TokenUsage | null;
        durationMs: number | null;
        finishReason: string | null;
        settledAt: Date | null;
    }[];
    usage: TokenUsage | null;
    /** Exact sum, or null when a persisted value is outside the safe integer range. */
    costMicros: number | null;
    toolCalls: {
        toolCallId: string;
        tool: string;
        argsHash: string;
        situation: RunToolCallRecord["situation"];
        status: RunToolCallRecord["status"];
        bytes: number | null;
        approvalId: string | null;
    }[];
    /** The only place that shows approval arguments; `null` and `hidden` without the task reads or after the purge. */
    approvals: {
        approvalId: string;
        toolCallId: string;
        tool: string;
        effect: ApprovalRecord["effect"];
        state: ApprovalRecord["state"];
        actionable: boolean;
        arguments: JsonObject | null;
        hidden: boolean;
        decidedBy: string | null;
        decidedAt: Date | null;
    }[];
    proposals: {
        proposalId: string;
        kind: "translation" | "revision";
        state: ProposalState;
        decidedBy?: string | null;
        result?: Content;
    }[];
    taskInput: JsonObject | null;
    hidden: boolean;
}
export interface RunSummary {
    runId: string;
    state: RunState;
    endReason: EndReason | null;
    purgedAt: Date | null;
    agentId: string;
    agentVersionId: string;
    agentVersion: string;
    usage: TokenUsage | null;
    costMicros: number | null;
    counters: {
        attempts: number;
        steps: number;
        toolCalls: number;
        approvals: number;
        proposals: number;
    };
}
export interface ListRunsInput {
    cursor?: string | null;
    limit?: number;
    agentId?: string | null;
    agentVersionId?: string | null;
    language?: string;
    state?: RunState;
    endReason?: string;
}
/** Final or current state of the run after a worker write. */
export interface RunOutcome {
    state: RunState;
    endReason: EndReason | null;
}
export interface ClaimedRun {
    snapshot: {
        runId: string;
        attempt: number;
        task: RunTaskShape;
        model: {
            provider: string;
            modelId: string;
            maxOutputTokens: number;
            pricing: {
                inputMicrosPerMillion: number;
                outputMicrosPerMillion: number;
            };
        };
        fixedTools: FixedTool[];
        toolDescriptors: FrozenTool[];
        memoryEpoch: number;
        limits: Pick<RunLimits, "maxSteps" | "maxOutputTokens" | "maxCostMicros" | "maxToolCalls" | "maxAttempts" | "timeoutMs" | "maxRunAgeMs">;
    };
    agentVersion: {
        agentVersionId: string;
        agentId: string;
        number: number;
        instructions: string;
        autonomy: "supervised" | "propose";
        outputs: string[];
    };
    skills: {
        skillVersionId: string;
        skillId: string;
        number: number;
        instructions: string;
        requiredTools: string[];
    }[];
    leaseToken: string;
    attempt: number;
    memoryEpoch: number;
    activeTimeRemainingMs: number;
    progress: {
        nextStepIndex: number;
        /** Last step that its own worker settled: the only one whose saved conversation may be loaded. Always set since 0.6.0. */
        lastSettledStepIndex?: number | null;
        usage: TokenUsage | null;
        costMicros: number | null;
        proposals: {
            proposalId: string;
            kind: "translation" | "revision";
            state: ProposalState;
            toolCallId: string;
        }[];
        /** Every call carries the step that asked for it (since 0.6.0); approved ones still to consume also their frozen `argsCanonical`. */
        toolCalls: {
            toolCallId: string;
            tool: string;
            situation: RunToolCallRecord["situation"];
            status: RunToolCallRecord["status"];
            bytes: number | null;
            stepIndex?: number;
            argsCanonical?: JsonObject;
        }[];
        denied: {
            toolCallId: string;
            reason: "denied";
        }[];
        expired: {
            toolCallId: string;
            reason: "expired";
        }[];
    };
}
export interface LeaseInput {
    runId: string;
    leaseToken: string;
}
export interface RenewedLease {
    leaseExpiresAt: Date;
    activeTimeRemainingMs: number;
}
export interface ReserveStepInput extends LeaseInput {
    stepIndex: number;
    estimatedInputTokens: number;
}
export interface ReservedStep {
    stepIndex: number;
    reservedMicros: number;
    grantedMaxOutputTokens: number;
}
export interface SettleStepInput extends LeaseInput {
    stepIndex: number;
    /** `null` when the provider did not report it: the reserved value is charged. */
    usage: TokenUsage | null;
    durationMs: number;
    finishReason: "stop" | "length" | "content-filter" | "tool-calls" | "error" | "other";
}
export interface SettledStep {
    stepIndex: number;
    costMicros: number | null;
    reservedMicros: number;
    run: RunOutcome;
}
export interface CallRunToolInput extends LeaseInput {
    stepIndex: number;
    toolCallId: string;
    tool: string;
    args?: unknown;
    /** Set when the model sent arguments that are not JSON; the raw text is never sent nor stored. */
    inputError?: unknown;
}
export interface VariantRead {
    language: string;
    current: {
        revisionId: string;
        state: RevisionState;
        content: Content;
    } | null;
    published: {
        revisionId: string;
        content: Content;
        publishedAt: string;
    } | null;
}
export interface ProposedResult {
    proposalId: string;
    operationId?: string;
    state: ProposalState;
    created: boolean;
}
export type RunToolOutcome = {
    kind: "executed";
    toolCallId: string;
    result?: VariantRead | ProposedResult;
    proposalId?: string;
    outcome?: "stale";
} | {
    kind: "allowed";
    toolCallId: string;
    validUntil: Date;
    idempotencyKey: string;
} | {
    kind: "approval_required";
    approvalId: string;
} | {
    kind: "denied";
    reason: "denied" | "expired";
};
export interface RecordToolResultInput extends LeaseInput {
    toolCallId: string;
    status: "ok" | "error" | "timeout";
    bytes: number;
}
export interface RecordedToolResult {
    toolCallId: string;
    status: "ok" | "error" | "timeout";
    bytes: number;
    run: RunOutcome;
}
export interface FinishRunInput extends LeaseInput {
    outcome: "succeeded" | "failed";
    code?: "model_error" | "tool_error" | "invalid_output" | "worker_error" | "tool_changed" | "invalid_input";
}
export interface FinishedRun {
    runId: string;
    state: RunState;
    endReason: EndReason;
}
export interface ReapReport {
    runs: {
        examined: number;
        processed: number;
        skipped: number;
        unavailable: number;
        internal_error: number;
    };
    /** Schedules of archived agents. Always present since 0.6.0; optional so that doubles written for 0.5 still compile. */
    schedules?: {
        examined: number;
        cancelled: number;
        skipped: number;
        unavailable: number;
        internal_error: number;
    };
    cursor: string | null;
}
