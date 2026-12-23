import { randomUUID } from "node:crypto"
import { afterAll, expect, it } from "vitest"
import * as core from "../src/index.ts"
import * as postgres from "../src/postgres/index.ts"
import * as mcp from "../src/mcp/index.ts"
import {
  AGENTS_STORE, AgentsCapabilityError, AgentsRetentionRequiredError, AgentsStoreRequiredError,
  createScriptum, type AgentProposalRecord, type AgentsStore, type AgentsStoreTransaction,
  type Limits, type PolicyPort, type Scriptum, type Store,
} from "../src/index.ts"
import type { AgentAuthoringToolsOptions, AuthoringToolDescriptor } from "../src/mcp/index.ts"
import { createPostgresStore, migrate } from "../src/postgres/index.ts"
import { blocks } from "./support/world.ts"
import { createTestDatabase, type TestDatabase } from "./support/database.ts"

let db: TestDatabase
const setup = (async () => {
  db = await createTestDatabase()
  await migrate(db.pool())
  return db
})()
afterAll(async () => { await (await setup).drop() })

const languages = ["en", "pt-BR"]
const legacyStore = (): Store => ({ transaction: async work => work({} as never) })
const baseOptions = (store: Store, extra: Record<string, unknown> = {}) => ({
  store, policy: { authorize: () => true } as PolicyPort, blocks, languages, ...extra,
})

it("S3a: public exports and marker exactly match the 0.5.0 list; ./ai and AgentScheduler are absent", async () => {
  expect(typeof AGENTS_STORE).toBe("symbol")
  expect(Object.keys(core).sort()).toEqual([
    "AGENTS_STORE", "AgentsCapabilityError", "AgentsRetentionRequiredError", "AgentsStoreRequiredError",
    "createRenderer", "createScriptum", "defineBlocks",
  ])
  expect(Object.keys(postgres).sort()).toEqual(["createPostgresStore", "migrate", "migrationsDirectory"])
  expect(Object.keys(mcp).sort()).toEqual(["createAuthoringTools"])
  const missing = await import(new URL("../src/ai/index.ts", import.meta.url).href).catch(() => null)
  expect(missing).toBeNull()
  // Type-level guarantees (checked by tsc): legacy types compile, forbidden names do not exist.
  const limits: Limits = {
    title: 300, slug: 200, excerpt: 1_000, metadataBytes: 16_384, documentBytes: 512_000, optionsBytes: 4_000,
    documentNodes: 5_000, documentDepth: 16, codeBytes: 65_536, alt: 1_000, seoTitle: 300, seoDescription: 1_000,
    canonicalPath: 2_000, mediaPerRevision: 200, scheduleDays: 365, termCategories: 8, termTags: 32, termDepth: 3,
    tableRows: 200, tableColumns: 20, pageSize: 100,
  }
  void limits
  // @ts-expect-error RunTask is not exported from the core root in 0.5.0
  const noRunTask: import("../src/index.ts").RunTask = null as never
  // @ts-expect-error ModelDescription is not exported from the core root
  const noModel: import("../src/index.ts").ModelDescription = null as never
  // @ts-expect-error AgentScheduler is not part of 0.5.0
  const noScheduler: import("../src/index.ts").AgentScheduler = null as never
  void noRunTask; void noModel; void noScheduler
  const descriptor: AuthoringToolDescriptor = mcp.createAuthoringTools(createScriptum(baseOptions(legacyStore())), { languages })[0]!
  expect(descriptor.authoring).toBe(true)
  const opts: AgentAuthoringToolsOptions = { languages, agents: true }
  // @ts-expect-error legacy Scriptum lacks AgentsRunner
  mcp.createAuthoringTools(createScriptum(baseOptions(legacyStore())) as Scriptum, opts)
  const error = new AgentsCapabilityError("agents_capability_missing")
  expect(error.code).toBe("agents_capability_missing")
})

it("S3a: startup validates AgentsStore capability, retention and options before commands", async () => {
  await setup
  const valid = createPostgresStore({ pool: db.pool() })
  expect(valid[AGENTS_STORE]).toMatchObject({ version: 1 })
  expect(valid[AGENTS_STORE].primitives).toEqual(expect.arrayContaining(["insertAgentProposal", "getAgentProposal", "decideAgentProposal", "staleDependentAgentProposals"]))

  const legacyWithEnabled = (() => { try { createScriptum(baseOptions(legacyStore(), { agents: { enabled: true, models: { describe: async () => null }, tools: { describe: async () => null } } })); return null } catch (error) { return error } })()
  expect(legacyWithEnabled).toBeInstanceOf(AgentsStoreRequiredError)
  expect((legacyWithEnabled as AgentsStoreRequiredError).code).toBe("agents_store_required")
  const legacyWithRetention = (() => { try { createScriptum(baseOptions(legacyStore(), { agents: { retention: true } })); return null } catch (error) { return error } })()
  expect(legacyWithRetention).toBeInstanceOf(AgentsStoreRequiredError)
  // Default works as legacy 0.4 mode.
  expect(createScriptum(baseOptions(legacyStore(), { agents: {} }))).toBeDefined()
  const withStoreFalse = (() => { try { createScriptum(baseOptions(valid, { agents: { retention: false } })); return null } catch (error) { return error } })()
  expect(withStoreFalse).toBeInstanceOf(AgentsRetentionRequiredError)
  expect((withStoreFalse as AgentsRetentionRequiredError).code).toBe("agents_retention_required")

  // Tampered / incomplete marker is treated as absent.
  const tampered = { transaction: valid.transaction, [AGENTS_STORE]: { version: 2, primitives: valid[AGENTS_STORE].primitives } } as unknown as Store
  expect(() => createScriptum(baseOptions(tampered, { agents: { retention: true } }))).toThrow(AgentsStoreRequiredError)
  const incomplete = { transaction: valid.transaction, [AGENTS_STORE]: { version: 1, primitives: ["insertAgentProposal"] } } as unknown as Store
  expect(() => createScriptum(baseOptions(incomplete, { agents: { retention: true } }))).toThrow(AgentsStoreRequiredError)
  const badMarker = { transaction: valid.transaction, [AGENTS_STORE]: "nope" } as unknown as Store
  expect(() => createScriptum(baseOptions(badMarker, { agents: { enabled: true, models: { describe: async () => null }, tools: { describe: async () => null } } }))).toThrow(AgentsStoreRequiredError)

  const badOptions = [
    { agents: "x" }, { agents: { enabled: "yes" } }, { agents: { retention: "yes" } }, { agents: { unknown: true } },
    { agents: { enabled: true } }, { agents: { models: {} } }, { agents: { tools: {} } },
    { agents: { memory: { load: () => null, save: () => null, remove: () => null } } },
    { agents: { allowedAutonomy: [] } }, { agents: { allowedAutonomy: ["external"] } },
    { agents: { requireApproval: { effects: ["read"] } } }, { agents: { requireApproval: { tools: Array.from({ length: 33 }, (_, i) => `t${i}`) } } },
    { agents: { requireApproval: { tools: ["a", "a"] } } },
    { limits: { retentionDays: 0 } }, { limits: { retentionDays: 3651 } },
    { limits: { maxTokensPerStep: 255, maxOutputTokens: 256 } }, { limits: { maxTokensPerStep: 1_000_000_001 } },
    { limits: { maxPriceMicrosPerMillion: -1 } }, { limits: { maxPriceMicrosPerMillion: 4_000_000_001 } },
    { limits: { maxRunAgeMs: 1_000, timeoutMs: 2_000, approvalMs: 60_000 } },
    { limits: { approvalMs: 59_999 } }, { limits: { approvalMs: 31_536_000_001 } },
    { limits: { allowedSeconds: 0 } }, { limits: { allowedSeconds: 601 } }, { limits: { leaseMs: 9_999 } },
    { limits: { maxSteps: 0 } }, { limits: { maxSteps: 101 } }, { limits: { maxToolCalls: 0 } },
    { limits: { maxAttempts: 0 } }, { limits: { timeoutMs: 999 } }, { limits: { maxCostMicros: -1 } },
  ]
  for (const extra of badOptions) expect(() => createScriptum(baseOptions(valid, extra as Record<string, unknown>)), JSON.stringify(extra)).toThrow()
  const validOptions = createScriptum(baseOptions(valid, {
    limits: { retentionDays: 1, allowedSeconds: 10, maxTokensPerStep: 2_000_000, maxPriceMicrosPerMillion: 2_000_000_000 },
    agents: { allowedAutonomy: ["supervised"], requireApproval: { tools: ["read"], effects: ["external"] }, memory: { fence: async () => {}, load: async () => null, save: async () => {}, remove: async () => {} }, models: { describe: async () => null }, tools: { describe: async () => null } },
  }))
  expect(validOptions).toBeDefined()
  // Disabled automation commands are denied with access_denied, never TypeError.
  const disabled = await validOptions.createSkill({ organizationId: "o", actor: { id: "h", kind: "human" } }, { key: "k", name: "N" })
  expect(disabled).toMatchObject({ ok: false, error: { code: "access_denied" } })
  // Legacy store retention commands return typed unavailable.
  const legacy = createScriptum(baseOptions(legacyStore()))
  const ret = await legacy.runDataRetention({ organizationId: "o" })
  expect(ret).toMatchObject({ ok: false, error: { code: "unavailable", retryable: true } })
})

async function agentTx<T>(store: AgentsStore, work: (tx: AgentsStoreTransaction) => Promise<T>): Promise<T> {
  return store.transaction(work)
}

it("S3a: PostgreSQL AgentsStoreTransaction persists catalog, proposals, memory, budgets, runs and retention", async () => {
  await setup
  const store = createPostgresStore({ pool: db.pool() })
  const org = `org-${randomUUID()}`
  const createdAt = new Date()
  const skillId = randomUUID()
  const skillVersionId = randomUUID()
  const agentId = randomUUID()
  const agentVersionId = randomUUID()
  const postId = randomUUID()
  const revisionId = randomUUID()
  const operationId = randomUUID()
  const runId = randomUUID()
  const toolCallId = `call-${randomUUID()}`
  await db.fresh("INSERT INTO scriptum_posts (organization_id,id,created_by) VALUES ($1,$2,'h')", [org, postId])
  await db.fresh(`INSERT INTO scriptum_revisions (organization_id,id,post_id,language,state,author_id,title,slug,excerpt,metadata,document)
    VALUES ($1,$2,$3,'en','draft','h','T','t','','{}','{}')`, [org, revisionId, postId])
  await db.fresh(`INSERT INTO scriptum_operations (organization_id,id,key_hash,payload_hash,delegator_id,post_id,source_language,source_revision_id,target_language,agent,options,limits,generation,status)
    VALUES ($1,$2,$3,'p','h',$4,'en',$5,'pt-BR','{}','{}','{}','initial','requested')`, [org, operationId, `k-${operationId}`, postId, revisionId])

  await agentTx(store, async tx => {
    await tx.insertSkill(org, { id: skillId, key: `skill-${skillId}`, name: "Skill", description: "", createdBy: "h", createdAt })
    expect(await tx.findSkillByKey(org, `skill-${skillId}`)).toMatchObject({ id: skillId, key: `skill-${skillId}` })
    expect((await tx.listSkills(org)).map(s => s.id)).toContain(skillId)
    expect(await tx.lockSkill(org, skillId)).toMatchObject({ id: skillId })
    await tx.insertSkillVersion(org, { id: skillVersionId, skillId, number: 1, instructions: "i", requiredTools: [], createdBy: "h", createdAt })
    expect(await tx.getLatestSkillVersionNumber(org, skillId)).toBe(1)
    expect(await tx.getSkillVersion(org, skillVersionId)).toMatchObject({ id: skillVersionId, number: 1 })
    expect(await tx.getSkillVersionByNumber(org, skillId, 1)).toMatchObject({ id: skillVersionId })
    await tx.insertAgent(org, { id: agentId, key: `agent-${agentId}`, name: "Agent", description: "", state: "active", currentVersionId: null, createdBy: "h", createdAt })
    expect(await tx.findAgentByKey(org, `agent-${agentId}`)).toMatchObject({ id: agentId })
    expect(await tx.lockAgent(org, agentId, "update")).toMatchObject({ id: agentId })
    expect((await tx.listAgents(org)).map(a => a.id)).toContain(agentId)
    await tx.insertAgentVersion(org, { id: agentVersionId, agentId, number: 1, instructions: "i", model: { capability: "c" }, tools: [], autonomy: "propose", outputs: ["translation"], limits: {}, skillVersionIds: [skillVersionId], createdBy: "h", createdAt })
    expect(await tx.getLatestAgentVersionNumber(org, agentId)).toBe(1)
    expect(await tx.getAgentVersion(org, agentVersionId)).toMatchObject({ id: agentVersionId, skillVersionIds: [skillVersionId] })
    await tx.setAgentCurrentVersion(org, agentId, agentVersionId)
    expect(await tx.getAgent(org, agentId)).toMatchObject({ currentVersionId: agentVersionId })
    expect(await tx.archiveAgent(org, agentId)).toBe(true)
    expect((await tx.getAgent(org, agentId))?.state).toBe("archived")

    // Runs and supporting rows for proposal primitives.
    await tx.insertRun(org, {
      id: runId, intentId: `intent-${runId}`, intentPayloadHash: "h", delegatorId: "h", delegationId: null,
      agentId, agentVersionId, agentVersion: "1", capability: {}, limits: {}, skills: [], fixedTools: [], toolDescriptors: [],
      state: "queued", endReason: null, currentAttempt: 0, taskKind: "revision", postId, sourceLanguage: null,
      targetLanguage: "en", readLanguages: ["en"], taskInput: { kind: "revision", postId, targetLanguage: "en", baseRevisionId: null },
      createdAt, startedAt: null, endedAt: null, purgedAt: null, activeMs: 0, activeSince: null, leaseHash: null, leaseExpiresAt: null,
    })
    expect(await tx.findRunByIntent(org, "h", `intent-${runId}`)).toMatchObject({ id: runId })
    expect(await tx.getRun(org, runId, "update")).toMatchObject({ id: runId, state: "queued" })
  })
  await db.fresh(`INSERT INTO scriptum_run_tool_calls (organization_id,run_id,tool_call_id,tool,step_index,args_hash,situation)
    VALUES ($1,$2,$3,'propose_revision',0,$4,'executed')`, [org, runId, toolCallId, "a".repeat(64)])

  await agentTx(store, async tx => {
    const legacyProposal: AgentProposalRecord = {
      id: randomUUID(), kind: "translation", operationId, postId, sourceLanguage: "en", sourceRevisionId: revisionId,
      targetLanguage: "pt-BR", targetBaseRevisionId: null, agentVersion: "translator@3", agentId: null, agentVersionId: null,
      runId: null, toolCallId: null, executorId: "exec", state: "pending", mediaKeys: null,
      result: { title: "Q", slug: "q", excerpt: "", metadata: {}, document: {} }, usage: { inputTokens: 1, outputTokens: 1, costMicros: 1, durationMs: 1 },
      decidedBy: null, acceptedRevisionId: null,
    }
    await tx.insertAgentProposal(org, legacyProposal)
    expect(await tx.getAgentProposal(org, legacyProposal.id, true)).toMatchObject({ id: legacyProposal.id, kind: "translation", usage: expect.any(Object) })
    await tx.decideAgentProposal(org, legacyProposal.id, "rejected", "h", null)
    expect((await tx.getAgentProposal(org, legacyProposal.id, false))?.state).toBe("rejected")

    const revisionProposal: AgentProposalRecord = {
      id: randomUUID(), kind: "revision", operationId: null, postId, sourceLanguage: null, sourceRevisionId: null,
      targetLanguage: "en", targetBaseRevisionId: null, agentVersion: "1", agentId, agentVersionId, runId, toolCallId,
      executorId: "exec", state: "pending", mediaKeys: [], result: { title: "R", slug: "r", excerpt: "", metadata: {}, document: {} },
      usage: null, decidedBy: null, acceptedRevisionId: null,
    }
    await tx.insertAgentProposal(org, revisionProposal)
    expect(await tx.getAgentProposal(org, revisionProposal.id, false)).toMatchObject({ kind: "revision", runId, toolCallId, usage: null })
    const staled = await tx.staleDependentAgentProposals(org, postId, "en")
    expect(staled).toContain(revisionProposal.id)
    expect((await tx.getAgentProposal(org, revisionProposal.id, false))?.state).toBe("stale")

    // Memory, budgets and retention primitives.
    await tx.insertRunMemory(org, runId)
    expect(await tx.getRunMemory(org, runId, true)).toMatchObject({ required: false, epoch: 0 })
    await tx.updateRunMemoryRequired(org, runId, true)
    expect(await tx.incrementRunMemoryEpoch(org, runId)).toBe(1)
    expect(await tx.sealRunMemory(org, runId)).toBe(2)
    expect(await tx.getRunMemory(org, runId, false)).toMatchObject({ required: true, epoch: 2, sealedAt: expect.any(Date) })
    const scope = await tx.insertBudgetScope(org, null, 1000)
    await tx.updateBudgetScope(org, null, 500)
    expect(await tx.getBudgetScope(org, null, true)).toMatchObject({ id: scope.id, limitMicros: 500 })
    const period = await tx.insertBudgetPeriod(org, null, "2030-01", 500)
    await tx.updateBudgetPeriod(org, period.id, { settledMicros: 10, reservedMicros: 20 })
    expect(await tx.getBudgetPeriod(org, null, "2030-01", true)).toMatchObject({ settledMicros: 10, reservedMicros: 20 })
    await tx.insertBudgetLedger(org, { agentId: null, period: "2030-01", runId, kind: "reserve", amountMicros: 20 })
    const decision = { decisionId: randomUUID(), runId, trigger: "automatic" as const, actorId: null, policyVersion: 1, decidedAt: createdAt, removeRequired: false, fenceEpoch: null, removeConfirmedAt: null, state: "authorized" as const, completedAt: null }
    await tx.insertRetentionDecision(org, decision)
    expect(await tx.getRetentionDecision(org, runId, true)).toMatchObject({ decisionId: decision.decisionId })
    expect(await tx.getRetentionDecisionById(org, decision.decisionId, false)).toMatchObject({ runId })
    await tx.completeRetentionDecision(org, decision.decisionId)
    expect(await tx.getRetentionDecision(org, runId, false)).toMatchObject({ state: "completed", completedAt: expect.any(Date) })
    expect((await tx.listRunsForRetention(org, 10)).map(r => r.id)).not.toContain(runId) // queued, not final
  })
})
