import { type BlocksDefinition } from "./blocks.ts";
import type { Store } from "./store.ts";
import type { BlockSchema, CompletionInput, CompletionView, Context, CreatePostInput, Limits, OperationView, PolicyPort, ProposalView, ListEventsInput, ListPublishedInput, EventPage, CompareInput, MediaStoragePort, MediaUsage, AcknowledgeInput, RestoreInput, RevisionComparison, VariantSummary, MediaView, PublishedLookup, PublishedPage, PublishedView, CreateTermInput, EditorialTermView, ListTermsInput, LocalizeTermInput, TermView, ClockPort, DueReport, DueRunner, ScheduleInput, AgentScheduler, AgentsRunner, ModelRegistryPort, ToolRegistryPort, RunMemoryPort, UnpublishInput, PublishInput, RegenerationRequest, Result, RevisionRef, RevisionState, SaveDraftInput, TelemetryPort, TranslationJob, TranslationRequest, VariantView } from "./types.ts";
import { type CommunityOptions } from "./community/settings.ts";
import type { CommunityRunner, CommunitySettingsPort } from "./community/types.ts";
/**
 * Named points where tests may pause or inject faults. Do not use in production.
 * @deprecated Since 0.3.0; wrap the `Store` port instead. Removed in a later minor release.
 */
export type Checkpoint = "authorized" | "policy.locked" | "operation.before-insert" | "proposal.inserted";
interface AgentsOptions {
    enabled?: boolean;
    retention?: boolean;
    allowedAutonomy?: ("supervised" | "propose")[];
    requireApproval?: {
        tools?: string[];
        effects?: ("propose" | "external")[];
    };
    memory?: RunMemoryPort;
    models?: ModelRegistryPort;
    tools?: ToolRegistryPort;
}
export interface ScriptumOptions {
    store: Store;
    policy: PolicyPort;
    /**
     * Block registry for Tiptap JSON documents (stored as `tiptap@1`). Required unless `blocks` is set.
     * Build it with `defineBlocks`.
     */
    content?: BlocksDefinition;
    /**
     * Standard Schema validator for host-format documents (0.2). When `content` is also set, both must accept a document.
     * @deprecated Prefer `content`; kept for documents in the host format.
     */
    blocks?: BlockSchema;
    /** MIME patterns for SEO images, default image/*. */
    seoImageTypes?: readonly string[];
    /** Scheduling clock; defaults to system time. */
    clock?: ClockPort;
    /** Host media storage for registration. */
    media?: MediaStoragePort;
    /** Languages enabled by the host (BCP 47). */
    languages: string[];
    telemetry?: TelemetryPort;
    limits?: Partial<Limits>;
    /** @deprecated Since 0.3.0; wrap the `Store` port to pause or inject faults in tests. */
    checkpoint?: (name: Checkpoint) => void | Promise<void>;
    /** Optional S3a Automation configuration (validated before any command). */
    agents?: AgentsOptions;
    /**
     * Contributors, credits and comments. On by default with a store that supports them (`createPostgresStore` does); credits
     * are off until `credits.enabled`, which waits until every instance runs 0.7.
     */
    community?: CommunityOptions;
    /** Settings of each organization; they can only restrict those of `community` and `limits`. */
    communitySettings?: CommunitySettingsPort;
    /** MIME patterns for the avatar of a contributor, default image/*. */
    avatarImageTypes?: readonly string[];
}
export interface Scriptum {
    /** `mediaKeys`: registered keys used by the new revision (document and SEO), sorted. */
    createPost(ctx: Context, input: CreatePostInput): Promise<Result<{
        postId: string;
        revisionId: string;
        mediaKeys: string[];
    }>>;
    saveDraft(ctx: Context, input: SaveDraftInput): Promise<Result<{
        revisionId: string;
        mediaKeys: string[];
    }>>;
    submitForReview(ctx: Context, input: RevisionRef): Promise<Result<{
        revisionId: string;
        state: RevisionState;
    }>>;
    approve(ctx: Context, input: RevisionRef): Promise<Result<{
        revisionId: string;
        state: RevisionState;
    }>>;
    unpublish(ctx: Context, input: UnpublishInput): Promise<Result<{
        revisionId: string;
    }>>;
    schedulePublication(ctx: Context, input: ScheduleInput): Promise<Result<{
        scheduleId: string;
    }>>;
    cancelSchedule(ctx: Context, input: {
        scheduleId: string;
    }): Promise<Result<{
        scheduleId: string;
    }>>;
    runDuePublications(input: {
        limit: number;
    }): Promise<Result<DueReport>>;
    publish(ctx: Context, input: PublishInput): Promise<Result<{
        revisionId: string;
    }>>;
    requestTranslation(ctx: Context, input: TranslationRequest): Promise<Result<OperationView>>;
    regenerateTranslation(ctx: Context, input: RegenerationRequest): Promise<Result<OperationView>>;
    getTranslationJob(ctx: Context, input: {
        operationId: string;
    }): Promise<Result<TranslationJob>>;
    completeTranslation(ctx: Context, input: CompletionInput): Promise<Result<CompletionView>>;
    acceptProposal(ctx: Context, input: {
        proposalId: string;
    }): Promise<Result<{
        revisionId: string;
        mediaKeys: string[];
    }>>;
    rejectProposal(ctx: Context, input: {
        proposalId: string;
    }): Promise<Result<{
        proposalId: string;
    }>>;
    getProposal(ctx: Context, input: {
        proposalId: string;
    }): Promise<Result<ProposalView>>;
    getVariant(ctx: Context, input: {
        postId: string;
        language: string;
    }): Promise<Result<VariantView>>;
    getPublished(ctx: Context, input: PublishedLookup): Promise<Result<PublishedView>>;
    /** Lists publications in one language, newest first publication first, with a stable cursor. */
    listPublished(ctx: Context, input: ListPublishedInput): Promise<Result<PublishedPage>>;
    /** Every language of a post the actor may read, with state, publication and translation origin. */
    listVariants(ctx: Context, input: {
        postId: string;
    }): Promise<Result<VariantSummary[]>>;
    /** Field and block differences between two revisions of the same post and language. */
    compareRevisions(ctx: Context, input: CompareInput): Promise<Result<RevisionComparison>>;
    /** New draft with the current translation and a new source revision. */
    acknowledgeSource(ctx: Context, input: AcknowledgeInput): Promise<Result<{
        revisionId: string;
        mediaKeys: string[];
    }>>;
    restoreRevision(ctx: Context, input: RestoreInput): Promise<Result<{
        revisionId: string;
        mediaKeys: string[];
    }>>;
    /** Revisions and publications that reference a media key, limited to languages the actor may read. */
    getMediaUsage(ctx: Context, input: {
        key: string;
    }): Promise<Result<MediaUsage>>;
    /** Creates a category or tag with its first localization. */
    createTerm(ctx: Context, input: CreateTermInput): Promise<Result<{
        termId: string;
    }>>;
    /** Adds or replaces the name, slug and description of a term in one language. */
    localizeTerm(ctx: Context, input: LocalizeTermInput): Promise<Result<{
        termId: string;
        previousSlug: string | null;
    }>>;
    /** Moves a category under another one (or to the root); cycles and trees deeper than `termDepth` are refused. */
    moveTerm(ctx: Context, input: {
        termId: string;
        parentId: string | null;
    }): Promise<Result<{
        termId: string;
    }>>;
    /** Stops new assignments; revisions and publications that use the term keep it. Nothing is deleted. */
    archiveTerm(ctx: Context, input: {
        termId: string;
    }): Promise<Result<{
        termId: string;
        archived: boolean;
    }>>;
    /** Localized terms of a language: every term (`editorial`) or only those used by publications (`public`). */
    listTerms(ctx: Context, input: ListTermsInput): Promise<Result<(TermView | EditorialTermView)[]>>;
    /** Registers a key from the host storage so documents can reference it. */
    registerMedia(ctx: Context, input: {
        key: string;
    }): Promise<Result<MediaView>>;
    /**
     * Host call without a context: events of one organization in delivery order. Each committed event is
     * returned exactly once to a reader that always passes back the returned cursor.
     */
    listEvents(input: ListEventsInput): Promise<Result<EventPage>>;
    /** Call after the host commits a revocation; decisions taken under older versions stop producing effects. */
    advancePolicyVersion(organizationId: string): Promise<number>;
}
export declare function createScriptum(options: ScriptumOptions): Scriptum & DueRunner & AgentsRunner & AgentScheduler & CommunityRunner;
export {};
