import { randomUUID } from "node:crypto"
import { afterAll, beforeAll, expect, it } from "vitest"
import {
  createScriptum, type AgentsRunner, type AgentsStore, type Context, type JsonObject,
  type PolicyAction, type ModelRegistryPort, type ToolRegistryPort,
} from "../src/index.ts"
import { createPostgresStore } from "../src/postgres/index.ts"
import { blocks, createWorld, content, organization, unwrap, type World } from "./support/world.ts"

let world: World
let service!: ReturnType<typeof createScriptum> & AgentsRunner
let models: ModelRegistryPort
let tools: ToolRegistryPort
const modelMap = new Map<string, Awaited<ReturnType<ModelRegistryPort["describe"]>>>()
const toolMap = new Map<string, Awaited<ReturnType<ToolRegistryPort["describe"]>>>()

const unwrapTyped = <T>(result: { ok: true; value: unknown } | { ok: false; error: unknown }) => unwrap(result as { ok: true; value: T } | { ok: false; error: unknown }) as T

const actions: PolicyAction[] = [
  "agent.manage", "agent.read", "agent.run", "run.read", "run.cancel", "run.approve", "run.purge",
  "revision.edit", "revision.read", "translation.request", "source.read", "proposal.read", "proposal.decide",
  "publication.read", "publication.publish", "budget.manage", "budget.read",
]

function grant(ctx: Context) {
  world.policy.grant(ctx.organizationId, `actor:${ctx.actor.id}`, actions, ["en", "pt-BR", "es", "*"])
}

async function setupAgent(ctx: Context, outputs: string[] = ["revision", "translation"]) {
  grant(ctx)
  unwrapTyped<Record<string, unknown>>(await service.setBudget(ctx, { limitMicros: 1_000_000, expectedLimitMicros: null }))
  modelMap.set("quality", {
    provider: "p", modelId: "m", maxOutputTokens: 8_000,
    pricing: { inputMicrosPerMillion: 1_000, outputMicrosPerMillion: 2_000 },
  })
  toolMap.set("host:lookup", { toolId: "host:lookup", source: "host", effect: "read", inputSchema: { type: "object" }, authoring: false })
  const { agentId } = unwrapTyped<{ agentId: string }>(await service.createAgent(ctx, { key: `agent-${randomUUID()}`, name: "Agent" }))
  const v1 = unwrapTyped<{ agentVersionId: string; number: number }>(await service.createAgentVersion(ctx, {
    agentId, expectedLatestNumber: 0, instructions: "Write", skillVersionIds: [],
    model: { capability: "quality" }, tools: ["host:lookup", "propose_revision"], autonomy: "propose",
    outputs: outputs as ("revision" | "translation")[], limits: { maxSteps: 5, maxOutputTokens: 4_000 },
  }))
  unwrapTyped<Record<string, unknown>>(await service.activateAgentVersion(ctx, { agentId, agentVersionId: v1.agentVersionId, expectedCurrentVersionId: null }))
  return { agentId, agentVersionId: v1.agentVersionId }
}

beforeAll(async () => {
  models = { async describe({ capability }) { return modelMap.get(capability) ?? null } }
  tools = { async describe({ toolId }) { return toolMap.get(toolId) ?? null } }
  world = await createWorld(1, { agents: { enabled: true, models, tools } })
  service = world.instances[0] as typeof service
})
afterAll(async () => { await world?.close() })

it("S3a runs: startRun freezes revision task, idempotency, limits and budget check; catalog runs", async () => {
  const org = organization(world)
  const ctx = org.editor
  const { agentId, agentVersionId } = await setupAgent(ctx)
  const { postId, revisionId } = unwrapTyped<{ postId: string; revisionId: string }>(await service.createPost(ctx, { language: "en", ...content("Post", "post") }))
  // No budget for a new organization: startRun refuses.
  const fresh = organization(world)
  grant(fresh.editor)
  modelMap.set("quality", {
    provider: "p", modelId: "m", maxOutputTokens: 8_000,
    pricing: { inputMicrosPerMillion: 1_000, outputMicrosPerMillion: 2_000 },
  })
  const freshAgent = unwrapTyped<{ agentId: string }>(await service.createAgent(fresh.editor, { key: `no-budget-${randomUUID()}`, name: "A" }))
  const freshVersion = unwrapTyped<{ agentVersionId: string }>(await service.createAgentVersion(fresh.editor, {
    agentId: freshAgent.agentId, expectedLatestNumber: 0, instructions: "i", skillVersionIds: [],
    model: { capability: "quality" }, tools: [], autonomy: "propose", outputs: ["revision"],
  }))
  unwrapTyped<Record<string, unknown>>(await service.activateAgentVersion(fresh.editor, { agentId: freshAgent.agentId, agentVersionId: freshVersion.agentVersionId, expectedCurrentVersionId: null }))
  const freshPost = unwrapTyped<{ postId: string; revisionId: string }>(await service.createPost(fresh.editor, { language: "en", ...content("P", "p") }))
  expect(await service.startRun(fresh.editor, {
    agentId: freshAgent.agentId, intentId: "i1",
    task: { kind: "revision", postId: freshPost.postId, targetLanguage: "en", baseRevisionId: freshPost.revisionId },
  })).toMatchObject({ ok: false, error: { code: "conflict", reason: "budget_unconfigured" } })

  const input = {
    agentId, intentId: "intent-1",
    task: { kind: "revision" as const, postId, targetLanguage: "en", baseRevisionId: revisionId },
    limits: { maxSteps: 3 },
  }
  const created = unwrapTyped<{ runId: string; state: string; agentId: string; agentVersionId: string }>(await service.startRun(ctx, input))
  expect(created).toMatchObject({ state: "queued", agentId, agentVersionId })
  // Reordered and omitted version replay converge; different payload conflicts.
  const replay = unwrapTyped<{ runId: string }>(await service.startRun(ctx, {
    task: input.task, limits: input.limits, intentId: input.intentId, agentId,
  }))
  expect(replay.runId).toBe(created.runId)
  expect(await service.startRun(ctx, { ...input, limits: { maxSteps: 4 } })).toMatchObject({ ok: false, error: { code: "key_conflict" } })
  expect(await service.startRun(ctx, { ...input, intentId: "intent-2", limits: { retentionDays: 1 } })).toMatchObject({ ok: false, error: { code: "invalid_input" } })
  expect(await service.startRun(ctx, { ...input, intentId: "intent-3", limits: { maxSteps: 6 } })).toMatchObject({ ok: false, error: { code: "invalid_input" } })
  // Bad revision ID gives identical invalid_input path.
  expect(await service.startRun(ctx, {
    agentId, intentId: "bad-rev",
    task: { kind: "revision", postId, targetLanguage: "en", baseRevisionId: randomUUID() },
  })).toMatchObject({ ok: false, error: { code: "invalid_input", issues: [{ path: "task.baseRevisionId" }] } })
  expect(await service.startRun(ctx, {
    agentId, intentId: "missing-post",
    task: { kind: "revision", postId: randomUUID(), targetLanguage: "en", baseRevisionId: null },
  })).toMatchObject({ ok: false, error: { code: "not_found" } })

  const run = unwrapTyped<Record<string, unknown>>(await service.getRun(ctx, { runId: created.runId }))
  expect(Object.keys(run).sort()).toEqual([
    "agentId", "agentVersion", "agentVersionId", "approvals", "arguments", "attempts", "capability",
    "costMicros", "createdAt", "endReason", "endedAt", "hidden", "limits", "proposals", "purgedAt",
    "runId", "startedAt", "state", "steps", "taskInput", "toolCalls", "usage",
  ])
  expect(run).toMatchObject({
    state: "queued", hidden: false, taskInput: input.task, limits: { maxSteps: 3, maxOutputTokens: 4_000 },
    attempts: [], steps: [], usage: null, costMicros: 0, toolCalls: [], approvals: [], proposals: [],
  })
  expect((run.arguments as unknown)).toBeNull()
  const listed = unwrapTyped<{ items: Record<string, unknown>[]; cursor: string | null }>(await service.listRuns(ctx, { limit: 10 }))
  const summary = listed.items.find(item => item.runId === created.runId)!
  expect(Object.keys(summary).sort()).toEqual([
    "agentId", "agentVersion", "agentVersionId", "costMicros", "counters", "endReason", "purgedAt",
    "runId", "state", "usage",
  ])
  expect(summary.counters).toEqual({ attempts: 0, steps: 0, toolCalls: 0, approvals: 0, proposals: 0 })
  expect(listed.cursor).toBeNull()
})

it("S3a runs: archive blocks startRun, cancel serializes, getRun visibility honors task reads and listRuns omits denied", async () => {
  const org = organization(world)
  const ctx = org.editor
  const { agentId, agentVersionId } = await setupAgent(ctx)
  const { postId, revisionId } = unwrapTyped<{ postId: string; revisionId: string }>(await service.createPost(ctx, { language: "en", ...content("Post2", "post2") }))
  const created = unwrapTyped<{ runId: string }>(await service.startRun(ctx, {
    agentId, intentId: "cancel-1",
    task: { kind: "revision", postId, targetLanguage: "en", baseRevisionId: revisionId, readLanguages: ["en", "pt-BR"] },
  }))
  // A reader with only run.read sees metadata but not content.
  const reader: Context = { organizationId: org.id, actor: { id: `reader-${randomUUID()}`, kind: "human" } }
  world.policy.grant(org.id, `actor:${reader.actor.id}`, ["run.read"], ["en"])
  const redacted = unwrapTyped<Record<string, unknown>>(await service.getRun(reader, { runId: created.runId }))
  expect(redacted).toMatchObject({ taskInput: null, hidden: true, arguments: null })
  // Missing task read hides content; wrong language omits from listRuns.
  world.policy.grant(org.id, `actor:${reader.actor.id}`, ["revision.read"], ["en"])
  const partly = unwrapTyped<Record<string, unknown>>(await service.getRun(reader, { runId: created.runId }))
  expect(partly).toMatchObject({ taskInput: null, hidden: true })
  const readerPt: Context = { organizationId: org.id, actor: { id: `reader2-${randomUUID()}`, kind: "human" } }
  world.policy.grant(org.id, `actor:${readerPt.actor.id}`, ["run.read"], ["pt-BR"])
  const listed = unwrapTyped<{ items: Record<string, unknown>[] }>(await service.listRuns(readerPt, { limit: 10 }))
  expect(listed.items.map(item => item.runId)).not.toContain(created.runId)

  expect(unwrapTyped<Record<string, unknown>>(await service.cancelRun(ctx, { runId: created.runId }))).toEqual({ runId: created.runId, state: "cancelled" })
  expect(await service.cancelRun(ctx, { runId: created.runId })).toMatchObject({ ok: false, error: { code: "conflict", reason: "cancelled" } })
  expect(unwrapTyped<Record<string, unknown>>(await service.getRun(ctx, { runId: created.runId }))).toMatchObject({ state: "cancelled", endReason: "cancelled" })
  // Archive blocks new runs.
  unwrapTyped<Record<string, unknown>>(await service.archiveAgent(ctx, { agentId, expectedCurrentVersionId: agentVersionId }))
  expect(await service.activateAgentVersion(ctx, { agentId, agentVersionId, expectedCurrentVersionId: agentVersionId }))
    .toMatchObject({ ok: false, error: { code: "conflict", reason: "agent_archived" } })
  expect(await service.startRun(ctx, {
    agentId, intentId: "after-archive",
    task: { kind: "revision", postId, targetLanguage: "en", baseRevisionId: revisionId },
  })).toMatchObject({ ok: false, error: { code: "conflict", reason: "agent_archived" } })
})

it("S3a runs: approval actionability, arguments hidden by task reads, decision and queueing", async () => {
  const org = organization(world)
  const ctx = org.editor
  const { agentId, agentVersionId } = await setupAgent(ctx)
  const { postId, revisionId } = unwrapTyped<{ postId: string; revisionId: string }>(await service.createPost(ctx, { language: "en", ...content("Post3", "post3") }))
  const run = unwrapTyped<{ runId: string }>(await service.startRun(ctx, {
    agentId, intentId: "approval-1",
    task: { kind: "revision", postId, targetLanguage: "en", baseRevisionId: revisionId },
  }))
  const store = createPostgresStore({ pool: world.db.pool() }) as StoreWithAgents
  const approvalId = randomUUID()
  await store.transaction(async tx => {
    await tx.insertRunToolCall(org.id, run.runId, {
      toolCallId: "call-1", tool: "host:lookup", argsHash: "a".repeat(64), situation: "pending", status: null, bytes: null,
    })
    await tx.insertApproval(org.id, {
      id: approvalId, runId: run.runId, toolCallId: "call-1", tool: "host:lookup", effect: "external",
      arguments: { q: "secret" }, state: "pending", decidedBy: null, decidedAt: null,
      expiresAt: new Date(Date.now() + 60_000), createdAt: new Date(),
    })
  })
  const before = unwrapTyped<Record<string, unknown>>(await service.getRun(ctx, { runId: run.runId }))
  const approvalsBefore = before.approvals as Record<string, unknown>[]
  expect(approvalsBefore[0]).toMatchObject({ approvalId, actionable: false, state: "pending" })
  expect(await service.decideApproval(ctx, { approvalId, decision: "approved" })).toMatchObject({
    ok: false, error: { code: "conflict", reason: "not_awaiting_approval" },
  })
  // Move run to awaiting_approval directly (worker settleStep is out of this milestone).
  await store.transaction(async tx => {
    await tx.updateRun(org.id, run.runId, { state: "awaiting_approval" })
  })
  const approver: Context = { organizationId: org.id, actor: { id: `approver-${randomUUID()}`, kind: "human" } }
  world.policy.grant(org.id, `actor:${approver.actor.id}`, ["run.read", "run.approve"], ["en"])
  const noTaskReads = unwrapTyped<Record<string, unknown>>(await service.getRun(approver, { runId: run.runId }))
  expect((noTaskReads.approvals as Record<string, unknown>[])[0]).toMatchObject({
    actionable: true, arguments: null, hidden: true,
  })
  expect(await service.decideApproval(approver, { approvalId, decision: "denied" })).toMatchObject({
    ok: false, error: { code: "access_denied" },
  })
  world.policy.grant(org.id, `actor:${approver.actor.id}`, ["revision.read"], ["en"])
  const visible = unwrapTyped<Record<string, unknown>>(await service.getRun(approver, { runId: run.runId }))
  expect((visible.approvals as Record<string, unknown>[])[0]).toMatchObject({
    actionable: true, arguments: { q: "secret" }, hidden: false,
  })
  expect(unwrapTyped<Record<string, unknown>>(await service.decideApproval(approver, { approvalId, decision: "approved" }))).toEqual({
    approvalId, state: "approved",
  })
  const after = unwrapTyped<Record<string, unknown>>(await service.getRun(ctx, { runId: run.runId }))
  expect(after).toMatchObject({ state: "queued" })
  expect((after.approvals as Record<string, unknown>[])[0]).toMatchObject({ state: "approved", actionable: false })
  expect(await service.decideApproval(approver, { approvalId, decision: "denied" })).toMatchObject({
    ok: false, error: { code: "conflict" },
  })
})

type StoreWithAgents = AgentsStore
