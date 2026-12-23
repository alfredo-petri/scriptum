/** Numeric ceilings and shared constants of the Automation context (spec 004, R5/R11). */
export declare const MAX_TOKENS_PER_STEP = 1000000000;
export declare const MAX_PRICE_MICROS_PER_MILLION = 4000000000;
export declare const MAX_PERIOD_MICROS = 1000000000000000;
export declare const MIN_GRANTED_OUTPUT_TOKENS = 256;
export declare const AGENT_DEFAULTS: {
    readonly maxSteps: 20;
    readonly maxOutputTokens: 8000;
    readonly maxCostMicros: 1000000;
    readonly maxToolCalls: 50;
    readonly maxAttempts: 5;
    readonly timeoutMs: 600000;
    readonly maxRunAgeMs: 1209600000;
    readonly approvalMs: 604800000;
    readonly allowedSeconds: 60;
    readonly leaseMs: 60000;
    readonly retentionDays: 30;
    readonly maxTokensPerStep: 1000000;
    readonly maxPriceMicrosPerMillion: 1000000000;
};
export type EffectiveAgentLimits = {
    [K in keyof typeof AGENT_DEFAULTS]: number;
};
export declare const INHERIT_LIMIT_KEYS: readonly ["maxSteps", "maxOutputTokens", "maxCostMicros", "maxToolCalls", "maxAttempts", "timeoutMs", "maxRunAgeMs", "approvalMs", "allowedSeconds", "leaseMs"];
export declare const INSTANCE_ONLY_LIMIT_KEYS: readonly ["retentionDays", "pageSize", "maxTokensPerStep", "maxPriceMicrosPerMillion"];
export declare const END_REASONS: readonly ["completed", "worker_failed", "cancelled", "revoked", "agent_archived", "budget_exhausted", "step_limit", "tool_call_limit", "deadline", "max_age", "attempts_exhausted", "tool_changed"];
export type EndReason = (typeof END_REASONS)[number];
/** Calendar month in UTC (`YYYY-MM`) that owns a reservation and its settlement. */
export declare const periodOf: (date: Date) => string;
export declare const MAX_SAFE_BIGINT: bigint;
/** Exact integer micros cost with a single ceiling rounding for the whole step. */
export declare function stepCostMicros(tokens: {
    inputTokens: number;
    outputTokens: number;
}, pricing: {
    inputMicrosPerMillion: number;
    outputMicrosPerMillion: number;
}): bigint;
/** Safe number conversion: null outside the safe range (callers reject or expose null as their contract says). */
export declare function safeNumberOrNull(value: bigint | number | string | null | undefined): number | null;
export declare function toBigInt(value: number | string | bigint | null | undefined): bigint;
