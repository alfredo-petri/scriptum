/** Numeric ceilings and shared constants of the Automation context (spec 004, R5/R11). */
export const MAX_TOKENS_PER_STEP = 1_000_000_000
export const MAX_PRICE_MICROS_PER_MILLION = 4_000_000_000
export const MAX_PERIOD_MICROS = 1_000_000_000_000_000
export const MIN_GRANTED_OUTPUT_TOKENS = 256

export const AGENT_DEFAULTS = {
  maxSteps: 20,
  maxOutputTokens: 8_000,
  maxCostMicros: 1_000_000,
  maxToolCalls: 50,
  maxAttempts: 5,
  timeoutMs: 600_000,
  maxRunAgeMs: 1_209_600_000,
  approvalMs: 604_800_000,
  allowedSeconds: 60,
  leaseMs: 60_000,
  retentionDays: 30,
  maxTokensPerStep: 1_000_000,
  maxPriceMicrosPerMillion: 1_000_000_000,
} as const

export type EffectiveAgentLimits = { [K in keyof typeof AGENT_DEFAULTS]: number }

export const INHERIT_LIMIT_KEYS = [
  "maxSteps", "maxOutputTokens", "maxCostMicros", "maxToolCalls", "maxAttempts",
  "timeoutMs", "maxRunAgeMs", "approvalMs", "allowedSeconds", "leaseMs",
] as const

export const INSTANCE_ONLY_LIMIT_KEYS = [
  "retentionDays", "pageSize", "maxTokensPerStep", "maxPriceMicrosPerMillion",
] as const

export const END_REASONS = [
  "completed", "worker_failed", "cancelled", "revoked", "agent_archived", "budget_exhausted",
  "step_limit", "tool_call_limit", "deadline", "max_age", "attempts_exhausted", "tool_changed",
] as const
export type EndReason = (typeof END_REASONS)[number]

/** Calendar month in UTC (`YYYY-MM`) that owns a reservation and its settlement. */
export const periodOf = (date: Date) => date.toISOString().slice(0, 7)

export const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER)

/** Exact integer micros cost with a single ceiling rounding for the whole step. */
export function stepCostMicros(
  tokens: { inputTokens: number; outputTokens: number },
  pricing: { inputMicrosPerMillion: number; outputMicrosPerMillion: number },
): bigint {
  const numerator = BigInt(tokens.inputTokens) * BigInt(pricing.inputMicrosPerMillion)
    + BigInt(tokens.outputTokens) * BigInt(pricing.outputMicrosPerMillion)
  return (numerator + 999_999n) / 1_000_000n
}

/** Safe number conversion: null outside the safe range (callers reject or expose null as their contract says). */
export function safeNumberOrNull(value: bigint | number | string | null | undefined): number | null {
  if (value === null || value === undefined) return null
  if (typeof value === "number") return Number.isSafeInteger(value) && value >= 0 ? value : null
  if (typeof value === "bigint") {
    if (value < 0n || value > MAX_SAFE_BIGINT) return null
    return Number(value)
  }
  let parsed: bigint
  try {
    parsed = BigInt(value)
  } catch {
    return null
  }
  if (parsed < 0n || parsed > MAX_SAFE_BIGINT) return null
  return Number(parsed)
}

export function toBigInt(value: number | string | bigint | null | undefined): bigint {
  if (value === null || value === undefined) return 0n
  return typeof value === "bigint" ? value : BigInt(value)
}
