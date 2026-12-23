import type { AgentReference, Content, ExecutionLimits, JsonObject, OperationStatus, ProposalState, MediaInfo, MediaUsage, RevisionState, Seo, ScheduleRecord, TermAssignment, TermKind, TranslationUsage } from "./types.ts";
export type DocumentFormat = "host" | "tiptap@1";
export interface RevisionRecord extends Content {
    id: string;
    postId: string;
    language: string;
    state: RevisionState;
    parentRevisionId: string | null;
    authorId: string;
    translatedFromLanguage: string | null;
    translatedFromRevisionId: string | null;
    proposalId: string | null;
    documentFormat: DocumentFormat;
    seo: Seo;
    restoredFromRevisionId: string | null;
    /** Stored with the revision (`insertRevision`) and immutable like the rest of its content. */
    terms: TermAssignment;
}
export interface TermRecord {
    id: string;
    kind: TermKind;
    parentId: string | null;
    archived: boolean;
}
export interface TermLocalizationRecord {
    termId: string;
    kind: TermKind;
    language: string;
    name: string;
    slug: string;
    description: string;
    parentId: string | null;
    archived: boolean;
}
export interface MediaRecord extends MediaInfo {
    key: string;
    createdBy: string;
}
export interface StoredEvent {
    /** Random identity: positions can be reused after restoring an older backup, identities never are. */
    id: string;
    position: number;
    type: string;
    postId: string | null;
    data: Record<string, string | number | boolean | null>;
    createdAt: Date;
}
export interface VariantRecord {
    postId: string;
    language: string;
    currentRevisionId: string;
    publishedRevisionId: string | null;
}
export interface OperationRecord {
    id: string;
    keyHash: string;
    payloadHash: string;
    delegatorId: string;
    postId: string;
    sourceLanguage: string;
    sourceRevisionId: string;
    targetLanguage: string;
    targetBaseRevisionId: string | null;
    agent: AgentReference;
    options: JsonObject;
    limits: ExecutionLimits;
    generation: string;
    regeneratesOperationId: string | null;
    status: OperationStatus;
    proposalId: string | null;
}
export interface ProposalRecord {
    id: string;
    operationId: string;
    postId: string;
    sourceLanguage: string;
    sourceRevisionId: string;
    targetLanguage: string;
    targetBaseRevisionId: string | null;
    agentVersion: string;
    executorId: string;
    state: ProposalState;
    mediaKeys: string[] | null;
    result: Content;
    usage: TranslationUsage;
    decidedBy: string | null;
    acceptedRevisionId: string | null;
}
export type { ScheduleRecord } from "./types.ts";
export interface PublicationRecord {
    postId: string;
    language: string;
    revisionId: string;
    slug: string;
    publishedAt: Date;
    firstPublishedAt: Date;
}
export interface DomainEvent {
    type: string;
    postId: string | null;
    /** Identifiers and states only: never content, prompts or personal data. */
    data: Record<string, string | number | boolean | null>;
}
/**
 * Transactional persistence primitives. Business rules stay in the service;
 * adapters only guarantee atomicity, locks and organization scoping.
 */
export interface StoreTransaction {
    readPolicyVersion(organizationId: string): Promise<number>;
    /** Shared lock on the organization's policy version until commit. */
    lockPolicyVersion(organizationId: string): Promise<number>;
    advancePolicyVersion(organizationId: string): Promise<number>;
    insertPost(organizationId: string, postId: string, createdBy: string): Promise<void>;
    /** Exclusive (`update`) or shared lock on the post row; false when absent. */
    lockPost(organizationId: string, postId: string, mode: "update" | "share"): Promise<boolean>;
    getVariant(organizationId: string, postId: string, language: string): Promise<VariantRecord | null>;
    /** Every language of a post, ordered by language. */
    listVariants(organizationId: string, postId: string): Promise<VariantRecord[]>;
    getRevision(organizationId: string, revisionId: string): Promise<RevisionRecord | null>;
    insertRevision(organizationId: string, revision: RevisionRecord): Promise<void>;
    setCurrentRevision(organizationId: string, postId: string, language: string, revisionId: string): Promise<void>;
    setRevisionState(organizationId: string, revisionId: string, state: RevisionState): Promise<void>;
    insertTransition(organizationId: string, transition: {
        revisionId: string;
        from: RevisionState | null;
        to: RevisionState;
        actorId: string;
    }): Promise<void>;
    removePublication(org: string, publication: PublicationRecord, actorId: string): Promise<void>;
    listDue(now: Date, limit: number): Promise<ScheduleRecord[]>;
    /** Optional additive 0.5.0 primitive: page due schedules in (publish_at, id, organization_id) order up to `limit` rows. */
    listDuePage?(cutoff: import("./types.ts").DueUtcInstant, after: import("./types.ts").DueCursorPosition | null, limit: number): Promise<import("./types.ts").DuePage>;
    getSchedule(org: string, id: string, lock: "read" | "update" | "skip"): Promise<ScheduleRecord | null>;
    insertSchedule(row: ScheduleRecord): Promise<boolean>;
    finishSchedule(org: string, id: string, state: Exclude<ScheduleRecord["state"], "scheduled">, failureCode: string | null): Promise<void>;
    getPublication(organizationId: string, postId: string, language: string): Promise<PublicationRecord | null>;
    findPublicationBySlug(organizationId: string, language: string, slug: string): Promise<PublicationRecord | null>;
    /** Returns false when the slug is already published by another post in the same language. */
    setPublication(organizationId: string, publication: Omit<PublicationRecord, "publishedAt" | "firstPublishedAt">, actorId: string, previousRevisionId: string | null): Promise<boolean>;
    findOperationByKey(organizationId: string, keyHash: string): Promise<OperationRecord | null>;
    /** Inserts unless the key exists; returns whether this call created the row. */
    insertOperation(organizationId: string, operation: OperationRecord): Promise<boolean>;
    getOperation(organizationId: string, operationId: string, lock: boolean): Promise<OperationRecord | null>;
    completeOperation(organizationId: string, operationId: string, proposalId: string): Promise<void>;
    insertProposal(organizationId: string, proposal: ProposalRecord): Promise<void>;
    getProposal(organizationId: string, proposalId: string, lock: boolean): Promise<ProposalRecord | null>;
    decideProposal(organizationId: string, proposalId: string, state: ProposalState, decidedBy: string | null, acceptedRevisionId: string | null): Promise<void>;
    /** Marks pending proposals that depend on the post language as stale; returns their IDs. */
    staleDependentProposals(organizationId: string, postId: string, language: string): Promise<string[]>;
    /**
     * Appends an event with the next delivery position of the organization. The first call locks the
     * organization's position counter until commit, so no lock may be taken after it.
     */
    insertEvent(organizationId: string, event: DomainEvent): Promise<void>;
    /** Identity of the event at a delivery position, or null when there is none. */
    getEventId(organizationId: string, position: number): Promise<string | null>;
    /** Events with a position greater than `after`, in position order. */
    listEvents(organizationId: string, after: number, limit: number): Promise<StoredEvent[]>;
    /** Inserts unless the key exists; returns whether this call created the row. */
    insertMedia(organizationId: string, media: MediaRecord): Promise<boolean>;
    getMedia(organizationId: string, keys: string[]): Promise<MediaRecord[]>;
    insertRevisionMedia(organizationId: string, revisionId: string, keys: string[]): Promise<void>;
    getRevisionMedia(organizationId: string, revisionId: string): Promise<string[]>;
    getMediaUsage(organizationId: string, key: string): Promise<Omit<MediaUsage, "key">>;
    listPostPublications(organizationId: string, postId: string): Promise<PublicationRecord[]>;
    /** Serializes taxonomy changes of an organization (tree shape and slugs) until commit. */
    lockTaxonomy(organizationId: string): Promise<void>;
    insertTerm(organizationId: string, term: TermRecord & {
        createdBy: string;
    }): Promise<void>;
    getTerms(organizationId: string, termIds: string[]): Promise<TermRecord[]>;
    /** IDs from the term up to its root, the term first. */
    termAncestors(organizationId: string, termId: string): Promise<string[]>;
    /** Levels below the term (0 for a leaf). */
    termHeight(organizationId: string, termId: string): Promise<number>;
    setTermParent(organizationId: string, termId: string, parentId: string | null): Promise<void>;
    archiveTerm(organizationId: string, termId: string): Promise<boolean>;
    /**
     * Inserts or replaces the localization. Returns null when the slug is taken in the organization, kind and
     * language, otherwise the previous slug (null when the localization is new).
     */
    setTermLocalization(organizationId: string, localization: Omit<TermLocalizationRecord, "parentId" | "archived">): Promise<{
        previousSlug: string | null;
    } | null>;
    getTermLocalizations(organizationId: string, termIds: string[], language: string): Promise<TermLocalizationRecord[]>;
    /** Localized terms of the language; with `publishedOnly`, include publishing post IDs for per-post policy filtering. */
    listTermLocalizations(organizationId: string, language: string, kind: TermKind | null, publishedOnly: boolean): Promise<(TermLocalizationRecord & {
        postIds: string[];
    })[]>;
    /**
     * Publications in a language, newest first by first publication, after an exclusive keyset position.
     * `listingKey` is the exact first-publication instant (ISO 8601, microseconds) to build the next position.
     */
    listPublications(organizationId: string, language: string, after: {
        firstPublishedAt: string;
        postId: string;
    } | null, limit: number, filters?: Partial<Record<TermKind, string | undefined>>): Promise<(PublicationRecord & {
        listingKey: string;
    })[]>;
}
export interface Store {
    transaction<T>(work: (tx: StoreTransaction) => Promise<T>): Promise<T>;
}
