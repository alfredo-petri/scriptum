import { randomUUID } from "node:crypto"
import { afterAll, beforeAll, expect, it } from "vitest"
import { AGENTS_STORE, AgentsCapabilityError, createScriptum, type AgentsRunner, type Context, type Result, type Scriptum, type Store, type TelemetryEvent } from "../src/index.ts"
import { createPostgresStore } from "../src/postgres/index.ts"
import {
  createAuthoringTools, type AgentAuthoringToolsOptions, type AgentSchedulerAuthoringToolsOptions, type AuthoringTool, type AuthoringToolDescriptor, type AuthoringToolsOptions,
} from "../src/mcp/index.ts"
import {
  createAgentsWorld, delegation, delegator, events, fixture, footprint, refusal, revokeExecution, settled, unitModel,
  type AgentsWorld, type Fixture, type Service,
} from "./support/agents.ts"
import { blocks, content, unwrap } from "./support/world.ts"

const languages = ["en", "pt-BR", "es"]
let w: AgentsWorld
let service: Service
let tools: AuthoringToolDescriptor[]
beforeAll(async () => {
  w = await createAgentsWorld({ instances: 1 })
  service = w.services[0]!
  tools = createAuthoringTools(service, { languages, agents: true })
})
afterAll(async () => {
  expect(w.world.lockViolations).toEqual([])
  await w?.close()
})

const commands: Record<string, keyof AgentsRunner> = {
  create_skill: "createSkill", create_skill_version: "createSkillVersion", create_agent: "createAgent", create_agent_version: "createAgentVersion",
  activate_agent_version: "activateAgentVersion", archive_agent: "archiveAgent", get_agent: "getAgent", list_agents: "listAgents",
  get_agent_version: "getAgentVersion", list_skills: "listSkills", get_skill_version: "getSkillVersion", set_budget: "setBudget", get_budget: "getBudget",
  start_run: "startRun", get_run: "getRun", list_runs: "listRuns", cancel_run: "cancelRun", decide_approval: "decideApproval", purge_run: "purgeRun",
  claim_run: "claimRun", renew_lease: "renewLease", reserve_step: "reserveStep", settle_step: "settleStep", call_run_tool: "callRunTool",
  record_tool_result: "recordToolResult", finish_run: "finishRun", register_memory_write: "registerMemoryWrite",
}
type Args = Record<string, unknown>
type Channel = (ctx: Context) => (name: string, args: Args) => Promise<Result<unknown>>
const ui: Channel = ctx => (name, args) => (service[commands[name]!] as unknown as (ctx: Context, args: Args) => Promise<Result<unknown>>)(ctx, args)
const mcp = (set: AuthoringTool[]): Channel => ctx => (name, args) => set.find(tool => tool.name === name)!.call(ctx, args)

/** One life of an agent through every command of a channel; the trace holds outcomes and shapes, never random IDs. */
async function scenario(channel: Channel, f: Fixture) {
  const human = channel(f.editor)
  const agent = channel(f.worker)
  const trace: Record<string, unknown> = {}
  const step = async <T = Record<string, never>>(label: string, result: Promise<Result<unknown>>) => {
    const value = await result
    trace[label] = value.ok ? Object.keys(value.value as object).sort() : refusal(value)
    return (value.ok ? value.value : {}) as T
  }
  const both = async (label: string, name: string, args: Args) => {
    await step(`${label}.crossed`, (name in delegated ? human : agent)(name, args))
    return step<Record<string, string>>(label, (name in delegated ? agent : human)(name, args))
  }
  const delegated: Args = { claim_run: 1, renew_lease: 1, reserve_step: 1, settle_step: 1, call_run_tool: 1, record_tool_result: 1, finish_run: 1, register_memory_write: 1 }

  const { skillId } = await both("skill", "create_skill", { key: "tone", name: "Tone" })
  const { skillVersionId } = await both("skill version", "create_skill_version", { skillId, expectedLatestNumber: 0, instructions: "Be kind", requiredTools: ["host:lookup"] })
  const { agentId } = await both("agent", "create_agent", { key: "writer", name: "Writer" })
  const version = { agentId, expectedLatestNumber: 0, instructions: "Write", skillVersionIds: [skillVersionId], model: { capability: "quality" }, tools: ["host:lookup", "mcp:crm/send", "propose_revision"], autonomy: "propose", outputs: ["revision"], limits: { maxSteps: 5 } }
  await step("version.missing tool", human("create_agent_version", { ...version, tools: [] }))
  const { agentVersionId } = await both("version", "create_agent_version", version)
  await step("version.stale", human("create_agent_version", version))
  await both("activate", "activate_agent_version", { agentId, agentVersionId, expectedCurrentVersionId: null })
  for (const [label, name, args] of [
    ["get agent", "get_agent", { agentId }], ["list agents", "list_agents", { limit: 5 }], ["get version", "get_agent_version", { agentVersionId }],
    ["list skills", "list_skills", {}], ["get skill version", "get_skill_version", { skillVersionId }], ["get budget", "get_budget", { period: "2026-05" }],
  ] as const) await both(label, name, args)
  await both("budget", "set_budget", { agentId, limitMicros: 50_000_000, expectedLimitMicros: null })
  const task = { kind: "revision", postId: f.postId, targetLanguage: "pt-BR", baseRevisionId: f.p1 }
  const starting = { agentId, intentId: "intent", task, limits: { maxSteps: 4 } }
  const { runId } = await both("start", "start_run", starting)
  await step("start.key conflict", human("start_run", { ...starting, limits: { maxSteps: 3 } }))
  await step("start.invalid", human("start_run", { ...starting, intentId: "x", task: { ...task, targetLanguage: "fr" } }))
  const { leaseToken } = await both("claim", "claim_run", { runId, leaseMs: 30_000 })
  const lease = { runId, leaseToken }
  await both("renew", "renew_lease", lease)
  await both("reserve", "reserve_step", { ...lease, stepIndex: 0, estimatedInputTokens: 10 })
  await both("memory", "register_memory_write", { ...lease, attempt: 1 })
  await both("tool.allowed", "call_run_tool", { ...lease, stepIndex: 0, toolCallId: "a", tool: "host:lookup", args: { term: "x" } })
  await both("tool.approval", "call_run_tool", { ...lease, stepIndex: 0, toolCallId: "b", tool: "mcp:crm/send", args: { note: "x" } })
  await both("tool.proposal", "call_run_tool", { ...lease, stepIndex: 0, toolCallId: "c", tool: "propose_revision", args: { content: content("R", "r") } })
  await step("tool.invalid", agent("call_run_tool", { ...lease, stepIndex: 0, toolCallId: "d", tool: "host:lookup", args: {}, inputError: "invalid" }))
  await both("result", "record_tool_result", { ...lease, toolCallId: "a", status: "ok", bytes: 3 })
  await both("settle", "settle_step", { ...lease, stepIndex: 0, ...settled })
  const detail = await both("get run", "get_run", { runId }) as unknown as { approvals: { approvalId: string }[] }
  await both("decide", "decide_approval", { approvalId: detail.approvals?.[0]?.approvalId, decision: "denied" })
  const second = await step<{ leaseToken: string }>("claim again", agent("claim_run", { runId }))
  await both("finish", "finish_run", { runId, leaseToken: second.leaseToken, outcome: "succeeded" })
  await step("finish again", agent("finish_run", { runId, leaseToken: second.leaseToken, outcome: "succeeded" }))
  await both("list runs", "list_runs", { language: "pt-BR", state: "succeeded" })
  const { runId: other } = await step<{ runId: string }>("start other", human("start_run", { ...starting, intentId: "other" }))
  await both("cancel", "cancel_run", { runId: other })
  await both("purge", "purge_run", { runId: other })
  await step("purge.memory without port", human("purge_run", { runId }))
  await both("archive", "archive_agent", { agentId, expectedCurrentVersionId: agentVersionId })
  return trace
}

async function effects(f: Fixture) {
  const [row] = await w.world.db.fresh(`SELECT
    (SELECT string_agg(type, ',' ORDER BY position) FROM scriptum_events WHERE organization_id = $1) AS events,
    (SELECT string_agg(state || coalesce(end_reason, ''), ',' ORDER BY created_at, state) FROM scriptum_runs WHERE organization_id = $1) AS runs,
    (SELECT string_agg(tool_call_id || situation || args_hash, ',' ORDER BY tool_call_id) FROM scriptum_run_tool_calls WHERE organization_id = $1) AS calls,
    (SELECT string_agg(kind || amount_micros, ',' ORDER BY id) FROM scriptum_budget_ledger WHERE organization_id = $1) AS ledger,
    (SELECT string_agg(kind || state, ',') FROM scriptum_proposals WHERE organization_id = $1) AS proposals,
    (SELECT string_agg(number || limits::text || tools::text, ',' ORDER BY number, limits::text) FROM scriptum_agent_versions WHERE organization_id = $1) AS versions`, [f.org.id])
  return row
}

it("G13: UI and MCP produce the same outcomes and effects for every S3a command, in both roles", async () => {
  const [viaUi, viaMcp] = [await fixture(w), await fixture(w)]
  const uiTrace = await scenario(ui, viaUi)
  expect(await scenario(mcp(tools), viaMcp)).toEqual(uiTrace)
  expect(await effects(viaMcp)).toEqual(await effects(viaUi))
  // Every command refuses the other role, and the happy path really ran.
  const crossed = Object.entries(uiTrace).filter(([label]) => label.endsWith(".crossed"))
  expect(crossed.map(([, value]) => value)).toEqual(Array(27 + 2).fill("access_denied"))
  expect(uiTrace).toMatchObject({
    claim: ["activeTimeRemainingMs", "agentVersion", "attempt", "leaseToken", "memoryEpoch", "progress", "skills", "snapshot"],
    "claim again": expect.any(Array), "tool.proposal": ["kind", "proposalId", "result", "toolCallId"], "tool.invalid": "invalid_input",
    "version.missing tool": "invalid_input", "version.stale": "conflict", "start.key conflict": "key_conflict", "start.invalid": "invalid_input",
    "finish again": "conflict:completed", purge: ["alreadyPurged", "purged", "runId"], "purge.memory without port": "unavailable",
  })
})

it("E8/G13: UI and MCP allow, accept and refuse late results alike, without a domain event", async () => {
  async function late(channel: Channel, f: Fixture) {
    const [human, agent] = [channel(f.editor), channel(f.worker)]
    const { runId, leaseToken } = await f.open()
    const lease = { runId, leaseToken }
    const trace: unknown[] = []
    const step = async (label: string, answer: Promise<Result<unknown>>) => {
      const value = await answer
      trace.push([label, value.ok ? JSON.parse(JSON.stringify(value.value).replaceAll(runId, "run")) : refusal(value)])
    }
    await step("early", agent("call_run_tool", { ...lease, stepIndex: 0, toolCallId: "early", tool: "host:lookup", args: { term: "x" } }))
    for (const id of ["asked", "unasked"]) await agent("call_run_tool", { ...lease, stepIndex: 0, toolCallId: id, tool: "mcp:crm/send", args: { note: "x" } })
    await agent("settle_step", { ...lease, stepIndex: 0, ...settled })
    const detail = unwrap(await human("get_run", { runId })) as { approvals: { approvalId: string }[] }
    for (const { approvalId } of detail.approvals) await human("decide_approval", { approvalId, decision: "approved" })
    const resumed = { runId, leaseToken: (unwrap(await agent("claim_run", { runId })) as { leaseToken: string }).leaseToken }
    await step("asked", agent("call_run_tool", { ...resumed, stepIndex: 0, toolCallId: "asked", tool: "mcp:crm/send", args: { note: "x" } }))
    await revokeExecution(w, f.org, delegator(f.org))
    await step("end", agent("renew_lease", resumed))
    const count = async () => (await events(w, f.org.id)).length
    const before = await count()
    for (const [label, input] of [["unproven", { toolCallId: "unasked" }], ["earlier attempt", { toolCallId: "early" }], ["accepted", { toolCallId: "asked" }], ["again", { toolCallId: "asked" }], ["unknown", { toolCallId: "none" }]] as const) {
      await step(label, agent("record_tool_result", { ...resumed, ...input, status: "ok", bytes: 3 }))
    }
    expect(await count()).toBe(before)
    const calls = await w.world.db.fresh("SELECT tool_call_id, situation, status, bytes, allowed_attempt FROM scriptum_run_tool_calls WHERE run_id = $1 ORDER BY 1", [runId])
    return { trace, calls }
  }
  const viaUi = await late(ui, await fixture(w))
  expect(await late(mcp(tools), await fixture(w))).toEqual(viaUi)
  expect(viaUi.trace.slice(2)).toEqual([
    ["end", "access_denied:revoked"], ["unproven", "access_denied:revoked"], ["earlier attempt", "access_denied:revoked"],
    ["accepted", { toolCallId: "asked", status: "ok", bytes: 3, run: { state: "failed", endReason: "revoked" } }],
    ["again", "access_denied:revoked"], ["unknown", "conflict:not_allowed"],
  ])
  expect(viaUi.calls).toEqual([
    { tool_call_id: "asked", situation: "executed", status: "ok", bytes: 3, allowed_attempt: 2 },
    { tool_call_id: "early", situation: "allowed", status: null, bytes: null, allowed_attempt: 1 },
    { tool_call_id: "unasked", situation: "approved", status: null, bytes: null, allowed_attempt: null },
  ])
})

it.each([["start_run", "limits"], ["set_budget", "agentId"], ["call_run_tool", "inputError"], ["claim_run", "leaseMs"]])("G13: dropping an argument in %s breaks parity", async (name, key) => {
  const mutant = tools.map(tool => tool.name !== name ? tool : {
    ...tool, call: (ctx: Context, args: unknown) => { const { [key]: _ignored, ...rest } = args as Args; return tool.call(ctx, rest) },
  })
  const [viaUi, viaMutant] = [await fixture(w), await fixture(w)]
  const uiTrace = await scenario(ui, viaUi)
  const mutated = await scenario(mcp(mutant), viaMutant)
  const leases = (f: Fixture) => w.world.db.fresh("SELECT lease_ms FROM scriptum_run_attempts WHERE organization_id = $1 ORDER BY attempt", [f.org.id])
  expect({ trace: mutated, effects: await effects(viaMutant), leases: await leases(viaMutant) }).not.toEqual({ trace: uiTrace, effects: await effects(viaUi), leases: await leases(viaUi) })
})

it("G13: IDs of another organization behave as unknown in every command and leave both untouched", async () => {
  const [mine, theirs] = [await fixture(w), await fixture(w)]
  const run = await theirs.open()
  const asked = unwrap(await service.callRunTool(theirs.worker, { runId: run.runId, leaseToken: run.leaseToken, stepIndex: 0, toolCallId: "a", tool: "mcp:crm/send", args: { note: "x" } }))
  const approvalId = asked.kind === "approval_required" ? asked.approvalId : ""
  const { skillId } = unwrap(await service.createSkill(theirs.editor, { key: "shared", name: "S" }))
  const { skillVersionId } = unwrap(await service.createSkillVersion(theirs.editor, { skillId, expectedLatestNumber: 0, instructions: "" }))
  // The same keys and intents live side by side.
  unwrap(await service.createSkill(mine.editor, { key: "shared", name: "S" }))
  expect(await mine.start({ intentId: "same" })).not.toBe(await theirs.start({ intentId: "same" }))
  const { agentId, agentVersionId } = theirs
  const lease = { runId: run.runId, leaseToken: run.leaseToken }
  const human = mcp(tools)(mine.editor)
  const worker = mcp(tools)(mine.worker)
  const before = [await footprint(w, mine.org.id), await footprint(w, theirs.org.id)]
  const crossed: Record<string, Promise<Result<unknown>>> = {}
  const cross = (entry: ReturnType<Channel>, name: string, args: Args) => { crossed[name] = entry(name, args) }
  cross(human, "create_skill_version", { skillId, expectedLatestNumber: 1, instructions: "" })
  cross(human, "create_agent_version", { agentId, expectedLatestNumber: 1, instructions: "", model: { capability: "quality" }, autonomy: "propose" })
  cross(human, "activate_agent_version", { agentId, agentVersionId, expectedCurrentVersionId: agentVersionId })
  cross(human, "archive_agent", { agentId, expectedCurrentVersionId: agentVersionId })
  cross(human, "get_agent", { agentId })
  cross(human, "get_agent_version", { agentVersionId })
  cross(human, "get_skill_version", { skillVersionId })
  cross(human, "set_budget", { agentId, limitMicros: 1, expectedLimitMicros: null })
  cross(human, "get_budget", { agentId })
  cross(human, "start_run", { agentId, intentId: "x", task: { kind: "revision", postId: mine.postId, targetLanguage: "pt-BR", baseRevisionId: mine.p1 } })
  cross(human, "get_run", { runId: run.runId })
  cross(human, "cancel_run", { runId: run.runId })
  cross(human, "decide_approval", { approvalId, decision: "approved" })
  cross(human, "purge_run", { runId: run.runId })
  cross(worker, "claim_run", { runId: run.runId })
  cross(worker, "renew_lease", lease)
  cross(worker, "reserve_step", { ...lease, stepIndex: 1, estimatedInputTokens: 1 })
  cross(worker, "settle_step", { ...lease, stepIndex: 0, ...settled })
  cross(worker, "call_run_tool", { ...lease, stepIndex: 0, toolCallId: "a", tool: "mcp:crm/send", args: {} })
  cross(worker, "record_tool_result", { ...lease, toolCallId: "a", status: "ok", bytes: 1 })
  cross(worker, "finish_run", { ...lease, outcome: "succeeded" })
  cross(worker, "register_memory_write", { ...lease, attempt: 1 })
  for (const [name, result] of Object.entries(crossed)) expect(refusal(await result), name).toBe("not_found")
  const leaked = JSON.stringify(await Promise.all(Object.values(crossed)))
  for (const secret of [run.runId, agentId, approvalId, theirs.org.id]) expect(leaked).not.toContain(secret)

  // Task IDs: the post is unknown; a revision that does not fit answers the same in the three cases.
  const start = (task: object) => service.startRun(mine.editor, { agentId: mine.agentId, intentId: randomUUID(), task: task as never })
  for (const postId of [randomUUID(), theirs.postId]) expect(refusal(await start({ kind: "revision", postId, targetLanguage: "pt-BR", baseRevisionId: null }))).toBe("not_found")
  for (const [field, foreignLanguage] of [["baseRevisionId", mine.e1], ["sourceRevisionId", mine.p1], ["targetBaseRevisionId", mine.e1]] as const) {
    const task = field === "baseRevisionId" ? { kind: "revision", postId: mine.postId, targetLanguage: "pt-BR", baseRevisionId: mine.p1 }
      : { kind: "translation", postId: mine.postId, sourceLanguage: "en", sourceRevisionId: mine.e1, targetLanguage: "pt-BR", targetBaseRevisionId: mine.p1 }
    const answers = await Promise.all([randomUUID(), theirs.p1, foreignLanguage].map(id => start({ ...task, [field]: id })))
    expect(answers[0]).toMatchObject({ ok: false, error: { code: "invalid_input", issues: [{ path: `task.${field}` }] } })
    expect(new Set(answers.map(answer => JSON.stringify(answer))).size).toBe(1)
  }
  expect([await footprint(w, mine.org.id), await footprint(w, theirs.org.id)]).toEqual(before)
})

it("G11/G13: telemetry has exact keys, the frozen model only on authorized worker commands, and never IDs or content", async () => {
  const f = await fixture(w)
  w.world.telemetry.length = 0
  const secret = "secret-note"
  const run = await f.open()
  const lease = { runId: run.runId, leaseToken: run.leaseToken }
  const send = { ...lease, stepIndex: 0, toolCallId: "call-id-1", tool: "mcp:crm/send", args: { note: secret } }
  unwrap(await service.callRunTool(f.worker, send))
  unwrap(await service.callRunTool(f.worker, { ...send, toolCallId: "effect", tool: "host:lookup", args: { term: "term-text" } }))
  unwrap(await service.renewLease(f.worker, lease))
  unwrap(await service.registerMemoryWrite(f.worker, { ...lease, attempt: 1 }))
  unwrap(await service.recordToolResult(f.worker, { ...lease, toolCallId: "effect", status: "ok", bytes: 1 }))
  unwrap(await service.settleStep(f.worker, { ...lease, stepIndex: 0, ...settled }))
  const [approval] = unwrap(await service.getRun(f.editor, { runId: run.runId })).approvals
  unwrap(await service.decideApproval(f.editor, { approvalId: approval!.approvalId, decision: "approved" }))
  const { leaseToken } = await f.claim(run.runId)
  await revokeExecution(w, f.org, delegation(f.org))
  expect(refusal(await service.callRunTool(f.worker, { ...send, leaseToken }))).toBe("access_denied:revoked")
  unwrap(await service.reapRuns({}))
  const worker = new Set(["claimRun", "renewLease", "reserveStep", "settleStep", "callRunTool", "recordToolResult", "finishRun", "registerMemoryWrite"])
  const base = ["command", "durationMs", "outcome", "packageVersion", "policyAttempts"]
  const keys = (event: TelemetryEvent) => Object.keys(event).sort()
  for (const event of w.world.telemetry) {
    const denied = event.command === "callRunTool" && event.outcome === "access_denied"
    const expected = worker.has(event.command) && !denied ? [...base, "agent"] : [...base]
    if (event.command === "settleStep") expected.push("usage")
    expect(keys(event), event.command).toEqual(expected.sort())
    if (event.agent) expect(event.agent).toEqual({ provider: unitModel.provider, modelId: unitModel.modelId })
  }
  expect(w.world.telemetry.find(event => event.command === "settleStep")!.usage).toEqual({ inputTokens: 100, outputTokens: 50, costMicros: 200, durationMs: 700 })
  expect(new Set(w.world.telemetry.map(event => event.command))).toEqual(new Set([...worker].filter(name => name !== "finishRun").concat("startRun", "getRun", "decideApproval", "reapRuns", "reapRuns.item")))
  const emitted = JSON.stringify(w.world.telemetry)
  for (const value of [secret, "term-text", "call-id-1", run.runId, f.org.id, f.agentId, f.agentVersionId, f.editor.actor.id, f.worker.actor.id, f.worker.delegationId!, run.leaseToken, "mcp:crm/send"]) {
    expect(emitted).not.toContain(value)
  }
})

it("G11: arguments, instructions and tokens live only in their columns; actors never reach events", async () => {
  const f = await fixture(w, { instructions: "INSTRUCTIONS-TEXT" })
  const run = await f.open({ task: { input: { brief: "TASK-BRIEF" } } })
  const lease = { runId: run.runId, leaseToken: run.leaseToken }
  expect(run.claim.snapshot.task).toMatchObject({ input: { brief: "TASK-BRIEF" } })
  expect(run.claim.agentVersion).toMatchObject({ instructions: "INSTRUCTIONS-TEXT", number: 1 })
  unwrap(await service.callRunTool(f.worker, { ...lease, stepIndex: 0, toolCallId: "a", tool: "mcp:crm/send", args: { note: "ARGUMENT-TEXT" } }))
  unwrap(await service.callRunTool(f.worker, { ...lease, stepIndex: 0, toolCallId: "b", tool: "host:lookup", args: { term: "LOOKUP-TERM" } }))
  unwrap(await service.callRunTool(f.worker, { ...lease, stepIndex: 0, toolCallId: "c", tool: "propose_revision", args: { content: content("PROPOSED-TITLE", "r") } }))
  await service.callRunTool(f.worker, { ...lease, stepIndex: 0, toolCallId: "d", tool: "host:lookup", args: { term: 1, note: "INVALID-ARGUMENT" } })
  const tables = await w.world.db.fresh<{ name: string }>("SELECT tablename AS name FROM pg_tables WHERE tablename LIKE 'scriptum_%' AND tablename <> 'scriptum_migrations'")
  const found = new Map<string, Set<string>>()
  const secrets = ["TASK-BRIEF", "INSTRUCTIONS-TEXT", "ARGUMENT-TEXT", "LOOKUP-TERM", "PROPOSED-TITLE", "INVALID-ARGUMENT", run.leaseToken]
  for (const { name } of tables) {
    for (const { row } of await w.world.db.fresh<{ row: Record<string, unknown> }>(`SELECT to_jsonb(t) AS row FROM ${name} t WHERE organization_id = $1`, [f.org.id])) {
      for (const [column, value] of Object.entries(row)) for (const secret of secrets) {
        if (JSON.stringify(value)?.includes(secret)) found.set(secret, (found.get(secret) ?? new Set()).add(`${name}.${column}`))
      }
    }
  }
  expect(Object.fromEntries([...found].map(([secret, columns]) => [secret, [...columns]]))).toEqual({
    "TASK-BRIEF": ["scriptum_runs.task_input"], "INSTRUCTIONS-TEXT": ["scriptum_agent_versions.instructions"],
    "ARGUMENT-TEXT": ["scriptum_approvals.arguments"], "PROPOSED-TITLE": ["scriptum_proposals.result"],
  })
  const events = JSON.stringify(await w.world.db.fresh("SELECT type, data FROM scriptum_events WHERE organization_id = $1", [f.org.id]))
  for (const actor of [f.editor.actor.id, f.worker.actor.id, f.worker.delegationId!]) expect(events).not.toContain(actor)

  const summary = unwrap(await service.listRuns(f.editor, {})).items[0]!
  expect(Object.keys(summary).sort()).toEqual(["agentId", "agentVersion", "agentVersionId", "costMicros", "counters", "endReason", "purgedAt", "runId", "state", "usage"])
  const detail = unwrap(await service.getRun(f.editor, { runId: run.runId }))
  expect(Object.keys(detail.attempts[0]!).sort()).toEqual(["attempt", "claimedAt", "doneAt", "endReason", "executorId", "leaseExpiresAt"])
  expect(Object.keys(detail.steps[0]!).sort()).toEqual(["attempt", "costMicros", "durationMs", "finishReason", "reservedMicros", "settledAt", "stepIndex", "usage"])
  expect(Object.keys(detail.toolCalls[0]!).sort()).toEqual(["approvalId", "argsHash", "bytes", "situation", "status", "tool", "toolCallId"])
  expect(Object.keys(detail.approvals[0]!).sort()).toEqual(["actionable", "approvalId", "arguments", "decidedAt", "decidedBy", "effect", "hidden", "state", "tool", "toolCallId"])
})

it("G11/item 3: costMicros is the same exact number everywhere, or null everywhere outside the safe range", async () => {
  const f = await fixture(w)
  const run = await f.open()
  unwrap(await service.settleStep(f.worker, { runId: run.runId, leaseToken: run.leaseToken, stepIndex: 0, ...settled }))
  const read = async () => {
    w.clock.advance(61_000)
    const { progress } = await f.claim(run.runId)
    const item = unwrap(await service.listRuns(f.editor, {})).items[0]!
    const detail = unwrap(await service.getRun(f.editor, { runId: run.runId }))
    return [progress.costMicros, item.costMicros, detail.costMicros, detail.steps[0]!.costMicros]
  }
  expect(await read()).toEqual([200, 200, 200, 200])
  // Only manual SQL can store this; the immutability guard has to be bypassed on purpose.
  await w.world.db.fresh(`DO $$ BEGIN
    ALTER TABLE scriptum_run_steps DISABLE TRIGGER USER;
    UPDATE scriptum_run_steps SET cost_micros = 9007199254740993 WHERE run_id = '${run.runId}';
    ALTER TABLE scriptum_run_steps ENABLE TRIGGER USER; END $$`)
  expect(await read()).toEqual([null, null, null, null])
})

it("G14: the opt-in is explicit, needs the capability of a real service and shares languages and limits with it", () => {
  const limits = { title: 40, maxTokensPerStep: 9_000, leaseMs: 20_000 }
  const options: AuthoringToolsOptions = { languages, limits }
  const plain = createAuthoringTools(service, options)
  expect(plain.map(tool => tool.name)).toEqual(tools.slice(0, plain.length).map(tool => tool.name))
  expect(plain).toHaveLength(29)
  const optIn: AgentAuthoringToolsOptions = { ...options, agents: true }
  const all: AuthoringTool[] = createAuthoringTools(service, optIn)
  expect(all.slice(plain.length).map(tool => tool.name)).toEqual(Object.keys(commands))
  for (const tool of all.slice(plain.length)) {
    expect(tool.annotations.readOnlyHint, tool.name).toBe(/^(get|list)_/.test(tool.name))
    expect(tool.annotations.destructiveHint, tool.name).toBe(["archive_agent", "set_budget", "cancel_run", "purge_run"].includes(tool.name))
    expect(tool.inputSchema.type).toBe("object")
  }
  const schema = (name: string) => all.find(tool => tool.name === name)!.inputSchema as unknown as { properties: Record<string, Record<string, unknown>> }
  expect(schema("reserve_step").properties.estimatedInputTokens).toMatchObject({ minimum: 0, maximum: 9_000 })
  expect(schema("claim_run").properties.leaseMs).toMatchObject({ minimum: 10_000, maximum: 20_000 })
  expect(schema("start_run").properties.task!.anyOf ?? schema("start_run").properties.task!.oneOf).toHaveLength(2)

  // @ts-expect-error a 0.4 service does not have AgentsRunner
  const legacy = () => createAuthoringTools(service as Scriptum, optIn)
  expect(legacy).not.toThrow()
  const code = (work: () => unknown) => { try { work(); return null } catch (error) { return error instanceof AgentsCapabilityError ? error.code : error } }
  expect(code(() => createAuthoringTools({ ...service }, optIn))).toBe("agents_capability_missing")
  expect(code(() => createAuthoringTools({ startRun: service.startRun } as never, optIn))).toBe("agents_capability_missing")
  expect(code(() => createAuthoringTools(service, { ...options, schedules: true } as never))).toBe("schedules_requires_agents")
  // A store written for 0.5 gives the agent commands without the schedules.
  const current = createPostgresStore({ pool: w.world.db.pool() })
  const older = { ...current, [AGENTS_STORE]: { version: 1, primitives: current[AGENTS_STORE].primitives.slice(0, -3) } }
  const withoutSchedules = createScriptum({ store: older as unknown as Store, policy: w.world.policy, blocks, languages })
  expect(createAuthoringTools(withoutSchedules, optIn)).toHaveLength(56)
  expect(code(() => createAuthoringTools(withoutSchedules, { ...options, agents: true, schedules: true }))).toBe("agent_scheduler_capability_missing")
  const scheduling: AgentSchedulerAuthoringToolsOptions = { ...options, agents: true, schedules: true }
  expect(createAuthoringTools(service, scheduling).slice(all.length).map(tool => tool.name)).toEqual([
    "create_agent_schedule", "cancel_agent_schedule", "resume_agent_schedule", "list_agent_schedules"])
  // @ts-expect-error schedules need the AgentScheduler capability
  void (() => createAuthoringTools(service as Scriptum & AgentsRunner, scheduling))
  // @ts-expect-error schedules without agents
  void (() => createAuthoringTools(service, { ...options, schedules: true }))
  expect(createAuthoringTools({ ...service }, options)).toHaveLength(29)
  expect(Object.keys(service).some(key => key.includes("agents"))).toBe(false)
})
