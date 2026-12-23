import { randomUUID } from "node:crypto";
import { compareRevisions, topLevel } from "./compare.js";
import { checkDefinition, checkDocument, DOCUMENT_FORMAT } from "./blocks.js";
import { AGENTS_STORE, ANY_LANGUAGE } from "./types.js";
import { AGENTS_STORE_PRIMITIVES } from "./agents/contracts.js";
import { AgentsRetentionRequiredError, AgentsStoreRequiredError } from "./agents/errors.js";
import { defaultLimits, digest, id, schemas, validateDocument, zodIssues } from "./validation.js";
import { packageVersion } from "./version.js";
const AGENTS_KEYS = new Set(["enabled", "retention", "allowedAutonomy", "requireApproval", "memory", "models", "tools"]);
const isFunction = (value) => typeof value === "function";
const isRecord = (value) => typeof value === "object" && value !== null;
function validAgentsStore(store) {
    const marker = store[AGENTS_STORE];
    if (!isRecord(marker) || marker.version !== 1 || !Array.isArray(marker.primitives))
        return null;
    if (!AGENTS_STORE_PRIMITIVES.every(name => marker.primitives.includes(name)))
        return null;
    if (marker.primitives.length !== AGENTS_STORE_PRIMITIVES.length)
        return null;
    return typeof store.transaction === "function" ? store : null;
}
const AGENT_DEFAULTS = {
    maxSteps: 20, maxOutputTokens: 8_000, maxCostMicros: 1_000_000, maxToolCalls: 50, maxAttempts: 5,
    timeoutMs: 600_000, maxRunAgeMs: 1_209_600_000, approvalMs: 604_800_000, allowedSeconds: 60, leaseMs: 60_000,
    retentionDays: 30, maxTokensPerStep: 1_000_000, maxPriceMicrosPerMillion: 1_000_000_000,
};
const MAX_PERIOD_MICROS = 1_000_000_000_000_000;
function validateOption(condition, message) {
    if (!condition)
        throw new Error(message);
}
function validateAgentsOptions(options, hasStore) {
    const agents = options.agents;
    if (agents !== undefined && !isRecord(agents))
        throw new Error("agents must be an object");
    const raw = (agents ?? {});
    for (const key of Object.keys(raw))
        validateOption(AGENTS_KEYS.has(key), `Unknown agents option: ${key}`);
    validateOption(raw.enabled === undefined || typeof raw.enabled === "boolean", "agents.enabled must be a boolean");
    validateOption(raw.retention === undefined || typeof raw.retention === "boolean", "agents.retention must be a boolean");
    const enabled = raw.enabled === true;
    if (enabled) {
        validateOption(isRecord(raw.models) && isFunction(raw.models.describe), "agents.models.describe is required when agents are enabled");
        validateOption(isRecord(raw.tools) && isFunction(raw.tools.describe), "agents.tools.describe is required when agents are enabled");
    }
    if (raw.models !== undefined)
        validateOption(isRecord(raw.models) && isFunction(raw.models.describe), "agents.models must provide describe");
    if (raw.tools !== undefined)
        validateOption(isRecord(raw.tools) && isFunction(raw.tools.describe), "agents.tools must provide describe");
    if (raw.memory !== undefined) {
        const memory = raw.memory;
        validateOption(isRecord(memory) && isFunction(memory.fence) && isFunction(memory.load) && isFunction(memory.save) && isFunction(memory.remove), "agents.memory must provide fence, load, save and remove");
    }
    if (raw.allowedAutonomy !== undefined) {
        const autonomy = raw.allowedAutonomy;
        validateOption(Array.isArray(autonomy) && autonomy.length > 0 && autonomy.every(value => value === "supervised" || value === "propose"), "agents.allowedAutonomy must be a non-empty subset of supervised and propose");
    }
    if (raw.requireApproval !== undefined) {
        const approval = raw.requireApproval;
        validateOption(isRecord(approval), "agents.requireApproval must be an object");
        for (const key of Object.keys(approval))
            validateOption(key === "tools" || key === "effects", `Unknown requireApproval option: ${key}`);
        if (approval.tools !== undefined) {
            validateOption(Array.isArray(approval.tools) && approval.tools.length <= 32 && new Set(approval.tools).size === approval.tools.length
                && approval.tools.every(tool => typeof tool === "string" && tool.length >= 1 && tool.length <= 200), "agents.requireApproval.tools must have at most 32 unique tool IDs");
        }
        if (approval.effects !== undefined) {
            validateOption(Array.isArray(approval.effects) && approval.effects.every(effect => effect === "propose" || effect === "external")
                && new Set(approval.effects).size === approval.effects.length, "agents.requireApproval.effects must be a subset of propose and external");
        }
    }
    const retention = raw.retention ?? hasStore;
    if (!hasStore && (enabled || raw.retention === true))
        throw new AgentsStoreRequiredError();
    if (hasStore && raw.retention === false)
        throw new AgentsRetentionRequiredError();
    void retention;
    const suppliedLimits = options.limits ?? {};
    const limits = { ...AGENT_DEFAULTS, ...suppliedLimits };
    const int = (value, min, max, name) => {
        validateOption(Number.isSafeInteger(value) && value >= min && value <= max, `Invalid limits.${name}`);
    };
    int(limits.maxSteps, 1, 100, "maxSteps");
    int(limits.maxTokensPerStep, 256, 1_000_000_000, "maxTokensPerStep");
    int(limits.maxPriceMicrosPerMillion, 0, 4_000_000_000, "maxPriceMicrosPerMillion");
    int(limits.maxOutputTokens, 256, limits.maxTokensPerStep, "maxOutputTokens");
    int(limits.maxCostMicros, 0, MAX_PERIOD_MICROS, "maxCostMicros");
    int(limits.maxToolCalls, 1, 1_000, "maxToolCalls");
    int(limits.maxAttempts, 1, 20, "maxAttempts");
    int(limits.timeoutMs, 1_000, Number.MAX_SAFE_INTEGER, "timeoutMs");
    int(limits.approvalMs, 60_000, 31_536_000_000, "approvalMs");
    int(limits.allowedSeconds, 1, 600, "allowedSeconds");
    int(limits.leaseMs, 10_000, 600_000, "leaseMs");
    int(limits.retentionDays, 1, 3_650, "retentionDays");
    int(limits.maxRunAgeMs, 1, Number.MAX_SAFE_INTEGER, "maxRunAgeMs");
    validateOption(limits.maxRunAgeMs >= limits.timeoutMs && limits.maxRunAgeMs >= limits.approvalMs, "limits.maxRunAgeMs must be at least timeoutMs and approvalMs");
}
const POLICY_ATTEMPTS = 3;
/** Internal error type shared by service classification; not re-exported from the package entry. */
export class Failure extends Error {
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
/** One classification for due-runner items and listing: the full transient predicate plus Failure unavailable. */
function isTransientError(error) {
    return isTransient(error) || (error instanceof Failure && error.error.code === "unavailable");
}
const RETRY = Symbol("retry");
const tenant = (organizationId) => digest(["scriptum.cursor", organizationId]).slice(0, 16);
const encodeCursor = (body) => `c1.${Buffer.from(JSON.stringify(body)).toString("base64url")}`;
function decodeCursor(cursor) {
    const invalid = () => fail("invalid_input", "Unknown or malformed cursor", [{ path: "cursor", message: "Pass back a cursor returned by Scriptum" }]);
    if (!cursor.startsWith("c1."))
        return invalid();
    try {
        const body = JSON.parse(Buffer.from(cursor.slice(3), "base64url").toString("utf8"));
        return typeof body === "object" && body !== null && !Array.isArray(body) ? body : invalid();
    }
    catch {
        return invalid();
    }
}
/**
 * Event cursors (version 2) carry the position and the identity of the last delivered event. Version 1 was
 * only emitted by pre-release builds of 0.3.0 and is refused like any unknown cursor.
 */
function decodeEventCursor(organizationId, cursor) {
    const body = decodeCursor(cursor);
    const valid = body.v === 2 && body.k === "events" && body.o === tenant(organizationId)
        && Number.isSafeInteger(body.p) && body.p >= 0
        && (body.p === 0 ? body.e === null : typeof body.e === "string" && id.safeParse(body.e).success);
    if (!valid)
        return fail("invalid_input", "The cursor does not belong to this organization's events", [{ path: "after", message: "Invalid cursor" }]);
    return { position: body.p, id: body.e };
}
function decodeListingCursor(organizationId, language, filter, cursor) {
    const body = decodeCursor(cursor);
    const iso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
    if (body.v !== 1 || body.k !== "published" || body.o !== tenant(organizationId) || body.l !== language || (body.f === undefined ? "|" : body.f) !== filter
        || typeof body.t !== "string" || !iso.test(body.t) || typeof body.p !== "string" || !id.safeParse(body.p).success) {
        return fail("invalid_input", "The cursor does not belong to this listing", [{ path: "cursor", message: "Invalid cursor" }]);
    }
    return { firstPublishedAt: body.t, postId: body.p };
}
const MOVED = Symbol("moved");
const DUE_UTC = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\.(\d{6})Z$/;
const pad = (value, width) => String(value).padStart(width, "0");
function isRealUtcInstant(value) {
    const match = DUE_UTC.exec(value);
    if (!match)
        return false;
    const [year, month, day, hour, minute, second, fraction] = match.slice(1).map(Number);
    if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59)
        return false;
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
    if (day < 1 || day > days)
        return false;
    const roundTrip = `${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)}T${pad(hour, 2)}:${pad(minute, 2)}:${pad(second, 2)}.${pad(fraction, 6)}Z`;
    return roundTrip === value;
}
function dueInstantOf(date) {
    const iso = date.toISOString();
    // JS Date has millisecond precision; complete the remaining three microsecond digits with zeros.
    return `${iso.slice(0, 23)}000Z`;
}
const encodeDueCursor = (body) => `c1.${Buffer.from(JSON.stringify(body)).toString("base64url")}`;
function decodeDueCursor(cursor) {
    const invalid = () => fail("invalid_input", "Unknown or malformed due cursor", [{ path: "rotation.cursor", message: "Pass back a cursor returned by Scriptum" }]);
    if (!cursor.startsWith("c1."))
        return invalid();
    let body;
    try {
        const parsed = JSON.parse(Buffer.from(cursor.slice(3), "base64url").toString("utf8"));
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
            return invalid();
        body = parsed;
    }
    catch {
        return invalid();
    }
    if (Object.keys(body).sort().join(",") !== "cutoff,id,k,organizationId,publishAt,v")
        return invalid();
    const { v, k, cutoff, publishAt, id: rowId, organizationId } = body;
    if (v !== 1 || k !== "due" || typeof cutoff !== "string" || !isRealUtcInstant(cutoff)
        || typeof publishAt !== "string" || !isRealUtcInstant(publishAt) || publishAt > cutoff
        || typeof rowId !== "string" || !id.safeParse(rowId).success
        || typeof organizationId !== "string" || organizationId.length < 1 || organizationId.length > 200)
        return invalid();
    return { cutoff, after: { publishAt, id: rowId, organizationId } };
}
export function createScriptum(options) {
    const { store, policy, blocks, telemetry } = options;
    const agentsStore = validAgentsStore(store);
    validateAgentsOptions(options, agentsStore !== null);
    const agentsEnabled = options.agents?.enabled === true;
    const registry = options.content;
    if (!registry && !blocks)
        throw new Error("createScriptum needs a block registry (`content`) or a `blocks` schema");
    if (registry)
        checkDefinition(registry);
    const limits = { ...defaultLimits, ...options.limits };
    limits.termDepth = Number.isFinite(limits.termDepth) ? Math.min(3, limits.termDepth) : 3;
    const input = schemas(limits, options.languages);
    const checkpoint = async (name) => { await options.checkpoint?.(name); };
    /** Telemetry is best effort per event: a thrown error or rejected promise never changes a result. */
    const emitTelemetry = (event) => {
        try {
            const pending = telemetry?.record(event);
            // An async implementation may reject later; that must never become an unhandled rejection.
            if (pending instanceof Promise)
                pending.catch(() => { });
        }
        catch {
            // Ignore telemetry failures; later events and the persisted state remain authoritative.
        }
    };
    async function command(name, ctx, work) {
        const started = performance.now();
        const meter = { policyAttempts: 0 };
        const finish = (outcome) => {
            emitTelemetry({
                command: name,
                outcome,
                durationMs: Math.round(performance.now() - started),
                policyAttempts: meter.policyAttempts,
                packageVersion,
                ...(meter.usage ? { usage: meter.usage } : {}),
            });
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
            if (!failure) {
                finish("internal_error");
                throw error;
            }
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
        const issues = [];
        let media = new Map();
        if (registry) {
            const checked = await checkDocument(registry, content.document, limits);
            issues.push(...checked.issues);
            media = checked.media;
        }
        if (blocks)
            issues.push(...await validateDocument(blocks, content));
        if (issues.length > 0)
            fail("invalid_input", "Document does not match the registered blocks", issues);
        const image = content.seo?.imageMediaKey;
        if (image)
            media.set(image, [...(media.get(image) ?? []), options.seoImageTypes ?? ["image/*"]]);
        if (media.size > limits.mediaPerRevision)
            fail("invalid_input", `More than ${limits.mediaPerRevision} media keys`);
        return { format: registry ? DOCUMENT_FORMAT : "host", media };
    }
    // Stored content belongs to the host. Reveal validation details only under a current grant.
    async function validateStored(ctx, meter, checks, content) {
        try {
            return await validContent(content);
        }
        catch (error) {
            if (!(error instanceof Failure) || error.error.code !== "invalid_input")
                throw error;
            try {
                await authorized(ctx, meter, checks, async () => null);
            }
            catch (decision) {
                // Only a refusal hides the details; an unavailable policy stays retryable.
                if (decision instanceof Failure && decision.error.code === "access_denied")
                    return fail("invalid_input", "Stored content is invalid");
                throw decision;
            }
            throw error;
        }
    }
    /** Media keys referenced by stored content, without validating it again (redeliveries return the stored result's keys). */
    async function mediaKeysOf(content) {
        const keys = new Set(registry ? (await checkDocument(registry, content.document, limits)).media.keys() : []);
        if (content.seo?.imageMediaKey)
            keys.add(content.seo.imageMediaKey);
        return [...keys].sort();
    }
    const accepts = (types, mimeType) => types.some(pattern => {
        const type = pattern.toLowerCase();
        return type.endsWith("/*") ? mimeType.toLowerCase().startsWith(type.slice(0, -1)) : type === mimeType.toLowerCase();
    });
    /** Inside the write transaction: every key must be registered in the organization with an accepted type. */
    async function verifyMedia(tx, org, checked) {
        const keys = [...checked.media.keys()].sort();
        if (keys.length === 0)
            return keys;
        const found = new Map((await tx.getMedia(org, keys)).map(record => [record.key, record]));
        const issues = [];
        for (const key of keys) {
            const record = found.get(key);
            if (!record)
                issues.push({ path: "document", message: `Media key "${key}" is not registered` });
            else if (!checked.media.get(key).every(types => accepts(types, record.mimeType))) {
                issues.push({ path: "document", message: `Media key "${key}" has an unaccepted type ${record.mimeType}` });
            }
        }
        if (issues.length > 0)
            fail("invalid_input", "Media references are not valid", issues);
        return keys;
    }
    /** Links the revision to its media and returns the keys, sorted, for the command result (R2). */
    async function attachMedia(tx, org, revisionId, checked) {
        const keys = await verifyMedia(tx, org, checked);
        await tx.insertRevisionMedia(org, revisionId, keys);
        return keys;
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
    /** Origin of a translated revision and whether its source moved on (D02: a signal only). */
    async function translationOf(tx, org, revision) {
        if (!revision.translatedFromLanguage || !revision.translatedFromRevisionId)
            return null;
        const currentSource = await currentRevisionId(tx, org, revision.postId, revision.translatedFromLanguage);
        return {
            sourceLanguage: revision.translatedFromLanguage,
            sourceRevisionId: revision.translatedFromRevisionId,
            currentSourceRevisionId: currentSource,
            outdated: currentSource !== revision.translatedFromRevisionId,
        };
    }
    /** Per-item policy decisions for reads that filter instead of failing (alternates, listings). */
    async function decide(ctx, checks) {
        if (checks.length === 0)
            return [];
        const policyVersion = await read(tx => tx.readPolicyVersion(ctx.organizationId));
        try {
            return await Promise.all(checks.map(async (check) => (await policy.authorize({ organizationId: ctx.organizationId, policyVersion, ...check })) === true));
        }
        catch {
            return fail("unavailable", "The access policy could not decide; retry");
        }
    }
    async function currentRevisionId(tx, organizationId, postId, language) {
        return (await tx.getVariant(organizationId, postId, language))?.currentRevisionId ?? null;
    }
    async function lockPost(tx, organizationId, postId, mode) {
        if (!(await tx.lockPost(organizationId, postId, mode)))
            fail("not_found", "Post not found");
    }
    /** Locks and updates rows, so it runs before the first event of the transaction (lock rule). */
    const staleDependents = (tx, organizationId, postId, language) => tx.staleDependentProposals(organizationId, postId, language);
    async function staledEvents(tx, organizationId, postId, language, proposalIds) {
        for (const proposalId of proposalIds) {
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
        kind: "translation",
        operationId: proposal.operationId,
        postId: proposal.postId,
        sourceLanguage: proposal.sourceLanguage,
        sourceRevisionId: proposal.sourceRevisionId,
        targetLanguage: proposal.targetLanguage,
        targetBaseRevisionId: proposal.targetBaseRevisionId,
        agentVersion: proposal.agentVersion,
        agentId: null,
        agentVersionId: null,
        runId: null,
        state: proposal.state,
        result: contentOf(proposal.result),
        usage: proposal.usage,
        decidedBy: proposal.decidedBy,
        acceptedRevisionId: proposal.acceptedRevisionId,
    });
    const seoOf = (seo) => ({ ...seo, noindex: seo?.noindex ?? false });
    const now = () => options.clock?.now() ?? new Date();
    async function publishable(tx, org, data) {
        if ((await currentRevisionId(tx, org, data.postId, data.language)) !== data.revisionId) {
            fail("conflict", "The revision is not the current revision in this language");
        }
        const revision = (await tx.getRevision(org, data.revisionId));
        if (revision.state !== "approved")
            fail("conflict", "Only an approved revision can be published");
        const before = await tx.getPublication(org, data.postId, data.language);
        const previous = before?.revisionId ?? null;
        if (previous !== data.expectedPublishedRevisionId)
            fail("conflict", "The publication changed since it was read");
        return { revision, before, previous };
    }
    // Caller owns the post lock. Defer events until the schedule, if any, is final.
    async function publishLocked(tx, org, data, actorId) {
        const { revision, before, previous } = await publishable(tx, org, data);
        const published = await tx.setPublication(org, {
            postId: data.postId, language: data.language, revisionId: data.revisionId, slug: revision.slug,
        }, actorId, previous);
        if (!published)
            fail("conflict", "The slug is already published by another post in this language");
        await tx.setRevisionState(org, data.revisionId, "published");
        await tx.insertTransition(org, { revisionId: data.revisionId, from: "approved", to: "published", actorId });
        return {
            type: "publication.published",
            postId: data.postId,
            data: {
                revisionId: data.revisionId, previousRevisionId: previous, language: data.language,
                slug: revision.slug, previousSlug: before?.slug ?? null,
            },
        };
    }
    async function runSchedule(candidate, onPolicyAttempt) {
        const { organizationId: org, postId, language, actorId, id: scheduleId } = candidate;
        for (let attempt = 0; attempt < POLICY_ATTEMPTS; attempt++) {
            const policyVersion = await read(tx => tx.readPolicyVersion(org));
            let allowed;
            try {
                onPolicyAttempt();
                allowed = await policy.authorize({ organizationId: org, policyVersion, postId, language,
                    principal: { type: "actor", kind: "human", id: actorId }, action: "publication.publish" });
            }
            catch {
                return { outcome: "unavailable" };
            }
            const outcome = await store.transaction(async (tx) => {
                if (await tx.lockPolicyVersion(org) !== policyVersion)
                    return RETRY;
                await lockPost(tx, org, postId, "update");
                const row = await tx.getSchedule(org, scheduleId, "skip");
                if (!row || row.state !== "scheduled" || row.publishAt > now())
                    return { outcome: "skipped" };
                const data = { scheduleId, language, revisionId: row.revisionId };
                let event;
                try {
                    if (!allowed)
                        fail("access_denied", "Access denied");
                    event = await publishLocked(tx, org, row, actorId);
                }
                catch (error) {
                    if (!(error instanceof Failure) || (error.error.code !== "access_denied" && error.error.code !== "conflict"))
                        throw error;
                    const code = error.error.code === "access_denied" ? "access_denied" : "conflict";
                    await tx.finishSchedule(org, scheduleId, "failed", code);
                    await tx.insertEvent(org, { type: "schedule.failed", postId, data: { ...data, code } });
                    return { outcome: "failed", failureCode: code };
                }
                await tx.finishSchedule(org, scheduleId, "executed", null);
                await tx.insertEvent(org, event);
                await tx.insertEvent(org, { type: "schedule.executed", postId, data });
                return { outcome: "executed" };
            });
            if (outcome !== RETRY)
                return outcome;
        }
        return { outcome: "unavailable" };
    }
    const contentOf = (record) => ({
        title: record.title,
        slug: record.slug,
        excerpt: record.excerpt,
        metadata: record.metadata,
        document: record.document,
        seo: seoOf(record.seo),
        terms: { categories: [...(record.terms?.categories ?? [])], tags: [...(record.terms?.tags ?? [])] },
    });
    /** A category can go under `parentId` without a cycle and within `termDepth` levels; tags have no parent. */
    async function placeable(tx, org, kind, termId, parentId) {
        const invalid = (message) => fail("invalid_input", message, [{ path: "parentId", message }]);
        if (kind !== "category")
            return invalid("Only categories have a parent");
        const [parent] = await tx.getTerms(org, [parentId]);
        if (!parent || parent.kind !== "category")
            return invalid("Parent category not found");
        if (parent.archived)
            return invalid("Archived categories cannot receive children");
        const ancestors = await tx.termAncestors(org, parentId);
        if (termId && ancestors.includes(termId))
            return invalid("A category cannot be moved under itself or its descendants");
        const height = termId ? await tx.termHeight(org, termId) : 0;
        if (ancestors.length + height + 1 > limits.termDepth)
            return invalid(`Categories are at most ${limits.termDepth} levels deep`);
    }
    /** Assigned terms localized in a language, categories first, in assignment order. */
    async function taxonomyOf(tx, org, assigned, language) {
        const ids = [...assigned.categories, ...assigned.tags];
        const localized = new Map((await tx.getTermLocalizations(org, ids, language)).map(term => [term.termId, term]));
        return ids.flatMap(termId => {
            const term = localized.get(termId);
            return term ? [{ termId, kind: term.kind, name: term.name, slug: term.slug }] : [];
        });
    }
    /** Inside the write transaction: assigned terms exist in the organization, are active and have the right kind. */
    async function verifyTerms(tx, org, assigned) {
        const wanted = [
            ...(assigned?.categories ?? []).map((termId, index) => ({ termId, kind: "category", path: `terms.categories.${index}` })),
            ...(assigned?.tags ?? []).map((termId, index) => ({ termId, kind: "tag", path: `terms.tags.${index}` })),
        ];
        if (wanted.length === 0)
            return;
        parse(input.content.shape.terms, assigned);
        await tx.lockTaxonomy(org);
        const found = new Map((await tx.getTerms(org, wanted.map(term => term.termId))).map(term => [term.id, term]));
        const issues = [];
        for (const { termId, kind, path } of wanted) {
            const term = found.get(termId);
            if (!term)
                issues.push({ path, message: "Term not found" });
            else if (term.kind !== kind)
                issues.push({ path, message: `Term is a ${term.kind}` });
            else if (term.archived)
                issues.push({ path, message: "Archived terms cannot be assigned" });
        }
        if (issues.length > 0)
            fail("invalid_input", "Terms are not valid", issues);
    }
    async function copyDraft(ctx, meter, data, sourceRevisionId) {
        human(ctx);
        const org = ctx.organizationId;
        // Revision content is immutable, so it can be read and validated before the write transaction.
        const source = await read(tx => tx.getRevision(org, data.revisionId));
        if (!source || source.postId !== data.postId || source.language !== data.language) {
            return fail("not_found", "Revision not found in this post and language");
        }
        const restored = contentOf(source);
        const check = { principal: actor(ctx), action: "revision.edit", language: data.language, postId: data.postId };
        const checked = await validateStored(ctx, meter, [check], restored);
        return authorized(ctx, meter, [check], async (tx) => {
            await lockPost(tx, org, data.postId, "update");
            if ((await currentRevisionId(tx, org, data.postId, data.language)) !== data.expectedRevisionId) {
                fail("conflict", "The revision changed since it was read; compare and resubmit");
            }
            if (sourceRevisionId && (!source.translatedFromLanguage || source.translatedFromRevisionId === sourceRevisionId
                || await currentRevisionId(tx, org, data.postId, source.translatedFromLanguage) !== sourceRevisionId)) {
                fail("conflict", "Expected an outdated translation and its current source");
            }
            await verifyTerms(tx, org, restored.terms);
            const revisionId = randomUUID();
            await tx.insertRevision(org, {
                id: revisionId, postId: data.postId, language: data.language, state: "draft",
                parentRevisionId: data.expectedRevisionId, authorId: ctx.actor.id, ...restored,
                translatedFromLanguage: source.translatedFromLanguage, translatedFromRevisionId: sourceRevisionId ?? source.translatedFromRevisionId,
                proposalId: null, documentFormat: checked.format, restoredFromRevisionId: sourceRevisionId ? null : source.id,
            });
            const mediaKeys = await attachMedia(tx, org, revisionId, checked);
            await tx.setCurrentRevision(org, data.postId, data.language, revisionId);
            await tx.insertTransition(org, { revisionId, from: null, to: "draft", actorId: ctx.actor.id });
            const staled = await staleDependents(tx, org, data.postId, data.language);
            await tx.insertEvent(org, {
                type: "revision.saved", postId: data.postId,
                data: { revisionId, language: data.language, ...(sourceRevisionId ? { sourceRevisionId } : { restoredFromRevisionId: source.id }) },
            });
            await staledEvents(tx, org, data.postId, data.language, staled);
            return { revisionId, mediaKeys };
        });
    }
    return {
        createPost: (ctx, raw) => command("createPost", ctx, async (meter) => {
            const data = parse(input.createPost, raw);
            const checked = await validContent(data);
            human(ctx);
            const org = ctx.organizationId;
            return authorized(ctx, meter, [{ principal: actor(ctx), action: "post.create", language: data.language }], async (tx) => {
                const postId = randomUUID();
                const revisionId = randomUUID();
                await verifyTerms(tx, org, data.terms);
                await tx.insertPost(org, postId, ctx.actor.id);
                await tx.insertRevision(org, {
                    id: revisionId, postId, language: data.language, state: "draft", parentRevisionId: null, authorId: ctx.actor.id,
                    ...contentOf(data), translatedFromLanguage: null, translatedFromRevisionId: null, proposalId: null,
                    documentFormat: checked.format, restoredFromRevisionId: null,
                });
                const mediaKeys = await attachMedia(tx, org, revisionId, checked);
                await tx.setCurrentRevision(org, postId, data.language, revisionId);
                await tx.insertTransition(org, { revisionId, from: null, to: "draft", actorId: ctx.actor.id });
                await tx.insertEvent(org, { type: "revision.saved", postId, data: { revisionId, language: data.language } });
                return { postId, revisionId, mediaKeys };
            });
        }),
        saveDraft: (ctx, raw) => command("saveDraft", ctx, async (meter) => {
            const data = parse(input.saveDraft, raw);
            const checked = await validContent(data);
            human(ctx);
            const org = ctx.organizationId;
            const check = { principal: actor(ctx), action: "revision.edit", language: data.language, postId: data.postId };
            return authorized(ctx, meter, [check], async (tx) => {
                await lockPost(tx, org, data.postId, "update");
                if ((await currentRevisionId(tx, org, data.postId, data.language)) !== data.expectedRevisionId) {
                    fail("conflict", "The revision changed since it was read; compare and resubmit");
                }
                const parent = data.expectedRevisionId ? await tx.getRevision(org, data.expectedRevisionId) : null;
                await verifyTerms(tx, org, data.terms);
                const revisionId = randomUUID();
                await tx.insertRevision(org, {
                    id: revisionId, postId: data.postId, language: data.language, state: "draft",
                    parentRevisionId: data.expectedRevisionId, authorId: ctx.actor.id, ...contentOf(data),
                    translatedFromLanguage: parent?.translatedFromLanguage ?? null,
                    translatedFromRevisionId: parent?.translatedFromRevisionId ?? null,
                    proposalId: null,
                    documentFormat: checked.format, restoredFromRevisionId: null,
                });
                const mediaKeys = await attachMedia(tx, org, revisionId, checked);
                await tx.setCurrentRevision(org, data.postId, data.language, revisionId);
                await tx.insertTransition(org, { revisionId, from: null, to: "draft", actorId: ctx.actor.id });
                const staled = await staleDependents(tx, org, data.postId, data.language);
                await tx.insertEvent(org, { type: "revision.saved", postId: data.postId, data: { revisionId, language: data.language } });
                await staledEvents(tx, org, data.postId, data.language, staled);
                return { revisionId, mediaKeys };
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
                await tx.insertEvent(org, await publishLocked(tx, org, data, ctx.actor.id));
                return { revisionId: data.revisionId };
            });
        }),
        unpublish: (ctx, raw) => command("unpublish", ctx, async (meter) => {
            const { postId, language, expectedPublishedRevisionId } = parse(input.unpublish, raw);
            human(ctx);
            const org = ctx.organizationId;
            return authorized(ctx, meter, [{ principal: actor(ctx), action: "publication.unpublish", postId, language }], async (tx) => {
                await lockPost(tx, org, postId, "update");
                const current = await tx.getPublication(org, postId, language);
                if (!current || current.revisionId !== expectedPublishedRevisionId)
                    return fail("conflict", "The publication changed since it was read");
                await tx.removePublication(org, current, ctx.actor.id);
                await tx.insertEvent(org, { type: "publication.unpublished", postId, data: { language, revisionId: current.revisionId, slug: current.slug } });
                return { revisionId: current.revisionId };
            });
        }),
        schedulePublication: (ctx, raw) => command("schedulePublication", ctx, async (meter) => {
            const data = parse(input.schedule, raw);
            human(ctx);
            const org = ctx.organizationId;
            const { postId, language, revisionId } = data;
            const publishAt = new Date(data.publishAt);
            // Input first, like every other field; checked again under the locks with the clock at that time.
            const inWindow = () => {
                const delay = publishAt.getTime() - now().getTime();
                if (!(delay > 0 && delay <= limits.scheduleDays * 86_400_000)) {
                    fail("invalid_input", "Choose a future instant within the scheduling horizon", [{ path: "publishAt", message: "Outside the scheduling window" }]);
                }
            };
            inWindow();
            return authorized(ctx, meter, [{ principal: actor(ctx), action: "publication.schedule", language, postId }], async (tx) => {
                await lockPost(tx, org, postId, "update");
                inWindow();
                await publishable(tx, org, data);
                const scheduleId = randomUUID();
                const inserted = await tx.insertSchedule({ ...data, organizationId: org, id: scheduleId, actorId: ctx.actor.id, publishAt, state: "scheduled" });
                if (!inserted)
                    fail("conflict", "An active schedule already exists");
                await tx.insertEvent(org, { type: "schedule.created", postId, data: { scheduleId, language, revisionId } });
                return { scheduleId };
            });
        }),
        cancelSchedule: (ctx, raw) => command("cancelSchedule", ctx, async (meter) => {
            const { scheduleId } = parse(input.cancel, raw);
            human(ctx);
            const org = ctx.organizationId;
            const known = await read(tx => tx.getSchedule(org, scheduleId, "read"));
            if (!known)
                return fail("not_found", "Schedule not found");
            const { postId, language } = known;
            return authorized(ctx, meter, [{ principal: actor(ctx), action: "publication.schedule", language, postId }], async (tx) => {
                await lockPost(tx, org, postId, "update");
                const row = await tx.getSchedule(org, scheduleId, "update");
                if (row?.state !== "scheduled")
                    fail("conflict", "Schedule is no longer active");
                await tx.finishSchedule(org, scheduleId, "cancelled", null);
                await tx.insertEvent(org, { type: "schedule.cancelled", postId, data: { scheduleId, language } });
                return { scheduleId };
            });
        }),
        runDuePublications: async (raw) => {
            const started = performance.now();
            const finishInvocation = (outcome) => {
                emitTelemetry({
                    command: "runDuePublications",
                    outcome,
                    durationMs: Math.round(performance.now() - started),
                    policyAttempts: 0,
                    packageVersion,
                });
            };
            try {
                let limit;
                try {
                    ({ limit } = parse(input.due, raw));
                }
                catch (error) {
                    if (error instanceof Failure) {
                        finishInvocation(error.error.code);
                        return { ok: false, error: error.error };
                    }
                    throw error;
                }
                let candidates;
                try {
                    candidates = await read(tx => tx.listDue(now(), limit));
                }
                catch (error) {
                    if (error instanceof Failure && error.error.code === "unavailable") {
                        finishInvocation("unavailable");
                        return { ok: false, error: error.error };
                    }
                    if (isTransient(error)) {
                        finishInvocation("unavailable");
                        return { ok: false, error: new Failure("unavailable", "Cannot list due schedules").error };
                    }
                    throw error;
                }
                const report = { executed: 0, failed: 0, skipped: 0, unavailable: 0 };
                for (const row of candidates) {
                    const itemStarted = performance.now();
                    let attempts = 0;
                    let outcome = "unavailable";
                    let dueResult = "unavailable";
                    let failureCode;
                    let telemetryOutcome = "unavailable";
                    try {
                        const run = await runSchedule(row, () => { attempts += 1; });
                        outcome = run.outcome;
                        dueResult = run.outcome;
                        if (run.outcome === "failed")
                            failureCode = run.failureCode;
                        telemetryOutcome = run.outcome === "failed"
                            ? run.failureCode
                            : run.outcome === "executed" || run.outcome === "skipped" ? "ok" : "unavailable";
                    }
                    catch (error) {
                        // Unexpected defects stay contained per item and are counted in the legacy unavailable bucket.
                        telemetryOutcome = isTransientError(error) ? "unavailable" : "internal_error";
                        dueResult = isTransientError(error) ? "unavailable" : "internal_error";
                    }
                    report[outcome] += 1;
                    emitTelemetry({
                        command: "runDuePublications.item",
                        outcome: telemetryOutcome,
                        durationMs: Math.round(performance.now() - itemStarted),
                        policyAttempts: attempts,
                        packageVersion,
                        due: { result: dueResult, ...(failureCode ? { failureCode } : {}) },
                    });
                }
                finishInvocation("ok");
                return { ok: true, value: report };
            }
            catch (error) {
                finishInvocation("internal_error");
                throw error;
            }
        },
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
            meter.usage = data.usage;
            const org = ctx.organizationId;
            const known = await findOperation(ctx, data.operationId);
            const checked = known.status === "completed" ? null : await validContent(data.result);
            const checks = executor(ctx, known.delegatorId, [
                { action: "source.read", language: known.sourceLanguage, postId: known.postId },
                { action: "translation.complete", language: known.targetLanguage, postId: known.postId },
            ]);
            return authorized(ctx, meter, checks, async (tx) => {
                const operation = (await tx.getOperation(org, data.operationId, true));
                if (operation.status === "completed") {
                    const existing = (await tx.getProposal(org, operation.proposalId, false));
                    return { proposalId: existing.id, state: existing.state, created: false, mediaKeys: existing.mediaKeys ?? await mediaKeysOf(existing.result) };
                }
                if (!checked)
                    return fail("conflict", "Operation state changed; retry");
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
                const mediaKeys = await verifyMedia(tx, org, checked);
                await lockPost(tx, org, operation.postId, "share");
                await verifyTerms(tx, org, data.result.terms);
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
                    mediaKeys,
                    result: contentOf(data.result),
                    usage,
                    decidedBy: null,
                    acceptedRevisionId: null,
                };
                await tx.insertProposal(org, proposal);
                await checkpoint("proposal.inserted");
                await tx.completeOperation(org, operation.id, proposal.id);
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
                return { proposalId: proposal.id, state: proposal.state, created: true, mediaKeys };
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
            const checked = await validateStored(ctx, meter, checks, known.result);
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
                await verifyTerms(tx, org, proposal.result.terms);
                const revisionId = randomUUID();
                await tx.insertRevision(org, {
                    id: revisionId, postId: proposal.postId, language: proposal.targetLanguage, state: "draft",
                    parentRevisionId: proposal.targetBaseRevisionId, authorId: ctx.actor.id, ...contentOf(proposal.result),
                    translatedFromLanguage: proposal.sourceLanguage, translatedFromRevisionId: proposal.sourceRevisionId,
                    proposalId: proposal.id, documentFormat: checked.format, restoredFromRevisionId: null,
                });
                const mediaKeys = await attachMedia(tx, org, revisionId, checked);
                await tx.setCurrentRevision(org, proposal.postId, proposal.targetLanguage, revisionId);
                await tx.insertTransition(org, { revisionId, from: null, to: "draft", actorId: ctx.actor.id });
                await tx.decideProposal(org, proposalId, "accepted", ctx.actor.id, revisionId);
                const staled = await staleDependents(tx, org, proposal.postId, proposal.targetLanguage);
                await tx.insertEvent(org, { type: "proposal.accepted", postId: proposal.postId, data: { proposalId, revisionId } });
                await tx.insertEvent(org, {
                    type: "revision.saved", postId: proposal.postId, data: { revisionId, language: proposal.targetLanguage },
                });
                await staledEvents(tx, org, proposal.postId, proposal.targetLanguage, staled);
                return { revisionId, mediaKeys };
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
                const translation = await translationOf(tx, org, revision);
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
        listVariants: (ctx, raw) => command("listVariants", ctx, async (meter) => {
            const { postId } = parse(input.postRef, raw);
            undelegated(ctx);
            const org = ctx.organizationId;
            meter.policyAttempts = 1;
            const variants = await read(async (tx) => {
                if (!(await tx.lockPost(org, postId, "share")))
                    fail("not_found", "Post not found");
                return Promise.all((await tx.listVariants(org, postId)).map(async (variant) => {
                    const revision = (await tx.getRevision(org, variant.currentRevisionId));
                    return {
                        language: variant.language,
                        revisionId: revision.id,
                        state: revision.state,
                        publishedRevisionId: variant.publishedRevisionId,
                        translation: await translationOf(tx, org, revision),
                    };
                }));
            });
            const allowed = await decide(ctx, variants.map(variant => ({
                principal: actor(ctx), action: "revision.read", language: variant.language, postId,
            })));
            return variants.filter((_, index) => allowed[index]);
        }),
        compareRevisions: (ctx, raw) => command("compareRevisions", ctx, async (meter) => {
            const data = parse(input.compare, raw);
            undelegated(ctx);
            const org = ctx.organizationId;
            const check = { principal: actor(ctx), action: "revision.read", language: data.language, postId: data.postId };
            const pair = await authorized(ctx, meter, [check], async (tx) => {
                const load = async (revisionId) => {
                    const revision = await tx.getRevision(org, revisionId);
                    return revision && revision.postId === data.postId && revision.language === data.language
                        ? revision
                        : fail("not_found", "Revision not found in this post and language");
                };
                const from = await load(data.fromRevisionId);
                const to = await load(data.toRevisionId);
                for (const [path, revision] of [["fromRevisionId", from], ["toRevisionId", to]]) {
                    if (topLevel(revision.document).length > limits.documentNodes) {
                        fail("invalid_input", `Comparison is limited to ${limits.documentNodes} top-level blocks per revision`, [{ path, message: "Too many top-level blocks to compare" }]);
                    }
                }
                return { from, to };
            });
            return compareRevisions(pair.from, pair.to);
        }),
        restoreRevision: (ctx, raw) => command("restoreRevision", ctx, meter => copyDraft(ctx, meter, parse(input.restore, raw))),
        acknowledgeSource: (ctx, raw) => command("acknowledgeSource", ctx, meter => {
            const { sourceRevisionId, ...data } = parse(input.acknowledge, raw);
            return copyDraft(ctx, meter, { ...data, revisionId: data.expectedRevisionId }, sourceRevisionId);
        }),
        getPublished: (ctx, raw) => command("getPublished", ctx, async (meter) => {
            const lookup = parse(input.published, raw);
            undelegated(ctx);
            const org = ctx.organizationId;
            const notFound = () => fail("not_found", "Nothing is published for this lookup");
            const view = async (tx, publication) => {
                const revision = (await tx.getRevision(org, publication.revisionId));
                const others = (await tx.listPostPublications(org, publication.postId)).filter(other => other.language !== publication.language);
                return {
                    postId: publication.postId,
                    language: publication.language,
                    revisionId: revision.id,
                    publishedAt: publication.publishedAt,
                    firstPublishedAt: publication.firstPublishedAt,
                    ...contentOf(revision),
                    mediaKeys: await tx.getRevisionMedia(org, revision.id),
                    alternates: others.map(other => ({ language: other.language, slug: other.slug })),
                    taxonomy: await taxonomyOf(tx, org, revision.terms, publication.language),
                };
            };
            /** Keeps only alternates whose publication the actor may read; the policy is asked per language. */
            const readableAlternates = async (published) => {
                const allowed = await decide(ctx, published.alternates.map(alternate => check(published.postId, alternate.language)));
                return { ...published, alternates: published.alternates.filter((_, index) => allowed[index]) };
            };
            const check = (postId, language = lookup.language) => ({ principal: actor(ctx), action: "publication.read", language, postId });
            if ("postId" in lookup) {
                return readableAlternates(await authorized(ctx, meter, [check(lookup.postId)], async (tx) => view(tx, (await tx.getPublication(org, lookup.postId, lookup.language)) ?? notFound())));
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
                    return readableAlternates(outcome);
            }
            return fail("unavailable", "The slug changed during the request; retry");
        }),
        listPublished: (ctx, raw) => command("listPublished", ctx, async (meter) => {
            const data = parse(input.listPublished, raw);
            const org = ctx.organizationId;
            // The cursor is input: it is checked before the delegation, like every other field.
            const filter = `${data.category ?? ""}|${data.tag ?? ""}`;
            const after = data.cursor ? decodeListingCursor(org, data.language, filter, data.cursor) : null;
            undelegated(ctx);
            const rows = await authorized(ctx, meter, [{ principal: actor(ctx), action: "publication.read", language: data.language }], async (tx) => {
                const page = await tx.listPublications(org, data.language, after, data.limit, data);
                return Promise.all(page.map(async (publication) => ({ publication, revision: (await tx.getRevision(org, publication.revisionId)) })));
            });
            // Post-level policy, as for getPublished: refused posts are left out of the page.
            const allowed = await decide(ctx, rows.map(({ publication }) => ({
                principal: actor(ctx), action: "publication.read", language: data.language, postId: publication.postId,
            })));
            const items = rows.filter((_, index) => allowed[index]).map(({ publication, revision }) => ({
                postId: publication.postId,
                language: publication.language,
                revisionId: revision.id,
                slug: publication.slug,
                title: revision.title,
                excerpt: revision.excerpt,
                seo: seoOf(revision.seo),
                publishedAt: publication.publishedAt,
                firstPublishedAt: publication.firstPublishedAt,
            }));
            const last = rows.at(-1)?.publication;
            const cursor = rows.length === data.limit && last
                ? encodeCursor({ v: 1, k: "published", o: tenant(org), l: data.language, f: filter, t: last.listingKey, p: last.postId })
                : null;
            return { items, cursor };
        }),
        createTerm: (ctx, raw) => command("createTerm", ctx, async (meter) => {
            const data = parse(input.createTerm, raw);
            human(ctx);
            const org = ctx.organizationId;
            const parentId = data.parentId ?? null;
            const checks = [{ principal: actor(ctx), action: "taxonomy.manage", language: data.language }];
            // Placing a term in the tree is organization-wide, like moving it.
            if (parentId)
                checks.push({ principal: actor(ctx), action: "taxonomy.manage", language: ANY_LANGUAGE });
            return authorized(ctx, meter, checks, async (tx) => {
                await tx.lockTaxonomy(org);
                if (parentId)
                    await placeable(tx, org, data.kind, null, parentId);
                const termId = randomUUID();
                await tx.insertTerm(org, { id: termId, kind: data.kind, parentId, archived: false, createdBy: ctx.actor.id });
                const localized = await tx.setTermLocalization(org, {
                    termId, kind: data.kind, language: data.language, name: data.name, slug: data.slug, description: data.description,
                });
                if (!localized)
                    fail("conflict", "The slug is already used by another term of this kind and language");
                await tx.insertEvent(org, { type: "term.localized", postId: null, data: { termId, kind: data.kind, language: data.language, slug: data.slug, previousSlug: null, parentId } });
                return { termId };
            });
        }),
        localizeTerm: (ctx, raw) => command("localizeTerm", ctx, async (meter) => {
            const data = parse(input.localizeTerm, raw);
            human(ctx);
            const org = ctx.organizationId;
            const check = { principal: actor(ctx), action: "taxonomy.manage", language: data.language };
            return authorized(ctx, meter, [check], async (tx) => {
                await tx.lockTaxonomy(org);
                const [term] = await tx.getTerms(org, [data.termId]);
                if (!term)
                    return fail("not_found", "Term not found");
                const localized = await tx.setTermLocalization(org, {
                    termId: term.id, kind: term.kind, language: data.language, name: data.name, slug: data.slug, description: data.description,
                });
                if (!localized)
                    return fail("conflict", "The slug is already used by another term of this kind and language");
                await tx.insertEvent(org, {
                    type: "term.localized", postId: null,
                    data: { termId: term.id, kind: term.kind, language: data.language, slug: data.slug, previousSlug: localized.previousSlug },
                });
                return { termId: term.id, previousSlug: localized.previousSlug };
            });
        }),
        moveTerm: (ctx, raw) => command("moveTerm", ctx, async (meter) => {
            const data = parse(input.moveTerm, raw);
            human(ctx);
            const org = ctx.organizationId;
            const check = { principal: actor(ctx), action: "taxonomy.manage", language: ANY_LANGUAGE };
            return authorized(ctx, meter, [check], async (tx) => {
                await tx.lockTaxonomy(org);
                const [term] = await tx.getTerms(org, [data.termId]);
                if (!term)
                    return fail("not_found", "Term not found");
                if (term.kind !== "category")
                    return fail("invalid_input", "Only categories can move");
                if (data.parentId)
                    await placeable(tx, org, term.kind, term.id, data.parentId);
                await tx.setTermParent(org, term.id, data.parentId);
                await tx.insertEvent(org, { type: "term.moved", postId: null, data: { termId: term.id, parentId: data.parentId } });
                return { termId: term.id };
            });
        }),
        archiveTerm: (ctx, raw) => command("archiveTerm", ctx, async (meter) => {
            const { termId } = parse(input.termRef, raw);
            human(ctx);
            const org = ctx.organizationId;
            const check = { principal: actor(ctx), action: "taxonomy.manage", language: ANY_LANGUAGE };
            return authorized(ctx, meter, [check], async (tx) => {
                await tx.lockTaxonomy(org);
                if ((await tx.getTerms(org, [termId])).length === 0)
                    return fail("not_found", "Term not found");
                const archived = await tx.archiveTerm(org, termId);
                if (archived)
                    await tx.insertEvent(org, { type: "term.archived", postId: null, data: { termId } });
                return { termId, archived: true };
            });
        }),
        listTerms: (ctx, raw) => command("listTerms", ctx, async (meter) => {
            const data = parse(input.listTerms, raw);
            undelegated(ctx);
            const org = ctx.organizationId;
            const publicScope = data.scope === "public";
            const check = { principal: actor(ctx), action: publicScope ? "publication.read" : "taxonomy.read", language: data.language };
            const rows = await authorized(ctx, meter, [check], tx => tx.listTermLocalizations(org, data.language, data.kind ?? null, publicScope));
            const ids = [...new Set(rows.flatMap(row => row.postIds))];
            const decisions = await decide(ctx, ids.map(postId => ({ ...check, postId })));
            const allowed = new Set(ids.filter((_, i) => decisions[i]));
            const visible = publicScope ? rows.filter(row => row.postIds.some(id => allowed.has(id))) : rows;
            return visible.map(term => publicScope
                ? { termId: term.termId, kind: term.kind, name: term.name, slug: term.slug, parentId: term.parentId }
                : { termId: term.termId, kind: term.kind, name: term.name, slug: term.slug, parentId: term.parentId, description: term.description, archived: term.archived });
        }),
        registerMedia: (ctx, raw) => command("registerMedia", ctx, async (meter) => {
            const { key } = parse(input.media, raw);
            human(ctx);
            const port = options.media ?? fail("invalid_input", "No media storage port is configured");
            const org = ctx.organizationId;
            const checks = [{ principal: actor(ctx), action: "media.register", language: ANY_LANGUAGE }];
            // Authorize before asking the host storage, so a refused actor cannot probe keys.
            await authorized(ctx, meter, checks, async () => null);
            let info;
            try {
                info = await port.stat({ organizationId: org, key });
            }
            catch {
                return fail("unavailable", "The media storage could not answer; retry");
            }
            if (!info)
                return fail("invalid_input", "The key does not exist in the media storage", [{ path: "key", message: "Unknown key" }]);
            const valid = input.mediaInfo.safeParse(info);
            if (!valid.success)
                fail("invalid_input", "The media storage returned invalid metadata", zodIssues(valid.error));
            const stat = valid.data;
            return authorized(ctx, meter, checks, async (tx) => {
                const info = {
                    mimeType: stat.mimeType.toLowerCase(), bytes: stat.bytes,
                    ...(stat.width === undefined ? {} : { width: stat.width }),
                    ...(stat.height === undefined ? {} : { height: stat.height }),
                };
                const created = await tx.insertMedia(org, { key, ...info, createdBy: ctx.actor.id });
                const record = created ? info : (await tx.getMedia(org, [key]))[0];
                if (created)
                    await tx.insertEvent(org, { type: "media.registered", postId: null, data: { key } });
                return {
                    key, mimeType: record.mimeType, bytes: record.bytes,
                    ...(record.width === undefined ? {} : { width: record.width }),
                    ...(record.height === undefined ? {} : { height: record.height }),
                    created,
                };
            });
        }),
        getMediaUsage: (ctx, raw) => command("getMediaUsage", ctx, async (meter) => {
            const { key } = parse(input.media, raw);
            undelegated(ctx);
            const org = ctx.organizationId;
            const usage = await authorized(ctx, meter, [{ principal: actor(ctx), action: "media.read", language: ANY_LANGUAGE }], async (tx) => {
                if ((await tx.getMedia(org, [key])).length === 0)
                    fail("not_found", "Media key not found");
                return tx.getMediaUsage(org, key);
            });
            const allowed = await decide(ctx, [
                ...usage.revisions.map(item => ({ principal: actor(ctx), action: "revision.read", language: item.language, postId: item.postId })),
                ...usage.publications.map(item => ({ principal: actor(ctx), action: "publication.read", language: item.language, postId: item.postId })),
            ]);
            return {
                key,
                revisions: usage.revisions.filter((_, index) => allowed[index]),
                publications: usage.publications.filter((_, index) => allowed[usage.revisions.length + index]),
            };
        }),
        listEvents: async (raw) => {
            const parsed = input.listEvents.safeParse(raw);
            if (!parsed.success)
                return { ok: false, error: new Failure("invalid_input", "Invalid input", zodIssues(parsed.error)).error };
            const data = parsed.data;
            try {
                const after = data.after ? decodeEventCursor(data.organizationId, data.after) : { position: 0, id: null };
                const rows = await store.transaction(async (tx) => {
                    // The event the cursor points to must still be the one delivered. A different or missing event means this
                    // database is not the one the cursor was read from (an older backup was restored): never skip silently.
                    if (after.position > 0 && (await tx.getEventId(data.organizationId, after.position)) !== after.id) {
                        fail("invalid_input", "The cursor does not match this organization's events; was an older backup restored?", [{ path: "after", message: "Reset the consumer to null and rebuild from listPublished" }]);
                    }
                    return tx.listEvents(data.organizationId, after.position, data.limit);
                });
                const last = rows.at(-1);
                const proposalEvents = new Set(["proposal.created", "proposal.staled", "proposal.accepted", "proposal.rejected"]);
                return {
                    ok: true,
                    value: {
                        events: rows.map(row => {
                            const data = proposalEvents.has(row.type)
                                ? { ...row.data, ...(typeof row.data.kind === "string" ? {} : { kind: "translation" }), ...(row.data.runId === undefined ? { runId: null } : {}) }
                                : row.data;
                            return { type: row.type, postId: row.postId, data, createdAt: row.createdAt };
                        }),
                        cursor: encodeCursor({
                            v: 2, k: "events", o: tenant(data.organizationId),
                            p: last?.position ?? after.position, e: last?.id ?? after.id,
                        }),
                    },
                };
            }
            catch (error) {
                if (error instanceof Failure)
                    return { ok: false, error: error.error };
                if (isTransient(error))
                    return { ok: false, error: new Failure("unavailable", "Persistence is temporarily unavailable; retry").error };
                throw error;
            }
        },
        runDuePublicationsDetailed: async (raw) => {
            const started = performance.now();
            const finishInvocation = (outcome) => {
                emitTelemetry({
                    command: "runDuePublicationsDetailed",
                    outcome,
                    durationMs: Math.round(performance.now() - started),
                    policyAttempts: 0,
                    packageVersion,
                });
            };
            try {
                let data;
                try {
                    data = parse(input.dueDetailed, raw);
                }
                catch (error) {
                    if (error instanceof Failure) {
                        finishInvocation(error.error.code);
                        return { ok: false, error: error.error };
                    }
                    throw error;
                }
                let cutoff;
                let after;
                try {
                    if (data.rotation.cursor === null) {
                        cutoff = dueInstantOf(now());
                        after = null;
                    }
                    else {
                        const decoded = decodeDueCursor(data.rotation.cursor);
                        cutoff = decoded.cutoff;
                        after = decoded.after;
                    }
                }
                catch (error) {
                    if (error instanceof Failure) {
                        finishInvocation(error.error.code);
                        return { ok: false, error: error.error };
                    }
                    throw error;
                }
                let page;
                try {
                    page = await read(async (tx) => {
                        if (!tx.listDuePage)
                            return fail("invalid_input", "This store does not support due publications rotation");
                        return tx.listDuePage(cutoff, after, data.limit);
                    });
                }
                catch (error) {
                    if (error instanceof Failure && error.error.code === "unavailable") {
                        finishInvocation("unavailable");
                        return { ok: false, error: error.error };
                    }
                    if (error instanceof Failure && error.error.code === "invalid_input") {
                        finishInvocation("invalid_input");
                        return { ok: false, error: error.error };
                    }
                    if (isTransient(error)) {
                        finishInvocation("unavailable");
                        return { ok: false, error: new Failure("unavailable", "Cannot list due schedules").error };
                    }
                    throw error;
                }
                // Validate the adapter page/key contract before any item effect or cursor emission.
                let previous = after;
                const contractError = (message) => new Error(`Due page contract violation: ${message}`);
                if (!page || !Array.isArray(page.rows) || typeof page.hasMore !== "boolean")
                    throw contractError("invalid page shape");
                if (page.rows.length > data.limit)
                    throw contractError("page exceeds limit");
                if (page.hasMore && page.rows.length !== data.limit)
                    throw contractError("hasMore requires exactly limit rows");
                for (const row of page.rows) {
                    if (!row || typeof row !== "object" || !isRealUtcInstant(row.dueKey) || row.dueKey > cutoff)
                        throw contractError("invalid dueKey");
                    if (typeof row.organizationId !== "string" || row.organizationId.length < 1 || row.organizationId.length > 200)
                        throw contractError("invalid organizationId");
                    if (typeof row.id !== "string" || !id.safeParse(row.id).success)
                        throw contractError("invalid id");
                    if (previous && (row.dueKey < previous.publishAt
                        || (row.dueKey === previous.publishAt && (row.id < previous.id
                            || (row.id === previous.id && row.organizationId <= previous.organizationId)))))
                        throw contractError("rows out of order");
                    previous = { publishAt: row.dueKey, id: row.id, organizationId: row.organizationId };
                }
                const report = {
                    executed: 0, failed: 0, skipped: 0, unavailable: 0, internal_error: 0,
                    examined: 0, items: [], rotation: { cursor: null, cycleComplete: true },
                };
                for (const row of page.rows) {
                    const itemStarted = performance.now();
                    let attempts = 0;
                    let result = "unavailable";
                    let failureCode;
                    try {
                        const run = await runSchedule(row, () => { attempts += 1; });
                        result = run.outcome;
                        if (run.outcome === "failed")
                            failureCode = run.failureCode;
                    }
                    catch (error) {
                        result = isTransientError(error) ? "unavailable" : "internal_error";
                    }
                    const reportItem = {
                        result,
                        durationMs: Math.round(performance.now() - itemStarted),
                        policyAttempts: attempts,
                        ...(failureCode ? { failureCode } : {}),
                    };
                    if (result === "internal_error")
                        report.internal_error += 1;
                    else
                        report[result] += 1;
                    report.items.push(reportItem);
                    emitTelemetry({
                        command: "runDuePublications.item",
                        outcome: result === "executed" || result === "skipped" ? "ok" : result === "internal_error" ? "internal_error" : result === "failed" ? failureCode : "unavailable",
                        durationMs: reportItem.durationMs,
                        policyAttempts: attempts,
                        packageVersion,
                        due: { result, ...(failureCode ? { failureCode } : {}) },
                    });
                }
                report.examined = report.items.length;
                if (page.hasMore) {
                    const last = previous;
                    report.rotation = {
                        cursor: encodeDueCursor({ v: 1, k: "due", cutoff, publishAt: last.publishAt, id: last.id, organizationId: last.organizationId }),
                        cycleComplete: false,
                    };
                }
                else {
                    report.rotation = { cursor: null, cycleComplete: true };
                }
                finishInvocation("ok");
                return { ok: true, value: report };
            }
            catch (error) {
                // Contract violations and unexpected listing failures are recorded as internal_error and rethrown.
                if (error instanceof Failure) {
                    if (error.error.code === "invalid_input" || error.error.code === "unavailable") {
                        finishInvocation(error.error.code);
                        return { ok: false, error: error.error };
                    }
                }
                if (isTransient(error)) {
                    finishInvocation("unavailable");
                    return { ok: false, error: new Failure("unavailable", "Cannot list due schedules").error };
                }
                finishInvocation("internal_error");
                throw error;
            }
        },
        createSkill: (ctx, raw) => command("createSkill", ctx, async (meter) => {
            if (!agentsEnabled)
                fail("access_denied", "Automation is disabled");
            const data = parse(input.skill, raw);
            human(ctx);
            const org = ctx.organizationId;
            return authorized(ctx, meter, [{ principal: actor(ctx), action: "agent.manage", language: ANY_LANGUAGE }], async (tx) => {
                const atx = tx;
                if (await atx.findSkillByKey(org, data.key))
                    fail("conflict", "A skill with this key already exists");
                const skillId = randomUUID();
                await atx.insertSkill(org, { id: skillId, key: data.key, name: data.name, description: "", createdBy: ctx.actor.id, createdAt: now() });
                await tx.insertEvent(org, { type: "skill.created", postId: null, data: { skillId } });
                return { skillId };
            });
        }),
        createSkillVersion: (ctx, raw) => command("createSkillVersion", ctx, async (meter) => {
            if (!agentsEnabled)
                fail("access_denied", "Automation is disabled");
            const data = parse(input.skillVersion, raw);
            human(ctx);
            const org = ctx.organizationId;
            return authorized(ctx, meter, [{ principal: actor(ctx), action: "agent.manage", language: ANY_LANGUAGE }], async (tx) => {
                const atx = tx;
                const skill = await atx.lockSkill(org, data.skillId);
                if (!skill)
                    fail("not_found", "Skill not found");
                const latest = await atx.getLatestSkillVersionNumber(org, data.skillId);
                if (latest !== data.expectedLatestNumber)
                    fail("conflict", "The skill changed since the expected version was read");
                const number = latest + 1;
                const skillVersionId = randomUUID();
                await atx.insertSkillVersion(org, {
                    id: skillVersionId, skillId: data.skillId, number, instructions: data.instructions,
                    requiredTools: data.requiredTools, createdBy: ctx.actor.id, createdAt: now(),
                });
                await tx.insertEvent(org, { type: "skill.version_created", postId: null, data: { skillId: data.skillId, skillVersionId, number } });
                return { skillVersionId, number };
            });
        }),
        createAgent: (ctx, raw) => command("createAgent", ctx, async (meter) => {
            if (!agentsEnabled)
                fail("access_denied", "Automation is disabled");
            const data = parse(input.agent, raw);
            human(ctx);
            const org = ctx.organizationId;
            return authorized(ctx, meter, [{ principal: actor(ctx), action: "agent.manage", language: ANY_LANGUAGE }], async (tx) => {
                const atx = tx;
                if (await atx.findAgentByKey(org, data.key))
                    fail("conflict", "An agent with this key already exists");
                const agentId = randomUUID();
                await atx.insertAgent(org, {
                    id: agentId, key: data.key, name: data.name, description: data.description ?? "",
                    state: "active", currentVersionId: null, createdBy: ctx.actor.id, createdAt: now(),
                });
                await tx.insertEvent(org, { type: "agent.created", postId: null, data: { agentId } });
                return { agentId };
            });
        }),
        createAgentVersion: (ctx, raw) => command("createAgentVersion", ctx, async (meter) => {
            if (!agentsEnabled)
                fail("access_denied", "Automation is disabled");
            const data = parse(input.agentVersion, raw);
            human(ctx);
            const org = ctx.organizationId;
            const checks = [{ principal: actor(ctx), action: "agent.manage", language: ANY_LANGUAGE }];
            const effectiveLimits = { ...AGENT_DEFAULTS, ...(options.limits ?? {}) };
            const allowedAutonomy = (options.agents?.allowedAutonomy ?? ["supervised", "propose"]);
            if (!allowedAutonomy.includes(data.autonomy))
                fail("invalid_input", "Autonomy is not allowed by the instance", [{ path: "autonomy", message: "Not in allowedAutonomy" }]);
            if (new Set(data.outputs).size !== data.outputs.length)
                fail("invalid_input", "Duplicate proposal outputs");
            const inheritKeys = ["maxSteps", "maxOutputTokens", "maxCostMicros", "maxToolCalls", "maxAttempts", "timeoutMs", "maxRunAgeMs", "approvalMs", "allowedSeconds", "leaseMs"];
            const instanceOnly = ["retentionDays", "pageSize", "maxTokensPerStep", "maxPriceMicrosPerMillion"];
            const storedLimits = {};
            for (const key of inheritKeys)
                storedLimits[key] = effectiveLimits[key];
            for (const [key, value] of Object.entries(data.limits ?? {})) {
                if (instanceOnly.includes(key) || !inheritKeys.includes(key))
                    fail("invalid_input", `Limits.${key} is not accepted on a version`);
                if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > effectiveLimits[key]) {
                    return fail("invalid_input", `Invalid limits.${key}`, [{ path: `limits.${key}`, message: "Exceeds the instance limit" }]);
                }
                storedLimits[key] = value;
            }
            return authorized(ctx, meter, checks, async (tx) => {
                const atx = tx;
                const agent = (await atx.lockAgent(org, data.agentId, "update")) ?? fail("not_found", "Agent not found");
                const latest = await atx.getLatestAgentVersionNumber(org, data.agentId);
                if (latest !== data.expectedLatestNumber)
                    fail("conflict", "The agent changed since the expected version was read");
                const skillRequired = new Set();
                const seenSkills = new Set();
                for (const skillVersionId of data.skillVersionIds) {
                    if (seenSkills.has(skillVersionId))
                        fail("invalid_input", "Duplicate skill version");
                    seenSkills.add(skillVersionId);
                    const skillVersion = await atx.getSkillVersion(org, skillVersionId);
                    if (!skillVersion)
                        return fail("invalid_input", "Skill version not found", [{ path: "skillVersionIds", message: "Unknown skill version" }]);
                    for (const tool of skillVersion.requiredTools)
                        skillRequired.add(tool);
                }
                const toolSet = new Set(data.tools);
                if (new Set(data.tools).size !== data.tools.length)
                    fail("invalid_input", "Duplicate tool");
                for (const required of skillRequired) {
                    if (!toolSet.has(required))
                        fail("invalid_input", "A skill requires a tool missing from the version", [{ path: "tools", message: `Missing ${required}` }]);
                }
                const models = options.agents?.models;
                const toolsPort = options.agents?.tools;
                let model;
                try {
                    const described = models ? await models.describe({ organizationId: org, capability: data.model.capability }) : null;
                    if (!described)
                        return fail("invalid_input", "Unknown model capability", [{ path: "model.capability", message: "Not registered" }]);
                    const { maxOutputTokens, pricing } = described;
                    if (!Number.isSafeInteger(maxOutputTokens) || maxOutputTokens < 256 || maxOutputTokens > effectiveLimits.maxTokensPerStep)
                        return fail("invalid_input", "Model maxOutputTokens is outside the instance ceiling");
                    if (!Number.isSafeInteger(pricing?.inputMicrosPerMillion) || !Number.isSafeInteger(pricing?.outputMicrosPerMillion)
                        || pricing.inputMicrosPerMillion < 0 || pricing.outputMicrosPerMillion < 0
                        || pricing.inputMicrosPerMillion > effectiveLimits.maxPriceMicrosPerMillion || pricing.outputMicrosPerMillion > effectiveLimits.maxPriceMicrosPerMillion) {
                        return fail("invalid_input", "Model pricing is outside the instance ceiling");
                    }
                    model = { capability: data.model.capability, provider: described.provider, modelId: described.modelId, maxOutputTokens, pricing };
                }
                catch (error) {
                    if (error instanceof Failure)
                        throw error;
                    return fail("unavailable", "The model registry could not answer; retry");
                }
                const fixed = new Set(["read_task_variant", "propose_revision", "propose_translation"]);
                const frozenTools = [];
                for (const toolId of data.tools) {
                    if (fixed.has(toolId)) {
                        frozenTools.push({ toolId, source: "scriptum", effect: toolId === "read_task_variant" ? "read" : "propose", authoring: false });
                        continue;
                    }
                    let described;
                    try {
                        described = toolsPort ? await toolsPort.describe({ organizationId: org, toolId }) : null;
                    }
                    catch {
                        return fail("unavailable", "The tool registry could not answer; retry");
                    }
                    if (!described)
                        return fail("invalid_input", "Unknown tool", [{ path: "tools", message: `Unknown ${toolId}` }]);
                    if (described.authoring === true)
                        fail("invalid_input", "Authoring tools cannot be registered for a run");
                    if (described.source === "mcp" && described.effect === "read")
                        fail("invalid_input", "MCP tools must be external");
                    if (described.effect !== "read" && described.effect !== "external")
                        fail("invalid_input", "Invalid tool effect");
                    if (!isRecord(described.inputSchema))
                        fail("invalid_input", "Invalid tool input schema");
                    const descriptor = {
                        toolId, source: described.source, effect: described.effect, inputSchema: described.inputSchema,
                        authoring: false, hash: digest({ toolId, source: described.source, effect: described.effect, inputSchema: described.inputSchema, description: described.description ?? null }),
                    };
                    if (described.server !== undefined)
                        descriptor.server = described.server;
                    if (described.description !== undefined)
                        descriptor.description = described.description;
                    frozenTools.push(descriptor);
                }
                const number = latest + 1;
                const agentVersionId = randomUUID();
                const version = {
                    id: agentVersionId, agentId: data.agentId, number, instructions: data.instructions,
                    model: model, tools: frozenTools,
                    autonomy: data.autonomy, outputs: data.outputs, limits: storedLimits,
                    skillVersionIds: data.skillVersionIds, createdBy: ctx.actor.id, createdAt: now(),
                };
                await atx.insertAgentVersion(org, version);
                await tx.insertEvent(org, { type: "agent.version_created", postId: null, data: { agentId: data.agentId, agentVersionId, number } });
                return { agentVersionId, number };
            });
        }),
        activateAgentVersion: (ctx, raw) => command("activateAgentVersion", ctx, async (meter) => {
            if (!agentsEnabled)
                fail("access_denied", "Automation is disabled");
            const data = parse(input.activateAgentVersion, raw);
            human(ctx);
            const org = ctx.organizationId;
            return authorized(ctx, meter, [{ principal: actor(ctx), action: "agent.manage", language: ANY_LANGUAGE }], async (tx) => {
                const atx = tx;
                const agent = (await atx.lockAgent(org, data.agentId, "update")) ?? fail("not_found", "Agent not found");
                if (agent.currentVersionId !== data.expectedCurrentVersionId)
                    fail("conflict", "The current version changed since it was read");
                const version = (await atx.getAgentVersion(org, data.agentVersionId)) ?? fail("not_found", "Agent version not found");
                if (version.agentId !== data.agentId)
                    fail("not_found", "Agent version not found");
                await atx.setAgentCurrentVersion(org, data.agentId, data.agentVersionId);
                await tx.insertEvent(org, { type: "agent.version_activated", postId: null, data: { agentId: data.agentId, agentVersionId: data.agentVersionId } });
                return { agentId: data.agentId, currentVersionId: data.agentVersionId };
            });
        }),
        archiveAgent: (ctx, raw) => command("archiveAgent", ctx, async (meter) => {
            if (!agentsEnabled)
                fail("access_denied", "Automation is disabled");
            const data = parse(input.archiveAgent, raw);
            human(ctx);
            const org = ctx.organizationId;
            return authorized(ctx, meter, [{ principal: actor(ctx), action: "agent.manage", language: ANY_LANGUAGE }], async (tx) => {
                const atx = tx;
                const agent = (await atx.lockAgent(org, data.agentId, "update")) ?? fail("not_found", "Agent not found");
                if (agent.currentVersionId !== data.expectedCurrentVersionId)
                    fail("conflict", "The current version changed since it was read");
                if (agent.state === "archived")
                    fail("conflict", "Agent is already archived");
                await atx.archiveAgent(org, data.agentId);
                await tx.insertEvent(org, { type: "agent.archived", postId: null, data: { agentId: data.agentId } });
                return { agentId: data.agentId, state: "archived" };
            });
        }),
        getAgent: (ctx, raw) => command("getAgent", ctx, async (meter) => {
            if (!agentsEnabled)
                fail("access_denied", "Automation is disabled");
            const { agentId } = parse(input.agentRef, raw);
            undelegated(ctx);
            const org = ctx.organizationId;
            return authorized(ctx, meter, [{ principal: actor(ctx), action: "agent.read", language: ANY_LANGUAGE }], async (tx) => {
                const agent = (await tx.getAgent(org, agentId)) ?? fail("not_found", "Agent not found");
                return { agentId: agent.id, key: agent.key, name: agent.name, description: agent.description, state: agent.state, currentVersionId: agent.currentVersionId };
            });
        }),
        listAgents: (ctx, raw) => command("listAgents", ctx, async (meter) => {
            if (!agentsEnabled)
                fail("access_denied", "Automation is disabled");
            const data = parse(input.agentList, raw);
            undelegated(ctx);
            const org = ctx.organizationId;
            return authorized(ctx, meter, [{ principal: actor(ctx), action: "agent.read", language: ANY_LANGUAGE }], async (tx) => {
                const agents = (await tx.listAgents(org)).slice(0, data.limit);
                return { items: agents.map(agent => ({ agentId: agent.id, key: agent.key, name: agent.name, description: agent.description, state: agent.state, currentVersionId: agent.currentVersionId })), cursor: null };
            });
        }),
        getAgentVersion: (ctx, raw) => command("getAgentVersion", ctx, async (meter) => {
            if (!agentsEnabled)
                fail("access_denied", "Automation is disabled");
            const { agentVersionId } = parse(input.agentVersionRef, raw);
            undelegated(ctx);
            const org = ctx.organizationId;
            return authorized(ctx, meter, [{ principal: actor(ctx), action: "agent.read", language: ANY_LANGUAGE }], async (tx) => {
                const version = (await tx.getAgentVersion(org, agentVersionId)) ?? fail("not_found", "Agent version not found");
                const model = version.model;
                return {
                    agentVersionId: version.id, agentId: version.agentId, number: version.number, instructions: version.instructions,
                    skillVersionIds: version.skillVersionIds, tools: version.tools.map(tool => String(tool.toolId ?? "")),
                    autonomy: version.autonomy, outputs: version.outputs, limits: version.limits,
                    model: { capability: model.capability ?? "" }, createdAt: version.createdAt,
                };
            });
        }),
        listSkills: (ctx, raw) => command("listSkills", ctx, async (meter) => {
            if (!agentsEnabled)
                fail("access_denied", "Automation is disabled");
            const data = parse(input.skillList, raw);
            undelegated(ctx);
            const org = ctx.organizationId;
            return authorized(ctx, meter, [{ principal: actor(ctx), action: "agent.read", language: ANY_LANGUAGE }], async (tx) => {
                const list = (await tx.listSkills(org)).slice(0, data.limit);
                return { items: list.map(skill => ({ skillId: skill.id, key: skill.key, name: skill.name, description: skill.description })), cursor: null };
            });
        }),
        getSkillVersion: (ctx, raw) => command("getSkillVersion", ctx, async (meter) => {
            if (!agentsEnabled)
                fail("access_denied", "Automation is disabled");
            const { skillVersionId } = parse(input.skillVersionRef, raw);
            undelegated(ctx);
            const org = ctx.organizationId;
            return authorized(ctx, meter, [{ principal: actor(ctx), action: "agent.read", language: ANY_LANGUAGE }], async (tx) => {
                const version = (await tx.getSkillVersion(org, skillVersionId)) ?? fail("not_found", "Skill version not found");
                return { skillVersionId: version.id, skillId: version.skillId, number: version.number, instructions: version.instructions, requiredTools: version.requiredTools, createdAt: version.createdAt };
            });
        }),
        setBudget: (ctx, raw) => command("setBudget", ctx, async () => {
            if (!agentsEnabled)
                fail("access_denied", "Automation is disabled");
            void raw;
            return fail("unavailable", "Automation command is not available in this milestone");
        }),
        getBudget: (ctx, raw) => command("getBudget", ctx, async () => {
            if (!agentsEnabled)
                fail("access_denied", "Automation is disabled");
            void raw;
            return fail("unavailable", "Automation command is not available in this milestone");
        }),
        startRun: (ctx, raw) => command("startRun", ctx, async () => {
            if (!agentsEnabled)
                fail("access_denied", "Automation is disabled");
            void raw;
            return fail("unavailable", "Automation command is not available in this milestone");
        }),
        getRun: (ctx, raw) => command("getRun", ctx, async () => {
            if (!agentsEnabled)
                fail("access_denied", "Automation is disabled");
            void raw;
            return fail("unavailable", "Automation command is not available in this milestone");
        }),
        listRuns: (ctx, raw) => command("listRuns", ctx, async () => {
            if (!agentsEnabled)
                fail("access_denied", "Automation is disabled");
            void raw;
            return fail("unavailable", "Automation command is not available in this milestone");
        }),
        cancelRun: (ctx, raw) => command("cancelRun", ctx, async () => {
            if (!agentsEnabled)
                fail("access_denied", "Automation is disabled");
            void raw;
            return fail("unavailable", "Automation command is not available in this milestone");
        }),
        decideApproval: (ctx, raw) => command("decideApproval", ctx, async () => {
            if (!agentsEnabled)
                fail("access_denied", "Automation is disabled");
            void raw;
            return fail("unavailable", "Automation command is not available in this milestone");
        }),
        claimRun: (ctx, raw) => command("claimRun", ctx, async () => {
            if (!agentsEnabled)
                fail("access_denied", "Automation is disabled");
            void raw;
            return fail("unavailable", "Automation command is not available in this milestone");
        }),
        renewLease: (ctx, raw) => command("renewLease", ctx, async () => {
            if (!agentsEnabled)
                fail("access_denied", "Automation is disabled");
            void raw;
            return fail("unavailable", "Automation command is not available in this milestone");
        }),
        reserveStep: (ctx, raw) => command("reserveStep", ctx, async () => {
            if (!agentsEnabled)
                fail("access_denied", "Automation is disabled");
            void raw;
            return fail("unavailable", "Automation command is not available in this milestone");
        }),
        settleStep: (ctx, raw) => command("settleStep", ctx, async () => {
            if (!agentsEnabled)
                fail("access_denied", "Automation is disabled");
            void raw;
            return fail("unavailable", "Automation command is not available in this milestone");
        }),
        callRunTool: (ctx, raw) => command("callRunTool", ctx, async () => {
            if (!agentsEnabled)
                fail("access_denied", "Automation is disabled");
            void raw;
            return fail("unavailable", "Automation command is not available in this milestone");
        }),
        recordToolResult: (ctx, raw) => command("recordToolResult", ctx, async () => {
            if (!agentsEnabled)
                fail("access_denied", "Automation is disabled");
            void raw;
            return fail("unavailable", "Automation command is not available in this milestone");
        }),
        finishRun: (ctx, raw) => command("finishRun", ctx, async () => {
            if (!agentsEnabled)
                fail("access_denied", "Automation is disabled");
            void raw;
            return fail("unavailable", "Automation command is not available in this milestone");
        }),
        registerMemoryWrite: (ctx, raw) => command("registerMemoryWrite", ctx, async () => {
            if (!agentsEnabled)
                fail("access_denied", "Automation is disabled");
            void raw;
            return fail("unavailable", "Automation command is not available in this milestone");
        }),
        purgeRun: (ctx, raw) => command("purgeRun", ctx, async () => {
            if (!agentsStore)
                return fail("unavailable", "This store does not support AgentsStore");
            void raw;
            return fail("unavailable", "Retention command is not available in this milestone");
        }),
        runDataRetention: async (raw) => {
            void raw;
            if (!agentsStore)
                return { ok: false, error: new Failure("unavailable", "This store does not support AgentsStore").error };
            return { ok: false, error: new Failure("unavailable", "Retention command is not available in this milestone").error };
        },
        recoverRetention: async (raw) => {
            void raw;
            if (!agentsStore)
                return { ok: false, error: new Failure("unavailable", "This store does not support AgentsStore").error };
            return { ok: false, error: new Failure("unavailable", "Retention command is not available in this milestone").error };
        },
        reapRuns: async (raw) => {
            void raw;
            if (!agentsStore)
                return { ok: false, error: new Failure("unavailable", "This store does not support AgentsStore").error };
            return { ok: false, error: new Failure("unavailable", "reapRuns is not available in this milestone").error };
        },
        advancePolicyVersion: organizationId => store.transaction(tx => tx.advancePolicyVersion(organizationId)),
    };
}
