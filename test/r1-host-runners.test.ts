import { afterAll, beforeAll, beforeEach, expect, it } from "vitest"
import type { RunMemoryPort } from "../src/index.ts"
import {
  budget, createAgentsWorld, events, expectEnded, fixture, holdBefore, inStore, refusal, runRow, terminalEvents, untilBlocked,
  type AgentsWorld, type Fixture, type Service,
} from "./support/agents.ts"
import { content, unwrap } from "./support/world.ts"

/** Host memory whose removal a test can fail or stop, per run and per call. */
const removals: { runId: string; fenceEpoch: number }[] = []
let onRemove: (runId: string, call: number) => void | Promise<void> = () => {}
const memory: RunMemoryPort = {
  async fence() {}, async load() { return null }, async save() {},
  async remove({ runId, fenceEpoch }) {
    removals.push({ runId, fenceEpoch })
    await onRemove(runId, removals.filter(call => call.runId === runId).length)
  },
}

let w: AgentsWorld
let one: Service
let two: Service
beforeAll(async () => { w = await createAgentsWorld({ memory }); [one, two] = w.services as [Service, Service] })
beforeEach(() => { removals.length = 0; onRemove = () => {} })
afterAll(async () => {
  expect(w.world.lockViolations).toEqual([])
  await w?.close()
})

/** A finished run whose worker had registered memory, already past the retention period. */
async function finished(f: Fixture, withMemory = true) {
  const run = await f.open()
  const lease = { runId: run.runId, leaseToken: run.leaseToken }
  if (withMemory) unwrap(await one.registerMemoryWrite(f.worker, { ...lease, attempt: 1 }))
  unwrap(await one.finishRun(f.worker, { ...lease, outcome: "succeeded" }))
  w.clock.advance(1_000)
  return run.runId
}
const month = 31 * 86_400_000
const decision = (f: Fixture, runId: string) => inStore(w, tx => tx.getRetentionDecision(f.org.id, runId, false))
const purged = async (f: Fixture) => (await events(w, f.org.id, "run.purged")).map(event => event.data.runId)

/** Moves the policy version in a transaction that stays open, as a revocation caught halfway. */
async function openRevocation(org: string) {
  const client = await w.world.db.pool().connect()
  await client.query("BEGIN")
  await client.query("UPDATE scriptum_policy_versions SET version = version + 1 WHERE organization_id = $1", [org])
  return async () => { await client.query("COMMIT"); client.release() }
}

const runners: Record<string, { held: string; prepare(f: Fixture): Promise<string>; call(f: Fixture, service: Service): Promise<unknown>; done(f: Fixture, runId: string): Promise<void> }> = {
  runDataRetention: {
    held: "insertRetentionDecision",
    async prepare(f) { const runId = await finished(f); w.clock.advance(month); return runId },
    call: async (f, service) => unwrap(await service.runDataRetention({ organizationId: f.org.id })),
    async done(f, runId) {
      expect(await purged(f)).toEqual([runId])
      expect(await decision(f, runId)).toMatchObject({ trigger: "automatic", state: "completed" })
    },
  },
  reapRuns: {
    held: "endRunAttempt",
    async prepare(f) { const { runId } = await f.open(); w.clock.advance(61_000); return runId },
    call: async (_, service) => unwrap(await service.reapRuns({ limit: 100 })),
    async done(f, runId) { expect(await runRow(w, f.org.id, runId)).toMatchObject({ state: "queued", currentAttempt: 1 }) },
  },
}

it.each(Object.keys(runners))("item 12: %s only shares the policy lock with a revocation, in both orders", async name => {
  const runner = runners[name]!
  const first = await fixture(w)
  const held = await runner.prepare(first)
  const paused = holdBefore(w, runner.held, 0, name === "reapRuns" ? held : first.org.id)
  const running = runner.call(first, one)
  await paused.arrived
  let advanced = false
  const advancing = two.advancePolicyVersion(first.org.id).then(() => { advanced = true })
  await untilBlocked(w)
  expect(advanced).toBe(false)
  paused.release()
  await running
  await advancing
  await runner.done(first, held)

  const second = await fixture(w)
  const runId = await runner.prepare(second)
  const commit = await openRevocation(second.org.id)
  w.world.policy.requests.length = 0
  w.world.telemetry.length = 0
  const waiting = runner.call(second, one)
  await untilBlocked(w)
  await commit()
  await waiting
  await runner.done(second, runId)
  // No authorization, comparison or retry: a moved version is not a failure of the item.
  expect(w.world.policy.requests).toEqual([])
  expect(w.world.telemetry.filter(event => event.command === `${name}.item`).map(event => event.outcome)).not.toContain("unavailable")
})

it("item 12: an unexpected defect in one item is counted, reported and revisited without stopping the rotation", async () => {
  const f = await fixture(w)
  // Everything the earlier tests left waiting is closed, so the rotation below only has these runs.
  await w.world.db.fresh("UPDATE scriptum_runs SET state = 'cancelled', end_reason = 'cancelled', ended_at = now(), lease_hash = NULL, lease_expires_at = NULL, active_since = NULL WHERE state IN ('queued', 'running', 'awaiting_approval')")
  await w.world.db.fresh("UPDATE scriptum_run_steps SET cost_micros = 0, settled_at = now() WHERE settled_at IS NULL")
  const runs = [(await f.open()).runId, (await f.open()).runId, (await f.open()).runId].sort()
  w.clock.advance(61_000)
  const broken = runs[0]!
  w.before.set("updateRun", (_, args) => { if (args.includes(broken)) throw new TypeError("defect") })
  w.world.telemetry.length = 0
  const visit = async (cursor: string | null) => unwrap(await one.reapRuns({ limit: 1, cursor }))
  const first = await visit(null)
  expect(first.runs).toEqual({ examined: 1, processed: 0, skipped: 0, unavailable: 0, internal_error: 1 })
  const second = await visit(first.cursor)
  const third = await visit(second.cursor)
  expect([second.runs.processed, third.runs.processed, third.cursor]).toEqual([1, 1, null])
  expect(w.world.telemetry.filter(event => event.command === "reapRuns.item").map(event => event.outcome)).toEqual(["internal_error", "ok", "ok"])
  expect(await Promise.all(runs.map(async runId => (await runRow(w, f.org.id, runId)).state))).toEqual(["running", "queued", "queued"])
  w.before.delete("updateRun")
  expect((await visit(null)).runs.processed).toBe(1)
  expect((await runRow(w, f.org.id, broken)).state).toBe("queued")
})

it("item 12: two instances with the same cursor process each item once", async () => {
  const f = await fixture(w)
  const [before, target] = (await Promise.all([f.start(), f.start()])).sort() as [string, string]
  for (const runId of [before, target]) await f.claim(runId)
  w.clock.advance(61_000)
  // Position right before the second run, as both instances would have stored it.
  const cursor = `c1.${Buffer.from(JSON.stringify({ v: 1, k: "reapRuns", organizationId: f.org.id, runId: before })).toString("base64url")}`
  const paused = holdBefore(w, "updateRun", 0, target)
  const first = one.reapRuns({ limit: 1, cursor })
  await paused.arrived
  const second = two.reapRuns({ limit: 1, cursor })
  await untilBlocked(w)
  paused.release()
  expect([unwrap(await first).runs, unwrap(await second).runs]).toMatchObject([{ examined: 1, processed: 1 }, { examined: 1, processed: 0, skipped: 1 }])
  expect((await events(w, f.org.id, "run.queued")).filter(event => event.data.runId === target)).toHaveLength(2)
  expect(await terminalEvents(w, f.org.id, target)).toEqual([])
})

it("item 12: due publications keep rotating past a defect, and two instances with one cursor publish once", async () => {
  const f = await fixture(w)
  const schedule = async (slug: string) => {
    const { postId, revisionId } = unwrap(await one.createPost(f.editor, { language: "en", ...content(slug, slug) }))
    const ref = { postId, language: "en", revisionId }
    unwrap(await one.submitForReview(f.editor, ref))
    unwrap(await one.approve(f.editor, ref))
    return unwrap(await one.schedulePublication(f.editor, { ...ref, expectedPublishedRevisionId: null, publishAt: new Date(w.clock.current + 1_000).toISOString() })).scheduleId
  }
  const broken = await schedule("due-a")
  w.clock.advance(1)
  const good = await schedule("due-b")
  w.clock.advance(2_000)
  const states = async () => Object.fromEntries((await w.world.db.fresh<{ id: string; state: string }>("SELECT id, state FROM scriptum_schedules WHERE organization_id = $1", [f.org.id])).map(row => [row.id, row.state]))
  w.before.set("getSchedule", (_, args) => { if (args.includes(broken)) throw new TypeError("defect") })
  const first = unwrap(await one.runDuePublicationsDetailed({ limit: 1, rotation: { cursor: null } }))
  expect(first).toMatchObject({ internal_error: 1, unavailable: 0, examined: 1, items: [{ result: "internal_error" }], rotation: { cycleComplete: false } })
  w.before.delete("getSchedule")
  const { cursor } = first.rotation
  const paused = holdBefore(w, "setPublication", 0)
  const publishing = one.runDuePublicationsDetailed({ limit: 1, rotation: { cursor } })
  await paused.arrived
  const racing = two.runDuePublicationsDetailed({ limit: 1, rotation: { cursor } })
  await untilBlocked(w)
  paused.release()
  expect([unwrap(await publishing), unwrap(await racing)]).toMatchObject([{ executed: 1, rotation: { cursor: null } }, { executed: 0, skipped: 1, rotation: { cursor: null } }])
  expect(await states()).toEqual({ [broken]: "scheduled", [good]: "executed" })
  expect((await events(w, f.org.id, "publication.published")).filter(event => event.data.slug === "due-b")).toHaveLength(1)
  // The next cycle comes back to the one that failed.
  expect(unwrap(await one.runDuePublicationsDetailed({ limit: 5, rotation: { cursor: null } }))).toMatchObject({ executed: 1, rotation: { cursor: null, cycleComplete: true } })
  expect((await states())[broken]).toBe("executed")
})

it("item 12: a run whose memory never goes away does not hold the retention rotation", async () => {
  const f = await fixture(w)
  const stuck = await finished(f)
  const others = [await finished(f), await finished(f)]
  w.clock.advance(month)
  onRemove = runId => { if (runId === stuck) throw new Error("storage down") }
  const visit = async (cursor: string | null) => unwrap(await one.runDataRetention({ organizationId: f.org.id, limit: 1, cursor }))
  for (let cycle = 1; cycle <= 2; cycle++) {
    let cursor: string | null = null
    const outcomes: string[] = []
    do {
      const { cursor: next, ...counters } = await visit(cursor)
      outcomes.push(Object.entries(counters).find(([, count]) => count === 1)![0])
      cursor = next
    } while (cursor)
    expect(outcomes).toEqual(cycle === 1 ? ["unavailable", "purged", "purged"] : ["unavailable"])
    w.clock.advance(61_000)
  }
  expect((await purged(f)).sort()).toEqual([...others].sort())
  expect(await runRow(w, f.org.id, stuck)).toMatchObject({ purgedAt: null, taskInput: expect.any(Object) })
  expect(await decision(f, stuck)).toMatchObject({ state: "authorized", removeConfirmedAt: null })
  onRemove = () => {}
  expect(await visit(null)).toMatchObject({ purged: 1, cursor: null })
})

it("item 12: a superseded purge that returns while its successor is still removing writes nothing", async () => {
  const f = await fixture(w)
  const runId = await finished(f)
  const gates = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
  const reached = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
  onRemove = async (_, call) => { reached[call - 1]!.resolve(); await gates[call - 1]!.promise }
  const first = one.purgeRun(f.editor, { runId })
  await reached[0]!.promise
  w.clock.advance(61_000)
  const second = two.recoverRetention({ organizationId: f.org.id, runId })
  await reached[1]!.promise
  // The first removal succeeds now, with the second attempt current and unfinished: only the token tells them apart.
  gates[0]!.resolve()
  expect(refusal(await first)).toBe("conflict")
  expect(await decision(f, runId)).toMatchObject({ state: "authorized", removeConfirmedAt: null })
  expect((await runRow(w, f.org.id, runId)).purgedAt).toBeNull()
  expect(await purged(f)).toEqual([])
  gates[1]!.resolve()
  expect(unwrap(await second)).toEqual({ runId, purged: true, alreadyPurged: false })
  expect(await purged(f)).toEqual([runId])
  expect(removals).toEqual([{ runId, fenceEpoch: 2 }, { runId, fenceEpoch: 2 }])
  const attempts = await w.world.db.fresh("SELECT attempt, superseded_at IS NOT NULL AS superseded, done_at IS NOT NULL AS done FROM scriptum_retention_attempts WHERE run_id = $1 ORDER BY attempt", [runId])
  expect(attempts).toEqual([{ attempt: 1, superseded: true, done: false }, { attempt: 2, superseded: false, done: true }])
  expect(await budget(w, f.org.id)).toMatchObject({ reserved: 0 })
  await expectEnded(w, f.org.id, runId, "succeeded", "completed")
})
