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
export type PolicyAction = "post.create" | "revision.read" | "revision.edit" | "revision.submit" | "revision.approve" | "publication.unpublish" | "publication.schedule" | "publication.publish" | "publication.read" | "source.read" | "translation.request" | "translation.complete" | "proposal.read" | "proposal.decide" | "media.register" | "media.read" | "taxonomy.manage" | "taxonomy.read";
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
}
export interface ListPublishedInput {
    language: string;
    /** Only publications whose revision has this category (exact term, not its descendants). */
    category?: string;
    /** Only publications whose revision has this tag. */
    tag?: string;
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
    /** Changed fields in a fixed order: title, slug, excerpt, metadata, seo, terms. */
    fields: {
        field: "title" | "slug" | "excerpt" | "metadata" | "seo" | "terms";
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
