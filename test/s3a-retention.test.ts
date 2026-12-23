import { randomUUID } from "node:crypto"
import { afterAll, beforeAll, expect, it } from "vitest"
import {
  createScriptum, type AgentsRunner, type AgentProposalRecord, type AgentsStore, type AgentsStoreTransaction,
  type Context, type ModelRegistryPort, type PolicyAction, type RunMemoryPort, type ToolRegistryPort,
} from "../src/index.ts"
import { createPostgresStore } from "../src/postgres/index.ts"
import { blocks, content, createWorld, organization, unwrap, type World } from "./support/world.ts"

const unwrapTyped = <T>(result: { ok: true; value: unknown } | { ok: false; error: unknown }) =>
  unwrap(result as { ok: true; value: T } | { ok: false; error: unknown }) as T

let world: World
let service!: ReturnType<typeof createScriptum> & AgentsRunner
let store!: AgentsStore
const models: ModelRegistryPort = {
  async describe() {
    return { provider: "p", modelId: "m", maxOutputTokens: 8_000, pricing: { inputMicrosPerMillion: 0, outputMicrosPerMillion: 0 } }
  },
}
const tools: ToolRegistryPort = { async describe() { return null } }
const clock = {
  current: new Date("2026-01-15T10:00:00.000Z"),
  now() { return new Date(this.current) },
}
const removeCalls: { organizationId: string; runId: string; fenceEpoch: number; at: number }[] = []
let removeFailure: Error | null = null
let removeBlock: Promise<void> | null = null
/** Resolves when the host storage receives the next removal. */
let removing = Promise.withResolvers<void>()
const memory: RunMemoryPort = {
  async fence() {},
  async load() { return null },
  async save() {},
  async remove(input) {
    removeCalls.push({ ...input, at: Date.now() })
    removing.resolve()
    if (removeBlock) await removeBlock
    if (removeFailure) throw removeFailure
  },
}

const actions: PolicyAction[] = [
  "agent.manage", "agent.read", "agent.run", "run.read", "run.cancel", "run.approve", "run.purge",
  "revision.edit", "revision.read", "translation.request", "source.read", "proposal.read", "proposal.decide",
  "budget.manage", "budget.read",
]

function grant(ctx: Context) {
  world.policy.grant(ctx.organizationId, `actor:${ctx.actor.id}`, actions, ["en", "pt-BR", "es", "*"])
}

async function setupRun(ctx: Context, extra: Record<string, unknown> = {}) {
  grant(ctx)
  const currentBudget = unwrapTyped<{ limitMicros: number | null }>(await service.getBudget(ctx, { period: clock.current.toISOString().slice(0, 7) }))
  if (currentBudget.limitMicros === null) {
    unwrapTyped(await service.setBudget(ctx, { limitMicros: 1_000_000, expectedLimitMicros: null }))
  }
  const { agentId } = unwrapTyped<{ agentId: string }>(await service.createAgent(ctx, { key: `a-${randomUUID()}`, name: "A" }))
  const version = unwrapTyped<{ agentVersionId: string }>(await service.createAgentVersion(ctx, {
    agentId, expectedLatestNumber: 0, instructions: "i", skillVersionIds: [], model: { capability: "none" },
    tools: [], autonomy: "propose", outputs: ["revision", "translation"],
  }))
  unwrapTyped(await service.activateAgentVersion(ctx, { agentId, agentVersionId: version.agentVersionId, expectedCurrentVersionId: null }))
  const { postId, revisionId } = unwrapTyped<{ postId: string; revisionId: string }>(
    await service.createPost(ctx, { language: "en", ...content("Ret", `ret-${randomUUID()}`) }),
  )
  const run = unwrapTyped<{ runId: string }>(await service.startRun(ctx, {
    agentId, intentId: `i-${randomUUID()}`,
    task: { kind: "revision", postId, targetLanguage: "en", baseRevisionId: revisionId, ...extra },
  }))
  return { agentId, agentVersionId: version.agentVersionId, postId, revisionId, runId: run.runId }
}

async function finalizeRun(org: string, runId: string, endedAt = clock.current, state: "failed" | "succeeded" | "cancelled" = "failed") {
  await store.transaction(tx => tx.updateRun(org, runId, {
    state, endReason: state === "succeeded" ? "completed" : state === "cancelled" ? "cancelled" : "worker_failed",
    endedAt, leaseHash: null, leaseExpiresAt: null,
  }))
}

beforeAll(async () => {
  world = await createWorld(1, {
    clock,
    agents: { enabled: true, models, tools, memory },
  })
  service = world.instances[0] as typeof service
  store = createPostgresStore({ pool: world.db.pool() }) as AgentsStore
})
afterAll(async () => {
  expect(world.lockViolations).toEqual([])
  await world?.close()
})

it("S3a retention: purgeRun clears content once after durable decision, keeps proposals, and is idempotent", async () => {
  const org = organization(world)
  const ctx = org.editor
  const { runId, postId, revisionId, agentId, agentVersionId } = await setupRun(ctx)
  await finalizeRun(org.id, runId)
  // Seed approval arguments and a run proposal that must survive.
  const proposal: AgentProposalRecord = {
    id: randomUUID(), kind: "revision", operationId: null, postId, sourceLanguage: null, sourceRevisionId: null,
    targetLanguage: "en", targetBaseRevisionId: revisionId, agentVersion: "1", agentId, agentVersionId, runId,
    toolCallId: "call-ret", executorId: "exec", state: "pending", mediaKeys: null,
    result: { ...content("Keep", "keep") }, usage: null, decidedBy: null, acceptedRevisionId: null,
  }
  await store.transaction(async tx => {
    await tx.insertRunToolCall(org.id, runId, {
      toolCallId: "call-ret", stepIndex: 0, tool: "host:x", argsHash: "a".repeat(64), situation: "allowed", status: null, bytes: null,
    })
    await tx.insertApproval(org.id, {
      id: randomUUID(), runId, toolCallId: "call-ret", tool: "host:x", effect: "external",
      arguments: { secret: "value" }, state: "pending", decidedBy: null, decidedAt: null,
      expiresAt: new Date(clock.current.getTime() + 60_000), createdAt: clock.current,
    })
    await tx.insertAgentProposal(org.id, proposal)
    await tx.updateRunMemoryRequired(org.id, runId, true)
  })
  removeCalls.length = 0
  const result = unwrapTyped<Record<string, unknown>>(await service.purgeRun(ctx, { runId }))
  expect(result).toEqual({ runId, purged: true, alreadyPurged: false })
  expect(removeCalls).toHaveLength(1)
  expect(removeCalls[0]).toMatchObject({ organizationId: org.id, runId, fenceEpoch: 1 })
  // Decision was durable before remove; remove happens outside a transaction.
  const decision = await store.transaction(tx => tx.getRetentionDecision(org.id, runId, false))
  expect(decision).toMatchObject({ trigger: "manual", actorId: ctx.actor.id, state: "completed", removeRequired: true, fenceEpoch: 1 })
  expect(decision?.removeConfirmedAt).toBeInstanceOf(Date)
  const run = unwrapTyped<Record<string, unknown>>(await service.getRun(ctx, { runId }))
  expect(run).toMatchObject({ taskInput: null, hidden: true, purgedAt: expect.any(Date) })
  // Proposal untouched and still decidable.
  const storedProposal = await store.transaction(tx => tx.getAgentProposal(org.id, proposal.id, false))
  expect(storedProposal?.result).toEqual(proposal.result)
  expect(await service.acceptProposal(ctx, { proposalId: proposal.id })).toMatchObject({ ok: true })
  expect((await store.transaction(tx => tx.getAgentProposal(org.id, proposal.id, false)))?.state).toBe("accepted")
  const events = unwrapTyped<{ events: { type: string }[] }>(await service.listEvents({ organizationId: org.id, after: null, limit: 100 }))
  expect(events.events.filter(event => event.type === "run.purged")).toHaveLength(1)
  // Idempotent repeat reauthorizes but does not remove/emit again.
  removeCalls.length = 0
  expect(unwrapTyped(await service.purgeRun(ctx, { runId }))).toEqual({ runId, purged: true, alreadyPurged: true })
  expect(removeCalls).toHaveLength(0)
  const events2 = unwrapTyped<{ events: { type: string }[] }>(await service.listEvents({ organizationId: org.id, after: null, limit: 100 }))
  expect(events2.events.filter(event => event.type === "run.purged")).toHaveLength(1)
  // Delegated and unknown run are rejected.
  expect(await service.purgeRun(org.executor, { runId })).toMatchObject({ ok: false, error: { code: "access_denied" } })
  expect(await service.purgeRun(ctx, { runId: randomUUID() })).toMatchObject({ ok: false, error: { code: "not_found" } })
})

it("S3a retention: preserved scope columns authorize getRun/listRuns/purgeRun before and after purge", async () => {
  const org = organization(world)
  const ctx = org.editor
  const { runId, revisionId, postId } = await setupRun(ctx, { readLanguages: ["en", "pt-BR"] })
  await finalizeRun(org.id, runId)
  const reader: Context = { organizationId: org.id, actor: { id: `scope-${randomUUID()}`, kind: "human" } }
  world.policy.grant(org.id, `actor:${reader.actor.id}`, ["run.read", "revision.read", "run.purge"], ["en", "pt-BR"])
  const callsBefore: string[] = []
  const origAuthorize = world.policy.authorize.bind(world.policy)
  world.policy.authorize = request => { callsBefore.push(`${request.action}:${request.language}`); return origAuthorize(request) }
  const before = unwrapTyped<Record<string, unknown>>(await service.getRun(reader, { runId }))
  expect(before.taskInput).toEqual({ kind: "revision", postId, targetLanguage: "en", baseRevisionId: revisionId, readLanguages: ["en", "pt-BR"] })
  unwrapTyped(await service.purgeRun(reader, { runId }))
  callsBefore.length = 0
  const after = unwrapTyped<Record<string, unknown>>(await service.getRun(reader, { runId }))
  expect(after).toMatchObject({ taskInput: null, hidden: true })
  expect(callsBefore).toEqual(expect.arrayContaining(["run.read:en", "revision.read:en", "revision.read:pt-BR"]))
  const area = unwrapTyped<{ items: Record<string, unknown>[] }>(await service.listRuns(reader, { limit: 10 }))
  expect(area.items.map(item => item.runId)).toContain(runId)
  const noRead: Context = { organizationId: org.id, actor: { id: `noread-${randomUUID()}`, kind: "human" } }
  world.policy.grant(org.id, `actor:${noRead.actor.id}`, ["run.read"], ["pt-BR"])
  const omitted = unwrapTyped<{ items: Record<string, unknown>[] }>(await service.listRuns(noRead, { limit: 10 }))
  expect(omitted.items.map(item => item.runId)).not.toContain(runId)
  // Column scope is immutable in SQL.
  await expect(world.db.fresh("UPDATE scriptum_runs SET read_languages=ARRAY['pt-BR'] WHERE organization_id=$1 AND id=$2", [org.id, runId]))
    .rejects.toThrow(/immutable/)
})

it("S3a retention: runDataRetention waits 30 days, seals memory, records automatic decision, and supports cursor rotation", async () => {
  const org = organization(world)
  const ctx = org.editor
  const first = await setupRun(ctx)
  const second = await setupRun(ctx)
  clock.current = new Date("2026-02-01T00:00:00.000Z")
  await finalizeRun(org.id, first.runId, clock.current)
  await finalizeRun(org.id, second.runId, new Date(clock.current.getTime() + 1))
  await store.transaction(tx => tx.updateRunMemoryRequired(org.id, first.runId, true))
  // 29 days: not eligible yet.
  clock.current = new Date("2026-03-02T00:00:00.000Z") // 29 days after Feb 1
  const early = unwrapTyped<{ purged: number; skipped: number; cursor: string | null }>(
    await service.runDataRetention({ organizationId: org.id, limit: 10 }),
  )
  expect(early.purged).toBe(0)
  expect(await store.transaction(tx => tx.getRetentionDecision(org.id, first.runId, false))).toBeNull()
  // Both runs are eligible; limit 1 processes only the first and returns a cursor.
  clock.current = new Date("2026-03-04T00:00:00.000Z")
  removeCalls.length = 0
  const batch1 = unwrapTyped<{ purged: number; deferred: number; skipped: number; unavailable: number; internal_error: number; cursor: string | null }>(
    await service.runDataRetention({ organizationId: org.id, limit: 1 }),
  )
  expect(batch1.purged).toBe(1)
  expect(batch1.cursor).not.toBeNull()
  expect(removeCalls).toHaveLength(1)
  const decision = await store.transaction(tx => tx.getRetentionDecision(org.id, first.runId, false))
  expect(decision).toMatchObject({ trigger: "automatic", actorId: null, state: "completed", removeRequired: true, fenceEpoch: 1 })
  // Advance clock so second is eligible; continue with returned cursor.
  clock.current = new Date(clock.current.getTime() + 2)
  const batch2 = unwrapTyped<{ purged: number; cursor: string | null }>(
    await service.runDataRetention({ organizationId: org.id, limit: 1, cursor: batch1.cursor }),
  )
  expect(batch2.purged).toBe(1)
  expect(batch2.cursor).toBeNull()
})

it("S3a retention: insecure removal is unavailable; host recovery works after revocation and expiry; active attempt defers", async () => {
  const org = organization(world)
  const ctx = org.editor
  const { runId } = await setupRun(ctx)
  clock.current = new Date("2026-03-10T00:00:00.000Z")
  await finalizeRun(org.id, runId, new Date("2026-03-01T00:00:00.000Z"))
  await store.transaction(tx => tx.updateRunMemoryRequired(org.id, runId, true))
  removeFailure = new Error("host down")
  removeCalls.length = 0
  expect(await service.purgeRun(ctx, { runId })).toMatchObject({ ok: false, error: { code: "unavailable", retryable: true } })
  expect(removeCalls).toHaveLength(1)
  let decision = await store.transaction(tx => tx.getRetentionDecision(org.id, runId, false))
  expect(decision).toMatchObject({ state: "authorized", removeConfirmedAt: null })
  const runAfterFail = await store.transaction(tx => tx.getRun(org.id, runId, "read"))
  expect(runAfterFail?.purgedAt).toBeNull()
  // Active attempt: retention defers and recover is unavailable; purge conflicts on claim.
  const batch = unwrapTyped<{ deferred: number; unavailable: number }>(await service.runDataRetention({ organizationId: org.id, limit: 10 }))
  expect(batch).toMatchObject({ deferred: 1, unavailable: 0 })
  expect(await service.recoverRetention({ organizationId: org.id, runId })).toMatchObject({ ok: false, error: { code: "unavailable" } })
  expect(await service.purgeRun(ctx, { runId })).toMatchObject({ ok: false, error: { code: "conflict", reason: "claim" } })
  // Revoke the human actor and expire the attempt; host recovery does not depend on the revoked actor.
  await world.policy.revoke(org.id, `actor:${ctx.actor.id}`, ["run.purge"], ["en", "*"])
  clock.current = new Date(clock.current.getTime() + 61_000)
  removeFailure = null
  removeCalls.length = 0
  expect(unwrapTyped(await service.recoverRetention({ organizationId: org.id, runId }))).toEqual({
    runId, purged: true, alreadyPurged: false,
  })
  expect(removeCalls).toHaveLength(1)
  decision = await store.transaction(tx => tx.getRetentionDecision(org.id, runId, false))
  expect(decision?.state).toBe("completed")
  // Unknown org/run -> not_found; already purged -> alreadyPurged.
  expect(await service.recoverRetention({ organizationId: randomUUID(), runId })).toMatchObject({ ok: false, error: { code: "not_found" } })
  expect(unwrapTyped(await service.recoverRetention({ organizationId: org.id, runId }))).toEqual({
    runId, purged: true, alreadyPurged: true,
  })
})

it("S3a retention: slow remove survives revocation without locks; concurrent attempt swap writes once", async () => {
  const org = organization(world)
  const ctx = org.editor
  const { runId } = await setupRun(ctx)
  clock.current = new Date("2026-05-10T00:00:00.000Z")
  await finalizeRun(org.id, runId, new Date("2026-05-01T00:00:00.000Z"))
  await store.transaction(tx => tx.updateRunMemoryRequired(org.id, runId, true))
  removeFailure = null
  removeCalls.length = 0
  let release!: () => void
  removeBlock = new Promise<void>(resolve => { release = resolve })
  removing = Promise.withResolvers()
  const purge = service.purgeRun(ctx, { runId })
  await removing.promise
  expect(removeCalls).toHaveLength(1)
  // Decision is durable before remove; run is not purged yet. A read does not block.
  const whileRemoving = await service.getRun(ctx, { runId })
  expect(whileRemoving).toMatchObject({ ok: true })
  const decisionDuring = await store.transaction(tx => tx.getRetentionDecision(org.id, runId, false))
  expect(decisionDuring).toMatchObject({ state: "authorized", removeConfirmedAt: null })
  const runDuring = await store.transaction(tx => tx.getRun(org.id, runId, "read"))
  expect(runDuring?.purgedAt).toBeNull()
  // Expire the attempt and revoke the actor while the host remove is in flight.
  clock.current = new Date(clock.current.getTime() + 61_000)
  await world.policy.revoke(org.id, `actor:${ctx.actor.id}`, ["run.purge"], ["en", "*"])
  release()
  removeBlock = null
  expect(unwrapTyped(await purge)).toEqual({ runId, purged: true, alreadyPurged: false })
  expect(removeCalls).toHaveLength(1)
  const decisionAfter = await store.transaction(tx => tx.getRetentionDecision(org.id, runId, false))
  expect(decisionAfter).toMatchObject({ state: "completed" })
  expect(decisionAfter?.removeConfirmedAt).toBeInstanceOf(Date)
  const events = unwrapTyped<{ events: { type: string }[] }>(
    await service.listEvents({ organizationId: org.id, after: null, limit: 100 }),
  ).events
  expect(events.filter(e => e.type === "run.purged")).toHaveLength(1)

  // Concurrent attempt swap: A blocks in remove; B supersedes the expired attempt, removes and finalizes.
  const second = await setupRun(ctx)
  await finalizeRun(org.id, second.runId, new Date(clock.current.getTime() - 24 * 3600_000))
  await store.transaction(tx => tx.updateRunMemoryRequired(org.id, second.runId, true))
  let blockA!: () => void
  removeBlock = new Promise<void>(resolve => { blockA = resolve })
  removeCalls.length = 0
  removing = Promise.withResolvers()
  const purgeA = service.purgeRun(org.editor, { runId: second.runId })
  await removing.promise
  expect(removeCalls).toHaveLength(1)
  clock.current = new Date(clock.current.getTime() + 61_000)
  const secondRemoves: unknown[] = []
  const memory2: RunMemoryPort = {
    async fence() {}, async load() { return null }, async save() {},
    async remove(input) { secondRemoves.push(input) },
  }
  const instance2 = createScriptum({
    store: createPostgresStore({ pool: world.db.pool() }), policy: world.policy, blocks, languages: ["en", "pt-BR", "es"],
    clock, agents: { enabled: false, memory: memory2 },
  })
  const recovered = unwrapTyped(await instance2.recoverRetention({ organizationId: org.id, runId: second.runId }))
  expect(recovered).toEqual({ runId: second.runId, purged: true, alreadyPurged: false })
  expect(secondRemoves).toHaveLength(1)
  // Now A returns successfully from remove but was superseded: it writes nothing.
  blockA()
  removeBlock = null
  await purgeA
  expect(removeCalls).toHaveLength(1)
  const decision2 = await store.transaction(tx => tx.getRetentionDecision(org.id, second.runId, false))
  expect(decision2).toMatchObject({ state: "completed" })
  const events2 = unwrapTyped<{ events: { type: string; data: Record<string, unknown> }[] }>(
    await service.listEvents({ organizationId: org.id, after: null, limit: 100 }),
  ).events
  expect(events2.filter(e => e.type === "run.purged" && e.data.runId === second.runId)).toHaveLength(1)
}, 30_000)
