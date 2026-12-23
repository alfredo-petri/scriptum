import type { CommunityLimits } from "./types.ts";
/** Built-in value and accepted range of the community limits; the host picks inside the range and an organization below the host. */
export declare const COMMUNITY_LIMITS: {
    readonly contributorName: {
        readonly value: 200;
        readonly max: 1000;
    };
    readonly contributorBio: {
        readonly value: 2000;
        readonly max: 20000;
    };
    readonly creditsPerRevision: {
        readonly value: 16;
        readonly max: 1000;
    };
    readonly commentBody: {
        readonly value: 5000;
        readonly max: 50000;
    };
    readonly displayName: {
        readonly value: 100;
        readonly max: 1000;
    };
    readonly moderationNote: {
        readonly value: 1000;
        readonly max: 10000;
    };
    readonly commentsPerAuthorPending: {
        readonly value: 20;
        readonly max: 1000;
    };
    readonly eraseBatch: {
        readonly value: 100;
        readonly max: 500;
    };
};
export declare const COMMUNITY_LIMIT_DEFAULTS: Required<CommunityLimits>;
