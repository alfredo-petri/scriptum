import { COMMUNITY_STORE } from "./types.js";
const primitives = {
    insertContributor: true, getContributor: true, findContributorBySlug: true, findContributorByActor: true, getContributors: true, updateContributor: true,
    getContributorBio: true, setContributorBio: true, deleteContributorBio: true, deleteContributorBios: true, listContributors: true, listContributorPublishedPostIds: true,
    insertRevisionCredits: true, getRevisionCredits: true, listPublicationsByContributor: true, getMediaContributors: true, isMediaReferenced: true,
    lockCommenter: true, lockContributors: true, lockPending: true, getCommentThread: true, insertCommentThread: true, updateCommentThread: true,
    insertComment: true, findCommentByRequest: true, getComment: true, countPendingComments: true, updateCommentState: true, removeComment: true,
    listPublicComments: true, listMyComments: true, listModerationQueue: true, insertCommentDecision: true, listCommentDecisions: true,
    insertReport: true, findReport: true, getCommentReportSummary: true,
    eraseCommenterComments: true, eraseCommenterReports: true, eraseCommenterContributors: true, countEraseCommenterRemaining: true, insertEvents: true,
};
export const COMMUNITY_STORE_PRIMITIVES = Object.keys(primitives);
/** The store as a community store, or null when its mark, version, list or transaction is not exactly the supported one. */
export function validCommunityStore(store) {
    const mark = store[COMMUNITY_STORE];
    if (typeof mark !== "object" || mark === null)
        return null;
    const { version, primitives: listed } = mark;
    if (version !== 1 || !Array.isArray(listed) || listed.length !== COMMUNITY_STORE_PRIMITIVES.length)
        return null;
    const names = new Set(listed);
    return COMMUNITY_STORE_PRIMITIVES.every(name => names.has(name)) && typeof store.transaction === "function" ? store : null;
}
