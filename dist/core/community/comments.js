import { randomUUID } from "node:crypto";
import { fail, Failure, unsupported } from "../failure.js";
import { digest } from "../validation.js";
import { decodePosition, encodePosition, invalidCursor } from "./cursors.js";
import { policyTools, RETRY } from "./dependencies.js";
import { lengthIssues } from "./settings.js";
export const ownItem = (row) => ({
    commentId: row.commentId, postId: row.postId, language: row.language, parentId: row.parentId, displayName: row.displayName, body: row.body,
    state: row.state, createdAt: row.createdAt, approvedAt: row.firstApprovedAt, onRevisionId: row.onRevisionId,
});
export function createCommentCommands(deps) {
    const { input, command, parse, human, undelegated, actor, rules } = deps;
    const { transaction, allows, versioned, authorized } = policyTools(deps);
    const gate = () => { if (!deps.enabled)
        throw unsupported("The community is off in this instance"); };
    const commenter = (ctx) => (tx) => tx.lockCommenter(ctx.organizationId, ctx.actor.id, "shared");
    const find = async (ctx, commentId) => await transaction(tx => tx.getComment(ctx.organizationId, commentId)) ?? fail("not_found", "Comment not found");
    /**
     * The request that this author already sent, or null. Another resource gets no hint of the first one, and a removed
     * comment has no content left to compare.
     */
    async function replay(tx, ctx, data, hash) {
        const found = await tx.findCommentByRequest(ctx.organizationId, ctx.actor.id, data.requestId);
        if (!found)
            return null;
        const sameResource = found.postId === data.postId && found.language === data.language && found.parentId === (data.parentId ?? null);
        if (!sameResource || (found.removal === null && found.requestHash !== hash))
            return fail("key_conflict", "The same request was used for a different comment");
        return { commentId: found.commentId, state: found.state, created: false, removal: found.removal };
    }
    /** Writes a new comment in the global lock order. Every refusal first looks for the same request, which another call may have stored. */
    async function insert(tx, ctx, data, hash, state, rules) {
        const org = ctx.organizationId;
        const { postId, language } = data;
        const parentId = data.parentId ?? null;
        const refuse = async (failure) => {
            const existing = await replay(tx, ctx, data, hash);
            if (existing)
                return existing;
            throw failure;
        };
        const closed = () => refuse(new Failure("conflict", "The discussion is closed"));
        const publication = await tx.lockPost(org, postId, "share") ? await tx.getPublication(org, postId, language) : null;
        if (!publication)
            return refuse(new Failure("not_found", "Nothing is published for this post and language"));
        let thread = await tx.getCommentThread(org, postId, language, "share");
        if (!thread) {
            if (rules.threadDefault === "closed")
                return closed();
            await tx.insertCommentThread(org, postId, language, "open");
            thread = await tx.getCommentThread(org, postId, language, "share");
        }
        if (thread.status === "closed")
            return closed();
        await tx.lockPending(org, ctx.actor.id);
        const existing = await replay(tx, ctx, data, hash);
        if (existing)
            return existing;
        if (state === "pending" && await tx.countPendingComments(org, ctx.actor.id) >= rules.limits.commentsPerAuthorPending) {
            return fail("conflict", "Too many comments of this author wait for moderation");
        }
        if (parentId !== null) {
            const parent = await tx.getComment(org, parentId, "share");
            const open = parent && parent.postId === postId && parent.language === language && parent.parentId === null && parent.state === "approved" && parent.removal === null;
            if (!open)
                return fail("conflict", "The parent comment does not take replies");
        }
        const commentId = randomUUID();
        const inserted = await tx.insertComment(org, {
            commentId, postId, language, parentId, authorId: ctx.actor.id, requestId: data.requestId, requestHash: hash,
            displayName: data.displayName, body: data.body, state, onRevisionId: publication.revisionId,
        });
        if (!inserted)
            return await replay(tx, ctx, data, hash) ?? fail("unavailable", "The request changed meanwhile; retry");
        const decisionId = randomUUID();
        if (state === "approved") {
            await tx.insertCommentDecision(org, { decisionId, commentId, origin: "policy", actorId: null, decision: "approve", fromState: null, toState: "approved", reason: null, note: null });
        }
        await tx.insertEvent(org, { type: "comment.created", postId, data: { commentId, postId, language, parentId, state } });
        if (state === "approved") {
            await tx.insertEvent(org, { type: "comment.moderated", postId, data: { commentId, postId, language, decisionId, decision: "approve", from: null, to: "approved" } });
        }
        return { commentId, state, created: true, removal: null };
    }
    /**
     * Three phases, because no policy is asked inside a transaction: the request is looked up under the version of the basic
     * decision, then the policy decides the first state, then the write checks everything again under the same version.
     */
    const createComment = (ctx, raw) => command("createComment", ctx, async (meter) => {
        const data = parse(input.createComment, raw);
        human(ctx);
        gate();
        const org = ctx.organizationId;
        const { postId, language, body, displayName } = data;
        const parentId = data.parentId ?? null;
        const inForce = await rules(org);
        // Settings that got stricter never refuse a request that was already accepted, so this waits until the lookup.
        const violations = [
            ...lengthIssues(inForce, [{ path: "body", value: body, limit: "commentBody" }, { path: "displayName", value: displayName, limit: "displayName" }]),
            ...(parentId !== null && inForce.replies === "none" ? [{ path: "parentId", message: "Replies are off" }] : []),
        ];
        const hash = digest({ postId, language, parentId, body, displayName });
        const check = (action) => ({ principal: actor(ctx), action, language, postId });
        const underVersion = (version, work) => transaction(async (tx) => {
            await commenter(ctx)(tx);
            return await tx.lockPolicyVersion(org) === version ? work(tx) : RETRY;
        });
        return versioned(ctx, meter, async (version) => {
            if (!(await allows(ctx, version, [check("comment.create"), check("publication.read")])))
                return fail("access_denied", "Access denied");
            const known = await underVersion(version, tx => replay(tx, ctx, data, hash));
            if (known !== null)
                return known;
            if (violations.length > 0)
                fail("invalid_input", "Invalid input", violations);
            const approved = inForce.moderation === "policy" && await allows(ctx, version, [check("comment.publish")]);
            return underVersion(version, tx => insert(tx, ctx, data, hash, approved ? "approved" : "pending", inForce));
        });
    });
    const withdrawComment = (ctx, raw) => command("withdrawComment", ctx, async (meter) => {
        const { commentId } = parse(input.withdrawComment, raw);
        human(ctx);
        gate();
        const org = ctx.organizationId;
        // Whoever is not the author, or no longer is, learns nothing about the state of the comment.
        const owned = (comment) => comment.authorId === ctx.actor.id ? comment : fail("access_denied", "Only its author can withdraw a comment");
        const { postId, language } = owned(await find(ctx, commentId));
        return authorized(ctx, meter, [{ principal: actor(ctx), action: "comment.withdraw", language, postId }], async (tx) => {
            if (owned((await tx.getComment(org, commentId, "update"))).removal !== null)
                fail("conflict", "The comment was already removed");
            await tx.removeComment(org, commentId, "withdrawn");
            await tx.insertEvent(org, { type: "comment.removed", postId, data: { commentId, postId, language, removal: "withdrawn" } });
            return { commentId, removal: "withdrawn" };
        }, commenter(ctx));
    });
    const setCommentThread = (ctx, raw) => command("setCommentThread", ctx, async (meter) => {
        const { postId, language, status, expectedStatus } = parse(input.setCommentThread, raw);
        human(ctx);
        gate();
        const org = ctx.organizationId;
        const { threadDefault } = await rules(org);
        return authorized(ctx, meter, [{ principal: actor(ctx), action: "comment.moderate", language, postId }], async (tx) => {
            if (!(await tx.lockPost(org, postId, "share")))
                fail("not_found", "Post not found");
            const expect = (current) => { if (current !== expectedStatus)
                fail("conflict", `The discussion is ${current}`); };
            let thread = await tx.getCommentThread(org, postId, language, "update");
            let changed = false;
            if (!thread) {
                expect(threadDefault);
                changed = await tx.insertCommentThread(org, postId, language, status);
                thread = (await tx.getCommentThread(org, postId, language, "update"));
            }
            if (!changed) {
                expect(thread.status);
                changed = thread.status !== status;
                if (changed)
                    await tx.updateCommentThread(org, postId, language, status);
            }
            if (changed)
                await tx.insertEvent(org, { type: "comment.thread_changed", postId, data: { postId, language, status } });
            return { postId, language, status };
        });
    });
    function publicView(row, viewer) {
        const { commentId, createdAt, onRevisionId } = row;
        // A reply that outlives a rejected parent shows no trace of it.
        const parentId = row.parentState === "rejected" ? null : row.parentId;
        const mine = row.authorId === viewer;
        return row.removal !== null ? { commentId, parentId, createdAt, onRevisionId, mine, removed: true }
            : { commentId, parentId, displayName: row.displayName, body: row.body, createdAt, approvedAt: row.firstApprovedAt, onRevisionId, mine };
    }
    const listComments = (ctx, raw) => command("listComments", ctx, async (meter) => {
        const { postId, language, cursor, limit } = parse(input.listComments, raw);
        const org = ctx.organizationId;
        const bound = [org, postId, language];
        const after = decodePosition("comments", bound, cursor);
        undelegated(ctx);
        gate();
        const { rejectedParentReplies } = await rules(org);
        const check = (action) => ({ principal: actor(ctx), action, language, postId });
        const rows = await authorized(ctx, meter, [check("comment.read"), check("publication.read")], async (tx) => {
            if (!(await tx.getPublication(org, postId, language)))
                return fail("not_found", "Nothing is published for this post and language");
            return tx.listPublicComments(org, { postId, language, rejectedParentReplies, limit: limit + 1, after: after && { firstApprovedAtKey: after.key, commentId: after.id } });
        });
        const page = rows.slice(0, limit);
        const last = rows.length > limit ? page.at(-1) : null;
        return {
            items: page.map(row => publicView(row, ctx.actor.id)),
            cursor: last && encodePosition("comments", bound, { key: last.firstApprovedAtKey, id: last.commentId }),
        };
    });
    const listMyComments = (ctx, raw) => command("listMyComments", ctx, async (meter) => {
        const { postId, language, cursor, limit } = parse(input.listMyComments, raw);
        const org = ctx.organizationId;
        // The person is not in it: a cursor kept after an erasure would still tell whose the comment was.
        const bound = [org, postId ?? "*", language ?? "*"];
        const after = decodePosition("ownComments", bound, cursor);
        human(ctx);
        gate();
        const rows = await ownRows(ctx, meter, { ...(postId === undefined ? {} : { postId }), language, limit: limit + 1, after: after && { createdAtKey: after.key, commentId: after.id } });
        const page = rows.slice(0, limit);
        const last = rows.length > limit ? page.at(-1) : null;
        return { items: page.map(ownItem), cursor: last && encodePosition("ownComments", bound, { key: last.createdAtKey, id: last.commentId }) };
    });
    /** Comments of the caller in the language asked for, or in every enabled one that the policy allows. */
    async function ownRows(ctx, meter, { language, postId, ...page }) {
        meter.policyAttempts = 1;
        const version = await transaction(tx => tx.readPolicyVersion(ctx.organizationId));
        const allowed = [];
        for (const candidate of language === undefined ? deps.languages : [language]) {
            const check = { principal: actor(ctx), action: "comment.read.own", language: candidate, ...(postId === undefined ? {} : { postId }) };
            if (await allows(ctx, version, [check]))
                allowed.push(candidate);
            else if (language !== undefined)
                fail("access_denied", "Access denied");
        }
        return transaction(async (tx) => {
            if (page.after && (await tx.getComment(ctx.organizationId, page.after.commentId))?.authorId !== ctx.actor.id)
                return invalidCursor();
            return tx.listMyComments(ctx.organizationId, { authorId: ctx.actor.id, languages: allowed, ...(postId === undefined ? {} : { postId }), ...page });
        });
    }
    const reportComment = (ctx, raw) => command("reportComment", ctx, async (meter) => {
        const { commentId, reason } = parse(input.reportComment, raw);
        human(ctx);
        gate();
        const org = ctx.organizationId;
        const { rejectedParentReplies } = await rules(org);
        const { postId, language } = await find(ctx, commentId);
        const check = (action) => ({ principal: actor(ctx), action, language, postId });
        return authorized(ctx, meter, [check("comment.report"), check("publication.read")], async (tx) => {
            const comment = (await tx.getComment(org, commentId, "share"));
            const mine = async () => {
                const report = await tx.findReport(org, commentId, ctx.actor.id);
                return report && { reportId: report.reportId, created: false };
            };
            const existing = await mine();
            if (existing)
                return existing;
            const parent = comment.parentId === null ? null : await tx.getComment(org, comment.parentId);
            const visible = comment.state === "approved" && comment.removal === null && await tx.getPublication(org, postId, language) !== null
                && (parent?.state !== "rejected" || rejectedParentReplies === "visibleWithoutParent");
            if (!visible)
                fail("conflict", "The comment is not visible");
            const reportId = randomUUID();
            if (await tx.insertReport(org, { reportId, commentId, reporterId: ctx.actor.id, reason }))
                return { reportId, created: true };
            return await mine() ?? fail("unavailable", "The report changed meanwhile; retry");
        }, commenter(ctx));
    });
    return { setCommentThread, createComment, withdrawComment, listComments, listMyComments, reportComment };
}
