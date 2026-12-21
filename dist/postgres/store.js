import { and, asc, desc, eq, gt, inArray, lt, or, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { eventPositions, events, media, operations, policyVersions, posts, proposals, publicationHistory, publications, revisionMedia, revisions, transitions, variants, } from "./schema.js";
function isUniqueViolation(error, constraint) {
    for (let current = error; current; current = current.cause) {
        const candidate = current;
        if (candidate.code === "23505" && candidate.constraint === constraint)
            return true;
    }
    return false;
}
const toRevision = (row) => ({
    id: row.id,
    postId: row.postId,
    language: row.language,
    state: row.state,
    parentRevisionId: row.parentRevisionId,
    authorId: row.authorId,
    title: row.title,
    slug: row.slug,
    excerpt: row.excerpt,
    metadata: row.metadata,
    document: row.document,
    translatedFromLanguage: row.translatedFromLanguage,
    translatedFromRevisionId: row.translatedFromRevisionId,
    proposalId: row.proposalId,
    documentFormat: row.documentFormat,
    seo: { noindex: false, ...row.seo },
    restoredFromRevisionId: row.restoredFromRevisionId,
});
const toPublication = (row) => ({
    postId: row.postId,
    language: row.language,
    revisionId: row.revisionId,
    slug: row.slug,
    publishedAt: row.publishedAt,
    firstPublishedAt: row.firstPublishedAt,
});
const toMedia = (row) => ({
    key: row.key,
    mimeType: row.mimeType,
    bytes: row.bytes,
    ...(row.width === null ? {} : { width: row.width }),
    ...(row.height === null ? {} : { height: row.height }),
    createdBy: row.createdBy,
});
const toOperation = (row) => ({
    id: row.id,
    keyHash: row.keyHash,
    payloadHash: row.payloadHash,
    delegatorId: row.delegatorId,
    postId: row.postId,
    sourceLanguage: row.sourceLanguage,
    sourceRevisionId: row.sourceRevisionId,
    targetLanguage: row.targetLanguage,
    targetBaseRevisionId: row.targetBaseRevisionId,
    agent: row.agent,
    options: row.options,
    limits: row.limits,
    generation: row.generation,
    regeneratesOperationId: row.regeneratesOperationId,
    status: row.status,
    proposalId: row.proposalId,
});
const toProposal = (row) => ({
    id: row.id,
    operationId: row.operationId,
    postId: row.postId,
    sourceLanguage: row.sourceLanguage,
    sourceRevisionId: row.sourceRevisionId,
    targetLanguage: row.targetLanguage,
    targetBaseRevisionId: row.targetBaseRevisionId,
    agentVersion: row.agentVersion,
    executorId: row.executorId,
    state: row.state,
    result: row.result,
    usage: row.usage,
    decidedBy: row.decidedBy,
    acceptedRevisionId: row.acceptedRevisionId,
});
function transactionPrimitives(tx) {
    return {
        async readPolicyVersion(organizationId) {
            const [row] = await tx.select({ version: policyVersions.version }).from(policyVersions)
                .where(eq(policyVersions.organizationId, organizationId));
            return row?.version ?? 0;
        },
        async lockPolicyVersion(organizationId) {
            await tx.insert(policyVersions).values({ organizationId, version: 0 }).onConflictDoNothing();
            const [row] = await tx.select({ version: policyVersions.version }).from(policyVersions)
                .where(eq(policyVersions.organizationId, organizationId)).for("share");
            return row.version;
        },
        async advancePolicyVersion(organizationId) {
            const [row] = await tx.insert(policyVersions).values({ organizationId, version: 1 })
                .onConflictDoUpdate({ target: policyVersions.organizationId, set: { version: sql `${policyVersions.version} + 1` } })
                .returning({ version: policyVersions.version });
            return row.version;
        },
        async insertPost(organizationId, postId, createdBy) {
            await tx.insert(posts).values({ organizationId, id: postId, createdBy });
        },
        async lockPost(organizationId, postId, mode) {
            const rows = await tx.select({ id: posts.id }).from(posts)
                .where(and(eq(posts.organizationId, organizationId), eq(posts.id, postId))).for(mode);
            return rows.length === 1;
        },
        async getVariant(organizationId, postId, language) {
            const [row] = await tx.select({
                currentRevisionId: variants.currentRevisionId,
                publishedRevisionId: publications.revisionId,
            }).from(variants)
                .leftJoin(publications, and(eq(publications.organizationId, variants.organizationId), eq(publications.postId, variants.postId), eq(publications.language, variants.language)))
                .where(and(eq(variants.organizationId, organizationId), eq(variants.postId, postId), eq(variants.language, language)));
            return row ? { postId, language, ...row } : null;
        },
        async listVariants(organizationId, postId) {
            const rows = await tx.select({
                language: variants.language,
                currentRevisionId: variants.currentRevisionId,
                publishedRevisionId: publications.revisionId,
            }).from(variants)
                .leftJoin(publications, and(eq(publications.organizationId, variants.organizationId), eq(publications.postId, variants.postId), eq(publications.language, variants.language)))
                .where(and(eq(variants.organizationId, organizationId), eq(variants.postId, postId)))
                .orderBy(asc(variants.language));
            return rows.map(row => ({ postId, ...row }));
        },
        async getRevision(organizationId, revisionId) {
            const [row] = await tx.select().from(revisions)
                .where(and(eq(revisions.organizationId, organizationId), eq(revisions.id, revisionId)));
            return row ? toRevision(row) : null;
        },
        async insertRevision(organizationId, revision) {
            await tx.insert(revisions).values({ organizationId, ...revision });
        },
        async setCurrentRevision(organizationId, postId, language, revisionId) {
            await tx.insert(variants).values({ organizationId, postId, language, currentRevisionId: revisionId })
                .onConflictDoUpdate({
                target: [variants.organizationId, variants.postId, variants.language],
                set: { currentRevisionId: revisionId },
            });
        },
        async setRevisionState(organizationId, revisionId, state) {
            await tx.update(revisions).set({ state })
                .where(and(eq(revisions.organizationId, organizationId), eq(revisions.id, revisionId)));
        },
        async insertTransition(organizationId, transition) {
            await tx.insert(transitions).values({
                organizationId,
                revisionId: transition.revisionId,
                fromState: transition.from,
                toState: transition.to,
                actorId: transition.actorId,
            });
        },
        async getPublication(organizationId, postId, language) {
            const [row] = await tx.select().from(publications).where(and(eq(publications.organizationId, organizationId), eq(publications.postId, postId), eq(publications.language, language)));
            return row ? toPublication(row) : null;
        },
        async findPublicationBySlug(organizationId, language, slug) {
            const [row] = await tx.select().from(publications).where(and(eq(publications.organizationId, organizationId), eq(publications.language, language), eq(publications.slug, slug)));
            return row ? toPublication(row) : null;
        },
        async setPublication(organizationId, publication, actorId, previousRevisionId) {
            try {
                await tx.transaction(async (savepoint) => {
                    await savepoint.insert(publications).values({ organizationId, ...publication })
                        .onConflictDoUpdate({
                        target: [publications.organizationId, publications.postId, publications.language],
                        set: { revisionId: publication.revisionId, slug: publication.slug, publishedAt: sql `clock_timestamp()` },
                    });
                });
            }
            catch (error) {
                if (isUniqueViolation(error, "scriptum_publications_organization_id_language_slug_key"))
                    return false;
                throw error;
            }
            await tx.insert(publicationHistory).values({ organizationId, ...publication, previousRevisionId, actorId });
            return true;
        },
        async findOperationByKey(organizationId, keyHash) {
            const [row] = await tx.select().from(operations)
                .where(and(eq(operations.organizationId, organizationId), eq(operations.keyHash, keyHash)));
            return row ? toOperation(row) : null;
        },
        async insertOperation(organizationId, operation) {
            const rows = await tx.insert(operations).values({ organizationId, ...operation })
                .onConflictDoNothing({ target: [operations.organizationId, operations.keyHash] })
                .returning({ id: operations.id });
            return rows.length === 1;
        },
        async getOperation(organizationId, operationId, lock) {
            const query = tx.select().from(operations)
                .where(and(eq(operations.organizationId, organizationId), eq(operations.id, operationId)));
            const [row] = lock ? await query.for("update") : await query;
            return row ? toOperation(row) : null;
        },
        async completeOperation(organizationId, operationId, proposalId) {
            await tx.update(operations).set({ status: "completed", proposalId, completedAt: sql `clock_timestamp()` })
                .where(and(eq(operations.organizationId, organizationId), eq(operations.id, operationId)));
        },
        async insertProposal(organizationId, proposal) {
            await tx.insert(proposals).values({ organizationId, ...proposal });
        },
        async getProposal(organizationId, proposalId, lock) {
            const query = tx.select().from(proposals)
                .where(and(eq(proposals.organizationId, organizationId), eq(proposals.id, proposalId)));
            const [row] = lock ? await query.for("update") : await query;
            return row ? toProposal(row) : null;
        },
        async decideProposal(organizationId, proposalId, state, decidedBy, acceptedRevisionId) {
            await tx.update(proposals).set({
                state,
                decidedBy,
                acceptedRevisionId,
                decidedAt: decidedBy ? sql `clock_timestamp()` : null,
            }).where(and(eq(proposals.organizationId, organizationId), eq(proposals.id, proposalId)));
        },
        async staleDependentProposals(organizationId, postId, language) {
            const rows = await tx.update(proposals).set({ state: "stale" }).where(and(eq(proposals.organizationId, organizationId), eq(proposals.postId, postId), eq(proposals.state, "pending"), or(eq(proposals.sourceLanguage, language), eq(proposals.targetLanguage, language)))).returning({ id: proposals.id });
            return rows.map(row => row.id);
        },
        async insertEvent(organizationId, event) {
            const [counter] = await tx.insert(eventPositions).values({ organizationId, lastPosition: 1 })
                .onConflictDoUpdate({ target: eventPositions.organizationId, set: { lastPosition: sql `${eventPositions.lastPosition} + 1` } })
                .returning({ position: eventPositions.lastPosition });
            await tx.insert(events).values({ organizationId, type: event.type, postId: event.postId, data: event.data, position: counter.position });
        },
        async getEventId(organizationId, position) {
            const [row] = await tx.select({ id: events.id }).from(events)
                .where(and(eq(events.organizationId, organizationId), eq(events.position, position)));
            return row?.id ?? null;
        },
        async listEvents(organizationId, after, limit) {
            const rows = await tx.select().from(events)
                .where(and(eq(events.organizationId, organizationId), gt(events.position, after)))
                .orderBy(asc(events.position)).limit(limit);
            return rows.map(row => ({ id: row.id, position: row.position, type: row.type, postId: row.postId, data: row.data, createdAt: row.createdAt }));
        },
        async insertMedia(organizationId, record) {
            const rows = await tx.insert(media).values({
                organizationId, key: record.key, mimeType: record.mimeType, bytes: record.bytes,
                width: record.width ?? null, height: record.height ?? null, createdBy: record.createdBy,
            }).onConflictDoNothing({ target: [media.organizationId, media.key] }).returning({ key: media.key });
            return rows.length === 1;
        },
        async getMedia(organizationId, keys) {
            if (keys.length === 0)
                return [];
            const rows = await tx.select().from(media).where(and(eq(media.organizationId, organizationId), inArray(media.key, keys)));
            return rows.map(toMedia);
        },
        async insertRevisionMedia(organizationId, revisionId, keys) {
            if (keys.length === 0)
                return;
            await tx.insert(revisionMedia).values(keys.map(mediaKey => ({ organizationId, revisionId, mediaKey })));
        },
        async getRevisionMedia(organizationId, revisionId) {
            const rows = await tx.select({ key: revisionMedia.mediaKey }).from(revisionMedia)
                .where(and(eq(revisionMedia.organizationId, organizationId), eq(revisionMedia.revisionId, revisionId)))
                .orderBy(asc(revisionMedia.mediaKey));
            return rows.map(row => row.key);
        },
        async getMediaUsage(organizationId, key) {
            const used = await tx.select({ postId: revisions.postId, language: revisions.language, revisionId: revisions.id, state: revisions.state })
                .from(revisionMedia)
                .innerJoin(revisions, and(eq(revisions.organizationId, revisionMedia.organizationId), eq(revisions.id, revisionMedia.revisionId)))
                .where(and(eq(revisionMedia.organizationId, organizationId), eq(revisionMedia.mediaKey, key)))
                .orderBy(asc(revisions.postId), asc(revisions.language), asc(revisions.createdAt));
            const ids = used.map(row => row.revisionId);
            const published = ids.length === 0 ? [] : await tx.select().from(publications)
                .where(and(eq(publications.organizationId, organizationId), inArray(publications.revisionId, ids)))
                .orderBy(asc(publications.postId), asc(publications.language));
            return {
                revisions: used,
                publications: published.map(row => ({ postId: row.postId, language: row.language, revisionId: row.revisionId, slug: row.slug })),
            };
        },
        async listPostPublications(organizationId, postId) {
            const rows = await tx.select().from(publications)
                .where(and(eq(publications.organizationId, organizationId), eq(publications.postId, postId)))
                .orderBy(asc(publications.language));
            return rows.map(toPublication);
        },
        async listPublications(organizationId, language, after, limit) {
            // Microsecond-exact key: JavaScript dates would truncate it and break the keyset.
            const exact = sql `to_char(${publications.firstPublishedAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
            const rows = await tx.select({ row: publications, key: exact }).from(publications).where(and(eq(publications.organizationId, organizationId), eq(publications.language, language), after ? or(lt(publications.firstPublishedAt, sql `${after.firstPublishedAt}::timestamptz`), and(eq(publications.firstPublishedAt, sql `${after.firstPublishedAt}::timestamptz`), lt(publications.postId, after.postId))) : undefined)).orderBy(desc(publications.firstPublishedAt), desc(publications.postId)).limit(limit);
            return rows.map(({ row, key }) => ({ ...toPublication(row), listingKey: key }));
        },
    };
}
export function createPostgresStore(options) {
    const db = drizzle({ client: options.pool });
    return {
        transaction: work => db.transaction(tx => work(transactionPrimitives(tx))),
    };
}
