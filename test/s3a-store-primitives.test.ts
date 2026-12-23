import { randomUUID } from "node:crypto"
import { afterAll, beforeAll, expect, it } from "vitest"
import type { AgentsStore, AgentsStoreTransaction } from "../src/index.ts"
import { createPostgresStore } from "../src/postgres/index.ts"
import { createTestDatabase, type TestDatabase } from "./support/database.ts"

let db: TestDatabase
let store: AgentsStore
beforeAll(async () => {
  db = await createTestDatabase()
  const { migrate } = await import("../src/postgres/index.ts")
  await migrate(db.pool())
  store = createPostgresStore({ pool: db.pool() })
})
afterAll(async () => { await db?.drop() })

const tx = <T>(work: (tx: AgentsStoreTransaction) => Promise<T>) => store.transaction(work)

it("S3a store: run updates, attempts, steps, tool calls and approvals persist with guards", async () => {
  const org = `org-${randomUUID()}`
  const postId = randomUUID()
  const agentId = randomUUID()
  const versionId = randomUUID()
  const runId = randomUUID()
  const at = new Date()
  await db.fresh("INSERT INTO scriptum_posts (organization_id,id,created_by) VALUES ($1,$2,'h')", [org, postId])
  await db.fresh("INSERT INTO scriptum_agents (organization_id,id,key,name,created_by) VALUES ($1,$2,$3,'A','h')", [org, agentId, `a-${agentId}`])
  await db.fresh(`INSERT INTO scriptum_agent_versions (organization_id,id,agent_id,number,instructions,model,autonomy,limits,created_by)
    VALUES ($1,$2,$3,1,'i','{}','propose','{}','h')`, [org, versionId, agentId])
  await tx(async t => {
    await t.insertRun(org, {
      id: runId, intentId: `i-${runId}`, intentPayloadHash: "h", delegatorId: "human", delegationId: null,
      agentId, agentVersionId: versionId, agentVersion: "1", capability: {}, limits: {}, skills: [], fixedTools: [], toolDescriptors: [],
      state: "queued", endReason: null, currentAttempt: 0, taskKind: "revision", postId, sourceLanguage: null,
      targetLanguage: "en", readLanguages: ["en"], taskInput: { kind: "revision", postId, targetLanguage: "en", baseRevisionId: null },
      createdAt: at, startedAt: null, endedAt: null, purgedAt: null, activeMs: 0, activeSince: null, leaseHash: null, leaseExpiresAt: null,
    })
    expect(await t.updateRun(org, runId, { state: "running", delegationId: "del-1", startedAt: at, activeSince: at, leaseHash: "lease-hash", leaseExpiresAt: new Date(at.getTime() + 60_000) })).toBe(true)
    expect(await t.getRun(org, runId, "read")).toMatchObject({ state: "running", delegationId: "del-1", leaseHash: "lease-hash" })
    const running = await t.listRuns(org, { limit: 10, after: null, agentId })
    expect(running.map(row => row.id)).toContain(runId)
    expect(running[0]!.runKey).toMatch(/Z$/)
    expect(await t.incrementRunAttempt(org, runId)).toBe(1)
    expect((await t.listRunsForReap(null, 10)).find(row => row.id === runId)).toMatchObject({ organizationId: org, state: "running" })

    await t.insertRunAttempt(org, {
      runId, attempt: 1, leaseHash: "lease-hash", executorId: "exec", claimedAt: at, leaseMs: 60_000,
      leaseExpiresAt: new Date(at.getTime() + 60_000), endedAt: null, endReason: null,
    })
    expect(await t.getRunAttempt(org, runId, 1, true)).toMatchObject({ executorId: "exec", endedAt: null })
    expect((await t.listRunAttempts(org, runId)).map(a => a.attempt)).toEqual([1])
    expect(await t.endRunAttempt(org, runId, 1, at, null)).toBe(true)
    expect(await t.endRunAttempt(org, runId, 1, at, null)).toBe(false)
    expect((await t.getRunAttempt(org, runId, 1, false))?.endedAt).toEqual(at)

    const step = {
      runId, stepIndex: 0, attempt: 1, estimatedInputTokens: 10, grantedMaxOutputTokens: 1_000, reservedMicros: 100, costMicros: null, inputTokens: null, outputTokens: null,
      durationMs: null, finishReason: null, settledAt: null, createdAt: at,
    }
    expect(await t.insertRunStep(org, runId, step)).toBe(true)
    expect(await t.insertRunStep(org, runId, step)).toBe(false)
    expect(await t.getRunStep(org, runId, 0)).toMatchObject({ reservedMicros: 100, costMicros: null })
    expect(await t.settleRunStep(org, runId, 0, { costMicros: 90, inputTokens: 10, outputTokens: 20, durationMs: 5, finishReason: "stop", settledAt: at })).toBe(true)
    expect(await t.settleRunStep(org, runId, 0, { costMicros: 80, inputTokens: 1, outputTokens: 1, durationMs: 1, finishReason: "stop", settledAt: at })).toBe(false)
    expect((await t.listRunSteps(org, runId))[0]).toMatchObject({ costMicros: 90, inputTokens: 10, outputTokens: 20, finishReason: "stop" })

    expect(await t.insertRunToolCall(org, runId, { toolCallId: "c1", stepIndex: 0, tool: "host:x", argsHash: "a".repeat(64), situation: "allowed", status: null, bytes: null })).toBe(true)
    expect(await t.insertRunToolCall(org, runId, { toolCallId: "c1", stepIndex: 0, tool: "host:x", argsHash: "a".repeat(64), situation: "allowed", status: null, bytes: null })).toBe(false)
    expect(await t.getRunToolCall(org, runId, "c1")).toMatchObject({ situation: "allowed" })
    expect(await t.updateRunToolCall(org, runId, "c1", { situation: "executed", status: "ok", bytes: 12 })).toBe(true)
    expect((await t.listRunToolCalls(org, runId))[0]).toMatchObject({ situation: "executed", status: "ok", bytes: 12 })

    await t.insertApproval(org, {
      id: randomUUID(), runId, toolCallId: "c1", tool: "host:x", effect: "external", arguments: { a: 1 },
      state: "pending", decidedBy: null, decidedAt: null, expiresAt: new Date(Date.now() + 60_000), createdAt: at,
    })
    const approval = (await t.findApprovalByToolCall(org, runId, "c1", true))!
    expect(await t.listRunApprovals(org, runId)).toHaveLength(1)
    expect(await t.decideApproval(org, approval.id, "approved", "human", at)).toBe(true)
    expect(await t.decideApproval(org, approval.id, "denied", "human", at)).toBe(false)
    expect((await t.getApproval(org, approval.id, false))?.state).toBe("approved")
    await t.insertRunToolCall(org, runId, { toolCallId: "c2", stepIndex: 0, tool: "host:y", argsHash: "b".repeat(64), situation: "pending", status: null, bytes: null })
    await t.insertApproval(org, {
      id: randomUUID(), runId, toolCallId: "c2", tool: "host:y", effect: "external", arguments: null,
      state: "pending", decidedBy: null, decidedAt: null, expiresAt: new Date(Date.now() + 60_000), createdAt: at,
    })
    expect(await t.cancelPendingApprovals(org, runId)).toBe(1)
    expect((await t.listRunApprovals(org, runId)).map(a => a.state).sort()).toEqual(["approved", "cancelled"])

    expect(await t.updateRun(org, runId, { state: "failed", endReason: "worker_failed", endedAt: at, activeMs: 5, activeSince: null, leaseHash: null, leaseExpiresAt: null })).toBe(true)
    await t.markRunPurged(org, runId, at)
    await t.clearRunApprovalArguments(org, runId)
    expect(await t.getRun(org, runId, "read")).toMatchObject({ state: "failed", taskInput: null, purgedAt: at })
    expect((await t.listRunApprovals(org, runId)).every(a => a.arguments === null)).toBe(true)

    // Retention candidates: final with cutoff after endedAt, ordered and cursor-bound.
    const candidates = await t.listRetentionCandidates(org, { cutoff: new Date(at.getTime() + 1), after: null, limit: 10 })
    expect(candidates.rows.map(r => r.id)).not.toContain(runId) // already purged
  })
})

it("S3a store: retention attempts, schedules and scope locks", async () => {
  const org = `org-${randomUUID()}`
  const postId = randomUUID()
  const agentId = randomUUID()
  const versionId = randomUUID()
  const runId = randomUUID()
  const at = new Date()
  await db.fresh("INSERT INTO scriptum_posts (organization_id,id,created_by) VALUES ($1,$2,'h')", [org, postId])
  await db.fresh("INSERT INTO scriptum_agents (organization_id,id,key,name,created_by) VALUES ($1,$2,$3,'A','h')", [org, agentId, `a-${agentId}`])
  await db.fresh(`INSERT INTO scriptum_agent_versions (organization_id,id,agent_id,number,instructions,model,autonomy,limits,created_by)
    VALUES ($1,$2,$3,1,'i','{}','propose','{}','h')`, [org, versionId, agentId])
  const decisionId = randomUUID()
  await tx(async t => {
    await t.insertRun(org, {
      id: runId, intentId: `i-${runId}`, intentPayloadHash: "h", delegatorId: "human", delegationId: null,
      agentId, agentVersionId: versionId, agentVersion: "1", capability: {}, limits: {}, skills: [], fixedTools: [], toolDescriptors: [],
      state: "succeeded", endReason: "completed", currentAttempt: 1, taskKind: "revision", postId, sourceLanguage: null,
      targetLanguage: "en", readLanguages: ["en"], taskInput: { kind: "revision", postId, targetLanguage: "en", baseRevisionId: null },
      createdAt: at, startedAt: at, endedAt: at, purgedAt: null, activeMs: 1, activeSince: null, leaseHash: null, leaseExpiresAt: null,
    })
    await t.insertRetentionDecision(org, {
      decisionId, runId, trigger: "automatic", actorId: null, policyVersion: 1, decidedAt: at,
      removeRequired: false, fenceEpoch: null, removeConfirmedAt: null, state: "authorized", completedAt: null,
    })
    const candidate = await t.listRetentionCandidates(org, { cutoff: new Date(at.getTime() + 1), after: null, limit: 10 })
    expect(candidate.rows.map(r => r.id)).toContain(runId)
    expect(candidate.rows.find(r => r.id === runId)?.retentionKey).toMatch(/Z$/)
    const after = { endedAt: candidate.rows.find(r => r.id === runId)!.retentionKey, id: runId }
    expect((await t.listRetentionCandidates(org, { cutoff: new Date(at.getTime() + 1), after, limit: 10 })).rows.map(r => r.id)).not.toContain(runId)

    const attemptId = randomUUID()
    await t.insertRetentionAttempt(org, {
      attemptId, runId, decisionId, attempt: 1, tokenHash: "h".repeat(64), claimedAt: at,
      attemptExpiresAt: new Date(at.getTime() + 60_000), supersededAt: null, doneAt: null,
    })
    expect(await t.getCurrentRetentionAttempt(org, runId, true)).toMatchObject({ attemptId, attempt: 1 })
    expect(await t.getLatestRetentionAttemptNumber(org, runId)).toBe(1)
    expect(await t.supersedeRetentionAttempt(org, attemptId, at)).toBe(true)
    expect(await t.getCurrentRetentionAttempt(org, runId, false)).toBeNull()
    expect(await t.supersedeRetentionAttempt(org, attemptId, at)).toBe(false)
    await t.insertRetentionAttempt(org, {
      attemptId: randomUUID(), runId, decisionId, attempt: 2, tokenHash: "i".repeat(64), claimedAt: at,
      attemptExpiresAt: new Date(at.getTime() + 60_000), supersededAt: null, doneAt: null,
    })
    const second = (await t.getCurrentRetentionAttempt(org, runId, true))!
    expect(await t.completeRetentionAttempt(org, second.attemptId, at)).toBe(true)
    expect(await t.completeRetentionAttempt(org, second.attemptId, at)).toBe(false)

    expect(await t.lockBudgetScope(org, null)).toBeNull()
    const scope = await t.insertBudgetScope(org, null, 500)
    expect(await t.lockBudgetScope(org, null)).toMatchObject({ id: scope.id, limitMicros: 500 })

    const scheduleId = randomUUID()
    const schedule = {
      id: scheduleId, agentId, agentVersionId: versionId, ownerId: "owner", taskInput: { kind: "revision" as const, postId, targetLanguage: "en" },
      taskKind: "revision" as const, postId, sourceLanguage: null, targetLanguage: "en", readLanguages: ["en"],
      intervalMinutes: 15, anchorAt: at, startAt: at, nextRunAt: at, limits: {}, state: "active" as const,
      suspensionReason: null, createdAt: at, updatedAt: at, cancelledAt: null,
    }
    await t.insertAgentSchedule(org, schedule)
    expect(await t.getAgentSchedule(org, scheduleId, "update")).toMatchObject({ id: scheduleId, state: "active" })
    expect((await t.listAgentSchedules(org)).map(s => s.id)).toContain(scheduleId)
    expect(await t.updateAgentSchedule(org, scheduleId, { state: "cancelled", taskInput: null, cancelledAt: at })).toBe(true)
    expect(await t.getAgentSchedule(org, scheduleId, "read")).toMatchObject({ state: "cancelled", taskInput: null })
    await t.insertAgentScheduleResumption(org, { scheduleId, resumedAt: at, resumedBy: "caller" })
    const triggerRun = randomUUID()
    await t.insertRun(org, {
      id: triggerRun, intentId: `i-${triggerRun}`, intentPayloadHash: "h", delegatorId: "owner", delegationId: null,
      agentId, agentVersionId: versionId, agentVersion: "1", capability: {}, limits: {}, skills: [], fixedTools: [], toolDescriptors: [],
      state: "queued", endReason: null, currentAttempt: 0, taskKind: "revision", postId, sourceLanguage: null,
      targetLanguage: "en", readLanguages: ["en"], taskInput: null, createdAt: at, startedAt: null, endedAt: null, purgedAt: null,
      activeMs: 0, activeSince: null, leaseHash: null, leaseExpiresAt: null,
    })
    expect(await t.insertAgentScheduleTrigger(org, { scheduleId, slot: at, runId: triggerRun })).toBe(true)
    expect(await t.insertAgentScheduleTrigger(org, { scheduleId, slot: at, runId: triggerRun })).toBe(false)
  })
})
