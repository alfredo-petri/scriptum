import { randomUUID } from "node:crypto";
import { fail, unsupported } from "../failure.js";
import { ownItem } from "./comments.js";
import { decodePosition, encodePosition } from "./cursors.js";
import { policyTools, RETRY } from "./dependencies.js";
import { lengthIssues } from "./settings.js";
export function createModerationCommands(deps) {
    const { input, command, parse, human, undelegated, actor, rules } = deps;
    const { transaction, allows, versioned, authorized } = policyTools(deps);
    const gate = () => { if (!deps.enabled)
        throw unsupported("The community is off in this instance"); };
    const find = async (ctx, commentId) => await transaction(tx => tx.getComment(ctx.organizationId, commentId)) ?? fail("not_found", "Comment not found");
    const moderate = (ctx, { language, postId }) => ({ principal: actor(ctx), action: "comment.moderate", language, ...(postId === undefined ? {} : { postId }) });
    return {
        moderateComment: (ctx, raw) => command("moderateComment", ctx, async (meter) => {
            const { commentId, expectedState, decision, reason = null, note = null } = parse(input.moderateComment, raw);
            human(ctx);
            gate();
            const org = ctx.organizationId;
            const issues = lengthIssues(await rules(org), [{ path: "note", value: note, limit: "moderationNote" }]);
            if (issues.length > 0)
                fail("invalid_input", "Invalid input", issues);
            const { postId, language } = await find(ctx, commentId);
            return authorized(ctx, meter, [moderate(ctx, { postId, language })], async (tx) => {
                const { state: from, removal } = (await tx.getComment(org, commentId, "update"));
                const state = decision === "approve" ? "approved" : "rejected";
                if (removal !== null)
                    fail("conflict", "The comment was removed");
                if (from !== expectedState)
                    fail("conflict", `The comment is ${from}`);
                if (from === state)
                    fail("conflict", `The comment is already ${state}`);
                const decisionId = randomUUID();
                await tx.updateCommentState(org, commentId, state);
                await tx.insertCommentDecision(org, { decisionId, commentId, origin: "human", actorId: ctx.actor.id, decision, fromState: from, toState: state, reason, note });
                await tx.insertEvent(org, { type: "comment.moderated", postId, data: { commentId, postId, language, decisionId, decision, from, to: state, ...(reason ? { reason } : {}) } });
                return { commentId, decisionId, state };
            });
        }),
        redactComment: (ctx, raw) => command("redactComment", ctx, async (meter) => {
            const { commentId, reason } = parse(input.redactComment, raw);
            human(ctx);
            gate();
            const org = ctx.organizationId;
            await rules(org);
            const { postId, language } = await find(ctx, commentId);
            return authorized(ctx, meter, [moderate(ctx, { postId, language })], async (tx) => {
                const { state, removal } = (await tx.getComment(org, commentId, "update"));
                if (removal !== null)
                    fail("conflict", "The comment was already removed");
                const decisionId = randomUUID();
                await tx.removeComment(org, commentId, "redacted");
                await tx.insertCommentDecision(org, { decisionId, commentId, origin: "human", actorId: ctx.actor.id, decision: "redact", fromState: state, toState: state, reason, note: null });
                await tx.insertEvent(org, { type: "comment.moderated", postId, data: { commentId, postId, language, decisionId, decision: "redact", from: state, to: state, reason } });
                await tx.insertEvent(org, { type: "comment.removed", postId, data: { commentId, postId, language, removal: "redacted" } });
                return { commentId, decisionId };
            });
        }),
        /**
         * Without a post, the policy first answers for the whole language, and then once per post of the page: a refusal there
         * contradicts the first answer, so the read fails closed instead of leaving out rows that the caller could count.
         */
        listModerationQueue: (ctx, raw) => command("listModerationQueue", ctx, async (meter) => {
            const { language, postId, state, reported, cursor, limit } = parse(input.listModerationQueue, raw);
            const org = ctx.organizationId;
            const bound = [org, language, postId ?? null, state, reported ?? null];
            const after = decodePosition("moderation", bound, cursor);
            undelegated(ctx);
            gate();
            await rules(org);
            const denied = () => fail("access_denied", "Access denied");
            const filters = { language, state, ...(postId === undefined ? {} : { postId }), ...(reported === undefined ? {} : { reported }) };
            const rows = await versioned(ctx, meter, async (version) => {
                if (!(await allows(ctx, version, [moderate(ctx, filters)])))
                    return denied();
                const page = await transaction(async (tx) => await tx.lockPolicyVersion(org) === version
                    ? tx.listModerationQueue(org, { ...filters, limit: limit + 1, after: after && { createdAtKey: after.key, commentId: after.id } }) : RETRY);
                if (page === RETRY || postId !== undefined)
                    return page;
                for (const post of new Set(page.map(row => row.postId)))
                    if (!(await allows(ctx, version, [moderate(ctx, { language, postId: post })])))
                        return denied();
                return page;
            });
            const page = rows.slice(0, limit);
            const last = rows.length > limit ? page.at(-1) : null;
            return {
                items: page.map(row => ({ ...ownItem(row), reportCount: row.reportCount, reportReasons: row.reportReasons })),
                cursor: last && encodePosition("moderation", bound, { key: last.createdAtKey, id: last.commentId }),
            };
        }),
        getCommentHistory: (ctx, raw) => command("getCommentHistory", ctx, async (meter) => {
            const { commentId } = parse(input.commentRef, raw);
            undelegated(ctx);
            gate();
            const org = ctx.organizationId;
            await rules(org);
            const { postId, language } = await find(ctx, commentId);
            return authorized(ctx, meter, [moderate(ctx, { postId, language })], async (tx) => {
                const comment = (await tx.getComment(org, commentId));
                const decisions = await tx.listCommentDecisions(org, commentId);
                return {
                    commentId, postId, language, state: comment.state, removal: comment.removal, authorErased: comment.authorErasedAt !== null,
                    decisions: decisions.map(({ commentId: _, ...decision }) => decision),
                    reportsByReason: await tx.getCommentReportSummary(org, commentId),
                };
            });
        }),
    };
}
