import type { AgentsStoreTransaction } from "../types.ts"
import { AGENT_DEFAULTS, INHERIT_LIMIT_KEYS, periodOf, type EndReason } from "./constants.ts"
import type { BudgetPeriodRecord, RunRecord, RunStepRecord } from "./contracts.ts"

export type RunLimits = { [K in (typeof INHERIT_LIMIT_KEYS)[number]]: number }

/** Limits frozen in the run; rows always carry every key, defaults only cover manual SQL. */
export function runLimits(run: Pick<RunRecord, "limits">): RunLimits {
  const limits: Partial<RunLimits> = {}
  for (const key of INHERIT_LIMIT_KEYS) {
    const value = run.limits[key]
    limits[key] = typeof value === "number" ? value : AGENT_DEFAULTS[key]
  }
  return limits as RunLimits
}

export const isFinalRun = (run: Pick<RunRecord, "state">) =>
  run.state === "succeeded" || run.state === "failed" || run.state === "cancelled"

/** Only `holdLease` stops the clock of a running run: nobody works on it, and the lease just keeps others away. */
export const isHeldRun = (run: Pick<RunRecord, "state" | "activeSince">) => run.state === "running" && run.activeSince === null

/** Active time counts only while a lease holds the run: a dead worker stops the clock at its lease expiry. */
export function activeMsAt(run: RunRecord, at: Date): number {
  if (run.state !== "running" || run.activeSince === null) return run.activeMs
  const until = run.leaseExpiresAt === null ? at.getTime() : Math.min(at.getTime(), run.leaseExpiresAt.getTime())
  return run.activeMs + Math.max(0, until - run.activeSince.getTime())
}

/** Terminal deadline already reached, the global age first. */
export function expiredReason(run: RunRecord, at: Date): "max_age" | "deadline" | null {
  const limits = runLimits(run)
  if (at.getTime() - run.createdAt.getTime() >= limits.maxRunAgeMs) return "max_age"
  return activeMsAt(run, at) >= limits.timeoutMs ? "deadline" : null
}

export interface Settlement {
  step: RunStepRecord
  costMicros: number
  inputTokens: number | null
  outputTokens: number | null
  durationMs: number | null
  finishReason: string | null
}

export const atReservedValue = (step: RunStepRecord): Settlement =>
  ({ step, costMicros: step.reservedMicros, inputTokens: null, outputTokens: null, durationMs: null, finishReason: null })

/** Locks one budget scope and then its period rows, as every reservation and `setBudget` do. */
async function lockPeriods(tx: AgentsStoreTransaction, org: string, agentId: string | null, periods: string[]) {
  const scope = await tx.lockBudgetScope(org, agentId)
  const rows = new Map<string, BudgetPeriodRecord>()
  for (const period of periods) {
    rows.set(period, await tx.getBudgetPeriod(org, agentId, period, true)
      ?? await tx.insertBudgetPeriod(org, agentId, period, scope?.limitMicros ?? null))
  }
  return rows
}

/**
 * Settles open reservations once, each in the period that granted it, agent scope before organization.
 * Totals grow by database arithmetic without a ceiling: real usage is recorded even above the reservation.
 */
export async function settleSteps(tx: AgentsStoreTransaction, org: string, run: RunRecord, settlements: Settlement[], at: Date) {
  if (settlements.length === 0) return
  const periods = [...new Set(settlements.map(({ step }) => periodOf(step.createdAt)))].sort()
  const scopes = [
    { agentId: run.agentId, rows: await lockPeriods(tx, org, run.agentId, periods) },
    { agentId: null, rows: await lockPeriods(tx, org, null, periods) },
  ]
  for (const { step, ...result } of settlements) {
    if (!(await tx.settleRunStep(org, run.id, step.stepIndex, { ...result, settledAt: at }))) continue
    const period = periodOf(step.createdAt)
    for (const { agentId, rows } of scopes) {
      await tx.shiftBudgetPeriod(org, rows.get(period)!.id, { settledMicros: result.costMicros, reservedMicros: -step.reservedMicros })
      const entry = { agentId, period, runId: run.id }
      if (step.reservedMicros > 0) await tx.insertBudgetLedger(org, { ...entry, kind: "release", amountMicros: -step.reservedMicros })
      await tx.insertBudgetLedger(org, { ...entry, kind: "settle", amountMicros: result.costMicros })
    }
  }
}

/** Cancels the pending approvals of a run together with the calls that asked for them. */
async function cancelPending(tx: AgentsStoreTransaction, org: string, runId: string) {
  const pending = (await tx.listRunApprovals(org, runId, true)).filter(approval => approval.state === "pending")
  for (const approval of pending) await tx.updateRunToolCall(org, runId, approval.toolCallId, { situation: "cancelled" })
  if (pending.length > 0) await tx.cancelPendingApprovals(org, runId)
}

export interface RunEnd {
  state: "succeeded" | "failed" | "cancelled"
  endReason: EndReason
  /** Open reservations charged at the reserved value now; others stay open for the valid lease or `reapRuns`. */
  settle?: RunStepRecord[]
}

/**
 * The only path to a final state: cancels pending approvals, ends the attempt and its lease, and returns the single
 * terminal event for the caller to append after its last lock.
 */
export async function endRun(tx: AgentsStoreTransaction, org: string, run: RunRecord, end: RunEnd, at: Date) {
  await cancelPending(tx, org, run.id)
  await settleSteps(tx, org, run, (end.settle ?? []).map(atReservedValue), at)
  if (run.currentAttempt > 0) await tx.endRunAttempt(org, run.id, run.currentAttempt, at, end.endReason)
  await tx.updateRun(org, run.id, {
    state: end.state, endReason: end.endReason, endedAt: at, activeMs: activeMsAt(run, at), activeSince: null,
    leaseHash: null, leaseExpiresAt: null,
  })
  const type = end.state === "succeeded" ? "run.succeeded"
    : end.state === "cancelled" ? "run.cancelled"
      : end.endReason === "budget_exhausted" ? "budget.exhausted" : "run.failed"
  return {
    type, postId: null,
    data: { runId: run.id, ...(end.state === "failed" ? { endReason: end.endReason } : {}) },
  }
}

export const queuedEvent = (run: RunRecord) =>
  ({ type: "run.queued", postId: null, data: { runId: run.id, agentId: run.agentId, agentVersionId: run.agentVersionId } })
