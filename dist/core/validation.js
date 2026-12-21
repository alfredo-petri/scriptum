import { createHash } from "node:crypto";
import { z } from "zod";
export const defaultLimits = {
    title: 300,
    slug: 200,
    excerpt: 1_000,
    metadataBytes: 16 * 1024,
    documentBytes: 512 * 1024,
    optionsBytes: 4 * 1024,
};
export const defaultExecutionLimits = {
    maxOutputTokens: 8_000,
    maxCostMicros: 1_000_000,
    timeoutMs: 120_000,
};
export const id = z.uuid();
const reference = z.string().min(1).max(200);
const json = z.lazy(() => z.union([z.string(), z.number(), z.boolean(), z.null(), z.array(json), z.record(z.string(), json)]));
const jsonObject = z.record(z.string(), json);
export const bytes = (value) => Buffer.byteLength(JSON.stringify(value) ?? "", "utf8");
export function schemas(limits, languages) {
    const language = z.string().refine(value => languages.includes(value), "Language is not enabled");
    const content = z.object({
        title: z.string().trim().min(1).max(limits.title),
        slug: z.string().max(limits.slug).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Use lowercase letters, digits and hyphens"),
        excerpt: z.string().max(limits.excerpt),
        metadata: jsonObject.refine(value => bytes(value) <= limits.metadataBytes, "Metadata is too large"),
        document: json.refine(value => bytes(value) <= limits.documentBytes, "Document is too large"),
    }).strict();
    const positive = z.number().int().positive();
    const agent = z.object({
        version: reference,
        instructions: reference,
        skills: z.array(reference).max(32),
        model: reference,
    }).strict();
    return {
        language,
        content,
        createPost: content.extend({ language }).strict(),
        saveDraft: content.extend({ postId: id, language, expectedRevisionId: id.nullable() }).strict(),
        revisionRef: z.object({ postId: id, language, revisionId: id }).strict(),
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
                costMicros: z.number().int().nonnegative(),
                durationMs: z.number().int().nonnegative(),
            }).strict(),
        }).strict(),
        proposalRef: z.object({ proposalId: id }).strict(),
        operationRef: z.object({ operationId: id }).strict(),
        variantRef: z.object({ postId: id, language }).strict(),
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
