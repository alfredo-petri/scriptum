import { randomUUID } from "node:crypto"
import { afterAll, beforeAll, expect, it } from "vitest"
import {
  createScriptum, type AgentsRunner, type AgentProposalRecord, type AgentsStore, type Context,
  type ModelRegistryPort, type PolicyAction, type ToolRegistryPort,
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
    return { provider: "p", modelId: "m", maxOutputTokens: 8_000, pricing: { inputMicrosPerMillion: 1000, outputMicrosPerMillion: 2000 } }
  },
}
const tools: ToolRegistryPort = { async describe() { return null } }
const actions: PolicyAction[] = [
  "agent.manage", "agent.read", "agent.run", "run.read", "run.cancel", "run.approve", "run.purge",
  "revision.edit", "revision.read", "translation.request", "source.read", "proposal.read", "proposal.decide",
  "budget.manage", "budget.read",
]

function grant(ctx: Context, extra: PolicyAction[] = [], langs = ["en", "pt-BR", "es", "*"]) {
  world.policy.grant(ctx.organizationId, `actor:${ctx.actor.id}`, [...actions, ...extra], langs)
}

async function setup(ctx: Context, taskKind: "revision" | "translation") {
  grant(ctx)
  unwrapTyped(await service.setBudget(ctx, { limitMicros: 1_000_000, expectedLimitMicros: null }))
  const { agentId } = unwrapTyped<{ agentId: string }>(await service.createAgent(ctx, { key: `a-${randomUUID()}`, name: "A" }))
  const version = unwrapTyped<{ agentVersionId: string }>(await service.createAgentVersion(ctx, {
    agentId, expectedLatestNumber: 0, instructions: "i", skillVersionIds: [], model: { capability: "none" },
    tools: [], autonomy: "propose", outputs: ["translation", "revision"],
  }))
  unwrapTyped(await service.activateAgentVersion(ctx, { agentId, agentVersionId: version.agentVersionId, expectedCurrentVersionId: null }))
  const en = unwrapTyped<{ postId: string; revisionId: string }>(await service.createPost(ctx, { language: "en", ...content("P", `p-${randomUUID()}`) }))
  const pt = unwrapTyped<{ revisionId: string }>(await service.saveDraft(ctx, {
    postId: en.postId, language: "pt-BR", expectedRevisionId: null, ...content("P pt", `pt-${randomUUID()}`),
  }))
  const run = unwrapTyped<{ runId: string }>(await service.startRun(ctx, taskKind === "revision"
    ? { agentId, intentId: `i-${randomUUID()}`, task: { kind: "revision", postId: en.postId, targetLanguage: "en", baseRevisionId: en.revisionId } }
    : {
        agentId, intentId: `i-${randomUUID()}`,
        task: { kind: "translation", postId: en.postId, sourceLanguage: "en", sourceRevisionId: en.revisionId, targetLanguage: "pt-BR", targetBaseRevisionId: pt.revisionId },
      }))
  return { agentId, agentVersionId: version.agentVersionId, postId: en.postId, enRevisionId: en.revisionId, ptRevisionId: pt.revisionId, runId: run.runId }
}

beforeAll(async () => {
  world = await createWorld(1, { agents: { enabled: true, models, tools } })
  service = world.instances[0] as typeof service
  store = createPostgresStore({ pool: world.db.pool() }) as AgentsStore
})
afterAll(async () => {
  expect(world.lockViolations).toEqual([])
  await world?.close()
})

it("S3a proposals: revision run proposals read/decision views have exact keys and keep result on decision", async () => {
  const org = organization(world)
  const ctx = org.editor
  const f = await setup(ctx, "revision")
  const proposal: AgentProposalRecord = {
    id: randomUUID(), kind: "revision", operationId: null, postId: f.postId, sourceLanguage: null, sourceRevisionId: null,
    targetLanguage: "en", targetBaseRevisionId: f.enRevisionId, agentVersion: "1", agentId: f.agentId, agentVersionId: f.agentVersionId,
    runId: f.runId, toolCallId: "call-r", executorId: "exec", state: "pending", mediaKeys: [],
    result: content("Revisionado", "revisionado"), usage: null, decidedBy: null, acceptedRevisionId: null,
  }
  await store.transaction(async tx => {
    await tx.insertRunToolCall(org.id, f.runId, { toolCallId: "call-r", stepIndex: 0, tool: "propose_revision", argsHash: "a".repeat(64), situation: "executed", status: null, bytes: null })
    await tx.insertAgentProposal(org.id, proposal)
  })
  const view = unwrapTyped<Record<string, unknown>>(await service.getProposal(ctx, { proposalId: proposal.id }))
  expect(Object.keys(view).sort()).toEqual([
    "acceptedRevisionId", "agentId", "agentVersion", "agentVersionId", "decidedBy", "kind", "postId",
    "proposalId", "result", "runId", "state", "targetBaseRevisionId", "targetLanguage", "usage",
  ])
  expect(view).toMatchObject({ kind: "revision", runId: f.runId, usage: null, agentId: f.agentId, agentVersionId: f.agentVersionId })
  expect(view).not.toHaveProperty("operationId")
  expect(view).not.toHaveProperty("executorId")
  expect(view).not.toHaveProperty("toolCallId")
  expect(view).not.toHaveProperty("taskInput")
  const accepted = unwrapTyped<{ revisionId: string; mediaKeys: string[] }>(await service.acceptProposal(ctx, { proposalId: proposal.id }))
  expect(accepted.revisionId).toBeTruthy()
  const after = unwrapTyped<Record<string, unknown>>(await service.getProposal(ctx, { proposalId: proposal.id }))
  expect(after).toMatchObject({ state: "accepted", acceptedRevisionId: accepted.revisionId, result: proposal.result })
  // Stale on a later variant edit and reject preserves result.
  const proposal2 = { ...proposal, id: randomUUID(), state: "pending" as const, acceptedRevisionId: null, toolCallId: "call-r2" }
  await store.transaction(async tx => {
    await tx.insertRunToolCall(org.id, f.runId, { toolCallId: "call-r2", stepIndex: 0, tool: "propose_revision", argsHash: "b".repeat(64), situation: "executed", status: null, bytes: null })
    await tx.insertAgentProposal(org.id, proposal2)
  })
  unwrapTyped(await service.saveDraft(ctx, {
    postId: f.postId, language: "en", expectedRevisionId: accepted.revisionId, ...content("Next", `next-${randomUUID()}`),
  }))
  expect(unwrapTyped(await service.getProposal(ctx, { proposalId: proposal2.id }))).toMatchObject({ state: "stale" })
  expect(await service.rejectProposal(ctx, { proposalId: proposal2.id })).toMatchObject({ ok: false, error: { code: "stale" } })
  // A pending revision proposal can be rejected with only proposal.decide.
  const proposal3 = { ...proposal2, id: randomUUID(), targetBaseRevisionId: accepted.revisionId, toolCallId: "call-r3" }
  await store.transaction(async tx => {
    await tx.insertRunToolCall(org.id, f.runId, { toolCallId: "call-r3", stepIndex: 0, tool: "propose_revision", argsHash: "c".repeat(64), situation: "executed", status: null, bytes: null })
    await tx.insertAgentProposal(org.id, proposal3)
  })
  expect(unwrapTyped(await service.rejectProposal(ctx, { proposalId: proposal3.id }))).toEqual({ proposalId: proposal3.id })
  expect(unwrapTyped(await service.getProposal(ctx, { proposalId: proposal3.id }))).toMatchObject({ state: "rejected", result: proposal.result })
})

it("S3a proposals: translation task approvals require source.read origin and revision.read target; getRun hides content by scope", async () => {
  const org = organization(world)
  const ctx = org.editor
  const f = await setup(ctx, "translation")
  const approvalId = randomUUID()
  const proposal: AgentProposalRecord = {
    id: randomUUID(), kind: "revision", operationId: null, postId: f.postId, sourceLanguage: null, sourceRevisionId: null,
    targetLanguage: "pt-BR", targetBaseRevisionId: f.ptRevisionId, agentVersion: "1", agentId: f.agentId, agentVersionId: f.agentVersionId,
    runId: f.runId, toolCallId: "call-t", executorId: "exec", state: "pending", mediaKeys: [],
    result: content("Tradução", "traducao"), usage: null, decidedBy: null, acceptedRevisionId: null,
  }
  await store.transaction(async tx => {
    await tx.updateRun(org.id, f.runId, { state: "awaiting_approval" })
    await tx.insertRunToolCall(org.id, f.runId, {
      toolCallId: "call-t", stepIndex: 0, tool: "host:x", argsHash: "a".repeat(64), situation: "pending", status: null, bytes: null,
    })
    await tx.insertApproval(org.id, {
      id: approvalId, runId: f.runId, toolCallId: "call-t", tool: "host:x", effect: "external",
      arguments: { say: "hi" }, state: "pending", decidedBy: null, decidedAt: null,
      expiresAt: new Date(Date.now() + 60_000), createdAt: new Date(),
    })
    await tx.insertAgentProposal(org.id, proposal)
  })
  // Approver with origin source.read, target revision.read and run.approve/run.read: sees args and can decide.
  const good: Context = { organizationId: org.id, actor: { id: `good-${randomUUID()}`, kind: "human" } }
  world.policy.grant(org.id, `actor:${good.actor.id}`, ["run.read", "run.approve", "source.read", "revision.read", "proposal.read"], ["en", "pt-BR"])
  const goodView = unwrapTyped<Record<string, unknown>>(await service.getRun(good, { runId: f.runId }))
  expect(goodView).toMatchObject({ taskInput: expect.any(Object), hidden: false })
  expect((goodView.approvals as Record<string, unknown>[])[0]).toMatchObject({
    actionable: true, arguments: { say: "hi" }, hidden: false,
  })
  // Proposal summaries: without proposal.read only 3 keys; with proposal.read but revision.read in en missing -> no result.
  const summaries = goodView.proposals as Record<string, unknown>[]
  expect(Object.keys(summaries[0]!).sort()).toEqual(["decidedBy", "kind", "proposalId", "result", "state"])
  // Inverse: revision.read in en+pt-BR but no source.read in en -> arguments hidden and decision denied.
  const bad: Context = { organizationId: org.id, actor: { id: `bad-${randomUUID()}`, kind: "human" } }
  world.policy.grant(org.id, `actor:${bad.actor.id}`, ["run.read", "run.approve", "revision.read"], ["en", "pt-BR"])
  const badView = unwrapTyped<Record<string, unknown>>(await service.getRun(bad, { runId: f.runId }))
  expect((badView.approvals as Record<string, unknown>[])[0]).toMatchObject({ arguments: null, hidden: true })
  expect(await service.decideApproval(bad, { approvalId, decision: "approved" })).toMatchObject({ ok: false, error: { code: "access_denied" } })
  // Missing target revision.read also denies decision.
  const noTarget: Context = { organizationId: org.id, actor: { id: `nt-${randomUUID()}`, kind: "human" } }
  world.policy.grant(org.id, `actor:${noTarget.actor.id}`, ["run.read", "run.approve", "source.read", "revision.read"], ["en"])
  expect(await service.decideApproval(noTarget, { approvalId, decision: "approved" })).toMatchObject({ ok: false, error: { code: "access_denied" } })
  // run.approve without run.read cannot read arguments through getRun at all.
  const noRead: Context = { organizationId: org.id, actor: { id: `nr-${randomUUID()}`, kind: "human" } }
  world.policy.grant(org.id, `actor:${noRead.actor.id}`, ["run.approve", "source.read", "revision.read"], ["en", "pt-BR"])
  expect(await service.getRun(noRead, { runId: f.runId })).toMatchObject({ ok: false, error: { code: "access_denied" } })
  expect(unwrapTyped(await service.decideApproval(good, { approvalId, decision: "approved" }))).toEqual({ approvalId, state: "approved" })
})
