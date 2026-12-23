import { createHash } from "node:crypto";
import { z } from "zod";
import { mediaKeyPattern } from "./blocks.js";
import { AGENT_DEFAULTS, MAX_PERIOD_MICROS, MAX_SCHEDULE_INTERVAL_MINUTES, MAX_TOKENS_PER_STEP } from "./agents/constants.js";
export const defaultLimits = {
    title: 300,
    slug: 200,
    excerpt: 1_000,
    metadataBytes: 16 * 1024,
    documentBytes: 512 * 1024,
    optionsBytes: 4 * 1024,
    documentNodes: 5_000,
    documentDepth: 16,
    codeBytes: 64 * 1024,
    alt: 1_000,
    seoTitle: 300,
    seoDescription: 1_000,
    canonicalPath: 2_000,
    mediaPerRevision: 200,
    scheduleDays: 365,
    termCategories: 8,
    termTags: 32,
    termDepth: 3,
    tableRows: 200,
    tableColumns: 20,
    pageSize: 100,
};
/** Limits in force for an instance; the service and the MCP schemas share this normalization. */
export function effectiveLimits(overrides) {
    const limits = { ...defaultLimits, ...overrides };
    limits.termDepth = Number.isFinite(limits.termDepth) ? Math.min(3, limits.termDepth) : 3;
    return limits;
}
export const defaultExecutionLimits = {
    maxOutputTokens: 8_000,
    maxCostMicros: 1_000_000,
    timeoutMs: 120_000,
};
export const id = z.uuid();
const reference = z.string().min(1).max(200);
const json = z.lazy(() => z.union([z.string(), z.number(), z.boolean(), z.null(), z.array(json), z.record(z.string(), json)]));
const jsonObject = z.record(z.string(), json);
/** Any JSON value; used where tool arguments must be hashed and stored before they are trusted. */
export const isJson = (value) => json.safeParse(value).success;
/** PostgreSQL holds neither NUL nor a lone surrogate in text and JSON; checked where a model or a host chooses the value. */
export const isStorable = (value) => typeof value === "string"
    ? !value.includes("\0") && value.isWellFormed()
    : typeof value !== "object" || value === null || Object.entries(value).every(([key, item]) => isStorable(key) && isStorable(item));
export const UNSTORABLE = "NUL characters and lone surrogates are not allowed";
/** Deepest JSON accepted as tool arguments; the recursive validators run out of stack a little above it. */
export const MAX_JSON_LEVELS = 1_000;
export const TOO_DEEP = "Nested too deeply";
/** Whether arrays and objects nest beyond `levels`, counted without recursion. */
export function deeperThan(value, levels) {
    let layer = [value];
    for (let level = 0;; level++) {
        const containers = layer.filter(item => typeof item === "object" && item !== null);
        if (containers.length === 0)
            return false;
        if (level >= levels)
            return true;
        layer = containers.flatMap(item => Object.values(item));
    }
}
/** `safeParse` that reports input too deep for the recursive schemas as an issue instead of a stack overflow. */
export function parseInput(schema, value) {
    try {
        const parsed = schema.safeParse(value);
        return parsed.success ? { data: parsed.data } : { issues: zodIssues(parsed.error) };
    }
    catch (error) {
        if (error instanceof RangeError)
            return { issues: [{ path: "", message: TOO_DEEP }] };
        throw error;
    }
}
export const bytes = (value) => Buffer.byteLength(JSON.stringify(value) ?? "", "utf8");
export function schemas(limits, languages) {
    const language = z.string().refine(value => languages.includes(value), "Language is not enabled").meta({ enum: [...languages] });
    const mediaKey = z.string().regex(mediaKeyPattern, "Use letters, digits, '/', '_', '.' and '-' (up to 512)");
    const seo = z.object({
        title: z.string().trim().min(1).max(limits.seoTitle).optional(),
        description: z.string().max(limits.seoDescription).optional(),
        canonicalPath: z.string().max(limits.canonicalPath)
            .regex(/^[^\x00-\x1f\x7f-\x9f]*$/, "Control characters are not allowed")
            .regex(/^\/(?!\/)[^\s\\]*$/, "Use a site path starting with a single '/'").optional(),
        noindex: z.boolean().default(false),
        imageMediaKey: mediaKey.optional(),
    }).strict();
    const content = z.object({
        title: z.string().trim().min(1).max(limits.title),
        slug: z.string().max(limits.slug).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Use lowercase letters, digits and hyphens"),
        excerpt: z.string().max(limits.excerpt),
        metadata: jsonObject.refine(value => bytes(value) <= limits.metadataBytes, "Metadata is too large"),
        document: json.refine(value => bytes(value) <= limits.documentBytes, "Document is too large"),
        seo: seo.default({ noindex: false }),
        terms: z.object({
            categories: z.array(id).max(limits.termCategories).default([]),
            tags: z.array(id).max(limits.termTags).default([]),
        }).strict()
            .refine(value => new Set([...value.categories, ...value.tags]).size === value.categories.length + value.tags.length, "Assign each term once")
            .default({ categories: [], tags: [] }),
    }).strict();
    const positive = z.number().int().positive();
    const agent = z.object({
        version: reference,
        instructions: reference,
        skills: z.array(reference).max(32),
        model: reference,
    }).strict();
    const cursor = z.string().min(1).max(512);
    const runLimits = z.object({
        maxSteps: z.number().int().min(1).max(100).optional(),
        maxOutputTokens: z.number().int().min(256).max(MAX_TOKENS_PER_STEP).optional(),
        maxCostMicros: z.number().int().min(0).max(MAX_PERIOD_MICROS).optional(),
        maxToolCalls: z.number().int().min(1).max(1_000).optional(),
        maxAttempts: z.number().int().min(1).max(20).optional(),
        timeoutMs: z.number().int().min(1_000).max(Number.MAX_SAFE_INTEGER).optional(),
        maxRunAgeMs: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).optional(),
        approvalMs: z.number().int().min(60_000).max(31_536_000_000).optional(),
        allowedSeconds: z.number().int().min(1).max(600).optional(),
        leaseMs: z.number().int().min(10_000).max(600_000).optional(),
    }).strict();
    const taskInput = { input: jsonObject.optional() };
    const revisionTask = { kind: z.literal("revision"), postId: id, targetLanguage: language, readLanguages: z.array(language).min(1).optional(), ...taskInput };
    const translationTask = { kind: z.literal("translation"), postId: id, sourceLanguage: language, targetLanguage: language, ...taskInput };
    const twoLanguages = (value) => value.sourceLanguage !== value.targetLanguage;
    const sameLanguage = { message: "Target language must differ from the source", path: ["targetLanguage"] };
    const runTask = z.discriminatedUnion("kind", [
        z.object({ ...revisionTask, baseRevisionId: id.nullable() }).strict(),
        z.object({ ...translationTask, sourceRevisionId: id, targetBaseRevisionId: id.nullable() }).strict().refine(twoLanguages, sameLanguage),
    ]);
    /** Task of a schedule: the revisions are resolved at every occurrence, so naming one is an unknown field. */
    const runTaskTemplate = z.discriminatedUnion("kind", [
        z.object(revisionTask).strict(),
        z.object(translationTask).strict().refine(twoLanguages, sameLanguage),
    ]);
    const startRun = z.object({
        agentId: id,
        agentVersionId: id.optional(),
        intentId: z.string().min(1).max(200),
        task: z.unknown(),
        limits: z.unknown().optional(),
    }).strict();
    const callText = z.string().min(1).max(200).refine(isStorable, UNSTORABLE);
    const lease = { runId: id, leaseToken: z.string().min(1).max(200) };
    const stepIndex = z.number().int().min(0).max(1_000_000);
    const tokens = z.number().int().min(0).max(limits.maxTokensPerStep ?? AGENT_DEFAULTS.maxTokensPerStep);
    // Real usage settles up to the absolute ceiling even above the configured per-step ceiling (amendment E6).
    const settledTokens = z.number().int().min(0).max(MAX_TOKENS_PER_STEP);
    return {
        language,
        content,
        mediaKey,
        media: z.object({ key: mediaKey }).strict(),
        mediaInfo: z.object({
            mimeType: z.string().regex(/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i).max(255),
            bytes: z.number().int().nonnegative(),
            width: z.number().int().positive().optional(),
            height: z.number().int().positive().optional(),
        }),
        listPublished: z.object({
            language,
            category: id.optional(),
            tag: id.optional(),
            cursor: cursor.nullable().optional(),
            limit: z.number().int().min(1).max(limits.pageSize).default(20),
        }).strict(),
        listEvents: z.object({
            organizationId: z.string().min(1).max(200),
            after: cursor.nullable(),
            limit: z.number().int().min(1).max(limits.pageSize).default(limits.pageSize),
        }).strict(),
        createPost: content.extend({ language }).strict(),
        saveDraft: content.extend({ postId: id, language, expectedRevisionId: id.nullable() }).strict(),
        revisionRef: z.object({ postId: id, language, revisionId: id }).strict(),
        unpublish: z.object({ postId: id, language, expectedPublishedRevisionId: id }).strict(),
        schedule: z.object({ postId: id, language, revisionId: id, expectedPublishedRevisionId: id.nullable(), publishAt: z.iso.datetime({ offset: true }) }).strict(),
        cancel: z.object({ scheduleId: id }).strict(),
        due: z.object({ limit: z.number().int().positive().max(limits.pageSize) }).strict(),
        dueDetailed: z.object({
            limit: z.number().int().positive().max(limits.pageSize),
            rotation: z.object({ cursor: z.string().min(1).max(4096).nullable() }).strict(),
        }).strict(),
        skill: z.object({
            key: z.string().min(1).max(200),
            name: z.string().min(1).max(200),
        }).strict(),
        skillVersion: z.object({
            skillId: id,
            expectedLatestNumber: z.number().int().nonnegative(),
            instructions: z.string().refine(value => Buffer.byteLength(value, "utf8") <= 65_536, "Instructions are too large"),
            requiredTools: z.array(z.string().min(1).max(200)).max(32).default([]),
        }).strict(),
        agent: z.object({
            key: z.string().min(1).max(200),
            name: z.string().min(1).max(200),
            description: z.string().max(1_000).optional(),
        }).strict(),
        agentVersion: z.object({
            agentId: id,
            expectedLatestNumber: z.number().int().nonnegative(),
            instructions: z.string().refine(value => Buffer.byteLength(value, "utf8") <= 65_536, "Instructions are too large"),
            skillVersionIds: z.array(id).max(16).default([]),
            model: z.object({ capability: z.string().min(1).max(200) }).strict(),
            tools: z.array(z.string().min(1).max(200)).max(32).default([]),
            autonomy: z.enum(["supervised", "propose"]),
            outputs: z.array(z.enum(["translation", "revision"])).max(2).default([]),
            limits: runLimits.optional(),
        }).strict(),
        activateAgentVersion: z.object({ agentId: id, agentVersionId: id, expectedCurrentVersionId: id.nullable() }).strict(),
        archiveAgent: z.object({ agentId: id, expectedCurrentVersionId: id.nullable() }).strict(),
        agentRef: z.object({ agentId: id }).strict(),
        budgetSet: z.object({
            agentId: id.nullable().optional(),
            limitMicros: z.number().int().min(0).max(MAX_PERIOD_MICROS).nullable(),
            expectedLimitMicros: z.number().int().min(0).max(MAX_PERIOD_MICROS).nullable(),
        }).strict(),
        budgetGet: z.object({
            agentId: id.nullable().optional(),
            period: z.string().regex(/^[0-9]{4}-(0[1-9]|1[0-2])$/).optional(),
        }).strict(),
        runTask,
        runLimits,
        startRun,
        /** `startRun` with its nested contracts, for published tool schemas; the service parses them with their own paths. */
        startRunTool: startRun.extend({ task: runTask, limits: runLimits.optional() }),
        claimRun: z.object({
            runId: id,
            leaseMs: z.number().int().min(10_000).max(limits.leaseMs ?? AGENT_DEFAULTS.leaseMs).optional(),
        }).strict(),
        renewLease: z.object(lease).strict(),
        reserveStep: z.object({ ...lease, stepIndex, estimatedInputTokens: tokens }).strict(),
        settleStep: z.object({
            ...lease,
            stepIndex,
            usage: z.object({ inputTokens: settledTokens, outputTokens: settledTokens }).strict().nullable(),
            durationMs: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
            finishReason: z.enum(["stop", "length", "content-filter", "tool-calls", "error", "other"]),
        }).strict(),
        // `args` and `inputError` stay open here: a refused caller must get access_denied even when they are malformed.
        callRunTool: z.object({ ...lease, stepIndex, toolCallId: callText, tool: callText, args: z.unknown().optional(), inputError: z.unknown().optional() }).strict(),
        recordToolResult: z.object({
            ...lease,
            toolCallId: callText,
            status: z.enum(["ok", "error", "timeout"]),
            bytes: z.number().int().min(0).max(2_147_483_647),
        }).strict(),
        finishRun: z.object({
            ...lease,
            outcome: z.enum(["succeeded", "failed"]),
            code: z.enum(["model_error", "tool_error", "invalid_output", "worker_error", "tool_changed", "invalid_input"]).optional(),
        }).strict().refine(value => value.outcome === "failed" || value.code === undefined, { message: "Only a failed run has a code", path: ["code"] }),
        registerMemoryWrite: z.object({ ...lease, attempt: z.number().int().min(1) }).strict(),
        readTaskVariantArgs: z.object({ language }).strict(),
        proposeRevisionArgs: z.object({ content }).strict(),
        proposeTranslationArgs: z.object({ result: content }).strict(),
        runList: z.object({
            cursor: z.string().min(1).max(4_096).nullable().optional(),
            limit: z.number().int().min(1).max(limits.pageSize).default(20),
            agentId: id.nullable().optional(),
            agentVersionId: id.nullable().optional(),
            language: language.optional(),
            state: z.enum(["queued", "running", "awaiting_approval", "succeeded", "failed", "cancelled"]).optional(),
            endReason: z.string().min(1).max(100).optional(),
        }).strict(),
        runRef: z.object({ runId: id }).strict(),
        approvalDecision: z.object({ approvalId: id, decision: z.enum(["approved", "denied"]) }).strict(),
        retentionBatch: z.object({
            organizationId: z.string().min(1).max(200),
            limit: z.number().int().min(1).max(limits.pageSize).default(Math.min(50, limits.pageSize)),
            cursor: z.string().min(1).max(4_096).nullable().optional(),
        }).strict(),
        recoverRetention: z.object({
            organizationId: z.string().min(1).max(200),
            runId: id,
        }).strict(),
        createAgentSchedule: z.object({
            agentId: id,
            agentVersionId: id,
            task: runTaskTemplate,
            intervalMinutes: z.number().int().min(limits.scheduleMinIntervalMinutes ?? AGENT_DEFAULTS.scheduleMinIntervalMinutes).max(MAX_SCHEDULE_INTERVAL_MINUTES),
            startAt: z.iso.datetime({ offset: true }),
            limits: runLimits.optional(),
        }).strict(),
        agentScheduleRef: z.object({ scheduleId: id }).strict(),
        agentScheduleList: z.object({ cursor: z.string().min(1).max(4_096).nullable().optional(), limit: z.number().int().min(1).max(limits.pageSize).default(Math.min(20, limits.pageSize)) }).strict(),
        /** Batches of the host jobs that rotate over every organization. */
        hostBatch: z.object({
            limit: z.number().int().min(1).max(limits.pageSize).default(Math.min(50, limits.pageSize)),
            cursor: z.string().min(1).max(4_096).nullable().optional(),
        }).strict(),
        agentVersionRef: z.object({ agentVersionId: id }).strict(),
        skillVersionRef: z.object({ skillVersionId: id }).strict(),
        agentList: z.object({ cursor: z.string().min(1).max(4_096).nullable().optional(), limit: z.number().int().min(1).max(limits.pageSize).default(limits.pageSize) }).strict(),
        skillList: z.object({ cursor: z.string().min(1).max(4_096).nullable().optional(), limit: z.number().int().min(1).max(limits.pageSize).default(limits.pageSize) }).strict(),
        publish: z.object({ postId: id, language, revisionId: id, expectedPublishedRevisionId: id.nullable() }).strict(),
        translation: z.object({
            postId: id,
            sourceLanguage: language,
            sourceRevisionId: id,
            targetLanguage: language,
            targetBaseRevisionId: id.nullable(),
            agent,
            options: jsonObject.refine(value => bytes(value) <= limits.optionsBytes, "Options are too large").default({}),
            limits: z.object({
                maxOutputTokens: positive.default(defaultExecutionLimits.maxOutputTokens),
                maxCostMicros: positive.default(defaultExecutionLimits.maxCostMicros),
                timeoutMs: positive.default(defaultExecutionLimits.timeoutMs),
            }).strict().default(defaultExecutionLimits),
        }).strict().refine(value => value.sourceLanguage !== value.targetLanguage, {
            message: "Target language must differ from the source",
            path: ["targetLanguage"],
        }),
        regeneration: z.object({
            previousOperationId: id,
            intentId: z.string().min(1).max(200),
            sourceRevisionId: id,
            targetBaseRevisionId: id.nullable(),
        }).strict(),
        completion: z.object({
            operationId: id,
            result: content,
            usage: z.object({
                inputTokens: z.number().int().nonnegative(),
                outputTokens: z.number().int().nonnegative(),
                costMicros: z.number().int().nonnegative().max(MAX_PERIOD_MICROS),
                durationMs: z.number().int().nonnegative(),
            }).strict(),
        }).strict(),
        proposalRef: z.object({ proposalId: id }).strict(),
        operationRef: z.object({ operationId: id }).strict(),
        variantRef: z.object({ postId: id, language }).strict(),
        postRef: z.object({ postId: id }).strict(),
        createTerm: z.object({
            kind: z.enum(["category", "tag"]),
            parentId: id.nullable().optional(),
            language,
            name: z.string().trim().min(1).max(limits.title),
            slug: z.string().max(limits.slug).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Use lowercase letters, digits and hyphens"),
            description: z.string().max(limits.excerpt).default(""),
        }).strict(),
        localizeTerm: z.object({
            termId: id,
            language,
            name: z.string().trim().min(1).max(limits.title),
            slug: z.string().max(limits.slug).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Use lowercase letters, digits and hyphens"),
            description: z.string().max(limits.excerpt).default(""),
        }).strict(),
        termRef: z.object({ termId: id }).strict(),
        moveTerm: z.object({ termId: id, parentId: id.nullable() }).strict(),
        listTerms: z.object({
            language,
            kind: z.enum(["category", "tag"]).optional(),
            scope: z.enum(["editorial", "public"]).default("editorial"),
        }).strict(),
        compare: z.object({ postId: id, language, fromRevisionId: id, toRevisionId: id }).strict(),
        acknowledge: z.object({ postId: id, language, expectedRevisionId: id, sourceRevisionId: id }).strict(),
        restore: z.object({ postId: id, language, revisionId: id, expectedRevisionId: id }).strict(),
        published: z.union([
            z.object({ postId: id, language }).strict(),
            z.object({ slug: z.string().min(1).max(limits.slug), language }).strict(),
        ]),
        context: z.object({
            organizationId: z.string().min(1).max(200),
            actor: z.object({ id: z.string().min(1).max(200), kind: z.enum(["human", "agent"]) }).strict(),
            delegationId: z.string().min(1).max(200).optional(),
        }).strict(),
    };
}
/** JSON Schema of an input, always an object at the top level. */
export const inputJsonSchema = (schema) => ({ ...z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }), type: "object" });
export function zodIssues(error) {
    return error.issues.map(issue => ({ path: issue.path.join("."), message: issue.message }));
}
export async function validateDocument(schema, content) {
    const result = await schema["~standard"].validate(content.document);
    if (!result.issues)
        return [];
    return result.issues.map(issue => ({
        path: ["document", ...(issue.path ?? []).map(segment => typeof segment === "object" ? String(segment.key) : String(segment))].join("."),
        message: issue.message,
    }));
}
/** Stable JSON: object keys sorted recursively, arrays kept in order. */
export function canonical(value) {
    if (Array.isArray(value))
        return `[${value.map(canonical).join(",")}]`;
    if (value && typeof value === "object") {
        const entries = Object.entries(value).filter(([, item]) => item !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
        return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`;
    }
    return JSON.stringify(value);
}
export const digest = (value) => createHash("sha256").update(canonical(value)).digest("hex");
