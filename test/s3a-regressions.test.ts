import { afterAll, beforeAll, expect, it } from "vitest"
import { createScriptum, type Store, type StoreTransaction } from "../src/index.ts"
import { createPostgresStore } from "../src/postgres/index.ts"
import {
  budget, createAgentsWorld, expectEnded, fixture, refusal, runRow, settled, unitModel, type AgentsWorld, type Service,
} from "./support/agents.ts"
import { agent, blocks, content, organization, publishedPair, unwrap } from "./support/world.ts"

let w: AgentsWorld
let service: Service
beforeAll(async () => { w = await createAgentsWorld({ instances: 1 }); service = w.services[0]! })
afterAll(async () => {
  expect(w.world.lockViolations).toEqual([])
  await w?.close()
})

it("completeTranslation keeps working on a 0.4 store without the Automation capability", async () => {
  const base = createPostgresStore({ pool: w.world.db.pool() })
  // A 0.4 adapter has no budget, run or agent proposal primitives at all.
  const automation = /Budget|Run|Approval|Retention|Agent|Skill/
  const legacy: Store = {
    transaction: work => base.transaction(tx => work(Object.fromEntries(Object.entries(tx).filter(([name]) => !automation.test(name))) as unknown as StoreTransaction)),
  }
  const old = createScriptum({ store: legacy, policy: w.world.policy, blocks, languages: ["en", "pt-BR", "es"] })
  const org = organization(w.world)
  const { postId, e1, p1 } = await publishedPair(old, org)
  const { operationId } = unwrap(await old.requestTranslation(org.editor, { postId, sourceLanguage: "en", sourceRevisionId: e1, targetLanguage: "pt-BR", targetBaseRevisionId: p1, agent }))
  const done = await old.completeTranslation(org.executor, { operationId, result: content("T", "t"), usage: { inputTokens: 1, outputTokens: 1, costMicros: 1, durationMs: 1 } })
  expect(done).toMatchObject({ ok: true, value: { state: "pending", created: true } })
  expect(unwrap(await old.acceptProposal(org.editor, { proposalId: unwrap(done).proposalId })).revisionId).toBeTruthy()
})

it("0.5 writes proposal.created with its kind and run also in the translation flow", async () => {
  const org = organization(w.world)
  const { postId, e1, p1 } = await publishedPair(service, org)
  const { operationId } = unwrap(await service.requestTranslation(org.editor, { postId, sourceLanguage: "en", sourceRevisionId: e1, targetLanguage: "pt-BR", targetBaseRevisionId: p1, agent }))
  unwrap(await service.completeTranslation(org.executor, { operationId, result: content("T", "t"), usage: { inputTokens: 1, outputTokens: 1, costMicros: 1, durationMs: 1 } }))
  expect(await w.world.db.fresh("SELECT data->>'kind' AS kind, data ? 'runId' AS run FROM scriptum_events WHERE organization_id = $1 AND type = 'proposal.created'", [org.id]))
    .toEqual([{ kind: "translation", run: true }])
})

it("conflict reasons come from the closed list, never from a message", async () => {
  const f = await fixture(w)
  const bare = unwrap(await service.createAgent(f.editor, { key: "bare", name: "Bare" }))
  const task = { kind: "revision" as const, postId: f.postId, targetLanguage: "pt-BR", baseRevisionId: f.p1 }
  const translator = unwrap(await service.createAgentVersion(f.editor, {
    agentId: bare.agentId, expectedLatestNumber: 0, instructions: "", model: { capability: "quality" }, autonomy: "propose", outputs: ["translation"],
  }))
  expect(refusal(await service.setBudget(f.editor, { limitMicros: 1, expectedLimitMicros: 7 }))).toBe("conflict")
  expect(refusal(await service.startRun(f.editor, { agentId: bare.agentId, intentId: "a", task }))).toBe("conflict")
  expect(refusal(await service.startRun(f.editor, { agentId: bare.agentId, agentVersionId: translator.agentVersionId, intentId: "b", task }))).toBe("conflict")
})

it("host registries are asked outside every transaction", async () => {
  const base = createPostgresStore({ pool: w.world.db.pool() })
  let open = 0
  const asked: [string, number][] = []
  const observed = createScriptum({
    policy: w.world.policy, blocks, languages: ["en", "pt-BR", "es"], clock: w.clock,
    store: { ...base, transaction: async <T>(work: (tx: never) => Promise<T>) => { open += 1; try { return await base.transaction(work as never) as T } finally { open -= 1 } } },
    agents: {
      enabled: true,
      models: { describe: async () => { asked.push(["model", open]); return unitModel } },
      tools: { describe: async ({ toolId }) => { asked.push(["tool", open]); return w.tools.get(toolId)! } },
    },
  })
  const f = await fixture(w)
  const { agentVersionId } = unwrap(await observed.createAgentVersion(f.editor, {
    agentId: f.agentId, expectedLatestNumber: 1, instructions: "", model: { capability: "quality" }, tools: ["host:lookup"], autonomy: "propose", outputs: ["revision"],
  }))
  const input = { agentId: f.agentId, agentVersionId, intentId: "i", task: { kind: "revision" as const, postId: f.postId, targetLanguage: "pt-BR", baseRevisionId: f.p1 } }
  const { runId } = unwrap(await observed.startRun(f.editor, input))
  const { leaseToken } = unwrap(await observed.claimRun(f.worker, { runId }))
  unwrap(await observed.reserveStep(f.worker, { runId, leaseToken, stepIndex: 0, estimatedInputTokens: 1 }))
  unwrap(await observed.callRunTool(f.worker, { runId, leaseToken, stepIndex: 0, toolCallId: "c", tool: "host:lookup", args: { term: "a" } }))
  expect(asked.map(([port]) => port).sort()).toEqual(["model", "model", "tool", "tool", "tool"])
  expect(asked.every(([, transactions]) => transactions === 0)).toBe(true)
  // A repeated intent does not depend on the registry.
  w.outage.registry = true
  try {
    expect(unwrap(await service.startRun(f.editor, input)).runId).toBe(runId)
    expect(refusal(await service.startRun(f.editor, { ...input, intentId: "new" }))).toBe("unavailable")
  } finally { w.outage.registry = false }
})

it("a dead worker stops spending active time when its lease expires", async () => {
  const f = await fixture(w)
  const { runId } = await f.open()
  // Two hours without the host runner: far above timeoutMs, but only one minute had a lease.
  w.clock.advance(7_200_000)
  unwrap(await service.reapRuns({}))
  expect(await runRow(w, f.org.id, runId)).toMatchObject({ state: "queued", activeMs: 60_000 })
  expect((await f.claim(runId)).activeTimeRemainingMs).toBe(540_000)
})

it("a cancelled run keeps its open reservation for the lease and reapRuns charges it afterwards, once", async () => {
  const f = await fixture(w)
  const { runId } = await f.open()
  unwrap(await service.cancelRun(f.editor, { runId }))
  unwrap(await service.reapRuns({}))
  expect(await budget(w, f.org.id)).toEqual({ settled: 0, reserved: 16_100 })
  w.clock.advance(60_000)
  for (let time = 0; time < 2; time++) unwrap(await service.reapRuns({}))
  expect(await budget(w, f.org.id)).toEqual({ settled: 16_100, reserved: 0 })
  await expectEnded(w, f.org.id, runId, "cancelled", "cancelled")
})

it("a deadline reached under a valid lease still lets the worker report the real usage", async () => {
  const f = await fixture(w, { limits: { timeoutMs: 5_000 } })
  const run = await f.open()
  w.clock.advance(5_000)
  unwrap(await service.reapRuns({}))
  await expectEnded(w, f.org.id, run.runId, "failed", "deadline")
  expect(unwrap(await service.settleStep(f.worker, { runId: run.runId, leaseToken: run.leaseToken, stepIndex: 0, ...settled }))).toMatchObject({ costMicros: 200, run: { endReason: "deadline" } })
  expect(await budget(w, f.org.id)).toEqual({ settled: 200, reserved: 0 })
})

interface Listing { items: { key: string }[]; cursor: string | null }
it("catalog listings page through every item", async () => {
  const f = await fixture(w)
  const keys = ["B", "a", "Z-1", "ç", "k_2"]
  for (const key of keys) {
    unwrap(await service.createAgent(f.editor, { key, name: key }))
    unwrap(await service.createSkill(f.editor, { key, name: key }))
  }
  for (const [list, total] of [[service.listAgents, 6], [service.listSkills, 5]] as const) {
    const seen: string[] = []
    let cursor: string | null = null
    do {
      const page: Listing = unwrap<Listing>(await list(f.editor, { limit: 2, cursor }) as never)
      seen.push(...page.items.map(item => item.key))
      cursor = page.cursor
    } while (cursor)
    expect(new Set(seen).size).toBe(total)
    expect(seen).toHaveLength(total)
  }
  const { cursor } = unwrap(await service.listAgents(f.editor, { limit: 1 }))
  expect(refusal(await service.listSkills(f.editor, { cursor }))).toBe("invalid_input")
  const other = await fixture(w)
  expect(refusal(await service.listAgents(other.editor, { cursor }))).toBe("invalid_input")
})

it("version limits respect the minimums of each option, not only the instance ceiling", async () => {
  const f = await fixture(w)
  const version = (limits: Record<string, number>) => service.createAgentVersion(f.editor, {
    agentId: f.agentId, expectedLatestNumber: 1, instructions: "", model: { capability: "quality" }, autonomy: "propose", outputs: ["revision"], limits,
  })
  for (const limits of [{ maxSteps: 0 }, { maxOutputTokens: 255 }, { timeoutMs: 999 }, { leaseMs: 9_999 }, { approvalMs: 59_999 }, { maxAttempts: 0 }, { maxRunAgeMs: 700_000 }]) {
    expect(refusal(await version(limits)), JSON.stringify(limits)).toBe("invalid_input")
  }
  unwrap(await version({ maxRunAgeMs: 700_000, approvalMs: 60_000 }))
})

it("a tool is frozen with its server and must be described under the ID and source it was asked for", async () => {
  const f = await fixture(w)
  const original = w.tools.get("mcp:crm/send")!
  const runId = await f.start()
  try {
    // Same schema and text, another server: what a person would approve is no longer the same.
    w.tools.set("mcp:crm/send", { ...original, server: "elsewhere" })
    expect(refusal(await service.claimRun(f.worker, { runId }))).toBe("conflict:tool_changed")
    await expectEnded(w, f.org.id, runId, "failed", "tool_changed")
  } finally { w.tools.set("mcp:crm/send", original) }
  const version = (toolId: string) => service.createAgentVersion(f.editor, {
    agentId: f.agentId, expectedLatestNumber: 1, instructions: "", model: { capability: "quality" }, tools: [toolId], autonomy: "propose", outputs: ["revision"],
  })
  w.tools.set("host:alias", { ...w.tools.get("host:lookup")! })
  w.tools.set("host:mislabeled", { ...original, toolId: "host:mislabeled" })
  for (const toolId of ["host:alias", "host:mislabeled"]) expect(refusal(await version(toolId))).toBe("invalid_input")
})

it("a decided proposal cannot change its media keys", async () => {
  const f = await fixture(w)
  const run = await f.open()
  unwrap(await service.callRunTool(f.worker, { runId: run.runId, leaseToken: run.leaseToken, stepIndex: 0, toolCallId: "p", tool: "propose_revision", args: { content: content("R", "r") } }))
  await expect(w.world.db.fresh(`UPDATE scriptum_proposals SET media_keys = '["other"]' WHERE organization_id = $1`, [f.org.id])).rejects.toThrow("immutable")
  await expect(w.world.db.fresh("DELETE FROM scriptum_run_tool_calls WHERE organization_id = $1", [f.org.id])).rejects.toThrow("cannot be deleted")
  await expect(w.world.db.fresh("UPDATE scriptum_run_tool_calls SET args_hash = 'invalid-json' WHERE organization_id = $1", [f.org.id])).rejects.toThrow("immutable")
})

it("getRun shows approval arguments in one place only", async () => {
  const f = await fixture(w)
  const run = await f.open()
  unwrap(await service.callRunTool(f.worker, { runId: run.runId, leaseToken: run.leaseToken, stepIndex: 0, toolCallId: "c", tool: "mcp:crm/send", args: { note: "only-once" } }))
  const detail = unwrap(await service.getRun(f.editor, { runId: run.runId }))
  expect(detail).not.toHaveProperty("arguments")
  expect(JSON.stringify(detail).split("only-once")).toHaveLength(2)
  expect(detail.approvals).toMatchObject([{ arguments: { note: "only-once" }, hidden: false }])
})

it("a registered call is never rewritten as invalid when a later deploy narrows the editorial limits", async () => {
  const f = await fixture(w)
  const run = await f.open()
  const base = { runId: run.runId, leaseToken: run.leaseToken, stepIndex: 0, tool: "propose_revision", args: { content: content("A title of thirty characters..", "long") } }
  const proposed = unwrap(await service.callRunTool(f.worker, { ...base, toolCallId: "done" }))
  const other = createScriptum({
    store: createPostgresStore({ pool: w.world.db.pool() }), policy: w.world.policy, blocks, languages: ["en", "pt-BR", "es"], clock: w.clock, limits: { title: 10 },
    agents: { enabled: true, models: { describe: async () => unitModel }, tools: { describe: async ({ toolId }) => w.tools.get(toolId) ?? null } },
  })
  expect(unwrap(await other.callRunTool(f.worker, { ...base, toolCallId: "done" }))).toMatchObject({ kind: "executed", result: { created: false }, proposalId: proposed.kind === "executed" ? proposed.proposalId : "" })
  expect(refusal(await other.callRunTool(f.worker, { ...base, toolCallId: "new" }))).toBe("invalid_input")

  const g = await fixture(w, { autonomy: "supervised" })
  const waiting = await g.open()
  const call = { ...base, runId: waiting.runId, leaseToken: waiting.leaseToken, toolCallId: "ask" }
  const asked = unwrap(await service.callRunTool(g.worker, call))
  expect(unwrap(await other.callRunTool(g.worker, call))).toEqual(asked)
  expect(unwrap(await service.getRun(g.editor, { runId: waiting.runId })).toolCalls).toMatchObject([{ situation: "pending" }])
})
