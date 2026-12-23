import { randomUUID } from "node:crypto"
import { expect, it } from "vitest"
import {
  createScriptum, type AgentsRunner, type AgentsStore, type AgentsStoreTransaction, type Context,
  type ModelRegistryPort, type PolicyAction, type ToolRegistryPort, type Store,
} from "../src/index.ts"
import { createPostgresStore } from "../src/postgres/index.ts"
import { blocks, content, createWorld, organization, unwrap } from "./support/world.ts"

const unwrapTyped = <T>(result: { ok: true; value: unknown } | { ok: false; error: unknown }) =>
  unwrap(result as { ok: true; value: T } | { ok: false; error: unknown }) as T

const models: ModelRegistryPort = {
  async describe() {
    return { provider: "p", modelId: "m", maxOutputTokens: 8_000, pricing: { inputMicrosPerMillion: 0, outputMicrosPerMillion: 0 } }
  },
}
const tools: ToolRegistryPort = { async describe() { return null } }
const actions: PolicyAction[] = [
  "agent.manage", "agent.read", "agent.run", "run.read", "run.cancel", "run.approve", "run.purge",
  "revision.edit", "revision.read", "translation.request", "source.read", "proposal.read", "proposal.decide",
  "budget.manage", "budget.read",
]

async function fixture(limits?: Record<string, number>) {
  const clock = { current: new Date("2026-04-01T12:00:00.000Z"), now() { return new Date(this.current) } }
  const world = await createWorld(1, { clock, agents: { enabled: true, models, tools } })
  const service = world.instances[0] as ReturnType<typeof createScriptum> & AgentsRunner
  const store = createPostgresStore({ pool: world.db.pool() }) as AgentsStore
  const org = organization(world)
  const ctx = org.editor
  world.policy.grant(org.id, `actor:${ctx.actor.id}`, actions, ["en", "pt-BR", "es", "*"])
  unwrapTyped(await service.setBudget(ctx, { limitMicros: 1_000_000, expectedLimitMicros: null }))
  const { agentId } = unwrapTyped<{ agentId: string }>(await service.createAgent(ctx, { key: `a-${randomUUID()}`, name: "A" }))
  const version = unwrapTyped<{ agentVersionId: string }>(await service.createAgentVersion(ctx, {
    agentId, expectedLatestNumber: 0, instructions: "i", skillVersionIds: [], model: { capability: "none" },
    tools: [], autonomy: "propose", outputs: ["revision"], ...(limits ? { limits } : {}),
  }))
  unwrapTyped(await service.activateAgentVersion(ctx, { agentId, agentVersionId: version.agentVersionId, expectedCurrentVersionId: null }))
  const { postId, revisionId } = unwrapTyped<{ postId: string; revisionId: string }>(
    await service.createPost(ctx, { language: "en", ...content("Reap", `reap-${randomUUID()}`) }),
  )
  const start = async (runLimits?: Record<string, number>) => unwrapTyped<{ runId: string }>(await service.startRun(ctx, {
    agentId, intentId: `i-${randomUUID()}`,
    task: { kind: "revision", postId, targetLanguage: "en", baseRevisionId: revisionId },
    ...(runLimits ? { limits: runLimits } : {}),
  }))
  return { world, clock, service, store, org, ctx, agentId, agentVersionId: version.agentVersionId, postId, start }
}

async function seedAttemptAndStep(
  store: AgentsStore, org: string, runId: string, agentId: string, at: Date,
  options: { leaseExpiresAt: Date; reserved?: number; step?: boolean },
) {
  await store.transaction(async tx => {
    await tx.updateRun(org, runId, {
      state: "running", currentAttempt: 1, startedAt: at, activeSince: at,
      delegationId: "delegation-x", leaseHash: "hash", leaseExpiresAt: options.leaseExpiresAt,
    })
    await tx.insertRunAttempt(org, {
      runId, attempt: 1, leaseHash: "hash", executorId: "exec", claimedAt: at, leaseMs: 60_000,
      leaseExpiresAt: options.leaseExpiresAt, endedAt: null, endReason: null,
    })
    if (options.step !== false) {
      const reserved = options.reserved ?? 100
      await tx.insertRunStep(org, runId, {
        runId, stepIndex: 0, attempt: 1, estimatedInputTokens: 10, grantedMaxOutputTokens: 1_000, reservedMicros: reserved, costMicros: null,
        inputTokens: null, outputTokens: null, durationMs: null, finishReason: null, settledAt: null, createdAt: at,
      })
      const period = at.toISOString().slice(0, 7)
      let budgetPeriod = await tx.getBudgetPeriod(org, null, period, true)
      if (!budgetPeriod) budgetPeriod = await tx.insertBudgetPeriod(org, null, period, 1_000_000)
      await tx.updateBudgetPeriod(org, budgetPeriod.id, {
        reservedMicros: budgetPeriod.reservedMicros + reserved, settledMicros: budgetPeriod.settledMicros,
      })
      await tx.insertBudgetLedger(org, { agentId: null, period, runId, kind: "reserve", amountMicros: reserved })
    }
    await tx.insertRunMemory(org, runId)
  })
  void agentId
}

it("S3a reapRuns: expired lease and orphan step requeue to awaiting_approval, expire pending approvals, then queue once", async () => {
  const f = await fixture()
  try {
    const run = await f.start()
    await seedAttemptAndStep(f.store, f.org.id, run.runId, f.agentId, f.clock.current, {
      leaseExpiresAt: new Date(f.clock.current.getTime() - 1_000), reserved: 100,
    })
    let approvalId = randomUUID()
    let approval2 = randomUUID()
    await f.store.transaction(async tx => {
      await tx.insertRunToolCall(f.org.id, run.runId, { toolCallId: "c1", stepIndex: 0, tool: "host:x", argsHash: "a".repeat(64), situation: "pending", status: null, bytes: null })
      await tx.insertApproval(f.org.id, {
        id: approvalId, runId: run.runId, toolCallId: "c1", tool: "host:x", effect: "external", arguments: { x: 1 },
        state: "pending", decidedBy: null, decidedAt: null, expiresAt: new Date(f.clock.current.getTime() - 1), createdAt: f.clock.current,
      })
      await tx.insertRunToolCall(f.org.id, run.runId, { toolCallId: "c2", stepIndex: 0, tool: "host:y", argsHash: "b".repeat(64), situation: "pending", status: null, bytes: null })
      await tx.insertApproval(f.org.id, {
        id: approval2, runId: run.runId, toolCallId: "c2", tool: "host:y", effect: "external", arguments: null,
        state: "pending", decidedBy: null, decidedAt: null, expiresAt: new Date(f.clock.current.getTime() + 10_000), createdAt: f.clock.current,
      })
    })
    const report = unwrapTyped<{ runs: Record<string, number>; cursor: string | null }>(
      await f.service.reapRuns({ limit: 10 }),
    )
    expect(report.cursor).toBeNull()
    expect(report.runs.examined).toBeGreaterThanOrEqual(1)
    const after = unwrapTyped<Record<string, unknown>>(await f.service.getRun(f.ctx, { runId: run.runId }))
    expect(after).toMatchObject({ state: "awaiting_approval", endReason: null, hidden: false })
    expect(after.attempts).toEqual([{ attempt: 1, executorId: "exec", claimedAt: f.clock.current, leaseExpiresAt: expect.any(Date), doneAt: f.clock.current, endReason: null }])
    expect(after.steps).toEqual([expect.objectContaining({ stepIndex: 0, reservedMicros: 100, costMicros: 100, settledAt: f.clock.current })])
    expect((after.approvals as Record<string, unknown>[]).map(a => a.state).sort()).toEqual(["expired", "pending"])
    const call1 = await f.store.transaction(tx => tx.getRunToolCall(f.org.id, run.runId, "c1"))
    expect(call1?.situation).toBe("expired")
    const runRow = await f.store.transaction(tx => tx.getRun(f.org.id, run.runId, "read"))
    expect(runRow?.currentAttempt).toBe(1)
    expect(await f.store.transaction(tx => tx.getRunAttempt(f.org.id, run.runId, 1, false))).not.toBeNull()
    expect((await f.store.transaction(tx => tx.listRunAttempts(f.org.id, run.runId))).map(a => a.attempt)).toEqual([1])
    const period = f.clock.current.toISOString().slice(0, 7)
    const budgetPeriod = await f.store.transaction(tx => tx.getBudgetPeriod(f.org.id, null, period, false))
    expect(budgetPeriod).toMatchObject({ reservedMicros: 0, settledMicros: 100 })
    const events = unwrapTyped<{ events: { type: string; data: Record<string, unknown> }[] }>(
      await f.service.listEvents({ organizationId: f.org.id, after: null, limit: 100 }),
    ).events
    expect(events.filter(e => e.type === "approval.expired")).toHaveLength(1)
    expect(events.filter(e => e.type === "run.awaiting_approval")).toHaveLength(1)
    expect(events.filter(e => e.type === "run.queued")).toHaveLength(1) // the initial creation event only
    // The other approval is now expired: reaping again returns to queued once and does not rewrite the step.
    f.clock.current = new Date(f.clock.current.getTime() + 20_000)
    unwrapTyped(await f.service.reapRuns({ limit: 10 }))
    const queued = unwrapTyped<Record<string, unknown>>(await f.service.getRun(f.ctx, { runId: run.runId }))
    expect(queued).toMatchObject({ state: "queued" })
    expect((queued.steps as Record<string, unknown>[])[0]).toMatchObject({ costMicros: 100, settledAt: new Date("2026-04-01T12:00:00.000Z") })
    const events2 = unwrapTyped<{ events: { type: string }[] }>(
      await f.service.listEvents({ organizationId: f.org.id, after: null, limit: 100 }),
    ).events
    expect(events2.filter(e => e.type === "run.queued")).toHaveLength(2)
    expect(events2.filter(e => e.type === "approval.expired")).toHaveLength(2)
    expect(f.world.lockViolations).toEqual([])
  } finally { await f.world.close() }
}, 30_000)

it("S3a reapRuns: max_age/deadline precedence, attempts_exhausted and approved approvals never expire", async () => {
  const f = await fixture({ maxAttempts: 2 })
  try {
    const base = f.clock.current
    // max_age wins over lease expiry and orphan reservation.
    f.clock.current = new Date(base.getTime() - 15 * 86_400_000)
    const aged = await f.start()
    await seedAttemptAndStep(f.store, f.org.id, aged.runId, f.agentId, f.clock.current, {
      leaseExpiresAt: new Date(f.clock.current.getTime() - 1_000), reserved: 50,
    })
    // deadline: lease still active, but active time exceeds timeoutMs.
    f.clock.current = base
    const timed = await f.start()
    await seedAttemptAndStep(f.store, f.org.id, timed.runId, f.agentId, new Date(base.getTime() - 601_000), {
      leaseExpiresAt: new Date(base.getTime() + 60_000), step: false,
    })
    // attempts_exhausted: maxAttempts 1 and lease expired.
    const exhausted = await f.start({ maxAttempts: 1 })
    await seedAttemptAndStep(f.store, f.org.id, exhausted.runId, f.agentId, base, {
      leaseExpiresAt: new Date(base.getTime() - 1_000), step: false,
    })
    // Approved approval is final and must never be expired.
    const approvedRun = await f.start()
    const approvedId = randomUUID()
    await f.store.transaction(async tx => {
      await tx.updateRun(f.org.id, approvedRun.runId, { state: "awaiting_approval" })
      await tx.insertRunToolCall(f.org.id, approvedRun.runId, {
        toolCallId: "ca", stepIndex: 0, tool: "host:a", argsHash: "a".repeat(64), situation: "approved", status: null, bytes: null,
      })
      await tx.insertApproval(f.org.id, {
        id: approvedId, runId: approvedRun.runId, toolCallId: "ca", tool: "host:a", effect: "external",
        arguments: null, state: "approved", decidedBy: "human", decidedAt: base,
        expiresAt: new Date(base.getTime() - 1_000), createdAt: base,
      })
    })
    await f.service.reapRuns({ limit: 10 })
    const agedView = unwrapTyped<Record<string, unknown>>(await f.service.getRun(f.ctx, { runId: aged.runId }))
    expect(agedView).toMatchObject({ state: "failed", endReason: "max_age" })
    const agedAttempts = agedView.attempts as Record<string, unknown>[]
    expect(agedAttempts[0]).toMatchObject({ attempt: 1, endReason: "max_age" })
    expect((agedView.steps as Record<string, unknown>[])[0]).toMatchObject({ costMicros: 50 })
    const timedView = unwrapTyped<Record<string, unknown>>(await f.service.getRun(f.ctx, { runId: timed.runId }))
    expect(timedView).toMatchObject({ state: "failed", endReason: "deadline" })
    const exhaustedView = unwrapTyped<Record<string, unknown>>(await f.service.getRun(f.ctx, { runId: exhausted.runId }))
    expect(exhaustedView).toMatchObject({ state: "failed", endReason: "attempts_exhausted" })
    expect((exhaustedView.attempts as Record<string, unknown>[])[0]).toMatchObject({ endReason: "attempts_exhausted" })
    const approvedView = unwrapTyped<Record<string, unknown>>(await f.service.getRun(f.ctx, { runId: approvedRun.runId }))
    expect(approvedView).toMatchObject({ state: "queued" })
    expect((approvedView.approvals as Record<string, unknown>[])[0]).toMatchObject({ state: "approved" })
    const events = unwrapTyped<{ events: { type: string; data: Record<string, unknown> }[] }>(
      await f.service.listEvents({ organizationId: f.org.id, after: null, limit: 100 }),
    ).events.filter(e => e.type === "run.failed")
    expect(events.map(e => e.data.endReason).sort()).toEqual(["attempts_exhausted", "deadline", "max_age"])
    expect(f.world.lockViolations).toEqual([])
  } finally { await f.world.close() }
}, 30_000)

it("S3a reapRuns: archived agent runs end agent_archived with agents.enabled false, cursor rotates, invalid/legacy errors typed", async () => {
  const f = await fixture()
  try {
    const queued = await f.start()
    const awaiting = await f.start()
    const approvalId = randomUUID()
    await f.store.transaction(async tx => {
      await tx.updateRun(f.org.id, awaiting.runId, { state: "awaiting_approval" })
      await tx.insertRunToolCall(f.org.id, awaiting.runId, {
        toolCallId: "c-cancel", stepIndex: 0, tool: "host:x", argsHash: "a".repeat(64), situation: "pending", status: null, bytes: null,
      })
      await tx.insertApproval(f.org.id, {
        id: approvalId, runId: awaiting.runId, toolCallId: "c-cancel", tool: "host:x", effect: "external",
        arguments: { secret: 1 }, state: "pending", decidedBy: null, decidedAt: null,
        expiresAt: new Date(f.clock.current.getTime() + 600_000), createdAt: f.clock.current,
      })
    })
    unwrapTyped(await f.service.archiveAgent(f.ctx, { agentId: f.agentId, expectedCurrentVersionId: f.agentVersionId }))
    const disabledStore = createPostgresStore({ pool: f.world.db.pool() })
    const disabled = createScriptum({
      store: disabledStore, policy: f.world.policy, blocks, languages: ["en", "pt-BR", "es"],
      agents: { enabled: false }, clock: f.clock,
    })
    expect(await disabled.reapRuns({ limit: 10, cursor: "not-a-cursor" })).toMatchObject({ ok: false, error: { code: "invalid_input" } })
    const firstBatch = unwrapTyped<{ runs: Record<string, number>; cursor: string | null }>(await disabled.reapRuns({ limit: 1 }))
    expect(firstBatch.runs.examined).toBe(1)
    expect(firstBatch.cursor).not.toBeNull()
    const secondBatch = unwrapTyped<{ runs: Record<string, number>; cursor: string | null }>(
      await disabled.reapRuns({ limit: 1, cursor: firstBatch.cursor }),
    )
    expect(secondBatch.runs.examined).toBe(1)
    expect(secondBatch.cursor).toBeNull()
    const q = unwrapTyped<Record<string, unknown>>(await f.service.getRun(f.ctx, { runId: queued.runId }))
    expect(q).toMatchObject({ state: "failed", endReason: "agent_archived" })
    const aw = unwrapTyped<Record<string, unknown>>(await f.service.getRun(f.ctx, { runId: awaiting.runId }))
    expect(aw).toMatchObject({ state: "failed", endReason: "agent_archived" })
    expect((aw.approvals as Record<string, unknown>[])[0]).toMatchObject({ state: "cancelled" })
    expect((await f.store.transaction(tx => tx.getRunToolCall(f.org.id, awaiting.runId, "c-cancel")))?.situation).toBe("cancelled")
    const legacyStore: Store = { transaction: async work => work({} as never) }
    const legacy = createScriptum({ store: legacyStore, policy: f.world.policy, blocks, languages: ["en"], agents: { retention: false }, clock: f.clock })
    expect(await legacy.reapRuns({ limit: 10 })).toMatchObject({ ok: false, error: { code: "unavailable", retryable: true } })
    expect(f.world.lockViolations).toEqual([])
  } finally { await f.world.close() }
}, 30_000)
