import type { DocumentFormat } from "./store.ts";
import type { Context, PolicyAction, Principal, Result, TelemetryEvent, TranslationUsage } from "./types.ts";
/** Shared shapes between the service and the command groups that live in their own modules. */
export interface Check {
    principal: Principal;
    action: PolicyAction;
    language: string;
    postId?: string;
    agentId?: string;
    agentVersionId?: string;
    runId?: string;
}
export interface Meter {
    policyAttempts: number;
    usage?: TranslationUsage;
    /** Frozen model of the run, known only after the caller was authorized. */
    agent?: NonNullable<TelemetryEvent["agent"]>;
    /** Suppresses the event of a repeated invalid call, which must leave no new trace. */
    silent?: boolean;
}
export type CommandRunner = <T>(name: string, ctx: Context, work: (meter: Meter) => Promise<T>) => Promise<Result<T>>;
export interface CheckedContent {
    format: DocumentFormat;
    /** Media key → accepted MIME types of each use, including the SEO image. */
    media: Map<string, (readonly string[])[]>;
}
