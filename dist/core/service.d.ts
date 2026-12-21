import type { Store } from "./store.ts";
import type { BlockSchema, CompletionInput, CompletionView, Context, CreatePostInput, Limits, OperationView, PolicyPort, ProposalView, PublishedLookup, PublishedView, PublishInput, RegenerationRequest, Result, RevisionRef, RevisionState, SaveDraftInput, TelemetryPort, TranslationJob, TranslationRequest, VariantView } from "./types.ts";
/** Named points where tests may pause or inject faults. Do not use in production. */
export type Checkpoint = "authorized" | "policy.locked" | "operation.before-insert" | "proposal.inserted";
export interface ScriptumOptions {
    store: Store;
    policy: PolicyPort;
    blocks: BlockSchema;
    /** Languages enabled by the host (BCP 47). */
    languages: string[];
    telemetry?: TelemetryPort;
    limits?: Partial<Limits>;
    checkpoint?: (name: Checkpoint) => void | Promise<void>;
}
export interface Scriptum {
    createPost(ctx: Context, input: CreatePostInput): Promise<Result<{
        postId: string;
        revisionId: string;
    }>>;
    saveDraft(ctx: Context, input: SaveDraftInput): Promise<Result<{
        revisionId: string;
    }>>;
    submitForReview(ctx: Context, input: RevisionRef): Promise<Result<{
        revisionId: string;
        state: RevisionState;
    }>>;
    approve(ctx: Context, input: RevisionRef): Promise<Result<{
        revisionId: string;
        state: RevisionState;
    }>>;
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
    /** Call after the host commits a revocation; decisions taken under older versions stop producing effects. */
    advancePolicyVersion(organizationId: string): Promise<number>;
}
export declare function createScriptum(options: ScriptumOptions): Scriptum;
