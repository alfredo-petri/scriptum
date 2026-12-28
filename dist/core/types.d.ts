import type { StoreTransaction } from "./store.ts";
import type { AgentProposalRecord, AgentRecord, AgentVersionRecord, ApprovalRecord, AgentScheduleRecord, BudgetPeriodRecord, BudgetScopeRecord, OrganizationRunRecord, ReapItemRecord, RetentionAttemptRecord, RetentionCandidateRecord, RetentionDecisionRecord, RunAttemptRecord, RunCursorRecord, RunMemoryRecord, RunPatch, RunRecord, RunStepRecord, RunToolCallRecord, SkillRecord, SkillVersionRecord } from "./agents/contracts.ts";
import type { RunLimits } from "./agents/lifecycle.ts";
import type { AgentScheduleSummary, AgentSummary, AgentVersionDetail, BudgetView, CallRunToolInput, ClaimedRun, CreateAgentScheduleInput, FinishedRun, FinishRunInput, LeaseInput, ListRunsInput, Page, ReapReport, RecordedToolResult, RecordToolResultInput, RenewedLease, ReservedStep, ReserveStepInput, RunDetail, RunSummary, RunToolOutcome, SettledStep, SettleStepInput, SkillSummary, SkillVersionDetail, StartedRun, StartRunInput } from "./agents/views.ts";
export type { AgentProposalRecord } from "./agents/contracts.ts";
export type JsonValue = string | number | boolean | null | JsonValue[] | {
    [key: string]: JsonValue;
};
export type JsonObject = {
    [key: string]: JsonValue;
};
export interface Actor {
    id: string;
    kind: "human" | "agent";
}
/** Trusted context supplied by the host after authentication, never by the payload. */
export interface Context {
    organizationId: string;
    actor: Actor;
    /** Required when an agent executes on behalf of the operation's delegator. */
    delegationId?: string;
}
export type ErrorCode = "invalid_input" | "access_denied" | "not_found" | "conflict" | "key_conflict" | "stale" | "unavailable";
export interface Issue {
    path: string;
    message: string;
}
export interface ScriptumError {
    code: ErrorCode;
    message: string;
    retryable: boolean;
    issues?: Issue[];
    /** Closed conflict/access-denied reason (spec 004); absent for legacy errors. */
    reason?: string;
}
export type Result<T> = {
    ok: true;
    value: T;
} | {
    ok: false;
    error: ScriptumError;
};
export type RevisionState = "draft" | "review" | "approved" | "published";
export type ProposalState = "pending" | "accepted" | "rejected" | "stale";
export type OperationStatus = "requested" | "completed";
export type PolicyAction = "post.create" | "revision.read" | "revision.edit" | "revision.submit" | "revision.approve" | "publication.unpublish" | "publication.schedule" | "publication.publish" | "publication.read" | "source.read" | "translation.request" | "translation.complete" | "proposal.read" | "proposal.decide" | "media.register" | "media.read" | "taxonomy.manage" | "taxonomy.read" | "agent.read" | "agent.manage" | "agent.run" | "agent.schedule" | "run.read" | "run.cancel" | "run.approve" | "run.execute" | "run.purge" | "revision.propose" | "budget.read" | "budget.manage" | "contributor.manage" | "contributor.read" | "comment.create" | "comment.publish" | "comment.read" | "comment.report" | "comment.moderate" | "comment.withdraw" | "comment.read.own";
/** Language sent to the policy for organization-wide resources such as media; never an enabled language. */
export declare const ANY_LANGUAGE = "*";
export type Principal = {
    type: "actor";
    id: string;
    kind: Actor["kind"];
} | {
    type: "executor";
    id: string;
} | {
    type: "delegation";
    id: string;
    delegatorId: string;
    executorId: string;
};
export interface AuthorizationRequest {
    organizationId: string;
    principal: Principal;
    action: PolicyAction;
    language: string;
    postId?: string;
    /** Policy version read by Scriptum before asking; the decision must reflect at least this version. */
    policyVersion: number;
    /** Optional Automation scope fields (additive emenda Q29). */
    agentId?: string;
    agentVersionId?: string;
    runId?: string;
}
/** Host authority. Called once per principal; delegated work needs every principal allowed. */
export interface PolicyPort {
    authorize(request: AuthorizationRequest): boolean | Promise<boolean>;
}
/** Subset of Standard Schema v1, so any compatible validator (for example Zod 4) can describe blocks. */
export interface BlockSchema {
    readonly "~standard": {
        readonly version: 1;
        readonly vendor: string;
        readonly validate: (value: unknown) => BlockSchemaResult | Promise<BlockSchemaResult>;
    };
}
export type BlockSchemaResult = {
    readonly value: unknown;
    readonly issues?: undefined;
} | {
    readonly issues: ReadonlyArray<{
        readonly message: string;
        readonly path?: ReadonlyArray<PropertyKey | {
            readonly key: PropertyKey;
        }> | undefined;
    }>;
};
export interface ScheduleRecord extends PublishInput {
    id: string;
    organizationId: string;
    actorId: string;
    publishAt: Date;
    state: "scheduled" | "executed" | "cancelled" | "failed";
}
export type DueItemResult = DueOutcome | "internal_error";
export interface DueItemReport {
    result: DueItemResult;
    durationMs: number;
    policyAttempts: number;
    failureCode?: "access_denied" | "conflict";
}
/** Canonical UTC instant with six fractional digits: YYYY-MM-DDTHH:MM:SS.ffffffZ. */
export type DueUtcInstant = string;
export interface DueCursorPosition {
    publishAt: DueUtcInstant;
    id: string;
    organizationId: string;
}
export interface DuePageRow extends ScheduleRecord {
    dueKey: DueUtcInstant;
}
export interface DuePage {
    rows: DuePageRow[];
    hasMore: boolean;
}
export interface DueDetailedInput {
    limit: number;
    rotation: {
        cursor: string | null;
    };
}
export interface DueDetailedReport extends DueReport {
    internal_error: number;
    examined: number;
    items: DueItemReport[];
    rotation: {
        cursor: string | null;
        cycleComplete: boolean;
    };
}
export interface DueRunner {
    runDuePublicationsDetailed(input: DueDetailedInput): Promise<Result<DueDetailedReport>>;
}
export interface TelemetryEvent {
    command: string;
    /**
     * `internal_error` marks an unexpected error. On commands and unexpected listing failures it is
     * recorded before the error is rethrown to the caller; on `runDuePublications.item` it records
     * an unexpected item defect that stays contained for that item (the legacy report still counts
     * it in `unavailable`). `runDuePublications` emits one invocation event and one
     * `runDuePublications.item` event per examined item: item `executed`/`skipped` use `ok`,
     * terminal failures use `access_denied`/`conflict`, transient failures `unavailable`, and
     * unexpected item defects `internal_error`. No event carries identifiers or content.
     */
    outcome: "ok" | ErrorCode | "internal_error";
    /** Item or invocation duration; policyAttempts is 0 on the invocation event and item attempts on item events. */
    durationMs: number;
    policyAttempts: number;
    packageVersion: string;
    usage?: TranslationUsage;
    due?: {
        result: DueItemResult;
        failureCode?: "access_denied" | "conflict";
    };
    agent?: {
        provider: string;
        modelId: string;
    };
}
export interface TelemetryPort {
    /** Keep it fast; a thrown error or a rejected promise is ignored and never changes the command result. */
    record(event: TelemetryEvent): void | Promise<void>;
}
export interface Limits {
    title: number;
    slug: number;
    excerpt: number;
    metadataBytes: number;
    documentBytes: number;
    optionsBytes: number;
    /** Nodes in a registered (Tiptap) document, text nodes included. */
    documentNodes: number;
    documentDepth: number;
    /** UTF-8 bytes of a code block or diagram source. */
    codeBytes: number;
    alt: number;
    seoTitle: number;
    seoDescription: number;
    canonicalPath: number;
    mediaPerRevision: number;
    /** Maximum scheduling horizon in days. */
    scheduleDays: number;
    /** Categories and tags per revision. */
    termCategories: number;
    termTags: number;
    /** May lower the absolute ceiling of three levels. */
    termDepth: number;
    /** Rows and cells per row of a `table` capability node. */
    tableRows: number;
    tableColumns: number;
    /** Maximum page size of `listPublished` and `listEvents`. */
    pageSize: number;
    /** Optional S3a automation limits normalized by createScriptum. */
    maxSteps?: number;
    maxOutputTokens?: number;
    maxCostMicros?: number;
    maxToolCalls?: number;
    maxAttempts?: number;
    timeoutMs?: number;
    maxRunAgeMs?: number;
    approvalMs?: number;
    allowedSeconds?: number;
    leaseMs?: number;
    retentionDays?: number;
    maxTokensPerStep?: number;
    maxPriceMicrosPerMillion?: number;
    /** Shortest interval of an agent schedule; may only raise the floor of 15 minutes. */
    scheduleMinIntervalMinutes?: number;
    /** Community limits, in characters unless they say otherwise. An organization may only lower them. */
    contributorName?: number;
    contributorBio?: number;
    /** Credits per revision. */
    creditsPerRevision?: number;
    commentBody?: number;
    displayName?: number;
    moderationNote?: number;
    /** Pending comments of one author in an organization. */
    commentsPerAuthorPending?: number;
    /** Largest batch of an erasure of personal data. */
    eraseBatch?: number;
}
/** Search metadata of one revision, in its language. */
export interface Seo {
    title?: string | undefined;
    description?: string | undefined;
    /** Site-relative path such as `/en/queues`; never an absolute or protocol-relative URL. */
    canonicalPath?: string | undefined;
    noindex: boolean;
    /** Registered media key for social previews. */
    imageMediaKey?: string | undefined;
}
export type SeoInput = Omit<Seo, "noindex"> & {
    noindex?: boolean;
};
export interface Content {
    title: string;
    slug: string;
    excerpt: string;
    metadata: JsonObject;
    document: JsonValue;
    /** Optional on input (defaults to `{ noindex: false }`); always present on reads. */
    seo?: SeoInput;
    /** Term IDs assigned to this revision, in order. Optional on input (none); always present on reads. */
    terms?: TermAssignment;
    /** Contributors credited by this revision, in order. An empty list is the same as none. */
    credits?: Credit[] | undefined;
}
/** Public authorship: a contributor and a role. It never comes from who wrote the revision. */
interface Credit {
    contributorId: string;
    role: string;
}
export type TermKind = "category" | "tag";
export interface TermAssignment {
    categories: string[];
    tags: string[];
}
export interface CreatePostInput extends Content {
    language: string;
}
export interface SaveDraftInput extends Content {
    postId: string;
    language: string;
    /** Current revision the edit starts from, or null to create the first revision in this language. */
    expectedRevisionId: string | null;
}
export interface RevisionRef {
    postId: string;
    language: string;
    revisionId: string;
}
export interface ClockPort {
    now(): Date;
}
export type UnpublishInput = Omit<PublishInput, "revisionId" | "expectedPublishedRevisionId"> & {
    expectedPublishedRevisionId: string;
};
export interface ScheduleInput extends PublishInput {
    publishAt: string;
}
/** Legacy due runner outcomes; `runDuePublications` always returns exactly these four counters. */
export type DueOutcome = "executed" | "failed" | "skipped" | "unavailable";
export type DueReport = Record<DueOutcome, number>;
export interface PublishInput extends RevisionRef {
    /** Currently published revision in this language, or null when nothing is published. */
    expectedPublishedRevisionId: string | null;
}
export interface AgentReference {
    version: string;
    instructions: string;
    skills: string[];
    model: string;
}
export interface ExecutionLimits {
    maxOutputTokens: number;
    maxCostMicros: number;
    timeoutMs: number;
}
export interface TranslationRequest {
    postId: string;
    sourceLanguage: string;
    sourceRevisionId: string;
    targetLanguage: string;
    targetBaseRevisionId: string | null;
    agent: AgentReference;
    options?: JsonObject;
    limits?: Partial<ExecutionLimits>;
}
export interface RegenerationRequest {
    previousOperationId: string;
    /** New identifier per explicit regeneration intent; stable across retries of that intent. */
    intentId: string;
    sourceRevisionId: string;
    targetBaseRevisionId: string | null;
}
export interface TranslationUsage {
    inputTokens: number;
    outputTokens: number;
    costMicros: number;
    durationMs: number;
}
export interface CompletionInput {
    operationId: string;
    result: Content;
    usage: TranslationUsage;
}
export interface OperationView {
    operationId: string;
    status: OperationStatus;
    created: boolean;
    proposal: {
        proposalId: string;
        state: ProposalState;
    } | null;
}
export interface TranslationJob {
    operationId: string;
    postId: string;
    source: {
        language: string;
        revisionId: string;
    } & Content;
    targetLanguage: string;
    targetBaseRevisionId: string | null;
    agent: AgentReference;
    options: JsonObject;
    limits: ExecutionLimits;
}
interface ProposalViewBase {
    proposalId: string;
    kind: "translation" | "revision";
    postId: string;
    targetLanguage: string;
    targetBaseRevisionId: string | null;
    agentVersion: string;
    agentId: string | null;
    agentVersionId: string | null;
    state: ProposalState;
    result: Content;
    usage: TranslationUsage | null;
    decidedBy: string | null;
    acceptedRevisionId: string | null;
}
interface TranslationProposalView extends ProposalViewBase {
    kind: "translation";
    operationId: string;
    sourceLanguage: string;
    sourceRevisionId: string;
    runId: string | null;
}
interface RevisionProposalView extends ProposalViewBase {
    kind: "revision";
    runId: string;
}
export type ProposalView = TranslationProposalView | RevisionProposalView;
export interface CompletionView {
    proposalId: string;
    state: ProposalState;
    created: boolean;
    /** Registered media keys used by the stored result, sorted. */
    mediaKeys: string[];
}
export interface VariantView {
    postId: string;
    language: string;
    revisionId: string;
    state: RevisionState;
    content: Content;
    publishedRevisionId: string | null;
    translation: {
        sourceLanguage: string;
        sourceRevisionId: string;
        currentSourceRevisionId: string | null;
        outdated: boolean;
    } | null;
}
export type PublishedLookup = {
    postId: string;
    language: string;
} | {
    slug: string;
    language: string;
};
export interface PublishedAlternate {
    language: string;
    slug: string;
}
export interface PublishedView extends Content {
    postId: string;
    language: string;
    revisionId: string;
    publishedAt: Date;
    firstPublishedAt: Date;
    seo: Seo;
    /** Media keys referenced by the document and SEO; resolve URLs in the host. */
    mediaKeys: string[];
    /** Other languages of the same post with a publication the actor may read. */
    alternates: PublishedAlternate[];
    terms: TermAssignment;
    /** Assigned terms localized in this language (categories first, then tags); terms without a localization are left out. */
    taxonomy: {
        termId: string;
        kind: TermKind;
        name: string;
        slug: string;
    }[];
    /** Credits with their public profile, the bio in this language. Absent while the community is off. */
    credits?: (Credit & {
        name: string;
        slug: string;
        bio: string | null;
    })[] | undefined;
}
export interface ListPublishedInput {
    language: string;
    /** Only publications whose revision has this category (exact term, not its descendants). */
    category?: string;
    /** Only publications whose revision has this tag. */
    tag?: string;
    /** Only publications whose revision credits this contributor. */
    contributor?: string;
    /** Opaque cursor from a previous page, or omitted for the first page. */
    cursor?: string | null;
    limit?: number;
}
export interface PublishedSummary {
    postId: string;
    language: string;
    revisionId: string;
    slug: string;
    title: string;
    excerpt: string;
    seo: Seo;
    publishedAt: Date;
    firstPublishedAt: Date;
}
export interface PublishedPage {
    items: PublishedSummary[];
    /** Pass to the next call; null when there are no more items. */
    cursor: string | null;
}
export interface ListEventsInput {
    organizationId: string;
    /** Opaque cursor returned by the previous call, or null to start from the first event. */
    after: string | null;
    limit?: number;
}
export interface EventView {
    type: string;
    postId: string | null;
    data: Record<string, string | number | boolean | null>;
    createdAt: Date;
}
export interface EventPage {
    events: EventView[];
    /** Always returned: store it and pass it back unchanged. */
    cursor: string;
}
export interface MediaInfo {
    mimeType: string;
    bytes: number;
    width?: number;
    height?: number;
}
/** Marker of the optional Automation store capability (versioned, additive). */
export declare const AGENTS_STORE: unique symbol;
export interface ModelRegistryPort {
    describe(input: {
        organizationId: string;
        capability: string;
    }): Promise<{
        provider: string;
        modelId: string;
        maxOutputTokens: number;
        pricing: {
            inputMicrosPerMillion: number;
            outputMicrosPerMillion: number;
        };
    } | null>;
}
export interface ToolRegistryPort {
    describe(input: {
        organizationId: string;
        toolId: string;
    }): Promise<{
        toolId: string;
        source: "host" | "mcp";
        server?: string;
        effect: "read" | "external";
        inputSchema: JsonObject;
        description?: string;
        authoring: boolean;
    } | null>;
}
export interface RunMemoryPort {
    fence(input: {
        organizationId: string;
        runId: string;
        memoryEpoch: number;
    }): Promise<void>;
    load(input: {
        organizationId: string;
        runId: string;
        stepIndex: number;
        memoryEpoch: number;
    }): Promise<unknown | null>;
    save(input: {
        organizationId: string;
        runId: string;
        stepIndex: number;
        messages: unknown;
        memoryEpoch: number;
    }): Promise<void>;
    remove(input: {
        organizationId: string;
        runId: string;
        fenceEpoch: number;
    }): Promise<void>;
}
export interface AgentsStoreTransaction extends StoreTransaction {
    /** False when the key already exists in the organization. */
    insertSkill(organizationId: string, record: SkillRecord): Promise<boolean>;
    getSkill(organizationId: string, id: string): Promise<SkillRecord | null>;
    listSkills(organizationId: string): Promise<SkillRecord[]>;
    lockSkill(organizationId: string, id: string): Promise<SkillRecord | null>;
    insertSkillVersion(organizationId: string, record: SkillVersionRecord): Promise<void>;
    getSkillVersion(organizationId: string, id: string): Promise<SkillVersionRecord | null>;
    getLatestSkillVersionNumber(organizationId: string, skillId: string): Promise<number>;
    getSkillVersionByNumber(organizationId: string, skillId: string, number: number): Promise<SkillVersionRecord | null>;
    /** False when the key already exists in the organization. */
    insertAgent(organizationId: string, record: AgentRecord): Promise<boolean>;
    getAgent(organizationId: string, id: string): Promise<AgentRecord | null>;
    listAgents(organizationId: string): Promise<AgentRecord[]>;
    lockAgent(organizationId: string, id: string, mode: "update" | "share"): Promise<AgentRecord | null>;
    insertAgentVersion(organizationId: string, record: AgentVersionRecord): Promise<void>;
    getAgentVersion(organizationId: string, id: string): Promise<AgentVersionRecord | null>;
    getLatestAgentVersionNumber(organizationId: string, agentId: string): Promise<number>;
    setAgentCurrentVersion(organizationId: string, agentId: string, versionId: string | null): Promise<void>;
    archiveAgent(organizationId: string, agentId: string): Promise<boolean>;
    insertAgentProposal(organizationId: string, proposal: AgentProposalRecord): Promise<void>;
    getAgentProposal(organizationId: string, proposalId: string, lock: boolean): Promise<AgentProposalRecord | null>;
    decideAgentProposal(organizationId: string, proposalId: string, state: ProposalState, decidedBy: string | null, acceptedRevisionId: string | null): Promise<void>;
    staleDependentAgentProposals(organizationId: string, postId: string, language: string): Promise<string[]>;
    listAgentProposalsByRun(organizationId: string, runId: string): Promise<AgentProposalRecord[]>;
    /** Same rows and order as `listAgentProposalsByRun`, without the proposed content. */
    listRunProposalRefs(organizationId: string, runId: string): Promise<(Pick<AgentProposalRecord, "id" | "kind" | "state" | "operationId"> & {
        toolCallId: string;
    })[]>;
    getRunMemory(organizationId: string, runId: string, lock: boolean): Promise<RunMemoryRecord | null>;
    insertRunMemory(organizationId: string, runId: string): Promise<void>;
    updateRunMemoryRequired(organizationId: string, runId: string, required: boolean): Promise<void>;
    incrementRunMemoryEpoch(organizationId: string, runId: string): Promise<number>;
    sealRunMemory(organizationId: string, runId: string): Promise<number>;
    getBudgetScope(organizationId: string, agentId: string | null, lock: boolean): Promise<BudgetScopeRecord | null>;
    insertBudgetScope(organizationId: string, agentId: string | null, limitMicros: number | null): Promise<BudgetScopeRecord>;
    updateBudgetScope(organizationId: string, agentId: string | null, limitMicros: number | null): Promise<void>;
    getBudgetPeriod(organizationId: string, agentId: string | null, period: string, lock: boolean): Promise<BudgetPeriodRecord | null>;
    insertBudgetPeriod(organizationId: string, agentId: string | null, period: string, limitMicros: number | null): Promise<BudgetPeriodRecord>;
    updateBudgetPeriod(organizationId: string, id: number, patch: {
        limitMicros?: number | null;
        settledMicros?: number;
        reservedMicros?: number;
    }): Promise<void>;
    /** Adds to the totals with exact database arithmetic; the reserved total never goes below zero. */
    shiftBudgetPeriod(organizationId: string, id: number, delta: {
        settledMicros: number;
        reservedMicros: number;
    }): Promise<void>;
    insertBudgetLedger(organizationId: string, entry: {
        agentId: string | null;
        period: string;
        runId: string | null;
        kind: "reserve" | "settle" | "release" | "debit";
        amountMicros: number;
    }): Promise<void>;
    findRunByIntent(organizationId: string, delegatorId: string, intentId: string): Promise<RunRecord | null>;
    insertRun(organizationId: string, record: RunRecord): Promise<boolean>;
    getRun(organizationId: string, runId: string, lock: "read" | "share" | "update"): Promise<RunRecord | null>;
    insertRetentionDecision(organizationId: string, decision: RetentionDecisionRecord): Promise<void>;
    getRetentionDecision(organizationId: string, runId: string, lock: boolean): Promise<RetentionDecisionRecord | null>;
    getRetentionDecisionById(organizationId: string, decisionId: string, lock: boolean): Promise<RetentionDecisionRecord | null>;
    confirmRetentionRemoval(organizationId: string, decisionId: string): Promise<void>;
    completeRetentionDecision(organizationId: string, decisionId: string): Promise<void>;
    listRunsForRetention(organizationId: string, limit: number): Promise<RunRecord[]>;
    listRetentionCandidates(organizationId: string, options: {
        cutoff: Date;
        after: {
            endedAt: string;
            id: string;
        } | null;
        limit: number;
    }): Promise<{
        rows: RetentionCandidateRecord[];
        hasMore: boolean;
    }>;
    updateRun(organizationId: string, runId: string, patch: RunPatch): Promise<boolean>;
    incrementRunAttempt(organizationId: string, runId: string): Promise<number>;
    listRuns(organizationId: string, options: {
        limit: number;
        after: {
            createdAt: string;
            id: string;
        } | null;
        agentId?: string | null;
        agentVersionId?: string | null;
        language?: string | null;
        state?: string | null;
        endReason?: string | null;
    }): Promise<RunCursorRecord[]>;
    /** Active runs plus final runs that still hold an open reservation, in (organization_id, run_id) order. */
    listRunsForReap(after: {
        organizationId: string;
        runId: string;
    } | null, limit: number): Promise<OrganizationRunRecord[]>;
    markRunPurged(organizationId: string, runId: string, purgedAt: Date): Promise<void>;
    clearRunApprovalArguments(organizationId: string, runId: string): Promise<void>;
    insertRunAttempt(organizationId: string, record: RunAttemptRecord): Promise<void>;
    getRunAttempt(organizationId: string, runId: string, attempt: number, lock: boolean): Promise<RunAttemptRecord | null>;
    listRunAttempts(organizationId: string, runId: string, lock?: boolean): Promise<RunAttemptRecord[]>;
    renewRunAttempt(organizationId: string, runId: string, attempt: number, leaseExpiresAt: Date): Promise<boolean>;
    endRunAttempt(organizationId: string, runId: string, attempt: number, endedAt: Date, endReason: string | null): Promise<boolean>;
    insertRunStep(organizationId: string, runId: string, record: RunStepRecord): Promise<boolean>;
    getRunStep(organizationId: string, runId: string, stepIndex: number, lock?: boolean): Promise<RunStepRecord | null>;
    listRunSteps(organizationId: string, runId: string, lock?: boolean): Promise<RunStepRecord[]>;
    settleRunStep(organizationId: string, runId: string, stepIndex: number, patch: {
        costMicros: number;
        inputTokens: number | null;
        outputTokens: number | null;
        durationMs: number | null;
        finishReason: string | null;
        settledAt: Date;
    }): Promise<boolean>;
    insertRunToolCall(organizationId: string, runId: string, record: Omit<RunToolCallRecord, "runId" | "createdAt" | "updatedAt" | "allowedAttempt">): Promise<boolean>;
    getRunToolCall(organizationId: string, runId: string, toolCallId: string, lock?: boolean): Promise<RunToolCallRecord | null>;
    listRunToolCalls(organizationId: string, runId: string, lock?: boolean): Promise<RunToolCallRecord[]>;
    updateRunToolCall(organizationId: string, runId: string, toolCallId: string, patch: {
        situation?: RunToolCallRecord["situation"];
        status?: RunToolCallRecord["status"];
        bytes?: number | null;
    }): Promise<boolean>;
    /**
     * Writes the attempt that allowed a call, which `getRunToolCall` and `listRunToolCalls` then return as `allowedAttempt`.
     * False when the call does not exist. Optional: stores written for 0.7 do not prove releases.
     */
    markRunToolCallAllowed?(organizationId: string, runId: string, toolCallId: string, attempt: number): Promise<boolean>;
    insertApproval(organizationId: string, record: ApprovalRecord): Promise<void>;
    getApproval(organizationId: string, approvalId: string, lock: boolean): Promise<ApprovalRecord | null>;
    findApprovalByToolCall(organizationId: string, runId: string, toolCallId: string, lock: boolean): Promise<ApprovalRecord | null>;
    listRunApprovals(organizationId: string, runId: string, lock?: boolean): Promise<ApprovalRecord[]>;
    decideApproval(organizationId: string, approvalId: string, state: "approved" | "denied" | "expired" | "cancelled", decidedBy: string | null, decidedAt: Date | null): Promise<boolean>;
    cancelPendingApprovals(organizationId: string, runId: string): Promise<number>;
    insertRetentionAttempt(organizationId: string, record: RetentionAttemptRecord): Promise<void>;
    getCurrentRetentionAttempt(organizationId: string, runId: string, lock: boolean): Promise<RetentionAttemptRecord | null>;
    getLatestRetentionAttemptNumber(organizationId: string, runId: string): Promise<number>;
    supersedeRetentionAttempt(organizationId: string, attemptId: string, at: Date): Promise<boolean>;
    completeRetentionAttempt(organizationId: string, attemptId: string, at: Date): Promise<boolean>;
    lockBudgetScope(organizationId: string, agentId: string | null): Promise<BudgetScopeRecord | null>;
    insertAgentSchedule(organizationId: string, record: AgentScheduleRecord): Promise<void>;
    getAgentSchedule(organizationId: string, id: string, lock: "read" | "update" | "skip"): Promise<AgentScheduleRecord | null>;
    listAgentSchedules(organizationId: string, options?: {
        limit?: number;
        after?: {
            id: string;
        } | null;
    }): Promise<AgentScheduleRecord[]>;
    updateAgentSchedule(organizationId: string, id: string, patch: {
        state?: AgentScheduleRecord["state"];
        taskInput?: null;
        nextRunAt?: Date | null;
        suspensionReason?: string | null;
        cancelledAt?: Date | null;
    }): Promise<boolean>;
    insertAgentScheduleTrigger(organizationId: string, record: {
        scheduleId: string;
        slot: Date;
        runId: string;
    }): Promise<boolean>;
    insertAgentScheduleResumption(organizationId: string, record: {
        scheduleId: string;
        resumedAt?: Date;
        resumedBy: string;
    }): Promise<void>;
    /** Active schedules whose window is due, in (organization_id, id) order. Optional: stores written for 0.5 have no schedules. */
    listDueAgentSchedules?(at: Date, after: {
        organizationId: string;
        id: string;
    } | null, limit: number): Promise<{
        organizationId: string;
        id: string;
    }[]>;
    getLatestAgentScheduleTrigger?(organizationId: string, scheduleId: string): Promise<{
        slot: Date;
        runId: string;
    } | null>;
    /** Runs as in `listRunsForReap` plus open schedules of archived agents, in (organization_id, kind, id) order. */
    listReapItems?(after: Pick<ReapItemRecord, "organizationId" | "kind" | "id"> | null, limit: number): Promise<ReapItemRecord[]>;
}
export interface AgentsStore {
    readonly [AGENTS_STORE]: {
        version: 1;
        primitives: readonly string[];
    };
    transaction<T>(work: (tx: AgentsStoreTransaction) => Promise<T>): Promise<T>;
}
/** Automation commands and host calls of 0.5.0, returned by `createScriptum` next to the editorial commands. */
export interface AgentsRunner {
    createSkill(ctx: Context, input: {
        key: string;
        name: string;
    }): Promise<Result<{
        skillId: string;
    }>>;
    createSkillVersion(ctx: Context, input: {
        skillId: string;
        expectedLatestNumber: number;
        instructions: string;
        requiredTools?: string[];
    }): Promise<Result<{
        skillVersionId: string;
        number: number;
    }>>;
    createAgent(ctx: Context, input: {
        key: string;
        name: string;
        description?: string;
    }): Promise<Result<{
        agentId: string;
    }>>;
    /** Freezes the described tools; the version is immutable and starts inactive. */
    createAgentVersion(ctx: Context, input: {
        agentId: string;
        expectedLatestNumber: number;
        instructions: string;
        skillVersionIds?: string[];
        model: {
            capability: string;
        };
        tools?: string[];
        autonomy: "supervised" | "propose";
        outputs?: ("translation" | "revision")[];
        limits?: Partial<RunLimits>;
    }): Promise<Result<{
        agentVersionId: string;
        number: number;
    }>>;
    activateAgentVersion(ctx: Context, input: {
        agentId: string;
        agentVersionId: string;
        expectedCurrentVersionId: string | null;
    }): Promise<Result<{
        agentId: string;
        currentVersionId: string | null;
    }>>;
    /** Blocks the agent at once; `reapRuns` ends its waiting runs in batches. */
    archiveAgent(ctx: Context, input: {
        agentId: string;
        expectedCurrentVersionId: string | null;
    }): Promise<Result<{
        agentId: string;
        state: "archived";
    }>>;
    getAgent(ctx: Context, input: {
        agentId: string;
    }): Promise<Result<AgentSummary>>;
    listAgents(ctx: Context, input: {
        cursor?: string | null;
        limit?: number;
    }): Promise<Result<Page<AgentSummary>>>;
    getAgentVersion(ctx: Context, input: {
        agentVersionId: string;
    }): Promise<Result<AgentVersionDetail>>;
    listSkills(ctx: Context, input: {
        cursor?: string | null;
        limit?: number;
    }): Promise<Result<Page<SkillSummary>>>;
    getSkillVersion(ctx: Context, input: {
        skillVersionId: string;
    }): Promise<Result<SkillVersionDetail>>;
    /** Monthly ceiling of the organization, or of one agent; `null` removes it. */
    setBudget(ctx: Context, input: {
        agentId?: string | null;
        limitMicros: number | null;
        expectedLimitMicros: number | null;
    }): Promise<Result<BudgetView>>;
    getBudget(ctx: Context, input: {
        agentId?: string | null;
        period?: string;
    }): Promise<Result<BudgetView>>;
    startRun(ctx: Context, input: StartRunInput): Promise<Result<StartedRun>>;
    getRun(ctx: Context, input: {
        runId: string;
    }): Promise<Result<RunDetail>>;
    /** Metadata only: never the task input, arguments, approvals or proposals. */
    listRuns(ctx: Context, input: ListRunsInput): Promise<Result<Page<RunSummary>>>;
    cancelRun(ctx: Context, input: {
        runId: string;
    }): Promise<Result<{
        runId: string;
        state: "cancelled";
    }>>;
    decideApproval(ctx: Context, input: {
        approvalId: string;
        decision: "approved" | "denied";
    }): Promise<Result<{
        approvalId: string;
        state: "approved" | "denied";
    }>>;
    /** Delegated worker: takes a new attempt with its own lease and returns the frozen task and progress. */
    claimRun(ctx: Context, input: {
        runId: string;
        leaseMs?: number;
    }): Promise<Result<ClaimedRun>>;
    renewLease(ctx: Context, input: LeaseInput): Promise<Result<RenewedLease>>;
    /** Reserve before every model call and cap its output at `grantedMaxOutputTokens`. */
    reserveStep(ctx: Context, input: ReserveStepInput): Promise<Result<ReservedStep>>;
    /** Settle after every model call; check `run.state` before the next step. */
    settleStep(ctx: Context, input: SettleStepInput): Promise<Result<SettledStep>>;
    callRunTool(ctx: Context, input: CallRunToolInput): Promise<Result<RunToolOutcome>>;
    /**
     * Concludes a host or MCP call: status and size, never the output. After a revocation ended the run, the executor of its
     * last attempt may still report, once and until its lease would have expired, a call that this attempt was allowed.
     */
    recordToolResult(ctx: Context, input: RecordToolResultInput): Promise<Result<RecordedToolResult>>;
    finishRun(ctx: Context, input: FinishRunInput): Promise<Result<FinishedRun>>;
    /** Call before the first `RunMemoryPort.save`, so retention knows that there is memory to remove. */
    registerMemoryWrite(ctx: Context, input: {
        runId: string;
        leaseToken: string;
        attempt: number;
    }): Promise<Result<{
        memoryEpoch: number;
    }>>;
    purgeRun(ctx: Context, input: {
        runId: string;
    }): Promise<Result<{
        runId: string;
        purged: true;
        alreadyPurged: boolean;
    }>>;
    /** Host call without a context: purges run content past `limits.retentionDays` in one organization. */
    runDataRetention(input: {
        organizationId: string;
        limit?: number;
        cursor?: string | null;
    }): Promise<Result<{
        purged: number;
        deferred: number;
        skipped: number;
        unavailable: number;
        internal_error: number;
        cursor: string | null;
    }>>;
    recoverRetention(input: {
        organizationId: string;
        runId: string;
    }): Promise<Result<{
        runId: string;
        purged: true;
        alreadyPurged: boolean;
    }>>;
    /** Host call without a context: expired leases, deadlines, approvals, orphan reservations and schedules of archived agents. */
    reapRuns(input: {
        limit?: number;
        cursor?: string | null;
    }): Promise<Result<ReapReport>>;
}
/** Agent schedules of 0.6.0, returned by `createScriptum` next to `AgentsRunner`. */
export interface AgentScheduler {
    /** Starts a run of a fixed agent version every `intervalMinutes` from `startAt`, in the name of this person. */
    createAgentSchedule(ctx: Context, input: CreateAgentScheduleInput): Promise<Result<{
        scheduleId: string;
        state: "active";
    }>>;
    /** Stops the schedule for good and erases its task; the runs it started go on. */
    cancelAgentSchedule(ctx: Context, input: {
        scheduleId: string;
    }): Promise<Result<{
        scheduleId: string;
        state: "cancelled";
    }>>;
    /** Reactivates a suspended schedule once its owner is allowed again; the owner never changes. */
    resumeAgentSchedule(ctx: Context, input: {
        scheduleId: string;
    }): Promise<Result<{
        scheduleId: string;
        state: "active";
    }>>;
    /** Metadata only: never the task. */
    listAgentSchedules(ctx: Context, input: {
        cursor?: string | null;
        limit?: number;
    }): Promise<Result<Page<AgentScheduleSummary>>>;
    /** Host call without a context: starts at most one run per schedule and window. */
    runDueAgentSchedules(input: {
        limit?: number;
        cursor?: string | null;
    }): Promise<Result<{
        created: number;
        skipped: number;
        failed: number;
        unavailable: number;
        internal_error: number;
        cursor: string | null;
    }>>;
}
/** Host storage. Scriptum only asks whether a key exists and what it holds; it never uploads or builds URLs. */
export interface MediaStoragePort {
    stat(input: {
        organizationId: string;
        key: string;
    }): MediaInfo | null | Promise<MediaInfo | null>;
}
export interface MediaUsage {
    key: string;
    /** Revisions that reference the key, in languages the actor may read. */
    revisions: {
        postId: string;
        language: string;
        revisionId: string;
        state: RevisionState;
    }[];
    /** Current publications whose revision references the key, in languages the actor may read. */
    publications: {
        postId: string;
        language: string;
        revisionId: string;
        slug: string;
    }[];
    /** Contributors that use the key as avatar. Empty when the actor may not read contributors in every language. */
    contributors?: {
        contributorId: string;
        state: "active" | "archived";
    }[];
    /** Whether `contributors` is complete. This view never proves that a file is unused: ask `isMediaReferenced`. */
    contributorsVisible?: boolean;
}
export interface MediaView extends MediaInfo {
    key: string;
    created: boolean;
}
export interface CompareInput {
    postId: string;
    language: string;
    fromRevisionId: string;
    toRevisionId: string;
}
export interface RevisionComparison {
    fromRevisionId: string;
    toRevisionId: string;
    /** Changed fields in a fixed order: title, slug, excerpt, metadata, seo, terms, credits. */
    fields: {
        field: "title" | "slug" | "excerpt" | "metadata" | "seo" | "terms" | "credits";
        from: JsonValue;
        to: JsonValue;
    }[];
    /** Top-level blocks aligned by a longest common subsequence; changed blocks carry their content. */
    blocks: ({
        change: "unchanged";
        fromIndex: number;
        toIndex: number;
    } | {
        change: "removed";
        fromIndex: number;
        toIndex: null;
        block: JsonValue;
    } | {
        change: "added";
        fromIndex: null;
        toIndex: number;
        block: JsonValue;
    })[];
}
export interface AcknowledgeInput {
    postId: string;
    language: string;
    expectedRevisionId: string;
    sourceRevisionId: string;
}
export interface RestoreInput {
    postId: string;
    language: string;
    /** Older revision of the same post and language whose content becomes a new draft. */
    revisionId: string;
    /** Current revision in this language, as read by the caller. */
    expectedRevisionId: string;
}
export interface VariantSummary {
    language: string;
    revisionId: string;
    state: RevisionState;
    publishedRevisionId: string | null;
    translation: VariantView["translation"];
}
export interface CreateTermInput {
    kind: TermKind;
    /** Categories only; the tree is at most `termDepth` levels deep. */
    parentId?: string | null;
    language: string;
    name: string;
    slug: string;
    description?: string;
}
export interface LocalizeTermInput {
    termId: string;
    language: string;
    name: string;
    slug: string;
    description?: string;
}
export interface TermView {
    termId: string;
    kind: TermKind;
    name: string;
    slug: string;
    parentId: string | null;
}
export interface EditorialTermView extends TermView {
    description: string;
    archived: boolean;
}
export interface ListTermsInput {
    language: string;
    kind?: TermKind;
    /** `editorial` (default) lists every localized term under `taxonomy.read`; `public` only terms used by publications, under `publication.read`. */
    scope?: "editorial" | "public";
}
