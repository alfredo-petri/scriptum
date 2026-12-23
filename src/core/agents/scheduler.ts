import { randomUUID } from "node:crypto"
import type { z } from "zod"
import type { Check, CommandRunner, Meter } from "../command.ts"
import { conflict, fail, Failure } from "../failure.ts"
import type { Store, StoreTransaction } from "../store.ts"
import type { AgentScheduler, AgentsStoreTransaction, Context, JsonObject, ModelRegistryPort, PolicyPort, Principal, Result, TelemetryEvent } from "../types.ts"
import { ANY_LANGUAGE } from "../types.ts"
import { digest, type schemas } from "../validation.ts"
import type { AgentScheduleRecord, AgentVersionRecord, RunRecord } from "./contracts.ts"
import { isFinalRun, queuedEvent, runLimits, type RunLimits } from "./lifecycle.ts"
import type { RunTaskTemplate } from "./views.ts"

const POLICY_ATTEMPTS = 3
const RETRY = Symbol("retry")
const REVOKED = "revoked"
/** Any valid UUID: stands for the revisions that every occurrence resolves again. */
const SOME_REVISION = "00000000-0000-4000-8000-000000000000"

export type RunScope = Pick<RunRecord, "taskKind" | "postId" | "sourceLanguage" | "targetLanguage" | "readLanguages">
type Ids = Pick<Check, "agentId" | "agentVersionId">
type ModelAnswer = { value: Awaited<ReturnType<ModelRegistryPort["describe"]>> } | "unavailable"
type Outcome = "created" | "skipped" | "failed"

/** A new queued run, already authorized and validated by its caller. */
export interface QueuedRun {
  delegatorId: string
  intentId: string
  intentPayloadHash: string
  version: AgentVersionRecord
  scope: RunScope
  taskInput: JsonObject
  capability: JsonObject
  limits: RunLimits
}

export interface SchedulerDependencies {
  store: Store
  policy: PolicyPort
  enabled: boolean
  /** The store has the primitives of 0.6. */
  supported: boolean
  scheduleDays: number
  input: ReturnType<typeof schemas>
  now(): Date
  command: CommandRunner
  parse<S extends z.ZodType>(schema: S, value: unknown): z.output<S>
  human(ctx: Context): void
  actor(ctx: Context): Principal
  authorized<T>(ctx: Context, meter: Meter, checks: Check[], work: (tx: StoreTransaction) => Promise<T>): Promise<T>
  decide(ctx: Context, checks: Check[]): Promise<boolean[]>
  startRunChecks(principal: Principal, scope: RunScope, ids: Ids): Check[]
  taskReadChecks(principal: Principal, scope: RunScope, ids: Ids): Check[]
  normalizeTask(task: unknown): { taskInput: JsonObject; scope: RunScope }
  narrowLimits(ceiling: RunLimits, overrides: { [K in keyof RunLimits]?: number | undefined } | undefined): RunLimits
  describeModel(organizationId: string, capability: string): Promise<ModelAnswer>
  frozenModel(capability: string, answer: ModelAnswer): JsonObject
  insertQueuedRun(tx: AgentsStoreTransaction, organizationId: string, run: QueuedRun): Promise<RunRecord | null>
  /** Applies to one run what `reapRuns` would. */
  reapRun(organizationId: string, run: { id: string; agentId: string }): Promise<unknown>
  cursor: {
    encodeList(organizationId: string, id: string): string
    decodeList(organizationId: string, cursor: string): { id: string }
    encodeDue(position: { organizationId: string; id: string }): string
    decodeDue(cursor: string): { organizationId: string; id: string }
  }
  hostBatch<T>(name: string, work: () => Promise<T>): Promise<Result<T>>
  /** Runs one item, contains its defects and reports it; `unavailable` and `internal_error` are never thrown. */
  hostItem<O extends string>(name: string, work: (onPolicyAttempt: () => void) => Promise<{ result: O; outcome?: TelemetryEvent["outcome"] }>): Promise<O | "unavailable" | "internal_error">
}

/** Latest window at or before `at`; windows are whole intervals away from the anchor. */
function windowAt(schedule: Pick<AgentScheduleRecord, "anchorAt" | "intervalMinutes">, at: Date): Date {
  const interval = schedule.intervalMinutes * 60_000
  const anchor = schedule.anchorAt.getTime()
  return new Date(anchor + Math.floor((at.getTime() - anchor) / interval) * interval)
}
const windowAfter = (schedule: Pick<AgentScheduleRecord, "intervalMinutes">, slot: Date) => new Date(slot.getTime() + schedule.intervalMinutes * 60_000)

const scopeOf = ({ taskKind, postId, sourceLanguage, targetLanguage, readLanguages }: AgentScheduleRecord): RunScope =>
  ({ taskKind, postId, sourceLanguage, targetLanguage, readLanguages })
const idsOf = ({ agentId, agentVersionId }: AgentScheduleRecord): Ids => ({ agentId, agentVersionId })

/** Ends a schedule and erases its configuration; the caller appends the event after its last lock. */
export async function endAgentSchedule(tx: AgentsStoreTransaction, org: string, scheduleId: string, at: Date) {
  await tx.updateAgentSchedule(org, scheduleId, { state: "cancelled", taskInput: null, nextRunAt: null, cancelledAt: at })
  return { type: "agent_schedule.cancelled", postId: null, data: { scheduleId } }
}

export function createScheduler(deps: SchedulerDependencies): AgentScheduler {
  const { store, input, now, command, parse, human, actor, authorized } = deps

  function guard() {
    if (!deps.enabled) fail("access_denied", "Automation is disabled")
    if (!deps.supported) fail("unavailable", "This store does not support agent schedules")
  }
  const scheduling = (principal: Principal, scope: RunScope, ids: Ids): Check =>
    ({ principal, action: "agent.schedule", language: scope.targetLanguage, postId: scope.postId, ...ids })
  const ownerChecks = (principal: Principal, scope: RunScope, ids: Ids) => [scheduling(principal, scope, ids), ...deps.startRunChecks(principal, scope, ids)]
  const known = async (org: string, scheduleId: string) =>
    await store.transaction(tx => (tx as AgentsStoreTransaction).getAgentSchedule(org, scheduleId, "read")) ?? fail("not_found", "Agent schedule not found")

  const createAgentSchedule: AgentScheduler["createAgentSchedule"] = (ctx, raw) => command("createAgentSchedule", ctx, async meter => {
    guard()
    const data = parse(input.createAgentSchedule, raw)
    human(ctx)
    const org = ctx.organizationId
    const task = data.task as RunTaskTemplate
    // Same size, language and scope rules as a run, measured with the revisions that an occurrence adds.
    const { scope } = deps.normalizeTask(task.kind === "revision"
      ? { ...task, baseRevisionId: SOME_REVISION } : { ...task, sourceRevisionId: SOME_REVISION, targetBaseRevisionId: SOME_REVISION })
    const startAt = new Date(data.startAt)
    if (startAt.getTime() - now().getTime() > deps.scheduleDays * 86_400_000) {
      fail("invalid_input", "Choose a start within the scheduling horizon", [{ path: "startAt", message: "Outside the scheduling window" }])
    }
    return authorized(ctx, meter, ownerChecks(actor(ctx), scope, { agentId: data.agentId, agentVersionId: data.agentVersionId }), async raw => {
      const tx = raw as AgentsStoreTransaction
      if (!(await tx.lockPost(org, scope.postId, "share"))) fail("not_found", "Post not found")
      const agent = await tx.lockAgent(org, data.agentId, "share") ?? fail("not_found", "Agent not found")
      if (agent.state === "archived") conflict("agent_archived", "Agent is archived")
      const version = await tx.getAgentVersion(org, data.agentVersionId)
      if (!version || version.agentId !== data.agentId) return fail("not_found", "Agent version not found")
      if (!version.outputs.includes(scope.taskKind)) fail("conflict", "Agent version does not output this task kind")
      const limits = deps.narrowLimits(runLimits(version), data.limits)
      if ((await tx.getBudgetScope(org, null, false))?.limitMicros == null) conflict("budget_unconfigured", "The organization budget is not configured")
      const at = now()
      const cadence = { anchorAt: startAt, intervalMinutes: data.intervalMinutes }
      const scheduleId = randomUUID()
      await tx.insertAgentSchedule(org, {
        id: scheduleId, agentId: data.agentId, agentVersionId: version.id, ownerId: ctx.actor.id, taskInput: task as unknown as JsonObject, ...scope,
        ...cadence, startAt, nextRunAt: startAt >= at ? startAt : windowAfter(cadence, windowAt(cadence, at)), limits: { ...limits },
        state: "active", suspensionReason: null, createdAt: at, updatedAt: at, cancelledAt: null,
      })
      await tx.insertEvent(org, { type: "agent_schedule.created", postId: null, data: { scheduleId, agentId: data.agentId, agentVersionId: version.id } })
      return { scheduleId, state: "active" as const }
    })
  })

  const cancelAgentSchedule: AgentScheduler["cancelAgentSchedule"] = (ctx, raw) => command("cancelAgentSchedule", ctx, async meter => {
    guard()
    const { scheduleId } = parse(input.agentScheduleRef, raw)
    human(ctx)
    const org = ctx.organizationId
    const schedule = await known(org, scheduleId)
    return authorized(ctx, meter, [scheduling(actor(ctx), scopeOf(schedule), idsOf(schedule))], async raw => {
      const tx = raw as AgentsStoreTransaction
      const current = (await tx.getAgentSchedule(org, scheduleId, "update"))!
      if (current.state !== "cancelled") await tx.insertEvent(org, await endAgentSchedule(tx, org, scheduleId, now()))
      return { scheduleId, state: "cancelled" as const }
    })
  })

  const resumeAgentSchedule: AgentScheduler["resumeAgentSchedule"] = (ctx, raw) => command("resumeAgentSchedule", ctx, async meter => {
    guard()
    const { scheduleId } = parse(input.agentScheduleRef, raw)
    human(ctx)
    const org = ctx.organizationId
    const schedule = await known(org, scheduleId)
    const [scope, ids] = [scopeOf(schedule), idsOf(schedule)]
    const owner: Principal = { type: "actor", id: schedule.ownerId, kind: "human" }
    const checks = [scheduling(actor(ctx), scope, ids), ...deps.taskReadChecks(actor(ctx), scope, ids), ...ownerChecks(owner, scope, ids)]
    return authorized(ctx, meter, checks, async raw => {
      const tx = raw as AgentsStoreTransaction
      if ((await tx.lockAgent(org, schedule.agentId, "share"))?.state !== "active") conflict("agent_archived", "Agent is archived")
      const current = (await tx.getAgentSchedule(org, scheduleId, "update"))!
      if (current.state !== "suspended") fail("conflict", "Only a suspended schedule can be resumed")
      await tx.updateAgentSchedule(org, scheduleId, { state: "active", suspensionReason: null })
      await tx.insertAgentScheduleResumption(org, { scheduleId, resumedBy: ctx.actor.id })
      await tx.insertEvent(org, { type: "agent_schedule.resumed", postId: null, data: { scheduleId } })
      return { scheduleId, state: "active" as const }
    })
  })

  const listAgentSchedules: AgentScheduler["listAgentSchedules"] = (ctx, raw) => command("listAgentSchedules", ctx, async meter => {
    guard()
    const data = parse(input.agentScheduleList, raw)
    human(ctx)
    const org = ctx.organizationId
    const after = data.cursor ? deps.cursor.decodeList(org, data.cursor) : null
    const rows = await authorized(ctx, meter, [{ principal: actor(ctx), action: "agent.read", language: ANY_LANGUAGE }], tx =>
      (tx as AgentsStoreTransaction).listAgentSchedules(org, { limit: data.limit + 1, after }))
    const examined = rows.slice(0, data.limit)
    const reads = examined.map(row => deps.taskReadChecks(actor(ctx), scopeOf(row), idsOf(row)))
    const allowed = await deps.decide(ctx, reads.flat())
    // A schedule with one refused read is left out without a trace, as in listRuns.
    const visible = examined.filter((_, index) => allowed.splice(0, reads[index]!.length).every(Boolean))
    const last = examined.at(-1)
    return {
      items: visible.map(({ id, agentId, agentVersionId, ownerId, intervalMinutes, startAt, state, nextRunAt }) => ({
        scheduleId: id, agentId, agentVersionId, ownerId, intervalMinutes, startAt, state, nextRunAt: state === "active" ? nextRunAt : null,
      })),
      cursor: rows.length > data.limit && last ? deps.cursor.encodeList(org, last.id) : null,
    }
  })

  /** Current revisions of the task under the post lock, as the run will keep them. */
  async function materialize(tx: AgentsStoreTransaction, org: string, schedule: AgentScheduleRecord) {
    const current = async (language: string) => (await tx.getVariant(org, schedule.postId, language))?.currentRevisionId ?? null
    const base = await current(schedule.targetLanguage)
    if (schedule.taskKind === "revision") return deps.normalizeTask({ ...schedule.taskInput, baseRevisionId: base })
    const source = await current(schedule.sourceLanguage!) ?? fail("conflict", "There is no source revision to translate")
    return deps.normalizeTask({ ...schedule.taskInput, sourceRevisionId: source, targetBaseRevisionId: base })
  }

  async function runOccurrence(org: string, scheduleId: string, onPolicyAttempt: () => void): Promise<{ result: Outcome; outcome?: TelemetryEvent["outcome"] }> {
    for (let attempt = 1; attempt <= POLICY_ATTEMPTS; attempt++) {
      const found = await store.transaction(async raw => {
        const tx = raw as AgentsStoreTransaction
        const policyVersion = await tx.readPolicyVersion(org)
        const schedule = await tx.getAgentSchedule(org, scheduleId, "read")
        if (schedule?.state !== "active" || schedule.nextRunAt === null || schedule.nextRunAt > now()) return null
        if ((await tx.getAgent(org, schedule.agentId))?.state !== "active") return null
        const latest = await tx.getLatestAgentScheduleTrigger!(org, scheduleId)
        return {
          policyVersion, schedule, previous: latest && await tx.getRun(org, latest.runId, "read"),
          version: (await tx.getAgentVersion(org, schedule.agentVersionId))!,
        }
      })
      if (!found) return { result: "skipped" }
      const { policyVersion, schedule, version, previous } = found
      // A run that nobody can execute any more still ends at its own limits, even if the host never calls reapRuns.
      if (previous && !isFinalRun(previous)) await deps.reapRun(org, previous)

      const owner: Principal = { type: "actor", id: schedule.ownerId, kind: "human" }
      let allowed = true
      onPolicyAttempt()
      try {
        for (const check of ownerChecks(owner, scopeOf(schedule), idsOf(schedule))) {
          allowed = allowed && await deps.policy.authorize({ organizationId: org, policyVersion, ...check }) === true
        }
      } catch {
        return fail("unavailable", "The access policy could not decide; retry")
      }
      const capability = String(version.model.capability)
      const model = allowed ? await deps.describeModel(org, capability) : "unavailable"

      const settled = await store.transaction(async raw => {
        const tx = raw as AgentsStoreTransaction
        if (await tx.lockPolicyVersion(org) !== policyVersion) return RETRY
        if (!(await tx.lockPost(org, schedule.postId, "share"))) return fail("not_found", "Post not found")
        if ((await tx.lockAgent(org, schedule.agentId, "share"))?.state !== "active") return { result: "skipped" as const }
        const at = now()
        const row = await tx.getAgentSchedule(org, scheduleId, "skip")
        if (row?.state !== "active" || row.nextRunAt === null || row.nextRunAt > at) return { result: "skipped" as const }
        const slot = windowAt(row, at)
        const failed = (code: string) => ({ type: "agent_schedule.failed", postId: null, data: { scheduleId, code } })
        if (!allowed) {
          await tx.updateAgentSchedule(org, scheduleId, { state: "suspended", suspensionReason: REVOKED })
          await tx.insertEvent(org, failed(REVOKED))
          await tx.insertEvent(org, { type: "agent_schedule.suspended", postId: null, data: { scheduleId } })
          return { result: "failed" as const, outcome: "access_denied" as const }
        }
        const nextRunAt = windowAfter(row, slot)
        const latest = await tx.getLatestAgentScheduleTrigger!(org, scheduleId)
        const running = latest && await tx.getRun(org, latest.runId, "read")
        if (latest && (latest.slot >= slot || (running && !isFinalRun(running)))) {
          await tx.updateAgentSchedule(org, scheduleId, { nextRunAt })
          return { result: "skipped" as const }
        }
        try {
          const { taskInput, scope } = await materialize(tx, org, row)
          if ((await tx.getBudgetScope(org, null, false))?.limitMicros == null) conflict("budget_unconfigured", "The organization budget is not configured")
          const run = await deps.insertQueuedRun(tx, org, {
            delegatorId: row.ownerId, intentId: `schedule:${scheduleId}/${slot.toISOString()}`, intentPayloadHash: digest({ scheduleId, slot: slot.toISOString() }),
            version, scope, taskInput, capability: deps.frozenModel(capability, model), limits: runLimits(row),
          }) ?? fail("conflict", "The intent of this window is already in use")
          await tx.insertAgentScheduleTrigger(org, { scheduleId, slot, runId: run.id })
          await tx.updateAgentSchedule(org, scheduleId, { nextRunAt, suspensionReason: null })
          await tx.insertEvent(org, queuedEvent(run))
          await tx.insertEvent(org, { type: "agent_schedule.triggered", postId: null, data: { scheduleId, runId: run.id } })
          return { result: "created" as const }
        } catch (error) {
          if (!(error instanceof Failure) || error.error.code === "unavailable") throw error
          const { code, reason } = error.error
          // The window stays due, so it runs once the cause is gone; the note keeps the event to one per window.
          const note = `${reason ?? code}@${slot.toISOString()}`
          if (row.suspensionReason !== note) {
            await tx.updateAgentSchedule(org, scheduleId, { suspensionReason: note })
            await tx.insertEvent(org, failed(reason ?? code))
          }
          return { result: "failed" as const, outcome: code }
        }
      })
      if (settled !== RETRY) return settled
    }
    return fail("unavailable", "Access policy changed during the occurrence; retry")
  }

  const runDueAgentSchedules: AgentScheduler["runDueAgentSchedules"] = raw => deps.hostBatch("runDueAgentSchedules", async () => {
    guard()
    const { limit, cursor } = parse(input.hostBatch, raw)
    const after = cursor ? deps.cursor.decodeDue(cursor) : null
    const rows = await store.transaction(tx => (tx as AgentsStoreTransaction).listDueAgentSchedules!(now(), after, limit + 1))
    const examined = rows.slice(0, limit)
    const report = { created: 0, skipped: 0, failed: 0, unavailable: 0, internal_error: 0 }
    for (const row of examined) {
      report[await deps.hostItem("runDueAgentSchedules.item", onPolicyAttempt => runOccurrence(row.organizationId, row.id, onPolicyAttempt))] += 1
    }
    const last = examined.at(-1)
    return { ...report, cursor: rows.length > limit && last ? deps.cursor.encodeDue(last) : null }
  })

  return { createAgentSchedule, cancelAgentSchedule, resumeAgentSchedule, listAgentSchedules, runDueAgentSchedules }
}
