import { z } from "zod";
import type { DueUtcInstant, BlockSchema, Content, ExecutionLimits, Issue, JsonValue, Limits } from "./types.ts";
export declare const defaultLimits: Limits;
/** Limits in force for an instance; the service and the MCP schemas share this normalization. */
export declare function effectiveLimits(overrides: Partial<Limits> | undefined): Limits;
export declare const defaultExecutionLimits: ExecutionLimits;
export declare const id: z.ZodUUID;
/** Any JSON value; used where tool arguments must be hashed and stored before they are trusted. */
export declare const isJson: (value: unknown) => value is JsonValue;
/** PostgreSQL holds neither NUL nor a lone surrogate in text and JSON; checked where a model or a host chooses the value. */
export declare const isStorable: (value: unknown) => boolean;
export declare const UNSTORABLE = "NUL characters and lone surrogates are not allowed";
/** Deepest JSON accepted as tool arguments; the recursive validators run out of stack a little above it. */
export declare const MAX_JSON_LEVELS = 1000;
export declare const TOO_DEEP = "Nested too deeply";
/** Whether arrays and objects nest beyond `levels`, counted without recursion. */
export declare function deeperThan(value: unknown, levels: number): boolean;
/** `safeParse` that reports input too deep for the recursive schemas as an issue instead of a stack overflow. */
export declare function parseInput<S extends z.ZodType>(schema: S, value: unknown): {
    data: z.output<S>;
} | {
    issues: Issue[];
};
export declare const bytes: (value: unknown) => number;
export declare function schemas(limits: Limits, languages: readonly string[]): {
    language: z.ZodString;
    content: z.ZodObject<{
        title: z.ZodString;
        slug: z.ZodString;
        excerpt: z.ZodString;
        metadata: z.ZodRecord<z.ZodString, z.ZodType<JsonValue, unknown, z.core.$ZodTypeInternals<JsonValue, unknown>>>;
        document: z.ZodType<JsonValue, unknown, z.core.$ZodTypeInternals<JsonValue, unknown>>;
        seo: z.ZodDefault<z.ZodObject<{
            title: z.ZodOptional<z.ZodString>;
            description: z.ZodOptional<z.ZodString>;
            canonicalPath: z.ZodOptional<z.ZodString>;
            noindex: z.ZodDefault<z.ZodBoolean>;
            imageMediaKey: z.ZodOptional<z.ZodString>;
        }, z.core.$strict>>;
        terms: z.ZodDefault<z.ZodObject<{
            categories: z.ZodDefault<z.ZodArray<z.ZodUUID>>;
            tags: z.ZodDefault<z.ZodArray<z.ZodUUID>>;
        }, z.core.$strict>>;
        credits: z.ZodOptional<z.ZodArray<z.ZodObject<{
            contributorId: z.ZodUUID;
            role: z.ZodString;
        }, z.core.$strict>>>;
    }, z.core.$strict>;
    mediaKey: z.ZodString;
    media: z.ZodObject<{
        key: z.ZodString;
    }, z.core.$strict>;
    mediaInfo: z.ZodObject<{
        mimeType: z.ZodString;
        bytes: z.ZodNumber;
        width: z.ZodOptional<z.ZodNumber>;
        height: z.ZodOptional<z.ZodNumber>;
    }, z.core.$strip>;
    listPublished: z.ZodObject<{
        language: z.ZodString;
        category: z.ZodOptional<z.ZodUUID>;
        tag: z.ZodOptional<z.ZodUUID>;
        contributor: z.ZodOptional<z.ZodUUID>;
        cursor: z.ZodOptional<z.ZodNullable<z.ZodString>>;
        limit: z.ZodDefault<z.ZodNumber>;
    }, z.core.$strict>;
    listEvents: z.ZodObject<{
        organizationId: z.ZodString;
        after: z.ZodNullable<z.ZodString>;
        limit: z.ZodDefault<z.ZodNumber>;
    }, z.core.$strict>;
    createPost: z.ZodObject<{
        title: z.ZodString;
        slug: z.ZodString;
        excerpt: z.ZodString;
        metadata: z.ZodRecord<z.ZodString, z.ZodType<JsonValue, unknown, z.core.$ZodTypeInternals<JsonValue, unknown>>>;
        document: z.ZodType<JsonValue, unknown, z.core.$ZodTypeInternals<JsonValue, unknown>>;
        seo: z.ZodDefault<z.ZodObject<{
            title: z.ZodOptional<z.ZodString>;
            description: z.ZodOptional<z.ZodString>;
            canonicalPath: z.ZodOptional<z.ZodString>;
            noindex: z.ZodDefault<z.ZodBoolean>;
            imageMediaKey: z.ZodOptional<z.ZodString>;
        }, z.core.$strict>>;
        terms: z.ZodDefault<z.ZodObject<{
            categories: z.ZodDefault<z.ZodArray<z.ZodUUID>>;
            tags: z.ZodDefault<z.ZodArray<z.ZodUUID>>;
        }, z.core.$strict>>;
        credits: z.ZodOptional<z.ZodArray<z.ZodObject<{
            contributorId: z.ZodUUID;
            role: z.ZodString;
        }, z.core.$strict>>>;
        language: z.ZodString;
    }, z.core.$strict>;
    saveDraft: z.ZodObject<{
        title: z.ZodString;
        slug: z.ZodString;
        excerpt: z.ZodString;
        metadata: z.ZodRecord<z.ZodString, z.ZodType<JsonValue, unknown, z.core.$ZodTypeInternals<JsonValue, unknown>>>;
        document: z.ZodType<JsonValue, unknown, z.core.$ZodTypeInternals<JsonValue, unknown>>;
        seo: z.ZodDefault<z.ZodObject<{
            title: z.ZodOptional<z.ZodString>;
            description: z.ZodOptional<z.ZodString>;
            canonicalPath: z.ZodOptional<z.ZodString>;
            noindex: z.ZodDefault<z.ZodBoolean>;
            imageMediaKey: z.ZodOptional<z.ZodString>;
        }, z.core.$strict>>;
        terms: z.ZodDefault<z.ZodObject<{
            categories: z.ZodDefault<z.ZodArray<z.ZodUUID>>;
            tags: z.ZodDefault<z.ZodArray<z.ZodUUID>>;
        }, z.core.$strict>>;
        credits: z.ZodOptional<z.ZodArray<z.ZodObject<{
            contributorId: z.ZodUUID;
            role: z.ZodString;
        }, z.core.$strict>>>;
        postId: z.ZodUUID;
        language: z.ZodString;
        expectedRevisionId: z.ZodNullable<z.ZodUUID>;
    }, z.core.$strict>;
    revisionRef: z.ZodObject<{
        postId: z.ZodUUID;
        language: z.ZodString;
        revisionId: z.ZodUUID;
    }, z.core.$strict>;
    unpublish: z.ZodObject<{
        postId: z.ZodUUID;
        language: z.ZodString;
        expectedPublishedRevisionId: z.ZodUUID;
    }, z.core.$strict>;
    schedule: z.ZodObject<{
        postId: z.ZodUUID;
        language: z.ZodString;
        revisionId: z.ZodUUID;
        expectedPublishedRevisionId: z.ZodNullable<z.ZodUUID>;
        publishAt: z.ZodISODateTime;
    }, z.core.$strict>;
    cancel: z.ZodObject<{
        scheduleId: z.ZodUUID;
    }, z.core.$strict>;
    due: z.ZodObject<{
        limit: z.ZodNumber;
    }, z.core.$strict>;
    dueDetailed: z.ZodObject<{
        limit: z.ZodNumber;
        rotation: z.ZodObject<{
            cursor: z.ZodNullable<z.ZodString>;
        }, z.core.$strict>;
    }, z.core.$strict>;
    skill: z.ZodObject<{
        key: z.ZodString;
        name: z.ZodString;
    }, z.core.$strict>;
    skillVersion: z.ZodObject<{
        skillId: z.ZodUUID;
        expectedLatestNumber: z.ZodNumber;
        instructions: z.ZodString;
        requiredTools: z.ZodDefault<z.ZodArray<z.ZodString>>;
    }, z.core.$strict>;
    agent: z.ZodObject<{
        key: z.ZodString;
        name: z.ZodString;
        description: z.ZodOptional<z.ZodString>;
    }, z.core.$strict>;
    agentVersion: z.ZodObject<{
        agentId: z.ZodUUID;
        expectedLatestNumber: z.ZodNumber;
        instructions: z.ZodString;
        skillVersionIds: z.ZodDefault<z.ZodArray<z.ZodUUID>>;
        model: z.ZodObject<{
            capability: z.ZodString;
        }, z.core.$strict>;
        tools: z.ZodDefault<z.ZodArray<z.ZodString>>;
        autonomy: z.ZodEnum<{
            supervised: "supervised";
            propose: "propose";
        }>;
        outputs: z.ZodDefault<z.ZodArray<z.ZodEnum<{
            translation: "translation";
            revision: "revision";
        }>>>;
        limits: z.ZodOptional<z.ZodObject<{
            maxSteps: z.ZodOptional<z.ZodNumber>;
            maxOutputTokens: z.ZodOptional<z.ZodNumber>;
            maxCostMicros: z.ZodOptional<z.ZodNumber>;
            maxToolCalls: z.ZodOptional<z.ZodNumber>;
            maxAttempts: z.ZodOptional<z.ZodNumber>;
            timeoutMs: z.ZodOptional<z.ZodNumber>;
            maxRunAgeMs: z.ZodOptional<z.ZodNumber>;
            approvalMs: z.ZodOptional<z.ZodNumber>;
            allowedSeconds: z.ZodOptional<z.ZodNumber>;
            leaseMs: z.ZodOptional<z.ZodNumber>;
        }, z.core.$strict>>;
    }, z.core.$strict>;
    activateAgentVersion: z.ZodObject<{
        agentId: z.ZodUUID;
        agentVersionId: z.ZodUUID;
        expectedCurrentVersionId: z.ZodNullable<z.ZodUUID>;
    }, z.core.$strict>;
    archiveAgent: z.ZodObject<{
        agentId: z.ZodUUID;
        expectedCurrentVersionId: z.ZodNullable<z.ZodUUID>;
    }, z.core.$strict>;
    agentRef: z.ZodObject<{
        agentId: z.ZodUUID;
    }, z.core.$strict>;
    budgetSet: z.ZodObject<{
        agentId: z.ZodOptional<z.ZodNullable<z.ZodUUID>>;
        limitMicros: z.ZodNullable<z.ZodNumber>;
        expectedLimitMicros: z.ZodNullable<z.ZodNumber>;
    }, z.core.$strict>;
    budgetGet: z.ZodObject<{
        agentId: z.ZodOptional<z.ZodNullable<z.ZodUUID>>;
        period: z.ZodOptional<z.ZodString>;
    }, z.core.$strict>;
    runTask: z.ZodDiscriminatedUnion<[z.ZodObject<{
        baseRevisionId: z.ZodNullable<z.ZodUUID>;
        input: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodType<JsonValue, unknown, z.core.$ZodTypeInternals<JsonValue, unknown>>>>;
        kind: z.ZodLiteral<"revision">;
        postId: z.ZodUUID;
        targetLanguage: z.ZodString;
        readLanguages: z.ZodOptional<z.ZodArray<z.ZodString>>;
    }, z.core.$strict>, z.ZodObject<{
        sourceRevisionId: z.ZodUUID;
        targetBaseRevisionId: z.ZodNullable<z.ZodUUID>;
        input: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodType<JsonValue, unknown, z.core.$ZodTypeInternals<JsonValue, unknown>>>>;
        kind: z.ZodLiteral<"translation">;
        postId: z.ZodUUID;
        sourceLanguage: z.ZodString;
        targetLanguage: z.ZodString;
    }, z.core.$strict>], "kind">;
    runLimits: z.ZodObject<{
        maxSteps: z.ZodOptional<z.ZodNumber>;
        maxOutputTokens: z.ZodOptional<z.ZodNumber>;
        maxCostMicros: z.ZodOptional<z.ZodNumber>;
        maxToolCalls: z.ZodOptional<z.ZodNumber>;
        maxAttempts: z.ZodOptional<z.ZodNumber>;
        timeoutMs: z.ZodOptional<z.ZodNumber>;
        maxRunAgeMs: z.ZodOptional<z.ZodNumber>;
        approvalMs: z.ZodOptional<z.ZodNumber>;
        allowedSeconds: z.ZodOptional<z.ZodNumber>;
        leaseMs: z.ZodOptional<z.ZodNumber>;
    }, z.core.$strict>;
    startRun: z.ZodObject<{
        agentId: z.ZodUUID;
        agentVersionId: z.ZodOptional<z.ZodUUID>;
        intentId: z.ZodString;
        task: z.ZodUnknown;
        limits: z.ZodOptional<z.ZodUnknown>;
    }, z.core.$strict>;
    /** `startRun` with its nested contracts, for published tool schemas; the service parses them with their own paths. */
    startRunTool: z.ZodObject<{
        agentId: z.ZodUUID;
        agentVersionId: z.ZodOptional<z.ZodUUID>;
        intentId: z.ZodString;
        task: z.ZodDiscriminatedUnion<[z.ZodObject<{
            baseRevisionId: z.ZodNullable<z.ZodUUID>;
            input: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodType<JsonValue, unknown, z.core.$ZodTypeInternals<JsonValue, unknown>>>>;
            kind: z.ZodLiteral<"revision">;
            postId: z.ZodUUID;
            targetLanguage: z.ZodString;
            readLanguages: z.ZodOptional<z.ZodArray<z.ZodString>>;
        }, z.core.$strict>, z.ZodObject<{
            sourceRevisionId: z.ZodUUID;
            targetBaseRevisionId: z.ZodNullable<z.ZodUUID>;
            input: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodType<JsonValue, unknown, z.core.$ZodTypeInternals<JsonValue, unknown>>>>;
            kind: z.ZodLiteral<"translation">;
            postId: z.ZodUUID;
            sourceLanguage: z.ZodString;
            targetLanguage: z.ZodString;
        }, z.core.$strict>], "kind">;
        limits: z.ZodOptional<z.ZodObject<{
            maxSteps: z.ZodOptional<z.ZodNumber>;
            maxOutputTokens: z.ZodOptional<z.ZodNumber>;
            maxCostMicros: z.ZodOptional<z.ZodNumber>;
            maxToolCalls: z.ZodOptional<z.ZodNumber>;
            maxAttempts: z.ZodOptional<z.ZodNumber>;
            timeoutMs: z.ZodOptional<z.ZodNumber>;
            maxRunAgeMs: z.ZodOptional<z.ZodNumber>;
            approvalMs: z.ZodOptional<z.ZodNumber>;
            allowedSeconds: z.ZodOptional<z.ZodNumber>;
            leaseMs: z.ZodOptional<z.ZodNumber>;
        }, z.core.$strict>>;
    }, z.core.$strict>;
    claimRun: z.ZodObject<{
        runId: z.ZodUUID;
        leaseMs: z.ZodOptional<z.ZodNumber>;
    }, z.core.$strict>;
    renewLease: z.ZodObject<{
        runId: z.ZodUUID;
        leaseToken: z.ZodString;
    }, z.core.$strict>;
    reserveStep: z.ZodObject<{
        stepIndex: z.ZodNumber;
        estimatedInputTokens: z.ZodNumber;
        runId: z.ZodUUID;
        leaseToken: z.ZodString;
    }, z.core.$strict>;
    settleStep: z.ZodObject<{
        stepIndex: z.ZodNumber;
        usage: z.ZodNullable<z.ZodObject<{
            inputTokens: z.ZodNumber;
            outputTokens: z.ZodNumber;
        }, z.core.$strict>>;
        durationMs: z.ZodNumber;
        finishReason: z.ZodEnum<{
            error: "error";
            length: "length";
            other: "other";
            stop: "stop";
            "content-filter": "content-filter";
            "tool-calls": "tool-calls";
        }>;
        runId: z.ZodUUID;
        leaseToken: z.ZodString;
    }, z.core.$strict>;
    callRunTool: z.ZodObject<{
        stepIndex: z.ZodNumber;
        toolCallId: z.ZodString;
        tool: z.ZodString;
        args: z.ZodOptional<z.ZodUnknown>;
        inputError: z.ZodOptional<z.ZodUnknown>;
        runId: z.ZodUUID;
        leaseToken: z.ZodString;
    }, z.core.$strict>;
    recordToolResult: z.ZodObject<{
        toolCallId: z.ZodString;
        status: z.ZodEnum<{
            ok: "ok";
            error: "error";
            timeout: "timeout";
        }>;
        bytes: z.ZodNumber;
        runId: z.ZodUUID;
        leaseToken: z.ZodString;
    }, z.core.$strict>;
    finishRun: z.ZodObject<{
        outcome: z.ZodEnum<{
            failed: "failed";
            succeeded: "succeeded";
        }>;
        code: z.ZodOptional<z.ZodEnum<{
            tool_changed: "tool_changed";
            invalid_input: "invalid_input";
            model_error: "model_error";
            tool_error: "tool_error";
            invalid_output: "invalid_output";
            worker_error: "worker_error";
        }>>;
        runId: z.ZodUUID;
        leaseToken: z.ZodString;
    }, z.core.$strict>;
    registerMemoryWrite: z.ZodObject<{
        attempt: z.ZodNumber;
        runId: z.ZodUUID;
        leaseToken: z.ZodString;
    }, z.core.$strict>;
    readTaskVariantArgs: z.ZodObject<{
        language: z.ZodString;
    }, z.core.$strict>;
    proposeRevisionArgs: z.ZodObject<{
        content: z.ZodObject<{
            title: z.ZodString;
            slug: z.ZodString;
            excerpt: z.ZodString;
            metadata: z.ZodRecord<z.ZodString, z.ZodType<JsonValue, unknown, z.core.$ZodTypeInternals<JsonValue, unknown>>>;
            document: z.ZodType<JsonValue, unknown, z.core.$ZodTypeInternals<JsonValue, unknown>>;
            seo: z.ZodDefault<z.ZodObject<{
                title: z.ZodOptional<z.ZodString>;
                description: z.ZodOptional<z.ZodString>;
                canonicalPath: z.ZodOptional<z.ZodString>;
                noindex: z.ZodDefault<z.ZodBoolean>;
                imageMediaKey: z.ZodOptional<z.ZodString>;
            }, z.core.$strict>>;
            terms: z.ZodDefault<z.ZodObject<{
                categories: z.ZodDefault<z.ZodArray<z.ZodUUID>>;
                tags: z.ZodDefault<z.ZodArray<z.ZodUUID>>;
            }, z.core.$strict>>;
            credits: z.ZodOptional<z.ZodArray<z.ZodObject<{
                contributorId: z.ZodUUID;
                role: z.ZodString;
            }, z.core.$strict>>>;
        }, z.core.$strict>;
    }, z.core.$strict>;
    proposeTranslationArgs: z.ZodObject<{
        result: z.ZodObject<{
            title: z.ZodString;
            slug: z.ZodString;
            excerpt: z.ZodString;
            metadata: z.ZodRecord<z.ZodString, z.ZodType<JsonValue, unknown, z.core.$ZodTypeInternals<JsonValue, unknown>>>;
            document: z.ZodType<JsonValue, unknown, z.core.$ZodTypeInternals<JsonValue, unknown>>;
            seo: z.ZodDefault<z.ZodObject<{
                title: z.ZodOptional<z.ZodString>;
                description: z.ZodOptional<z.ZodString>;
                canonicalPath: z.ZodOptional<z.ZodString>;
                noindex: z.ZodDefault<z.ZodBoolean>;
                imageMediaKey: z.ZodOptional<z.ZodString>;
            }, z.core.$strict>>;
            terms: z.ZodDefault<z.ZodObject<{
                categories: z.ZodDefault<z.ZodArray<z.ZodUUID>>;
                tags: z.ZodDefault<z.ZodArray<z.ZodUUID>>;
            }, z.core.$strict>>;
            credits: z.ZodOptional<z.ZodArray<z.ZodObject<{
                contributorId: z.ZodUUID;
                role: z.ZodString;
            }, z.core.$strict>>>;
        }, z.core.$strict>;
    }, z.core.$strict>;
    /** What a model is offered while no credit would be accepted; the arguments are still checked by the ones above. */
    proposeRevisionOffer: z.ZodObject<{
        content: z.ZodObject<{
            title: z.ZodString;
            slug: z.ZodString;
            document: z.ZodType<JsonValue, unknown, z.core.$ZodTypeInternals<JsonValue, unknown>>;
            excerpt: z.ZodString;
            metadata: z.ZodRecord<z.ZodString, z.ZodType<JsonValue, unknown, z.core.$ZodTypeInternals<JsonValue, unknown>>>;
            seo: z.ZodDefault<z.ZodObject<{
                title: z.ZodOptional<z.ZodString>;
                description: z.ZodOptional<z.ZodString>;
                canonicalPath: z.ZodOptional<z.ZodString>;
                noindex: z.ZodDefault<z.ZodBoolean>;
                imageMediaKey: z.ZodOptional<z.ZodString>;
            }, z.core.$strict>>;
            terms: z.ZodDefault<z.ZodObject<{
                categories: z.ZodDefault<z.ZodArray<z.ZodUUID>>;
                tags: z.ZodDefault<z.ZodArray<z.ZodUUID>>;
            }, z.core.$strict>>;
        }, z.core.$strict>;
    }, z.core.$strict>;
    proposeTranslationOffer: z.ZodObject<{
        result: z.ZodObject<{
            title: z.ZodString;
            slug: z.ZodString;
            document: z.ZodType<JsonValue, unknown, z.core.$ZodTypeInternals<JsonValue, unknown>>;
            excerpt: z.ZodString;
            metadata: z.ZodRecord<z.ZodString, z.ZodType<JsonValue, unknown, z.core.$ZodTypeInternals<JsonValue, unknown>>>;
            seo: z.ZodDefault<z.ZodObject<{
                title: z.ZodOptional<z.ZodString>;
                description: z.ZodOptional<z.ZodString>;
                canonicalPath: z.ZodOptional<z.ZodString>;
                noindex: z.ZodDefault<z.ZodBoolean>;
                imageMediaKey: z.ZodOptional<z.ZodString>;
            }, z.core.$strict>>;
            terms: z.ZodDefault<z.ZodObject<{
                categories: z.ZodDefault<z.ZodArray<z.ZodUUID>>;
                tags: z.ZodDefault<z.ZodArray<z.ZodUUID>>;
            }, z.core.$strict>>;
        }, z.core.$strict>;
    }, z.core.$strict>;
    runList: z.ZodObject<{
        cursor: z.ZodOptional<z.ZodNullable<z.ZodString>>;
        limit: z.ZodDefault<z.ZodNumber>;
        agentId: z.ZodOptional<z.ZodNullable<z.ZodUUID>>;
        agentVersionId: z.ZodOptional<z.ZodNullable<z.ZodUUID>>;
        language: z.ZodOptional<z.ZodString>;
        state: z.ZodOptional<z.ZodEnum<{
            cancelled: "cancelled";
            failed: "failed";
            queued: "queued";
            running: "running";
            awaiting_approval: "awaiting_approval";
            succeeded: "succeeded";
        }>>;
        endReason: z.ZodOptional<z.ZodString>;
    }, z.core.$strict>;
    runRef: z.ZodObject<{
        runId: z.ZodUUID;
    }, z.core.$strict>;
    approvalDecision: z.ZodObject<{
        approvalId: z.ZodUUID;
        decision: z.ZodEnum<{
            approved: "approved";
            denied: "denied";
        }>;
    }, z.core.$strict>;
    retentionBatch: z.ZodObject<{
        organizationId: z.ZodString;
        limit: z.ZodDefault<z.ZodNumber>;
        cursor: z.ZodOptional<z.ZodNullable<z.ZodString>>;
    }, z.core.$strict>;
    recoverRetention: z.ZodObject<{
        organizationId: z.ZodString;
        runId: z.ZodUUID;
    }, z.core.$strict>;
    createAgentSchedule: z.ZodObject<{
        agentId: z.ZodUUID;
        agentVersionId: z.ZodUUID;
        task: z.ZodDiscriminatedUnion<[z.ZodObject<{
            input: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodType<JsonValue, unknown, z.core.$ZodTypeInternals<JsonValue, unknown>>>>;
            kind: z.ZodLiteral<"revision">;
            postId: z.ZodUUID;
            targetLanguage: z.ZodString;
            readLanguages: z.ZodOptional<z.ZodArray<z.ZodString>>;
        }, z.core.$strict>, z.ZodObject<{
            input: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodType<JsonValue, unknown, z.core.$ZodTypeInternals<JsonValue, unknown>>>>;
            kind: z.ZodLiteral<"translation">;
            postId: z.ZodUUID;
            sourceLanguage: z.ZodString;
            targetLanguage: z.ZodString;
        }, z.core.$strict>], "kind">;
        intervalMinutes: z.ZodNumber;
        startAt: z.ZodISODateTime;
        limits: z.ZodOptional<z.ZodObject<{
            maxSteps: z.ZodOptional<z.ZodNumber>;
            maxOutputTokens: z.ZodOptional<z.ZodNumber>;
            maxCostMicros: z.ZodOptional<z.ZodNumber>;
            maxToolCalls: z.ZodOptional<z.ZodNumber>;
            maxAttempts: z.ZodOptional<z.ZodNumber>;
            timeoutMs: z.ZodOptional<z.ZodNumber>;
            maxRunAgeMs: z.ZodOptional<z.ZodNumber>;
            approvalMs: z.ZodOptional<z.ZodNumber>;
            allowedSeconds: z.ZodOptional<z.ZodNumber>;
            leaseMs: z.ZodOptional<z.ZodNumber>;
        }, z.core.$strict>>;
    }, z.core.$strict>;
    agentScheduleRef: z.ZodObject<{
        scheduleId: z.ZodUUID;
    }, z.core.$strict>;
    agentScheduleList: z.ZodObject<{
        cursor: z.ZodOptional<z.ZodNullable<z.ZodString>>;
        limit: z.ZodDefault<z.ZodNumber>;
    }, z.core.$strict>;
    /** Batches of the host jobs that rotate over every organization. */
    hostBatch: z.ZodObject<{
        limit: z.ZodDefault<z.ZodNumber>;
        cursor: z.ZodOptional<z.ZodNullable<z.ZodString>>;
    }, z.core.$strict>;
    agentVersionRef: z.ZodObject<{
        agentVersionId: z.ZodUUID;
    }, z.core.$strict>;
    skillVersionRef: z.ZodObject<{
        skillVersionId: z.ZodUUID;
    }, z.core.$strict>;
    agentList: z.ZodObject<{
        cursor: z.ZodOptional<z.ZodNullable<z.ZodString>>;
        limit: z.ZodDefault<z.ZodNumber>;
    }, z.core.$strict>;
    skillList: z.ZodObject<{
        cursor: z.ZodOptional<z.ZodNullable<z.ZodString>>;
        limit: z.ZodDefault<z.ZodNumber>;
    }, z.core.$strict>;
    publish: z.ZodObject<{
        postId: z.ZodUUID;
        language: z.ZodString;
        revisionId: z.ZodUUID;
        expectedPublishedRevisionId: z.ZodNullable<z.ZodUUID>;
    }, z.core.$strict>;
    translation: z.ZodObject<{
        postId: z.ZodUUID;
        sourceLanguage: z.ZodString;
        sourceRevisionId: z.ZodUUID;
        targetLanguage: z.ZodString;
        targetBaseRevisionId: z.ZodNullable<z.ZodUUID>;
        agent: z.ZodObject<{
            version: z.ZodString;
            instructions: z.ZodString;
            skills: z.ZodArray<z.ZodString>;
            model: z.ZodString;
        }, z.core.$strict>;
        options: z.ZodDefault<z.ZodRecord<z.ZodString, z.ZodType<JsonValue, unknown, z.core.$ZodTypeInternals<JsonValue, unknown>>>>;
        limits: z.ZodDefault<z.ZodObject<{
            maxOutputTokens: z.ZodDefault<z.ZodNumber>;
            maxCostMicros: z.ZodDefault<z.ZodNumber>;
            timeoutMs: z.ZodDefault<z.ZodNumber>;
        }, z.core.$strict>>;
    }, z.core.$strict>;
    regeneration: z.ZodObject<{
        previousOperationId: z.ZodUUID;
        intentId: z.ZodString;
        sourceRevisionId: z.ZodUUID;
        targetBaseRevisionId: z.ZodNullable<z.ZodUUID>;
    }, z.core.$strict>;
    completion: z.ZodObject<{
        operationId: z.ZodUUID;
        result: z.ZodObject<{
            title: z.ZodString;
            slug: z.ZodString;
            excerpt: z.ZodString;
            metadata: z.ZodRecord<z.ZodString, z.ZodType<JsonValue, unknown, z.core.$ZodTypeInternals<JsonValue, unknown>>>;
            document: z.ZodType<JsonValue, unknown, z.core.$ZodTypeInternals<JsonValue, unknown>>;
            seo: z.ZodDefault<z.ZodObject<{
                title: z.ZodOptional<z.ZodString>;
                description: z.ZodOptional<z.ZodString>;
                canonicalPath: z.ZodOptional<z.ZodString>;
                noindex: z.ZodDefault<z.ZodBoolean>;
                imageMediaKey: z.ZodOptional<z.ZodString>;
            }, z.core.$strict>>;
            terms: z.ZodDefault<z.ZodObject<{
                categories: z.ZodDefault<z.ZodArray<z.ZodUUID>>;
                tags: z.ZodDefault<z.ZodArray<z.ZodUUID>>;
            }, z.core.$strict>>;
            credits: z.ZodOptional<z.ZodArray<z.ZodObject<{
                contributorId: z.ZodUUID;
                role: z.ZodString;
            }, z.core.$strict>>>;
        }, z.core.$strict>;
        usage: z.ZodObject<{
            inputTokens: z.ZodNumber;
            outputTokens: z.ZodNumber;
            costMicros: z.ZodNumber;
            durationMs: z.ZodNumber;
        }, z.core.$strict>;
    }, z.core.$strict>;
    proposalRef: z.ZodObject<{
        proposalId: z.ZodUUID;
    }, z.core.$strict>;
    operationRef: z.ZodObject<{
        operationId: z.ZodUUID;
    }, z.core.$strict>;
    variantRef: z.ZodObject<{
        postId: z.ZodUUID;
        language: z.ZodString;
    }, z.core.$strict>;
    postRef: z.ZodObject<{
        postId: z.ZodUUID;
    }, z.core.$strict>;
    createTerm: z.ZodObject<{
        kind: z.ZodEnum<{
            category: "category";
            tag: "tag";
        }>;
        parentId: z.ZodOptional<z.ZodNullable<z.ZodUUID>>;
        language: z.ZodString;
        name: z.ZodString;
        slug: z.ZodString;
        description: z.ZodDefault<z.ZodString>;
    }, z.core.$strict>;
    localizeTerm: z.ZodObject<{
        termId: z.ZodUUID;
        language: z.ZodString;
        name: z.ZodString;
        slug: z.ZodString;
        description: z.ZodDefault<z.ZodString>;
    }, z.core.$strict>;
    termRef: z.ZodObject<{
        termId: z.ZodUUID;
    }, z.core.$strict>;
    moveTerm: z.ZodObject<{
        termId: z.ZodUUID;
        parentId: z.ZodNullable<z.ZodUUID>;
    }, z.core.$strict>;
    listTerms: z.ZodObject<{
        language: z.ZodString;
        kind: z.ZodOptional<z.ZodEnum<{
            category: "category";
            tag: "tag";
        }>>;
        scope: z.ZodDefault<z.ZodEnum<{
            editorial: "editorial";
            public: "public";
        }>>;
    }, z.core.$strict>;
    compare: z.ZodObject<{
        postId: z.ZodUUID;
        language: z.ZodString;
        fromRevisionId: z.ZodUUID;
        toRevisionId: z.ZodUUID;
    }, z.core.$strict>;
    acknowledge: z.ZodObject<{
        postId: z.ZodUUID;
        language: z.ZodString;
        expectedRevisionId: z.ZodUUID;
        sourceRevisionId: z.ZodUUID;
    }, z.core.$strict>;
    restore: z.ZodObject<{
        postId: z.ZodUUID;
        language: z.ZodString;
        revisionId: z.ZodUUID;
        expectedRevisionId: z.ZodUUID;
    }, z.core.$strict>;
    published: z.ZodUnion<readonly [z.ZodObject<{
        postId: z.ZodUUID;
        language: z.ZodString;
    }, z.core.$strict>, z.ZodObject<{
        slug: z.ZodString;
        language: z.ZodString;
    }, z.core.$strict>]>;
    context: z.ZodObject<{
        organizationId: z.ZodString;
        actor: z.ZodObject<{
            id: z.ZodString;
            kind: z.ZodEnum<{
                human: "human";
                agent: "agent";
            }>;
        }, z.core.$strict>;
        delegationId: z.ZodOptional<z.ZodString>;
    }, z.core.$strict>;
    createContributor: z.ZodObject<{
        name: z.ZodString;
        slug: z.ZodString;
        actorId: z.ZodOptional<z.ZodString>;
        avatarMediaKey: z.ZodOptional<z.ZodType<string, unknown, z.core.$ZodTypeInternals<string, unknown>>>;
        language: z.ZodOptional<z.ZodType<string, unknown, z.core.$ZodTypeInternals<string, unknown>>>;
        bio: z.ZodOptional<z.ZodString>;
    }, z.core.$strict>;
    updateContributor: z.ZodObject<{
        contributorId: z.ZodUUID;
        expectedVersion: z.ZodNumber;
        name: z.ZodOptional<z.ZodString>;
        slug: z.ZodOptional<z.ZodString>;
        actorId: z.ZodOptional<z.ZodNullable<z.ZodString>>;
        avatarMediaKey: z.ZodOptional<z.ZodNullable<z.ZodType<string, unknown, z.core.$ZodTypeInternals<string, unknown>>>>;
    }, z.core.$strict>;
    localizeContributor: z.ZodObject<{
        contributorId: z.ZodUUID;
        language: z.ZodType<string, unknown, z.core.$ZodTypeInternals<string, unknown>>;
        bio: z.ZodUnion<readonly [z.ZodString, z.ZodString]>;
    }, z.core.$strict>;
    contributorRef: z.ZodObject<{
        contributorId: z.ZodUUID;
    }, z.core.$strict>;
    eraseContributor: z.ZodObject<{
        contributorId: z.ZodUUID;
        confirm: z.ZodLiteral<true>;
    }, z.core.$strict>;
    listContributors: z.ZodObject<{
        cursor: z.ZodOptional<z.ZodNullable<z.ZodString>>;
        limit: z.ZodDefault<z.ZodNumber>;
        language: z.ZodType<string, unknown, z.core.$ZodTypeInternals<string, unknown>>;
        scope: z.ZodDefault<z.ZodEnum<{
            editorial: "editorial";
            public: "public";
        }>>;
    }, z.core.$strict>;
    getContributor: z.ZodUnion<readonly [z.ZodObject<{
        contributorId: z.ZodUUID;
        language: z.ZodType<string, unknown, z.core.$ZodTypeInternals<string, unknown>>;
    }, z.core.$strict>, z.ZodObject<{
        slug: z.ZodString;
        language: z.ZodType<string, unknown, z.core.$ZodTypeInternals<string, unknown>>;
    }, z.core.$strict>]>;
    isMediaReferenced: z.ZodObject<{
        organizationId: z.ZodString;
        key: z.ZodType<string, unknown, z.core.$ZodTypeInternals<string, unknown>>;
    }, z.core.$strict>;
    setCommentThread: z.ZodObject<{
        postId: z.ZodUUID;
        language: z.ZodType<string, unknown, z.core.$ZodTypeInternals<string, unknown>>;
        status: z.ZodEnum<{
            open: "open";
            closed: "closed";
        }>;
        expectedStatus: z.ZodEnum<{
            open: "open";
            closed: "closed";
        }>;
    }, z.core.$strict>;
    createComment: z.ZodObject<{
        postId: z.ZodUUID;
        language: z.ZodType<string, unknown, z.core.$ZodTypeInternals<string, unknown>>;
        requestId: z.ZodString;
        parentId: z.ZodOptional<z.ZodNullable<z.ZodUUID>>;
        body: z.ZodString;
        displayName: z.ZodString;
    }, z.core.$strict>;
    withdrawComment: z.ZodObject<{
        confirm: z.ZodLiteral<true>;
        commentId: z.ZodUUID;
    }, z.core.$strict>;
    listComments: z.ZodObject<{
        cursor: z.ZodOptional<z.ZodNullable<z.ZodString>>;
        limit: z.ZodDefault<z.ZodNumber>;
        postId: z.ZodUUID;
        language: z.ZodType<string, unknown, z.core.$ZodTypeInternals<string, unknown>>;
    }, z.core.$strict>;
    listMyComments: z.ZodObject<{
        cursor: z.ZodOptional<z.ZodNullable<z.ZodString>>;
        limit: z.ZodDefault<z.ZodNumber>;
        postId: z.ZodOptional<z.ZodUUID>;
        language: z.ZodOptional<z.ZodType<string, unknown, z.core.$ZodTypeInternals<string, unknown>>>;
    }, z.core.$strict>;
    reportComment: z.ZodObject<{
        reason: z.ZodEnum<{
            spam: "spam";
            abuse: "abuse";
            off_topic: "off_topic";
            personal_data: "personal_data";
            legal: "legal";
            other: "other";
        }>;
        commentId: z.ZodUUID;
    }, z.core.$strict>;
    moderateComment: z.ZodObject<{
        expectedState: z.ZodEnum<{
            approved: "approved";
            pending: "pending";
            rejected: "rejected";
        }>;
        decision: z.ZodEnum<{
            approve: "approve";
            reject: "reject";
        }>;
        reason: z.ZodOptional<z.ZodEnum<{
            spam: "spam";
            abuse: "abuse";
            off_topic: "off_topic";
            personal_data: "personal_data";
            legal: "legal";
            other: "other";
        }>>;
        note: z.ZodOptional<z.ZodString>;
        commentId: z.ZodUUID;
    }, z.core.$strict>;
    redactComment: z.ZodObject<{
        reason: z.ZodEnum<{
            spam: "spam";
            abuse: "abuse";
            off_topic: "off_topic";
            personal_data: "personal_data";
            legal: "legal";
            other: "other";
        }>;
        confirm: z.ZodLiteral<true>;
        commentId: z.ZodUUID;
    }, z.core.$strict>;
    listModerationQueue: z.ZodObject<{
        cursor: z.ZodOptional<z.ZodNullable<z.ZodString>>;
        limit: z.ZodDefault<z.ZodNumber>;
        language: z.ZodType<string, unknown, z.core.$ZodTypeInternals<string, unknown>>;
        postId: z.ZodOptional<z.ZodUUID>;
        state: z.ZodDefault<z.ZodEnum<{
            approved: "approved";
            pending: "pending";
            rejected: "rejected";
        }>>;
        reported: z.ZodOptional<z.ZodBoolean>;
    }, z.core.$strict>;
    commentRef: z.ZodObject<{
        commentId: z.ZodUUID;
    }, z.core.$strict>;
    eraseCommenter: z.ZodObject<{
        organizationId: z.ZodString;
        actorId: z.ZodString;
        limit: z.ZodOptional<z.ZodNumber>;
    }, z.core.$strict>;
};
/** JSON Schema of an input, always an object at the top level. */
export declare const inputJsonSchema: (schema: z.ZodType) => {
    type: "object";
    "~standard": z.core.ZodStandardSchemaWithJSON<z.ZodType<unknown, unknown, z.core.$ZodTypeInternals<unknown, unknown>>>;
    $schema?: "https://json-schema.org/draft/2020-12/schema" | "http://json-schema.org/draft-07/schema#" | "http://json-schema.org/draft-04/schema#";
    $id?: string;
    $anchor?: string;
    $ref?: string;
    $dynamicRef?: string;
    $dynamicAnchor?: string;
    $vocabulary?: Record<string, boolean>;
    $comment?: string;
    $defs?: Record<string, z.core.JSONSchema.JSONSchema>;
    additionalItems?: z.core.JSONSchema._JSONSchema;
    unevaluatedItems?: z.core.JSONSchema._JSONSchema;
    prefixItems?: z.core.JSONSchema._JSONSchema[];
    items?: z.core.JSONSchema._JSONSchema | z.core.JSONSchema._JSONSchema[];
    contains?: z.core.JSONSchema._JSONSchema;
    additionalProperties?: z.core.JSONSchema._JSONSchema;
    unevaluatedProperties?: z.core.JSONSchema._JSONSchema;
    properties?: Record<string, z.core.JSONSchema._JSONSchema>;
    patternProperties?: Record<string, z.core.JSONSchema._JSONSchema>;
    dependentSchemas?: Record<string, z.core.JSONSchema._JSONSchema>;
    propertyNames?: z.core.JSONSchema._JSONSchema;
    if?: z.core.JSONSchema._JSONSchema;
    then?: z.core.JSONSchema._JSONSchema;
    else?: z.core.JSONSchema._JSONSchema;
    allOf?: z.core.JSONSchema.JSONSchema[];
    anyOf?: z.core.JSONSchema.JSONSchema[];
    oneOf?: z.core.JSONSchema.JSONSchema[];
    not?: z.core.JSONSchema._JSONSchema;
    multipleOf?: number;
    maximum?: number;
    exclusiveMaximum?: number | boolean;
    minimum?: number;
    exclusiveMinimum?: number | boolean;
    maxLength?: number;
    minLength?: number;
    pattern?: string;
    maxItems?: number;
    minItems?: number;
    uniqueItems?: boolean;
    maxContains?: number;
    minContains?: number;
    maxProperties?: number;
    minProperties?: number;
    required?: string[];
    dependentRequired?: Record<string, string[]>;
    enum?: Array<string | number | boolean | null>;
    const?: string | number | boolean | null;
    id?: string;
    title?: string;
    description?: string;
    default?: unknown;
    deprecated?: boolean;
    readOnly?: boolean;
    writeOnly?: boolean;
    nullable?: boolean;
    examples?: unknown[];
    format?: string;
    contentMediaType?: string;
    contentEncoding?: string;
    contentSchema?: z.core.JSONSchema.JSONSchema;
    _prefault?: unknown;
};
export declare function zodIssues(error: z.ZodError): Issue[];
export declare function validateDocument(schema: BlockSchema, content: Content): Promise<Issue[]>;
/** An instant in microseconds that exists in the calendar, as cursors carry it. PostgreSQL would throw on any other. */
export declare function isRealUtcInstant(value: string): value is DueUtcInstant;
/** Stable JSON: object keys sorted recursively, arrays kept in order. */
export declare function canonical(value: unknown): string;
export declare const digest: (value: unknown) => string;
