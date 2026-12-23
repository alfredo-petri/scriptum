import { afterAll, beforeAll, expect, it } from "vitest"
import type { AgentScheduler, Context, PolicyAction, Result } from "../src/index.ts"
import { createAuthoringTools, type AuthoringTool, type AuthoringToolDescriptor } from "../src/mcp/index.ts"
import { createAgentsWorld, delegator, events, fixture, footprint, refusal, type AgentsWorld, type Fixture, type Service } from "./support/agents.ts"
import { unwrap } from "./support/world.ts"

const languages = ["en", "pt-BR", "es"]
const limits = { scheduleMinIntervalMinutes: 30, pageSize: 7 }
let w: AgentsWorld
let service: Service
let tools: AuthoringToolDescriptor[]
beforeAll(async () => {
  w = await createAgentsWorld({ instances: 1, limits })
  service = w.services[0]!
  tools = createAuthoringTools(service, { languages, limits, agents: true, schedules: true })
})
afterAll(async () => {
  expect(w.world.lockViolations).toEqual([])
  await w?.close()
})

const commands: Record<string, Exclude<keyof AgentScheduler, "runDueAgentSchedules">> = {
  create_agent_schedule: "createAgentSchedule", cancel_agent_schedule: "cancelAgentSchedule",
  resume_agent_schedule: "resumeAgentSchedule", list_agent_schedules: "listAgentSchedules",
}
type Args = Record<string, unknown>
type Channel = (ctx: Context, name: string, args: Args) => Promise<Result<unknown>>
const ui: Channel = (ctx, name, args) => (service[commands[name]!] as unknown as (ctx: Context, args: Args) => Promise<Result<unknown>>)(ctx, args)
const mcp = (set: AuthoringTool[]): Channel => (ctx, name, args) => set.find(tool => tool.name === name)!.call(ctx, args)

async function prepared() {
  const f = await fixture(w)
  w.world.policy.grant(f.org.id, delegator(f.org), ["agent.schedule"], languages)
  return f
}

/** Outcomes and shapes of one life of a schedule; never random IDs. */
async function scenario(channel: Channel, f: Fixture) {
  const trace: Record<string, unknown> = {}
  const both = async (label: string, name: string, args: Args) => {
    trace[`${label}.delegated`] = refusal(await channel(f.worker, name, args))
    const result = await channel(f.editor, name, args)
    trace[label] = result.ok ? Object.keys(result.value as object).sort() : refusal(result)
    return (result.ok ? result.value : {}) as { scheduleId: string }
  }
  const task = { kind: "revision", postId: f.postId, targetLanguage: "pt-BR", input: { brief: "x" } }
  const creating = { agentId: f.agentId, agentVersionId: f.agentVersionId, task, intervalMinutes: 60, startAt: w.clock.now().toISOString(), limits: { maxSteps: 2 } }
  const { scheduleId } = await both("create", "create_agent_schedule", creating)
  await both("too often", "create_agent_schedule", { ...creating, intervalMinutes: 29 })
  await both("list", "list_agent_schedules", { limit: 5 })
  await both("resume active", "resume_agent_schedule", { scheduleId })
  await w.world.policy.revoke(f.org.id, delegator(f.org), ["agent.run"], ["pt-BR"])
  unwrap(await service.runDueAgentSchedules({}))
  await both("resume revoked", "resume_agent_schedule", { scheduleId })
  w.world.policy.grant(f.org.id, delegator(f.org), ["agent.run"] as PolicyAction[], ["pt-BR"])
  await service.advancePolicyVersion(f.org.id)
  await both("resume", "resume_agent_schedule", { scheduleId })
  unwrap(await service.runDueAgentSchedules({}))
  await both("cancel", "cancel_agent_schedule", { scheduleId })
  await both("cancel again", "cancel_agent_schedule", { scheduleId })
  return trace
}

async function effects(f: Fixture) {
  const [row] = await w.world.db.fresh(`SELECT
    (SELECT json_agg(json_build_array(state, owner_id = $2, interval_minutes, limits, task_input) ORDER BY created_at) FROM scriptum_agent_schedules WHERE organization_id = $1) AS schedules,
    (SELECT count(*)::int FROM scriptum_agent_schedule_triggers WHERE organization_id = $1) AS triggers,
    (SELECT count(*)::int FROM scriptum_agent_schedule_resumptions WHERE organization_id = $1) AS resumptions`, [f.org.id, f.editor.actor.id])
  return { ...row, events: (await events(w, f.org.id)).map(event => event.type) }
}

it("G09: UI and MCP give the schedule commands the same outcomes and effects, and refuse a delegated worker", async () => {
  const [viaUi, viaMcp] = [await prepared(), await prepared()]
  const trace = await scenario(ui, viaUi)
  expect(await scenario(mcp(tools), viaMcp)).toEqual(trace)
  expect(await effects(viaMcp)).toEqual(await effects(viaUi))
  expect(Object.entries(trace).filter(([label]) => label.endsWith(".delegated")).map(([, value]) => value)).toEqual([
    "access_denied", "invalid_input", ...Array(6).fill("access_denied")])
  expect(trace).toMatchObject({
    create: ["scheduleId", "state"], "too often": "invalid_input", list: ["cursor", "items"], "resume active": "conflict", "resume revoked": "access_denied",
    resume: ["scheduleId", "state"], cancel: ["scheduleId", "state"], "cancel again": ["scheduleId", "state"],
  })
  expect(await effects(viaUi)).toMatchObject({ triggers: 1, resumptions: 1 })
})

it.each([["create_agent_schedule", "limits"], ["create_agent_schedule", "intervalMinutes"], ["cancel_agent_schedule", "scheduleId"]])("G09: dropping an argument of %s breaks parity (%s)", async (name, key) => {
  const mutant = tools.map(tool => tool.name !== name ? tool : {
    ...tool, call: (ctx: Context, args: unknown) => { const { [key]: _ignored, ...rest } = args as Args; return tool.call(ctx, rest) },
  })
  const [viaUi, viaMutant] = [await prepared(), await prepared()]
  const trace = await scenario(ui, viaUi)
  expect({ trace: await scenario(mcp(mutant), viaMutant), effects: await effects(viaMutant) }).not.toEqual({ trace, effects: await effects(viaUi) })
})

it("G09: schedules of another organization behave as unknown through MCP", async () => {
  const [mine, theirs] = [await prepared(), await prepared()]
  const task = { kind: "revision", postId: theirs.postId, targetLanguage: "pt-BR" }
  const creating = { agentId: theirs.agentId, agentVersionId: theirs.agentVersionId, task, intervalMinutes: 60, startAt: w.clock.now().toISOString() }
  const { scheduleId } = unwrap(await mcp(tools)(theirs.editor, "create_agent_schedule", creating)) as { scheduleId: string }
  const before = await footprint(w, theirs.org.id)
  const call = mcp(tools)
  expect(refusal(await call(mine.editor, "create_agent_schedule", creating))).toBe("not_found")
  for (const name of ["cancel_agent_schedule", "resume_agent_schedule"]) expect(refusal(await call(mine.editor, name, { scheduleId }))).toBe("not_found")
  expect(unwrap(await call(mine.editor, "list_agent_schedules", {}))).toEqual({ items: [], cursor: null })
  expect(await footprint(w, theirs.org.id)).toEqual(before)
})

it("G09: the published schemas carry the languages and limits of the service", () => {
  const named = tools.filter(tool => tool.name in commands)
  expect(named.map(tool => tool.name)).toEqual(Object.keys(commands))
  for (const tool of named) {
    expect(tool.authoring).toBe(true)
    expect(tool.annotations).toMatchObject({ readOnlyHint: tool.name === "list_agent_schedules", destructiveHint: tool.name === "cancel_agent_schedule" })
    if (tool.name === "cancel_agent_schedule") expect(tool.description).toMatch(/confirm with a person first/i)
  }
  const schema = (name: string) => named.find(tool => tool.name === name)!.inputSchema as unknown as { properties: Record<string, Record<string, unknown>> }
  const { task, intervalMinutes, limits: narrowed } = schema("create_agent_schedule").properties
  expect(intervalMinutes).toMatchObject({ minimum: 30, maximum: 10_080 })
  expect(schema("list_agent_schedules").properties.limit).toMatchObject({ maximum: 7 })
  expect(Object.keys((narrowed as { properties: object }).properties)).not.toContain("scheduleMinIntervalMinutes")
  const kinds = (task!.oneOf ?? task!.anyOf) as { properties: Record<string, { enum?: string[] }>; additionalProperties: boolean }[]
  expect(kinds).toHaveLength(2)
  for (const kind of kinds) {
    expect(kind.properties.targetLanguage!.enum).toEqual(languages)
    expect(kind.additionalProperties).toBe(false)
    expect(Object.keys(kind.properties).filter(key => key.endsWith("RevisionId"))).toEqual([])
  }
})
