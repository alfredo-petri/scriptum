import type { DomainEvent, PublicationRecord, Store, StoreTransaction } from "../store.ts";
import type { Context, Limits, Result } from "../types.ts";
export type CommunityState = "active" | "archived" | "erased";
export type CommentState = "pending" | "approved" | "rejected";
export type CommentRemoval = "withdrawn" | "redacted" | "erased";
export type ReportReason = "spam" | "abuse" | "off_topic" | "personal_data" | "legal" | "other";
/** Editorial preferences of the community. They choose defaults and restrict; they never grant an action. */
export type CommunityPreferences = {
    /** Status of a discussion until somebody opens or closes it, or its first comment creates it. */
    threadDefault: "open" | "closed";
    /** With `policy`, `comment.publish` decides whether a comment starts approved; with `pre`, every comment waits. */
    moderation: "policy" | "pre";
    /** One level of replies, or none. */
    replies: "one" | "none";
    /** Approved replies whose parent was rejected: hidden, or shown without any trace of the parent. */
    rejectedParentReplies: "hidden" | "visibleWithoutParent";
    /** Roles that a credit may have. */
    creditRoles: string[];
};
export type CommunityLimits = Partial<Pick<Limits, "commentBody" | "displayName" | "moderationNote" | "commentsPerAuthorPending" | "contributorName" | "contributorBio" | "creditsPerRevision" | "eraseBatch">>;
export type CommunitySettings = Partial<CommunityPreferences> & {
    limits?: CommunityLimits;
};
export interface CommunitySettingsPort {
    /**
     * Settings of one organization, or null for those of the host. They can only restrict the host: anything else throws
     * `CommunitySettingsError` in the command. A rejected promise makes the command answer `unavailable`.
     */
    get(input: {
        organizationId: string;
    }): Promise<Partial<CommunitySettings> | null>;
}
export interface ContributorRecord {
    contributorId: string;
    name: string | null;
    slug: string | null;
    actorId: string | null;
    avatarMediaKey: string | null;
    state: CommunityState;
    version: number;
    createdBy: string | null;
    createdAt: Date;
}
/** Inserts receive no instant: the database assigns it. */
export type ContributorInsertRecord = Omit<ContributorRecord, "createdAt">;
export interface ContributorListRow extends ContributorRecord {
    bio: string | null;
    /** Exact position in microseconds (ISO UTC) for the cursor. */
    createdAtKey: string;
    /** Public scope: up to 10 posts with a current publication in the language that credits the contributor, by ID. Editorial: empty. */
    postIds: string[];
    /** Public scope: there are other candidate posts after the last one of `postIds`. */
    hasMorePosts: boolean;
}
export interface RevisionCreditRecord {
    revisionId: string;
    contributorId: string;
    role: string;
    ordinal: number;
}
export interface CommentThreadRecord {
    postId: string;
    language: string;
    status: "open" | "closed";
    updatedAt: Date;
}
export interface CommentInsertRecord {
    commentId: string;
    postId: string;
    language: string;
    parentId: string | null;
    authorId: string;
    requestId: string;
    requestHash: string;
    displayName: string;
    body: string;
    state: CommentState;
    onRevisionId: string;
}
export interface CommentRecord {
    commentId: string;
    postId: string;
    language: string;
    parentId: string | null;
    authorId: string | null;
    authorErasedAt: Date | null;
    requestId: string | null;
    requestHash: string | null;
    displayName: string | null;
    body: string | null;
    state: CommentState;
    onRevisionId: string;
    createdAt: Date;
    createdAtKey: string;
    firstApprovedAt: Date | null;
    firstApprovedAtKey: string | null;
    removal: CommentRemoval | null;
    removedAt: Date | null;
}
export interface CommentPublicRow extends CommentRecord {
    parentState: CommentState | null;
    parentRemoval: CommentRemoval | null;
    hasVisibleChild: boolean;
}
export interface ModerationQueueRow extends CommentRecord {
    reportCount: number;
    reportReasons: ReportReason[];
}
export interface CommentDecisionRecord {
    decisionId: string;
    commentId: string;
    origin: "human" | "policy";
    actorId: string | null;
    decision: "approve" | "reject" | "redact";
    fromState: CommentState | null;
    toState: CommentState;
    reason: ReportReason | null;
    note: string | null;
    createdAt: Date;
}
export type CommentDecisionInsertRecord = Omit<CommentDecisionRecord, "createdAt">;
export interface CommentReportRecord {
    reportId: string;
    commentId: string;
    reporterId: string | null;
    reason: ReportReason;
    createdAt: Date;
}
export type CommentReportInsertRecord = Omit<CommentReportRecord, "createdAt">;
/** Marker of the optional community store capability (versioned, additive). */
export declare const COMMUNITY_STORE: unique symbol;
export interface CommunityStore extends Store {
    readonly [COMMUNITY_STORE]: {
        version: 1;
        primitives: readonly string[];
    };
    transaction<T>(work: (tx: CommunityStoreTransaction) => Promise<T>): Promise<T>;
}
type After<Key extends string> = {
    [K in Key]: string;
} & {
    commentId: string;
};
/** Persistence of the community. Every instant comes from the clock of the database. */
export interface CommunityStoreTransaction extends StoreTransaction {
    /** False when the slug or the actor is already taken in the organization. */
    insertContributor(organizationId: string, contributor: ContributorInsertRecord): Promise<boolean>;
    getContributor(organizationId: string, contributorId: string): Promise<ContributorRecord | null>;
    findContributorBySlug(organizationId: string, slug: string): Promise<ContributorRecord | null>;
    findContributorByActor(organizationId: string, actorId: string): Promise<ContributorRecord | null>;
    getContributors(organizationId: string, contributorIds: string[]): Promise<ContributorRecord[]>;
    /** Writes the patch and the next version; false when the version is not the expected one or a unique value is taken. */
    updateContributor(organizationId: string, contributorId: string, expectedVersion: number, patch: Pick<ContributorRecord, "name" | "slug" | "actorId" | "avatarMediaKey" | "state" | "createdBy">): Promise<boolean>;
    getContributorBio(organizationId: string, contributorId: string, language: string): Promise<string | null>;
    setContributorBio(organizationId: string, contributorId: string, language: string, bio: string): Promise<void>;
    deleteContributorBio(organizationId: string, contributorId: string, language: string): Promise<void>;
    deleteContributorBios(organizationId: string, contributorId: string): Promise<void>;
    /**
     * Contributors that were not erased, by creation. A `postId` in `after` goes on inside the same contributor (public
     * scope only); null goes to the next one. The public scope returns only contributors with a candidate after it.
     */
    listContributors(organizationId: string, input: {
        scope: "editorial" | "public";
        language: string;
        after: {
            createdAtKey: string;
            contributorId: string;
            postId: string | null;
        } | null;
        limit: number;
    }): Promise<ContributorListRow[]>;
    /** Current publications that credit the contributor, by post and language: in one language, or in every one when it is null. */
    listContributorPublishedPostIds(organizationId: string, contributorId: string, language: string | null, limit?: number): Promise<{
        postId: string;
        language: string;
    }[]>;
    insertRevisionCredits(organizationId: string, revisionId: string, credits: {
        contributorId: string;
        role: string;
        ordinal: number;
    }[]): Promise<void>;
    /** Credits of a revision, in order. */
    getRevisionCredits(organizationId: string, revisionId: string): Promise<RevisionCreditRecord[]>;
    /** As `listPublications`, only those that credit a contributor who was not erased. */
    listPublicationsByContributor(organizationId: string, input: {
        language: string;
        contributorId: string;
        category?: string;
        tag?: string;
        after: {
            listingKey: string;
            postId: string;
        } | null;
        limit: number;
    }): Promise<(PublicationRecord & {
        listingKey: string;
    })[]>;
    getMediaContributors(organizationId: string, key: string): Promise<{
        contributorId: string;
        state: "active" | "archived";
    }[]>;
    /** Whether anything alive still uses the key; the media catalog and the event log do not count. */
    isMediaReferenced(organizationId: string, key: string): Promise<boolean>;
    /** Transaction locks that no row holds: writes of one commenter, the contributors of an organization, the pending comments of an author. */
    lockCommenter(organizationId: string, actorId: string, mode: "shared" | "exclusive"): Promise<void>;
    lockContributors(organizationId: string, mode: "shared" | "exclusive"): Promise<void>;
    lockPending(organizationId: string, authorId: string): Promise<void>;
    getCommentThread(organizationId: string, postId: string, language: string, lock: "read" | "share" | "update"): Promise<CommentThreadRecord | null>;
    /** False when the discussion already exists. */
    insertCommentThread(organizationId: string, postId: string, language: string, status: "open" | "closed"): Promise<boolean>;
    updateCommentThread(organizationId: string, postId: string, language: string, status: "open" | "closed"): Promise<void>;
    /** An approved comment is born with its first approval at the instant of its creation. False when the request already exists. */
    insertComment(organizationId: string, comment: CommentInsertRecord): Promise<boolean>;
    findCommentByRequest(organizationId: string, authorId: string, requestId: string): Promise<CommentRecord | null>;
    getComment(organizationId: string, commentId: string, lock?: "share" | "update"): Promise<CommentRecord | null>;
    /** Pending comments of the author that were not removed. */
    countPendingComments(organizationId: string, authorId: string): Promise<number>;
    /** Records the first approval once. */
    updateCommentState(organizationId: string, commentId: string, state: CommentState): Promise<void>;
    /** Removes the comment and erases its body, name and hash and the notes of its decisions. */
    removeComment(organizationId: string, commentId: string, removal: CommentRemoval): Promise<void>;
    /** Visible comments and the removed ones that still hold a visible reply, by first approval. */
    listPublicComments(organizationId: string, input: {
        postId: string;
        language: string;
        rejectedParentReplies: CommunityPreferences["rejectedParentReplies"];
        after: After<"firstApprovedAtKey"> | null;
        limit: number;
    }): Promise<CommentPublicRow[]>;
    /** Comments of the author that were not removed, by creation. */
    listMyComments(organizationId: string, input: {
        authorId: string;
        postId?: string;
        languages: string[];
        after: After<"createdAtKey"> | null;
        limit: number;
    }): Promise<CommentRecord[]>;
    /** Comments of a state that were not removed, by creation; `reported` keeps only those with, or without, a report. */
    listModerationQueue(organizationId: string, input: {
        language: string;
        postId?: string;
        state: CommentState;
        reported?: boolean;
        after: After<"createdAtKey"> | null;
        limit: number;
    }): Promise<ModerationQueueRow[]>;
    insertCommentDecision(organizationId: string, decision: CommentDecisionInsertRecord): Promise<void>;
    /** In the order they were taken. */
    listCommentDecisions(organizationId: string, commentId: string): Promise<CommentDecisionRecord[]>;
    /** False when this reporter already reported the comment. */
    insertReport(organizationId: string, report: CommentReportInsertRecord): Promise<boolean>;
    findReport(organizationId: string, commentId: string, reporterId: string): Promise<CommentReportRecord | null>;
    /** Number of reports by reason, only for the reasons present. */
    getCommentReportSummary(organizationId: string, commentId: string): Promise<Partial<Record<ReportReason, number>>>;
    /**
     * Batches of an erasure, by ID; a treated row is no longer a candidate, so the next batch goes on from there. Comments
     * lose the author and the request, and the ones still standing are removed as `erased`; `removed` tells those apart.
     */
    eraseCommenterComments(organizationId: string, actorId: string, limit: number): Promise<{
        commentId: string;
        postId: string;
        language: string;
        removed: boolean;
    }[]>;
    eraseCommenterReports(organizationId: string, actorId: string, limit: number): Promise<number>;
    /**
     * Unlinks the actor from contributors, as their actor or creator, with a new version; the public profile stays. It answers
     * only how many, because nothing may name them next to the comments that became anonymous.
     */
    eraseCommenterContributors(organizationId: string, actorId: string, limit: number): Promise<number>;
    /** Rows of the three tables that still name the actor. */
    countEraseCommenterRemaining(organizationId: string, actorId: string): Promise<number>;
    /** As `insertEvent` for each one, in order, in a single write: a contributor may be credited in thousands of publications. */
    insertEvents(organizationId: string, events: DomainEvent[]): Promise<void>;
}
/** A visible comment. The author is never identified, except to themselves by `mine`. */
export interface PublicCommentItem {
    commentId: string;
    parentId: string | null;
    displayName: string;
    body: string;
    createdAt: Date;
    approvedAt: Date | null;
    onRevisionId: string;
    mine: boolean;
}
/** Place of a removed comment that still has visible replies. */
export interface RemovedCommentMarker {
    commentId: string;
    parentId: string | null;
    createdAt: Date;
    onRevisionId: string;
    mine: boolean;
    removed: true;
}
export interface CommentOwnItem {
    commentId: string;
    postId: string;
    language: string;
    parentId: string | null;
    displayName: string;
    body: string;
    state: CommentState;
    createdAt: Date;
    approvedAt: Date | null;
    onRevisionId: string;
}
export interface ModerationQueueItem extends CommentOwnItem {
    reportCount: number;
    /** Distinct reasons, never who reported. */
    reportReasons: ReportReason[];
}
export interface CommentHistory {
    commentId: string;
    postId: string;
    language: string;
    state: CommentState;
    removal: CommentRemoval | null;
    authorErased: boolean;
    decisions: Omit<CommentDecisionRecord, "commentId">[];
    reportsByReason: Partial<Record<ReportReason, number>>;
}
type PublicContributor = {
    contributorId: string;
    name: string;
    slug: string;
    avatarMediaKey: string | null;
    bio: string | null;
};
type EditorialContributor = PublicContributor & {
    state: "active" | "archived";
    version: number;
    actorId: string | null;
};
type Paging = {
    cursor?: string | null;
    limit?: number;
};
type Listing<T> = {
    items: T[];
    cursor: string | null;
};
/** Contributors, comments and moderation, returned by `createScriptum` next to the editorial commands. */
export interface CommunityRunner {
    createContributor(ctx: Context, input: {
        name: string;
        slug: string;
        actorId?: string;
        avatarMediaKey?: string;
        language?: string;
        bio?: string;
    }): Promise<Result<{
        contributorId: string;
        version: number;
    }>>;
    /** Changes only the fields given; null unlinks the actor or removes the avatar. `removedMediaKey` is the avatar no longer used here. */
    updateContributor(ctx: Context, input: {
        contributorId: string;
        expectedVersion: number;
        name?: string;
        slug?: string;
        actorId?: string | null;
        avatarMediaKey?: string | null;
    }): Promise<Result<{
        contributorId: string;
        version: number;
        removedMediaKey: string | null;
    }>>;
    /** Sets the bio of one language; an empty bio removes it. */
    localizeContributor(ctx: Context, input: {
        contributorId: string;
        language: string;
        bio: string;
    }): Promise<Result<{
        contributorId: string;
        language: string;
    }>>;
    /** Stops new credits and keeps the existing ones. */
    archiveContributor(ctx: Context, input: {
        contributorId: string;
    }): Promise<Result<{
        contributorId: string;
        archived: boolean;
    }>>;
    /** Erases the personal data of a contributor for good; the ID stays in the history, outside every public read. */
    eraseContributor(ctx: Context, input: {
        contributorId: string;
        confirm: true;
    }): Promise<Result<{
        contributorId: string;
        removedMediaKey: string | null;
    }>>;
    /** Stop only at `cursor: null`: in the public scope a page may be short, or empty, before the end. */
    listContributors(ctx: Context, input: {
        language: string;
        scope?: "editorial";
    } & Paging): Promise<Result<Listing<EditorialContributor>>>;
    listContributors(ctx: Context, input: {
        language: string;
        scope: "public";
    } & Paging): Promise<Result<Listing<PublicContributor>>>;
    getContributor(ctx: Context, input: {
        contributorId: string;
        language: string;
    }): Promise<Result<EditorialContributor>>;
    getContributor(ctx: Context, input: {
        slug: string;
        language: string;
    }): Promise<Result<PublicContributor>>;
    setCommentThread(ctx: Context, input: {
        postId: string;
        language: string;
        status: "open" | "closed";
        expectedStatus: "open" | "closed";
    }): Promise<Result<{
        postId: string;
        language: string;
        status: "open" | "closed";
    }>>;
    /** Repeating a `requestId` with the same content returns the first comment. */
    createComment(ctx: Context, input: {
        postId: string;
        language: string;
        requestId: string;
        parentId?: string | null;
        body: string;
        displayName: string;
    }): Promise<Result<{
        commentId: string;
        state: CommentState;
        created: boolean;
        removal: CommentRemoval | null;
    }>>;
    /** The author takes the comment back for good. */
    withdrawComment(ctx: Context, input: {
        commentId: string;
        confirm: true;
    }): Promise<Result<{
        commentId: string;
        removal: "withdrawn";
    }>>;
    listComments(ctx: Context, input: {
        postId: string;
        language: string;
    } & Paging): Promise<Result<Listing<PublicCommentItem | RemovedCommentMarker>>>;
    /** Comments of the caller that were not removed, pending and rejected ones included. */
    listMyComments(ctx: Context, input: {
        postId?: string;
        language?: string;
    } & Paging): Promise<Result<Listing<CommentOwnItem>>>;
    reportComment(ctx: Context, input: {
        commentId: string;
        reason: ReportReason;
    }): Promise<Result<{
        reportId: string;
        created: boolean;
    }>>;
    moderateComment(ctx: Context, input: {
        commentId: string;
        expectedState: CommentState;
        decision: "approve" | "reject";
        reason?: ReportReason;
        note?: string;
    }): Promise<Result<{
        commentId: string;
        decisionId: string;
        state: CommentState;
    }>>;
    /** Erases the content of a comment for good and records why. */
    redactComment(ctx: Context, input: {
        commentId: string;
        reason: ReportReason;
        confirm: true;
    }): Promise<Result<{
        commentId: string;
        decisionId: string;
    }>>;
    /** Without `postId` it asks the policy for every post of the language. */
    listModerationQueue(ctx: Context, input: {
        language: string;
        postId?: string;
        state?: CommentState;
        reported?: boolean;
    } & Paging): Promise<Result<Listing<ModerationQueueItem>>>;
    getCommentHistory(ctx: Context, input: {
        commentId: string;
    }): Promise<Result<CommentHistory>>;
    /**
     * Host call without a context: erases one batch of the personal data of a commenter. Comments and reports stay as
     * anonymous rows. First stop the person from writing, then call it until `remaining` is 0. It works with the community off.
     */
    eraseCommenter(input: {
        organizationId: string;
        actorId: string;
        limit?: number;
    }): Promise<Result<{
        comments: number;
        reports: number;
        remaining: number;
    }>>;
    /**
     * Host call without a context: whether anything that Scriptum tracks still uses a media key. Ask before you delete the
     * file. Media named only inside a `host` format document is not tracked.
     */
    isMediaReferenced(input: {
        organizationId: string;
        key: string;
    }): Promise<Result<{
        referenced: boolean;
    }>>;
}
export {};
