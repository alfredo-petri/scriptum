import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lt, lte, or, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { AGENTS_STORE } from "../core/types.js";
import { AGENT_SCHEDULER_PRIMITIVES, AGENTS_STORE_PRIMITIVES, CALL_RELEASE_PRIMITIVES } from "../core/agents/contracts.js";
import { COMMUNITY_STORE_PRIMITIVES } from "../core/community/primitives.js";
import { COMMUNITY_STORE } from "../core/community/types.js";
import { agentScheduleResumptions, agentSchedules, agentScheduleTriggers, agentVersionSkills, agentVersions, agents, approvals, budgets, budgetPeriods, budgetLedger, eventPositions, events, media, operations, policyVersions, posts, proposals, publicationHistory, publications, retentionAttempts, retentionDecisions, revisionMedia, revisionTerms, revisions, runAttempts, runMemory, runSteps, runToolCalls, runs, schedules, skillVersions, skills, termLocalizations, terms, transitions, variants, } from "./schema.js";
import { communityPrimitives } from "./community.js";
import { isUniqueViolation } from "./transaction.js";
const toRevision = (row, terms) => ({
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
    terms,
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
const toLocalization = (loc, term) => ({
    termId: loc.termId,
    kind: loc.kind,
    language: loc.language,
    name: loc.name,
    slug: loc.slug,
    description: loc.description,
    parentId: term.parentId,
    archived: term.archived,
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
    mediaKeys: row.mediaKeys,
    result: row.result,
    usage: row.usage,
    decidedBy: row.decidedBy,
    acceptedRevisionId: row.acceptedRevisionId,
});
const AGENTS_PRIMITIVES = [...AGENTS_STORE_PRIMITIVES, ...AGENT_SCHEDULER_PRIMITIVES, ...CALL_RELEASE_PRIMITIVES];
const toAgentProposal = (row) => ({
    id: row.id,
    kind: row.kind,
    operationId: row.operationId,
    postId: row.postId,
    sourceLanguage: row.sourceLanguage,
    sourceRevisionId: row.sourceRevisionId,
    targetLanguage: row.targetLanguage,
    targetBaseRevisionId: row.targetBaseRevisionId,
    agentVersion: row.agentVersion,
    agentId: row.agentId,
    agentVersionId: row.agentVersionId,
    runId: row.runId,
    toolCallId: row.toolCallId,
    executorId: row.executorId,
    state: row.state,
    mediaKeys: row.mediaKeys,
    result: row.result,
    usage: row.usage,
    decidedBy: row.decidedBy,
    acceptedRevisionId: row.acceptedRevisionId,
});
const toSkill = (row) => ({
    id: row.id, key: row.key, name: row.name, description: row.description, createdBy: row.createdBy, createdAt: row.createdAt,
});
const toSkillVersion = (row) => ({
    id: row.id, skillId: row.skillId, number: row.number, instructions: row.instructions,
    requiredTools: row.requiredTools, createdBy: row.createdBy, createdAt: row.createdAt,
});
const toAgent = (row) => ({
    id: row.id, key: row.key, name: row.name, description: row.description, state: row.state,
    currentVersionId: row.currentVersionId, createdBy: row.createdBy, createdAt: row.createdAt,
});
const toAgentVersion = (row, skillVersionIds) => ({
    id: row.id, agentId: row.agentId, number: row.number, instructions: row.instructions,
    model: row.model, tools: row.tools,
    autonomy: row.autonomy, outputs: row.outputs,
    limits: row.limits, skillVersionIds, createdBy: row.createdBy, createdAt: row.createdAt,
});
const toRunMemory = (row) => ({
    required: row.required, epoch: row.epoch, sealedAt: row.sealedAt, updatedAt: row.updatedAt,
});
const toBudgetScope = (row) => ({
    id: row.id, agentId: row.agentId, limitMicros: row.limitMicros, updatedAt: row.updatedAt,
});
const toBudgetPeriod = (row) => ({
    id: row.id, agentId: row.agentId, period: row.period, limitMicros: row.limitMicros,
    settledMicros: row.settledMicros, reservedMicros: row.reservedMicros, updatedAt: row.updatedAt,
});
const toRun = (row) => ({
    id: row.id, intentId: row.intentId, intentPayloadHash: row.intentPayloadHash, delegatorId: row.delegatorId,
    delegationId: row.delegationId, agentId: row.agentId, agentVersionId: row.agentVersionId, agentVersion: row.agentVersion,
    capability: row.capability, limits: row.limits,
    skills: row.skills, fixedTools: row.fixedTools,
    toolDescriptors: row.toolDescriptors, state: row.state, endReason: row.endReason,
    currentAttempt: row.currentAttempt, taskKind: row.taskKind, postId: row.postId,
    sourceLanguage: row.sourceLanguage, targetLanguage: row.targetLanguage, readLanguages: row.readLanguages,
    taskInput: row.taskInput, createdAt: row.createdAt, startedAt: row.startedAt,
    endedAt: row.endedAt, purgedAt: row.purgedAt, activeMs: row.activeMs, activeSince: row.activeSince,
    leaseHash: row.leaseHash, leaseExpiresAt: row.leaseExpiresAt,
});
const toRetentionDecision = (row) => ({
    decisionId: row.decisionId, runId: row.runId, trigger: row.trigger,
    actorId: row.actorId, policyVersion: row.policyVersion, decidedAt: row.decidedAt, removeRequired: row.removeRequired,
    fenceEpoch: row.fenceEpoch, removeConfirmedAt: row.removeConfirmedAt, state: row.state, completedAt: row.completedAt,
});
const toRunAttempt = (row) => ({
    runId: row.runId, attempt: row.attempt, leaseHash: row.leaseHash, executorId: row.executorId,
    claimedAt: row.claimedAt, leaseMs: row.leaseMs, leaseExpiresAt: row.leaseExpiresAt, endedAt: row.endedAt, endReason: row.endReason,
});
const toRunStep = (row) => ({
    runId: row.runId, stepIndex: row.stepIndex, attempt: row.attempt,
    estimatedInputTokens: row.estimatedInputTokens, grantedMaxOutputTokens: row.grantedMaxOutputTokens, reservedMicros: row.reservedMicros,
    costMicros: row.costMicros, inputTokens: row.inputTokens, outputTokens: row.outputTokens, durationMs: row.durationMs,
    finishReason: row.finishReason, settledAt: row.settledAt, createdAt: row.createdAt,
});
const toRunToolCall = (row) => ({
    runId: row.runId, toolCallId: row.toolCallId, tool: row.tool, stepIndex: row.stepIndex, argsHash: row.argsHash,
    situation: row.situation, status: row.status,
    bytes: row.bytes, createdAt: row.createdAt, updatedAt: row.updatedAt, allowedAttempt: row.allowedAttempt,
});
const toApproval = (row) => ({
    id: row.id, runId: row.runId, toolCallId: row.toolCallId, tool: row.tool,
    effect: row.effect, arguments: row.arguments,
    state: row.state, decidedBy: row.decidedBy, decidedAt: row.decidedAt, expiresAt: row.expiresAt, createdAt: row.createdAt,
});
const toRetentionAttempt = (row) => ({
    attemptId: row.attemptId, runId: row.runId, decisionId: row.decisionId, attempt: row.attempt,
    tokenHash: row.tokenHash, claimedAt: row.claimedAt, attemptExpiresAt: row.attemptExpiresAt,
    supersededAt: row.supersededAt, doneAt: row.doneAt,
});
const toAgentSchedule = (row) => ({
    id: row.id, agentId: row.agentId, agentVersionId: row.agentVersionId, ownerId: row.ownerId,
    taskInput: row.taskInput, taskKind: row.taskKind,
    postId: row.postId, sourceLanguage: row.sourceLanguage, targetLanguage: row.targetLanguage,
    readLanguages: row.readLanguages, intervalMinutes: row.intervalMinutes, anchorAt: row.anchorAt,
    startAt: row.startAt, nextRunAt: row.nextRunAt, limits: row.limits,
    state: row.state, suspensionReason: row.suspensionReason, createdAt: row.createdAt,
    updatedAt: row.updatedAt, cancelledAt: row.cancelledAt,
});
/** Runs that `reapRuns` may have to end, requeue or settle. */
const reapableRuns = sql `(
  SELECT organization_id, id FROM scriptum_runs WHERE state IN ('queued', 'running', 'awaiting_approval')
  UNION ALL SELECT organization_id, run_id FROM scriptum_run_steps WHERE settled_at IS NULL)`;
function agentsPrimitives(tx) {
    const scopeWhere = (organizationId, agentId) => and(eq(budgets.organizationId, organizationId), agentId === null ? sql `${budgets.agentId} IS NULL` : eq(budgets.agentId, agentId));
    return {
        ...transactionPrimitives(tx),
        async insertSkill(organizationId, record) {
            const rows = await tx.insert(skills).values({ organizationId, ...record })
                .onConflictDoNothing({ target: [skills.organizationId, skills.key] }).returning({ id: skills.id });
            return rows.length === 1;
        },
        async getSkill(organizationId, id) {
            const [row] = await tx.select().from(skills).where(and(eq(skills.organizationId, organizationId), eq(skills.id, id)));
            return row ? toSkill(row) : null;
        },
        async listSkills(organizationId) {
            const rows = await tx.select().from(skills).where(eq(skills.organizationId, organizationId)).orderBy(asc(skills.key), asc(skills.id));
            return rows.map(toSkill);
        },
        async lockSkill(organizationId, id) {
            const [row] = await tx.select().from(skills).where(and(eq(skills.organizationId, organizationId), eq(skills.id, id))).for("update");
            return row ? toSkill(row) : null;
        },
        async insertSkillVersion(organizationId, record) {
            await tx.insert(skillVersions).values({ organizationId, ...record });
        },
        async getSkillVersion(organizationId, id) {
            const [row] = await tx.select().from(skillVersions).where(and(eq(skillVersions.organizationId, organizationId), eq(skillVersions.id, id)));
            return row ? toSkillVersion(row) : null;
        },
        async getLatestSkillVersionNumber(organizationId, skillId) {
            const [row] = await tx.select({ n: sql `coalesce(max(${skillVersions.number}), 0)::int` }).from(skillVersions)
                .where(and(eq(skillVersions.organizationId, organizationId), eq(skillVersions.skillId, skillId)));
            return row?.n ?? 0;
        },
        async getSkillVersionByNumber(organizationId, skillId, number) {
            const [row] = await tx.select().from(skillVersions).where(and(eq(skillVersions.organizationId, organizationId), eq(skillVersions.skillId, skillId), eq(skillVersions.number, number)));
            return row ? toSkillVersion(row) : null;
        },
        async insertAgent(organizationId, record) {
            const rows = await tx.insert(agents).values({ organizationId, ...record })
                .onConflictDoNothing({ target: [agents.organizationId, agents.key] }).returning({ id: agents.id });
            return rows.length === 1;
        },
        async getAgent(organizationId, id) {
            const [row] = await tx.select().from(agents).where(and(eq(agents.organizationId, organizationId), eq(agents.id, id)));
            return row ? toAgent(row) : null;
        },
        async listAgents(organizationId) {
            const rows = await tx.select().from(agents).where(eq(agents.organizationId, organizationId)).orderBy(asc(agents.key), asc(agents.id));
            return rows.map(toAgent);
        },
        async lockAgent(organizationId, id, mode) {
            const rows = await tx.select().from(agents).where(and(eq(agents.organizationId, organizationId), eq(agents.id, id)))
                .for(mode === "update" ? "update" : "share");
            return rows[0] ? toAgent(rows[0]) : null;
        },
        async insertAgentVersion(organizationId, record) {
            await tx.insert(agentVersions).values({
                organizationId, id: record.id, agentId: record.agentId, number: record.number, instructions: record.instructions,
                model: record.model, tools: record.tools, autonomy: record.autonomy, outputs: record.outputs,
                limits: record.limits, createdBy: record.createdBy, createdAt: record.createdAt,
            });
            if (record.skillVersionIds.length > 0) {
                await tx.insert(agentVersionSkills).values(record.skillVersionIds.map((skillVersionId, ordinal) => ({
                    organizationId, agentVersionId: record.id, skillVersionId, ordinal,
                })));
            }
        },
        async getAgentVersion(organizationId, id) {
            const [row] = await tx.select().from(agentVersions).where(and(eq(agentVersions.organizationId, organizationId), eq(agentVersions.id, id)));
            if (!row)
                return null;
            const links = await tx.select({ skillVersionId: agentVersionSkills.skillVersionId }).from(agentVersionSkills)
                .where(and(eq(agentVersionSkills.organizationId, organizationId), eq(agentVersionSkills.agentVersionId, id)))
                .orderBy(asc(agentVersionSkills.ordinal));
            return toAgentVersion(row, links.map(link => link.skillVersionId));
        },
        async getLatestAgentVersionNumber(organizationId, agentId) {
            const [row] = await tx.select({ n: sql `coalesce(max(${agentVersions.number}), 0)::int` }).from(agentVersions)
                .where(and(eq(agentVersions.organizationId, organizationId), eq(agentVersions.agentId, agentId)));
            return row?.n ?? 0;
        },
        async setAgentCurrentVersion(organizationId, agentId, versionId) {
            await tx.update(agents).set({ currentVersionId: versionId }).where(and(eq(agents.organizationId, organizationId), eq(agents.id, agentId)));
        },
        async archiveAgent(organizationId, agentId) {
            const rows = await tx.update(agents).set({ state: "archived" })
                .where(and(eq(agents.organizationId, organizationId), eq(agents.id, agentId), eq(agents.state, "active")))
                .returning({ id: agents.id });
            return rows.length === 1;
        },
        async insertAgentProposal(organizationId, proposal) {
            await tx.insert(proposals).values({
                organizationId, id: proposal.id, kind: proposal.kind, operationId: proposal.operationId, postId: proposal.postId,
                sourceLanguage: proposal.sourceLanguage, sourceRevisionId: proposal.sourceRevisionId,
                targetLanguage: proposal.targetLanguage, targetBaseRevisionId: proposal.targetBaseRevisionId,
                agentVersion: proposal.agentVersion, executorId: proposal.executorId, agentId: proposal.agentId,
                agentVersionId: proposal.agentVersionId, runId: proposal.runId, toolCallId: proposal.toolCallId,
                state: proposal.state, mediaKeys: proposal.mediaKeys, result: proposal.result, usage: proposal.usage,
                decidedBy: proposal.decidedBy, acceptedRevisionId: proposal.acceptedRevisionId,
            });
        },
        async getAgentProposal(organizationId, proposalId, lock) {
            const query = tx.select().from(proposals).where(and(eq(proposals.organizationId, organizationId), eq(proposals.id, proposalId)));
            const [row] = await (lock ? query.for("update") : query);
            return row ? toAgentProposal(row) : null;
        },
        async decideAgentProposal(organizationId, proposalId, state, decidedBy, acceptedRevisionId) {
            await tx.update(proposals).set({
                state, decidedBy, acceptedRevisionId, decidedAt: decidedBy ? sql `clock_timestamp()` : null,
            }).where(and(eq(proposals.organizationId, organizationId), eq(proposals.id, proposalId)));
        },
        async staleDependentAgentProposals(organizationId, postId, language) {
            const rows = await tx.update(proposals).set({ state: "stale" }).where(and(eq(proposals.organizationId, organizationId), eq(proposals.postId, postId), eq(proposals.state, "pending"), or(eq(proposals.sourceLanguage, language), eq(proposals.targetLanguage, language)))).returning({ id: proposals.id });
            return rows.map(row => row.id);
        },
        async listAgentProposalsByRun(organizationId, runId) {
            const rows = await tx.select().from(proposals).where(and(eq(proposals.organizationId, organizationId), eq(proposals.runId, runId))).orderBy(asc(proposals.id));
            return rows.map(toAgentProposal);
        },
        async listRunProposalRefs(organizationId, runId) {
            const rows = await tx.select({
                id: proposals.id, kind: proposals.kind, state: proposals.state, toolCallId: proposals.toolCallId, operationId: proposals.operationId,
            }).from(proposals).where(and(eq(proposals.organizationId, organizationId), eq(proposals.runId, runId))).orderBy(asc(proposals.id));
            return rows.map(row => ({ ...row, kind: row.kind, toolCallId: row.toolCallId }));
        },
        async getRunMemory(organizationId, runId, lock) {
            const query = tx.select().from(runMemory).where(and(eq(runMemory.organizationId, organizationId), eq(runMemory.runId, runId)));
            const [row] = await (lock ? query.for("update") : query);
            return row ? toRunMemory(row) : null;
        },
        async insertRunMemory(organizationId, runId) {
            await tx.insert(runMemory).values({ organizationId, runId }).onConflictDoNothing();
        },
        async updateRunMemoryRequired(organizationId, runId, required) {
            await tx.update(runMemory).set({ required, updatedAt: sql `clock_timestamp()` })
                .where(and(eq(runMemory.organizationId, organizationId), eq(runMemory.runId, runId)));
        },
        async incrementRunMemoryEpoch(organizationId, runId) {
            const [row] = await tx.update(runMemory).set({ epoch: sql `${runMemory.epoch} + 1`, updatedAt: sql `clock_timestamp()` })
                .where(and(eq(runMemory.organizationId, organizationId), eq(runMemory.runId, runId)))
                .returning({ epoch: runMemory.epoch });
            if (!row)
                throw new Error("Run memory row is missing");
            return row.epoch;
        },
        async sealRunMemory(organizationId, runId) {
            const [row] = await tx.update(runMemory).set({
                epoch: sql `${runMemory.epoch} + 1`, sealedAt: sql `coalesce(${runMemory.sealedAt}, clock_timestamp())`, updatedAt: sql `clock_timestamp()`,
            }).where(and(eq(runMemory.organizationId, organizationId), eq(runMemory.runId, runId))).returning({ epoch: runMemory.epoch });
            if (!row)
                throw new Error("Run memory row is missing");
            return row.epoch;
        },
        async getBudgetScope(organizationId, agentId, lock) {
            const query = tx.select().from(budgets).where(scopeWhere(organizationId, agentId));
            const [row] = await (lock ? query.for("update") : query);
            return row ? toBudgetScope(row) : null;
        },
        async insertBudgetScope(organizationId, agentId, limitMicros) {
            const [row] = await tx.insert(budgets).values({ organizationId, agentId, limitMicros }).returning();
            return toBudgetScope(row);
        },
        async updateBudgetScope(organizationId, agentId, limitMicros) {
            await tx.update(budgets).set({ limitMicros, updatedAt: sql `clock_timestamp()` }).where(scopeWhere(organizationId, agentId));
        },
        async getBudgetPeriod(organizationId, agentId, period, lock) {
            const query = tx.select().from(budgetPeriods).where(and(eq(budgetPeriods.organizationId, organizationId), eq(budgetPeriods.period, period), agentId === null ? sql `${budgetPeriods.agentId} IS NULL` : eq(budgetPeriods.agentId, agentId)));
            const [row] = await (lock ? query.for("update") : query);
            return row ? toBudgetPeriod(row) : null;
        },
        async insertBudgetPeriod(organizationId, agentId, period, limitMicros) {
            const [row] = await tx.insert(budgetPeriods).values({ organizationId, agentId, period, limitMicros }).returning();
            return toBudgetPeriod(row);
        },
        async updateBudgetPeriod(organizationId, id, patch) {
            await tx.update(budgetPeriods).set({
                ...(patch.limitMicros !== undefined ? { limitMicros: patch.limitMicros } : {}),
                ...(patch.settledMicros !== undefined ? { settledMicros: patch.settledMicros } : {}),
                ...(patch.reservedMicros !== undefined ? { reservedMicros: patch.reservedMicros } : {}),
                updatedAt: sql `clock_timestamp()`,
            }).where(and(eq(budgetPeriods.organizationId, organizationId), eq(budgetPeriods.id, id)));
        },
        async shiftBudgetPeriod(organizationId, id, delta) {
            await tx.update(budgetPeriods).set({
                settledMicros: sql `${budgetPeriods.settledMicros} + ${delta.settledMicros}::bigint`,
                reservedMicros: sql `greatest(${budgetPeriods.reservedMicros} + ${delta.reservedMicros}::bigint, 0)`,
                updatedAt: sql `clock_timestamp()`,
            }).where(and(eq(budgetPeriods.organizationId, organizationId), eq(budgetPeriods.id, id)));
        },
        async insertBudgetLedger(organizationId, entry) {
            await tx.insert(budgetLedger).values({ organizationId, ...entry });
        },
        async findRunByIntent(organizationId, delegatorId, intentId) {
            const [row] = await tx.select().from(runs).where(and(eq(runs.organizationId, organizationId), eq(runs.delegatorId, delegatorId), eq(runs.intentId, intentId)));
            return row ? toRun(row) : null;
        },
        async insertRun(organizationId, record) {
            const rows = await tx.insert(runs).values({ organizationId, ...record }).onConflictDoNothing().returning({ id: runs.id });
            return rows.length === 1;
        },
        async getRun(organizationId, runId, lock) {
            const query = tx.select().from(runs).where(and(eq(runs.organizationId, organizationId), eq(runs.id, runId)));
            const [row] = await (lock === "read" ? query : query.for(lock));
            return row ? toRun(row) : null;
        },
        async insertRetentionDecision(organizationId, decision) {
            await tx.insert(retentionDecisions).values({ organizationId, ...decision });
        },
        async getRetentionDecision(organizationId, runId, lock) {
            const query = tx.select().from(retentionDecisions).where(and(eq(retentionDecisions.organizationId, organizationId), eq(retentionDecisions.runId, runId)));
            const [row] = await (lock ? query.for("update") : query);
            return row ? toRetentionDecision(row) : null;
        },
        async getRetentionDecisionById(organizationId, decisionId, lock) {
            const query = tx.select().from(retentionDecisions).where(and(eq(retentionDecisions.organizationId, organizationId), eq(retentionDecisions.decisionId, decisionId)));
            const [row] = await (lock ? query.for("update") : query);
            return row ? toRetentionDecision(row) : null;
        },
        async confirmRetentionRemoval(organizationId, decisionId) {
            await tx.update(retentionDecisions).set({ removeConfirmedAt: sql `clock_timestamp()` })
                .where(and(eq(retentionDecisions.organizationId, organizationId), eq(retentionDecisions.decisionId, decisionId)));
        },
        async completeRetentionDecision(organizationId, decisionId) {
            await tx.update(retentionDecisions).set({ state: "completed", completedAt: sql `clock_timestamp()` })
                .where(and(eq(retentionDecisions.organizationId, organizationId), eq(retentionDecisions.decisionId, decisionId)));
        },
        async listRunsForRetention(organizationId, limit) {
            const rows = await tx.select().from(runs).where(and(eq(runs.organizationId, organizationId), inArray(runs.state, ["succeeded", "failed", "cancelled"]), sql `${runs.purgedAt} IS NULL`)).orderBy(asc(runs.endedAt), asc(runs.id)).limit(limit);
            return rows.map(toRun);
        },
        async listRetentionCandidates(organizationId, options) {
            const key = sql `to_char(${runs.endedAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
            const rows = await tx.select({ row: runs, key }).from(runs)
                .leftJoin(retentionDecisions, and(eq(retentionDecisions.organizationId, runs.organizationId), eq(retentionDecisions.runId, runs.id)))
                .where(and(eq(runs.organizationId, organizationId), inArray(runs.state, ["succeeded", "failed", "cancelled"]), isNull(runs.purgedAt), isNotNull(runs.endedAt), or(and(isNull(retentionDecisions.decisionId), sql `${runs.endedAt} <= ${options.cutoff}`), eq(retentionDecisions.state, "authorized")), options.after
                ? sql `(${runs.endedAt}, ${runs.id}) > (${options.after.endedAt}::timestamptz, ${options.after.id}::uuid)`
                : undefined))
                .orderBy(asc(runs.endedAt), asc(runs.id)).limit(options.limit + 1);
            const hasMore = rows.length > options.limit;
            return {
                rows: rows.slice(0, options.limit).map(({ row, key: retentionKey }) => ({ ...toRun(row), retentionKey })),
                hasMore,
            };
        },
        async updateRun(organizationId, runId, patch) {
            const set = { updatedAt: sql `clock_timestamp()` };
            for (const key of ["state", "endReason", "delegationId", "currentAttempt", "startedAt", "endedAt", "purgedAt", "taskInput", "activeMs", "activeSince", "leaseHash", "leaseExpiresAt"]) {
                if (patch[key] !== undefined)
                    set[key] = patch[key];
            }
            const rows = await tx.update(runs).set(set).where(and(eq(runs.organizationId, organizationId), eq(runs.id, runId))).returning({ id: runs.id });
            return rows.length === 1;
        },
        async incrementRunAttempt(organizationId, runId) {
            const [row] = await tx.update(runs).set({
                currentAttempt: sql `${runs.currentAttempt} + 1`, updatedAt: sql `clock_timestamp()`,
            }).where(and(eq(runs.organizationId, organizationId), eq(runs.id, runId)))
                .returning({ attempt: runs.currentAttempt });
            if (!row)
                throw new Error("Run is missing");
            return row.attempt;
        },
        async listRuns(organizationId, options) {
            const key = sql `to_char(${runs.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
            const rows = await tx.select({ row: runs, key }).from(runs).where(and(eq(runs.organizationId, organizationId), options.agentId !== undefined && options.agentId !== null ? eq(runs.agentId, options.agentId) : undefined, options.agentVersionId !== undefined && options.agentVersionId !== null ? eq(runs.agentVersionId, options.agentVersionId) : undefined, options.language !== undefined && options.language !== null ? eq(runs.targetLanguage, options.language) : undefined, options.endReason !== undefined && options.endReason !== null ? eq(runs.endReason, options.endReason) : undefined, options.state !== undefined && options.state !== null ? eq(runs.state, options.state) : undefined, options.after ? sql `(${runs.createdAt}, ${runs.id}) > (${options.after.createdAt}::timestamptz, ${options.after.id}::uuid)` : undefined)).orderBy(asc(runs.createdAt), asc(runs.id)).limit(options.limit);
            return rows.map(({ row, key: runKey }) => ({ ...toRun(row), runKey }));
        },
        async listRunsForReap(after, limit) {
            const rows = await tx.select().from(runs).where(and(sql `(${runs.organizationId}, ${runs.id}) IN ${reapableRuns}`, after ? sql `(${runs.organizationId}, ${runs.id}) > (${after.organizationId}, ${after.runId}::uuid)` : undefined)).orderBy(asc(runs.organizationId), asc(runs.id)).limit(limit);
            return rows.map(row => ({ ...toRun(row), organizationId: row.organizationId }));
        },
        async markRunPurged(organizationId, runId, purgedAt) {
            await tx.update(runs).set({ taskInput: null, purgedAt, updatedAt: sql `clock_timestamp()` })
                .where(and(eq(runs.organizationId, organizationId), eq(runs.id, runId)));
        },
        async clearRunApprovalArguments(organizationId, runId) {
            await tx.update(approvals).set({ arguments: null }).where(and(eq(approvals.organizationId, organizationId), eq(approvals.runId, runId), isNotNull(approvals.arguments)));
        },
        async insertRunAttempt(organizationId, record) {
            await tx.insert(runAttempts).values({ organizationId, ...record });
        },
        async getRunAttempt(organizationId, runId, attempt, lock) {
            const query = tx.select().from(runAttempts).where(and(eq(runAttempts.organizationId, organizationId), eq(runAttempts.runId, runId), eq(runAttempts.attempt, attempt)));
            const [row] = await (lock ? query.for("update") : query);
            return row ? toRunAttempt(row) : null;
        },
        async listRunAttempts(organizationId, runId, lock = false) {
            const query = tx.select().from(runAttempts).where(and(eq(runAttempts.organizationId, organizationId), eq(runAttempts.runId, runId))).orderBy(asc(runAttempts.attempt));
            const rows = await (lock ? query.for("update") : query);
            return rows.map(toRunAttempt);
        },
        async renewRunAttempt(organizationId, runId, attempt, leaseExpiresAt) {
            const rows = await tx.update(runAttempts).set({ leaseExpiresAt }).where(and(eq(runAttempts.organizationId, organizationId), eq(runAttempts.runId, runId), eq(runAttempts.attempt, attempt), isNull(runAttempts.endedAt))).returning({ attempt: runAttempts.attempt });
            return rows.length === 1;
        },
        async endRunAttempt(organizationId, runId, attempt, endedAt, endReason) {
            const rows = await tx.update(runAttempts).set({ endedAt, endReason }).where(and(eq(runAttempts.organizationId, organizationId), eq(runAttempts.runId, runId), eq(runAttempts.attempt, attempt), isNull(runAttempts.endedAt))).returning({ attempt: runAttempts.attempt });
            return rows.length === 1;
        },
        async insertRunStep(organizationId, runId, record) {
            const rows = await tx.insert(runSteps).values({
                organizationId, runId, stepIndex: record.stepIndex, attempt: record.attempt,
                estimatedInputTokens: record.estimatedInputTokens, grantedMaxOutputTokens: record.grantedMaxOutputTokens,
                reservedMicros: record.reservedMicros, costMicros: record.costMicros,
                inputTokens: record.inputTokens, outputTokens: record.outputTokens, durationMs: record.durationMs,
                finishReason: record.finishReason, settledAt: record.settledAt, createdAt: record.createdAt,
            }).onConflictDoNothing().returning({ stepIndex: runSteps.stepIndex });
            return rows.length === 1;
        },
        async getRunStep(organizationId, runId, stepIndex, lock = false) {
            const query = tx.select().from(runSteps).where(and(eq(runSteps.organizationId, organizationId), eq(runSteps.runId, runId), eq(runSteps.stepIndex, stepIndex)));
            const [row] = await (lock ? query.for("update") : query);
            return row ? toRunStep(row) : null;
        },
        async listRunSteps(organizationId, runId, lock = false) {
            const query = tx.select().from(runSteps).where(and(eq(runSteps.organizationId, organizationId), eq(runSteps.runId, runId))).orderBy(asc(runSteps.stepIndex));
            const rows = await (lock ? query.for("update") : query);
            return rows.map(toRunStep);
        },
        async settleRunStep(organizationId, runId, stepIndex, patch) {
            const rows = await tx.update(runSteps).set({
                costMicros: patch.costMicros, inputTokens: patch.inputTokens, outputTokens: patch.outputTokens,
                durationMs: patch.durationMs, finishReason: patch.finishReason, settledAt: patch.settledAt,
            }).where(and(eq(runSteps.organizationId, organizationId), eq(runSteps.runId, runId), eq(runSteps.stepIndex, stepIndex), isNull(runSteps.settledAt))).returning({ stepIndex: runSteps.stepIndex });
            return rows.length === 1;
        },
        async insertRunToolCall(organizationId, runId, record) {
            const rows = await tx.insert(runToolCalls).values({
                organizationId, runId, toolCallId: record.toolCallId, tool: record.tool, stepIndex: record.stepIndex,
                argsHash: record.argsHash, situation: record.situation, status: record.status, bytes: record.bytes,
            }).onConflictDoNothing().returning({ toolCallId: runToolCalls.toolCallId });
            return rows.length === 1;
        },
        async getRunToolCall(organizationId, runId, toolCallId, lock = false) {
            const query = tx.select().from(runToolCalls).where(and(eq(runToolCalls.organizationId, organizationId), eq(runToolCalls.runId, runId), eq(runToolCalls.toolCallId, toolCallId)));
            const [row] = await (lock ? query.for("update") : query);
            return row ? toRunToolCall(row) : null;
        },
        async listRunToolCalls(organizationId, runId, lock = false) {
            const query = tx.select().from(runToolCalls).where(and(eq(runToolCalls.organizationId, organizationId), eq(runToolCalls.runId, runId))).orderBy(asc(runToolCalls.toolCallId));
            const rows = await (lock ? query.for("update") : query);
            return rows.map(toRunToolCall);
        },
        async updateRunToolCall(organizationId, runId, toolCallId, patch) {
            const set = { updatedAt: sql `clock_timestamp()` };
            if (patch.situation !== undefined)
                set.situation = patch.situation;
            if (patch.status !== undefined)
                set.status = patch.status;
            if (patch.bytes !== undefined)
                set.bytes = patch.bytes;
            const rows = await tx.update(runToolCalls).set(set).where(and(eq(runToolCalls.organizationId, organizationId), eq(runToolCalls.runId, runId), eq(runToolCalls.toolCallId, toolCallId))).returning({ toolCallId: runToolCalls.toolCallId });
            return rows.length === 1;
        },
        async markRunToolCallAllowed(organizationId, runId, toolCallId, attempt) {
            const rows = await tx.update(runToolCalls).set({ allowedAttempt: attempt, updatedAt: sql `clock_timestamp()` }).where(and(eq(runToolCalls.organizationId, organizationId), eq(runToolCalls.runId, runId), eq(runToolCalls.toolCallId, toolCallId))).returning({ toolCallId: runToolCalls.toolCallId });
            return rows.length === 1;
        },
        async insertApproval(organizationId, record) {
            await tx.insert(approvals).values({ organizationId, ...record });
        },
        async getApproval(organizationId, approvalId, lock) {
            const query = tx.select().from(approvals).where(and(eq(approvals.organizationId, organizationId), eq(approvals.id, approvalId)));
            const [row] = await (lock ? query.for("update") : query);
            return row ? toApproval(row) : null;
        },
        async findApprovalByToolCall(organizationId, runId, toolCallId, lock) {
            const query = tx.select().from(approvals).where(and(eq(approvals.organizationId, organizationId), eq(approvals.runId, runId), eq(approvals.toolCallId, toolCallId)));
            const [row] = await (lock ? query.for("update") : query);
            return row ? toApproval(row) : null;
        },
        async listRunApprovals(organizationId, runId, lock = false) {
            const query = tx.select().from(approvals).where(and(eq(approvals.organizationId, organizationId), eq(approvals.runId, runId))).orderBy(asc(approvals.id));
            const rows = await (lock ? query.for("update") : query);
            return rows.map(toApproval);
        },
        async decideApproval(organizationId, approvalId, state, decidedBy, decidedAt) {
            const rows = await tx.update(approvals).set({ state, decidedBy, decidedAt }).where(and(eq(approvals.organizationId, organizationId), eq(approvals.id, approvalId), eq(approvals.state, "pending"))).returning({ id: approvals.id });
            return rows.length === 1;
        },
        async cancelPendingApprovals(organizationId, runId) {
            const rows = await tx.update(approvals).set({ state: "cancelled", decidedBy: null, decidedAt: null }).where(and(eq(approvals.organizationId, organizationId), eq(approvals.runId, runId), eq(approvals.state, "pending"))).returning({ id: approvals.id });
            return rows.length;
        },
        async insertRetentionAttempt(organizationId, record) {
            await tx.insert(retentionAttempts).values({ organizationId, ...record });
        },
        async getCurrentRetentionAttempt(organizationId, runId, lock) {
            const query = tx.select().from(retentionAttempts).where(and(eq(retentionAttempts.organizationId, organizationId), eq(retentionAttempts.runId, runId), isNull(retentionAttempts.supersededAt), isNull(retentionAttempts.doneAt)));
            const [row] = await (lock ? query.for("update") : query);
            return row ? toRetentionAttempt(row) : null;
        },
        async getLatestRetentionAttemptNumber(organizationId, runId) {
            const [row] = await tx.select({ n: sql `coalesce(max(${retentionAttempts.attempt}), 0)::int` }).from(retentionAttempts)
                .where(and(eq(retentionAttempts.organizationId, organizationId), eq(retentionAttempts.runId, runId)));
            return row?.n ?? 0;
        },
        async supersedeRetentionAttempt(organizationId, attemptId, at) {
            const rows = await tx.update(retentionAttempts).set({ supersededAt: at }).where(and(eq(retentionAttempts.organizationId, organizationId), eq(retentionAttempts.attemptId, attemptId), isNull(retentionAttempts.supersededAt), isNull(retentionAttempts.doneAt))).returning({ attemptId: retentionAttempts.attemptId });
            return rows.length === 1;
        },
        async completeRetentionAttempt(organizationId, attemptId, at) {
            const rows = await tx.update(retentionAttempts).set({ doneAt: at }).where(and(eq(retentionAttempts.organizationId, organizationId), eq(retentionAttempts.attemptId, attemptId), isNull(retentionAttempts.supersededAt), isNull(retentionAttempts.doneAt))).returning({ attemptId: retentionAttempts.attemptId });
            return rows.length === 1;
        },
        async lockBudgetScope(organizationId, agentId) {
            const key = `scriptum.budget:${organizationId}:${agentId ?? "*"}`;
            await tx.execute(sql `SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
            const [row] = await tx.select().from(budgets).where(scopeWhere(organizationId, agentId)).for("update");
            return row ? toBudgetScope(row) : null;
        },
        async insertAgentSchedule(organizationId, record) {
            await tx.insert(agentSchedules).values({ organizationId, ...record });
        },
        async getAgentSchedule(organizationId, id, lock) {
            const query = tx.select().from(agentSchedules).where(and(eq(agentSchedules.organizationId, organizationId), eq(agentSchedules.id, id)));
            const [row] = await (lock === "read" ? query : query.for("update", lock === "skip" ? { skipLocked: true } : {}));
            return row ? toAgentSchedule(row) : null;
        },
        async listAgentSchedules(organizationId, options = {}) {
            const rows = await tx.select().from(agentSchedules).where(and(eq(agentSchedules.organizationId, organizationId), options.after ? sql `(${agentSchedules.id}) > (${options.after.id}::uuid)` : undefined)).orderBy(asc(agentSchedules.id)).limit(options.limit ?? 1_000);
            return rows.map(toAgentSchedule);
        },
        async updateAgentSchedule(organizationId, id, patch) {
            const set = { updatedAt: sql `clock_timestamp()` };
            for (const key of ["state", "taskInput", "nextRunAt", "suspensionReason", "cancelledAt"]) {
                if (patch[key] !== undefined)
                    set[key] = patch[key];
            }
            const rows = await tx.update(agentSchedules).set(set).where(and(eq(agentSchedules.organizationId, organizationId), eq(agentSchedules.id, id))).returning({ id: agentSchedules.id });
            return rows.length === 1;
        },
        async insertAgentScheduleTrigger(organizationId, record) {
            const rows = await tx.insert(agentScheduleTriggers).values({
                organizationId, scheduleId: record.scheduleId, slot: record.slot, runId: record.runId,
            }).onConflictDoNothing().returning({ scheduleId: agentScheduleTriggers.scheduleId });
            return rows.length === 1;
        },
        async insertAgentScheduleResumption(organizationId, record) {
            await tx.insert(agentScheduleResumptions).values({
                organizationId, scheduleId: record.scheduleId, resumedBy: record.resumedBy,
                ...(record.resumedAt ? { resumedAt: record.resumedAt } : {}),
            });
        },
        async listDueAgentSchedules(at, after, limit) {
            return tx.select({ organizationId: agentSchedules.organizationId, id: agentSchedules.id }).from(agentSchedules).where(and(eq(agentSchedules.state, "active"), lte(agentSchedules.nextRunAt, at), after ? sql `(${agentSchedules.organizationId}, ${agentSchedules.id}) > (${after.organizationId}, ${after.id}::uuid)` : undefined)).orderBy(asc(agentSchedules.organizationId), asc(agentSchedules.id)).limit(limit);
        },
        async getLatestAgentScheduleTrigger(organizationId, scheduleId) {
            const [row] = await tx.select({ slot: agentScheduleTriggers.slot, runId: agentScheduleTriggers.runId }).from(agentScheduleTriggers)
                .where(and(eq(agentScheduleTriggers.organizationId, organizationId), eq(agentScheduleTriggers.scheduleId, scheduleId)))
                .orderBy(desc(agentScheduleTriggers.slot)).limit(1);
            return row ?? null;
        },
        async listReapItems(after, limit) {
            // The database compares the organizations: its collation may order them differently from JavaScript.
            const page = (organization, id, kind) => sql `${after
                ? sql `AND (${organization}, ${kind}::text, ${id}) > (${after.organizationId}, ${after.kind}, ${after.id}::uuid)` : sql ``}
        ORDER BY ${organization}, ${id} LIMIT ${limit}`;
            const { rows } = await tx.execute(sql `
        SELECT * FROM (
          (SELECT 'run'::text AS kind, r.organization_id, r.id, r.agent_id FROM scriptum_runs r
            WHERE (r.organization_id, r.id) IN ${reapableRuns} ${page(sql `r.organization_id`, sql `r.id`, "run")})
          UNION ALL
          (SELECT 'schedule'::text, s.organization_id, s.id, s.agent_id FROM scriptum_agent_schedules s
            JOIN scriptum_agents a ON a.organization_id = s.organization_id AND a.id = s.agent_id AND a.state = 'archived'
            WHERE s.state IN ('active', 'suspended') ${page(sql `s.organization_id`, sql `s.id`, "schedule")})
        ) items ORDER BY organization_id, kind COLLATE "C", id LIMIT ${limit}`);
            return rows.map(row => ({ kind: row.kind, organizationId: row.organization_id, id: row.id, agentId: row.agent_id }));
        },
    };
}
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
            if (!row)
                return null;
            const assigned = await tx.select({ termId: revisionTerms.termId, kind: revisionTerms.kind }).from(revisionTerms)
                .where(and(eq(revisionTerms.organizationId, organizationId), eq(revisionTerms.revisionId, revisionId)))
                .orderBy(asc(revisionTerms.ordinal));
            return toRevision(row, {
                categories: assigned.filter(term => term.kind === "category").map(term => term.termId),
                tags: assigned.filter(term => term.kind === "tag").map(term => term.termId),
            });
        },
        async insertRevision(organizationId, { terms: assigned, ...revision }) {
            await tx.insert(revisions).values({ organizationId, ...revision });
            const rows = [
                ...assigned.categories.map(termId => ({ termId, kind: "category" })),
                ...assigned.tags.map(termId => ({ termId, kind: "tag" })),
            ].map((term, ordinal) => ({ organizationId, revisionId: revision.id, ...term, ordinal }));
            if (rows.length > 0)
                await tx.insert(revisionTerms).values(rows);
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
        async removePublication(organizationId, { postId, language, revisionId, slug }, actorId) {
            await tx.delete(publications).where(and(eq(publications.organizationId, organizationId), eq(publications.postId, postId), eq(publications.language, language), eq(publications.revisionId, revisionId)));
            await tx.insert(publicationHistory).values({ organizationId, postId, language, revisionId, slug,
                previousRevisionId: revisionId, actorId, action: "unpublish" });
        },
        async listDue(now, limit) {
            return tx.select().from(schedules).where(and(eq(schedules.state, "scheduled"), lte(schedules.publishAt, now)))
                .orderBy(asc(schedules.publishAt), asc(schedules.id)).limit(limit);
        },
        async listDuePage(cutoff, after, limit) {
            const dueKey = sql `to_char(${schedules.publishAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
            const rows = await tx.select({ row: schedules, key: dueKey }).from(schedules).where(and(eq(schedules.state, "scheduled"), lte(schedules.publishAt, sql `${cutoff}::timestamptz`), after ? sql `(${schedules.publishAt}, ${schedules.id}, ${schedules.organizationId}) > (${after.publishAt}::timestamptz, ${after.id}::uuid, ${after.organizationId})` : undefined)).orderBy(asc(schedules.publishAt), asc(schedules.id), asc(schedules.organizationId)).limit(limit + 1);
            const page = rows.slice(0, limit);
            return {
                rows: page.map(({ row, key }) => ({ ...row, dueKey: key })),
                hasMore: rows.length > limit,
            };
        },
        async getSchedule(org, id, lock) {
            const query = tx.select().from(schedules).where(and(eq(schedules.organizationId, org), eq(schedules.id, id)));
            const [row] = await (lock === "read" ? query : query.for("update", lock === "skip" ? { skipLocked: true } : {}));
            return row ?? null;
        },
        async insertSchedule(row) {
            const inserted = await tx.insert(schedules).values(row).onConflictDoNothing().returning({ id: schedules.id });
            return inserted.length === 1;
        },
        async finishSchedule(org, id, state, failureCode) {
            await tx.update(schedules).set({ state, failureCode }).where(and(eq(schedules.organizationId, org), eq(schedules.id, id)));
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
        async lockTaxonomy(organizationId) {
            await tx.execute(sql `SELECT pg_advisory_xact_lock(hashtextextended(${`scriptum.taxonomy:${organizationId}`}, 0))`);
        },
        async insertTerm(organizationId, term) {
            await tx.insert(terms).values({ organizationId, id: term.id, kind: term.kind, parentId: term.parentId, archived: term.archived, createdBy: term.createdBy });
        },
        async getTerms(organizationId, termIds) {
            if (termIds.length === 0)
                return [];
            const rows = await tx.select().from(terms).where(and(eq(terms.organizationId, organizationId), inArray(terms.id, termIds)));
            return rows.map(row => ({ id: row.id, kind: row.kind, parentId: row.parentId, archived: row.archived }));
        },
        async termAncestors(organizationId, termId) {
            const result = await tx.execute(sql `
        WITH RECURSIVE chain(id, parent_id, depth) AS (
          SELECT id, parent_id, 0 FROM scriptum_terms WHERE organization_id = ${organizationId} AND id = ${termId}
          UNION ALL
          SELECT t.id, t.parent_id, c.depth + 1 FROM scriptum_terms t JOIN chain c ON t.organization_id = ${organizationId} AND t.id = c.parent_id
          WHERE c.depth < 64
        ) SELECT id FROM chain ORDER BY depth`);
            return result.rows.map(row => row.id);
        },
        async termHeight(organizationId, termId) {
            const result = await tx.execute(sql `
        WITH RECURSIVE below(id, depth) AS (
          SELECT id, 0 FROM scriptum_terms WHERE organization_id = ${organizationId} AND id = ${termId}
          UNION ALL
          SELECT t.id, b.depth + 1 FROM scriptum_terms t JOIN below b ON t.organization_id = ${organizationId} AND t.parent_id = b.id
          WHERE b.depth < 64
        ) SELECT coalesce(max(depth), 0)::int AS height FROM below`);
            return result.rows[0]?.height ?? 0;
        },
        async setTermParent(organizationId, termId, parentId) {
            await tx.update(terms).set({ parentId }).where(and(eq(terms.organizationId, organizationId), eq(terms.id, termId)));
        },
        async archiveTerm(organizationId, termId) {
            const rows = await tx.update(terms).set({ archived: true })
                .where(and(eq(terms.organizationId, organizationId), eq(terms.id, termId), eq(terms.archived, false)))
                .returning({ id: terms.id });
            return rows.length === 1;
        },
        async setTermLocalization(organizationId, localization) {
            const [before] = await tx.select({ slug: termLocalizations.slug }).from(termLocalizations).where(and(eq(termLocalizations.organizationId, organizationId), eq(termLocalizations.termId, localization.termId), eq(termLocalizations.language, localization.language)));
            try {
                await tx.transaction(async (savepoint) => {
                    await savepoint.insert(termLocalizations).values({ organizationId, ...localization })
                        .onConflictDoUpdate({
                        target: [termLocalizations.organizationId, termLocalizations.termId, termLocalizations.language],
                        set: { name: localization.name, slug: localization.slug, description: localization.description, updatedAt: sql `clock_timestamp()` },
                    });
                });
            }
            catch (error) {
                if (isUniqueViolation(error, "scriptum_term_localizations_slug_key"))
                    return null;
                throw error;
            }
            return { previousSlug: before?.slug ?? null };
        },
        async getTermLocalizations(organizationId, termIds, language) {
            if (termIds.length === 0)
                return [];
            const rows = await tx.select({ loc: termLocalizations, term: terms }).from(termLocalizations)
                .innerJoin(terms, and(eq(terms.organizationId, termLocalizations.organizationId), eq(terms.id, termLocalizations.termId)))
                .where(and(eq(termLocalizations.organizationId, organizationId), eq(termLocalizations.language, language), inArray(termLocalizations.termId, termIds)));
            return rows.map(({ loc, term }) => toLocalization(loc, term));
        },
        async listTermLocalizations(organizationId, language, kind, publishedOnly) {
            const used = sql `ARRAY(SELECT p.post_id FROM scriptum_revision_terms rt JOIN scriptum_publications p
        ON p.organization_id = rt.organization_id AND p.revision_id = rt.revision_id
        WHERE rt.organization_id = ${organizationId} AND rt.term_id = ${termLocalizations.termId} AND p.language = ${language})`;
            const rows = await tx.select({ loc: termLocalizations, term: terms, postIds: publishedOnly ? used : sql `ARRAY[]::uuid[]` }).from(termLocalizations)
                .innerJoin(terms, and(eq(terms.organizationId, termLocalizations.organizationId), eq(terms.id, termLocalizations.termId)))
                .where(and(eq(termLocalizations.organizationId, organizationId), eq(termLocalizations.language, language), kind ? eq(termLocalizations.kind, kind) : undefined))
                .orderBy(asc(termLocalizations.kind), asc(termLocalizations.slug));
            return rows.map(({ loc, term, postIds }) => ({ ...toLocalization(loc, term), postIds }));
        },
        async listPublications(organizationId, language, after, limit, filters = {}) {
            // Microsecond-exact key: JavaScript dates would truncate it and break the keyset.
            const exact = sql `to_char(${publications.firstPublishedAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
            const rows = await tx.select({ row: publications, key: exact }).from(publications).where(and(eq(publications.organizationId, organizationId), eq(publications.language, language), ...["category", "tag"].map(kind => !filters[kind] ? undefined : sql `EXISTS (SELECT 1 FROM scriptum_revision_terms rt
          WHERE rt.organization_id = ${publications.organizationId} AND rt.revision_id = ${publications.revisionId} AND rt.kind = ${kind} AND rt.term_id = ${filters[kind]})`), after ? or(lt(publications.firstPublishedAt, sql `${after.firstPublishedAt}::timestamptz`), and(eq(publications.firstPublishedAt, sql `${after.firstPublishedAt}::timestamptz`), lt(publications.postId, after.postId))) : undefined)).orderBy(desc(publications.firstPublishedAt), desc(publications.postId)).limit(limit);
            return rows.map(({ row, key }) => ({ ...toPublication(row), listingKey: key }));
        },
    };
}
export function createPostgresStore(options) {
    const db = drizzle({ client: options.pool });
    return {
        transaction: (work) => db.transaction(tx => work({ ...agentsPrimitives(tx), ...communityPrimitives(tx) })),
        [AGENTS_STORE]: { version: 1, primitives: AGENTS_PRIMITIVES },
        [COMMUNITY_STORE]: { version: 1, primitives: COMMUNITY_STORE_PRIMITIVES },
    };
}
