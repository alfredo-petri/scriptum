import { z } from "zod";
import type { BlockSchema, Content, ExecutionLimits, Issue, JsonValue, Limits } from "./types.ts";
export declare const defaultLimits: Limits;
export declare const defaultExecutionLimits: ExecutionLimits;
export declare const id: z.ZodUUID;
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
};
export declare function zodIssues(error: z.ZodError): Issue[];
export declare function validateDocument(schema: BlockSchema, content: Content): Promise<Issue[]>;
/** Stable JSON: object keys sorted recursively, arrays kept in order. */
export declare function canonical(value: unknown): string;
export declare const digest: (value: unknown) => string;
