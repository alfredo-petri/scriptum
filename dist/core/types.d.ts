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
export type PolicyAction = "post.create" | "revision.read" | "revision.edit" | "revision.submit" | "revision.approve" | "publication.publish" | "publication.read" | "source.read" | "translation.request" | "translation.complete" | "proposal.read" | "proposal.decide";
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
export interface TelemetryEvent {
    command: string;
    outcome: "ok" | ErrorCode;
    durationMs: number;
    policyAttempts: number;
    packageVersion: string;
    usage?: TranslationUsage;
}
export interface TelemetryPort {
    record(event: TelemetryEvent): void;
}
export interface Limits {
    title: number;
    slug: number;
    excerpt: number;
    metadataBytes: number;
    documentBytes: number;
    optionsBytes: number;
}
export interface Content {
    title: string;
    slug: string;
    excerpt: string;
    metadata: JsonObject;
    document: JsonValue;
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
export interface ProposalView {
    proposalId: string;
    operationId: string;
    postId: string;
    sourceLanguage: string;
    sourceRevisionId: string;
    targetLanguage: string;
    targetBaseRevisionId: string | null;
    agentVersion: string;
    state: ProposalState;
    result: Content;
    usage: TranslationUsage;
    decidedBy: string | null;
    acceptedRevisionId: string | null;
}
export interface CompletionView {
    proposalId: string;
    state: ProposalState;
    created: boolean;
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
export interface PublishedView extends Content {
    postId: string;
    language: string;
    revisionId: string;
    publishedAt: Date;
}
export type PublishedLookup = {
    postId: string;
    language: string;
} | {
    slug: string;
    language: string;
};
