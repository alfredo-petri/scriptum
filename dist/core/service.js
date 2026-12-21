import { randomUUID } from "node:crypto";
import { defaultLimits, digest, schemas, validateDocument, zodIssues } from "./validation.js";
import { packageVersion } from "./version.js";
const POLICY_ATTEMPTS = 3;
class Failure extends Error {
    error;
    constructor(code, message, issues) {
        super(message);
        this.error = { code, message, retryable: code === "unavailable", ...(issues ? { issues } : {}) };
    }
}
const fail = (code, message, issues) => { throw new Failure(code, message, issues); };
function isTransient(error) {
    for (let current = error; current; current = current.cause) {
        const code = current.code;
        if (typeof code === "string" && (/^(08|40|53|57P)/.test(code) || ["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT"].includes(code)))
            return true;
    }
    return false;
}
const RETRY = Symbol("retry");
const MOVED = Symbol("moved");
export function createScriptum(options) {
    const { store, policy, blocks, telemetry } = options;
    const limits = { ...defaultLimits, ...options.limits };
    const input = schemas(limits, options.languages);
    const checkpoint = async (name) => { await options.checkpoint?.(name); };
    async function command(name, ctx, work) {
        const started = performance.now();
        const meter = { policyAttempts: 0 };
        const finish = (outcome) => {
            try {
                telemetry?.record({
                    command: name,
                    outcome,
                    durationMs: Math.round(performance.now() - started),
                    policyAttempts: meter.policyAttempts,
                    packageVersion,
                    ...(meter.usage ? { usage: meter.usage } : {}),
                });
            }
            catch {
                // Telemetry is best effort: the command outcome is already decided and possibly committed.
            }
        };
        try {
            parse(input.context, ctx);
            const value = await work(meter);
            finish("ok");
            return { ok: true, value };
        }
        catch (error) {
            const failure = error instanceof Failure
                ? error
                : isTransient(error) ? new Failure("unavailable", "Persistence is temporarily unavailable; retry the same request") : null;
            if (!failure)
                throw error;
            finish(failure.error.code);
            return { ok: false, error: failure.error };
        }
    }
    function parse(schema, value) {
        const parsed = schema.safeParse(value);
        if (!parsed.success)
            fail("invalid_input", "Invalid input", zodIssues(parsed.error));
        return parsed.data;
    }
    async function validContent(content) {
        const issues = await validateDocument(blocks, content);
        if (issues.length > 0)
            fail("invalid_input", "Document does not match the registered block schema", issues);
    }
    const actor = (ctx) => ({ type: "actor", id: ctx.actor.id, kind: ctx.actor.kind });
    function human(ctx) {
        if (ctx.actor.kind !== "human" || ctx.delegationId !== undefined) {
            fail("access_denied", "This action requires an explicit human decision");
        }
    }
    /** Delegated executors only read their translation job (spec 002, rules 1 and 5). */
    function undelegated(ctx) {
        if (ctx.delegationId !== undefined)
            fail("access_denied", "A delegated executor may only read its translation job");
    }
    function executor(ctx, delegatorId, checks) {
        if (ctx.actor.kind !== "agent" || ctx.delegationId === undefined)
            fail("access_denied", "A delegated executor is required");
        const principals = [
            { type: "actor", id: delegatorId, kind: "human" },
            { type: "executor", id: ctx.actor.id },
            { type: "delegation", id: ctx.delegationId, delegatorId, executorId: ctx.actor.id },
        ];
        return principals.flatMap(principal => checks.map(check => ({ ...check, principal })));
    }
    /**
     * Authorizes under the current policy version, then performs the work in a transaction
     * that holds that version with a shared lock. A revocation committed in between forces
     * a fresh decision; after the last attempt nothing is written.
     */
    async function authorized(ctx, meter, checks, work) {
        const organizationId = ctx.organizationId;
        for (let attempt = 1; attempt <= POLICY_ATTEMPTS; attempt++) {
            meter.policyAttempts = attempt;
            const version = await store.transaction(tx => tx.readPolicyVersion(organizationId));
            for (const check of checks) {
                const request = { organizationId, policyVersion: version, ...check };
                let allowed;
                try {
                    allowed = await policy.authorize(request);
                }
                catch {
                    return fail("unavailable", "The access policy could not decide; retry");
                }
                if (!allowed)
                    fail("access_denied", "Access denied");
            }
            await checkpoint("authorized");
            const outcome = await store.transaction(async (tx) => {
                const locked = await tx.lockPolicyVersion(organizationId);
                await checkpoint("policy.locked");
                if (locked !== version)
                    return RETRY;
                return { value: await work(tx) };
            });
            if (outcome !== RETRY)
                return outcome.value;
        }
        return fail("unavailable", "Access policy changed during the request; retry");
    }
    const read = (work) => store.transaction(work);
    async function currentRevisionId(tx, organizationId, postId, language) {
        return (await tx.getVariant(organizationId, postId, language))?.currentRevisionId ?? null;
    }
    async function lockPost(tx, organizationId, postId, mode) {
        if (!(await tx.lockPost(organizationId, postId, mode)))
            fail("not_found", "Post not found");
    }
    async function staleDependents(tx, organizationId, postId, language) {
        for (const proposalId of await tx.staleDependentProposals(organizationId, postId, language)) {
            await tx.insertEvent(organizationId, { type: "proposal.staled", postId, data: { proposalId, language } });
        }
    }
    async function transition(tx, ctx, ref, from, to) {
        const org = ctx.organizationId;
        await lockPost(tx, org, ref.postId, "update");
        if ((await currentRevisionId(tx, org, ref.postId, ref.language)) !== ref.revisionId) {
            fail("conflict", "The revision is not the current revision in this language");
        }
        const revision = await tx.getRevision(org, ref.revisionId);
        if (revision?.state !== from)
            fail("conflict", `Expected a ${from} revision`);
        await tx.setRevisionState(org, ref.revisionId, to);
        await tx.insertTransition(org, { revisionId: ref.revisionId, from, to, actorId: ctx.actor.id });
        await tx.insertEvent(org, {
            type: "revision.transitioned",
            postId: ref.postId,
            data: { revisionId: ref.revisionId, language: ref.language, from, to },
        });
        return { revisionId: ref.revisionId, state: to };
    }
    async function operationView(tx, org, operation, created) {
        const proposal = operation.proposalId ? await tx.getProposal(org, operation.proposalId, false) : null;
        return {
            operationId: operation.id,
            status: operation.status,
            created,
            proposal: proposal ? { proposalId: proposal.id, state: proposal.state } : null,
        };
    }
    async function openOperation(ctx, meter, request, generation, regenerates) {
        const org = ctx.organizationId;
        const checks = [
            { principal: actor(ctx), action: "source.read", language: request.sourceLanguage, postId: request.postId },
            { principal: actor(ctx), action: "translation.request", language: request.targetLanguage, postId: request.postId },
        ];
        const keyHash = digest([org, ctx.actor.id, "translate", request.postId, request.sourceLanguage, request.sourceRevisionId,
            request.targetLanguage, request.agent.version, generation]);
        const payloadHash = digest({
            targetBaseRevisionId: request.targetBaseRevisionId,
            agent: request.agent,
            options: request.options,
            limits: request.limits,
            regenerates,
        });
        const recover = async (tx, existing) => {
            if (existing.payloadHash !== payloadHash)
                fail("key_conflict", "The same operation was requested with a different payload");
            return operationView(tx, org, existing, false);
        };
        return authorized(ctx, meter, checks, async (tx) => {
            const existing = await tx.findOperationByKey(org, keyHash);
            if (existing)
                return recover(tx, existing);
            await lockPost(tx, org, request.postId, "share");
            if ((await currentRevisionId(tx, org, request.postId, request.sourceLanguage)) !== request.sourceRevisionId) {
                fail("conflict", "The source revision is no longer current");
            }
            if ((await currentRevisionId(tx, org, request.postId, request.targetLanguage)) !== request.targetBaseRevisionId) {
                fail("conflict", "The target base revision is no longer current");
            }
            const operation = {
                id: randomUUID(),
                keyHash,
                payloadHash,
                delegatorId: ctx.actor.id,
                postId: request.postId,
                sourceLanguage: request.sourceLanguage,
                sourceRevisionId: request.sourceRevisionId,
                targetLanguage: request.targetLanguage,
                targetBaseRevisionId: request.targetBaseRevisionId,
                agent: request.agent,
                options: request.options,
                limits: request.limits,
                generation,
                regeneratesOperationId: regenerates,
                status: "requested",
                proposalId: null,
            };
            await checkpoint("operation.before-insert");
            if (!(await tx.insertOperation(org, operation)))
                return recover(tx, (await tx.findOperationByKey(org, keyHash)));
            await tx.insertEvent(org, {
                type: "translation.requested",
                postId: request.postId,
                data: { operationId: operation.id, sourceRevisionId: request.sourceRevisionId, targetLanguage: request.targetLanguage, regenerates },
            });
            return operationView(tx, org, operation, true);
        });
    }
    async function findOperation(ctx, operationId) {
        return (await read(tx => tx.getOperation(ctx.organizationId, operationId, false))) ?? fail("not_found", "Operation not found");
    }
    async function findProposal(ctx, proposalId) {
        return (await read(tx => tx.getProposal(ctx.organizationId, proposalId, false))) ?? fail("not_found", "Proposal not found");
    }
    const proposalView = (proposal) => ({
        proposalId: proposal.id,
        operationId: proposal.operationId,
        postId: proposal.postId,
        sourceLanguage: proposal.sourceLanguage,
        sourceRevisionId: proposal.sourceRevisionId,
        targetLanguage: proposal.targetLanguage,
        targetBaseRevisionId: proposal.targetBaseRevisionId,
        agentVersion: proposal.agentVersion,
        state: proposal.state,
        result: proposal.result,
        usage: proposal.usage,
        decidedBy: proposal.decidedBy,
        acceptedRevisionId: proposal.acceptedRevisionId,
    });
    const contentOf = (record) => ({
        title: record.title,
        slug: record.slug,
        excerpt: record.excerpt,
        metadata: record.metadata,
        document: record.document,
    });
    return {
        createPost: (ctx, raw) => command("createPost", ctx, async (meter) => {
            const data = parse(input.createPost, raw);
            await validContent(data);
            human(ctx);
            const org = ctx.organizationId;
            return authorized(ctx, meter, [{ principal: actor(ctx), action: "post.create", language: data.language }], async (tx) => {
                const postId = randomUUID();
                const revisionId = randomUUID();
                await tx.insertPost(org, postId, ctx.actor.id);
                await tx.insertRevision(org, {
                    id: revisionId, postId, language: data.language, state: "draft", parentRevisionId: null, authorId: ctx.actor.id,
                    ...contentOf(data), translatedFromLanguage: null, translatedFromRevisionId: null, proposalId: null,
                });
                await tx.setCurrentRevision(org, postId, data.language, revisionId);
                await tx.insertTransition(org, { revisionId, from: null, to: "draft", actorId: ctx.actor.id });
                await tx.insertEvent(org, { type: "revision.saved", postId, data: { revisionId, language: data.language } });
                return { postId, revisionId };
            });
        }),
        saveDraft: (ctx, raw) => command("saveDraft", ctx, async (meter) => {
            const data = parse(input.saveDraft, raw);
            await validContent(data);
            human(ctx);
            const org = ctx.organizationId;
            const check = { principal: actor(ctx), action: "revision.edit", language: data.language, postId: data.postId };
            return authorized(ctx, meter, [check], async (tx) => {
                await lockPost(tx, org, data.postId, "update");
                if ((await currentRevisionId(tx, org, data.postId, data.language)) !== data.expectedRevisionId) {
                    fail("conflict", "The revision changed since it was read; compare and resubmit");
                }
                const parent = data.expectedRevisionId ? await tx.getRevision(org, data.expectedRevisionId) : null;
                const revisionId = randomUUID();
                await tx.insertRevision(org, {
                    id: revisionId, postId: data.postId, language: data.language, state: "draft",
                    parentRevisionId: data.expectedRevisionId, authorId: ctx.actor.id, ...contentOf(data),
                    translatedFromLanguage: parent?.translatedFromLanguage ?? null,
                    translatedFromRevisionId: parent?.translatedFromRevisionId ?? null,
                    proposalId: null,
                });
                await tx.setCurrentRevision(org, data.postId, data.language, revisionId);
                await tx.insertTransition(org, { revisionId, from: null, to: "draft", actorId: ctx.actor.id });
                await tx.insertEvent(org, { type: "revision.saved", postId: data.postId, data: { revisionId, language: data.language } });
                await staleDependents(tx, org, data.postId, data.language);
                return { revisionId };
            });
        }),
        submitForReview: (ctx, raw) => command("submitForReview", ctx, async (meter) => {
            const ref = parse(input.revisionRef, raw);
            human(ctx);
            const check = { principal: actor(ctx), action: "revision.submit", language: ref.language, postId: ref.postId };
            return authorized(ctx, meter, [check], tx => transition(tx, ctx, ref, "draft", "review"));
        }),
        approve: (ctx, raw) => command("approve", ctx, async (meter) => {
            const ref = parse(input.revisionRef, raw);
            human(ctx);
            const check = { principal: actor(ctx), action: "revision.approve", language: ref.language, postId: ref.postId };
            return authorized(ctx, meter, [check], tx => transition(tx, ctx, ref, "review", "approved"));
        }),
        publish: (ctx, raw) => command("publish", ctx, async (meter) => {
            const data = parse(input.publish, raw);
            human(ctx);
            const org = ctx.organizationId;
            const check = { principal: actor(ctx), action: "publication.publish", language: data.language, postId: data.postId };
            return authorized(ctx, meter, [check], async (tx) => {
                await lockPost(tx, org, data.postId, "update");
                if ((await currentRevisionId(tx, org, data.postId, data.language)) !== data.revisionId) {
                    fail("conflict", "The revision is not the current revision in this language");
                }
                const revision = (await tx.getRevision(org, data.revisionId));
                if (revision.state !== "approved")
                    fail("conflict", "Only an approved revision can be published");
                const previous = (await tx.getPublication(org, data.postId, data.language))?.revisionId ?? null;
                if (previous !== data.expectedPublishedRevisionId)
                    fail("conflict", "The publication changed since it was read");
                const published = await tx.setPublication(org, {
                    postId: data.postId, language: data.language, revisionId: data.revisionId, slug: revision.slug,
                }, ctx.actor.id, previous);
                if (!published)
                    fail("conflict", "The slug is already published by another post in this language");
                await tx.setRevisionState(org, data.revisionId, "published");
                await tx.insertTransition(org, { revisionId: data.revisionId, from: "approved", to: "published", actorId: ctx.actor.id });
                await tx.insertEvent(org, {
                    type: "publication.published",
                    postId: data.postId,
                    data: { revisionId: data.revisionId, previousRevisionId: previous, language: data.language },
                });
                return { revisionId: data.revisionId };
            });
        }),
        requestTranslation: (ctx, raw) => command("requestTranslation", ctx, async (meter) => {
            const request = parse(input.translation, raw);
            human(ctx);
            return openOperation(ctx, meter, request, "initial", null);
        }),
        regenerateTranslation: (ctx, raw) => command("regenerateTranslation", ctx, async (meter) => {
            const data = parse(input.regeneration, raw);
            human(ctx);
            const previous = await findOperation(ctx, data.previousOperationId);
            const request = {
                postId: previous.postId,
                sourceLanguage: previous.sourceLanguage,
                sourceRevisionId: data.sourceRevisionId,
                targetLanguage: previous.targetLanguage,
                targetBaseRevisionId: data.targetBaseRevisionId,
                agent: previous.agent,
                options: previous.options,
                limits: previous.limits,
            };
            return openOperation(ctx, meter, request, `intent:${data.intentId}`, previous.id);
        }),
        getTranslationJob: (ctx, raw) => command("getTranslationJob", ctx, async (meter) => {
            const { operationId } = parse(input.operationRef, raw);
            const operation = await findOperation(ctx, operationId);
            const checks = executor(ctx, operation.delegatorId, [
                { action: "source.read", language: operation.sourceLanguage, postId: operation.postId },
                { action: "translation.complete", language: operation.targetLanguage, postId: operation.postId },
            ]);
            return authorized(ctx, meter, checks, async (tx) => {
                const source = (await tx.getRevision(ctx.organizationId, operation.sourceRevisionId));
                return {
                    operationId,
                    postId: operation.postId,
                    source: { language: source.language, revisionId: source.id, ...contentOf(source) },
                    targetLanguage: operation.targetLanguage,
                    targetBaseRevisionId: operation.targetBaseRevisionId,
                    agent: operation.agent,
                    options: operation.options,
                    limits: operation.limits,
                };
            });
        }),
        completeTranslation: (ctx, raw) => command("completeTranslation", ctx, async (meter) => {
            const data = parse(input.completion, raw);
            await validContent(data.result);
            meter.usage = data.usage;
            const org = ctx.organizationId;
            const known = await findOperation(ctx, data.operationId);
            const checks = executor(ctx, known.delegatorId, [
                { action: "source.read", language: known.sourceLanguage, postId: known.postId },
                { action: "translation.complete", language: known.targetLanguage, postId: known.postId },
            ]);
            return authorized(ctx, meter, checks, async (tx) => {
                const operation = (await tx.getOperation(org, data.operationId, true));
                if (operation.status === "completed") {
                    const existing = (await tx.getProposal(org, operation.proposalId, false));
                    return { proposalId: existing.id, state: existing.state, created: false };
                }
                const { usage } = data;
                const issues = [];
                if (usage.outputTokens > operation.limits.maxOutputTokens)
                    issues.push({ path: "usage.outputTokens", message: "Exceeds the frozen limit" });
                if (usage.costMicros > operation.limits.maxCostMicros)
                    issues.push({ path: "usage.costMicros", message: "Exceeds the frozen limit" });
                if (usage.durationMs > operation.limits.timeoutMs)
                    issues.push({ path: "usage.durationMs", message: "Exceeds the frozen limit" });
                if (issues.length > 0)
                    fail("invalid_input", "The result exceeds the limits frozen in the request", issues);
                await lockPost(tx, org, operation.postId, "share");
                const current = (await currentRevisionId(tx, org, operation.postId, operation.sourceLanguage)) === operation.sourceRevisionId
                    && (await currentRevisionId(tx, org, operation.postId, operation.targetLanguage)) === operation.targetBaseRevisionId;
                const proposal = {
                    id: randomUUID(),
                    operationId: operation.id,
                    postId: operation.postId,
                    sourceLanguage: operation.sourceLanguage,
                    sourceRevisionId: operation.sourceRevisionId,
                    targetLanguage: operation.targetLanguage,
                    targetBaseRevisionId: operation.targetBaseRevisionId,
                    agentVersion: operation.agent.version,
                    executorId: ctx.actor.id,
                    state: current ? "pending" : "stale",
                    result: contentOf(data.result),
                    usage,
                    decidedBy: null,
                    acceptedRevisionId: null,
                };
                await tx.insertProposal(org, proposal);
                await checkpoint("proposal.inserted");
                await tx.insertEvent(org, {
                    type: "proposal.created",
                    postId: operation.postId,
                    data: {
                        proposalId: proposal.id,
                        operationId: operation.id,
                        sourceRevisionId: operation.sourceRevisionId,
                        targetBaseRevisionId: operation.targetBaseRevisionId,
                        state: proposal.state,
                    },
                });
                await tx.completeOperation(org, operation.id, proposal.id);
                return { proposalId: proposal.id, state: proposal.state, created: true };
            });
        }),
        acceptProposal: (ctx, raw) => command("acceptProposal", ctx, async (meter) => {
            const { proposalId } = parse(input.proposalRef, raw);
            human(ctx);
            const org = ctx.organizationId;
            const known = await findProposal(ctx, proposalId);
            const checks = [
                { principal: actor(ctx), action: "proposal.decide", language: known.targetLanguage, postId: known.postId },
                { principal: actor(ctx), action: "revision.edit", language: known.targetLanguage, postId: known.postId },
                { principal: actor(ctx), action: "source.read", language: known.sourceLanguage, postId: known.postId },
            ];
            return authorized(ctx, meter, checks, async (tx) => {
                await lockPost(tx, org, known.postId, "update");
                const proposal = (await tx.getProposal(org, proposalId, true));
                if (proposal.state === "stale")
                    fail("stale", "The proposal is stale; request a new translation");
                if (proposal.state !== "pending")
                    fail("conflict", `The proposal was already ${proposal.state}`);
                const basesCurrent = (await currentRevisionId(tx, org, proposal.postId, proposal.sourceLanguage)) === proposal.sourceRevisionId
                    && (await currentRevisionId(tx, org, proposal.postId, proposal.targetLanguage)) === proposal.targetBaseRevisionId;
                if (!basesCurrent)
                    fail("stale", "The proposal is stale; request a new translation");
                const revisionId = randomUUID();
                await tx.insertRevision(org, {
                    id: revisionId, postId: proposal.postId, language: proposal.targetLanguage, state: "draft",
                    parentRevisionId: proposal.targetBaseRevisionId, authorId: ctx.actor.id, ...proposal.result,
                    translatedFromLanguage: proposal.sourceLanguage, translatedFromRevisionId: proposal.sourceRevisionId,
                    proposalId: proposal.id,
                });
                await tx.setCurrentRevision(org, proposal.postId, proposal.targetLanguage, revisionId);
                await tx.insertTransition(org, { revisionId, from: null, to: "draft", actorId: ctx.actor.id });
                await tx.decideProposal(org, proposalId, "accepted", ctx.actor.id, revisionId);
                await tx.insertEvent(org, { type: "proposal.accepted", postId: proposal.postId, data: { proposalId, revisionId } });
                await tx.insertEvent(org, {
                    type: "revision.saved", postId: proposal.postId, data: { revisionId, language: proposal.targetLanguage },
                });
                await staleDependents(tx, org, proposal.postId, proposal.targetLanguage);
                return { revisionId };
            });
        }),
        rejectProposal: (ctx, raw) => command("rejectProposal", ctx, async (meter) => {
            const { proposalId } = parse(input.proposalRef, raw);
            human(ctx);
            const org = ctx.organizationId;
            const known = await findProposal(ctx, proposalId);
            const check = { principal: actor(ctx), action: "proposal.decide", language: known.targetLanguage, postId: known.postId };
            return authorized(ctx, meter, [check], async (tx) => {
                await lockPost(tx, org, known.postId, "update");
                const proposal = (await tx.getProposal(org, proposalId, true));
                if (proposal.state === "stale")
                    fail("stale", "The proposal is already stale");
                if (proposal.state !== "pending")
                    fail("conflict", `The proposal was already ${proposal.state}`);
                await tx.decideProposal(org, proposalId, "rejected", ctx.actor.id, null);
                await tx.insertEvent(org, { type: "proposal.rejected", postId: proposal.postId, data: { proposalId } });
                return { proposalId };
            });
        }),
        getProposal: (ctx, raw) => command("getProposal", ctx, async (meter) => {
            const { proposalId } = parse(input.proposalRef, raw);
            undelegated(ctx);
            const known = await findProposal(ctx, proposalId);
            const check = { principal: actor(ctx), action: "proposal.read", language: known.targetLanguage, postId: known.postId };
            return authorized(ctx, meter, [check], async (tx) => proposalView((await tx.getProposal(ctx.organizationId, proposalId, false))));
        }),
        getVariant: (ctx, raw) => command("getVariant", ctx, async (meter) => {
            const data = parse(input.variantRef, raw);
            undelegated(ctx);
            const org = ctx.organizationId;
            const check = { principal: actor(ctx), action: "revision.read", language: data.language, postId: data.postId };
            return authorized(ctx, meter, [check], async (tx) => {
                const variant = (await tx.getVariant(org, data.postId, data.language)) ?? fail("not_found", "Variant not found");
                const revision = (await tx.getRevision(org, variant.currentRevisionId));
                let translation = null;
                if (revision.translatedFromLanguage && revision.translatedFromRevisionId) {
                    const currentSource = await currentRevisionId(tx, org, data.postId, revision.translatedFromLanguage);
                    translation = {
                        sourceLanguage: revision.translatedFromLanguage,
                        sourceRevisionId: revision.translatedFromRevisionId,
                        currentSourceRevisionId: currentSource,
                        outdated: currentSource !== revision.translatedFromRevisionId,
                    };
                }
                return {
                    postId: data.postId,
                    language: data.language,
                    revisionId: revision.id,
                    state: revision.state,
                    content: contentOf(revision),
                    publishedRevisionId: variant.publishedRevisionId,
                    translation,
                };
            });
        }),
        getPublished: (ctx, raw) => command("getPublished", ctx, async (meter) => {
            const lookup = parse(input.published, raw);
            undelegated(ctx);
            const org = ctx.organizationId;
            const notFound = () => fail("not_found", "Nothing is published for this lookup");
            const view = async (tx, publication) => {
                const revision = (await tx.getRevision(org, publication.revisionId));
                return {
                    postId: publication.postId,
                    language: publication.language,
                    revisionId: revision.id,
                    publishedAt: publication.publishedAt,
                    ...contentOf(revision),
                };
            };
            const check = (postId) => ({ principal: actor(ctx), action: "publication.read", language: lookup.language, postId });
            if ("postId" in lookup) {
                return authorized(ctx, meter, [check(lookup.postId)], async (tx) => view(tx, (await tx.getPublication(org, lookup.postId, lookup.language)) ?? notFound()));
            }
            // Resolve the slug, ask the policy about that post, then confirm the slug still points to it.
            for (let attempt = 1; attempt <= POLICY_ATTEMPTS; attempt++) {
                const found = (await read(tx => tx.findPublicationBySlug(org, lookup.language, lookup.slug))) ?? notFound();
                let outcome;
                try {
                    outcome = await authorized(ctx, meter, [check(found.postId)], async (tx) => {
                        const publication = await tx.findPublicationBySlug(org, lookup.language, lookup.slug);
                        return publication?.postId === found.postId ? view(tx, publication) : MOVED;
                    });
                }
                catch (error) {
                    // A slug is guessable: an unreadable post behaves like an unknown slug.
                    if (error instanceof Failure && error.error.code === "access_denied")
                        return notFound();
                    throw error;
                }
                if (outcome !== MOVED)
                    return outcome;
            }
            return fail("unavailable", "The slug changed during the request; retry");
        }),
        advancePolicyVersion: organizationId => store.transaction(tx => tx.advancePolicyVersion(organizationId)),
    };
}
