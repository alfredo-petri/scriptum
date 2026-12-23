import { randomUUID } from "node:crypto"
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest"
import { AGENTS_STORE, createScriptum, type AgentsStore, type AgentsStoreTransaction, type Context, type PolicyAction, type Store } from "../src/index.ts"
import { createPostgresStore } from "../src/postgres/index.ts"
import {
  createAgentsWorld, delegation, delegator, events, execution, expectEnded, fixture, footprint, holdBefore, inStore, refusal, runRow, untilBlocked,
  type AgentsWorld, type Fixture, type Service,
} from "./support/agents.ts"
import { blocks, content, unwrap } from "./support/world.ts"

const languages = ["en", "pt-BR", "es"]
const MINUTE = 60_000
let w: AgentsWorld
let one: Service
let two: Service
beforeAll(async () => { w = await createAgentsWorld(); [one, two] = w.services as [Service, Service] })
beforeEach(async () => {
  // Every test owns the whole rotation.
  await w.world.db.fresh("UPDATE scriptum_agent_schedules SET state = 'cancelled', task_input = NULL, next_run_at = NULL WHERE state <> 'cancelled'")
  await w.world.db.fresh("UPDATE scriptum_runs SET state = 'cancelled', end_reason = 'cancelled', ended_at = now(), lease_hash = NULL, lease_expires_at = NULL, active_since = NULL WHERE state IN ('queued', 'running', 'awaiting_approval')")
})
afterAll(async () => {
  expect(w.world.lockViolations).toEqual([])
  await w?.close()
})

type ReapReport = Extract<Awaited<ReturnType<Service["reapRuns"]>>, { ok: true }>["value"]
const iso = (offset = 0) => new Date(w.clock.current + offset).toISOString()
type Create = Parameters<Service["createAgentSchedule"]>[1]

async function scheduled(options: Parameters<typeof fixture>[1] = {}) {
  const f = await fixture(w, options)
  w.world.policy.grant(f.org.id, delegator(f.org), ["agent.schedule"], languages)
  const task = options.task === "translation"
    ? { kind: "translation" as const, postId: f.postId, sourceLanguage: "en", targetLanguage: "pt-BR" }
    : { kind: "revision" as const, postId: f.postId, targetLanguage: "pt-BR" }
  const input: Create = { agentId: f.agentId, agentVersionId: f.agentVersionId, task, intervalMinutes: 60, startAt: iso() }
  const create = async (extra: Partial<Create> = {}) => unwrap(await one.createAgentSchedule(f.editor, { ...input, ...extra })).scheduleId
  return { ...f, input, create }
}
const row = async (f: Fixture, id: string) => (await inStore(w, tx => tx.getAgentSchedule(f.org.id, id, "read")))!
const due = async (service = one, input = {}) => unwrap(await service.runDueAgentSchedules(input))
const none = { created: 0, skipped: 0, failed: 0, unavailable: 0, internal_error: 0, cursor: null }
const runsOf = (f: Fixture) => w.world.db.fresh<{ id: string; slot: Date; state: string; delegator_id: string }>(`SELECT r.id, t.slot, r.state, r.delegator_id FROM scriptum_agent_schedule_triggers t
  JOIN scriptum_runs r ON r.organization_id = t.organization_id AND r.id = t.run_id WHERE t.organization_id = $1 ORDER BY t.slot`, [f.org.id])
const finish = async (f: Fixture, runId: string) => {
  const { leaseToken } = await f.claim(runId)
  unwrap(await one.finishRun(f.worker, { runId, leaseToken, outcome: "succeeded" }))
}

it("G09: an occurrence freezes the current revisions in a run of the owner, and nothing is published", async () => {
  const f = await scheduled()
  const scheduleId = await f.create({ limits: { maxSteps: 3 }, task: { kind: "revision", postId: f.postId, targetLanguage: "pt-BR", readLanguages: ["pt-BR", "en"], input: { brief: "weekly" } } })
  expect(await row(f, scheduleId)).toMatchObject({ state: "active", ownerId: f.editor.actor.id, taskKind: "revision", readLanguages: ["pt-BR", "en"] })
  const { revisionId: p2 } = unwrap(await one.saveDraft(f.editor, { postId: f.postId, language: "pt-BR", expectedRevisionId: f.p1, ...content("Filas 2", "filas") }))
  expect(await due()).toEqual({ ...none, created: 1 })
  const [run] = await runsOf(f)
  const stored = await runRow(w, f.org.id, run!.id)
  expect(stored).toMatchObject({
    state: "queued", delegatorId: f.editor.actor.id, agentVersionId: f.agentVersionId, taskKind: "revision", targetLanguage: "pt-BR", readLanguages: ["pt-BR", "en"],
    taskInput: { kind: "revision", baseRevisionId: p2, input: { brief: "weekly" } }, limits: { maxSteps: 3, maxToolCalls: 50 },
  })
  expect(await events(w, f.org.id, "agent_schedule.triggered")).toMatchObject([{ data: { scheduleId, runId: run!.id } }])
  await finish(f, run!.id)
  expect(unwrap(await one.getVariant(f.editor, { postId: f.postId, language: "pt-BR" }))).toMatchObject({ publishedRevisionId: f.p1, revisionId: p2 })

  const t = await scheduled({ task: "translation" })
  await t.create()
  await due()
  const [translation] = await runsOf(t)
  expect((await runRow(w, t.org.id, translation!.id)).taskInput).toEqual({ kind: "translation", postId: t.postId, sourceLanguage: "en", sourceRevisionId: t.e1, targetLanguage: "pt-BR", targetBaseRevisionId: t.p1 })
  await t.claim(translation!.id)
})

it("G09: two instances create one run per window; an active run skips the window and only the last missed one is recovered", async () => {
  const f = await scheduled()
  const scheduleId = await f.create()
  const paused = holdBefore(w, "insertAgentScheduleTrigger", 0)
  const first = due(one)
  await paused.arrived
  // The other instance does not wait for the row: it skips it.
  expect(await due(two)).toEqual({ ...none, skipped: 1 })
  paused.release()
  expect(await first).toEqual({ ...none, created: 1 })
  expect(await due()).toEqual(none)

  w.clock.advance(60 * MINUTE)
  expect(await due()).toEqual({ ...none, skipped: 1 })
  expect(await due()).toEqual(none)
  const [run] = await runsOf(f)
  await finish(f, run!.id)
  // The skipped window is gone; five more pass before the host comes back.
  expect(await due()).toEqual(none)
  w.clock.advance(5 * 60 * MINUTE + 7 * MINUTE)
  expect(await due()).toEqual({ ...none, created: 1 })
  expect(await due()).toEqual(none)
  const slots = (await runsOf(f)).map(item => item.slot.getTime())
  expect(slots).toHaveLength(2)
  expect(slots[1]! - slots[0]!).toBe(6 * 60 * MINUTE)
  expect((await row(f, scheduleId)).nextRunAt!.getTime() - slots[1]!).toBe(60 * MINUTE)
})

it("G09: a start in the past is only the anchor of the interval, and one too far ahead is refused", async () => {
  const f = await scheduled()
  const scheduleId = await f.create({ startAt: iso(-90 * MINUTE) })
  expect((await row(f, scheduleId)).nextRunAt!.getTime() - w.clock.current).toBe(30 * MINUTE)
  expect(await due()).toEqual(none)
  for (const startAt of [iso(366 * 24 * 60 * MINUTE), "tomorrow", "2026-05-10T12:00:00"]) {
    expect(refusal(await one.createAgentSchedule(f.editor, { ...f.input, startAt }))).toBe("invalid_input")
  }
})

it.each([["runDueAgentSchedules", 0], ["cancelAgentSchedule", 1]])("G09: a cancellation and an occurrence serialize when %s holds the schedule first", async (_, holder) => {
  const f = await scheduled()
  const scheduleId = await f.create()
  const cancel = () => two.cancelAgentSchedule(f.editor, { scheduleId })
  const paused = holdBefore(w, holder === 0 ? "insertAgentScheduleTrigger" : "updateAgentSchedule", holder)
  if (holder === 0) {
    const firing = due(one)
    await paused.arrived
    const cancelling = cancel()
    await untilBlocked(w)
    paused.release()
    expect(await firing).toEqual({ ...none, created: 1 })
    unwrap(await cancelling)
    expect(await runsOf(f)).toMatchObject([{ state: "queued" }])
  } else {
    const cancelling = cancel()
    await paused.arrived
    expect(await due(one)).toEqual({ ...none, skipped: 1 })
    paused.release()
    unwrap(await cancelling)
    expect(await runsOf(f)).toEqual([])
  }
  expect(await row(f, scheduleId)).toMatchObject({ state: "cancelled", taskInput: null, nextRunAt: null, ownerId: f.editor.actor.id })
  w.clock.advance(60 * MINUTE)
  expect(await due()).toEqual(none)
  // Repeating the cancellation changes nothing.
  expect(unwrap(await cancel())).toEqual({ scheduleId, state: "cancelled" })
  expect(await events(w, f.org.id, "agent_schedule.cancelled")).toHaveLength(1)
})

it("G09: a revoked owner suspends the schedule; another person resumes it without taking it over", async () => {
  const f = await scheduled()
  const scheduleId = await f.create()
  await w.world.policy.revoke(f.org.id, delegator(f.org), ["agent.run"], ["pt-BR"])
  expect(await due()).toEqual({ ...none, failed: 1 })
  expect(await row(f, scheduleId)).toMatchObject({ state: "suspended", suspensionReason: "revoked", taskInput: expect.any(Object) })
  expect(await runsOf(f)).toEqual([])
  expect((await events(w, f.org.id)).filter(event => /^agent_schedule\.(failed|suspended)$/.test(event.type)).map(event => [event.type, event.data])).toEqual([
    ["agent_schedule.failed", { scheduleId, code: "revoked" }], ["agent_schedule.suspended", { scheduleId }],
  ])
  expect(await due()).toEqual(none)

  const other: Context = { organizationId: f.org.id, actor: { id: `other-${randomUUID()}`, kind: "human" } }
  const resume = (by = other) => one.resumeAgentSchedule(by, { scheduleId })
  expect(refusal(await resume())).toBe("access_denied")
  w.world.policy.grant(f.org.id, `actor:${other.actor.id}`, ["agent.schedule"], languages)
  expect(refusal(await resume())).toBe("access_denied") // without the reads of the task
  w.world.policy.grant(f.org.id, `actor:${other.actor.id}`, ["revision.read"], languages)
  expect(refusal(await resume())).toBe("access_denied") // the owner is still revoked
  expect(refusal(await resume(f.worker))).toBe("access_denied")
  expect((await row(f, scheduleId)).state).toBe("suspended")
  w.world.policy.grant(f.org.id, delegator(f.org), ["agent.run"], ["pt-BR"])
  await one.advancePolicyVersion(f.org.id)
  expect(unwrap(await resume())).toEqual({ scheduleId, state: "active" })
  expect(refusal(await resume())).toBe("conflict")

  expect(await w.world.db.fresh("SELECT schedule_id, resumed_by FROM scriptum_agent_schedule_resumptions WHERE organization_id = $1", [f.org.id])).toEqual([{ schedule_id: scheduleId, resumed_by: other.actor.id }])
  const resumed = await events(w, f.org.id, "agent_schedule.resumed")
  expect(resumed.map(event => event.data)).toEqual([{ scheduleId }])
  expect(await due()).toEqual({ ...none, created: 1 })
  expect(await runsOf(f)).toMatchObject([{ delegator_id: f.editor.actor.id }])
  expect((await row(f, scheduleId)).ownerId).toBe(f.editor.actor.id)
})

async function suspendedSchedule() {
  const f = await scheduled()
  const scheduleId = await f.create()
  await w.world.policy.revoke(f.org.id, delegator(f.org), ["agent.run"], ["pt-BR"])
  expect(await due()).toEqual({ ...none, failed: 1 })
  w.world.policy.grant(f.org.id, delegator(f.org), ["agent.run"], ["pt-BR"])
  await one.advancePolicyVersion(f.org.id)
  expect(await row(f, scheduleId)).toMatchObject({ state: "suspended" })
  return { f, scheduleId }
}

it("round 1 item 7: concurrent resumes serialize on the row: one reactivates and the other conflicts", async () => {
  const { f, scheduleId } = await suspendedSchedule()
  const paused = holdBefore(w, "updateAgentSchedule", 0)
  const first = one.resumeAgentSchedule(f.editor, { scheduleId })
  await paused.arrived
  const second = two.resumeAgentSchedule(f.editor, { scheduleId })
  await untilBlocked(w)
  paused.release()
  const [won, lost] = await Promise.all([first, second])
  expect(unwrap(won)).toEqual({ scheduleId, state: "active" })
  expect(refusal(lost)).toBe("conflict")
  expect(await row(f, scheduleId)).toMatchObject({ state: "active", suspensionReason: null })
  expect(await w.world.db.fresh("SELECT count(*)::int AS n FROM scriptum_agent_schedule_resumptions WHERE organization_id = $1 AND schedule_id = $2", [f.org.id, scheduleId])).toEqual([{ n: 1 }])
  expect(await events(w, f.org.id, "agent_schedule.resumed")).toHaveLength(1)
})

it("round 1 item 7: resume and cancel serialize when resume commits first", async () => {
  const { f, scheduleId } = await suspendedSchedule()
  const paused = holdBefore(w, "updateAgentSchedule", 0)
  const resuming = one.resumeAgentSchedule(f.editor, { scheduleId })
  await paused.arrived
  const cancelling = two.cancelAgentSchedule(f.editor, { scheduleId })
  await untilBlocked(w)
  paused.release()
  expect(unwrap(await resuming)).toEqual({ scheduleId, state: "active" })
  expect(unwrap(await cancelling)).toEqual({ scheduleId, state: "cancelled" })
  expect(await row(f, scheduleId)).toMatchObject({ state: "cancelled", taskInput: null, nextRunAt: null })
  expect(await w.world.db.fresh("SELECT count(*)::int AS n FROM scriptum_agent_schedule_resumptions WHERE organization_id = $1 AND schedule_id = $2", [f.org.id, scheduleId])).toEqual([{ n: 1 }])
  expect(await events(w, f.org.id, "agent_schedule.resumed")).toHaveLength(1)
  expect(await events(w, f.org.id, "agent_schedule.cancelled")).toHaveLength(1)
})

it("round 1 item 7: resume and cancel serialize when cancel commits first", async () => {
  const { f, scheduleId } = await suspendedSchedule()
  const paused = holdBefore(w, "updateAgentSchedule", 1)
  const cancelling = two.cancelAgentSchedule(f.editor, { scheduleId })
  await paused.arrived
  const resuming = one.resumeAgentSchedule(f.editor, { scheduleId })
  await untilBlocked(w)
  paused.release()
  expect(unwrap(await cancelling)).toEqual({ scheduleId, state: "cancelled" })
  expect(refusal(await resuming)).toBe("conflict")
  expect(await row(f, scheduleId)).toMatchObject({ state: "cancelled", taskInput: null, nextRunAt: null })
  expect(await w.world.db.fresh("SELECT count(*)::int AS n FROM scriptum_agent_schedule_resumptions WHERE organization_id = $1 AND schedule_id = $2", [f.org.id, scheduleId])).toEqual([{ n: 0 }])
  expect(await events(w, f.org.id, "agent_schedule.resumed")).toHaveLength(0)
  expect(await events(w, f.org.id, "agent_schedule.cancelled")).toHaveLength(1)
})

it("round 1 item 7: resume and archiveAgent serialize when resume commits first", async () => {
  const { f, scheduleId } = await suspendedSchedule()
  const paused = holdBefore(w, "updateAgentSchedule", 0)
  const resuming = one.resumeAgentSchedule(f.editor, { scheduleId })
  await paused.arrived
  const archiving = two.archiveAgent(f.editor, { agentId: f.agentId, expectedCurrentVersionId: f.agentVersionId })
  await untilBlocked(w)
  paused.release()
  expect(unwrap(await resuming)).toEqual({ scheduleId, state: "active" })
  expect(unwrap(await archiving)).toMatchObject({ agentId: f.agentId, state: "archived" })
  expect(await row(f, scheduleId)).toMatchObject({ state: "active", taskInput: expect.any(Object) })
  expect(await due()).toEqual({ ...none, skipped: 1 })
  expect(unwrap(await one.reapRuns({}))).toMatchObject({ schedules: { cancelled: 1 } })
  expect(await row(f, scheduleId)).toMatchObject({ state: "cancelled", taskInput: null })
})

it("round 1 item 7: resume and archiveAgent serialize when archiveAgent commits first", async () => {
  const { f, scheduleId } = await suspendedSchedule()
  const paused = holdBefore(w, "archiveAgent", 1)
  const archiving = two.archiveAgent(f.editor, { agentId: f.agentId, expectedCurrentVersionId: f.agentVersionId })
  await paused.arrived
  const resuming = one.resumeAgentSchedule(f.editor, { scheduleId })
  await untilBlocked(w)
  paused.release()
  expect(unwrap(await archiving)).toMatchObject({ agentId: f.agentId, state: "archived" })
  expect(refusal(await resuming)).toBe("conflict:agent_archived")
  expect(await row(f, scheduleId)).toMatchObject({ state: "suspended", taskInput: expect.any(Object) })
  expect(await events(w, f.org.id, "agent_schedule.resumed")).toHaveLength(0)
  expect(unwrap(await one.reapRuns({}))).toMatchObject({ schedules: { cancelled: 1 } })
  expect(await row(f, scheduleId)).toMatchObject({ state: "cancelled", taskInput: null })
})

it("round 1 item 7: an instance that read a due window before another one confirmed skips it when it finally locks", async () => {
  const f = await scheduled()
  await f.create()
  const paused = holdBefore(w, "lockPolicyVersion", 0)
  const first = due(one)
  await paused.arrived
  expect(await due(two)).toEqual({ ...none, created: 1 })
  paused.release()
  expect(await first).toEqual({ ...none, skipped: 1 })
  expect(await runsOf(f)).toHaveLength(1)
})

it.each([["revocation", 1], ["occurrence", 0]])("G09: the owner is authorized under the locked version when the %s commits first", async (_, holder) => {
  const f = await scheduled()
  await f.create()
  const paused = holdBefore(w, holder === 0 ? "insertAgentScheduleTrigger" : "lockPolicyVersion", 0)
  const firing = due(one)
  await paused.arrived
  const revoking = w.world.policy.revoke(f.org.id, delegator(f.org), ["agent.run"], ["pt-BR"])
  if (holder === 0) await untilBlocked(w)
  else await revoking
  paused.release()
  expect(await firing).toEqual(holder === 0 ? { ...none, created: 1 } : { ...none, failed: 1 })
  await revoking
  expect(await runsOf(f)).toHaveLength(holder === 0 ? 1 : 0)
})

it("G09: schedules of an archived agent stop at once and reapRuns cancels them, active or suspended, with or without runs", async () => {
  const f = await scheduled()
  const active = await f.create()
  const idle = await f.create({ startAt: iso(60 * MINUTE) })
  expect(await due()).toEqual({ ...none, created: 1 })
  const suspended = await f.create()
  await w.world.policy.revoke(f.org.id, delegator(f.org), ["agent.run"], ["pt-BR"])
  await due()
  w.world.policy.grant(f.org.id, delegator(f.org), ["agent.run"], ["pt-BR"])
  await one.advancePolicyVersion(f.org.id)
  expect((await row(f, suspended)).state).toBe("suspended")
  const healthy = await scheduled()
  const kept = await healthy.create({ startAt: iso(10 * 60 * MINUTE) })

  unwrap(await one.archiveAgent(f.editor, { agentId: f.agentId, expectedCurrentVersionId: f.agentVersionId }))
  expect(refusal(await one.createAgentSchedule(f.editor, f.input))).toBe("conflict:agent_archived")
  expect(refusal(await one.resumeAgentSchedule(f.editor, { scheduleId: suspended }))).toBe("conflict:agent_archived")
  w.clock.advance(61 * MINUTE)
  expect(await due()).toEqual({ ...none, skipped: 2 })

  // Maintenance of the host: it works with automation off, one item at a time, runs before schedules of the organization.
  const disabled = createScriptum({ store: createPostgresStore({ pool: w.world.db.pool() }), policy: w.world.policy, blocks, languages, clock: w.clock, telemetry: { record: event => { w.world.telemetry.push(event) } } })
  w.world.telemetry.length = 0
  w.world.policy.requests.length = 0
  let cursor: string | null = null
  const visited: string[] = []
  do {
    const report: ReapReport = unwrap(await disabled.reapRuns({ limit: 1, cursor }))
    expect(report.runs.examined + report.schedules!.examined).toBe(1)
    visited.push(report.runs.examined ? `run:${report.runs.processed}` : `schedule:${report.schedules!.cancelled}`)
    cursor = report.cursor
  } while (cursor)
  expect(visited).toEqual(["run:1", "schedule:1", "schedule:1", "schedule:1"])
  expect(w.world.policy.requests).toEqual([])
  expect(w.world.telemetry.filter(event => event.command === "reapRuns.item").map(event => event.outcome)).toEqual(Array(4).fill("ok"))
  for (const id of [active, idle, suspended]) expect(await row(f, id)).toMatchObject({ state: "cancelled", taskInput: null, nextRunAt: null, targetLanguage: "pt-BR" })
  expect((await row(healthy, kept)).state).toBe("active")
  const [run] = await runsOf(f)
  await expectEnded(w, f.org.id, run!.id, "failed", "agent_archived")
  expect((await runRow(w, f.org.id, run!.id)).taskInput).not.toBeNull()
  expect(await events(w, f.org.id, "agent_schedule.cancelled")).toHaveLength(3)
  expect(unwrap(await disabled.reapRuns({}))).toMatchObject({ runs: { examined: 0 }, schedules: { examined: 0 }, cursor: null })
})

it("G09: the single cursor survives a failing schedule, crosses organizations and accepts the position stored by 0.5", async () => {
  const [f, g] = [await scheduled(), await scheduled()]
  const ids: string[] = []
  for (const each of [f, g]) {
    for (let index = 0; index < 2; index++) ids.push(await each.create())
    unwrap(await one.archiveAgent(each.editor, { agentId: each.agentId, expectedCurrentVersionId: each.agentVersionId }))
  }
  const [broken] = ids
  w.before.set("updateAgentSchedule", (_, args) => { if (args.includes(broken)) throw new TypeError("defect") })
  const cycle = async () => {
    let cursor: string | null = null
    const outcomes: string[] = []
    do {
      const report: ReapReport = unwrap(await one.reapRuns({ limit: 1, cursor }))
      const { examined: _, ...counts } = report.schedules!
      outcomes.push(Object.entries(counts).find(([, n]) => n === 1)![0])
      cursor = report.cursor
    } while (cursor)
    return outcomes.sort()
  }
  expect(await cycle()).toEqual(["cancelled", "cancelled", "cancelled", "internal_error"])
  w.before.delete("updateAgentSchedule")
  expect(await cycle()).toEqual(["cancelled"])

  const runId = await g.start({ task: { postId: g.postId } }).catch(() => null)
  expect(runId).toBeNull() // the agent is archived
  const legacy = (body: object) => `c1.${Buffer.from(JSON.stringify(body)).toString("base64url")}`
  unwrap(await one.reapRuns({ cursor: legacy({ v: 1, k: "reapRuns", organizationId: f.org.id, runId: randomUUID() }) }))
  const invalid = [
    "x", legacy({ v: 3, k: "reapRuns", organizationId: "o", kind: "run", id: randomUUID() }), legacy({ v: 2, k: "reapRuns", organizationId: "o", kind: "post", id: randomUUID() }),
    legacy({ v: 2, k: "runDueAgentSchedules", organizationId: "o", kind: "run", id: randomUUID() }), legacy({ v: 1, k: "runDueAgentSchedules", organizationId: "o", id: randomUUID() }),
  ]
  for (const cursor of invalid) expect(refusal(await one.reapRuns({ cursor })), cursor).toBe("invalid_input")
  for (const limit of [0, 101, 1.5]) expect(refusal(await one.reapRuns({ limit }))).toBe("invalid_input")
})

it("G09: a schedule that always fails does not hold the rotation, is revisited and tells once per window", async () => {
  const f = await scheduled({ budget: null })
  expect(refusal(await one.createAgentSchedule(f.editor, f.input))).toBe("conflict:budget_unconfigured")
  unwrap(await one.setBudget(f.editor, { limitMicros: 1_000_000, expectedLimitMicros: null }))
  const ids = [await f.create(), await f.create()].sort()
  const visit = (cursor: string | null) => due(one, { limit: 1, cursor })
  const failing = ids[0]!
  w.before.set("insertAgentScheduleTrigger", (_, args) => { if ((args[1] as { scheduleId: string }).scheduleId === failing) throw new TypeError("defect") })
  w.world.telemetry.length = 0
  const first = await visit(null)
  expect(first).toMatchObject({ internal_error: 1, cursor: expect.any(String) })
  expect(await visit(first.cursor)).toEqual({ ...none, created: 1 })
  expect(await visit(null)).toEqual({ ...none, internal_error: 1 })
  expect(w.world.telemetry.map(event => [event.command, event.outcome])).toEqual([
    ["runDueAgentSchedules.item", "internal_error"], ["runDueAgentSchedules", "ok"], ["runDueAgentSchedules.item", "ok"], ["runDueAgentSchedules", "ok"],
    ["runDueAgentSchedules.item", "internal_error"], ["runDueAgentSchedules", "ok"],
  ])
  w.before.delete("insertAgentScheduleTrigger")

  // A known failure keeps the window: it runs as soon as the cause is gone.
  unwrap(await one.setBudget(f.editor, { limitMicros: null, expectedLimitMicros: 1_000_000 }))
  for (let cycle = 0; cycle < 3; cycle++) expect(await due()).toEqual({ ...none, failed: 1 })
  const failures = async () => (await events(w, f.org.id, "agent_schedule.failed")).map(event => event.data)
  expect(await failures()).toEqual([{ scheduleId: failing, code: "budget_unconfigured" }])
  expect(unwrap(await one.listAgentSchedules(f.editor, {})).items.find(item => item.scheduleId === failing)).toMatchObject({ state: "active", nextRunAt: new Date(w.clock.current) })
  unwrap(await one.setBudget(f.editor, { limitMicros: 1_000_000, expectedLimitMicros: null }))
  expect(await due()).toEqual({ ...none, created: 1 })
  w.models.delete("quality")
  await Promise.all((await runsOf(f)).map(run => finish(f, run.id)))
  w.clock.advance(60 * MINUTE)
  expect(await due()).toEqual({ ...none, failed: 2 })
  expect(await failures()).toHaveLength(3)
  w.outage.registry = true
  expect(await due()).toEqual({ ...none, unavailable: 2 })
  w.outage.registry = false
  w.world.policy.failure = new Error("authority down")
  expect(await due()).toEqual({ ...none, unavailable: 2 })
  w.world.policy.failure = undefined
  w.models.set("quality", (await import("./support/agents.ts")).unitModel)
  expect(await due()).toEqual({ ...none, created: 2 })

  const foreign = (body: object) => `c1.${Buffer.from(JSON.stringify(body)).toString("base64url")}`
  for (const cursor of ["x", foreign({ v: 2, k: "reapRuns", organizationId: "o", kind: "run", id: randomUUID() }), foreign({ v: 2, k: "runDueAgentSchedules", organizationId: "o", id: randomUUID() })]) {
    expect(refusal(await one.runDueAgentSchedules({ cursor }))).toBe("invalid_input")
  }
  for (const limit of [0, 101]) expect(refusal(await one.runDueAgentSchedules({ limit }))).toBe("invalid_input")
})

it("G09: without a revision to translate from, the occurrence fails without a run or an editorial event", async () => {
  const f = await scheduled({ task: "translation" })
  const { postId } = unwrap(await one.createPost(f.editor, { language: "pt-BR", ...content("Só", "so") }))
  await f.create({ task: { kind: "translation", postId, sourceLanguage: "en", targetLanguage: "pt-BR" } })
  const before = (await footprint(w, f.org.id))!.runs
  expect(await due()).toEqual({ ...none, failed: 1 })
  expect((await footprint(w, f.org.id))!.runs).toEqual(before)
  expect(await events(w, f.org.id, "agent_schedule.failed")).toMatchObject([{ data: { code: "conflict" } }])
})

it.each(["never claimed", "worker gone"] as const)("Q12: a stalled run (%s) with a revoked delegation holds the schedule only until its own age limit, even if nobody calls reapRuns", async stall => {
  const f = await scheduled()
  await f.create({ limits: { maxRunAgeMs: 24 * 60 * MINUTE, approvalMs: 60 * MINUTE } })
  await due()
  const [stuck] = await runsOf(f)
  if (stall === "worker gone") await f.claim(stuck!.id)
  await w.world.policy.revoke(f.org.id, delegation(f.org), execution, languages)
  let created = 0
  for (let hour = 1; hour <= 24; hour++) {
    w.clock.advance(60 * MINUTE)
    created += (await due()).created
    if (hour < 24) expect(created).toBe(0)
  }
  expect(created).toBe(1)
  await expectEnded(w, f.org.id, stuck!.id, "failed", "max_age")
  const runs = await runsOf(f)
  expect(runs).toHaveLength(2)
  // Cancelling is the way to free the next window at once.
  unwrap(await one.cancelRun(f.editor, { runId: runs[1]!.id }))
  w.clock.advance(60 * MINUTE)
  expect(await due()).toEqual({ ...none, created: 1 })
})

it("G09: the interval has a floor of the instance, and limits only narrow the version", async () => {
  const f = await scheduled({ limits: { maxSteps: 5 } })
  const create = (extra: object) => one.createAgentSchedule(f.editor, { ...f.input, ...extra } as Create)
  for (const intervalMinutes of [14, 10_081, 15.5, 0]) expect(refusal(await create({ intervalMinutes }))).toBe("invalid_input")
  for (const limits of [{ maxSteps: 6 }, { scheduleMinIntervalMinutes: 15 }, { retentionDays: 1 }, { pageSize: 1 }, { maxTokensPerStep: 256 }, { maxPriceMicrosPerMillion: 0 }]) {
    expect(refusal(await create({ limits })), JSON.stringify(limits)).toBe("invalid_input")
  }
  expect((await row(f, unwrap(await create({ intervalMinutes: 15 })).scheduleId)).limits).toMatchObject({ maxSteps: 5, maxToolCalls: 50 })
  expect((await row(f, unwrap(await create({ intervalMinutes: 10_080, limits: { maxSteps: 2 } })).scheduleId)).limits).toMatchObject({ maxSteps: 2 })
  const version = { agentId: f.agentId, expectedLatestNumber: 1, instructions: "", model: { capability: "quality" }, autonomy: "propose" as const }
  expect(refusal(await one.createAgentVersion(f.editor, { ...version, limits: { scheduleMinIntervalMinutes: 20 } as never }))).toBe("invalid_input")
  expect(refusal(await one.startRun(f.editor, { agentId: f.agentId, intentId: "x", task: { kind: "revision", postId: f.postId, targetLanguage: "pt-BR", baseRevisionId: f.p1 }, limits: { scheduleMinIntervalMinutes: 20 } as never }))).toBe("invalid_input")

  const instance = (scheduleMinIntervalMinutes: unknown) => createScriptum({
    store: createPostgresStore({ pool: w.world.db.pool() }), policy: w.world.policy, blocks, languages, clock: w.clock, limits: { scheduleMinIntervalMinutes: scheduleMinIntervalMinutes as number },
    agents: { enabled: true, models: { describe: async () => null }, tools: { describe: async () => null } },
  })
  for (const bad of [14, 10_081, 20.5, "20"]) expect(() => instance(bad)).toThrow(/scheduleMinIntervalMinutes/)
  const strict = instance(120)
  expect(refusal(await strict.createAgentSchedule(f.editor, f.input))).toBe("invalid_input")
  unwrap(await strict.createAgentSchedule(f.editor, { ...f.input, intervalMinutes: 120 }))
})

it("G09: the task is a template: revision IDs are refused, and so is anything that does not fit the version or the post", async () => {
  const f = await scheduled()
  const create = (extra: object) => one.createAgentSchedule(f.editor, { ...f.input, ...extra } as Create)
  const task = f.input.task
  for (const extra of [{ baseRevisionId: f.p1 }, { baseRevisionId: null }, { sourceRevisionId: f.e1 }, { readLanguages: ["en"] }, { targetLanguage: "fr" }, { input: { text: "x".repeat(17_000) } }, { kind: "post" }]) {
    expect(refusal(await create({ task: { ...task, ...extra } })), JSON.stringify(extra).slice(0, 60)).toBe("invalid_input")
  }
  const translation = { kind: "translation", postId: f.postId, sourceLanguage: "en", targetLanguage: "pt-BR" }
  for (const extra of [{ sourceRevisionId: f.e1 }, { targetBaseRevisionId: null }, { sourceLanguage: "pt-BR" }]) expect(refusal(await create({ task: { ...translation, ...extra } }))).toBe("invalid_input")
  expect(refusal(await create({ task: { ...task, postId: randomUUID() } }))).toBe("not_found")
  expect(refusal(await create({ agentVersionId: randomUUID() }))).toBe("not_found")
  const { agentVersionId } = unwrap(await one.createAgentVersion(f.editor, { agentId: f.agentId, expectedLatestNumber: 1, instructions: "", model: { capability: "quality" }, autonomy: "propose", outputs: ["translation"] }))
  expect(refusal(await create({ agentVersionId }))).toBe("conflict")
  unwrap(await create({ agentVersionId, task: translation }))
})

it.each(["revision", "translation"] as const)("G09: every command asks exactly its actions for a %s task, before and after the task input is gone", async task => {
  const f = await scheduled({ task })
  const reads = task === "revision" ? ["revision.read:pt-BR"] : ["source.read:en", "revision.read:pt-BR"]
  const start = task === "revision" ? ["agent.run:pt-BR", "revision.edit:pt-BR", "revision.read:pt-BR"] : ["agent.run:pt-BR", "translation.request:pt-BR", "source.read:en"]
  const caller: Context = { organizationId: f.org.id, actor: { id: `caller-${randomUUID()}`, kind: "human" } }
  w.world.policy.grant(f.org.id, `actor:${caller.actor.id}`, ["agent.schedule", "agent.read", "revision.read", "source.read"], [...languages, "*"])
  const asked = async (work: () => Promise<unknown>) => {
    w.world.policy.requests.length = 0
    await work()
    return w.world.policy.requests.map(({ principal, action, language }) => `${principal.id === caller.actor.id ? "caller " : ""}${action}:${language}`).sort()
  }
  let scheduleId = ""
  expect(await asked(async () => { scheduleId = await f.create() })).toEqual(["agent.schedule:pt-BR", ...start].sort())
  const list = async () => unwrap(await one.listAgentSchedules(caller, {})).items.map(item => item.scheduleId)
  const listing = ["agent.read:*", ...reads].map(action => `caller ${action}`).sort()
  expect(await asked(async () => { expect(await list()).toEqual([scheduleId]) })).toEqual(listing)
  await inStore(w, tx => tx.updateAgentSchedule(f.org.id, scheduleId, { state: "suspended" }))
  expect(await asked(async () => unwrap(await one.resumeAgentSchedule(caller, { scheduleId })))).toEqual([
    "caller agent.schedule:pt-BR", ...reads.map(action => `caller ${action}`), "agent.schedule:pt-BR", ...start].sort())
  const cancelling = ["caller agent.schedule:pt-BR"]
  expect(await asked(async () => unwrap(await one.cancelAgentSchedule(caller, { scheduleId })))).toEqual(cancelling)
  expect((await row(f, scheduleId)).taskInput).toBeNull()
  expect(await asked(async () => { expect(await list()).toEqual([scheduleId]) })).toEqual(listing)
  expect(await asked(async () => unwrap(await one.cancelAgentSchedule(caller, { scheduleId })))).toEqual(cancelling)

  // Losing one read hides the schedule without a trace; losing the catalog refuses the listing.
  await w.world.policy.revoke(f.org.id, `actor:${caller.actor.id}`, ["revision.read"], ["pt-BR"])
  expect(unwrap(await one.listAgentSchedules(caller, {}))).toEqual({ items: [], cursor: null })
  await w.world.policy.revoke(f.org.id, `actor:${caller.actor.id}`, ["agent.read"], ["*"])
  expect(refusal(await one.listAgentSchedules(caller, {}))).toBe("access_denied")
})

it("G09: listing pages metadata only; the task never reaches answers, events or telemetry", async () => {
  const f = await scheduled()
  w.world.telemetry.length = 0
  const task = { ...f.input.task, input: { brief: "PRIVATE-BRIEF" } }
  const created = unwrap(await one.createAgentSchedule(f.editor, { ...f.input, task }))
  expect(created).toEqual({ scheduleId: created.scheduleId, state: "active" })
  const ids = [created.scheduleId, await f.create(), await f.create()].sort()
  const seen: string[] = []
  let cursor: string | null = null
  do {
    const page: Awaited<ReturnType<typeof list>> = await list(cursor)
    expect(page.items).toHaveLength(1)
    expect(page.items[0]).toEqual({
      scheduleId: expect.any(String), agentId: f.agentId, agentVersionId: f.agentVersionId, ownerId: f.editor.actor.id, intervalMinutes: 60,
      startAt: new Date(f.input.startAt), state: "active", nextRunAt: new Date(f.input.startAt),
    })
    seen.push(page.items[0]!.scheduleId)
    cursor = page.cursor
  } while (cursor)
  async function list(after: string | null) { return unwrap(await one.listAgentSchedules(f.editor, { limit: 1, cursor: after })) }
  expect(seen).toEqual(ids)
  await due()
  const emitted = JSON.stringify([await events(w, f.org.id), w.world.telemetry, unwrap(await one.listAgentSchedules(f.editor, {}))])
  expect(emitted).not.toContain("PRIVATE-BRIEF")
  const data = JSON.stringify([await events(w, f.org.id), w.world.telemetry])
  expect(data).not.toContain(f.editor.actor.id)
  for (const event of w.world.telemetry) expect(Object.keys(event).sort(), event.command).toEqual(["command", "durationMs", "outcome", "packageVersion", "policyAttempts"])

  const stranger = await scheduled()
  for (const command of [one.cancelAgentSchedule, one.resumeAgentSchedule]) expect(refusal(await command(stranger.editor, { scheduleId: created.scheduleId }))).toBe("not_found")
  expect(refusal(await one.createAgentSchedule(stranger.editor, f.input))).toBe("not_found")
  expect(refusal(await one.createAgentSchedule(f.worker, f.input))).toBe("access_denied")
  expect(refusal(await one.listAgentSchedules(stranger.editor, { cursor: "x" }))).toBe("invalid_input")
})

it("G09: purging old runs keeps the configuration of the schedule, which goes on", async () => {
  const f = await scheduled()
  const scheduleId = await f.create({ intervalMinutes: 10_080 })
  await due()
  const [run] = await runsOf(f)
  await finish(f, run!.id)
  w.clock.advance(31 * 24 * 60 * MINUTE)
  expect(unwrap(await one.runDataRetention({ organizationId: f.org.id }))).toMatchObject({ purged: 1 })
  expect((await runRow(w, f.org.id, run!.id)).taskInput).toBeNull()
  expect((await row(f, scheduleId)).taskInput).not.toBeNull()
  expect(await due()).toEqual({ ...none, created: 1 })
})

it("G09: with automation off every schedule command is refused, and a store written for 0.5 still works without schedules", async () => {
  const f = await scheduled()
  const scheduleId = await f.create()
  const base = { policy: w.world.policy, blocks, languages, clock: w.clock }
  const off = createScriptum({ ...base, store: createPostgresStore({ pool: w.world.db.pool() }) })
  const commands = (service: Service) => [
    service.createAgentSchedule(f.editor, f.input), service.cancelAgentSchedule(f.editor, { scheduleId }), service.resumeAgentSchedule(f.editor, { scheduleId }),
    service.listAgentSchedules(f.editor, {}), service.runDueAgentSchedules({}),
  ]
  for (const result of await Promise.all(commands(off))) expect(refusal(result)).toBe("access_denied")

  const current = createPostgresStore({ pool: w.world.db.pool() })
  const added = ["listDueAgentSchedules", "getLatestAgentScheduleTrigger", "listReapItems"]
  const legacy: Pick<AgentsStore, typeof AGENTS_STORE | "transaction"> = {
    [AGENTS_STORE]: { version: 1, primitives: current[AGENTS_STORE].primitives.filter(name => !added.includes(name)) },
    transaction: work => (current as AgentsStore).transaction(tx => work(Object.fromEntries(Object.entries(tx).filter(([name]) => !added.includes(name))) as unknown as AgentsStoreTransaction)),
  }
  const before = createScriptum({
    ...base, store: legacy as unknown as Store,
    agents: { enabled: true, models: { describe: async ({ capability }) => w.models.get(capability) ?? null }, tools: { describe: async ({ toolId }) => w.tools.get(toolId) ?? null } },
  })
  for (const result of await Promise.all(commands(before))) expect(refusal(result)).toBe("unavailable")
  const task = { kind: "revision" as const, postId: f.postId, targetLanguage: "pt-BR", baseRevisionId: f.p1 }
  const { runId } = unwrap(await before.startRun(f.editor, { agentId: f.agentId, intentId: "legacy", task }))
  unwrap(await before.claimRun(f.worker, { runId }))
  w.clock.advance(61_000)
  expect(unwrap(await before.reapRuns({}))).toMatchObject({ runs: { processed: 1 }, schedules: { examined: 0 }, cursor: null })
  const unknown = { ...current, [AGENTS_STORE]: { version: 1 as const, primitives: [...current[AGENTS_STORE].primitives, "somethingElse"] } }
  expect(() => createScriptum({ ...base, store: unknown, agents: { retention: true } })).toThrow(/agents_store_required/)
})

const actions: PolicyAction[] = ["agent.schedule"]
it("G09: agent.schedule is a policy action of its own", () => { expect(actions).toEqual(["agent.schedule"]) })
