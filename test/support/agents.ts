import { randomUUID } from "node:crypto"
import { expect } from "vitest"
import type {
  AgentScheduler, AgentsRunner, AgentsStore, AgentsStoreTransaction, Context, DueRunner, ModelRegistryPort, PolicyAction, Result, RunMemoryPort, Scriptum, ToolRegistryPort,
} from "../../src/index.ts"
import { createPostgresStore } from "../../src/postgres/index.ts"
import { createWorld, organization, publishedPair, unwrap, type Organization, type World, type WorldOptions } from "./world.ts"

export type Service = Scriptum & DueRunner & AgentsRunner & AgentScheduler
type Model = NonNullable<Awaited<ReturnType<ModelRegistryPort["describe"]>>>
type Tool = NonNullable<Awaited<ReturnType<ToolRegistryPort["describe"]>>>
type Value<K extends keyof AgentsRunner> = Extract<Awaited<ReturnType<AgentsRunner[K]>>, { ok: true }> extends { value: infer V } ? V : never
export type Claim = Value<"claimRun">

const languages = ["en", "pt-BR", "es"]
const human: PolicyAction[] = [
  "agent.manage", "agent.read", "agent.run", "run.read", "run.cancel", "run.approve", "run.purge", "budget.manage", "budget.read",
  "publication.schedule", "publication.unpublish", "taxonomy.manage", "media.register", "media.read",
]
/** What every principal of a run needs for any task. */
export const execution: PolicyAction[] = ["run.execute", "revision.propose", "translation.complete", "revision.read", "source.read", "publication.read"]

/** One micro per token in and two per token out, so costs in tests can be read directly. */
export const unitModel: Model = {
  provider: "acme", modelId: "writer-1", maxOutputTokens: 8_000, pricing: { inputMicrosPerMillion: 1_000_000, outputMicrosPerMillion: 2_000_000 },
}
const lookup: Tool = {
  toolId: "host:lookup", source: "host", effect: "read", description: "Look up a glossary term", authoring: false,
  inputSchema: { type: "object", properties: { term: { type: "string", maxLength: 40 }, limit: { type: "integer", minimum: 1 } }, required: ["term"] },
}
const send: Tool = {
  toolId: "mcp:crm/send", source: "mcp", server: "crm", effect: "external", description: "Send a note", authoring: false,
  inputSchema: { type: "object", properties: { note: { type: "string" } }, required: ["note"] },
}

export interface AgentsWorld {
  world: World
  /** Independent service instances over the same database. */
  services: Service[]
  store: AgentsStore
  clock: { current: number; now(): Date; advance(ms: number): void }
  models: Map<string, Model>
  tools: Map<string, Tool>
  /** Fails both host registries while set. */
  outage: { registry: boolean }
  /** Runs before the named store primitive of an instance; delete it to stop. */
  before: Map<string, (instance: number, args: unknown[]) => void | Promise<void>>
  close(): Promise<void>
}

export async function createAgentsWorld(options: {
  instances?: number; limits?: Record<string, number>; agents?: Record<string, unknown>; memory?: RunMemoryPort; extra?: WorldOptions
} = {}): Promise<AgentsWorld> {
  const clock = {
    current: Date.parse("2026-05-10T12:00:00.000Z"),
    now() { return new Date(this.current) },
    advance(ms: number) { this.current += ms },
  }
  const models = new Map([["quality", unitModel]])
  const tools = new Map([lookup, send].map(tool => [tool.toolId, tool]))
  const outage = { registry: false }
  const answer = <T>(value: T | undefined) => {
    if (outage.registry) throw new Error("registry down")
    return value ?? null
  }
  const world = await createWorld(options.instances ?? 2, {
    clock, ...(options.limits ? { limits: options.limits } : {}),
    agents: {
      enabled: true,
      models: { describe: async ({ capability }: { capability: string }) => answer(models.get(capability)) },
      tools: { describe: async ({ toolId }: { toolId: string }) => answer(tools.get(toolId)) },
      ...(options.memory ? { memory: options.memory } : {}),
      ...options.agents,
    },
    ...options.extra,
  })
  const before: AgentsWorld["before"] = new Map()
  world.before = (method, instance, args) => before.get(method)?.(instance, args)
  return {
    world, clock, models, tools, outage, before, services: world.instances as Service[],
    store: createPostgresStore({ pool: world.db.pool() }), close: () => world.close(),
  }
}

export interface Fixture {
  org: Organization
  /** Delegator and approver. */
  editor: Context
  worker: Context
  postId: string
  /** English draft. */
  e1: string
  /** Published Brazilian Portuguese revision. */
  p1: string
  agentId: string
  agentVersionId: string
  start(options?: { intentId?: string; limits?: Record<string, number>; task?: Record<string, unknown> }): Promise<string>
  claim(runId: string, options?: { instance?: number; leaseMs?: number; worker?: Context }): Promise<Claim>
  /** Claims a new run and opens its first step. */
  open(options?: { limits?: Record<string, number>; leaseMs?: number; task?: Record<string, unknown> }): Promise<{ runId: string; leaseToken: string; attempt: number; claim: Claim }>
}

export async function fixture(w: AgentsWorld, options: {
  task?: "revision" | "translation"; tools?: string[]; autonomy?: "supervised" | "propose"; limits?: Record<string, number>; budget?: number | null
  instructions?: string
} = {}): Promise<Fixture> {
  const service = w.services[0]!
  const org = organization(w.world)
  const editor = org.editor
  const worker = org.executor
  w.world.policy.grant(org.id, `actor:${editor.actor.id}`, human, [...languages, "*"])
  for (const principal of principals(org)) w.world.policy.grant(org.id, principal, execution, languages)
  const { postId, e1, p1 } = await publishedPair(service, org)
  if (options.budget !== null) unwrap(await service.setBudget(editor, { limitMicros: options.budget ?? 100_000_000, expectedLimitMicros: null }))
  const { agentId } = unwrap(await service.createAgent(editor, { key: `writer-${randomUUID()}`, name: "Writer" }))
  const { agentVersionId } = unwrap(await service.createAgentVersion(editor, {
    agentId, expectedLatestNumber: 0, instructions: options.instructions ?? "Write well", skillVersionIds: [], model: { capability: "quality" },
    tools: options.tools ?? ["read_task_variant", "propose_revision", "propose_translation", "host:lookup", "mcp:crm/send"],
    autonomy: options.autonomy ?? "propose", outputs: ["revision", "translation"], ...(options.limits ? { limits: options.limits } : {}),
  }))
  unwrap(await service.activateAgentVersion(editor, { agentId, agentVersionId, expectedCurrentVersionId: null }))
  const task = options.task === "translation"
    ? { kind: "translation" as const, postId, sourceLanguage: "en", sourceRevisionId: e1, targetLanguage: "pt-BR", targetBaseRevisionId: p1 }
    : { kind: "revision" as const, postId, targetLanguage: "pt-BR", baseRevisionId: p1 }
  const start: Fixture["start"] = async (run = {}) => unwrap(await service.startRun(editor, {
    agentId, intentId: run.intentId ?? randomUUID(), task: { ...task, ...run.task } as never, ...(run.limits ? { limits: run.limits } : {}),
  })).runId
  const claim: Fixture["claim"] = async (runId, { instance = 0, leaseMs, worker: by = worker } = {}) =>
    unwrap(await w.services[instance]!.claimRun(by, { runId, ...(leaseMs ? { leaseMs } : {}) }))
  return {
    org, editor, worker, postId, e1, p1, agentId, agentVersionId, start, claim,
    async open(run = {}) {
      const runId = await start(run)
      const claimed = await claim(runId, run.leaseMs ? { leaseMs: run.leaseMs } : {})
      unwrap(await service.reserveStep(worker, { runId, leaseToken: claimed.leaseToken, stepIndex: 0, estimatedInputTokens: 100 }))
      return { runId, leaseToken: claimed.leaseToken, attempt: claimed.attempt, claim: claimed }
    },
  }
}

export const principals = (org: Organization) =>
  [`actor:${org.editor.actor.id}`, `executor:${org.executor.actor.id}`, `delegation:${org.executor.delegationId}`]
export const delegator = (org: Organization) => `actor:${org.editor.actor.id}`
export const executor = (org: Organization) => `executor:${org.executor.actor.id}`
export const delegation = (org: Organization) => `delegation:${org.executor.delegationId}`

/** Revokes `run.execute` in the task language, as a host does. */
export const revokeExecution = (w: AgentsWorld, org: Organization, principal: string, action: PolicyAction = "run.execute", language = "pt-BR") =>
  w.world.policy.revoke(org.id, principal, [action], [language])

export const settled = { usage: { inputTokens: 100, outputTokens: 50 }, durationMs: 700, finishReason: "tool-calls" as const }

export function refusal(result: Result<unknown>) {
  if (result.ok) throw new Error(`Expected a refusal, got ${JSON.stringify(result.value)}`)
  const { code, reason } = result.error
  return reason === undefined ? code : `${code}:${reason}`
}

export const inStore = <T>(w: AgentsWorld, work: (tx: AgentsStoreTransaction) => Promise<T>) => w.store.transaction(work)
export const runRow = async (w: AgentsWorld, org: string, runId: string) => (await inStore(w, tx => tx.getRun(org, runId, "read")))!

export async function events(w: AgentsWorld, org: string, type?: string) {
  const page = unwrap(await w.services[0]!.listEvents({ organizationId: org, after: null }))
  return type ? page.events.filter(event => event.type === type) : page.events
}
const terminal = ["run.succeeded", "run.failed", "run.cancelled", "budget.exhausted"]
export const terminalEvents = async (w: AgentsWorld, org: string, runId: string) =>
  (await events(w, org)).filter(event => terminal.includes(event.type) && event.data.runId === runId).map(event => [event.type, event.data.endReason ?? null])

/** Asserts a final state with everything that must come with it: closed attempt and lease, no pending approval, one event. */
export async function expectEnded(w: AgentsWorld, org: string, runId: string, state: string, endReason: string) {
  const run = await runRow(w, org, runId)
  expect({ state: run.state, endReason: run.endReason, lease: run.leaseHash, activeSince: run.activeSince }).toEqual({ state, endReason, lease: null, activeSince: null })
  expect(run.endedAt).toBeInstanceOf(Date)
  const attempts = await inStore(w, tx => tx.listRunAttempts(org, runId))
  expect(attempts.filter(attempt => attempt.endedAt === null)).toEqual([])
  const approvals = await inStore(w, tx => tx.listRunApprovals(org, runId))
  expect(approvals.filter(approval => approval.state === "pending")).toEqual([])
  const type = state === "succeeded" ? "run.succeeded" : state === "cancelled" ? "run.cancelled" : endReason === "budget_exhausted" ? "budget.exhausted" : "run.failed"
  expect(await terminalEvents(w, org, runId)).toEqual([[type, state === "failed" ? endReason : null]])
}

/** Totals and ledger of a budget scope in one month; the ledger always adds up to both totals. */
export async function budget(w: AgentsWorld, org: string, agentId: string | null = null, period = w.clock.now().toISOString().slice(0, 7)) {
  const row = await inStore(w, tx => tx.getBudgetPeriod(org, agentId, period, false))
  const [ledger] = await w.world.db.fresh<{ total: string }>(`SELECT coalesce(sum(amount_micros), 0)::text AS total FROM scriptum_budget_ledger
    WHERE organization_id = $1 AND agent_id IS NOT DISTINCT FROM $2 AND period = $3`, [org, agentId, period])
  const totals = { settled: row?.settledMicros ?? 0, reserved: row?.reservedMicros ?? 0 }
  expect(Number(ledger!.total)).toBe(totals.settled + totals.reserved)
  return totals
}

/** Everything a refused command must leave untouched. */
export async function footprint(w: AgentsWorld, org: string) {
  const [row] = await w.world.db.fresh(`SELECT
    (SELECT json_agg(r ORDER BY id) FROM (SELECT id, state, end_reason, current_attempt, active_ms, delegation_id, lease_hash, lease_expires_at FROM scriptum_runs WHERE organization_id = $1) r) AS runs,
    (SELECT json_agg(a ORDER BY run_id, attempt) FROM scriptum_run_attempts a WHERE organization_id = $1) AS attempts,
    (SELECT json_agg(s ORDER BY run_id, step_index) FROM scriptum_run_steps s WHERE organization_id = $1) AS steps,
    (SELECT json_agg(c ORDER BY run_id, tool_call_id) FROM scriptum_run_tool_calls c WHERE organization_id = $1) AS calls,
    (SELECT json_agg(p ORDER BY id) FROM scriptum_approvals p WHERE organization_id = $1) AS approvals,
    (SELECT json_agg(m ORDER BY run_id) FROM (SELECT run_id, required, epoch, sealed_at FROM scriptum_run_memory WHERE organization_id = $1) m) AS memory,
    (SELECT json_agg(b ORDER BY id) FROM (SELECT id, limit_micros, settled_micros, reserved_micros FROM scriptum_budget_periods WHERE organization_id = $1) b) AS periods,
    (SELECT count(*)::int FROM scriptum_budget_ledger WHERE organization_id = $1) AS ledger,
    (SELECT json_agg(p ORDER BY id) FROM (SELECT id, state FROM scriptum_proposals WHERE organization_id = $1) p) AS proposals,
    (SELECT count(*)::int FROM scriptum_operations WHERE organization_id = $1) AS operations,
    (SELECT count(*)::int FROM scriptum_events WHERE organization_id = $1) AS events`, [org])
  return row
}

/** Stops an instance inside a store primitive until released; `about` picks the call by one of its arguments, or by a test on them. */
export function holdBefore(w: AgentsWorld, method: string, instance: number, about?: unknown) {
  const arrived = Promise.withResolvers<void>()
  const gate = Promise.withResolvers<void>()
  let used = false
  w.before.set(method, async (current, args) => {
    if (current !== instance || used || (typeof about === "function" ? !about(args) : about !== undefined && !args.includes(about))) return
    used = true
    arrived.resolve()
    await gate.promise
  })
  return { arrived: arrived.promise, release: () => { w.before.delete(method); gate.resolve() } }
}

/** Waits until PostgreSQL itself reports a session of this database blocked on a lock. */
export async function untilBlocked(w: { world: Pick<World, "db"> }, count = 1) {
  const deadline = Date.now() + 15_000
  for (;;) {
    const [row] = await w.world.db.fresh<{ n: number }>(
      "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'")
    if (row!.n >= count) return
    if (Date.now() > deadline) throw new Error("No session ever waited for a lock")
  }
}
