import { randomUUID } from "node:crypto"
import { afterAll, beforeAll, expect, it } from "vitest"
import { barrier, content, createWorld, organization, unwrap, type World } from "./support/world.ts"

let world: World
let now = Date.parse("2030-01-01T00:00:00Z")
beforeAll(async () => { world = await createWorld(2, { clock: { now: () => new Date(now) } }) })
afterAll(async () => { await world?.close() })
async function fixture(previous = false) {
  const org = organization(world)
  const ctx = org.editor
  const one = world.instances[0]!
  const two = world.instances[1]!
  const principal = `actor:${ctx.actor.id}`
  world.policy.grant(org.id, principal, ["publication.schedule"], ["en"])
  const language = "en"
  const { postId, revisionId } = unwrap(await one.createPost(ctx, { language, ...content("A", "a") }))
  const ref = { language, postId, revisionId }
  unwrap(await one.submitForReview(ctx, ref))
  unwrap(await one.approve(ctx, ref))
  if (previous) {
    unwrap(await one.publish(ctx, { ...ref, expectedPublishedRevisionId: null }))
    ref.revisionId = unwrap(await one.saveDraft(ctx, { language, postId, expectedRevisionId: revisionId, ...content("B", "b") })).revisionId
    unwrap(await one.submitForReview(ctx, ref))
    unwrap(await one.approve(ctx, ref))
  }
  const args = { ...ref, expectedPublishedRevisionId: previous ? revisionId : null, publishAt: new Date(now + 1000).toISOString() }
  const schedule = async () => unwrap(await one.schedulePublication(ctx, args))
  const states = () => world.db.fresh("SELECT state, failure_code FROM scriptum_schedules WHERE organization_id=$1", [org.id])
  return { org, ctx, principal, one, two, args, schedule, states }
}

it("C09: clock, horizon, one active schedule and two runners produce one publication", async () => {
  const { one, two, ctx, args, schedule, org, states } = await fixture()
  for (const publishAt of [new Date(now).toISOString(), "2030-01-02T12:00:00", "2032-01-01T00:00:00Z"]) {
    expect(await one.schedulePublication(ctx, { ...args, publishAt })).toMatchObject({ error: { code: "invalid_input" } })
  }
  await schedule()
  expect(await two.schedulePublication(ctx, args)).toMatchObject({ error: { code: "conflict" } })
  unwrap(await one.runDuePublications({ limit: 5 }))
  expect(await states()).toEqual([{ state: "scheduled", failure_code: null }])
  now += 1000
  world.hooks.authorized = barrier(2)
  try { (await Promise.all([one, two].map(instance => instance.runDuePublications({ limit: 5 })))).forEach(unwrap) }
  finally { delete world.hooks.authorized }
  unwrap(await one.runDuePublications({ limit: 5 }))
  expect(await states()).toEqual([{ state: "executed", failure_code: null }])
  expect(await world.db.fresh("SELECT type FROM scriptum_events WHERE organization_id=$1 AND (type LIKE 'schedule.%' OR type LIKE 'publication.%') ORDER BY position", [org.id])).toEqual([
    { type: "schedule.created" }, { type: "publication.published" }, { type: "schedule.executed" },
  ])
  expect(world.lockViolations).toEqual([])
})

it.each([true, false])("C09: revocation before commit (after decision: %s) keeps the previous publication", async late => {
  const { one, org, principal, ctx, args, schedule, states } = await fixture(true)
  await schedule()
  const revoke = () => world.policy.revoke(org.id, principal, ["publication.publish"], ["en"])
  if (late) world.hooks.authorized = async () => { delete world.hooks.authorized; await revoke() }
  else await revoke()
  now += 1000
  unwrap(await one.runDuePublications({ limit: 10 }))
  expect(await states()).toEqual([{ state: "failed", failure_code: "access_denied" }])
  expect(unwrap(await one.getPublished(ctx, { postId: args.postId, language: "en" })).revisionId).toBe(args.expectedPublishedRevisionId)
})

it("C09: a superseded revision fails independently of the next schedule", async () => {
  const a = await fixture()
  await a.schedule()
  unwrap(await a.one.saveDraft(a.ctx, { postId: a.args.postId, language: "en", expectedRevisionId: a.args.revisionId, ...content("B", "b") }))
  const b = await fixture()
  await b.schedule()
  now += 1000
  unwrap(await a.one.runDuePublications({ limit: 10 }))
  expect(await a.states()).toEqual([{ state: "failed", failure_code: "conflict" }])
  expect(await b.states()).toEqual([{ state: "executed", failure_code: null }])
})

it("C09: cancellation distinguishes unknown IDs from denial and competes with execution", async () => {
  const { one, two, ctx, org, principal, schedule, states } = await fixture()
  const ref = await schedule()
  expect(await one.cancelSchedule(ctx, { scheduleId: randomUUID() })).toMatchObject({ error: { code: "not_found" } })
  await world.policy.revoke(org.id, principal, ["publication.schedule"], ["en"])
  expect(await one.cancelSchedule(ctx, ref)).toMatchObject({ error: { code: "access_denied" } })
  world.policy.grant(org.id, principal, ["publication.schedule"], ["en"])
  now += 1000
  world.hooks.authorized = barrier(2)
  try {
    const [cancel, run] = await Promise.all([one.cancelSchedule(ctx, ref), two.runDuePublications({ limit: 5 })])
    unwrap(run)
    if (!cancel.ok) expect(cancel.error.code).toBe("conflict")
    expect(await states()).toEqual([{ state: cancel.ok ? "cancelled" : "executed", failure_code: null }])
  } finally { delete world.hooks.authorized }
})

it("C09: a rolled-back event leaves this schedule retryable and does not roll back its sibling", async () => {
  const a = await fixture()
  await a.schedule()
  now += 1000
  const b = await fixture()
  await b.schedule()
  now += 1000
  world.hooks["event.inserted"] = () => {
    delete world.hooks["event.inserted"]
    throw new Error("simulated persistence failure")
  }
  expect(unwrap(await a.one.runDuePublications({ limit: 2 }))).toMatchObject({ executed: 1, unavailable: 1 })
  expect(await a.states()).toEqual([{ state: "scheduled", failure_code: null }])
  expect(await b.states()).toEqual([{ state: "executed", failure_code: null }])
  expect(unwrap(await a.one.runDuePublications({ limit: 2 })).executed).toBe(1)
})

it("C09: an instant outside the window is invalid_input before the policy or the post is consulted", async () => {
  const { one, ctx, args, org } = await fixture()
  const outsider = { ...ctx, actor: { ...ctx.actor, id: `outsider-${randomUUID()}` } }
  const before = world.policy.requests.length
  for (const publishAt of [new Date(now - 1).toISOString(), new Date(now + 366 * 86_400_000).toISOString()]) {
    for (const [who, input] of [[outsider, args], [ctx, { ...args, postId: randomUUID() }]] as const) {
      expect(await one.schedulePublication(who, { ...input, publishAt })).toMatchObject({ error: { code: "invalid_input" } })
    }
  }
  expect(world.policy.requests.length).toBe(before)
  expect(await world.db.fresh("SELECT 1 FROM scriptum_schedules WHERE organization_id=$1", [org.id])).toEqual([])
})

it("C09: the window is checked again inside the transaction with the clock at lock time", async () => {
  const { one, ctx, args, states } = await fixture()
  world.hooks["policy.locked"] = () => { delete world.hooks["policy.locked"]; now += 2000 }
  expect(await one.schedulePublication(ctx, args)).toMatchObject({ error: { code: "invalid_input" } })
  expect(await states()).toEqual([])
})
