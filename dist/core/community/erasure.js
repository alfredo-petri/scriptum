import { fail, unsupported } from "../failure.js";
import { policyTools } from "./dependencies.js";
/** Batch of a call that names no limit. */
const DEFAULT_BATCH = 100;
export function createErasureCommands(deps) {
    const { transaction } = policyTools(deps);
    /** An organization may ask for smaller batches; its settings never stop an erasure, so broken ones leave the value of the host. */
    const batchOf = (organizationId) => deps.rules(organizationId).then(({ limits }) => limits.eraseBatch, () => deps.eraseBatch);
    return {
        eraseCommenter: raw => deps.hostCall("eraseCommenter", async () => {
            const { organizationId: org, actorId, limit } = deps.parse(deps.input.eraseCommenter, raw);
            if (!deps.supported)
                throw unsupported("This store does not support the community");
            const largest = await batchOf(org);
            if (limit !== undefined && limit > largest)
                fail("invalid_input", "Invalid input", [{ path: "limit", message: `Use at most ${largest}` }]);
            const budget = limit ?? Math.min(DEFAULT_BATCH, largest);
            return transaction(async (tx) => {
                // Waits for the writes of this person that are under way, and keeps new ones out until the batch commits.
                await tx.lockCommenter(org, actorId, "exclusive");
                await tx.lockContributors(org, "exclusive");
                const comments = await tx.eraseCommenterComments(org, actorId, budget);
                const reports = comments.length < budget ? await tx.eraseCommenterReports(org, actorId, budget - comments.length) : 0;
                // A contributor keeps a public name, so it never shares a transaction with rows that become anonymous: the same
                // instant, or the same version of both rows, would tell who wrote them. The next call takes the contributors.
                const contributors = comments.length + reports === 0 ? await tx.eraseCommenterContributors(org, actorId, budget) : [];
                const remaining = await tx.countEraseCommenterRemaining(org, actorId);
                await tx.insertEvents(org, [
                    ...comments.filter(({ removed }) => removed).map(({ commentId, postId, language }) => ({ type: "comment.removed", postId, data: { commentId, postId, language, removal: "erased" } })),
                    ...contributors.filter(({ actorIdRemoved }) => actorIdRemoved).map(({ contributorId }) => ({ type: "contributor.updated", postId: null, data: { contributorId } })),
                ]);
                return { comments: comments.length, reports, remaining };
            });
        }),
    };
}
